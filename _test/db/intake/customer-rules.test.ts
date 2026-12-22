// כלל קליטה לפי לקוח (בעלים 18.11.2026, פריט ef007e00 בתור): user18@example.com העבירה מייל של user19@example.com
// (ספק לו), 25.10.2026 10:01, "FW: עיבודים", "בבקשה לפתוח הזמנות חדשות" עם ארבע שורות של נייר חום Bio
// (10,000 + 10,000 + 5,000 + 5,000 גליונות), בלי קבצים. נכנס לתור כ"הזמנה חדשה". אצל מ.מ. זו הודעה מוקדמת: ההזמנות נפתחות רק
// מהמייל שמגיע עם תעודות המשלוח של הלקוח. הפריט נדחה: "כפילות – הזמנות מ.מ. נפתחו; אצל מ.מ. נפתחות רק ממייל עם תעודות משלוח".
//
// משוחזר (לא נראה): הניסוח המדויק של ארבע השורות, כותרות ההעברה, ושמות הקבצים והטקסט של תעודות המשלוח של מ.מ.
import assert from "node:assert/strict";
import { test } from "node:test";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { setInboxOpener, type InboxClient } from "@/lib/mes/mail/gmail.server";
import { setGateFetcher } from "@/lib/mes/mail/order-gate.server";
import { catalogMail } from "@/lib/mes/mail/catalog/engine.server";
import { customerDeliveryNoteText, customerHeadsUp, customerRuleFor, deliveryNoteEvidence, deliveryNoteFileName, headsUpQuantities, mailSender } from "@/lib/mes/mail/customer-rules";
import { closeQueuedHeadsUps } from "@/lib/mes/mail/customer-rules.server";
import { notePartner } from "@/lib/mes/mail/partners.server";
import { preRule } from "@/lib/mes/mail/pre-rules";
import { regatePreview } from "@/lib/mes/mail/pre-rules.server";
import { routeMail } from "@/lib/mes/mail/route.server";

process.env.XAI_API_KEY = "test-xai";
process.env.MAIL_AI = "off";
// השער המדומה תמיד אומר "הזמנה" (כמו שקרה באמת): מה שלא נסגר בכלל — נכנס לתור
let asked = 0;
let gateCustomer = "ספק לו";
const fakeXai: typeof fetch = async (_url, init) => {
  const req = JSON.parse(String(init?.body ?? "{}")) as { messages?: { content?: { type: string; text?: string }[] }[] };
  const texts = (req.messages?.[0]?.content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "");
  if (!texts[0]?.startsWith("אתה מסנן")) return new Response("reader not available in tests", { status: 500 });
  asked += 1;
  const content = JSON.stringify({ docType: "customer_order", isOrder: true, reason: "בקשה לפתוח הזמנות, עם כמויות", customer: gateCustomer, orderNo: "", items: [{ item: "נייר חום Bio", qty: "10000" }] });
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200, headers: { "Content-Type": "application/json" } });
};
setGateFetcher(fakeXai);
globalThis.fetch = fakeXai;

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
async function plant(name: string) {
  const uid = `cr-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  return must(await api.bootstrap({ plantName: name })).plantId;
}

const MM = "ספק לו";
const MM_ADDRESS = "user19@example.com";
const OFFICE = "user18@example.com";
const SUBJECT = "FW: עיבודים";
const OWN = [
  "בבקשה לפתוח הזמנות חדשות:",
  "נייר חום Bio 70 גרם 70X100 - 10,000 גליונות",
  "נייר חום Bio 90 גרם 70X100 - 10,000 גליונות",
  "נייר חום Bio 70 גרם 50X70 - 5,000 גליונות",
  "נייר חום Bio 90 גרם 50X70 - 5,000 גליונות",
  "תודה",
].join("\n");
const FORWARD = `---------- Forwarded message ---------\nFrom: Account <${MM_ADDRESS}>\nDate: Sun, Oct 25, 2026 at 10:01 AM\nSubject: עיבודים\nTo: <${OFFICE}>\n\n${OWN}`;
const HEADS_UP = /מ\.מ\. פתרונות נייר: מייל בלי תעודות משלוח הוא הודעה מוקדמת, לא הזמנה — ההזמנה נפתחת מהמייל שמגיע עם תעודות המשלוח של הלקוח/;
const NOTE_TEXT = "MM Paper Solutions Ltd. Delivery Note No. 88231 Date 25/10/2026 To: Gold Letter Industries. Bio brown paper 70x100 10,000 sheets for processing";
const OUR_NOTE = "אות הזהב תעשיות אריזות ודפוס בע\"מ user18@example.com תעודת משלוח M00123/26 לכבוד ספק לו נייר חום Bio 10,000 גליונות";

async function mmCustomer(p: string) {
  await raw(`insert into customers (id, plant_id, name, tax_id, email) values ($1, $2, $3, '514000017', $4)`, [crypto.randomUUID(), p, `${MM} בע"מ`, MM_ADDRESS.toLowerCase()]);
}
const mail = (from: string, subject: string, body: string, files: string[] = []) => ({
  from,
  fromName: "",
  subject,
  body,
  files: files.map((name) => ({ name, mime: /\.pdf$/i.test(name) ? "application/pdf" : "image/jpeg", size: 90_000, content: Buffer.from("x") })),
});

