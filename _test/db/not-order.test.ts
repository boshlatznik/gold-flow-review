// לא כל קובץ שמגיע הוא הזמנה של לקוח: הזמנת רכש שלנו לספק (חשבשבת — "ח.פ. ספק" של חברה אחרת, "הזמנת הרכש של אות הזהב"),
// ואישור הזמנה של ספק אלינו ("לכבוד: אות הזהב"). הכיוון קובע, לא החברה — לקוח א היא לקוח (שולחת לנו הזמנות) וגם ספק.
// בסריקה (אין טקסט) — ה־AI מחזיר docType, וכל מה שאינו customer_order נעצר עם הסיבה.
import assert from "node:assert/strict";
import { test } from "node:test";
import { docTypeReason, notCustomerOrder } from "@/lib/mes/po-read";
import { applyScan } from "@/lib/mes/scan-read";

// כמו הזמנת רכש מחשבשבת שלנו לספק (14352 לאריז, 14357 ללקוח א): הספק תחת "לכבוד", ח.פ. ספק שלו, החתימה שלנו
const OUR_PO =
  "12:02 הזמנת רכש 14352 תאריך 1 מחסן 08/10/2026 מפתח 20169 מזהה 97880 ספק דוגמה בע\"מ ת.ד. 414 מודיעין לכבוד מס': " +
  "ע.מ / ח.פ. ספק: 510000001 הז' ספק 08-8500000 טלפון: מפתח פריט שם פריט כמות מחיר יח סה\"כ MIT1423 דפי הפרדה 6,000 1.30 7,800.00 " +
  "אות הזהב תעשיות אריזות ודפוס בע\"מ נא לאשר בפקס או במייל את פרטי ההזמנה ומועד אספקה. ככל שיש אי בהירות ו/או טעות, יש להודיע על כך מיידית למזמין. " +
  "למניעת עיכובים בתשלום, נא לציין ע\"ג חשבונית החיוב את מספר הזמנת הרכש של \"אות הזהב\" רח' דגניה 20 נתניה B.N. 51-900003-8 .פ.ח הופק ע\"י חשבשבת";

// כמו אישור הזמנה של ספק (ג'לקוח לב p3708401186): הספק בכותרת, "לכבוד: אות הזהב", מספר אישור לפני הכותרת (סדר חזותי)
const SUPPLIER_CONFIRMATION =
  "web site: supplier.example | ספק דוגמה בע\"מ 1987 עוסק מורשה: 510000002 תאריך ההזמנה: 12/10/26 " +
  "לכבוד: אות הזהב בע\"מ 22 דרך דגניה 13166 ת.ד. 4237661 נתניה O2606852 אישור הזמנה מספר סה\"כ מחיר מחיר ליחידה כמות " +
  "1,391.25 USD 113.8500 יח' 4.00 פוליפרופילן מט טרמי ללמינציה BPTM025S0690";

// הזמנה של לקוח אלינו: אנחנו הספק ("ספק: אות הזהב", ח.פ. ספק שלנו) — הזמנה רגילה
const CUSTOMER_PO =
  "הזמנת רכש 660080 לקוח דוגמה בע\"מ ח.פ. 520000003 לכבוד: אות הזהב תעשיות אריזות ודפוס בע\"מ ח.פ. ספק: 519000038 הז' ספק 1234 " +
  "מק\"ט 67066002 כמות 2 מחיר 757.00 סה\"כ 1514.00 יש להודיע על כך מיידית למזמין";

test("our own purchase order to a supplier (Hashavshevet, 'ח.פ. ספק' of another company) is not a customer order — said with its number", () => {
  assert.equal(notCustomerOrder(OUR_PO), "זו הזמנת רכש של אות הזהב לספק (14352), לא הזמנה של לקוח");
});

test("a supplier's order confirmation addressed to אות הזהב is not a customer order", () => {
  assert.equal(notCustomerOrder(SUPPLIER_CONFIRMATION), "זה אישור הזמנה של ספק לאות הזהב (O2606852), לא הזמנה של לקוח");
});

