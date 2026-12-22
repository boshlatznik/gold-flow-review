// המבלט כתוב רק בקובץ הגרפיקה (18.11.2026, פריט b2a3a2fa בתור): לקוח ב, "Fwd: עיצוב צלחת (תפוח אדמה ) - תערוכת האורות", בגוף
// "רצ"ב גרפיקות לצלחת פיט לתפוח אדמה, בבקשה להדפיס 3,000 יח' לאישורך", מצורף Potato_Plate_Print.pdf. אין מספר הזמנת לקוח במייל.
// בחותמת הגרפיקה: "משה יוסף 162331". הפקע כבר פתוחה: 192730, לקוח ב בע"מ, "סירות - MY162331", מק״ט BOX1374, 3,440 יח׳,
// הזמנת לקוח 5351. אותו מבלט גם ב־189980 (הזמנה 5315) שהסתיימה. המייל נכנס לתור כ"הזמנה חדשה" ב־30%.
// 1. מספרי מבלט מהקבצים המצורפים: שכבת הטקסט של ה־PDF, ואם המספר מצויר — מהחותמת שבתמונה. 2. 162331 = MY162331 = Dot162331.
// 3. מבלט של פקע פתוחה של אותו לקוח = "כבר נפתחה", גם בלי מספר הזמנה וגם כשהכמות אחרת.
import assert from "node:assert/strict";
import { test } from "node:test";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { dieShaped, setStampFetcher } from "@/lib/mes/mail/artwork-stamp.server";
import { setInboxOpener, type InboxClient } from "@/lib/mes/mail/gmail.server";
import { setGateFetcher } from "@/lib/mes/mail/order-gate.server";
import { attachmentNumbers, dieKnown } from "@/lib/mes/mail/thread-jobs.server";

