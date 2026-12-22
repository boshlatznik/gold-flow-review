// מייל יוצא של איש צוות שלנו, והצעת מחיר, אינם הזמנה של לקוח (18.11.2026, פריט bffb0286 בתור): user16@example.com,
// "Re: Customer chocolate", "בהמשך לשיחתנו להלן עלות עבור ייצור מארז 4 פרלינים": 2 סוגים, 4,000 שחור + 2,000 פנטון ורוד = 6,000 יח׳,
// עלות יחידה 1.65 ₪. זו התשובה של עובד לטלי מ־Tory, שביקשה הצעת מחיר ("אבקש הצעת מחיר"). נכנס לתור כ"הזמנה חדשה" ב־80%.
// 1. השולח הוא איש צוות שלנו — מייל יוצא, לעולם לא הזמנה של לקוח בעצמו. 2. לשון של הצעת מחיר — הצעה, למודול ההצעות; גם בקשה
//    של לקוח להצעה אינה הזמנה. 3. רק אישור מפורש של הלקוח, או הזמנת רכש שלו, הופכים הצעה להזמנה.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { setInboxOpener, type InboxClient } from "@/lib/mes/mail/gmail.server";
import { setGateFetcher } from "@/lib/mes/mail/order-gate.server";
import { authoredByUs, orderApproval, quoteLanguage, quoteRequest } from "@/lib/mes/mail/outgoing";
import { preRule } from "@/lib/mes/mail/pre-rules";

process.env.XAI_API_KEY = "test-xai";
process.env.MAIL_AI = "off";
// השער המדומה תמיד אומר "הזמנה" (כמו שקרה באמת, ב־80%): מה שלא נסגר בכלל — נכנס לתור
let asked = 0;
const fakeXai: typeof fetch = async (_url, init) => {
  const req = JSON.parse(String(init?.body ?? "{}")) as { messages?: { content?: { type: string; text?: string }[] }[] };
  const texts = (req.messages?.[0]?.content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "");
  if (!texts[0]?.startsWith("אתה מסנן")) return new Response("reader not available in tests", { status: 500 });
  asked += 1;
  const content = JSON.stringify({ isOrder: true, reason: "כמויות ומחיר ליחידה", customer: "Customer chocolate", orderNo: "", items: [{ item: "מארז 4 פרלינים", qty: "6000" }] });
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200, headers: { "Content-Type": "application/json" } });
};
setGateFetcher(fakeXai);
globalThis.fetch = fakeXai;

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const TAMIR = "user16@example.com";
const TALI = "user158@example.com";
const REQUEST = "שלום עובד,\nאבקש הצעת מחיר למארז 4 פרלינים, 2 סוגים, הדפסה שחור ופנטון.\nתודה, טלי";
const QUOTE = "טלי שלום,\nבהמשך לשיחתנו להלן עלות עבור ייצור מארז 4 פרלינים:\n2 סוגים, הדפסה שחור + פנטון\n4,000 יח׳ שחור + 2,000 יח׳ פנטון ורוד = 6,000 יח׳\nעלות יחידה 1.65 ₪\nבברכה, עובד";
const QUOTED_REQUEST = `בתאריך יום ג׳, 20 באוק׳ 2026 ב-10:25 מאת Tali <${TALI}>:\n> ${REQUEST.replace(/\n/g, "\n> ")}`;
const TAMIR_REPLY = `${QUOTE}\n\n${QUOTED_REQUEST}`;
const QUOTED_QUOTE = `בתאריך יום א׳, 25 באוק׳ 2026 ב-12:53 מאת a worker <${TAMIR}>:\n> ${QUOTE.replace(/\n/g, "\n> ")}`;

test("who wrote the mail: our staff replying or writing is outgoing; a forward of a customer's mail is not (most orders arrive that way); a forward of a mail we wrote is", () => {
  assert.equal(authoredByUs({ from: TAMIR, subject: "Re: Customer chocolate", body: TAMIR_REPLY }), true);
  assert.equal(authoredByUs({ from: "a worker <user16@example.com>", subject: "Customer chocolate", body: QUOTE }), true);
  // gil@ / office@ מעבירים הזמנה של לקוח: השולח המקורי הוא שקובע
  assert.equal(authoredByUs({ from: "user18@example.com", subject: "FW: הזמנת רכש 660391", body: "From: Buyer <user152@example.com>\nSent: Monday\nSubject: הזמנת רכש 660391\n\nמצורפת הזמנה" }), false);
  assert.equal(authoredByUs({ from: "user46@example.com", subject: "Fwd: הזמנת טובין:5375", body: "---------- Forwarded message ---------\nמאת: Custb <user20@example.com>\nמצורף" }), false);
  // העברה בלי כותרות (רק קבצים): לא מניחים שזה מייל שלנו
  assert.equal(authoredByUs({ from: "user46@example.com", subject: "FW: הזמנה", body: "" }), false);
  // העברה של מייל שאנחנו כתבנו
  assert.equal(authoredByUs({ from: "user18@example.com", subject: "FW: Customer chocolate", body: `From: a worker <${TAMIR}>\nTo: Tali\n\n${QUOTE}` }), true);
  assert.equal(authoredByUs({ from: TALI, subject: "Re: Customer chocolate", body: "מאושר" }), false);
});

