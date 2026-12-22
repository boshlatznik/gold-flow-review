// פירוט הקרטונים ליד כל פריט בתעודת המשלוח (בעלים 2.11.2026, M00009/26: 32870 ו־320 בקרטון = 102*320 + 1*230).
// כל שורה לפי הכמות והיחידות בקרטון שלה; מספר הקרטונים מחושב; בסריקה — מה שנספר על המשטחים.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { packBreakdown, packedLine, packTotals, partsWeight } from "@/lib/mes/rules/delivery-pack";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

async function plant() {
  const uid = `dc-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מחסנאי", `${uid}@t.test`]);
  asUser(uid);
  return must(await api.bootstrap({ plantName: "מפעל קרטונים" }));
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
async function shipJob(o: { customer: string; item: string; pallets: number[]; perCarton?: number }) {
  const jobNo = freshJobNo(310000, 60000);
  const qty = o.pallets.reduce((n, q) => n + q, 0);
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: o.customer, itemCode: o.item, description: `קופסה ${o.item}`, qty, gross: qty, dueDate: "2026-12-01" }));
  if (o.perCarton) await raw(`update orders set center_traits = $2 where id = $1`, [orderId, JSON.stringify({ pack: { perCarton: String(o.perCarton) } })]);
  const { id: woId } = must(await api.advanceOrder({ orderId, qty, gross: qty }));
  must(await api.saveRoute({ woId, centers: ["pack"] }));
  must(await api.releaseWork([woId]));
  const plantId = ((await raw(`select plant_id from work_orders where id = $1`, [woId]))[0] as any).plant_id as string;
  must(await api.startSetup({ woId, machineId: `${plantId}-pack` }));
  must(await api.startRun(woId));
  const subs: string[] = [];
  for (const q of o.pallets) subs.push(must(await createPallet({ woId, qty: q, print: false } as never)).destWoNo);
  return { orderId, subs, plantId };
}

const scan = (code: string) => api.scanPallet({ code, samePlace: false } as never) as Promise<R<api.ScanReply>>;

/** תוויות מיכל שהודבקו על משטח: [כמה קרטונים, כמה יחידות בכל אחד] */
async function labels(plantId: string, woNo: string, rows: [number, number][]) {
  const wo = (await raw(`select id from work_orders where plant_id = $1 and wo_no = $2`, [plantId, woNo]))[0] as any;
  const batch = crypto.randomUUID();
  for (const [n, units] of rows) {
    for (let i = 0; i < n; i++) {
      await raw(`insert into box_labels (id, plant_id, work_order_id, batch_id, box_no, box_count, qty, units_per_box, center_id, code) values ($1, $2, $3, $4, $5, $6, $7, $8, 'pack', $9)`, [crypto.randomUUID(), plantId, wo.id, batch, i + 1, n, units, units, crypto.randomUUID()]);
    }
  }
}

test("a line's details on the note are the job's פרטים (owner 3.11, M00011/26: 'הפרטים ריקים'): orders.lot first, on the note and on the waiting list; without it empty: never the order's details (477363b9)", async () => {
  await plant();
  const a = await shipJob({ customer: "נייר בע״מ", item: "LOT-1", pallets: [100] });
  const b = await shipJob({ customer: "נייר בע״מ", item: "LOT-2", pallets: [100] });
  const c = await shipJob({ customer: "נייר בע״מ", item: "LOT-3", pallets: [100] });
  await raw(`update orders set lot = $2, details = 'הזמנת רכש' where id = $1`, [a.orderId, 'שיש 86*68 2 ק"ג']);
  await raw(`update orders set lot = '', details = 'הזמנת רכש' where id = $1`, [b.orderId]);
  await raw(`update orders set lot = '', details = 'נייר 350 גרם' where id = $1`, [c.orderId]);
  const waiting = must(await api.listShipCandidates());
  assert.equal(waiting.find((row) => row.id === a.orderId)?.details, 'שיש 86*68 2 ק"ג');
  const doc = must(await api.getDelivery(must(await api.createDelivery({ lines: [a, b, c].map((j) => ({ orderId: j.orderId, qty: 100 })) } as never)).id));
  const of = (code: string) => doc.lines.find((l) => l.itemCode === code)!.details;
  // 477363b9 (22.11): פרטי השורה הם orders.lot בלבד, לעולם לא orders.details (סיכום ההזמנה): בלי lot — ריק, גם כש־details מלא
  assert.deepEqual([of("LOT-1"), of("LOT-2"), of("LOT-3")], ['שיש 86*68 2 ק"ג', "", ""]);
  // גם בחלון התעודה ברשימה
  const desk = must(await api.getDeliveryDesk(doc.id));
  assert.equal(desk.lines.find((l) => l.itemCode === "LOT-1")?.details, 'שיש 86*68 2 ק"ג');
  // הפרטים שנשמרו על שורת התעודה (מחשבשבת, מאיחוד תעודות H) גוברים על הפרטים של הפקע
  await raw(`update delivery_lines set details = 'HONEY SWEET - מכסה' where delivery_id = $1 and item_code = 'LOT-1'`, [doc.id]);
  assert.equal(must(await api.getDelivery(doc.id)).lines.find((l) => l.itemCode === "LOT-1")?.details, "HONEY SWEET - מכסה");
  assert.equal(must(await api.getDeliveryDesk(doc.id)).lines.find((l) => l.itemCode === "LOT-1")?.details, "HONEY SWEET - מכסה");
});

test("a new delivery place at issue (owner 3.11: 'אם לא קיים להכניס חדש'): the note keeps address, contact, phone and hours, and the place joins the customer's card once; without the box it stays on the note; a card with 9 places still gets its note", async () => {
  const p = await plant();
  const name = "לקוח מקום חדש";
  const customerId = crypto.randomUUID();
  await raw(`insert into customers (id, plant_id, name, address, city, contact, phone) values ($1, $2, $3, 'הרצל 1', 'נתניה', 'דנה', '09-1111111')`, [customerId, p.plantId, name]);
  const j = await shipJob({ customer: name, item: "PLACE-NEW", pallets: [400] });
  const place = { shipAddress: "הנמל 5, אשדוד", shipContact: "יוסי", shipPhone: "050-1234567", shipInfo: "שעות קבלה 7:00–14:00", placeHours: "7:00–14:00" };
  const places = async () => must(await api.customerSites({ id: customerId, name: "" }))!.locations;
  const doc = must(await api.getDelivery(must(await api.createDelivery({ lines: [{ orderId: j.orderId, qty: 100 }], ...place, savePlace: true } as never)).id));
  assert.deepEqual([doc.shipAddress, doc.contact, doc.phone, doc.shipInfo], ["הנמל 5, אשדוד", "יוסי", "050-1234567", "שעות קבלה 7:00–14:00"]);
  assert.deepEqual((await places()).map((l) => [l.address, l.contactName, l.contactPhone, l.hours]), [["הנמל 5, אשדוד", "יוסי", "050-1234567", "7:00–14:00"]]);
  // אותו מקום בכתיב אחר, או הכתובת הראשית: לא נפתח מקום נוסף
  must(await api.createDelivery({ lines: [{ orderId: j.orderId, qty: 10 }], ...place, shipAddress: "  הנמל  5, אשדוד ", savePlace: true } as never));
  must(await api.createDelivery({ lines: [{ orderId: j.orderId, qty: 10 }], ...place, shipAddress: "הרצל 1, נתניה", savePlace: true } as never));
  assert.equal((await places()).length, 1);
  // בלי הסימון: רק בתעודה
  must(await api.createDelivery({ lines: [{ orderId: j.orderId, qty: 10 }], ...place, shipAddress: "רק לפעם הזו 3" } as never));
  assert.equal((await places()).length, 1);
  // 9 מקומות בכרטיס: התעודה נוצרת, והמקום לא נוסף
  for (let i = 2; i <= 9; i++) await raw(`insert into customer_ship_locations (id, plant_id, customer_id, seq, label, address) values ($1, $2, $3, $4, '', $5)`, [crypto.randomUUID(), p.plantId, customerId, i, `מקום ${i}`]);
  must(await api.createDelivery({ lines: [{ orderId: j.orderId, qty: 10 }], ...place, shipAddress: "העשירי 10", savePlace: true } as never));
  assert.equal((await places()).length, 9);
});

test("the owner's example and the edges: 32870 at 320 = 102*320 + 1*230, 103 cartons; exactly full = 100*320; less than a carton = 1*230; no units per carton = nothing, not a false sum", () => {
  assert.equal(packBreakdown(32870, 320), "102*320 + 1*230");
  assert.equal(102 * 320 + 230, 32870);
  assert.equal(packedLine(32870, 320).cartons, 103);
  assert.equal(packBreakdown(32000, 320), "100*320");
  assert.equal(packBreakdown(230, 320), "1*230");
  assert.equal(packBreakdown(32870, 0), "");
  assert.deepEqual(packedLine(32870, 0), { perCarton: 0, cartons: 0, split: "", weightKg: 0 });
});

test("a partial carton weighs its share of a full one: 102*320 + 1*230 at 10 kg = 1027.2 kg, not 1030", () => {
  assert.equal(packedLine(32870, 320, 10).weightKg, 1027.2);
  assert.equal(packedLine(32000, 320, 10).weightKg, 1000);
  assert.equal(packedLine(32870, 320).weightKg, 0, "no carton weight — no total");
  assert.equal(partsWeight([{ count: 9, units: 320 }, { count: 3, units: 40 }], 320, 8), 75);
});

test("no sums between lines (owner 2.11: 'כמות המשטחים היא לכל פריט בשורה - לא מסכמים כמות בין שורות - אותו דבר לקרטונים'): the note holds pallets and cartons only when it has one line; same units on all lines — a single 'per carton'; the weight stays a total, none when a line is unknown", () => {
  const a = { ...packedLine(1000, 100, 2), cartonKg: 2 };
  const b = { ...packedLine(500, 100, 2), cartonKg: 2 };
  const c = { ...packedLine(500, 250, 3), cartonKg: 3 };
  const none = { ...packedLine(500, 0), cartonKg: 0 };
  assert.deepEqual(packTotals([{ ...a, pallets: 3 }]), { pallets: 3, cartons: 10, perCarton: 100, cartonKg: 2, weightKg: 20 });
  assert.deepEqual(packTotals([{ ...a, pallets: 3 }, { ...b, pallets: 1 }]), { pallets: 0, cartons: 0, perCarton: 100, cartonKg: 2, weightKg: 30 });
  assert.deepEqual(packTotals([a, c]), { pallets: 0, cartons: 0, perCarton: 0, cartonKg: 0, weightKg: 26 });
  assert.deepEqual(packTotals([a, none]), { pallets: 0, cartons: 0, perCarton: 0, cartonKg: 2, weightKg: 0 });
});

test("office note with two items and different packing: each line keeps its own pallets, units, cartons, breakdown and weight; the cartons are computed, a typed number is not taken; pallets and cartons are not summed on the note, the weight is", async () => {
  await plant();
  const a = await shipJob({ customer: "נייר בע״מ", item: "HAMB-1", pallets: [32870] });
  const b = await shipJob({ customer: "נייר בע״מ", item: "HAMB-2", pallets: [450] });
  const note = must(await api.createDelivery({
    lines: [{ orderId: a.orderId, qty: 32870, perCarton: 320, cartonKg: 10, pallets: 5 }, { orderId: b.orderId, qty: 450, perCarton: 100, cartonKg: 5, pallets: 1 }],
    pallets: 2,
    cartons: 7,
  } as never));
  const doc = must(await api.getDelivery(note.id));
  const line = (code: string) => doc.lines.find((l) => l.itemCode === code)!;
  assert.deepEqual([line("HAMB-1").pallets, line("HAMB-1").perCarton, line("HAMB-1").cartons, line("HAMB-1").packSplit, line("HAMB-1").packByLine], [5, 320, 103, "102*320 + 1*230", true]);
  assert.deepEqual([line("HAMB-2").pallets, line("HAMB-2").perCarton, line("HAMB-2").cartons, line("HAMB-2").packSplit, line("HAMB-2").packByLine], [1, 100, 5, "4*100 + 1*50", true]);
  assert.deepEqual([doc.pallets, doc.cartons, doc.perCarton, doc.cartonKg, doc.weightKg], [0, 0, 0, 0, 1049.7], "no sum of 6 pallets or 108 cartons; 1027.2 + 22.5 kg");
  const kg = (await raw(`select weight_kg::float as kg from delivery_lines where delivery_id = $1 order by item_code`, [note.id])) as any[];
  assert.deepEqual(kg.map((r) => r.kg), [1027.2, 22.5]);
  // הנפקה לא משנה את הפירוט
  must(await api.issueDelivery(note.id));
  const issued = must(await api.getDelivery(note.id));
  assert.deepEqual(issued.lines.map((l) => l.packSplit).sort(), ["102*320 + 1*230", "4*100 + 1*50"]);
  assert.deepEqual(issued.lines.map((l) => l.cartons).sort((x, y) => x - y), [5, 103]);
});

test("a line with no units per carton gets no cartons, and the note no total; the same units on all lines still show as the note's units per carton", async () => {
  await plant();
  const a = await shipJob({ customer: "נייר בע״מ", item: "NOPACK-1", pallets: [1000] });
  const b = await shipJob({ customer: "נייר בע״מ", item: "PACK-2", pallets: [1000] });
  const doc = must(await api.getDelivery(must(await api.createDelivery({ lines: [{ orderId: a.orderId, qty: 1000 }, { orderId: b.orderId, qty: 1000, perCarton: 100, cartonKg: 2 }] } as never)).id));
  assert.deepEqual(doc.lines.map((l) => [l.cartons, l.packSplit]).sort(), [[0, ""], [10, "10*100"]]);
  assert.deepEqual([doc.cartons, doc.weightKg], [0, 0]);
  const same = must(await api.getDelivery(must(await api.createDelivery({ lines: [{ orderId: b.orderId, qty: 500, perCarton: 100, cartonKg: 2 }] } as never)).id));
  assert.deepEqual([same.cartons, same.perCarton, same.cartonKg, same.weightKg], [5, 100, 2, 10], "one line: the note holds its numbers");
});

test("scan, the owner's format: 4 full pallets and one with a part carton = 4 X 5*320 + 1 X (3*320 + 1*100) on one row; the note's units per carton are 320, not the average; a part carton weighs its share", async () => {
  await plant();
  const j = await shipJob({ customer: "נייר בע״מ", item: "SCAN-1", pallets: [1600, 1600, 1600, 1600, 1060], perCarton: 320 });
  for (const s of j.subs) must(await scan(s));
  const draft = must(await api.getScanDrafts())[0] as api.ScanDraft;
  assert.equal(draft.lines.length, 1, "one note line");
  assert.deepEqual([draft.lines[0]!.split, draft.lines[0]!.cartons, draft.lines[0]!.pallets, draft.lines[0]!.qty], ["4 X 5*320 + 1 X (3*320 + 1*100)", 24, 5, 7460]);
  assert.equal(draft.pallets[4]!.split, "3*320 + 1*100");
  // גם טיוטת התעודה שבמשרד רואה את הפירוט
  const inOffice = must(await api.getDelivery(draft.docId));
  assert.deepEqual([inOffice.lines[0]!.packSplit, inOffice.lines[0]!.perCarton, inOffice.cartons, inOffice.perCarton], ["4 X 5*320 + 1 X (3*320 + 1*100)", 320, 24, 320]);
  const done = must(await api.confirmScanDraft({ weights: { "SCAN-1": 8 } } as never)) as Extract<api.ConfirmReply, { kind: "done" }>;
  const doc = must(await api.getDelivery(done.deliveryId));
  assert.deepEqual([doc.lines[0]!.packSplit, doc.lines[0]!.cartons, doc.cartons, doc.perCarton], ["4 X 5*320 + 1 X (3*320 + 1*100)", 24, 24, 320]);
  assert.equal(doc.weightKg, Math.round(((23 + 100 / 320) * 8) * 10) / 10, "23 full cartons and 100/320 of one");
});

test("scan: two pallets with part cartons get separate rows, each with its detail; the note line, its quantity and the stock stay one line", async () => {
  await plant();
  const j = await shipJob({ customer: "נייר בע״מ", item: "SCAN-2", pallets: [1600, 1060, 690], perCarton: 320 });
  for (const s of j.subs) must(await scan(s));
  const draft = must(await api.getScanDrafts())[0] as api.ScanDraft;
  assert.equal(draft.lines.length, 1);
  assert.equal(draft.lines[0]!.split, "1 X 5*320 + 1 X (3*320 + 1*100)\n1 X (2*320 + 1*50)");
  assert.deepEqual([draft.lines[0]!.cartons, draft.lines[0]!.qty], [12, 3350]);
  const done = must(await api.confirmScanDraft({ weights: { "SCAN-2": 8 } } as never)) as Extract<api.ConfirmReply, { kind: "done" }>;
  const lines = (await raw(`select qty, pack_split from delivery_lines where delivery_id = $1`, [done.deliveryId])) as any[];
  assert.deepEqual(lines.map((l) => [l.qty, l.pack_split]), [[3350, "1 X 5*320 + 1 X (3*320 + 1*100)\n1 X (2*320 + 1*50)"]]);
});

test("scan: a single pallet has no 'X' prefix; identical pallets all with part cartons are one row each", async () => {
  await plant();
  const j = await shipJob({ customer: "נייר בע״מ", item: "SCAN-3", pallets: [1060, 1060], perCarton: 320 });
  must(await scan(j.subs[0]!));
  assert.equal((must(await api.getScanDrafts())[0] as api.ScanDraft).lines[0]!.split, "3*320 + 1*100");
  must(await scan(j.subs[1]!));
  assert.equal((must(await api.getScanDrafts())[0] as api.ScanDraft).lines[0]!.split, "1 X (3*320 + 1*100)\n1 X (3*320 + 1*100)");
});

test("scan: labels that add up to the pallet give the real breakdown; labels on part of it (what got a label moves on with the job, owner 3.11) count, and the rest goes by units per carton", async () => {
  const p = await plant();
  const exact = await shipJob({ customer: "נייר בע״מ", item: "LAB-1", pallets: [1000, 640], perCarton: 320 });
  await labels(p.plantId, exact.subs[0]!, [[5, 200]]);
  for (const s of exact.subs) must(await scan(s));
  let draft = must(await api.getScanDrafts())[0] as api.ScanDraft;
  assert.deepEqual([draft.lines[0]!.split, draft.lines[0]!.cartons], ["1 X 5*200 + 1 X (3*200 + 1*40)", 9], "5 labelled cartons of 200, not the 4 the formula at 320 gives; the last label sets the units for the unlabelled pallet");
  must(await api.cancelScanDraft());
  const off = await shipJob({ customer: "נייר בע״מ", item: "LAB-2", pallets: [1000], perCarton: 320 });
  await labels(p.plantId, off.subs[0]!, [[7, 100]]);
  must(await scan(off.subs[0]!));
  draft = must(await api.getScanDrafts())[0] as api.ScanDraft;
  assert.deepEqual([draft.lines[0]!.split, draft.lines[0]!.cartons, draft.lines[0]!.qty], ["10*100", 10, 1000], "700 on 7 labels, and 300 more at the label's 100 a carton");
  const done = must(await api.confirmScanDraft({ weights: { "LAB-2": 8 } } as never)) as Extract<api.ConfirmReply, { kind: "done" }>;
  const doc = must(await api.getDelivery(done.deliveryId));
  assert.deepEqual([doc.lines[0]!.packSplit, doc.lines[0]!.cartons, doc.cartons, doc.lines[0]!.perCarton], ["10*100", 10, 10, 100]);
  assert.equal(doc.weightKg, 80);
});
