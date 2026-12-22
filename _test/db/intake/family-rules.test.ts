// כללי הלקוחות על הזמנה שכבר נקראה (P2, po-templates): לקוח ב, MES Medical, לקוח ה, לקוח יג. נבחרים לפי הח.פ. של הלקוח, גם כשקרא ה־AI.
// השורות כאן בנויות מהעובדות שבתוכנית (מספרי הזמנות, מק״טים, כמויות) — קובצי ה־PDF האמיתיים לא היו בפיתוח, וצורת השורות היא שחזור.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { baseOrderNo, compareLines, docLines, type CmpLine } from "@/lib/mes/mail/order-update";
import { finishPulled } from "@/lib/mes/order-read.server";
import { pullPurchaseOrder, type PulledLine, type PulledOrder } from "@/lib/mes/po-read";
import { CUSTE_EAN_NOTE, normalizeCuste } from "@/lib/mes/po-templates/custe";
import { CUSTB_NOTES, normalizeCustb } from "@/lib/mes/po-templates/custb";
import { brodyRepeatNote, normalizeBrody, repeatOf } from "@/lib/mes/po-templates/brody";
import { linesSum } from "@/lib/mes/po-templates/family-lines";
import { normalizeByTemplate, templateFor } from "@/lib/mes/po-templates/index";
import { MES_STAGE_NOTE, normalizeMes } from "@/lib/mes/po-templates/mes";
import { lineSpec } from "@/lib/mes/rules/po-spec";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const order = (over: Partial<PulledOrder>): PulledOrder => ({ ...pullPurchaseOrder(""), ...over });
const line = (itemCode: string, description: string, qty: string, unitPrice: string, over: Partial<PulledLine> = {}): PulledLine => ({ itemCode, barcode: "", description, qty, unitPrice, due: "", details: "", ...over });
const CUSTB = { customer: "לקוח ב בע\"מ", taxId: "519000095" };
const MES = { customer: "MES Medical", taxId: "519000103" };
const CUSTE = { customer: "לקוח ה", taxId: "519000087" };
const BRODY = { customer: "לקוח יג", taxId: "519000079" };

/* ───────────── לקוח ב ───────────── */

test("Custb 5375: the component lines of one product (die-cut, assembly, material) become ONE job — finished units, price = the lines' total ÷ units, item code = the die and never 9999, the customer's lines kept as in a manual merge", () => {
  const read = order({
    ...CUSTB,
    orderNo: "5375",
    lines: [
      line("9999", "מארז מתנה חיתוך בשטאנץ MY180127", "2000", "0.9"),
      line("9999", "מארז מתנה הרכבה והדבקה", "2000", "0.35"),
      line("9999", "מארז מתנה חומר גלם בילרוד 290", "2000", "0.25", { details: "860 בקרטון" }),
    ],
  });
  const done = normalizeCustb(read);
  assert.equal(done.lines.length, 1);
  const job = done.lines[0]!;
  assert.deepEqual([job.itemCode, job.qty, job.unitPrice, job.lineTotal], ["MY180127", "2000", "1.5", "3000"]);
  assert.equal(job.description, "מארז מתנה", "the words every line starts with");
  assert.deepEqual(job.details.split("\n"), ["חיתוך בשטאנץ MY180127", "הרכבה והדבקה", "חומר גלם בילרוד 290", "860 בקרטון"]);
  assert.equal(linesSum(done.lines), linesSum(read.lines), "the lines' sum is what it was: 3,000");
  assert.equal(job.mergedFrom?.split("\n").length, 3, "the three original lines stay on the job");
  assert.match(job.mergedFrom!, /הרכבה והדבקה · 2,000 × 0\.35 = 700/);
  // המפרט נקרא מהפרטים כמו מכל שורה (rules/po-spec), לא כאן
  const spec = lineSpec(`${job.description}\n${job.details}`);
  assert.ok(Object.values(spec).some((v) => /290/.test(String(v))), JSON.stringify(spec));
  // פעולה חוזרת לא משנה שוב
  assert.deepEqual(normalizeCustb(done), done);
  assert.equal(done.layoutNotes?.length ?? 0, 0);
});

