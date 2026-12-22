// Reconcile with Hashavshevet (the owner 13.12, decision card "סגירה + תיקון קוד"): migration 0370 closes the pallets that sit whole on a
// delivered note (like closeShippedJobs, a 'shipped' movement with the state before), closes 4 pallets that left on Hashavshevet's own
// notes before 3.11 (also legacy_shipped, so no phantom stock), and archives order lines that Hashavshevet shows supplied or closed.
// Every row is checked again: a row that is no longer in the measured state is skipped. A database with no plant on the old system: nothing.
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
const MIGRATION = readFileSync("migrations/0370_recon_close_shipped_archive_supplied.sql", "utf8");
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

async function note(plantId: string, orderId: string, jobNo: string, onPallets: { id: string; no: string; qty: number }[], status: "issued" | "shipped") {
  const id = crypto.randomUUID();
  const lineId = crypto.randomUUID();
  const qty = onPallets.reduce((a, p) => a + p.qty, 0);
  await raw(`insert into deliveries (id, plant_id, doc_no, customer, status, issued_at) values ($1, $2, $3, 'לקוח', $4, now())`, [id, plantId, `26/M${String(70000 + ++seq)}`, status]);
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
const moves = async (id: string) => (await raw(`select id, kind, summary, snapshot, actor_id from movements where work_order_id = $1 and id like 'fix-0370-%'`, [id])) as { id: string; kind: string; summary: string; snapshot: string; actor_id: string }[];
const archived = async (orderId: string) => ((await raw(`select archived_at is not null as a from orders where id = $1`, [orderId]))[0] as { a: boolean }).a;

test("0370: closes pallets whole on a delivered note and the 4 shipped in Hashavshevet, archives supplied orders; skips anything that changed; no old-system plant → nothing", async () => {
  // a database with no plant on the old system: nothing, and no failure
  await execSql(MIGRATION);

  const uid = `fx-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים', $2, true)`, [uid, `${uid}@t.test`]);
  asUser(uid);
  const { plantId } = must(await api.bootstrap({ plantName: "מפעל 0370" })) as { plantId: string };
  await raw(`insert into legacy_sync (plant_id, token_hash) values ($1, $2)`, [plantId, `t-${uid}`]);

  // 1. 191767: the first pallet sits whole on a delivered note, the second only on an issued one, the third waits with no note
  const a = await palletsAtShip("191767", [
    { no: "191767/1/1", qty: 19200 },
    { no: "191767/2/1", qty: 19200 },
    { no: "191767/3/1", qty: 19200 },
  ]);
  const [onDelivered, onIssued, noNote] = a.pallets as [(typeof a.pallets)[0], (typeof a.pallets)[0], (typeof a.pallets)[0]];
  await note(plantId, a.orderId, a.jobNo, [onDelivered], "shipped");
  await note(plantId, a.orderId, a.jobNo, [onIssued], "issued");
  const before = await captureSnap(plantId, onDelivered.id);

  // 2. 192840/1 (20,000, no note) closes; 191336 has 999 instead of the measured 1,000: skipped
  const b = await palletsAtShip("192840", [{ no: "192840/1", qty: 20000 }]);
  const c = await palletsAtShip("191336X", [{ no: "191336", qty: 999 }]);
  const readyBefore = (await stockByOrder(plantId, [b.orderId])).get(b.orderId)!;
  assert.equal(readyBefore.available, 20000, "before: the pallet counts as stock of the order");

  // 3. orders: 183408 all jobs done → archived; 183408C still has a released job → skipped
  const { id: done } = must(await api.createOrder({ jobNo: "183408", orderNo: "1416867", customer: "לקוח", itemCode: "6700006031", description: "x", qty: 12000, gross: 12000, dueDate: "2026-07-01" }));
  const { id: doneWo } = must(await api.advanceOrder({ orderId: done, qty: 12000, gross: 12000 }));
  must(await api.saveRoute({ woId: doneWo, centers: ["pack"] }));
  must(await api.releaseWork([doneWo]));
  await raw(`update route_steps set status = 'done' where work_order_id = $1`, [doneWo]);
  await raw(`update work_orders set status = 'done' where id = $1`, [doneWo]);
  const { id: open } = must(await api.createOrder({ jobNo: "183408C", orderNo: "1416867", customer: "לקוח", itemCode: "6700006031C", description: "x", qty: 12000, gross: 12000, dueDate: "2026-07-01" }));
  const { id: openWo } = must(await api.advanceOrder({ orderId: open, qty: 12000, gross: 12000 }));
  must(await api.saveRoute({ woId: openWo, centers: ["pack"] }));
  must(await api.releaseWork([openWo]));

  await execSql(MIGRATION);

  assert.deepEqual(await wo(onDelivered.id), ["done", false, ""], "whole on a delivered note: closed");
  const m1 = await moves(onDelivered.id);
  assert.equal(m1.length, 1);
  assert.deepEqual([m1[0]!.kind, m1[0]!.actor_id], ["shipped", "system"]);
  assert.match(m1[0]!.summary, /^נשלחה ללקוח · התעודה 26\/M\d+ נמסרה · תיקון נתונים באישור הבעלים 13\.12\.2026/);
  assert.deepEqual(JSON.parse(m1[0]!.snapshot), JSON.parse(JSON.stringify(before)), "the snapshot is exactly captureSnap's, so undoing the movement restores the pallet");
  assert.deepEqual(await wo(onIssued.id), ["released", false, "ship"], "only on an issued note: waits");
  assert.deepEqual(await wo(noNote.id), ["released", false, "ship"], "not in the list: untouched");
  assert.equal((await moves(onIssued.id)).length, 0);

  assert.deepEqual(await wo(b.pallets[0]!.id), ["done", true, ""], "shipped on Hashavshevet's own note: closed and legacy_shipped");
  const m2 = await moves(b.pallets[0]!.id);
  assert.equal(m2.length, 1);
  assert.match(m2[0]!.summary, /^יצאה ללקוח בחשבשבת · 83477/);
  assert.equal(JSON.parse(m2[0]!.snapshot).legacyShipped, false);
  assert.equal((await stockByOrder(plantId, [b.orderId])).get(b.orderId)!.available, 0, "no phantom stock left on the order");
  assert.deepEqual(await wo(c.pallets[0]!.id), ["released", false, "ship"], "quantity changed since the review: skipped");

  assert.equal(await archived(done), true, "all jobs done: archived");
  assert.equal(await archived(open), false, "a released job: not archived");
  const at = (await raw(`select archived_at::text as at from orders where id = $1`, [done]))[0] as { at: string };
  assert.ok(at.at, "one timestamp for the whole batch, so it can be undone");

  // a second run changes nothing and does not fail
  await execSql(MIGRATION);
  assert.equal((await moves(onDelivered.id)).length, 1);
  assert.deepEqual(await wo(onIssued.id), ["released", false, "ship"]);
});
