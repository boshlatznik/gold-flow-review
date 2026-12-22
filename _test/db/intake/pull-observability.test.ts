// תצפית על משיכת המיילים (22.11.2026): בייצור אחרי 18:10 לא נראתה שום פעילות של /api/control/mail-pull, ולא היה אפשר להבדיל "עוד לא בשלה" מ"תקועה".
// 1. כל הרצה של ה־cron כותבת שורת יומן אחת מובנית: not-due (running / interval) · pulled (כמה) · error (מה, בלי סיסמה) · no-mailbox.
// 2. last_ok_pull_at מתקדם רק במשיכה שהגיעה לסוף הרשימה — לא בכניסה שנכשלה ולא בקריאת רשימה שנפלה.
// 3. 2 שעות בלי משיכה מוצלחת, ראשון–חמישי 07:00–19:00 (שעון ישראל): פס אדום ומשימה לבעלים (קיימים: stale-alert, intake-health).
// 4. הפס מראה גם כשהכול תקין מתי הייתה המשיכה התקינה האחרונה (טקסטים בארבע שפות).
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser, getSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { pullGmail, setInboxOpener, type InboxClient } from "@/lib/mes/mail/gmail.server";
import { cronMailPull, tickLine } from "@/lib/mes/mail/cron-pull.server";
import { intakeHealth } from "@/lib/mes/mail/intake-health.server";
import { checkStaleMailboxes } from "@/lib/mes/mail/stale-alert.server";
import { inMailAlertHours, mailPullHealthy, mailPullStale, pullAge, MAIL_STALE_HOURS } from "@/lib/mes/rules/mail-stale";
import { israelInstant } from "@/lib/mes/rules/dates";
import { he } from "@/lib/i18n/he";
import { en } from "@/lib/i18n/en";
import { th } from "@/lib/i18n/th";
import { hi } from "@/lib/i18n/hi";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const APP_PASS = "abcdefghijklmnop";
let mode: "ok" | "login" | "list" = "ok";
const inbox: InboxClient = {
  uidValidity: 3,
  async listNew() {
    if (mode === "list") throw new Error("listing failed");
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
  if (mode === "login") throw new Error("[AUTHENTICATIONFAILED] Invalid credentials (Failure)");
  return inbox;
});

