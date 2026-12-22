/**
 * DISPATCH-V2 (the owner 1.12, דרך ה־CTO): הסידור משבץ כמות של פקע (N משטחים או N יחידות), לא מספרי משטחים.
 * המשטחים נקבעים בסריקת ההעמסה: כל משטח של הפקע שנסרק על המשאית נספר. מתוכנן מול נסרק = אזהרה בלבד.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { handleDriverApp } from "@/lib/mes/driver-app.server";
import { addDaysYmd, israelYmd } from "@/lib/mes/rules/dates";
import { leftAfterLoad, plannedPallets, planVsScan, readPlanQty, type LoadedPallet, type PlannedLine } from "@/lib/mes/rules/plan-vs-scan";
import { classifyClaims } from "@/lib/mes/rules/pallet-claims";
import { REASON_NEEDED } from "@/lib/mes/rules/logix-trip";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const DAY = israelYmd();
const TOMORROW = addDaysYmd(DAY, 1);

// ───────────── הכלל הטהור ─────────────

const line = (o: Partial<PlannedLine> = {}): PlannedLine => ({ orderId: "o1", part: 1, deviceId: "t1", woIds: [], waiting: 6, planPallets: null, planQty: null, ...o });
const load = (o: Partial<LoadedPallet> = {}): LoadedPallet => ({ woId: "w", woNo: "1/1", orderId: "o1", deviceId: "t1", qty: 100, ...o });

test("plan quantity input: a positive whole number of pallets or units, or empty; units win when both are sent", () => {
  assert.deepEqual(readPlanQty(3, null), { planPallets: 3, planQty: null });
  assert.deepEqual(readPlanQty(null, 2400), { planPallets: null, planQty: 2400 });
  assert.deepEqual(readPlanQty(2, 500), { planPallets: null, planQty: 500 });
  assert.deepEqual(readPlanQty(null, null), { planPallets: null, planQty: null });
  assert.deepEqual(readPlanQty("", undefined), { planPallets: null, planQty: null });
  for (const bad of [0, -1, 1.5, "x", 1000]) assert.ok("error" in readPlanQty(bad, null), String(bad));
  assert.ok("error" in readPlanQty(null, 0));
});

test("pallets a planned part takes: the planned quantity, else the chosen pallets, else what waits; units by the pallet's content", () => {
  assert.equal(plannedPallets({ planPallets: 2, planQty: null, woIds: ["a", "b", "c"], waiting: 6 }), 2);
  assert.equal(plannedPallets({ planPallets: null, planQty: null, woIds: ["a", "b", "c"], waiting: 6 }), 3);
  assert.equal(plannedPallets({ planPallets: null, planQty: null, woIds: [], waiting: 6 }), 6);
  assert.equal(plannedPallets({ planPallets: null, planQty: 450, woIds: [], waiting: 6, perPallet: 200 }), 3);
  assert.equal(plannedPallets({ planPallets: null, planQty: 450, woIds: [], waiting: 0 }), 1, "a job still in production takes one place");
});

test("planned vs scanned: any pallet of the job counts, whatever its number; under, ok and over are warnings with the scanned numbers", () => {
  const parts = [line({ planPallets: 2 })];
  assert.equal(planVsScan(parts, [])[0]!.state, "none");
  const one = planVsScan(parts, [load({ woId: "w9", woNo: "1003521/9" })])[0]!;
  assert.deepEqual([one.planned, one.scanned, one.state, one.pallets], [2, 1, "under", ["1003521/9"]]);
  assert.equal(leftAfterLoad(one), 1, "the rest goes back to the pool");
  const two = planVsScan(parts, [load({ woId: "w12", woNo: "1003521/12" }), load({ woId: "w3", woNo: "1003521/3" })])[0]!;
  assert.deepEqual([two.state, two.pallets], ["ok", ["1003521/3", "1003521/12"]]);
  const three = planVsScan(parts, ["1", "2", "3"].map((n) => load({ woId: n, woNo: `x/${n}` })))[0]!;
  assert.deepEqual([three.state, leftAfterLoad(three)], ["over", 0]);
  // another truck, or another order, does not count
  const other = planVsScan(parts, [load({ deviceId: "t2" }), load({ orderId: "o2" })])[0]!;
  assert.equal(other.scanned, 0);
});

test("planned vs scanned by units, and two parts of one order on one truck add up", () => {
  const units = planVsScan([line({ planQty: 250 })], [load({ qty: 120 }), load({ woId: "w2", qty: 120 })])[0]!;
  assert.deepEqual([units.unit, units.planned, units.scanned, units.state], ["qty", 250, 240, "under"]);
  const two = planVsScan([line({ planPallets: 2 }), line({ part: 2, planPallets: 1 })], [])[0]!;
  assert.equal(two.planned, 3);
  const mixed = planVsScan([line({ planPallets: 2 }), line({ part: 2, planQty: 300, waiting: 0 })], [])[0]!;
  assert.deepEqual([mixed.unit, mixed.planned], ["pallets", 3], "different units on one truck are counted in pallets");
});

test("reservation rules: a part planned by quantity holds no pallet, and neither does the 'all the rest' part of the same order", () => {
  const facts = ["a", "b", "c"].map((w) => ({ woId: w, orderId: "o1", waiting: true, noteId: null, inScan: false }));
  const old = classifyClaims([{ orderId: "o1", part: 1, woIds: [], deviceId: "t1", day: DAY }], facts, DAY).rows[0]!;
  assert.deepEqual([old.cls, old.pallets.length], ["implicit", 3], "before: the whole job is held");
  const { rows } = classifyClaims(
    [
      { orderId: "o1", part: 1, woIds: [], deviceId: "t1", day: DAY },
      { orderId: "o1", part: 2, woIds: [], deviceId: "t2", day: DAY, byQty: true },
    ],
    facts,
    DAY,
  );
  assert.deepEqual(rows.map((r) => [r.part, r.cls, r.pallets.length]), [[1, "quantity", 0], [2, "quantity", 0]]);
});

// ───────────── במסד ─────────────

async function plant() {
  const uid = `pq-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל כמות", `${uid}@x.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל כמות" }));
  return ((await raw(`select plant_id from members where user_id = $1`, [uid]))[0] as any).plant_id as string;
}
const call = async (action: string, body: object = {}) =>
  handleDriverApp(new Request(`http://x/api/driver/${action}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), action);
async function truck(name: string) {
  const { pairCode } = must(await api.addDriverDevice({ name } as never));
  await call("pair", { code: pairCode });
  return must(await api.dayPlanView({ day: DAY } as never)).devices.find((d) => d.name === name)!.id;
}
const used = new Set<string>();
let seq = 0;
function jobNo() {
  let no: string;
  do no = String(540000 + Math.floor(Math.random() * 30000) + ++seq);
  while (used.has(no));
  used.add(no);
  return no;
}
/** פקע בממתין למשלוח עם כמה משטחים */
async function waitingJob(customer: string, pallets: number[]) {
  const no = jobNo();
  const qty = pallets.reduce((a, b) => a + b, 0);
  const { id: orderId } = must(await api.createOrder({ jobNo: no, orderNo: `PO-${no}`, customer, itemCode: "ITEM-PQ", description: "קופסה", qty, dueDate: DAY } as never));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty, gross: qty } as never));
  must(await api.saveRoute({ woId, centers: ["pack"] } as never));
  must(await api.releaseWork([woId] as never));
  const plantId = ((await raw(`select plant_id from work_orders where id = $1`, [woId]))[0] as any).plant_id as string;
  must(await api.startSetup({ woId, machineId: `${plantId}-pack` } as never));
  must(await api.startRun(woId as never));
  for (const q of pallets) must(await createPallet({ woId, qty: q, print: false } as never));
  const job = must(await api.dayPlanView({ day: DAY } as never)).jobs.find((x) => x.orderId === orderId)!;
  return { orderId, pallets: job.pallets.map((p) => p.woNo) };
}
const turnOn = (plantId: string, id: string) =>
  raw(`insert into plant_modules (plant_id, module_id, enabled) values ($1, $2, true) on conflict (plant_id, module_id) do update set enabled = true`, [plantId, id]);

