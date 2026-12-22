// P1-1 (18.11.2026): אילו קבצים במייל הם ההזמנה — כלל אחד (mail/order-files.ts) לקליטה, לשער ולקליטה מ־365.
// המקרים מהביקורת של קליטת ההזמנות (17–18.11):
//   • לקוח ג PO262946 — רק חמש תמונות לוגו (JPG), בלי קובץ הזמנה: ההזמנה נבנתה מהלוגו.
//   • לקוח ד 73/051340 — גרפיקה של 19.9MB ליד קובץ ההזמנה.
//   • custr, מייל של 30.10 — שש הזמנות (154156–154161) במייל אחד; 154157 נפתחה פעמיים.
// הקבצים האמיתיים של הלקוחות לא נמצאים בריפו: שמות הקבצים, הגדלים והתוכן כאן נבנו מהעובדות שבביקורת (ראו ה־PR).
import assert from "node:assert/strict";
import { test } from "node:test";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { mailOrders, setInboxOpener, type InboxClient } from "@/lib/mes/mail/gmail.server";
import { fileTexts, setGateFetcher } from "@/lib/mes/mail/order-gate.server";
import { normOrderNo } from "@/lib/mes/mail/duplicates";
import { graphicReason, logoImage, mergeSameOrder, noOrderFileNote, pdfsForText, pickOrderFiles } from "@/lib/mes/mail/order-files";
import { pdfSignal, rankNote, rankPdfs } from "@/lib/mes/mail/file-rank";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

