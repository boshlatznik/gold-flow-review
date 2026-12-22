// LOGIX שלבים 4–5 (תוכנית audit/LOGIX-plan-for-GPT.md, צעד ח): מצבי נסיעה, סיבה לשינוי אחרי שהנהג קיבל, בדיקות אישור,
// מוביל חיצוני, OTIF והודעה לסוכן. כל חסימה היא אזהרה כשהמתג כבוי, והבוט לא עוקף אותה.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser, control } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { setModule } from "@/modules/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { handleDriverApp } from "@/lib/mes/driver-app.server";
import { handleLogisticsBot } from "@/lib/mes/logistics-bot.server";
import { approveDayPlanCore } from "@/lib/mes/api/truck-plan";
import { addDaysYmd, israelYmd } from "@/lib/mes/rules/dates";
import { BOT_LOCKED, otifLine, otifSummary, REASON_NEEDED, tripState, weekOf } from "@/lib/mes/rules/logix-trip";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
import { pinPlanClock } from "./plan-clock.ts";
pinPlanClock();
const DAY = israelYmd();
const TOMORROW = addDaysYmd(DAY, 1);

async function plant() {
  const uid = `lx-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהלת משלוחים", `${uid}@x.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל LOGIX" }));
  return { uid, plantId: ((await raw(`select plant_id from members where user_id = $1`, [uid]))[0] as any).plant_id as string };
}

let seq = 0;
/** מספר פקע לבדיקה: אקראי כמו קודם, אבל לא אחד שהקובץ כבר לקח — שני מספרים אקראיים זהים באותו מפעל נדחו ("מספר הפקע כבר קיים במפעל", CI 25.11).
 *  לא מונה רץ: המערכת עצמה פותחת פקע במספר הבא אחרי הגבוה, ומונה רץ היה נופל עליו */
const usedJobNos = new Set<string>();
function freshJobNo(base: number, range: number): string {
  let no: string;
  do no = String(base + Math.floor(Math.random() * range) + ++seq);
  while (usedJobNos.has(no));
  usedJobNos.add(no);
  return no;
}
async function issuedNote(customer: string, qty = 100) {
  const jobNo = freshJobNo(570000, 20000);
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer, itemCode: `IT-${jobNo}`, description: "קופסה", qty, dueDate: DAY } as never));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty, gross: qty } as never));
  must(await api.saveRoute({ woId, centers: ["pack"] } as never));
  must(await api.releaseWork([woId] as never));
  const plantId = ((await raw(`select plant_id from work_orders where id = $1`, [woId]))[0] as any).plant_id as string;
  must(await api.startSetup({ woId, machineId: `${plantId}-pack` } as never));
  must(await api.startRun(woId as never));
  must(await createPallet({ woId, qty, print: false } as never));
  const id = must(await api.createDelivery({ lines: [{ orderId, qty }], shipAddress: "הרצל 1" } as never)).id;
  must(await api.issueDelivery({ id } as never));
  return { id, orderId, jobNo };
}

const driver = async (action: string, body: object, token: string) =>
  handleDriverApp(new Request(`http://x/api/driver/${action}`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(body) }), action);

async function truck(name = "משאית 1") {
  const { pairCode } = must(await api.addDriverDevice({ name } as never));
  const { token } = (await (await driver("pair", { code: pairCode }, "")).json()) as { token: string };
  const deviceId = must(await api.dayPlanView({ day: DAY } as never)).devices.find((d) => d.name === name)!.id;
  return { token, deviceId };
}

const bot = async (key: string, action: string, body: object) => {
  const res = await handleLogisticsBot(new Request(`http://x/api/bot/${action}`, { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify(body) }), action);
  return { status: res.status, body: (await res.json()) as any };
};

/** סידור מחושב ביד (בלי גוגל): תחנה לכל תעודה, עם המשטחים שנבחרו */
async function planOf(plantId: string, deviceId: string, notes: { id: string; pallets?: number }[], status = "draft", day = DAY) {
  const stops = notes.map((n, i) => ({ key: `k${i}`, noteIds: [n.id], docNos: [], customer: `לקוח ${i}`, address: "הרצל 1", lat: 32, lng: 34.8, eta: "", minutes: 20, hours: "", warnings: [], pallets: n.pallets ?? 1, estimated: true }));
  await raw(
    `insert into truck_day_plans (plant_id, device_id, day, status, stale, stops, computed_at) values ($1, $2, $3::date, $4, false, $5::jsonb, now())
     on conflict (device_id, day) do update set status = excluded.status, stale = false, stops = excluded.stops, received_at = null`,
    [plantId, deviceId, day, status, JSON.stringify(stops)],
  );
}

const switchOn = async (id: "logix_blocks" | "logix_agent_notify", on = true) => must(await setModule({ id, enabled: on } as never));
const tripOf = async (deviceId: string, day = DAY) => must(await api.dayPlanView({ day } as never)).plans.find((p) => p.deviceId === deviceId)!.trip;
const lockedLog = async (plantId: string) => (await raw(`select actor_kind, input from delivery_actions where plant_id = $1 and action = 'lockedChange' order by at`, [plantId])) as any[];

