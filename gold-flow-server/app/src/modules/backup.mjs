// The backup module (docs/specs/gold-flow-server.md §5, §10; docs/specs/gold-server-host.md §2a; stages 7 and 24): the nightly copy of the cloud
// backups to this computer's data drive (D:), 14 days kept, one cap for the whole program (100 GB) and a 10 GB free-space guard.
// It replaces public/backup/gold-flow-backup.ps1; the logic is app/src/backup.mjs.
//
//   settings.backup = { mode: "watch" | "live", repo: "owner/name", dir?, compareDir?, keepDays?, dataCapGb?, guardGb? }
//   • watch (the default): the old task "GOLD FLOW Backup" is the real copy. This module makes its OWN copy in its own folder
//     (…\backup), compares it with the old folder when `compareDir` is readable (same days, same bytes, same sha256) and reports both
//     to the site, which counts the parity. It deletes nothing of the old script's.
//   • live: the same, and the site takes this module's report as the plant's copy (the newest day in hello, older than 36 hours =
//     red on ops-watch and in the wizard's step 5). The setup's tick "this computer keeps the plant's backup copy" sets it (stage 24).
//   The read-only GitHub token (Actions: Read) is a secret, typed in the setup, sealed by the host (secrets\backup.bin, DPAPI) and given
//   to this module only (onSecret "backup": {"token": …}), memory only, never logged. Without it (16.12) the copy goes through the paired
//   site: POST /api/server/backup-cloud lists the backups and hands a signed link for each, made with the one token the site holds
//   (Vercel GITHUB_RESTORE_TOKEN). With neither, the module reports "waiting-token".
import { hostname } from "node:os";
import { redact } from "../redact.mjs";
import { backupSettings, buildReport, compareWithOld, due, liveCopies, localDay, newestCopy, siteBackupSource, syncBackups } from "../backup.mjs";
import { dumpDue, makeServerBackup, siteDumpAsk } from "../pgdump.mjs";
import { onSecret, onSiteToken, onStop, reportState, settings, siteFetch, hasSiteToken } from "../module-runtime.mjs";

const cfg = backupSettings(settings());
const log = (text) => console.log(redact(text));
for (const p of cfg.problems) log(`BACKUP_SETTING ${p}`);

let token = null;
let running = false;
let caughtUp = false;
let lastAttempt = 0;
let lastDumpAttempt = 0;
let last = { got: [], errors: [], copies: {} };

