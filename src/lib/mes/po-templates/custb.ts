/**
 * לקוח ב (ח.פ. 519000095) — "הזמנת טובין" (תוכנית הקליטה P2, 18.11.2026). כללים על הזמנה שכבר נקראה (normalize בלבד:
 * קובצי ה־PDF של לקוח ב לא היו בפיתוח, אז אין כאן קריאה מהטקסט).
 *
 * • מק״ט: המבלט (MY######) או קוד הקטלוג (BOX####) שכתובים בשורה. "9999" הוא מק״ט כללי של לקוח ב ולעולם לא נשאר כמק״ט.
 *   קוד קטלוג וגם מבלט באותו מוצר — קוד הקטלוג הוא המק״ט; המבלט נשאר בטקסט (rules/po-spec, rules/dies קוראים אותו משם).
 * • שורות רכיבים (חיתוך בשטאנץ, הרכבה, חומר גלם) של מוצר אחד — פקע אחת: הכמות היא היחידות המוגמרות, המחיר הוא סך השורות
 *   חלקי היחידות (rules/unit-price), והשורות המקוריות נשמרות על השורה (mergedFrom) כמו באיחוד שורות ידני.
 *
 * מתי מאחדים — רק כשאפשר לדעת מהשורות עצמן, אחרת הערה ושום שינוי:
 *   1. מוצר אחד בכל ההזמנה: קוד קטלוג אחד, או (בלי קוד קטלוג) מבלט אחד. שני מוצרים — לא יודעים איזו שורת רכיב שייכת למי.
 *   2. תאריך אספקה אחד לכל היותר (אותו פריט בשני תאריכים הוא שתי אספקות, לא רכיבים).
 *   3. השורות שונות זו מזו (אותו טקסט בכל השורות = אותו פריט כמה פעמים, לא רכיבים).
 *   4. הכמות ידועה: אותה כמות בכל השורות, או — כשכתובה יחידת מידה בכל שורה — אותה כמות בכל השורות שביחידות.
 *   5. הסך ידוע: לכל השורות מחיר (או לאף אחת), וכשמודפס סכום לפני מע״מ במסמך — סך השורות תואם לו (עד 0.5%).
 *
 * לא עושה: לא פותח מבלטים, לא נוגע בלקוח אחר, ופעולה חוזרת לא משנה שוב.
 */
import type { PulledLine, PulledOrder } from "@/lib/mes/po-read";
import { mergedFromText, type MergeLine } from "@/lib/mes/rules/order-line-merge";
import { mergeSpecs, type PoSpec } from "@/lib/mes/rules/po-spec";
import { unitPriceOf } from "@/lib/mes/rules/unit-price";
import { linesSum, lineSum, plainText, qtyOf, realCode, withNote } from "./family-lines";
import type { PoTemplate } from "./types";

export const CUSTB_TAX_ID = "519000095";

const CATALOG = /(?<![A-Za-z0-9])BOX\d{3,}[A-Za-z0-9]*(?![A-Za-z0-9])/gi;
const DIE = /(?<![A-Za-z0-9])MY\d{5,}[A-Za-z0-9]*(?![A-Za-z0-9])/gi;
/** המק״ט הכללי של לקוח ב: 9999 (גם 99999) */
const GENERIC = /^9{4,}$/;

export const CUSTB_NOTES = {
  code: "לקוח ב: מק״ט 9999 במסמך אינו מק״ט, ולא נמצא בשורה מבלט (MY) או קוד קטלוג (BOX) — לבחור מק״ט",
  products: "לקוח ב: בהזמנה יותר ממוצר אחד — שורות הרכיבים לא אוחדו לבד. לאחד ידנית כל מוצר לפקע אחת",
  qty: "לקוח ב: הכמויות בשורות הרכיבים שונות ולא ברור מהי כמות היחידות המוגמרות — השורות לא אוחדו. לאחד ידנית",
  price: "לקוח ב: רק לחלק משורות הרכיבים יש מחיר — השורות לא אוחדו (הסך היה יוצא נמוך). לאחד ידנית",
  total: "לקוח ב: סך שורות הרכיבים לא תואם לסכום שבמסמך — השורות לא אוחדו. לבדוק כמות ומחיר בכל שורה",
} as const;

const uniq = (list: string[]) => [...new Set(list.map((c) => c.toUpperCase()))];
const textOf = (line: PulledLine) => [line.itemCode, line.customerItemCode ?? "", line.description, line.details].join(" ");
const codesIn = (text: string) => ({ catalog: uniq(text.match(CATALOG) ?? []), die: uniq(text.match(DIE) ?? []) });

/** המק״ט של מוצר אחד: קוד הקטלוג היחיד (עם מבלט אחד לכל היותר), ובלי קוד קטלוג — המבלט היחיד. "" — אין, או יותר מאחד */
function oneProduct(codes: { catalog: string[]; die: string[] }): string {
  if (codes.catalog.length === 1 && codes.die.length <= 1) return codes.catalog[0]!;
  if (!codes.catalog.length && codes.die.length === 1) return codes.die[0]!;
  return "";
}

const generic = (code: string) => !realCode(code) || GENERIC.test(code.trim());

/** שורה אחת: מק״ט כללי / ריק מתחלף בקוד שכתוב באותה שורה */
function ownCode(line: PulledLine): PulledLine {
  if (!generic(line.itemCode)) return line;
  const code = oneProduct(codesIn(textOf(line)));
  return code ? { ...line, itemCode: code } : line;
}

