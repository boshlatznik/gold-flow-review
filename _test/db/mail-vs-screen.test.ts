// קליטת הזמנה מהמייל = גרירת אותו קובץ למסך פתיחת ההזמנה. אין מפענח נפרד למייל: אותו קובץ, אותה תוצאה —
// שם לקוח, ח.פ., מספר הזמנה, מספר שורות ומק״טים. הזמנה 660080 של לקוח א: שכבת הטקסט של ה־PDF שבורה, והקריאה המהירה
// "מוצאת" לקוח מטקסט תנאי ההובלה והתשלום — במייל זה לא יכול להגיע לטיוטה.
// הקובץ: _test/fixtures/po-660080.pdf — דוגמה מזויפת באותה פריסה ובאותה שכבת טקסט שבורה כמו ההזמנה האמיתית (שמות, טלפונים ומיילים בדויים; the owner 13.12). בלעדיו הבדיקה נופלת — לא מדולגת.
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { readOrderEvents, type ReadEvent } from "@/lib/mes/order-read.server";
import { mailOrders } from "@/lib/mes/mail/gmail.server";
import type { PulledOrder } from "@/lib/mes/po-read";

const FILE = "_test/fixtures/po-660080.pdf";
const NAME = "PO_NUMBER _ 660080__USER_SAMPLE__DATE_08-10-2026_TIME_13-38-18.PDF";
if (!fs.existsSync(FILE)) throw new Error(`חסר ${FILE} — הבדיקה לא מדלגת`);

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

/** מה שקורא ה־AI מחזיר להזמנה הזו (כמו במסך): לקוח א, ח.פ., 660080, שתי שורות */
const REPLY = JSON.stringify({
  customer: "לקוח א בע\"מ",
  taxId: "519000061",
  phone: "04-0000004",
  orderNo: "660080",
  reference: "301206",
  lines: [
    { itemCode: "67066002", productName: "", details: "PO2639005900", qty: "2", unitPrice: "757.00", lineTotal: "1514.00" },
    { itemCode: "67066003", productName: "", details: "PO2639005900", qty: "2", unitPrice: "757.00", lineTotal: "1514.00" },
  ],
  text: "",
});
/** בשער xAI "זיהה" לקוח מטקסט התנאים — אסור שזה יחליף את מה שבקובץ */
const TERMS = "מטבעמשלוח תנאי הובלה שיטתתשלום תנאיבאמצעות הובלה";
const verdict = { isOrder: true, reason: "הזמנת רכש", customer: TERMS, orderNo: "", items: [], by: "xai" as const };

/** xAI מזויף: הקריאה בזרימה מחזירה את ההזמנה; כל בקשה אחרת (מיון הערות, רשם החברות) — לא זמינה */
function fakeFetch(ok = true): typeof fetch {
  return (async (url: unknown, init?: RequestInit) => {
    const streaming = String(url).includes("api.x.ai") && String(init?.body ?? "").includes('"stream":true');
    if (!ok || !streaming) return new Response("{}", { status: 503 });
    const enc = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < REPLY.length; i += 60) {
          controller.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: REPLY.slice(i, i + 60) } }] })}\n\n`));
        }
        controller.enqueue(enc.encode("data: [DONE]\n\n"));
        controller.close();
      },
    });
    return new Response(stream, { status: 200 });
  }) as typeof fetch;
}

async function withFakeAi<T>(ok: boolean, fn: () => Promise<T>): Promise<T> {
  const realFetch = globalThis.fetch;
  const realKey = process.env.XAI_API_KEY;
  globalThis.fetch = fakeFetch(ok);
  process.env.XAI_API_KEY = "test-key";
  try {
    return await fn();
  } finally {
    globalThis.fetch = realFetch;
    if (realKey === undefined) delete process.env.XAI_API_KEY;
    else process.env.XAI_API_KEY = realKey;
  }
}

/** PDF עם שכבת טקסט שאינה הזמנה שהקורא מבין (ואין לו תבנית): הולך ל־AI */
async function unreadablePdf(): Promise<Buffer> {
  const { PDFDocument, StandardFonts } = await import("pdf-lib");
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  ["Terms of delivery and payment", "Currency ILS net 90", "see attached table"].forEach((line, i) => page.drawText(line, { x: 50, y: 790 - i * 22, size: 11, font }));
  return Buffer.from(await doc.save());
}

const shape = (p: PulledOrder | null | undefined) => ({
  customer: p?.customer ?? "",
  taxId: p?.taxId ?? "",
  orderNo: p?.orderNo ?? "",
  lines: p?.lines.length ?? 0,
  codes: (p?.lines ?? []).map((l) => l.itemCode),
});

async function plant() {
  const uid = `mv-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  return must(await api.bootstrap({ plantName: "מפעל מייל מול מסך" })).plantId;
}