test("Custb 5371: one line with the general code 9999 takes the catalog code written on the line (BOX####), which wins over the die; with no code on the line it becomes '—' with a note, never 9999", () => {
  const one = normalizeCustb(order({ ...CUSTB, orderNo: "5371", lines: [line("9999", "קופסת BOX1640 שטאנץ MY180127", "5000", "1.2")] }));
  assert.deepEqual([one.lines[0]!.itemCode, one.lines[0]!.qty, one.lines[0]!.unitPrice, one.lines[0]!.due], ["BOX1640", "5000", "1.2", ""]);
  assert.match(one.lines[0]!.description, /MY180127/, "the die stays in the text; no die record is opened here");
  const none = normalizeCustb(order({ ...CUSTB, orderNo: "5371", lines: [line("9999", "קופסה לפי דוגמה", "5000", "1.2")] }));
  assert.equal(none.lines[0]!.itemCode, "—");
  assert.deepEqual(none.layoutNotes, [CUSTB_NOTES.code]);
  assert.deepEqual(normalizeCustb(none), none);
  // מק״ט אמיתי שנקרא נשאר כמו שהוא
  const own = order({ ...CUSTB, orderNo: "5371", lines: [line("GL-00012", "קופסה", "5000", "1.2")] });
  assert.equal(normalizeCustb(own), own);
});

test("Custb 5346: two products in one order — nobody can say which component line belongs to which, so nothing is merged and a note says so; an order of several items, each with its own code, is left alone", () => {
  const two = order({
    ...CUSTB,
    orderNo: "5346",
    lines: [line("9999", "חיתוך BOX1640", "2000", "0.9"), line("9999", "חיתוך BOX1436", "3000", "0.8"), line("9999", "הרכבה", "5000", "0.3")],
  });
  const done = normalizeCustb(two);
  assert.deepEqual(done.lines.map((l) => [l.itemCode, l.qty]), [["BOX1640", "2000"], ["BOX1436", "3000"], ["—", "5000"]]);
  assert.deepEqual(done.layoutNotes, [CUSTB_NOTES.products, CUSTB_NOTES.code]);
  assert.equal(linesSum(done.lines), linesSum(two.lines));
  assert.deepEqual(normalizeCustb(done), done);
  const items = order({ ...CUSTB, orderNo: "5346", lines: [line("BOX1640", "קופסה א", "2000", "0.9"), line("BOX1436", "קופסה ב", "3000", "0.8")] });
  assert.equal(normalizeCustb(items), items);
});

test("Custb 5366: different quantities on the component lines — merged only when the unit of every line is written (the units lines agree); otherwise the lines stay and a note asks for a manual merge", () => {
  const lines = [line("9999", "מגש חיתוך MY171593", "2000", "0.9"), line("9999", "מגש חומר גלם בילרוד 290", "1050", "1.1")];
  const unclear = normalizeCustb(order({ ...CUSTB, orderNo: "5366", lines }));
  assert.equal(unclear.lines.length, 2);
  assert.deepEqual(unclear.layoutNotes, [CUSTB_NOTES.qty, CUSTB_NOTES.code]);
  const withUnits = normalizeCustb(order({ ...CUSTB, orderNo: "5366", lines: [{ ...lines[0]!, unit: "units" }, { ...lines[1]!, unit: "sheets" }] }));
  assert.equal(withUnits.lines.length, 1);
  // 2,000 × 0.9 + 1,050 × 1.1 = 2,955 → 2,955 ÷ 2,000 יחידות
  assert.deepEqual([withUnits.lines[0]!.itemCode, withUnits.lines[0]!.qty, withUnits.lines[0]!.unitPrice, withUnits.lines[0]!.lineTotal], ["MY171593", "2000", "1.4775", "2955"]);
});

