// לקוח ה PO26000104 (19.11.2026, הצעה 9f1d13f2): PDF של Priority בעמוד אחד, 8 שורות; נקלטו 5, והמשרד השלים 3 ידנית (26/00113).
// בעמודת "מק״ט ספק" המק״ט מודפס בגופן ברקוד (*CODE*). בשורות 4, 6 ו־7 התא ריק, ובטקסט כתוב "7290000529424 ** BXADOGRVE 4" במקום
// "7290016897166 *BXADB040* BXADB040 1" — והדפוסים שבקורא דרשו מק״ט מיד אחרי הכוכבית. הקריאה התקבלה בלי בדיקה כי "יש שורות".
// הטקסט כאן נבנה לפי שתי צורות השורה האלה ולפי הנתונים שנמסרו (8 שורות, 5,000 × 0.500, 20,000 לפני מע״מ); הקובץ עצמו אינו במאגר.
import assert from "node:assert/strict";
import { test } from "node:test";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { complete, finishPulled, readOrderEvents, type ReadEvent } from "@/lib/mes/order-read.server";
import { pullPurchaseOrder } from "@/lib/mes/po-read";
import { codeByCard, gateCheck, linesCheck, rowNumbers, rowTotals } from "@/lib/mes/rules/po-complete";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const ITEMS: [string, string, string, boolean][] = [
  ["BXADB040", "7290016897166", "קופסת תה ירוק נענע", true],
  ["BXADB042", "7290016897180", "קופסת תה שחור ארל גריי", true],
  ["BXADB044", "7290016897203", "קופסת תה צ'אי", true],
  ["BXADOGRVE", "7290000529424", "ירוק לימונית ולואיזה", false],
  ["BXTURMGINGER", "7290000529431", "כורכום וג'ינג'ר", true],
  ["BXADOCHAM", "7290000529783", "קמומיל לקוח ה אורגני", false],
  ["BXADOVER", "7290000529790", "חליטת לואיזה לימונית", false],
  ["BXLIMETREEFL", "7290000529806", "פרחי טיליה", true],
];
/** שורה של הטבלה כמו שהיא יוצאת משכבת הטקסט: סכום, מחיר, כמות, תיאור, ברקוד, מק״ט ספק בגופן ברקוד (ריק = "**"), מק״ט, שורה */
const row = (n: number, [code, ean, name, sku]: [string, string, string, boolean]) => `2,500.00 0.500 ש"ח 5,000 יח ${name} ${ean} ${sku ? `*${code}*` : "**"} ${code} ${n}`;
const doc = (rows: string[]) =>
  ['לקוח ה בע"מ', "ח.פ. 519000087", "הזמנת רכש מס' PO26000104", "תאריך: 18/11/26", "לכבוד", 'אות הזהב בע"מ', 'סה"כ מחיר מחיר ליחידה כמות תאור מוצר ברקוד מק"ט ספק מק"ט שורה', ...rows, 'סה"כ לפני מע"מ 20,000.00', 'מע"מ 18% 3,600.00', "מחיר כולל 23,600.00"].join("\n");
const PO26000104 = doc(ITEMS.map((it, i) => row(i + 1, it)));

