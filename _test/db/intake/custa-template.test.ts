// תבנית לקוח א (P2): הזמנת רכש 66xxxx של לקוח א (ח.פ. 519000061, נייר המכתבים של Frenkel-CD) נקראת כולה מהקובץ, בלי AI —
// ראש ושורות; מספר הפריט שדבוק למספר השורה מופרד; שתי שורות מחיר של אותו מוצר (הדפסה + גימור) מתאחדות לשורה אחת (בעלים, D2)
// והשורות המקוריות נשארות עליה. ובדיקה של custr מול התוכנית, על הקובץ האמיתי.
// קבצים אמיתיים (בגיט): _test/fixtures/po-660080.pdf ו־PO_153545.pdf. שאר ההזמנות שבתוכנית (660328, 660382, 660391, 660454,
// 660468) לא נמצאות כאן: המקרים שלהן בנויים מהטקסט האמיתי של 660080 עם הערכים שבתוכנית.
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { quickPull, readOrderFileCore } from "@/lib/mes/order-read.server";
import { pullPurchaseOrder, type PulledLine, type PulledOrder } from "@/lib/mes/po-read";
import { normalizeByTemplate, readByTemplate, templateFor } from "@/lib/mes/po-templates/index";
import { custaRefsByPlace, custaTemplate, mergeOperationLines } from "@/lib/mes/po-templates/custa";
import { custaRowHeads } from "@/lib/mes/rules/po-custa";
import { withDocumentDates } from "@/lib/mes/rules/intake-dates";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
async function plant(name: string) {
  const uid = `inf-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  return must(await api.bootstrap({ plantName: name })).plantId;
}
const noAi = (async () => {
  throw new Error("the AI must not be asked");
}) as unknown as typeof fetch;

const CUSTA = "_test/fixtures/po-660080.pdf";
const CUSTR = "_test/fixtures/PO_153545.pdf";
const realText = async () => (await quickPull(fs.readFileSync(CUSTA), "application/pdf", "po-660080.pdf")).body;
const doc = (text: string) => ({ text, taxIds: ["519000061"], fileName: "po.pdf" });
const order = (over: Partial<PulledOrder>): PulledOrder => ({ ...pullPurchaseOrder(""), ...over });
const line = (itemCode: string, qty: string, unitPrice: string, over: Partial<PulledLine> = {}): PulledLine => ({ itemCode, barcode: "", description: "מארז", qty, unitPrice, due: "", details: "", ...over });

test("Custa 660080, the real file through the real reader: read by the template with no AI — head, customer by the company ID, and the print + finish lines as one line that keeps the document's two", async () => {
  const p = await plant("מפעל תבנית לקוח א");
  await raw(`insert into customers (id, plant_id, name, tax_id) values ($1, $2, 'לקוח א בע"מ', '519000061')`, [crypto.randomUUID(), p]);
  const read = (await readOrderFileCore(p, fs.readFileSync(CUSTA), "application/pdf", "PO_NUMBER _ 660080.PDF", { fetcher: noAi })).pulled;

  assert.equal(read.orderNo, "660080");
  assert.equal(read.customer, 'לקוח א בע"מ', "the customer card, not the Frenkel-CD letterhead");
  assert.equal(read.taxId, "519000061");
  assert.equal(read.openedOn, "2026-10-08");
  assert.equal(read.supplierNo, "301206");
  assert.equal(read.dueDate, "", "no delivery date in the head: each line has its own");
  assert.match(read.shipToAddress, /גרניט 4/);
  assert.match(read.notes, /יש לספק סחורה בין השעות 07:00 ל 15:00/);
  assert.match(read.notes, /חובה לציין מספר הזמנתנו על גבי תעודת המשלוח וחשבונית/);
  assert.doesNotMatch(`${read.customer} ${read.notes}`, /תנאי|הובלה|Frenkel/, "nothing from the terms text or the letterhead");

  // שורה אחת: אותו מוצר, 2,757 גיליונות, ציפוי ב־0.77 ולכה ב־1.096
  assert.equal(read.lines.length, 1);
  const one = read.lines[0]!;
  assert.deepEqual(
    { code: one.itemCode, qty: one.qty, price: one.unitPrice, total: one.lineTotal, due: one.due, name: one.description, details: one.details, unit: one.unit, theirs: one.customerItemCode, po: one.customerPo },
    { code: "67066002", qty: "2757", price: "1.865999", total: "5144.56", due: "2026-10-11", name: "קשמיר מארז לה דיוה", details: "ציפוי פוליפרופילן מט + לכה UV מוגבה", unit: "sheets", theirs: "109527-2609#02", po: "PO2639005900" },
  );
  assert.ok(Math.abs(Number(one.qty) * Number(one.unitPrice) - 5144.56) < 0.01, "the customer's total holds to the agora");
  // השורות של המסמך נשארות על השורה המאוחדת, כמו שהן
  assert.deepEqual(
    one.mergedLines?.map((l) => [l.itemCode, l.qty, l.unitPrice, l.due, l.details, l.customerItemCode, l.customerPo]),
    [
      ["67066002", "2757", "0.77", "2026-10-11", "ציפוי פוליפרופילן מט", "109527-2609#02", "PO2639005900"],
      ["67066002", "2757", "1.096", "2026-10-07", "לכה UV מוגבה", "109527-2609#02", "PO2639005900"],
    ],
  );
  assert.match(one.mergedFrom ?? "", /0\.77 = 2,122\.89/);
  assert.match(one.mergedFrom ?? "", /1\.096 = 3,021\.67/);
  assert.match(one.spec?.finishNote ?? "", /S080802-646X990-2/, "their die number stays a note, never a DOT");
  assert.equal(read.customerPo, "PO2639005900");

  assert.deepEqual([read.readBy?.source, read.readBy?.template, read.readBy?.confidence], ["template", "custa", 1]);
  assert.deepEqual([read.totalsCheck?.ok, read.totalsCheck?.docTotal], [true, 5144.56]);
});

test("the template itself, on the real text: its own document only, the lines as printed (before the merge) with the line number split from Custa's item number", async () => {
  const text = await realText();
  assert.equal(templateFor(doc(text))?.id, "custa");
  assert.equal(templateFor(doc("חשבונית מס 1234 custa 519000061")), null, "their company ID on another kind of document");
  assert.equal(templateFor({ text, taxIds: ["513000005"], fileName: "x.pdf" }), null, "another customer's company ID");

  assert.deepEqual(custaRowHeads(text), [
    { lineNo: 1, item: "109527-2609#02", unit: "גל" },
    { lineNo: 2, item: "109527-2609#02", unit: "גל" },
  ]);
  const parsed = custaTemplate.parse!(doc(text))!;
  assert.deepEqual(parsed.lines.map((l) => [l.itemCode, l.customerItemCode, l.qty, l.unitPrice, l.due, l.unit]), [
    ["67066002", "109527-2609#02", "2757", "0.77", "2026-10-11", "sheets"],
    ["67066002", "109527-2609#02", "2757", "1.096", "2026-10-07", "sheets"],
  ]);
  assert.deepEqual(parsed.docTotals, { subtotal: 5144.56 });
  // פריסה שהתבנית לא מכירה (שורה שלא מסתכמת): null, והקריאה הרגילה ממשיכה
  assert.equal(custaTemplate.parse!(doc(text.replace("2,122.89", "9,122.89"))), null);
  assert.equal(readByTemplate(doc(text.replace("5,144.56", "9,144.56"))), null, "lines that do not add up to the order value are not accepted");
});

test("built from the plan on the real layout: 660391 with lines due 04/11 and 09/11/26 and a two-digit line number — each line keeps its own date and code, different items are not merged, the dates that passed are flagged", async () => {
  const text = (await realText())
    .replaceAll("660080", "660391")
    .replace(/^1109527-2609#0211\/10\/262 757\.00גל2,122\.89 0\.7700 \/ גל דיוה לה מארז קשמיר0 67066002PO2639005900$/m, "9109547-2609#1204/11/265 000.00גל3,850.00 0.7700 / גל א בדיקה מארז0 67066010P38340")
    .replace(/^2109527-2609#0207\/10\/262 757\.00גל3,021\.67 1\.0960 \/ גל דיוה לה מארז קשמיר0 67066002PO2639005900$/m, "12109548-2609#0309/11/2612 000.00גל6,000.00 0.5000 / גל ב בדיקה מארז0 67066011PO26PV001789")
    .replace("5,144.56", "9,850.00");
  assert.deepEqual(custaRowHeads(text), [
    { lineNo: 9, item: "109547-2609#12", unit: "גל" },
    { lineNo: 12, item: "109548-2609#03", unit: "גל" },
  ]);
  const read = readByTemplate(doc(text))!;
  assert.equal(read.orderNo, "660391");
  assert.deepEqual(read.lines.map((l) => [l.itemCode, l.customerItemCode, l.qty, l.unitPrice, l.due, l.customerPo, Boolean(l.mergedLines)]), [
    ["67066010", "109547-2609#12", "5000", "0.77", "2026-11-04", "P38340", false],
    ["67066011", "109548-2609#03", "12000", "0.5", "2026-11-09", "PO26PV001789", false],
  ]);
  assert.equal(read.dueDate, "");
  // נפתחה ב־10.11: שני התאריכים כבר עברו — הערה למנהל, והתאריך שבמסמך נשאר על השורה (ההחלפה בפתיחה + 20 ימי עבודה היא במסך)
  const dated = withDocumentDates(read, new Date("2026-11-10T08:00:00Z"));
  assert.match((dated.layoutNotes ?? []).join(" "), /תאריך במסמך עבר/);
  assert.deepEqual(dated.lines.map((l) => l.due), ["2026-11-04", "2026-11-09"]);
});

test("print + finish for one product become one line only when there is no doubt (owner D2): same item and quantity at different prices; deliveries, other items and a partly priced product stay as printed; nothing is merged twice", () => {
  // 0.77 + 1.246 (המקרה שבהחלטת הבעלים): סך השורות של הלקוח (כל אחת מעוגלת לאגורה) חלקי הכמות, עד 6 ספרות
  const two = mergeOperationLines(order({ lines: [line("109547", "2757", "0.77", { details: "הדפסה", due: "2026-12-01" }), line("109547", "2757", "1.246", { details: "גימור", due: "2026-12-05" })] }));
  assert.deepEqual(two.lines.map((l) => [l.itemCode, l.qty, l.unitPrice, l.lineTotal, l.due, l.details]), [["109547", "2757", "2.015999", "5558.11", "2026-12-05", "הדפסה + גימור"]]);
  assert.equal(two.lines[0]!.mergedLines?.length, 2);
  assert.equal(mergeOperationLines(two), two, "already merged");

  // אותו פריט באותו מחיר בשני תאריכים: אספקות
  const deliveries = order({ lines: [line("A", "1000", "0.5", { due: "2026-12-01" }), line("A", "1000", "0.5", { due: "2027-01-01" })] });
  assert.equal(mergeOperationLines(deliveries), deliveries);
  // כמות אחרת, פריט אחר
  const others = order({ lines: [line("A", "1000", "0.5"), line("A", "2000", "0.7"), line("B", "1000", "0.9")] });
  assert.equal(mergeOperationLines(others), others);
  // אחת משלוש השורות של המוצר בלי מחיר: הסך היה יוצא חסר
  const partly = order({ lines: [line("A", "1000", "0.5"), line("A", "1000", "0.7"), line("A", "1000", "")] });
  assert.equal(mergeOperationLines(partly), partly);
  // שני מוצרים, לכל אחד הדפסה + גימור: שתי שורות, במקום של הראשונה מכל זוג
  const pairs = mergeOperationLines(order({ lines: [line("A", "1000", "0.5"), line("B", "500", "1"), line("A", "1000", "0.25"), line("B", "500", "2")] }));
  assert.deepEqual(pairs.lines.map((l) => [l.itemCode, l.unitPrice]), [["A", "0.75"], ["B", "3"]]);
});

test("the same rule on an Custa order the AI read (a scan): chosen by the company ID; another customer's order is untouched", () => {
  const scanned = order({ customer: "לקוח א", taxId: "519000061", orderNo: "660454", lines: [line("67066002", "2757", "0.77"), line("67066002", "2757", "1.096")] });
  const done = normalizeByTemplate(scanned);
  assert.equal(done.lines.length, 1);
  assert.equal(done.lines[0]!.unitPrice, "1.865999");
  assert.equal(done.readBy?.template, "custa");
  const other = order({ customer: "אחר", taxId: "513000005", orderNo: "1", lines: [line("X", "10", "1"), line("X", "10", "2")] });
  assert.equal(normalizeByTemplate(other), other);
});

test("'הז. של לקוח' by its place on the page: a value that is all digits is glued in the text to the end of the item code — the place gives it back, and the code is the code again (281026 in the plan)", () => {
  const glued = order({ lines: [line("67066011281026", "5000", "0.5"), line("67066012", "100", "1")] });
  const fixed = custaRefsByPlace(glued, ["281026", "P38340"]);
  assert.deepEqual(fixed.lines.map((l) => [l.itemCode, l.customerPo]), [["67066011", "281026"], ["67066012", "P38340"]]);
  // שורה מאוחדת: ערך לכל שורה של המסמך, והערך המשותף על השורה
  const merged = mergeOperationLines(order({ lines: [line("67066002281026", "2757", "0.77"), line("67066002281026", "2757", "1.096")] }));
  const back = custaRefsByPlace(merged, ["281026", "281026"]);
  assert.deepEqual([back.lines[0]!.itemCode, back.lines[0]!.customerPo, back.lines[0]!.mergedLines?.map((l) => l.itemCode)], ["67066002", "281026", ["67066002", "67066002"]]);
  // מספר ערכים שלא מתאים למספר השורות במסמך: לא משייכים
  assert.equal(custaRefsByPlace(glued, ["281026"]), glued);
  assert.equal(custaRefsByPlace(glued, null), glued);
});

test("custr against the plan, on the real PO 153545: read by its place on the page (no AI), USD kept, CUSTOMER PO# is the customer PO, the unit price keeps its 4 decimals", async () => {
  const p = await plant("מפעל בדיקת custr");
  const read = (await readOrderFileCore(p, fs.readFileSync(CUSTR), "application/pdf", "PO_153545.pdf", { fetcher: noAi })).pulled;
  assert.equal(read.readBy?.source, "layout");
  assert.equal(read.readBy?.template, "");
  assert.equal(read.foreign, true);
  assert.equal(read.currency, "USD");
  assert.equal(read.orderNo, "0153545");
  assert.equal(read.customerPo, "1420781");
  assert.equal(read.lines.length, 1);
  assert.deepEqual([read.lines[0]!.qty, read.lines[0]!.unitPrice, read.lines[0]!.due], ["200000", "0.1265", "2026-08-25"]);
  assert.equal(read.totalsCheck?.ok, true);
  assert.equal(Number(read.lines[0]!.qty) * Number(read.lines[0]!.unitPrice), read.docTotals?.total);
});
