// תיבת ההזמנות נעצרה 10 ימים בלי שאיש ידע (7.11–18.11.2026): המשיכה רצה רק מהפנייה של הסוכן ב־GOLD-SERVER.
// עכשיו: cron משלה (/api/control/mail-pull), משיכה מוצלחת נרשמת (last_ok_pull_at), משיכה לא נקטעת באמצע,
// ו־2 שעות בלי משיכה מוצלחת בשעות העבודה (22.11.2026: הוחמר מ־3) = משימה לבעלים, אחת לתיבה ביום, שנסגרת כשהמשיכה חוזרת.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser, getSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { pullGmail, setInboxOpener, type InboxClient } from "@/lib/mes/mail/gmail.server";
import { checkStaleMailboxes } from "@/lib/mes/mail/stale-alert.server";
import { cronMailPull } from "@/lib/mes/mail/cron-pull.server";
import { inMailAlertHours, mailPullStale, MAIL_STALE_HOURS } from "@/lib/mes/rules/mail-stale";
import { israelInstant } from "@/lib/mes/rules/dates";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const APP_PASS = "abcdefghijklmnop";
let failLogin = false;
const empty: InboxClient = {
  uidValidity: 3,
  async listNew() {
    return [];
  },
  async fetch() {
    throw new Error("none");
  },
  async label() {},
  async findUid() {
    return null;
  },
  async trash() {},
  async close() {},
};
setInboxOpener(async () => {
  if (failLogin) throw new Error("[AUTHENTICATIONFAILED] Invalid credentials (Failure)");
  return empty;
});

