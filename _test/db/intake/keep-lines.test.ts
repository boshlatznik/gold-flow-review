// שורות שנקראו לא נזרקות, ואי־הסכמה בין השער לקורא (22.11.2026, T2): דורון כלים, הזמנה 5067 (פריט eba1274a) — PDF עם שכבת טקסט
// נקייה, שורה אחת (פריט 1776, 1,000 יח׳ × 3.20, אספקה 30/11/26). השער אמר "הזמנה של לקוח" (עם כמות 3200, שהיא הסכום); הקורא החזיר
// docType=not_order, ו־readOrderEvents זרק את כל השורות. אותו דבר קרה להזמנות לקוח ל 1428200 / 1428204 / 1428208 (ממתינות מ־5.11).
// הקובץ האמיתי אינו במאגר ולא ייכנס אליו: הטקסט והתשובות של המודלים כאן נבנו לפי הנתונים שנמסרו.
import assert from "node:assert/strict";
import { test } from "node:test";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { strongModel } from "@/lib/mes/ai/compare.server";
import { qtyIsDocTotal, saneGateItems } from "@/lib/mes/mail/gate-items";
import { mailOrders } from "@/lib/mes/mail/gmail.server";
import type { GateVerdict } from "@/lib/mes/mail/order-gate.server";
import { readOrderEvents, type ReadEvent } from "@/lib/mes/order-read.server";
import { DOC_TYPE_WARNING } from "@/lib/mes/po-read";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

