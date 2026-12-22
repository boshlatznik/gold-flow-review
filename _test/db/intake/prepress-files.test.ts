// קובצי קדם דפוס / הגהה לאישור גרפיקה אינם הזמנה (בעלים 18.11.2026, אחר הצהריים): "Prepress / graphic-approval files (e.g. FIWA,
// FITZ, FICA prepress PDFs) are not orders". מייל כזה לא נסגר בשום כלל (הנושא לא אמר "אישור גרפיקה", וזו לא תגובה שהגוף שלה
// אישור), הגיע ל־AI, וזה אמר "הזמנה". עכשיו: כל קובצי ה־PDF קדם דפוס — לפי השם או לפי הטקסט שבקובץ — ואין שום דבר שנראה כמו
// הזמנה: נסגר בכלל קבוע בלי AI, ובקטלוג "גרפיקה / קדם דפוס". הזמנת רכש של לקוח שמצורפת לידם, או גוף שמזמין כמות — לא נסגר.
// שמות הקבצים כאן משוחזרים: לא ידוע אם FIWA / FITZ / FICA הם קידומת של קובץ, מק"ט או שם של לקוח.
import assert from "node:assert/strict";
import { test } from "node:test";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { setInboxOpener, type InboxClient } from "@/lib/mes/mail/gmail.server";
import { setGateFetcher } from "@/lib/mes/mail/order-gate.server";
import { preRule } from "@/lib/mes/mail/pre-rules";
import { hardRule } from "@/lib/mes/mail/pre-rules.server";
import { orderDocText, prepressFileName, prepressOnly, prepressText } from "@/lib/mes/mail/prepress-files";
import { catalogMail } from "@/lib/mes/mail/catalog/engine.server";

process.env.XAI_API_KEY = "test-xai";
process.env.MAIL_AI = "off";
// השער המדומה תמיד אומר "הזמנה" (כמו שקרה באמת): מה שלא נסגר בכלל — נכנס לתור
let asked = 0;
const fakeXai: typeof fetch = async (_url, init) => {
  const req = JSON.parse(String(init?.body ?? "{}")) as { messages?: { content?: { type: string; text?: string }[] }[] };
  const texts = (req.messages?.[0]?.content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "");
  if (!texts[0]?.startsWith("אתה מסנן")) return new Response("reader not available in tests", { status: 500 });
  asked += 1;
  const content = JSON.stringify({ isOrder: true, reason: "קובץ עם מוצר ומידות", customer: "לקוח ו", orderNo: "", items: [{ item: "FIWA", qty: "" }] });
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200, headers: { "Content-Type": "application/json" } });
};
setGateFetcher(fakeXai);
globalThis.fetch = fakeXai;

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const SHEET = "FICA 250g carton\nCyan Magenta Yellow Black\nPANTONE 485 C\nDie line - do not print\nVarnish: matt\nBleed 3 mm";
const PO = "Purchase Order No 4500048562\nItem FIWA carton\nQty 12,000\nUnit price 0.42\nTotal 5,040";

test("the file name: prepress, proof, הגהה, לאישור — and not the name of an order, an invoice or a quote", () => {
  for (const name of [
    "FIWA 250g prepress.pdf", "FITZ_prepress_v3.pdf", "FICA-PrePress.pdf", "FIWA pre-press.pdf", "bag proof 2.pdf", "Soft_Proof_FITZ.pdf", "FICA for approval.pdf",
    "Graphic Approval FIWA.pdf", "FITZ dieline.pdf", "קדם דפוס FIWA.pdf", "הגהה 2 לאישור.pdf", "FICA לאישור.pdf", "אישור גרפיקה - מארז.pdf", "סקיצה מארז 4 פרלינים.pdf", "פריסה FIWA.pdf",
  ]) assert.equal(prepressFileName(name), true, name);
  for (const name of [
    "PO_153545.pdf", "הזמנת רכש 660391.pdf", "Tovin_5327_x.pdf", "FIWA.pdf", "proofreading notes.pdf", "invoice 4411 proof.pdf", "הצעת מחיר לאישור.pdf", "אישור הזמנה 3321.pdf",
    "Potato_Plate_Print.pdf", "scan0012.pdf", "PKL_00123.pdf", "תעודת משלוח לאישור.pdf", "",
  ]) assert.equal(prepressFileName(name), false, name);
});

