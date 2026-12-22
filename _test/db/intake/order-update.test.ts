// תוכנית הקליטה P1-8 (18.11.2026): הזמנה מהמייל שהמספר שלה כבר קיים אצל אותו לקוח אינה "כפילות חסומה" —
// אותן שורות = "כבר נפתחה" עם הפקע; משהו השתנה (כמות, תאריך, פריט) = עדכון עם ההבדלים. שום דבר לא נכתב לבד.
// המקרים מהתוכנית: אדנים PO26000096 "הזמנה ועדכון לגבי ברקוד", לקוח יג "1734- חוזר", לקוח א (הדפסה + גימור בשורה אחת).
// המסמכים עצמם לא על המכונה הזו (וקבצי לקוחות לא נכנסים לגיט): השורות כאן נבנו מהנתונים שבתוכנית.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { setInboxOpener, type InboxClient } from "@/lib/mes/mail/gmail.server";
import { setGateFetcher } from "@/lib/mes/mail/order-gate.server";
import { baseOrderNo, compareLines, docLines, parseMergedFrom, updateMarkers, type CmpLine } from "@/lib/mes/mail/order-update";
import { knownOrder } from "@/lib/mes/mail/order-update.server";
import { mergedFromText } from "@/lib/mes/rules/order-line-merge";
import type { PulledOrder } from "@/lib/mes/po-read";

process.env.XAI_API_KEY = "test-xai";
process.env.MAIL_AI = "off";
// השער המדומה: "הזמנה" כשיש PO- בנושא או בגוף; הלקוח לפי מה שהבדיקה קבעה
let gateCustomer = "לקוח ד";
const fakeXai: typeof fetch = async (_url, init) => {
  const req = JSON.parse(String(init?.body ?? "{}")) as { messages?: { content?: { type: string; text?: string }[] }[] };
  const texts = (req.messages?.[0]?.content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "");
  if (!texts[0]?.startsWith("אתה מסנן")) return new Response("reader not available in tests", { status: 500 });
  const mail = texts.slice(1).join("\n");
  const orderNo = mail.match(/PO-[\w-]+/)?.[0] ?? "";
  const content = JSON.stringify({ isOrder: Boolean(orderNo), reason: "הזמנת רכש מלקוח", customer: gateCustomer, orderNo, items: [] });
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200, headers: { "Content-Type": "application/json" } });
};
setGateFetcher(fakeXai);
globalThis.fetch = fakeXai;

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