async function plant(name: string): Promise<string> {
  const uid = `kl-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  return (must(await api.bootstrap({ plantName: name })) as { plantId: string }).plantId;
}

/** PDF עם שכבת טקסט (אותיות לטיניות). הקורא מהקובץ (בלי AI) לא מוצא בו שורות, ולכן הוא עובר ל־AI — כמו שקרה */
async function doronPdf(): Promise<Buffer> {
  const d = await PDFDocument.create();
  const font = await d.embedFont(StandardFonts.Helvetica);
  const page = d.addPage([595, 842]);
  ["Doron Tools Ltd", "Company ID 519000111", "Purchase Order 5067", "Date 18/11/26", "To: Gold Letter", "Item 1776 Printed carton box", "Quantity 1000 Unit price 3.20", "Total 3200.00", "Delivery date 30/11/26"].forEach((line, i) =>
    page.drawText(line, { x: 50, y: 790 - i * 22, size: 11, font }),
  );
  return Buffer.from(await d.save());
}

const LINE = { itemCode: "1776", description: "Printed carton box", qty: "1000", unitPrice: "3.20", due: "2026-11-30", details: "", barcode: "" };
const FIRST = { docType: "not_order", customer: "Doron Tools Ltd", taxId: "519000111", orderNo: "5067", openedOn: "2026-11-18", lines: [LINE] };
const GOOD = { ...FIRST, docType: "customer_order" };

/**
 * מודל מדומה: הקריאה הראשונה (בזרם) עונה first; הקריאה החוזרת במודל האחר (בלי זרם) עונה again — null: המודל האחר לא ענה.
 * strong: AI_STRONG_MODEL לזמן הבדיקה ("" — אין מודל אחר, כמו אתר בלי Gateway).
 */
async function withAi<T>(first: Record<string, unknown>, again: Record<string, unknown> | null, strong: string, fn: () => Promise<T>): Promise<{ out: T; rereads: string[] }> {
  const realFetch = globalThis.fetch;
  const keep = { key: process.env.XAI_API_KEY, strong: process.env.AI_STRONG_MODEL, gateway: process.env.AI_GATEWAY_API_KEY };
  const rereads: string[] = [];
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    const body = String(init?.body ?? "");
    if (!String(url).includes("api.x.ai")) return new Response("{}", { status: 503 });
    if (body.includes('"stream":true')) {
      const text = JSON.stringify(first);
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
    }
    // קריאה מלאה בלי זרם: רק הקריאה החוזרת של ההזמנה (עם הקובץ / הטקסט שלו). כל השאר (מיון הערות וכו׳) — לא זמין
    if (!body.includes("5067") && !body.includes("application/pdf")) return new Response("{}", { status: 503 });
    rereads.push(String((JSON.parse(body) as { model?: string }).model ?? ""));
    if (!again) return new Response("{}", { status: 503 });
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(again) } }] }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  process.env.XAI_API_KEY = "test-key";
  delete process.env.AI_GATEWAY_API_KEY;
  if (strong) process.env.AI_STRONG_MODEL = strong;
  else delete process.env.AI_STRONG_MODEL;
  try {
    return { out: await fn(), rereads };
  } finally {
    globalThis.fetch = realFetch;
    for (const [name, value] of [["XAI_API_KEY", keep.key], ["AI_STRONG_MODEL", keep.strong], ["AI_GATEWAY_API_KEY", keep.gateway]] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

const STRONG = "spacexai/grok-4.1-strong-test";
async function read(plantId: string, first: Record<string, unknown>, again: Record<string, unknown> | null, strong: string, expectOrder = true) {
  const bytes = await doronPdf();
  const events: ReadEvent[] = [];
  const { rereads } = await withAi(first, again, strong, () =>
    readOrderEvents(plantId, { bytes, mime: "application/pdf", name: "Doron_Tools_Ltd_Purchase_Order_5067.pdf" }, (e) => events.push(e), new AbortController().signal, { compare: false, expectOrder }),
  );
  return { done: events.find((e) => e.type === "done"), error: events.find((e) => e.type === "error"), rereads };
}

test("the rules: which model reads again, and a gate quantity that is the document's total is not a quantity", () => {
  const keep = { strong: process.env.AI_STRONG_MODEL, gateway: process.env.AI_GATEWAY_API_KEY, list: process.env.AI_COMPARE_MODELS };
  try {
    delete process.env.AI_GATEWAY_API_KEY;
    delete process.env.AI_STRONG_MODEL;
    delete process.env.AI_COMPARE_MODELS;
    // בלי Gateway יש רק Grok: אין מודל אחר, לא קוראים שוב
    assert.equal(strongModel("spacexai/grok-4.1-fast-non-reasoning"), "");
    process.env.AI_STRONG_MODEL = STRONG;
    assert.equal(strongModel("spacexai/grok-4.1-fast-non-reasoning"), STRONG);
    assert.equal(strongModel(STRONG), "", "never the model that already read");
    delete process.env.AI_STRONG_MODEL;
    // דרך ה־Gateway: הראשון ברשימת ההשוואה שאינו מאותה משפחה
    process.env.AI_GATEWAY_API_KEY = "test-gateway";
    process.env.AI_COMPARE_MODELS = "spacexai/grok-4.1-fast-non-reasoning,spacexai/other-grok,anthropic/model-a,google/model-b";
    assert.equal(strongModel("spacexai/grok-4.1-fast-non-reasoning"), "anthropic/model-a");
    assert.equal(strongModel("anthropic/model-a"), "spacexai/grok-4.1-fast-non-reasoning");
  } finally {
    for (const [name, value] of [["AI_STRONG_MODEL", keep.strong], ["AI_GATEWAY_API_KEY", keep.gateway], ["AI_COMPARE_MODELS", keep.list]] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }

  // דורון 5067: 1,000 × 3.20 = 3,200. השער כתב כמות 3200
  const mail = "PO 5067\nItem 1776\nQuantity 1000 Unit price 3.20\nTotal 3200.00";
  assert.equal(qtyIsDocTotal("3200", mail), true);
  assert.equal(qtyIsDocTotal("3,200", 'סה"כ לפני מע"מ 3,200.00'), true);
  assert.equal(qtyIsDocTotal("3200", "כמות 1000, מחיר 3.20"), true, "the product of a quantity and a price in the text");
  assert.equal(qtyIsDocTotal("3200", "לתשלום: ₪3,200"), true);
  // כמות אמיתית נשארת
  assert.equal(qtyIsDocTotal("1000", mail), false);
  assert.equal(qtyIsDocTotal("5000", 'מק"ט BOX-1 כמות 5000'), false);
  assert.equal(qtyIsDocTotal("5000", ""), false);
  assert.equal(qtyIsDocTotal("", mail), false);
  assert.deepEqual(saneGateItems([{ item: "1776", qty: "3200" }, { item: "1777", qty: "1000" }], mail), [{ item: "1776", qty: "" }, { item: "1777", qty: "1000" }]);
});

test("Doron 5067: the reader says 'not an order' and the line is not thrown away — the file is read once more by another model, which says it is a customer order: one line, 1776, 1,000 at 3.20, due 30.11.2026, order 5067, company 519000111", async () => {
  const p = await plant("מפעל שורות נשמרות — דורון");
  const r = await read(p, FIRST, GOOD, STRONG);
  assert.ok(r.done && r.done.type === "done", JSON.stringify(r.error));
  const o = r.done.pulled;
  assert.deepEqual(o.lines.map((l) => [l.itemCode, l.qty, l.unitPrice, l.due]), [["1776", "1000", "3.20", "2026-11-30"]]);
  assert.deepEqual([o.orderNo, o.taxId], ["5067", "519000111"]);
  assert.deepEqual(r.rereads, [STRONG.replace("spacexai/", "")], "one re-read, in the other model");
  assert.deepEqual([o.disagreement?.reader, o.disagreement?.rereadSaid, o.disagreement?.kept, o.disagreement?.confirmed], ["not_order", "customer_order", "reread", false]);
  assert.equal(o.docTypeWarning, undefined, "the re-read settled it: no warning");
  assert.deepEqual((o.layoutNotes ?? []).filter((n) => n.startsWith(DOC_TYPE_WARNING)), []);
  assert.match(r.done.stage, /נקרא שוב ב־/);
});

test("no other model to ask (a site without the Gateway), or the other model does not answer: the lines stay, with a warning for a person to decide — never an empty item", async () => {
  const p = await plant("מפעל שורות נשמרות — אזהרה");
  for (const [strong, again] of [["", null], [STRONG, null]] as const) {
    const r = await read(p, FIRST, again, strong);
    assert.ok(r.done && r.done.type === "done", `${strong || "no model"}: ${JSON.stringify(r.error)}`);
    const o = r.done.pulled;
    assert.deepEqual(o.lines.map((l) => [l.itemCode, l.qty]), [["1776", "1000"]]);
    assert.equal(o.docTypeWarning, "זה לא מסמך הזמנה");
    assert.ok(o.layoutNotes?.includes(`${DOC_TYPE_WARNING}: הקורא אמר "זה לא מסמך הזמנה". השורות שנקראו נשמרו — לבדוק לפני הפתיחה`), JSON.stringify(o.layoutNotes));
    assert.deepEqual([o.disagreement?.kept, o.disagreement?.confirmed], ["first", false]);
    assert.match(r.done.stage, new RegExp(DOC_TYPE_WARNING));
  }
  // קובץ שנגרר למסך ההזמנה (השער לא אמר כלום): גם שם השורות נשארות, עם האזהרה
  const dropped = await read(p, FIRST, null, "", false);
  assert.ok(dropped.done && dropped.done.type === "done");
  assert.equal(dropped.done.pulled.docTypeWarning, "זה לא מסמך הזמנה");
  assert.equal(dropped.done.pulled.disagreement, undefined, "no gate, no disagreement");
});

test("both models say it is not a customer order: on the screen the lines stay with the warning; nothing read at all is still an error, as before", async () => {
  const p = await plant("מפעל שורות נשמרות — שניהם");
  const both = await read(p, { ...FIRST, docType: "supplier_document" }, { ...FIRST, docType: "supplier_document" }, STRONG);
  assert.ok(both.done && both.done.type === "done");
  assert.deepEqual([both.done.pulled.disagreement?.confirmed, both.done.pulled.docTypeWarning], [true, "זה מסמך של ספק לאות הזהב (אישור הזמנה / חשבונית / תעודת משלוח), לא הזמנה של לקוח"]);
  assert.equal(both.done.pulled.lines.length, 1);

  const empty = await read(p, { docType: "not_order", customer: "", lines: [] }, null, "", false);
  assert.equal(empty.done, undefined);
  assert.ok(empty.error && empty.error.type === "error");
  assert.equal(empty.error.message, "זה לא מסמך הזמנה");
});

const verdict = (over: Partial<GateVerdict> = {}): GateVerdict => ({ isOrder: true, reason: "הזמנת רכש מלקוח", customer: "Doron Tools Ltd", orderNo: "5067", items: [{ item: "1776", qty: "3200" }], by: "xai", ...over });

test("through the mail path: the gate said 'customer order' and the reader said no — the item enters the queue with its line and the mark; a supplier document that both readers call a supplier document still stays out; a gate quantity that is the total is left empty", async () => {
  const p = await plant("מפעל שורות נשמרות — מייל");
  const file = { name: "Doron_Tools_Ltd_Purchase_Order_5067.pdf", contentType: "application/pdf", content: await doronPdf() };
  const mail = { body: "Please find our PO attached", subject: "Purchase Order 5067", from: "user110@example.com" };

  // דורון: הקריאה החוזרת אומרת שזו הזמנה
  const kept = (await withAi(FIRST, GOOD, STRONG, () => mailOrders(p, [file], mail, verdict()))).out;
  assert.equal(kept.length, 1);
  assert.equal(kept[0]!.error, "");
  assert.deepEqual(kept[0]!.order?.lines.map((l) => [l.itemCode, l.qty, l.unitPrice]), [["1776", "1000", "3.20"]], "the line from the document, not the gate's 3200");
  assert.equal(kept[0]!.order?.disagreement?.kept, "reread");

  // אין מודל אחר: נכנס עם האזהרה, והשורה נשארת (קודם: פריט בלי שורות)
  const warned = (await withAi(FIRST, null, "", () => mailOrders(p, [file], mail, verdict()))).out;
  assert.equal(warned[0]!.error, "");
  assert.equal(warned[0]!.order?.lines.length, 1);
  assert.equal(warned[0]!.order?.docTypeWarning, "זה לא מסמך הזמנה");

  // מסמך של ספק, ושני הקוראים אומרים כך: נשאר מחוץ לתור, כמו קודם (השגיאה היא הכלל של draftsDocType)
  const supplier = (await withAi({ ...FIRST, docType: "supplier_document" }, { ...FIRST, docType: "supplier_document" }, STRONG, () => mailOrders(p, [file], mail, verdict()))).out;
  assert.match(supplier[0]!.error, /מסמך של ספק לאות הזהב/);
  // הזמנת רכש שלנו שהקורא זיהה, בלי מודל אחר: גם היא נשארת בחוץ
  const ours = (await withAi({ ...FIRST, docType: "our_purchase_order" }, null, "", () => mailOrders(p, [file], mail, verdict()))).out;
  assert.match(ours[0]!.error, /הזמנת רכש של אות הזהב לספק/);

  // מייל בלי קובץ: הכמות של השער שהיא הסכום שבגוף המייל לא נכנסת לשורה
  const body = (await mailOrders(p, [], { body: "Please supply item 1776\nQuantity 1000 Unit price 3.20\nTotal 3200.00", subject: "Purchase Order 5067", from: "user110@example.com" }, verdict())).at(0)!;
  const gateLine = body.order?.lines.find((l) => l.itemCode === "1776");
  assert.ok(gateLine, JSON.stringify(body.order?.lines));
  assert.notEqual(gateLine.qty, "3200");
});
