// חומרי עזר (בעלים 2.11.2026, SH02: "זה מבלט בו משתמשים לביצוע העבודה ... תשדר אותו כתנועה לחשבשבת ללא הוצאת תעודת משלוח בפועל ...
// יצטרף לחשבונית שתצא על העבודה ... ויהיו מקטים נוספים שאגדיר אותם כחומרי עזר שלא נכנסים לייצור אלא רק מחוייבים עם האספקה").
// שורה כזו נשארת בהזמנה עם המחיר, לא מגיעה לפתיחה ולרצפה, והתעודה הראשונה של ההזמנה נושאת אותה לחשבשבת בלי להדפיס אותה.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { raw, asUser, getSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { hashLinesFor } from "@/lib/mes/api/delivery";
import { pendingHashNotes } from "@/lib/mes/hash-sync.server";
import { hashDocNumber } from "@/lib/mes/hashavshevet";
import { findOrderDuplicates } from "@/lib/mes/mail/duplicates";
import { existingOrderText } from "@/lib/mes/order-read.server";
import { previewTrialWipe } from "@/lib/mes/api/trial-wipe";
import { createPallet } from "@/lib/mes/pallet-api";
import { auxPrice, typedPrice } from "@/lib/mes/rules/aux-item";
import * as quotes from "@/lib/mes/quote-api";
import { emptyQuote } from "@/lib/mes/quote";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
function fails(r: R<unknown>, pattern: RegExp) {
  assert.equal(r.ok, false, "expected a refusal");
  if (!r.ok) assert.match(r.error, pattern);
}

const CUSTOMER = "לקוח עזר בע״מ";

