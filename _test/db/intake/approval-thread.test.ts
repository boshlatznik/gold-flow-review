// אישור גרפיקה בשרשור אינו הזמנה חדשה (18.11.2026, פריט 3c6a8295 בתור): "Re: שקית נייר עם ידיות משרוך בד - עמרם אברהם",
// בגוף "השקית של עמרם אברהם מאושרת להדפסה, רכש מס׳ 1814", עם PDF שאינו הזמנה. העבודה כבר הייתה פתוחה: פקע 192494 (לקוח י,
// "שקית SPIRIT עם ידית שרוך לבן", מבלט Dot156043, הזמנת לקוח 1933), והמייל נכנס לתור כ"הזמנה חדשה" ב־30%.
// 1. תגובה שהגוף שלה אישור, בלי קובץ הזמנה — אישור גרפיקה, ומגיעה לקדם דפוס. 2. שרשור שכבר נפתחה ממנו עבודה — תגובה אינה הזמנה חדשה.
// 3. לפני "הזמנה חדשה": גם לפי מבלט ולפי שם המוצר, לא רק לפי מספר ההזמנה (1814 מול 1933).
import assert from "node:assert/strict";
import { test } from "node:test";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { approvalLanguage, replyOwnText, sharedWords } from "@/lib/mes/mail/approval-reply";
import { setInboxOpener, type InboxClient } from "@/lib/mes/mail/gmail.server";
import { setGateFetcher } from "@/lib/mes/mail/order-gate.server";
import { preRule } from "@/lib/mes/mail/pre-rules";
import { hardRule } from "@/lib/mes/mail/pre-rules.server";