async function plant(name: string): Promise<string> {
  const uid = `pr-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: name })) as { plantId: string };
  await raw(`update members set can_approve_mail = true where plant_id = $1`, [p.plantId]);
  return p.plantId;
}

test("PO26000104: all 8 lines are read, in the document's order, with the code of each row, 5,000 at 0.5 each — and the count and the total both pass at 20,000", async () => {
  const pulled = pullPurchaseOrder(PO26000104);
  assert.deepEqual(pulled.lines.map((l) => l.itemCode), ["BXADB040", "BXADB042", "BXADB044", "BXADOGRVE", "BXTURMGINGER", "BXADOCHAM", "BXADOVER", "BXLIMETREEFL"]);
  assert.deepEqual([...new Set(pulled.lines.map((l) => `${l.qty} @ ${l.unitPrice}`))], ["5000 @ 0.5"]);
  // הברקוד בשדה הברקוד, המק״ט של הלקוח בשדה המק״ט — גם בשלוש השורות שהתא של מק״ט הספק ריק בהן
  assert.deepEqual(pulled.lines.map((l) => l.barcode), ITEMS.map((it) => it[1]));
  assert.deepEqual(pulled.lines.filter((l) => /^\d+$/.test(l.itemCode)), []);
  assert.deepEqual(pulled.lines.slice(3, 4).map((l) => l.description), ["ירוק לימונית ולואיזה"]);
  assert.deepEqual([pulled.linesCheck?.ok, pulled.linesCheck?.found, pulled.linesCheck?.expected, pulled.linesCheck?.by], [true, 8, 8, "rows"]);

  const p = await plant("מפעל שורות Priority");
  const done = (await finishPulled(p, pulled, "text")).pulled;
  // אחרי הכללים של לקוח ה (po-templates): עדיין 8 שורות, המק״ט של הלקוח נשאר, והסכום 20,000
  assert.deepEqual(done.lines.map((l) => l.itemCode), ITEMS.map((it) => it[0]));
  assert.deepEqual([done.totalsCheck?.ok, done.totalsCheck?.linesTotal, done.totalsCheck?.docTotal], [true, 20000, 20000]);
  assert.equal(complete(done), true);
  assert.deepEqual((done.layoutNotes ?? []).filter((n) => /נקלטו|סכום השורות/.test(n)), []);

  // פריטי המותג של לקוח ה: הכרטיס בקטלוג הוא הברקוד. השורה מקבלת את הקוד שיש לו כרטיס, והמק״ט של הלקוח נשמר לצידו
  for (const ean of ["7290016897166", "7290000529424"]) await raw(`insert into items (id, plant_id, item_code, barcode, description) values ($1, $2, $3, $3, 'קופסת תה')`, [crypto.randomUUID(), p, ean]);
  const carded = (await finishPulled(p, pullPurchaseOrder(PO26000104), "text")).pulled;
  assert.deepEqual(carded.lines.map((l) => l.itemCode), ["7290016897166", "BXADB042", "BXADB044", "7290000529424", "BXTURMGINGER", "BXADOCHAM", "BXADOVER", "BXLIMETREEFL"]);
  assert.deepEqual([carded.lines[0]!.customerItemCode, carded.lines[3]!.customerItemCode], ["BXADB040", "BXADOGRVE"]);
  assert.equal(complete(carded), true);
});

test("a row the reader cannot read is no longer silent: 7 of 8 by the document's row numbers, 17,500 against 20,000 — a note on the order, and the read does not count as complete", async () => {
  // שורה 4 בלי ברקוד ובלי תא מק״ט הספק: הקורא לא מכיר אותה
  const rows = ITEMS.map((it, i) => (i === 3 ? `2,500.00 0.500 ש"ח 5,000 יח ${it[2]} ${it[0]} 4` : row(i + 1, it)));
  const pulled = pullPurchaseOrder(doc(rows));
  assert.equal(pulled.lines.length, 7);
  assert.deepEqual([pulled.linesCheck?.ok, pulled.linesCheck?.found, pulled.linesCheck?.expected], [false, 7, 8]);
  const p = await plant("מפעל שורה חסרה");
  const done = (await finishPulled(p, pulled, "text")).pulled;
  assert.equal(complete(done), false);
  assert.ok(done.layoutNotes?.includes("נקלטו 7 מתוך 8 שורות (לפי מספרי השורות במסמך). להשלים את השורות החסרות לפני הפתיחה"), JSON.stringify(done.layoutNotes));
  assert.deepEqual([done.totalsCheck?.ok, done.totalsCheck?.linesTotal, done.totalsCheck?.docTotal], [false, 17500, 20000]);
  assert.ok(done.layoutNotes?.some((n) => /^סכום השורות \(17,500/.test(n)), JSON.stringify(done.layoutNotes));
});

