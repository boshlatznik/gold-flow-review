// CTO review on #84, item 4: the LOGIX changes that went live without a switch (merge 43006264).
// Each test proves the new behaviour and that the old behaviour stays where it should.
// Bugs 1, 2, 5, 6 of step 0 are proven in logix-bugs.test.ts; the switch-off driver/phone path in logix-partial.test.ts.
// Nothing here writes to Hashavshevet: exportHash only builds the file.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser, getSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { handleDriverApp } from "@/lib/mes/driver-app.server";
import { addDaysYmd, israelYmd } from "@/lib/mes/rules/dates";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

async function plant() {
  const uid = `lu-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@x.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל ללא מתג" }));
  return ((await raw(`select plant_id from members where user_id = $1`, [uid]))[0] as any).plant_id as string;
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
async function packedJob(qty: number, pallets: number[]) {
  const jobNo = freshJobNo(670000, 20000);
  const item = `LU-${jobNo}`;
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח בלי מתג", itemCode: item, description: `קופסה ${item}`, qty, gross: qty, dueDate: "2026-12-01" } as never));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty, gross: qty } as never));
  must(await api.saveRoute({ woId, centers: ["pack"] } as never));
  must(await api.releaseWork([woId] as never));
  const plantId = ((await raw(`select plant_id from work_orders where id = $1`, [woId]))[0] as any).plant_id as string;
  must(await api.startSetup({ woId, machineId: `${plantId}-pack` } as never));
  must(await api.startRun(woId as never));
  const subs: string[] = [];
  for (const q of pallets) subs.push(must(await createPallet({ woId, qty: q, print: false } as never)).destWoNo);
  return { orderId, woId, item, subs, plantId };
}
async function issuedNote(qty = 100) {
  const j = await packedJob(qty, [qty]);
  const id = must(await api.createDelivery({ lines: [{ orderId: j.orderId, qty }] } as never)).id;
  must(await api.issueDelivery({ id } as never));
  return { ...j, id, code: must(await api.getDelivery(id as never)).signCode as string };
}
const call = async (action: string, body: object = {}, token = "") =>
  handleDriverApp(new Request(`http://x/api/driver/${action}`, { method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) }), action);
const count = async (q: string, args: unknown[]) => ((await raw(q, args))[0] as any).n as number;

test("carrier vehicles: a carrier has no phone (refused, and cleared when a vehicle becomes one); a plain vehicle saved as before keeps its phone and stays a vehicle; a carrier stays a carrier when the field is not sent", async () => {
  await plant();
  const { pairCode } = must(await api.addDriverDevice({ name: "טלפון נהג" } as never));
  await call("pair", { code: pairCode });
  const phoneId = must(await api.trucksView()).find((t) => t.name === "טלפון נהג")!.id;
  // old behaviour: a vehicle with a phone, saved without the new field
  const { id: truck } = must(await api.saveVehicle({ name: "משאית 1", capacity: 15, trailer: 0, defaultPhoneId: phoneId } as never));
  must(await api.saveVehicle({ id: truck, name: "משאית 1", plate: "12-345-67", capacity: 16, trailer: 0, defaultPhoneId: phoneId } as never));
  let row = (await raw(`select kind, default_phone_id, capacity_pallets from driver_devices where id = $1`, [truck]))[0] as any;
  assert.deepEqual([row.kind, row.default_phone_id, row.capacity_pallets], ["vehicle", phoneId, 16], "a vehicle saved the old way is unchanged");
  // new: a carrier can't take a phone
  const bad = await api.saveVehicle({ name: "מוביל", capacity: 10, trailer: 0, carrier: true, defaultPhoneId: phoneId } as never);
  assert.equal(bad.ok, false);
  assert.match((bad as { error: string }).error, /למוביל חיצוני אין טלפון/);
  // new: a vehicle turned carrier loses its phone
  must(await api.saveVehicle({ id: truck, name: "משאית 1", capacity: 16, trailer: 0, carrier: true } as never));
  row = (await raw(`select kind, default_phone_id from driver_devices where id = $1`, [truck]))[0] as any;
  assert.deepEqual([row.kind, row.default_phone_id], ["carrier", null]);
  // a save without the field (old callers) keeps it a carrier
  must(await api.saveVehicle({ id: truck, name: "משאית 1", capacity: 12, trailer: 0 } as never));
  assert.equal(((await raw(`select kind from driver_devices where id = $1`, [truck]))[0] as any).kind, "carrier");
  // carrier: false turns it back into a vehicle
  must(await api.saveVehicle({ id: truck, name: "משאית 1", capacity: 12, trailer: 0, carrier: false } as never));
  assert.equal(((await raw(`select kind from driver_devices where id = $1`, [truck]))[0] as any).kind, "vehicle");
});

test("ship-scan: a draft from the office issues as before (no truck day, nothing in the shadow tables); a draft from a truck phone lands on that truck today through the one writer, leaving any later day", async () => {
  const plantId = await plant();
  const scan = (code: string) => api.scanPallet({ code, samePlace: false } as never) as Promise<R<api.ScanReply>>;
  // office scan, old flow
  const a = await packedJob(400, [200, 200]);
  for (const s of a.subs) must(await scan(s));
  const doneA = must(await api.confirmScanDraft({ weights: { [a.item]: 5 } } as never)) as Extract<api.ConfirmReply, { kind: "done" }>;
  assert.equal(doneA.kind, "done");
  assert.equal(must(await api.getDelivery(doneA.deliveryId)).status, "issued");
  assert.equal(await count(`select count(*)::int as n from truck_assignments where delivery_id = $1`, [doneA.deliveryId]), 0, "no truck, no day");
  assert.equal(await count(`select count(*)::int as n from pallet_reservations where plant_id = $1`, [plantId]), 0, "shadow switch off: nothing written");
  assert.equal(await count(`select count(*)::int as n from duplicate_review where plant_id = $1`, [plantId]), 0);
  // truck phone scan: the draft carries the device
  const truck = must(await api.saveVehicle({ name: "משאית סורקת", capacity: 15, trailer: 0 } as never)).id;
  const b = await packedJob(300, [300]);
  must(await scan(b.subs[0]!));
  await raw(`update ship_scans set device_id = $2 where plant_id = $1`, [plantId, truck]);
  const today = israelYmd();
  const doneB = must(await api.confirmScanDraft({ weights: { [b.item]: 5 } } as never)) as Extract<api.ConfirmReply, { kind: "done" }>;
  assert.equal(doneB.kind, "done");
  const rows = (await raw(`select day::text as day, device_id from truck_assignments where delivery_id = $1`, [doneB.deliveryId])) as any[];
  assert.deepEqual(rows.map((r) => [r.day, r.device_id]), [[today, truck]], "on this truck today, as before");
  // the new part: the same writer removes a later day of the same note
  const later = addDaysYmd(today, 2);
  await raw(`insert into truck_assignments (plant_id, day, delivery_id, device_id) values ($1, $2::date, $3, $4)`, [plantId, later, doneB.deliveryId, truck]);
  const { placeNoteOnDay } = await import("@/lib/mes/note-day.server");
  const sql = await getSql();
  const member = ((await raw(`select user_id as "userId", plant_id as "plantId", display_name as "displayName" from members where plant_id = $1 limit 1`, [plantId]))[0]) as any;
  await placeNoteOnDay(sql, member, doneB.deliveryId, today, truck);
  const after = (await raw(`select day::text as day from truck_assignments where delivery_id = $1 order by day`, [doneB.deliveryId])) as any[];
  assert.deepEqual(after.map((r) => r.day), [today], "the later day is gone: one note, one day");
});

test("hash-export: with the gate off (default) an issued unsigned note is in the file and the quantity is the line's, as before", async () => {
  await plant();
  const n = await issuedNote(120);
  const v = must(await api.logixView());
  assert.equal(v.hashGate, false);
  const file = must(await api.exportHash({ ids: [n.id] } as never)) as any;
  assert.equal(file.count, 1, "no gate: the unsigned note goes");
  assert.equal((file.skipped ?? []).length, 0);
  const { hashLinesFor } = await import("@/lib/mes/api/delivery");
  const sql = await getSql();
  const lines = await hashLinesFor(sql, n.plantId, n.id);
  assert.deepEqual(lines.map((l: any) => Number(l.qty)), [120], "no partial delivery: qty = the line");
});

test("driver app: with the switches off the plan has no new field, the first fetch marks the plan received once, and a signature closes the job on the full line", async () => {
  const plantId = await plant();
  const n = await issuedNote(100);
  const { pairCode } = must(await api.addDriverDevice({ name: "משאית ישנה" } as never));
  const { token } = (await (await call("pair", { code: pairCode })).json()) as { token: string };
  const dev = must(await api.trucksView()).find((t) => t.name === "משאית ישנה")!.id;
  await raw(`insert into truck_day_plans (plant_id, device_id, day, status, stops, approved_at) values ($1, $2, $3::date, 'approved', '[]'::jsonb, now())`, [plantId, dev, israelYmd()]);
  const p1 = (await (await call("plan", {}, token)).json()) as any;
  assert.equal("logix" in p1, false);
  assert.deepEqual(Object.keys(p1).sort(), ["approvedAt", "day", "endAt", "load", "name", "phone", "polyline", "request", "startAt", "stops"].sort(), "the same answer shape as before #84, plus the current device name (2.12)");
  const first = ((await raw(`select received_at::text as t from truck_day_plans where device_id = $1`, [dev]))[0] as any).t;
  assert.ok(first, "received on the first fetch");
  await call("plan", {}, token);
  assert.equal(((await raw(`select received_at::text as t from truck_day_plans where device_id = $1`, [dev]))[0] as any).t, first, "written once, not on every fetch");
  const signed = (await (await call("sign", { query: n.code, signer: "דנה", png: "iVBORw0KGgo=", at: new Date().toISOString(), lat: 32.3, lng: 34.8, accuracy: 10, method: "qr" }, token)).json()) as any;
  assert.equal(signed.ok, true);
  assert.equal(((await raw(`select delivered_qty from delivery_lines where delivery_id = $1`, [n.id]))[0] as any).delivered_qty, null);
  assert.equal(must(await api.getDelivery(n.id as never)).status, "shipped");
});

test("delivery actions log: a row without before/after/reason is written exactly as before (nulls); with them, they are kept", async () => {
  const plantId = await plant();
  const { logDeliveryAction } = await import("@/lib/mes/delivery-actions.server");
  const sql = await getSql();
  await logDeliveryAction(sql, { plantId, actorKind: "user", actorId: "u", actorName: "א", action: "oldStyle", ids: ["x1"] });
  await logDeliveryAction(sql, { plantId, actorKind: "user", actorId: "u", actorName: "א", action: "newStyle", ids: ["x2"], before: { d: "1" }, after: { d: "2" }, reason: "לקוח ביקש" });
  const rows = (await raw(`select action, before, after, reason, ok from delivery_actions where plant_id = $1 and action in ('oldStyle','newStyle') order by action desc`, [plantId])) as any[];
  assert.deepEqual(rows.map((r) => [r.action, r.before, r.after, r.reason, r.ok]), [
    ["oldStyle", null, null, null, true],
    ["newStyle", { d: "1" }, { d: "2" }, "לקוח ביקש", true],
  ]);
});
