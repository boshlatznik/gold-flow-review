// LOGIX-PARTIAL (הבעלים 30.11.2026: "logix חייבים להשתפר משמעותית, שליחה חלקית של משטחים, גם מתוך מלאי סופרמרקט, גם למחסנאים"; docs/specs/logix-partial.md).
// כל כלל כאן נכשל לפני השינוי: בחירת משטחים לתעודה במשרד, סופרמרקט בלי משיכה מראש (משרד, קרטונים), משיכה שנפתחה מסריקה נעלמת עם ביטול התעודה,
// שורה עם משיכה פתוחה בלי משטח שנאסף (180053) לא נעולה, ומה שנשאר פתוח בפקע אחרי טיוטה חלקית גלוי למחסנאי.
import assert from "node:assert/strict";
import { test } from "node:test";
import { asUser, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as box from "@/lib/mes/box-api";
import { createPallet } from "@/lib/mes/pallet-api";
import { israelYmd } from "@/lib/mes/rules/dates";
import { draftRest } from "@/lib/mes/rules/ship-scan";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const fails = (r: R<unknown>, re: RegExp) => {
  assert.equal(r.ok, false, "expected a refusal");
  assert.match((r as { error: string }).error, re);
};

async function plant() {
  const uid = `sp-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהלת משלוחים", `${uid}@x.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל משלוח חלקי" }));
  return { owner: uid, plantId: p.plantId };
}
const used = new Set<string>();
let seq = 0;
function jobNo(): string {
  let no: string;
  do no = String(700000 + Math.floor(Math.random() * 15000) + ++seq);
  while (used.has(no));
  used.add(no);
  return no;
}
/** הזמנה עם משטח לכל כמות, בממתין למשלוח. stock = סופרמרקט, labels = תוויות קרטון של N */
async function job(p: { plantId: string }, pallets: number[], o: { stock?: boolean; labels?: number; ordered?: number } = {}) {
  const no = jobNo();
  const total = pallets.reduce((a, b) => a + b, 0);
  const item = `SP-${no}`;
  const { id: orderId } = must(await api.createOrder({ jobNo: no, orderNo: `PO-${no}`, customer: "לקוח חלקי", itemCode: item, description: "קופסה", qty: o.ordered ?? total, price: 2, dueDate: israelYmd() } as never));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: total, gross: total } as never));
  must(await api.saveRoute({ woId, centers: ["pack", "ship"] } as never));
  must(await api.releaseWork([woId] as never));
  must(await api.startSetup({ woId, machineId: `${p.plantId}-pack` } as never));
  must(await api.startRun(woId as never));
  if (o.labels) must(await box.createBoxLabels({ woId, totalQty: total, unitsPerBox: o.labels, spool: false } as never));
  const names: string[] = [];
  for (const q of pallets) names.push((must(await createPallet({ woId, qty: q, print: false } as never)) as { destWoNo: string }).destWoNo);
  if (o.stock) must(await api.setSupplyMode({ orderId, mode: "stock" } as never));
  const ids = ((await raw(`select id, wo_no from work_orders where plant_id = $1 and wo_no = any($2::text[])`, [p.plantId, names])) as { id: string; wo_no: string }[]).sort((a, b) => names.indexOf(a.wo_no) - names.indexOf(b.wo_no));
  return { orderId, woId, no, item, names, ids: ids.map((r) => r.id) };
}
const note = (orderId: string, woIds: string[], qty = 0) => api.createDelivery({ lines: [{ orderId, qty, woIds }], shipAddress: "", shipNote: "", docDate: "", lang: "he" } as never) as Promise<R<{ id: string }>>;
const palletsOfNote = async (id: string) => ((await raw(`select wo_id from delivery_pallets where delivery_id = $1 order by wo_no`, [id])) as { wo_id: string }[]).map((r) => r.wo_id);
const calloffs = async (plantId: string) =>
  (await raw(`select c.source, c.status, c.qty, (select jsonb_agg(x) from stock_calloff_lines cl, jsonb_array_elements_text(cl.wo_ids) x where cl.calloff_id = c.id) as wos from stock_calloffs c where c.plant_id = $1 order by c.created_at`, [plantId])) as { source: string; status: string; qty: number; wos: string[] | null }[];
const row = async (orderId: string) => must(await api.listShipCandidates()).find((c) => c.id === orderId)!;