test("a planned job gets a quantity; any pallet of the job scanned onto the truck counts; under and over are only warnings", async () => {
  await plant();
  const t1 = await truck("משאית כמות");
  const j = await waitingJob("לקוח כמות", [100, 100, 100, 100]);
  must(await api.assignTrucks({ day: DAY, ids: [`order:${j.orderId}`], deviceId: t1 } as never));
  let view = must(await api.dayPlanView({ day: DAY } as never));
  assert.equal(view.planned[0]!.planPallets, null, "assigned without a quantity: the old meaning");

  must(await api.setPlanQty({ orderId: j.orderId, part: 1, pallets: 2 } as never));
  view = must(await api.dayPlanView({ day: DAY } as never));
  assert.equal(view.planned[0]!.planPallets, 2);
  assert.deepEqual(view.planScan.map((r) => [r.planned, r.scanned, r.state]), [[2, 0, "none"]]);

  // the warehouse keeper scans the LAST pallet, not the first: it counts
  must(await api.setLoaded({ day: DAY, deviceId: t1, pallets: [j.pallets[3]!] } as never));
  view = must(await api.dayPlanView({ day: DAY } as never));
  assert.deepEqual(view.planScan.map((r) => [r.scanned, r.state, r.pallets]), [[1, "under", [j.pallets[3]]]]);
  must(await api.setLoaded({ day: DAY, deviceId: t1, pallets: [j.pallets[1]!] } as never));
  assert.equal(must(await api.dayPlanView({ day: DAY } as never)).planScan[0]!.state, "ok");
  // one more than planned: loaded anyway, shown as over
  must(await api.setLoaded({ day: DAY, deviceId: t1, pallets: [j.pallets[0]!] } as never));
  view = must(await api.dayPlanView({ day: DAY } as never));
  assert.deepEqual([view.planScan[0]!.scanned, view.planScan[0]!.state], [3, "over"]);
  // the job still lists all its waiting pallets (none is tied by the plan), so what is not loaded is back in the pool
  assert.equal(view.jobs.find((x) => x.orderId === j.orderId)!.pallets.length, 4);

  // units instead of pallets
  must(await api.setPlanQty({ orderId: j.orderId, part: 1, qty: 250 } as never));
  view = must(await api.dayPlanView({ day: DAY } as never));
  assert.deepEqual([view.planned[0]!.planPallets, view.planned[0]!.planQty], [null, 250]);
  assert.deepEqual([view.planScan[0]!.unit, view.planScan[0]!.scanned, view.planScan[0]!.state], ["qty", 300, "over"]);

  // back to the old meaning
  must(await api.setPlanQty({ orderId: j.orderId, part: 1 } as never));
  assert.deepEqual([must(await api.dayPlanView({ day: DAY } as never)).planned[0]!.planPallets, must(await api.dayPlanView({ day: DAY } as never)).planned[0]!.planQty], [null, null]);
  const log = (await raw(`select action, before, after from delivery_actions where action = 'setPlanQty' order by at`, [])) as any[];
  assert.equal(log.length, 3);
  assert.deepEqual(log[0].after, { planPallets: 2, planQty: null });
});