test("Custb 5386: the same item on two delivery dates is two deliveries, not components — the lines stay", () => {
  const read = order({
    ...CUSTB,
    orderNo: "5386",
    lines: [line("BOX1640", "קופסת משלוח", "3000", "1.2", { due: "2026-12-01" }), line("BOX1640", "קופסת משלוח", "3000", "1.2", { due: "2027-01-05" })],
  });
  assert.equal(normalizeCustb(read), read);
  // ואותו פריט פעמיים באותו תאריך (שורה כפולה): גם לא רכיבים
  const twice = order({ ...CUSTB, orderNo: "5386", lines: [line("BOX1640", "קופסת משלוח", "3000", "1.2"), line("BOX1640", "קופסת משלוח", "3000", "1.2")] });
  assert.equal(normalizeCustb(twice), twice);
  // שני פריטים עם מק״ט משלהם שמזכירים את אותה קופסה (מכסה ותחתית): שני פריטים, לא רכיבים
  const parts = order({ ...CUSTB, orderNo: "5386", lines: [line("GL-00012", "מכסה לקופסה BOX1640", "3000", "0.7"), line("GL-00013", "תחתית לקופסה BOX1640", "3000", "0.9")] });
  assert.equal(normalizeCustb(parts), parts);
  // קוד קטלוג אחד עם שני מבלטים: לא ברור שזה מוצר אחד — לא מאוחד
  const dies = normalizeCustb(order({ ...CUSTB, orderNo: "5386", lines: [line("9999", "BOX1640 חיתוך MY180127", "3000", "0.7"), line("9999", "BOX1640 חיתוך MY171593", "3000", "0.9")] }));
  assert.deepEqual(dies.lines.map((l) => [l.itemCode, l.qty, l.unitPrice]), [["BOX1640", "3000", "0.7"], ["BOX1640", "3000", "0.9"]]);
});

test("Custb 5388: a price on only some of the lines is merged only when the lines' sum is the sum printed on the document; a sum that contradicts the document is never merged", () => {
  const lines = [line("9999", "מעמד חיתוך MY180127", "1000", "2.4"), line("9999", "מעמד הרכבה", "1000", "")];
  const noTotal = normalizeCustb(order({ ...CUSTB, orderNo: "5388", lines }));
  assert.equal(noTotal.lines.length, 2);
  assert.deepEqual(noTotal.layoutNotes, [CUSTB_NOTES.price, CUSTB_NOTES.code]);
  const printed = normalizeCustb(order({ ...CUSTB, orderNo: "5388", lines, docTotals: { subtotal: 2400 } }));
  assert.deepEqual(printed.lines.map((l) => [l.itemCode, l.qty, l.unitPrice]), [["MY180127", "1000", "2.4"]]);
  const wrong = normalizeCustb(order({ ...CUSTB, orderNo: "5388", lines: [lines[0]!, line("9999", "מעמד הרכבה", "1000", "0.6")], docTotals: { subtotal: 4100 } }));
  assert.equal(wrong.lines.length, 2);
  assert.ok(wrong.layoutNotes?.includes(CUSTB_NOTES.total));
  // בלי מחירים בכלל: מאוחד בלי מחיר, כמו הזמנה בלי מחירים
  const free = normalizeCustb(order({ ...CUSTB, orderNo: "5388", lines: [line("9999", "מעמד חיתוך MY180127", "1000", ""), line("9999", "מעמד הרכבה", "1000", "")] }));
  assert.deepEqual(free.lines.map((l) => [l.itemCode, l.qty, l.unitPrice, l.lineTotal]), [["MY180127", "1000", "", undefined]]);
});

test("Custb re-sent: the same order arriving again is merged the same way and compares as the same line — not as a changed quantity (order-update)", () => {
  const read = () => order({ ...CUSTB, orderNo: "5375", lines: [line("9999", "מארז חיתוך MY180127", "2000", "0.9"), line("9999", "מארז הרכבה", "2000", "0.35")] });
  const first = normalizeCustb(read()).lines[0]!;
  const base: CmpLine[] = [{ jobNo: "245901", itemCode: first.itemCode, description: first.description, qty: 2000, dues: [], unitPrice: first.unitPrice, barcode: "", openedOn: "2026-11-10", waiting: false, mergedFrom: first.mergedFrom ?? "" }];
  assert.deepEqual(compareLines(base, docLines(normalizeCustb(read()).lines)), []);
  // כמות אחרת בשליחה החוזרת: שינוי כמות אחד
  const more = order({ ...CUSTB, orderNo: "5375", lines: [line("9999", "מארז חיתוך MY180127", "3000", "0.9"), line("9999", "מארז הרכבה", "3000", "0.35")] });
  const diffs = compareLines(base, docLines(normalizeCustb(more).lines));
  assert.deepEqual(diffs.map((d) => [d.field, d.old, d.new]), [["qty", "2,000", "3,000"]]);
});

