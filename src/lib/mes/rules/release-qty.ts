/**
 * כמות לייצור בתור השחרור — כלל אחד למסך ולשרת.
 *
 * אחריות: חישוב הכמות שתישמר (ושמוצגת בעמודת "כמות לייצור") מתוך הכמות שהוקלדה והיחידות במבלט.
 * בפקע מאוחדת: "יח' בגליון" הוא סך היחידות על גיליון אחד, לפי הרכב הגיליון (כמה מכל סוג). הגיליון הוא יחידת
 * ההפקה — משנים את כל ההרכב יחד, לא סוג אחד. החישוב לכל סוג (מיוצר / עודף / יתרה) הוא של sheet-plan.ts.
 * לא עושה: לא שומר, לא קורא מבסיס הנתונים ולא מחשב פחת (ברוטו) — זה ב־saveReleaseLine.
 */
import { oneItem } from "./one-item";
import { evaluatePlan } from "./sheet-plan";

// "אותו פריט" עבר ל־one-item.ts (גם תכנון הגיליון המאוחד משתמש בו); נשאר מיוצא מכאן לקוראים הקיימים
export { oneItem, roleOf } from "./one-item";

/** סוג אחד בגיליון המאוחד: מה הוזמן ממנו, וכמה ממנו יושבים היום על גיליון. item — המק״ט (לזיהוי "אותו פריט") */
export type ComboPart = { label: string; ordered: number; ups: number; item?: string; /** שורת ההזמנה, להוצאה מהאיחוד */ orderId?: string; /** השורה בוטלה בהזמנה */ cancelled?: boolean; /** השורה בארכיון */ archived?: boolean; /** עמודת "פרטים" של השורה */ details?: string; /** תיאור שורת ההזמנה (טבלאות הסטים בשיבוץ) */ description?: string; /** הפרטים כמו בהזמנה, ל"אותו פריט" (oneItem) */ role?: string; /** כמות הייצור שתוכננה לחלק (plannedUnits), כולל עודף שהוקלד — לא הכמות שנשמרה בחלק */ qty?: number };

/** מה שהשורה צריכה כדי לחשב. מגיע מ־ReleaseLine */
export type ReleaseQtyLine = { qty: number; qtyOrdered: number; sheetUps: number; parts?: ComboPart[] };

export type ComboResult =
  | {
      ok: true;
      /** יחידות מכל סוג על גיליון, אחרי השינוי */
      ups: number[];
      /** גיליונות: מספיק לכל סוג מול מה שהוזמן ממנו */
      sheets: number;
      produced: number[];
      excess: number[];
      leftover: number[];
      /** ההרכב הבסיסי (למשל 3:1) וסך היחידות שלו — "יח' בגליון" חייב להיות כפולה שלו */
      base: number[];
      baseTotal: number;
    }
  | { ok: false; error: string; base: number[]; baseTotal: number };

function gcd(a: number, b: number): number {
  return b === 0 ? a : gcd(b, a % b);
}

/** ההרכב הבסיסי של הגיליון: היחס בין הסוגים בשלמים הקטנים ביותר (6:2 → 3:1) */
export function baseComposition(parts: ComboPart[]): number[] {
  const ups = parts.map((p) => Math.max(1, Math.round(p.ups) || 1));
  const g = ups.reduce((a, b) => gcd(a, b));
  return ups.map((u) => u / g);
}

/**
 * פקע מאוחדת: "יח' בגליון" חדש → יחידות לכל סוג, גיליונות, ומה ייוצר מכל סוג.
 * מותר רק כפולה של ההרכב הבסיסי (3:1 → 4, 8, 12…), כי אי אפשר להעלות סוג אחד בלי לשנות את הגיליון.
 * גיליונות = הכי מעט שמספיק לכל סוג (⌈הוזמן ÷ יחידות במבלט⌉), ולא פחות ממה שהוקלד ב"כ.בפקע" (minSheets).
 */
