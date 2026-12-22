// תצפית על קליטת ההזמנות (תוכנית הקליטה P3): סיכום יומי של מה שנכנס מהמייל, ויומן המקור של כל שדה —
// מה הקורא נתן מול מה שנשמר, כדי ששיעור הטעויות לכל לקוח ולכל שדה יחושב לבד (בבדיקה הידנית: תאריך אספקה שגוי ב־16 מתוך 18).
import assert from "node:assert/strict";
import { test } from "node:test";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { setTestTemplates } from "@/lib/mes/po-templates/index";
import type { PoTemplate } from "@/lib/mes/po-templates/types";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { setInboxOpener, type InboxClient } from "@/lib/mes/mail/gmail.server";
import { setGateFetcher } from "@/lib/mes/mail/order-gate.server";
import { intakeDigest, lastDays } from "@/lib/mes/mail/intake-digest.server";
import { saveOrderRead } from "@/lib/mes/order-audit.server";
import { pullPurchaseOrder, type PulledOrder } from "@/lib/mes/po-read";
import { businessDue, israelToday, isoDate } from "@/lib/mes/rules/business-days";
import { israelInstant } from "@/lib/mes/rules/dates";
import { auditFields, daysSince, rightPct, type AuditRow, type SavedOrder } from "@/lib/mes/rules/order-audit";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

process.env.XAI_API_KEY = "test-xai";
process.env.MAIL_AI = "off";