test("whose rule: by the real sender's domain (after un-forwarding) or by the customer's name — and nobody else", () => {
  assert.equal(mailSender(OFFICE, FORWARD), "user19@example.com");
  assert.equal(mailSender(`Account <${MM_ADDRESS}>`, OWN), "user19@example.com");
  assert.equal(mailSender(OFFICE, "מצורף"), OFFICE, "a forward with no headers: the sender stays ours");
  // העברה כפולה: gil העביר ל־office, office העבירה לתיבה — השולח הוא הראשון שאינו שלנו
  assert.equal(mailSender(OFFICE, `From: the former IT person <user46@example.com>\nTo: office\n\n> מאת: Account <${MM_ADDRESS}>\n> עיבודים`), "user19@example.com");

  assert.equal(customerRuleFor({ sender: "user19@example.com" })?.id, "mm2000");
  assert.equal(customerRuleFor({ sender: "user111@example.com" })?.id, "mm2000", "a sub-domain");
  assert.equal(customerRuleFor({ sender: "user112@example.com" }), null);
  for (const name of [MM, 'מ.מ פתרונות נייר בע"מ', "ממ פתרונות נייר", "MM2000", "M.M. 2000 Ltd", "mm-2000"]) assert.equal(customerRuleFor({ names: [name] })?.id, "mm2000", name);
  for (const name of ['מ.מ. דוגמה בע"מ', "פתרונות נייר ירוק", "לקוח ב", "MM20001", "COMM2000", ""]) assert.equal(customerRuleFor({ sender: "user113@example.com", names: [name] }), null, name);
});

test("what a customer's delivery-note attachment is: a PDF / image whose name says so, or a PDF whose text is a delivery note that is not ours; an unread file is 'maybe'", () => {
  for (const name of ["תעודת משלוח 88231.pdf", "תעודות משלוח.pdf", "ת.משלוח 88231.pdf", "ת משלוח_88231.jpg", 'ת"מ 88231.pdf', "Delivery Note 88231.pdf", "delivery_note-88231.PDF", "DN 88231.pdf", "DN_88231.jpeg", "PKL_00412.pdf", "packing list 12.pdf", "teudat mishloach 5.pdf", "mishloah-88231.png"]) {
    assert.equal(deliveryNoteFileName(name), true, name);
  }
  for (const name of ["PO_4411.pdf", "הזמנת משלוח.pdf", "invoice 88231.pdf", "scan0012.pdf", "IMG_2231.jpg", "תעודת משלוח 88231.xlsx", "admin88231.pdf", "עיבודים.pdf"]) assert.equal(deliveryNoteFileName(name), false, name);

  assert.equal(customerDeliveryNoteText(NOTE_TEXT), true);
  assert.equal(customerDeliveryNoteText("ספק לו בע\"מ תעודת משלוח מס' 88231 לכבוד אות הזהב נייר חום 10,000 גליונות"), true);
  assert.equal(customerDeliveryNoteText("88231 משלוח תעודת נייר פתרונות מ.מ."), true, "reversed Hebrew, as PDF text often comes out");
  assert.equal(customerDeliveryNoteText(OUR_NOTE), false, "our own delivery note is not the customer's");
  assert.equal(customerDeliveryNoteText("מחירון נייר חום Bio לשנת 2026, מחיר לטון"), false);

  assert.equal(deliveryNoteEvidence([], []), "no");
  assert.equal(deliveryNoteEvidence(["DN 88231.pdf"], []), "yes");
  assert.equal(deliveryNoteEvidence(["scan0012.pdf"], [NOTE_TEXT]), "yes");
  // קובץ שלא נקרא: PDF סרוק, תמונה, Excel — אולי תעודה
  assert.equal(deliveryNoteEvidence(["scan0012.pdf"], []), "maybe");
  assert.equal(deliveryNoteEvidence(["scan0012.pdf"], [""]), "maybe");
  assert.equal(deliveryNoteEvidence(["IMG_2231.jpg"], []), "maybe");
  assert.equal(deliveryNoteEvidence(["lines.xlsx"], []), "maybe");
  assert.equal(deliveryNoteEvidence(["a.pdf", "b.pdf"], ["מחירון נייר חום Bio לשנת 2026, מחיר לטון, תוקף עד סוף השנה"]), "maybe", "one of two was not read");
  // PDF שנקרא ואינו תעודה ואינו הזמנה
  assert.equal(deliveryNoteEvidence(["pricelist.pdf"], ["מחירון נייר חום Bio לשנת 2026, מחיר לטון, תוקף עד סוף השנה"]), "no");
  assert.equal(deliveryNoteEvidence(["doc.pdf"], ["ספק לו הזמנה מס' 4411 נייר חום Bio 10,000 גליונות לעיבוד"]), "maybe", "an order heading: the file reader decides");
  assert.deepEqual(headsUpQuantities([{ qty: "10,000" }, { qty: "5000" }, { qty: "" }], ""), [10000, 5000]);
  assert.deepEqual(headsUpQuantities([], OWN), [10000, 5000]);
});

