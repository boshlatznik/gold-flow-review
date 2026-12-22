/**
 * Order route, PR D (approved design "הזמנה אחת, שני יעדים", decisions 1, 3, 4, 5; migration 0335): a delivery method per planned part — a pickup
 * part takes no truck space while a sibling part still goes by truck; the warehouse pickup in one flow (mark → receiver → issue → sign, with the
 * customer's other open notes offered); the keeper never gets a day, truck or address field. Each Given/When/Then of the design is one test.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { handleDriverApp } from "@/lib/mes/driver-app.server";
import { israelYmd } from "@/lib/mes/rules/dates";
import { partMethodOf } from "@/lib/mes/rules/delivery-method";
import { poolItems } from "@/lib/mes/rules/board-v2";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
function fails(r: R<unknown>, re: RegExp) {
  assert.equal(r.ok, false, "expected a refusal");
  if (!r.ok) assert.match(r.error, re);
}
const DAY = israelYmd();
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64").toString("base64");

async function plant() {
  const uid = `pk-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "משה", `${uid}@x.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל איסוף" }));
  await raw(`insert into plant_modules (plant_id, module_id, enabled, updated_by_name) select plant_id, 'new_app', true, 'בדיקה' from members where user_id = $1 on conflict do nothing`, [uid]);
  return { uid, plantId: ((await raw(`select plant_id from members where user_id = $1`, [uid]))[0] as any).plant_id as string };
}
const driver = async (action: string, body: object, token: string) =>
  handleDriverApp(new Request(`http://x/api/driver/${action}`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(body) }), action);
async function truck(name: string) {
  const { pairCode } = must(await api.addDriverDevice({ name } as never));
  await driver("pair", { code: pairCode }, "");
  return must(await api.dayPlanView({ day: DAY } as never)).devices.find((d) => d.name === name)!.id;
}
let seq = 0;
async function job(orderNo: string, item: string, total: number, pallets: number[], customer = "לקוח אלף") {
  const no = String(681000 + Math.floor(Math.random() * 8000) + ++seq);
  const { id: orderId } = must(await api.createOrder({ jobNo: no, orderNo, customer, itemCode: item, description: item, qty: total, dueDate: DAY } as never));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: total, gross: total } as never));
  must(await api.saveRoute({ woId, centers: ["pack"] } as never));
  must(await api.releaseWork([woId] as never));
  const plantId = ((await raw(`select plant_id from work_orders where id = $1`, [woId]))[0] as any).plant_id as string;
  must(await api.startSetup({ woId, machineId: `${plantId}-pack` } as never));
  must(await api.startRun(woId as never));
  const subs: string[] = [];
  for (const q of pallets) subs.push(must(await createPallet({ woId, qty: q, print: false } as never)).destWoNo);
  const ids = (await raw(`select id, wo_no from work_orders where wo_no = any($1::text[])`, [subs])) as { id: string; wo_no: string }[];
  return { orderId, woId, jobNo: no, subs, woIds: subs.map((s) => ids.find((x) => x.wo_no === s)!.id) };
}
const issue = async (code: string, woNos: string[], receiver: string) => {
  let r = must(await api.pickupIssue({ code, woNos, receiver, weights: {}, hsCode: "" } as never));
  if (r.kind === "need") r = must(await api.pickupIssue({ code, woNos, receiver, weights: Object.fromEntries(r.weights.map((w) => [w.itemCode, 5])), hsCode: "4819" } as never));
  assert.equal(r.kind, "done");
  return r as Extract<typeof r, { kind: "done" }>;
};

test("the method of a part (pure): its own, else the order's", () => {
  assert.equal(partMethodOf(null, "pickup"), "pickup");
  assert.equal(partMethodOf("delivery", "pickup"), "delivery");
  assert.equal(partMethodOf("pickup", "delivery"), "pickup");
  assert.equal(partMethodOf("", "delivery"), "delivery");
  // the board's pool leaves out a job whose first part the customer collects
  const base = { orderId: "o", jobNo: "1", customer: "c", description: "d", due: "", address: "", pallets: [{ woId: "w", woNo: "1/1" }] };
  assert.equal(poolItems({ notes: [], jobs: [{ ...base, parts: [{ part: 1, woIds: [], deviceId: "", day: DAY, method: "pickup" }] }], planned: [], cards: [] }).length, 0);
  assert.equal(poolItems({ notes: [], jobs: [{ ...base, parts: [], method: "delivery" }], planned: [], cards: [] }).length, 1);
});

test("a pickup part takes no truck space and can't be put on a truck; its sibling part still goes by truck", async () => {
  await plant();
  const t1 = await truck("משאית 1");
  const j = await job(`P-${Math.floor(Math.random() * 1e6)}`, "K-20", 1500, [500, 500, 500]);
  must(await api.splitJob({ day: DAY, orderId: j.orderId, woIds: [j.woIds[2]] } as never));
  // part 2 to the customer's pickup: off any truck
  must(await api.assignTrucks({ day: DAY, ids: [`order:${j.orderId}:2`], deviceId: t1 } as never));
  const set = must(await api.setPartMethod({ orderId: j.orderId, part: 2, method: "pickup" } as never));
  assert.deepEqual([set.method, set.resolved], ["pickup", "pickup"]);
  const p2 = (await raw(`select device_id, delivery_method from truck_planned_jobs where order_id = $1 and part = 2`, [j.orderId]))[0] as any;
  assert.deepEqual([p2.device_id, p2.delivery_method], [null, "pickup"], "off the truck: it takes no space");
  fails(await api.assignTrucks({ day: DAY, ids: [`order:${j.orderId}:2`], deviceId: t1 } as never), /איסוף עצמי/);
  // part 1 (the sibling) goes by truck
  must(await api.assignTrucks({ day: DAY, ids: [`order:${j.orderId}`], deviceId: t1 } as never));
  const onTruck = (await raw(`select part from truck_planned_jobs where order_id = $1 and device_id = $2 order by part`, [j.orderId, t1])) as { part: number }[];
  assert.deepEqual(onTruck.map((r) => Number(r.part)), [1]);
  // the board lists the pickup part apart and can send it back
  const view = must(await api.dayPlanView({ day: DAY } as never));
  assert.equal(view.jobs.find((x) => x.orderId === j.orderId)!.parts.find((p) => p.part === 2)!.method, "pickup");
  must(await api.setPartMethod({ orderId: j.orderId, part: 2, method: null } as never));
  must(await api.assignTrucks({ day: DAY, ids: [`order:${j.orderId}:2`], deviceId: t1 } as never));
});

test("an order that is pickup: a part set to delivery goes by truck, the rest stays out of the pool", async () => {
  const p = await plant();
  const t1 = await truck("משאית 1");
  const j = await job(`P-${Math.floor(Math.random() * 1e6)}`, "K-21", 1000, [500, 500]);
  await raw(`update orders set delivery_method = 'pickup' where id = $1`, [j.orderId]);
  fails(await api.assignTrucks({ day: DAY, ids: [`order:${j.orderId}`], deviceId: t1 } as never), /איסוף עצמי/);
  must(await api.setPartMethod({ orderId: j.orderId, part: 1, method: "delivery" } as never));
  must(await api.assignTrucks({ day: DAY, ids: [`order:${j.orderId}`], deviceId: t1 } as never));
  assert.equal(((await raw(`select device_id from truck_planned_jobs where order_id = $1 and part = 1`, [j.orderId]))[0] as any).device_id, t1);
  void p;
});

test("Given an order with 3 ready and 3 in production · When the pick opens · Then 0 marked, 3 markable, and part B disabled with 'עדיין בייצור · משוריין למשאית 2'; no day, truck or address field", async () => {
  await plant();
  const t2 = await truck("משאית 2");
  const orderNo = `4821-${Math.floor(Math.random() * 1e6)}`;
  const a = await job(orderNo, "K-20", 1500, [500, 500, 500]);
  const b = await job(orderNo, "M-8", 1500, []);
  must(await api.setPartMethod({ orderId: a.orderId, part: 1, method: "pickup" } as never));
  await raw(`insert into truck_planned_jobs (plant_id, day, order_id, device_id, part, plan_pallets) select plant_id, $2::date, id, $3, 1, 3 from orders where id = $1`, [b.orderId, DAY, t2]);
  const pick = must(await api.pickupPick({ code: orderNo } as never));
  assert.deepEqual(pick.pallets.map((p) => p.woNo).sort(), [...a.subs].sort(), "3 markable, nothing marked by the server");
  assert.deepEqual(pick.blocked.map((x) => [x.jobNo, x.inProduction, x.truck]), [[b.jobNo, true, "משאית 2"]]);
  // the same pick from one pallet's code
  assert.equal(must(await api.pickupPick({ code: a.subs[1]! } as never)).pallets.length, 3);
  // the keeper gets no day, truck choice or address: only pallet numbers, quantities, items, and a truck's name as a reason
  const keys = new Set([...Object.keys(pick), ...pick.pallets.flatMap(Object.keys), ...pick.blocked.flatMap(Object.keys)]);
  for (const k of ["day", "deviceId", "address", "lat", "lng", "shipAddress"]) assert.equal(keys.has(k), false, k);
});

test("Given 3 ready pallets of part A · When the keeper marks 3, issues for the receiver and signs · Then one signed pickup note with the three pallets and no truck_assignments row; the customer's other open notes are offered", async () => {
  await plant();
  const orderNo = `4821-${Math.floor(Math.random() * 1e6)}`;
  const a = await job(orderNo, "K-20", 1500, [500, 500, 500]);
  must(await api.setPartMethod({ orderId: a.orderId, part: 1, method: "pickup" } as never));
  const before = await issue(orderNo, a.subs, "דני לוי");
  assert.equal(before.receiver, "דני לוי");
  const note = (await raw(`select status, delivery_method from deliveries where id = $1`, [before.deliveryId]))[0] as any;
  assert.deepEqual([note.status, note.delivery_method], ["issued", "pickup"]);
  const pal = (await raw(`select w.wo_no from delivery_pallets dp join work_orders w on w.id = dp.wo_id where dp.delivery_id = $1 order by w.wo_no`, [before.deliveryId])) as { wo_no: string }[];
  assert.deepEqual(pal.map((r) => r.wo_no), [...a.subs].sort());
  must(await api.signNotesTogether({ ids: [before.deliveryId, ...before.others.map((o) => o.id)], signer: before.receiver, png: PNG } as never));
  const signed = (await raw(`select status, delivery_method, pod_method from deliveries where id = $1`, [before.deliveryId]))[0] as any;
  assert.deepEqual([signed.status, signed.delivery_method, signed.pod_method], ["shipped", "pickup", "warehouse"]);
  assert.equal(((await raw(`select count(*)::int as n from truck_assignments where delivery_id = $1`, [before.deliveryId]))[0] as any).n, 0);
  // nothing left to take
  assert.equal(must(await api.pickupPick({ code: orderNo } as never)).pallets.length, 0);
});

test("other open notes of the customer: issued and unsigned only, up to 19 besides the new one; a pallet not for pickup is refused", async () => {
  const p = await plant();
  const orderNo = `P-${Math.floor(Math.random() * 1e6)}`;
  const a = await job(orderNo, "K-30", 1000, [500, 500]);
  const t1 = await truck("משאית 1");
  must(await api.splitJob({ day: DAY, orderId: a.orderId, woIds: [a.woIds[1]] } as never));
  must(await api.setPartMethod({ orderId: a.orderId, part: 1, method: "pickup" } as never));
  must(await api.assignTrucks({ day: DAY, ids: [`order:${a.orderId}:2`], deviceId: t1 } as never));
  fails(await api.pickupIssue({ code: orderNo, woNos: [a.subs[1]!], receiver: "דני", weights: {}, hsCode: "" } as never), /לא לאיסוף עכשיו/);
  fails(await api.pickupIssue({ code: orderNo, woNos: [a.subs[0]!], receiver: "", weights: {}, hsCode: "" } as never), /שם המקבל/);
  // two open notes of the customer already exist
  for (let i = 0; i < 2; i++) {
    await raw(`insert into deliveries (id, plant_id, doc_no, customer, status, issued_at) values ($1, $2, $3, 'לקוח אלף', 'issued', now())`, [`dn-${crypto.randomUUID()}`, p.plantId, `26/T${Math.floor(Math.random() * 1e6)}`]);
  }
  const r = await issue(orderNo, [a.subs[0]!], "דני");
  assert.equal(r.others.length, 2);
  assert.ok(!r.others.some((o) => o.id === r.deliveryId));
});

test("decision 4: a gate pin on the customer's place — kept apart from the printed address, and the route and Waze go to it; outside Israel refused; cleared on request", async () => {
  const p = await plant();
  const cust = `c-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into customers (id, plant_id, name) values ($1, $2, 'לקוח שער')`, [cust, p.plantId]);
  const loc = `l-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into customer_ship_locations (id, plant_id, customer_id, label, address, lat, lng) values ($1, $2, $3, 'מחסן', 'הרצל 1, רמלה', 31.92, 34.86)`, [loc, p.plantId, cust]);
  const note = `dn-${crypto.randomUUID()}`;
  await raw(`insert into deliveries (id, plant_id, doc_no, customer, status, ship_address, ship_location_id, ship_lat, ship_lng) values ($1, $2, $3, 'לקוח שער', 'issued', 'הרצל 1, רמלה', $4, 31.92, 34.86)`, [note, p.plantId, `26/G${Math.floor(Math.random() * 1e6)}`, loc]);
  const { locateNote } = await import("@/lib/mes/truck-plan.server");
  const { getSql } = await import("@/lib/db");
  assert.deepEqual(await locateNote(await getSql(), p.plantId, note), { lat: 31.92, lng: 34.86 });

  fails(await api.setGatePin({ locationId: loc, lat: 48.85, lng: 2.35, label: "פריז" } as never), /לא בישראל/);
  const set = must(await api.setGatePin({ locationId: loc, lat: 31.925, lng: 34.865, label: "שער 3" } as never));
  assert.deepEqual(set.gate, { lat: 31.925, lng: 34.865, label: "שער 3" });
  const places = must(await api.customerPlaces({ customer: "לקוח שער" } as never));
  assert.deepEqual(places.map((x) => [x.address, x.gate]), [["הרצל 1, רמלה", { lat: 31.925, lng: 34.865, label: "שער 3" }]], "the printed address stays");
  const at = await locateNote(await getSql(), p.plantId, note);
  assert.deepEqual(at, { lat: 31.925, lng: 34.865 }, "the stop goes to the gate, even with the note's own cached point");
  const row = (await raw(`select lat, lng, address from customer_ship_locations where id = $1`, [loc]))[0] as any;
  assert.deepEqual([row.lat, row.lng, row.address], [31.92, 34.86, "הרצל 1, רמלה"], "the address and its point are untouched");

  must(await api.setGatePin({ locationId: loc, lat: null, lng: null, label: "" } as never));
  assert.deepEqual(await locateNote(await getSql(), p.plantId, note), { lat: 31.92, lng: 34.86 });
});

test("sweep bug 1: a pickup note of part of a pickup part leaves the part pickup — the rest is still offered, and the owner sees it waiting at the plant", async () => {
  await plant();
  const orderNo = `P-${Math.floor(Math.random() * 1e6)}`;
  const a = await job(orderNo, "K-40", 1500, [500, 500, 500]);
  must(await api.setPartMethod({ orderId: a.orderId, part: 1, method: "pickup" } as never));
  await issue(orderNo, [a.subs[2]!], "דני");
  const part = (await raw(`select delivery_method from truck_planned_jobs where order_id = $1 and part = 1`, [a.orderId]))[0] as any;
  assert.equal(part?.delivery_method, "pickup", "the part and its method stay");
  assert.deepEqual(must(await api.pickupPick({ code: orderNo } as never)).pallets.map((p) => p.woNo).sort(), [a.subs[0], a.subs[1]].sort());
  // the owner's row of that part: waiting at the plant, not "not on a truck yet"
  const row = must(await api.ownerOrderSearch({ q: a.jobNo } as never))[0]!.rows.find((r) => r.title.key === "ot.part")!;
  assert.equal(row.where.key, "ot.where.pickup");
});

test("sweep bug 1b: a delivery note never takes the pickup part of its order", async () => {
  await plant();
  const t1 = await truck("משאית 1");
  const orderNo = `P-${Math.floor(Math.random() * 1e6)}`;
  const a = await job(orderNo, "K-41", 1000, [500, 500]);
  must(await api.splitJob({ day: DAY, orderId: a.orderId, woIds: [a.woIds[1]] } as never));
  must(await api.setPartMethod({ orderId: a.orderId, part: 2, method: "pickup" } as never));
  must(await api.assignTrucks({ day: DAY, ids: [`order:${a.orderId}`], deviceId: t1 } as never));
  // a regular (delivery) note of part 1's pallet from /ship-scan
  must(await api.scanPallet({ code: a.subs[0]!, samePlace: true } as never));
  const scanId = must(await api.getScanDrafts())[0]!.id;
  let done = must(await api.confirmScanDraft({ weights: {}, scanId } as never)) as any;
  if (done.kind === "need") done = must(await api.confirmScanDraft({ weights: Object.fromEntries(done.weights.map((w: { itemCode: string }) => [w.itemCode, 5])), scanId, hsCode: "4819" } as never));
  const left = (await raw(`select part, delivery_method from truck_planned_jobs where order_id = $1 order by part`, [a.orderId])) as { part: number; delivery_method: string | null }[];
  assert.deepEqual(left.map((r) => [Number(r.part), r.delivery_method]), [[2, "pickup"]], "part 1 went with the note; the pickup part stays");
});