process.env.XAI_API_KEY = "test-xai";
process.env.MAIL_AI = "off";
// השער המדומה אומר "הזמנה" (כך המייל נכנס לתור); קורא ההזמנות לא זמין בבדיקות
const CUSTB = 'לקוח ב בע"מ';
const fakeXai: typeof fetch = async (_url, init) => {
  const req = JSON.parse(String(init?.body ?? "{}")) as { messages?: { content?: { type: string; text?: string }[] }[] };
  const texts = (req.messages?.[0]?.content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "");
  if (!texts[0]?.startsWith("אתה מסנן")) return new Response("reader not available in tests", { status: 500 });
  const content = JSON.stringify({ isOrder: true, reason: "בקשה להדפיס 3,000 יח׳", customer: CUSTB, orderNo: "", items: [{ item: "צלחת פיט", qty: "3000" }] });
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
  const uid = `ad-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  return must(await api.bootstrap({ plantName: name })).plantId;
}
/** פקע: המבלט במאפיין השטאנץ (trait), או רק בתיאור / במק״ט, כמו בפקעות של לקוח ב ("סירות - MY162331") */
async function job(p: { jobNo: string; orderNo: string; customer?: string; description?: string; itemCode?: string; trait?: string; qty?: number; done?: boolean }) {
  const { id } = must(await api.createOrder({ jobNo: p.jobNo, orderNo: p.orderNo, customer: p.customer ?? CUSTB, itemCode: p.itemCode ?? "BOX1374", description: p.description ?? "סירות - MY162331", qty: p.qty ?? 3440, gross: p.qty ?? 3440, dueDate: "2026-12-20" }));
  if (p.trait) await raw(`update orders set center_traits = $2 where id = $1`, [id, JSON.stringify({ die: { dot: p.trait } })]);
  const { id: woId } = must(await api.advanceOrder({ orderId: id, qty: p.qty ?? 3440, gross: p.qty ?? 3440 }));
  if (p.done) await raw(`update work_orders set status = 'done' where id = $1`, [woId]);
}

const SUBJECT = "Fwd: עיצוב צלחת (תפוח אדמה ) - תערוכת האורות";
const BODY = 'רצ"ב גרפיקות לצלחת פיט לתפוח אדמה, בבקשה להדפיס 3,000 יח\' לאישורך';
/** מה שיש בשכבת הטקסט של קובץ הגרפיקה האמיתי: המספר ומידות הפריסה. השם והכיתוב מצוירים, לא טקסט */
const PDF_TEXT = ["162331", "143.0", "187.0", "100 x 100"];
const mailOf = (over: Partial<Parameters<typeof dieKnown>[1]> = {}) => ({ subject: SUBJECT, body: BODY, fileNames: ["Potato_Plate_Print.pdf"], texts: [PDF_TEXT.join("\n")], ...over });

test("the numbers in an artwork file's text that could be a die: a 5–6 digit number standing alone — not a dimension, a barcode or a date; a stamp reading is kept only in the shape of a die number", () => {
  assert.deepEqual(attachmentNumbers([PDF_TEXT.join("\n")]), ["162331"]);
  assert.deepEqual(attachmentNumbers(["7290012345678 20/10/2026 143.0 187.0 12345.5 300 gr 156043 מ\"מ"]), []);
  assert.deepEqual(attachmentNumbers(["Moshe 162331 rev 2", "DIE 156043"]), ["162331", "156043"]);
  assert.deepEqual(["162331", "MY162331", "Dot 162331", "DGLW6583", "143.0", "7290012345678", "WHAT A POTATO", "0580000004"].map(dieShaped), ["162331", "MY162331", "Dot162331", "", "", "", "", ""]);
});

test("the same die in every spelling — 162331, MY162331, Dot162331, DOT162331 — against the job's die trait, its description or its item code", async () => {
  const p = await plant("מפעל מבלט בקובץ 1");
  await job({ jobNo: "192730", orderNo: "5351" }); // בתיאור: "סירות - MY162331"
  await job({ jobNo: "200001", orderNo: "6001", description: "קופסה", itemCode: "BOX2000", trait: "Dot156043" });
  await job({ jobNo: "200002", orderNo: "6002", description: "מגש", itemCode: "MY171593" });
  for (const said of ["162331", "MY162331", "Dot162331", "DOT162331"]) {
    const found = await dieKnown(p, mailOf({ texts: [said] }), CUSTB);
    assert.deepEqual(found.known?.jobs.map((j) => j.jobNo), ["192730"], said);
  }
  assert.deepEqual((await dieKnown(p, mailOf({ texts: ["156043"] }), CUSTB)).known?.jobs.map((j) => j.jobNo), ["200001"], "the die trait");
  assert.deepEqual((await dieKnown(p, mailOf({ texts: ["171593"] }), CUSTB)).known?.jobs.map((j) => j.jobNo), ["200002"], "the item code");
  assert.equal((await dieKnown(p, mailOf({ texts: ["162332"] }), CUSTB)).known, null, "one digit off is another number");
});

test("the real case: an open job of that customer with the die is 'already opened' — with no customer order number in the mail, and with another quantity (3,000 in the mail, 3,440 in the job)", async () => {
  const p = await plant("מפעל מבלט בקובץ 2");
  await job({ jobNo: "192730", orderNo: "5351" });
  await job({ jobNo: "192729", orderNo: "5351" });
  await job({ jobNo: "189980", orderNo: "5315", done: true });
  const found = await dieKnown(p, mailOf(), CUSTB);
  assert.equal(found.known?.kind, "already_open");
  assert.equal(found.known?.basis, "die");
  assert.equal(found.known?.orderNo, "5351");
  assert.deepEqual(found.known?.jobs.map((j) => [j.jobNo, j.qty]), [["192729", 3440], ["192730", 3440]], "the jobs of the open order");
  assert.match(found.known!.summary, /כבר נפתחה: פקעות 192729, 192730 \(מבלט 162331 מתוך קובץ הגרפיקה\) · הזמנת לקוח 5351/);
  assert.match(found.known!.text, /אותו מבלט גם בפקע 189980/);
  assert.match(found.known!.text, /הכמות שבמייל לא הושוותה/);
});

test("the die repeats on repeat orders: when every job with it is finished it is not 'already opened' — a note for the approver; and a number that is another customer's die, or with no known customer, decides nothing", async () => {
  const p = await plant("מפעל מבלט בקובץ 3");
  await job({ jobNo: "189980", orderNo: "5315", done: true });
  await job({ jobNo: "300001", orderNo: "7001", customer: "לקוח אחר בע\"מ", description: "קופסה - MY156043" });
  const finished = await dieKnown(p, mailOf(), CUSTB);
  assert.equal(finished.known, null);
  assert.match(finished.note, /אותו מבלט \(162331, מתוך קובץ הגרפיקה\) כמו פקע 189980 שכבר הסתיימה — אולי הזמנה חוזרת/);
  assert.deepEqual(await dieKnown(p, mailOf({ texts: ["156043"] }), CUSTB), { known: null, note: "" }, "another customer's die");
  assert.deepEqual(await dieKnown(p, mailOf(), ""), { known: null, note: "" }, "no known customer: a bare number is just a number");
});

async function artworkPdf(lines: string[]): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  lines.forEach((line, i) => page.drawText(line, { x: 60, y: 780 - i * 24, size: 12, font }));
  return Buffer.from(await doc.save());
}

function fakeInbox() {
  const inbox = new Map<number, Buffer>();
  let next = 1;
  const add = (messageId: string, pdf: Buffer, name = "Potato_Plate_Print.pdf") => {
    const mime = [
      `Message-ID: <${messageId}>`, "From: Custb <user20@example.com>", "To: user4@example.com", `Subject: ${SUBJECT}`, "Date: Thu, 22 Oct 2026 13:57:00 +0300", "MIME-Version: 1.0",
      'Content-Type: multipart/mixed; boundary="b1"', "", "--b1", "Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: base64", "", Buffer.from(BODY).toString("base64"),
      "--b1", `Content-Type: application/pdf; name="${name}"`, `Content-Disposition: attachment; filename="${name}"`, "Content-Transfer-Encoding: base64", "", pdf.toString("base64"), "--b1--", "",
    ];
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

/** קריאת החותמת המדומה: עונה מה שהבדיקה קבעה, וסופרת כמה פעמים נשאלה */
let stampAsked = 0;
let stampAnswer: string | null = null;
let stampPictures = 0;
const fakeStamp: typeof fetch = async (_url, init) => {
  stampAsked += 1;
  const req = JSON.parse(String(init?.body ?? "{}")) as { messages?: { content?: { type: string; image_url?: { url?: string } }[] }[] };
  stampPictures = (req.messages?.[0]?.content ?? []).filter((c) => c.type === "image_url" && c.image_url?.url?.startsWith("data:image/png;base64,")).length;
  if (stampAnswer === null) return new Response("vision not available", { status: 500 });
  return new Response(JSON.stringify({ choices: [{ message: { content: stampAnswer } }] }), { status: 200, headers: { "Content-Type": "application/json" } });
};

async function pulled(p: string) {
  return (await raw(`select kind, status, summary, ambiguity, payload from mail_proposals where plant_id = $1 order by created_at`, [p])) as { kind: string; status: string; summary: string; ambiguity: string; payload: string }[];
}

test("through the Gmail inbox, the real mail: the die number is live text in the PDF — the item waits as 'already opened' with job 192730, not as a new order; the picture is not read when the text was enough", async () => {
  const p = await plant("מפעל מבלט בקובץ 4");
  await job({ jobNo: "192730", orderNo: "5351" });
  await raw(`insert into customers (id, plant_id, name, tax_id, email) values ($1, $2, $3, '519000095', 'user20@example.com')`, [crypto.randomUUID(), p, CUSTB]);
  const box = fakeInbox();
  setStampFetcher(fakeStamp);
  try {
    must(await api.connectGmail({ address: "user4@example.com", password: "abcd efgh ijkl mnop" }));
    box.add("potato@custb", await artworkPdf(PDF_TEXT));
    stampAsked = 0;
    const res = must(await api.pullGmailNow());
    assert.equal(res.saved, 1);
    const rows = await pulled(p);
    assert.equal(rows.length, 1);
    assert.deepEqual([rows[0]!.kind, rows[0]!.status], ["already_open", "pending"], rows[0]!.summary);
    assert.match(rows[0]!.summary, /כבר נפתחה: פקע 192730 \(מבלט 162331 מתוך קובץ הגרפיקה\) · הזמנת לקוח 5351/);
    const update = JSON.parse(rows[0]!.payload).update;
    assert.deepEqual([update.basis, update.orderNo, update.jobs[0].jobNo], ["die", "5351", "192730"]);
    assert.equal(stampAsked, 0, "the text layer had the number");
  } finally {
    setInboxOpener(null);
    setStampFetcher(null);
  }
});

test("the stamp number is outlined, not text: the picture is read once as a fallback and gives the same result; when that reading is not available the mail still waits as a new order, and nothing fails", async () => {
  const p = await plant("מפעל מבלט בקובץ 5");
  await job({ jobNo: "192730", orderNo: "5351" });
  await raw(`insert into customers (id, plant_id, name, tax_id, email) values ($1, $2, $3, '519000095', 'user20@example.com')`, [crypto.randomUUID(), p, CUSTB]);
  const box = fakeInbox();
  setStampFetcher(fakeStamp);
  try {
    must(await api.connectGmail({ address: "user4@example.com", password: "abcd efgh ijkl mnop" }));
    // רק מידות בשכבת הטקסט; המספר בחותמת מצויר
    box.add("outlined@custb", await artworkPdf(["143.0", "187.0"]));
    stampAsked = 0;
    // מה שחוזר מהתמונה אינו אמין: מספר בצורת מבלט נשאר, השאר נזרק
    stampAnswer = JSON.stringify({ numbers: ["162331", "143.0", "WHAT A POTATO"] });
    must(await api.pullGmailNow());
    let rows = await pulled(p);
    assert.deepEqual([rows[0]!.kind, rows[0]!.status], ["already_open", "pending"], rows[0]!.summary);
    assert.match(rows[0]!.summary, /פקע 192730 \(מבלט 162331 מהחותמת שבקובץ הגרפיקה\)/);
    assert.equal(stampAsked, 1, "one reading for the mail");
    assert.equal(stampPictures, 1, "the PDF page was drawn to a picture: a vector artwork file has no page image inside it");

    // הקריאה מהתמונה לא זמינה: נשאר "הזמנה חדשה" לבדיקה של אדם
    // קובץ אחר (אותו קובץ שוב היה נחשב אותו מייל)
    box.add("outlined2@custb", await artworkPdf(["143.0", "187.0", "second version"]), "Potato_Plate_Print_v2.pdf");
    stampAnswer = null;
    const res = must(await api.pullGmailNow());
    assert.deepEqual([res.saved, res.failed], [1, 0]);
    rows = await pulled(p);
    assert.equal(rows[1]!.kind, "new_order");
  } finally {
    setInboxOpener(null);
    setStampFetcher(null);
  }
});