test("the rule in the gate: the real mail is a heads-up; with delivery notes, with an unread file, with an order file, as a supplier document, from our own staff, or from another customer — it is not", () => {
  // המייל האמיתי: office@ מעבירה את user19@example.com, בלי קבצים
  const real = preRule({ from: OFFICE, subject: SUBJECT, body: FORWARD, fileNames: [] });
  assert.deepEqual([real?.kind, real?.docType], ["customer_heads_up", "other_topic"]);
  assert.match(real!.reason, HEADS_UP);
  // ישירות מ־mm2000.biz, ולפי שם הלקוח שזוהה (העברה בלי כותרות)
  assert.equal(preRule({ from: MM_ADDRESS, subject: "עיבודים", body: OWN })?.kind, "customer_heads_up");
  assert.equal(preRule({ from: OFFICE, subject: SUBJECT, body: OWN, customer: `${MM} בע"מ` })?.kind, "customer_heads_up");
  assert.equal(customerHeadsUp({ from: MM_ADDRESS, body: OWN, fileNames: [], texts: [] })?.rule.id, "mm2000");
  // PDF שנקרא ואינו תעודה
  assert.equal(preRule({ from: MM_ADDRESS, subject: "עיבודים", body: OWN, fileNames: ["pricelist.pdf"], texts: ["מחירון נייר חום Bio לשנת 2026, מחיר לטון, תוקף עד סוף השנה"] })?.kind, "customer_heads_up");

  // עם תעודות משלוח של הלקוח — לפי שם הקובץ, ולפי טקסט ה־PDF: לא נסגר, ממשיך לניתוב הרגיל
  assert.equal(preRule({ from: OFFICE, subject: SUBJECT, body: FORWARD, fileNames: ["תעודת משלוח 88231.pdf", "תעודת משלוח 88232.pdf"] }), null);
  assert.equal(preRule({ from: OFFICE, subject: SUBJECT, body: FORWARD, fileNames: ["scan0012.pdf"], texts: [NOTE_TEXT] }), null);
  // קובץ שלא נקרא (סריקה / צילום): אולי התעודה — לא נסגר
  assert.equal(preRule({ from: OFFICE, subject: SUBJECT, body: FORWARD, fileNames: ["scan0012.pdf"] }), null);
  assert.equal(preRule({ from: MM_ADDRESS, subject: "עיבודים", body: OWN, fileNames: ["IMG_2231.jpg"] }), null);
  // מסמך הזמנה אמיתי של הלקוח
  assert.equal(preRule({ from: MM_ADDRESS, subject: "הזמנה 4411", body: OWN, fileNames: ["PO_4411.pdf"] }), null);
  assert.equal(preRule({ from: MM_ADDRESS, subject: "עיבודים", body: OWN, fileNames: ["doc.pdf"], texts: ["ספק לו הזמנת רכש 4411 נייר חום Bio 10,000 גליונות"] }), null);

  // מ.מ. כספק: חשבונית ואישור הזמנה נשארים בכללים שלהם
  assert.equal(preRule({ from: MM_ADDRESS, subject: "חשבונית מס 5512", body: "מצורפת חשבונית", fileNames: ["חשבונית 5512.pdf"], role: "both" })?.kind, "packing_invoice");
  assert.equal(preRule({ from: MM_ADDRESS, subject: "אישור הזמנה מס' 3321", body: "מצורף אישור הזמנה", role: "both" })?.kind, "supplier_document");
  assert.equal(preRule({ from: MM_ADDRESS, subject: "הצעת מחיר לנייר חום", body: "מצורפת הצעת מחיר", role: "both" })?.kind, "quote");
  // איש צוות שלנו עונה למ.מ. (ומצטט אותה): מייל יוצא, לא הודעה של הלקוח
  assert.equal(preRule({ from: "user16@example.com", subject: "RE: עיבודים", body: `קיבלנו, תודה.\n\nFrom: Account <${MM_ADDRESS}>\n${OWN}` })?.kind, "our_mail");

  // לקוח אחר, אותו גוף: הכלל לא נוגע
  assert.equal(preRule({ from: "user113@example.com", subject: "עיבודים", body: OWN }), null);
  assert.equal(preRule({ from: OFFICE, subject: SUBJECT, body: FORWARD.replace(MM_ADDRESS, "user113@example.com") }), null);

  // הקטלוג: אותו כלל, סוג "אחר"
  const cat = catalogMail({ from: OFFICE, subject: SUBJECT, body: FORWARD, files: [], texts: [], route: { decision: "not_order", reason: real!.reason, role: "customer", verdict: { by: "rule", docType: "other_topic" } } });
  assert.deepEqual([cat.category, cat.rule, cat.by], ["other", "gate-pre-rule", "rule"]);
});

