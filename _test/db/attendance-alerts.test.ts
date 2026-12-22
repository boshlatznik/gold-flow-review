// Hours and alerts (module attendance, the owner 9.12.2026 via the CTO): several in/out pairs a day with their minutes and breaks, a night shift
// on the day it started, every alert kind, corrections and acknowledgements that resolve them, the export held back by an open alert,
// the month (calendar colours, summary, CSV), the worker search, the access rule, and the WhatsApp alerts to the administration group
// (each once, the quiet hours into the morning digest, the long-shift threshold, plant-scoped) with the daily task. A fixed clock;
// nothing is really sent (the notify queue's jobs are only rows).
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser, getSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { loadMember } from "@/lib/mes/api/core";
import { stepOf } from "@/modules/attendance/rules/code";
import { blocksExport, dayStatuses, matchesWorker, plantDays, workerDays, type APunch, type AlertKind } from "@/modules/attendance/rules/alerts";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
const must = <T>(r: R<T>): T => {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
};
const srv = () => import("@/modules/attendance/server/attendance.server");
const hours = () => import("@/modules/attendance/server/hours.server");
const tick = () => import("@/modules/attendance/server/alerts-tick.server");
const code = () => import("@/modules/attendance/server/code.server");
const attApi = () => import("@/modules/attendance/api");

/** Israel = UTC+2 in December; 8.12.2026 is a Tuesday (a working day), 5.12 a Saturday */
const il = (day: string, hm: string) => new Date(`${day}T${hm}:00+02:00`);
const S = { longShiftHours: 12, workFrom: "05:00", workTo: "22:00", noPunchBy: "08:00" };
let n = 0;
const P = (at: Date, direction: "in" | "out", extra: Partial<APunch> = {}): APunch => ({ id: `e${++n}`, userId: "u1", at, direction, plantWifi: true, driftS: 0, ...extra });
const W = { userId: "u1", name: "עובד", cardNo: 3057 };
const kinds = (ps: APunch[], day: string, now: Date, w = W) => workerDays(w, ps, day, day, { settings: S, now, today: "2026-12-08" })[0]!.alerts.map((a) => a.kind).sort();

test("several pairs a day: each pair's minutes, the total worked and the breaks; a night shift belongs to the day it started", () => {
  const day = "2026-12-07";
  const ps = [P(il(day, "07:00"), "in"), P(il(day, "12:00"), "out"), P(il(day, "12:30"), "in"), P(il(day, "16:05"), "out")];
  const [d] = workerDays(W, ps, day, day, { settings: S, now: il("2026-12-08", "10:00"), today: "2026-12-08" });
  assert.deepEqual(d!.pairs.map((p) => p.minutes), [300, 215]);
  assert.equal(d!.workedMin, 515);
  assert.equal(d!.breakMin, 30);
  assert.deepEqual(d!.alerts, []);
  // in 20:00 on the 7th, out 04:00 on the 8th: one pair on the 7th, nothing on the 8th
  const night = [P(il(day, "20:00"), "in"), P(il("2026-12-08", "04:00"), "out")];
  const two = workerDays(W, night, day, "2026-12-08", { settings: S, now: il("2026-12-08", "10:00"), today: "2026-12-08" });
  assert.equal(two[0]!.pairs.length, 1);
  assert.equal(two[0]!.workedMin, 480);
  assert.equal(two[1]!.punches, 0);
  assert.ok(two[0]!.alerts.every((a) => a.kind === "outsideHours"), "04:00 is outside 05:00–22:00: a sign only");
});

