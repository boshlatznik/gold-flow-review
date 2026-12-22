// גיבוי לילי (משתמש, 18.10.2026: "גיבוי לכל האתר כולל ה־DATA BASE, מתעדכן כל יום ב־12 בלילה" — גם בענן וגם ב־GOLD-SERVER)
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { crc32 } from "node:zlib";

const workflow = readFileSync(".github/workflows/backup.yml", "utf8");
const serverScript = readFileSync("public/backup/gold-flow-backup.ps1", "utf8");
const installer = readFileSync("public/backup/install-backup.ps1", "utf8");

/** a one-file zip, stored (no compression): what the nightly copy downloads has to be a whole zip (audit 10.12.2026 #23) */
function storedZip(name: string, text: string): Buffer {
  const data = Buffer.from(text, "utf8");
  const fname = Buffer.from(name, "utf8");
  const crc = crc32(data);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(fname.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(fname.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + fname.length, 12);
  end.writeUInt32LE(local.length + fname.length + data.length, 16);
  return Buffer.concat([local, fname, data, central, fname, end]);
}
const BACKUP_ZIP = storedZip("db.sql", "PK-backup-of-2026-10-31");

test("the nightly copy keeps only whole backups: the download has a time limit and is checked (GitHub's sha256, a zip that reads to the end) before it takes a backup's place; a refused one is removed (audit 10.12.2026 #23)", () => {
  const save = serverScript.slice(serverScript.indexOf("function Save-Artifact"), serverScript.indexOf("function Test-BackupZip"));
  assert.match(save, /-OutFile \$temp -TimeoutSec \d+/);
  assert.ok(save.indexOf("Test-BackupZip $temp $Artifact") > 0 && save.indexOf("Test-BackupZip $temp $Artifact") < save.indexOf("Move-Item -Force $temp $Path"));
  assert.match(save, /catch \{\r?\n\s+Remove-Item -LiteralPath \$temp/);
  assert.match(serverScript, /Invoke-RestMethod -Uri \$Url -Headers \$headers -UseBasicParsing -TimeoutSec \d+/);
  const check = serverScript.slice(serverScript.indexOf("function Test-BackupZip"));
  assert.match(check, /\$digest -match '\^sha256:/);
  assert.match(check, /ZipFile\]::OpenRead\(\$Path\)/);
  assert.match(check, /\$stream\.CopyTo\(\[IO\.Stream\]::Null\)/);
  // the zip the fake GitHub serves is a real one
  assert.equal(BACKUP_ZIP.readUInt32LE(0), 0x04034b50);
});

const israelHour = (iso: string) => Number(new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Jerusalem", hour: "numeric", hourCycle: "h23" }).format(new Date(iso)));

test("the cloud backup starts at 23:30 Israel time all year (owner 4.11: \"ניתן להתחיל לגבות בשעה 23:30\"): one of the two UTC times is 23:30 in summer and in winter; later times are extra chances when GitHub is late", () => {
  const crons = [...workflow.matchAll(/cron: "30 (\d+) \* \* \*"/g)].map((m) => Number(m[1]));
  assert.deepEqual(crons, [20, 21]);
  for (const day of ["2026-07-15", "2026-12-15"]) {
    const hours = crons.map((h) => israelHour(`${day}T${String(h).padStart(2, "0")}:30:00Z`));
    assert.equal(hours.filter((h) => h === 23).length, 1, `${day}: exactly one run at 23:30 (${hours})`);
  }
  assert.ok([...workflow.matchAll(/cron: "/g)].length >= 4, "more chances when GitHub skips or delays a run");
  // הריצה השנייה באותו לילה (00:30 בקיץ) לא מגבה שוב — יש כבר גיבוי לאותו לילה
  assert.match(workflow, /artifacts\?name=gold-flow-backup-\$day/);
  // היום של גיבוי מ־23:30 הוא הלילה שמתחיל, כמו ריצה בחצות: גיבוי ידני מהבוקר לא מבטל את של הלילה
  assert.match(workflow, /day=\$\(TZ=Asia\/Jerusalem date -d '\+30 minutes' \+%F\)/);
});

test("a late run still backs up, at any hour (3-4.11 the runs came at 03:00-05:22; 10-13.12 at 10:48-13:21 Israel time, the 09:00 gate skipped them and four nights had no backup while every run was green): no time window, only 'is there a backup for this day already'", () => {
  const gate = workflow.slice(workflow.indexOf("id: gate"), workflow.indexOf("- uses: actions/checkout"));
  assert.doesNotMatch(gate, /\$hm/, "no hour window");
  assert.doesNotMatch(gate, /date \+%H%M/);
  assert.match(gate, /if \[ "\$MANUAL" != "true" \] && \[ "\$done" != "0" \]; then/);
  // the day of a run at 10:00 is that day (the night that just ended), and of the 22:30 run the same day: the night's backup is found
  const dayOf = (iso: string) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem" }).format(new Date(new Date(iso).getTime() + 30 * 60_000));
  assert.equal(dayOf("2026-12-12T21:30:00Z"), "2026-12-13", "23:30 on 12.12 backs up night 13.12");
  assert.equal(dayOf("2026-12-13T08:48:00Z"), "2026-12-13", "a run 9 hours late is still night 13.12");
  assert.equal(dayOf("2026-12-13T20:30:00Z"), "2026-12-13", "22:30 on 13.12 finds night 13.12 and skips");
});

test("the cloud backup holds the database (checked that it opens), the files, and the code once a week, kept 5 days (user, 19.10 — GitHub storage); a missing database secret fails loudly", () => {
  assert.match(workflow, /pg_dump "\$DATABASE_URL" --format=custom/);
  assert.match(workflow, /pg_restore --list out\/db\.dump/);
  // the size check (audit 10.12 #13): after the save, against the last good run's db_bytes
  const at = (x: string) => workflow.indexOf(x);
  assert.match(workflow, /select db_bytes from backup_runs where status in \('ok', 'no-files'\) and db_bytes > 0 order by made_at desc limit 1/);
  assert.ok(at("actions/upload-artifact") < at("- name: Size") && at("- name: Size") < at("- name: Record in GOLD FLOW"), "after the save, before the record");
  assert.match(workflow, /node scripts\/backup\/size-check\.mjs "\$\(stat -c %s out\/db\.dump\)" "\$PREV_DB_BYTES" "\$ACCEPT"/);
  for (const t of ["orders", "work_orders", "dies"]) assert.ok(workflow.includes(t), `checks table ${t}`);
  assert.match(workflow, /scripts\/backup\/blob-backup\.mjs/);
  assert.match(workflow, /git bundle create out\/code\.bundle --all/);
  assert.match(workflow, /retention-days: 5\b/);
  assert.ok(workflow.includes(`date +%u)" = "7"`), "the code on Sundays");
  assert.match(workflow, /secrets\.DATABASE_URL_BACKUP/);
  assert.match(workflow, /if \[ -z "\$DATABASE_URL" \]; then[\s\S]*exit 1/);
  assert.ok(!/postgres(ql)?:\/\/\w+:\w+@/.test(workflow), "no connection string in the file");
});

test("GOLD-SERVER copies every cloud backup it does not have yet at 00:45, keeps 14 days (user, 19.10), and holds only a read key, encrypted", () => {
  assert.match(serverScript, /gold-flow-backup-\*/);
  assert.match(serverScript, /\$KeepDays = 14/);
  assert.match(installer, /New-ScheduledTaskTrigger -Daily -At "00:45"/);
  assert.match(installer, /-StartWhenAvailable/);
  assert.match(installer, /ConvertFrom-SecureString/);
  assert.ok(!/DATABASE_URL/.test(serverScript + installer), "the server never sees the database password");
  // PowerShell 5.1 קורא עברית רק מקובץ UTF-8 עם BOM
  for (const [name, text] of [["gold-flow-backup.ps1", serverScript], ["install-backup.ps1", installer]]) assert.equal(text.charCodeAt(0), 0xfeff, `${name} has a BOM`);
});

test("backup page (user, 19.10): what needs attention — no backup last night, a failed run, no copy on the plant computer, a stale copy, a low disk", async () => {
  const { backupWarnings } = await import("@/lib/mes/rules/backup-health");
  const now = new Date("2026-10-20T08:00:00Z");
  const ok = { day: "2026-10-20", madeAt: "2026-10-19T21:10:00Z", status: "ok" };
  const copy = { computer: "GOLD-SERVER", reportedAt: "2026-10-19T21:50:00Z", latestDay: "2026-10-20", freeBytes: 200 * 1024 ** 3, error: "" };
  assert.deepEqual(backupWarnings([ok], [copy], now), [], "all good");
  assert.match(backupWarnings([], [copy], now)[0]!, /עוד אין גיבוי מוצלח/);
  assert.match(backupWarnings([{ ...ok, madeAt: "2026-10-18T21:10:00Z" }], [copy], now)[0]!, /לא גובה/);
  assert.ok(backupWarnings([{ ...ok, madeAt: "2026-10-18T21:10:00Z" }, { day: "2026-10-20", madeAt: "2026-10-19T21:05:00Z", status: "failed" }], [copy], now).some((w) => /נכשל/.test(w)));
  assert.match(backupWarnings([ok], [], now)[0]!, /עוד לא הותקן ב־GOLD-SERVER/);
  assert.match(backupWarnings([ok], [{ ...copy, latestDay: "2026-10-18" }], now)[0]!, /בענן כבר יש 2026-10-20/);
  assert.match(backupWarnings([ok], [{ ...copy, freeBytes: 2 * 1024 ** 3 }], now)[0]!, /2\.0GB פנויים/);
});

test("backup page: the plant computer reports its copy through its print-agent key; the owner sees the runs (download while in the cloud) and the copy; others are refused", async () => {
  const { raw, asUser } = await import("@/lib/db");
  const api = await import("@/lib/mes/api");
  const { createPrintAgent } = await import("@/lib/mes/print-agent");
  const { handlePrintAgent } = await import("@/lib/mes/print-agent.server");
  const uid = `bk-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const boot = (await api.bootstrap({ plantName: "מפעל גיבוי" })) as { ok: true; data: { plantId: string } };
  const agent = (await createPrintAgent({ data: "GOLD-SERVER" } as never)) as { ok: true; data: { token: string } };
  const res = await handlePrintAgent(
    new Request("http://x/api/print-agent/backup", { method: "POST", headers: { authorization: `Bearer ${agent.data.token}`, "content-type": "application/json" }, body: JSON.stringify({ computer: "GOLD-SERVER", dir: "D:\GOLD-FLOW-Backup", kept: 3, latestDay: "2026-10-19", totalBytes: 160_000_000, freeBytes: 400_000_000_000, error: "" }) }),
    "backup",
  );
  assert.equal(res.status, 200);
  await raw(`delete from backup_runs`);
  await raw(`insert into backup_runs (id, day, made_at, status, db_bytes, code_bytes, run_url) values ('1-1', '2026-10-19', now() - interval '2 hours', 'ok', 53517396, 44782626, 'https://github.com/x/actions/runs/1'), ('0-1', '2026-10-01', now() - interval '18 days', 'ok', 50000000, 0, 'https://github.com/x/actions/runs/0')`);
  const status = (await api.backupStatus()) as { ok: true; data: import("@/lib/mes/api").BackupStatus };
  assert.equal(status.ok, true);
  assert.deepEqual(status.data.runs.map((r) => [r.day, r.inCloud]), [["2026-10-19", true], ["2026-10-01", false]], "older than 5 days — not in the cloud any more");
  assert.equal(status.data.copies[0]?.computer, "GOLD-SERVER");
  assert.equal(status.data.copies[0]?.kept, 3);
  assert.equal(status.data.copies[0]?.latestDay, "2026-10-19");
  assert.deepEqual(status.data.warnings, []);
  // מנהל שאינו בעלים — לא רואה
  await raw(`update members set roles = 'production' where user_id = $1 and plant_id = $2`, [uid, boot.data.plantId]);
  const refused = (await api.backupStatus()) as { ok: boolean };
  assert.equal(refused.ok, false);
});

test("the cloud run records itself in GOLD FLOW even when it failed, and the plant computer reports its copy", () => {
  assert.match(workflow, /name: Record in GOLD FLOW\n\s+if: always\(\) && steps\.gate\.outputs\.skip != '1'/);
  assert.match(workflow, /insert into backup_runs/);
  assert.match(serverScript, /\/api\/print-agent\/backup/);
  assert.match(serverScript, /Send-Report \$lastError/);
});

test("restore (user, 19.10: one click per backup + a password; restored into a separate Neon branch): password rules, wrong-password lockout, and the GitHub request goes out only with the right password", async () => {
  const { raw, asUser } = await import("@/lib/db");
  const api = await import("@/lib/mes/api");
  const uid = `rs-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "תם", `${uid}@t.test`]);
  asUser(uid);
  const boot = (await api.bootstrap({ plantName: "מפעל שחזור" })) as { ok: true; data: { plantId: string } };
  // the install's backups are the home plant's (core.homePlantId, multi-plant push 8.12): this test's plant is the install's first
  await raw(`update plants set created_at = (select min(created_at) from plants) - interval '1 second' where id = $1`, [boot.data.plantId]);
  await raw(`delete from backup_runs`);
  await raw(`insert into backup_runs (id, day, made_at, status, db_bytes, run_url) values ('r-new', '2026-10-19', now() - interval '3 hours', 'ok', 53517396, 'https://github.com/boshlatznik/GOLD_MES/actions/runs/39232029534'), ('r-old', '2026-10-01', now() - interval '18 days', 'ok', 50000000, 'https://github.com/boshlatznik/GOLD_MES/actions/runs/1')`);
  const restore = (password: string, id = "r-new") => api.restoreBackup({ id, password } as never) as Promise<{ ok: boolean; error?: string; data?: { restoreId: string } }>;
  // בלי סיסמה קבועה — אי אפשר
  assert.match((await restore("whatever1"))?.error ?? "", /קודם קובעים סיסמת שחזור/);
  assert.match(((await api.setRestorePassword({ password: "short" } as never)) as { error?: string }).error ?? "", /לפחות 8/);
  assert.equal(((await api.setRestorePassword({ password: "zahav-2026!" } as never)) as { ok: boolean }).ok, true);
  assert.match(((await api.setRestorePassword({ password: "another-123", current: "wrong" } as never)) as { error?: string }).error ?? "", /הנוכחית לא נכונה/);
  const hash = ((await raw(`select restore_hash from backup_settings where plant_id = $1`, [boot.data.plantId])) as { restore_hash: string }[])[0]!.restore_hash;
  assert.match(hash, /^scrypt\$[0-9a-f]{32}\$[0-9a-f]{64}$/);
  assert.ok(!hash.includes("zahav"), "only a hash is kept");
  // בלי מפתח GitHub ב־Vercel — מסביר מה חסר
  delete process.env.GITHUB_RESTORE_TOKEN;
  assert.match((await restore("zahav-2026!")).error ?? "", /חסר GITHUB_RESTORE_TOKEN/);
  // עם המפתח: בקשה אחת ל־GitHub, עם הגיבוי שנבחר
  process.env.GITHUB_RESTORE_TOKEN = "test-token";
  const calls: { url: string; body: any; auth: string; signal: unknown }[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url: String(url), body: JSON.parse(String(init.body)), auth: String((init.headers as Record<string, string>).Authorization), signal: init.signal });
    return new Response(null, { status: 204 });
  }) as typeof fetch;
  try {
    assert.match((await restore("wrong-pass")).error ?? "", /לא נכונה/);
    assert.equal(calls.length, 0, "a wrong password sends nothing");
    assert.match((await restore("zahav-2026!", "r-old")).error ?? "", /כבר לא בענן/);
    const ok = await restore("zahav-2026!");
    assert.equal(ok.ok, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.url, "https://api.github.com/repos/boshlatznik/GOLD_MES/actions/workflows/restore.yml/dispatches");
    assert.equal(calls[0]!.auth, "Bearer test-token");
    assert.ok(calls[0]!.signal instanceof AbortSignal, "the GitHub call stops on its own (audit 10.12 #20)");
    assert.deepEqual({ ...calls[0]!.body.inputs, restore_id: "x" }, { backup_run: "39232029534", day: "2026-10-19", restore_id: "x", requested_by: "תם" });
    const row = ((await raw(`select status, day::text as day from backup_restores where id = $1`, [ok.data!.restoreId])) as { status: string; day: string }[])[0]!;
    assert.deepEqual(row, { status: "requested", day: "2026-10-19" });
    const status = (await api.backupStatus()) as { ok: true; data: import("@/lib/mes/api").BackupStatus };
    assert.equal(status.data.restore.passwordSet, true);
    assert.equal(status.data.restore.ready, true);
    assert.equal(status.data.restore.history[0]?.status, "requested");
    // 5 טעויות — נעילה לשעה, גם עם הסיסמה הנכונה
    for (let i = 0; i < 5; i++) await restore("nope-nope");
    assert.match((await restore("zahav-2026!")).error ?? "", /בעוד שעה/);
    assert.equal(calls.length, 1, "nothing more was sent");
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.GITHUB_RESTORE_TOKEN;
  }
});

test("restore workflow: the wipe runs only on the new Neon branch (its address checked against the live one), never with the live connection, and the result is recorded", async () => {
  const restoreWf = readFileSync(".github/workflows/restore.yml", "utf8");
  assert.match(restoreWf, /console\.neon\.tech\/api\/v2\/projects\/\$NEON_PROJECT_ID\/branches/);
  assert.match(restoreWf, /\[ "\$\(host "\$uri"\)" = "\$\(host "\$LIVE_URL"\)" \]; then echo "::error::כתובת הענף זהה למסד החי — עוצר"; exit 1; fi/);
  const wipeLines = restoreWf.split("\n").filter((l) => l.includes("wipe-public.sql") && !l.trim().startsWith("#"));
  assert.ok(wipeLines.length >= 1 && wipeLines.every((l) => l.includes('"$BRANCH_URI"')), "wipe only against the branch");
  assert.ok(!/pg_restore[^\n]*--clean/.test(restoreWf), "no in-place --clean restore");
  assert.match(restoreWf, /--single-transaction -f scripts\/backup\/wipe-public\.sql -f restore\/restore\.sql/);
  assert.match(restoreWf, /name: Record in GOLD FLOW\n\s+if: always\(\)/);
  assert.match(restoreWf, /echo "::add-mask::\$uri"/);
});

test("the wipe before rebuilding a branch removes everything the site made in public (tables with foreign keys, views, sequences, functions, types) in one go", async () => {
  const { raw } = await import("@/lib/db");
  const { PGlite } = await import("@electric-sql/pglite");
  const db = new PGlite();
  await db.exec(`
    create table a (id serial primary key, name text);
    create table b (id int primary key, a_id int references a(id));
    create view v as select * from a;
    create sequence s1;
    create type mood as enum ('ok', 'bad');
    create domain posint as int check (value > 0);
    create function f(x int) returns int language sql as $$ select x + 1 $$;
  `);
  await db.exec(readFileSync("scripts/backup/wipe-public.sql", "utf8"));
  const left = await db.query<{ n: number }>(`
    select (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public')
         + (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public')
         + (select count(*) from pg_type t join pg_namespace n on n.oid = t.typnamespace where n.nspname = 'public' and t.typtype in ('e', 'd')) as n
  `);
  assert.equal(Number(left.rows[0]!.n), 0, "nothing left in public");
  await db.exec(`create table a (id int)`); // הסכמה עצמה נשארה — אפשר לבנות מחדש
  await db.close();
  void raw;
});

// ההתקנה ב־GOLD-SERVER (משתמש, 31.10.2026: "לא מצליח להתקין" — ההודעה אמרה תמיד "צריך מפתח Fine-grained" והסתירה את הסיבה).
// PowerShell של Windows מול GitHub מדומה: כל תשובה של GitHub מקבלת הסבר משלה, והסקריפט הלילי מוריד דרך ההפניה החתומה בלי המפתח.
const run = promisify(execFile);
const onWindows = process.platform === "win32";
const fakeTokens = { good: `github_pat_${"G".repeat(82)}`, bad: `github_pat_${"B".repeat(82)}`, noperm: `github_pat_${"P".repeat(82)}`, rate: `github_pat_${"L".repeat(82)}`, norepo: `github_pat_${"R".repeat(82)}`, classic: `ghp_${"C".repeat(36)}` };

async function fakeGitHub() {
  const seen: { url: string; auth: string; agent: string }[] = [];
  /** דיווחים לאתר (/api/print-agent/backup): המפתח, ומה שדווח */
  const reports: { auth: string; body: { computer: string; kept: number; latestDay: string; error: string } }[] = [];
  let base = "";
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const auth = String(req.headers.authorization ?? "");
    const url = req.url ?? "";
    seen.push({ url, auth, agent: String(req.headers["user-agent"] ?? "") });
    const json = (status: number, body: unknown) => (res.writeHead(status, { "content-type": "application/json" }), res.end(JSON.stringify(body)));
    if (url === "/api/print-agent/backup") {
      let text = "";
      req.on("data", (chunk) => (text += String(chunk)));
      req.on("end", () => {
        reports.push({ auth, body: JSON.parse(text) });
        json(auth === "Bearer npa_bad" ? 401 : 200, { ok: auth !== "Bearer npa_bad" });
      });
      return;
    }
    if (url.startsWith("/repos/o/r/actions/artifacts?")) {
      if (auth === `Bearer ${fakeTokens.good}`)
        return json(200, {
          total_count: 3,
          artifacts: [
            { name: "gold-flow-backup-2026-10-31", expired: false, archive_download_url: `${base}/repos/o/r/actions/artifacts/7/zip` },
            { name: "gold-flow-backup-2026-10-20", expired: true, archive_download_url: `${base}/repos/o/r/actions/artifacts/6/zip` },
            { name: "test-report-6", expired: false, archive_download_url: `${base}/repos/o/r/actions/artifacts/5/zip` },
          ],
        });
      if (auth === `Bearer ${fakeTokens.noperm}`) return json(403, { message: "Resource not accessible by personal access token" });
      if (auth === `Bearer ${fakeTokens.rate}`) return json(403, { message: "API rate limit exceeded for user ID 1." });
      if (auth === `Bearer ${fakeTokens.norepo}` || auth === `Bearer ${fakeTokens.classic}`) return json(404, { message: "Not Found" });
      return json(401, { message: "Bad credentials" });
    }
    if (url === "/repos/o/r/actions/artifacts/7/zip") {
      if (auth !== `Bearer ${fakeTokens.good}`) return json(401, { message: "Bad credentials" });
      res.writeHead(302, { location: `${base}/blob/7?sig=abc` });
      return res.end();
    }
    // כמו האחסון של GitHub: כתובת חתומה לא מקבלת מפתח
    if (url.startsWith("/blob/7")) {
      if (auth) return (res.writeHead(400), res.end("signed address takes no key"));
      res.writeHead(200, { "content-type": "application/zip" });
      return res.end(BACKUP_ZIP);
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  return { base, seen, reports, close: () => new Promise<void>((done) => server.close(() => done())) };
}

const powershell = (args: string[], env: NodeJS.ProcessEnv = process.env) => run("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", ...args], { env, timeout: 120_000 });

test("installer on GOLD-SERVER: says exactly what is wrong with the key — not pasted / not a GitHub key, unknown or expired, no Actions permission, no access to the repo, classic key, rate limit, no internet", { skip: !onWindows }, async () => {
  const gh = await fakeGitHub();
  const dir = mkdtempSync(join(tmpdir(), "gf-install-"));
  try {
    const harness = join(dir, "harness.ps1");
    const out = join(dir, "out.json");
    const tokens = join(dir, "tokens.json");
    writeFileSync(tokens, JSON.stringify(fakeTokens));
    // רק הפונקציות של ההתקנה (בלי החלון): נטענות מהקובץ עצמו
    writeFileSync(
      harness,
      [
        "param([string]$Installer, [string]$Api, [string]$Out, [string]$Tokens)",
        '$ErrorActionPreference = "Stop"',
        "$ast = [Management.Automation.Language.Parser]::ParseFile($Installer, [ref]$null, [ref]$null)",
        "foreach ($f in $ast.FindAll({ param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] }, $false)) { . ([ScriptBlock]::Create($f.Extent.Text)) }",
        "$t = Get-Content $Tokens -Raw | ConvertFrom-Json",
        "$r = [ordered]@{",
        "  cleaned = Get-CleanToken (' ' + $t.good + [char]13 + [char]10 + [char]0x200F + [char]34)",
        "  shapeEmpty = Get-TokenShapeProblem ''",
        "  shapeJunk = Get-TokenShapeProblem 'C:\\Users\\gold\\Desktop'",
        "  shapeGood = Get-TokenShapeProblem $t.good",
        "  shapeClassic = Get-TokenShapeProblem $t.classic",
        "  good = Get-GitHubProblem $t.good $Api 'o/r'",
        "  bad = Get-GitHubProblem $t.bad $Api 'o/r'",
        "  noperm = Get-GitHubProblem $t.noperm $Api 'o/r'",
        "  rate = Get-GitHubProblem $t.rate $Api 'o/r'",
        "  norepo = Get-GitHubProblem $t.norepo $Api 'o/r'",
        "  classic = Get-GitHubProblem $t.classic $Api 'o/r'",
        "  offline = Get-GitHubProblem $t.good 'http://127.0.0.1:9' 'o/r'",
        "  noteOk = Get-ReportNote ('ok' + [char]13 + [char]10) 'gold'",
        "  noteNoAgent = Get-ReportNote 'no-agent' 'gold'",
        "  noteFailed = Get-ReportNote 'failed: 401 Unauthorized' 'gold'",
        "  noteUnknown = Get-ReportNote '' 'gold'",
        "}",
        "[IO.File]::WriteAllText($Out, ($r | ConvertTo-Json), (New-Object Text.UTF8Encoding $false))",
      ].join("\r\n"),
    );
    await powershell(["-File", harness, resolve("public/backup/install-backup.ps1"), gh.base, out, tokens]);
    const r = JSON.parse(readFileSync(out, "utf8")) as Record<string, string>;
    assert.equal(r.cleaned, fakeTokens.good, "spaces, line breaks, hidden marks and quotes from the paste are dropped");
    assert.match(r.shapeEmpty!, /לא הודבק מפתח/);
    assert.match(r.shapeJunk!, /\(21 תווים\) הוא לא מפתח של GitHub/);
    assert.ok(!r.shapeJunk!.includes("Desktop"), "what was pasted is not shown");
    assert.match(r.shapeJunk!, /בשליטה מרחוק ההדבקה לפעמים לא עוברת/);
    assert.equal(r.shapeGood, "");
    assert.equal(r.shapeClassic, "");
    assert.equal(r.good, "", "a working key passes");
    assert.match(r.bad!, /GitHub לא מכיר את המפתח/);
    assert.match(r.noperm!, /אין הרשאה לקרוא את הגיבויים[\s\S]*Actions: Read-only[\s\S]*GitHub: Resource not accessible by personal access token/);
    assert.match(r.rate!, /חוסם זמנית/);
    assert.match(r.norepo!, /לא רואה את הריפו o\/r[\s\S]*Only select repositories ← GOLD_MES[\s\S]*GitHub: Not Found/);
    assert.match(r.classic!, /מפתח קלאסי \(ghp_\)[\s\S]*repo/);
    assert.match(r.offline!, /לא מצליח להגיע ל־GitHub/);
    // מה קרה לדיווח לאתר — נאמר למי שמתקין (בעלים 1.11: ההודעה אמרה "הותקן" והאתר "לא הותקן")
    assert.match(r.noteOk!, /המחשב מופיע עכשיו בניהול ← גיבוי/);
    assert.match(r.noteNoAgent!, /לא יופיע בניהול ← גיבוי[\s\S]*סוכן ההדפסה[\s\S]*למשתמש gold/);
    assert.match(r.noteFailed!, /הדיווח לאתר נכשל[\s\S]*401 Unauthorized/);
    assert.match(r.noteUnknown!, /לא ידוע/);
    const asked = gh.seen.filter((s) => s.url.startsWith("/repos/o/r/actions/artifacts?"));
    assert.equal(asked.length, 6);
    assert.ok(asked.every((s) => s.agent === "gold-flow-backup" && s.auth.startsWith("Bearer ")));
  } finally {
    await gh.close();
  }
});

test("installer: the link opens GitHub's token form filled in (owner boshlatznik, Actions read, no expiry); the .cmd runs the site's latest installer, and the installer takes the site's nightly script", () => {
  const url = /\$NewTokenUrl = "([^"]+)"/.exec(installer)?.[1] ?? "";
  const q = new URL(url);
  assert.equal(q.origin + q.pathname, "https://github.com/settings/personal-access-tokens/new");
  assert.equal(q.searchParams.get("target_name"), "boshlatznik");
  assert.equal(q.searchParams.get("actions"), "read");
  assert.equal(q.searchParams.get("expires_in"), "none");
  assert.match(installer, /Add_LinkClicked\(\{ param\(\$sender\) Start-Process \$sender\.Tag \}\)/);
  assert.match(installer, /while \(\$true\) \{[\s\S]*Ask-Settings \$s\.Token \$s\.Dir[\s\S]*Show-Message "המפתח עוד לא עובד/);
  const cmd = readFileSync("public/backup/install-backup.cmd", "utf8");
  assert.match(cmd, /Invoke-WebRequest 'https:\/\/gold-mes\.vercel\.app\/backup\/install-backup\.ps1'/);
  assert.match(cmd, /catch \{ \$f = Join-Path \$env:GF_HERE 'install-backup\.ps1' \}/);
  assert.ok([...cmd].every((c) => c.charCodeAt(0) < 128), "the .cmd is plain ASCII (cmd.exe reads it in the console code page)");
  assert.match(installer, /Invoke-WebRequest "\$Site\/backup\/gold-flow-backup\.ps1"[\s\S]*catch \{[\s\S]*Join-Path \$PSScriptRoot "gold-flow-backup\.ps1"/);
});

test("nightly copy on GOLD-SERVER: downloads each cloud backup it does not have through GitHub's signed address (without the key), skips expired ones and other files", { skip: !onWindows }, async () => {
  const gh = await fakeGitHub();
  const home = mkdtempSync(join(tmpdir(), "gf-nightly-"));
  const out = join(home, "backups");
  try {
    const setup = join(home, "setup.ps1");
    writeFileSync(setup, ["param([string]$Dir, [string]$Token)", "New-Item -ItemType Directory -Force $Dir | Out-Null", 'ConvertTo-SecureString $Token -AsPlainText -Force | ConvertFrom-SecureString | Set-Content (Join-Path $Dir "token.dat")'].join("\r\n"));
    await powershell(["-File", setup, join(home, "GoldFlowBackup"), fakeTokens.good]);
    writeFileSync(join(home, "GoldFlowBackup", "config.json"), JSON.stringify({ repo: "o/r", dir: out, api: gh.base }));
    await powershell(["-File", resolve("public/backup/gold-flow-backup.ps1"), "-Once"], { ...process.env, LOCALAPPDATA: home });
    assert.deepEqual(readFileSync(join(out, "gold-flow-backup-2026-10-31.zip")), BACKUP_ZIP);
    assert.ok(!existsSync(join(out, "gold-flow-backup-2026-10-20.zip")), "expired in the cloud — not downloaded");
    assert.ok(!gh.seen.some((s) => s.url.includes("/artifacts/5/")), "other artifacts are not backups");
    assert.match(readFileSync(join(out, "backup.log"), "utf8"), /ירד גיבוי 2026-10-31/);
    const blob = gh.seen.find((s) => s.url.startsWith("/blob/7"));
    assert.equal(blob?.auth, "", "the signed address gets no key");
  } finally {
    await gh.close();
  }
});

/** תיקיית בית מדומה של GOLD-SERVER: המפתח והגדרות הגיבוי; agent — גם סוכן הדפסה למשתמש הזה */
async function fakeServerHome(gh: { base: string }, agentToken = "") {
  const home = mkdtempSync(join(tmpdir(), "gf-report-"));
  const setup = join(home, "setup.ps1");
  writeFileSync(setup, ["param([string]$Dir, [string]$Token)", "New-Item -ItemType Directory -Force $Dir | Out-Null", 'ConvertTo-SecureString $Token -AsPlainText -Force | ConvertFrom-SecureString | Set-Content (Join-Path $Dir "token.dat")'].join("\r\n"));
  await powershell(["-File", setup, join(home, "GoldFlowBackup"), fakeTokens.good]);
  writeFileSync(join(home, "GoldFlowBackup", "config.json"), JSON.stringify({ repo: "o/r", dir: join(home, "backups"), api: gh.base }));
  if (agentToken) {
    mkdirSync(join(home, "NetivPrintAgent"));
    writeFileSync(join(home, "NetivPrintAgent", "config.json"), JSON.stringify({ server: gh.base, token: agentToken }));
  }
  return home;
}
const reportStatus = (home: string) => readFileSync(join(home, "GoldFlowBackup", "report-status.txt"), "utf8").replace(/^\uFEFF/, "").trim();

test("the site hears from the plant computer at once (owner 1.11: \"עדיין לא רואים את הגיבוי\" after pasting the key): a report before the downloads and one after them; -ReportOnly downloads nothing", { skip: !onWindows }, async () => {
  const gh = await fakeGitHub();
  try {
    const home = await fakeServerHome(gh, "npa_good");
    // ההתקנה: רק דיווח — המחשב מופיע, בלי שום הורדה
    await powershell(["-File", resolve("public/backup/gold-flow-backup.ps1"), "-ReportOnly"], { ...process.env, LOCALAPPDATA: home });
    assert.equal(gh.reports.length, 1, "reported at once");
    assert.equal(gh.reports[0]!.auth, "Bearer npa_good", "with the print agent's key");
    assert.deepEqual([gh.reports[0]!.body.kept, gh.reports[0]!.body.latestDay, gh.reports[0]!.body.error], [0, "", ""]);
    assert.ok(!gh.seen.some((s) => s.url.includes("/artifacts")), "-ReportOnly doesn't touch the backups");
    assert.equal(reportStatus(home), "ok");
    // ההורדה: דיווח לפניה, ועוד אחד אחריה עם מה שירד
    gh.reports.length = 0;
    gh.seen.length = 0;
    await powershell(["-File", resolve("public/backup/gold-flow-backup.ps1"), "-Once"], { ...process.env, LOCALAPPDATA: home });
    assert.deepEqual(gh.reports.map((r) => r.body.kept), [0, 1], "before the download and after it");
    assert.equal(gh.reports[1]!.body.latestDay, "2026-10-31");
    const order = gh.seen.map((s) => s.url);
    assert.ok(order.indexOf("/api/print-agent/backup") < order.findIndex((u) => u.startsWith("/repos/o/r/actions/artifacts?")), "the first report goes out before the backups are even listed");
  } finally {
    await gh.close();
  }
});

test("no print agent for this Windows user: the download still works and the reason is written down, not swallowed; a refused report says so too", { skip: !onWindows }, async () => {
  const gh = await fakeGitHub();
  try {
    const home = await fakeServerHome(gh);
    await powershell(["-File", resolve("public/backup/gold-flow-backup.ps1"), "-Once"], { ...process.env, LOCALAPPDATA: home, USERNAME: "otheruser" });
    assert.equal(gh.reports.length, 0);
    assert.equal(reportStatus(home), "no-agent");
    assert.deepEqual(readFileSync(join(home, "backups", "gold-flow-backup-2026-10-31.zip")), BACKUP_ZIP, "the copy itself doesn't depend on the agent");
    assert.match(readFileSync(join(home, "backups", "backup.log"), "utf8"), /סוכן ההדפסה לא מותקן למשתמש otheruser/);

    const refused = await fakeServerHome(gh, "npa_bad");
    await powershell(["-File", resolve("public/backup/gold-flow-backup.ps1"), "-ReportOnly"], { ...process.env, LOCALAPPDATA: refused });
    assert.match(reportStatus(refused), /^failed: .*401/);
    assert.match(readFileSync(join(refused, "backups", "backup.log"), "utf8"), /הדיווח לאתר נכשל/);
  } finally {
    await gh.close();
  }
});

// בעלים 4.11: הטוקן הודבק ב־GitHub עם שורות נוספות, הספרייה נפלה על כותרת לא חוקית, ובאותה ריצה גם המסד לא נשמר (ריצה 41801893930)
async function runBlobScript(token: string, actions = true) {
  const auth: string[] = [];
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    auth.push(String(req.headers.authorization ?? ""));
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ blobs: [], hasMore: false }));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const env: NodeJS.ProcessEnv = { ...process.env, BLOB_READ_WRITE_TOKEN: token, VERCEL_BLOB_API_URL: `http://127.0.0.1:${(server.address() as { port: number }).port}`, GITHUB_ACTIONS: actions ? "true" : "" };
  try {
    const out = await run(process.execPath, ["scripts/backup/blob-backup.mjs", mkdtempSync(join(tmpdir(), "gf-blob-"))], { env, timeout: 60_000 });
    return { ok: true, auth, stdout: out.stdout, stderr: out.stderr };
  } catch (e) {
    const failed = e as { stdout?: string; stderr?: string };
    return { ok: false, auth, stdout: failed.stdout ?? "", stderr: failed.stderr ?? "" };
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
  }
}

