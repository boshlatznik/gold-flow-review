// 1003511/1 at glue (the owner 13.12.2026: "אמור להיות רק 8000 יח מהפקע הזאת - משום מה יש כרגע 12000"): 8,400 at glue, pallet 1 = 4,000 in labels,
// pallet 2 = 4,000 in labels, pallet 2 undone ("טעות"). The undo rightly put the 4,000 labelled units back (boxed_here 4,000, labels kept).
// The 4,140 was typed on the screen that showed 400 left with nothing labelled; the over-report question was answered after the undo
// (labels at 06:18:00, 7 s later), so the screen sent labels for all 4,140 "over the 400 remainder" and the server printed them, so the same 4,000 cartons were counted twice: boxed_here 8,140,
// the pallet took 4,140, and 4,000 phantom units stayed at glue (where-now: 4,000 at glue + 8,140 waiting to ship = 12,140).
// The rule now: a one-click pallet sends its quantity (palletQty) and the server labels only what the database has without a label.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as pallet from "@/lib/mes/pallet-api";
import * as box from "@/lib/mes/box-api";
import { palletLabels } from "@/lib/mes/rules/pallet-run";
import { partialTake } from "@/lib/mes/rules/first-station";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const PER = 250;
const PER_PALLET = PER * 16; // 4 cartons a layer × 4 layers, as saved on Pes160649
let seq = 0;

async function atGlue(arrived: number) {
  const uid = `rl-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: `מפעל 1003511 ${++seq}` }));
  const { id: orderId } = must(await api.createOrder({ jobNo: `88351${seq}`, orderNo: `66351${seq}`, customer: "לקוח", itemCode: "PES160649", description: "בדיקה", qty: 8000, gross: arrived, dueDate: "2026-12-20" }));
  const { id: motherId } = must(await api.advanceOrder({ orderId, qty: arrived, gross: arrived }));
  must(await api.saveRoute({ woId: motherId, centers: ["windows", "glue", "ship"] }));
  must(await api.releaseWork([motherId]));
  const first = must(await pallet.createPallet({ woId: motherId, qty: arrived, print: false } as never));
  return ((await raw(`select dest_wo_id as id from pallets where id = $1`, [first.id]))[0] as { id: string }).id;
}

type View = Awaited<ReturnType<typeof station>>;
async function station(woId: string) {
  return must(await api.getStation(woId as never));
}

/**
 * runPallet in routes/_app/station.$woId.tsx, on the view the screen holds (`v`). `meanwhile` runs between the over-report question
 * and the worker's answer, as the undo did on 13.12 (labels at 06:18:00, 7 s after the undo at 06:17:53).
 */
async function clickPallet(woId: string, v: View, typed?: number, meanwhile?: () => Promise<void>) {
  const here = v.wo.qty + v.wo.boxedHere;
  let take = Math.min(typed ?? PER_PALLET, here);
  let over = { overOk: false, overReject: false };
  if (typed !== undefined && typed > here) {
    const o = must(await pallet.palletMergeOptions({ woId, qty: typed } as never)).overrun!;
    const pick = partialTake(typed, here, v.wo.boxedHere, o, true);
    over = { overOk: true, overReject: pick.reject };
    take = pick.take;
  }
  if (meanwhile) await meanwhile();
  const plan = palletLabels({ take, boxed: v.wo.boxedHere, qty: v.wo.qty, labelsSoFar: v.outHere.labels, perCarton: PER });
  if (plan.qty > 0) must(await box.createBoxLabels({ woId, totalQty: plan.qty, palletQty: take, unitsPerBox: PER, spool: false, series: true, overOk: take > here } as never));
  return must(await pallet.createPallet({ woId, qty: take, print: false, kind: "split", labelled: true, ...over } as never));
}

async function woRow(woId: string) {
  const w = (await raw(`select qty, boxed_here from work_orders where id = $1`, [woId]))[0] as { qty: number; boxed_here: number };
  return { qty: Number(w.qty), boxed: Number(w.boxed_here) };
}

test("1003511: 4,140 typed over 400, pallet 2 undone before the answer → only 140 get new labels, nothing is left labelled at glue", async () => {
  const woId = await atGlue(8400);
  must(await api.savePackData({ woId, values: { perCarton: String(PER), perLayer: "4", layers: "4", cartonsPerPallet: "16" } } as never));
  await clickPallet(woId, await station(woId));
  await clickPallet(woId, await station(woId));
  assert.deepEqual(await woRow(woId), { qty: 400, boxed: 0 });
  // the glue screen after pallet 2 shows 400; 4,140 typed asks the over-report question, and pallet 2 is undone before the answer
  const p = await clickPallet(woId, await station(woId), 4140, async () => {
    const move = (await raw(`select id from movements where work_order_id = $1 and kind = 'pallet' and undone_at is null order by created_at desc limit 1`, [woId]))[0] as { id: string };
    must(await api.undoMovement({ id: move.id, reason: "טעות" } as never));
    assert.deepEqual(await woRow(woId), { qty: 400, boxed: 4000 }, "the undo returns the 4,000 labelled units, with their labels");
  });
  assert.equal(Number(p.qty), 4140);
  const after = await woRow(woId);
  assert.equal(after.boxed, 0, "no labelled units left behind at glue (was 4,000 phantom units)");
  assert.equal(after.qty, 260, "8,400 − 4,000 − 4,140");
  const newLabels = (await raw(`select coalesce(sum(qty), 0)::int as q from box_labels where work_order_id = $1 and not extra`, [woId]))[0] as { q: number };
  assert.equal(Number(newLabels.q), 8140, "labels cover the two pallets once: 4,000 + 4,140");
  const total = (await raw(`select coalesce(sum(w.qty + w.boxed_here), 0)::int as q from work_orders w where w.id = $1 or w.id in (select dest_wo_id from pallets where source_wo_id = $1)`, [woId]))[0] as { q: number };
  assert.equal(Number(total.q), 8400, "glue + its pallets still hold the 8,400 that arrived");
});

test("a pallet already fully labelled at the station (fresh screen) prints no labels", async () => {
  const woId = await atGlue(5000);
  must(await api.savePackData({ woId, values: { perCarton: String(PER), perLayer: "4", layers: "4", cartonsPerPallet: "16" } } as never));
  must(await box.createBoxLabels({ woId, totalQty: 4000, unitsPerBox: PER, spool: false, series: true } as never));
  const r = must(await box.createBoxLabels({ woId, totalQty: 4000, palletQty: 4000, unitsPerBox: PER, spool: false, series: true } as never));
  assert.equal(r.boxes.length, 0);
  assert.deepEqual(await woRow(woId), { qty: 1000, boxed: 4000 });
});