test("quote language, a request for a quote, and an explicit approval — three different things", () => {
  assert.equal(quoteLanguage(QUOTE), true);
  for (const said of ["הצעת מחיר מצורפת", "להלן עלות עבור 5,000 יח׳", "מחיר ליחידה 0.42", "1.65 ₪ ליחידה", "$0.42 each", "Our best price per unit is 0.42"]) assert.equal(quoteLanguage(said), true, said);
  for (const said of ["מצורפת הזמנה 5375", "מתי זה יוצא?", "השקית מאושרת להדפסה"]) assert.equal(quoteLanguage(said), false, said);

  for (const said of [REQUEST, "נא לשלוח הצעת מחיר ל-10,000 יח׳", "אשמח לקבל הצעת מחיר", "בקשה להצעת מחיר", "Please send a quote for 5,000 boxes", "RFQ - gift box"]) assert.equal(quoteRequest(said), true, said);
  for (const said of ["בהמשך להצעת המחיר שלכם, מצורפת הזמנה", "מאשרים את הצעת המחיר", QUOTE]) assert.equal(quoteRequest(said), false, said);

  for (const said of ["מאשרים את ההצעה, נא לייצר", "ההצעה מאושרת", "נא להתקדם עם 6,000 יח׳", "Approved, please proceed"]) assert.equal(orderApproval(said), true, said);
  for (const said of [REQUEST, QUOTE, "תודה"]) assert.equal(orderApproval(said), false, said);
});

test("the rule: our outgoing quote and a customer's request for a quote are not orders; a customer's PO, an explicit approval, and a bare approval of our quote go on to the usual routing", () => {
  // המייל האמיתי
  const real = preRule({ from: TAMIR, subject: "Re: Customer chocolate", body: TAMIR_REPLY });
  assert.deepEqual([real?.kind, real?.docType], ["our_quote", "other_topic"]);
  assert.match(real!.reason, /הצעת מחיר שאות הזהב שלחה ללקוח, שטרם אושרה/);
  // מייל יוצא בלי לשון של הצעה: עדיין לא הזמנה של לקוח
  assert.equal(preRule({ from: TAMIR, subject: "Re: Customer chocolate", body: "טלי שלום, אחזור אלייך מחר.\n\n" + QUOTED_REQUEST })?.kind, "our_mail");
  // איש צוות שמעביר הזמנה של לקוח, ואיש צוות עם קובץ הזמנה של לקוח: לא נסגרים
  assert.equal(preRule({ from: "user18@example.com", subject: "FW: הזמנה חדשה", body: `From: Tali <${TALI}>\n\nמצורפת הזמנה ל-6,000 יח׳`, fileNames: [] }), null);
  assert.equal(preRule({ from: TAMIR, subject: "Re: Customer chocolate", body: TAMIR_REPLY, fileNames: ["PO_4411.pdf"] }), null);
  // איש צוות שעונה ומצרף מסמך שאינו ידוע (אולי הזמנה סרוקה של הלקוח), בלי לשון של הצעה: לא נסגר כ"מייל יוצא" — הקובץ ייקרא
  assert.equal(preRule({ from: TAMIR, subject: "Re: הזמנה מ-Tory", body: "מצורף\n\n" + QUOTED_REQUEST, fileNames: ["scan0012.pdf"] }), null);
  // הצעת מחיר שיצאה כקובץ מצורף: עדיין הצעה שלנו
  assert.equal(preRule({ from: TAMIR, subject: "Re: Customer chocolate", body: "טלי שלום, מצורפת הצעת מחיר.\n\n" + QUOTED_REQUEST, fileNames: ["quote-tory.pdf"] })?.kind, "our_quote");

  // הבקשה של הלקוח להצעת מחיר
  const asks = preRule({ from: TALI, subject: "Customer chocolate", body: REQUEST });
  assert.equal(asks?.kind, "quote_request");
  // הלקוח מאשר במפורש: זה מה שהופך הצעה להזמנה — לא נסגר
  assert.equal(preRule({ from: TALI, subject: "Re: Customer chocolate", body: `מאשרים את ההצעה, נא לייצר 6,000 יח׳\n\n${QUOTED_QUOTE}` }), null);
  // "מאושר" לבדו בתגובה להצעת המחיר שלנו: אישור של ההצעה, לא אישור גרפיקה
  assert.equal(preRule({ from: TALI, subject: "Re: Customer chocolate", body: `מאושר, תודה\n\n${QUOTED_QUOTE}` }), null);
  // "מאושר" לבדו בתגובה להגהה: אישור גרפיקה, כמו קודם
  assert.equal(preRule({ from: TALI, subject: "Re: הגהה למארז", body: "מאושר, תודה\n\nבתאריך יום א׳ מאת a worker <user16@example.com>:\n> מצורפת הגהה לאישור" })?.kind, "graphics");
  // לקוח שמזכיר את ההצעה ומצרף הזמנה: לא בקשה להצעה
  assert.equal(preRule({ from: TALI, subject: "הזמנה", body: "בהמשך להצעת המחיר שלכם, מצורפת הזמנה", fileNames: ["PO_4411.pdf"] }), null);
});

