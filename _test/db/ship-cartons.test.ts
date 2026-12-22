// סריקת קרטונים בלי שלט משטח (בעלים 16.11.2026: "אני רוצה לסרוק ארגזים ללא שילוט משטח לתעודת משלוח, מצב זה יסרוק את כל הקרטונים לתעודה אחת";
// "הכמות נמצאת על משטח שהגיע לממתין למשלוח. לוקחים כמות מתוך משטח קיים - זה מוריד את הכמות במשטח"; "תעודה אחת לכולן"; "רק הקוד שלנו").
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as box from "@/lib/mes/box-api";
import * as pallet from "@/lib/mes/pallet-api";
import { parseBoxCode, pickPallet, scanKind, takeFromPallet } from "@/lib/mes/rules/ship-cartons";
import { foldLines } from "@/lib/mes/rules/ship-scan";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
function fails<T>(r: R<T>, re: RegExp) {
  assert.equal(r.ok, false, "expected a refusal");
  assert.match((r as { error: string }).error, re);
}

let jobSeq = 880000 + Math.floor(Math.random() * 50000);
async function plant() {
  const uid = `ct-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מחסנאי", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל קרטונים" }));
  return { ...p, uid };
}

/** פקע באריזה: תוויות מיכל של 100, ומשטח אחד עם הכל לממתין למשלוח. מחזיר את הקודים ואת המשטח */
async function onPallet(plantId: string, o: { customer?: string; item?: string; qty?: number; orderNo?: string } = {}) {
  const qty = o.qty ?? 1000;
  const jobNo = String(++jobSeq);
  const item = o.item ?? `CT-${jobNo}`;
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: o.orderNo ?? `PO-${jobNo}`, customer: o.customer ?? "לקוח קרטונים", itemCode: item, description: `קופסה ${item}`, qty, gross: qty, dueDate: "2026-12-01" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty, gross: qty }));
  must(await api.saveRoute({ woId, centers: ["pack"] }));
  must(await api.releaseWork([woId]));
  const machine = (await raw(`select id from machines where plant_id = $1 and center_id = 'pack' limit 1`, [plantId]))[0] as any;
  must(await api.startSetup({ woId, machineId: machine.id }));
  must(await api.startRun(woId));
  must(await box.createBoxLabels({ woId, totalQty: qty, unitsPerBox: 100, spool: false } as never));
  must(await pallet.createPallet({ woId, qty, print: false } as never));
  const codes = ((await raw(`select code from box_labels where work_order_id = $1 order by box_no`, [woId])) as any[]).map((r) => r.code as string);
  const pal = (await raw(`select w.id, w.wo_no from pallets p join work_orders w on w.id = p.dest_wo_id where p.source_wo_id = $1`, [woId]))[0] as any;
  return { woId, orderId, jobNo, item, codes, palletId: pal.id as string, palletNo: pal.wo_no as string };
}

/** כמו ה־QR של התווית (box-qr.ts) */
const qr = (code: string) => `קוד: ${code}\nפקע: 1 | מק״ט: X\nכמות: 100 | מיכל 1/10 | 100 יח׳ במיכל`;
const carton = (code: string) => api.scanCarton({ code: qr(code) } as never) as Promise<R<api.CartonReply>>;
const content = async (woId: string) => {
  const w = (await raw(`select qty, boxed_here from work_orders where id = $1`, [woId]))[0] as any;
  return Number(w.qty) + Number(w.boxed_here);
};
const confirm = async (scanId: string, item: string) => must(await api.confirmScanDraft({ scanId, weights: { [item]: 5 } } as never)) as Extract<api.ConfirmReply, { kind: "done" }>;

test("rules: our code from the label QR, never a customer's barcode; which kind was scanned; which pallet; the pallet goes down labelled goods first", () => {
  assert.equal(parseBoxCode(qr("BXABCD2345")), "BXABCD2345");
  assert.equal(parseBoxCode("bxabcd2345"), "BXABCD2345");
  assert.equal(parseBoxCode("7290012345678"), "", "a customer's EAN is not a carton");
  assert.equal(scanKind(qr("BXABCD2345")), "box");
  assert.equal(scanKind("https://gold-mes.vercel.app/n/ABCDEFGHJKLM"), "note");
  assert.equal(scanKind("245356/3"), "pallet");
  const rooms = [
    { woId: "a", woNo: "1/1", content: 100, inDrafts: 0, ownLabel: false, fromJob: false },
    { woId: "b", woNo: "1/2", content: 500, inDrafts: 450, ownLabel: false, fromJob: true },
    { woId: "c", woNo: "1/3", content: 500, inDrafts: 0, ownLabel: false, fromJob: true },
  ];
  assert.equal(pickPallet(rooms, 100)?.woId, "c", "from the job's pallet that still has room");
  assert.equal(pickPallet(rooms, 600), null);
  assert.deepEqual(takeFromPallet(700, 300, 400), { qty: 600, boxedHere: 0 });
  assert.deepEqual(takeFromPallet(700, 300, 200), { qty: 700, boxedHere: 100 });
  const lines = foldLines([
    { woId: "a", woNo: "500/1", orderId: "o", itemCode: "I", description: "", orderNo: "", qty: 300, cartons: 3, perCarton: 100, parts: [{ count: 3, units: 100 }], split: "3*100", loose: true },
    { woId: "b", woNo: "500/2", orderId: "o", itemCode: "I", description: "", orderNo: "", qty: 150, cartons: 2, perCarton: 100, parts: [{ count: 1, units: 100 }, { count: 1, units: 50 }], split: "", loose: true },
  ]);
  assert.deepEqual([lines.length, lines[0]!.qty, lines[0]!.cartons, lines[0]!.pallets, lines[0]!.split], [1, 450, 5, 0, "4*100 + 1*50"], "cartons aren't counted as pallets");
});

test("cartons off a pallet into one note: the pallet in waiting goes down by what left, the cut part leaves on the note, the stock follows, and the move can't be undone from the inquiry", async () => {
  const p = await plant();
  const j = await onPallet(p.plantId);
  for (const code of j.codes.slice(0, 3)) must(await carton(code));
  const drafts = must(await api.getScanDrafts());
  const draft = drafts.find((d) => d.mode === "cartons")!;
  assert.equal(draft.boxes.length, 3);
  assert.deepEqual([draft.lines.length, draft.lines[0]!.qty, draft.lines[0]!.cartons, draft.totals.pallets], [1, 300, 3, 0]);
  assert.equal(await content(j.palletId), 1000, "the pallet goes down only at issue");
  const done = await confirm(draft.id, j.item);
  const doc = must(await api.getDelivery(done.deliveryId));
  assert.equal(doc.status, "issued");
  assert.deepEqual([doc.lines.length, doc.lines[0]!.qty, doc.lines[0]!.cartons, doc.lines[0]!.pallets], [1, 300, 3, 0]);
  assert.equal(await content(j.palletId), 700, "the pallet in waiting has what's left");
  const cut = (await raw(`select w.id, w.wo_no, w.qty from delivery_pallets dp join work_orders w on w.id = dp.wo_id where dp.delivery_id = $1`, [done.deliveryId]))[0] as any;
  assert.equal(cut.wo_no, `${j.palletNo}/1`);
  assert.equal(Number(cut.qty), 300);
  assert.equal(Number(((await raw(`select count(*)::int as n from delivery_boxes where delivery_id = $1`, [done.deliveryId]))[0] as any).n), 3);
  const stock = must(await api.listShipCandidates()).find((c) => c.jobNo === j.jobNo);
  assert.equal(stock?.qty, 700, "the warehouse has 700 left");
  const moves = must(await api.getInquiry(j.palletId)).movements;
  const cutMove = moves.find((m) => m.kind === "cartons")!;
  assert.match(cutMove.summary, /3 קרטונים \(300 יח׳\) נלקחו מהמשטח לתעודה .* במשטח נשארו 700/);
  assert.equal(cutMove.canUndo, false);

  // אותו קרטון שוב: יצא בתעודה
  fails(await carton(j.codes[0]!), /יצא בתעודה/);
  // שלט המשטח אחר כך: רק מה שנשאר
  const whole = must(await api.scanPallet({ code: j.palletNo } as never)) as Extract<api.ScanReply, { kind: "added" }>;
  assert.equal(whole.draft.lines[0]!.qty, 700);
});

test("refusals: a customer's barcode, the same carton twice, a whole pallet while its cartons are in a draft, another customer's carton, and a sales manager", async () => {
  const p = await plant();
  const a = await onPallet(p.plantId, { customer: "לקוח א" });
  const b = await onPallet(p.plantId, { customer: "לקוח ב" });
  fails(await api.scanCarton({ code: "7290012345678" } as never), /לא הקוד של תווית המיכל שלנו/);
  must(await carton(a.codes[0]!));
  fails(await carton(a.codes[0]!), /כבר נסרק/);
  fails(await api.scanPallet({ code: a.palletNo } as never), /נלקחו ממנו 1 קרטונים בטיוטה/);
  fails(await carton(b.codes[0]!), /של לקוח ב, והטיוטה של לקוח א/);
  // מחסנאי אחר: אותו קרטון בטיוטה שלו
  const other = `ct-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [other, "יוסי", `${other}@t.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles) values ($1, $2, 'יוסי', 'manager', 'production')`, [other, p.plantId]);
  asUser(other);
  fails(await carton(a.codes[0]!), /בטיוטה של מחסנאי/);
  must(await carton(b.codes[0]!));
  const sales = `ct-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [sales, "סוכן", `${sales}@t.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles) values ($1, $2, 'סוכן', 'manager', 'sales')`, [sales, p.plantId]);
  asUser(sales);
  fails(await carton(a.codes[1]!), /למנהל המחסן/);
});

test("one note for every order of the customer, and taking a whole pallet's cartons sends the pallet itself, with no cut", async () => {
  const p = await plant();
  const a = await onPallet(p.plantId, { customer: "לקוח רב", qty: 200 });
  const b = await onPallet(p.plantId, { customer: "לקוח רב", qty: 300 });
  for (const code of [...a.codes, b.codes[0]!]) must(await carton(code));
  const draft = must(await api.getScanDrafts()).find((d) => d.mode === "cartons")!;
  assert.equal(draft.lines.length, 2, "one line a job, one note");
  const done = must(await api.confirmScanDraft({ scanId: draft.id, weights: { [a.item]: 5, [b.item]: 5 } } as never)) as Extract<api.ConfirmReply, { kind: "done" }>;
  const linked = (await raw(`select wo_id, qty from delivery_pallets where delivery_id = $1 order by qty`, [done.deliveryId])) as any[];
  assert.deepEqual(linked.map((l) => Number(l.qty)), [100, 200]);
  assert.ok(linked.some((l) => l.wo_id === a.palletId), "all of pallet a: the pallet itself leaves");
  assert.equal(await content(b.palletId), 200);
});

test("cancelling the note brings the cartons back to waiting; scanned again they come from the part that was cut for them", async () => {
  const p = await plant();
  const j = await onPallet(p.plantId);
  for (const code of j.codes.slice(0, 2)) must(await carton(code));
  const draft = must(await api.getScanDrafts()).find((d) => d.mode === "cartons")!;
  const done = await confirm(draft.id, j.item);
  const cutId = ((await raw(`select wo_id from delivery_pallets where delivery_id = $1`, [done.deliveryId]))[0] as any).wo_id as string;
  must(await api.cancelDelivery({ id: done.deliveryId, reason: "בדיקה" } as never));
  assert.equal(must(await api.listShipCandidates()).find((c) => c.jobNo === j.jobNo)?.qty, 1000, "all back in the warehouse");
  must(await carton(j.codes[0]!));
  const again = must(await api.getScanDrafts()).find((d) => d.mode === "cartons")!;
  assert.equal(again.boxes[0]!.woId, cutId, "from the part that came back");
  must(await api.cancelScanDraft({ scanId: again.id } as never));
});