test("660080: the mail intake gives exactly what dragging the same PDF to the order screen gives — customer, tax id, order no, lines, item codes; not the terms text", async () => {
  const plantId = await plant();
  const bytes = fs.readFileSync(FILE);
  // המסך: גרירת הקובץ (הזרם של מסך פתיחת ההזמנה)
  const events: ReadEvent[] = [];
  await withFakeAi(true, () => readOrderEvents(plantId, { bytes, mime: "application/pdf", name: NAME }, (e) => events.push(e), new AbortController().signal));
  const done = events.find((e) => e.type === "done");
  assert.ok(done && done.type === "done", JSON.stringify(events.map((e) => e.type)));
  const screen = shape(done.pulled);
  assert.match(screen.customer, /לקוח א/);
  // ה־AI היה קורא 2 × 757. מאז תבנית לקוח א (po-templates/custa.ts, P2) הקובץ נקרא כולו מהטקסט שלו, בלי AI: 2,757 בכל שורה,
  // ושתי שורות המחיר של אותו מוצר (0.77 + 1.096) הן שורה אחת שהשורות של המסמך נשארות עליה (בעלים, D2)
  assert.deepEqual(done.pulled.lines.map((l) => [l.qty, l.unitPrice]), [["2757", "1.865999"]]);
  assert.deepEqual(done.pulled.lines[0]!.mergedLines?.map((l) => [l.qty, l.unitPrice]), [["2757", "0.77"], ["2757", "1.096"]]);
  assert.equal(done.pulled.readBy?.template, "custa");
  // המייל: אותו קובץ מצורף (שם וסוג כמו ב־Gmail), עם גוף מייל קצר ושער ש"זיהה" לקוח מהתנאים
  const drafts = await withFakeAi(true, () =>
    mailOrders(plantId, [{ name: NAME, contentType: "application/octet-stream", content: bytes }], { body: "שלום,\nמצ\"ב הזמנת רכש 660080\nבברכה,", subject: "FW: 660080 הזמנת רכש", from: "user98@example.com" }, verdict),
  );
  assert.equal(drafts.length, 1);
  const mail = shape(drafts[0]!.order);
  assert.deepEqual(mail, screen, "the mail must equal the screen");
  assert.doesNotMatch(mail.customer, /תנאי|הובלה|תשלום/, "the customer must not come from the terms text");
  assert.equal(mail.taxId, "519000061");
  assert.equal(mail.orderNo, "660080");
  assert.equal(mail.lines, 1);
});

