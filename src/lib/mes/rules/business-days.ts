/**
 * 20 ימי עבודה לפי לוח ישראל: בלי שישי, שבת, חג, חול המועד, פורים, יום העצמאות ותשעה באב.
 * הימים בטבלה מחושבת (rest-days.ts, עד 2050), כדי שספריית הלוח העברי לא תרד לדפדפן. מחוץ לטווח — רק שישי ושבת.
 *
 * לא עושה: לא יודע מה השעה עכשיו בישראל מעבר ליום עצמו (dates.ts).
 */
import { israelYmd } from "./dates";
import { REST_DAYS } from "./rest-days";

const cache = new Map<number, Set<string>>();

export function isoDate(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

function restDates(year: number): Set<string> {
  const cached = cache.get(year);
  if (cached) return cached;
  const dates = new Set((REST_DAYS[year] ?? "").split(" ").filter(Boolean).map((d) => `${year}-${d.slice(0, 2)}-${d.slice(2)}`));
  cache.set(year, dates);
  return dates;
}

export function israelToday(): Date {
  const [year, month, day] = israelYmd().split("-").map(Number);
  return new Date(year ?? 2026, (month ?? 1) - 1, day ?? 1);
}

export function isBusinessDay(date: Date): boolean {
  const weekday = date.getDay();
  if (weekday === 5 || weekday === 6) return false;
  return !restDates(date.getFullYear()).has(isoDate(date));
}

/** חג / חול המועד / יום זיכרון לפי הלוח (בלי שישי ושבת) — לשעות עבודה של מפעל עם ימי עבודה אחרים */
export function isHoliday(date: Date): boolean {
  return restDates(date.getFullYear()).has(isoDate(date));
}

export function addBusinessDays(from: Date, count = 20): string {
  const cursor = new Date(from.getFullYear(), from.getMonth(), from.getDate());
  let left = count;
  while (left > 0) {
    cursor.setDate(cursor.getDate() + 1);
    if (cursor.getMonth() === 0 && cursor.getDate() === 1) restDates(cursor.getFullYear());
    if (isBusinessDay(cursor)) left -= 1;
  }
  return isoDate(cursor);
}

export function businessDue(from = israelToday()): string {
  return addBusinessDays(from, 20);
}

export function ensureBusinessDay(value: string): string {
  const match = value.trim().match(/^(\d{4})-(\d{2})-(\d{2})(?:$|[T ])/);
  if (!match) return businessDue();
  const cursor = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  while (!isBusinessDay(cursor)) cursor.setDate(cursor.getDate() + 1);
  return isoDate(cursor);
}

/** תאריך אמיתי בלוח (YYYY-MM-DD; לא 31.02) */
function realYmd(value: string | null | undefined): string {
  const v = String(value ?? "").trim().slice(0, 10);
  const m = v.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return "";
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return isoDate(d) === v ? v : "";
}

/**
 * תאריך האספקה בקליטת הזמנה (בעלים 18.11.2026): מהמסמך — של השורה כשיש לה תאריך משלה, אחרת של ראש ההזמנה,
 * ורק כשאין תאריך בכלל — יום הפתיחה ועוד 20 ימי עבודה (businessDue, "פתיחה + 28"). תאריך מהמסמך נשאר כמו שהוא:
 * לא נדחה ל־20 ימי עבודה (notBeforeDue עשה את זה, ו־183 מתוך 206 שורות קיבלו פתיחה + 28 במקום התאריך שבהזמנה).
 */
export function intakeDue(lineDue: string | null | undefined, headerDue: string | null | undefined, opened: Date = israelToday()): string {
  return realYmd(lineDue) || realYmd(headerDue) || businessDue(opened);
}

/** ההערה כשתאריך אספקה שבמסמך כבר עבר והוחלף (בעלים D1, 18.11.2026) */
export const PAST_DUE_NOTE = "תאריך במסמך עבר – הוחלף";

export type DocumentDue = {
  /** מועד האספקה לטופס */
  due: string;
  /** התאריך כמו שהוא במסמך (של השורה, אחרת של ראש ההזמנה); "" — אין */
  documentDate: string;
  /** התאריך שבמסמך כבר עבר, ו־due הוא פתיחה + 20 ימי עבודה */
  stale: boolean;
};

/**
 * מועד האספקה כשמסמך עובר לטופס ההזמנה (applyPulled): כמו intakeDue, אבל תאריך מהמסמך שכבר עבר לא נכנס לטופס.
 * לקוח א מדפיסה בראש ההזמנה "תא' אספקה 31/12/25" גם בהזמנות של נובמבר 2026, והזמנה 660391 נפתחה ב־10.11 עם שורות
 * ל־4–9.11: פקע שנפתחת עם תאריך שעבר מאחרת מהרגע הראשון. במקום זה: פתיחה + 20 ימי עבודה, עם הערה (PAST_DUE_NOTE),
 * והתאריך שבמסמך נשאר ב"תאריך אספקה מבוקש". תאריך של היום עצמו אינו "עבר".
 *
 * רק כאן, ולא ב־intakeDue שבשמירה (openPurchaseOrder): תאריך שמישהו הקליד בטופס בכוונה, גם אם עבר, נשמר כמו שהוא.
 */
export function documentDue(lineDue: string | null | undefined, headerDue: string | null | undefined, today: Date = israelToday()): DocumentDue {
  const documentDate = realYmd(lineDue) || realYmd(headerDue);
  if (!documentDate) return { due: businessDue(today), documentDate: "", stale: false };
  if (documentDate < isoDate(today)) return { due: businessDue(today), documentDate, stale: true };
  return { due: documentDate, documentDate, stale: false };
}

/** תאריך אספקה לא יכול להיות לפני 20 ימי העבודה. תאריך מאוחר יותר נשאר, אחרי שמוודאים שהוא יום עבודה. (שורה שנפתחת ידנית, createOrder) */
export function notBeforeDue(value: string): string {
  const floor = businessDue();
  if (!value) return floor;
  const day = ensureBusinessDay(value);
  return day < floor ? floor : day;
}