test("routing with the partner book: the heads-up is decided with no AI — forwarded, direct, and when מ.מ. is 'customer and supplier'; delivery notes, another customer and an update of an existing order go on to the gate; our own delivery note stays 'not an order' by the existing rule", async () => {
  const p = await plant("מפעל כלל לקוח 1");
  await mmCustomer(p);
  await raw(`insert into customers (id, plant_id, name, email) values ($1, $2, 'לקוח אחר דוגמה', 'user113@example.com')`, [crypto.randomUUID(), p]);

  asked = 0;
  const forwarded = await routeMail(p, mail(OFFICE, SUBJECT, FORWARD), [], { texts: [] });
  assert.equal(forwarded?.decision, "not_order");
  assert.match(forwarded!.reason, HEADS_UP);
  assert.deepEqual([forwarded!.verdict?.by, forwarded!.verdict?.docType, forwarded!.sender], ["rule", "other_topic", "user19@example.com"]);
  const direct = await routeMail(p, mail(MM_ADDRESS.toLowerCase(), "עיבודים", OWN), [], { texts: [] });
  assert.equal(direct?.decision, "not_order");
  assert.match(direct!.reason, HEADS_UP);
  assert.equal(asked, 0, "no AI call");

  // גם ספק (הזמנת רכש שלנו אליו): עדיין הודעה מוקדמת, בלי AI
  await notePartner(p, { name: `${MM} בע"מ`, taxId: "514000017", role: "supplier", by: "הזמנת רכש שלנו" });
  const both = await routeMail(p, mail(OFFICE, SUBJECT, FORWARD), [], { texts: [] });
  assert.deepEqual([both?.decision, both?.role], ["not_order", "both"]);
  assert.match(both!.reason, HEADS_UP);
  assert.equal(asked, 0);

  // עם תעודות משלוח: לפי שם, ולפי טקסט ה־PDF — הכלל לא סוגר, השער נשאל
  const byName = await routeMail(p, mail(OFFICE, SUBJECT, FORWARD, ["תעודת משלוח 88231.pdf"]), [], { texts: [""] });
  assert.equal(byName?.decision, "order");
  const byText = await routeMail(p, mail(OFFICE, SUBJECT, FORWARD, ["scan0012.pdf"]), [], { texts: [NOTE_TEXT] });
  assert.equal(byText?.decision, "order");
  assert.equal(asked, 2, "both went to the gate");

  // תעודת משלוח שלנו מצורפת: "לא הזמנה" בכלל הקיים (כיוון המסמך), לא בכלל החדש
  const ours = await routeMail(p, mail(OFFICE, SUBJECT, FORWARD, ["M00123.pdf"]), [], { texts: [OUR_NOTE] });
  assert.equal(ours?.decision, "not_order");
  assert.match(ours!.reason, /תעודת משלוח של אות הזהב \(M00123\/26\)/);

  // לקוח אחר עם אותו גוף: כמו קודם, לשער
  gateCustomer = "לקוח אחר דוגמה";
  const other = await routeMail(p, mail("user113@example.com", "עיבודים", OWN), [], { texts: [] });
  assert.equal(other?.decision, "order");
  // מ.מ. מבקשת עדכון / ביטול של הזמנה קיימת: לא נסגר כהודעה מוקדמת
  gateCustomer = MM;
  const update = await routeMail(p, mail(MM_ADDRESS.toLowerCase(), "עדכון כמות להזמנה", "נא לעדכן את הכמות ל-12,000 גליונות"), [], { texts: [] });
  assert.equal(update?.decision, "order");
  assert.equal(asked, 4);
});

