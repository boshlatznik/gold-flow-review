/**
 * לקוח ג (ח.פ. 519000053) נפתחת בגיליונות, לא ביחידות (בעלים 18.11.2026, החלטה D3 בתוכנית קליטת ההזמנות).
 *
 * בהזמנת הרכש של לקוח ג יש שני סוגי שורות:
 *   • שורת מוצר — המק״ט של לקוח ג, הכמות ב"אלף" והמחיר ל־1,000. הכסף של ההזמנה הוא בשורות האלה.
 *   • שורת שירות — מק״ט 700xx, הכמות ב"פע'" / "יח'": אלה הגיליונות שעוברים אצלנו, עם גודל הגיליון (70*100, 50*70).
 * אצלנו כל מוצר הוא שורה אחת:
 *   • הכמות = הגיליונות שבשורת השירות.
 *   • המחיר לגיליון = הסך של שורת המוצר חלקי הגיליונות (rules/unit-price.ts).
 *   • סט משותף — כמה מק״טים על שורת שירות אחת: הגיליונות מתחלקים ביניהם שווה בשווה (PO262746: 3,225 → 1,075 × 3).
 *   • שני שירותים על אותם גיליונות (BOPP גב + PE חזית, שניהם 2,688) לא נסכמים: עבודה אחת של 2,688.
 *   • גודל הגיליון עובר למפרט של השורה, שמות השירותים ל"פרטים", והשורות המקוריות של הלקוח נשמרות על השורה (mergedFrom).
 *
 * איזו שורת שירות שייכת לאיזה מוצר — לפי הסדר במסמך: מוצרים ואחריהם השירותים שלהם (או שירותים ואחריהם המוצרים).
 * מה שלא ברור לא מנוחש: בלי שורת שירות, שירותים עם כמויות שונות על אותם מוצרים, גיליונות שלא מתחלקים שווה, מוצר שנשאר
 * בלי שירות, או שורת שירות שיש בה מחיר — ההזמנה נשארת בדיוק כמו שנקראה, עם הערה למנהל (layoutNotes).
 *
 * אחרי ההמרה סכום השורות (גיליונות × מחיר לגיליון) הוא סך שורות המוצר, כלומר הסכום שבמסמך; בדיקת הסכומים רצה שוב על השורות החדשות.
 * פעולה חוזרת לא משנה שוב. טהור: לא ניגש למסד. הרישום כתבנית: po-templates/custc.ts.
 */
import { heNum } from "@/lib/mes/catalog";
import type { PulledLine, PulledOrder } from "@/lib/mes/po-read";
import { fillSpec, lineSpec, serviceLine, type PoSpec } from "@/lib/mes/rules/po-spec";
import { IL_VAT_RATE, TOTAL_GAP_PCT, UNIT_BASIS_NOTE, withTotalsCheck, type DocTotals } from "@/lib/mes/rules/po-totals";
import { unitPriceOf } from "@/lib/mes/rules/unit-price";

export const CUSTC_TAX_ID = "519000053";
/** כל הערה של הכלל מתחילה כך: לפי זה היא מוחלפת ולא נכתבת פעמיים */
export const CUSTC_NOTE = "לקוח ג (גיליונות):";

const HEB = "\u0590-\u05FF";
const num = (v: string | number | undefined | null) => {
  const n = Number(String(v ?? "").replace(/,/g, "").trim());
  return Number.isFinite(n) ? n : NaN;
};
const round2 = (n: number) => Math.round(Number((n * 100).toPrecision(12))) / 100;
/** הכמות של שורת שירות כמו שהיא כתובה בתיאור: "2,688 פע'" / "פע' 2,688" / "יח' 2,600" */
const SHEETS_WORDS = /(?<![\d.,*xX×/])(?:\d{1,3}(?:,\d{3})+|\d+)\s*(?:פע|יח)['׳]|(?<![\u0590-\u05FF])(?:פע|יח)['׳]\s*[:-]?\s*(?:\d{1,3}(?:,\d{3})+|\d+)?/g;

/** הגיליונות שבשורת שירות: המספר שליד "פע'" / "יח'" בטקסט השורה, אחרת עמודת הכמות. 0 — לא ברור */
export function serviceSheets(line: Pick<PulledLine, "qty" | "description" | "details"> & Partial<Pick<PulledLine, "unit">>): number {
  const text = `${line.description}\n${line.details}`;
  const unit = String.raw`(?:פע|יח)['׳]`;
  const near =
    new RegExp(String.raw`(?<![\d.,*xX×/])(\d{1,3}(?:,\d{3})+|\d+)\s*${unit}`).exec(text) ??
    new RegExp(String.raw`(?<![${HEB}])${unit}\s*[:\-]?\s*(\d{1,3}(?:,\d{3})+|\d+)(?![\d.,]*[*xX×/])`).exec(text);
  const sheets = near ? num(near[1]!) : line.unit === "thousand" ? NaN : num(line.qty);
  return Number.isInteger(sheets) && sheets > 0 ? sheets : 0;
}