test("trip states are derived: draft, approved, with the driver after the first fetch, out after a signature, done when all are signed", async () => {
  // טהור
  const f = { status: "approved", stops: 2, receivedAt: null, departedAt: "", notes: 2, shipped: 0 };
  assert.equal(tripState({ ...f, stops: 0 }), "none");
  assert.equal(tripState({ ...f, status: "draft", receivedAt: "x" }), "draft", "back to draft by the office = draft, even after the driver had it");
  assert.equal(tripState(f), "approved");
  assert.equal(tripState({ ...f, receivedAt: "x" }), "with_driver");
  assert.equal(tripState({ ...f, receivedAt: "x", departedAt: "y" }), "out");
  assert.equal(tripState({ ...f, shipped: 1 }), "out", "a carrier has no points: a signature means it left");
  assert.equal(tripState({ ...f, shipped: 2 }), "done");

  const { plantId } = await plant();
  const { token, deviceId } = await truck();
  const a = await issuedNote("לקוח א");
  const b = await issuedNote("לקוח ב");
  must(await api.assignTrucks({ day: DAY, ids: [a.id, b.id], deviceId } as never));
  await planOf(plantId, deviceId, [a, b]);
  assert.equal((await tripOf(deviceId)).state, "draft");
  must(await api.approveDayPlan({ day: DAY, deviceId } as never));
  assert.equal((await tripOf(deviceId)).state, "approved");
  assert.equal(((await driver("plan", {}, token)).status), 200);
  const first = ((await raw(`select received_at::text as t from truck_day_plans where device_id = $1`, [deviceId]))[0] as any).t;
  assert.ok(first, "the first fetch is recorded");
  await driver("plan", {}, token);
  assert.equal(((await raw(`select received_at::text as t from truck_day_plans where device_id = $1`, [deviceId]))[0] as any).t, first, "only the first fetch");
  // מודול LOGIX כבוי: המסכים מראים "מאושר" כמו קודם (סקירה 22.11)
  assert.equal((await tripOf(deviceId)).state, "approved", "module off = no new trip labels");
  await raw(`insert into plant_modules (plant_id, module_id, enabled, updated_by_name) values ($1, 'logix_ops', true, 'בדיקה') on conflict do nothing`, [plantId]);
  asUser(((await raw(`select user_id from members where plant_id = $1 limit 1`, [plantId]))[0] as any).user_id);
  const trip = await tripOf(deviceId);
  assert.equal(trip.state, "with_driver");
  assert.equal(trip.label, "אצל הנהג");
  await raw(`update deliveries set status = 'shipped', pod_signed_at = now() where id = $1`, [a.id]);
  assert.equal((await tripOf(deviceId)).state, "out");
  await raw(`update deliveries set status = 'shipped', pod_signed_at = now() where id = $1`, [b.id]);
  assert.equal((await tripOf(deviceId)).state, "done");
  const week = must(await api.weekPlanView({ from: DAY } as never));
  assert.equal(week.days[0]!.trucks.find((t) => t.deviceId === deviceId)!.trip?.state, "done", "the week board shows it too");
});

test("after the driver has the plan: switch off = the change goes through and the log says 'no reason'; switch on = a reason is needed, and it is logged", async () => {
  const { plantId } = await plant();
  const { token, deviceId } = await truck();
  const a = await issuedNote("לקוח א");
  const b = await issuedNote("לקוח ב");
  must(await api.assignTrucks({ day: DAY, ids: [a.id, b.id], deviceId } as never));
  await planOf(plantId, deviceId, [a, b]);
  must(await api.approveDayPlan({ day: DAY, deviceId } as never));
  // approved, the driver hasn't fetched: no lock, no log
  must(await api.setDeparture({ day: DAY, deviceId, minute: 480 } as never));
  assert.equal((await lockedLog(plantId)).length, 0, "not locked before the driver has it");

  const lockAgain = async () => {
    await planOf(plantId, deviceId, [a, b], "approved");
    await driver("plan", {}, token);
  };
  await lockAgain();
  // switch off: exactly the old behaviour, plus a warning in the log
  must(await api.assignTrucks({ day: DAY, ids: [b.id], deviceId: "" } as never));
  let log = await lockedLog(plantId);
  assert.equal(log.length, 1);
  assert.equal(log[0].input.change, "assignTrucks");
  assert.match(log[0].input.warning, /בלי סיבה/);
  assert.equal((await raw(`select count(*)::int as n from truck_assignments where delivery_id = $1`, [b.id]))[0]!.n, 0, "the note left the truck as before");

  // DISPATCH-V2 (the owner 1.12): taking a stop off a plan the driver has keeps it live (approved, received), so bringing it back is a locked change too
  const live = (await raw(`select status, received_at is not null as received from truck_day_plans where device_id = $1 and day = $2::date`, [deviceId, DAY]))[0] as any;
  assert.deepEqual(live, { status: "approved", received: true }, "the plan stays with the driver");
  await switchOn("logix_blocks");
  must(await api.assignTrucks({ day: DAY, ids: [b.id], deviceId, reason: "חזרה לסידור" } as never));
  await lockAgain();
  const refused = await api.assignTrucks({ day: DAY, ids: [b.id], deviceId: "" } as never);
  assert.ok(!refused.ok && refused.error === REASON_NEEDED, JSON.stringify(refused));
  assert.equal((await raw(`select count(*)::int as n from truck_assignments where delivery_id = $1`, [b.id]))[0]!.n, 1, "nothing changed");
  const departure = await api.setDeparture({ day: DAY, deviceId, minute: 600 } as never);
  assert.ok(!departure.ok && departure.error === REASON_NEEDED);
  const unapprove = await api.approveDayPlan({ day: DAY, deviceId, approve: false } as never);
  assert.ok(!unapprove.ok && unapprove.error === REASON_NEEDED);
  must(await api.assignTrucks({ day: DAY, ids: [b.id], deviceId: "", reason: "הלקוח ביקש מחר" } as never));
  log = await lockedLog(plantId);
  assert.equal(log.at(-1).input.reason, "הלקוח ביקש מחר");
  assert.equal(log.at(-1).input.warning, "");
  assert.match(log.at(-1).input.trucks[0], /אצל הנהג/);
});