async function plant() {
  const uid = `ax-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל חומרי עזר" }));
  must(await api.createItem({ code: "SH02", description: "מבלט", aux: true } as never));
  return { uid, plantId: p.plantId };
}

type Line = { itemCode: string; description?: string; qty: number; unitPrice?: string; aux?: boolean };
let seq = 0;
async function openOrder(lines: Line[], customer = CUSTOMER, spec: Record<string, string> = {}) {
  const orderNo = `PO-${++seq}-${crypto.randomUUID().slice(0, 6)}`;
  const made = must(
    await api.createPurchaseOrder({
      customer,
      orderNo,
      dueDate: "2026-12-01",
      orderSource: "הזמנת רכש",
      sourceRef: "",
      spec,
      registerCustomer: false,
      lines: lines.map((l) => ({ due: "", details: "", unitPrice: "", description: l.itemCode, ...l })),
    } as never),
  );
  const rows = (await raw(`select id, job_no, item_code, aux, aux_delivery_id, qty_ordered, spec from orders where order_no = $1 order by aux, job_no`, [orderNo])) as any[];
  return { ...made, orderNo, rows, line: (code: string) => rows.find((r) => r.item_code === code)! };
}

/** שורת ייצור עם משטחים במלאי: מוכנה לתעודה */
async function toStock(orderId: string, qty: number) {
  const { id: woId } = must(await api.advanceOrder({ orderId, qty, gross: qty }));
  must(await api.saveRoute({ woId, centers: ["pack"] }));
  must(await api.releaseWork([woId]));
  const plantId = ((await raw(`select plant_id from work_orders where id = $1`, [woId]))[0] as any).plant_id as string;
  must(await api.startSetup({ woId, machineId: `${plantId}-pack` }));
  must(await api.startRun(woId));
  must(await createPallet({ woId, qty, print: false } as never));
  return woId;
}

async function issueNote(orderId: string, qty: number) {
  const note = must(await api.createDelivery({ lines: [{ orderId, qty }] } as never));
  must(await api.issueDelivery(note.id));
  return note.id as string;
}

const moves = async (plantId: string, id: string) => hashLinesFor(await getSql(), plantId, id);

/** חלון ההזמנה: שומר כמו שהיא, עם שינוי בשורות שנבחרו */
async function saveOrder(orderCode: string, change: (line: any) => Record<string, unknown> = () => ({}), added: unknown[] = []) {
  const view = must(await api.getOpenedOrder(orderCode));
  return api.updateOpenedOrder({
    orderCode,
    revision: view.revision,
    customer: view.customer,
    orderNo: view.orderNo,
    due: view.due,
    lines: view.items.map((i: any) => ({ orderId: i.orderId, action: i.cancelled ? "keep" : "keep", itemCode: i.itemCode, description: i.description, qty: i.qty, unitPrice: i.unitPrice, due: i.due, details: i.details, ...change(i) })),
    added,
  } as never);
}

test("the owner's rule: SH02 stays in the order with its price, and never takes a job number or reaches the open screen, the floor or a combination", async () => {
  await plant();
  const order = await openOrder([
    { itemCode: "BOX-1", qty: 1000, unitPrice: "2" },
    { itemCode: "SH02", qty: 1, unitPrice: "500" },
    { itemCode: "BOX-2", qty: 2000, unitPrice: "3" },
  ]);
  assert.equal(order.jobNos.length, 2, "two jobs: the die is not one");
  const aux = order.line("SH02");
  assert.equal(aux.aux, true);
  assert.match(aux.job_no, /^A\d+-1$/);
  assert.equal(order.rows.filter((r) => !r.aux).every((r) => /^\d+$/.test(r.job_no)), true);

  const open = must(await api.listOpenOrders());
  assert.equal(open.some((o) => o.itemCode === "SH02"), false, "not on the open screen");
  assert.equal(open.filter((o) => o.orderNo === order.orderNo).length, 2);

  fails(await api.advanceOrder({ orderId: aux.id, qty: 1, gross: 1 }), /חומר עזר/);
  fails(await api.deleteOpenOrders({ ids: [aux.id], reason: "בדיקה" }), /חומר עזר/);
  fails(await api.mergeOrders({ name: "", parts: [{ orderId: aux.id, qty: 1, ups: 1 }, { orderId: order.line("BOX-1").id, qty: 1000, ups: 1 }] }), /חומר עזר/);

  // בחלון ההזמנה הוא שורה רגילה עם מצב משלו, ולא נספר בסיכום היחידות
  const view = must(await api.getOpenedOrder(order.orderCode));
  const row = view.items.find((i) => i.itemCode === "SH02")!;
  assert.equal(row.aux, true);
  assert.equal(row.status, "חומר עזר · יחויב עם התעודה הראשונה");
  assert.equal(row.chargedDoc, "");
  assert.equal(view.jobNos.length, 2);
  // באישור ההזמנה ללקוח הוא מופיע, אחרי המוצרים
  const confirmation = must(await api.getOrderConfirmation(order.orderCode));
  assert.deepEqual(confirmation.lines.map((l) => [l.itemCode, l.aux]), [["BOX-1", false], ["BOX-2", false], ["SH02", true]]);
});

test("the mark follows the card in any spelling; a new item is marked when the order opens, by administration only; an existing card decides", async () => {
  const { plantId } = await plant();
  // כתיב אחר של אותו כרטיס
  const spelled = await openOrder([{ itemCode: "sh-02", qty: 1, unitPrice: "500" }, { itemCode: "BOX-3", qty: 100 }]);
  const line = spelled.rows.find((r) => r.aux)!;
  assert.equal(line.item_code, "SH02", "the card's spelling: one item in Hashavshevet");

  // פריט חדש שסומן בפתיחת ההזמנה: נפתח לו כרטיס מסומן, וההזמנה הבאה הולכת אחריו
  const fresh = await openOrder([{ itemCode: "SH09", description: "גלופה", qty: 2, unitPrice: "90", aux: true }]);
  assert.equal(fresh.line("SH09").aux, true);
  assert.equal(((await raw(`select aux from items where plant_id = $1 and item_code = 'SH09'`, [plantId]))[0] as any).aux, true);
  assert.equal((await openOrder([{ itemCode: "SH09", qty: 3 }])).line("SH09").aux, true);

  // כרטיס קיים שלא מסומן: הבקשה בשורה לא משנה אותו
  must(await api.createItem({ code: "BOX-9", description: "קופסה" } as never));
  assert.equal((await openOrder([{ itemCode: "BOX-9", qty: 10, aux: true }])).line("BOX-9").aux, false);

  // מנהל מכירות לא מסמן
  const sales = `ax-s-${crypto.randomUUID().slice(0, 6)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'מוכר', $2, true)`, [sales, `${sales}@t.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles) values ($1, $2, 'מוכר', 'manager', 'sales')`, [sales, plantId]);
  await raw(`update customers set agent_user_id = $2 where plant_id = $1 and name = $3`, [plantId, sales, CUSTOMER]).catch(() => undefined);
  asUser(sales);
  const refused = await api.setItemAux({ id: "x", aux: true });
  assert.equal(refused.ok, false);
});

test("the first note of the order carries it to Hashavshevet, in the same document, not on the printed note and not in stock; the next note doesn't charge again; cancelling the note frees it for the next one", async () => {
  const { plantId } = await plant();
  const order = await openOrder([
    { itemCode: "BOX-A", description: "קופסה א", qty: 1000, unitPrice: "2" },
    { itemCode: "BOX-B", description: "קופסה ב", qty: 500, unitPrice: "3" },
    { itemCode: "SH02", description: "מבלט למוצר", qty: 1, unitPrice: "500" },
  ]);
  const a = order.line("BOX-A");
  const b = order.line("BOX-B");
  const aux = order.line("SH02");
  await toStock(a.id, 1000);
  await toStock(b.id, 500);

  // טיוטה לא מחייבת
  const draft = must(await api.createDelivery({ lines: [{ orderId: a.id, qty: 400 }] } as never));
  assert.equal(((await raw(`select aux_delivery_id from orders where id = $1`, [aux.id]))[0] as any).aux_delivery_id, null);
  must(await api.issueDelivery(draft.id));
  assert.equal(((await raw(`select aux_delivery_id from orders where id = $1`, [aux.id]))[0] as any).aux_delivery_id, draft.id);

  const first = await moves(plantId, draft.id);
  assert.deepEqual(first.map((l) => [l.itemCode, l.qty, l.price, l.lineNo]), [["BOX-A", 400, 2, 1], ["SH02", 1, 500, 2]]);
  assert.equal(new Set(first.map((l) => l.docNo)).size, 1, "one document, so one invoice");
  assert.equal(first[1]!.altKey, "", "the die in the description belongs to the product, not to SH02");
  assert.equal(first[1]!.customerOrder, first[0]!.customerOrder);
  assert.equal(first[1]!.jobNo, first[0]!.jobNo, "the invoice lines match");
  assert.match(((await raw(`select hash_doc from deliveries where id = $1`, [draft.id]))[0] as any).hash_doc, /./, "the file was built with both");

  // התעודה המודפסת: בלי SH02. בשולחן התעודה רואים שחויב
  const printed = must(await api.getDelivery(draft.id));
  assert.deepEqual(printed.lines.map((l: any) => l.itemCode), ["BOX-A"]);
  const desk = must(await api.getDeliveryDesk(draft.id));
  assert.deepEqual(desk.auxCharges.map((c) => [c.itemCode, c.qty]), [["SH02", 1]]);
  // בתור לחשבשבת: הסכום כולל, ורואים מה נוסף
  const queue = must(await api.listHashExport());
  assert.deepEqual(queue.pending.find((r) => r.id === draft.id)!.aux, ["SH02 × 1"]);
  // חלון ההזמנה מראה איפה חויב, והשורה ננעלת
  const view = must(await api.getOpenedOrder(order.orderCode));
  const shown = view.items.find((i) => i.itemCode === "SH02")!;
  assert.match(shown.chargedDoc, /M\d+/);
  assert.match(shown.status, /^חומר עזר · חויב ב־/);

  // תעודה שנייה של אותה הזמנה לא מחייבת שוב
  const second = await issueNote(b.id, 500);
  assert.deepEqual((await moves(plantId, second)).map((l) => l.itemCode), ["BOX-B"]);

  // ביטול התעודה משחרר: התעודה הבאה נושאת
  must(await api.cancelDeliveries({ ids: [draft.id], reason: "טעות" } as never));
  assert.equal(((await raw(`select aux_delivery_id from orders where id = $1`, [aux.id]))[0] as any).aux_delivery_id, null);
  const events = (await raw(`select detail from delivery_events where delivery_id = $1 and action = 'cancel'`, [draft.id])) as any[];
  assert.match(events[0].detail, /חומר עזר חזר להמתנה לתעודה הבאה: SH02/);
  const third = await issueNote(a.id, 400);
  assert.deepEqual((await moves(plantId, third)).map((l) => l.itemCode), ["BOX-A", "SH02"]);
});

test("a note of another order, or of the same order's customer with no line from it, doesn't charge it; a cancelled line isn't charged", async () => {
  const { plantId } = await plant();
  const withDie = await openOrder([{ itemCode: "BOX-C", qty: 100 }, { itemCode: "SH02", qty: 1, unitPrice: "500" }]);
  const other = await openOrder([{ itemCode: "BOX-D", qty: 100 }]);
  await toStock(other.line("BOX-D").id, 100);
  const note = await issueNote(other.line("BOX-D").id, 100);
  assert.deepEqual((await moves(plantId, note)).map((l) => l.itemCode), ["BOX-D"]);
  assert.equal(((await raw(`select aux_delivery_id from orders where id = $1`, [withDie.line("SH02").id]))[0] as any).aux_delivery_id, null);

  const dropped = await openOrder([{ itemCode: "BOX-E", qty: 100 }, { itemCode: "SH02", qty: 1, unitPrice: "500" }]);
  await raw(`update orders set cancelled_at = now() where id = $1`, [dropped.line("SH02").id]);
  await toStock(dropped.line("BOX-E").id, 100);
  const noted = await issueNote(dropped.line("BOX-E").id, 100);
  assert.deepEqual((await moves(plantId, noted)).map((l) => l.itemCode), ["BOX-E"]);
});

test("a charge with no note (the job was cancelled after the die was made): its own series, not in the notes' lists, sent to Hashavshevet like a note, and once only", async () => {
  const { plantId } = await plant();
  const order = await openOrder([{ itemCode: "SH02", description: "מבלט", qty: 1, unitPrice: "500" }]);
  assert.deepEqual(order.jobNos, [], "no job number at all");
  const waiting = must(await api.listAuxWaiting());
  const row = waiting.find((w) => w.id === order.line("SH02").id)!;
  assert.deepEqual([row.itemCode, row.qty, row.unitPrice, row.openLines], ["SH02", 1, "500", 0], "no production line to wait for");

  const done = must(await api.chargeAuxNow({ ids: [row.id] }));
  assert.equal(done.lines, 1);
  assert.match(done.docs[0]!, /^\d{2}\/A00001$/);
  assert.equal(String(hashDocNumber(done.docs[0]!)).slice(2), "200001", "never the number of a note");
  assert.equal(must(await api.listAuxWaiting()).some((w) => w.id === row.id), false);
  fails(await api.chargeAuxNow({ ids: [row.id] }), /כבר חויבו/);

  const doc = (await raw(`select id, kind, status, hash_doc from deliveries where plant_id = $1 and doc_no = $2`, [plantId, done.docs[0]]))[0] as any;
  assert.deepEqual([doc.kind, doc.status], ["charge", "issued"]);
  assert.match(doc.hash_doc, /./);
  assert.deepEqual((await moves(plantId, doc.id)).map((l) => [l.itemCode, l.qty, l.price]), [["SH02", 1, 500]]);

  const notes = must(await api.searchDeliveries({} as never));
  assert.equal(notes.rows.some((r: any) => r.id === doc.id), false, "not in the notes' list");
  assert.equal(must(await api.listHashExport()).pending.some((r) => r.id === doc.id), true, "in the queue to Hashavshevet");
  assert.equal((await pendingHashNotes(await getSql(), plantId)).some((n) => n.id === doc.id), true);

  // מספור סדרה: הבא בתור, גם אחרי תעודות רגילות
  const next = await openOrder([{ itemCode: "SH02", qty: 2, unitPrice: "500" }]);
  assert.match(must(await api.chargeAuxNow({ ids: [next.line("SH02").id] })).docs[0]!, /^\d{2}\/A00002$/);
});

test("marking an existing item: lines with no job yet follow it and leave the open screen; a line with a job stays in production; unmarking gives a real job number; only administration", async () => {
  await plant();
  const item = must(await api.createItem({ code: "GLF-1", description: "גלופה" } as never));
  const waiting = await openOrder([{ itemCode: "GLF-1", qty: 5, unitPrice: "20" }]);
  const started = await openOrder([{ itemCode: "GLF-1", qty: 7, unitPrice: "20" }]);
  const startedLine = started.line("GLF-1");
  const { id: woId } = must(await api.advanceOrder({ orderId: startedLine.id, qty: 7, gross: 7 }));
  assert.ok(woId);

  assert.equal(must(await api.setItemAux({ id: item.id, aux: true })).lines, 1);
  const after = (await raw(`select id, aux from orders where order_no in ($1, $2)`, [waiting.orderNo, started.orderNo])) as any[];
  assert.equal(after.find((r) => r.id === waiting.line("GLF-1").id).aux, true);
  assert.equal(after.find((r) => r.id === startedLine.id).aux, false, "already in production");
  assert.equal(must(await api.listOpenOrders()).some((o) => o.id === waiting.line("GLF-1").id), false);

  // סומן מההתחלה, והסימון יורד: צריך מספר פקע אמיתי
  const marked = await openOrder([{ itemCode: "GLF-1", qty: 9, unitPrice: "20" }]);
  assert.match(marked.line("GLF-1").job_no, /^A\d+-1$/);
  assert.equal(must(await api.setItemAux({ id: item.id, aux: false })).lines, 2);
  const back = (await raw(`select job_no, aux from orders where id = $1`, [marked.line("GLF-1").id]))[0] as any;
  assert.equal(back.aux, false);
  assert.match(back.job_no, /^\d+$/);
  assert.equal(must(await api.listOpenOrders()).some((o) => o.id === marked.line("GLF-1").id), true);
});

test("the order window: an added line follows the card and takes no job number; a charged line is locked until its note is cancelled", async () => {
  const { plantId } = await plant();
  const order = await openOrder([{ itemCode: "BOX-F", description: "קופסה", qty: 300, unitPrice: "2" }]);
  const view = must(await api.getOpenedOrder(order.orderCode));
  const keep = view.items.map((i) => ({ orderId: i.orderId, action: "keep", itemCode: i.itemCode, description: i.description, qty: i.qty, unitPrice: i.unitPrice, due: i.due, details: i.details }));
  const res = must(
    await api.updateOpenedOrder({
      orderCode: order.orderCode,
      revision: view.revision,
      customer: view.customer,
      orderNo: view.orderNo,
      due: view.due,
      lines: keep,
      added: [{ itemCode: "SH02", description: "מבלט", details: "", qty: 1, due: "2026-12-01", unitPrice: "500" }],
    } as never),
  );
  assert.deepEqual(res.added, [], "no job");
  assert.deepEqual(res.addedAux, ["SH02"]);
  const line = (await raw(`select id, job_no, aux from orders where order_code = $1 and item_code = 'SH02' and plant_id = $2`, [order.orderCode, plantId]))[0] as any;
  assert.equal(line.aux, true);
  assert.match(line.job_no, /^A\d+-1$/);

  await toStock(order.line("BOX-F").id, 300);
  const note = await issueNote(order.line("BOX-F").id, 300);
  const charged = must(await api.getOpenedOrder(order.orderCode));
  const lines = charged.items.map((i) => ({ orderId: i.orderId, action: "keep", itemCode: i.itemCode, description: i.description, qty: i.itemCode === "SH02" ? 5 : i.qty, unitPrice: i.unitPrice, due: i.due, details: i.details }));
  fails(await api.updateOpenedOrder({ orderCode: order.orderCode, revision: charged.revision, customer: charged.customer, orderNo: charged.orderNo, due: charged.due, lines, added: [] } as never), /כבר חויב/);
  must(await api.cancelDeliveries({ ids: [note], reason: "טעות" } as never));
  const free = must(await api.getOpenedOrder(order.orderCode));
  must(await api.updateOpenedOrder({ orderCode: order.orderCode, revision: free.revision, customer: free.customer, orderNo: free.orderNo, due: free.due, lines: free.items.map((i) => ({ orderId: i.orderId, action: "keep", itemCode: i.itemCode, description: i.description, qty: i.itemCode === "SH02" ? 5 : i.qty, unitPrice: i.unitPrice, due: i.due, details: i.details })), added: [] } as never));
  assert.equal(Number(((await raw(`select qty_ordered from orders where id = $1`, [line.id]))[0] as any).qty_ordered), 5);
});

test("no price, no charge (review 3.11): the note goes out without the die, which waits and says why and can't be charged alone; once a price is typed (a comma too) the next note carries it", async () => {
  const { plantId } = await plant();
  const order = await openOrder([{ itemCode: "BOX-A", qty: 1000, unitPrice: "2" }, { itemCode: "BOX-B", qty: 500, unitPrice: "3" }, { itemCode: "SH02", qty: 1 }]);
  await toStock(order.line("BOX-A").id, 1000);
  await toStock(order.line("BOX-B").id, 500);
  const first = await issueNote(order.line("BOX-A").id, 400);
  assert.deepEqual((await moves(plantId, first)).map((l) => l.itemCode), ["BOX-A"], "the note isn't held up");
  const row = must(await api.listAuxWaiting()).find((w) => w.id === order.line("SH02").id)!;
  assert.deepEqual([row.unitPrice, row.openLines], ["", 2]);
  fails(await api.chargeAuxNow({ ids: [row.id] }), /בלי מחיר/);

  must(await saveOrder(order.orderCode, (i) => (i.itemCode === "SH02" ? { unitPrice: "1,5" } : {})));
  const second = await issueNote(order.line("BOX-B").id, 500);
  assert.deepEqual((await moves(plantId, second)).map((l) => [l.itemCode, l.price]), [["BOX-B", 3], ["SH02", 1.5]]);
});

test("a fully supplied order can't carry the die (review 3.11): the waiting line says no note will come; a partly supplied one still can", async () => {
  await plant();
  const die = { itemCode: "SH02", description: "מבלט", details: "", qty: 1, due: "2026-12-01", unitPrice: "500" };
  const full = await openOrder([{ itemCode: "BOX-G", qty: 100, unitPrice: "2" }]);
  await toStock(full.line("BOX-G").id, 100);
  await issueNote(full.line("BOX-G").id, 100);
  must(await saveOrder(full.orderCode, () => ({}), [die]));
  const part = await openOrder([{ itemCode: "BOX-H", qty: 100, unitPrice: "2" }]);
  await toStock(part.line("BOX-H").id, 40);
  await issueNote(part.line("BOX-H").id, 40);
  must(await saveOrder(part.orderCode, () => ({}), [die]));
  const waiting = must(await api.listAuxWaiting());
  assert.equal(waiting.find((w) => w.orderCode === full.orderCode)?.openLines, 0);
  assert.equal(waiting.find((w) => w.orderCode === part.orderCode)?.openLines, 1);
});

test("a charge with no note can be cancelled (review 3.11): the line waits again and the document leaves the queue; a foreign charge isn't sent by hand without a rate", async () => {
  const { plantId } = await plant();
  const order = await openOrder([{ itemCode: "SH02", description: "מבלט", qty: 1, unitPrice: "500" }]);
  const id = order.line("SH02").id;
  const docNo = must(await api.chargeAuxNow({ ids: [id] })).docs[0]!;
  const doc = ((await raw(`select id from deliveries where plant_id = $1 and doc_no = $2`, [plantId, docNo]))[0] as any).id as string;
  assert.equal(must(await api.listHashExport()).pending.find((r) => r.id === doc)?.kind, "charge", "the screen knows it's a charge");
  assert.deepEqual(must(await api.previewCancel({ ids: [doc] })).blocked, []);
  must(await api.cancelDeliveries({ ids: [doc], reason: "נוצר בטעות" } as never));
  assert.equal(must(await api.listAuxWaiting()).some((w) => w.id === id), true, "waits again");
  assert.equal(must(await api.listHashExport()).pending.some((r) => r.id === doc), false);

  const abroad = await openOrder([{ itemCode: "SH02", description: "מבלט", qty: 1, unitPrice: "90" }], "לקוח חו״ל", { foreign: "כן", currency: "USD" });
  const foreignNo = must(await api.chargeAuxNow({ ids: [abroad.line("SH02").id] })).docs[0]!;
  const foreignDoc = ((await raw(`select id from deliveries where plant_id = $1 and doc_no = $2`, [plantId, foreignNo]))[0] as any).id as string;
  fails(await api.exportHash({ ids: [foreignDoc] }), /תעודת חו״ל/);
});

test("the order window (review 3.11): an order of aux lines only can be cancelled and brought back; a line changed to a code with no card stays aux with a marked card; to a production card it gets a real job number; a blank code is refused; the card's spelling", async () => {
  const { plantId } = await plant();
  const only = await openOrder([{ itemCode: "SH02", description: "מבלט", qty: 1, unitPrice: "500" }]);
  const id = only.line("SH02").id;
  must(await saveOrder(only.orderCode, () => ({ action: "cancel", cancelReason: "הלקוח ביטל" })));
  assert.equal(must(await api.listAuxWaiting()).some((w) => w.id === id), false, "no charge for a cancelled line");
  must(await saveOrder(only.orderCode, () => ({ action: "restore" })));
  assert.equal(must(await api.listAuxWaiting()).some((w) => w.id === id), true, "back, and still aux");

  const order = await openOrder([{ itemCode: "BOX-K", qty: 100 }, { itemCode: "SH02", description: "מבלט", qty: 1, unitPrice: "500" }]);
  const line = order.line("SH02").id;
  const read = async () => (await raw(`select aux, item_code, job_no from orders where id = $1`, [line]))[0] as any;
  fails(await saveOrder(order.orderCode, (i) => (i.aux ? { itemCode: "" } : {})), /חובה מק״ט/);
  must(await saveOrder(order.orderCode, (i) => (i.aux ? { itemCode: "GLF-9" } : {})));
  assert.deepEqual([(await read()).aux, (await read()).item_code], [true, "GLF-9"], "stays aux, doesn't turn into a job");
  assert.equal(((await raw(`select aux from items where plant_id = $1 and item_code = 'GLF-9'`, [plantId]))[0] as any).aux, true, "the mark stays for next time");
  must(await saveOrder(order.orderCode, (i) => (i.aux ? { itemCode: "glf 9" } : {})));
  assert.equal((await read()).item_code, "GLF-9", "the card's spelling, so one item in Hashavshevet");
  must(await api.createItem({ code: "BOX-L", description: "קופסה" } as never));
  must(await saveOrder(order.orderCode, (i) => (i.aux ? { itemCode: "BOX-L" } : {})));
  const job = await read();
  assert.equal(job.aux, false);
  assert.match(job.job_no, /^\d+$/, "a real job number");
  // יומן השינויים לא מציג מספר פנימי
  const log = JSON.stringify(must(await api.getOpenedOrder(order.orderCode)));
  assert.equal(/נמחקה שורה A\d|A\d+-\d+ ·/.test(log), false);
});

test("a line of a card marked later that loses its draft follows the card, not back to production (review 3.11): from release, and from the job card", async () => {
  await plant();
  const item = must(await api.createItem({ code: "GLF-2", description: "גלופה" } as never));
  const a = await openOrder([{ itemCode: "GLF-2", qty: 5, unitPrice: "20" }]);
  const b = await openOrder([{ itemCode: "GLF-2", qty: 6, unitPrice: "20" }]);
  const woA = must(await api.advanceOrder({ orderId: a.line("GLF-2").id, qty: 5, gross: 5 })).id;
  const woB = must(await api.advanceOrder({ orderId: b.line("GLF-2").id, qty: 6, gross: 6 })).id;
  assert.equal(must(await api.setItemAux({ id: item.id, aux: true })).lines, 0, "they have jobs: not touched");
  must(await api.removeDraft({ woId: woA, mode: "reopen" }));
  must(await api.deleteWo(woB));
  const flags = (await raw(`select aux from orders where id = any($1)`, [[a.line("GLF-2").id, b.line("GLF-2").id]])) as any[];
  assert.deepEqual(flags.map((r) => r.aux), [true, true]);
  const open = must(await api.listOpenOrders());
  assert.equal(open.some((o) => o.id === a.line("GLF-2").id || o.id === b.line("GLF-2").id), false);
});

test("marking a card reaches every spelling itemCardFor accepts, and writes the card's spelling (review 3.11)", async () => {
  const { plantId } = await plant();
  const item = must(await api.createItem({ code: "GLF-7", description: "גלופה" } as never));
  const old = must(await api.createItem({ code: "OLD-7", description: "גלופה ישנה" } as never));
  const spelled = await openOrder([{ itemCode: "glf 7", qty: 5 }]);
  const merged = await openOrder([{ itemCode: "OLD-7", qty: 5 }]);
  await raw(`update items set status = 'merged', merged_into = $2 where id = $1 and plant_id = $3`, [old.id, item.id, plantId]);
  assert.equal(must(await api.setItemAux({ id: item.id, aux: true })).lines, 2);
  for (const o of [spelled, merged]) {
    const row = (await raw(`select aux, item_code from orders where id = $1`, [o.rows[0].id]))[0] as any;
    assert.deepEqual([row.aux, row.item_code], [true, "GLF-7"]);
  }
});

test("what still looked like production (review 3.11): the manage list knows the line is aux; mail duplicates ignore it; a re-read PO doesn't list its number as a job; a quote on it isn't turned into a job; the notes' filters don't list a customer known only from a charge", async () => {
  const { plantId } = await plant();
  const order = await openOrder([{ itemCode: "BOX-M", qty: 100, unitPrice: "2" }, { itemCode: "SH02", description: "מבלט", qty: 1, unitPrice: "500" }]);
  const list = must(await api.listOrders({ year: 0 }));
  assert.equal(list.find((o) => o.id === order.line("SH02").id)?.aux, true);

  const sql = await getSql();
  assert.equal(await existingOrderText(sql, plantId, order.orderNo), `הזמנה ${order.orderNo} כבר קלוטה. פקעות: ${order.line("BOX-M").job_no}`);
  const dieOnly = await openOrder([{ itemCode: "SH02", qty: 1, unitPrice: "500" }]);
  assert.equal(await existingOrderText(sql, plantId, dieOnly.orderNo), `הזמנה ${dieOnly.orderNo} כבר קלוטה.`);

  // הזמנה קודמת עם אותו פריט, לפני שסומן: כבר בשחרור. הזמנה חדשה עם אותו פריט היא לא כפילות שלה
  const item = must(await api.createItem({ code: "SH03", description: "מבלט" } as never));
  const before = await openOrder([{ itemCode: "SH03", qty: 1, unitPrice: "500" }]);
  must(await api.advanceOrder({ orderId: before.line("SH03").id, qty: 1, gross: 1 }));
  must(await api.setItemAux({ id: item.id, aux: true }));
  const pulled = { orderNo: "NEW-1", customer: CUSTOMER, lines: [{ itemCode: "SH03", qty: "1", description: "מבלט" }] } as never;
  assert.deepEqual(await findOrderDuplicates(plantId, pulled), []);

  const input = { ...emptyQuote(), customer: CUSTOMER, itemCode: "SH02", description: "מבלט", qty: 10 };
  const saved = must(await quotes.saveQuote({ input, id: "" } as never)) as { id: string };
  fails((await quotes.convertQuote(saved.id)) as never, /חומר עזר/);

  must(await api.chargeAuxNow({ ids: [(await openOrder([{ itemCode: "SH02", qty: 1, unitPrice: "500" }], "רק חיוב בע״מ")).line("SH02").id] }));
  assert.equal(must(await api.deliveryFacets()).customers.includes("רק חיוב בע״מ"), false);
});

test("purge with the notes (review 3.11): a charged line goes with its note and a charge goes with its order, so nothing is left looking uncharged", async () => {
  const { plantId } = await plant();
  const order = await openOrder([{ itemCode: "BOX-P", qty: 100, unitPrice: "2" }, { itemCode: "SH02", qty: 1, unitPrice: "500" }]);
  await toStock(order.line("BOX-P").id, 100);
  const note = await issueNote(order.line("BOX-P").id, 100);
  const die = order.line("SH02").id;
  assert.equal(((await raw(`select aux_delivery_id from orders where id = $1`, [die]))[0] as any).aux_delivery_id, note);
  const alone = await openOrder([{ itemCode: "SH02", qty: 2, unitPrice: "500" }]);
  const docNo = must(await api.chargeAuxNow({ ids: [alone.line("SH02").id] })).docs[0]!;
  await raw(`update orders set due_date = '2018-03-01' where order_code = any($1) and plant_id = $2`, [[order.orderCode, alone.orderCode], plantId]);
  await raw(`update work_orders set status = 'done' where order_id = $1`, [order.line("BOX-P").id]);
  const preview = must(await api.previewPurge({ through: 2018, mode: "all" }));
  must(await api.purgeOldOrders({ through: 2018, mode: "all", confirm: preview.delete }));
  const left = (await raw(`select id from orders where id = any($1)`, [[die, alone.line("SH02").id, order.line("BOX-P").id]])) as any[];
  assert.deepEqual(left, [], "no line left to be charged a second time");
  assert.equal((await raw(`select id from deliveries where plant_id = $1 and (id = $2 or doc_no = $3)`, [plantId, note, docNo])).length, 0, "and no document with no lines");
});

test("the order window says what will really happen to the line (second review, 3.11): no price, no note to come, or the first note; a price like 1,250 is neither guessed nor charged", async () => {
  await plant();
  const status = async (code: string) => must(await api.getOpenedOrder(code)).items.find((i) => i.aux)!.status;
  const noPrice = await openOrder([{ itemCode: "BOX-T", qty: 100, unitPrice: "2" }, { itemCode: "SH02", qty: 1 }]);
  assert.match(await status(noPrice.orderCode), /בלי מחיר: לא יחויב/);
  const alone = await openOrder([{ itemCode: "SH02", qty: 1, unitPrice: "500" }]);
  assert.match(await status(alone.orderCode), /לא תצא תעודה/);
  const normal = await openOrder([{ itemCode: "BOX-U", qty: 100, unitPrice: "2" }, { itemCode: "SH02", qty: 1, unitPrice: "500" }]);
  assert.equal(await status(normal.orderCode), "חומר עזר · יחויב עם התעודה הראשונה");

  assert.equal(typedPrice("1,250"), "", "thousands or a decimal point? not guessed");
  assert.equal(auxPrice("1,250"), 0);
  assert.equal(typedPrice("0,125"), "0.125", "this one is clear");
  assert.equal(typedPrice("1250"), "1250");
  assert.equal(typedPrice("1,5"), "1.5");
  must(await saveOrder(normal.orderCode, (i) => (i.aux ? { unitPrice: "1,250" } : {})));
  assert.match(await status(normal.orderCode), /בלי מחיר/, "no charge at a thousandth of the price");
});

test("purge and the die (second review, 3.11): a note that also holds a newer order stays, with the die charged on it; a die from an order that stays isn't taken alone; the preview counts a charge and the result counts what went", async () => {
  const { plantId } = await plant();
  const old = "2018-03-01";
  // X ו־Y על תעודה אחת, X ישנה ו־Y חדשה: התעודה נשארת, וגם המבלט ש־X חויב עליה
  const mixed = await openOrder([{ itemCode: "BOX-X", qty: 100, unitPrice: "2" }, { itemCode: "SH02", qty: 1, unitPrice: "500" }]);
  const newer = await openOrder([{ itemCode: "BOX-Y", qty: 100, unitPrice: "2" }]);
  await toStock(mixed.line("BOX-X").id, 100);
  await toStock(newer.line("BOX-Y").id, 100);
  const shared = must(await api.createDelivery({ lines: [{ orderId: mixed.line("BOX-X").id, qty: 100 }, { orderId: newer.line("BOX-Y").id, qty: 100 }] } as never));
  must(await api.issueDelivery(shared.id));
  await raw(`update orders set due_date = $1 where order_code = $2 and plant_id = $3`, [old, mixed.orderCode, plantId]);
  const die = mixed.line("SH02").id;
  assert.equal(((await raw(`select aux_delivery_id from orders where id = $1`, [die]))[0] as any).aux_delivery_id, shared.id);

  // המבלט בלי תעודה, על הזמנה שנשארת כי שורת הייצור שלה עם תעודה: לא נלקח לבד (מצב history)
  const stays = await openOrder([{ itemCode: "BOX-Z", qty: 100, unitPrice: "2" }]);
  await toStock(stays.line("BOX-Z").id, 100);
  await issueNote(stays.line("BOX-Z").id, 100);
  must(await saveOrder(stays.orderCode, () => ({}), [{ itemCode: "SH02", description: "מבלט", details: "", qty: 1, due: old, unitPrice: "500" }]));
  await raw(`update orders set due_date = $1 where order_code = $2 and plant_id = $3`, [old, stays.orderCode, plantId]);
  const waiting = ((await raw(`select id from orders where order_code = $1 and aux`, [stays.orderCode]))[0] as any).id as string;

  // חיוב בלי תעודה על הזמנה שכולה חומר עזר: נספר בתצוגה
  const alone = await openOrder([{ itemCode: "SH02", qty: 2, unitPrice: "500" }]);
  must(await api.chargeAuxNow({ ids: [alone.line("SH02").id] }));
  await raw(`update orders set due_date = $1 where id = $2`, [old, alone.line("SH02").id]);

  const exists = async (id: string) => (await raw(`select id from orders where id = $1`, [id])).length === 1;
  const history = must(await api.previewPurge({ through: 2018, mode: "history" }));
  must(await api.purgeOldOrders({ through: 2018, mode: "history", confirm: history.delete }));
  assert.equal(await exists(waiting), true, "not alone, from an order that stays");

  const all = must(await api.previewPurge({ through: 2018, mode: "all" }));
  assert.ok(all.deliveries >= 2, `the charge is counted: ${all.deliveries}`);
  const done = must(await api.purgeOldOrders({ through: 2018, mode: "all", confirm: all.delete }));
  assert.equal(done.deleted, all.delete, "the result counts what went");
  assert.equal(done.kept, all.keep, "and what stays");
  assert.equal((await raw(`select id from deliveries where id = $1`, [shared.id])).length, 1, "a note with a newer order stays");
  assert.equal(await exists(die), true, "and the die charged on it");
  assert.equal(((await raw(`select aux_delivery_id from orders where id = $1`, [die]))[0] as any).aux_delivery_id, shared.id);
  assert.equal(await exists(alone.line("SH02").id), false);
});

test("purge counts a die that goes with its note (third review, 3.11): what the preview says is what goes and what stays, by year too", async () => {
  const { plantId } = await plant();
  const old = "2018-03-01";
  // המבלט חויב על תעודה ישנה שנמחקת, ולהזמנה יש גם שורה חדשה שנשארת
  const split = await openOrder([{ itemCode: "BOX-W1", qty: 100, unitPrice: "2" }, { itemCode: "BOX-W2", qty: 100, unitPrice: "2" }, { itemCode: "SH02", qty: 1, unitPrice: "500" }]);
  await toStock(split.line("BOX-W1").id, 100);
  await issueNote(split.line("BOX-W1").id, 100);
  const die = split.line("SH02").id;
  assert.notEqual(((await raw(`select aux_delivery_id from orders where id = $1`, [die]))[0] as any).aux_delivery_id, null);
  await raw(`update orders set due_date = $1 where id in ($2, $3) and plant_id = $4`, [old, split.line("BOX-W1").id, die, plantId]);

  const all = must(await api.previewPurge({ through: 2018, mode: "all" }));
  assert.deepEqual([all.delete, all.keep, all.deliveries], [2, 0, 1]);
  assert.deepEqual(all.byYear, [{ year: 2018, delete: 2, keep: 0 }]);
  const done = must(await api.purgeOldOrders({ through: 2018, mode: "all", confirm: all.delete }));
  assert.deepEqual([done.deleted, done.kept, done.deliveries], [2, 0, 1]);
  assert.equal((await raw(`select id from orders where id = $1`, [die])).length, 0, "it doesn't stay looking uncharged");
  assert.equal((await raw(`select id from orders where id = $1`, [split.line("BOX-W2").id])).length, 1);
});

test("a cancelled work order isn't a job (second review, 3.11): a line whose combination was dissolved follows the card when it's marked and when its code changes; leaving a combination follows the card; a tick with no code and a restore with no code are refused; a bare spelling is swept", async () => {
  const { plantId } = await plant();
  const item = must(await api.createItem({ code: "GLF-4", description: "גלופה" } as never));
  const a = await openOrder([{ itemCode: "GLF-4", qty: 5, unitPrice: "20" }]);
  const b = await openOrder([{ itemCode: "BOX-N", qty: 5, unitPrice: "20" }]);
  const merged = must(await api.mergeOrders({ name: "", parts: [{ orderId: a.line("GLF-4").id, qty: 5, ups: 1 }, { orderId: b.line("BOX-N").id, qty: 5, ups: 1 }] }));
  const parent = ((await raw(`select id from work_orders where plant_id = $1 and comb_code = $2`, [plantId, merged.code]))[0] as any).id as string;
  must(await api.dissolveCombo(parent));
  // הכרטיס מסומן אחרי הפירוק: לשורה יש רק פקע מבוטלת
  assert.equal(must(await api.setItemAux({ id: item.id, aux: true })).lines, 1);
  assert.equal(((await raw(`select aux from orders where id = $1`, [a.line("GLF-4").id]))[0] as any).aux, true);
  must(await api.setItemAux({ id: item.id, aux: false }));

  // שינוי קוד בשורה עם פקע מבוטלת בלבד: האב של האיחוד יושב על השורה הראשונה
  must(await saveOrder(a.orderCode, () => ({ itemCode: "SH02" })));
  assert.equal(((await raw(`select aux from orders where id = $1`, [a.line("GLF-4").id]))[0] as any).aux, true, "the card decides");
  must(await saveOrder(b.orderCode, () => ({ itemCode: "SH02" })));
  assert.equal(((await raw(`select aux from orders where id = $1`, [b.line("BOX-N").id]))[0] as any).aux, true);

  // יוצאת מאיחוד כשהכרטיס כבר מסומן: לא חוזרת לפתיחה כפקע
  const item2 = must(await api.createItem({ code: "GLF-5", description: "גלופה" } as never));
  const c = await openOrder([{ itemCode: "GLF-5", qty: 5, unitPrice: "20" }]);
  const d = await openOrder([{ itemCode: "BOX-O", qty: 5, unitPrice: "20" }]);
  const e = await openOrder([{ itemCode: "BOX-O2", qty: 5, unitPrice: "20" }]);
  must(await api.mergeOrders({ name: "", parts: [c, d, e].map((o) => ({ orderId: o.rows[0].id, qty: 5, ups: 1 })) }));
  must(await api.setItemAux({ id: item2.id, aux: true }));
  must(await api.leaveCombo(c.rows[0].id));
  assert.equal(((await raw(`select aux from orders where id = $1`, [c.rows[0].id]))[0] as any).aux, true);
  assert.equal(must(await api.listOpenOrders()).some((o) => o.id === c.rows[0].id), false);

  // סימון בלי מק״ט: מסרבים, לא פותחים פקע בשקט
  const f = await openOrder([{ itemCode: "BOX-Q", qty: 5, unitPrice: "20" }]);
  fails(await saveOrder(f.orderCode, () => ({}), [{ itemCode: "", description: "מבלט", details: "", qty: 1, due: "2026-12-01", unitPrice: "5", aux: true }]), /צריך מק״ט/);
  // החזרת שורה שבוטלה בלי מק״ט
  const g = await openOrder([{ itemCode: "BOX-R", qty: 5, unitPrice: "20" }, { itemCode: "SH02", qty: 1, unitPrice: "500" }]);
  must(await saveOrder(g.orderCode, (i) => (i.aux ? { action: "cancel", cancelReason: "טעות" } : {})));
  fails(await saveOrder(g.orderCode, (i) => (i.aux ? { action: "restore", itemCode: "" } : {})), /חובה מק״ט/);

  // הכתיב בלי הקידומת שייך לכרטיס עם הקידומת
  const prefixed = must(await api.createItem({ code: "IM#7711", description: "תג" } as never));
  const h = await openOrder([{ itemCode: "BOX-S", qty: 5, unitPrice: "20" }]);
  await raw(`update orders set item_code = '7711' where id = $1`, [h.line("BOX-S").id]);
  await raw(`delete from items where plant_id = $1 and code_key = '7711'`, [plantId]);
  assert.equal(must(await api.setItemAux({ id: prefixed.id, aux: true })).lines, 1);
  assert.equal(((await raw(`select aux, item_code from orders where id = $1`, [h.line("BOX-S").id]))[0] as any).item_code, "IM#7711");
});

test("a line whose only job is a cancelled combination (third review, 3.11): its status says so, cancelling it takes it off the open screen and into the recent list, it comes back from there and is opened; a copy cancelled by the migration isn't offered back", async () => {
  const { plantId } = await plant();
  const a = await openOrder([{ itemCode: "BOX-V", qty: 5, unitPrice: "20" }]);
  const b = await openOrder([{ itemCode: "BOX-W", qty: 5, unitPrice: "20" }]);
  const lineA = a.line("BOX-V").id;
  const merged = must(await api.mergeOrders({ name: "", parts: [{ orderId: lineA, qty: 5, ups: 1 }, { orderId: b.line("BOX-W").id, qty: 5, ups: 1 }] }));
  const parent = ((await raw(`select id from work_orders where plant_id = $1 and comb_code = $2`, [plantId, merged.code]))[0] as any).id as string;
  must(await api.dissolveCombo(parent));
  assert.equal(must(await api.getOpenedOrder(a.orderCode)).items[0]!.status, "עוד לא נפתחה פקע", "not the word cancelled");
  assert.equal(must(await api.listOpenOrders()).some((o) => o.id === lineA), true);
  must(await api.deleteOpenOrders({ ids: [lineA], reason: "הלקוח ביטל" }));
  assert.equal(must(await api.listOpenOrders()).some((o) => o.id === lineA), false, "a cancelled line isn't waiting to be opened");
  assert.equal(must(await api.listCancelledOpen()).some((o) => o.id === lineA), true, "it's in the recent list");
  must(await api.restoreOpenOrders({ ids: [lineA] } as never));
  assert.equal(must(await api.listOpenOrders()).some((o) => o.id === lineA), true, "and comes back");
  const opened = must(await api.advanceOrder({ orderId: lineA, qty: 5, gross: 5 }));
  assert.notEqual(opened.id, parent, "a job of its own, not the cancelled combination");
  assert.equal(must(await api.getOpenedOrder(a.orderCode)).items[0]!.status, "במסך השחרור");

  // עותק שבוטל: רשומה מהישנה, לא חוזר מהרשימה
  const copy = await openOrder([{ itemCode: "BOX-CP", qty: 5, unitPrice: "20" }]);
  const { id: woId } = must(await api.advanceOrder({ orderId: copy.line("BOX-CP").id, qty: 5, gross: 5 }));
  await raw(`update work_orders set status = 'cancelled', legacy_no = '193999' where id = $1`, [woId]);
  await raw(`update orders set cancelled_at = now(), cancel_reason = 'עותק' where id = $1`, [copy.line("BOX-CP").id]);
  assert.equal(must(await api.listCancelledOpen()).some((o) => o.id === copy.line("BOX-CP").id), false);
});

test("what the screens say when a line of a combination went to aux (third review, 3.11): dissolving counts only what's back on the open screen; a slot plan says the line went to aux", async () => {
  const { plantId } = await plant();
  const parentOf = async (code: string) => ((await raw(`select id from work_orders where plant_id = $1 and comb_code = $2`, [plantId, code]))[0] as any).id as string;
  const auxOf = async (id: string) => ((await raw(`select aux from orders where id = $1`, [id]))[0] as any).aux as boolean;

  const die = must(await api.createItem({ code: "GLF-7", description: "גלופה" } as never));
  const a = await openOrder([{ itemCode: "GLF-7", qty: 5, unitPrice: "20" }]);
  const b = await openOrder([{ itemCode: "BOX-AA", qty: 5, unitPrice: "20" }]);
  const merged = must(await api.mergeOrders({ name: "", parts: [a, b].map((o) => ({ orderId: o.rows[0].id, qty: 5, ups: 1 })) }));
  must(await api.setItemAux({ id: die.id, aux: true }));
  assert.equal(must(await api.dissolveCombo(await parentOf(merged.code))).freed, 1, "one line came back, the other is aux");
  assert.equal(await auxOf(a.rows[0].id), true);

  const die2 = must(await api.createItem({ code: "GLF-8", description: "גלופה" } as never));
  const c = await openOrder([{ itemCode: "GLF-8", qty: 5, unitPrice: "20" }]);
  const d = await openOrder([{ itemCode: "BOX-AB", qty: 5, unitPrice: "20" }]);
  const e = await openOrder([{ itemCode: "BOX-AC", qty: 5, unitPrice: "20" }]);
  const merged2 = must(await api.mergeOrders({ name: "", parts: [c, d, e].map((o) => ({ orderId: o.rows[0].id, qty: 5, ups: 1 })) }));
  must(await api.setItemAux({ id: die2.id, aux: true }));
  const job = (o: typeof c) => o.rows[0].job_no as string;
  const plan = must(await api.applySlotPlan({ woId: await parentOf(merged2.code), slots: 4, groups: [[job(c)], [job(d), job(e)]] }));
  assert.ok(plan.combos.includes(`פקע ${job(c)} עברה לחומר עזר לפי כרטיס הפריט`), plan.combos.join(" · "));
  assert.equal(await auxOf(c.rows[0].id), true);
});

test("an archived line (third review, 3.11): it isn't one still to be supplied, and an archived die that wasn't charged says it won't be", async () => {
  await plant();
  const o = await openOrder([{ itemCode: "BOX-AD", qty: 5, unitPrice: "20" }, { itemCode: "SH02", qty: 1, unitPrice: "500" }]);
  const die = async () => must(await api.getOpenedOrder(o.orderCode)).items.find((i) => i.aux)!.status;
  assert.match(await die(), /יחויב עם התעודה הראשונה/);
  await raw(`update orders set archived_at = now() where id = $1`, [o.line("BOX-AD").id]);
  assert.match(await die(), /לא תצא תעודה/, "no note will come for an archived line");
  await raw(`update orders set archived_at = now() where id = $1`, [o.line("SH02").id]);
  assert.match(await die(), /בארכיון: לא יחויב/);
});

test("the Hashavshevet guard and the die (merge with the guard, 3.11): a note with a die and a charge pass it when it stops; the check after import reads the die as sent, and a die that didn't arrive is a difference", async () => {
  const { plantId } = await plant();
  const { handleHashSync } = await import("@/lib/mes/hash-sync.server");
  const { token } = must(await api.createHashToken());
  const call = async (action: string, body: unknown) => {
    const res = await handleHashSync(new Request(`http://t/api/hash-sync/${action}`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) }), action);
    return (await res.json()) as Record<string, any>;
  };
  await raw(`insert into customers (id, plant_id, name, customer_no) values ($1, $2, $3, '10434') on conflict (plant_id, name) do update set customer_no = '10434'`, [crypto.randomUUID(), plantId, CUSTOMER]);
  must(await api.setHashSyncMode({ mode: "live" }));
  must(await api.setHashGuardMode({ mode: "block" }));

  const order = await openOrder([{ itemCode: "BOX-AE", qty: 100, unitPrice: "2" }, { itemCode: "SH02", qty: 1, unitPrice: "500" }]);
  await toStock(order.line("BOX-AE").id, 100);
  const note = await issueNote(order.line("BOX-AE").id, 100);
  const alone = await openOrder([{ itemCode: "SH02", qty: 2, unitPrice: "300" }]);
  const chargeNo = must(await api.chargeAuxNow({ ids: [alone.line("SH02").id] })).docs[0]!;
  const charge = ((await raw(`select id from deliveries where plant_id = $1 and doc_no = $2`, [plantId, chargeNo]))[0] as any).id as string;

  const files = await call("files", { usedKeys: [], items: ["BOX-AE", "SH02"], itemSort: 300 });
  assert.deepEqual(files.guard, [], "nothing to say about either");
  assert.deepEqual(files.notes.map((n: any) => n.id).sort(), [note, charge].sort(), "neither is held");

  await call("report", {
    batch: files.batch,
    results: [
      { id: note, stockId: 98950, documentId: 10, doc: { count: 1, status: 1, documentId: 10, lines: [{ item: "BOX-AE", qty: 100, price: 2 }, { item: "SH02", qty: 1, price: 500 }] } },
      { id: charge, stockId: 98951, documentId: 10, doc: { count: 1, status: 1, documentId: 10, lines: [] } },
    ],
  });
  const check = async (id: string) => ((await raw(`select hash_check from deliveries where id = $1`, [id]))[0] as any).hash_check as string;
  assert.equal(await check(note), "ok", "the die was sent, so it isn't an item that wasn't");
  assert.match(await check(charge), /חסר בחשבשבת: SH02/);
});

