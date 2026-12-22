// קליטת הזמנות P1-5 (18.11.2026): CUSTOMER PO ואסמכתאות מהמסמך. בבדיקה של 85 הזמנות spec.customerPo ו־spec.reference
// היו ריקים בכולן. מספר ההזמנה עצמו (orders.order_no / spec.poRef) הוא שדה אחר, ולא מועתק אליהם.
// קבצים אמיתיים: po-660080.pdf (לקוח א) ו־PO_153545.pdf (custr). שאר המסמכים שבתוכנית לא נמצאים כאן:
// הטקסט שלהם נבנה מהעובדות שבתוכנית (התווית והערך), וצריך אישור מול ה־PDF האמיתי.
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { readOrderEvents, type ReadEvent } from "@/lib/mes/order-read.server";
import { pdfTextItems } from "@/lib/mes/pdf-layout";
import { pullPurchaseOrder, type PulledLine } from "@/lib/mes/po-read";
import { applyScan } from "@/lib/mes/scan-read";
import {
  headCustomerPo,
  custaCustomerPos,
  custaCustomerPosFromText,
  lineCustomerPo,
  pullRefs,
  settleRefs,
  withLineRefs,
  type RefItem,
} from "@/lib/mes/rules/po-refs";

const CUSTA = "_test/fixtures/po-660080.pdf";
const CUSTR = "_test/fixtures/PO_153545.pdf";
for (const f of [CUSTA, CUSTR]) if (!fs.existsSync(f)) throw new Error(`חסר ${f} — הבדיקה לא מדלגת`);

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