export function comboForUnits(parts: ComboPart[], unitsPerSheet: number, minSheets = 0): ComboResult {
  if (oneItem(parts)) {
    // פריט אחד: גיליונות = כמות כוללת ÷ יח׳ במבלט (5000 ÷ 2 = 2500). כל שורה מקבלת את הכמות שלה; העודף — על האחרונה
    // הכמות של שורה: כמות הייצור שתוכננה לה (כולל עודף שהוקלד בתכנון), ולא פחות ממה שהוזמן (CTO 29.11: "לא כמות ההזמנה" — מה שמיוצר).
    // לא הכמות שנשמרה בחלק: היא כוללת את עודף העיגול, ונספרה שוב בכל שמירה (COMB/0084)
    if (!Number.isInteger(unitsPerSheet) || unitsPerSheet < 1) return { ok: false, error: "יח' במבלט צריך להיות מספר שלם חיובי", base: [1], baseTotal: 1 };
    const ordered = parts.map((p) => Math.max(0, p.ordered, Math.floor(Number(p.qty) || 0)));
    const total = ordered.reduce((a, b) => a + b, 0);
    const sheets = Math.max(1, Math.ceil(total / unitsPerSheet), Math.floor(minSheets) || 0);
    const extra = sheets * unitsPerSheet - total;
    const last = parts.length - 1;
    return {
      ok: true,
      ups: parts.map(() => 0),
      sheets,
      produced: ordered.map((q, i) => (i === last ? q + extra : q)),
      excess: ordered.map((_, i) => (i === last ? extra : 0)),
      leftover: ordered.map(() => 0),
      base: [1],
      baseTotal: 1,
    };
  }
  const base = baseComposition(parts);
  const baseTotal = base.reduce((a, b) => a + b, 0);
  if (!Number.isInteger(unitsPerSheet) || unitsPerSheet < 1) {
    return { ok: false, error: "יח' במבלט צריך להיות מספר שלם חיובי", base, baseTotal };
  }
  if (unitsPerSheet % baseTotal !== 0) {
    return {
      ok: false,
      error: `ההרכב בגיליון הוא ${base.join(":")} (${baseTotal} יח'), לכן יח' במבלט צריך להיות כפולה של ${baseTotal}`,
      base,
      baseTotal,
    };
  }
  const k = unitsPerSheet / baseTotal;
  const ups = base.map((b) => b * k);
  const needed = Math.max(...parts.map((p, i) => Math.ceil(Math.max(0, p.ordered) / ups[i]!)), 1);
  const sheets = Math.max(needed, Math.floor(minSheets) || 0);
  const result = evaluatePlan({
    slots: unitsPerSheet,
    sheets,
    empty: 0,
    types: parts.map((p, i) => ({ id: String(i), label: p.label, qty: Math.max(0, p.ordered), slots: ups[i]! })),
  });
  return {
    ok: true,
    ups,
    sheets,
    produced: result.rows.map((r) => r.produced),
    excess: result.rows.map((r) => r.excess),
    leftover: result.rows.map((r) => r.leftover),
    base,
    baseTotal,
  };
}

/** הכמות שתישמר בלחיצה על "שמירה" — זו שמוצגת בעמודת "כמות לייצור" */
export function releasePreviewQty(line: ReleaseQtyLine, perSheet: string, qty: string): number {
  const typed = Math.max(1, Number(qty) || line.qty);
  if (line.parts?.length) {
    const r = comboForUnits(line.parts, Number(perSheet), typed);
    return r.ok ? r.sheets : typed;
  }
  return typed;
}

/** פקע רגילה: שינוי היחידות במבלט ממלא מחדש את הכמות — ⌈כמות שהוזמנה ÷ יחידות במבלט⌉ */
export function qtyForPerSheet(line: ReleaseQtyLine, perSheet: string, qty: string): number {
  const ups = Math.max(1, Number(perSheet) || 1);
  const base = line.qtyOrdered > 0 ? line.qtyOrdered : Number(qty) || line.qty;
  return Math.max(1, Math.ceil(base / ups));
}

/**
 * כמות לייצור ביחידות במסך השחרור: גיליונות (כ.בפקע) × מקומות בגיליון (יח׳ במבלט × חיתוך).
 * 245415: 10,400 גיליונות × 24 = 249,600. בפקע מאוחדת — המקומות התפוסים בלבד (ריקים לא מייצרים).
 * פקע של יחידה אחת בגיליון: הכמות היא כבר יחידות.
 */
export function releaseUnits(line: ReleaseQtyLine, perSheet: string, qty: string): number {
  const sheets = releasePreviewQty(line, perSheet, qty);
  const places = Math.max(1, Math.round(Number(perSheet)) || 1);
  return sheets * places;
}

/**
 * מקומות בגיליון אחרי חיתוך (CTO + הבעלים 29.11, COMB/0084: "יח.בגיליון 1.5"): יח׳ במבלט = מקומות ÷ חיתוך, ותמיד מספר שלם.
 * הבעלים: יח׳ בגיליון = מבלט × חיתוך (3 × 2 = 6). מקומות שמתחלקים בחיתוך — נשארים (40 מקומות, חיתוך 2 = 20 במבלט, כמו קודם).
 * לא מתחלקים: המבלט נשמר שלם — מבלט קודם × חיתוך חדש; ובלי מבלט קודם שלם (נשמר 3 עם חיתוך 2) — המקומות הם המבלט: 3 × 2 = 6.
 */
export function placesForCut(places: number, cut: number, prevCut = cut): number {
  const c = Math.max(1, Math.floor(Number(cut) || 1));
  const p = Math.max(1, Math.round(Number(places) || 1));
  if (p % c === 0) return p;
  const pc = Math.max(1, Math.floor(Number(prevCut) || 1));
  const die = p / pc;
  return Number.isInteger(die) && pc !== c ? die * c : p * c;
}

/**
 * כמות הייצור שתוכננה לכל פקע בגיליון "פריט זהה" (sheet_plan.dates, מתכנן הגיליון) — לפי מספר הפקע.
 * הבסיס ל"פריט אחד" הוא זה (ולא הכמות שנשמרה בחלק): בכמות שנשמרה יש כבר עודף עיגול, ומ־#242 הוא נספר שוב
 * בכל שמירה (COMB/0084: 3,298 = 2,500 + 798). ריק — אין תכנון.
 */
export function plannedUnits(sheetPlan: string | null | undefined): Map<string, number> {
  try {
    const o = JSON.parse(String(sheetPlan || "{}")) as { sameItem?: boolean; dates?: { woNo?: string; qty?: number }[] };
    if (!o?.sameItem || !Array.isArray(o.dates)) return new Map();
    return new Map(o.dates.filter((d) => d?.woNo).map((d) => [String(d.woNo).toUpperCase(), Math.max(0, Math.floor(Number(d.qty) || 0))]));
  } catch {
    return new Map();
  }
}
