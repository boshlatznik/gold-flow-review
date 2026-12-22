// Audit 10.12.2026 follow-up (workstream 1): a cron step that throws is a 500 + an incident, never a silent 200 (#2 #4); ops-watch reports
// its heartbeat and its alerts to the site (#1 #3) and a key the site also watches is ONE incident; the backup watchdog looks at the last
// GOOD backup (#1: from 4.11 every run was "no-files"); delivery notes stuck in "sent" alert after 2 hours and go back to the queue after
// 3 (#15, the owner's yes 13.12 16:54). Nothing is really sent.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser, getSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as inc from "@/lib/incidents/incidents.server";
import { CronRun, handleIncidentPost } from "@/lib/incidents/cron-run";
import { opsKey, parseOpsInput } from "@/lib/incidents/ops-report.server";
import { AUTO_RESEND_TEXT, stuckSentTick } from "@/lib/mes/hash-stuck.server";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

inc.incidentDeps.mail = async () => {};
process.env.CRON_SECRET = "c".repeat(32);

async function plant(name: string) {
  const owner = `oi-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [owner, "בעלים", `${owner}@t.test`]);
  asUser(owner);
  return must(await api.bootstrap({ plantName: name })).plantId as string;
}

type Inc = { key: string; plant_id: string | null; status: string; severity: string; area: string; message: string; count: number };
const incidents = async () => (await raw(`select key, plant_id, status, severity, area, message, count from incidents order by key`)) as Inc[];
const one = async (key: string, plantId: string | null = null) => (await incidents()).find((i) => i.key === key && i.plant_id === plantId);

async function fresh() {
  await raw(`delete from incident_alerts`);
  await raw(`delete from incidents`);
  await raw(`delete from cron_heartbeats`);
}

test("audit #2 #4: a cron step that throws does not stop the next step, the run answers 500 with the failed step, the heartbeat says error", async () => {
  await fresh();
  const beats: { name: string; phase: string; error: string }[] = [];
  const beat = (async (name: string, phase: string, error = "") => void beats.push({ name, phase, error })) as unknown as Parameters<CronRun["end"]>[0];
  const run = new CronRun("meals-tick");
  const a = await run.step("broken", async () => { throw new Error("db timeout"); }, "fallback");
  const b = await run.step("next", async () => "ran", "no");
  assert.equal(a, "fallback");
  assert.equal(b, "ran", "the step after the failed one still runs");
  const res = await run.end(beat, { tick: 1 });
  assert.equal(res.status, 500, "before: 200 with the error swallowed in the body");
  const body = (await res.json()) as { ok: boolean; errors: { step: string; error: string }[] };
  assert.equal(body.ok, false);
  assert.deepEqual(body.errors.map((e) => e.step), ["broken"]);
  assert.deepEqual(beats, [{ name: "meals-tick", phase: "error", error: "broken: db timeout" }]);
  const i = await one("cron:meals-tick:broken");
  assert.ok(i, "the failed step is an incident");
  assert.equal(i!.area, "cron");
  assert.equal(i!.severity, "high");

  const good = new CronRun("nightly");
  await good.step("fine", async () => 1, 0);
  const ok = await good.end(beat, {});
  assert.equal(ok.status, 200);
  assert.equal(beats.at(-1)!.phase, "ok");
});

test("audit #1 #3: ops-watch beats and reports to the site; a key the site watches too is one incident; resolved closes it; no secret → 401", async () => {
  await fresh();
  const post = (body: unknown, secret = process.env.CRON_SECRET) =>
    handleIncidentPost(new Request("https://x.test/api/control/incident", { method: "POST", headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" }, body: JSON.stringify(body) }));
  assert.equal((await post({ beat: true }, "wrong")).status, 401);
  assert.equal((await incidents()).length, 0);

  assert.deepEqual(opsKey("cron:meals-tick"), { key: "cron:meals-tick", area: "cron" });
  assert.deepEqual(opsKey("backup:nightly"), { key: "backup:nightly", area: "backup" });
  assert.deepEqual(opsKey("job:hashSync"), { key: "job:hashSync", area: "hash" });
  assert.deepEqual(opsKey("production: main is red"), { key: "ops:production: main is red", area: "cron" });
  assert.equal(parseOpsInput({}), null);
  assert.equal(parseOpsInput({ alerts: [{ key: "", title: "x" }] }), null, "an alert with no key is dropped");

  // the site's own watchdog saw the stale meals-tick first
  const sql = await getSql();
  await inc.reportIncident({ area: "cron", kind: "cron-stale", severity: "critical", key: "cron:meals-tick", message: "meals-tick silent" }, { sql });
  const res = await post({
    beat: true,
    alerts: [
      { key: "cron:meals-tick", title: "Vercel cron /api/control/meals-tick: no heartbeat for 45 minutes", severity: "high" },
      { key: "production: ci on main is red", title: "production: ci on main is red", link: "https://github.com/x/actions/runs/1", severity: "critical" },
      { key: "workflow:Backup failed", title: "Backup failed", severity: "critical" },
    ],
  });
  assert.equal(res.status, 200);
  const hb = (await raw(`select name, last_ok_at from cron_heartbeats where name = 'ops-watch'`)) as { last_ok_at: string | null }[];
  assert.ok(hb[0]?.last_ok_at, "ops-watch's own heartbeat (meals-tick alerts when it is silent)");
  const all = await incidents();
  assert.equal(all.filter((i) => i.key === "cron:meals-tick").length, 1, "the same problem seen by both sides is one incident");
  assert.equal((await one("cron:meals-tick"))!.count, 2);
  assert.equal((await one("ops:production: ci on main is red"))!.severity, "critical");
  assert.equal((await one("workflow:Backup failed"))!.area, "backup");
  const fix = ((await raw(`select fix_hint from incidents where key = 'ops:production: ci on main is red'`)) as { fix_hint: string }[])[0]!.fix_hint;
  assert.doesNotMatch(fix, /\[link\]|https:/, "before: 'תיקון: [link]' in the owner's WhatsApp (the URL is scrubbed from the text)");

  const back = (await (await post({ resolved: ["production: ci on main is red"] })).json()) as { resolved: number };
  assert.equal(back.resolved, 1);
  assert.equal((await one("ops:production: ci on main is red"))!.status, "resolved");
});

test("audit #1: the backup watchdog alerts on the age of the last GOOD backup when the newer runs say no-files (4.11 → 13.12)", async () => {
  await fresh();
  const sql = await getSql();
  const now = new Date("2026-12-13T16:00:00Z");
  await raw(`delete from backup_runs`);
  await raw(
    `insert into backup_runs (id, day, made_at, status) values ('ok-1', '2026-11-04', '2026-11-04T01:00:00Z', 'ok'), ('nf-1', '2026-12-09', '2026-12-09T01:00:00Z', 'no-files')`,
  );
  await inc.watchBackups(sql, now);
  const i = await one("backup:nightly");
  assert.ok(i, "before: the newest run was 'no-files' (not 'failed') and 4 days old → no incident at all");
  assert.equal(i!.severity, "critical");
  assert.match(i!.message, /no-files/);

  await raw(`insert into backup_runs (id, day, made_at, status) values ('ok-2', '2026-12-13', '2026-12-13T15:01:00Z', 'ok')`);
  await inc.watchBackups(sql, now);
  assert.equal((await one("backup:nightly"))!.status, "resolved", "a good backup ends it");
  await raw(`delete from backup_runs`);
});

test("the owner 13.12: a GOLD FLOW Server pairing abandoned for a newer one on the same computer never alerts, and a no-hello alert ends once the server says hello", async () => {
  await fresh();
  const sql = await getSql();
  const plantId = await plant("מפעל שרת שלא אמר שלום");
  const now = new Date("2026-12-13T20:00:00Z");
  await raw(`delete from backup_runs`);
  const srv = (id: string, paired: string, hello: string | null) =>
    raw(
      `insert into servers (id, plant_id, kind, name, computer, public_key, paired_at, last_hello_at) values ('${id}', '${plantId}', 'plant', 'GOLD', 'GOLD-SERVER', 'k', '${paired}', ${hello ? `'${hello}'` : "null"})`,
    );
  await srv("srv-old", "2026-12-13T19:00:00Z", null);
  await srv("srv-new", "2026-12-13T19:05:00Z", "2026-12-13T19:55:00Z");
  await inc.watchBackups(sql, now);
  assert.equal(await one("server:no-hello:GOLD", plantId), undefined, "the abandoned pairing (the same computer said hello since) is no outage");

  await raw(`update servers set last_hello_at = null where id = 'srv-new'`);
  await raw(`delete from servers where id = 'srv-old'`);
  await inc.watchBackups(sql, now);
  assert.equal((await one("server:no-hello:GOLD", plantId))?.status, "open", "a server that really never said hello still alerts");

  await raw(`update servers set last_hello_at = '2026-12-13T20:01:00Z' where id = 'srv-new'`);
  await inc.watchBackups(sql, new Date("2026-12-13T20:05:00Z"));
  assert.equal((await one("server:no-hello:GOLD", plantId))?.status, "resolved", "its hello ends the alert (before: it stayed open and came back every half hour)");
  await raw(`delete from servers where plant_id = '${plantId}'`);
});

test("audit #15: a note stuck in 'sent' alerts after 2 hours, goes back to the queue after 3 (logged like a resend), at most 3 a day", async () => {
  await fresh();
  const sql = await getSql();
  const plantId = await plant("מפעל תעודות תקועות");
  const now = new Date("2026-12-13T12:00:00Z");
  const ago = (min: number) => new Date(now.getTime() - min * 60_000).toISOString();
  const note = async (doc: string, sentMin: number) => {
    const id = crypto.randomUUID();
    await raw(`insert into deliveries (id, plant_id, doc_no, customer, status, hash_status, hash_sent_at, hash_batch) values ($1, $2, $3, 'לקוח', 'issued', 'sent', $4, 'b1')`, [id, plantId, doc, ago(sentMin)]);
    return id;
  };
  const fresh1 = await note("26/S00001", 30);
  const late = await note("26/S00002", 150);
  const stuck = await note("26/S00003", 200);
  const limited = await note("26/S00004", 240);
  for (let k = 0; k < 3; k++) await raw(`insert into delivery_events (id, plant_id, delivery_id, action, detail, user_name, created_at) values ($1, $2, $3, 'חשבשבת', 'שליחה חוזרת לחשבשבת: ידני', 'הבעלים', $4)`, [crypto.randomUUID(), plantId, limited, ago(60 * (k + 1))]);

  await stuckSentTick(sql, now);
  const st = async (id: string) => ((await raw(`select hash_status, hash_sent_at from deliveries where id = $1`, [id])) as { hash_status: string; hash_sent_at: string | null }[])[0]!;
  assert.equal((await st(fresh1)).hash_status, "sent", "30 minutes is normal");
  assert.equal((await st(late)).hash_status, "sent", "2.5 hours: an alert, no reset yet");
  assert.equal((await st(stuck)).hash_status, "", "before: stuck in sent for ever");
  assert.equal((await st(stuck)).hash_sent_at, null);
  assert.equal((await st(limited)).hash_status, "sent", "3 resends today already: left for a person");
  const ev = (await raw(`select detail from delivery_events where delivery_id = $1`, [stuck])) as { detail: string }[];
  assert.deepEqual(ev.map((e) => e.detail), [AUTO_RESEND_TEXT]);
  const i = await one("hash:stuck-sent", plantId);
  assert.ok(i);
  assert.equal(i!.severity, "high");
  assert.match(i!.message, /26\/S00002/);
  assert.match(i!.message, /1 הוחזרו לתור/);

  // the agent answers every note: the incident is over
  await raw(`update deliveries set hash_status = 'imported', hash_doc_id = 1 where plant_id = $1`, [plantId]);
  await stuckSentTick(sql, new Date(now.getTime() + 60_000));
  assert.equal((await one("hash:stuck-sent", plantId))!.status, "resolved");
});

test("audit #26: the Hashavshevet report reads a note's number inside the plant that reported it", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync("src/lib/mes/hash-sync.server.ts", "utf8");
  assert.doesNotMatch(src, /from deliveries where id = \$\{id\}/, "before: select doc_no from deliveries where id = ${id} (any plant)");
});

test("audit #9: a signature link the worker could not send goes back to the office (the notes' log + one task), never to the meals owner", async () => {
  await fresh();
  const sql = await getSql();
  const plantId = await plant("מפעל חתימות");
  const { onJobResult, expireStaleJobs } = await import("@/modules/meals/server/automation.server");
  const now = new Date("2026-12-14T10:00:00+02:00");
  const note = crypto.randomUUID();
  await raw(`insert into deliveries (id, plant_id, doc_no, customer, status) values ($1, $2, '26/W00001', 'לקוח חותם', 'issued')`, [note, plantId]);
  const link = crypto.randomUUID();
  await raw(`insert into wa_sign_links (id, plant_id, customer, contact_id, signer_name, token_hash, expires_at) values ($1, $2, 'לקוח חותם', 'c1', 'דנה', $3, now() + interval '1 day')`, [link, plantId, `h-${link}`]);
  await raw(`insert into wa_sign_events (id, plant_id, link_id, action, detail) values ($1, $2, $3, 'send', $4::jsonb)`, [crypto.randomUUID(), plantId, link, JSON.stringify({ notes: [note] })]);
  const job = crypto.randomUUID();
  await raw(`insert into meal_wa_jobs (id, plant_id, kind, chat, body, idem, dry_run, created_at, status, attempts) values ($1, $2, 'send_text', '972541234567@c.us', 'חתמו', $3, false, $4, 'taken', 1)`, [job, plantId, `wsign:${link}`, now.toISOString()]);
  const j = { id: job, plant_id: plantId, kind: "send_text", chat: "972541234567@c.us", idem: `wsign:${link}` };
  await onJobResult(sql, { ...j, attempts: 1 }, false, "", "not a WhatsApp number", now);
  assert.equal(((await raw(`select status from meal_wa_jobs where id = $1`, [job])) as { status: string }[])[0]!.status, "pending", "one retry first");
  await onJobResult(sql, { ...j, attempts: 2 }, false, "", "not a WhatsApp number", now);
  const log = (await raw(`select detail from delivery_events where delivery_id = $1`, [note])) as { detail: string }[];
  assert.equal(log.length, 1, "before: nothing on the note");
  assert.match(log[0]!.detail, /לא נשלח ל־דנה: not a WhatsApp number/);
  const tasks = (await raw(`select title, assignee_role from tasks where plant_id = $1 and rule_id = $2`, [plantId, `wsign-failed:${link}`])) as { title: string; assignee_role: string }[];
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0]!.assignee_role, "admin");
  const meals = (await raw(`select action from meal_auto_actions where plant_id = $1 and action like '%wsign%'`, [plantId])) as unknown[];
  assert.equal(meals.length, 0, "before: 'ההודעה ל… לא יצאה' went to the meals bot's owner");
  assert.equal(((await raw(`select count(*)::int as n from wa_sign_events where link_id = $1 and action = 'send_failed'`, [link])) as { n: number }[])[0]!.n, 1);

  // the same link expiring in the queue: the same office path, the task is not doubled
  await raw(`update meal_wa_jobs set status = 'pending', created_at = $2 where id = $1`, [job, new Date(now.getTime() - 3 * 3_600_000).toISOString()]);
  await expireStaleJobs(sql, now);
  assert.equal(((await raw(`select count(*)::int as n from tasks where plant_id = $1 and rule_id = $2`, [plantId, `wsign-failed:${link}`])) as { n: number }[])[0]!.n, 1);
  assert.equal(((await raw(`select count(*)::int as n from delivery_events where delivery_id = $1`, [note])) as { n: number }[])[0]!.n, 2);
});

test("audit #8: an owner notice is not 'sent' before it is: a mail that fails gives the claim back, no channel → a task and an incident; a WhatsApp that fails → an incident", async () => {
  await fresh();
  const sql = await getSql();
  const plantId = await plant("מפעל הודעות לבעלים");
  const m = await import("@/modules/meals/server/automation.server");
  const now = new Date("2026-12-14T09:00:00+02:00");
  const day = "2026-12-14";
  const base = { ...(await m.autoSettings(sql, plantId)), dryRun: false, ownerChat: "", relaySeenAt: "" };
  const claimed = async (key: string) => ((await raw(`select count(*)::int as n from meal_auto_actions where plant_id = $1 and ref = $2 and action = $3`, [plantId, day, `owner:${key}`])) as { n: number }[])[0]!.n;

  // a mail address but no outbox: the mail throws
  await m.notifyOwner(sql, { ...base, ownerEmail: "owner@t.test" }, day, "fax-fail", "הפקס לא יצא", now);
  assert.equal(await claimed("fax-fail"), 0, "before: claimed as sent, never tried again");
  assert.equal((await one("meals:owner-notice-lost", plantId))?.severity, "normal", "a milestone with no channel: the screen, not a WhatsApp");

  // no chat, no address
  const prev = process.env.MEALS_ALERT_EMAIL;
  delete process.env.MEALS_ALERT_EMAIL;
  try {
    await m.notifyOwner(sql, { ...base, ownerEmail: "" }, day, "order-late", "ההזמנה לא נשלחה", now);
  } finally {
    if (prev !== undefined) process.env.MEALS_ALERT_EMAIL = prev;
  }
  assert.equal(await claimed("order-late"), 1, "kept: no channel will appear by itself, the task says what to set");
  const task = (await raw(`select description from tasks where plant_id = $1 and rule_id = $2`, [plantId, `meals-owner-lost:${day}`])) as { description: string }[];
  assert.equal(task.length, 1, "before: only a console line");
  assert.match(task[0]!.description, /ההזמנה לא נשלחה/);

  // a notice queued to WhatsApp that failed after its retry
  const job = crypto.randomUUID();
  await raw(`insert into meal_wa_jobs (id, plant_id, kind, chat, body, idem, dry_run, created_at, status, attempts) values ($1, $2, 'send_text', 'owner@c.us', 'התפריט לא נקרא', $3, false, $4, 'taken', 2)`, [job, plantId, `owner:photo-ai:${day}`, now.toISOString()]);
  await raw(`delete from incidents`);
  await m.onJobResult(sql, { id: job, plant_id: plantId, kind: "send_text", chat: "owner@c.us", idem: `owner:photo-ai:${day}`, attempts: 2 }, false, "", "chat not found", now);
  const lost = await one("meals:owner-notice-lost", plantId);
  assert.ok(lost, "before: an owner notice that failed was dropped in silence");
  assert.match(lost!.message, /התפריט לא נקרא/);
  assert.equal(lost!.severity, "high", "a failure notice (the menu photo was not read) is high: the owner's WhatsApp");
});

test("audit #19: notify — an open fault that reaches nobody, and the module's WhatsApp messages that failed, are incidents of the plant", async () => {
  await fresh();
  const sql = await getSql();
  const plantId = await plant("מפעל התראות");
  const { reachIncidents } = await import("@/modules/notify/server/notify.server");
  const now = new Date("2026-12-14T10:00:00+02:00");
  const fault = { id: "e1", category: "fault", state: "open", label: "מכונה 3 עצרה" };
  await reachIncidents(sql, plantId, [fault], [{ category: "approval" }], now);
  const nobody = await one("notify:no-recipient", plantId);
  assert.ok(nobody, "before: no row anywhere");
  assert.equal(nobody!.severity, "high");
  assert.match(nobody!.message, /מכונה 3 עצרה/);
  await reachIncidents(sql, plantId, [fault], [{ category: "fault" }], now);
  assert.equal((await one("notify:no-recipient", plantId))!.status, "resolved");

  await raw(`insert into meal_wa_jobs (id, plant_id, kind, chat, body, idem, dry_run, created_at, status, done_at, error) values ($1, $2, 'send_text', 'x@c.us', 'תקלה', 'ntf:abc', false, $3, 'failed', $3, 'chat not found')`, [crypto.randomUUID(), plantId, now.toISOString()]);
  await reachIncidents(sql, plantId, [], [], now);
  assert.match((await one("notify:failed", plantId))!.message, /chat not found/);
  await reachIncidents(sql, plantId, [], [], new Date(now.getTime() + 2 * 86_400_000));
  assert.equal((await one("notify:failed", plantId))!.status, "resolved");
});

test("audit #7: GOLD-SERVER's host put the previous version back: its WhatsApp module says it on the jobs poll and the site opens an incident", async () => {
  await fresh();
  const token = "r".repeat(40);
  process.env.MEALS_WA_RELAY_TOKEN = token;
  const { handleMealsRelay } = await import("@/modules/meals/server/relay.server");
  const poll = (q: string) => handleMealsRelay(new Request(`http://x/api/meals-relay/jobs?wa=ready&worker=gold-server&v=1.3.0${q}`, { headers: { authorization: `Bearer ${token}` } }), "jobs", new Date("2026-12-14T10:00:00+02:00"));
  assert.equal((await poll("")).status, 200);
  assert.equal((await incidents()).filter((i) => i.key.startsWith("agent:rollback")).length, 0);
  assert.equal((await poll("&held=1.3.1&heldWhy=exited twice within 10 minutes")).status, 200);
  const i = (await incidents()).find((x) => x.key === "agent:rollback:host:gold-server");
  assert.ok(i, "before: host-agent.ps1 only wrote it to its own log on GOLD-SERVER");
  assert.equal(i!.severity, "high");
  assert.equal(i!.area, "agents");
  assert.match(i!.message, /1\.3\.1/);
});
