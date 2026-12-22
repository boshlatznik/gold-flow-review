// עריכת טיוטת תעודה לפני ההנפקה (בעלים 5.11.2026, P00001/26: "חסרים מספר דברים להפקת תעודת ייצוא").
// כתובת, ארגזים ומשקל נקבעים בטיוטה; שתי שורות על "משטח מספר 1" הן משטח אחד; הסריקה וההנפקה לא דורסות את מה שהוקלד.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { cleanPalletNo, lineAfterEdit, noteName, packCounts, palletNoLabel, shipInfoLine, splitShipInfo } from "@/lib/mes/rules/delivery-pack";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
function fails<T>(r: R<T>, re: RegExp) {
  assert.equal(r.ok, false, "expected a refusal");
  if (!r.ok) assert.match(r.error, re);
}

async function plant() {
  const uid = `de-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מחסנאי", `${uid}@t.test`]);
  asUser(uid);
  return must(await api.bootstrap({ plantName: "מפעל טיוטות" }));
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
async function shipJob(o: { customer: string; item: string; pallets: number[]; perCarton?: number; orderNo?: string }) {
  const jobNo = freshJobNo(380000, 60000);
  const qty = o.pallets.reduce((n, q) => n + q, 0);
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: o.orderNo ?? `PO-${jobNo}`, customer: o.customer, itemCode: o.item, description: `קופסה ${o.item}`, qty, gross: qty, dueDate: "2026-12-01" }));
  if (o.perCarton) await raw(`update orders set center_traits = $2 where id = $1`, [orderId, JSON.stringify({ pack: { perCarton: String(o.perCarton) } })]);
  const { id: woId } = must(await api.advanceOrder({ orderId, qty, gross: qty }));
  must(await api.saveRoute({ woId, centers: ["pack"] }));
  must(await api.releaseWork([woId]));
  const plantId = ((await raw(`select plant_id from work_orders where id = $1`, [woId]))[0] as any).plant_id as string;
  must(await api.startSetup({ woId, machineId: `${plantId}-pack` }));
  must(await api.startRun(woId));
  const subs: string[] = [];
  for (const q of o.pallets) subs.push(must(await createPallet({ woId, qty: q, print: false } as never)).destWoNo);
  return { orderId, subs, plantId, jobNo };
}

async function foreignCard(plantId: string, name: string) {
  await raw(`insert into customers (id, plant_id, name, address, city, phone, foreign_customer, hs_code, incoterms) values ($1, $2, $3, '132 W 36th Street', 'New York', '212-465-1818', true, '49090000/8', 'EXW')`, [crypto.randomUUID(), plantId, name]);
}

const getDoc = async (id: string) => must(await api.getDelivery(id as never)) as api.DeliveryDoc;
const lineOf = (doc: api.DeliveryDoc, item: string) => doc.lines.find((l) => l.itemCode === item)!;
const scan = (code: string) => api.scanPallet({ code, samePlace: false } as never) as Promise<R<api.ScanReply>>;

test("the words on the note (owner 5.11): a line with a pallet number says which pallet, in both languages; no number stays a count; only digits, a dash and a comma; the document's name follows its language", () => {
  assert.equal(cleanPalletNo(" 1 - 3x"), "1-3");
  assert.equal(palletNoLabel("1", "en"), "Pallet #1");
  assert.equal(palletNoLabel("1-3", "en"), "Pallets #1-3");
  assert.equal(palletNoLabel("1", "he"), "משטח מספר 1");
  assert.equal(packCounts({ cartons: 6, pallets: 1, palletNo: "1" }, "en"), "6 boxes · Pallet #1");
  assert.equal(packCounts({ cartons: 6, pallets: 1 }, "en"), "6 boxes · 1 pallet", "no number: as before");
  assert.equal(packCounts({ cartons: 0, pallets: 1, palletNo: "2,3" }, "he"), "משטחים 2,3");
  assert.equal(noteName("en"), "Packing List");
  assert.equal(noteName("he"), "תעודת משלוח");
});

test("delivery hours on a draft: stored as one line, opened in their own field, the rest kept as it was", () => {
  assert.deepEqual(splitShipInfo(shipInfoLine("7:00–14:00", "בתיאום מראש", "he")), { hours: "7:00–14:00", extra: "בתיאום מראש" });
  assert.deepEqual(splitShipInfo(shipInfoLine("8-16", "", "en")), { hours: "8-16", extra: "" });
  assert.deepEqual(splitShipInfo("מחסן אשדוד"), { hours: "", extra: "מחסן אשדוד" });
});

test("a line after an edit: the same units per carton keep what was counted on the pallets and the weight is proportional; other units compute cartons and the breakdown again", () => {
  const counted = { qty: 2660, perCarton: 320, cartons: 9, split: "4 X 5*320 + 1 X (3*320 + 1*100)" };
  assert.deepEqual(lineAfterEdit(counted, 320, 10), { perCarton: 320, cartons: 9, split: counted.split, weightKg: 83.1 });
  assert.deepEqual(lineAfterEdit(counted, 100, 2), { perCarton: 100, cartons: 27, split: "26*100 + 1*60", weightKg: 53.2 });
  assert.deepEqual(lineAfterEdit({ qty: 500, perCarton: 0, cartons: 7, split: "" }, 0, 2), { perCarton: 0, cartons: 7, split: "", weightKg: 14 }, "cartons counted by label, no formula");
});

test("an office draft is edited before it goes (owner 5.11: 'אין אופציה בהפקת התעודה לבחירת כמות ארגזים משקל ארגז', 'אין אפשרות לבחירת כתובת למשלוח'): place, note, boxes and weight are saved, cartons are computed, issue keeps them, and after issue it is refused", async () => {
  await plant();
  const a = await shipJob({ customer: "לקוח טיוטה", item: "DE-1", pallets: [1000] });
  const b = await shipJob({ customer: "לקוח טיוטה", item: "DE-2", pallets: [500] });
  await raw(`insert into customers (id, plant_id, name) values ($1, $2, 'לקוח טיוטה')`, [crypto.randomUUID(), a.plantId]);
  const { id } = must(await api.createDelivery({ lines: [{ orderId: a.orderId, qty: 1000, pallets: 1, perCarton: 100 }, { orderId: b.orderId, qty: 500, pallets: 1 }] } as never)) as { id: string };
  must(
    await api.updateDeliveryDraft({
      id,
      shipAddress: "הנמל 5, אשדוד",
      shipNote: "לפרוק בבוקר",
      shipContact: "יוסי",
      shipPhone: "050-1234567",
      shipInfo: "שעות קבלה 7:00–14:00",
      savePlace: true,
      placeHours: "7:00–14:00",
      lines: [
        { orderId: a.orderId, pallets: 1, palletNo: "1", perCarton: 300, cartonKg: 6, cartons: 999 },
        { orderId: b.orderId, pallets: 1, palletNo: "1", perCarton: 200, cartonKg: 4 },
      ],
    } as never),
  );
  const check = async () => {
    const doc = await getDoc(id);
    assert.deepEqual([doc.shipAddress, doc.shipNote, doc.contact, doc.phone, doc.shipInfo], ["הנמל 5, אשדוד", "לפרוק בבוקר", "יוסי", "050-1234567", "שעות קבלה 7:00–14:00"]);
    const [la, lb] = [lineOf(doc, "DE-1"), lineOf(doc, "DE-2")];
    assert.deepEqual([la.palletNo, la.perCarton, la.cartons, la.packSplit, la.cartonKg], ["1", 300, 4, "3*300 + 1*100", 6], "a typed carton count is ignored");
    assert.deepEqual([lb.palletNo, lb.perCarton, lb.cartons, lb.packSplit, lb.cartonKg], ["1", 200, 3, "2*200 + 1*100", 4]);
    assert.equal(doc.weightKg, 30, "1000/300*6 + 500/200*4");
    return doc;
  };
  assert.equal((await check()).status, "draft");
  const places = await raw(`select address, contact_name from customer_ship_locations where plant_id = $1`, [a.plantId]);
  assert.deepEqual(places.map((p: any) => [p.address, p.contact_name]), [["הנמל 5, אשדוד", "יוסי"]], "a new place joins the customer card");
  assert.equal(must(await api.issueDelivery(id as never)), true);
  assert.equal((await check()).status, "issued");
  fails(await api.updateDeliveryDraft({ id, shipAddress: "אחר", lines: [] } as never), /רק טיוטה/);
  await check();
});

test("a pallet number from the new-note form goes on the line", async () => {
  await plant();
  const a = await shipJob({ customer: "לקוח טופס", item: "DF-1", pallets: [100] });
  const { id } = must(await api.createDelivery({ lines: [{ orderId: a.orderId, qty: 100, pallets: 1, palletNo: "2 - 3", perCarton: 10, cartonKg: 5 }] } as never)) as { id: string };
  const line = lineOf(await getDoc(id), "DF-1");
  assert.deepEqual([line.palletNo, line.cartonKg], ["2-3", 5]);
});

test("a scan's draft of an export note (owner 5.11, P00001/26): Inco Terms from the card are on the draft already; what was typed there survives another scan and the issue, which asks nothing and overwrites nothing; the carton weight is kept for next time", async () => {
  await plant();
  const a = await shipJob({ customer: "Custr Draft", item: "SD-1", pallets: [60000], perCarton: 10000, orderNo: "PO-SD" });
  const b = await shipJob({ customer: "Custr Draft", item: "SD-2", pallets: [150000, 1000], perCarton: 10000, orderNo: "PO-SD" });
  await foreignCard(a.plantId, "Custr Draft");
  must(await scan(a.subs[0]!));
  must(await scan(b.subs[0]!));
  const docId = (must(await api.getScanDrafts())[0] as api.ScanDraft).docId;
  assert.deepEqual([(await getDoc(docId)).lang, (await getDoc(docId)).incoterms], ["en", "EXW"], "item 2: not only after issue");
  assert.equal(((await raw(`select incoterms from deliveries where id = $1`, [docId]))[0] as any).incoterms, "EXW");
  must(
    await api.updateDeliveryDraft({
      id: docId,
      shipAddress: "Insustrial Zone New El Menia, EGYPT",
      shipContact: "Sameh",
      shipPhone: "",
      shipNote: "",
      shipInfo: "",
      incoterms: "FOB",
      lines: [
        { orderId: a.orderId, pallets: 1, palletNo: "1", perCarton: 10000, cartonKg: 8 },
        { orderId: b.orderId, pallets: 1, palletNo: "1", perCarton: 5000, cartonKg: 3 },
      ],
    } as never),
  );
  await raw(`update deliveries set doc_date = '2026-11-01', doc_date_changed_at = now() where id = $1`, [docId]);
  must(await scan(b.subs[1]!));
  const lines = (doc: api.DeliveryDoc) => ({
    a: [lineOf(doc, "SD-1").qty, lineOf(doc, "SD-1").palletNo, lineOf(doc, "SD-1").packSplit, lineOf(doc, "SD-1").cartonKg],
    b: [lineOf(doc, "SD-2").qty, lineOf(doc, "SD-2").palletNo, lineOf(doc, "SD-2").packSplit, lineOf(doc, "SD-2").cartonKg, lineOf(doc, "SD-2").pallets],
  });
  const expected = { a: [60000, "1", "6*10000", 8], b: [151000, "1", "30*5000 + 1*1000", 3, 2] };
  assert.deepEqual(lines(await getDoc(docId)), expected, "another scan keeps what was typed");
  assert.equal((await getDoc(docId)).weightKg, 138.6, "60000/10000*8 + 151000/5000*3");
  const done = must(await api.confirmScanDraft({ weights: {} } as never)) as api.ConfirmReply;
  assert.equal(done.kind, "done", "the weights were typed on the draft: nothing to ask");
  const doc = await getDoc(docId);
  assert.equal(doc.status, "issued");
  assert.deepEqual(lines(doc), expected);
  assert.deepEqual([doc.shipAddress, doc.contact, doc.incoterms, doc.weightKg, doc.docDate], ["Insustrial Zone New El Menia, EGYPT", "Sameh", "FOB", 138.6, "2026-11-01"], "issue overwrites nothing");
  const saved = (await raw(`select carton_kg::float as kg, per_carton from pack_weights where plant_id = $1 and item_code = 'SD-2'`, [a.plantId]))[0] as any;
  assert.deepEqual([saved.kg, saved.per_carton], [3, 5000]);
});

test("a draft with no Inco Terms (scans until 5.11): the card's show on it, and issue stores them", async () => {
  await plant();
  const a = await shipJob({ customer: "Old Draft Corp", item: "OD-1", pallets: [100] });
  await foreignCard(a.plantId, "Old Draft Corp");
  const { id } = must(await api.createDelivery({ lines: [{ orderId: a.orderId, qty: 100 }], lang: "en" } as never)) as { id: string };
  await raw(`update deliveries set incoterms = '' where id = $1`, [id]);
  assert.equal((await getDoc(id)).incoterms, "EXW");
  assert.equal(must(await api.issueDelivery(id as never)), true);
  assert.equal(((await raw(`select incoterms from deliveries where id = $1`, [id]))[0] as any).incoterms, "EXW");
});

test("owner 5.11 ('עריכה, לדוגמא הסרה של פריט מהתעודה'): an item leaves an office draft, totals follow and only what's left goes out; admin and the owner only; the last item stays; an issued note doesn't change", async () => {
  const p = await plant();
  const a = await shipJob({ customer: "Remove Item Ltd", item: "RL-1", pallets: [100], perCarton: 10 });
  const b = await shipJob({ customer: "Remove Item Ltd", item: "RL-2", pallets: [300], perCarton: 10 });
  const { id } = must(await api.createDelivery({ lines: [{ orderId: a.orderId, qty: 100, perCarton: 10, cartonKg: 2 }, { orderId: b.orderId, qty: 300, perCarton: 10, cartonKg: 2 }] } as never)) as { id: string };
  assert.equal((await getDoc(id)).weightKg, 80);
  assert.deepEqual((await getDoc(id)).scanPallets, [], "an office draft has no scanned pallets");

  const owner = ((await raw(`select user_id from members where plant_id = $1 limit 1`, [p.plantId]))[0] as any).user_id as string;
  for (const [roles, name] of [["production", "מנהל ייצור"], ["sales", "סוכן"]] as const) {
    const uid = `de-${crypto.randomUUID().slice(0, 8)}`;
    await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, name, `${uid}@t.test`]);
    await raw(`insert into members (user_id, plant_id, display_name, role, roles) values ($1, $2, $3, 'manager', $4)`, [uid, p.plantId, name, roles]);
    asUser(uid);
    fails(await api.removeDraftItem({ id, orderId: a.orderId } as never), /לא בתפקיד שלך/);
  }
  asUser(owner);
  assert.equal((await getDoc(id)).lines.length, 2, "a refused removal changed nothing");

  must(await api.removeDraftItem({ id, orderId: a.orderId } as never));
  const doc = await getDoc(id);
  assert.deepEqual(doc.lines.map((l) => [l.itemCode, l.qty]), [["RL-2", 300]]);
  assert.deepEqual([doc.cartons, doc.weightKg], [30, 60], "totals follow");
  fails(await api.removeDraftItem({ id, orderId: a.orderId } as never), /כבר לא בטיוטה/);
  fails(await api.removeDraftItem({ id, orderId: b.orderId } as never), /ביטול תעודה/);

  assert.equal(must(await api.issueDelivery(id as never)), true);
  const moved = (await raw(`select coalesce(sum(qty), 0)::int as q from delivery_stock_moves where delivery_id = $1 and kind = 'issue'`, [id]))[0] as any;
  assert.equal(moved.q, 300, "only what's left goes out");
  fails(await api.removeDraftItem({ id, orderId: b.orderId } as never), /כבר הונפקה/);
  assert.equal((await getDoc(id)).lines[0]!.qty, 300);
});

test("two signs on one pallet (owner 9.11): items of one order stay one draft on 'pallet 1'; items of two orders go to two drafts, each keeps its own pallet number through scans and issue", async () => {
  await plant();
  const customer = `לקוח משטח ${crypto.randomUUID().slice(0, 6)}`;
  const one = await shipJob({ customer, item: "TS-1", pallets: [100], orderNo: "PO-TS-A" });
  const two = await shipJob({ customer, item: "TS-2", pallets: [100], orderNo: "PO-TS-A" });
  const other = await shipJob({ customer, item: "TS-3", pallets: [100, 50], orderNo: "PO-TS-B" });
  for (const code of [one.subs[0]!, other.subs[0]!, two.subs[0]!]) must(await scan(code));
  fails(await scan(one.subs[0]!), /כבר נסרק/);
  let drafts = must(await api.getScanDrafts());
  assert.equal(drafts.length, 2, "the second sign of an order joins its draft, the same sign twice adds nothing");
  const shared = drafts.find((d) => d.lines.length === 2)!;
  const alone = drafts.find((d) => d.lines.length === 1)!;
  const plain = { shipAddress: "", shipContact: "", shipPhone: "", shipNote: "", shipInfo: "", incoterms: "" };
  must(await api.updateDeliveryDraft({ id: shared.docId, ...plain, lines: [{ orderId: one.orderId, pallets: 1, palletNo: "1", perCarton: 0, cartonKg: 0 }, { orderId: two.orderId, pallets: 1, palletNo: "1", perCarton: 0, cartonKg: 0 }] } as never));
  must(await api.updateDeliveryDraft({ id: alone.docId, ...plain, lines: [{ orderId: other.orderId, pallets: 1, palletNo: "1", perCarton: 0, cartonKg: 0 }] } as never));
  must(await scan(other.subs[1]!));
  drafts = must(await api.getScanDrafts());
  assert.equal(drafts.length, 2);
  for (const d of drafts) {
    const done = must(await api.confirmScanDraft({ weights: {}, scanId: d.id } as never)) as Extract<api.ConfirmReply, { kind: "done" }>;
    assert.equal(done.kind, "done");
    assert.equal(done.doc?.docNo, done.docNo, "the note comes back for the office printer");
    const doc = await getDoc(done.deliveryId);
    assert.equal(doc.status, "issued");
    assert.deepEqual(doc.lines.map((l) => l.palletNo), doc.lines.map(() => "1"), "typed on the draft, kept on its own note");
  }
  assert.deepEqual(must(await api.getScanDrafts()), []);
});