test("the text layer: a prepress / approval title, or two production marks — never when the file has an order header or a quantity-and-price table", () => {
  for (const text of [
    "PREPRESS\nFIWA 250g", "Graphic Approval\nCustomer: ____  Date: ____", "Artwork proof - paper bag with cotton handles", "קדם דפוס · FITZ · גרסה 3", "הגהה לאישור הלקוח", "לאישור גרפיקה: מארז FICA",
    "Approved for print  [ ]  Corrections  [ ]", SHEET, "PANTONE 186 C\nSpot UV", "פנטון 485 · לכה מט · גלישה 3 מ״מ",
  ]) assert.equal(prepressText(text), true, text);
  for (const text of [
    "", "162331\n143.0\n187.0", "PANTONE 485 C", PO, `PREPRESS\n${PO}`, "הזמנת רכש 660391\nפנטון 485, לכה, שטנץ", "מק\"ט 126190 כמות 15,000 מחיר 0.31 פנטון 485 לכה", "Order Confirmation 4411\nCyan Magenta Yellow Black, Pantone",
  ]) assert.equal(prepressText(text), false, text);
  assert.equal(orderDocText(PO), true);
  assert.equal(orderDocText(SHEET), false);
});

test("the rule: only prepress files and nothing that looks like an order is not an order; an order beside them, a quantity in the body or an unknown document keep the mail on the usual route", () => {
  const from = "user117@example.com";
  // שלושת הקבצים שהבעלים נקב בהם, לפי השם
  const three = preRule({ from, subject: "FIWA FITZ FICA", body: "שלום, מצורפים הקבצים לאישורכם.\nדנה", fileNames: ["FIWA prepress.pdf", "FITZ prepress.pdf", "FICA prepress.pdf"], texts: ["", "", ""] });
  assert.deepEqual([three?.kind, three?.docType], ["graphics", "other_topic"]);
  assert.equal(three!.reason, "קובצי קדם דפוס / הגהה לאישור גרפיקה (FIWA prepress.pdf, FITZ prepress.pdf, FICA prepress.pdf) — לא הזמנה חדשה");
  // יותר משלושה קבצים: השמות הראשונים והמספר
  assert.match(prepressOnly({ subject: "קבצים", fileNames: ["a proof.pdf", "b proof.pdf", "c proof.pdf", "d proof.pdf", "e proof.pdf"] }), /\(a proof\.pdf, b proof\.pdf, c proof\.pdf ועוד 2\)/);
  // שם שלא אומר כלום, והטקסט שבקובץ הוא דף גרפיקה
  const byText = preRule({ from, subject: "FICA", body: "", fileNames: ["FICA.pdf"], texts: [SHEET] });
  assert.equal(byText?.kind, "graphics");
  assert.match(byText!.reason, /\(FICA\.pdf\) — לפי הטקסט שבקובץ — לא הזמנה חדשה/);
  // עם קובץ גרפיקה ותמונת הגהה לידם
  assert.equal(preRule({ from, subject: "FIWA", fileNames: ["FIWA prepress.pdf", "FIWA.ai", "FIWA proof.jpg"] })?.kind, "graphics");
  // גם כשאיש צוות שלנו שולח את קדם הדפוס ללקוח
  assert.equal(preRule({ from: "user118@example.com", subject: "FITZ לאישורך", body: "מצורף קדם דפוס לאישור", fileNames: ["FITZ prepress.pdf"] })?.kind, "graphics");

  // ── מה שלא נסגר ──
  // הזמנת רכש של הלקוח מצורפת ליד קדם הדפוס: לפי הטקסט, ולפי השם
  assert.equal(preRule({ from, subject: "FIWA", fileNames: ["FIWA prepress.pdf", "4500048562.pdf"], texts: [SHEET, PO] }), null);
  assert.equal(preRule({ from, subject: "FIWA", fileNames: ["FIWA prepress.pdf", "PO_4500048562.pdf"], texts: ["", ""] }), null);
  // קובץ שנקרא "prepress" והטקסט שלו הוא הזמנה
  assert.equal(preRule({ from, subject: "FIWA", fileNames: ["FIWA prepress.pdf"], texts: [PO] }), null);
  // PDF אחר שאינו קדם דפוס (לא בשם, והטקסט לא נקרא): אולי הוא ההזמנה
  assert.equal(preRule({ from, subject: "FIWA", fileNames: ["FIWA prepress.pdf", "scan0012.pdf"], texts: [SHEET, ""] }), null);
  // Excel / תמונה שאינה הגהה לידם
  assert.equal(preRule({ from, subject: "FIWA", fileNames: ["FIWA prepress.pdf", "quantities.xlsx"] }), null);
  assert.equal(preRule({ from, subject: "FIWA", fileNames: ["FIWA prepress.pdf", "IMG_2291.jpg"] }), null);
  // הגוף מזמין כמות, או יש מספר הזמנה / "הזמנה" בנושא
  assert.equal(preRule({ from, subject: "FIWA", body: "נא לייצר 12,000 יח׳ לפי הקובץ המצורף", fileNames: ["FIWA prepress.pdf"] }), null);
  assert.equal(preRule({ from, subject: "הזמנה חדשה FIWA", body: "מצורף", fileNames: ["FIWA prepress.pdf"] }), null);
  assert.equal(preRule({ from, subject: "FIWA PO-4500048562", body: "מצורף", fileNames: ["FIWA prepress.pdf"] }), null);
  // הנושא אומר "עדכון כמות" או "ביטול": נבדק מול ההזמנה הקיימת. "הגהה מתוקנת" בלי כמות ובלי מספר — עדיין הגהה
  assert.equal(preRule({ from, subject: "Re: עדכון כמות - FIWA", body: "תודה", fileNames: ["FIWA prepress.pdf"] }), null);
  assert.equal(preRule({ from, subject: "ביטול FIWA", body: "מצורף", fileNames: ["FIWA prepress.pdf"] }), null);
  assert.equal(preRule({ from, subject: "הגהה מתוקנת FIWA", body: "מצורף", fileNames: ["FIWA prepress v2.pdf"] })?.kind, "graphics");
  // בלי PDF: הכלל הזה לא חל (קובצי גרפיקה בלבד מסווגים בקטלוג כמו קודם)
  assert.equal(prepressOnly({ subject: "FIWA", fileNames: ["FIWA.ai"] }), "");
  assert.equal(prepressOnly({ subject: "FIWA", fileNames: [] }), "");

  // בקטלוג הדואר: "גרפיקה / קדם דפוס", באותו כלל של השער
  const cat = catalogMail({ from, subject: "FIWA FITZ FICA", body: "מצורפים הקבצים לאישורכם", files: [{ name: "FIWA prepress.pdf", mime: "application/pdf", size: 4000 }], texts: [""], route: null });
  assert.deepEqual([cat.category, cat.rule, cat.by], ["graphics", "gate-pre-rule", "rule"]);
});

