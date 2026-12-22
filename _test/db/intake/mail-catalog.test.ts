// קטלוג הדואר (בעלים 18.11.2026): כל מייל נקלט פעם אחת (שורה אחת לכל Message-ID), מנוע כללים אחד קובע מה הוא,
// וכל חלק במערכת מקבל רק את הסוגים שלו עם מה שכבר חולץ. הכללים הקבועים קודם; מה שה־AI ענה בניתוב הוא רק קלט נוסף.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { catalogMail, docNumbers, type CatalogInput } from "@/lib/mes/mail/catalog/engine.server";
import { catalogIncoming, catalogOrders, correctCatalog, listCatalog, onMail, type CatalogEntry } from "@/lib/mes/mail/catalog/catalog.server";
import { consumersOf, MAIL_CATEGORIES } from "@/lib/mes/mail/catalog/categories";
import type { RouteDecision } from "@/lib/mes/mail/route.server";
import type { PulledOrder } from "@/lib/mes/po-read";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

async function plant(name: string) {
  const uid = `mc-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  return must(await api.bootstrap({ plantName: name })).plantId;
}

const OUR_PO =
  "הזמנת רכש 14352 תאריך 1 מחסן 08/10/2026 מפתח 20169 מזהה 97880 נייר דוגמה בע\"מ ת.ד. 414 מודיעין לכבוד " +
  "ע.מ / ח.פ. ספק: 519000152 הז' ספק MIT1423 דפי הפרדה 6,000 1.30 7,800.00 אות הזהב תעשיות אריזות ודפוס בע\"מ " +
  "יש להודיע על כך מיידית למזמין. נא לציין את מספר הזמנת הרכש של \"אות הזהב\"";

const mail = (over: Partial<CatalogInput>): CatalogInput => ({ from: "user133@example.com", subject: "", body: "", files: [], texts: [], route: null, ...over });
const pdf = (name: string, size = 120_000) => ({ name, mime: "application/pdf", size });
const notOrder = (reason: string, docType = "", role = ""): CatalogInput["route"] => ({ decision: "not_order", reason, role, verdict: docType ? { by: "xai", docType } : null });

test("the fixed rules decide first, each with its rule id: system mail, our own documents by subject, the document's direction from its text, order confirmation, die thread, graphics files", () => {
  const sys = catalogMail(mail({ from: "user77@example.com", subject: "Security alert" }));
  assert.deepEqual([sys.category, sys.rule, sys.by], ["system", "system-mail", "rule"]);

  // חשבשבת: "<ספק> - הזמנת רכש 14352 מאות הזהב…" (הצעה 00cbb127 בתור)
  const po = catalogMail(mail({ from: "user46@example.com", subject: "FW: נייר דוגמה - הזמנת רכש 14352 מאות הזהב תעשיות אריזות ודפוס" }));
  assert.deepEqual([po.category, po.rule], ["supplier_po", "our-outgoing-subject"]);
  const note = catalogMail(mail({ subject: "תעודת משלוח M00017/26 מאות הזהב · לקוח דוגמה" }));
  assert.equal(note.category, "delivery_note");
  const inv = catalogMail(mail({ subject: "חשבונית מס 26001234 מאות הזהב תעשיות" }));
  assert.equal(inv.category, "invoice");

  // הנושא לא אומר, אבל הקובץ הוא הזמנת רכש שלנו לספק
  const poFile = catalogMail(mail({ from: "user46@example.com", subject: "הזמנה", files: [pdf("po.pdf")], texts: [OUR_PO] }));
  assert.deepEqual([poFile.category, poFile.rule], ["supplier_po", "document-direction"]);

  const conf = catalogMail(mail({ from: "user134@example.com", subject: "אישור הזמנה 88123", files: [pdf("OrderConfirmation_88123.pdf")], route: notOrder("אישור הזמנה של ספק", "", "supplier") }));
  assert.deepEqual([conf.category, conf.rule], ["supplier_confirmation", "gate-pre-rule"]);
  // בלי מספר ובלי קובץ: הכלל הוותיק של "אישור הזמנה" ממי שאינו לקוח בלבד
  const bare = catalogMail(mail({ from: "user134@example.com", subject: "אישור הזמנה", route: notOrder("אישור הזמנה של ספק", "", "supplier") }));
  assert.deepEqual([bare.category, bare.rule], ["supplier_confirmation", "order-confirmation"]);

  const die = catalogMail(mail({ from: "user84@example.com", subject: "DOT167178", dieThread: true }));
  assert.equal(die.category, "die");

  const art = catalogMail(mail({ subject: "קבצים לעבודה", files: [{ name: "box_1UP.ai", mime: "application/postscript", size: 9_000_000 }, { name: "image001.png", mime: "image/png", size: 4000 }] }));
  assert.deepEqual([art.category, art.rule], ["graphics", "graphics-files"]);
  // גרפיקה יחד עם PDF של הזמנה (לקוח ד 73/051340) — לא "גרפיקה"
  const both = catalogMail(mail({ subject: "הזמנה", files: [{ name: "art.ai", mime: "", size: 19_900_000 }, pdf("order.pdf")] }));
  assert.notEqual(both.category, "graphics");
});

test("what intake decided is what the catalog says: an order is a customer order (an update when its number already exists), also when a rule or the AI decided it", () => {
  const route: CatalogInput["route"] = { decision: "order", reason: "הזמנת ייצור של לקוח ד מאות הזהב כספק (73/051335)", role: "customer", verdict: { by: "rule", docType: "customer_order" } };
  const erp = catalogMail(mail({ from: "user135@example.com", subject: "FW: NextERP : הזמנת יצור מספק No 73/051335 : אות הזהב", route }));
  assert.deepEqual([erp.category, erp.rule, erp.by], ["customer_order", "intake-order", "rule"]);
  const ai = catalogMail(mail({ subject: "הזמנת טובין:5375", route: { decision: "order", reason: "זוהתה הזמנה", role: "customer", verdict: { by: "xai", docType: "customer_order" } } }));
  assert.deepEqual([ai.category, ai.by], ["customer_order", "ai"]);
  const update = catalogMail(mail({ subject: "הזמנה ועדכון לגבי ברקוד", route, orderUpdate: true }));
  assert.equal(update.category, "order_update");
  // הזמנה שהנושא שלה נראה כמו מסמך שלנו (לקוח ענה לתעודה וצירף הזמנה חדשה) נשארת הזמנה
  const reply = catalogMail(mail({ subject: "RE: תעודת משלוח M00017/26 מאות הזהב · לקוח", route }));
  assert.equal(reply.category, "customer_order");
});

test("no fixed rule: the AI's document type from routing, refined by the words in the subject and file names; otherwise 'other'", () => {
  assert.equal(catalogMail(mail({ subject: "PO 4411", route: notOrder("הזמנה שלנו לספק", "our_purchase_order") })).category, "supplier_po");
  assert.equal(catalogMail(mail({ subject: "מסמכים", files: [pdf("PKL_80300.pdf")], route: notOrder("מסמך של ספק", "supplier_document") })).category, "delivery_note");
  assert.equal(catalogMail(mail({ subject: "Invoice 5521", route: notOrder("מסמך של ספק", "supplier_document") })).category, "invoice");
  assert.equal(catalogMail(mail({ subject: "הצעת מחיר לקרטון", route: notOrder("מסמך של ספק", "supplier_document") })).category, "quote");
  assert.equal(catalogMail(mail({ subject: "בהמשך לשיחה", route: notOrder("מסמך של ספק", "supplier_document") })).category, "supplier_confirmation");
  const other = catalogMail(mail({ subject: "שאלה על סטטוס", route: notOrder("נושא אחר", "other_topic") }));
  assert.deepEqual([other.category, other.by], ["other", "ai"]);
  assert.equal(catalogMail(mail({ subject: "שלום" })).category, "other");
});

test("document numbers are taken once from the subject and the body: the customer's order numbers, and our own outgoing document", () => {
  assert.deepEqual(docNumbers("FW: NextERP : הזמנת יצור מספק No 73/051335 : אות הזהב", ""), [{ kind: "order", no: "73/051335" }]);
  assert.deepEqual(docNumbers("הזמנת טובין:5375 - לקוח ב", ""), [{ kind: "order", no: "5375" }]);
  assert.deepEqual(docNumbers("נייר דוגמה - הזמנת רכש 14352 מאות הזהב", ""), [{ kind: "our_doc", no: "14352" }]);
  assert.deepEqual(docNumbers("הזמנות", "מצורפות PO154156 ו-PO154157"), [{ kind: "order", no: "PO154156" }, { kind: "order", no: "PO154157" }]);
});

test("every category has a known place: each consumer lists only real categories, and order mail goes to order intake", () => {
  for (const c of MAIL_CATEGORIES) for (const who of consumersOf(c)) assert.ok(who);
  assert.deepEqual(consumersOf("customer_order"), ["order_intake"]);
  assert.deepEqual(consumersOf("supplier_po"), ["purchasing"]);
  assert.deepEqual(consumersOf("die"), ["prepress"]);
  assert.deepEqual(consumersOf("invoice"), ["accounting"]);
  assert.deepEqual(consumersOf("delivery_note"), ["logistics"]);
  assert.deepEqual(consumersOf("other"), []);
});

const routeOrder: RouteDecision = {
  decision: "order", reason: "זוהתה הזמנה", sender: "user136@example.com", partner: { id: "p1", name: "לקוח ג דוגמה", role: "customer" }, role: "customer", question: "topic",
  verdict: { isOrder: true, reason: "זוהתה הזמנה", customer: "לקוח ג", orderNo: "PO263046", items: [], by: "xai", docType: "customer_order" }, learned: [],
};

test("one mail, one row: the same Message-ID again updates the row and never adds one; what was read from the order files stays in the facts", async () => {
  const p = await plant("מפעל קטלוג 1");
  const input = {
    from: "user46@example.com",
    subject: "FW: הזמנת רכש מספר PO263046",
    body: "---------- Forwarded message ---------\nFrom: Buyer <user136@example.com>\nמצורפת הזמנה",
    receivedAt: new Date("2026-11-15T08:00:00Z"),
    files: [pdf("p26304600622.pdf"), { name: "image001.jpg", mime: "image/jpeg", size: 3000 }],
    texts: ["הזמנת רכש מספר PO263046 ח.פ. 519000053 לקוח ג"],
  };
  const first = await catalogIncoming(p, "<m1@mail>", input, routeOrder);
  assert.equal(first.category, "customer_order");
  assert.equal(first.facts.sender, "user136@example.com", "the original sender of a mail forwarded from our own box");
  assert.equal(first.facts.forwarded, true);
  assert.deepEqual(first.facts.taxIds, ["519000053"]);
  assert.deepEqual(first.facts.files.map((f) => f.kind), ["pdf", "signature"]);
  assert.ok(first.facts.docNumbers.some((d) => d.no === "PO263046"));

  const order = { customer: "לקוח ג בע\"מ", taxId: "519000053", orderNo: "PO263046", dueDate: "2026-11-18", lines: [{}, {}], customerPo: "", currency: "" } as unknown as PulledOrder;
  await catalogOrders(p, "<m1@mail>", [{ order, file: "p26304600622.pdf", error: "" }]);
  const again = await catalogIncoming(p, "<m1@mail>", input, routeOrder);
  assert.deepEqual(again.facts.orders, [{ file: "p26304600622.pdf", customer: "לקוח ג בע\"מ", taxId: "519000053", orderNo: "PO263046", customerPo: "", lines: 2, due: "2026-11-18", currency: "", error: "" }]);

  const rows = await raw(`select count(*)::int as n from mail_catalog where plant_id = $1`, [p]);
  assert.equal((rows[0] as { n: number }).n, 1);
  const listed = await listCatalog(p);
  assert.equal(listed.items.length, 1);
  assert.deepEqual(listed.counts, { customer_order: 1 });
});

test("a part of the system gets only its own categories, with the facts and not the raw mail; a sold module gets them only while it is on; one that fails stops nothing", async () => {
  const p = await plant("מפעל קטלוג 2");
  const got: Record<string, CatalogEntry[]> = { order_intake: [], purchasing: [] };
  const off = [
    onMail("order_intake", (e) => void got.order_intake!.push(e)),
    onMail("purchasing", (e) => void got.purchasing!.push(e)),
    onMail("order_intake", () => {
      throw new Error("handler broke");
    }),
  ];
  try {
    const base = { from: "user53@example.com", body: "", files: [], texts: [] };
    await catalogIncoming(p, "<o1@mail>", { ...base, subject: "הזמנה 5375" }, routeOrder);
    assert.equal(got.order_intake!.length, 1, "the failing handler did not stop the other, nor the catalog");
    assert.equal(got.order_intake![0]!.category, "customer_order");
    assert.ok(!("body" in got.order_intake![0]!), "the entry carries facts, not the mail body");

    // רכש הוא מודול: כבוי במפעל — לא מקבל
    await catalogIncoming(p, "<s1@mail>", { ...base, subject: "נייר דוגמה - הזמנת רכש 14352 מאות הזהב" }, null);
    assert.equal(got.purchasing!.length, 0);
    await raw(`insert into plant_modules (plant_id, module_id, enabled) values ($1, 'purchasing', true)`, [p]);
    await catalogIncoming(p, "<s2@mail>", { ...base, subject: "נייר דוגמה - הזמנת רכש 14357 מאות הזהב" }, null);
    assert.deepEqual(got.purchasing!.map((e) => [e.category, e.facts.docNumbers[0]?.no]), [["supplier_po", "14357"]]);
    assert.equal(got.order_intake!.length, 1, "order intake did not get the purchase order");
  } finally {
    for (const stop of off) stop();
  }
});

test("a person's correction is kept beside the engine's decision and wins from then on: in the list, in the counts and in what is delivered", async () => {
  const p = await plant("מפעל קטלוג 3");
  await catalogIncoming(p, "<c1@mail>", { from: "user137@example.com", subject: "בהמשך לשיחה", body: "", files: [], texts: [] }, null);
  assert.equal((await listCatalog(p)).counts.other, 1);
  const got: CatalogEntry[] = [];
  const stop = onMail("accounting", (e) => void got.push(e));
  try {
    const fixed = must(await api.correctMailCatalog({ messageKey: "<c1@mail>", category: "invoice" }));
    assert.deepEqual([fixed.category, fixed.corrected], ["other", "invoice"]);
    assert.equal(got.length, 1, "accounting got the mail once it was corrected to an invoice");
    const view = must(await api.listMailCatalog({ category: "invoice" }));
    assert.equal(view.items.length, 1);
    assert.deepEqual(view.counts, { invoice: 1 });
    // המנוע רץ שוב על אותו מייל: התיקון נשאר
    await catalogIncoming(p, "<c1@mail>", { from: "user137@example.com", subject: "בהמשך לשיחה", body: "", files: [], texts: [] }, null);
    assert.equal((await listCatalog(p, { category: "invoice" })).items.length, 1);
    assert.equal(await correctCatalog(p, "<none@mail>", "quote", "מנהל"), null);
  } finally {
    stop();
  }
});

test("the gate's hard rules give the exact kind in the catalog: open-orders report, graphics approval, quote, packing list, recall; a reply on an order that has a job is 'other'", () => {
  const closed = (reason: string): CatalogInput["route"] => ({ decision: "not_order", reason, role: "customer", verdict: { by: "rule", docType: "other_topic" } });
  const open = catalogMail(mail({ subject: "OPEN ORDERS INQUIRY", route: closed("דוח הזמנות פתוחות") }));
  assert.deepEqual([open.category, open.rule, open.by], ["open_orders_report", "gate-pre-rule", "rule"]);
  assert.equal(catalogMail(mail({ subject: "RE: GRAPHIC APPROVAL - box 12", route: closed("אישור גרפיקה") })).category, "graphics");
  assert.equal(catalogMail(mail({ subject: "הצעת מחיר 2165", route: closed("הצעת מחיר") })).category, "quote");
  assert.equal(catalogMail(mail({ subject: "documents", files: [pdf("PKL_80300.pdf")], route: closed("Packing List") })).category, "delivery_note");
  assert.equal(catalogMail(mail({ subject: "Recall: הזמנה 5371", route: closed("ביטול שליחה") })).category, "system");
  assert.equal(catalogMail(mail({ subject: "מוכן למשלוח - הזמנה 22505", route: closed("סטטוס") })).category, "other");
  // קורא הקובץ קבע שהקובץ הוא הזמנת רכש שלנו לספק, אחרי שהשער אמר "הזמנה"
  const read = catalogMail(mail({ subject: "הזמנה", files: [pdf("scan.pdf")], route: { decision: "not_order", reason: "זו הזמנת רכש של אות הזהב לספק", role: "", verdict: { by: "rule", docType: "our_purchase_order" } } }));
  assert.deepEqual([read.category, read.rule], ["supplier_po", "document-type"]);
});
