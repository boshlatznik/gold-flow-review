/**
 * משטח מעורב ביציאה מהשטאנץ (הבעלים 13.12: "ביציאה מהשטאנץ יוצא שילוט לפי מספר הסוגים על המשטח, צריך לבצע תכנון לשילוט מעורב").
 * הבעלים בחר סקיצה 1: שלט אחד לכל הסוגים שעל המשטח, עם טבלה (מק״ט · תיאור, פרטים, הזמנה, תת־פקע, כמות), סה״כ וברקוד אחד;
 * בלי לקוח בשורה ובלי שורת "N סוגים" קטנה בכותרת; מה שלא נכנס בדף עובר לדף המשך (אותו מספר משטח ואותו ברקוד).
 *
 * לא עושה: לא ניגש למסד (pallet-api.ts) ולא מצייר (pallet-sign.tsx).
 */
import type { SignField } from "./pallet-sign";

/** כמה שורות סוגים בדף הראשון (יש בו גם תיבת הסה״כ והתחנות), וכמה בכל דף המשך */
export const MIXED_FIRST_ROWS = 6;
export const MIXED_MORE_ROWS = 14;

export type MixedKid = { id: string; toCenter: string; qty: number };

/**
 * אילו בנים יוצאים על שלט מעורב אחד: הבנים שממשיכים לאותה תחנה (הם נשארים יחד על המשטח), לפחות שניים.
 * בן שממשיך לתחנה אחרת יורד מהמשטח, ולכן מקבל שלט משלו כמו קודם. כמה קבוצות: הגדולה (בשוויון — לפי סדר הבנים).
 * בן בלי כמות לא נכנס (אין לו שלט בכלל).
 */
export function mixedGroup(kids: MixedKid[]): string[] {
  const by = new Map<string, string[]>();
  for (const k of kids) {
    if (!(k.qty > 0)) continue;
    by.set(k.toCenter, [...(by.get(k.toCenter) ?? []), k.id]);
  }
  let best: string[] = [];
  for (const ids of by.values()) if (ids.length > best.length) best = ids;
  return best.length >= 2 ? best : [];
}

/** חלוקת שורות הסוגים לדפים: עד MIXED_FIRST_ROWS בראשון, עד MIXED_MORE_ROWS בכל דף המשך */
export function mixedPages<T>(rows: readonly T[], first = MIXED_FIRST_ROWS, more = MIXED_MORE_ROWS): T[][] {
  const pages: T[][] = [rows.slice(0, first)];
  for (let i = first; i < rows.length; i += more) pages.push(rows.slice(i, i + more));
  return pages;
}

/**
 * מה לא מודפס בשלט המעורב: הלוגו ושורת החברה יורדים אם אחת ההזמנות שעל המשטח מורידה אותם (לקוח שביקש בלי לוגו לא מקבל
 * אותו גם במשטח משותף). שאר השדות — לכל שורה לפי ההזמנה שלה (MixedRow.hide).
 */
export function mixedHide(hides: readonly (readonly SignField[])[]): SignField[] {
  const out: SignField[] = [];
  for (const f of ["logo", "company"] as const) if (hides.some((h) => h.includes(f))) out.push(f);
  return out;
}