test("a quantity replaces a pallet choice made by a split, and refuses a job that is not planned or a bad number", async () => {
  await plant();
  const t1 = await truck("משאית פיצול");
  const j = await waitingJob("לקוח פיצול", [50, 50, 50]);
  const ids = must(await api.dayPlanView({ day: DAY } as never)).jobs.find((x) => x.orderId === j.orderId)!.pallets.map((p) => p.woId);
  must(await api.assignTrucks({ day: DAY, ids: [`order:${j.orderId}`], deviceId: t1 } as never));
  const { part } = must(await api.splitJob({ day: DAY, orderId: j.orderId, woIds: [ids[0]!] } as never));
  must(await api.setPlanQty({ orderId: j.orderId, part, pallets: 1 } as never));
  const row = (await raw(`select wo_ids, plan_pallets from truck_planned_jobs where order_id = $1 and part = $2`, [j.orderId, part]))[0] as any;
  assert.deepEqual([row.wo_ids, row.plan_pallets], [[], 1], "no pallet number is planned any more");

  const other = await waitingJob("לקוח לא משובץ", [10]);
  const notPlanned = await api.setPlanQty({ orderId: other.orderId, part: 1, pallets: 1 } as never);
  assert.ok(!notPlanned.ok && /לא משובצת/.test(notPlanned.error));
  for (const bad of [0, -2, 1.5]) {
    const r = await api.setPlanQty({ orderId: j.orderId, part: 1, pallets: bad } as never);
    assert.ok(!r.ok && /מספר שלם חיובי/.test(r.error), String(bad));
  }
});