async function plant() {
  const uid = `cp-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  return must(await api.bootstrap({ plantName: "מפעל אסמכתאות" })).plantId;
}

const line = (over: Partial<PulledLine> = {}): PulledLine => ({ itemCode: "A1", barcode: "", description: "פריט", qty: "100", unitPrice: "1", due: "", details: "", ...over });

async function pdfText(file: string): Promise<string> {
  const { extractText, getDocumentProxy } = await import("unpdf");
  const { text } = await extractText(await getDocumentProxy(new Uint8Array(fs.readFileSync(file))), { mergePages: true });
  return String(text);
}

test("Custa 660080 (the real file): 'הז. של לקוח' of each line by its place on the page — PO2639005900 on both lines, not the customer's item code next to it", async () => {
  const items = await pdfTextItems(new Uint8Array(fs.readFileSync(CUSTA)));
  assert.deepEqual(custaCustomerPos(items), ["PO2639005900", "PO2639005900"]);
  // בשכבת הטקסט הערך דבוק למק״ט של הלקוח ("67066002PO2639005900"): מה שמתחיל באות מופרד
  assert.deepEqual(custaCustomerPosFromText(await pdfText(CUSTA)), ["PO2639005900", "PO2639005900"]);
  assert.equal(custaCustomerPos([{ page: 1, x: 10, y: 10, w: 30, s: "הזמנה" }]), null, "another document: not this table");
  assert.equal(custaCustomerPosFromText("הזמנת רכש 1855 בלי שורות"), null);
});

test("Custa, the other formats in the plan (PO26PV001789, P38340, 281026): by place each line gets its own; from the text alone a digits-only value glued to the item code is left empty, never guessed", async () => {
  // אותו עמוד אמיתי, עם הערכים שבתוכנית במקום הערך שבקובץ (אותו מקום בעמוד)
  const items = await pdfTextItems(new Uint8Array(fs.readFileSync(CUSTA)));
  const swap = (values: string[]): RefItem[] => {
    let n = 0;
    return items.map((i) => (i.s === "PO2639005900" ? { ...i, s: values[n++]! } : i));
  };
  assert.deepEqual(custaCustomerPos(swap(["PO26PV001789", "P38340"])), ["PO26PV001789", "P38340"]);
  assert.deepEqual(custaCustomerPos(swap(["281026", "P38340"])), ["281026", "P38340"]);
  // שורה בלי הזמנת לקוח: ריק, והשורה השנייה לא זזה למקומה
  assert.deepEqual(custaCustomerPos(items.filter((i) => !(i.s === "PO2639005900" && i.y < 300))), ["", "PO2639005900"]);
  const text = await pdfText(CUSTA);
  assert.deepEqual(custaCustomerPosFromText(text.replace("67066002PO2639005900", "67066002P38340")), ["P38340", "PO2639005900"]);
  assert.deepEqual(custaCustomerPosFromText(text.replace("67066002PO2639005900", "67066002281026")), ["", "PO2639005900"], "6706600228 1026 or 67066002 281026: cannot be told from the text");
});

test("Custa through the order screen's reader (the path the mail uses too): each line carries its customer PO and the head shows it once", async () => {
  const plantId = await plant();
  const reply = JSON.stringify({
    customer: 'לקוח א בע"מ', taxId: "519000061", orderNo: "660080",
    lines: [
      { itemCode: "67066002", productName: "", details: "", qty: "2", unitPrice: "757.00", lineTotal: "1514.00" },
      { itemCode: "67066002", productName: "", details: "", qty: "2", unitPrice: "757.00", lineTotal: "1514.00" },
    ],
    text: "",
  });
  const realFetch = globalThis.fetch;
  const realKey = process.env.XAI_API_KEY;
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    if (!(String(url).includes("api.x.ai") && String(init?.body ?? "").includes('"stream":true'))) return new Response("{}", { status: 503 });
    const enc = new TextEncoder();
    return new Response(
      new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: reply } }] })}\n\n`));
          c.enqueue(enc.encode("data: [DONE]\n\n"));
          c.close();
        },
      }),
      { status: 200 },
    );
  }) as typeof fetch;
  process.env.XAI_API_KEY = "test-key";
  const events: ReadEvent[] = [];
  try {
    await readOrderEvents(plantId, { bytes: fs.readFileSync(CUSTA), mime: "application/pdf", name: "PO_NUMBER _ 660080.PDF" }, (e) => events.push(e), new AbortController().signal);
  } finally {
    globalThis.fetch = realFetch;
    if (realKey === undefined) delete process.env.XAI_API_KEY;
    else process.env.XAI_API_KEY = realKey;
  }
  const done = events.find((e) => e.type === "done");
  assert.ok(done && done.type === "done", JSON.stringify(events.map((e) => e.type)));
  // מאז תבנית לקוח א (po-templates/custa.ts, P2) שתי שורות המחיר של אותו מוצר הן שורה אחת: הערך על השורה, ועל כל אחת מהשורות של המסמך שנשארות עליה
  assert.deepEqual(done.pulled.lines.map((l) => l.customerPo), ["PO2639005900"]);
  assert.deepEqual(done.pulled.lines[0]!.mergedLines?.map((l) => l.customerPo), ["PO2639005900", "PO2639005900"]);
  assert.equal(done.pulled.customerPo, "PO2639005900");
  assert.equal(done.pulled.orderNo, "660080");
});

test("custr 153545 (the real file): CUSTOMER PO# stays as the layout reader gives it (1420781), and the PCX# stays the item code", async () => {
  const plantId = await plant();
  const events: ReadEvent[] = [];
  await readOrderEvents(plantId, { bytes: fs.readFileSync(CUSTR), mime: "application/pdf", name: "PO_153545.pdf" }, (e) => events.push(e), new AbortController().signal);
  const done = events.find((e) => e.type === "done");
  assert.ok(done && done.type === "done", JSON.stringify(events));
  assert.equal(done.pulled.customerPo, "1420781");
  assert.equal(done.pulled.orderNo, "0153545");
  assert.equal(done.pulled.lines[0]!.itemCode, "310700-648894", "PCX# is the item code (rules/custr.ts)");
  // הערך שבתוכנית (CUSTOMER PO# 1427661), כתווית וערך בשורה אחת
  assert.deepEqual(pullRefs("PURCHASE ORDER# 0154157\nCUSTOMER PO# 1427661\n", "0154157"), { customerPo: "1427661", reference: "" });
});

