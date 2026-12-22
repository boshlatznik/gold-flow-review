// Jobs at "ממתין למשלוח" that already left (the owner 14.12, decision card "22 תעודות + 5 בלי תעודה"): migration 0372 closes 5 pallets that
// sit on no note here. The 4 from the old system close like a full close in the Hashavshevet reconcile (also legacy_shipped, so no phantom
// stock); 1003324/1/1/1/1 left on M00320, whose stock move is already counted, so it closes like closeShippedJobs (no legacy_shipped) and
// the order's stock stays as it was. Each row is checked again: changed quantity, on a note, or on a truck for today or later: skipped.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { asUser, execSql, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { captureSnap } from "@/lib/mes/api/movements";
import { stockByOrder } from "@/lib/mes/api/stock";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const MIGRATION = readFileSync("migrations/0372_ship_left_close_five.sql", "utf8");
let seq = 0;

/** an order whose job has pallets waiting to ship, each pallet renamed to the number it has on production */
async function palletsAtShip(jobNo: string, pallets: { no: string; qty: number }[]) {
  const total = pallets.reduce((a, p) => a + p.qty, 0);
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח", itemCode: `IT-${jobNo}`, description: "מארז", qty: total, gross: total, dueDate: "2026-12-01" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: total, gross: total }));
  must(await api.saveRoute({ woId, centers: ["pack"] }));
  must(await api.releaseWork([woId]));
  const plantId = ((await raw(`select plant_id from work_orders where id = $1`, [woId]))[0] as { plant_id: string }).plant_id;
  const machine = (await raw(`select id from machines where plant_id = $1 and center_id = 'pack' limit 1`, [plantId]))[0] as { id: string };
  must(await api.startSetup({ woId, machineId: machine.id }));
  must(await api.startRun(woId));
  const out: { id: string; no: string; qty: number }[] = [];
  for (const p of pallets) {
    const made = must(await createPallet({ woId, qty: p.qty, print: false } as never)).destWoNo;
    const id = ((await raw(`select id from work_orders where wo_no = $1 and plant_id = $2`, [made, plantId]))[0] as { id: string }).id;
    await raw(`update work_orders set wo_no = $1 where id = $2`, [p.no, id]);
    out.push({ id, no: p.no, qty: p.qty });
  }
  await raw(`update pallets set created_at = now() - interval '1 day' where dest_wo_id = any($1::text[])`, [out.map((p) => p.id)]);
  return { orderId, plantId, jobNo, pallets: out };
}

/** a note of the order with a stock move of qty, tied to the given pallets only (M00320: 6,550 on the lines, 1,800 tied) */
async function note(plantId: string, orderId: string, jobNo: string, qty: number, onPallets: { id: string; no: string; qty: number }[], status: "issued" | "shipped") {
  const id = crypto.randomUUID();
  const lineId = crypto.randomUUID();
  await raw(`insert into deliveries (id, plant_id, doc_no, customer, status, issued_at) values ($1, $2, $3, 'לקוח', $4, now())`, [id, plantId, `26/M${String(71000 + ++seq)}`, status]);
  await raw(`insert into delivery_lines (id, delivery_id, order_id, item_code, description, qty, order_no, job_no, details) values ($1, $2, $3, 'IT', 'מארז', $4, '', $5, '')`, [lineId, id, orderId, qty, jobNo]);
  await raw(`insert into delivery_stock_moves (id, plant_id, delivery_id, line_id, order_id, job_no, item_code, qty, kind, created_by_name) values ($1, $2, $3, $4, $5, $6, 'IT', $7, 'issue', 'test')`, [`mv-${lineId}`, plantId, id, lineId, orderId, jobNo, qty]);
  for (const p of onPallets) await raw(`insert into delivery_pallets (delivery_id, wo_id, plant_id, wo_no, order_id, qty) values ($1, $2, $3, $4, $5, $6)`, [id, p.id, plantId, p.no, orderId, p.qty]);
  return id;
}

const wo = async (id: string) => {
  const row = (await raw(`select status, legacy_shipped from work_orders where id = $1`, [id]))[0] as { status: string; legacy_shipped: boolean };
  const active = ((await raw(`select center_id from route_steps where work_order_id = $1 and status = 'active'`, [id])) as { center_id: string }[]).map((r) => r.center_id).join();
  return [row.status, row.legacy_shipped, active];
};
const moves = async (id: string) => (await raw(`select id, kind, summary, snapshot, actor_id from movements where work_order_id = $1 and id like 'fix-0372-%'`, [id])) as { id: string; kind: string; summary: string; snapshot: string; actor_id: string }[];
const available = async (plantId: string, orderId: string) => (await stockByOrder(plantId, [orderId])).get(orderId)?.available ?? 0;