test("a document on its way to Hashavshevet (fourth review, 3.11): a note with a die and a charge can't be cancelled until the import reports, so the die isn't freed for the next note while the file still holds it; after the report they can", async () => {
  const { plantId } = await plant();
  const { handleHashSync } = await import("@/lib/mes/hash-sync.server");
  const { token } = must(await api.createHashToken());
  const call = async (action: string, body: unknown) => {
    const res = await handleHashSync(new Request(`http://t/api/hash-sync/${action}`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) }), action);
    return (await res.json()) as Record<string, any>;
  };
  await raw(`insert into customers (id, plant_id, name, customer_no) values ($1, $2, $3, '10434') on conflict (plant_id, name) do update set customer_no = '10434'`, [crypto.randomUUID(), plantId, CUSTOMER]);
  must(await api.setHashSyncMode({ mode: "live" }));

  const order = await openOrder([{ itemCode: "BOX-AF", qty: 100, unitPrice: "2" }, { itemCode: "SH02", qty: 1, unitPrice: "500" }]);
  await toStock(order.line("BOX-AF").id, 100);
  const note = await issueNote(order.line("BOX-AF").id, 60);
  const alone = await openOrder([{ itemCode: "SH02", qty: 2, unitPrice: "300" }]);
  const chargeNo = must(await api.chargeAuxNow({ ids: [alone.line("SH02").id] })).docs[0]!;
  const charge = ((await raw(`select id from deliveries where plant_id = $1 and doc_no = $2`, [plantId, chargeNo]))[0] as any).id as string;

  // עוד לפני הקובץ: אפשר לבטל
  assert.deepEqual(must(await api.previewCancel({ ids: [note] })).blocked, []);
  const files = await call("files", { usedKeys: [], items: ["BOX-AF", "SH02"], itemSort: 300 });
  assert.deepEqual(files.notes.map((n: any) => n.id).sort(), [note, charge].sort());

  // הקובץ בדרך: אי אפשר להוציא אותו ממנו, ולכן לא מבטלים. גם חיוב
  for (const id of [note, charge]) {
    const { blocked, docs } = must(await api.previewCancel({ ids: [id] }));
    assert.equal(docs.length, 0);
    assert.match(blocked[0]!.reason, /כבר בדרך לחשבשבת/);
    fails(await api.cancelDeliveries({ ids: [id], reason: "טעות" } as never), /כבר בדרך לחשבשבת/);
  }
  assert.match(must(await api.previewCancel({ ids: [charge] })).blocked[0]!.reason, /הקובץ של החיוב/);
  const dieOf = async (id: string) => ((await raw(`select aux_delivery_id from orders where id = $1`, [id]))[0] as any).aux_delivery_id;
  assert.equal(await dieOf(order.line("SH02").id), note, "the die stays on the note whose file holds it");

  // התעודה הבאה לא תופסת אותו
  const next = await issueNote(order.line("BOX-AF").id, 40);
  assert.equal((await moves(plantId, next)).some((l) => l.itemCode === "SH02"), false);

  // דיווח: נקלט — מותר לבטל, עם מסמך ביטול בחשבשבת. נכשל — לא נקלט כלום, ומותר
  await call("report", { batch: files.batch, results: [{ id: note, stockId: 98960, documentId: 10 }, { id: charge, error: "לא נקלט" }] });
  for (const id of [note, charge]) assert.deepEqual(must(await api.previewCancel({ ids: [id] })).blocked, []);
  assert.equal(must(await api.previewCancel({ ids: [note] })).docs[0]!.hasHash, true, "the window says to issue a cancel document there");
  must(await api.cancelDeliveries({ ids: [charge], reason: "נכשל" } as never));
  assert.equal(await dieOf(alone.line("SH02").id), null);
});