async function pdf(lines: string[]): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  lines.forEach((line, i) => page.drawText(line, { x: 50, y: 780 - i * 22, size: 12, font }));
  return Buffer.from(await doc.save());
}

function fakeInbox() {
  const inbox = new Map<number, Buffer>();
  let next = 1;
  const add = (messageId: string, from: string, subject: string, body: string, pdfs: { name: string; bytes: Buffer }[] = []) => {
    const head = [`Message-ID: <${messageId}>`, `From: ${from}`, "To: user4@example.com", `Subject: ${subject}`, "Date: Wed, 18 Nov 2026 14:10:00 +0200", "MIME-Version: 1.0"];
    const text = ["Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: base64", "", Buffer.from(body).toString("base64")];
    const parts = pdfs.flatMap((f) => ["--b1", `Content-Type: application/pdf; name="${f.name}"`, `Content-Disposition: attachment; filename="${f.name}"`, "Content-Transfer-Encoding: base64", "", f.bytes.toString("base64")]);
    const mime = pdfs.length ? [...head, 'Content-Type: multipart/mixed; boundary="b1"', "", "--b1", ...text, ...parts, "--b1--", ""] : [...head, ...text, ""];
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

test("through the Gmail inbox: prepress PDFs (by name, and by the text in the file) are decided by the rule with no AI, never reach the order queue, are cataloged as graphics, open no 'customer approved' task and teach the gate nothing; the same file with a body that orders a quantity does go on to the gate", async () => {
  const uid = `pp-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל קובצי קדם דפוס" })).plantId;
  await raw(`insert into customers (id, plant_id, name, email) values ($1, $2, 'לקוח ו', 'user117@example.com')`, [crypto.randomUUID(), p]);
  const DANA = "Dana <user117@example.com>";
  const box = fakeInbox();
  try {
    must(await api.connectGmail({ address: "user4@example.com", password: "abcd efgh ijkl mnop" }));
    // לפי השם: שלושה קבצים שהטקסט שלהם לא אומר כלום
    box.add("names@wis", DANA, "FIWA FITZ FICA", "שלום, מצורפים הקבצים לאישורכם.\nדנה", [
      { name: "FIWA prepress.pdf", bytes: await pdf(["FIWA 250g"]) },
      { name: "FITZ prepress.pdf", bytes: await pdf(["FITZ 250g"]) },
      { name: "FICA prepress.pdf", bytes: await pdf(["FICA 250g"]) },
    ]);
    // לפי הטקסט: שם שלא אומר כלום, ובקובץ דף גרפיקה
    box.add("text@wis", DANA, "FICA carton", "מצורף", [{ name: "FICA_v2.pdf", bytes: await pdf(SHEET.split("\n")) }]);
    asked = 0;
    const res = must(await api.pullGmailNow());
    assert.deepEqual([res.saved, res.notOrders, res.failed], [0, 2, 0]);
    assert.equal(asked, 0, "the rule decided both; the AI was not asked");
    assert.equal(((await raw(`select count(*)::int as n from mail_proposals where plant_id = $1`, [p])) as { n: number }[])[0]!.n, 0, "nothing in the order queue");

    const cat = (await raw(`select message_key, category, rule, reason from mail_catalog where plant_id = $1`, [p])) as { message_key: string; category: string; rule: string; reason: string }[];
    const of = (key: string) => cat.find((c) => c.message_key === key)!;
    assert.deepEqual([of("<names@wis>").category, of("<names@wis>").rule], ["graphics", "gate-pre-rule"]);
    assert.match(of("<names@wis>").reason, /^קובצי קדם דפוס \/ הגהה לאישור גרפיקה \(FIWA prepress\.pdf, FITZ prepress\.pdf, FICA prepress\.pdf\)/);
    assert.deepEqual([of("<text@wis>").category, of("<text@wis>").rule], ["graphics", "gate-pre-rule"]);
    assert.match(of("<text@wis>").reason, /\(FICA_v2\.pdf\) — לפי הטקסט שבקובץ/);
    // המייל נשאר רשום כ"לא הזמנה" עם הסיבה, ואפשר להכניס אותו ביד ("זו הזמנה")
    const skipped = (await raw(`select skip_reason from mail_messages where plant_id = $1 and state = 'skipped' order by created_at`, [p])) as { skip_reason: string }[];
    assert.equal(skipped.length, 2);
    assert.match(skipped[0]!.skip_reason, /קובצי קדם דפוס/);
    // לא אישור של לקוח: אין משימת "אישור גרפיקה מהלקוח"; ולא דוגמה שלילית למסנן
    assert.equal(((await raw(`select count(*)::int as n from tasks where plant_id = $1 and title like 'אישור גרפיקה מהלקוח%'`, [p])) as { n: number }[])[0]!.n, 0);
    assert.equal(((await raw(`select count(*)::int as n from mail_examples where plant_id = $1`, [p])) as { n: number }[])[0]!.n, 0);

    // אותו סוג קובץ, והגוף מזמין כמות: לא נסגר בכלל — ממשיך לשער
    box.add("order@wis", DANA, "FIWA", "נא לייצר 12,000 יח׳ לפי הקובץ המצורף", [{ name: "FIWA prepress v2.pdf", bytes: await pdf(["FIWA 250g v2"]) }]);
    asked = 0;
    const next = must(await api.pullGmailNow());
    assert.equal(next.failed, 0);
    assert.ok(asked >= 1, "the rule did not decide: the gate was asked");
    // מה שקורה אחרי השער (כאן קורא הקבצים כבוי) אינו הכלל הזה: בקטלוג המייל לא נרשם כ"קובצי קדם דפוס"
    const after = (await raw(`select reason from mail_catalog where plant_id = $1 and message_key = '<order@wis>'`, [p])) as { reason: string }[];
    assert.doesNotMatch(after[0]?.reason ?? "", /קובצי קדם דפוס/);
  } finally {
    setInboxOpener(null);
  }
});

test("with the database rule (hardRule): prepress files from a known customer are closed as graphics; a prepress file beside the customer's PO is not", async () => {
  const uid = `pp-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל קובצי קדם דפוס 2" })).plantId;
  const partner = { name: "לקוח ו", role: "customer" as const, customerName: "לקוח ו" };
  const closed = await hardRule(p, { subject: "Fwd: FITZ", body: "מצורף קדם דפוס", files: [{ name: "FITZ prepress.pdf", size: 5000 }, { name: "image001.png", size: 900 }], texts: [""], partner, from: "user117@example.com" });
  assert.equal(closed?.kind, "graphics");
  const open = await hardRule(p, { subject: "FITZ", body: "מצורף", files: [{ name: "FITZ prepress.pdf", size: 5000 }, { name: "4500048562.pdf", size: 7000 }], texts: [SHEET, PO], partner, from: "user117@example.com" });
  assert.equal(open, null);
});