async function notePdf(text: string): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  doc.addPage([595, 842]).drawText(text, { x: 40, y: 780, size: 9, font });
  return Buffer.from(await doc.save());
}

function fakeInbox() {
  const inbox = new Map<number, Buffer>();
  let next = 1;
  // התאריך יחסי לעכשיו: "ההזמנות נפתחו אחרי ההודעה" נבדק מול תאריך המייל
  const add = (messageId: string, from: string, subject: string, body: string, opts: { hoursAgo?: number; pdf?: { name: string; bytes: Buffer } } = {}) => {
    const date = new Date(Date.now() - (opts.hoursAgo ?? 1) * 3600_000).toUTCString();
    const head = [`Message-ID: <${messageId}>`, `From: ${from}`, "To: user4@example.com", `Subject: =?UTF-8?B?${Buffer.from(subject).toString("base64")}?=`, `Date: ${date}`, "MIME-Version: 1.0"];
    const text = ["Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: base64", "", Buffer.from(body).toString("base64")];
    const mime = opts.pdf
      ? [...head, 'Content-Type: multipart/mixed; boundary="b1"', "", "--b1", ...text, "--b1", `Content-Type: application/pdf; name="${opts.pdf.name}"`, `Content-Disposition: attachment; filename="${opts.pdf.name}"`, "Content-Transfer-Encoding: base64", "", opts.pdf.bytes.toString("base64"), "--b1--", ""]
      : [...head, ...text, ""];
    inbox.set(next++, Buffer.from(mime.join("\r\n")));
  };
  const client: InboxClient = {
    uidValidity: 7,
    listNew: async (after, limit) => [...inbox.keys()].filter((u) => u > after).sort((a, b) => a - b).slice(0, limit),
    fetch: async (uid) => inbox.get(uid)!,
    label: async () => undefined,
    findUid: async () => null,
    trash: async () => undefined,
    close: async () => undefined,
  };
  setInboxOpener(async () => client);
  return { add };
}

