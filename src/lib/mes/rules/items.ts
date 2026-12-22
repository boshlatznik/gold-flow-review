/**
 * פריטים ומק״טים (בעלים 25.10.2026): מק״ט חדש = מספר רץ GL-00001 שלא יכול להתנגש; מק״ט הלקוח נשמר בנפרד;
 * מק״טים קיימים נשארים כמו שהם (בלי מספור מחדש). מק״ט שנכנס להזמנה ננעל. פריט לא נמחק — עובר לארכיון או ממוזג.
 * לפי הנהוג בתוכנות ERP: מספר "לא חכם" (רץ) + התכונות בשדות הפריט, הצלבה למספר הישן / של הלקוח.
 *
 * לא עושה: לא כותב למסד (api/items.ts).
 */

import { fileLength, IMOVEIN, ITEMIN, keyIssue, lostChars } from "./hash-limits";

export const ITEM_PREFIX = "GL-";
export const ITEM_DIGITS = 5;

/** GL-00001 (התחילית של המפעל: plant_counters.item_prefix; GL- כברירת מחדל) */
export function formatItemCode(n: number, prefix: string = ITEM_PREFIX): string {
  return `${prefix}${String(Math.max(1, Math.round(n))).padStart(ITEM_DIGITS, "0")}`;
}

/** אותו מפתח כמו items.code_key במסד: בלי אותיות גדולות/קטנות, רווחים, מקפים ונקודות */
export function itemKey(code: string): string {
  return code.toLowerCase().replace(/[^a-z0-9א-ת]/g, "");
}

export type ItemStatus = "prospect" | "active" | "archived" | "merged";
export const ITEM_STATUS: Record<ItemStatus, string> = {
  prospect: "חדש · מהצעה",
  active: "פעיל",
  archived: "בארכיון",
  merged: "מוזג",
};
export const isItemStatus = (v: unknown): v is ItemStatus => typeof v === "string" && v in ITEM_STATUS;

/** תיאור להשוואה: בלי רווחים כפולים, סימנים ואותיות גדולות */
export function descriptionKey(text: string): string {
  return text.toLowerCase().replace(/[״"'׳`.,\-–—_()]/g, " ").replace(/\s+/g, " ").trim();
}

/**
 * מק״ט שהוקלד ביד (חדש, או שהשתנה): לא ריק, לא "—", עד 20 תווים ובתווים שיש להם בית ב־Windows-1255 — כמו מפתח הפריט בחשבשבת (CTO 24.11,
 * rules/hash-limits; עד אז 40). מק״ט ארוך היה נחתך בקובץ ופותח פריט אחר. מק״ט קיים לא נבדק בדיעבד
 */
export function itemCodeProblem(code: string): string {
  const c = code.trim();
  if (!c || c === "—") return "חסר מק״ט";
  if (/[\n\r\t]/.test(c)) return "מק״ט בלי ירידת שורה";
  const issue = keyIssue("itemCode", c);
  if (issue === "long") return `מק״ט עד ${IMOVEIN.itemCode.len} תווים (חשבשבת): ${c}`;
  if (issue === "chars") return `במק״ט יש תווים שאין בחשבשבת: ${lostChars(c).join(" ")}`;
  if (!itemKey(c)) return "מק״ט צריך לכלול אות או ספרה";
  return "";
}

/** תיאור הפריט (חדש, או שהשתנה): עד 100 תווים — שם הפריט בחשבשבת (ITEMIN / שורה 28). תיאור קיים לא נבדק בדיעבד */
export function itemNameProblem(description: string): string {
  const len = fileLength(description);
  return len > ITEMIN.name.len ? `תיאור עד ${ITEMIN.name.len} תווים (חשבשבת; עכשיו ${len})` : "";
}
