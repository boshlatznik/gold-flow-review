/**
 * "אותו פריט": כמה שורות של אותו מק״ט ואותם פרטים (כמה תאריכים) הן פריט אחד על הגיליון.
 * כלל אחד לשחרור (release-qty), ליציאה מהשטאנץ (combo-out) ולתכנון גיליון מאוחד (sheet-plan).
 * לא עושה: לא קורא ולא כותב לבסיס הנתונים.
 */
import { ORDER_SOURCES } from "@/lib/mes/catalog";
import { words } from "./child-match";

/**
 * כל השורות מאותו מק״ט (כמה תאריכים, למשל COMB/0010 = חמש פעמים PAC16002-D2): הגיליון הוא פריט אחד.
 * יח׳ במבלט הן של המבלט — לא מספר השורות; אין חלוקת מקומות בין השורות, רק כמות כוללת ÷ יח׳ במבלט.
 */
export function oneItem(parts: { item?: string; role?: string }[]): boolean {
  const codes = parts.map((p) => (p.item ?? "").trim().toUpperCase());
  if (!(codes.length > 1 && codes[0] !== "" && codes.every((c) => c === codes[0]))) return false;
  // אותו מק״ט ופרטים שונים = מוצרים שונים (בעלים 18.11, COMB/0027: 1003321 "חבק" ו־1003322 "מגירה", שתיהן Dot166270).
  // נחשב "פריט אחד" חולק 11,000 לפי ההזמנות (5,189 / 5,811) במקום 2 מקומות לכל אחד (5,500)
  const roles = parts.map((p) => roleOf(p.role));
  return roles.every((r) => r === roles[0]);
}

/** מה שמבדיל בין שורות באותו מק״ט: מילות הפרטים בלי מספרים ותאריכים, ובלי מקור ההזמנה ("הזמנת רכש") */
export function roleOf(details: string | null | undefined): string {
  const text = String(details ?? "").trim();
  if ((ORDER_SOURCES as readonly string[]).includes(text)) return "";
  return words(text).filter((w) => !/\d/.test(w)).sort().join(" ");
}