/**
 * הסך של שורת מוצר כמו במסמך: הסך המודפס, אחרת כמות × מחיר (כמות באלפים במחיר לאלף, או יחידות במחיר ליחידה;
 * יחידות במחיר לאלף — חלקי 1,000). null — שורה בלי מחיר.
 */
export function productTotal(line: Pick<PulledLine, "qty" | "unitPrice"> & Partial<Pick<PulledLine, "lineTotal" | "unit" | "priceUnit">>): { total: number; printed: boolean } | null {
  const printed = num(line.lineTotal);
  if (printed > 0) return { total: round2(printed), printed: true };
  const qty = num(line.qty);
  const price = num(line.unitPrice);
  if (!String(line.unitPrice ?? "").trim() || !(qty > 0) || !(price >= 0)) return null;
  const perUnit = line.priceUnit === 1000 && line.unit !== "thousand" ? price / 1000 : price;
  return { total: round2(qty * perUnit), printed: false };
}

/** הסכומים שהמסמך יכול להתכוון אליהם, לפי סדר העדיפות של בדיקת הסכומים */
function docTargets(doc: DocTotals | undefined, foreign: boolean): number[] {
  if (!doc) return [];
  if (doc.subtotal !== undefined && doc.subtotal > 0) return [doc.subtotal];
  if (doc.total === undefined || !(doc.total > 0)) return [];
  return [doc.vat !== undefined ? doc.total - doc.vat : NaN, doc.total, foreign || doc.vat !== undefined ? NaN : doc.total / (1 + IL_VAT_RATE)].filter((v) => Number.isFinite(v) && v > 0);
}

const same = (sum: number, target: number) => Math.abs(sum - target) <= Math.max(0.05, (target * TOTAL_GAP_PCT) / 100);

type Block = { products: number[]; services: number[] };

/** המוצרים והשירותים שלהם, לפי הסדר במסמך. null — הסדר לא מאפשר לשייך */
function blocks(kinds: ("P" | "S")[]): Block[] | null {
  if (!kinds.length) return null;
  const first = kinds[0]!;
  const second = first === "P" ? "S" : "P";
  const out: Block[] = [];
  let cur: Block | null = null;
  let seenSecond = false;
  kinds.forEach((kind, i) => {
    if (kind === first && (!cur || seenSecond)) {
      cur = { products: [], services: [] };
      out.push(cur);
      seenSecond = false;
    }
    if (kind === second) seenSecond = true;
    (kind === "P" ? cur!.products : cur!.services).push(i);
  });
  return out.every((b) => b.products.length && b.services.length) ? out : null;
}

function keep(order: PulledOrder, why: string): PulledOrder {
  const notes = (order.layoutNotes ?? []).filter((n) => !n.startsWith(CUSTC_NOTE));
  return { ...order, layoutNotes: [...notes, `${CUSTC_NOTE} ${why} — הכמויות והמחירים נשארו כמו במסמך, לקבוע ידנית את הגיליונות`] };
}

/** שורה מקורית של הלקוח, במילים. נגמרת תמיד ביחידה או ב־₪, כדי שלא תיקרא כפירוט של איחוד שורות רגיל */
function originalRow(line: PulledLine, total: number | null): string {
  const what = [line.itemCode.trim() === "—" ? "" : line.itemCode.trim(), line.description.trim()].filter(Boolean).join(" ");
  const unit = line.unit === "thousand" ? "אלף" : "יח׳";
  const price = line.unitPrice.trim() ? ` × ${line.unitPrice.trim()}${line.priceUnit === 1000 || line.unit === "thousand" ? " לאלף" : ""}` : "";
  return `${what} · ${line.qty.trim() || "?"} ${unit}${price}${total !== null ? ` = ${heNum(total)} ₪` : ""}`;
}

/**
 * ההזמנה של לקוח ג בגיליונות. הזמנה שכבר בגיליונות, או הזמנה בלי שורות — בלי שינוי. מה שלא ברור — בלי שינוי, עם הערה.
 * לא בודק מי הלקוח: זה תפקיד התבנית (po-templates/custc.ts, לפי הח.פ.).
 */