test("every alert kind", () => {
  const day = "2026-12-07";
  const now = il("2026-12-08", "10:00");
  assert.deepEqual(kinds([P(il(day, "07:00"), "in"), P(il(day, "09:00"), "in"), P(il(day, "16:00"), "out")], day, now), ["doubleIn"]);
  assert.deepEqual(kinds([P(il(day, "07:00"), "in"), P(il(day, "16:00"), "out"), P(il(day, "16:40"), "out")], day, now), ["doubleOut"]);
  assert.deepEqual(kinds([P(il(day, "07:00"), "in"), P(il(day, "07:01"), "in"), P(il(day, "16:00"), "out")], day, now), ["dupScan"], "the same type within 2 minutes is an accidental double scan");
  assert.deepEqual(kinds([P(il(day, "07:00"), "in")], day, now), ["missingExit"]);
  assert.deepEqual(kinds([P(il(day, "06:00"), "in"), P(il(day, "19:00"), "out")], day, now), ["longShift"], "13 hours closed");
  assert.deepEqual(kinds([P(il(day, "09:00"), "out")], day, now), ["exitNoEntry"]);
  assert.deepEqual(kinds([P(il(day, "07:00"), "in"), P(il(day, "07:04"), "out"), P(il(day, "07:30"), "in"), P(il(day, "16:00"), "out")], day, now), ["shortPair"]);
  assert.deepEqual(kinds([P(il(day, "04:00"), "in"), P(il(day, "12:00"), "out")], day, now), ["outsideHours"]);
  assert.deepEqual(kinds([P(il("2026-12-05", "08:00"), "in"), P(il("2026-12-05", "12:00"), "out")], "2026-12-05", now).filter((k) => k !== "noPunch"), ["outsideHours", "outsideHours"], "Saturday");
  assert.deepEqual(kinds([P(il(day, "07:00"), "in", { plantWifi: false }), P(il(day, "16:00"), "out")], day, now), ["notWifi"]);
  assert.deepEqual(kinds([P(il(day, "07:00"), "in", { driftS: 75 }), P(il(day, "16:00"), "out")], day, now), ["kioskDrift"]);
  // an accepted punch drifts at most ±30 s (WINDOW × STEP_S): the edge warns, one step inside does not
  assert.deepEqual(kinds([P(il(day, "07:00"), "in", { driftS: -30 }), P(il(day, "16:00"), "out")], day, now), ["kioskDrift"]);
  assert.deepEqual(kinds([P(il(day, "07:00"), "in", { driftS: 15 }), P(il(day, "16:00"), "out")], day, now), []);
  assert.deepEqual(kinds([P(il(day, "07:00"), "in"), P(il(day, "16:00"), "out")], day, now, { ...W, cardNo: null }), ["noCard"]);
  assert.deepEqual(kinds([], day, now), ["noPunch"]);
  assert.deepEqual(kinds([], day, now, { ...W, since: "2026-12-08" }), [], "before the worker's first GOLD FLOW punch: they were on Lumen");
  // today: in at 07:00, now 10:00 → nothing yet; 20:00 → over 12 h; no punch before 08:00 is not yet an alert
  assert.deepEqual(kinds([P(il("2026-12-08", "07:00"), "in")], "2026-12-08", il("2026-12-08", "10:00")), []);
  assert.deepEqual(kinds([P(il("2026-12-08", "07:00"), "in")], "2026-12-08", il("2026-12-08", "19:30")), ["longShift"]);
  assert.deepEqual(kinds([], "2026-12-08", il("2026-12-08", "07:30")), []);
  assert.deepEqual(kinds([], "2026-12-08", il("2026-12-08", "08:01")), ["noPunch"]);
  // the plant: a Lumen worker who scanned, a kiosk silent for 2 hours in working hours; acknowledgements applied
  const r = plantDays([W], [P(il("2026-12-08", "07:00"), "in")], "2026-12-08", "2026-12-08", {
    settings: S,
    now: il("2026-12-08", "11:00"),
    today: "2026-12-08",
    refused: [{ userId: "lumen1", at: il("2026-12-08", "07:05") }],
    kiosks: [{ id: "k1", lastScanAt: il("2026-12-08", "08:30"), createdAt: il("2026-12-01", "08:00") }],
    acks: new Set(["kioskOffline::2026-12-08:k1"]),
  });
  assert.deepEqual(r.plantAlerts.map((a) => [a.kind, a.acked]).sort(), [["kioskOffline", true], ["lumenPunch", false]]);
  // which hold back the export
  const blocking = (["doubleIn", "doubleOut", "dupScan", "missingExit", "longShift", "exitNoEntry", "shortPair"] as AlertKind[]).every(blocksExport);
  assert.ok(blocking && !blocksExport("notWifi") && !blocksExport("noPunch") && !blocksExport("noCard"));
});

test("the calendar: red with an open alert, green when the punches are fine, neutral with no punches or in the future; the worker search", () => {
  const now = il("2026-12-08", "10:00");
  const ps = [P(il("2026-12-06", "07:00"), "in"), P(il("2026-12-06", "15:00"), "out"), P(il("2026-12-07", "07:00"), "in")];
  const { days } = plantDays([W], ps, "2026-12-05", "2026-12-10", { settings: S, now, today: "2026-12-08" });
  const st = dayStatuses(days, "2026-12-08");
  assert.deepEqual([st["2026-12-05"], st["2026-12-06"], st["2026-12-07"], st["2026-12-08"], st["2026-12-09"]], ["none", "ok", "alert", "none", "none"]);
  const w = { userId: "u", name: "כהן משה", empNo: 33057, cardNo: 3057 };
  assert.ok(matchesWorker(w, "משה") && matchesWorker(w, "33057") && matchesWorker(w, "3057") && !matchesWorker(w, "305") === false);
  assert.ok(!matchesWorker(w, "לוי"));
});

// ---------------------------------------------------------------- against the database