test("what Hashavshevet took doesn't go back to waiting (fourth review, 3.11): from a batch only the failed note returns, the imported one and its die stay, and a copy reconciled with Hashavshevet stays", async () => {
  const { plantId } = await plant();
  const { handleHashSync } = await import("@/lib/mes/hash-sync.server");
  const { pendingHashNotes: pending } = await import("@/lib/mes/hash-sync.server");
  const { token } = must(await api.createHashToken());
  const call = async (action: string, body: unknown) => {
    const res = await handleHashSync(new Request(`http://t/api/hash-sync/${action}`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) }), action);
    return (await res.json()) as Record<string, any>;
  };
  await raw(`insert into customers (id, plant_id, name, customer_no) values ($1, $2, $3, '10434') on conflict (plant_id, name) do update set customer_no = '10434'`, [crypto.randomUUID(), plantId, CUSTOMER]);
  must(await api.setHashSyncMode({ mode: "live" }));
  const a = await openOrder([{ itemCode: "BOX-AG", qty: 100, unitPrice: "2" }, { itemCode: "SH02", qty: 1, unitPrice: "500" }]);
  const b = await openOrder([{ itemCode: "BOX-AH", qty: 100, unitPrice: "2" }]);
  await toStock(a.line("BOX-AG").id, 100);
  await toStock(b.line("BOX-AH").id, 100);
  const imported = await issueNote(a.line("BOX-AG").id, 100);
  const failed = await issueNote(b.line("BOX-AH").id, 100);
  const files = await call("files", { usedKeys: [], items: ["BOX-AG", "BOX-AH", "SH02"], itemSort: 300 });
  await call("report", { batch: files.batch, results: [{ id: imported, stockId: 98970, documentId: 10 }, { id: failed, error: "פריט לא קיים" }] });

  assert.equal(must(await api.markHashSent({ ids: [imported, failed], sent: false })), 1, "only the failed one");
  const waiting = (await pending(await getSql(), plantId)).map((n) => n.id);
  assert.deepEqual(waiting, [failed]);
  const row = (await raw(`select hash_status, hash_doc_id, hash_sent_at from deliveries where id = $1`, [imported]))[0] as any;
  assert.deepEqual([row.hash_status, Number(row.hash_doc_id), row.hash_sent_at !== null], ["imported", 98970, true]);

  // עותק H של פקע שהותאמה מול חשבשבת: נראה בקבוצה "סומנו ביד", ולעולם לא נשלח
  await raw(`insert into deliveries (id, plant_id, doc_no, customer, status, hash_sent_at, hash_sent_by, hash_status) values ('h-copy-1', $1, 'H245353', $2, 'shipped', now(), 'התאמה', 'imported')`, [plantId, CUSTOMER]);
  assert.equal(must(await api.markHashSent({ ids: ["h-copy-1"], sent: false })), 0);
  assert.equal((await pending(await getSql(), plantId)).some((n) => n.id === "h-copy-1"), false);
});