test("a customer's purchase order to us (we are the supplier, our tax id under 'ח.פ. ספק') is still an order; our delivery note is still refused", () => {
  assert.equal(notCustomerOrder(CUSTOMER_PO), "");
  assert.match(notCustomerOrder("user33@example.com תעודת משלוח M00001/26 לכבוד לקוח"), /תעודת משלוח של אות הזהב \(M00001\/26\)/);
});

test("a scan: the AI says what the document is (docType); anything but a customer order is stopped with the reason", () => {
  const ours = applyScan(JSON.stringify({ docType: "our_purchase_order", customer: "ספק טז", orderNo: "951709", lines: [] }));
  assert.equal(ours?.docType, "our_purchase_order");
  assert.match(docTypeReason(ours?.docType), /הזמנת רכש של אות הזהב לספק/);
  assert.match(docTypeReason(applyScan(JSON.stringify({ docType: "supplier_document", customer: "Supplierx" }))?.docType), /מסמך של ספק/);
  assert.equal(docTypeReason(applyScan(JSON.stringify({ docType: "not_order" }))?.docType), "זה לא מסמך הזמנה");
  const order = applyScan(JSON.stringify({ docType: "customer_order", customer: "לקוח", orderNo: "5335", lines: [] }));
  assert.equal(order?.docType, undefined, "a customer order carries no docType");
  assert.equal(docTypeReason(order?.docType), "");
});

test("found in the live comparison: a forwarded mail's header line ('נושא:', 'מאת: … <address>') and Hashavshevet's warehouse label ('1 מחסן') are not the customer; mirrored parentheses from Hebrew PDF text are put back", async () => {
  const { pullPurchaseOrder, fixMirroredParens } = await import("@/lib/mes/po-read");
  assert.equal(pullPurchaseOrder("נושא: Security alert\nGoogle").customer, "");
  assert.ok(!/מאת|@/.test(pullPurchaseOrder("מאת: Michal Attias <user34@example.com>\nנשלח: יום שני\nהזמנות פתוחות").customer));
  assert.equal(pullPurchaseOrder("1 מחסן\nלקוח ז CUSTG\nהזמנת רכש 14354").customer, "לקוח ז CUSTG");
  assert.equal(fixMirroredParens("ג'לקוח לב עיבוד מוצרי פילמטכניקה )1987( בע\"מ"), "ג'לקוח לב עיבוד מוצרי פילמטכניקה (1987) בע\"מ");
  assert.equal(fixMirroredParens("לקוח ט )1989()ר\"ג( בע\"מ"), "לקוח ט (1989)(ר\"ג) בע\"מ");
  assert.equal(fixMirroredParens("לקוח ט (1989)(ר\"ג) בע\"מ"), "לקוח ט (1989)(ר\"ג) בע\"מ", "correct ones stay");
  assert.equal(applyScan(JSON.stringify({ customer: "ספק )1987( בע\"מ", lines: [] }))?.customer, "ספק (1987) בע\"מ", "also in what the AI read");
});

test("an existing customer written differently in the order ('תעשיות תמרוקים - שיק 1989 בע\"מ') is the customer card 'תעשיות תמרוקים שיק בע\"מ' — not a new customer; two cards that fit — no guess", async () => {
  const { existingCustomerFor, companyCore } = await import("@/lib/mes/rules/name-match");
  const cards = [{ name: "תעשיות תמרוקים שיק בע\"מ" }, { name: "תעשיות לקוח לח בע\"מ" }, { name: "לקוח כ אלקטרוניקה בע\"מ" }];
  assert.equal(companyCore("תעשיות תמרוקים - שיק 1989 בע\"מ"), "תעשיות תמרוקים שיק");
  assert.equal(existingCustomerFor("תעשיות תמרוקים - שיק 1989 בע\"מ", cards)?.name, "תעשיות תמרוקים שיק בע\"מ");
  assert.equal(existingCustomerFor("שיק תעשיות תמרוקים", cards)?.name, "תעשיות תמרוקים שיק בע\"מ", "word order");
  assert.equal(existingCustomerFor("Custt Electronics Ltd", cards)?.name, "לקוח כ אלקטרוניקה בע\"מ", "English to the Hebrew card, as before");
  assert.equal(existingCustomerFor("תעשיות", cards), null, "one word fits two cards — no guess");
  assert.equal(existingCustomerFor("לקוח חדש לגמרי", cards), null);
});