/** 9999 שנשאר בלי קוד: "—" והערה */
function noGeneric(order: PulledOrder): PulledOrder {
  if (!order.lines.some((l) => GENERIC.test(l.itemCode.trim()))) return order;
  return withNote({ ...order, lines: order.lines.map((l) => (GENERIC.test(l.itemCode.trim()) ? { ...l, itemCode: "—" } : l)) }, CUSTB_NOTES.code);
}

/** היחידות המוגמרות, או 0 כשלא ברור */
function finishedUnits(lines: PulledLine[]): number {
  const all = [...new Set(lines.map((l) => qtyOf(l.qty)))];
  if (all.length === 1 && all[0]! > 0) return all[0]!;
  // יחידת מידה כתובה בכל שורה: הכמות של השורות שביחידות, כשהיא אחת
  if (!lines.every((l) => l.unit)) return 0;
  const units = [...new Set(lines.filter((l) => l.unit === "units").map((l) => qtyOf(l.qty)))];
  return units.length === 1 && units[0]! > 0 ? units[0]! : 0;
}

export function normalizeCustb(input: PulledOrder): PulledOrder {
  const fixed = input.lines.map(ownCode);
  const order: PulledOrder = fixed.some((l, i) => l !== input.lines[i]) ? { ...input, lines: fixed } : input;
  const lines = order.lines;
  if (lines.length < 2) return noGeneric(order);

  const all = codesIn(lines.map(textOf).join("\n"));
  const product = oneProduct(all);
  if (!product) {
    // כמה מוצרים, ויש שורות בלי קוד משלהן: לא יודעים למי הן שייכות. כל שורה עם קוד משלה — הזמנה רגילה של כמה פריטים
    const several = all.catalog.length > 1 || all.die.length > 1;
    return noGeneric(several && lines.some((l) => generic(l.itemCode)) ? withNote(order, CUSTB_NOTES.products) : order);
  }
  // שורה עם מק״ט אמיתי משלה, שאינו המוצר ואינו המבלט שלו, היא פריט בפני עצמו (מכסה ותחתית של אותה קופסה) — לא רכיב
  const own = (l: PulledLine) => generic(l.itemCode) || [product, ...all.die].includes(l.itemCode.trim().toUpperCase());
  // אותו פריט כמה פעמים (אספקות / שורה כפולה), ולא רכיבים
  const dues = [...new Set(lines.map((l) => l.due).filter(Boolean))];
  const texts = new Set(lines.map((l) => plainText(`${l.description} ${l.details}`)));
  if (!lines.every(own) || dues.length > 1 || texts.size < 2) return noGeneric(order);

  const units = finishedUnits(lines);
  if (!units) return noGeneric(withNote(order, CUSTB_NOTES.qty));
  const priced = lines.filter((l) => lineSum(l) > 0);
  const total = linesSum(lines);
  const printed = order.docTotals?.subtotal ?? 0;
  const matches = printed > 0 && Math.abs(total - printed) <= printed * 0.005;
  if (priced.length && priced.length < lines.length && !matches) return noGeneric(withNote(order, CUSTB_NOTES.price));
  if (printed > 0 && priced.length && !matches) return noGeneric(withNote(order, CUSTB_NOTES.total));

  const asMerge = (l: PulledLine): MergeLine => ({ itemCode: l.itemCode, description: l.description, details: l.details, qty: qtyOf(l.qty), unitPrice: l.unitPrice, due: l.due });
  // שם העבודה: המילים שבתחילת כל השורות. מה שנשאר בכל שורה (הפעולה / החומר) והפרטים שלה — שורה בפרטים
  const words = lines.map((l) => l.description.trim().split(/\s+/).filter(Boolean));
  let common = 0;
  while (common < Math.min(...words.map((w) => w.length)) && words.every((w) => w[common] === words[0]![common])) common += 1;
  const parts = lines.map((l, i) => [common ? words[i]!.slice(common).join(" ") : i ? l.description.trim() : "", l.details.trim()].filter(Boolean).join("\n")).filter(Boolean);
  const customerPos = [...new Set(lines.map((l) => l.customerPo ?? "").filter(Boolean))];
  const spec: PoSpec = mergeSpecs(lines.map((l) => l.spec as PoSpec | undefined));
  const merged: PulledLine = {
    itemCode: product,
    barcode: lines.find((l) => l.barcode.trim())?.barcode ?? "",
    description: (common ? words[0]!.slice(0, common).join(" ") : lines[0]!.description.trim()) || product,
    qty: String(units),
    unitPrice: total > 0 ? unitPriceOf(total, units) : "",
    due: dues[0] ?? "",
    details: [...new Set(parts)].join("\n"),
    ...(customerPos.length === 1 ? { customerPo: customerPos[0]! } : {}),
    ...(Object.keys(spec).length ? { spec } : {}),
    ...(total > 0 ? { lineTotal: String(total) } : {}),
    mergedFrom: mergedFromText(lines.map(asMerge)),
  };
  return { ...order, lines: [merged] };
}

export const custbTemplate: PoTemplate = { id: "custb", name: "לקוח ב", taxIds: [CUSTB_TAX_ID], normalize: (order) => normalizeCustb(order) };
