// התראה כשהאתר נופל (בעלים, 25.10.2026): /api/health + השומר ב־GOLD-SERVER (public/monitor).
// 14.10 האתר נפל (מכסת Neon) ואף אחד לא ידע עד שהעובדים לא הצליחו לעבוד.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { raw } from "@/lib/db";
import { checkHealth, jobAges } from "@/lib/mes/health.server";

const wedMorning = new Date("2026-10-14T07:00:00Z"); // ד׳ 10:00 בישראל
const wedNight = new Date("2026-10-14T21:30:00Z"); // 00:30 בלילה

test("health: in work hours it checks the database; at night it answers without touching it, so Neon can sleep", async () => {
  let pinged = 0;
  const ping = async () => void pinged++;
  const none = { mailPull: null, printAgent: null, hashSync: null, mealsRelay: null, mealsPending: 0 };
  assert.deepEqual(await checkHealth(wedMorning, ping, async () => none), { ok: true, db: "ok", at: wedMorning.toISOString(), jobs: none });
  assert.equal(pinged, 1);
  assert.deepEqual(await checkHealth(wedNight, ping), { ok: true, db: "skipped", at: wedNight.toISOString() });
  assert.equal(pinged, 1, "no database call at night");
  // the real database (PGlite in tests) answers
  assert.equal((await checkHealth(wedMorning)).db, "ok");
});

test("health: job heartbeats come out as ages in minutes only; a failing age query never turns the site red; none at night", async () => {
  const ages = { mailPull: 12, printAgent: 3, hashSync: null, mealsRelay: 4, mealsPending: 0 };
  assert.deepEqual((await checkHealth(wedMorning, async () => {}, async () => ages)).jobs, ages);
  const broken = await checkHealth(wedMorning, async () => {}, async () => {
    throw new Error("boom");
  });
  assert.deepEqual(broken, { ok: true, db: "ok", at: wedMorning.toISOString() });
  assert.equal((await checkHealth(wedNight, async () => {}, async () => ages)).jobs, undefined, "night: the database stays asleep");
  // the real queries run on the schema (PGlite): nothing connected yet = no ages
  assert.deepEqual(await jobAges(), { mailPull: null, printAgent: null, printAgentStale: null, hashSync: null, hashQuery: null, mealsRelay: null, mealsPending: 0, nightly: null, mealsTick: null, backup: null, localBackup: null, stuckSent: 0 });
  // meals jobs pending over 10 minutes (an old one counts; a fresh one and a taken one do not)
  const pid = `mr-${crypto.randomUUID().slice(0, 6)}`;
  await raw(`insert into plants (id, name) values ($1, 'm')`, [pid]);
  for (const [id, status, min] of [["j1", "pending", 30], ["j2", "pending", 2], ["j3", "taken", 60]] as const) {
    await raw(`insert into meal_wa_jobs (id, plant_id, kind, chat, idem, status, created_at) values ($1, $2, 'send_text', 'c', $1, $3, now() - ($4 || ' minutes')::interval)`, [id, pid, status, String(min)]);
  }
  assert.equal((await jobAges()).mealsPending, 1);
});

test("health: a database failure is 'down' with only the kind of failure — no connection details", async () => {
  const quota = await checkHealth(wedMorning, async () => {
    throw new Error("Your account or project has exceeded the compute time quota. postgres://user:user90@example.com/db");
  });
  assert.deepEqual(quota, { ok: false, db: "down", at: wedMorning.toISOString(), error: "quota" });
  const refused = await checkHealth(wedMorning, async () => {
    throw new Error("connect ECONNREFUSED 10.20.30.1:5432");
  });
  assert.equal(refused.error, "connect");
  assert.ok(!JSON.stringify(refused).includes("10.20.30.1"));
});

test("the monitor on GOLD-SERVER: checks /api/health every 2 minutes, alerts after 2 failures, repeats every 30 min, says when it is back, keeps quiet without internet", () => {
  const script = readFileSync("public/monitor/gold-flow-monitor.ps1", "utf8");
  const install = readFileSync("public/monitor/install-monitor.ps1", "utf8");
  for (const [name, text] of [["gold-flow-monitor.ps1", script], ["install-monitor.ps1", install]] as const) {
    assert.equal(text.charCodeAt(0), 0xfeff, `${name}: BOM for Hebrew in PowerShell 5.1`);
  }
  assert.ok(script.includes('"$($Config.site)/api/health"'));
  assert.match(script, /\$FailuresToAlert = 2/);
  assert.match(script, /\$RepeatMinutes = 30/);
  assert.ok(script.includes("GOLD FLOW חזר לעבוד"));
  assert.ok(script.includes("Test-Internet"), "no alert storm when the plant itself is offline");
  assert.ok(script.includes("https://ntfy.sh/"));
  assert.match(install, /-RepetitionInterval \(New-TimeSpan -Minutes 2\)/);
  assert.ok(install.includes("if (Test-Path $configPath)"), "reinstall keeps the same channel — phones stay subscribed");
  assert.ok(!/neon\.tech|DATABASE_URL|token/i.test(script), "the monitor holds no keys");
  // בעלים, 25.10: קובץ אחד מספיק — בלי ה־ps1 לידו, ה־cmd מוריד אותו מהאתר
  const cmd = readFileSync("public/monitor/install-monitor.cmd", "utf8");
  assert.ok(cmd.includes('if not exist "%PS1%"'));
  assert.ok(cmd.includes("https://gold-mes.vercel.app/monitor/install-monitor.ps1"));
});