test("through the Gmail inbox: the real mail is not an order, with no AI and nothing in the queue; the mails with the delivery notes (by file name, by PDF text) enter the queue; another customer's mail with the same body enters the queue", async () => {
  const p = await plant("מפעל כלל לקוח 2");
  await mmCustomer(p);
  await raw(`insert into customers (id, plant_id, name, email) values ($1, $2, 'לקוח אחר דוגמה', 'user113@example.com')`, [crypto.randomUUID(), p]);
  const box = fakeInbox();
  try {
    must(await api.connectGmail({ address: "user4@example.com", password: "abcd efgh ijkl mnop" }));
    box.add("headsup@mm", `Office <${OFFICE}>`, SUBJECT, FORWARD, { hoursAgo: 5 });
    asked = 0;
    gateCustomer = MM;
    const first = must(await api.pullGmailNow());
    assert.deepEqual([first.saved, first.notOrders, first.failed], [0, 1, 0]);
    assert.equal(asked, 0, "the rule decided; the AI was not asked");
    assert.equal(((await raw(`select count(*)::int as n from mail_proposals where plant_id = $1`, [p])) as { n: number }[])[0]!.n, 0, "nothing in the order queue");
    const skipped = (await raw(`select state, skip_reason from mail_messages where plant_id = $1`, [p])) as { state: string; skip_reason: string }[];
    assert.equal(skipped.length, 1);
    assert.equal(skipped[0]!.state, "skipped");
    assert.match(skipped[0]!.skip_reason, /^not_order: מ\.מ\. פתרונות נייר: מייל בלי תעודות משלוח הוא הודעה מוקדמת/);
    const events = (await raw(`select detail from mail_events where plant_id = $1 and action = 'skip'`, [p])) as { detail: string }[];
    assert.equal(events.length, 1, "one event row");
    assert.match(events[0]!.detail, /לא הזמנה \(כלל\)/);
    assert.match(events[0]!.detail, HEADS_UP);
    const cat = (await raw(`select category, rule, reason from mail_catalog where plant_id = $1 and message_key = '<headsup@mm>'`, [p])) as { category: string; rule: string; reason: string }[];
    assert.deepEqual([cat[0]?.category, cat[0]?.rule], ["other", "gate-pre-rule"]);
    assert.equal(((await raw(`select count(*)::int as n from mail_examples where plant_id = $1`, [p])) as { n: number }[])[0]!.n, 0, "not a training example");

    // המייל עם תעודות המשלוח: פעם לפי שם הקובץ, פעם לפי הטקסט שבתוך ה־PDF (שם שלא אומר כלום)
    box.add("notes-name@mm", `Office <${OFFICE}>`, SUBJECT, `${FORWARD}\n\nמצורפות תעודות המשלוח`, { pdf: { name: "delivery note 88231.pdf", bytes: await notePdf("x") } });
    box.add("notes-text@mm", `Account <${MM_ADDRESS}>`, "עיבודים - תעודות", "מצורפת תעודה", { pdf: { name: "scan-0012.pdf", bytes: await notePdf(NOTE_TEXT) } });
    const second = must(await api.pullGmailNow());
    assert.deepEqual([second.saved, second.notOrders, second.failed], [2, 0, 0]);
    assert.equal(asked, 2, "both went to the gate");
    const queued = (await raw(`select p.kind, p.status, m.internet_message_id as mid from mail_proposals p join mail_messages m on m.id = p.message_id where p.plant_id = $1 order by mid`, [p])) as { kind: string; status: string; mid: string }[];
    assert.deepEqual(queued.map((q) => [q.kind, q.mid]), [["new_order", "<notes-name@mm>"], ["new_order", "<notes-text@mm>"]]);
    assert.ok(queued.every((q) => q.status !== "rejected"));

    // לקוח אחר, אותו גוף: נכנס לתור כמו קודם
    gateCustomer = "לקוח אחר דוגמה";
    box.add("same-body@other", "Buyer <user113@example.com>", "עיבודים", OWN);
    const third = must(await api.pullGmailNow());
    assert.deepEqual([third.saved, third.notOrders], [1, 0]);
    // המשיכות הנוספות לא סגרו את מה שנכנס לתור
    assert.equal(((await raw(`select count(*)::int as n from mail_proposals where plant_id = $1 and status = 'rejected'`, [p])) as { n: number }[])[0]!.n, 0);
  } finally {
    setInboxOpener(null);
    gateCustomer = MM;
  }
});

/** פריט שכבר ממתין בתור (נכנס לפני הכלל), כמו ef007e00: ההודעה הגיעה לפני יומיים */
async function queueItem(p: string, box: string, opts: { from?: string; subject?: string; body?: string; files?: string[]; customer?: string; gateReason?: string; daysAgo?: number; status?: string; result?: string } = {}) {
  const message = crypto.randomUUID();
  const proposal = crypto.randomUUID();
  const files = JSON.stringify((opts.files ?? []).map((name) => ({ name, contentType: "application/pdf", size: 90_000 })));
  await raw(
    `insert into mail_messages (id, plant_id, mailbox_id, graph_id, internet_message_id, from_address, subject, excerpt, attachments, state, received_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'processed', now() - make_interval(hours => $10))`,
    [message, p, box, `gmail:${message}`, `<${message}@t>`, opts.from ?? OFFICE, opts.subject ?? SUBJECT, opts.body ?? FORWARD, files, Math.round((opts.daysAgo ?? 2) * 24)],
  );
  const lines = ["10000", "10000", "5000", "5000"].map((qty) => ({ itemCode: "", description: "נייר חום Bio", qty }));
  const payload = { text: OWN, order: { customer: opts.customer ?? MM, orderNo: "", lines }, file: "", gate: { isOrder: true, reason: opts.gateReason ?? "בקשה לפתוח הזמנות, עם כמויות", by: "xai" } };
  await raw(
    `insert into mail_proposals (id, plant_id, message_id, kind, confidence, summary, payload, status, result) values ($1, $2, $3, 'new_order', 0.8, 'הזמנה מהמייל', $4, $5, $6)`,
    [proposal, p, message, JSON.stringify(payload), opts.status ?? "pending", opts.result ?? ""],
  );
  return { message, proposal };
}
const proposalRow = async (id: string) => ((await raw(`select status, decided_by_name, reason from mail_proposals where id = $1`, [id])) as { status: string; decided_by_name: string; reason: string }[])[0]!;
const eventsOf = async (id: string) => (await raw(`select action, detail, message_id from mail_events where proposal_id = $1`, [id])) as { action: string; detail: string; message_id: string }[];
const examples = async (p: string) => ((await raw(`select count(*)::int as n from mail_examples where plant_id = $1`, [p])) as { n: number }[])[0]!.n;

