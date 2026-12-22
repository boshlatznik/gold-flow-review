// 191728/1 at glue (the owner 8.12.2026: "המדבקה יצאה על 100 יח' במקום 130"): 5,100 arrived, the pallet-run click was approved as an over-report
// to 6,130 at 250 per carton. The labels were made for the 5,100 at the station (21 labels "of 21", the last 100) and the pallet for 6,130
// (sign 24×250 + 1×130). The rule now: the labels of a pallet are the pallet's quantity, in the sign's split (rules/pallet-run palletLabels,
// rules/carton-count cartonQtys), and the server refuses a one-click pallet its labels don't cover.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as pallet from "@/lib/mes/pallet-api";
import * as box from "@/lib/mes/box-api";
import { palletLabels } from "@/lib/mes/rules/pallet-run";
import { partialTake } from "@/lib/mes/rules/first-station";
import { cartonQtys, cartonsFor, cartonsSplit, palletLabelCover } from "@/lib/mes/rules/carton-count";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const PER = 250;
// 5 cartons a layer × 6 layers = 30 cartons, 7,500 a full pallet (the job's traits on 191728/1: 250 a carton, 30 a pallet)
const PER_PALLET = PER * 30;
let seq = 0;

/** a job opened at windows; a pallet of `arrived` goes on to glue as its own sub-job (like 191728/1 reaching הדבקה with 5,100) */
async function atGlue(arrived: number, opened = arrived) {
  const uid = `pl-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: `מפעל תוויות ${++seq}` }));
  const { id: orderId } = must(await api.createOrder({ jobNo: `88172${seq}`, orderNo: `66172${seq}`, customer: "לקוח", itemCode: "X-191", description: "בדיקה", qty: opened, gross: opened, dueDate: "2026-12-20" }));
  const { id: motherId } = must(await api.advanceOrder({ orderId, qty: opened, gross: opened }));
  must(await api.saveRoute({ woId: motherId, centers: ["windows", "glue", "ship"] }));
  must(await api.releaseWork([motherId]));
  const first = must(await pallet.createPallet({ woId: motherId, qty: arrived, print: false } as never));
  return ((await raw(`select dest_wo_id as id from pallets where id = $1`, [first.id]))[0] as { id: string }).id;
}

/**
 * The station's one click (runPallet in routes/_app/station.$woId.tsx): the same rules, the same calls, in the same order.
 * typed: "משטח אחרון חלקי" with a quantity; above the station the over-report question is answered `answer`.
 */
async function clickPallet(woId: string, typed?: number, answer = true) {
  const v = must(await api.getStation(woId as never));
  const here = v.wo.qty + v.wo.boxedHere;
  let take = Math.min(typed ?? PER_PALLET, here);
  let over = { overOk: false, overReject: false };
  if (typed !== undefined && typed > here) {
    const o = must(await pallet.palletMergeOptions({ woId, qty: typed } as never)).overrun!;
    const pick = partialTake(typed, here, v.wo.boxedHere, o, o.ask ? answer : true);
    over = { overOk: o.ask ? answer : true, overReject: pick.reject };
    take = pick.take;
  }
  const plan = palletLabels({ take, boxed: v.wo.boxedHere, qty: v.wo.qty, labelsSoFar: v.outHere.labels, perCarton: PER });
  if (plan.qty > 0) must(await box.createBoxLabels({ woId, totalQty: plan.qty, unitsPerBox: PER, spool: false, series: true, overOk: take > here } as never));
  const p = must(await pallet.createPallet({ woId, qty: take, print: false, kind: "split", labelled: true, ...over } as never));
  return { plan, pallet: p };
}

async function labels(woId: string) {
  return (await raw(`select box_no, box_count, qty from box_labels where work_order_id = $1 and not extra order by box_no`, [woId])) as { box_no: number; box_count: number; qty: number }[];
}

async function signOf(woId: string, palletId: string) {
  const list = must(await pallet.listPallets(woId as never)) as pallet.PalletLabel[];
  return { sign: list.find((x) => x.id === palletId)!, list: list.filter((x) => x.fromCenterId === "glue") };
}

test("191728: 5,100 arrived, 6,130 approved at 250 a carton → 25 labels 'of 25', the last 130, the same split as the sign", async () => {
  const woId = await atGlue(5100);
  const { plan, pallet: p } = await clickPallet(woId, 6130, true);
  assert.deepEqual([plan.qty, plan.cartons, plan.from, plan.to, plan.of], [6130, 25, 1, 25, 25], "what the confirmation shows");
  assert.equal(Number(p.qty), 6130);
  const got = await labels(woId);
  assert.equal(got.length, 25);
  assert.ok(got.every((b) => Number(b.box_count) === 25), "every label says 'of 25'");
  assert.equal(Number(got.at(-1)!.qty), 130, "the last label is 130, not 100");
  assert.equal(got.reduce((n, b) => n + Number(b.qty), 0), 6130);
  const { sign } = await signOf(woId, p.id);
  const c = cartonsFor(sign.qty, sign.perCarton)!;
  assert.equal(cartonsSplit(c), "24×250 - 1×130", "the sign");
  assert.deepEqual(got.map((b) => Number(b.qty)), cartonQtys(sign.qty, sign.perCarton), "labels and sign agree carton by carton");
  assert.equal(sign.boxedQty, 6130, "the whole pallet left in labelled cartons");
  const move = ((await raw(`select summary from movements where work_order_id = $1 and kind = 'pallet' order by created_at desc limit 1`, [woId]))[0] as { summary: string }).summary;
  assert.match(move, /מעל מה שהגיע לתחנה \(5,100\): \+1,030 \(20\.2%\) · אושר בתחנה/, "the over-report rules are unchanged");
});

test("the server refuses a one-click pallet its labels don't cover (the 8.12 order: labels for 5,100, pallet 6,130)", async () => {
  const woId = await atGlue(5100);
  must(await box.createBoxLabels({ woId, totalQty: 5100, unitsPerBox: PER, spool: false, series: true } as never));
  const r = await pallet.createPallet({ woId, qty: 6130, print: false, kind: "split", labelled: true, overOk: true } as never);
  assert.equal(r.ok, false);
  assert.match((r as { error: string }).error, /התוויות בתחנה מכסות 5,100 יח׳ והמשטח 6,130/);
  const w = (await raw(`select qty, boxed_here from work_orders where id = $1`, [woId]))[0] as { qty: number; boxed_here: number };
  assert.deepEqual([Number(w.qty), Number(w.boxed_here)], [0, 5100], "nothing moved");
  assert.equal(((await raw(`select count(*)::int as n from pallets where source_wo_id = $1`, [woId]))[0] as { n: number }).n, 0);
  // the next click labels only what is missing and the pallet goes through
  const { plan, pallet: p } = await clickPallet(woId, 6130, true);
  assert.equal(plan.qty, 1030);
  assert.equal(Number(p.qty), 6130);
});

test("an exact multiple: 5,000 at 250 → 20 full labels 'of 20', no part carton", async () => {
  const woId = await atGlue(5000);
  const { pallet: p } = await clickPallet(woId);
  const got = await labels(woId);
  assert.equal(got.length, 20);
  assert.ok(got.every((b) => Number(b.qty) === 250 && Number(b.box_count) === 20));
  const { sign } = await signOf(woId, p.id);
  assert.equal(cartonsSplit(cartonsFor(sign.qty, sign.perCarton)!), "20×250");
});

test("under-report: 3,130 of 5,100 → 13 labels, the last 130, 'of 21' (13 + the 1,970 still at the station)", async () => {
  const woId = await atGlue(5100);
  const { plan, pallet: p } = await clickPallet(woId, 3130);
  assert.equal(plan.of, 21);
  const got = await labels(woId);
  assert.equal(got.length, 13);
  assert.ok(got.every((b) => Number(b.box_count) === 21));
  assert.equal(Number(got.at(-1)!.qty), 130);
  const { sign } = await signOf(woId, p.id);
  assert.deepEqual(got.map((b) => Number(b.qty)), cartonQtys(sign.qty, sign.perCarton));
  const w = (await raw(`select qty, boxed_here from work_orders where id = $1`, [woId]))[0] as { qty: number; boxed_here: number };
  assert.deepEqual([Number(w.qty), Number(w.boxed_here)], [1970, 0]);
});

test("no over-report (unchanged): a full-pallet click on 5,100 → the pallet is 5,100, 21 labels 'of 21', the last 100, like its sign", async () => {
  const woId = await atGlue(5100);
  const { pallet: p } = await clickPallet(woId);
  assert.equal(Number(p.qty), 5100);
  const got = await labels(woId);
  assert.equal(got.length, 21);
  assert.ok(got.every((b) => Number(b.box_count) === 21));
  assert.equal(Number(got.at(-1)!.qty), 100);
  const { sign } = await signOf(woId, p.id);
  assert.equal(cartonsSplit(cartonsFor(sign.qty, sign.perCarton)!), "20×250 - 1×100");
});

test("a series across two pallets of the same job: 7,500 (1–30 of 40), then 2,630 typed on 2,500 (31–41 of 41, the last 130)", async () => {
  const woId = await atGlue(10000);
  const one = await clickPallet(woId);
  assert.deepEqual([one.plan.from, one.plan.to, one.plan.of], [1, 30, 40]);
  // 5.2% above: no question (up to 10% passes)
  const two = await clickPallet(woId, 2630);
  assert.deepEqual([two.plan.from, two.plan.to, two.plan.of], [31, 41, 41]);
  assert.equal(Number(two.pallet.qty), 2630);
  const got = await labels(woId);
  assert.equal(got.length, 41);
  assert.equal(Number(got.at(-1)!.qty), 130);
  assert.ok(got.slice(30).every((b) => Number(b.box_count) === 41), "the second pallet's labels say 'of 41'");
  const { list } = await signOf(woId, two.pallet.id);
  assert.deepEqual(palletLabelCover(list, two.pallet.id, PER, got.length), { range: { from: 31, to: 41 }, short: false }, "restoring the second pallet gives its own labels");
  assert.deepEqual(palletLabelCover(list, one.pallet.id, PER, got.length), { range: { from: 1, to: 30 }, short: false });
});

test("undo of the pallet returns the job's quantity and keeps its labels; undo of the labels then returns the 5,100", async () => {
  const woId = await atGlue(5100);
  await clickPallet(woId, 6130, true);
  const moves = must(await api.getInquiry(woId as never)).movements;
  const palletMove = moves.find((m) => m.kind === "pallet" && m.canUndo)!;
  must(await api.undoMovement({ id: palletMove.id, reason: "בדיקה" } as never));
  let w = (await raw(`select qty, boxed_here, status from work_orders where id = $1`, [woId]))[0] as { qty: number; boxed_here: number; status: string };
  assert.deepEqual([Number(w.qty), Number(w.boxed_here), w.status], [0, 6130, "released"], "the 6,130 labelled are back at the station");
  assert.equal((await labels(woId)).length, 25, "the labels stay with the goods");
  const boxMove = must(await api.getInquiry(woId as never)).movements.find((m) => m.kind === "box" && m.canUndo)!;
  must(await api.undoMovement({ id: boxMove.id, reason: "בדיקה" } as never));
  w = (await raw(`select qty, boxed_here, status from work_orders where id = $1`, [woId]))[0] as { qty: number; boxed_here: number; status: string };
  assert.deepEqual([Number(w.qty), Number(w.boxed_here)], [5100, 0], "back to what arrived");
  assert.equal((await labels(woId)).length, 0);
});

test("restoring the pallet's labels prints the set that matches the sign; a pallet whose labels cover only part of it (8.12) gets a corrected full set", async () => {
  // fixed flow: the pallet's own 25 labels
  const woId = await atGlue(5100);
  const { pallet: p } = await clickPallet(woId, 6130, true);
  const { list } = await signOf(woId, p.id);
  const cover = palletLabelCover(list, p.id, PER, 25);
  assert.deepEqual(cover, { range: { from: 1, to: 25 }, short: false });
  const again = must(await box.reprintLabel({ woId, spool: false, from: 1, to: 25, palletNo: p.palletNo } as never));
  assert.equal(again.boxes.length, 25);
  assert.ok(again.boxes.every((b) => b.boxCount === 25 && b.reprint));
  assert.equal(again.boxes.at(-1)!.qty, 130);

  // the 8.12 pallet: 21 labels on 5,100, the pallet 6,130 (made the old way, without the cover check)
  const bad = await atGlue(5100);
  must(await box.createBoxLabels({ woId: bad, totalQty: 5100, unitsPerBox: PER, spool: false, series: true } as never));
  const old = must(await pallet.createPallet({ woId: bad, qty: 6130, print: false, kind: "split", overOk: true } as never));
  const s = await signOf(bad, old.id);
  assert.equal(s.sign.boxedQty, 5100);
  assert.deepEqual(palletLabelCover(s.list, old.id, PER, 21), { range: null, short: true }, "no range of the wrong 21: a corrected set");
  const fixed = must(await box.palletBoxLabels({ palletId: old.id, unitsPerBox: PER } as never));
  assert.equal(fixed.boxes.length, 25);
  assert.ok(fixed.boxes.every((b) => b.boxCount === 25), "of 25");
  assert.deepEqual(fixed.boxes.map((b) => b.qty), cartonQtys(6130, PER), "the sign's split, the last 130");
  // the old labels in the database are not touched (the owner: nothing to fix in the data)
  assert.equal((await labels(bad)).length, 21);
});
