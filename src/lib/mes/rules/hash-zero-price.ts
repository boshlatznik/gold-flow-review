/**
 * שורה בלי מחיר נשלחת לחשבשבת במחיר 0 (בעלים 24.11.2026: כל שורה בלי מחיר תישלח במחיר 0, כדי שהתעודות ייקלטו). חישוב בלבד, בלי מסד ובלי יבוא:
 * גם המסך טוען את הקובץ הזה.
 * • ZERO_PRICE — ההערה שבדיקת השליחה (rules/hash-guard guardNote) רושמת על שורה כזו, עם המק״ט. היא לא עוצרת את התעודה בשום מצב של הבדיקה.
 * • splitGuardText — מה שנשמר על התעודה (deliveries.hash_guard) מפורק: אילו מק״טים נשלחים במחיר 0, ומה שאר הטקסט (מה שעוצר או מעיר).
 *   כך "לא נשלחה לחשבשבת" מציג רק סיבות, והשורה במחיר 0 מסומנת בנפרד.
 */
import { FIXED_PREFIX } from "./hash-limits";

export const ZERO_PRICE = "נשלחת במחיר 0: ";

/**
 * hash_guard הוא הטקסטים של הבדיקה מחוברים ב־" · " (guardText). fixed — מה שתוקן בדרך לחשבשבת (rules/hash-fit, FIXED_PREFIX; CTO 24.11):
 * הערה, לא סיבה לאי־שליחה, ולכן גם היא מחוץ ל־rest
 */
export function splitGuardText(text: string): { zero: string[]; fixed: string[]; rest: string } {
  const parts = String(text ?? "")
    .split(" · ")
    .map((p) => p.trim())
    .filter(Boolean);
  const zero = parts.filter((p) => p.startsWith(ZERO_PRICE)).map((p) => p.slice(ZERO_PRICE.length).trim());
  const fixed = parts.filter((p) => p.startsWith(FIXED_PREFIX)).map((p) => p.slice(FIXED_PREFIX.length).trim());
  return {
    zero: [...new Set(zero.filter(Boolean))],
    fixed: [...new Set(fixed.filter(Boolean))],
    rest: parts.filter((p) => !p.startsWith(ZERO_PRICE) && !p.startsWith(FIXED_PREFIX)).join(" · "),
  };
}