test("side B isn't a line to supply (fourth review, 3.11): side A fully supplied means no note will come for the die, side A partly supplied means one will; side B of a dissolved combination isn't offered back and isn't said to be", async () => {
  const { plantId } = await plant();
  const die = { itemCode: "SH02", description: "מבלט", details: "", qty: 1, due: "2026-12-01", unitPrice: "1250" };
  const open = async (code: string, qty: number) => {
    const order = await openOrder([{ itemCode: code, qty, unitPrice: "2" }]);
    const id = order.line(code).id;
    must(await api.advanceOrder({ orderId: id, qty, gross: qty, jobType: "דו צדדי" }));
    const sideB = (await raw(`select count(*)::int as n from orders where order_code = $1 and item_code like '%B צד'`, [order.orderCode]))[0] as any;
    assert.equal(sideB.n, 1, "the job made a side B row on the order");
    return { order, id };
  };
  const supplied = async (orderId: string, qty: number) => {
    const doc = crypto.randomUUID();
    await raw(`insert into deliveries (id, plant_id, doc_no, customer, status) values ($1, $2, $3, $4, 'issued')`, [doc, plantId, `26/M9${String(++seq).padStart(4, "0")}`, CUSTOMER]);
    const lineId = crypto.randomUUID();
    await raw(`insert into delivery_lines (id, delivery_id, order_id, item_code, description, qty) values ($1, $2, $3, 'x', 'x', $4)`, [lineId, doc, orderId, qty]);
    await raw(`insert into delivery_stock_moves (id, plant_id, delivery_id, line_id, order_id, job_no, item_code, qty, kind) values ($1, $2, $3, $4, $5, 'x', 'x', $6, 'issue')`, [crypto.randomUUID(), plantId, doc, lineId, orderId, qty]);
  };
  const full = await open("BOX-AI", 100);
  await supplied(full.id, 100);
  must(await saveOrder(full.order.orderCode, () => ({}), [die]));
  const part = await open("BOX-AJ", 100);
  await supplied(part.id, 40);
  must(await saveOrder(part.order.orderCode, () => ({}), [die]));
  const waiting = must(await api.listAuxWaiting());
  assert.equal(waiting.find((w) => w.orderCode === full.order.orderCode)?.openLines, 0, "side B won't get a note");
  assert.equal(waiting.find((w) => w.orderCode === part.order.orderCode)?.openLines, 1, "side A still will");
  const dieStatus = async (code: string) => must(await api.getOpenedOrder(code)).items.find((i) => i.aux)!.status;
  assert.match(await dieStatus(full.order.orderCode), /לא תצא תעודה/);
  assert.match(await dieStatus(part.order.orderCode), /יחויב עם התעודה הראשונה/);

  // איחוד דו צדדי שפורק: השורה של צד ב׳ נשארת בהזמנה
  const x = await openOrder([{ itemCode: "BOX-AK", qty: 5, unitPrice: "20" }]);
  const y = await openOrder([{ itemCode: "BOX-AL", qty: 5, unitPrice: "20" }]);
  const merged = must(await api.mergeOrders({ name: "", twoSided: true, parts: [x, y].map((o) => ({ orderId: o.rows[0].id, qty: 5, ups: 1 })) }));
  must(await api.dissolveCombo(merged.id));
  const side = (await raw(`select o.id, o.order_code from orders o where o.plant_id = $1 and o.item_code = $2`, [plantId, `${merged.code} - B צד`]))[0] as any;
  const sideStatus = async () => must(await api.getOpenedOrder(side.order_code)).items.find((i) => i.orderId === side.id)!.status;
  assert.equal(await sideStatus(), "צד ב׳ בלי פקע פעילה", "it can't be opened, so it isn't told it wasn't yet");
  await raw(`delete from work_orders where order_id = $1`, [side.id]);
  assert.equal(await sideStatus(), "צד ב׳ בלי פקע פעילה", "fifth review: with no work order at all, the same");
  assert.equal(must(await api.listOpenOrders()).some((o) => o.id === side.id), false);
  await raw(`update orders set cancelled_at = now(), cancel_reason = 'פורק' where id = $1`, [side.id]);
  assert.equal(must(await api.listCancelledOpen()).some((o) => o.id === side.id), false, "nowhere to bring it back to");
  const back = must(await saveOrder(side.order_code, (i) => (i.orderId === side.id ? { action: "restore", qty: i.qty, unitPrice: "1" } : {})));
  assert.deepEqual(back.restored, [], "not said to be back on the open screen");
  assert.equal(((await raw(`select cancelled_at from orders where id = $1`, [side.id]))[0] as any).cancelled_at, null);
});