test("the bot can't bypass it: with the switch on it is refused even with a reason; off, it goes through with a warning", async () => {
  const { plantId } = await plant();
  const { token, deviceId } = await truck();
  const a = await issuedNote("לקוח א");
  const b = await issuedNote("לקוח ב");
  const { key } = must(await api.createLogisticsBotKey());
  must(await api.assignTrucks({ day: DAY, ids: [a.id, b.id], deviceId } as never));
  await planOf(plantId, deviceId, [a, b], "approved");
  await driver("plan", {}, token);

  await switchOn("logix_blocks");
  for (const [action, body] of [
    ["assign", { date: DAY, ids: [b.id], truck: "", reason: "שקר" }],
    ["order", { date: DAY, truck: deviceId, keys: ["k1", "k0"], reason: "שקר" }],
    ["departure", { date: DAY, truck: deviceId, time: "10:00", reason: "שקר" }],
    ["compute", { date: DAY, truck: deviceId, reason: "שקר" }],
  ] as const) {
    const r = await bot(key, action, body);
    assert.equal(r.status, 400, `${action}: ${JSON.stringify(r.body)}`);
    assert.equal(r.body.error, BOT_LOCKED, action);
  }
  assert.equal(((await raw(`select status from truck_day_plans where device_id = $1`, [deviceId]))[0] as any).status, "approved", "the plan is untouched");
  assert.equal((await bot(key, "approve", { date: DAY, truck: deviceId })).status, 404, "and there is no bot approve");

  await switchOn("logix_blocks", false);
  const r = await bot(key, "assign", { date: DAY, ids: [b.id], truck: "" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const log = await lockedLog(plantId);
  assert.equal(log.at(-1).actor_kind, "bot");
  assert.match(log.at(-1).input.warning, /הבוט/);
});

test("the driver's replan is not touched: no reason, no log, the plan stays approved (the owner 19.11)", async () => {
  const { plantId } = await plant();
  const { token, deviceId } = await truck();
  const a = await issuedNote("לקוח א");
  must(await api.assignTrucks({ day: DAY, ids: [a.id], deviceId } as never));
  await planOf(plantId, deviceId, [a], "approved");
  await raw(`update truck_day_plans set computed_at = now() - interval '1 hour' where device_id = $1`, [deviceId]);
  await driver("plan", {}, token);
  await switchOn("logix_blocks");
  // בלי גוגל החישוב נכשל באותה תשובה כמו קודם (409), ולא בבקשת סיבה
  const res = await driver("replan", { lat: 32.1, lng: 34.9 }, token);
  const body = (await res.json()) as any;
  assert.notEqual(body.message, REASON_NEEDED);
  assert.notEqual(body.message, BOT_LOCKED);
  assert.equal((await lockedLog(plantId)).length, 0);
});

test("approval checks: capacity, the same note on another day, an inactive vehicle — a warning when off, a block when on", async () => {
  const { plantId } = await plant();
  const { deviceId } = await truck();
  const other = await truck("משאית 2");
  must(await api.saveVehicle({ id: deviceId, name: "משאית 1", capacity: 2, trailer: 0 } as never));
  const a = await issuedNote("לקוח א");
  must(await api.assignTrucks({ day: DAY, ids: [a.id], deviceId } as never));
  await raw(`insert into truck_assignments (plant_id, day, delivery_id, device_id) values ($1, $2::date, $3, $4)`, [plantId, TOMORROW, a.id, other.deviceId]);
  await planOf(plantId, deviceId, [{ id: a.id, pallets: 5 }]);

  let checks = must(await api.approvalChecksView({ day: DAY, deviceId } as never));
  assert.equal(checks.blocking, false);
  assert.ok(checks.problems.some((p) => p.startsWith("קיבולת: 5 משטחים, ובמשאית 2")), JSON.stringify(checks));
  assert.ok(checks.problems.some((p) => p.includes("משובצת גם") && p.includes("משאית 2")), JSON.stringify(checks));
  // מתג כבוי: מאשרים כמו קודם, והאזהרות ביומן
  must(await api.approveDayPlan({ day: DAY, deviceId } as never));
  const logged = (await raw(`select input from delivery_actions where plant_id = $1 and action = 'approveDayPlan' order by at desc limit 1`, [plantId]))[0] as any;
  assert.equal(logged.input.warnings.length, 2);

  await switchOn("logix_blocks");
  await planOf(plantId, deviceId, [{ id: a.id, pallets: 5 }]);
  checks = must(await api.approvalChecksView({ day: DAY, deviceId } as never));
  assert.equal(checks.blocking, true);
  const blocked = await api.approveDayPlan({ day: DAY, deviceId } as never);
  assert.ok(!blocked.ok && blocked.error.startsWith("אי אפשר לאשר: קיבולת"), JSON.stringify(blocked));
  assert.equal(((await raw(`select status from truck_day_plans where device_id = $1`, [deviceId]))[0] as any).status, "draft");

  // מתקנים: נגרר, ויום אחד בלבד — עובר
  must(await api.saveVehicle({ id: deviceId, name: "משאית 1", capacity: 2, trailer: 4 } as never));
  must(await api.setTrailer({ day: DAY, deviceId, on: true } as never));
  await raw(`delete from truck_assignments where delivery_id = $1 and day = $2::date`, [a.id, TOMORROW]);
  await planOf(plantId, deviceId, [{ id: a.id, pallets: 5 }]);
  assert.deepEqual(must(await api.approvalChecksView({ day: DAY, deviceId } as never)).problems, []);
  must(await api.approveDayPlan({ day: DAY, deviceId } as never));

  // רכב מוסתר
  await raw(`update driver_devices set active = false where id = $1`, [deviceId]);
  await planOf(plantId, deviceId, [{ id: a.id, pallets: 1 }]);
  const hidden = await api.approveDayPlan({ day: DAY, deviceId } as never);
  assert.ok(!hidden.ok && hidden.error.includes("לא פעיל"), JSON.stringify(hidden));
});

test("an external carrier is a vehicle with no phone and no tracking, on the day and week boards", async () => {
  const { plantId } = await plant();
  const { id } = must(await api.saveVehicle({ name: "מוביל חיצוני – הובלות כהן", capacity: 10, trailer: 0, carrier: true } as never));
  const row = (await raw(`select kind, default_phone_id from driver_devices where id = $1`, [id]))[0] as any;
  assert.equal(row.kind, "carrier");
  assert.equal(row.default_phone_id, null);
  const view = must(await api.dayPlanView({ day: DAY } as never));
  assert.equal(view.devices.find((d) => d.id === id)?.carrier, true);
  assert.ok(view.capacities.some((c) => c.id === id && c.capacity === 10));
  const week = must(await api.weekPlanView({ from: DAY } as never));
  assert.equal(week.devices.find((d) => d.id === id)?.carrier, true);
  const a = await issuedNote("לקוח א");
  must(await api.assignTrucks({ day: DAY, ids: [a.id], deviceId: id } as never));
  assert.equal(must(await api.weekPlanView({ from: DAY } as never)).days[0]!.trucks.find((t) => t.deviceId === id)!.notes, 1);
  const trucks = must(await api.trucksView());
  assert.equal(trucks.find((t: any) => t.id === id)?.kind, "carrier");
  // עריכה רגילה לא הופכת אותו לרכב, וטלפון קבוע נדחה
  must(await api.saveVehicle({ id, name: "הובלות כהן", capacity: 12, trailer: 0 } as never));
  assert.equal(((await raw(`select kind from driver_devices where id = $1`, [id]))[0] as any).kind, "carrier");
  const phone = await truck("טלפון");
  const r = await api.saveVehicle({ id, name: "הובלות כהן", capacity: 12, trailer: 0, carrier: true, defaultPhoneId: phone.deviceId } as never);
  assert.ok(!r.ok && r.error.includes("אין טלפון"));
  // אין לו מעקב: לא מופיע במצב החי
  const live = must(await api.dispatchLive({ day: DAY } as never));
  assert.ok(!live.live.some((l: any) => l.deviceId === id));
  void plantId;
});

test("OTIF: on time against the order date, in full against the ordered qty, by customer, week and month; promised dates win once the table exists", async () => {
  // טהור
  const base = { orderId: "o", jobNo: "1", customer: "א", ordered: 100, promised: "2026-11-10", promisedFrom: "due" as const };
  const two = otifLine({ ...base, deliveries: [{ day: "2026-11-09", qty: 60 }, { day: "2026-11-12", qty: 40 }] });
  assert.equal(two.deliveredDay, "2026-11-12", "full on the day the last part came");
  assert.equal(two.onTime, false);
  assert.equal(two.inFull, true);
  const short = otifLine({ ...base, deliveries: [{ day: "2026-11-09", qty: 95 }] });
  assert.equal(short.inFull, false);
  assert.equal(otifLine({ ...base, deliveries: [{ day: "2026-11-09", qty: 95 }] }, 0.05).inFull, true, "5% tolerance");
  assert.equal(otifLine({ ...base, promised: "", promisedFrom: "", deliveries: [{ day: "2026-11-09", qty: 100 }] }).onTime, null);
  assert.equal(weekOf("2026-11-12"), "2026-11-08", "weeks start on Sunday");
  const sum = otifSummary([two, short, otifLine({ ...base, customer: "ב", deliveries: [{ day: "2026-11-09", qty: 100 }] })], "customer");
  assert.deepEqual(sum.map((r) => [r.key, r.orders, r.pctOtif]), [["א", 2, 0], ["ב", 1, 100]]);

  const { plantId } = await plant();
  const onTime = await issuedNote("לקוח זריז");
  const late = await issuedNote("לקוח מאחר");
  const partial = await issuedNote("לקוח זריז");
  const open = await issuedNote("לקוח פתוח");
  await raw(`update orders set due_date = $1::date where id = $2`, [addDaysYmd(DAY, -3), late.orderId]);
  await raw(`update orders set qty_ordered = 200 where id = $1`, [partial.orderId]);
  await raw(`update deliveries set status = 'shipped', pod_signed_at = now(), shipped_at = now() where id = any($1::text[])`, [[onTime.id, late.id, partial.id]]);
  void open;
  const v = must(await api.otifView({ by: "customer" } as never));
  // 0285 (logix-ops) is merged now: the table exists, and with no row the due date counts
  assert.equal(v.promisedTable, true);
  assert.equal(v.lines.length, 3, "the open note is not delivered");
  const line = (id: string) => v.lines.find((l) => l.orderId === id)!;
  assert.deepEqual([line(onTime.orderId).onTime, line(onTime.orderId).inFull], [true, true]);
  assert.deepEqual([line(late.orderId).onTime, line(late.orderId).inFull], [false, true]);
  assert.deepEqual([line(partial.orderId).onTime, line(partial.orderId).inFull], [true, false]);
  assert.equal(v.total!.orders, 3);
  assert.equal(v.total!.pctOtif, 33.3);
  assert.deepEqual(v.rows.map((r) => r.key), ["לקוח זריז", "לקוח מאחר"]);
  assert.equal(must(await api.otifView({ by: "month" } as never)).rows[0]!.key, DAY.slice(0, 7));
  assert.equal(must(await api.otifView({ by: "week" } as never)).rows[0]!.key, weekOf(DAY));
  assert.equal(must(await api.otifView({ by: "customer", from: addDaysYmd(DAY, -30), to: addDaysYmd(DAY, -1) } as never)).lines.length, 0, "the range is by delivery day");

  // הטבלה של LOGIX שלב 2 (0285 בענף אחר): המובטח קודם לתאריך ההזמנה
  await raw(`create table if not exists promised_dates (plant_id text not null, order_id text not null, part integer not null default 1, requested date, proposed date, promised date,
    set_by text not null default '', set_by_name text not null default '', set_at timestamptz not null default now(), source text not null default 'office', status text not null default 'proposed', primary key (plant_id, order_id, part))`);
  await raw(`insert into promised_dates (plant_id, order_id, promised, status) values ($1, $2, $3::date, 'promised'), ($1, $4, $5::date, 'proposed')`, [plantId, onTime.orderId, addDaysYmd(DAY, -1), late.orderId, addDaysYmd(DAY, 5)]);
  const p = must(await api.otifView({ by: "customer" } as never));
  assert.equal(p.promisedTable, true);
  const pl = (id: string) => p.lines.find((l) => l.orderId === id)!;
  assert.deepEqual([pl(onTime.orderId).promisedFrom, pl(onTime.orderId).onTime], ["promised", false], "promised yesterday, delivered today");
  assert.deepEqual([pl(late.orderId).promisedFrom, pl(late.orderId).onTime], ["due", false], "a proposal is not a promise");
});

test("agent notice: off by default; on, a changed day or truck opens one task for the customer's agent, and later changes add lines", async () => {
  const { plantId } = await plant();
  const agent = `agent-${crypto.randomUUID().slice(0, 6)}`;
  await raw(`insert into customers (id, plant_id, name, agent_user_id) values ($1, $2, 'לקוח של סוכן', $3)`, [crypto.randomUUID(), plantId, agent]);
  const t1 = await truck("משאית 1");
  const t2 = await truck("משאית 2");
  const note = await issuedNote("לקוח של סוכן");
  const tasks = async () => (await raw(`select title, description, assignee_user_id, status from tasks where plant_id = $1 and kind = 'logix_agent_change'`, [plantId])) as any[];

  must(await api.assignTrucks({ day: DAY, ids: [note.id], deviceId: t1.deviceId } as never));
  must(await api.assignTrucks({ day: DAY, ids: [note.id], deviceId: t2.deviceId } as never));
  assert.equal((await tasks()).length, 0, "switch off: nothing");

  await switchOn("logix_agent_notify");
  must(await api.assignTrucks({ day: DAY, ids: [note.id], deviceId: t1.deviceId } as never));
  let list = await tasks();
  assert.equal(list.length, 1);
  assert.equal(list[0].assignee_user_id, agent);
  assert.match(list[0].title, new RegExp(`פקע ${note.jobNo}`));
  assert.match(list[0].description, /משאית 2 ← .*משאית 1/);
  must(await api.assignTrucks({ day: DAY, ids: [note.id], deviceId: "" } as never));
  list = await tasks();
  assert.equal(list.length, 1, "one open task per order");
  assert.equal(list[0].description.split("\n").length, 2);
  assert.match(list[0].description, /הוצאה מהשיבוץ/);

  // שבוע: פקע בלי תעודה — שיבוץ ראשון לא שינוי, יום אחר כן
  const job = must(await api.createOrder({ jobNo: String(590000 + ++seq), orderNo: "PO-W", customer: "לקוח של סוכן", itemCode: "IT-W", description: "קופסה", qty: 10, dueDate: DAY } as never));
  must(await api.planJob({ day: DAY, orderId: job.id, deviceId: t1.deviceId } as never));
  assert.equal((await tasks()).length, 1);
  must(await api.planJob({ day: TOMORROW, orderId: job.id, deviceId: t1.deviceId } as never));
  list = await tasks();
  assert.equal(list.length, 2);
  // לקוח בלי סוכן: אין משימה
  const lone = await issuedNote("לקוח בלי סוכן");
  must(await api.assignTrucks({ day: DAY, ids: [lone.id], deviceId: t1.deviceId } as never));
  must(await api.assignTrucks({ day: DAY, ids: [lone.id], deviceId: t2.deviceId } as never));
  assert.equal((await tasks()).length, 2);
});

test("review 22.11: a mixed assign is one transaction, and a note leaving another day's received plan is guarded too", async () => {
  const { plantId } = await plant();
  const t1 = (await truck("משאית 1")).deviceId;
  const t2 = (await truck("משאית 2")).deviceId;
  const x = await issuedNote("לקוח מחר");
  const a = await issuedNote("לקוח פקע");
  // X מחר על T1, הסידור אושר והנהג קיבל
  must(await api.assignTrucks({ day: TOMORROW, ids: [x.id], deviceId: t1 } as never));
  await planOf(plantId, t1, [x], "approved", TOMORROW);
  await raw(`update truck_day_plans set received_at = now(), approved_at = now() where device_id = $1 and day = $2::date`, [t1, TOMORROW]);
  // חלק הפקע A על T1 היום
  await raw(`insert into truck_planned_jobs (plant_id, day, order_id, device_id, part) values ($1, $2::date, $3, $4, 1)`, [plantId, DAY, a.orderId, t1]);

  await switchOn("logix_blocks");
  const r = await api.assignTrucks({ day: DAY, ids: [`order:${a.orderId}`, x.id], deviceId: t2, reason: "" } as never);
  assert.equal(r.ok, false);
  assert.equal((r as any).error, REASON_NEEDED);
  assert.equal(((await raw(`select device_id from truck_planned_jobs where order_id = $1`, [a.orderId]))[0] as any).device_id, t1, "the job part did not move alone");
  const xr = (await raw(`select day::text as day, device_id from truck_assignments where delivery_id = $1`, [x.id])) as any[];
  assert.deepEqual(xr, [{ day: TOMORROW, device_id: t1 }], "the note stays on tomorrow's received plan");
  assert.equal(((await raw(`select status from truck_day_plans where device_id = $1 and day = $2::date`, [t1, TOMORROW]))[0] as any).status, "approved");

  const { key } = must(await api.createLogisticsBotKey());
  const b = await bot(key, "assign", { date: DAY, ids: [x.id], truck: t2, reason: "סיבה" });
  assert.equal(b.status, 400, JSON.stringify(b.body));
  assert.equal(b.body.error, BOT_LOCKED, "the bot can't pull a note off another day's received plan");

  must(await api.assignTrucks({ day: DAY, ids: [`order:${a.orderId}`, x.id], deviceId: t2, reason: "הלקוח הקדים" } as never));
  assert.equal(((await raw(`select device_id from truck_planned_jobs where order_id = $1`, [a.orderId]))[0] as any).device_id, t2);
  assert.deepEqual((await raw(`select day::text as day, device_id from truck_assignments where delivery_id = $1`, [x.id])) as any[], [{ day: DAY, device_id: t2 }]);
  assert.ok((await lockedLog(plantId)).some((l) => l.input.change === "moveNoteDay" && l.input.reason === "הלקוח הקדים"));
  await switchOn("logix_blocks", false);
});

test("review 22.11: the bot's trailer, place, vehicle-active and vehicle-phone writes are refused on a received plan with the block on", async () => {
  const { plantId } = await plant();
  const { token, deviceId } = await truck();
  const a = await issuedNote("לקוח א");
  must(await api.assignTrucks({ day: DAY, ids: [a.id], deviceId } as never));
  await planOf(plantId, deviceId, [a], "approved");
  await driver("plan", {}, token);
  const { key } = must(await api.createLogisticsBotKey());
  await switchOn("logix_blocks");
  for (const [action, body] of [
    ["trailer", { date: DAY, truck: deviceId, on: false }],
    ["place", { date: DAY, key: a.id, address: "רחוב אחר 5" }],
    ["vehicle-active", { truck: deviceId, active: false }],
    ["vehicle-phone", { date: DAY, truck: deviceId, phoneId: "" }],
  ] as const) {
    const r = await bot(key, action, body);
    assert.equal(r.status, 400, `${action}: ${JSON.stringify(r.body)}`);
    assert.equal(r.body.error, BOT_LOCKED, action);
  }
  assert.equal(((await raw(`select status from truck_day_plans where device_id = $1`, [deviceId]))[0] as any).status, "approved", "the plan is untouched");
  assert.equal(((await raw(`select active from driver_devices where id = $1`, [deviceId]))[0] as any).active, true);
  assert.equal(((await raw(`select ship_address from deliveries where id = $1`, [a.id]))[0] as any).ship_address, "הרצל 1");
  await switchOn("logix_blocks", false);
});

// ───────────── LOGIX-1 (26.11): OTIF במסירה חלקית, ונעילת הסידור בטרנזקציה ─────────────

test("LOGIX-1 OTIF: a partial delivery applied at signing counts what was delivered, so it is not 'in full'", async () => {
  await plant();
  const full = await issuedNote("לקוח מלא");
  const part = await issuedNote("לקוח חלקי");
  const none = await issuedNote("לקוח חזר");
  await raw(`update deliveries set status = 'shipped', pod_name = 'חתום', pod_signed_at = now(), shipped_at = now() where id = any($1::text[])`, [[full.id, part.id, none.id]]);
  // הנהג מסר 40 מתוך 100, והחתימה החילה את זה (delivered_at); בתעודה השלישית הכול חזר
  await raw(`update delivery_lines set delivered_qty = 40, delivered_reason = 'לא נכנס', delivered_at = now() where delivery_id = $1`, [part.id]);
  await raw(`update delivery_lines set delivered_qty = 0, delivered_reason = 'סגור', delivered_at = now() where delivery_id = $1`, [none.id]);
  // כמות שהוקלדה ולא הוחלה בחתימה (delivered_at ריק) לא נספרת: הכמות של השורה
  await raw(`update delivery_lines set delivered_qty = 10 where delivery_id = $1`, [full.id]);
  const v = must(await api.otifView({ by: "customer" } as never));
  const line = (id: string) => v.lines.find((l) => l.orderId === id)!;
  assert.deepEqual([line(full.orderId).delivered, line(full.orderId).inFull], [100, true], "no partial delivery: the line's qty, as always");
  assert.deepEqual([line(part.orderId).delivered, line(part.orderId).inFull], [40, false], "40 of 100 delivered is not in full");
  assert.deepEqual([line(none.orderId).delivered, line(none.orderId).inFull], [0, false], "everything came back");
  assert.equal(must(await api.otifView({ by: "customer", tolerance: 0.1 } as never)).lines.find((l) => l.orderId === part.orderId)!.inFull, false, "not within 10% either");
});

/** פקודות שנגעו בסידור מחוץ לטרנזקציה בזמן הפעולה: FOR UPDATE (לא נועל כלום בלי טרנזקציה) או כתיבה ל־truck_day_plans */
async function outsideTx<T>(fn: () => Promise<T>): Promise<{ value: T; outside: string[] }> {
  const seen: string[] = [];
  control.onRows = (text: string) => seen.push(text.replace(/\s+/g, " ").trim());
  try {
    const value = await fn();
    return { value, outside: seen.filter((t) => /for update/i.test(t) || /^(update|insert into) truck_day_plans/i.test(t)) };
  } finally {
    control.onRows = undefined;
  }
}
const planRow = async (deviceId: string, day = DAY) =>
  (await raw(`select status, stale, approved_by_name, received_at is not null as received, depart_minute, trailer, phone_id, jsonb_array_length(stops) as stops from truck_day_plans where device_id = $1 and day = $2::date`, [deviceId, day]))[0] as any;

test("LOGIX-1 plan lock: every office change checks the received plan and writes inside one transaction (no FOR UPDATE and no plan write outside it)", async () => {
  const { plantId } = await plant();
  const { token, deviceId } = await truck();
  const a = await issuedNote("לקוח א");
  const b = await issuedNote("לקוח ב");
  must(await api.assignTrucks({ day: DAY, ids: [a.id, b.id], deviceId } as never));
  const received = async () => {
    await planOf(plantId, deviceId, [a, b], "approved");
    assert.equal((await driver("plan", {}, token)).status, 200);
    assert.equal((await planRow(deviceId)).received, true);
  };
  const { deviceId: phoneId } = await truck("טלפון נוסף");
  const ops: [string, () => Promise<R<unknown>>][] = [
    ["approveDayPlan", () => api.approveDayPlan({ day: DAY, deviceId } as never)],
    ["unapproveDayPlan", () => api.approveDayPlan({ day: DAY, deviceId, approve: false } as never)],
    ["saveStopOrder", () => api.saveStopOrder({ day: DAY, deviceId, keys: ["k1", "k0"] } as never)],
    ["setDeparture", () => api.setDeparture({ day: DAY, deviceId, minute: 500 } as never)],
    ["setNotePlace", () => api.setNotePlace({ day: DAY, deviceId, noteId: a.id, place: "32.0853, 34.7818" } as never)],
    ["setTrailer", () => api.setTrailer({ day: DAY, deviceId, on: false } as never)],
    ["setVehiclePhone", () => api.setVehiclePhone({ day: DAY, deviceId, phoneId } as never)],
    ["setDeliveryPlace", () => api.setDeliveryPlace({ day: DAY, key: a.id, address: "רחוב אחר 5" } as never)],
    ["setDeviceActive", () => api.setDeviceActive({ id: deviceId, active: false } as never)],
  ];
  must(await api.saveTruckSettings({ depot: "32.9, 35.3", startMinute: 0, endMinute: 1439, unloadMinutes: 20, extraNoteMinutes: 5 } as never));
  // מתג כבוי: הכול עובר כמו היום, עם אזהרה ביומן (חוץ מאישור, שאינו שינוי בסידור נעול)
  for (const [name, op] of ops) {
    await received();
    const before = (await lockedLog(plantId)).length;
    const r = await outsideTx(op);
    must(r.value as R<unknown>);
    assert.deepEqual(r.outside, [], `${name}: ran outside a transaction`);
    assert.equal((await lockedLog(plantId)).length - before, name === "approveDayPlan" ? 0 : 1, `${name}: one warning in the log, as today`);
  }
  must(await api.setDeviceActive({ id: deviceId, active: true } as never));
  // מתג דולק, בלי סיבה: נדחה, ושום דבר לא נכתב (גם לא חצי)
  await switchOn("logix_blocks");
  for (const [name, op] of ops.slice(1)) {
    await received();
    const before = await planRow(deviceId);
    const r = await outsideTx(op);
    assert.ok(!r.value.ok && (r.value as { error: string }).error === REASON_NEEDED, `${name}: ${JSON.stringify(r.value)}`);
    assert.deepEqual(r.outside, [], `${name}: ran outside a transaction`);
    assert.deepEqual(await planRow(deviceId), before, `${name}: the plan is untouched`);
  }
  assert.equal(((await raw(`select active from driver_devices where id = $1`, [deviceId]))[0] as any).active, true);
  assert.equal(((await raw(`select ship_address from deliveries where id = $1`, [a.id]))[0] as any).ship_address, "רחוב אחר 5", "only the switch-off change is there");
  await switchOn("logix_blocks", false);
});

test("LOGIX-1 plan lock: computing a plan again refuses before Google is called, and the final check and the write are one transaction", async () => {
  const { plantId } = await plant();
  const { token, deviceId } = await truck();
  const a = await issuedNote("לקוח א");
  must(await api.saveTruckSettings({ depot: "32.9, 35.3", startMinute: 0, endMinute: 1439, unloadMinutes: 20, extraNoteMinutes: 5 } as never));
  // סידור מאושר שהנהג קיבל, והתעודה כבר לא על המשאית: חישוב מחדש מרוקן אותו (בלי קריאה לגוגל)
  await planOf(plantId, deviceId, [a], "approved");
  await driver("plan", {}, token);
  assert.equal((await planRow(deviceId)).received, true);
  const realFetch = globalThis.fetch;
  let googleCalls = 0;
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    if (/googleapis\.com/.test(String(url))) googleCalls++;
    return realFetch(url as never, init);
  }) as typeof fetch;
  process.env.GOOGLE_ROUTE_KEY_JSON = JSON.stringify({ client_email: "user56@example.com", project_id: "p", private_key: "k" });
  // the clock at 10:00 of DAY in Israel: after 23:00 the day has less than an hour left, and computing would stop on "the day is over"
  // before the lock is checked (the test failed every night, on main too)
  const realNow = Date.now;
  Date.now = () => new Date(`${DAY}T08:00:00Z`).getTime();
  try {
    await switchOn("logix_blocks");
    const refused = await outsideTx(() => api.computeDayPlan({ day: DAY, deviceId } as never));
    assert.ok(!refused.value.ok && refused.value.error === REASON_NEEDED, JSON.stringify(refused.value));
    assert.deepEqual([googleCalls, (await planRow(deviceId)).status, (await lockedLog(plantId)).length], [0, "approved", 0], "refused first: no Google call, no write, no log");
    const ok = await outsideTx(() => api.computeDayPlan({ day: DAY, deviceId, reason: "הלקוח ביטל" } as never));
    must(ok.value);
    assert.deepEqual(ok.outside, [], "the plan was written outside a transaction");
    const row = await planRow(deviceId);
    assert.deepEqual([row.status, row.stops], ["draft", 0]);
    const log = await lockedLog(plantId);
    assert.equal(log.length, 1, "logged once: the early check does not log");
    assert.deepEqual([log[0].input.change, log[0].input.reason], ["computeDayPlan", "הלקוח ביטל"]);
  } finally {
    globalThis.fetch = realFetch;
    Date.now = realNow;
    delete process.env.GOOGLE_ROUTE_KEY_JSON;
    await switchOn("logix_blocks", false);
  }
});

