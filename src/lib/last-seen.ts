import { safeLocal } from "@/lib/safe-storage";
/**
 * "מה שראינו בפעם הקודמת" בדפדפן (localStorage): מסך נפתח מיד עם הנתונים האחרונים ומתרענן ברקע —
 * בלי "טוען…" ובלי שהמסך יקפוץ כשהנתונים מגיעים (CLS). רק לתצוגה: השרת בודק הרשאות בכל קריאה.
 * לא עושה: לא שומר כלום רגיש (סיסמאות / מפתחות), ולא נקרא בשרת (אין window) — מחזיר null.
 */
const PREFIX = "gf-last:";

export function readLast<T>(key: string): T | null {
  try {
    if (typeof window === "undefined") return null;
    const raw = safeLocal.getItem(PREFIX + key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

export function saveLast(key: string, value: unknown): void {
  try {
    safeLocal.setItem(PREFIX + key, JSON.stringify(value));
  } catch {
    // אחסון מלא / חסום — פשוט בלי מטמון
  }
}

/** יציאה / משתמש אחר: כל מה שנשמר נמחק */
export function dropAllLast(): void {
  try {
    for (const key of safeLocal.keys()) if (key.startsWith(PREFIX)) safeLocal.removeItem(key);
  } catch {
    // אין גישה לאחסון
  }
}
