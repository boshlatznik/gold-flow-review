// תוכנית קליטת ההזמנות P1-3 (18.11.2026): כללים קשיחים לפני ה־AI בשער ההזמנות. כל כלל הוא טעות אמיתית מהתור
// (מזהי ההצעות מהבדיקה בסוגריים). הנושאים בנויים מהתבניות שצוטטו בתוכנית — הנוסח המלא של המיילים לא נמצא במכונה הזו.
// ולצידם: הזמנות אמיתיות שחייבות להמשיך לעבור (NextERP של לקוח ד, "הזמנת טובין:5327", FW של לקוח עם PDF חדש).
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { docTypeReason, notCustomerOrder } from "@/lib/mes/po-read";
import { GMAIL_LABEL, setInboxOpener, type InboxClient } from "@/lib/mes/mail/gmail.server";
import { setGateFetcher } from "@/lib/mes/mail/order-gate.server";
import { routeMail } from "@/lib/mes/mail/route.server";
import { notePartner } from "@/lib/mes/mail/partners.server";
import { draftsDocType, preRule, subjectOrderNos, threadOnExistingOrder } from "@/lib/mes/mail/pre-rules";
import { regatePreview } from "@/lib/mes/mail/pre-rules.server";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

// xAI מדומה: כל שאלה לשער נרשמת (asked) — כלל קשיח לא שואל. התשובה: "הזמנה" (מה שהמודל ענה בפועל על המיילים האלה)
process.env.XAI_API_KEY = "test-xai";
process.env.MAIL_AI = "off";
const asked: string[] = [];
/** מה שקורא הקובץ (המודל שקורא סריקה) עונה; null — לא זמין */
let readerAnswer: string | null = null;
const fakeXai: typeof fetch = async (_url, init) => {
  const req = JSON.parse(String(init?.body ?? "{}")) as { messages?: { content?: { type: string; text?: string }[] }[] };
  const texts = (req.messages?.[0]?.content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "");
  if (!texts[0]?.startsWith("אתה מסנן")) {
    // קורא הקובץ: בלי תשובה מוכנה — לא זמין; עם תשובה — זרם כמו של המודל
    if (!readerAnswer) return new Response("reader not available in tests", { status: 500 });
    const chunk = `data: ${JSON.stringify({ choices: [{ delta: { content: readerAnswer } }] })}\n\ndata: [DONE]\n\n`;
    return new Response(chunk, { status: 200, headers: { "Content-Type": "text/event-stream" } });
  }
  asked.push(texts.join("\n"));
  const content = JSON.stringify({ docType: "customer_order", isOrder: true, reason: "הזמנת רכש מלקוח", customer: "לקוח", orderNo: "777001", items: [{ item: "BOX-1", qty: "3000" }] });
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200, headers: { "Content-Type": "application/json" } });
};
setGateFetcher(fakeXai);
globalThis.fetch = fakeXai;