test("an item already in the queue, orders not opened: the system rejects it as 'לא הזמנה – ממתין למייל עם תעודות משלוח' on the next pull, with an event row and no training example; an old order, another quantity, another customer, an unread file and a manager's 'this is an order' change nothing", async () => {
  const p = await plant("מפעל כלל לקוח 3");
  await mmCustomer(p);
  const inbox = fakeInbox();
  void inbox;
  try {
    must(await api.connectGmail({ address: "user4@example.com", password: "abcd efgh ijkl mnop" }));
    const box = ((await raw(`select id from mailboxes where plant_id = $1`, [p])) as { id: string }[])[0]!.id;
    const item = await queueItem(p, box);
    const other = await queueItem(p, box, { from: "user113@example.com", subject: "עיבודים", body: OWN, customer: "לקוח אחר דוגמה" });
    const scan = await queueItem(p, box, { files: ["scan0012.pdf"] });
    const forced = await queueItem(p, box, { gateReason: 'המנהל סימן "זו הזמנה" (מנהל)' });
    // הזמנה של מ.מ. מלפני ההודעה באותה כמות, והזמנה חדשה של מ.מ. בכמות אחרת: לא ראיה שההזמנות של ההודעה נפתחו
    const old = must(await api.createOrder({ jobNo: "5001", orderNo: "MM-OLD", customer: `${MM} בע"מ`, itemCode: "BIO-70", description: "נייר חום Bio", qty: 10000, gross: 10000, dueDate: "2027-01-20" }));
    await raw(`update orders set created_at = now() - interval '10 days' where id = $1`, [old.id]);
    must(await api.createOrder({ jobNo: "5002", orderNo: "MM-OTHER", customer: `${MM} בע"מ`, itemCode: "KRAFT-1", description: "קראפט לבן", qty: 7777, gross: 7777, dueDate: "2027-01-20" }));

    // בדיקת הקבלה (regatePreview, קריאה בלבד) מראה את אותו כלל, בלי לשנות. היא לא יודעת על "זו הזמנה" של מנהל — הסגירה כן
    const preview = await regatePreview(p);
    assert.deepEqual(preview.wouldClose.map((r) => r.kind), ["customer_heads_up", "customer_heads_up"]);
    assert.deepEqual(new Set(preview.wouldClose.map((r) => r.id)), new Set([item.proposal, forced.proposal]));
    assert.equal((await proposalRow(item.proposal)).status, "pending");

    asked = 0;
    must(await api.pullGmailNow());
    const row = await proposalRow(item.proposal);
    assert.deepEqual([row.status, row.decided_by_name], ["rejected", "מערכת"]);
    assert.equal(row.reason, "לא הזמנה – ממתין למייל עם תעודות משלוח (אצל מ.מ. הזמנות נפתחות רק ממייל עם תעודות משלוח)");
    assert.doesNotMatch(row.reason, /כפיל/, "not sure the orders were opened: not a duplicate");
    const events = await eventsOf(item.proposal);
    assert.equal(events.length, 1, "one event row");
    assert.deepEqual([events[0]!.action, events[0]!.message_id], ["skip", item.message]);
    assert.match(events[0]!.detail, /ירד מהתור \(כלל לפי לקוח\): FW: עיבודים · מ־office@plant\.example · לא הזמנה – ממתין למייל עם תעודות משלוח/);
    assert.equal(await examples(p), 0, "a system rejection is not a negative example");
    assert.equal(asked, 0);

    for (const untouched of [other, scan, forced]) assert.equal((await proposalRow(untouched.proposal)).status, "pending");
    // משיכה נוספת: אין שורת יומן שנייה
    must(await api.pullGmailNow());
    assert.equal((await eventsOf(item.proposal)).length, 1);
  } finally {
    setInboxOpener(null);
  }
});

