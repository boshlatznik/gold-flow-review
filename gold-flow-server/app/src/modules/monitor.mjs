// The monitor module (docs/specs/gold-flow-server.md §5, §10; stage 7): the uptime watch of public/monitor/gold-flow-monitor.ps1.
//
//   settings.monitor = { mode: "watch" | "live" }
//   • watch (the default): checks the site's /api/health every 2 minutes with the old script's rules and reports what it WOULD do
//     (wouldAlert); it sends nothing. The old task "GOLD FLOW Monitor" is the real monitor until the cutover.
//   • live: also sends the phone messages. The ntfy topic is a secret, given by the host to this module only (onSecret "monitor",
//     {"topic": …}), memory only, never logged. Without it, live reports "waiting-topic" and sends nothing.
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { EVERY_MS, TOPIC_RE, freshState, hasInternet, message, probeSite, readState, safeNote, sendAlert, step } from "../monitor.mjs";
import { dutyNow, holdsDuty, onSecret, onSiteToken, onStop, reportState, settings, siteUrl } from "../module-runtime.mjs";

// the owner 16.12 ("תוכנת השרת היא גיבוי אמיתי"): the site gives every server with this module the plant's topic (duty.mjs), and the module
// is live with it on GOLD SERVER and on MAIN SERVER. Only the server that holds the duty "monitor" sends (one message, not two); the
// other one checks too and takes over by itself when the holder is silent for 2 minutes (the site moves the duty), or, when the site
// itself is down for 3 minutes and cannot move it, when the holder does not answer on the LAN either.
let mode = settings().mode === "live" ? "live" : "watch";
export const SITE_DOWN_MS = 3 * 60_000;
const dataRoot = process.env.GF_DATA_DIR || join(process.env.ProgramData || ".", "GOLD FLOW Server");
const dir = join(dataRoot, "monitor");
const stateFile = join(dir, "state.json");
const log = (code, text) => console.log(safeNote(`${code} ${text}`));

let topic = null;
/** is the server that holds the monitor alive on the LAN (its entrance-clock page on :8788 answers) */
async function peerAlive(ip) {
  if (!ip) return false;
  try {
    const res = await fetch(`http://${ip}:8788/kiosk.css`, { signal: AbortSignal.timeout(3_000), redirect: "error" });
    await res.body?.cancel().catch(() => {});
    return res.ok;
  } catch {
    return false;
  }
}

/** does this server send now: it holds the duty, or the site is down 3 minutes and the holder does not answer on the LAN */
async function mySend(nowMs) {
  if (holdsDuty("monitor")) return true;
  const d = dutyNow();
  if (!d.siteDownSince || nowMs - Date.parse(d.siteDownSince) < SITE_DOWN_MS) return false;
  const holder = d.peers.find((p) => Array.isArray(p.holds) && p.holds.includes("monitor"));
  return !(holder && (await peerAlive(holder.ip)));
}

let state = freshState();
try {
  state = readState(JSON.parse((await readFile(stateFile, "utf8")).replace(/^\uFEFF/, "")));
} catch {
  // first run, or a damaged file: the fresh state
}
const save = async () => {
  await mkdir(dir, { recursive: true });
  await writeFile(`${stateFile}.part`, `${JSON.stringify(state)}\n`, "utf8"); // no BOM
  await rename(`${stateFile}.part`, stateFile);
};

const counts = { checks: 0, wouldAlert: 0, sent: 0, backupQuiet: 0, lastOk: "", lastWhy: "", heldCheckAt: "" };
onSecret("monitor", (v) => {
  if (v && typeof v.topic === "string" && TOPIC_RE.test(v.topic)) {
    topic = v.topic;
    if (v.issued === "site") mode = "live";
    reportState({ state: state.alerted ? "site-down" : "watching", mode, live: mode === "live", holds: holdsDuty("monitor"), failures: state.failures, ...counts });
  } else reportState({ state: "refused", why: "the ntfy topic from the host is not valid" });
});

let busy = false;
async function tick() {
  const site = siteUrl();
  if (busy) return;
  if (!site) {
    reportState({ state: "waiting-site", mode, why: "no site address yet (not paired, or no token)" });
    return;
  }
  busy = true;
  try {
    const now = new Date();
    const probe = await probeSite(site);
    const internet = probe.ok ? true : await hasInternet();
    const next = step(state, probe, internet, now);
    state = next.state;
    if (next.note) log("MONITOR_NOTE", next.note);
    counts.checks++;
    if (probe.ok) counts.lastOk = now.toISOString();
    counts.lastWhy = probe.ok ? "" : probe.why;
    const sends = mode === "live" && next.actions.length > 0 ? await mySend(now.getTime()) : false;
    if (mode === "live" && holdsDuty("monitor")) counts.heldCheckAt = now.toISOString();
    for (const action of next.actions) {
      if (mode === "live" && !sends) {
        counts.backupQuiet++;
        log("MONITOR_BACKUP_QUIET", `${action.type}: not sent here, the other server holds the monitor`);
      } else if (mode !== "live") {
        counts.wouldAlert++;
        log("MONITOR_WOULD_ALERT", `${action.type}: not sent, the old monitor is the real one`);
      } else if (!topic) {
        log("MONITOR_NO_TOPIC", `${action.type}: not sent, no topic yet`);
      } else {
        try {
          await sendAlert(topic, message(action, site));
          counts.sent++;
          log("MONITOR_ALERT_SENT", action.type);
        } catch (e) {
          // the alert did not go: try again at the next check (the state says it was not sent)
          if (action.type !== "recovered") state = { ...state, lastAlert: "" };
          log("MONITOR_ALERT_FAILED", `${action.type}: ${e instanceof Error ? e.message : e}`);
        }
      }
    }
    await save().catch((e) => log("MONITOR_STATE_NOT_SAVED", e instanceof Error ? e.message : String(e)));
    reportState({ state: mode === "live" && !topic ? "waiting-topic" : state.alerted ? "site-down" : "watching", mode, live: mode === "live" && !!topic, holds: holdsDuty("monitor"), up: probe.ok, failures: state.failures, ...counts });
  } finally {
    busy = false;
  }
}

reportState({ state: mode === "live" && !topic ? "waiting-topic" : "starting", mode });
const timer = setInterval(() => void tick().catch((e) => log("MONITOR_ERROR", e instanceof Error ? e.message : String(e))), EVERY_MS);
onSiteToken(() => void tick().catch((e) => log("MONITOR_ERROR", e instanceof Error ? e.message : String(e))));
onStop(() => clearInterval(timer));