async function plant(name: string) {
  const owner = `aa-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [owner, "בעלים", `${owner}@t.test`]);
  asUser(owner);
  const plantId = must(await api.bootstrap({ plantName: name })).plantId as string;
  await raw(`insert into plant_modules (plant_id, module_id, enabled) values ($1, 'attendance', true), ($1, 'notify', true) on conflict do nothing`, [plantId]);
  await raw(`insert into attendance_settings (plant_id, require_passkey) values ($1, false)`, [plantId]);
  const add = async (label: string, role: "operator" | "manager", roles: string, card: number | null) => {
    const id = `aa-${crypto.randomUUID().slice(0, 8)}`;
    await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [id, label, `${id}@t.test`]);
    await raw(`insert into members (user_id, plant_id, display_name, role, roles, punch_source, adkanit_card_no) values ($1, $2, $3, $4, $5, 'goldflow', $6)`, [id, plantId, label, role, roles, card]);
    return id;
  };
  const w1 = await add("עובד א", "operator", "", 3057);
  const w2 = await add("עובד ב", "operator", "", 41);
  const admin = await add("מנהלת", "manager", "admin", 900);
  const prod = await add("מנהל ייצור", "manager", "production", null);
  const sql = await getSql();
  const ownerM = (await loadMember(owner))!;
  const deviceId = await (await srv()).createDevice(sql, ownerM, "כניסה", "");
  const { secret } = await (await srv()).deviceSecret(sql, plantId, deviceId);
  return { plantId, owner, w1, w2, admin, prod, deviceId, secret, sql };
}
type PL = Awaited<ReturnType<typeof plant>>;
const member = async (id: string) => (await loadMember(id))!;
async function scan(p: PL, who: string, at: Date, direction: "in" | "out") {
  const t = stepOf(at.getTime());
  return (await srv()).punch(p.sql, await member(who), { k: p.deviceId, c: (await code()).codeAt(p.secret, t), t, direction }, { now: at, ip: "" });
}
const openKinds = async (p: PL, day: string, now: Date, who?: string) => {
  const d = await (await hours()).hoursData(p.sql, p.plantId, day, day, now);
  return d.days.filter((x) => !who || x.userId === who).flatMap((x) => x.alerts).filter((a) => !a.acked).map((a) => a.kind).sort();
};

test("corrections resolve alerts: cancel the double scan, turn in→out, add the missing exit; a sign is acknowledged with a reason", async () => {
  const p = await plant("שעות א");
  const day = "2026-12-07";
  const now = il("2026-12-08", "09:00");
  assert.equal((await scan(p, p.w1, il(day, "07:00"), "in")).ok, true);
  assert.equal((await scan(p, p.w1, il(day, "07:01"), "in")).ok, true);
  assert.equal((await scan(p, p.w1, il(day, "16:00"), "out")).ok, true);
  assert.equal((await scan(p, p.w2, il(day, "07:00"), "in")).ok, true);
  assert.equal((await scan(p, p.w2, il(day, "12:00"), "in")).ok, true);
  assert.deepEqual(await openKinds(p, day, now, p.w1), ["dupScan"]);
  assert.deepEqual(await openKinds(p, day, now, p.w2), ["doubleIn", "missingExit"]);
  const s = await srv();
  const owner = await member(p.owner);
  const d = await (await hours()).hoursData(p.sql, p.plantId, day, day, now);
  const dup = d.days.find((x) => x.userId === p.w1)!.alerts[0]!;
  // "ביטול כפילות": the later scan marked deleted
  await s.voidPunch(p.sql, owner, { eventId: dup.eventId, reason: "סריקה כפולה בטעות" }, now);
  assert.deepEqual(await openKinds(p, day, now, p.w1), []);
  // w2: the 12:00 "in" was an exit; then the day still lacks nothing
  const dbl = d.days.find((x) => x.userId === p.w2)!.alerts.find((a) => a.kind === "doubleIn")!;
  await s.fixPunch(p.sql, owner, { eventId: dbl.eventId, at: il(day, "12:00").toISOString(), direction: "out", reason: "היה יציאה" }, now);
  assert.deepEqual(await openKinds(p, day, now, p.w2), []);
  // a missing exit fixed by adding it
  assert.equal((await scan(p, p.w1, il("2026-12-08", "07:00"), "in")).ok, true);
  assert.deepEqual(await openKinds(p, "2026-12-08", il("2026-12-09", "09:00"), p.w1), ["missingExit"]);
  await s.addPunch(p.sql, owner, { userId: p.w1, at: il("2026-12-08", "16:00").toISOString(), direction: "out", reason: "שכח להחתים" }, il("2026-12-09", "09:00"));
  assert.deepEqual(await openKinds(p, "2026-12-08", il("2026-12-09", "09:00"), p.w1), []);
  // every fix is logged with before / after
  const log = (await raw(`select kind, before, after from attendance_fixes where plant_id = $1 order by id`, [p.plantId])) as any[];
  assert.deepEqual(log.map((x) => x.kind), ["void", "fix", "add"]);
  assert.equal(log[1].before.direction, "in");
  assert.equal(log[1].after.direction, "out");
  // a sign: acknowledged with a reason, not without; a missing card is fixed, not acknowledged
  const h = await hours();
  await raw(`update members set adkanit_card_no = null where user_id = $1`, [p.w2]);
  const kinds2 = await openKinds(p, day, now, p.w2);
  assert.deepEqual(kinds2, ["noCard"]);
  const key = `noCard:${p.w2}:${day}:`;
  await assert.rejects(h.ackAlert(p.sql, owner, key, "בסדר"), /מתקנים/);
  await assert.rejects(h.ackAlert(p.sql, owner, `noPunch:${p.w2}:${day}:`, ""), /סיבה/);
  await h.ackAlert(p.sql, owner, `noPunch:${p.w2}:2026-12-06:`, "יום חופש");
  const acked = (await raw(`select reason, by_user from attendance_alert_acks where plant_id = $1`, [p.plantId])) as any[];
  assert.deepEqual(acked, [{ reason: "יום חופש", by_user: p.owner }]);
  // another plant's worker cannot be acknowledged here
  const b = await plant("שעות ב");
  await assert.rejects(h.ackAlert(p.sql, owner, `noPunch:${b.w1}:${day}:`, "ניסיון"), /לא נמצא/);
});

test("the export holds back a day with an open alert; 'export anyway' sends the clean days and keeps the others for the next export", async () => {
  const p = await plant("שעות ייצוא");
  const s = await srv();
  const owner = await member(p.owner);
  const day = "2026-12-07";
  for (const [who, hm, dir] of [[p.w1, "07:00", "in"], [p.w1, "16:00", "out"], [p.w2, "07:00", "in"], [p.w2, "09:00", "in"], [p.w2, "16:00", "out"]] as const) assert.equal((await scan(p, who, il(day, hm), dir)).ok, true);
  const now = il("2026-12-08", "09:00");
  const held = await s.exportAdclock(p.sql, owner, { from: day, to: day, again: false }, now);
  assert.equal(held.lines, 0);
  assert.deepEqual(held.blocked.map((b) => [b.name, b.date, b.kinds]), [["עובד ב", day, ["doubleIn"]]]);
  assert.equal(Number(((await raw(`select count(*)::int as n from attendance_exports where plant_id = $1`, [p.plantId])) as any[])[0].n), 0, "nothing written");
  const part = await s.exportAdclock(p.sql, owner, { from: day, to: day, again: false, anyway: true }, now);
  assert.equal(part.file, "0100030570000007-12-260010700B\r\n0100030570000007-12-260011600E\r\n");
  // fixed: worker 2's day goes in the next export, and only it
  const d = await (await hours()).hoursData(p.sql, p.plantId, day, day, now);
  const a = d.days.find((x) => x.userId === p.w2)!.alerts[0]!;
  await s.fixPunch(p.sql, owner, { eventId: a.eventId, at: il(day, "09:00").toISOString(), direction: "out", reason: "היה יציאה" }, now);
  await s.addPunch(p.sql, owner, { userId: p.w2, at: il(day, "09:30").toISOString(), direction: "in", reason: "חזר מהפסקה" }, now);
  const next = await s.exportAdclock(p.sql, owner, { from: day, to: day, again: false }, now);
  assert.deepEqual(next.blocked, []);
  assert.equal(next.file, "0100000410000007-12-260010700B\r\n0100000410000007-12-260010900E\r\n0100000410000007-12-260010930B\r\n0100000410000007-12-260011600E\r\n");
});

test("the month: one read, the calendar colours, the summary per worker, the worker's days and the CSV", async () => {
  const p = await plant("שעות חודש");
  for (const [who, day, hm, dir] of [[p.w1, "2026-12-01", "07:00", "in"], [p.w1, "2026-12-01", "15:30", "out"], [p.w1, "2026-12-02", "07:00", "in"], [p.w2, "2026-12-01", "07:10", "in"]] as const) assert.equal((await scan(p, who, il(day, hm), dir)).ok, true);
  const h = await hours();
  const now = il("2026-12-08", "09:00");
  const { from, to } = h.monthRange("2026-12");
  assert.deepEqual([from, to], ["2026-12-01", "2026-12-31"]);
  const v = h.monthView(await h.hoursData(p.sql, p.plantId, from, to, now), "2026-12", "2026-12-08", p.w1);
  assert.equal(v.statuses["2026-12-01"], "alert", "worker 2 has no exit");
  assert.equal(v.statuses["2026-12-02"], "alert");
  assert.equal(v.statuses["2026-12-03"], "none");
  assert.equal(v.statuses["2026-12-20"], "none", "the future");
  const me = v.summary.find((x) => x.userId === p.w1)!;
  assert.deepEqual([me.days, me.minutes], [2, "8:30"]);
  assert.ok(me.openAlerts >= 1);
  assert.deepEqual(v.worker!.days.map((d) => [d.date, d.worked]), [["2026-12-01", "8:30"], ["2026-12-02", ""]]);
  const csv = h.monthCsv(v, ["עובד", "מספר עובד", "כרטיס", "ימים", "שעות", "חריגים", "יוצא"]);
  assert.ok(csv.startsWith("﻿עובד,מספר עובד,כרטיס,ימים,שעות,חריגים,יוצא\r\n"));
  assert.match(csv, /\r\nעובד א,,3057,2,8:30,\d+,0\/3\r\n/);
});

test("access: owner and administration only, everywhere in /hours; workers and production managers refused", async () => {
  const p = await plant("שעות הרשאות");
  const a = await attApi();
  const calls = [
    () => a.getHoursDay({ date: "2026-12-07" } as never),
    () => a.getHoursAlerts({ from: "", to: "" } as never),
    () => a.getHoursMonth({ month: "2026-12", userId: "" } as never),
    () => a.getHoursMonthCsv({ month: "2026-12", headers: [] } as never),
    () => a.getHoursExports(),
    () => a.ackHoursAlert({ key: `noPunch:${p.w1}:2026-12-07:`, reason: "חופש" } as never),
    () => a.saveHoursAlertSettings({ longShiftHours: 12, workFrom: "05:00", workTo: "22:00", noPunchBy: "08:00", waEnabled: false, waTarget: "", digestAt: "09:30", triggers: {} } as never),
    () => a.exportAttendance({ from: "2026-12-07", to: "2026-12-07", again: false } as never),
    () => a.addAttendancePunch({ userId: p.w1, at: il("2026-12-07", "07:00").toISOString(), direction: "in", reason: "בדיקה" } as never),
  ];
  for (const who of [p.w1, p.prod]) {
    asUser(who);
    for (const c of calls) assert.equal((await c()).ok, false);
  }
  asUser(p.admin);
  // the administration passes the role check everywhere (an empty export is refused for having nothing to export, not for the role)
  for (const c of calls) {
    const r = await c();
    assert.ok(r.ok || !/תפקיד|שמורה למנהל|לא פעיל/.test(r.error), `${String(c)}: ${r.ok ? "" : r.error}`);
  }
  asUser(p.owner);
  const day = must(await a.getHoursDay({ date: "2026-12-07" } as never));
  assert.deepEqual(day.rows.map((r) => r.name).sort(), ["מנהל ייצור", "מנהלת", "עובד א", "עובד ב"].sort());
});

test("WhatsApp to the administration group: each alert once, the quiet hours into the morning digest, the long-shift threshold, plant-scoped, the daily task", async () => {
  process.env.NOTIFY_WA_ENABLED = "true";
  const p = await plant("שעות וואטסאפ");
  const other = await plant("שעות וואטסאפ אחר");
  const T = await tick();
  const h = await hours();
  const owner = await member(p.owner);
  const group = "120363000000000001@g.us";
  await raw(`insert into notify_settings (plant_id, enabled, dry_run) values ($1, true, true)`, [p.plantId]);
  const base = await h.hoursSettings(p.sql, p.plantId);
  // "no punch by 08:00" and "kiosk offline" (on by default since audit 10.12 #18; this plant's kiosk is silent all day) off here,
  // so the messages checked are the long shift and the double exit
  const settings = { ...base, waEnabled: true, waTarget: group, waMode: "instant" as const, triggers: { ...base.triggers, no_punch: false, kiosk_offline: false } };
  await h.saveHoursSettings(p.sql, owner, settings);
  const jobs = async (plantId: string) => (await raw(`select chat, body, idem, dry_run from meal_wa_jobs where plant_id = $1 and idem like 'ntf:att:%' order by created_at, idem`, [plantId])) as any[];
  // the other plant: its own alerts, nothing of this plant
  await raw(`insert into notify_settings (plant_id, enabled, dry_run) values ($1, true, true)`, [other.plantId]);
  await h.saveHoursSettings(other.sql, await member(other.owner), { ...settings, waTarget: "120363000000000002@g.us" });

  // 07:00 in, both workers in; at 18:00 = 11 h: nothing for the threshold
  const day = "2026-12-08";
  assert.equal((await scan(p, p.w1, il(day, "07:00"), "in")).ok, true);
  assert.equal((await scan(p, p.w2, il(day, "07:00"), "in")).ok, true);
  assert.equal((await scan(other, other.w1, il(day, "07:00"), "in")).ok, true);
  await T.attendancePlantTick(p.sql, p.plantId, il(day, "18:00"));
  assert.deepEqual((await jobs(p.plantId)).filter((j) => j.body.includes("משמרת ארוכה")), []);
  // 19:05 = 12:05 h: once for each worker, the name and the kind, the link to /hours; dry run (the notify test mode)
  await T.attendancePlantTick(p.sql, p.plantId, il(day, "19:05"));
  let js = await jobs(p.plantId);
  assert.equal(js.length, 2);
  assert.ok(js.every((j) => j.chat === group && j.dry_run === true && /משמרת ארוכה/.test(j.body) && /\/hours/.test(j.body)));
  assert.ok(js.some((j) => j.body.includes("עובד א")) && js.some((j) => j.body.includes("עובד ב")));
  assert.ok(!js.some((j) => /3057|@t\.test/.test(j.body)), "nothing personal beyond the name");
  // the next tick: not again
  await T.attendancePlantTick(p.sql, p.plantId, il(day, "19:10"));
  assert.equal((await jobs(p.plantId)).length, 2);
  // a threshold of 14: a new plant would not have sent at 12 h
  await h.saveHoursSettings(other.sql, await member(other.owner), { ...settings, waTarget: "120363000000000002@g.us", longShiftHours: 14 });
  await T.attendancePlantTick(other.sql, other.plantId, il(day, "19:05"));
  assert.deepEqual(await jobs(other.plantId), []);
  await T.attendancePlantTick(other.sql, other.plantId, il(day, "21:05"));
  const oj = await jobs(other.plantId);
  assert.equal(oj.length, 1);
  assert.ok(oj[0].chat.endsWith("02@g.us") && oj[0].body.includes("עובד א"));
  assert.equal((await jobs(p.plantId)).length, 2, "the other plant's alert is not this plant's message");

  // the quiet hours: a double exit at 23:30 is not sent at night; it goes once in the 09:30 digest
  assert.equal((await scan(p, p.w1, il(day, "23:00"), "out")).ok, true);
  assert.equal((await scan(p, p.w1, il(day, "23:30"), "out")).ok, true);
  await T.attendancePlantTick(p.sql, p.plantId, il(day, "23:35"));
  await T.attendancePlantTick(p.sql, p.plantId, il("2026-12-09", "05:55"));
  js = await jobs(p.plantId);
  assert.equal(js.length, 2, "nothing at night");
  await T.attendancePlantTick(p.sql, p.plantId, il("2026-12-09", "08:00"));
  assert.equal((await jobs(p.plantId)).length, 2, "deferred alerts wait for the digest, not the morning's first tick");
  await T.attendancePlantTick(p.sql, p.plantId, il("2026-12-09", "09:31"));
  js = await jobs(p.plantId);
  const digest = js.filter((j) => j.body.includes("סיכום בוקר"));
  assert.equal(digest.length, 1);
  assert.match(digest[0].body, /עובד א: יציאה כפולה/);
  await T.attendancePlantTick(p.sql, p.plantId, il("2026-12-09", "09:40"));
  assert.equal((await jobs(p.plantId)).filter((j) => j.body.includes("סיכום בוקר")).length, 1, "one digest a day");
  // the daily task for the administration: once a day (8.12 and 9.12), however many ticks
  const tasks = (await raw(`select rule_id, assignee_role from tasks where plant_id = $1 and rule_id like 'attendance-alerts:%' order by rule_id`, [p.plantId])) as any[];
  assert.deepEqual(tasks.map((x) => [x.rule_id, x.assignee_role]), [["attendance-alerts:2026-12-08", "admin"], ["attendance-alerts:2026-12-09", "admin"]]);
  // switched off (or the notify module off): nothing more is queued
  await h.saveHoursSettings(p.sql, owner, { ...settings, waEnabled: false });
  await scan(p, p.w2, il("2026-12-09", "10:00"), "out");
  await scan(p, p.w2, il("2026-12-09", "10:40"), "out");
  assert.equal(await T.attendancePlantTick(p.sql, p.plantId, il("2026-12-09", "10:45")), "off");
  delete process.env.NOTIFY_WA_ENABLED;
});

test("daily summary only (the owner 14.12): the default; ONE message at the chosen time with what came up since the last one, never per alert, never an old backlog", async () => {
  process.env.NOTIFY_WA_ENABLED = "true";
  const p = await plant("שעות סיכום יומי");
  const T = await tick();
  const h = await hours();
  const owner = await member(p.owner);
  const group = "120363000000000003@g.us";
  await raw(`insert into notify_settings (plant_id, enabled, dry_run) values ($1, true, true)`, [p.plantId]);
  const base = await h.hoursSettings(p.sql, p.plantId);
  assert.equal(base.waMode, "daily", "a plant that never chose gets the daily summary");
  await h.saveHoursSettings(p.sql, owner, { ...base, waEnabled: true, waTarget: group, digestAt: "20:45", triggers: { ...base.triggers, no_punch: false, kiosk_offline: false } });
  assert.equal((await h.hoursSettings(p.sql, p.plantId)).waMode, "daily", "kept after a save");
  const jobs = async () => (await raw(`select chat, body from meal_wa_jobs where plant_id = $1 and idem like 'ntf:att:%' order by created_at, idem`, [p.plantId])) as any[];
  // an old open alert (a double exit on 1.12): the tick reads yesterday and today only, so it is never sent
  assert.equal((await scan(p, p.w2, il("2026-12-01", "16:00"), "out")).ok, true);
  assert.equal((await scan(p, p.w2, il("2026-12-01", "16:40"), "out")).ok, true);
  const day = "2026-12-08";
  assert.equal((await scan(p, p.w1, il(day, "07:00"), "in")).ok, true);
  assert.equal((await scan(p, p.w2, il(day, "06:30"), "in")).ok, true);
  // 19:05: two long shifts are open; in "instant" they would go now, in "daily" nothing before 20:45
  await T.attendancePlantTick(p.sql, p.plantId, il(day, "19:05"));
  await T.attendancePlantTick(p.sql, p.plantId, il(day, "20:40"));
  assert.deepEqual(await jobs(), []);
  await T.attendancePlantTick(p.sql, p.plantId, il(day, "20:45"));
  let js = await jobs();
  assert.equal(js.length, 1, "one message for both alerts");
  assert.equal(js[0].chat, group);
  assert.match(js[0].body, /סיכום יומי: 2 חריגים/);
  assert.match(js[0].body, /08\/12 עובד א: משמרת ארוכה/);
  assert.match(js[0].body, /08\/12 עובד ב: משמרת ארוכה/);
  assert.ok(!/01\.12/.test(js[0].body), "no old backlog");
  await T.attendancePlantTick(p.sql, p.plantId, il(day, "20:50"));
  await T.attendancePlantTick(p.sql, p.plantId, il(day, "21:30"));
  assert.equal((await jobs()).length, 1, "once a day");
  // a double exit after the summary: in the next day's summary, together with nothing already sent
  assert.equal((await scan(p, p.w1, il(day, "21:00"), "out")).ok, true);
  assert.equal((await scan(p, p.w1, il(day, "21:40"), "out")).ok, true);
  await T.attendancePlantTick(p.sql, p.plantId, il("2026-12-09", "09:31"));
  assert.equal((await jobs()).length, 1, "the morning digest time of instant mode sends nothing in daily mode");
  await T.attendancePlantTick(p.sql, p.plantId, il("2026-12-09", "20:46"));
  js = await jobs();
  assert.equal(js.length, 2);
  assert.match(js[1].body, /08\/12 עובד א: יציאה כפולה/);
  assert.match(js[1].body, /08\/12 עובד ב: חסרה יציאה/, "the day ended with no exit: new since the last summary");
  assert.ok(!/משמרת ארוכה/.test(js[1].body), "the same kind for the same worker and day is not repeated (the long shift closed on another punch)");
  delete process.env.NOTIFY_WA_ENABLED;
});

test("the alerts screen shows the worker's ins and outs of that day (the owner 14.12), not only the alert's time", async () => {
  const p = await plant("שעות כניסה יציאה בחריג");
  const h = await hours();
  const day = "2026-12-07";
  assert.equal((await scan(p, p.w1, il(day, "06:00"), "in")).ok, true);
  assert.equal((await scan(p, p.w1, il(day, "19:30"), "out")).ok, true);
  assert.equal((await scan(p, p.w1, il(day, "19:50"), "out")).ok, true);
  const v = h.alertsView(await h.hoursData(p.sql, p.plantId, day, day, il("2026-12-08", "10:00")), day, day);
  const a = v.alerts.find((x) => x.userId === p.w1 && x.kind === "longShift");
  assert.ok(a, `long shift expected: ${v.alerts.map((x) => x.kind).join(",")}`);
  assert.deepEqual(
    a.pairs.map((x) => [x.in, x.out]),
    [
      [il(day, "06:00").toISOString(), il(day, "19:30").toISOString()],
      ["", il(day, "19:50").toISOString()],
    ],
    "every pair of that day, an exit with no entry shown with an empty entry",
  );
  assert.deepEqual(v.alerts.find((x) => x.kind === "doubleOut")?.pairs, a.pairs, "each alert of the day carries the same day");
});

test("the month's automatic export (the owner 15.12): the held days on the last working day, the batch made by itself from the 1st once no day is held, once", async () => {
  const R = await import("@/modules/attendance/rules/month-export");
  assert.equal(R.lastWorkdayOfMonth("2026-12"), "2026-12-31");
  assert.equal(R.lastWorkdayOfMonth("2027-07"), "2027-07-29", "31.7.2027 is a Saturday, 30.7 a Friday");
  assert.deepEqual(R.monthStep("2027-01-01"), { kind: "export", month: "2026-12", from: "2026-12-01", to: "2026-12-31" });
  assert.equal(R.monthStep("2027-01-11"), null);
  assert.equal(R.monthStep("2026-12-15"), null);

  const p = await plant("שעות ייצוא חודשי");
  const off = await plant("שעות ייצוא חודשי כבוי");
  const T = await tick();
  const h = await hours();
  assert.equal((await h.hoursSettings(p.sql, p.plantId)).autoExport, true, "on by default");
  const s0 = await h.hoursSettings(off.sql, off.plantId);
  await h.saveHoursSettings(off.sql, await member(off.owner), { ...s0, autoExport: false });
  assert.equal((await h.hoursSettings(off.sql, off.plantId)).autoExport, false);
  // 7.12: worker A in and out (clean); 8.12: worker B in only (missing exit: holds the day)
  for (const q of [p, off]) {
    assert.equal((await scan(q, q.w1, il("2026-12-07", "07:00"), "in")).ok, true);
    assert.equal((await scan(q, q.w1, il("2026-12-07", "16:00"), "out")).ok, true);
    assert.equal((await scan(q, q.w2, il("2026-12-08", "07:00"), "in")).ok, true);
  }
  const tasks = async (plantId: string) => (await raw(`select title, description from tasks where plant_id = $1 and rule_id like 'attendance-month:%' order by start_date, rule_id`, [plantId])) as any[];
  const batches = async (plantId: string) => (await raw(`select created_by, date_from::text as f, date_to::text as t, lines from attendance_exports where plant_id = $1`, [plantId])) as any[];

  // 31.12, the last working day: one task with the held day, once
  await T.attendancePlantTick(p.sql, p.plantId, il("2026-12-31", "09:00"));
  assert.deepEqual(await tasks(p.plantId), [], "before the digest time (09:30)");
  await T.attendancePlantTick(p.sql, p.plantId, il("2026-12-31", "09:35"));
  await T.attendancePlantTick(p.sql, p.plantId, il("2026-12-31", "10:00"));
  let ts = await tasks(p.plantId);
  assert.equal(ts.length, 1);
  assert.match(ts[0].title, /12\/2026: 1 ימים עצורים/);
  assert.match(ts[0].description, /08\/12 עובד ב: חסרה יציאה/);
  assert.match(ts[0].description, /\/hours\?view=alerts/);
  // 1.1, 06:35: still held → no batch, a task that says so
  await T.attendancePlantTick(p.sql, p.plantId, il("2027-01-01", "06:10"));
  assert.equal((await tasks(p.plantId)).length, 1, "before 06:30");
  await T.attendancePlantTick(p.sql, p.plantId, il("2027-01-01", "06:35"));
  assert.deepEqual(await batches(p.plantId), []);
  ts = await tasks(p.plantId);
  assert.equal(ts.length, 2);
  assert.match(ts[1].title, /מחכה: 1 ימים עצורים/);
  // the day is approved; 2.1 06:35: the batch, made by itself, the whole month, once
  const d = await h.hoursData(p.sql, p.plantId, "2026-12-08", "2026-12-08", il("2027-01-01", "07:00"));
  const a = d.days.flatMap((x) => x.alerts).find((x) => x.kind === "missingExit")!;
  await h.ackAlert(p.sql, await member(p.owner), a.key, "יצא בלי להחתים, אושר");
  await T.attendancePlantTick(p.sql, p.plantId, il("2027-01-02", "06:35"));
  assert.deepEqual(await batches(p.plantId), [{ created_by: "auto-month", f: "2026-12-01", t: "2026-12-31", lines: 3 }]);
  ts = await tasks(p.plantId);
  assert.equal(ts.length, 3);
  assert.match(ts[2].title, /קובץ עדכנית לחודש 12\/2026 מוכן \(3 שורות\)/);
  assert.match(ts[2].description, /\/hours\?view=export/);
  await T.attendancePlantTick(p.sql, p.plantId, il("2027-01-03", "06:35"));
  await T.attendancePlantTick(p.sql, p.plantId, il("2027-01-03", "12:00"));
  assert.equal((await batches(p.plantId)).length, 1, "once");
  assert.equal((await tasks(p.plantId)).length, 3);
  // the plant that turned it off: nothing
  await T.attendancePlantTick(off.sql, off.plantId, il("2026-12-31", "10:00"));
  await T.attendancePlantTick(off.sql, off.plantId, il("2027-01-02", "06:35"));
  assert.deepEqual(await batches(off.plantId), []);
  assert.deepEqual(await tasks(off.plantId), []);
});

test("audit #19: the WhatsApp alert is on, an alert waits, and nothing can carry it (notify off): an incident of the plant, not a silent log word", async () => {
  process.env.NOTIFY_WA_ENABLED = "true";
  const p = await plant("שעות בלי ערוץ");
  const T = await tick();
  const h = await hours();
  const base = await h.hoursSettings(p.sql, p.plantId);
  await h.saveHoursSettings(p.sql, await member(p.owner), { ...base, waEnabled: true, waTarget: "120363000000000009@g.us", triggers: { ...base.triggers, no_punch: false, kiosk_offline: false } });
  const day = "2026-12-10";
  assert.equal((await scan(p, p.w1, il(day, "07:00"), "in")).ok, true);
  const inc = async () => (await raw(`select status from incidents where plant_id = $1 and key = 'attendance:wa-blocked'`, [p.plantId])) as { status: string }[];
  await T.attendancePlantTick(p.sql, p.plantId, il(day, "12:00"));
  assert.equal((await inc()).length, 0, "nothing waits yet");
  assert.match(await T.attendancePlantTick(p.sql, p.plantId, il(day, "19:05")), /notify-off/);
  assert.deepEqual((await inc()).map((x) => x.status), ["open"], "before: only 'notify-off' in the tick's log");
  // the notify module on: it can go, the incident is over
  await raw(`insert into notify_settings (plant_id, enabled, dry_run) values ($1, true, true)`, [p.plantId]);
  await T.attendancePlantTick(p.sql, p.plantId, il(day, "19:10"));
  assert.deepEqual((await inc()).map((x) => x.status), ["resolved"]);
  delete process.env.NOTIFY_WA_ENABLED;
});

test("kiosk offline is on by default (audit 10.12 #18): a plant that never saved its alert settings gets it; one that turned it off keeps it off", async () => {
  const p = await plant("שעות קיוסק ברירת מחדל");
  const h = await hours();
  assert.equal((await h.hoursSettings(p.sql, p.plantId)).triggers.kiosk_offline, true, "on with no saved settings (the plant has a kiosk)");
  assert.equal(h.DEFAULT_TRIGGERS.kiosk_offline, true);
  const s = await h.hoursSettings(p.sql, p.plantId);
  await h.saveHoursSettings(p.sql, await member(p.owner), { ...s, triggers: { ...s.triggers, kiosk_offline: false } });
  assert.equal((await h.hoursSettings(p.sql, p.plantId)).triggers.kiosk_offline, false, "a saved choice wins");
});

test("the night gate (code review 13.12): the 5-minute tick opens no database in the quiet hours, but the last 10 minutes before 06:00 still note the night's alerts for the digest", async () => {
  const { attendanceNightSkip, attendanceTick } = await tick();
  for (const hm of ["22:00", "23:35", "02:00", "05:45", "05:49"]) assert.equal(attendanceNightSkip(il("2026-12-09", hm)), true, `${hm}: skipped`);
  for (const hm of ["05:50", "05:55", "05:59", "06:00", "09:31", "21:55"]) assert.equal(attendanceNightSkip(il("2026-12-09", hm)), false, `${hm}: runs`);
  assert.deepEqual(await attendanceTick(il("2026-12-09", "02:00")), {}, "a skipped tick reports nothing");
});