test("the counting rules: row numbers must run 1..N; with no row numbers the rows of amounts count; the gate's item count is used only when the document says nothing; more lines than rows is not a gap", () => {
  assert.equal(rowNumbers(PO26000104), 8);
  assert.equal(rowTotals(PO26000104), 8);
  // מספרים לא רצופים (2 חסר) אינם מספרי שורות; שורה אחת אינה טבלה
  assert.equal(rowNumbers("BXADB040 1\nBXADB044 3\nBXADB046 4"), 0);
  assert.equal(rowNumbers("טלפון 03-5550013\nBXADB040 1"), 0);
  assert.equal(rowNumbers("0000023472 1\n0000023473 2\n*ABCD12* ABCD12 3"), 3);
  assert.deepEqual([linesCheck(5, PO26000104).ok, linesCheck(5, PO26000104).note], [false, "נקלטו 5 מתוך 8 שורות (לפי מספרי השורות במסמך). להשלים את השורות החסרות לפני הפתיחה"]);
  assert.equal(linesCheck(8, PO26000104).ok, true);
  assert.equal(linesCheck(9, PO26000104).ok, true, "a kit read as two lines is not a gap");
  // בלי מספרי שורות: לפי שורות הסכום
  const noNumbers = '2,500.00 0.500 ש"ח 5,000 יח א\n2,500.00 0.500 ש"ח 5,000 יח ב\n2,500.00 0.500 ש"ח 5,000 יח ג';
  assert.deepEqual([linesCheck(2, noNumbers).ok, linesCheck(2, noNumbers).expected, linesCheck(2, noNumbers).by], [false, 3, "totals"]);
  // המסמך לא אומר כלום: מה שהשער מנה (PO26000104: השער מנה 8, נקלטו 5)
  const silent = linesCheck(5, "מצורפת הזמנה");
  assert.deepEqual([silent.ok, silent.expected], [true, null]);
  assert.deepEqual([gateCheck(silent, 8).ok, gateCheck(silent, 8).note], [false, "נקלטו 5 מתוך 8 שורות (לפי מה שזוהה במייל). להשלים את השורות החסרות לפני הפתיחה"]);
  assert.equal(gateCheck(silent, 5).ok, true);
  assert.equal(gateCheck(silent, 1).ok, true);
  // המסמך אמר 8 ונקלטו 8: השער לא משנה
  assert.equal(gateCheck(linesCheck(8, PO26000104), 12).ok, true);

  // המק״ט של השורה הוא הקוד שיש לו כרטיס בקטלוג (בעלים 19.11): ברקוד בפריטי המותג של לקוח ה, BX אצל Yesh / מעולה
  const cards = [{ itemCode: "7290016897166", barcode: "7290016897166", customerCode: "" }, { itemCode: "BXYESH006", barcode: "7290011111111", customerCode: "" }, { itemCode: "GL-7001", barcode: "", customerCode: "BXMEULE01" }];
  const line = (itemCode: string, barcode: string) => ({ itemCode, barcode });
  assert.deepEqual(codeByCard(line("BXADB040", "7290016897166"), cards), { itemCode: "7290016897166", barcode: "7290016897166", customerItemCode: "BXADB040" });
  assert.deepEqual(codeByCard(line("BXYESH006", "7290011111111"), cards), line("BXYESH006", "7290011111111"), "the BX code has the card");
  assert.deepEqual(codeByCard(line("BXMEULE01", ""), cards), { itemCode: "GL-7001", barcode: "", customerItemCode: "BXMEULE01" });
  // אין כרטיס לאף קוד: נשאר מה שנקרא
  assert.deepEqual(codeByCard(line("BXADOGRVE", "7290000529424"), cards), line("BXADOGRVE", "7290000529424"));
});

/** PDF עם שכבת טקסט (אותיות לטיניות). שורה 2 בלי ברקוד ובלי תא מק״ט הספק: הקורא מהקובץ לא מכיר אותה */
async function pdfOf(lines: string[]): Promise<Buffer> {
  const d = await PDFDocument.create();
  const font = await d.embedFont(StandardFonts.Helvetica);
  const page = d.addPage([595, 842]);
  lines.forEach((line, i) => page.drawText(line, { x: 50, y: 790 - i * 22, size: 11, font }));
  return Buffer.from(await d.save());
}
const SHORT = ["Custe Tea Ltd", "Purchase order PO26000199", "Green tea box 7290016897166 *BXADB040* BXADB040 1", "Chamomile box BXADOCHAM 2", "Lime tree box 7290000529806 *BXLIMETREEFL* BXLIMETREEFL 3"];