/* ───────────── MES Medical ───────────── */

test("MES 26-616165: every line keeps its own delivery date (1.1.27 / 1.7.27 / 1.3.27); the 'order date' the reader took from the first line is dropped, so a line with no date does not get another line's date", () => {
  const read = order({
    ...MES,
    orderNo: "26-616165",
    dueDate: "2027-01-01",
    lines: [
      line("BX-100", "Box A", "500", "4.2", { due: "2027-01-01" }),
      line("BX-200", "Box B", "500", "4.6", { due: "2027-07-01" }),
      line("BX-300", "Box C", "300", "5.1", { due: "2027-03-01" }),
      line("BX-400", "Box D", "300", "5.1"),
    ],
  });
  const done = normalizeMes(read);
  assert.deepEqual(done.lines.map((l) => l.due), ["2027-01-01", "2027-07-01", "2027-03-01", ""]);
  assert.equal(done.dueDate, "");
  assert.deepEqual(done.lines.map((l) => [l.itemCode, l.qty, l.unitPrice]), read.lines.map((l) => [l.itemCode, l.qty, l.unitPrice]), "no line is added, removed or repriced");
  assert.deepEqual(normalizeMes(done), done);
});

test("MES 26-616164: one date for all lines stays the order's date; a Stage line that was read stays a line with no price and no note is added; with no Stage line a note reminds whoever opens the order", () => {
  const same = order({
    ...MES,
    orderNo: "26-616164",
    dueDate: "2027-02-01",
    lines: [line("BX-100", "Box A", "500", "4.2", { due: "2027-02-01" }), line("ST-100", "Stage A", "500", "", { due: "2027-02-01" })],
  });
  assert.equal(normalizeMes(same), same);
  const boxes = normalizeMes(order({ ...MES, orderNo: "26-616164", dueDate: "2027-02-01", lines: [line("BX-100", "Box A", "500", "4.2", { due: "2027-02-01" })] }));
  assert.equal(boxes.dueDate, "2027-02-01");
  assert.equal(boxes.lines.length, 1, "lines are not split on a guess");
  assert.deepEqual(boxes.layoutNotes, [MES_STAGE_NOTE]);
  // תאריך ראש אמיתי, שאינו של אף שורה, נשאר
  const header = normalizeMes(order({ ...MES, orderNo: "26-616164", dueDate: "2027-05-01", lines: [line("BX-1", "Box Stage", "1", "1", { due: "2027-01-01" }), line("BX-2", "Box Stage", "1", "1", { due: "2027-03-01" })] }));
  assert.equal(header.dueDate, "2027-05-01");
});

/* ───────────── לקוח ה ───────────── */

test("Custe PO26000094: duplicate lines of one item are summed (BXYESH006 7,000 + 7,000 → 14,000) only with the same price and the same delivery date; the same item on another date or at another price stays its own line", () => {
  const read = order({
    ...CUSTE,
    orderNo: "PO26000094",
    lines: [
      line("BXYESH006", "קרטון ישיבה", "7000", "0.85", { due: "2026-12-10", lineTotal: "5950" }),
      line("BXOTHER02", "קרטון אחר", "1000", "1.1", { due: "2026-12-10" }),
      line("BXYESH006", "קרטון ישיבה", "7000", "0.85", { due: "2026-12-10", lineTotal: "5950" }),
      line("BXYESH006", "קרטון ישיבה", "2000", "0.85", { due: "2027-01-15" }),
      line("bxyesh-006", "קרטון ישיבה", "500", "0.9", { due: "2026-12-10" }),
    ],
  });
  const done = normalizeCuste(read);
  assert.deepEqual(
    done.lines.map((l) => [l.itemCode, l.qty, l.unitPrice, l.due]),
    [
      ["BXYESH006", "14000", "0.85", "2026-12-10"],
      ["BXOTHER02", "1000", "1.1", "2026-12-10"],
      ["BXYESH006", "2000", "0.85", "2027-01-15"],
      ["bxyesh-006", "500", "0.9", "2026-12-10"],
    ],
  );
  assert.equal(done.lines[0]!.lineTotal, "11900");
  assert.equal(done.lines[0]!.mergedFrom, undefined, "a sum of deliveries is not a merged line");
  assert.equal(linesSum(done.lines), linesSum(read.lines), "the lines' sum is what it was");
  assert.deepEqual(normalizeCuste(done), done);
  // מול ההזמנה שנפתחה כ־14,000: שליחה חוזרת (שנקראת ומסוכמת שוב) היא אותה שורה
  const base: CmpLine[] = [{ jobNo: "245910", itemCode: "BXYESH006", description: "קרטון ישיבה", qty: 14000, dues: ["2026-12-10"], unitPrice: "0.85", barcode: "", openedOn: "2026-11-10", waiting: false, mergedFrom: "" }];
  assert.deepEqual(compareLines(base, docLines([done.lines[0]!])), []);
});