async function plant(name: string) {
  const uid = `gr-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  return { plantId: must(await api.bootstrap({ plantName: name })).plantId, uid };
}
const mail = (from: string, subject: string, body = "", files: { name: string; mime: string; size: number; content: Buffer }[] = []) => ({ from, fromName: "", subject, body, files });
const pdf = (name: string) => ({ name, mime: "application/pdf", size: 52_000, content: Buffer.from("%PDF-1.4 scanned") });
async function order(plantId: string, uid: string, jobNo: string, orderNo: string, customer: string) {
  await raw(
    `insert into orders (id, plant_id, job_no, order_no, customer, item_code, description, qty_ordered, qty_for_wo, gross_qty, due_date, created_by, spec)
     values ($1, $2, $3, $4, $5, 'BOX-1', 'קופסה', 1000, 1000, 1000, '2026-12-20', $6, '{}')`,
    [crypto.randomUUID(), plantId, jobNo, orderNo, customer, uid],
  );
}

test("P1-3 rules, one real false positive each: decided by a rule, the AI is never asked", async () => {
  const { plantId } = await plant("מפעל כללי שער");
  const cases: { id: string; from: string; subject: string; body?: string; kind: RegExp; files?: ReturnType<typeof pdf>[] }[] = [
    // הזמנות רכש שלנו לספקים (00cbb127 14352, af2e4e93 14357) — גם ברווח כפול / "מ-אות הזהב", שהכלל הישן לא תפס
    { id: "00cbb127", from: "user46@example.com", subject: "FW: נייר דוגמה בע\"מ - הזמנת רכש  14352  מאות  הזהב תעשיות אריזות ודפוס בע\"מ", kind: /הזמנת רכש של אות הזהב לספק \(14352\)/ },
    { id: "af2e4e93", from: "user18@example.com", subject: "הזמנת רכש מס' 14357 מ-אות הזהב תעשיות", kind: /הזמנת רכש של אות הזהב לספק \(14357\)/ },
    // הזמנת רכש מ־GOLD FLOW, והספק שענה עליה
    { id: "26/R", from: "user37@example.com", subject: "RE: הזמנת רכש 26/R00012 · אות הזהב", kind: /הזמנת רכש של אות הזהב לספק \(26\/R00012\)/ },
    // "הזמנה 22425 מאות הזהב" (899c7ded): מסמך שיצא מחשבשבת שלנו, בלי המילה "רכש"
    { id: "899c7ded", from: "user46@example.com", subject: "FW: הזמנה 22425 מאות הזהב תעשיות אריזות ודפוס בע\"מ", kind: /מסמך שאות הזהב שלחה \(הזמנה 22425/ },
    // אישור של ספק (043dc12c, Juliver PP film)
    { id: "043dc12c", from: "export@juliver-example.com", subject: "FW: PP film - Order Confirmation No. 260418", kind: /אישור הזמנה של ספק/ },
    // דוחות ובירורי הזמנות פתוחות (12541c93, 9cdd3252, 1eed714b, 77098f7f)
    { id: "12541c93", from: "user43@example.com", subject: "הזמנות פתוחות", kind: /הזמנות פתוחות/ },
    { id: "9cdd3252", from: "user43@example.com", subject: "RE: OPEN ORDERS INQUIRY", kind: /הזמנות פתוחות/ },
    { id: "1eed714b", from: "user43@example.com", subject: "אספקות פתוחות - נובמבר", kind: /הזמנות פתוחות/ },
    { id: "77098f7f", from: "user46@example.com", subject: "FW: דוח הזמנות פתוחות ללקוח", kind: /הזמנות פתוחות/ },
    // סטטוס: מוכן למשלוח (9862b7f4, 4e5e35d0)
    { id: "9862b7f4", from: "user139@example.com", subject: "מוכן למשלוח", kind: /מוכן למשלוח/ },
    { id: "4e5e35d0", from: "user43@example.com", subject: "RE: 3 משטחים מוכנים למשלוח", kind: /מוכן למשלוח/ },
    // אישור גרפיקה (cd0b627e)
    { id: "cd0b627e", from: "user140@example.com", subject: "GRAPHIC APPROVAL - BOX 1640", kind: /אישור גרפיקה/ },
    // Packing List / חשבונית (1afced7d)
    { id: "1afced7d", from: "user46@example.com", subject: "PKL_80300 + Invoice", kind: /Packing List \/ חשבונית/, files: [pdf("PKL_80300.pdf"), pdf("Invoice_26100412.pdf")] },
    // הצעת מחיר (2165f284)
    { id: "2165f284", from: "user141@example.com", subject: "בקשה להצעת מחיר - קופסאות", kind: /הצעת מחיר/ },
    // ביטול שליחה של Outlook
    { id: "recall", from: "user43@example.com", subject: "Recall: הזמנת רכש 660391", kind: /ביטול שליחה/ },
    { id: "recall-he", from: "user43@example.com", subject: "ביטול שליחה: הזמנה 5327", kind: /ביטול שליחה/ },
  ];
  await notePartner(plantId, { name: "לקוח דוגמה", domain: "client-example.co.il", role: "customer", by: "manager" });
  for (const c of cases) {
    asked.length = 0;
    const r = await routeMail(plantId, mail(c.from, c.subject, c.body ?? "", c.files ?? []), [], { texts: [] });
    assert.equal(r?.decision, "not_order", `${c.id}: "${c.subject}" is not a new order`);
    assert.match(r!.reason, c.kind, c.id);
    assert.equal(r!.verdict?.by, "rule", c.id);
    assert.equal(asked.length, 0, `${c.id}: decided without the AI`);
  }
});

test("real orders still pass: Michlei Zahav NextERP order, Custb 'הזמנת טובין:5327', a customer's FW with a new PDF, and a quote or invoice word next to a real order", async () => {
  const { plantId, uid } = await plant("מפעל הזמנות אמיתיות");
  await notePartner(plantId, { name: "לקוח ד דוגמה", domain: "custd-example.co.il", role: "customer", by: "manager" });
  await notePartner(plantId, { name: "לקוח ב דוגמה", domain: "custb-example.co.il", role: "customer", by: "manager" });

  // NextERP של לקוח ד: הזמנה של לקוח לפי הנושא (אות הזהב הספק) — נשאר כמו שהיה (התוכנית מונה 73/051102-3 כ"הזמנות רכש שלנו": שאלה פתוחה)
  asked.length = 0;
  const erp = await routeMail(plantId, mail("user142@example.com", "NextERP: הזמנת יצור מספק No 73/051335 : אות הזהב", "", [pdf("Order_73_051335.pdf")]), [], { texts: [""] });
  assert.equal(erp?.decision, "order");
  assert.equal(erp?.verdict?.orderNo, "73/051335");
  // גם כשהועברה מתיבה שלנו, עם הקובץ
  const erpFw = await routeMail(plantId, mail("user46@example.com", "FW: NextERP: הזמנת יצור מספק No 73/051102 : אות הזהב", "From: ERP <user142@example.com>", [pdf("Order_73_051102.pdf")]), [], { texts: [""] });
  assert.equal(erpFw?.decision, "order");

  // לקוח ב: "הזמנת טובין:5327" — נשאלת השאלה הרגילה, והמודל מחליט
  asked.length = 0;
  const custb = await routeMail(plantId, mail("user143@example.com", "הזמנת טובין:5327 - קרטון", "מצורפת הזמנה", [pdf("Tovin_5327_custb.pdf")]), [], { texts: [""] });
  assert.equal(custb?.decision, "order");
  assert.equal(asked.length, 1, "the usual question was asked");

  // FW של לקוח עם PDF חדש על מספר הזמנה שכבר יש לו פקע: אולי תיקון / עדכון — לא נסגר כתגובה בשרשור (P1-8)
  await order(plantId, uid, "245401", "5327", "לקוח ב דוגמה");
  asked.length = 0;
  const fw = await routeMail(plantId, mail("user143@example.com", "FW: הזמנת טובין:5327 - מתוקן", "", [pdf("Tovin_5327_rev2.pdf")]), [], { texts: [""] });
  assert.equal(fw?.decision, "order");
  assert.equal(asked.length, 1);

  // מילת "הצעת מחיר" / "חשבונית" ליד הזמנה אמיתית לא סוגרת אותה
  for (const subject of ["הזמנה לפי הצעת מחיר 4411", "PO 88127 - please send invoice", "הזמנת רכש 660391 - נא לשלוח אישור הזמנה"]) {
    asked.length = 0;
    const r = await routeMail(plantId, mail("user144@example.com", subject), [], { texts: [] });
    assert.equal(r?.decision, "order", subject);
    assert.equal(asked.length, 1, subject);
  }
  // קובץ שנפתח כהזמנת רכש של לקוח — הנושא "הזמנות פתוחות" לא סוגר
  asked.length = 0;
  const withPo = await routeMail(plantId, mail("user144@example.com", "הזמנות פתוחות + הזמנה חדשה", "", [pdf("scan.pdf")]), [], { texts: ["לקוח חדש בע\"מ הזמנת רכש מספר 4500123 לכבוד אות הזהב קופסה 5,000"] });
  assert.equal(withPo?.decision, "order");
  // לקוח בלבד שכותב "אישור הזמנה מס' 3321" — לא מסמך של ספק
  assert.equal(preRule({ subject: "אישור הזמנה מס' 3321", role: "customer" }), null);
  assert.equal(preRule({ subject: "אישור הזמנה מס' 3321", role: "" })?.kind, "supplier_document");
});

test("a reply in the thread of an order that already has a job, with no file: not a new order and the job is named; another customer's order with the same number does not close it", async () => {
  const { plantId, uid } = await plant("מפעל שרשור");
  await notePartner(plantId, { name: "לקוח ג דוגמה", domain: "custc-example.co.il", role: "customer", by: "manager" });
  await notePartner(plantId, { name: "לקוח אחר", domain: "other-example.co.il", role: "customer", by: "manager" });
  await order(plantId, uid, "245410", "PO263046", "לקוח ג דוגמה");
  await order(plantId, uid, "245411", "PO263046", "לקוח ג דוגמה");

  asked.length = 0;
  const re = await routeMail(plantId, mail("user145@example.com", "RE: הזמנת רכש מספר PO263046", "מתי מגיע?"), []);
  assert.equal(re?.decision, "not_order");
  assert.match(re!.reason, /תגובה בשרשור של הזמנה PO263046 שכבר נפתחה \(פקע 245410, 245411\)/);
  assert.equal(asked.length, 0);
  // הועבר מתיבה שלנו בלי כותרות, מספר בלי הקידומת: אותו דבר
  const fw = await routeMail(plantId, mail("user46@example.com", "FW: PO-263046"), []);
  assert.match(fw!.reason, /פקע 245410/);
  // תמונת חתימה אינה קובץ
  const sig = await routeMail(plantId, mail("user145@example.com", "RE: PO263046", "", [{ name: "image001.png", mime: "image/png", size: 9_000, content: Buffer.from("x") }]), []);
  assert.equal(sig?.decision, "not_order");

  // לקוח אחר עם אותו מספר: ההזמנה הקיימת אינה שלו — המודל מחליט
  asked.length = 0;
  const other = await routeMail(plantId, mail("user113@example.com", "RE: PO263046"), []);
  assert.equal(other?.decision, "order");
  assert.equal(asked.length, 1);
  // מייל ראשון (בלי RE / FW) על מספר קיים: לא הכלל הזה (כפילות נבדקת בתור)
  asked.length = 0;
  const first = await routeMail(plantId, mail("user145@example.com", "הזמנת רכש מספר PO263046"), []);
  assert.equal(first?.decision, "order");
  // הזמנה שבוטלה לא נחשבת
  await raw(`update orders set cancelled_at = now() where plant_id = $1 and order_no = 'PO263046'`, [plantId]);
  const cancelled = await routeMail(plantId, mail("user145@example.com", "RE: הזמנת רכש מספר PO263046"), []);
  assert.equal(cancelled?.decision, "order");

  // הכלל עצמו: שני לקוחות עם אותו מספר ושולח לא מזוהה — לא נסגר
  const hits = [{ orderNo: "5327", jobNo: "1", customer: "א" }, { orderNo: "5327", jobNo: "2", customer: "ב" }];
  assert.equal(threadOnExistingOrder("RE: הזמנה 5327", 0, hits), null);
  assert.equal(threadOnExistingOrder("RE: הזמנה 5327", 0, hits, "ב")?.kind, "thread_reply");
  assert.equal(threadOnExistingOrder("RE: הזמנה 5327", 1, hits, "ב"), null, "with a file it is not a plain reply");
  assert.deepEqual(subjectOrderNos("RE: NextERP: הזמנת יצור מספק No 73/051103 : אות הזהב"), ["73/051103"]);
});

test("the file reader's verdict is enforced: a mail whose files are all our purchase order / a supplier's document does not enter the queue; next to a real order only that file is dropped", () => {
  const ourPo = docTypeReason("our_purchase_order");
  const supplierDoc = docTypeReason("supplier_document");
  const fromText = notCustomerOrder(
    "הזמנת רכש 14352 נייר דוגמה בע\"מ ע.מ / ח.פ. ספק: 519000152 הז' ספק MIT1423 אות הזהב תעשיות אריזות ודפוס בע\"מ יש להודיע על כך מיידית למזמין. נא לציין את מספר הזמנת הרכש של \"אות הזהב\"",
  );
  const all = draftsDocType([{ file: "scan1.pdf", error: ourPo }, { file: "scan2.pdf", error: fromText }]);
  assert.equal(all.rule?.docType, "our_purchase_order");
  assert.equal(all.drop.size, 0);
  assert.equal(draftsDocType([{ file: "conf.pdf", error: supplierDoc }]).rule?.docType, "supplier_document");
  // הזמנה אמיתית לצד מסמך כזה: המייל נכנס, רק הקובץ הזה יורד
  const real = { file: "po.pdf", error: "" };
  const ours = { file: "our-po.pdf", error: ourPo };
  const mixed = draftsDocType([real, ours]);
  assert.equal(mixed.rule, null);
  assert.ok(mixed.drop.has(ours) && !mixed.drop.has(real));
  // קובץ שלא נקרא, שרטוט ("לא מסמך הזמנה"), או מייל בלי קובץ — לא נאכף
  assert.equal(draftsDocType([{ file: "x.pdf", error: "לא הצלחתי לקרוא את הקובץ" }]).rule, null);
  assert.equal(draftsDocType([{ file: "die.pdf", error: docTypeReason("not_order") }]).rule, null);
  assert.equal(draftsDocType([{ file: "", error: "" }]).rule, null);
});

/** תיבה מדומה, הודעה אחת בכל פעם */
function fakeInbox() {
  const inbox = new Map<number, Buffer>();
  const labels = new Map<number, string[]>();
  let next = 1;
  const add = (headers: string[], body: string, file?: { name: string; mime: string; data: Buffer }) => {
    const uid = next++;
    const text = ["Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: base64", "", Buffer.from(body).toString("base64")];
    const mime = file
      ? [
          ...headers, "MIME-Version: 1.0", 'Content-Type: multipart/mixed; boundary="b1"', "", "--b1", ...text,
          "--b1", `Content-Type: ${file.mime}; name="${file.name}"`, `Content-Disposition: attachment; filename="${file.name}"`, "Content-Transfer-Encoding: base64", "",
          file.data.toString("base64").replace(/(.{76})/g, "$1\r\n"), "--b1--", "",
        ]
      : [...headers, "MIME-Version: 1.0", ...text, ""];
    inbox.set(uid, Buffer.from(mime.join("\r\n")));
    return uid;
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
    async label(uid, label) {
      labels.set(uid, [...(labels.get(uid) ?? []), label]);
    },
    async findUid() {
      return null;
    },
    async trash(uid) {
      inbox.delete(uid);
    },
    async close() {},
  };
  setInboxOpener(async () => client);
  return { add, labels };
}

test("a known customer with the die supplier only in Cc (Custf, wtea.com): checked as a customer first and the order enters the queue; an unknown sender in the same thread stays a die-supplier thread", async () => {
  const { plantId } = await plant("מפעל לקוח ו");
  await raw(`insert into customers (id, plant_id, name, tax_id, email) values ($1, $2, 'לקוח ו דוגמה בע"מ', '', 'purchasing@wtea-example.com')`, [crypto.randomUUID(), plantId]);
  const box = fakeInbox();
  must(await api.connectGmail({ address: "user4@example.com", password: "abcd efgh ijkl mnop" }));

  const order = box.add(
    ["Message-ID: <wtea-1@x>", "From: Buyer <buyer@wtea-example.com>", "To: user4@example.com", "Cc: user146@example.com", "Subject: הזמנה 4500098765 - קופסאות תה"],
    "מצורפת הזמנה 4500098765: BOX-1 כמות 3000",
  );
  asked.length = 0;
  const res = must(await api.pullGmailNow());
  assert.equal(res.saved, 1, "the customer's order is in the queue");
  assert.equal(res.notOrders, 0);
  assert.equal(asked.length, 1, "asked as a customer's mail");
  assert.deepEqual(box.labels.get(order), [GMAIL_LABEL]);

  // שולח לא מוכר באותו סוג שרשור: מסלול ספק המבלטים כמו קודם, בלי AI
  box.add(["Message-ID: <die-1@x>", "From: Someone <user147@example.com>", "To: user4@example.com", "Cc: user146@example.com", "Subject: הזמנה של מבלט חדש"], "מבלט חדש DGLW9911");
  asked.length = 0;
  const res2 = must(await api.pullGmailNow());
  assert.equal(res2.notOrders, 1);
  assert.equal(asked.length, 0);
  const skipped = await raw(`select skip_reason from mail_messages where plant_id = $1 and internet_message_id = '<die-1@x>'`, [plantId]);
  assert.match(String((skipped[0] as { skip_reason: string }).skip_reason), /ספק מבלטים/);
});

test("a scan the reader calls 'our purchase order to a supplier' does not enter the queue, although the gate said order (docType enforced)", async () => {
  const { plantId } = await plant("מפעל סוג מסמך");
  const box = fakeInbox();
  must(await api.connectGmail({ address: "user4@example.com", password: "abcd efgh ijkl mnop" }));
  // צילום (בלי שכבת טקסט): השער רואה "הזמנה", והמודל שקורא את הצילום קובע שזו הזמנת רכש שלנו לספק
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(52_000, 7)]);
  box.add(["Message-ID: <doc-1@x>", "From: Buyer <user144@example.com>", "To: user4@example.com", "Subject: הזמנה 777001"], "מצורפת הזמנה", { name: "scan-order.png", mime: "image/png", data: png });
  readerAnswer = JSON.stringify({ docType: "our_purchase_order", customer: "נייר דוגמה בע\"מ", orderNo: "14352", lines: [{ itemCode: "MIT1423", productName: "דפי הפרדה", qty: "6000" }], text: "" });
  try {
    const res = must(await api.pullGmailNow());
    assert.equal(res.saved, 0, "nothing entered the queue");
    assert.equal(res.notOrders, 1);
  } finally {
    readerAnswer = null;
  }
  const row = (await raw(`select state, skip_reason from mail_messages where plant_id = $1 and internet_message_id = '<doc-1@x>'`, [plantId]))[0] as { state: string; skip_reason: string };
  assert.equal(row.state, "skipped");
  assert.match(row.skip_reason, /הזמנת רכש של אות הזהב לספק/);
  assert.equal(Number(((await raw(`select count(*)::int as n from mail_proposals where plant_id = $1`, [plantId]))[0] as { n: number }).n), 0);
});

test("regatePreview: what the rules would close among the waiting proposals — read only, nothing changes", async () => {
  const { plantId, uid } = await plant("מפעל בדיקת קבלה");
  await order(plantId, uid, "245420", "660391", "לקוח א דוגמה");
  const box = crypto.randomUUID();
  await raw(`insert into mailboxes (id, plant_id, user_id, address, status, source) values ($1, $2, 'gmail', 'orders@t.test', 'connected', 'gmail')`, [box, plantId]);
  const add = async (subject: string, status: string, attachments = "[]") => {
    const msg = crypto.randomUUID();
    await raw(`insert into mail_messages (id, plant_id, mailbox_id, graph_id, from_address, subject, attachments, state) values ($1, $2, $3, $4, 'user46@example.com', $5, $6, 'processed')`, [msg, plantId, box, `g-${msg}`, subject, attachments]);
    const id = crypto.randomUUID();
    await raw(`insert into mail_proposals (id, plant_id, message_id, kind, summary, payload, status) values ($1, $2, $3, 'new_order', 'הזמנה מהמייל', '{"order":null}', $4)`, [id, plantId, msg, status]);
    return id;
  };
  const report = await add("FW: הזמנות פתוחות", "pending");
  const ourPo = await add("FW: הזמנה 22425 מאות הזהב תעשיות אריזות ודפוס בע\"מ", "pending");
  const reply = await add("RE: הזמנת רכש 660391", "blocked");
  const real = await add("FW: הזמנת רכש 660454", "pending", JSON.stringify([{ name: "660454.pdf", size: 80_000 }]));
  const replyWithFile = await add("RE: הזמנת רכש 660391", "blocked", JSON.stringify([{ name: "660391-rev.pdf", size: 80_000 }]));

  const out = await regatePreview(plantId);
  assert.equal(out.checked, 5);
  const closed = new Map(out.wouldClose.map((r) => [r.id, r.kind]));
  assert.equal(closed.get(report), "open_orders_report");
  assert.equal(closed.get(ourPo), "our_document");
  assert.equal(closed.get(reply), "thread_reply");
  assert.ok(!closed.has(real) && !closed.has(replyWithFile), "a new order and a reply with a file stay");
  const still = await raw(`select count(*)::int as n from mail_proposals where plant_id = $1 and status in ('pending', 'blocked')`, [plantId]);
  assert.equal(Number((still[0] as { n: number }).n), 5, "nothing was changed");
  // דרך השרת: רק מנהל
  const viaApi = must(await api.regatePreview());
  assert.equal(viaApi.wouldClose.length, 3);
});

test("a reply on an order that has a job is closed as a thread reply — but not when its subject says update, correction or cancel: that one goes on to routing, where it is compared with the order (P1-3 with P1-8)", async () => {
  const { hardRule } = await import("@/lib/mes/mail/pre-rules.server");
  const { plantId, uid } = await plant("מפעל תגובה ועדכון");
  await order(plantId, uid, "245900", "PO-7001", "לקוח ד");
  const reply = (subject: string) => ({ subject, body: "", files: [], partner: null });
  assert.equal((await hardRule(plantId, reply("RE: הזמנה PO-7001")))?.kind, "thread_reply");
  assert.equal(await hardRule(plantId, reply("FW: הזמנה PO-7001 עדכון כמות")), null);
  assert.equal(await hardRule(plantId, reply("RE: הזמנה PO-7001 - ביטול")), null);
});
