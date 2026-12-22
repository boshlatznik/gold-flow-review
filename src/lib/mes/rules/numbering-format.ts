/**
 * פורמט מספר לפי מפעל (the owner 9.12.2026: "בחירת סדרת מספור עם הצעות לדוגמא"): תחילית, חלק שנה (בלי / YY / YYYY), איפוס בכל שנה, ספרות, מפריד.
 * הכול טהור: עיצוב המספר, הדוגמאות לבחירה, חישוב ההמשך אחרי החלפת שנה, בדיקת תקינות, והתבנית שמזהה מספרים קיימים (לרצפה).
 *
 * הצורה: `[תחילית][שנה][מפריד][מספר]`, או `[שנה][מפריד][תחילית][מספר]` כש־yearFirst (תעודת משלוח: 26/M00412).
 * "המצב הנוכחי" של כל סדרה הוא מה שהקוד הוציא עד היום, ולכן מפעל בלי הגדרה לא משתנה.
 *
 * לא עושה: לא כותב למסד ולא יודע מה המונה (api/numbering-settings.ts).
 */
export type YearPart = "none" | "yy" | "yyyy";
export type NumberFormat = {
  /** עד 6 תווים: אותיות לטיניות, ספרות, מקף / נקודה / קו נטוי */
  prefix: string;
  year: YearPart;
  /** מפריד בין השנה למספר: "" / "-" / "/" / "." / "_" */
  sep: string;
  /** 0 = בלי ריפוד (פקע: 1003718) */
  digits: number;
  /** המספר מתחיל מ־1 בכל שנה חדשה (רק עם חלק שנה) */
  reset: boolean;
  /** השנה לפני התחילית (26/M00412) */
  yearFirst: boolean;
};

/** הסדרות שיש להן פורמט. תעודה באנגלית וחיוב עזר (P / A) נשארות כמו שהן */
export type FormatSeries = "order" | "job" | "note" | "item";
export const FORMAT_SERIES: readonly FormatSeries[] = ["order", "job", "note", "item"];

export const SEPARATORS = ["", "-", "/", ".", "_"] as const;
export const MAX_DIGITS = 9;

/** המצב הנוכחי: בדיוק מה שהקוד מוציא היום (formatOrderCode, מספר פקע, takeShipNo, formatItemCode) */
export const CURRENT_FORMAT: Record<FormatSeries, NumberFormat> = {
  order: { prefix: "", year: "yy", sep: "/", digits: 5, reset: true, yearFirst: false },
  job: { prefix: "", year: "none", sep: "", digits: 0, reset: false, yearFirst: false },
  note: { prefix: "M", year: "yy", sep: "/", digits: 5, reset: true, yearFirst: true },
  item: { prefix: "GL-", year: "none", sep: "", digits: 5, reset: false, yearFirst: false },
};

export type Preset = { id: string; format: NumberFormat };
const f = (prefix: string, year: YearPart, sep: string, digits: number, reset: boolean, yearFirst = false): NumberFormat => ({ prefix, year, sep, digits, reset, yearFirst });

/** דוגמאות לבחירה לכל סוג מסמך. הראשונה בכל רשימה היא המצב הנוכחי */
export const PRESETS: Record<FormatSeries, Preset[]> = {
  order: [
    { id: "current", format: CURRENT_FORMAT.order },
    { id: "ord-year", format: f("ORD-", "yyyy", "-", 4, true) },
    { id: "short", format: f("", "yy", "/", 4, true) },
    { id: "plain", format: f("", "none", "", 4, false) },
  ],
  job: [
    { id: "current", format: CURRENT_FORMAT.job },
    { id: "seven", format: f("", "none", "", 7, false) },
    { id: "j-year", format: f("J-", "yy", "-", 4, true) },
    { id: "year-slash", format: f("", "yy", "/", 3, true) },
  ],
  note: [
    { id: "current", format: CURRENT_FORMAT.note },
    { id: "dn", format: f("DN-", "none", "", 4, false) },
    { id: "m-dash", format: f("M-", "none", "", 4, false) },
  ],
  item: [
    { id: "current", format: CURRENT_FORMAT.item },
    { id: "gl4", format: f("GL-", "none", "", 4, false) },
    { id: "itm", format: f("ITM-", "none", "", 4, false) },
  ],
};