export function custcSheets(order: PulledOrder): PulledOrder {
  const lines = order.lines;
  if (!lines.length) return order;
  // כבר הומרה (כל השורות בגיליונות, עם השורות המקוריות עליהן): אין מה לעשות, ואין מה להעיר
  if (lines.every((line) => line.unit === "sheets" && line.mergedFrom)) return order;
  const kinds = lines.map((line) => (serviceLine(line) ? "S" : "P"));
  if (!kinds.includes("S")) return keep(order, "אין שורת שירות (700xx) עם כמות הגיליונות");
  if (!kinds.includes("P")) return keep(order, "יש רק שורות שירות, בלי שורת מוצר");
  const grouped = blocks(kinds);
  if (!grouped) return keep(order, "לא ברור איזו שורת שירות שייכת לאיזה מוצר");

  type Job = { product: number; services: number[]; sheets: number; shared: number };
  const jobs: Job[] = [];
  for (const block of grouped) {
    const priced = block.services.find((i) => num(lines[i]!.unitPrice) > 0 || num(lines[i]!.lineTotal) > 0);
    if (priced !== undefined) return keep(order, `בשורת השירות ${lines[priced]!.itemCode} יש מחיר`);
    const counts = block.services.map((i) => serviceSheets(lines[i]!));
    if (counts.some((c) => !c)) return keep(order, "בשורת שירות אין כמות גיליונות ברורה");
    // שני שירותים על אותם גיליונות: אותה כמות, עבודה אחת. כמויות שונות — לא ברור מה שייך למה
    if (new Set(counts).size !== 1) return keep(order, `שורות שירות עם כמויות שונות על אותם מוצרים (${counts.map((c) => heNum(c)).join(" / ")})`);
    const sheets = counts[0]!;
    if (sheets % block.products.length !== 0) return keep(order, `${heNum(sheets)} גיליונות לא מתחלקים שווה בין ${block.products.length} מק״טים`);
    for (const product of block.products) jobs.push({ product, services: block.services, sheets: sheets / block.products.length, shared: block.products.length });
  }

  // הסך של כל שורת מוצר. סך שחושב (לא מודפס) ולא מתאים לסכום שבמסמך, אבל מתאים פי 1,000 או חלקי 1,000 — בסיס האלף נקרא אחרת
  const totals = jobs.map((job) => productTotal(lines[job.product]!));
  const targets = docTargets(order.docTotals, Boolean(order.foreign));
  let factor = 1;
  if (targets.length && totals.every((t) => t && !t.printed)) {
    const sum = totals.reduce((acc, t) => acc + t!.total, 0);
    const fits = [1, 1 / 1000, 1000].find((f) => targets.some((target) => same(sum * f, target)));
    if (fits) factor = fits;
  }

  const next: PulledLine[] = jobs.map((job, at) => {
    const product = lines[job.product]!;
    const services = job.services.map((i) => lines[i]!);
    const found = totals[at];
    const total = found ? round2(found.total * (found.printed ? 1 : factor)) : null;
    // גודל הגיליון: רק כשכל שורות השירות של המוצר אומרות אותו גודל
    const sizes = services.map((s) => lineSpec(`${s.description}\n${s.details}`, { service: true })).filter((s) => s.sheetW && s.sheetL);
    const size: PoSpec = sizes.length && new Set(sizes.map((s) => `${s.sheetW}x${s.sheetL}`)).size === 1 ? { sheetW: sizes[0]!.sheetW, sheetL: sizes[0]!.sheetL } : {};
    const spec = fillSpec({ ...(product.spec ?? {}) }, size);
    // שם השירות בלי הכמות שלו ("פע' 2,688"): הכמות כבר בשורה, והמילה "פע'" מסמנת שורת שירות
    const ops = [...new Set(services.map((s) => s.description.replace(SHEETS_WORDS, " ").replace(/\s+/g, " ").trim()).filter(Boolean))].join(" + ");
    const shared = job.shared > 1 ? ` (סט משותף ל־${job.shared} מק״טים)` : "";
    const { spec: _spec, lineTotal: _lineTotal, priceUnit: _priceUnit, ...rest } = product;
    return {
      ...rest,
      qty: String(job.sheets),
      unit: "sheets",
      unitPrice: total !== null ? unitPriceOf(total, job.sheets) : "",
      ...(total !== null ? { lineTotal: String(total) } : {}),
      due: product.due || services.map((s) => s.due).filter(Boolean).sort().at(-1) || "",
      details: [product.details.trim(), ops].filter(Boolean).join(" · "),
      ...(Object.keys(spec).length ? { spec } : {}),
      mergedFrom: [originalRow(product, total), ...services.map((s) => `${[s.itemCode.trim(), s.description.trim()].filter(Boolean).join(" ")} · ${heNum(serviceSheets(s))} גיל׳${shared}`)].join("\n"),
    };
  });

  // ההמרה לגיליונות הצליחה: ההערה של קורא ה־AI על "שורה באלפים / מחיר לאלף" (UNIT_BASIS_NOTE) כבר לא נכונה לשורות האלה
  const notes = (order.layoutNotes ?? []).filter((n) => !n.startsWith(CUSTC_NOTE) && !n.startsWith(UNIT_BASIS_NOTE));
  const { totalsCheck: _check, ...rest } = order;
  // בדיקת הסכומים מחדש, על השורות בגיליונות: סכום השורות הוא סך שורות המוצר
  return withTotalsCheck({ ...rest, lines: next, ...(order.layoutNotes || notes.length ? { layoutNotes: notes } : {}) });
}