test("the route stop and the week's truck load count the planned pallets, not every pallet that waits", async () => {
  const plantId = await plant();
  const t1 = await truck("משאית מטען");
  const j = await waitingJob("לקוח מטען", [40, 40, 40, 40, 40]);
  must(await api.planJob({ day: TOMORROW, orderId: j.orderId, deviceId: t1 } as never));
  const { plannedNotes } = await import("@/lib/mes/truck-plan.server");
  const stopPallets = async () => (await plannedNotes(await (await import("@/lib/db")).getSql(), plantId, TOMORROW, t1)).find((n) => n.id === `order:${j.orderId}`)!.pallets;
  assert.equal(await stopPallets(), 5, "before: all that waits");
  must(await api.setPlanQty({ orderId: j.orderId, part: 1, pallets: 2 } as never));
  assert.equal(await stopPallets(), 2);
  const { truckLoads } = await import("@/lib/mes/logix-ops.server");
  const weekLoad = async () => (await truckLoads(await (await import("@/lib/db")).getSql(), plantId, TOMORROW, TOMORROW)).loads.find((l) => l.deviceId === t1)!.pallets;
  assert.equal(await weekLoad(), 2, "the week's truck load counts the plan too");
  must(await api.setPlanQty({ orderId: j.orderId, part: 1, qty: 100 } as never));
  assert.equal(await stopPallets(), 3, "100 units of 40 per pallet");
  assert.equal(await weekLoad(), 3);
});

test("shadow reservations: planning by quantity releases the pallet claims of the job", async () => {
  const plantId = await plant();
  await turnOn(plantId, "logix.shadow");
  const t1 = await truck("משאית צל");
  const j = await waitingJob("לקוח צל כמות", [10, 20, 30]);
  must(await api.assignTrucks({ day: DAY, ids: [`order:${j.orderId}`], deviceId: t1 } as never));
  const activeParts = async () => ((await raw(`select count(*)::int as n from pallet_reservations where plant_id = $1 and kind = 'part' and released_at is null`, [plantId]))[0] as any).n;
  assert.equal(await activeParts(), 3, "before: every waiting pallet is held for the part");
  must(await api.setPlanQty({ orderId: j.orderId, part: 1, pallets: 2 } as never));
  assert.equal(await activeParts(), 0, "a quantity holds no pallet");
});