test("LOGIX-1 plan lock: two approvals at the same moment end in one consistent state", async () => {
  const { uid, plantId } = await plant();
  const { deviceId } = await truck();
  const a = await issuedNote("לקוח א");
  must(await api.assignTrucks({ day: DAY, ids: [a.id], deviceId } as never));
  const actor = (name: string) => ({ plantId, userId: uid, displayName: name });
  const input = (approve: boolean) => ({ day: DAY, deviceId, reason: "", approve });

  // שני אנשים מאשרים יחד: מאושר פעם אחת, על שם אחד מהם, ושניהם ביומן
  await planOf(plantId, deviceId, [a]);
  const both = await Promise.allSettled([approveDayPlanCore(actor("דנה"), input(true)), approveDayPlanCore(actor("יוסי"), input(true))]);
  assert.deepEqual(both.map((r) => r.status), ["fulfilled", "fulfilled"]);
  let row = await planRow(deviceId);
  assert.equal(row.status, "approved");
  assert.ok(["דנה", "יוסי"].includes(row.approved_by_name), row.approved_by_name);
  assert.equal(row.received, false);

  // אישור ושינוי שעת יציאה באותו רגע: בכל סדר, הסידור לא נשאר "מאושר" כשהוא מסומן לחישוב מחדש
  for (let i = 0; i < 6; i++) {
    await planOf(plantId, deviceId, [a]);
    await raw(`update truck_day_plans set depart_minute = null where device_id = $1`, [deviceId]);
    const pair = i % 2 ? [approveDayPlanCore(actor("דנה"), input(true)), api.setDeparture({ day: DAY, deviceId, minute: 400 + i } as never)] : [api.setDeparture({ day: DAY, deviceId, minute: 400 + i } as never), approveDayPlanCore(actor("דנה"), input(true))];
    const done = await Promise.allSettled(pair);
    row = await planRow(deviceId);
    assert.deepEqual([row.status, row.stale, row.depart_minute], ["draft", true, 400 + i], `round ${i}: approved while stale (${JSON.stringify(done.map((d) => d.status))})`);
  }

  // בדיוק בין הבדיקה של האישור לכתיבה שלו נכנס שינוי אחר (תעודה השתנתה: הסידור מסומן לחישוב מחדש). לפני LOGIX-1 הבדיקה רצה מחוץ לטרנזקציה,
  // והאישור נכתב מעל השינוי: "מאושר" ו"לחשב מחדש" יחד. עכשיו שורת הסידור נעולה מהבדיקה עד הכתיבה, ושינוי אחר מחכה לסוף
  await planOf(plantId, deviceId, [a]);
  let between: Promise<unknown> | null = null;
  control.onRows = (text: string) => {
    if (between || !/select stale from truck_day_plans/.test(text)) return;
    between = raw(`update truck_day_plans set stale = true, status = 'draft', approved_at = null, approved_by_name = '' where device_id = $1 and day = $2::date`, [deviceId, DAY]);
  };
  try {
    await approveDayPlanCore(actor("דנה"), input(true));
    await between;
  } finally {
    control.onRows = undefined;
  }
  row = await planRow(deviceId);
  assert.ok(!(row.status === "approved" && row.stale), "approved on top of a change that came between the check and the write");
  assert.equal(between, null, "the approval read the plan outside its transaction");

  // אישור וביטול אישור באותו רגע: או שהביטול רץ אחרי האישור (טיוטה), או לפניו (מאושר) — ותמיד "אצל הנהג" מתאפס באישור
  await planOf(plantId, deviceId, [a], "approved");
  await raw(`update truck_day_plans set received_at = now() where device_id = $1`, [deviceId]);
  await switchOn("logix_blocks");
  const [ap, un] = await Promise.allSettled([approveDayPlanCore(actor("דנה"), input(true)), approveDayPlanCore(actor("יוסי"), input(false))]);
  await switchOn("logix_blocks", false);
  row = await planRow(deviceId);
  assert.equal(ap.status, "fulfilled");
  assert.equal(row.received, false, "re-approval waits for the phone's next fetch");
  assert.equal(row.status, un.status === "fulfilled" ? "draft" : "approved");
  if (un.status === "rejected") assert.equal((un.reason as Error).message, REASON_NEEDED, "refused only because the driver had the plan at that moment");
});