test("Custe 26/00033 line 6: the item code is Custe's SKU and never the EAN barcode — the barcode moves to its own field when the line names one real SKU; with none it stays, with a note", () => {
  const read = order({
    ...CUSTE,
    orderNo: "PO26000094",
    lines: [
      line("7290012345678", "קרטון ישיבה BXYESH006", "7000", "0.85"),
      line("7290012345685", "קרטון", "1000", "1", { customerItemCode: "BXKIDS011" }),
      line("7290012345692", "קרטון בלי מקט", "1000", "1"),
      line("7290012345708", "מארז BXAAA001 או BXBBB002", "1000", "1"),
    ],
  });
  const done = normalizeCuste(read);
  assert.deepEqual(
    done.lines.map((l) => [l.itemCode, l.barcode]),
    [
      ["BXYESH006", "7290012345678"],
      ["BXKIDS011", "7290012345685"],
      ["7290012345692", ""],
      ["7290012345708", ""],
    ],
  );
  assert.deepEqual(done.layoutNotes, [CUSTE_EAN_NOTE]);
  assert.deepEqual(normalizeCuste(done), done);
  // שתי שורות שהמק״ט שלהן תוקן מברקוד לאותו מק״ט — מסתכמות
  const twice = normalizeCuste(order({ ...CUSTE, orderNo: "PO26000094", lines: [line("7290012345678", "קרטון BXYESH006", "7000", "0.85"), line("7290012345678", "קרטון BXYESH006", "7000", "0.85")] }));
  assert.deepEqual(twice.lines.map((l) => [l.itemCode, l.qty, l.barcode]), [["BXYESH006", "14000", "7290012345678"]]);
});

/* ───────────── לקוח יג ───────────── */

test("Brody 1734 '- חוזר': a repeat order — a note with the previous order for whoever opens it; the number stays as the customer wrote it (the bare 1734 is the earlier order and would be refused on save)", () => {
  assert.equal(repeatOf("1734- חוזר"), "1734");
  assert.equal(repeatOf("1734-חוזר"), "1734");
  assert.equal(repeatOf("1734 (חוזרת)"), "1734");
  assert.equal(repeatOf("1734"), "");
  assert.equal(repeatOf("חוזר"), "", "a marker with no number is not an order number");
  const read = order({ ...BRODY, orderNo: "1734- חוזר", lines: [line("126190", "קופסה", "15000", "1.55")] });
  const done = normalizeBrody(read);
  assert.equal(done.orderNo, "1734- חוזר");
  assert.deepEqual(done.layoutNotes, [brodyRepeatNote("1734- חוזר", "1734")]);
  assert.equal(baseOrderNo(done.orderNo), baseOrderNo("1734"), "the comparison with the earlier order ignores the marker");
  assert.deepEqual(normalizeBrody(done), done);
  const plain = order({ ...BRODY, orderNo: "1738", lines: [line("126190", "קופסה", "15000", "1.55")] });
  assert.equal(normalizeBrody(plain), plain);
});