function fakeInbox() {
  const inbox = new Map<number, Buffer>();
  let next = 1;
  const add = (messageId: string, from: string, subject: string, body: string) => {
    const mime = [`Message-ID: <${messageId}>`, `From: ${from}`, "To: user4@example.com", `Subject: ${subject}`, "Date: Sun, 25 Oct 2026 12:53:00 +0200", "MIME-Version: 1.0", "Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: base64", "", Buffer.from(body).toString("base64"), ""];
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

test("through the Gmail inbox: a worker's quote and Tali's request are decided by the rule with no AI and never reach the order queue — the quote is cataloged for the quotes module, the request opens one task for sales; Tali's approval does go on, and enters the queue", async () => {
  const uid = `oq-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל הצעת מחיר יוצאת" })).plantId;
  await raw(`insert into customers (id, plant_id, name, email) values ($1, $2, 'Customer chocolate', $3)`, [crypto.randomUUID(), p, TALI]);
  const box = fakeInbox();
  try {
    must(await api.connectGmail({ address: "user4@example.com", password: "abcd efgh ijkl mnop" }));
    box.add("request@tory", `Tali <${TALI}>`, "Customer chocolate", REQUEST);
    box.add("quote@gold", `a worker <${TAMIR}>`, "Re: Customer chocolate", TAMIR_REPLY);
    asked = 0;
    const first = must(await api.pullGmailNow());
    assert.deepEqual([first.saved, first.notOrders, first.failed], [0, 2, 0]);
    assert.equal(asked, 0, "both decided by the rule");
    assert.equal(((await raw(`select count(*)::int as n from mail_proposals where plant_id = $1`, [p])) as { n: number }[])[0]!.n, 0);

    const cat = (await raw(`select message_key, category, rule, reason, facts from mail_catalog where plant_id = $1`, [p])) as { message_key: string; category: string; rule: string; reason: string; facts: { outgoing?: boolean } | string }[];
    const of = (key: string) => cat.find((c) => c.message_key === key)!;
    const out = (key: string) => {
      const f = of(key).facts;
      return Boolean((typeof f === "string" ? (JSON.parse(f) as { outgoing?: boolean }) : f).outgoing);
    };
    assert.deepEqual([of("<quote@gold>").category, of("<quote@gold>").rule, out("<quote@gold>")], ["customer_quote", "gate-pre-rule", true]);
    assert.match(of("<quote@gold>").reason, /טרם אושרה/);
    assert.deepEqual([of("<request@tory>").category, out("<request@tory>")], ["customer_quote", false]);

    // הבקשה של הלקוח: משימה אחת למכירות. ההצעה שיצאה מאיתנו: בלי משימה
    const tasks = (await raw(`select title, assignee_role, description from tasks where plant_id = $1 and id like 'mail-quote-%'`, [p])) as { title: string; assignee_role: string; description: string }[];
    assert.deepEqual(tasks.map((t) => [t.title, t.assignee_role]), [["בקשה להצעת מחיר: Customer chocolate", "sales"]]);
    assert.match(tasks[0]!.description, /tali@tory-example\.co\.il/);

    // הלקוח מאשר את ההצעה: זה כבר לא נסגר בכלל — עובר לשער, ונכנס לתור
    box.add("approve@tory", `Tali <${TALI}>`, "Re: Customer chocolate", `מאשרים את ההצעה, נא לייצר 6,000 יח׳\n\n${QUOTED_QUOTE}`);
    const second = must(await api.pullGmailNow());
    assert.equal(second.saved, 1);
    assert.equal(asked, 1, "this one went to the gate");
    const queued = (await raw(`select kind, status from mail_proposals where plant_id = $1`, [p])) as { kind: string; status: string }[];
    assert.deepEqual(queued.map((q) => [q.kind, q.status]), [["new_order", "pending"]]);
    assert.equal(((await raw(`select category from mail_catalog where plant_id = $1 and message_key = '<approve@tory>'`, [p])) as { category: string }[])[0]!.category, "customer_order");
  } finally {
    setInboxOpener(null);
  }
});