test("0372: closes the 5 pallets with no note (4 old ones also legacy_shipped, the GOLD FLOW one not); skips a changed quantity, a note and a truck plan for today; no old-system plant → nothing", async () => {
  // a database with no plant on the old system: nothing, and no failure
  await execSql(MIGRATION);

  const uid = `fx-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים', $2, true)`, [uid, `${uid}@t.test`]);
  asUser(uid);
  const { plantId } = must(await api.bootstrap({ plantName: "מפעל 0372" })) as { plantId: string };
  await raw(`insert into legacy_sync (plant_id, token_hash) values ($1, $2)`, [plantId, `t-${uid}`]);

  // 176837: 2,200 waiting, no note here (it left on Hashavshevet's own notes) — closes, legacy_shipped, no stock left on the order
  const a = await palletsAtShip("176837J", [{ no: "176837", qty: 2200 }]);
  const old = a.pallets[0]!;
  const beforeOld = await captureSnap(plantId, old.id);
  assert.equal(await available(plantId, a.orderId), 2200, "before: the pallet counts as stock of the order");

  // 1003324/1/1/1/1: 5,650 waiting next to a 1,800 pallet; M00320 (6,550, delivered) is tied to the 1,800 only
  const b = await palletsAtShip("1003324", [
    { no: "1003324/1/1/1/1", qty: 5650 },
    { no: "1003324/1/1/1/2", qty: 1800 },
  ]);
  const [gf, tied] = b.pallets as [(typeof b.pallets)[0], (typeof b.pallets)[0]];
  await note(plantId, b.orderId, b.jobNo, 6550, [tied], "shipped");
  const stockGf = await available(plantId, b.orderId);
  assert.equal(stockGf, 900, "before: 7,450 ready less 6,550 taken");
  const beforeGf = await captureSnap(plantId, gf.id);

  // 192698 has 4,999 instead of the measured 5,000; 192494 is on an issued note now; 180053's order is on today's truck
  const c = await palletsAtShip("192698J", [{ no: "192698", qty: 4999 }]);
  const d = await palletsAtShip("192494J", [{ no: "192494", qty: 1150 }]);
  await note(plantId, d.orderId, d.jobNo, 1150, d.pallets, "issued");
  const e = await palletsAtShip("180053J", [{ no: "180053", qty: 120000 }]);
  const device = `dev-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into driver_devices (id, plant_id, name, created_by) values ($1, $2, 'משאית 0372', 'x')`, [device, plantId]);
  await raw(`insert into truck_planned_jobs (plant_id, day, order_id, device_id, part, wo_ids) values ($1, (now() at time zone 'Asia/Jerusalem')::date, $2, $3, 1, '[]'::jsonb)`, [plantId, e.orderId, device]);

  await execSql(MIGRATION);

  assert.deepEqual(await wo(old.id), ["done", true, ""], "old pallet with no note: closed and legacy_shipped");
  const m1 = await moves(old.id);
  assert.equal(m1.length, 1);
  assert.deepEqual([m1[0]!.kind, m1[0]!.actor_id], ["shipped", "system"]);
  assert.match(m1[0]!.summary, /^יצאה ללקוח בחשבשבת · 82564 .* · תיקון נתונים באישור הבעלים 14\.12\.2026$/);
  const { legacyShipped, ...snap } = JSON.parse(m1[0]!.snapshot) as { legacyShipped: boolean };
  assert.equal(legacyShipped, false, "the snapshot keeps the state before");
  assert.deepEqual(snap, JSON.parse(JSON.stringify(beforeOld)), "the rest of the snapshot is captureSnap's, so undoing the movement restores the pallet");
  assert.equal(await available(plantId, a.orderId), 0, "no phantom stock left on the order");

  assert.deepEqual(await wo(gf.id), ["done", false, ""], "GOLD FLOW pallet that left on M00320: closed, not legacy_shipped");
  const m2 = await moves(gf.id);
  assert.equal(m2.length, 1);
  assert.match(m2[0]!.summary, /^יצאה ללקוח · M00320 /);
  assert.deepEqual(JSON.parse(m2[0]!.snapshot).steps, JSON.parse(JSON.stringify(beforeGf)).steps);
  assert.equal(await available(plantId, b.orderId), stockGf, "the order's stock stays as it was: the note's stock move already counts it");
  assert.deepEqual(await wo(tied.id), ["released", false, "ship"], "not in the list: untouched");

  assert.deepEqual(await wo(c.pallets[0]!.id), ["released", false, "ship"], "quantity changed since the review: skipped");
  assert.deepEqual(await wo(d.pallets[0]!.id), ["released", false, "ship"], "on a note now: skipped");
  assert.deepEqual(await wo(e.pallets[0]!.id), ["released", false, "ship"], "on today's truck: skipped");
  for (const id of [c.pallets[0]!.id, d.pallets[0]!.id, e.pallets[0]!.id]) assert.equal((await moves(id)).length, 0);

  // a second run changes nothing and does not fail
  await execSql(MIGRATION);
  assert.equal((await moves(old.id)).length, 1);
  assert.equal((await moves(gf.id)).length, 1);
  assert.deepEqual(await wo(e.pallets[0]!.id), ["released", false, "ship"]);

  // only the truck held 180053: a plan for a day that has passed does not hold it
  await raw(`update truck_planned_jobs set day = day - 1 where order_id = $1`, [e.orderId]);
  await execSql(MIGRATION);
  assert.deepEqual(await wo(e.pallets[0]!.id), ["done", true, ""]);
  assert.equal((await moves(old.id)).length, 1, "the pallets closed before are not touched again");
});