test("what dissolving and the release screen say (fourth review, 3.11): a line cancelled in the order or moved to aux isn't said to be back on the open screen, on the screen or in the history; a slot plan says a cancelled part left", async () => {
  const { plantId } = await plant();
  const parentOf = async (code: string) => ((await raw(`select id from work_orders where plant_id = $1 and comb_code = $2`, [plantId, code]))[0] as any).id as string;
  const history = async (woId: string) => ((await raw(`select summary from movements where work_order_id = $1 and kind = 'combo' order by created_at desc limit 1`, [woId]))[0] as any).summary as string;
  const line = async (code: string, qty = 5) => (await openOrder([{ itemCode: code, qty, unitPrice: "20" }])).rows[0];

  // פירוק: אחת בוטלה בהזמנה, אחת עוברת לחומר עזר, אחת באמת חוזרת
  const dieA = must(await api.createItem({ code: "GLF-9", description: "גלופה" } as never));
  const toAuxA = await line("GLF-9");
  const goneA = await line("BOX-AM");
  const backA = await line("BOX-AN");
  const mergedA = must(await api.mergeOrders({ name: "", parts: [toAuxA, goneA, backA].map((r) => ({ orderId: r.id, qty: 5, ups: 1 })) }));
  must(await api.setItemAux({ id: dieA.id, aux: true }));
  await raw(`update orders set cancelled_at = now(), cancel_reason = 'הלקוח ביטל' where id = $1`, [goneA.id]);
  const parentA = await parentOf(mergedA.code);
  assert.equal(must(await api.dissolveCombo(parentA)).freed, 1);
  assert.equal(await history(parentA), `האיחוד ${mergedA.code} פורק. 1 שורות חזרו לפתיחה`);

  // מסך השחרור: אותו דבר, באיחוד ובפקע רגילה
  const dieB = must(await api.createItem({ code: "GLF-10", description: "גלופה" } as never));
  const toAuxB = await line("GLF-10");
  const goneB = await line("BOX-AO");
  const backB = await line("BOX-AP");
  const mergedB = must(await api.mergeOrders({ name: "", parts: [toAuxB, goneB, backB].map((r) => ({ orderId: r.id, qty: 5, ups: 1 })) }));
  must(await api.setItemAux({ id: dieB.id, aux: true }));
  await raw(`update orders set cancelled_at = now(), cancel_reason = 'הלקוח ביטל' where id = $1`, [goneB.id]);
  const parentB = await parentOf(mergedB.code);
  const reopened = must(await api.removeDraft({ woId: parentB, mode: "reopen" }));
  assert.deepEqual([reopened.rows, reopened.toAux], [[backB.job_no], [toAuxB.job_no]]);
  assert.equal(await history(parentB), `האיחוד ${mergedB.code} הוחזר למסך הפתיחה: ${backB.job_no} חזרו כשורות נפרדות`);

  // אף שורה לא חוזרת: ההיסטוריה לא אומרת שחזרו (fifth review, 3.11)
  const goneC = await line("BOX-BB");
  const goneD = await line("BOX-BC");
  const mergedD = must(await api.mergeOrders({ name: "", parts: [goneC, goneD].map((r) => ({ orderId: r.id, qty: 5, ups: 1 })) }));
  await raw(`update orders set cancelled_at = now(), cancel_reason = 'הלקוח ביטל' where id = any($1)`, [[goneC.id, goneD.id]]);
  const parentD = await parentOf(mergedD.code);
  assert.deepEqual(must(await api.removeDraft({ woId: parentD, mode: "reopen" })).rows, []);
  assert.equal(await history(parentD), `האיחוד ${mergedD.code} ירד. אף שורה לא חזרה למסך הפתיחה`);

  const dieC = must(await api.createItem({ code: "GLF-11", description: "גלופה" } as never));
  const single = await line("GLF-11");
  const woC = must(await api.advanceOrder({ orderId: single.id, qty: 5, gross: 5 })).id;
  must(await api.setItemAux({ id: dieC.id, aux: true }));
  const alone = must(await api.removeDraft({ woId: woC, mode: "reopen" }));
  assert.deepEqual([alone.rows, alone.toAux.length], [[], 1]);
  const cancelledLine = await line("BOX-AQ");
  const woD = must(await api.advanceOrder({ orderId: cancelledLine.id, qty: 5, gross: 5 })).id;
  await raw(`update orders set cancelled_at = now(), cancel_reason = 'הלקוח ביטל' where id = $1`, [cancelledLine.id]);
  assert.deepEqual(must(await api.removeDraft({ woId: woD, mode: "reopen" })).rows, [], "a cancelled line doesn't reach the open screen");
  const { reopenedText } = await import("@/lib/mes/api/remove-draft");
  assert.equal(reopenedText({ mode: "reopen", code: "x", rows: ["1"], toAux: ["2"] }), "1 חזרו למסך הפתיחה כמו בישנה · 2 עברו לחומר עזר");
  assert.equal(reopenedText({ mode: "reopen", code: "x", rows: [], toAux: [] }), "הטיוטה ירדה");

  // שיבוץ: חלק שבוטל, לבד על הפריסה שלו
  const c = await line("BOX-AR");
  const d = await line("BOX-AS");
  const e = await line("BOX-AT");
  const mergedC = must(await api.mergeOrders({ name: "", parts: [c, d, e].map((r) => ({ orderId: r.id, qty: 5, ups: 1 })) }));
  await raw(`update orders set cancelled_at = now(), cancel_reason = 'הלקוח ביטל' where id = $1`, [c.id]);
  const plan = must(await api.applySlotPlan({ woId: await parentOf(mergedC.code), slots: 4, groups: [[c.job_no], [d.job_no, e.job_no]] }));
  assert.ok(plan.combos.includes(`פקע ${c.job_no} בוטלה בהזמנה: יצאה מהאיחוד ולא חוזרת למסך הפתיחה`), plan.combos.join(" · "));
});