test("a plan the driver received: with blocks on, changing the quantity needs a reason", async () => {
  const plantId = await plant();
  const t1 = await truck("משאית נעולה");
  const j = await waitingJob("לקוח נעול", [10, 10]);
  must(await api.assignTrucks({ day: DAY, ids: [`order:${j.orderId}`], deviceId: t1 } as never));
  await raw(
    `insert into truck_day_plans (plant_id, device_id, day, status, stale, stops, computed_at, approved_at, received_at)
     values ($1, $2, $3::date, 'approved', false, $4::jsonb, now(), now(), now())
     on conflict (device_id, day) do update set status = 'approved', stale = false, stops = excluded.stops, approved_at = now(), received_at = now()`,
    [plantId, t1, DAY, JSON.stringify([{ key: "k0", noteIds: [`order:${j.orderId}`], docNos: [], customer: "לקוח נעול", address: "הרצל 1", lat: 32, lng: 34.8, eta: "", minutes: 20, hours: "", warnings: [], pallets: 2, estimated: true }])],
  );
  await turnOn(plantId, "logix_blocks");
  const refused = await api.setPlanQty({ orderId: j.orderId, part: 1, pallets: 1 } as never);
  assert.ok(!refused.ok && refused.error === REASON_NEEDED, JSON.stringify(refused));
  assert.equal(((await raw(`select plan_pallets from truck_planned_jobs where order_id = $1`, [j.orderId]))[0] as any).plan_pallets, null, "nothing changed");
  const rev = async () => ((await raw(`select revision, revised_at is not null as at from truck_day_plans where device_id = $1 and day = $2::date`, [t1, DAY]))[0] as any);
  assert.deepEqual(await rev(), { revision: 0, at: false }, "a refused change does not raise the revision");
  must(await api.setPlanQty({ orderId: j.orderId, part: 1, pallets: 1, reason: "הלקוח ביקש פחות" } as never));
  assert.equal(((await raw(`select plan_pallets from truck_planned_jobs where order_id = $1`, [j.orderId]))[0] as any).plan_pallets, 1);
  assert.deepEqual(await rev(), { revision: 1, at: true }, "a change to a plan the driver has raises the revision: the app shows that the route was updated");
});

// ───────────── שריון לפי כמות (qty_reservations) ─────────────
import { holdsDiff, wantedHolds } from "@/lib/mes/rules/plan-vs-scan";

test("quantity holds, pure: only parts planned by quantity, on a truck, from today; a change releases with its reason", () => {
  const wanted = wantedHolds(
    [
      { part: 1, day: DAY, deviceId: "t1", planPallets: 2, planQty: null },
      { part: 2, day: DAY, deviceId: null, planPallets: 1, planQty: null },
      { part: 3, day: "2000-01-01", deviceId: "t1", planPallets: 1, planQty: null },
      { part: 4, day: DAY, deviceId: "t1", planPallets: null, planQty: null },
    ],
    DAY,
  );
  assert.deepEqual(wanted, [{ part: 1, day: DAY, deviceId: "t1", pallets: 2, qty: null }]);
  const d = holdsDiff(
    [
      { id: "a", part: 1, day: DAY, deviceId: "t1", pallets: 3, qty: null },
      { id: "b", part: 5, day: DAY, deviceId: "t1", pallets: 1, qty: null },
      { id: "c", part: 6, day: "2000-01-01", deviceId: "t1", pallets: 1, qty: null },
    ],
    wanted,
    DAY,
  );
  assert.deepEqual(d.release, [
    { id: "a", reason: "השיבוץ השתנה" },
    { id: "b", reason: "החלק יצא מהסידור (הוצא, או נלקח לתעודה)" },
    { id: "c", reason: "היום עבר" },
  ]);
  assert.deepEqual(d.insert, wanted);
});

const holds = async (plantId: string) =>
  (await raw(`select part, pallets, qty, device_id, released_at is null as active, release_reason from qty_reservations where plant_id = $1 order by created_at`, [plantId])) as any[];