async function plant(name: string) {
  const uid = `po-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: name }));
  must(await api.connectGmail({ address: "user4@example.com", password: APP_PASS }));
  return p.plantId as string;
}

/** מריצה את ה־cron ומחזירה את שורות היומן שכתב */
async function tick(now?: Date): Promise<string[]> {
  const lines: string[] = [];
  const original = console.log;
  console.log = (...args: unknown[]) => {
    lines.push(args.map(String).join(" "));
  };
  try {
    await cronMailPull(now);
  } finally {
    console.log = original;
  }
  return lines.filter((l) => l.startsWith("[mail-pull] "));
}
const parse = (line: string) => JSON.parse(line.slice("[mail-pull] ".length)) as { at: string; plants: number; results: { plant: string; outcome: string; why: string; read: number; saved: number; ms: number; alerts: number; lastOkMinutes: number | null }[] };

const SUNDAY_10 = israelInstant("2026-11-22", 10 * 60);
const hoursBefore = (at: Date, h: number) => new Date(at.getTime() - h * 3_600_000);

test("no connected mailbox anywhere: the tick still writes one line, so a quiet log never means 'the cron did not run'", async () => {
  const lines = await tick();
  assert.equal(lines.length, 1);
  const t = parse(lines[0]!);
  assert.deepEqual([t.plants, t.results.length, t.results[0]!.outcome], [0, 1, "no-mailbox"]);
  assert.ok(!Number.isNaN(new Date(t.at).getTime()));
});

test("one line per tick with the outcome: pulled (counts and time), not-due because the hour has not passed, not-due because another pull is running, and error with the reason and no secret", async () => {
  const plantId = await plant("מפעל שורת יומן");
  const sql = await getSql();
  // בשלה: נמשכת, והשורה אומרת כמה נקרא ונשמר ובכמה זמן
  await raw(`update mailboxes set last_pull_at = now() - interval '2 hours', pull_started_at = null where plant_id = $1 and source = 'gmail'`, [plantId]);
  let lines = await tick();
  assert.equal(lines.length, 1, "exactly one line per tick");
  let mine = parse(lines[0]!).results.find((r) => r.plant === plantId)!;
  assert.deepEqual([mine.outcome, mine.why, mine.read, mine.saved], ["pulled", "", 0, 0]);
  assert.ok(mine.ms >= 0);
  assert.equal(mine.lastOkMinutes, 0, "a successful pull a moment ago");

  // נמשכה לפני רגע: עוד לא בשלה (הסיבה: interval)
  lines = await tick();
  assert.equal(lines.length, 1);
  mine = parse(lines[0]!).results.find((r) => r.plant === plantId)!;
  assert.deepEqual([mine.outcome, mine.why], ["not-due", "interval"]);

  // משיכה אחרת רצה (pull_started_at טרי): לא בשלה, והסיבה running — כך תקועה נראית אחרת מ"עוד לא הגיע הזמן"
  await raw(`update mailboxes set last_pull_at = now() - interval '2 hours', pull_started_at = now() where plant_id = $1 and source = 'gmail'`, [plantId]);
  lines = await tick();
  mine = parse(lines[0]!).results.find((r) => r.plant === plantId)!;
  assert.deepEqual([mine.outcome, mine.why], ["not-due", "running"]);

  // משיכה שנתקעה לפני יותר מ־15 דקות נתפסת מחדש (כמו קודם): נמשכת
  await raw(`update mailboxes set pull_started_at = now() - interval '20 minutes' where plant_id = $1 and source = 'gmail'`, [plantId]);
  lines = await tick();
  assert.equal(parse(lines[0]!).results.find((r) => r.plant === plantId)!.outcome, "pulled");

  // שגיאה: ההודעה בשורה, בלי הסיסמה ובלי שורות חדשות
  await raw(`update mailboxes set last_pull_at = now() - interval '2 hours', pull_started_at = null where plant_id = $1 and source = 'gmail'`, [plantId]);
  mode = "login";
  try {
    lines = await tick();
  } finally {
    mode = "ok";
  }
  assert.equal(lines.length, 1);
  assert.ok(!lines[0]!.includes(APP_PASS), "no secret in the line");
  assert.ok(!lines[0]!.includes("\n"));
  mine = parse(lines[0]!).results.find((r) => r.plant === plantId)!;
  assert.equal(mine.outcome, "error");
  assert.match(mine.why, /Invalid credentials/);
  assert.ok(mine.why.length <= 200);
  assert.ok(mine.lastOkMinutes !== null, "the last good pull is still known");
  void sql;
});

test("tickLine is one JSON line and carries every field the log reader needs", () => {
  const line = tickLine(new Date("2026-11-22T10:00:00Z"), [{ plant: "p1", outcome: "pulled", why: "", read: 3, saved: 2, notOrders: 1, duplicates: 0, failed: 0, ms: 840, alerts: 0, lastOkMinutes: 0 }]);
  assert.ok(line.startsWith("[mail-pull] {"));
  assert.ok(!line.includes("\n"));
  assert.deepEqual(parse(line).results[0], { plant: "p1", outcome: "pulled", why: "", read: 3, saved: 2, notOrders: 1, duplicates: 0, failed: 0, ms: 840, alerts: 0, lastOkMinutes: 0 });
});

test("last_ok_pull_at moves only on a pull that reached the end of the list: a failed login and a failed listing leave it as it was; a complete pull advances it", async () => {
  const plantId = await plant("מפעל last_ok");
  const old = hoursBefore(new Date(), 5).toISOString();
  const read = async () => ((await raw(`select last_ok_pull_at::text as at from mailboxes where plant_id = $1 and source = 'gmail'`, [plantId]))[0] as { at: string | null }).at;
  await raw(`update mailboxes set last_ok_pull_at = $2 where plant_id = $1 and source = 'gmail'`, [plantId, old]);
  const before = await read();

  mode = "login";
  try {
    assert.match((await pullGmail(plantId, { force: true })).error, /Invalid credentials/);
  } finally {
    mode = "ok";
  }
  assert.equal(await read(), before, "failed login: unchanged");

  mode = "list";
  try {
    const res = await pullGmail(plantId, { force: true });
    assert.notEqual(res.error, "", "the listing failed");
  } finally {
    mode = "ok";
  }
  assert.equal(await read(), before, "the list was not read to its end: unchanged");

  assert.equal((await pullGmail(plantId, { force: true })).error, "");
  const after = await read();
  assert.ok(new Date(after!).getTime() > new Date(before!).getTime() + 4 * 3_600_000, "a complete pull advances it");
});

test("the alert: 2 hours without a good pull, Sunday–Thursday 07:00–19:00 Israel — red banner data and one owner task; nothing outside the window, and the task closes by itself when pulls come back", async () => {
  assert.equal(MAIL_STALE_HOURS, 2);
  const fri = israelInstant("2026-11-27", 10 * 60);
  const thuEvening = israelInstant("2026-11-26", 19 * 60 + 1);
  const sunEarly = israelInstant("2026-11-22", 6 * 60 + 59);
  const sunSeven = israelInstant("2026-11-22", 7 * 60);
  const friNoon = israelInstant("2026-11-27", 13 * 60);
  const sat = israelInstant("2026-11-28", 10 * 60);
  assert.deepEqual([inMailAlertHours(SUNDAY_10), inMailAlertHours(fri), inMailAlertHours(friNoon), inMailAlertHours(sat), inMailAlertHours(thuEvening), inMailAlertHours(sunEarly), inMailAlertHours(sunSeven)], [true, true, false, false, false, false, true]);
  assert.equal(mailPullStale(SUNDAY_10, hoursBefore(SUNDAY_10, 1.99), null), false);
  assert.equal(mailPullStale(SUNDAY_10, hoursBefore(SUNDAY_10, 2.01), null), true);
  assert.equal(mailPullHealthy(SUNDAY_10, hoursBefore(SUNDAY_10, 1.9)), true);
  assert.equal(mailPullHealthy(SUNDAY_10, hoursBefore(SUNDAY_10, 2.1)), false);
  assert.equal(mailPullStale(fri, hoursBefore(fri, 30), null), true, "Friday morning: yes (07:00–13:00)");
  assert.equal(mailPullStale(friNoon, hoursBefore(friNoon, 30), null), false, "Friday from 13:00: never");
  assert.equal(mailPullStale(sat, hoursBefore(sat, 30), null), false, "Saturday: never");
  assert.equal(mailPullStale(thuEvening, hoursBefore(thuEvening, 30), null), false, "after 19:00: never");

  const plantId = await plant("מפעל התראה שעתיים");
  const sql = await getSql();
  await raw(`update mailboxes set last_ok_pull_at = $2, created_at = $3, last_test_at = $3, last_error = 'Invalid credentials' where plant_id = $1 and source = 'gmail'`, [plantId, hoursBefore(SUNDAY_10, 2.5).toISOString(), hoursBefore(SUNDAY_10, 72).toISOString()]);
  const stale = await intakeHealth(sql, plantId, SUNDAY_10);
  assert.deepEqual([stale!.stale, stale!.lastError], [true, "Invalid credentials"], "the banner turns red");
  const calm = await intakeHealth(sql, plantId, friNoon);
  assert.equal(calm!.stale, false, "not outside the window (Friday from 13:00)");
  assert.ok(calm!.lastOkPullAt, "the last good pull is always given to the banner");
  assert.equal(await checkStaleMailboxes(sql, plantId, { force: true, now: friNoon }), 0);
  assert.equal(await checkStaleMailboxes(sql, plantId, { force: true, now: SUNDAY_10 }), 1, "one owner task");
  assert.equal(await checkStaleMailboxes(sql, plantId, { force: true, now: new Date(SUNDAY_10.getTime() + 600_000) }), 0, "one a day");
  assert.equal((await pullGmail(plantId, { force: true })).error, "");
  const task = (await raw(`select status from tasks where plant_id = $1 and title like 'תיבת ההזמנות%'`, [plantId])) as { status: string }[];
  assert.deepEqual(task.map((t) => t.status), ["done"]);
});

test("the banner: while healthy it still says when the last good pull was (minutes, hours, days), with texts in all four languages", async () => {
  const now = new Date("2026-11-22T10:00:00Z");
  assert.equal(pullAge(now, null), null);
  assert.deepEqual(pullAge(now, new Date(now.getTime() - 25 * 60_000)), { unit: "min", n: 25 });
  assert.deepEqual(pullAge(now, new Date(now.getTime() - 59 * 60_000)), { unit: "min", n: 59 });
  assert.deepEqual(pullAge(now, new Date(now.getTime() - 60 * 60_000)), { unit: "hour", n: 1 });
  assert.deepEqual(pullAge(now, new Date(now.getTime() - 5.5 * 3_600_000)), { unit: "hour", n: 5 });
  assert.deepEqual(pullAge(now, new Date(now.getTime() - 3 * 86_400_000)), { unit: "day", n: 3 });
  assert.deepEqual(pullAge(now, new Date(now.getTime() + 60_000)), { unit: "min", n: 0 }, "a clock a minute ahead never gives a negative age");
  const books: [string, Record<string, string>][] = [["he", he as unknown as Record<string, string>], ["en", en.ui as unknown as Record<string, string>], ["th", th.ui as unknown as Record<string, string>], ["hi", hi.ui as unknown as Record<string, string>]];
  for (const [name, ui] of books) {
    for (const key of ["mail.alert.lastOkMin", "mail.alert.lastOkHour", "mail.alert.lastOkDay"]) assert.match(ui[key] ?? "", /\{n\}/, `${name}: ${key}`);
  }
  // הנתונים שהפס מקבל מהשרת: גם כשהכול תקין
  const plantId = await plant("מפעל פס תקין");
  assert.equal((await pullGmail(plantId, { force: true })).error, "");
  const proposals = must(await api.listProposals({ tab: "pending", offset: 0, limit: 5, q: "", from: "", to: "", customer: "", kind: "", sort: "new" } as never)) as unknown as { health: { stale: boolean; lastOkPullAt: string | null } | null };
  assert.equal(proposals.health?.stale, false);
  assert.ok(proposals.health?.lastOkPullAt);
});