test("Brody 1738: the spec lines printed under the item belong to the item above them — they move into its details (where the spec reader finds them), and the lines' sum stays 1.55 × 15,000 = 23,250", () => {
  const read = order({
    ...BRODY,
    orderNo: "1738",
    lines: [
      line("126190", "קופסת מתנה", "15000", "1.55"),
      line("—", "דופלקס לבן 300 גר'", "", ""),
      line("", "פרוצס + למינציה מבריקה", "", ""),
      line("—", "מבלט 126190", "", ""),
      line("126191", "קופסת מתנה קטנה", "2000", "1.1"),
    ],
  });
  const done = normalizeBrody(read);
  assert.deepEqual(done.lines.map((l) => [l.itemCode, l.qty, l.unitPrice]), [["126190", "15000", "1.55"], ["126191", "2000", "1.1"]]);
  assert.deepEqual(done.lines[0]!.details.split("\n"), ["דופלקס לבן 300 גר'", "פרוצס + למינציה מבריקה", "מבלט 126190"]);
  assert.equal(done.lines[1]!.details, "");
  assert.equal(linesSum(done.lines), 23250 + 2200);
  assert.equal(linesSum(done.lines), linesSum(read.lines));
  const spec = lineSpec(`${done.lines[0]!.description}\n${done.lines[0]!.details}`);
  assert.ok(Object.values(spec).some((v) => /300/.test(String(v))), JSON.stringify(spec));
  assert.deepEqual(normalizeBrody(done), done);
  // שורה בלי כמות שיש לה מק״ט או מחיר אינה שורת מפרט, ושורת מפרט בראש ההזמנה (אין פריט מעליה) נשארת
  const kept = order({ ...BRODY, orderNo: "1738", lines: [line("—", "הערה כללית", "", ""), line("126190", "קופסה", "15000", "1.55"), line("126192", "פריט בלי כמות", "", ""), line("", "שירות", "", "50")] });
  assert.equal(normalizeBrody(kept), kept);
});

/* ───────────── הבחירה לפי הלקוח ───────────── */

test("each rule is picked by the customer's company ID and leaves every other customer untouched — also Brody's ID read with or without its leading zero", () => {
  const ids: [string, string][] = [["519000095", "custb"], ["519000103", "mes"], ["519000087", "custe"], ["519000079", "brody"], ["52761863", "brody"]];
  for (const [taxId, id] of ids) assert.equal(templateFor({ text: "", taxIds: [taxId], fileName: "" })?.id, id);
  // אותן שורות אצל לקוח אחר: בלי שינוי
  const lines = [line("9999", "מארז חיתוך MY180127", "2000", "0.9"), line("9999", "מארז הרכבה", "2000", "0.35"), line("7290012345678", "קרטון BXYESH006", "7000", "0.85"), line("—", "דופלקס 300", "", "")];
  const other = order({ customer: "לקוח אחר", taxId: "519000129", orderNo: "1734- חוזר", dueDate: "2027-01-01", lines });
  assert.equal(normalizeByTemplate(other), other);
  // וכל כלל על הלקוח שלו בלבד: השורות של לקוח ב אצל לקוח ה לא מאוחדות
  const atCuste = normalizeByTemplate(order({ ...CUSTE, orderNo: "5375", lines: lines.slice(0, 2) }));
  assert.equal(atCuste.lines.length, 2);
  assert.equal(atCuste.readBy?.template, "custe");
});

test("through the real finish of a read order: an Custe order the AI read is summed by Custe's rule (picked by the company ID on the document), and the order says which customer's rules were applied", async () => {
  const uid = `fr-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל כללי לקוחות" })).plantId;
  await raw(`insert into customers (id, plant_id, name, tax_id) values ($1, $2, 'לקוח ה בע"מ', '519000087')`, [crypto.randomUUID(), p]);
  const read = order({
    customer: "Custe",
    taxId: "519000087",
    orderNo: "PO26000094",
    lines: [line("BXYESH006", "קרטון ישיבה", "7000", "0.85", { due: "2027-12-10" }), line("BXYESH006", "קרטון ישיבה", "7000", "0.85", { due: "2027-12-10" })],
  });
  const done = await finishPulled(p, read, "ai");
  assert.equal(done.pulled.customer, 'לקוח ה בע"מ', "the customer card by the company ID");
  assert.deepEqual(done.pulled.lines.map((l) => [l.itemCode, l.qty]), [["BXYESH006", "14000"]]);
  assert.deepEqual([done.pulled.readBy?.source, done.pulled.readBy?.template], ["ai", "custe"]);
  assert.equal(done.pulled.readBy?.confidence, 1);
});
