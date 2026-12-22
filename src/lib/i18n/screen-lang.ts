/**
 * באיזו שפה מוצג מסך (בעלים 16.11: "להבא כלל לכל מקום, שפה נוספת אנגלית לכל המסכים יחד עם עברית. שאר השפות נועדו רק למסכי העובדים"):
 * • מסך עובד (בחירת תחנה, תור, תחנה, סריקה, מעקב; בית / משימות של עובד) — כל השפות: עברית, אנגלית, תאית, הינדי.
 * • כל מסך אחר — עברית ואנגלית בלבד. תאית / הינדי שנבחרו במסך עובד → המסך הזה בעברית.
 * • אנגלית במסך מנהל חלה רק במסך שתורגם כולו (EN_SCREENS): מסך שרובו עוד בעברית לא מתהפך לשמאל־לימין.
 *   מסך שמתורגם — נוסף כאן, יחד עם הטקסטים שלו ב־he.ts / en.ts.
 */
import type { Lang } from "./types";

/** השפות של מסך מנהל */
export const MANAGER_LANGS: Lang[] = ["he", "en"];

/** מסכי המנהל שתורגמו לאנגלית כולם (נתיב). מרכז תפעול (/ops) תורגם כולו, ב־he / en / th / hi */
export const EN_SCREENS: RegExp[] = [
  /^\/ops$/,
  /^\/downloads$/,
  /^\/wizard$/,
  // ייבוא נתוני התקנה (the owner 8.12): תורגם כולו, ב־he / en / th / hi
  /^\/setup\/import$/,
  // PURCHASING-V2 (1.12): דרישות וטיוטות, ספקים וכרטיס ספק — תורגמו כולם (he / en / th / hi)
  /^\/purchasing\/requisitions$/,
  /^\/purchasing\/suppliers(\/[^/]+)?$/,
  // פניות התמיכה של בעל הפלטפורמה (הבעלים 9.12): he / en / th / hi
  /^\/platform\/issues$/,
  // תקלות (הבעלים 10.12.2026, src/lib/incidents): he / en / th / hi
  /^\/incidents$/,
  // עבודה אצל ספקים (ext_po, 9.12): הרשימה וההזמנה — he / en / th / hi
  /^\/ext-po(\/[^/]+)?$/,
  // נוכחות (מודול attendance, 8.12.2026): המסך כולו דרך t(), והודעות השרת שלו בספר האנגלי
  /^\/hours$/,
  // מרכז ההדרכה (הבעלים 16.12.2026): המסך כולו דרך t() ב־he / en / th / hi (המדריכים עצמם — בשפות שלהם)
  /^\/learn$/,
];

export const enReady = (path: string) => EN_SCREENS.some((re) => re.test(path));

/** השפות שאפשר לבחור במסך */
export function screenLangs(worker: boolean, path: string, all: Lang[]): Lang[] {
  if (worker) return all;
  return enReady(path) ? MANAGER_LANGS : ["he"];
}

/** השפה שבה המסך מוצג, לפי מה שהמשתמש בחר */
export function screenLang(worker: boolean, chosen: Lang, path: string): Lang {
  if (worker) return chosen;
  return chosen === "en" && enReady(path) ? "en" : "he";
}