test("purge in every mode (fourth review, 3.11): free and archive don't take a die alone from an order that stays, and archive takes it once the order's lines are archived; the year table counts a die that goes with its note under a later date", async () => {
  const { plantId } = await plant();
  const old = "2018-03-01";
  const exists = async (id: string) => (await raw(`select id from orders where id = $1`, [id])).length === 1;
  const archivedAt = async (id: string) => ((await raw(`select archived_at from orders where id = $1`, [id]))[0] as any).archived_at;

  // הזמנה שנשארת: תאריך שורת הייצור נדחה, והמבלט נשאר ישן
  const stays = await openOrder([{ itemCode: "BOX-AU", qty: 5, unitPrice: "2" }, { itemCode: "SH02", qty: 1, unitPrice: "500" }]);
  const die = stays.line("SH02").id;
  await raw(`update orders set due_date = $1 where id = $2`, [old, die]);
  const free = must(await api.previewPurge({ through: 2018, mode: "free" }));
  assert.equal(free.delete, 0, "free: alone, it stays");
  must(await api.purgeOldOrders({ through: 2018, mode: "free", confirm: free.delete }));
  assert.equal(await exists(die), true);
  const archive = must(await api.previewPurge({ through: 2018, mode: "archive" }));
  assert.equal(archive.delete, 0, "archive: alone, it stays");
  must(await api.purgeOldOrders({ through: 2018, mode: "archive", confirm: archive.delete }));
  assert.equal(await archivedAt(die), null);
  assert.equal(must(await api.listAuxWaiting()).some((w) => w.id === die), true, "still waiting to be charged");

  // כל ההזמנה ישנה: הולכים יחד. שורת הייצור כבר בארכיון: גם המבלט מצטרף
  await raw(`update orders set due_date = $1, archived_at = now() where id = $2`, [old, stays.line("BOX-AU").id]);
  const joined = must(await api.previewPurge({ through: 2018, mode: "archive" }));
  assert.equal(joined.delete, 1);
  must(await api.purgeOldOrders({ through: 2018, mode: "archive", confirm: joined.delete }));
  assert.notEqual(await archivedAt(die), null);
  const together = await openOrder([{ itemCode: "BOX-AV", qty: 5, unitPrice: "2" }, { itemCode: "SH02", qty: 1, unitPrice: "500" }]);
  await raw(`update orders set due_date = $1 where order_code = $2 and plant_id = $3`, [old, together.orderCode, plantId]);
  const both = must(await api.previewPurge({ through: 2018, mode: "free" }));
  assert.ok(both.delete >= 2, `the whole order goes: ${both.delete}`);
  must(await api.purgeOldOrders({ through: 2018, mode: "free", confirm: both.delete }));
  assert.equal(await exists(together.line("SH02").id), false);
  assert.equal(await exists(together.line("BOX-AV").id), false);

  // מבלט על תעודה שנמחקת, עם תאריך מאוחר יותר: בטבלה כמו בסיכום
  const uid2 = `ax-y-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים', $2, true)`, [uid2, `${uid2}@t.test`]);
  asUser(uid2);
  const fresh = must(await api.bootstrap({ plantName: "מפעל טבלת שנים" }));
  must(await api.createItem({ code: "SH02", description: "מבלט", aux: true } as never));
  const later = await openOrder([{ itemCode: "BOX-AW", qty: 100, unitPrice: "2" }, { itemCode: "SH02", qty: 1, unitPrice: "500" }]);
  await toStock(later.line("BOX-AW").id, 100);
  await issueNote(later.line("BOX-AW").id, 100);
  await raw(`update orders set due_date = $1 where id = $2`, [old, later.line("BOX-AW").id]);
  await raw(`update orders set due_date = '2019-01-15' where id = $1`, [later.line("SH02").id]);
  await raw(`update orders set due_date = '2030-01-01' where plant_id = $1 and id not in ($2, $3)`, [fresh.plantId, later.line("BOX-AW").id, later.line("SH02").id]);
  const all = must(await api.previewPurge({ through: 2018, mode: "all" }));
  assert.equal(all.delete, 2);
  assert.deepEqual(all.byYear, [{ year: 2018, delete: 1, keep: 0 }, { year: 2019, delete: 1, keep: 0 }]);
  assert.equal(all.byYear.reduce((sum, y) => sum + y.delete, 0), all.delete, "the table adds up to the sentence under it");
});

test("a cancelled work order isn't a job, in two more places (fourth review, 3.11): deleting a job resets a line that also has a dissolved combination, and the home count sees it, as the open screen does", async () => {
  const { plantId } = await plant();
  const toOpen = async () => must(await api.roleHome()).find((s) => s.role === "production")!.stats.find((s) => s.label === "ממתינות לפתיחה")!.value;
  const onScreen = async () => must(await api.listOpenOrders()).length;
  const a = await openOrder([{ itemCode: "BOX-AX", qty: 5, unitPrice: "20" }]);
  const b = await openOrder([{ itemCode: "BOX-AY", qty: 5, unitPrice: "20" }]);
  const lineA = a.line("BOX-AX").id;
  const merged = must(await api.mergeOrders({ name: "", parts: [lineA, b.line("BOX-AY").id].map((orderId) => ({ orderId, qty: 5, ups: 1 })) }));
  const parent = ((await raw(`select id from work_orders where plant_id = $1 and comb_code = $2`, [plantId, merged.code]))[0] as any).id as string;
  must(await api.dissolveCombo(parent));
  assert.equal(await toOpen(), await onScreen(), "the first line of a dissolved combination counts");
  const before = await toOpen();

  const { id: woId } = must(await api.advanceOrder({ orderId: lineA, qty: 5, gross: 6 }));
  await raw(`update orders set per_sheet = 12 where id = $1`, [lineA]);
  assert.equal(await toOpen(), before - 1);
  must(await api.deleteWo(woId));
  const row = (await raw(`select qty_for_wo, gross_qty, per_sheet from orders where id = $1`, [lineA]))[0] as any;
  assert.deepEqual([Number(row.qty_for_wo), Number(row.gross_qty), Number(row.per_sheet)], [5, 5, 1], "as it came in, as from the release screen");
  assert.equal(await toOpen(), before);

  // הספירה לא כוללת צד ב׳ שנשאר מאיחוד דו צדדי שפורק
  const x = await openOrder([{ itemCode: "BOX-AZ", qty: 5, unitPrice: "20" }]);
  const y = await openOrder([{ itemCode: "BOX-BA", qty: 5, unitPrice: "20" }]);
  const two = must(await api.mergeOrders({ name: "", twoSided: true, parts: [x, y].map((o) => ({ orderId: o.rows[0].id, qty: 5, ups: 1 })) }));
  must(await api.dissolveCombo(two.id));
  assert.equal(await toOpen(), await onScreen());
});