test("the office chooses some pallets of a job: the note holds exactly those (not the oldest), its quantity is their sum, and the rest stays open and choosable", async () => {
  const p = await plant();
  const a = await job(p, [500, 300, 200]);
  const picked = must(await api.orderPallets({ orderIds: [a.orderId] } as never));
  assert.deepEqual(picked[a.orderId]!.map((x) => x.woId), a.ids, "all three are free to choose, oldest first");
  // the typed quantity (999) is ignored when pallets are chosen: the line is their sum
  const doc = must(await note(a.orderId, [a.ids[2]!, a.ids[1]!], 999));
  const line = (await raw(`select qty, pallets from delivery_lines where delivery_id = $1`, [doc.id]))[0] as { qty: number; pallets: number };
  assert.deepEqual([Number(line.qty), Number(line.pallets)], [500, 2]);
  assert.deepEqual((await palletsOfNote(doc.id)).sort(), [a.ids[1]!, a.ids[2]!].sort(), "already on the draft: reserved for it");
  must(await api.issueDelivery({ id: doc.id } as never));
  assert.deepEqual((await palletsOfNote(doc.id)).sort(), [a.ids[1]!, a.ids[2]!].sort(), "the issue added no other pallet (before: the oldest, 500, would have been tied)");
  const after = await row(a.orderId);
  assert.equal(after.freePallets, 1, "the first pallet is still waiting");
  assert.equal(after.remaining, 500, "500 of 1,000 stay open on the order");
  assert.deepEqual(must(await api.orderPallets({ orderIds: [a.orderId] } as never))[a.orderId]!.map((x) => x.woId), [a.ids[0]]);
});

test("a chosen pallet that is no longer free is refused by name; a pallet chosen for a draft is refused to the scan, and freed when the line is removed", async () => {
  const p = await plant();
  const a = await job(p, [400, 400]);
  const b = await job(p, [100]);
  must(await api.scanPallet({ code: a.names[0]!, samePlace: true } as never));
  fails((await note(a.orderId, [a.ids[0]!])) as R<unknown>, new RegExp(`משטח ${a.names[0]!.replace(/\//g, "\\/")} כבר לא פנוי`));
  const doc = must(await api.createDelivery({ lines: [{ orderId: a.orderId, qty: 0, woIds: [a.ids[1]] }, { orderId: b.orderId, qty: 100 }], shipAddress: "", shipNote: "", docDate: "", lang: "he" } as never));
  const scanned = (await api.scanPallet({ code: a.names[1]!, samePlace: true } as never)) as R<unknown>;
  fails(scanned, /נבחר לטיוטת תעודה/);
  must(await api.removeDraftItem({ id: doc.id, orderId: a.orderId } as never));
  assert.deepEqual(await palletsOfNote(doc.id), []);
  assert.equal(must((await api.scanPallet({ code: a.names[1]!, samePlace: true } as never)) as R<api.ScanReply>).kind, "added", "free again");
});

test("a supermarket pallet with no call-off: the office chooses it and the note pulls it (source 'pick'); cancelling the note takes the pull away and the pallet is supermarket again", async () => {
  const p = await plant();
  const a = await job(p, [800, 600], { stock: true });
  // before: "הזמנת סופרמרקט: אפשר להנפיק רק מה שנאסף למשיכה (0 יח׳)"
  fails((await note(a.orderId, [], 600)) as R<unknown>, /רק מה שנאסף/);
  const doc = must(await note(a.orderId, [a.ids[1]!]));
  assert.deepEqual((await calloffs(p.plantId)).map((c) => [c.source, c.status, Number(c.qty), c.wos]), [["pick", "open", 600, [a.ids[1]]]]);
  must(await api.issueDelivery({ id: doc.id } as never));
  assert.equal((await calloffs(p.plantId))[0]!.status, "noted");
  must(await api.cancelDelivery({ id: doc.id, reason: "טעות" } as never));
  assert.deepEqual(await calloffs(p.plantId), [], "before: the call-off went back to 'open' and kept the pallet day-to-day with no note");
  // and a cancelled draft frees its pull too
  const draft = must(await note(a.orderId, [a.ids[0]!]));
  assert.equal((await calloffs(p.plantId)).length, 1);
  must(await api.cancelDelivery({ id: draft.id, reason: "" } as never));
  assert.deepEqual(await calloffs(p.plantId), []);
});

test("180053: an office call-off with no pallet collected yet does not lock the row: it is in 'not issued', the pallet is choosable, and the note goes out from it", async () => {
  const p = await plant();
  const a = await job(p, [2000], { stock: true });
  const call = must(await api.createCalloff({ customer: "לקוח חלקי", itemCode: a.item, qty: 500, needBy: "", customerRef: "קריאה 180053" } as never));
  assert.equal(call.collected, 0, "a pallet bigger than the call-off: nothing collected, all to cut");
  const r = await row(a.orderId);
  assert.equal(r.bucket, "ready", "before: 'stock' — hidden and locked, with the call-off tag");
  assert.equal(r.calloff, true);
  assert.equal(r.freePallets, 1);
  const doc = must(await note(a.orderId, [a.ids[0]!]));
  must(await api.issueDelivery({ id: doc.id } as never));
  assert.equal(Number(((await raw(`select coalesce(sum(qty), 0)::int as q from delivery_stock_moves where order_id = $1`, [a.orderId]))[0] as { q: number }).q), 2000);
});