test("mail with several PDFs: each goes through the same path on its own, and the same order twice is one draft (P1-1); when the AI is down — no customer from the broken text", async () => {
  const plantId = await plant();
  const bytes = fs.readFileSync(FILE);
  const files = [
    { name: "a.pdf", contentType: "application/pdf", content: bytes },
    { name: "b.PDF", contentType: "application/octet-stream", content: bytes },
    { name: "logo.png", contentType: "image/png", content: Buffer.from([0x89, 0x50, 0x4e, 0x47]) },
  ];
  const two = await withFakeAi(true, () => mailOrders(plantId, files, { body: "", subject: "", from: "user99@example.com" }, verdict));
  // שני הקבצים הם אותה הזמנה (660080): כל אחד נקרא באותו מסלול, והם טיוטה אחת — לא שתי הצעות לאותה הזמנה (order-files.ts)
  assert.deepEqual(two.map((d) => d.file), ["a.pdf + b.PDF"], "both PDFs were read; the logo image is not an order");
  assert.equal(two[0]!.order?.orderNo, "660080");
  assert.equal(two[0]!.order?.lines.length, 1, "the same lines are kept once (one line: print + finish of one product)");
  assert.match((two[0]!.order?.layoutNotes ?? []).join(" "), /אותו מספר הזמנה 660080 בכמה קבצים/);
  assert.match(two[0]!.order?.customer ?? "", /לקוח א/);
  // ה־AI לא זמין, והקובץ של לקוח שיש לו תבנית: ההזמנה נקראת מהקובץ בכל זאת — בלי שגיאה ובלי לקוח מטקסט התנאים
  const byTemplate = await withFakeAi(false, () => mailOrders(plantId, files.slice(0, 1), { body: "", subject: "FW: הזמנת רכש 660080", from: "user99@example.com" }, verdict));
  assert.equal(byTemplate[0]!.error, "");
  assert.match(byTemplate[0]!.order?.customer ?? "", /לקוח א/);
  assert.equal(byTemplate[0]!.order?.lines.length, 1);
  // ה־AI לא זמין, וקובץ שאין לו תבנית והקריאה המהירה לא מבינה: כמו במסך — שגיאה, בלי למלא לקוח מהקריאה השבורה ובלי מהשער
  const down = await withFakeAi(false, async () => mailOrders(plantId, [{ name: "order.pdf", contentType: "application/pdf", content: await unreadablePdf() }], { body: "", subject: "FW: הזמנת רכש 660080", from: "user99@example.com" }, verdict));
  assert.equal(down.length, 1);
  assert.ok(down[0]!.error, "the read error is kept for the queue");
  assert.equal(down[0]!.order?.customer ?? "", "", "no customer guessed");
  assert.equal(down[0]!.order?.orderNo ?? "", "660080", "only the order number from the subject");
  assert.doesNotMatch(JSON.stringify(down), /מטבעמשלוח/);
});

test("we are never the customer: a document that names אות הזהב (or our tax id 519000038) as the party leaves the customer for manual filling", async () => {
  const plantId = await plant();
  const { finishPulled } = await import("@/lib/mes/order-read.server");
  const { pullPurchaseOrder } = await import("@/lib/mes/po-read");
  const base = pullPurchaseOrder("");
  const done = await withFakeAi(false, () => finishPulled(plantId, { ...base, customer: "אות הזהב תעשיית אריזות ודפוס בע\"מ", taxId: "519000038", orderNo: "73/051103" }));
  assert.deepEqual([done.pulled.customer, done.pulled.taxId, done.pulled.orderNo], ["", "", "73/051103"]);
});

test("mail without a PDF: the gate's customer fills an empty customer — unless it is terms text (תנאי הובלה / תנאי תשלום), then it stays for manual filling", async () => {
  const plantId = await plant();
  const mail = { body: "שלום, נא לספק 2 משטחים\nבברכה", subject: "הזמנה 5327", from: "someone@unknown-sender.test" };
  const terms = await withFakeAi(false, () => mailOrders(plantId, [], mail, verdict));
  assert.equal(terms[0]!.order?.customer ?? "", "", "terms text is never the customer");
  const payment = await withFakeAi(false, () => mailOrders(plantId, [], mail, { ...verdict, customer: "תנאי תשלום שוטף + 60" }));
  assert.equal(payment[0]!.order?.customer ?? "", "");
  // שם אמיתי מהשער עדיין ממלא (לא משנים מה שעובד)
  const real = await withFakeAi(false, () => mailOrders(plantId, [], mail, { ...verdict, customer: "לקוח ד בע\"מ" }));
  assert.equal(real[0]!.order?.customer, "לקוח ד בע\"מ");
  // מייל עם PDF: הלקוח רק מהקובץ — לא מהשער, גם כשהשער "זיהה" שם תקין
  const withPdf = await withFakeAi(true, () =>
    mailOrders(plantId, [{ name: NAME, contentType: "application/pdf", content: fs.readFileSync(FILE) }], mail, { ...verdict, customer: "לקוח מהשער בע\"מ" }),
  );
  assert.match(withPdf[0]!.order?.customer ?? "", /לקוח א/);
});