test("the order save waits for a note's charge without stopping whoever opens a job on these lines (fourth review, 3.11): no key update, since PGlite has one connection this reads the statement", () => {
  const source = readFileSync("src/lib/mes/api/order-book.ts", "utf8");
  const at = source.indexOf("select id, aux_delivery_id from orders where plant_id");
  assert.ok(at > 0);
  const statement = source.slice(at, source.indexOf("`;", at));
  assert.match(statement, /for no key update\s*$/);
});

test("a charge stays cancellable after 300 sent documents, and the cancel window says it's a charge (second review, 3.11)", async () => {
  const { plantId } = await plant();
  const order = await openOrder([{ itemCode: "SH02", qty: 1, unitPrice: "500" }]);
  const docNo = must(await api.chargeAuxNow({ ids: [order.line("SH02").id] })).docs[0]!;
  const doc = ((await raw(`select id from deliveries where plant_id = $1 and doc_no = $2`, [plantId, docNo]))[0] as any).id as string;
  assert.equal(must(await api.previewCancel({ ids: [doc] })).docs[0]!.kind, "charge");
  await raw(`update deliveries set hash_sent_at = now() - interval '2 years', hash_batch = 'ישן' where id = $1`, [doc]);
  await raw(`insert into deliveries (id, plant_id, doc_no, customer, status, hash_sent_at, hash_batch) select 'bulk-' || g, $1, '26/M9' || lpad(g::text, 4, '0'), 'לקוח', 'issued', now(), 'חדש' from generate_series(1, 305) g`, [plantId]);
  assert.equal(must(await api.listHashExport()).sent.some((r) => r.id === doc), true);

  // תעודה שהקובץ שלה בדרך ואף דיווח לא מגיע: אי אפשר לבטל אותה, ולכן היא חייבת להישאר ברשימה, כדי שאפשר יהיה להחזיר אותה (fifth review, 3.11)
  await raw(`insert into deliveries (id, plant_id, doc_no, customer, status, hash_sent_at, hash_batch, hash_status) values ('stuck-note', $1, '26/M80001', 'לקוח', 'issued', now() - interval '2 years', 'auto-ישן', 'sent')`, [plantId]);
  assert.match(must(await api.previewCancel({ ids: ["stuck-note"] })).blocked[0]!.reason, /כבר בדרך לחשבשבת/);
  assert.equal(must(await api.listHashExport()).sent.some((r) => r.id === "stuck-note"), true, "past the newest 300, and it can still go back");
  assert.equal(must(await api.markHashSent({ ids: ["stuck-note"], sent: false })), 1);
  assert.deepEqual(must(await api.previewCancel({ ids: ["stuck-note"] })).blocked, [], "and then it can be cancelled");
});

test("the trial wipe preview counts a charge it would delete (second review, 3.11)", async () => {
  await plant();
  const before = must(await previewTrialWipe()).find((r: any) => r.label === "תעודות משלוח") as any;
  const order = await openOrder([{ itemCode: "SH02", qty: 1, unitPrice: "500" }]);
  must(await api.chargeAuxNow({ ids: [order.line("SH02").id] }));
  const after = must(await previewTrialWipe()).find((r: any) => r.label === "תעודות משלוח") as any;
  assert.equal(after.count, before.count + 1);
});

test("the migration: SH02 is auxiliary from the first day; a line with no job leaves the open screen, a line in production stays, an old-system row with no internal order stays", async () => {
  const uid = `ax-m-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים', $2, true)`, [uid, `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל הגירה" }));
  // כמו לפני ההגירה: בלי כרטיס מסומן, השורה במסך הפתיחה
  const waiting = await openOrder([{ itemCode: "sh02", description: "מבלט", qty: 1, unitPrice: "500" }]);
  const dashed = await openOrder([{ itemCode: "SH-02", description: "מבלט", qty: 1, unitPrice: "500" }]);
  const started = await openOrder([{ itemCode: "SH02", description: "מבלט", qty: 1, unitPrice: "500" }]);
  must(await api.advanceOrder({ orderId: started.rows[0].id, qty: 1, gross: 1 }));
  await raw(`insert into orders (id, plant_id, job_no, order_no, customer, item_code, description, qty_ordered, qty_for_wo, gross_qty, due_date, created_by, spec) values ('lgo-${p.plantId}-99001', $1, '99001', 'x', $2, 'SH02', 'מבלט', 1, 1, 1, '2026-12-01', $3, '{}')`, [p.plantId, CUSTOMER, uid]);
  await raw(`update items set aux = false where plant_id = $1`, [p.plantId]);
  await raw(`update orders set aux = false where plant_id = $1`, [p.plantId]);
  await raw(`delete from items where plant_id = $1 and code_key = 'sh02'`, [p.plantId]);

  const script = readFileSync("migrations/0149_aux_items.sql", "utf8").replace(/^--.*$/gm, "");
  for (const statement of script.split(";").map((s) => s.trim()).filter(Boolean)) await raw(statement);

  const card = (await raw(`select aux, description from items where plant_id = $1 and upper(item_code) = 'SH02'`, [p.plantId])) as any[];
  assert.deepEqual(card.map((c) => c.aux), [true], "a card, once, marked");
  const flag = async (id: string) => ((await raw(`select aux from orders where id = $1`, [id]))[0] as any).aux;
  assert.equal(await flag(waiting.rows[0].id), true);
  assert.equal(await flag(dashed.rows[0].id), true, "any spelling");
  assert.equal(((await raw(`select item_code from orders where id = $1`, [dashed.rows[0].id]))[0] as any).item_code, "SH02", "the card's spelling");
  assert.equal(await flag(started.rows[0].id), false, "in production");
  assert.equal(await flag(`lgo-${p.plantId}-99001`), false, "an old-system row isn't ours to charge");

  // מפעל ניסיון: לא נוגעים
  const uidTrial = `ax-t-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'ניסיון', $2, true)`, [uidTrial, `${uidTrial}@t.test`]);
  asUser(uidTrial);
  const trial = must(await api.bootstrap({ plantName: "מפעל ניסיון" }));
  const line = await openOrder([{ itemCode: "SH02", description: "מבלט", qty: 1, unitPrice: "500" }]);
  await raw(`update items set aux = false where plant_id = $1`, [trial.plantId]);
  await raw(`update orders set aux = false where plant_id = $1`, [trial.plantId]);
  await raw(`insert into trial_plants (plant_id, user_id, contact_name, email, country) values ($1, $2, 'x', 'x@t.test', 'IL')`, [trial.plantId, uidTrial]);
  for (const statement of script.split(";").map((s) => s.trim()).filter(Boolean)) await raw(statement);
  assert.equal(await flag(line.rows[0].id), false, "a trial plant isn't touched");

  // SH02 שמוזג לכרטיס אחר: הסימון והכתיב של הכרטיס שנשאר, גם לשורות בכתיב שלו
  const uidMerged = `ax-g-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים', $2, true)`, [uidMerged, `${uidMerged}@t.test`]);
  asUser(uidMerged);
  const third = must(await api.bootstrap({ plantName: "מפעל מיזוג" }));
  const old = await openOrder([{ itemCode: "SH02", description: "מבלט", qty: 1, unitPrice: "500" }]);
  const kept = await openOrder([{ itemCode: "DIE-1", description: "מבלט", qty: 1, unitPrice: "500" }]);
  const keptCard = ((await raw(`select id from items where plant_id = $1 and item_code = 'DIE-1'`, [third.plantId]))[0] as any).id as string;
  await raw(`update items set status = 'merged', merged_into = $2, aux = false where plant_id = $1 and code_key = 'sh02'`, [third.plantId, keptCard]);
  await raw(`update items set aux = false where id = $1`, [keptCard]);
  await raw(`update orders set aux = false where plant_id = $1`, [third.plantId]);
  for (const statement of script.split(";").map((s) => s.trim()).filter(Boolean)) await raw(statement);
  assert.equal(((await raw(`select aux from items where id = $1`, [keptCard]))[0] as any).aux, true);
  for (const o of [old, kept]) {
    const row = (await raw(`select aux, item_code from orders where id = $1`, [o.rows[0].id]))[0] as any;
    assert.deepEqual([row.aux, row.item_code], [true, "DIE-1"]);
  }

  // שורה שכבר יצאה בתעודה נשלחה לחשבשבת: לא מסמנים, אחרת היא מחויבת שוב. שני כרטיסים של SH02: הכתיב של הפריט בחשבשבת, בכל שורה. כרטיס שמוזג ל־SH02: גם השורות בכתיב שלו
  const uidLast = `ax-l-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים', $2, true)`, [uidLast, `${uidLast}@t.test`]);
  asUser(uidLast);
  const last = must(await api.bootstrap({ plantName: "מפעל כתיבים" }));
  const typed = await openOrder([{ itemCode: "SH02", description: "מבלט", qty: 1, unitPrice: "500" }]);
  const dashedTwo = await openOrder([{ itemCode: "SH-02", description: "מבלט", qty: 1, unitPrice: "500" }]);
  const billed = await openOrder([{ itemCode: "SH02", description: "מבלט", qty: 1, unitPrice: "500" }]);
  const byMerge = await openOrder([{ itemCode: "DIE-7", description: "מבלט", qty: 1, unitPrice: "500" }]);
  await raw(`update orders set aux = false where plant_id = $1`, [last.plantId]);
  // הכרטיס בכתיב האחר ראשון, והכרטיס שמוזג ל־SH02
  await raw(`delete from items where plant_id = $1 and code_key = 'sh02'`, [last.plantId]);
  await raw(`insert into items (id, plant_id, item_code, description, origin, aux) values ('dash-' || $1, $1, 'SH-02', 'מבלט', 'order', false)`, [last.plantId]);
  await raw(`insert into items (id, plant_id, item_code, description, origin, aux) values ('main-' || $1, $1, 'SH02', 'מבלט', 'order', false)`, [last.plantId]);
  await raw(`update items set status = 'merged', merged_into = 'main-' || $1, aux = false where plant_id = $1 and item_code = 'DIE-7'`, [last.plantId]);
  const docId = crypto.randomUUID();
  await raw(`insert into deliveries (id, plant_id, doc_no, customer, status) values ($1, $2, '26/M99991', $3, 'issued')`, [docId, last.plantId, CUSTOMER]);
  await raw(`insert into delivery_lines (id, delivery_id, order_id, item_code, description, qty) values ($1, $2, $3, 'SH02', 'מבלט', 1)`, [crypto.randomUUID(), docId, billed.rows[0].id]);
  for (const statement of script.split(";").map((s) => s.trim()).filter(Boolean)) await raw(statement);
  const state = async (id: string) => {
    const row = (await raw(`select aux, item_code from orders where id = $1`, [id]))[0] as any;
    return [row.aux, row.item_code];
  };
  assert.deepEqual(await state(billed.rows[0].id), [false, "SH02"], "already out on a note");
  assert.deepEqual(await state(typed.rows[0].id), [true, "SH02"]);
  assert.deepEqual(await state(dashedTwo.rows[0].id), [true, "SH02"], "one item in Hashavshevet");
  assert.deepEqual(await state(byMerge.rows[0].id), [true, "SH02"], "a card merged into SH02");
});