test("cartons of a supermarket order with no call-off: the scan is accepted, the issue pulls the cut part, and cancelling the note takes the pull away", async () => {
  const p = await plant();
  const a = await job(p, [1000], { stock: true, labels: 100 });
  const codes = ((await raw(`select code from box_labels where work_order_id = $1 order by box_no`, [a.woId])) as { code: string }[]).map((r) => r.code);
  const qr = (code: string) => `קוד: ${code}\nפקע: 1 | מק״ט: X\nכמות: 100 | מיכל 1/10 | 100 יח׳ במיכל`;
  // before: "הזמנת סופרמרקט. אין משיכה פתוחה עם יתרה (יתרה 0). יוצרים משיכה במסך מחסן סופרמרקט"
  for (const c of codes.slice(0, 3)) must((await api.scanCarton({ code: qr(c) } as never)) as R<unknown>);
  const scan = (await raw(`select id from ship_scans where plant_id = $1 and mode = 'cartons'`, [p.plantId]))[0] as { id: string };
  const done = must(await api.confirmScanDraft({ scanId: scan.id, weights: { [a.item]: 5 } } as never)) as { kind: string; deliveryId: string };
  assert.equal(done.kind, "done");
  const c = await calloffs(p.plantId);
  assert.deepEqual(c.map((x) => [x.source, x.status, Number(x.qty)]), [["scan", "noted", 300]], "the cut 300 is its own call-off, from the scan");
  must(await api.cancelDelivery({ id: done.deliveryId, reason: "טעות" } as never));
  assert.deepEqual(await calloffs(p.plantId), []);
});

test("a pallet scanned whole with no call-off, issued and then cancelled: the scan's call-off is gone (it no longer holds the pallet day-to-day)", async () => {
  const p = await plant();
  const a = await job(p, [700], { stock: true });
  must(await api.scanPallet({ code: a.names[0]!, samePlace: true } as never));
  const scan = (await raw(`select id from ship_scans where plant_id = $1`, [p.plantId]))[0] as { id: string };
  const done = must(await api.confirmScanDraft({ scanId: scan.id, weights: { [a.item]: 5 } } as never)) as { deliveryId: string };
  must(await api.cancelDelivery({ id: done.deliveryId, reason: "טעות" } as never));
  assert.deepEqual(await calloffs(p.plantId), [], "before: 'open' with the pallet in it");
  assert.equal((await row(a.orderId)).bucket, "stock", "back in the supermarket, not 'not issued'");
});

test("the warehouse worker loads part of a job: the draft says what stays open (quantity and pallets in waiting); scanning the rest clears it", async () => {
  const p = await plant();
  const a = await job(p, [500, 300, 200], { ordered: 1200 });
  const first = must((await api.scanPallet({ code: a.names[0]!, samePlace: true } as never)) as R<api.ScanReply>);
  assert.equal(first.kind, "added");
  const rest = first.kind === "added" ? first.draft.rest : [];
  assert.deepEqual(rest.map((r) => [r.jobNo, r.open, r.waitingPallets, r.waitingQty, r.partial]), [[a.no, 700, 2, 500, true]]);
  must(await api.scanPallet({ code: a.names[1]!, samePlace: true } as never));
  const last = must((await api.scanPallet({ code: a.names[2]!, samePlace: true } as never)) as R<api.ScanReply>);
  const end = last.kind === "added" ? last.draft.rest[0]! : null;
  assert.deepEqual([end?.open, end?.waitingPallets, end?.partial], [200, 0, true], "200 of the order were never produced: still open");
});

test("draftRest: open = ordered − issued − this draft, never below zero; partial when something stays", () => {
  assert.deepEqual(draftRest({ orderId: "o", jobNo: "1", ordered: 1000, issued: 300, inDraft: 700, waitingPallets: 0, waitingQty: 0 }).partial, false);
  assert.equal(draftRest({ orderId: "o", jobNo: "1", ordered: 1000, issued: 300, inDraft: 900, waitingPallets: 0, waitingQty: 0 }).open, 0);
  const r = draftRest({ orderId: "o", jobNo: "1", ordered: 1000, issued: 0, inDraft: 400, waitingPallets: 1, waitingQty: 600 });
  assert.deepEqual([r.open, r.waitingPallets, r.partial], [600, 1, true]);
});
