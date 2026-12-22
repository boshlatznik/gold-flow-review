/**
 * חיפוש חופשי במחסן המבלטים (מלאי ורשימת זריקה): מספר DOT בכל כתיב, לקוח, מיקום (מבלט / פירוק),
 * מק״ט או שם העבודה האחרונה, הערה, והפקע שהמבלט הוזמן עבורה.
 */
import { dieDigits, dotKey } from "./dies";

type Searchable = {
  dot: string;
  lastCustomer: string;
  location: string;
  stripLocation: string;
  lastItem: string;
  lastJob: string;
  note: string;
  orderedFor: string;
};

export function dieMatches(r: Searchable, q: string): boolean {
  const text = q.trim().toLowerCase();
  if (!text) return true;
  const key = dotKey(q);
  if (key && dotKey(r.dot).includes(key)) return true;
  return [r.dot, r.lastCustomer, r.location, r.stripLocation, r.lastItem, r.lastJob, r.note, r.orderedFor].some((v) => (v ?? "").toLowerCase().includes(text));
}

/**
 * מפתחות החיפוש של מספר מבלט שהוקלד בחיפוש עבודות / הזמנות (Dies PR A3): dotKey (אותיות גדולות, בלי רווחים / מקפים / DOT / אפסים מובילים)
 * ובנוסף "ספרות המבלט" (dieDigits) — 167333 מוצא גם MY167333, ו־X3695 גם DGLX3695. רק כשזה נראה כמו מספר מבלט (אותיות, ואחריהן 4 ספרות ויותר):
 * מילה כמו "לקוח ג" או מספר קצר לא פותחים התאמה למבלט ולא משנים את סדר התוצאות. מקביל ל־mes_job_search_keys (מיגרציה 0307).
 */

export function dieSearchKeys(query: string | null | undefined): string[] {
  const key = dotKey(String(query ?? "").trim().slice(0, 80));
  if (!/^[A-Z]{0,6}\d{4,}[A-Z0-9]*$/.test(key)) return [];
  const digits = dieDigits(key);
  return digits && digits !== key ? [key, digits] : [key];
}