/** הערת ההזמנה של לקוח א כפי שנקראת מה־PDF (סדר מילים הפוך), וגוף המייל המועבר — ברכות, אישור קבלה וחתימה */
const PO_NOTE =
  "העוקב שבחודש 4 -ה מהיום יאוחר לא למזמין יוגשו החשבוניות כל הפעילות בשעות שלא סחורה תתקבל לא , 15:00 ל 07:00 השעות בין סחורה לספק יש – לב שימו";
const FW_BODY = [
  "ישראל שלום,",
  "מאשר קבלת הזמנת רכש 660078",
  "בברכה,",
  "דנה לוי",
  "מנהל אדמיניסטרטיבי",
  "נשלח: יום ראשון 11 אוקטובר 2026 08:51",
  "נושא: הזמנת רכש 660078",
  "שלום,",
  "מצ\"ב הזמנת רכש 660078",
  "בברכה,",
  "ישראל ישראלי | מנהלת הבטחת איכות | 050-0000000",
].join("\n");
const SHIP_HOURS = "סחורה תתקבל רק בין השעות 07:00 ל־15:00";

/** xAI מזויף: קריאת הקובץ (בזרימה) מחזירה הזמנה עם הערה; מיון ההערות שולח את שעות האספקה לממתין למשלוח */
function fakeSortingAi(): typeof fetch {
  const reply = JSON.stringify({ ...JSON.parse(REPLY), notes: PO_NOTE });
  return (async (url: unknown, init?: RequestInit) => {
    const body = String(init?.body ?? "");
    if (!String(url).includes("api.x.ai")) return new Response("{}", { status: 503 });
    if (body.includes('"stream":true')) {
      const enc = new TextEncoder();
      return new Response(
        new ReadableStream<Uint8Array>({
          start(c) {
            for (let i = 0; i < reply.length; i += 60) c.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: reply.slice(i, i + 60) } }] })}\n\n`));
            c.enqueue(enc.encode("data: [DONE]\n\n"));
            c.close();
          },
        }),
        { status: 200 },
      );
    }
    if (body.includes("print-plant order remarks")) {
      const notes = body.includes("07:00") ? [{ centerId: "ship", text: SHIP_HOURS }] : [];
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ notes }) } }] }), { status: 200 });
    }
    return new Response("{}", { status: 503 });
  }) as typeof fetch;
}

test("660078: the order remark is sorted by xAI — delivery hours go to waiting for shipping; the forwarded mail's greetings, receipt and signature are not instructions", async () => {
  const plantId = await plant();
  const bytes = fs.readFileSync(FILE);
  const realFetch = globalThis.fetch;
  const realKey = process.env.XAI_API_KEY;
  globalThis.fetch = fakeSortingAi();
  process.env.XAI_API_KEY = "test-key";
  try {
    const events: ReadEvent[] = [];
    await readOrderEvents(plantId, { bytes, mime: "application/pdf", name: NAME }, (e) => events.push(e), new AbortController().signal);
    const done = events.find((e) => e.type === "done");
    assert.ok(done && done.type === "done");
    const shipOf = (p: PulledOrder | null | undefined) => (p?.stationNotes ?? []).filter((n) => n.centerId === "ship").map((n) => n.text);
    assert.deepEqual(shipOf(done.pulled), [SHIP_HOURS], "the screen: delivery hours on waiting for shipping");
    const [draft] = await mailOrders(plantId, [{ name: NAME, contentType: "application/pdf", content: bytes }], { body: FW_BODY, subject: "FW: הזמנת רכש 660078", from: "user98@example.com" }, verdict);
    assert.deepEqual(shipOf(draft!.order), [SHIP_HOURS], "the mail: the same");
    assert.doesNotMatch(draft!.order?.notes ?? "", /בברכה|ישראל שלום|מנהל אדמיניסטרטיבי|מאשר קבלת|מצ"ב|050-0000000|מגוף המייל/, "no greetings, receipt or signature in the remark");
    assert.ok(!(draft!.order?.stationNotes ?? []).some((n) => /מאשר קבלת|מצ"ב/.test(n.text)), "a receipt is not a station instruction");
  } finally {
    globalThis.fetch = realFetch;
    if (realKey === undefined) delete process.env.XAI_API_KEY;
    else process.env.XAI_API_KEY = realKey;
  }
});

test("re-read of a mail proposal takes the same path as intake: with a PDF the customer comes only from the file — not from the sender", async () => {
  const plantId = await plant();
  await raw(`update members set can_approve_mail = true where plant_id = $1`, [plantId]);
  const boxId = `box-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into mailboxes (id, plant_id, user_id, address) values ($1, $2, 'u', 'orders@test')`, [boxId, plantId]);
  // לקוח שהמייל שלו הוא השולח — אסור שימולא ממנו כשבקובץ אין לקוח
  await raw(`insert into customers (id, plant_id, name, email) values ($1, $2, 'לקוח לפי שולח בע"מ', 'buyer@sender-co.test')`, [crypto.randomUUID(), plantId]);
  const msg = crypto.randomUUID();
  await raw(
    `insert into mail_messages (id, plant_id, mailbox_id, graph_id, internet_message_id, from_address, subject, excerpt, state)
     values ($1, $2, $3, $4, $4, 'buyer@sender-co.test', 'הזמנת רכש 660080', 'מצ"ב', 'processed')`,
    [msg, plantId, boxId, `g-${msg}`],
  );
  await raw(`insert into mail_files (id, plant_id, message_id, name, mime, size, data) values ($1, $2, $3, $4, 'application/pdf', 1, $5)`, [
    crypto.randomUUID(), plantId, msg, NAME, fs.readFileSync(FILE).toString("base64"),
  ]);
  const prop = crypto.randomUUID();
  await raw(`insert into mail_proposals (id, plant_id, message_id, kind, summary, payload, status) values ($1, $2, $3, 'new_order', 'הזמנה', '{"order":null}', 'pending')`, [prop, plantId, msg]);
  // הקובץ "מזהה" את אות הזהב כלקוח — נמחק (לא הלקוח), ונשאר ריק למילוי ידני
  const ours = JSON.stringify({ ...JSON.parse(REPLY), customer: "אות הזהב תעשיית אריזות ודפוס בע\"מ", taxId: "519000038" });
  const realFetch = globalThis.fetch;
  const realKey = process.env.XAI_API_KEY;
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    if (!(String(url).includes("api.x.ai") && String(init?.body ?? "").includes('"stream":true'))) return new Response("{}", { status: 503 });
    const enc = new TextEncoder();
    return new Response(
      new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: ours } }] })}\n\n`));
          c.enqueue(enc.encode("data: [DONE]\n\n"));
          c.close();
        },
      }),
      { status: 200 },
    );
  }) as typeof fetch;
  process.env.XAI_API_KEY = "test-key";
  try {
    must(await api.rereadProposal(prop));
  } finally {
    globalThis.fetch = realFetch;
    if (realKey === undefined) delete process.env.XAI_API_KEY;
    else process.env.XAI_API_KEY = realKey;
  }
  const order = JSON.parse(((await raw(`select payload from mail_proposals where id = $1`, [prop]))[0] as any).payload).order;
  assert.equal(order.orderNo, "660080");
  // מאז תבנית לקוח א (P2) הקובץ נקרא מהטקסט שלו בלי AI: הלקוח הוא מה שבקובץ (ח.פ. 519000061), לא הלקוח של השולח ולא אנחנו
  assert.equal(order.customer, 'לקוח א בע"מ', "from the file, not the sender's customer");
});