test("the files token is taken out of whatever was pasted in GitHub: extra lines, quotes or its name around it still work; something else is refused without printing it", async () => {
  const real = "vercel_blob_rw_StoreId123_SecretPart456";
  for (const pasted of [real, `${real}\n`, `${real}\n\nanother line`, `Read/Write token\n\n${real}`, `BLOB_READ_WRITE_TOKEN="${real}"\r\n`]) {
    const r = await runBlobScript(pasted);
    assert.equal(r.ok, true, `${JSON.stringify(pasted)}: ${r.stderr}`);
    assert.deepEqual(r.auth, [`Bearer ${real}`]);
    assert.match(r.stdout, /blob backup: 0 files/);
  }
  const junk = await runBlobScript("not a token\n\nat all");
  assert.equal(junk.ok, false);
  assert.deepEqual(junk.auth, [], "nothing goes out");
  assert.match(junk.stderr, /vercel_blob_rw_/, "says what it looks for");
  assert.ok(!(junk.stdout + junk.stderr).includes("not a token"), "what was pasted is not shown");
});

test("the files token is hidden in the GitHub log even when it was only part of a line, and is not printed on a person's own computer", async () => {
  const real = "vercel_blob_rw_StoreId123_SecretPart456";
  assert.ok((await runBlobScript(`name="${real}"`)).stdout.includes(`::add-mask::${real}`));
  assert.ok(!(await runBlobScript(real, false)).stdout.includes(real));
});