async function plant(name: string) {
  const uid = `of-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  return must(await api.bootstrap({ plantName: name })).plantId;
}

/** JPEG אמיתי לפי הבתים (הקורא בודק את סוג התמונה לפי התוכן), בגודל מבוקש */
function jpeg(size: number): Buffer {
  const b = Buffer.alloc(size, 0x11);
  Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00]).copy(b);
  b[size - 2] = 0xff;
  b[size - 1] = 0xd9;
  return b;
}

/** PDF עם שכבת טקסט (אנגלית), שורה לכל פריט ברשימה */
async function textPdf(lines: string[]): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  lines.forEach((line, i) => page.drawText(line, { x: 50, y: 780 - i * 22, size: 11, font }));
  return Buffer.from(await doc.save());
}

/** הזמנת רכש של custr כטקסט: מספר ההזמנה, CUSTOMER PO# ושורה אחת. (בלי הכותרות שמפעילות את קורא הפריסה של custr) */
const custrPdf = (po: string) =>
  textPdf(["PURCHASE ORDER", `Purchase Order No. ${po}`, "Vendor: Gold Letter Packaging Ind Ltd", "CUSTOMER PO# 1427661", "DATE REQUIRED 11/20/2026", `PCX# 254866-${po} SX7676 CONTENT HANGTAG 5000 EACH 0.0872`]);

/**
 * xAI מזויף: השער עונה "הזמנה"; קורא ההזמנות (בזרימה) מחזיר את מספר ההזמנה שכתוב בטקסט הקובץ, ושורה אחת.
 * תמונה שנשלחה לקריאה נספרת (vision): תמונת לוגו לא אמורה להגיע לשם. כל בקשה אחרת — לא זמינה.
 */
function fakeAi(reader: (requestText: string) => Record<string, unknown> | null) {
  const seen = { vision: 0, reads: 0, gate: [] as string[] };
  const fetcher = (async (_url: unknown, init?: RequestInit) => {
    const bodyText = String(init?.body ?? "");
    const req = JSON.parse(bodyText || "{}") as { stream?: boolean; messages?: { content?: { type: string; text?: string }[] }[] };
    const parts = req.messages?.[0]?.content ?? [];
    const texts = parts.filter((c) => c.type === "text").map((c) => c.text ?? "");
    if (texts[0]?.startsWith("אתה מסנן")) {
      seen.gate.push(texts.join("\n"));
      const content = JSON.stringify({ docType: "customer_order", isOrder: true, reason: "הזמנת רכש מלקוח", customer: "custr International LLC", orderNo: "", items: [{ item: "HANGTAG", qty: "5000" }] });
      return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (!req.stream) return new Response("{}", { status: 503 });
    seen.reads += 1;
    if (parts.some((c) => c.type === "image_url")) seen.vision += 1;
    const answer = reader(texts.slice(1).join("\n"));
    if (!answer) return new Response("{}", { status: 503 });
    const reply = JSON.stringify(answer);
    const enc = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < reply.length; i += 60) controller.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: reply.slice(i, i + 60) } }] })}\n\n`));
        controller.enqueue(enc.encode("data: [DONE]\n\n"));
        controller.close();
      },
    });
    return new Response(stream, { status: 200 });
  }) as typeof fetch;
  return { seen, fetcher };
}

async function withAi<T>(ai: ReturnType<typeof fakeAi>, fn: () => Promise<T>): Promise<T> {
  const realFetch = globalThis.fetch;
  const realKey = process.env.XAI_API_KEY;
  const realMail = process.env.MAIL_AI;
  globalThis.fetch = ai.fetcher;
  setGateFetcher(ai.fetcher);
  process.env.XAI_API_KEY = "test-key";
  process.env.MAIL_AI = "off";
  try {
    return await fn();
  } finally {
    globalThis.fetch = realFetch;
    setGateFetcher(null);
    if (realKey === undefined) delete process.env.XAI_API_KEY;
    else process.env.XAI_API_KEY = realKey;
    if (realMail === undefined) delete process.env.MAIL_AI;
    else process.env.MAIL_AI = realMail;
  }
}

const custrReader = (text: string) => {
  const po = /Purchase Order No\. (\d+)/.exec(text)?.[1];
  return po
    ? { docType: "customer_order", customer: "custr International LLC", orderNo: po, lines: [{ itemCode: `254866-${po}`, productName: "SX7676 CONTENT HANGTAG", details: "", qty: "5000", unitPrice: "0.0872", lineTotal: "436.00" }], text: "" }
    : null;
};

const gateVerdict = (customer: string, orderNo: string) => ({ isOrder: true, reason: "הזמנת רכש", customer, orderNo, items: [{ item: "מגש", qty: "2500" }], by: "xai" as const });

test("signature / logo images and graphics are not order files: image001, small files, Outlook's 'Picture (Device Independent Bitmap)', inline images; .ai/.eps/.psd/.tif, over 8MB, artwork names", () => {
  const img = (name: string, size: number, inline = false) => ({ name, contentType: "image/jpeg", size, inline });
  // לוגו / חתימה
  assert.equal(logoImage(img("image001.jpg", 250_000)), true, "image00N from the mail client, whatever its size");
  assert.equal(logoImage(img("Picture (Device Independent Bitmap) 1.jpg", 180_000)), true, "Outlook's pasted bitmap");
  assert.equal(logoImage(img("custc-logo.jpg", 95_000)), true);
  assert.equal(logoImage(img("לוגו לקוח ג.png", 95_000)), true);
  assert.equal(logoImage(img("scan.jpg", 18_000)), true, "a small image is a signature image");
  assert.equal(logoImage(img("photo.jpg", 900_000, true)), true, "embedded in the mail body (cid)");
  assert.equal(logoImage({ name: "ATT00001.png", contentType: "image/png", size: 70_000 }), true);
  // צילום של הזמנה נשאר
  assert.equal(logoImage(img("WhatsApp Image 2026-11-05 at 10.12.33.jpeg", 320_000)), false, "a phone photo of an order");
  assert.equal(logoImage(img("IMG_4411.jpg", 2_400_000)), false);
  assert.equal(logoImage({ name: "PO_4411.pdf", contentType: "application/pdf", size: 9_000 }), false, "a PDF is never a signature image");
  // גרפיקה
  for (const name of ["BOX1640.ai", "label.eps", "mockup.PSD", "proof.tif", "DOT167203-T_v2.pdf", "MUGBA 362x278.pdf", "tray_1UP.pdf", "סקיצה מגש.pdf", "גרפיקה לאישור.pdf", "Artwork final.pdf"])
    assert.ok(graphicReason({ name, size: 400_000 }), `${name} is artwork`);
  assert.match(graphicReason({ name: "73-051340.pdf", contentType: "application/pdf", size: 19_900_000 }), /19\.9MB/, "over 8MB is artwork, not an order");
  assert.equal(graphicReason({ name: "Order_73_051340.pdf", size: 310_000 }), "");
  assert.equal(graphicReason({ name: "PO263046.pdf", size: 7_900_000 }), "");

  // PDF קודם; תמונות רק כשאין PDF; הסדר נשמר; מה שלא נקרא רשום עם הסיבה
  const pick = pickOrderFiles([
    img("image001.jpg", 12_000),
    { name: "a.pdf", contentType: "application/pdf", size: 200_000 },
    img("IMG_4411.jpg", 2_400_000),
    { name: "b.PDF", contentType: "application/octet-stream", size: 210_000 },
    { name: "terms.docx", contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", size: 30_000 },
  ]);
  assert.deepEqual(pick.chosen.map((f) => f.name), ["a.pdf", "b.PDF"]);
  assert.deepEqual(pick.images, []);
  assert.deepEqual(pick.dropped.map((d) => [d.name, d.why]).sort(), [["IMG_4411.jpg", "other"], ["image001.jpg", "logo"], ["terms.docx", "other"]]);
  const photos = pickOrderFiles([img("image002.png", 9_000), img("IMG_4411.jpg", 2_400_000), img("IMG_4412.jpg", 2_300_000)]);
  assert.deepEqual(photos.chosen.map((f) => f.name), ["IMG_4411.jpg", "IMG_4412.jpg"], "no PDF: the photos, never the signature image");
});

test("Custc PO262946: a mail with only five logo JPGs has no order file — the body is read and the queue says so; no order is built from a logo", async () => {
  const plantId = await plant("מפעל קבצים לקוח ג");
  // חמש תמונות לוגו כקבצים מצורפים (לא מוטמעות), חלקן גדולות מתמונת חתימה רגילה
  const logos = [
    { name: "image001.jpg", contentType: "image/jpeg", content: jpeg(61_000) },
    { name: "image002.jpg", contentType: "image/jpeg", content: jpeg(8_400) },
    { name: "image003.jpg", contentType: "image/jpeg", content: jpeg(47_500) },
    { name: "Picture (Device Independent Bitmap) 1.jpg", contentType: "image/jpeg", content: jpeg(152_000) },
    { name: "custc-logo.jpg", contentType: "image/jpeg", content: jpeg(88_000) },
  ];
  const ai = fakeAi(() => null);
  const drafts = await withAi(ai, () =>
    mailOrders(plantId, logos, { body: "שלום,\nמצ\"ב הזמנת רכש מספר PO262946\nבברכה,", subject: "FW: הזמנת רכש מספר PO262946", from: "user18@example.com" }, gateVerdict("לקוח ג בע\"מ", "PO262946")),
  );
  assert.equal(drafts.length, 1);
  assert.equal(drafts[0]!.file, "", "no logo is taken as the order file");
  assert.equal(drafts[0]!.error, "");
  assert.equal(ai.seen.reads, 0, "no logo image was sent to the reader");
  assert.equal(drafts[0]!.order?.orderNo, "PO262946", "the order number from the mail itself");
  const note = (drafts[0]!.order?.layoutNotes ?? []).join(" · ");
  assert.match(note, /אין קובץ הזמנה במייל/, "the approval queue is told there was no order file");
  assert.match(note, /תמונות חתימה \/ לוגו/);
  assert.match(note, /image001\.jpg/);

  // מייל רגיל עם לוגו בחתימה, שההזמנה שלו בגוף המייל: נקרא מהגוף, בלי הערה
  const body = await withAi(ai, () =>
    mailOrders(plantId, logos.slice(0, 1), { body: "הזמנה חדשה\nמק\"ט: BOX-77\nכמות: 3,000", subject: "הזמנה", from: "user76@example.com" }, gateVerdict("", "")),
  );
  assert.equal(body[0]!.file, "");
  assert.equal(body[0]!.order?.lines[0]?.itemCode, "BOX-77");
  assert.doesNotMatch((body[0]!.order?.layoutNotes ?? []).join(" "), /אין קובץ הזמנה/, "a signature logo on a body order is not worth a note");
});

test("Michlei Zahav 73/051340: a 19.9MB graphic next to the order PDF is ignored — only the order PDF is read, and the mail does not fail", async () => {
  const plantId = await plant("מפעל קבצים לקוח ד");
  const graphic = Buffer.alloc(19_900_000, 0x20);
  Buffer.from("%PDF-1.4\n").copy(graphic);
  const order = await textPdf(["Production order from supplier No 73/051340", "Supplier: Gold Letter", "Item 0000023472 tray 362x278x30 qty 4000"]);
  const files = [
    { name: "מגש אירוח 362x278 גרפיקה.pdf", contentType: "application/pdf", content: graphic },
    { name: "Order_73_051340.pdf", contentType: "application/pdf", content: order },
  ];
  // הכלל עצמו (גם במסלול של 365, שקרא רק את הקובץ הראשון): קובץ ההזמנה נבחר, הגרפיקה לא
  const pick = pickOrderFiles(files);
  assert.deepEqual(pick.chosen.map((f) => f.name), ["Order_73_051340.pdf"]);
  assert.deepEqual(pick.dropped.map((d) => d.why), ["graphic"]);
  assert.deepEqual(pdfsForText(files).map((f) => f.name), ["Order_73_051340.pdf"], "a 19.9MB file is not opened for its text either");

  const ai = fakeAi((text) =>
    /73\/051340/.test(text)
      ? { docType: "customer_order", customer: "לקוח ד בע\"מ", taxId: "519000129", orderNo: "73/051340", lines: [{ itemCode: "0000023472", productName: "מגש אירוח", details: "362x278x30", qty: "4000", unitPrice: "1.85", lineTotal: "7400.00" }], text: "" }
      : null,
  );
  const drafts = await withAi(ai, () => mailOrders(plantId, files, { body: "", subject: "NextERP: הזמנת יצור מספק No 73/051340 : אות הזהב", from: "user129@example.com" }, gateVerdict("", "73/051340")));
  assert.deepEqual(drafts.map((d) => d.file), ["Order_73_051340.pdf"], "one draft, from the order PDF");
  assert.equal(drafts[0]!.error, "", "the graphic does not fail the mail");
  assert.equal(drafts[0]!.order?.orderNo, "73/051340");
  assert.equal(drafts[0]!.order?.lines.length, 1);
  assert.equal(ai.seen.reads, 1, "only the order file was read");

  // רק גרפיקה במייל: לא הזמנה מהגרפיקה — גוף המייל, עם הערה בתור
  const only = await withAi(ai, () => mailOrders(plantId, files.slice(0, 1), { body: "מצ\"ב גרפיקה לאישור", subject: "גרפיקה", from: "user129@example.com" }, gateVerdict("לקוח ד", "")));
  assert.equal(only[0]!.file, "");
  assert.match((only[0]!.order?.layoutNotes ?? []).join(" "), /אין קובץ הזמנה במייל \(רק גרפיקה/);
});

test("custr 30.10: six POs (154156–154161) in one mail are all read in one pass — six proposals; the gate sees all six files, not the first four", async () => {
  const plantId = await plant("מפעל קבצים custr");
  const nos = ["154156", "154157", "154158", "154159", "154160", "154161"];
  const pdfs = await Promise.all(nos.map(async (no) => ({ name: `PO_${no}.pdf`, mime: "application/pdf", content: await custrPdf(no) })));

  // הטקסט לכללים שלפני ה־AI: כל ששת הקבצים (היו רק ארבעת הראשונים)
  const texts = await fileTexts(pdfs.map((f) => ({ ...f, size: f.content.length })));
  assert.equal(texts.length, 6);
  assert.match(texts[5]!, /154161/);

  // מייל אחד ב־Gmail עם שישה קבצים ולוגו בחתימה
  const boundary = "b-custr";
  const part = (f: { name: string; mime: string; content: Buffer }) =>
    [`--${boundary}`, `Content-Type: ${f.mime}; name="${f.name}"`, `Content-Disposition: attachment; filename="${f.name}"`, "Content-Transfer-Encoding: base64", "", f.content.toString("base64")].join("\r\n");
  const mime = [
    "Message-ID: <custr-30-10@custr>", "From: Buyer <user130@example.com>", "Subject: New POs 154156-154161", "Date: Fri, 30 Oct 2026 09:12:00 +0200", "MIME-Version: 1.0",
    `Content-Type: multipart/mixed; boundary="${boundary}"`, "", `--${boundary}`, "Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: base64", "",
    Buffer.from("Hi,\nPlease find attached 6 new POs.\nThanks").toString("base64"),
    part({ name: "image001.png", mime: "image/png", content: Buffer.alloc(6_000, 1) }),
    ...pdfs.map(part), `--${boundary}--`, "",
  ].join("\r\n");
  const labels: string[] = [];
  const client: InboxClient = {
    uidValidity: 3,
    async listNew(after) { return after < 1 ? [1] : []; },
    async fetch() { return Buffer.from(mime); },
    async label(_uid, label) { labels.push(label); },
    async findUid() { return 1; },
    async trash() {},
    async close() {},
  };
  setInboxOpener(async () => client);
  const ai = fakeAi(custrReader);
  try {
    await withAi(ai, async () => {
      must(await api.connectGmail({ address: "user4@example.com", password: "abcd efgh ijkl mnop" }));
      const res = must(await api.pullGmailNow());
      assert.equal(res.failed, 0, res.error);
      assert.equal(res.saved, 1, "one mail");
    });
  } finally {
    setInboxOpener(null);
  }
  const rows = (await raw(
    `select p.status, p.payload from mail_proposals p join mail_messages m on m.id = p.message_id where p.plant_id = $1 and p.kind = 'new_order' order by p.created_at, p.id`, [plantId])) as { status: string; payload: string }[];
  const orders = rows.map((r) => JSON.parse(r.payload) as { file: string; order: { orderNo: string; lines: unknown[] } | null });
  assert.deepEqual(orders.map((o) => o.order?.orderNo).sort(), nos, "all six POs reached approval in one pass");
  assert.deepEqual(orders.map((o) => o.file).sort(), nos.map((no) => `PO_${no}.pdf`));
  assert.ok(orders.every((o) => o.order?.lines.length === 1));
  assert.equal(ai.seen.vision, 0, "the signature image was not read as an order");
  assert.equal(ai.seen.gate.length, 1);
  for (const no of nos) assert.ok(ai.seen.gate[0]!.includes(`PO_${no}.pdf`), `the gate saw PO_${no}.pdf`);
  assert.ok(!ai.seen.gate[0]!.includes("image001.png"), "the signature image is not shown to the gate");
});

test("custr 154157 sent twice in the same mail (it was opened twice by hand, then cancelled): the same order number in two files is one draft; different numbers stay apart", async () => {
  const plantId = await plant("מפעל קבצים כפול");
  const a = await custrPdf("154157");
  const files = [
    { name: "PO_154157.pdf", contentType: "application/pdf", content: a },
    { name: "PO_154157 (1).pdf", contentType: "application/pdf", content: a },
    { name: "PO_154158.pdf", contentType: "application/pdf", content: await custrPdf("154158") },
  ];
  const ai = fakeAi(custrReader);
  const drafts = await withAi(ai, () => mailOrders(plantId, files, { body: "", subject: "POs", from: "user130@example.com" }, gateVerdict("custr International LLC", "")));
  assert.deepEqual(drafts.map((d) => d.order?.orderNo), ["154157", "154158"]);
  assert.equal(drafts[0]!.file, "PO_154157.pdf + PO_154157 (1).pdf");
  assert.equal(drafts[0]!.order?.lines.length, 1, "the identical line is kept once");
  assert.match((drafts[0]!.order?.layoutNotes ?? []).join(" "), /אותו מספר הזמנה 154157 בכמה קבצים/);

  // הכלל עצמו: מספר בכתיב אחר הוא אותה הזמנה; שורות שונות מצטרפות עם אזהרה; בלי מספר — לא מאחדים
  const d = (orderNo: string, qty: string, file: string) => ({ order: { orderNo, customer: "x", lines: [{ itemCode: "A", qty }], layoutNotes: [] as string[] }, file, error: "" });
  const merged = mergeSameOrder([d("PO-262946", "100", "a.pdf"), d("po 262946", "250", "b.pdf"), d("", "5", "c.pdf"), d("", "5", "d.pdf")], normOrderNo);
  assert.deepEqual(merged.map((m) => [m.file, m.order.lines.length]), [["a.pdf + b.pdf", 2], ["c.pdf", 1], ["d.pdf", 1]]);
  assert.match(merged[0]!.order.layoutNotes.join(" "), /לבדוק שאין שורה כפולה/);
  assert.equal(noOrderFileNote(pickOrderFiles([])), "", "a mail without files gets no note");
});

// ───────── T5 (22.11.2026): ביג בג 32799 — נקרא קובץ הגרפיקה במקום HashDoc_2_240105.pdf. הקבצים כאן מומצאים (אין קבצי לקוח בריפו) ─────────
// #9 כבר כיסה: לוגו, קובצי גרפיקה לפי סיומת / גודל / שם (artwork, DOT…, סקיצה), קריאת כל ה־PDF, ואיחוד אותו מספר הזמנה. מה שלא כוסה:
// PDF של גרפיקה בשם רגיל ("BigBag 32799 final.pdf") נקרא כמו הזמנה, ולפני ההזמנה. עכשיו: דירוג לפי שם וטקסט (mail/file-rank.ts).

const ARTWORK_TEXT = ["Cyan Magenta Yellow Black", "Pantone 186 C", "Die line / bleed 3mm", "Big Bag 40x50 front"];
const HASH_TEXT = ["Order 32799", "Customer: Big Bag Ltd", "Item BB-100 big bag 40x50", "Quantity 3000   Price 1.200   Total 3600.00"];
const bigBagReader = (text: string) =>
  /Quantity/.test(text) && /32799/.test(text)
    ? { docType: "customer_order", customer: "Big Bag Ltd", orderNo: "32799", lines: [{ itemCode: "BB-100", productName: "big bag 40x50", details: "", qty: "3000", unitPrice: "1.2", due: "" }] }
    : null;

test("T5 signals: a Hash / ERP file name and an order text score as an order, a graphics text and a prepress name as artwork, a scan with no text is unclear, a big file with little text leans to artwork — with the reason for each", () => {
  const hash = pdfSignal({ name: "HashDoc_2_240105.pdf", size: 60_000 }, HASH_TEXT.join("\n"));
  assert.equal(hash.kind, "order");
  assert.deepEqual(hash.why.slice(0, 2), ["שם של מסמך הזמנה", "טקסט של הזמנה"]);
  const art = pdfSignal({ name: "BigBag 32799 final.pdf", size: 900_000 }, ARTWORK_TEXT.join("\n"));
  assert.deepEqual([art.kind, art.score], ["artwork", -3]);
  assert.match(art.why.join(" "), /טקסט של דף גרפיקה/);
  assert.equal(pdfSignal({ name: "FIWA 250g prepress.pdf", size: 80_000 }, "").kind, "artwork", "a prepress name alone is enough");
  const scan = pdfSignal({ name: "scan0012.pdf", size: 400_000 }, "");
  assert.deepEqual([scan.kind, scan.score], ["unknown", 0]);
  const heavy = pdfSignal({ name: "layout v3.pdf", size: 6_000_000 }, "");
  assert.deepEqual([heavy.kind, heavy.score], ["unknown", -1]);
  assert.equal(pdfSignal({ name: "PO26000104.pdf", size: 50_000 }, "").kind, "order");
  // שם של גרפיקה לא מנצח טקסט של הזמנה: קובץ "לאישור" שבתוכו טבלת כמות ומחיר
  assert.equal(pdfSignal({ name: "הזמנה לאישור.pdf", size: 50_000 }, HASH_TEXT.join("\n")).kind, "order");
});

test("T5 rank: order PDFs first (ties keep the mail's order), artwork skipped when anything else is there, all-artwork mails unchanged, an unclear scan still read", () => {
  const f = (name: string, size = 80_000) => ({ name, size });
  const art = f("BigBag 32799 final.pdf");
  const hash = f("HashDoc_2_240105.pdf");
  const po2 = f("PO-77001.pdf");
  const scan = f("scan0012.pdf");
  const r = rankPdfs([art, po2, hash], [ARTWORK_TEXT.join("\n"), "", HASH_TEXT.join("\n")]);
  // HashDoc: שם + טקסט + מספר הזמנה; PO-77001: שם בלבד — ההזמנה עם הציון הגבוה קודם
  assert.deepEqual(r.read.map((x) => x.name), ["HashDoc_2_240105.pdf", "PO-77001.pdf"]);
  assert.deepEqual(r.skipped.map((x) => x.name), ["BigBag 32799 final.pdf"]);
  assert.match(rankNote(r), /נקרא HashDoc_2_240105\.pdf, PO-77001\.pdf; לא נקרא \(נראה כמו גרפיקה, לא הזמנה\): BigBag 32799 final\.pdf \(טקסט של דף גרפיקה/);
  // שווים: הסדר שבמייל
  assert.deepEqual(rankPdfs([f("a.pdf"), f("b.pdf")], ["", ""]).read.map((x) => x.name), ["a.pdf", "b.pdf"]);
  // סריקה בלי טקסט ליד גרפיקה: הסריקה נקראת (אולי היא ההזמנה), הגרפיקה לא
  const withScan = rankPdfs([art, scan], [ARTWORK_TEXT.join("\n"), ""]);
  assert.deepEqual([withScan.read.map((x) => x.name), withScan.skipped.map((x) => x.name)], [["scan0012.pdf"], ["BigBag 32799 final.pdf"]]);
  // רק גרפיקה: לא משנים כלום (הכלל של קדם דפוס ושל גוף המייל כמו קודם), ואין הערה
  const only = rankPdfs([art, f("BigBag back proof.pdf")], [ARTWORK_TEXT.join("\n"), ARTWORK_TEXT.join("\n")]);
  assert.deepEqual([only.read.length, only.skipped.length, rankNote(only)], [2, 0, ""]);
});

test("Big Bag 32799: the graphics PDF (a plain name, dies and colours in its text) sits before HashDoc_2_240105.pdf in the mail — only the Hash document is read, the queue says what was skipped and why; two order PDFs are both read, best first", async () => {
  const plantId = await plant("מפעל ביג בג");
  const artwork = { name: "BigBag 32799 final.pdf", contentType: "application/pdf", content: await textPdf(ARTWORK_TEXT) };
  const hash = { name: "HashDoc_2_240105.pdf", contentType: "application/pdf", content: await textPdf(HASH_TEXT) };
  // #9 לבדו (לפי שם וגודל) משאיר את שניהם
  assert.deepEqual(pickOrderFiles([artwork, hash]).chosen.map((x) => x.name), ["BigBag 32799 final.pdf", "HashDoc_2_240105.pdf"]);
  const ai = fakeAi(bigBagReader);
  const drafts = await withAi(ai, () => mailOrders(plantId, [artwork, hash], { body: "מצ\"ב הזמנה", subject: "הזמנה 32799", from: "user131@example.com" }, gateVerdict("Big Bag Ltd", "32799")));
  assert.deepEqual(drafts.map((d) => d.file), ["HashDoc_2_240105.pdf"], "one draft, from the Hash document");
  assert.equal(drafts[0]!.error, "");
  assert.equal(drafts[0]!.order?.orderNo, "32799");
  assert.equal(drafts[0]!.order?.lines[0]?.itemCode, "BB-100");
  assert.equal(ai.seen.reads, 1, "the graphics file was not sent to the reader");
  const note = (drafts[0]!.order?.layoutNotes ?? []).join(" ");
  assert.match(note, /נקרא HashDoc_2_240105\.pdf; לא נקרא \(נראה כמו גרפיקה, לא הזמנה\): BigBag 32799 final\.pdf \(טקסט של דף גרפיקה/);

  // שני קובצי הזמנה וגרפיקה ביניהם: שני הקבצים נקראים (כל אחד טיוטה), הגרפיקה לא
  const hash2 = { name: "HashDoc_2_240106.pdf", contentType: "application/pdf", content: await textPdf(["Order 32800", "Customer: Big Bag Ltd", "Item BB-200 big bag 30x40", "Quantity 1000   Price 0.900   Total 900.00"]) };
  const reader2 = (text: string) => (/32800/.test(text) ? { docType: "customer_order", customer: "Big Bag Ltd", orderNo: "32800", lines: [{ itemCode: "BB-200", productName: "big bag 30x40", details: "", qty: "1000", unitPrice: "0.9", due: "" }] } : bigBagReader(text));
  const ai2 = fakeAi(reader2);
  const two = await withAi(ai2, () => mailOrders(plantId, [artwork, hash2, hash], { body: "", subject: "הזמנות", from: "user131@example.com" }, gateVerdict("Big Bag Ltd", "")));
  assert.deepEqual(two.map((d) => d.file), ["HashDoc_2_240106.pdf", "HashDoc_2_240105.pdf"], "equal score: the mail's order");
  assert.equal(ai2.seen.reads, 2);

  // רק הגרפיקה במייל: לא משתנה כלום מול #9 (מייל בלי קובץ הזמנה הוא עניין של כלל קדם הדפוס)
  const alone = await withAi(fakeAi(bigBagReader), () => mailOrders(plantId, [artwork], { body: "", subject: "גרפיקה", from: "user131@example.com" }, gateVerdict("Big Bag Ltd", "")));
  assert.deepEqual(alone.map((d) => d.file), ["BigBag 32799 final.pdf"]);
  assert.doesNotMatch((alone[0]!.order?.layoutNotes ?? []).join(" "), /לא נקרא \(נראה כמו גרפיקה/);
});