test("Michlei Zahav 'מספרכם' (0000023472) → reference, in both text directions; 'מספרכם אצלנו' is the supplier number and is not taken", () => {
  assert.deepEqual(pullRefs("הזמנת יצור מספק No 73/051335\nמספרכם: 0000023472\nת.אספקה 02/12/26", "73/051335"), { customerPo: "", reference: "0000023472" });
  // שכבת טקסט הפוכה (הערך לפני התווית)
  assert.deepEqual(pullRefs("73/051335 No מספק יצור הזמנת\n0000023472 :מספרכם", "73/051335"), { customerPo: "", reference: "0000023472" });
  assert.deepEqual(pullRefs("מספרכם אצלנו: 30012", "73/051335"), { customerPo: "", reference: "" });
  assert.deepEqual(pullRefs("מספרכם:\n02/12/26", "73/051335"), { customerPo: "", reference: "" }, "a date on the next line is not a reference");
});

test("Custj 'משויך להזמנה' (2106496) and the Gestelit internal order (28445) → reference; the text reader carries them on the pulled order", () => {
  assert.deepEqual(pullRefs("רכישה 1855\nמשויך להזמנה: 2106496", "1855"), { customerPo: "", reference: "2106496" });
  assert.deepEqual(pullRefs("1855 רכישה\n2106496 :להזמנה משויך", "1855"), { customerPo: "", reference: "2106496" });
  assert.deepEqual(pullRefs("הזמנת רכש מספר 26741\nהזמנה פנימית: 28445", "26741"), { customerPo: "", reference: "28445" });
  assert.deepEqual(pullRefs("26741 מספר רכש הזמנת\n28445 :פנימית הזמנה 'מס", "26741"), { customerPo: "", reference: "28445" });
  const custj = pullPurchaseOrder('לקוח י שותפות מוגבלת\nעוסק מורשה: 519000145\nהזמנת רכש מספר PO261855\nמשויך להזמנה: 2106496\nלכבוד\nאות הזהב');
  assert.equal(custj.reference, "2106496");
  assert.equal(custj.customerPo, undefined, "nothing printed, nothing added");
});

test("the order's own number is never copied in: not from a label, not from the AI, not on a line; one number is not written in both fields", () => {
  assert.deepEqual(pullRefs("הזמנת רכש מספר 660391\nמספרכם: 660391", "660391"), { customerPo: "", reference: "" });
  const plain = pullPurchaseOrder('לקוח ב בע"מ\nעוסק מורשה: 519000095\nהזמנת טובין מספר 5371\nלכבוד\nאות הזהב');
  assert.equal(plain.orderNo, "5371");
  assert.equal(plain.customerPo, undefined);
  assert.equal(plain.reference, undefined);
  // ה־AI החזיר את מספר ההזמנה גם כ־customerPo וגם כאסמכתה
  const ai = applyScan(JSON.stringify({ customer: 'לקוח ב בע"מ', orderNo: "5371", customerPo: "5371", reference: "5371", lines: [{ itemCode: "BOX1640", productName: "קופסה", qty: "860", unitPrice: "1" }], text: "" }))!;
  const settled = settleRefs(ai);
  assert.equal(settled.customerPo, "");
  assert.equal(settled.reference, "");
  assert.deepEqual(settleRefs({ orderNo: "PO-0660391", customerPo: "660391", reference: "PO 660391 · 301206", lines: [line({ customerPo: "0660391" }), line({ customerPo: "P38340" })] }), {
    orderNo: "PO-0660391",
    customerPo: "P38340",
    reference: "301206",
    lines: [line(), line({ customerPo: "P38340" })],
  });
  assert.deepEqual(settleRefs({ orderNo: "1", customerPo: "1427661", reference: "1427661 · 28445", lines: [] }), { orderNo: "1", customerPo: "1427661", reference: "28445", lines: [] });
  // הזמנה בלי אף אחד מהם נשארת בלי המפתחות
  const bare = { orderNo: "5371", lines: [line()] };
  assert.deepEqual(settleRefs(bare), bare);
});