async function withAi<T>(reply: Record<string, unknown>, fn: () => Promise<T>): Promise<{ out: T; asked: number }> {
  const realFetch = globalThis.fetch;
  const realKey = process.env.XAI_API_KEY;
  let asked = 0;
  const text = JSON.stringify(reply);
  globalThis.fetch = (async () => {
    asked += 1;
    const enc = new TextEncoder();
    return new Response(
      new ReadableStream<Uint8Array>({
        start(c) {
          for (let i = 0; i < text.length; i += 60) c.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: text.slice(i, i + 60) } }] })}\n\n`));
          c.enqueue(enc.encode("data: [DONE]\n\n"));
          c.close();
        },
      }),
      { status: 200 },
    );
  }) as typeof fetch;
  process.env.XAI_API_KEY = "test-key";
  try {
    return { out: await fn(), asked };
  } finally {
    globalThis.fetch = realFetch;
    if (realKey === undefined) delete process.env.XAI_API_KEY;
    else process.env.XAI_API_KEY = realKey;
  }
}
const aiLine = (code: string, description: string) => ({ itemCode: code, description, qty: "5000", unitPrice: "0.5", due: "", details: "", barcode: "" });

test("a file read that found lines but not all of them is not accepted as it is: the file is read again with AI and the complete version stays; when the AI is no better, the file read stays with the note; a complete file read never asks the AI", async () => {
  const p = await plant("מפעל קריאה חוזרת");
  const bytes = await pdfOf(SHORT);
  const read = async (file: Buffer, reply: Record<string, unknown>) => {
    const events: ReadEvent[] = [];
    const { asked } = await withAi(reply, () => readOrderEvents(p, { bytes: file, mime: "application/pdf", name: "PO26000199.pdf" }, (e) => events.push(e), new AbortController().signal, { compare: false }));
    const done = events.find((e) => e.type === "done");
    assert.ok(done && done.type === "done", JSON.stringify(events.filter((e) => e.type !== "partial" && e.type !== "wait")));
    return { pulled: done.pulled, stage: done.stage, asked };
  };

  // ה־AI קורא את שלוש השורות: זו הגרסה שנשארת
  const full = await read(bytes, { customer: "Custe Tea Ltd", orderNo: "PO26000199", lines: [aiLine("BXADB040", "Green tea box"), aiLine("BXADOCHAM", "Chamomile box"), aiLine("BXLIMETREEFL", "Lime tree box")] });
  assert.ok(full.asked > 0, "the incomplete file read sent the file to the AI");
  assert.deepEqual(full.pulled.lines.map((l) => l.itemCode), ["BXADB040", "BXADOCHAM", "BXLIMETREEFL"]);
  assert.deepEqual([full.pulled.linesCheck?.ok, full.pulled.linesCheck?.found, full.pulled.linesCheck?.expected], [true, 3, 3]);
  assert.match(full.stage, /נקרא שוב: הקריאה מהקובץ לא הייתה שלמה/);
  assert.equal(full.pulled.readBy?.source, "ai");
  assert.deepEqual((full.pulled.layoutNotes ?? []).filter((n) => /^נקלטו/.test(n)), []);

  // גם ה־AI קרא שתיים: נשארת הקריאה מהקובץ, וההערה אומרת מה חסר
  const still = await read(bytes, { customer: "Custe Tea Ltd", orderNo: "PO26000199", lines: [aiLine("BXADB040", "Green tea box"), aiLine("BXLIMETREEFL", "Lime tree box")] });
  assert.equal(still.pulled.lines.length, 2);
  assert.equal(still.pulled.linesCheck?.ok, false);
  assert.ok(still.pulled.layoutNotes?.some((n) => n.startsWith("נקלטו 2 מתוך 3 שורות")), JSON.stringify(still.pulled.layoutNotes));

  // קריאה שלמה מהקובץ: ה־AI לא נשאל
  const whole = await read(await pdfOf([...SHORT.slice(0, 3), "Chamomile box 7290000529783 ** BXADOCHAM 2", SHORT[4]!]), { customer: "x", lines: [] });
  assert.equal(whole.pulled.readBy?.source, "text", "read from the file itself");
  assert.doesNotMatch(whole.stage, /נקרא שוב/);
  assert.deepEqual(whole.pulled.lines.map((l) => l.itemCode), ["BXADB040", "BXADOCHAM", "BXLIMETREEFL"]);
});

test("the approval: an item whose lines are missing does not open silently — the server refuses, and opens with the approver's explicit word, which is logged", async () => {
  const p = await plant("מפעל אישור שורות חסרות");
  const boxId = `box-${p}`;
  await raw(`insert into mailboxes (id, plant_id, user_id, address, source) values ($1, $2, 'gmail', 'orders@gmail.test', 'gmail')`, [boxId, p]);
  const mid = crypto.randomUUID();
  const id = crypto.randomUUID();
  await raw(`insert into mail_messages (id, plant_id, mailbox_id, graph_id, internet_message_id, from_address, subject, excerpt, state, attachments) values ($1, $2, $3, $4, $4, 'buyer@custe-example.com', 'הזמנה מס PO26000104', 'מצורפת הזמנה', 'processed', '[]')`, [mid, p, boxId, `g-${mid}`]);
  const order = { ...pullPurchaseOrder(PO26000104), customer: "לקוח ה", taxId: "" };
  order.lines = order.lines.slice(0, 5);
  order.linesCheck = linesCheck(5, PO26000104);
  await raw(`insert into mail_proposals (id, plant_id, message_id, kind, summary, payload, status) values ($1, $2, $3, 'new_order', 'הזמנה מהמייל', $4, 'pending')`, [id, p, mid, JSON.stringify({ order })]);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const approve = (linesOk: boolean) => (api as any).approveProposal({ id, edits: {}, ...(linesOk ? { linesOk: true } : {}) }) as Promise<R<{ result: string }>>;
  const refused = await approve(false);
  assert.equal(refused.ok, false);
  assert.match(refused.ok ? "" : refused.error, /לא נפתח: נקלטו 5 מתוך 8 שורות/);
  assert.equal(((await raw(`select status from mail_proposals where id = $1`, [id])) as { status: string }[])[0]!.status, "pending");
  assert.match(must(await approve(true)).result, /טיוטת הזמנה/);
  const log = (await raw(`select detail from mail_events where plant_id = $1 and action = 'lines_override'`, [p])) as { detail: string }[];
  assert.equal(log.length, 1);
  assert.match(log[0]!.detail, /באישור מפורש של מנהל · נקלטו 5 מתוך 8 שורות/);
});