const yearText = (year: YearPart, y: number) => (year === "yyyy" ? String(y) : year === "yy" ? String(y % 100).padStart(2, "0") : "");

/** המספר כמו שיישמר */
export function formatNumber(fmt: NumberFormat, n: number, year: number): string {
  const num = String(Math.max(1, Math.trunc(n)));
  const body = fmt.digits > 0 ? num.padStart(fmt.digits, "0") : num;
  const yr = yearText(fmt.year, year);
  if (!yr) return `${fmt.prefix}${body}`;
  return fmt.yearFirst ? `${yr}${fmt.sep}${fmt.prefix}${body}` : `${fmt.prefix}${yr}${fmt.sep}${body}`;
}

/** שלושת המספרים הבאים, לתצוגה מקדימה */
export function previewThree(fmt: NumberFormat, next: number, year: number): string[] {
  return [0, 1, 2].map((i) => formatNumber(fmt, next + i, year));
}

/** הסדרה מתחילה מחדש בכל שנה: המספר הבא אחרי `last` שהוצא ב־`lastYear`, כשעכשיו `nowYear` */
export function advance(fmt: NumberFormat, last: number, lastYear: number, nowYear: number): { next: number; year: number } {
  if (fmt.reset && fmt.year !== "none" && nowYear > lastYear) return { next: 1, year: nowYear };
  return { next: last + 1, year: fmt.reset && fmt.year !== "none" ? Math.max(lastYear, nowYear) : lastYear };
}

/** "" אם הפורמט תקין, אחרת הסיבה */
export function formatProblem(fmt: NumberFormat): "" | "prefix" | "sep" | "digits" | "year" | "reset" {
  if (fmt.prefix.length > 6 || !/^[A-Za-z0-9\-._/]*$/.test(fmt.prefix)) return "prefix";
  if (!(SEPARATORS as readonly string[]).includes(fmt.sep)) return "sep";
  if (!Number.isInteger(fmt.digits) || fmt.digits < 0 || fmt.digits > MAX_DIGITS) return "digits";
  if (!["none", "yy", "yyyy"].includes(fmt.year)) return "year";
  if (fmt.reset && fmt.year === "none") return "reset";
  return "";
}

/** קריאה בטוחה של פורמט שנשמר או הגיע מהדפדפן; מה שלא תקין — המצב הנוכחי של הסדרה */
export function readFormat(raw: unknown, series: FormatSeries): NumberFormat {
  if (!raw || typeof raw !== "object") return CURRENT_FORMAT[series];
  const o = raw as Record<string, unknown>;
  const fmt: NumberFormat = {
    prefix: typeof o.prefix === "string" ? o.prefix : "",
    year: o.year === "yy" || o.year === "yyyy" ? o.year : "none",
    sep: typeof o.sep === "string" ? o.sep : "",
    digits: Number.isInteger(o.digits) ? Number(o.digits) : 0,
    reset: o.reset === true,
    yearFirst: o.yearFirst === true,
  };
  return formatProblem(fmt) ? CURRENT_FORMAT[series] : fmt;
}

export function sameFormat(a: NumberFormat, b: NumberFormat): boolean {
  return a.prefix === b.prefix && a.year === b.year && a.sep === b.sep && a.digits === b.digits && a.reset === b.reset && a.yearFirst === b.yearFirst;
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

/**
 * תבנית (ביטוי רגולרי, בלי רגישות לאותיות — מוחלפת ב־upper בשאילתה) שמזהה מספר קיים של הפורמט הזה וקולטת את חלק המספר.
 * עם איפוס שנתי — רק מספרים של השנה הנתונה.
 */
export function numberPattern(fmt: NumberFormat, year: number): string {
  const yr = yearText(fmt.year, year);
  const num = "([0-9]{1,9})";
  const prefix = esc(fmt.prefix.toUpperCase());
  if (!yr) return `^${prefix}${num}$`;
  return fmt.yearFirst ? `^${yr}${esc(fmt.sep)}${prefix}${num}$` : `^${prefix}${yr}${esc(fmt.sep)}${num}$`;
}