test("LOGIX-1 plan lock: a change racing the driver's first fetch either sees it (reason / refusal) or the driver did not get the plan — never both", async () => {
  const { plantId } = await plant();
  const { token, deviceId } = await truck();
  const a = await issuedNote("לקוח א");
  const b = await issuedNote("לקוח ב");
  must(await api.assignTrucks({ day: DAY, ids: [a.id, b.id], deviceId } as never));
  must(await api.saveTruckSettings({ depot: "32.9, 35.3", startMinute: 0, endMinute: 1439, unloadMinutes: 20, extraNoteMinutes: 5 } as never));
  await switchOn("logix_blocks");
  const changes: [string, (reason?: string) => Promise<R<unknown>>][] = [
    ["saveStopOrder", (reason) => api.saveStopOrder({ day: DAY, deviceId, keys: ["k1", "k0"], reason } as never)],
    ["unapproveDayPlan", (reason) => api.approveDayPlan({ day: DAY, deviceId, approve: false, reason } as never)],
    ["setDeparture", (reason) => api.setDeparture({ day: DAY, deviceId, minute: 510, reason } as never)],
    ["setNotePlace", (reason) => api.setNotePlace({ day: DAY, deviceId, noteId: a.id, place: "32.0853, 34.7818", reason } as never)],
  ];
  for (const [name, change] of changes) {
    // הטלפון מושך את הסידור רגע לפני שהטרנזקציה של השינוי נפתחת: השינוי רואה "אצל הנהג" ונדחה בלי סיבה
    await planOf(plantId, deviceId, [a, b], "approved");
    control.beforeTransaction = async () => void (await driver("plan", {}, token));
    const refused = await change();
    assert.equal(control.beforeTransaction, null, `${name}: the check and the write did not open a transaction`);
    assert.ok(!refused.ok && refused.error === REASON_NEEDED, `${name}: ${JSON.stringify(refused)}`);
    let row = await planRow(deviceId);
    assert.deepEqual([row.status, row.received], ["approved", true], `${name}: refused, the driver keeps the approved plan`);
    // עם סיבה: עובר, והיומן יודע שהנהג כבר קיבל
    const logged = (await lockedLog(plantId)).length;
    must(await change("תיאום עם הלקוח"));
    assert.equal((await lockedLog(plantId)).length, logged + 1, `${name}: the change that saw it is logged`);
    // הטלפון מושך רגע אחרי שהשינוי נכתב: הסידור כבר טיוטה, הנהג לא מקבל אותו, והשינוי לא נרשם כשינוי בסידור נעול
    await planOf(plantId, deviceId, [a, b], "approved");
    const before = (await lockedLog(plantId)).length;
    must(await change());
    await driver("plan", {}, token);
    row = await planRow(deviceId);
    assert.deepEqual([row.status, row.received, (await lockedLog(plantId)).length - before], ["draft", false, 0], `${name}: changed first, so the driver does not have it`);
  }
  control.beforeTransaction = null;
  await switchOn("logix_blocks", false);
});