test("the AI path: customerPo and reference from the answer, 'מספרכם' also from the text it returns", () => {
  const read = applyScan(JSON.stringify({ customer: "לקוח ד", orderNo: "73/051335", customerPo: "", reference: "", lines: [{ itemCode: "52324", productName: "מגש", qty: "40", unitPrice: "2.45" }], text: "הזמנת יצור מספק No 73/051335\nמספרכם: 0000023472" }))!;
  assert.equal(read.reference, "0000023472");
  const custr = applyScan(JSON.stringify({ customer: "custr", orderNo: "0154157", customerPo: "1427661", reference: "PCX# 254866-524191", lines: [{ itemCode: "X", productName: "tag", qty: "5", unitPrice: "1" }], text: "" }))!;
  assert.equal(custr.customerPo, "1427661");
  assert.equal(custr.reference, "PCX# 254866-524191");
});

test("lines and head: values go on the lines in order, a different row count attaches nothing; the head lists each value once", () => {
  const lines = [line({ itemCode: "A" }), line({ itemCode: "B" }), line({ itemCode: "C" })];
  assert.deepEqual(withLineRefs(lines, ["P38340", "", "281026"]).map((l) => l.customerPo), ["P38340", undefined, "281026"]);
  assert.equal(withLineRefs(lines, ["P38340"]), lines, "two rows found for three lines: not attached");
  assert.equal(withLineRefs(lines, null), lines);
  assert.equal(headCustomerPo(withLineRefs(lines, ["P38340", "p38340", "281026"])), "P38340 · 281026");
  assert.equal(headCustomerPo(lines), "");
  // פתיחת ההזמנה: הערך של השורה, כל עוד הוא עדיין כתוב בראש ההזמנה; תוקן או נמחק שם — מה שבראש
  assert.equal(lineCustomerPo("P38340", "P38340 · 281026"), "P38340");
  assert.equal(lineCustomerPo("P38340", "P38341"), "P38341");
  assert.equal(lineCustomerPo("P38340", ""), "");
  assert.equal(lineCustomerPo("", "1427661"), "1427661");
});

test("opening the order: spec.customerPo of every job is its own line's value, spec.reference is the document's, and an order with neither keeps both empty (not its order number)", async () => {
  const plantId = await plant();
  must(await api.createPurchaseOrder({
    customer: "לקוח א", orderNo: "660391", dueDate: "2026-12-20", orderSource: "הזמנת רכש", sourceRef: "",
    spec: { customerPo: "P38340 · 281026", reference: "301206" },
    lines: [
      { itemCode: "109547-2609#12", description: "מארז א", qty: 1000, unitPrice: "0.77", due: "", details: "", customerPo: "P38340" },
      { itemCode: "109548-2609#01", description: "מארז ב", qty: 500, unitPrice: "1.246", due: "", details: "", customerPo: "281026" },
    ],
    registerCustomer: false,
  } as never));
  const rows = (await raw(`select item_code, spec from orders where plant_id = $1 and order_no = '660391' order by item_code`, [plantId])) as { item_code: string; spec: string }[];
  assert.deepEqual(rows.map((r) => [r.item_code, JSON.parse(r.spec).customerPo, JSON.parse(r.spec).reference, JSON.parse(r.spec).poRef]), [
    ["109547-2609#12", "P38340", "301206", "660391"],
    ["109548-2609#01", "281026", "301206", "660391"],
  ]);
  must(await api.createPurchaseOrder({
    customer: "לקוח ב", orderNo: "5371", dueDate: "2026-12-20", orderSource: "הזמנת רכש", sourceRef: "", spec: {},
    lines: [{ itemCode: "BOX1640", description: "קופסה", qty: 860, unitPrice: "1", due: "", details: "" }],
    registerCustomer: false,
  } as never));
  const custb = JSON.parse(((await raw(`select spec from orders where plant_id = $1 and order_no = '5371'`, [plantId])) as { spec: string }[])[0]!.spec);
  assert.equal(custb.customerPo, "");
  assert.equal(custb.reference, "");
  assert.equal(custb.poRef, "5371", "the order's own number has its own field");
});