async function plant(name: string) {
  const uid = `ob-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  return { plantId: must(await api.bootstrap({ plantName: name })).plantId as string, uid };
}

/** יום ביחס להיום, לפי לוח ישראל */
function day(offset: number): string {
  const t = israelToday();
  return isoDate(new Date(t.getFullYear(), t.getMonth(), t.getDate() + offset));
}

const line = (itemCode: string, qty: string, unitPrice: string, extra: Partial<PulledOrder["lines"][number]> = {}) => ({ itemCode, barcode: "", description: `קופסה ${itemCode}`, qty, unitPrice, due: "", details: "", ...extra });
const read = (over: Partial<PulledOrder>): PulledOrder => ({ ...pullPurchaseOrder(""), ...over });
const savedLine = (itemCode: string, qty: number, unitPrice: string, extra: Partial<SavedOrder["lines"][number]> = {}): SavedOrder["lines"][number] => ({
  itemCode, description: `קופסה ${itemCode}`, qty, unitPrice, due: "", requested: "", customerPo: "", mergedFrom: "", spec: {}, ...extra,
});
const of = (rows: AuditRow[], lineNo: number, field: string) => rows.find((r) => r.lineNo === lineNo && r.field === field);

/* ───────────── הכלל עצמו ───────────── */

test("the comparison per field: the reader was right, a person corrected, a person filled, or it stayed empty — a date is compared with what the form proposed from the document, so a past date replaced by the system is not a correction", () => {
  const due = day(40);
  const doc = read({
    customer: "לקוח ד", taxId: "519000129", orderNo: "73/051335", dueDate: due,
    lines: [line("BOX-1", "3,000", "1.55", { due, spec: { material: "DP-320 גב לבן", lengthMm: "362" } }), line("BOX-2", "500", "2", { spec: { material: "DP-320 גב לבן" } })],
  });
  const exact: SavedOrder = {
    customer: "לקוח ד", taxId: "519000129", orderNo: "73/051335", due, spec: { requestedDate: due, material: "DP-320 גב לבן" },
    lines: [savedLine("BOX-1", 3000, "1.55", { due, spec: { lengthMm: "362" } }), savedLine("BOX-2", 500, "2", { due })],
  };
  const same = auditFields(doc, exact);
  assert.deepEqual(same.filter((r) => r.outcome === "changed" || r.outcome === "filled").map((r) => `${r.lineNo}.${r.field}`), [], "nothing was touched");
  assert.equal(of(same, 0, "customerPo")?.outcome, "empty", "the reader gave no customer PO and none was typed");
  assert.equal(of(same, 1, "spec")?.outcome, "same", "the material that moved to the head of the form (shared by the lines) is still the reader's");
  assert.equal(of(same, 2, "spec")?.outcome, "same");
  // מפרט שהוקלד בראש הטופס כשהמסמך לא נתן כלום: מולא ביד, בכל שורה
  const typed = auditFields({ ...doc, lines: doc.lines.map((l) => ({ ...l, spec: undefined })) }, { ...exact, lines: exact.lines.map((l) => ({ ...l, spec: {} })) });
  assert.deepEqual([of(typed, 1, "spec")?.outcome, of(typed, 2, "spec")?.outcome], ["filled", "filled"]);

  // מה שהבדיקה הידנית מצאה: תאריך אספקה ומחיר שתוקנו, אסמכתה שהוקלדה
  const fixed: SavedOrder = { ...exact, due: day(25), spec: { ...exact.spec, customerPo: "0000023472" }, lines: [savedLine("BOX-1", 3000, "1.42", { due: day(25), spec: { lengthMm: "362" } }), exact.lines[1]!] };
  const rows = auditFields(doc, fixed);
  assert.deepEqual([of(rows, 0, "dueDate")?.outcome, of(rows, 0, "dueDate")?.read, of(rows, 0, "dueDate")?.saved], ["changed", due, day(25)]);
  assert.deepEqual([of(rows, 1, "unitPrice")?.outcome, of(rows, 1, "unitPrice")?.read, of(rows, 1, "unitPrice")?.saved], ["changed", "1.55", "1.42"]);
  assert.equal(of(rows, 1, "due")?.outcome, "changed");
  assert.deepEqual([of(rows, 0, "customerPo")?.outcome, of(rows, 0, "customerPo")?.saved], ["filled", "0000023472"]);
  assert.equal(of(rows, 1, "qty")?.outcome, "same", "3,000 in the document is 3000");
  assert.equal(of(rows, 2, "unitPrice")?.outcome, "same");

  // לקוח א 660391: התאריך במסמך כבר עבר, הטופס הציע פתיחה + 20 ימי עבודה — מי שהשאיר אותו לא "תיקן"
  const past = read({ customer: "לקוח א", orderNo: "660391", dueDate: day(-9), lines: [line("109547", "2757", "0.77", { due: day(-6) })] });
  const kept: SavedOrder = { customer: "לקוח א", taxId: "", orderNo: "660391", due: businessDue(), spec: { requestedDate: day(-9) }, lines: [savedLine("109547", 2757, "0.77", { due: businessDue() })] };
  const stale = auditFields(past, kept);
  assert.deepEqual([of(stale, 0, "dueDate")?.outcome, of(stale, 1, "due")?.outcome, of(stale, 0, "requestedDate")?.outcome], ["same", "same", "same"]);

  // לקוח ב 5371: אין תאריך במסמך. ברירת המחדל שנשארה — "ריק"; תאריך שהוקלד — "מולא"
  const noDate = read({ customer: "לקוח ב", orderNo: "5371", lines: [line("BOX1640", "2000", "1")] });
  const def: SavedOrder = { customer: "לקוח ב", taxId: "", orderNo: "5371", due: businessDue(), spec: {}, lines: [savedLine("BOX1640", 2000, "1", { due: businessDue() })] };
  assert.equal(of(auditFields(noDate, def), 0, "dueDate")?.outcome, "empty");
  assert.equal(of(auditFields(noDate, { ...def, due: day(60) }), 0, "dueDate")?.outcome, "filled");
  // טיוטה שנשמרה שלושה ימים אחרי הקריאה: ברירת המחדל של יום הקריאה עדיין אינה הקלדה
  const t = israelToday();
  const readDay = new Date(t.getFullYear(), t.getMonth(), t.getDate() - 3);
  const olderDefault: SavedOrder = { ...def, due: businessDue(readDay), lines: [savedLine("BOX1640", 2000, "1", { due: businessDue(readDay) })] };
  assert.equal(of(auditFields(noDate, olderDefault, daysSince(readDay)), 0, "dueDate")?.outcome, "empty");
});

test("lines are matched by item code and then by order; a merged line (print + finish, D2) is compared with the sum of its document lines; a line a person added or removed is recorded as such", () => {
  const doc = read({
    customer: "לקוח א", orderNo: "660382",
    lines: [line("109547-2609#12", "2757", "0.77"), line("109547-2609#12", "2757", "1.246"), line("OLD-1", "100", "5"), line("—", "40", "3", { description: "פריט בלי מק״ט" })],
  });
  const saved: SavedOrder = {
    customer: "לקוח א", taxId: "", orderNo: "660382", due: businessDue(), spec: {},
    lines: [
      savedLine("109547-2609#12", 2757, "2.016", { mergedFrom: "[...]" }),
      savedLine("GL-00017", 40, "3", { description: "פריט בלי מק״ט" }),
      savedLine("NEW-9", 10, "1"),
    ],
  };
  const rows = auditFields(doc, saved);
  assert.equal(of(rows, 1, "unitPrice")?.outcome, "same", "0.77 + 1.246 = 2.016 for the merged line");
  assert.deepEqual([of(rows, 2, "itemCode")?.outcome, of(rows, 2, "itemCode")?.saved], ["filled", "GL-00017"], "the document had no item code; the next line in order");
  assert.equal(of(rows, 2, "qty")?.outcome, "same");
  // OLD-1 נשאר בלי שורה שמורה לפי מק״ט, ולכן הוא הבא בתור של NEW-9: המק״ט והכמות תוקנו
  assert.deepEqual([of(rows, 3, "itemCode")?.outcome, of(rows, 3, "qty")?.outcome], ["changed", "changed"]);
  assert.equal(rows.filter((r) => r.field === "line" && r.lineNo === 0).length, 0, "every document line was used");

  const fewer = auditFields(doc, { ...saved, lines: saved.lines.slice(0, 1) });
  assert.deepEqual(fewer.filter((r) => r.field === "line" && r.lineNo === 0).map((r) => [r.outcome, r.read]), [["changed", "OLD-1"], ["changed", "פריט בלי מק״ט"]], "two document lines were dropped");
  const added = auditFields(read({ customer: "א", orderNo: "1", lines: [line("A", "1", "1")] }), { customer: "א", taxId: "", orderNo: "1", due: businessDue(), spec: {}, lines: [savedLine("A", 1, "1"), savedLine("B", 2, "1")] });
  assert.deepEqual([of(added, 2, "line")?.outcome, of(added, 2, "line")?.saved], ["filled", "B"]);
  assert.equal(rightPct({ same: 2, changed: 16, filled: 3, empty: 1 }), 11, "right 2 of the 18 times the reader gave a value");
  assert.equal(rightPct({ same: 0, changed: 0, filled: 4, empty: 0 }), null);
});

/* ───────────── בשמירה של הזמנה ───────────── */

async function proposal(plantId: string, uid: string, order: PulledOrder) {
  const have = (await raw(`select id from mailboxes where plant_id = $1 and user_id = $2`, [plantId, uid]))[0] as { id: string } | undefined;
  const boxId = have?.id ?? crypto.randomUUID();
  if (!have) await raw(`insert into mailboxes (id, plant_id, user_id, address) values ($1, $2, $3, $4)`, [boxId, plantId, uid, `box-${boxId.slice(0, 6)}@client.test`]);
  const mid = crypto.randomUUID();
  await raw(
    `insert into mail_messages (id, plant_id, mailbox_id, graph_id, internet_message_id, from_address, subject, excerpt, state) values ($1, $2, $3, $1, $1, 'buyer@client.test', $4, 'מצורפת הזמנה', 'processed')`,
    [mid, plantId, boxId, `הזמנה ${order.orderNo}`],
  );
  const id = crypto.randomUUID();
  await raw(`insert into mail_proposals (id, plant_id, message_id, kind, summary, payload, status) values ($1, $2, $3, 'new_order', $4, $5, 'pending')`, [id, plantId, mid, `הזמנה ${order.orderNo}`, JSON.stringify({ order })]);
  return id;
}
const auditRows = (plantId: string, orderCode?: string) =>
  raw(`select order_code, origin, reader, template, confidence, line_no, field, outcome, read_value, saved_value, created_by_name from order_field_audit where plant_id = $1 ${orderCode ? "and order_code = $2" : ""} order by line_no, field`, orderCode ? [plantId, orderCode] : [plantId]) as Promise<
    { order_code: string; origin: string; reader: string; template: string; confidence: number | null; line_no: number; field: string; outcome: string; read_value: string; saved_value: string; created_by_name: string }[]
  >;

test("saving an order opened from a mail proposal writes one row per field: the due date and a price that were changed, the customer PO that was typed, the rest 'same' — with who read it; a manual order writes nothing", async () => {
  const { plantId, uid } = await plant("מפעל יומן שדות");
  const due = day(40);
  const doc = read({
    customer: "לקוח ד דוגמה", orderNo: "73/051335", dueDate: due,
    lines: [line("BOX-1", "3000", "1.55", { due }), line("BOX-2", "500", "2", { due })],
    readBy: { source: "template", template: "michlei-zahav", checks: [], confidence: 1 },
  });
  const proposalId = await proposal(plantId, uid, doc);
  const made = must(
    await api.createPurchaseOrder({
      customer: "לקוח ד דוגמה", orderNo: "73/051335", dueDate: day(25), spec: { requestedDate: due, customerPo: "0000023472" }, registerCustomer: false, mailProposalId: proposalId,
      lines: [{ itemCode: "BOX-1", description: "קופסה BOX-1", qty: 3000, unitPrice: "1.42", due: day(25) }, { itemCode: "BOX-2", description: "קופסה BOX-2", qty: 500, unitPrice: "2", due }],
    }),
  );
  const rows = await auditRows(plantId, made.orderCode);
  const pick = (lineNo: number, field: string) => rows.find((r) => r.line_no === lineNo && r.field === field);
  assert.deepEqual([pick(0, "dueDate")?.outcome, pick(0, "dueDate")?.read_value, pick(0, "dueDate")?.saved_value], ["changed", due, day(25)]);
  assert.deepEqual([pick(1, "unitPrice")?.outcome, pick(1, "unitPrice")?.read_value, pick(1, "unitPrice")?.saved_value], ["changed", "1.55", "1.42"]);
  assert.deepEqual([pick(0, "customerPo")?.outcome, pick(0, "customerPo")?.saved_value], ["filled", "0000023472"]);
  assert.equal(pick(1, "due")?.outcome, "changed");
  const touched = rows.filter((r) => r.outcome === "changed" || r.outcome === "filled").map((r) => `${r.line_no}.${r.field}`).sort();
  assert.deepEqual(touched, ["0.customerPo", "0.dueDate", "1.due", "1.unitPrice"], "everything else is as the reader gave it, or empty");
  for (const f of ["customer", "orderNo", "requestedDate"]) assert.equal(pick(0, f)?.outcome, "same", f);
  for (const f of ["itemCode", "description", "qty", "unitPrice", "due"]) assert.equal(pick(2, f)?.outcome, "same", `line 2 ${f}`);
  assert.deepEqual([rows[0]!.origin, rows[0]!.reader, rows[0]!.template, Number(rows[0]!.confidence), rows[0]!.created_by_name], ["mail", "template", "michlei-zahav", 1, "בעלים"]);
  assert.equal(((await raw(`select status from mail_proposals where id = $1`, [proposalId]))[0] as { status: string }).status, "approved", "the proposal is closed as before");

  // הזמנה שהוקלדה ביד, בלי מסמך: אין מה להשוות
  const before = (await auditRows(plantId)).length;
  must(await api.createPurchaseOrder({ customer: "לקוח ידני", orderNo: "MANUAL-1", dueDate: day(30), spec: {}, registerCustomer: false, lines: [{ itemCode: "X-1", description: "פריט", qty: 10, unitPrice: "1" }] }));
  assert.equal((await auditRows(plantId)).length, before);
});

test("a file dropped on the order screen: the read is kept on the server and only its id travels with the form; an id of another plant finds nothing; a failure in the audit never fails the save", async () => {
  const { plantId, uid } = await plant("מפעל יומן קובץ");
  const doc = read({ customer: "לקוח יג דוגמה", orderNo: "1738", lines: [line("126190", "15000", "1.55")], readBy: { source: "ai", template: "", checks: [], confidence: 0.8 } });
  const readId = await saveOrderRead(plantId, uid, doc, "1738.pdf");
  assert.ok(readId);
  assert.equal(await saveOrderRead(plantId, uid, read({}), "empty.pdf"), "", "a read with nothing in it is not kept");
  // לקוח יג 1738: נפתחה ב־1.42 במקום 1.55 שבמסמך
  const made = must(
    await api.createPurchaseOrder({ customer: "לקוח יג דוגמה", orderNo: "1738", dueDate: day(30), spec: {}, registerCustomer: false, readId, lines: [{ itemCode: "126190", description: "קופסה 126190", qty: 15000, unitPrice: "1.42" }] }),
  );
  const rows = await auditRows(plantId, made.orderCode);
  const price = rows.find((r) => r.line_no === 1 && r.field === "unitPrice");
  assert.deepEqual([price?.outcome, price?.read_value, price?.saved_value, price?.origin, price?.reader], ["changed", "1.55", "1.42", "file", "ai"]);
  assert.equal(rows.find((r) => r.field === "dueDate")?.outcome, "filled", "no date in the document, and another date than the default was typed");

  // מפעל אחר שולח את אותו מזהה: לא נמצא, ולא נכתב כלום
  const other = await plant("מפעל אחר ליומן");
  must(await api.createPurchaseOrder({ customer: "לקוח יג דוגמה", orderNo: "1738", dueDate: day(30), spec: {}, registerCustomer: false, readId, lines: [{ itemCode: "126190", description: "קופסה", qty: 15000, unitPrice: "1.42" }] }));
  assert.equal((await auditRows(other.plantId)).length, 0);

  // היומן עצמו נכשל (הטבלה לא זמינה): ההזמנה נפתחת כרגיל
  const again = await saveOrderRead(other.plantId, other.uid, read({ customer: "לקוח", orderNo: "FAIL-1", lines: [line("A", "5", "1")] }), "x.pdf");
  await raw(`alter table order_field_audit rename to order_field_audit_off`);
  try {
    const opened = await api.createPurchaseOrder({ customer: "לקוח", orderNo: "FAIL-1", dueDate: day(30), spec: {}, registerCustomer: false, readId: again, lines: [{ itemCode: "A", description: "פריט", qty: 5, unitPrice: "1" }] });
    assert.equal(opened.ok, true, opened.ok ? "" : opened.error);
  } finally {
    await raw(`alter table order_field_audit_off rename to order_field_audit`);
  }
  assert.equal(((await raw(`select count(*)::int as n from orders where plant_id = $1 and order_no = 'FAIL-1'`, [other.plantId]))[0] as { n: number }).n, 1);
});

test("the summary per customer and per field, and by who read: how often the reader was right, corrected, filled by hand or left empty — taken from the saved orders, for the plant only", async () => {
  const { plantId, uid } = await plant("מפעל סיכום שדות");
  const open = async (customer: string, orderNo: string, readPrice: string, savedPrice: string, reader: "ai" | "template") => {
    const doc = read({ customer, orderNo, dueDate: day(40), lines: [line("BOX-1", "1000", readPrice, { due: day(40) })], readBy: { source: reader, template: reader === "template" ? "custc" : "", checks: [], confidence: 1 } });
    const id = await proposal(plantId, uid, doc);
    must(await api.createPurchaseOrder({ customer, orderNo, dueDate: day(40), spec: { requestedDate: day(40) }, registerCustomer: false, mailProposalId: id, lines: [{ itemCode: "BOX-1", description: "קופסה BOX-1", qty: 1000, unitPrice: savedPrice, due: day(40) }] }));
  };
  await open("לקוח ג דוגמה", "PO263046", "0.78", "0.78", "template");
  await open("לקוח ג דוגמה", "PO263049", "0.41", "0.41", "template");
  await open("לקוח יג דוגמה", "1738", "1.55", "1.42", "ai");
  const other = await plant("מפעל שכן");
  asUser(uid);
  const report = must(await api.intakeReport({}));
  assert.equal(report.audit.orders, 3);
  const price = report.audit.fields.find((f) => f.field === "unitPrice")!;
  assert.deepEqual([price.same, price.changed, price.filled, price.empty], [2, 1, 0, 0]);
  assert.deepEqual(report.audit.customers.map((c) => [c.customer, c.orders]), [["לקוח ג דוגמה", 2], ["לקוח יג דוגמה", 1]]);
  const brody = report.audit.customers.find((c) => c.customer === "לקוח יג דוגמה")!.fields.find((f) => f.field === "unitPrice")!;
  assert.deepEqual([brody.same, brody.changed], [0, 1]);
  const byReader = Object.fromEntries(report.audit.readers.map((r) => [`${r.reader}:${r.template}`, r]));
  assert.equal(byReader["template:custc"]?.orders, 2);
  assert.equal(byReader["template:custc"]?.changed, 0);
  assert.deepEqual([byReader["ai:"]?.orders, byReader["ai:"]?.changed], [1, 1]);
  // מפעל אחר לא רואה כלום מזה
  asUser(other.uid);
  const theirs = must(await api.intakeReport({}));
  assert.deepEqual([theirs.audit.orders, theirs.audit.fields.length, theirs.digest.queue.pending], [0, 0, 0]);
});

/* ───────────── הסיכום היומי ───────────── */

const APP_PASS = "abcdefghijklmnop";
let aiMode: "ok" | "credit" = "ok";
const fakeAi: typeof fetch = async (_url, init) => {
  const req = JSON.parse(String(init?.body ?? "{}")) as { messages?: { content?: string | { type: string; text?: string }[] }[] };
  const content = req.messages?.[0]?.content;
  const texts = typeof content === "string" ? [content] : (content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "");
  if (aiMode === "credit") return new Response(JSON.stringify({ error: { message: "credit balance is too low" } }), { status: 402 });
  if (texts[0]?.startsWith("ענה במילה אחת")) return new Response(JSON.stringify({ choices: [{ message: { content: "כן" } }] }), { status: 200 });
  if (!texts[0]?.startsWith("אתה מסנן")) return new Response("reader not available in tests", { status: 500 });
  const mail = texts.slice(1).join("\n");
  const orderNo = mail.match(/PO-[\w-]+/)?.[0] ?? "";
  const answer = orderNo ? { isOrder: true, reason: "הזמנת רכש מלקוח", customer: "לקוח ד דוגמה", orderNo, items: [{ item: "BOX-1", qty: "3000" }] } : { isOrder: false, reason: "לא הזמנה", customer: "", orderNo: "", items: [] };
  return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) } }] }), { status: 200, headers: { "Content-Type": "application/json" } });
};

function fakeInbox() {
  const inbox = new Map<number, Buffer>();
  let next = 1;
  const add = (messageId: string, subject: string, body: string, from = "Buyer <user76@example.com>") => {
    inbox.set(next++, Buffer.from([`Message-ID: <${messageId}>`, `From: ${from}`, `Subject: ${subject}`, "MIME-Version: 1.0", "Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: base64", "", Buffer.from(body).toString("base64"), ""].join("\r\n")));
  };
  const client: InboxClient = {
    uidValidity: 7,
    listNew: async (after, limit) => [...inbox.keys()].filter((u) => u > after).sort((a, b) => a - b).slice(0, limit),
    fetch: async (uid) => inbox.get(uid) ?? Promise.reject(new Error("no message")),
    label: async () => undefined,
    findUid: async () => null,
    trash: async () => undefined,
    close: async () => undefined,
  };
  setInboxOpener(async () => client);
  return { add };
}

test("the daily digest by Israel's calendar: real pulls (an order, a filtered mail, a repeat, an AI-down failure) and a seeded history — a mail at 00:30 belongs to the Israeli day that just began and one at 23:30 to the day that is ending; the queue says how long its oldest item has waited", async () => {
  const { plantId, uid } = await plant("מפעל סיכום יומי");
  const saved = { fetch: globalThis.fetch };
  setGateFetcher(fakeAi);
  globalThis.fetch = fakeAi;
  const box = fakeInbox();
  try {
    must(await api.connectGmail({ address: "user4@example.com", password: APP_PASS }));
    const due = () => raw(`update mailboxes set last_pull_at = now() - interval '2 hours', pull_started_at = null where plant_id = $1`, [plantId]);
    const today = lastDays(1)[0]!;
    // יום הסיכום לא מתחלף באמצע: כל מה שהמשיכות רושמות עכשיו נרשם כתחילת היום הזה
    const pin = async () => {
      const at = israelInstant(today, 9 * 60).toISOString();
      for (const table of ["mail_events", "mail_messages", "mail_proposals"]) await raw(`update ${table} set created_at = $2::timestamptz where plant_id = $1 and created_at > now() - interval '10 minutes'`, [plantId, at]);
    };

    // משיכה 1: הזמנה, הזמנת רכש שלנו לספק (כלל, בלי AI), ואותה הזמנה שוב מתיבה אחרת
    aiMode = "ok";
    box.add("o1@client", "הזמנה PO-9001", "הזמנה PO-9001 · 3000 קופסאות BOX-1");
    box.add("p1@us", "נייר דוגמה - הזמנת רכש 14352 מאות הזהב תעשיות אריזות", "מצורף", "the former IT person <user46@example.com>");
    box.add("o1-again@client", "FW: הזמנה PO-9001", "הזמנה PO-9001 · 3000 קופסאות BOX-1", "Office <user18@example.com>");
    const first = must(await api.pullGmailNow());
    assert.deepEqual([first.saved, first.notOrders, first.duplicates, first.failed], [1, 1, 1, 0]);
    // משיכה 2: ה־AI לא זמין (נגמר הקרדיט) — המייל מחכה, והמשיכה נרשמת כנכשלה
    aiMode = "credit";
    box.add("o2@client", "הזמנה PO-9002", "הזמנה PO-9002 · 500 קופסאות BOX-1");
    await due();
    const second = must(await api.pullGmailNow());
    assert.equal(second.failed, 1);
    await pin();

    // היסטוריה: אתמול ב־23:30 ו־היום ב־00:30 (שעון ישראל), והצעה ישנה שמחכה 5 ימים
    const mailboxId = ((await raw(`select id from mailboxes where plant_id = $1 and source = 'gmail'`, [plantId]))[0] as { id: string }).id;
    const yesterday = lastDays(2)[1]!;
    const seed = async (key: string, at: Date, state: "processed" | "skipped", reason = "") => {
      const id = crypto.randomUUID();
      await raw(
        `insert into mail_messages (id, plant_id, mailbox_id, graph_id, internet_message_id, from_address, subject, excerpt, state, skip_reason, received_at, created_at)
         values ($1, $2, $3, $4, $4, 'user76@example.com', $4, '', $5, $6, $7::timestamptz, $7::timestamptz)`,
        [id, plantId, mailboxId, key, state, reason, at.toISOString()],
      );
      return id;
    };
    await seed("late-2330", israelInstant(yesterday, 23 * 60 + 30), "skipped", "not_order: דוח הזמנות פתוחות");
    await seed("early-0030", israelInstant(today, 30), "skipped", "not_order: לא נבדק — נכשל 3 פעמים (שגיאה). לבדיקה ידנית");
    await raw(`insert into mail_catalog (id, plant_id, message_key, category) values ($1, $2, 'late-2330', 'open_orders_report')`, [crypto.randomUUID(), plantId]);
    const oldAt = new Date(Date.now() - 5 * 86_400_000 - 3_600_000);
    const oldMail = await seed("old-pending", oldAt, "processed");
    await raw(`insert into mail_proposals (id, plant_id, message_id, kind, summary, payload, status, created_at) values ($1, $2, $3, 'update', 'עדכון ישן', '{}', 'blocked', $4::timestamptz)`, [crypto.randomUUID(), plantId, oldMail, oldAt.toISOString()]);
    // אתמול נדחתה הצעה אחת
    const rejectedMail = await seed("rejected-1", israelInstant(yesterday, 10 * 60), "processed");
    await raw(
      `insert into mail_proposals (id, plant_id, message_id, kind, summary, payload, status, created_at, decided_at) values ($1, $2, $3, 'new_order', 'נדחתה', '{}', 'rejected', $4::timestamptz, $5::timestamptz)`,
      [crypto.randomUUID(), plantId, rejectedMail, israelInstant(yesterday, 10 * 60).toISOString(), israelInstant(yesterday, 11 * 60).toISOString()],
    );

    asUser(uid);
    const digest = must(await api.intakeReport({ days: 7 })).digest;
    assert.equal(digest.days.length, 7);
    assert.equal(digest.today, today);
    const d0 = digest.days[0]!;
    assert.equal(d0.day, today);
    assert.deepEqual([d0.pulls, d0.pullsFailed, d0.aiDownPulls, d0.failed], [2, 1, 1, 1], "two pulls today, one of them without the AI, one mail failed");
    assert.deepEqual([d0.ordersIn, d0.notOrders, d0.unchecked, d0.duplicates], [1, 1, 1, 1]);
    assert.equal(d0.mails, 3, "the order, the filtered mail and the 00:30 mail; the repeat and the waiting mail are not rows");
    assert.deepEqual(d0.proposals, { new_order: 1 });
    assert.deepEqual(d0.notOrderBy, { supplier_po: 1 }, "our own purchase order, by the mail catalog");
    const d1 = digest.days[1]!;
    assert.equal(d1.day, yesterday);
    assert.deepEqual([d1.mails, d1.notOrders, d1.ordersIn, d1.rejected, d1.approved], [2, 1, 1, 1, 0], "the 23:30 mail is yesterday's");
    assert.deepEqual(d1.notOrderBy, { open_orders_report: 1 });
    assert.deepEqual(d1.proposals, { new_order: 1 });
    assert.deepEqual([digest.queue.pending, digest.queue.blocked, digest.queue.oldestDays], [1, 1, 5]);
    assert.deepEqual(digest.queue.byKind, { new_order: 1, update: 1 });

    // בלי מסד: אותו חישוב ישירות, ליום אחד בלבד — האתמול לא נכנס
    const one = await intakeDigest(plantId, 1);
    assert.deepEqual([one.days.length, one.days[0]!.mails], [1, 3]);
  } finally {
    setInboxOpener(null);
    setGateFetcher(null);
    globalThis.fetch = saved.fetch;
    aiMode = "ok";
  }
});

/** תבנית לדוגמה (כמו ב־po-templates.test.ts): "ACME ORDER <no>", שורות "ITEM <code> QTY <n> PRICE <p>" */
const acme: PoTemplate = {
  id: "acme",
  name: "אקמה",
  taxIds: ["519000129"],
  match: (doc) => /ACME ORDER/.test(doc.text),
  parse: (doc) => {
    const lines = [...doc.text.matchAll(/ITEM (\S+) QTY ([\d,]+) PRICE ([\d.]+)/g)].map((m) => line(m[1]!, m[2]!.replace(/,/g, ""), m[3]!));
    return lines.length ? read({ customer: "Acme", taxId: "519000129", orderNo: /ACME ORDER (\S+)/.exec(doc.text)?.[1] ?? "", lines }) : null;
  },
};

test("the whole way for a dropped file: the reader's stream ends with the id of the read it kept, the save sends only that id, and the audit says a template read it and which field the person changed", async () => {
  const { plantId } = await plant("מפעל קובץ עד יומן");
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  ["ACME ORDER 4411", "Company ID 519000129", "ITEM BOX-1 QTY 2,000 PRICE 1.5", "ITEM BOX-2 QTY 500 PRICE 2"].forEach((text, i) => page.drawText(text, { x: 40, y: 800 - i * 18, size: 11, font }));
  const data = Buffer.from(await doc.save()).toString("base64");
  setTestTemplates([acme]);
  let readId = "";
  try {
    const res = (await api.readOrderStream({ name: "po.pdf", mime: "application/pdf", data })) as unknown as Response;
    const events = (await res.text()).split("\n").filter(Boolean).map((l) => JSON.parse(l) as { type: string; readId?: string; pulled?: PulledOrder });
    const done = events.find((e) => e.type === "done");
    assert.ok(done, JSON.stringify(events.map((e) => e.type)));
    assert.equal(done.pulled?.orderNo, "4411");
    readId = done.readId ?? "";
  } finally {
    setTestTemplates(null);
  }
  assert.ok(readId, "the done event carries the id of the kept read");
  const kept = (await raw(`select file_name from order_read_snapshots where id = $1 and plant_id = $2`, [readId, plantId])) as { file_name: string }[];
  assert.equal(kept[0]?.file_name, "po.pdf");
  // אדם תיקן כמות אחת, והשאר נשאר כמו שנקרא
  const made = must(
    await api.createPurchaseOrder({
      customer: "Acme", taxId: "519000129", orderNo: "4411", dueDate: businessDue(), spec: {}, registerCustomer: false, readId,
      lines: [{ itemCode: "BOX-1", description: "קופסה BOX-1", qty: 2500, unitPrice: "1.5", due: businessDue() }, { itemCode: "BOX-2", description: "קופסה BOX-2", qty: 500, unitPrice: "2", due: businessDue() }],
    }),
  );
  const rows = await auditRows(plantId, made.orderCode);
  assert.deepEqual(rows.filter((r) => r.outcome === "changed").map((r) => [r.line_no, r.field, r.read_value, r.saved_value]), [[1, "qty", "2000", "2500"]]);
  assert.deepEqual([rows[0]!.origin, rows[0]!.reader, rows[0]!.template], ["file", "template", "acme"]);
  assert.equal(rows.find((r) => r.field === "dueDate")?.outcome, "empty", "no date in the document, and the default stayed");
});