async function reportToSite(report) {
  if (!hasSiteToken()) return "no site token yet";
  try {
    const res = await siteFetch("/api/gold-host/backup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(report) });
    await res.body?.cancel?.();
    return res.ok ? "" : `the site answered ${res.status}`;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

/** what this computer holds now, in every state (hello carries the newest day even while copying or waiting for the token) */
const held = () => ({ kept: Object.keys(last.copies ?? {}).length, ...newestCopy(last.copies) });

async function run(why) {
  if (running) return;
  if (!cfg.repo) return void reportState({ state: "needs-setup", mode: cfg.mode, why: "no repo in settings.backup" });
  // no GitHub token typed here: the paired site lists the backups and hands a signed link for each (16.12, one token in Vercel)
  if (!token && !hasSiteToken()) return void reportState({ state: "waiting-token", mode: cfg.mode, ...held() });
  running = true;
  lastAttempt = Date.now();
  reportState({ state: "copying", mode: cfg.mode, ...held(), reason: why });
  try {
    // the report first: the computer shows on the site with what it has, even when the first download is long (old script, 1.11)
    last = { ...last, copies: await liveCopies(cfg.dir) };
    const first = await reportToSite(await buildReport({ cfg, copies: last.copies, errors: [], computer: hostname(), compare: null }));
    if (first) log(`BACKUP_REPORT_FAILED ${first}`);
    const site = token ? null : siteBackupSource((body) => siteFetch("/api/server/backup-cloud", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
    const out = await syncBackups({ cfg, token, site, log });
    last = out;
    const compare = await compareWithOld(out.copies, cfg.compareDir, cfg.keepDays);
    const report = await buildReport({ cfg, copies: out.copies, errors: out.errors, computer: hostname(), compare });
    const failed = await reportToSite(report);
    if (failed) log(`BACKUP_REPORT_FAILED ${failed}`);
    const days = Object.keys(out.copies).sort();
    reportState({
      state: out.errors.length ? "error" : "ok",
      mode: cfg.mode,
      kept: days.length,
      ...newestCopy(out.copies),
      totalBytes: report.totalBytes,
      freeBytes: report.freeBytes,
      error: report.error,
      // the short reason the host may put in hello (HelloFacts "why"): the error, already redacted, cut
      why: report.error.slice(0, 120),
      ...(compare ? { compare: { same: compare.same, different: compare.different.length, onlyNew: compare.onlyNew.length, onlyOld: compare.onlyOld.length } } : {}),
    });
  } catch (e) {
    // GitHub unreachable, a bad token, a full disk: the state says so and the next window tries again; the other modules never notice
    const error = redact(e instanceof Error ? e.message : String(e)).slice(0, 300);
    // the site is not set up for the copy yet: the module waits, as it waits for a typed token (not a failure: no red, no rollback)
    if (e?.setup) reportState({ state: "waiting-token", mode: cfg.mode, ...held(), why: error.slice(0, 120) });
    else reportState({ state: "error", mode: cfg.mode, ...held(), error, why: error.slice(0, 120) });
    log(`BACKUP_RUN_FAILED ${e instanceof Error ? e.message : e}`);
  } finally {
    caughtUp = true;
    running = false;
  }
}

/**
 * 17.12 (the owner: "למה אין גיבוי לילי?", card "כן, השרתים מגבים כשאין גיבוי"): no cloud backup of today by 04:00 (GitHub's budget ran out,
 * an outage) → this server makes it itself with pg_dump, through a read-only role the site hands for the night (one server a night).
 */
async function dumpTonight(today) {
  if (running) return;
  running = true;
  lastDumpAttempt = Date.now();
  let cloudNow = false;
  reportState({ state: "copying", mode: cfg.mode, ...held(), reason: "no cloud backup by 04:00: making it here" });
  try {
    const ask = siteDumpAsk((body) => siteFetch("/api/server/backup-db", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
    const copies = await liveCopies(cfg.dir);
    const out = await makeServerBackup({ cfg, day: today, ask, computer: hostname(), copies, log });
    last = { ...last, copies: await liveCopies(cfg.dir) };
    if (out.skipped) log(`BACKUP_DUMP_SKIPPED ${today} ${out.skipped}`);
    const report = await buildReport({ cfg, copies: last.copies, errors: [], computer: hostname(), compare: null });
    const failed = await reportToSite(report);
    if (failed) log(`BACKUP_REPORT_FAILED ${failed}`);
    reportState({ state: "ok", mode: cfg.mode, kept: Object.keys(last.copies).length, ...newestCopy(last.copies), totalBytes: report.totalBytes, freeBytes: report.freeBytes, error: "", why: out.made ? `made here: no cloud backup of ${today} by 04:00` : "", ...(out.made ? { madeHere: out.made } : {}) });
    cloudNow = out.skipped === "cloud";
  } catch (e) {
    const error = redact(e instanceof Error ? e.message : String(e)).slice(0, 300);
    if (e?.setup) reportState({ state: "waiting-token", mode: cfg.mode, ...held(), why: error.slice(0, 120) });
    else reportState({ state: "error", mode: cfg.mode, ...held(), error, why: error.slice(0, 120) });
    log(`BACKUP_DUMP_FAILED ${error}`);
  } finally {
    running = false;
  }
  // the cloud has it after all: the normal copy brings it in
  if (cloudNow) void run("cloud backup arrived");
}

reportState({ state: "waiting-token", mode: cfg.mode });
// the copies already on the disk, before any token: hello shows their newest day (and its age) from the start
void liveCopies(cfg.dir)
  .then((copies) => {
    if (running || Object.keys(last.copies ?? {}).length) return;
    last = { ...last, copies };
    if (!token) reportState({ state: "waiting-token", mode: cfg.mode, ...held() });
  })
  .catch(() => {});
onSecret("backup", (v) => {
  if (v && typeof v.token === "string" && /^[A-Za-z0-9_]{20,255}$/.test(v.token)) {
    token = v.token;
    void run("token arrived");
  } else reportState({ state: "refused", mode: cfg.mode, ...held(), why: "the GitHub token from the host is not valid" });
});
// every minute: is a run due (catch-up at start, then from 00:45 to 03:30 every 10 minutes while today's copy is missing); from 04:00 to
// 08:00, still no copy of today: the server makes it (dumpTonight)
const timer = setInterval(() => {
  const now = new Date();
  if ((token || hasSiteToken()) && due({ now, today: localDay(now), copies: last.copies ?? {}, lastAttempt, caughtUp })) void run("scheduled");
  else if (hasSiteToken() && caughtUp && dumpDue({ now, today: localDay(now), copies: last.copies ?? {}, lastDumpAttempt })) void dumpTonight(localDay(now));
}, 60_000);
onSiteToken(() => {
  // the first token: the computer shows on the site with what it already holds, even before a token for GitHub arrives
  void liveCopies(cfg.dir).then((copies) => buildReport({ cfg, copies, errors: [], computer: hostname(), compare: null })).then(reportToSite).catch(() => {});
  // and with no GitHub token here, the copy itself starts through the site
  if (!token) void run("site token arrived");
});
onStop(() => clearInterval(timer));