test("an item already in the queue, and מ.מ.'s orders were opened after it: rejected as 'כפילות – הזמנות מ.מ. נפתחו…' — by an order in one of its quantities, or by an order opened from the later mail with the delivery notes; no training example either way", async () => {
  // 1. הזמנה של מ.מ. שנפתחה אחרי ההודעה, באחת הכמויות שלה
  const p = await plant("מפעל כלל לקוח 4");
  await mmCustomer(p);
  const box = `box-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into mailboxes (id, plant_id, user_id, address, status, source) values ($1, $2, 'gmail', 'orders@t.test', 'connected', 'gmail')`, [box, p]);
  const item = await queueItem(p, box);
  must(await api.createOrder({ jobNo: "5101", orderNo: "MM-88231", customer: `${MM} בע"מ`, itemCode: "BIO-70", description: "נייר חום Bio 70 גרם", qty: 10000, gross: 10000, dueDate: "2027-01-20" }));
  assert.equal(await closeQueuedHeadsUps(p), 1);
  const row = await proposalRow(item.proposal);
  assert.deepEqual([row.status, row.decided_by_name], ["rejected", "מערכת"]);
  assert.equal(row.reason, "כפילות – הזמנות מ.מ. נפתחו (פקע 5101); אצל מ.מ. נפתחות רק ממייל עם תעודות משלוח");
  const events = await eventsOf(item.proposal);
  assert.deepEqual(events.map((e) => e.action), ["duplicate"]);
  assert.match(events[0]!.detail, /כפילות – הזמנות מ\.מ\. נפתחו \(פקע 5101\)/);
  assert.equal(await examples(p), 0);
  assert.equal(await closeQueuedHeadsUps(p), 0, "nothing left to close");

  // 2. ההזמנה נפתחה מהמייל המאוחר עם תעודות המשלוח (הצעה שאושרה; האישור משוחזר כאן ישירות במסד)
  const q = await plant("מפעל כלל לקוח 5");
  await mmCustomer(q);
  const box2 = `box-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into mailboxes (id, plant_id, user_id, address, status, source) values ($1, $2, 'gmail', 'orders@t.test', 'connected', 'gmail')`, [box2, q]);
  const second = await queueItem(q, box2);
  // מייל מאושר של לקוח אחר, ומייל מאושר של מ.מ. בלי קבצים: לא ראיה
  await queueItem(q, box2, { from: "user113@example.com", body: OWN, customer: "לקוח אחר דוגמה", files: ["PO_1.pdf"], daysAgo: 1, status: "approved", result: "נפתחה הזמנה 26/00070" });
  await queueItem(q, box2, { daysAgo: 1, status: "approved", result: "נפתחה הזמנה 26/00071" });
  const waiting = await queueItem(q, box2, { daysAgo: 3 });
  assert.equal(await closeQueuedHeadsUps(q), 2);
  assert.match((await proposalRow(second.proposal)).reason, /^לא הזמנה – ממתין למייל עם תעודות משלוח/);
  // עכשיו המייל עם התעודות אושר
  const third = await queueItem(q, box2);
  await queueItem(q, box2, { files: ["תעודת משלוח 88231.pdf", "תעודת משלוח 88232.pdf"], daysAgo: 1, status: "approved", result: "נפתחה הזמנה 26/00077 · פקעות 5201, 5202" });
  assert.equal(await closeQueuedHeadsUps(q), 1);
  assert.equal((await proposalRow(third.proposal)).reason, "כפילות – הזמנות מ.מ. נפתחו (נפתחה הזמנה 26/00077 · פקעות 5201, 5202); אצל מ.מ. נפתחות רק ממייל עם תעודות משלוח");
  assert.deepEqual((await eventsOf(third.proposal)).map((e) => e.action), ["duplicate"]);
  assert.match((await proposalRow(waiting.proposal)).reason, /^לא הזמנה – ממתין/);
  assert.equal(await examples(q), 0);
});