test("audit 10.12 #3: off hours the heartbeats are read only when ops-watch asks (?jobs=1), marked offHours; a slow read answers jobs 'timeout'", async () => {
  const ages = { mailPull: 12, printAgent: 3, hashSync: null, mealsRelay: 4, mealsPending: 0 };
  let pinged = 0;
  const ping = async () => void pinged++;
  assert.deepEqual(await checkHealth(wedNight, ping, async () => ages), { ok: true, db: "skipped", at: wedNight.toISOString() }, "the monitor every 2 minutes: Neon sleeps");
  assert.equal(pinged, 0);
  assert.deepEqual(await checkHealth(wedNight, ping, async () => ages, true), { ok: true, db: "ok", at: wedNight.toISOString(), jobs: ages, offHours: true });
  const slow = await checkHealth(wedMorning, async () => {}, () => new Promise(() => {}));
  assert.equal(slow.jobs, "timeout");
  assert.equal(slow.ok, true, "a slow heartbeat read never turns the site red");
});

test("audit 10.12 #1 #14 #15 #23: per-agent print age (not max), a disconnected Gmail box, the last OK backup, local copies, crons and stuck notes", async () => {
  const pid = `ja-${crypto.randomUUID().slice(0, 6)}`;
  await raw(`insert into plants (id, name) values ($1, 'ja')`, [pid]);
  // two main print agents: one alive, one dead 90 minutes. max(last_seen) said "3"; the oldest active one says 90
  await raw(`insert into print_agents (id, plant_id, name, token_hash, last_seen) values ($1, $2, 'PACK', $3, now() - interval '3 minutes'), ($4, $2, 'OFFICE', $5, now() - interval '90 minutes')`, [`a-${pid}`, pid, `h1-${pid}`, `b-${pid}`, `h2-${pid}`]);
  // a Gmail box that is not connected: "disconnected", not null
  await raw(`insert into mailboxes (id, plant_id, user_id, address, source, status) values ($1, $2, 'u', 'orders@ja.test', 'gmail', 'disconnected')`, [`m-${pid}`, pid]);
  // the last run had no files; the last OK one is 30 hours old (4.11–13.12: every run was "no-files" and nothing said so)
  await raw(`insert into backup_runs (id, day, made_at, status, db_bytes, code_bytes, run_url) values ('ja-ok', '2026-12-12', now() - interval '30 hours', 'ok', 1, 0, ''), ('ja-nf', '2026-12-13', now() - interval '2 hours', 'no-files', 1, 0, '')`);
  await raw(`insert into backup_copies (agent_id, plant_id, computer, latest_day) values ($1, $2, 'GOLD-SERVER', to_char(now() - interval '3 days', 'YYYY-MM-DD'))`, [`a-${pid}`, pid]);
  await raw(`insert into cron_heartbeats (name, last_start_at, last_ok_at) values ('nightly', now() - interval '27 hours', now() - interval '27 hours'), ('meals-tick', now() - interval '6 minutes', now() - interval '6 minutes')`);
  // notes sent to Hashavshevet: one 3 hours ago with no answer, one a minute ago, one imported
  await raw(`insert into deliveries (id, plant_id, doc_no, customer, status, hash_sent_at, hash_status) values ($1, $2, '26/M90001', 'c', 'issued', now() - interval '3 hours', 'sent'), ($3, $2, '26/M90002', 'c', 'issued', now() - interval '1 minute', 'sent')`, [`d1-${pid}`, pid, `d2-${pid}`]);
  await raw(`insert into deliveries (id, plant_id, doc_no, customer, status, hash_sent_at, hash_status, hash_doc_id) values ($1, $2, '26/M90003', 'c', 'issued', now() - interval '5 hours', 'imported', 7)`, [`d3-${pid}`, pid]);
  try {
    const a = await jobAges();
    // 13.12 19:31: the 30-minute rule on the OLDEST agent alerted every evening (an office PC off at 17:00). Printing works when one answers
    assert.equal(a.printAgent, 3, "printing works: the freshest agent");
    assert.ok(a.printAgentStale !== null && a.printAgentStale >= 89, `the silent agent shows on its own (${a.printAgentStale})`);
    assert.deepEqual(Object.keys(a.printAgents ?? {}).sort(), ["OFFICE", "PACK"]);
    assert.equal(a.mailPull, "disconnected");
    assert.ok(a.backup !== null && a.backup !== undefined && a.backup >= 30 * 60 - 1 && a.backup <= 30 * 60 + 1, `the last OK backup, not the last run (${a.backup})`);
    assert.ok((a.localBackup ?? 0) > 36 * 60, "the local copy is days old");
    assert.ok((a.nightly ?? 0) >= 27 * 60 - 1);
    assert.equal(a.mealsTick, 6);
    assert.equal(a.stuckSent, 1, "only the note sent 3 hours ago with no answer");
  } finally {
    await raw(`delete from deliveries where plant_id = $1`, [pid]);
    await raw(`delete from backup_copies where plant_id = $1`, [pid]);
    await raw(`delete from backup_runs where id in ('ja-ok', 'ja-nf')`);
    await raw(`delete from cron_heartbeats`);
    await raw(`delete from mailboxes where plant_id = $1`, [pid]);
    await raw(`delete from print_agents where plant_id = $1`, [pid]);
  }
});