async function plant(name: string) {
  const uid = `mh-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: name }));
  must(await api.connectGmail({ address: "user4@example.com", password: APP_PASS }));
  return p.plantId as string;
}

// ראשון 22.11.2026 10:00 בישראל; שישי 27.11 10:00; ראשון 06:30
const SUNDAY_10 = israelInstant("2026-11-22", 10 * 60);
const FRIDAY_10 = israelInstant("2026-11-27", 10 * 60);
const SUNDAY_0630 = israelInstant("2026-11-22", 6 * 60 + 30);
const hoursBefore = (at: Date, h: number) => new Date(at.getTime() - h * 3_600_000);

const FRIDAY_1330 = israelInstant("2026-11-27", 13 * 60 + 30);

test("mail stale rule: Sun–Thu 07:00–19:00 and Friday 07:00–13:00 Israel, never Saturday, and only past 2 hours without a successful pull", () => {
  assert.equal(MAIL_STALE_HOURS, 2);
  assert.equal(inMailAlertHours(SUNDAY_10), true);
  assert.equal(inMailAlertHours(FRIDAY_10), true, "Friday morning is in the window (owner 22.11)");
  assert.equal(inMailAlertHours(israelInstant("2026-11-27", 6 * 60 + 59)), false, "Friday before 07:00");
  assert.equal(inMailAlertHours(israelInstant("2026-11-27", 12 * 60 + 59)), true, "Friday 12:59");
  assert.equal(inMailAlertHours(israelInstant("2026-11-27", 13 * 60)), false, "Friday 13:00");
  assert.equal(inMailAlertHours(israelInstant("2026-11-28", 10 * 60)), false, "Saturday never");
  assert.equal(inMailAlertHours(israelInstant("2026-11-28", 18 * 60)), false, "Saturday evening never");
  assert.equal(inMailAlertHours(SUNDAY_0630), false, "before 07:00");
  assert.equal(inMailAlertHours(israelInstant("2026-11-26", 18 * 60 + 59)), true, "Thursday 18:59");
  assert.equal(inMailAlertHours(israelInstant("2026-11-26", 19 * 60)), false, "Thursday 19:00");
  assert.equal(mailPullStale(SUNDAY_10, hoursBefore(SUNDAY_10, 1.9), null), false);
  assert.equal(mailPullStale(SUNDAY_10, hoursBefore(SUNDAY_10, 2.1), null), true);
  assert.equal(mailPullStale(FRIDAY_10, hoursBefore(FRIDAY_10, 30), null), true, "Friday morning raises like any working hour");
  assert.equal(mailPullStale(FRIDAY_1330, hoursBefore(FRIDAY_1330, 30), null), false, "not raised outside the window");
  assert.equal(mailPullStale(israelInstant("2026-11-28", 10 * 60), hoursBefore(israelInstant("2026-11-28", 10 * 60), 30), null), false, "Saturday: never");
  assert.equal(mailPullStale(SUNDAY_10, null, hoursBefore(SUNDAY_10, 1)), false, "just connected");
  assert.equal(mailPullStale(SUNDAY_10, null, hoursBefore(SUNDAY_10, 5)), true, "connected 5 hours ago and never pulled");
});

test("mail stale alert: one owner task per mailbox per day, none outside work hours, closed by the next successful pull", async () => {
  const plantId = await plant("מפעל תיבה תקועה");
  const sql = await getSql();
  // המשיכה המוצלחת האחרונה: 4 שעות לפני ראשון 10:00
  await raw(`update mailboxes set last_ok_pull_at = $2, created_at = $3, last_test_at = $3, last_error = 'Invalid credentials' where plant_id = $1 and source = 'gmail'`, [
    plantId,
    hoursBefore(SUNDAY_10, 4).toISOString(),
    hoursBefore(SUNDAY_10, 48).toISOString(),
  ]);
  assert.equal(await checkStaleMailboxes(sql, plantId, { force: true, now: FRIDAY_1330 }), 0, "Friday after 13:00: nothing");
  assert.equal(await checkStaleMailboxes(sql, plantId, { force: true, now: SUNDAY_10 }), 1);
  assert.equal(await checkStaleMailboxes(sql, plantId, { force: true, now: new Date(SUNDAY_10.getTime() + 3_600_000) }), 0, "one a day");
  const tasks = (await raw(`select id, title, description, assignee_role, priority, status from tasks where plant_id = $1 and title like 'תיבת ההזמנות%'`, [plantId])) as any[];
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].assignee_role, "owner");
  assert.equal(tasks[0].priority, "high");
  assert.match(tasks[0].title, /orders@gmail\.com לא נמשכת/);
  assert.match(tasks[0].description, /Invalid credentials/);
  assert.match(tasks[0].description, /החלפת סיסמה \/ תיבה/);
  // המשיכה חוזרת: המשימה נסגרת
  const res = await pullGmail(plantId, { force: true });
  assert.equal(res.error, "");
  const after = (await raw(`select status, done_at from tasks where id = $1`, [tasks[0].id]))[0] as any;
  assert.equal(after.status, "done");
  assert.ok(after.done_at);
  const box = (await raw(`select last_ok_pull_at, stale_task_id from mailboxes where plant_id = $1 and source = 'gmail'`, [plantId]))[0] as any;
  assert.ok(box.last_ok_pull_at, "a successful pull is recorded");
  assert.equal(box.stale_task_id, null);
  const status = must(await api.gmailStatus());
  assert.ok(status.lastOkPullAt, "the screen gets the last successful pull");
});

test("a failed login is not a successful pull: last_ok_pull_at stays, the error is kept and logged", async () => {
  const plantId = await plant("מפעל סיסמה שבוטלה");
  must(await api.pullGmailNow());
  const first = ((await raw(`select last_ok_pull_at from mailboxes where plant_id = $1 and source = 'gmail'`, [plantId]))[0] as any).last_ok_pull_at;
  assert.ok(first);
  failLogin = true;
  try {
    const res = await pullGmail(plantId, { force: true });
    assert.match(res.error, /Invalid credentials/);
    const row = (await raw(`select last_ok_pull_at, last_pull_at, last_error from mailboxes where plant_id = $1 and source = 'gmail'`, [plantId]))[0] as any;
    assert.equal(String(row.last_ok_pull_at), String(first), "unchanged by a failed pull");
    assert.match(row.last_error, /Invalid credentials/);
  } finally {
    failLogin = false;
  }
});

test("a pull past its time budget stops starting messages, keeps the backlog and still records itself (it used to be cut off by the 300 s limit and record nothing)", async () => {
  const plantId = await plant("מפעל משיכה ארוכה");
  const listed: number[] = [];
  setInboxOpener(async () => ({ ...empty, async listNew() { listed.push(1); return [1, 2, 3]; } }));
  try {
    const res = await pullGmail(plantId, { force: true, budgetMs: -1 });
    assert.equal(res.read, 0, "no message started after the budget");
    const row = (await raw(`select pull_backlog, pull_started_at, last_ok_pull_at, last_uid from mailboxes where plant_id = $1 and source = 'gmail'`, [plantId]))[0] as any;
    assert.equal(row.pull_backlog, true, "the next pull comes in 2 minutes");
    assert.equal(row.pull_started_at, null, "released");
    assert.ok(row.last_ok_pull_at);
    assert.equal(Number(row.last_uid), 0, "nothing skipped");
  } finally {
    setInboxOpener(async () => (failLogin ? Promise.reject(new Error("x")) : empty));
  }
});

test("the cron pulls every connected Gmail box without the GOLD-SERVER agent, only when due", async () => {
  const plantId = await plant("מפעל cron");
  await raw(`update mailboxes set last_pull_at = now() - interval '2 hours', last_ok_pull_at = null where plant_id = $1 and source = 'gmail'`, [plantId]);
  const out = await cronMailPull();
  const mine = out.find((p) => p.plantId === plantId);
  assert.ok(mine, "the plant is in the cron run");
  assert.equal(mine!.ran, true, "an hour passed: pulled");
  const again = (await cronMailPull()).find((p) => p.plantId === plantId);
  assert.equal(again!.ran, false, "pulled a moment ago: not due");
  const row = (await raw(`select last_ok_pull_at from mailboxes where plant_id = $1 and source = 'gmail'`, [plantId]))[0] as any;
  assert.ok(row.last_ok_pull_at);
});

test("mail stale alert: the day's mark and the owner's task land together (audit 10.12 #26): a failed task insert leaves the day unmarked, and the next check raises it", async () => {
  const plantId = await plant("מפעל תיבה בלי משימה");
  const sql = await getSql();
  await raw(`update mailboxes set last_ok_pull_at = $2, created_at = $3, last_test_at = $3 where plant_id = $1 and source = 'gmail'`, [plantId, hoursBefore(SUNDAY_10, 4).toISOString(), hoursBefore(SUNDAY_10, 48).toISOString()]);
  await raw(`create or replace function _fail_stale_task() returns trigger language plpgsql as $$ begin if new.title like 'תיבת ההזמנות%' then raise exception 'tasks down (injected)'; end if; return new; end $$`);
  await raw(`create trigger _fail_stale_task before insert on tasks for each row execute function _fail_stale_task()`);
  try {
    await assert.rejects(checkStaleMailboxes(sql, plantId, { force: true, now: SUNDAY_10 }), /tasks down/);
  } finally {
    await raw(`drop trigger _fail_stale_task on tasks`);
  }
  const box = (await raw(`select stale_alert_day, stale_task_id from mailboxes where plant_id = $1 and source = 'gmail'`, [plantId]))[0] as { stale_alert_day: string | null; stale_task_id: string | null };
  assert.deepEqual(box, { stale_alert_day: null, stale_task_id: null }, "not marked 'alerted' without a task");
  assert.equal(await checkStaleMailboxes(sql, plantId, { force: true, now: new Date(SUNDAY_10.getTime() + 600_000) }), 1, "the next check opens it the same day");
  assert.equal(((await raw(`select count(*)::int as n from tasks where plant_id = $1 and title like 'תיבת ההזמנות%'`, [plantId]))[0] as { n: number }).n, 1);
});