test("a problem with the files does not cost the night's database (run 41801893930): the backup is still saved, the run stays red so GitHub sends the mail, and the page records what was saved", () => {
  const at = (s: string) => workflow.indexOf(s);
  const files = workflow.slice(at("- name: Files (Vercel Blob)"), at("- name: Code"));
  assert.match(files, /id: files\b/);
  assert.match(files, /continue-on-error: true/);
  assert.match(workflow, /- uses: actions\/upload-artifact@v4\n\s+id: upload\n/);
  const failed = workflow.slice(at("- name: Files failed"), at("- name: Record in GOLD FLOW"));
  assert.ok(at("actions/upload-artifact") < at("- name: Files failed") && at("- name: Files failed") < at("- name: Record in GOLD FLOW"), "after the save, before the record");
  assert.match(failed, /if: steps\.files\.outcome == 'failure'/);
  assert.match(failed, /exit 1/);
  assert.ok(workflow.includes(`STATUS: \${{ job.status == 'success' && 'ok' || steps.size.outcome != 'failure' && steps.files.outcome == 'failure' && steps.upload.outcome == 'success' && 'no-files' || 'failed' }}`));
});

test("a night with the database and without the files is a backup: not 'wasn't backed up', says what is missing, can be restored; a later full backup clears it", async () => {
  const { backupWarnings } = await import("@/lib/mes/rules/backup-health");
  const now = new Date("2026-10-20T08:00:00Z");
  const copy = { computer: "GOLD-SERVER", reportedAt: "2026-10-19T21:50:00Z", latestDay: "2026-10-20", freeBytes: 200 * 1024 ** 3, error: "" };
  const partial = { day: "2026-10-20", madeAt: "2026-10-19T21:10:00Z", status: "no-files" };
  assert.deepEqual(backupWarnings([partial], [copy], now), ["הגיבוי של 2026-10-20: המסד נשמר, הקבצים לא. GitHub שלח מייל עם הפרטים"]);
  assert.deepEqual(backupWarnings([{ ...partial, madeAt: "2026-10-19T20:00:00Z" }, { day: "2026-10-20", madeAt: "2026-10-19T21:10:00Z", status: "ok" }], [copy], now), []);
  // ריצה שנכשלה אחרי לילה חלקי: עדיין נכשלה
  assert.ok(backupWarnings([partial, { day: "2026-10-20", madeAt: "2026-10-19T22:00:00Z", status: "failed" }], [copy], now).some((w) => /נכשל/.test(w)));

  const { raw, asUser } = await import("@/lib/db");
  const api = await import("@/lib/mes/api");
  const uid = `bp-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = (await api.bootstrap({ plantName: "מפעל גיבוי חלקי" })) as { ok: true; data: { plantId: string } };
  // the install's backups are the home plant's (core.homePlantId, multi-plant push 8.12): this test's plant is the install's first
  await raw(`update plants set created_at = (select min(created_at) from plants) - interval '1 second' where id = $1`, [p.data.plantId]);
  await raw(`delete from backup_runs`);
  await raw(`insert into backup_runs (id, day, made_at, status, db_bytes, run_url) values ('p-1', '2026-10-19', now() - interval '2 hours', 'no-files', 53517396, 'https://github.com/x/actions/runs/7'), ('p-0', '2026-10-18', now() - interval '3 hours', 'failed', 53000000, 'https://github.com/x/actions/runs/6')`);
  const status = (await api.backupStatus()) as { ok: true; data: import("@/lib/mes/api").BackupStatus };
  assert.deepEqual(status.data.runs.map((r) => [r.id, r.inCloud]), [["p-1", true], ["p-0", false]], "the night with the database is in the cloud, a failed run left nothing");
  assert.equal(((await api.setRestorePassword({ password: "zahav-2026!" } as never)) as { ok: boolean }).ok, true);
  const refused = (await api.restoreBackup({ id: "p-0", password: "zahav-2026!" } as never)) as { error?: string };
  assert.match(refused.error ?? "", /כבר לא בענן/);
  const partialRestore = (await api.restoreBackup({ id: "p-1", password: "zahav-2026!" } as never)) as { error?: string };
  assert.match(partialRestore.error ?? "", /חסר GITHUB_RESTORE_TOKEN/, "passes the check: stops only at the missing GitHub key of the test");
});

test("installer: reports first and tells what happened, then downloads in the background — it never waits silently on hundreds of MB", () => {
  const body = installer.slice(installer.indexOf("Register-ScheduledTask"));
  assert.ok(body.indexOf("-ReportOnly") > 0 && body.indexOf("-ReportOnly") < body.indexOf("Start-Process powershell.exe"), "report before the download");
  assert.match(body, /Start-Process powershell\.exe -WindowStyle Hidden[^\n]*"-Once"/);
  assert.ok(!/& powershell\.exe[^\n]*-Once/.test(body), "not a blocking download");
  assert.match(body, /Get-ReportNote \$status \$env:USERNAME/);
  assert.match(body, /\$note/);
});