test("quantity holds in the DB: written with the plan, replaced on a change, released when unassigned or issued; the scan consumes them; no pallet is claimed", async () => {
  const plantId = await plant();
  await turnOn(plantId, "logix.shadow");
  const t1 = await truck("משאית שמור");
  const j = await waitingJob("לקוח שמור", [100, 100, 100]);
  must(await api.assignTrucks({ day: DAY, ids: [`order:${j.orderId}`], deviceId: t1 } as never));
  assert.equal((await holds(plantId)).length, 0, "no quantity, no quantity hold (the old id claims still hold the job)");

  must(await api.setPlanQty({ orderId: j.orderId, part: 1, pallets: 2 } as never));
  let h = await holds(plantId);
  assert.deepEqual(h.filter((x) => x.active).map((x) => [x.part, x.pallets, x.device_id]), [[1, 2, t1]]);
  assert.equal(((await raw(`select count(*)::int as n from pallet_reservations where plant_id = $1 and kind = 'part' and released_at is null`, [plantId]))[0] as any).n, 0, "no pallet is held by id");

  // the view: reserved, scanned (any pallet of the job), still held
  const { qtyHoldsView } = await import("@/lib/mes/pallet-reserve.server");
  const { getSql } = await import("@/lib/db");
  must(await api.setLoaded({ day: DAY, deviceId: t1, pallets: [j.pallets[2]!] } as never));
  const view = await qtyHoldsView(await getSql(), plantId);
  assert.deepEqual(view.map((v) => [v.reserved, v.scanned, v.left, v.truck]), [[2, 1, 1, "משאית שמור"]]);

  // a change replaces it
  must(await api.setPlanQty({ orderId: j.orderId, part: 1, pallets: 3 } as never));
  h = await holds(plantId);
  assert.deepEqual(h.map((x) => [x.pallets, x.active, x.release_reason]), [[2, false, "השיבוץ השתנה"], [3, true, ""]]);

  // the reserve report shows it
  await turnOn(plantId, "logix.report");
  const report = must(await api.reserveReportView());
  assert.deepEqual(report.holds.map((x) => [x.reserved, x.scanned, x.left]), [[3, 1, 2]]);

  // off the truck: released
  must(await api.assignTrucks({ day: DAY, ids: [`order:${j.orderId}`], deviceId: "" } as never));
  h = await holds(plantId);
  assert.ok(h.every((x) => !x.active));
  assert.equal(h.at(-1).release_reason, "החלק יצא מהסידור (הוצא, או נלקח לתעודה)");
});

test("quantity holds: issuing the note takes the part and releases the hold, and the note's pallets are claimed as before", async () => {
  const plantId = await plant();
  await turnOn(plantId, "logix.shadow");
  const t1 = await truck("משאית הנפקה");
  const j = await waitingJob("לקוח הנפקה", [50, 50]);
  must(await api.assignTrucks({ day: DAY, ids: [`order:${j.orderId}`], deviceId: t1 } as never));
  must(await api.setPlanQty({ orderId: j.orderId, part: 1, pallets: 1 } as never));
  assert.equal((await holds(plantId)).filter((x) => x.active).length, 1);
  const id = must(await api.createDelivery({ lines: [{ orderId: j.orderId, qty: 50 }], shipAddress: "הרצל 1" } as never)).id;
  must(await api.issueDelivery({ id } as never));
  assert.ok((await holds(plantId)).every((x) => !x.active), "the hold ends when the note takes the part");
  const noteClaims = ((await raw(`select count(*)::int as n from pallet_reservations where plant_id = $1 and kind = 'note' and delivery_id = $2 and released_at is null`, [plantId, id]))[0] as any).n;
  assert.ok(noteClaims >= 1, "note claims still work");
});

test("quantity holds: with the shadow switch off nothing is written", async () => {
  const plantId = await plant();
  const t1 = await truck("משאית כבוי");
  const j = await waitingJob("לקוח כבוי", [10]);
  must(await api.assignTrucks({ day: DAY, ids: [`order:${j.orderId}`], deviceId: t1 } as never));
  must(await api.setPlanQty({ orderId: j.orderId, part: 1, pallets: 1 } as never));
  assert.equal((await holds(plantId)).length, 0);
});