process.env.XAI_API_KEY = "test-xai";
process.env.MAIL_AI = "off";
// השער המדומה: "הזמנה" רק כשהבדיקה ביקשה; אחרת השאלה ל־AI היא כישלון של הבדיקה (הכלל היה צריך להכריע)
let gate: { customer: string; orderNo: string } | null = null;
let asked = 0;
const fakeXai: typeof fetch = async (_url, init) => {
  const req = JSON.parse(String(init?.body ?? "{}")) as { messages?: { content?: { type: string; text?: string }[] }[] };
  const texts = (req.messages?.[0]?.content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "");
  if (!texts[0]?.startsWith("אתה מסנן")) return new Response("reader not available in tests", { status: 500 });
  asked += 1;
  const content = JSON.stringify(gate ? { isOrder: true, reason: "הזמנה מלקוח", customer: gate.customer, orderNo: gate.orderNo, items: [{ item: "שקית", qty: "1150" }] } : { isOrder: false, reason: "לא הזמנה", customer: "", orderNo: "", items: [] });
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
  const uid = `at-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  return must(await api.bootstrap({ plantName: name })).plantId;
}
const CUSTJ = "לקוח י";
/** הפקע שכבר פתוחה: 192494, הזמנת לקוח 1933, מבלט Dot156043 */
async function openJob(jobNo = "192494", orderNo = "1933", customer = CUSTJ, dot = "Dot156043", description = "שקית SPIRIT עם ידית שרוך לבן") {
  const { id } = must(await api.createOrder({ jobNo, orderNo, customer, itemCode: `BAG-${jobNo}`, description, qty: 1150, gross: 1150, dueDate: "2026-12-20" }));
  if (dot) await raw(`update orders set center_traits = $2 where id = $1`, [id, JSON.stringify({ die: { dot } })]);
  must(await api.advanceOrder({ orderId: id, qty: 1150, gross: 1150 }));
  return id;
}

const SUBJECT = "Re: שקית נייר עם ידיות משרוך בד - עמרם אברהם";
const OWN = "השקית של עמרם אברהם מאושרת להדפסה, רכש מס׳ 1814";
const QUOTED = "בתאריך יום ג׳, 20 באוק׳ 2026 ב-11:02 מאת a worker <user16@example.com>:\n> מצורפת הפריסה לאישור, מבלט DOT156043\n> תודה";
const BODY = `${OWN}\n\nמקסים\n\n${QUOTED}`;

test("the reply's own text, without the quoted thread, and whether it is approval language", () => {
  assert.equal(replyOwnText(BODY), `${OWN}\n\nמקסים`);
  assert.equal(replyOwnText("Approved for print.\n\nOn Tue, Oct 20, 2026 at 11:02 AM a worker <user108@example.com> wrote:\n> proof attached"), "Approved for print.");
  assert.equal(replyOwnText("מאשרת את הגרפיקה\n\nFrom: a worker\nSent: Tuesday\nSubject: proof"), "מאשרת את הגרפיקה");

  assert.equal(approvalLanguage(OWN), "print");
  assert.equal(approvalLanguage("אישור גרפיקה מצורף"), "print");
  assert.equal(approvalLanguage("Artwork approved, thanks"), "print");
  assert.equal(approvalLanguage("מאושר, תודה"), "bare");
  assert.equal(approvalLanguage("Approved"), "bare");
  // אישור של הצעה / הזמנה עם כמות הוא הזמנה, לא אישור גרפיקה
  assert.equal(approvalLanguage("ההצעה מאושרת, נא לייצר 5,000 יח׳"), "");
  assert.equal(approvalLanguage("Quote approved, please proceed with the order"), "");
  assert.equal(approvalLanguage("מתי זה יוצא?"), "");
});

test("a reply whose own body is an approval, with no order file, is a graphics approval — not when a PO file is attached, not when the approval is only in the quoted thread, not on a first mail", () => {
  const hit = preRule({ subject: SUBJECT, body: BODY, fileNames: ["amram-bag-proof.pdf"], texts: ["Artwork proof - paper bag"] });
  assert.deepEqual([hit?.kind, hit?.docType], ["graphics", "other_topic"]);
  assert.match(hit!.reason, /אישור גרפיקה להדפסה/);
  // קובץ הזמנה חדש (שם של PO, או טקסט שנפתח כהזמנת רכש): ממשיך לניתוב הרגיל
  assert.equal(preRule({ subject: SUBJECT, body: BODY, fileNames: ["PO_1814.pdf"] }), null);
  assert.equal(preRule({ subject: SUBJECT, body: BODY, fileNames: ["scan.pdf"], texts: ["הזמנת רכש מספר 1814 כמות 1,150 מחיר 3.20"] }), null);
  // האישור רק בציטוט של המייל הקודם, והתגובה עצמה שואלת משהו אחר
  assert.equal(preRule({ subject: SUBJECT, body: "מתי זה יוצא?\n\nOn Tue wrote:\n> השקית מאושרת להדפסה" }), null);
  // לא תגובה בשרשור
  assert.equal(preRule({ subject: "שקית נייר עם ידיות - עמרם אברהם", body: OWN }), null);
});

test("the same product in two wordings shares words: the thread's subject against the job's description", () => {
  assert.deepEqual(sharedWords(SUBJECT, "שקית SPIRIT עם ידית שרוך לבן"), ["שקית", "ידית", "שרוך"]);
  assert.deepEqual(sharedWords(SUBJECT, "קופסת קרטון למשלוח"), []);
});

test("before 'new order', an existing job is also found by the die in the thread, not only by the customer's order number (1814 against 1933)", async () => {
  const p = await plant("מפעל אישור בשרשור 1");
  await openJob();
  await openJob("192493", "1961");
  const custj = { name: CUSTJ, role: "customer" as const, customerName: CUSTJ };
  const mail = (subject: string, body: string, files: { name: string; size: number }[] = [{ name: "amram-bag-proof.pdf", size: 90_000 }], texts = ["Artwork proof"]) => ({ subject, body, files, texts, partner: custj });
  // קובץ שאינו הגהה ואינו הזמנה (סריקה בלי טקסט): קובץ הגהה לבדו נסגר היום כ"קובצי קדם דפוס" (prepress-files.test.ts)
  const scan = [{ name: "scan0012.pdf", size: 90_000 }];

  // אישור הגרפיקה: נשאר אישור גרפיקה, והסיבה אומרת איזו עבודה
  const approval = await hardRule(p, mail(SUBJECT, BODY));
  assert.equal(approval?.kind, "graphics");
  assert.match(approval!.reason, /העבודה כבר נפתחה: פקע 192493, 192494 \(מבלט DOT156043\)/);

  // תגובה אחרת באותו שרשור (לא אישור): לא הזמנה חדשה, עם הפקע
  const other = await hardRule(p, mail(SUBJECT, `תודה, קיבלתי\n\n${QUOTED}`));
  assert.equal(other?.kind, "thread_reply");
  assert.match(other!.reason, /פקע 192493, 192494 \(מבלט DOT156043\)/);

  // התגובה מבקשת כמות, או הנושא אומר עדכון: לא נסגרת כאן, ממשיכה לניתוב
  assert.equal(await hardRule(p, mail(SUBJECT, `נא לייצר עוד 5,000 יח׳ מאותו מבלט\n\n${QUOTED}`)), null);
  assert.equal(await hardRule(p, mail("Re: עדכון כמות - שקית נייר", `תודה\n\n${QUOTED}`)), null);
  // קובץ הזמנה חדש על אותו מבלט (הזמנה חוזרת): לא נסגר
  assert.equal(await hardRule(p, mail(SUBJECT, `מצורפת הזמנה\n\n${QUOTED}`, [{ name: "PO_2040.pdf", size: 90_000 }])), null);
  // אותו מבלט, אבל הפקעות של לקוח אחר מהשולח: לא סוגר
  const stranger = { name: "לקוח אחר", role: "customer" as const, customerName: "לקוח אחר בע\"מ" };
  assert.equal(await hardRule(p, { ...mail(SUBJECT, `תודה\n\n${QUOTED}`, scan, [""]), partner: stranger }), null);
  // מייל ראשון (לא תגובה) עם המבלט בגוף: לא נסגר בכלל הזה
  assert.equal(await hardRule(p, mail("שקית נייר - עמרם אברהם", "מבלט DOT156043 מצורף", scan, [""])), null);
  // אותם שני מיילים כשהקובץ היחיד הוא הגהה ("…-proof.pdf", "Artwork proof"): קובצי קדם דפוס, לא הזמנה (בעלים 18.11 אחה"צ) — בלי לנקוב בפקע של לקוח אחר
  const proofOnly = await hardRule(p, { ...mail(SUBJECT, `תודה\n\n${QUOTED}`), partner: stranger });
  assert.equal(proofOnly?.kind, "graphics");
  assert.match(proofOnly!.reason, /^קובצי קדם דפוס/);
  assert.doesNotMatch(proofOnly!.reason, /פקע/);
  assert.equal((await hardRule(p, mail("שקית נייר - עמרם אברהם", "מבלט DOT156043 מצורף")))?.kind, "graphics");
});

test("a thread that already produced an order: a later reply is not a new order, also with another subject and no number in it (by the mail's References)", async () => {
  const p = await plant("מפעל אישור בשרשור 2");
  await openJob("192494", "1933", CUSTJ, "");
  const uid = ((await raw(`select user_id from members where plant_id = $1 limit 1`, [p])) as { user_id: string }[])[0]!.user_id;
  const boxId = crypto.randomUUID();
  await raw(`insert into mailboxes (id, plant_id, user_id, address, status, source) values ($1, $2, $3, 'orders@gmail.test', 'connected', 'gmail')`, [boxId, p, uid]);
  const mid = crypto.randomUUID();
  await raw(
    `insert into mail_messages (id, plant_id, mailbox_id, graph_id, internet_message_id, from_address, subject, excerpt, state) values ($1, $2, $3, 'gmail:<first@mail>', '<first@mail>', 'user109@example.com', 'הזמנה לשקיות SPIRIT', 'מצורפת הזמנה 1933', 'processed')`,
    [mid, p, boxId],
  );
  await raw(`insert into mail_proposals (id, plant_id, message_id, kind, summary, payload, status) values ($1, $2, $3, 'new_order', 'הזמנה 1933', $4, 'approved')`, [crypto.randomUUID(), p, mid, JSON.stringify({ order: { orderNo: "1933", customer: CUSTJ } })]);

  const reply = { subject: "Re: שאלה לגבי המשלוח", body: "מתי זה מגיע?", files: [], partner: { name: CUSTJ, role: "customer" as const, customerName: CUSTJ } };
  const byRefs = await hardRule(p, { ...reply, refs: ["<first@mail>"] });
  assert.equal(byRefs?.kind, "thread_reply");
  assert.match(byRefs!.reason, /פקע 192494 \(הזמנה 1933 נפתחה מאותו שרשור\)/);
  // אותו נושא, בלי References
  const byTopic = await hardRule(p, { ...reply, subject: "RE: הזמנה לשקיות SPIRIT" });
  assert.equal(byTopic?.kind, "thread_reply");
  // שרשור אחר
  assert.equal(await hardRule(p, { ...reply, refs: ["<unrelated@mail>"] }), null);
  // ההצעה של המייל הקודם נדחתה (לא נפתחה ממנה הזמנה): לא נסגר
  await raw(`update mail_proposals set status = 'rejected' where plant_id = $1`, [p]);
  assert.equal(await hardRule(p, { ...reply, refs: ["<first@mail>"] }), null);
});

async function proofPdf(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  doc.addPage([595, 842]).drawText("Artwork proof - paper bag with cotton handles", { x: 50, y: 780, size: 12, font });
  return Buffer.from(await doc.save());
}

function fakeInbox() {
  const inbox = new Map<number, Buffer>();
  let next = 1;
  const add = (messageId: string, from: string, subject: string, body: string, opts: { refs?: string; pdf?: { name: string; bytes: Buffer } } = {}) => {
    const head = [`Message-ID: <${messageId}>`, `From: ${from}`, "To: user4@example.com", `Subject: ${subject}`, "Date: Tue, 20 Oct 2026 12:27:00 +0300", ...(opts.refs ? [`In-Reply-To: ${opts.refs}`, `References: ${opts.refs}`] : []), "MIME-Version: 1.0"];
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

test("through the Gmail inbox, the real mail: decided by the rule with no AI, not in the order queue, cataloged as graphics with the job, and one task for prepress — also when pulled again", async () => {
  const p = await plant("מפעל אישור בשרשור 3");
  await openJob();
  await raw(`insert into customers (id, plant_id, name, tax_id, email) values ($1, $2, $3, '519000145', 'user109@example.com')`, [crypto.randomUUID(), p, CUSTJ]);
  const box = fakeInbox();
  try {
    must(await api.connectGmail({ address: "user4@example.com", password: "abcd efgh ijkl mnop" }));
    box.add("approval@mill", "Maxim <user109@example.com>", SUBJECT, BODY, { refs: "<proof@gold>", pdf: { name: "amram-bag-proof.pdf", bytes: await proofPdf() } });
    asked = 0;
    gate = null;
    const res = must(await api.pullGmailNow());
    assert.deepEqual([res.saved, res.notOrders, res.failed], [0, 1, 0]);
    assert.equal(asked, 0, "the rule decided; the AI was not asked");
    const queued = (await raw(`select count(*)::int as n from mail_proposals where plant_id = $1`, [p])) as { n: number }[];
    assert.equal(queued[0]!.n, 0, "nothing in the order queue");
    const cat = (await raw(`select category, rule, reason from mail_catalog where plant_id = $1 and message_key = '<approval@mill>'`, [p])) as { category: string; rule: string; reason: string }[];
    assert.deepEqual([cat[0]?.category, cat[0]?.rule], ["graphics", "gate-pre-rule"]);
    assert.match(cat[0]!.reason, /פקע 192494 \(מבלט DOT156043\)/);
    const tasks = (await raw(`select title, description, assignee_role from tasks where plant_id = $1 and title like 'אישור גרפיקה מהלקוח%'`, [p])) as { title: string; description: string; assignee_role: string }[];
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0]!.title, "אישור גרפיקה מהלקוח: שקית נייר עם ידיות משרוך בד - עמרם אברהם");
    assert.equal(tasks[0]!.assignee_role, "prepress");
    assert.match(tasks[0]!.description, /maxim@mill-example\.co\.il/);
    assert.match(tasks[0]!.description, /פקע 192494/);

    // אותה תיבה שוב מההתחלה: אין משימה שנייה
    await raw(`update mailboxes set last_uid = 0, last_pull_at = null where plant_id = $1`, [p]);
    must(await api.pullGmailNow());
    const again = (await raw(`select count(*)::int as n from tasks where plant_id = $1 and title like 'אישור גרפיקה מהלקוח%'`, [p])) as { n: number }[];
    assert.equal(again[0]!.n, 1);
  } finally {
    setInboxOpener(null);
  }
});

test("a mail the gate does call an order, with no order file and a number we don't have: it waits as a new order, with a note for the approver naming the job that looks the same (die, product name)", async () => {
  const p = await plant("מפעל אישור בשרשור 4");
  await openJob();
  await raw(`insert into customers (id, plant_id, name, tax_id, email) values ($1, $2, $3, '519000145', 'user109@example.com')`, [crypto.randomUUID(), p, CUSTJ]);
  const box = fakeInbox();
  try {
    must(await api.connectGmail({ address: "user4@example.com", password: "abcd efgh ijkl mnop" }));
    // מייל ראשון (לא תגובה), בלי קובץ: הכללים לא סוגרים אותו, וה־AI אומר "הזמנה"
    box.add("first@mill", "Maxim <user109@example.com>", "שקית נייר עם ידיות משרוך בד - עמרם אברהם", "נא לייצר 1,150 שקיות לפי רכש מס׳ 1814");
    gate = { customer: CUSTJ, orderNo: "1814" };
    const res = must(await api.pullGmailNow());
    assert.equal(res.saved, 1);
    const row = ((await raw(`select kind, status, ambiguity from mail_proposals where plant_id = $1`, [p])) as { kind: string; status: string; ambiguity: string }[])[0]!;
    assert.deepEqual([row.kind, row.status], ["new_order", "pending"], "not closed and not blocked: a person decides");
    assert.match(row.ambiguity, /אולי כבר נפתחה: פקע 192494 \(שם דומה: שקית, ידית, שרוך\)/);
    assert.match(row.ambiguity, /גם בחשבשבת/);
  } finally {
    setInboxOpener(null);
    gate = null;
  }
});
