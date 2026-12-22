// 1003460/19 (the owner 6.12): at pack the station holds 32,168 (the sub-WO that arrived from the station before), the count is 37,690.
// The physical count at the packing station is the truth: a later station over-reports against what reached it, with the same question
// as the first station. Before the fix palletMergeOptions gave no overrun ("no other sub-WO to merge") and createPallet refused.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as pallet from "@/lib/mes/pallet-api";
import * as box from "@/lib/mes/box-api";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

/** a mother of 200,168 opened at glue → a pallet of 32,168 goes on to pack as its own sub-WO */
async function atPack(name: string) {
  const uid = `pp-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: name }));
  const { id: orderId } = must(await api.createOrder({ jobNo: "883460", orderNo: "660460", customer: "לקוח", itemCode: "X-2", description: "בדיקה", qty: 200168, gross: 200168, dueDate: "2026-12-20" }));
  const { id: motherId } = must(await api.advanceOrder({ orderId, qty: 200168, gross: 200168 }));
  must(await api.saveRoute({ woId: motherId, centers: ["glue", "pack", "ship"] }));
  must(await api.releaseWork([motherId]));
  const first = must(await pallet.createPallet({ woId: motherId, qty: 32168, print: false } as never));
  const subId = ((await raw(`select dest_wo_id as id from pallets where id = $1`, [first.id]))[0] as { id: string }).id;
  const w = (await raw(`select qty, gross_qty from work_orders where id = $1`, [subId]))[0] as { qty: number; gross_qty: number };
  assert.deepEqual([Number(w.qty), Number(w.gross_qty)], [32168, 32168]);
  return { motherId: motherId as string, subId };
}

const lastMove = async (woId: string) =>
  ((await raw(`select summary from movements where work_order_id = $1 and kind = 'pallet' order by created_at desc limit 1`, [woId]))[0] as { summary: string }).summary;

test("pack holds 32,168, 37,690 typed: the over-report question is offered against what arrived (not 'no sub-WO to merge')", async () => {
  const { subId } = await atPack("מפעל pack-opt");
  const o = must(await pallet.palletMergeOptions({ woId: subId, qty: 37690 } as never));
  assert.equal(o.takes.length, 0);
  assert.ok(o.overrun, "an overrun is offered at the later station");
  assert.deepEqual(
    { opened: o.overrun!.opened, before: o.overrun!.before, ask: o.overrun!.ask, over: o.overrun!.over, pct: o.overrun!.pct, capped: o.overrun!.capped, first: o.overrun!.first },
    { opened: 32168, before: 0, ask: true, over: 5522, pct: 17.2, capped: 32168, first: false },
  );
});

test("'כן': labels for 37,690 (#420 overOk), then the pallet records 37,690 with the movement text", async () => {
  const { subId } = await atPack("מפעל pack-yes");
  const made = must(await box.createBoxLabels({ woId: subId, totalQty: 37690, unitsPerBox: 1200, spool: false, series: true, overOk: true } as never));
  assert.equal(made.boxes.length, 32);
  const w = (await raw(`select qty, boxed_here from work_orders where id = $1`, [subId]))[0] as { qty: number; boxed_here: number };
  assert.deepEqual([Number(w.qty), Number(w.boxed_here)], [0, 37690]);
  const p = must(await pallet.createPallet({ woId: subId, qty: 37690, print: false, overOk: true } as never));
  assert.equal(Number(p.qty), 37690);
  const row = (await raw(`select qty, own_qty from pallets where source_wo_id = $1`, [subId]))[0] as { qty: number; own_qty: number };
  assert.deepEqual([Number(row.qty), Number(row.own_qty)], [37690, 37690]);
  assert.match(await lastMove(subId), /מעל מה שהגיע לתחנה \(32,168\): \+5,522 \(17\.2%\) · אושר בתחנה/);
  const after = (await raw(`select qty, boxed_here, status from work_orders where id = $1`, [subId]))[0] as { qty: number; boxed_here: number; status: string };
  assert.deepEqual([Number(after.qty), Number(after.boxed_here), after.status], [0, 0, "done"]);
});

test("'כן' without labels first: the pallet records 37,690", async () => {
  const { subId } = await atPack("מפעל pack-yes-nolabels");
  const p = must(await pallet.createPallet({ woId: subId, qty: 37690, print: false, overOk: true } as never));
  assert.equal(Number(p.qty), 37690);
  assert.match(await lastMove(subId), /מעל מה שהגיע לתחנה \(32,168\): \+5,522 \(17\.2%\) · אושר בתחנה/);
});

test("'לא': the pallet is 32,168", async () => {
  const { subId } = await atPack("מפעל pack-no");
  const p = must(await pallet.createPallet({ woId: subId, qty: 37690, print: false, overReject: true } as never));
  assert.equal(Number(p.qty), 32168);
});

test("no answer above 10% is refused; above the 55% ceiling refused even with 'כן'", async () => {
  const { subId } = await atPack("מפעל pack-none");
  const r = await pallet.createPallet({ woId: subId, qty: 37690, print: false } as never);
  assert.equal(r.ok, false);
  assert.match((r as { error: string }).error, /מה שהגיע לתחנה/);
  const big = await pallet.createPallet({ woId: subId, qty: 50000, print: false, overOk: true } as never);
  assert.equal(big.ok, false);
});

test("up to 10% above what arrived passes without a question", async () => {
  const { subId } = await atPack("מפעל pack-free");
  const o = must(await pallet.palletMergeOptions({ woId: subId, qty: 34000 } as never));
  assert.equal(o.overrun?.ask, false);
  const p = must(await pallet.createPallet({ woId: subId, qty: 34000, print: false } as never));
  assert.equal(Number(p.qty), 34000);
});

test("the first station is unchanged: base = what was opened, first: true", async () => {
  const { motherId } = await atPack("מפעל pack-first");
  const o = must(await pallet.palletMergeOptions({ woId: motherId, qty: 180000 } as never));
  assert.deepEqual({ opened: o.overrun?.opened, before: o.overrun?.before, ask: o.overrun?.ask, first: o.overrun?.first }, { opened: 200168, before: 32168, ask: false, first: true });
  const p = must(await pallet.createPallet({ woId: motherId, qty: 180000, print: false } as never));
  assert.equal(Number(p.qty), 180000);
  assert.match(await lastMove(motherId), /מעל הכמות שנפתחה \(200,168\): \+12,000/);
});