/** היום ועוד n ימים (YYYY-MM-DD): הבדיקה לא תלויה בתאריך שבו היא רצה */
function day(n: number): string {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

async function plant(name: string) {
  const uid = `ou-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: name }));
  await raw(`update members set can_approve_mail = true where plant_id = $1`, [p.plantId]);
  return p;
}

type Line = { itemCode: string; description?: string; qty: number; unitPrice?: string; due?: string; barcode?: string; mergedFrom?: string };
async function openOrder(customer: string, orderNo: string, lines: Line[], extra: { dueDate?: string; requestedDate?: string } = {}) {
  return must(
    await api.createPurchaseOrder({
      customer, orderNo, dueDate: extra.dueDate ?? day(30), spec: extra.requestedDate ? { requestedDate: extra.requestedDate } : {},
      lines: lines.map((l) => ({ description: l.itemCode, ...l })), registerCustomer: false,
    }),
  );
}

function pulled(customer: string, orderNo: string, lines: { itemCode: string; qty: number | string; due?: string; unitPrice?: string; description?: string; barcode?: string }[], dueDate = ""): PulledOrder {
  return {
    customer, taxId: "", contact: "", phone: "", email: "", address: "", city: "", orderNo, openedOn: "", dueDate, supplierNo: "", docTitle: "", endCustomer: "", notes: "",
    lines: lines.map((l) => ({ itemCode: l.itemCode, barcode: l.barcode ?? "", description: l.description ?? "", qty: String(l.qty), unitPrice: l.unitPrice ?? "", due: l.due ?? "", details: "" })),
    shipToName: "", shipToContact: "", shipToAddress: "", shipToCity: "", shipToPhone: "", supplierContact: "", supplierEmail: "", registryNote: "",
  };
}

const base = (l: Partial<CmpLine> & { itemCode: string; qty: number }): CmpLine => ({ jobNo: "", description: "", dues: [], unitPrice: "", barcode: "", openedOn: "", waiting: false, mergedFrom: "", ...l });

test("subject markers: עדכון / תיקון / Rev say change, ביטול / מבוטל say cancel, חוזר says repeat; a mail recall (ביטול שליחה) is not an order cancel; the marker glued to the number is not part of the number", () => {
  assert.deepEqual(updateMarkers("FW: הזמנה ועדכון לגבי ברקוד"), ["change"]);
  assert.deepEqual(updateMarkers("הזמנת טובין 5371 - תיקון"), ["change"]);
  assert.deepEqual(updateMarkers("PO 660391 Rev 2"), ["change"]);
  assert.deepEqual(updateMarkers("Reverse tuck box PO 1"), [], "a word that only starts with rev");
  assert.deepEqual(updateMarkers("הזמנה 5366 מבוטלת"), ["cancel"]);
  assert.deepEqual(updateMarkers("ביטול הזמנה 5366"), ["cancel"]);
  assert.deepEqual(updateMarkers("הזמנת טובין 1734- חוזר"), ["repeat"]);
  assert.deepEqual(updateMarkers("Recall: הזמנת רכש 660454"), ["recall"]);
  assert.deepEqual(updateMarkers("ביטול שליחה: הזמנת רכש 660454"), ["recall"], "the mail was recalled, the order was not cancelled");
  assert.deepEqual(updateMarkers("הזמנת רכש 660454"), []);

  assert.equal(baseOrderNo("1734- חוזר"), "1734");
  assert.equal(baseOrderNo("1734"), "1734");
  assert.equal(baseOrderNo("PO26000096 עדכון"), "po26000096");
  assert.equal(baseOrderNo("660391 Rev 2"), "660391");
  assert.equal(baseOrderNo("73/051335"), "73051335", "the same key as the duplicate check");
});

test("the comparison rule: the same lines are the same; a quantity, a date, a new or a dropped item are each one difference; another spelling of an item code, a date that was already past when the order was opened and the order's original date are not differences", () => {
  const opened = day(-10);
  const have = [
    base({ jobNo: "1003500", itemCode: "IM#255016/524509", qty: 5000, dues: [day(20), day(14)], openedOn: opened }),
    base({ jobNo: "1003501", itemCode: "BOX1640", qty: 2000, dues: [day(20)], openedOn: opened }),
  ];
  const doc = (lines: { itemCode: string; qty: number; due?: string }[]) => docLines(lines.map((l) => ({ itemCode: l.itemCode, barcode: "", description: "", qty: String(l.qty), unitPrice: "", due: l.due ?? "" })));

  assert.deepEqual(compareLines(have, doc([{ itemCode: "255016-524509", qty: 5000, due: day(14) }, { itemCode: "box 1640", qty: 2000, due: day(20) }])), [], "custr's PCX# spelling, the original date, a code typed with a space");
  assert.deepEqual(compareLines(have, doc([{ itemCode: "255016-524509", qty: 5000, due: day(-40) }, { itemCode: "BOX1640", qty: 2000 }])), [], "a date before the order was opened (Custa's placeholder) and no date at all");

  const qty = compareLines(have, doc([{ itemCode: "255016-524509", qty: 7500 }, { itemCode: "BOX1640", qty: 2000 }]));
  assert.equal(qty.length, 1);
  assert.deepEqual({ field: qty[0]!.field, jobNo: qty[0]!.jobNo, old: qty[0]!.old, new: qty[0]!.new }, { field: "qty", jobNo: "1003500", old: "5,000", new: "7,500" });

  const date = compareLines(have, doc([{ itemCode: "255016-524509", qty: 5000 }, { itemCode: "BOX1640", qty: 2000, due: day(45) }]));
  assert.equal(date.length, 1);
  assert.equal(date[0]!.field, "due");
  assert.equal(date[0]!.jobNo, "1003501");

  const added = compareLines(have, doc([{ itemCode: "255016-524509", qty: 5000 }, { itemCode: "BOX1640", qty: 2000 }, { itemCode: "BOX1700", qty: 300 }]));
  assert.deepEqual(added.map((d) => [d.field, d.change, d.line]), [["item", "added", "BOX1700"]]);
  const removed = compareLines(have, doc([{ itemCode: "255016-524509", qty: 5000 }]));
  assert.deepEqual(removed.map((d) => [d.field, d.change, d.jobNo]), [["item", "removed", "1003501"]]);

  // אותו פריט בכמה תאריכים (אספקות): כל שורה מוצאת את שלה, גם כשהסדר במסמך הפוך
  const twoDates = [base({ jobNo: "A", itemCode: "MZ-52361", qty: 3000, dues: [day(20)], openedOn: opened }), base({ jobNo: "B", itemCode: "MZ-52361", qty: 3000, dues: [day(50)], openedOn: opened })];
  assert.deepEqual(compareLines(twoDates, doc([{ itemCode: "MZ-52361", qty: 3000, due: day(50) }, { itemCode: "MZ-52361", qty: 3000, due: day(20) }])), []);
  const moved = compareLines(twoDates, doc([{ itemCode: "MZ-52361", qty: 3000, due: day(20) }, { itemCode: "MZ-52361", qty: 3000, due: day(64) }]));
  assert.deepEqual(moved.map((d) => [d.field, d.jobNo]), [["due", "B"]], "only the second delivery moved");
});

test("an order whose print and finish lines were merged into one line (owner D2, Custa 0.77 + 1.246): the customer's two lines re-sent unchanged are the same order, not a difference; a changed quantity in them is one", () => {
  const customerLines = [
    { itemCode: "109547-2609#12", description: "קרטון מודפס הדפסה", details: "", qty: 2757, unitPrice: "0.77", due: day(21) },
    { itemCode: "109547-2609#12", description: "קרטון מודפס ציפוי", details: "", qty: 2757, unitPrice: "1.246", due: day(21) },
  ];
  const stored = mergedFromText(customerLines);
  assert.deepEqual(parseMergedFrom(stored)?.map((o) => [o.qty, o.unitPrice, o.due]), [[2757, "0.77", day(21)], [2757, "1.246", day(21)]], "the thousands comma is not a field separator");
  assert.equal(parseMergedFrom("נכתב ביד, בלי הפורמט"), null);

  // אצלנו: שורה אחת ביחידות (2,757 גיליונות × 8 במבלט), עם הפירוט המקורי
  const ours = [base({ jobNo: "1003600", itemCode: "109547-2609#12", description: "קרטון מודפס", qty: 22056, dues: [day(21)], openedOn: day(-3), mergedFrom: stored })];
  const doc = (qty: number) => docLines(customerLines.map((l) => ({ itemCode: l.itemCode, barcode: "", description: l.description, qty: String(qty), unitPrice: l.unitPrice, due: l.due })));
  assert.deepEqual(compareLines(ours, doc(2757)), [], "the same two lines — nothing changed, although our line counts units");
  const changed = compareLines(ours, doc(3000));
  assert.deepEqual(changed.map((d) => [d.field, d.old, d.new]), [["qty", "2,757 + 2,757", "3,000 + 3,000"]]);

  // שורה אחת אצלנו בלי פירוט שמור (נפתחה ביד), ושתי שורות מחיר במסמך: שורה אחת, כמו שמאחדים בפתיחה
  const plain = [base({ jobNo: "1003601", itemCode: "109547-2609#12", qty: 2757, dues: [day(21)], openedOn: day(-3) })];
  assert.deepEqual(compareLines(plain, doc(2757)), []);
});

test("an order number that already exists at the same customer: the same lines → 'already opened' with its jobs; a changed quantity, a changed date, a new or a dropped item → an update with exactly that difference; a cancelled line is not a line and an auxiliary item is not a production line", async () => {
  const p = await plant("מפעל עדכונים");
  const made = await openOrder("לקוח ד בע\"מ", "73/051335", [
    { itemCode: "52361", qty: 5000, due: day(20) },
    { itemCode: "52148", qty: 2000, due: day(20) },
  ]);
  const doc = (lines: { itemCode: string; qty: number; due?: string }[]) => pulled("לקוח ד", "73-051335", lines);

  const again = await knownOrder(p.plantId, doc([{ itemCode: "52361", qty: 5000, due: day(20) }, { itemCode: "52148", qty: 2000, due: day(20) }]));
  assert.equal(again?.kind, "already_open");
  assert.deepEqual(again?.jobs.map((j) => j.jobNo).sort(), [...made.jobNos].sort(), "the jobs to open");
  assert.equal(again?.jobs[0]?.screen, "open");
  assert.equal(again?.orderNo, "73/051335", "the number as we keep it");
  assert.deepEqual(again?.diffs, []);
  assert.match(again!.summary, /^כבר נפתחה: הזמנה 73\/051335/);

  const qty = await knownOrder(p.plantId, doc([{ itemCode: "52361", qty: 8000, due: day(20) }, { itemCode: "52148", qty: 2000, due: day(20) }]));
  assert.equal(qty?.kind, "update");
  assert.deepEqual(qty?.diffs.map((d) => [d.field, d.line, d.old, d.new]), [["qty", "52361", "5,000", "8,000"]]);
  assert.equal(qty?.diffs[0]?.jobNo, made.jobNos[0]);
  assert.match(qty!.summary, /^עדכון להזמנה 73\/051335 .*כמות 52361 .*5,000 → 8,000/);

  const date = await knownOrder(p.plantId, doc([{ itemCode: "52361", qty: 5000, due: day(20) }, { itemCode: "52148", qty: 2000, due: day(41) }]));
  assert.equal(date?.kind, "update");
  assert.deepEqual(date?.diffs.map((d) => [d.field, d.line]), [["due", "52148"]]);

  const added = await knownOrder(p.plantId, doc([{ itemCode: "52361", qty: 5000 }, { itemCode: "52148", qty: 2000 }, { itemCode: "52999", qty: 700 }]));
  assert.deepEqual(added?.diffs.map((d) => [d.field, d.change, d.line]), [["item", "added", "52999"]]);
  const removed = await knownOrder(p.plantId, doc([{ itemCode: "52361", qty: 5000 }]));
  assert.deepEqual(removed?.diffs.map((d) => [d.field, d.change, d.line]), [["item", "removed", "52148"]]);

  // שורה שבוטלה אינה שורה: המסמך בלי הפריט שבוטל הוא אותה הזמנה
  await raw(`update orders set cancelled_at = now(), cancel_reason = 'הלקוח ביטל' where plant_id = $1 and job_no = $2`, [p.plantId, made.jobNos[1]]);
  const afterCancel = await knownOrder(p.plantId, doc([{ itemCode: "52361", qty: 5000 }]));
  assert.equal(afterCancel?.kind, "already_open");
  assert.deepEqual(afterCancel?.jobs.map((j) => j.jobNo), [made.jobNos[0]]);

  // חומר עזר במסמך (חיוב מבלט SH02) לא נספר כשורה חדשה
  await raw(`insert into items (id, plant_id, item_code, description, origin, aux) values ($1, $2, 'SH02', 'ORIGINATION cost', 'order', true)`, [crypto.randomUUID(), p.plantId]);
  const withAux = await knownOrder(p.plantId, doc([{ itemCode: "52361", qty: 5000 }, { itemCode: "SH02", qty: 1 }]));
  assert.equal(withAux?.kind, "already_open");

  // "ביטול" בנושא על הזמנה פתוחה: עדכון (בקשת ביטול), גם כשהשורות זהות — לא "כבר נפתחה", ולא ביטול אוטומטי
  const cancel = await knownOrder(p.plantId, doc([{ itemCode: "52361", qty: 5000 }]), { subject: "ביטול הזמנה 73/051335" });
  assert.equal(cancel?.kind, "update");
  assert.deepEqual(cancel?.diffs.map((d) => d.field), ["cancel"]);
  assert.equal(((await raw(`select count(*)::int as n from orders where plant_id = $1 and order_no = '73/051335' and cancelled_at is null`, [p.plantId]))[0] as { n: number }).n, 1, "nothing is cancelled by the mail");

  // מסמך שלא נקרא לשורות: אין מה להשוות — נשאר במסלול הכפילות הרגיל
  assert.equal(await knownOrder(p.plantId, doc([])), null);
  // מספר שלא קיים: הזמנה חדשה
  assert.equal(await knownOrder(p.plantId, pulled("לקוח ד", "73/059999", [{ itemCode: "52361", qty: 5000 }])), null);
});

test("the same number at another customer is not the same order (owner 12.11: 'only at the same customer'); a document with no customer matches only when the number belongs to one customer", async () => {
  const p = await plant("מפעל שני לקוחות");
  await openOrder("לקוח ב בע\"מ", "5371", [{ itemCode: "MY180127", qty: 860 }]);
  assert.equal(await knownOrder(p.plantId, pulled("לקוח יג", "5371", [{ itemCode: "MY180127", qty: 860 }])), null, "Brody's 5371 is not Custb's 5371");
  const noName = await knownOrder(p.plantId, pulled("", "5371", [{ itemCode: "MY180127", qty: 860 }]));
  assert.equal(noName?.kind, "already_open", "one customer has this number");
  assert.equal(noName?.customer, "לקוח ב בע\"מ");
  await openOrder("לקוח יג", "5371", [{ itemCode: "126190", qty: 15000 }]);
  assert.equal(await knownOrder(p.plantId, pulled("", "5371", [{ itemCode: "MY180127", qty: 860 }])), null, "two customers have it and the document doesn't say whose: no guess");
  assert.equal((await knownOrder(p.plantId, pulled("לקוח יג", "5371", [{ itemCode: "126190", qty: 15000 }])))?.kind, "already_open");
});

test("Custe PO26000096 'הזמנה ועדכון לגבי ברקוד': an order that is already opened and comes again with 'update' in the subject is an update — with the barcode that changed against the earlier document, and never 'already opened'; the two 7,000 lines we opened as one 14,000 line are not a difference", async () => {
  const p = await plant("מפעל אדנים");
  // אדנים: שורות כפולות של אותו פריט נפתחות כשורה אחת בסכום (BXYESH006 7,000 + 7,000 → 14,000)
  const made = await openOrder("אדנים תה צמחים בע\"מ", "PO26000096", [{ itemCode: "BXYESH006", qty: 14000, due: day(25), barcode: "7290001234561" }]);
  const lines = (barcode: string) => [
    { itemCode: "BXYESH006", qty: 7000, due: day(25), barcode },
    { itemCode: "BXYESH006", qty: 7000, due: day(25), barcode },
  ];
  // בלי סימן בנושא ובאותן שורות: כבר נפתחה
  assert.equal((await knownOrder(p.plantId, pulled("אדנים תה צמחים", "PO26000096", lines("7290001234561")), { subject: "הזמנת רכש PO26000096" }))?.kind, "already_open");

  // הנושא אומר עדכון, ובשורות (מק״ט, כמות, תאריך) אין הבדל: עדיין עדכון — עם הוראה לבדוק ברקוד ופרטים
  const noDoc = await knownOrder(p.plantId, pulled("אדנים תה צמחים", "PO26000096", lines("7290001234578")), { subject: "FW: הזמנה ועדכון לגבי ברקוד" });
  assert.equal(noDoc?.kind, "update");
  assert.deepEqual(noDoc?.markers, ["change"]);
  assert.deepEqual(noDoc?.diffs, [], "the quantity is the same 14,000 in two lines");
  assert.match(noDoc!.text, /לבדוק ברקוד/);
  assert.deepEqual(noDoc?.jobs.map((j) => j.jobNo), made.jobNos);

  // המסמך הראשון הגיע במייל ונשמר בתור: ההבדל בברקוד נמצא מולו
  const messageId = crypto.randomUUID();
  const boxId = crypto.randomUUID();
  await raw(`insert into mailboxes (id, plant_id, user_id, address, status, source) values ($1, $2, $3, 'user4@example.com', 'connected', 'gmail')`, [boxId, p.plantId, p.userId]);
  await raw(`insert into mail_messages (id, plant_id, mailbox_id, graph_id, from_address, subject, state) values ($1, $2, $3, $4, 'a@custe.test', 'הזמנת רכש PO26000096', 'processed')`, [messageId, p.plantId, boxId, `gmail:${messageId}`]);
  await raw(`insert into mail_proposals (id, plant_id, message_id, kind, payload, status) values ($1, $2, $3, 'new_order', $4, 'approved')`, [
    crypto.randomUUID(), p.plantId, messageId, JSON.stringify({ order: pulled("אדנים תה צמחים בע\"מ", "PO26000096", lines("7290001234561")) }),
  ]);
  const withDoc = await knownOrder(p.plantId, pulled("אדנים תה צמחים", "PO26000096", lines("7290001234578")), { subject: "FW: הזמנה ועדכון לגבי ברקוד" });
  assert.equal(withDoc?.kind, "update");
  assert.equal(withDoc?.basis, "document");
  assert.deepEqual([...new Set(withDoc?.diffs.map((d) => `${d.field}:${d.old}→${d.new}`))], ["barcode:7290001234561→7290001234578"]);
  // אותו מסמך ראשון בדיוק, שוב (בלי סימן): שליחה חוזרת, גם אחרי ששינו אצלנו תאריך בחלון התאריך
  await raw(`update orders set due_date = $1 where plant_id = $2 and order_no = 'PO26000096'`, [day(60), p.plantId]);
  const resend = await knownOrder(p.plantId, pulled("אדנים תה צמחים", "PO26000096", lines("7290001234561")), { subject: "FW: הזמנת רכש PO26000096" });
  assert.equal(resend?.kind, "already_open");
  assert.equal(resend?.basis, "document");
});

test("Brody '1734- חוזר': the marker is not part of the number and does not decide by itself — 1734 open with the same lines is 'already opened', with another quantity it is an update; when every job of 1734 is finished, 'חוזר' is a repeat order and stays a new order; a number we don't have is a new order", async () => {
  const p = await plant("מפעל לקוח יג");
  assert.equal(await knownOrder(p.plantId, pulled("לקוח יג", "1734- חוזר", [{ itemCode: "126190", qty: 15000 }]), { subject: "הזמנת טובין 1734- חוזר" }), null, "1734 was never opened: a new order");

  const made = await openOrder("לקוח יג", "1734", [{ itemCode: "126190", description: "דופלקס לבן 300 גר'", qty: 15000, due: day(28) }]);
  const same = await knownOrder(p.plantId, pulled("לקוח יג", "1734- חוזר", [{ itemCode: "126190", qty: 15000, due: day(28) }]), { subject: "הזמנת טובין 1734- חוזר" });
  assert.equal(same?.kind, "already_open");
  assert.deepEqual(same?.markers, ["repeat"]);
  assert.deepEqual(same?.jobs.map((j) => j.jobNo), made.jobNos);
  const more = await knownOrder(p.plantId, pulled("לקוח יג", "1734", [{ itemCode: "126190", qty: 20000, due: day(28) }]), { subject: "הזמנת טובין 1734- חוזר" });
  assert.equal(more?.kind, "update");
  assert.deepEqual(more?.diffs.map((d) => [d.field, d.old, d.new]), [["qty", "15,000", "20,000"]]);

  // כל הפקעות של 1734 הסתיימו
  const order = (await raw(`select id from orders where plant_id = $1 and order_no = '1734'`, [p.plantId]))[0] as { id: string };
  must(await api.advanceOrder({ orderId: order.id, qty: 15000, gross: 15000 }));
  await raw(`update work_orders set status = 'done' where order_id = $1`, [order.id]);
  const done = await knownOrder(p.plantId, pulled("לקוח יג", "1734", [{ itemCode: "126190", qty: 15000, due: day(28) }]), { subject: "הזמנת טובין 1734" });
  assert.equal(done?.kind, "already_open");
  assert.equal(done?.state, "finished", "said on the card: all its jobs are finished");
  assert.equal(done?.jobs[0]?.screen, "done");
  assert.equal(await knownOrder(p.plantId, pulled("לקוח יג", "1734- חוזר", [{ itemCode: "126190", qty: 15000 }]), { subject: "הזמנת טובין 1734- חוזר" }), null, "a repeat of a finished order is a new order");
});

/** תיבה מדומה (כמו ב־gmail-inbox.test.ts): הודעות לפי UID */
function fakeInbox() {
  const inbox = new Map<number, Buffer>();
  let next = 1;
  const add = (messageId: string, subject: string, body: string) => {
    const mime = [`Message-ID: <${messageId}>`, "From: Buyer <user76@example.com>", `Subject: ${subject}`, "MIME-Version: 1.0", "Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: base64", "", Buffer.from(body).toString("base64"), ""].join("\r\n");
    inbox.set(next++, Buffer.from(mime));
  };
  const client: InboxClient = {
    uidValidity: 7,
    async listNew(after, limit) {
      return [...inbox.keys()].filter((u) => u > after).sort((a, b) => a - b).slice(0, limit);
    },
    async fetch(uid) {
      const m = inbox.get(uid);
      if (!m) throw new Error("no message");
      return m;
    },
    async label() {},
    async findUid() {
      return null;
    },
    async trash() {},
    async close() {},
  };
  setInboxOpener(async () => client);
  return { add };
}

test("through the Gmail inbox: a mail whose order number is already opened is not a blocked duplicate and not a new order — the same line waits as 'already opened' with the job, another quantity as an update with the difference; closing it opens nothing, a rejected update does not teach the gate 'not an order', and 'new order anyway' brings it back as a new order", async () => {
  const p = await plant("מפעל תור עדכונים");
  // הסגירה האוטומטית של כפילות ודאית כבויה כברירת מחדל; כאן הבעלים הדליק
  await raw(`update plants set intake_auto_close_duplicates = true where id = $1`, [p.plantId]);
  gateCustomer = "לקוח ד";
  const box = fakeInbox();
  must(await api.connectGmail({ address: "user4@example.com", password: "abcd efgh ijkl mnop" }));
  const made = await openOrder("לקוח ד", "PO-7001", [{ itemCode: "BOX-1", qty: 3000 }]);
  const ordersBefore = ((await raw(`select count(*)::int as n from orders where plant_id = $1`, [p.plantId]))[0] as { n: number }).n;

  box.add("u1@client", "הזמנה PO-7001", "הזמנה מספר PO-7001\nמק\"ט BOX-1 כמות 3000");
  box.add("u2@client", "FW: הזמנה PO-7001 עדכון כמות", "הזמנה מספר PO-7001\nמק\"ט BOX-1 כמות 5000\nנא לעדכן את הכמות");
  box.add("u3@client", "הזמנה PO-7002", "הזמנה מספר PO-7002\nמק\"ט BOX-1 כמות 3000");
  const res = must(await api.pullGmailNow());
  // אותו מספר, אותו לקוח ואותה שורה: כפילות ודאית, נסגרת לבד (בעלים 18.11 אחר הצהריים; content-match.ts sureDuplicate)
  assert.deepEqual([res.saved, res.duplicates], [2, 1]);
  const rows = (await raw(
    `select p.id, p.kind, p.status, p.summary, p.payload, m.subject from mail_proposals p join mail_messages m on m.id = p.message_id where p.plant_id = $1`, [p.plantId],
  )) as { id: string; kind: string; status: string; summary: string; payload: string; subject: string }[];
  const of = (subject: string) => rows.find((r) => r.subject === subject)!;

  const again = of("הזמנה PO-7001");
  assert.equal(again.kind, "already_open", again.summary);
  const auto = (await raw(`select status, decided_by_name, reason from mail_proposals where id = $1`, [again.id]))[0] as { status: string; decided_by_name: string; reason: string };
  assert.deepEqual([auto.status, auto.decided_by_name], ["rejected", "מערכת"], "a sure duplicate is closed by the system, not left waiting and not blocked");
  assert.equal(auto.reason, `כפילות – הזמנה PO-7001 כבר נפתחה, באותן שורות: פקע ${made.jobNos[0]} · לקוח ד`);
  // פריט "כבר נפתחה" שעוד ממתין (כמו פריט מלפני הכלל, או כזה שאינו ודאי): האישור שלו סוגר אותו, כמו קודם
  await raw(`update mail_proposals set status = 'pending', decided_by_name = '', decided_at = null, reason = '', payload = (payload::jsonb - 'autoDuplicate' || '{"dupReleased": false}'::jsonb)::text where id = $1`, [again.id]);
  const upd = JSON.parse(again.payload).update;
  assert.deepEqual(upd.jobs.map((j: { jobNo: string }) => j.jobNo), made.jobNos, "the job to open from the card");
  assert.deepEqual(JSON.parse(again.payload).duplicates, [], "no duplicate warning beside it");

  const change = of("FW: הזמנה PO-7001 עדכון כמות");
  assert.equal(change.kind, "update", change.summary);
  // בקטלוג הדואר: העדכון הוא "עדכון הזמנה", ההזמנה החדשה "הזמנת לקוח"
  const cat = (await raw(`select message_key, category from mail_catalog where plant_id = $1`, [p.plantId])) as { message_key: string; category: string }[];
  assert.equal(cat.find((c) => c.message_key === "<u2@client>")?.category, "order_update");
  assert.equal(cat.find((c) => c.message_key === "<u3@client>")?.category, "customer_order");
  assert.equal(change.status, "pending");
  const diff = JSON.parse(change.payload).update.diffs;
  assert.deepEqual(diff.map((d: { field: string; old: string; new: string }) => [d.field, d.old, d.new]), [["qty", "3,000", "5,000"]]);
  assert.match(change.summary, /^עדכון להזמנה PO-7001/);

  assert.equal(of("הזמנה PO-7002").kind, "new_order", "a number we don't have is a new order");

  // המסך מקבל את ההבדלים עם הכרטיס
  const listed = must(await api.listProposals("pending"));
  assert.equal(listed.items.find((i) => i.id === change.id)?.payload.update?.diffs.length, 1);

  // "כבר נפתחה": האישור סוגר, ושום הזמנה לא נפתחת ולא משתנה
  const closed = must(await api.approveProposal({ id: again.id, edits: {} }));
  assert.match(closed.result, new RegExp(`כבר נפתחה: הזמנה PO-7001 · פקע ${made.jobNos[0]}`));
  assert.equal(closed.order, undefined, "no draft order is opened");
  assert.equal(((await raw(`select status from mail_proposals where id = $1`, [again.id]))[0] as { status: string }).status, "approved");
  assert.equal(((await raw(`select count(*)::int as n from orders where plant_id = $1`, [p.plantId]))[0] as { n: number }).n, ordersBefore);
  assert.equal(((await raw(`select qty_ordered from orders where plant_id = $1 and order_no = 'PO-7001'`, [p.plantId]))[0] as { qty_ordered: number }).qty_ordered, 3000, "an update writes nothing by itself");

  // אותו עדכון הועבר שוב לפני שטופל: עדיין עדכון, לא "כבר נפתחה"
  box.add("u4@client", "הזמנה PO-7001 עדכון", "מק\"ט BOX-1 כמות 5000 להזמנה מספר PO-7001");
  must(await api.pullGmailNow());
  const twin = (await raw(`select p.id, p.kind from mail_proposals p join mail_messages m on m.id = p.message_id where p.plant_id = $1 and m.subject = 'הזמנה PO-7001 עדכון'`, [p.plantId]))[0] as { id: string; kind: string };
  assert.equal(twin.kind, "update");
  // "קריאה מחדש" משווה שוב (בלי להשוות את ההצעה לעצמה), ונשארת עדכון עם אותו הבדל
  must(await api.rereadProposal(twin.id));
  const reread = (await raw(`select kind, status, payload from mail_proposals where id = $1`, [twin.id]))[0] as { kind: string; status: string; payload: string };
  assert.equal(reread.kind, "update");
  assert.equal(reread.status, "pending");
  assert.deepEqual(JSON.parse(reread.payload).update.diffs.map((d: { field: string; new: string }) => [d.field, d.new]), [["qty", "5,000"]]);

  // דחייה של עדכון לא מלמדת את המסנן "לא הזמנה"
  must(await api.rejectProposal({ id: change.id, reason: "הלקוח חזר בו מהעדכון" }));
  assert.equal(((await raw(`select count(*)::int as n from mail_examples where plant_id = $1 and kind = 'negative'`, [p.plantId]))[0] as { n: number }).n, 0);

  // "הזמנה חדשה בכל זאת" (עם סיבה): חוזרת לתור כהזמנה חדשה, והאישור פותח טיוטה
  box.add("u5@client", "הזמנה PO-7001 נוספת", "הזמנה מספר PO-7001\nמק\"ט BOX-1 כמות 3000\nמנה שנייה");
  must(await api.pullGmailNow());
  const extra = (await raw(`select p.id, p.kind from mail_proposals p join mail_messages m on m.id = p.message_id where p.plant_id = $1 and m.subject = 'הזמנה PO-7001 נוספת'`, [p.plantId]))[0] as { id: string; kind: string };
  assert.equal(extra.kind, "already_open");
  must(await api.releaseDuplicate({ id: extra.id, reason: "מנה שנייה באותו מספר, אושר מול הלקוח" }));
  assert.equal(((await raw(`select kind from mail_proposals where id = $1`, [extra.id]))[0] as { kind: string }).kind, "new_order");
  assert.equal(must(await api.approveProposal({ id: extra.id, edits: {} })).order?.orderNo, "PO-7001");
  setInboxOpener(null);
});
