/**
 * מחיר ליחידה שהמערכת מחשבת (בעלים 18.11.2026, החלטה D2 בתוכנית הקליטה): שורה מאוחדת ומחיר שנקרא ממסמך נשמרים
 * כמספר עשרוני נקי — בלי רעש של חישוב בינארי (0.35000000000000003, 1.066269592476489), עד 6 ספרות אחרי הנקודה, בלי אפסים בסוף.
 * 6 ספרות הן מה שכבר יוצא מהמערכת: אישור ההזמנה מדפיס עד 6 (order-print), וקובץ חשבשבת חותך ל־6 לפני מחיר + הנחה (priceWithDiscount).
 *
 * לא עושה: לא נוגע במחיר שמוקלד ביד או בסכום כללי שמוקלד (unitFromTotal בקטלוג, בעלים 1.11: "אין סוף למספרים אחרי הנקודה"),
 * לא נוגע בתצוגה (3 ספרות, unitPriceShown) ולא בסכומים: הסך של הלקוח נשאר כמו שהוא (mergeTotal, mergedFrom).
 */

/** כמה ספרות אחרי הנקודה נשמרות */
export const UNIT_PRICE_DECIMALS = 6;

const SCALE = 10 ** UNIT_PRICE_DECIMALS;
/** 12 ספרות משמעותיות: מעבר להן זה רעש של double, לא מחיר */
const noiseFree = (n: number) => Number(n.toPrecision(12));

/**
 * המחיר כמחרוזת עשרונית נקייה. פסיק נחשב נקודה. לא מספר, שלילי או ריק — "".
 * 0.1 + 0.25 → "0.35" · 2040.84 / 1914 → "1.06627" · "0.126500" → "0.1265" · 61249 → "61249"
 */
export function cleanUnitPrice(value: string | number): string {
  const text = typeof value === "number" ? String(value) : String(value ?? "").trim().replace(",", ".");
  const n = Number(text);
  if (!text || !Number.isFinite(n) || n < 0) return "";
  // עיגול עשרוני רגיל (חצי כלפי מעלה) אחרי ניקוי הרעש, כדי ש־1.0000005 לא ייפול לפי הייצוג הבינארי שלו
  const rounded = Math.round(noiseFree(noiseFree(n) * SCALE)) / SCALE;
  return rounded.toFixed(UNIT_PRICE_DECIMALS).replace(/\.?0+$/, "");
}

/** סך חלקי כמות → מחיר ליחידה נקי. אין סך או כמות תקינים — "" */
export function unitPriceOf(total: number, units: number): string {
  return Number.isFinite(total) && Number.isFinite(units) && total >= 0 && units > 0 ? cleanUnitPrice(total / units) : "";
}

const round2 = (n: number) => Math.round(noiseFree(n * 100)) / 100;

/**
 * בכמה הסכום זז כשמכפילים חזרה: כמות × המחיר הנקי פחות הסך, באגורות שלמות. 0 = הסך יוצא בדיוק.
 * עד 9,999 יחידות הוא תמיד 0 (חצי מיליונית × כמות קטן מחצי אגורה). מעל זה ייתכן פער של עד כמות × 0.0000005
 * (5 אגורות ל־100,000 יחידות), כשהמחיר האמיתי לא נגמר ב־6 ספרות.
 */
export function unitPriceGap(total: number, units: number, unitPrice: string | number): number {
  const price = Number(String(unitPrice).trim().replace(",", "."));
  if (!Number.isFinite(price) || !Number.isFinite(total) || !Number.isFinite(units)) return 0;
  return round2(round2(units * price) - round2(total));
}
