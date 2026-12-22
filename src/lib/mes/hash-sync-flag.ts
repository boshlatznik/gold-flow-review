/**
 * שליחה לחשבשבת על פי דרישה (בעלים 1.11: "לא ניתן לביצוע על פי דרישה? בכל פעם שמופקת תעודה, נוצר שידור" · "כל הבקשות
 * למיניהן צריכות להגיע יחד בבקשה אחת - כדי למנוע עומס על הרשת").
 *
 * תעודה הונפקה / הוחזרה לממתינות / מצב הקליטה השתנה — דגל בזיכרון הזמני של Vercel (Runtime Cache, בלי המסד), וצלצול בפעמון של הסוכן בשרת
 * חשבשבת. הסוכן לא שואל בנפרד: הצלצול מעיר אותו, ובפנייה שלו (השאילתא לחשבשבת, /api/hash-query/next) הוא מקבל sync: true ומריץ את hash-sync
 * פעם אחת. hash-sync מוריד את הדגל כשהוא לוקח את התעודות הממתינות (pending), כך שתעודה שהונפקה אחרי זה — מרימה אותו שוב.
 *
 * לא עושה: לא שולח בעצמו ולא פונה למסד. בלי זיכרון זמני (מקומי / בדיקות) — זיכרון של התהליך; צלצול שאבד — הפנייה הרגילה, תוך 90 שניות; בגיבוי, hash-sync רץ גם פעם בשעה.
 */
import { getCache, waitUntil } from "@vercel/functions";
// .server modules load inside the handlers, never at the top (TanStack Start import protection, CTO review on #84)
const hashWakeServer = () => import("@/lib/mes/hash-wake.server");

/** הזיכרון הזמני של Vercel — רק כשהוא באמת זמין (אחרת getCache נופל לזיכרון של מופע אחד) */
export function runtimeCacheAvailable(): boolean {
  const ctx = (globalThis as Record<symbol, { get?: () => { cache?: unknown } } | undefined>)[Symbol.for("@vercel/request-context")]?.get?.();
  return Boolean(ctx?.cache) || Boolean(process.env.RUNTIME_CACHE_ENDPOINT && process.env.RUNTIME_CACHE_HEADERS);
}

const memory = new Map<string, { value: number; until: number }>();
const DAY = 86_400;

async function read(key: string): Promise<number> {
  if (process.env.VERCEL && runtimeCacheAvailable()) return Number(await getCache({ namespace: "gold-hs" }).get(key)) || 0;
  const hit = memory.get(key);
  return hit && hit.until > Date.now() ? hit.value : 0;
}

async function write(key: string, value: number): Promise<void> {
  if (process.env.VERCEL && runtimeCacheAvailable()) {
    await getCache({ namespace: "gold-hs" }).set(key, value, { ttl: DAY, name: key.split(":")[0] });
    return;
  }
  memory.set(key, { value, until: Date.now() + DAY * 1000 });
}

/** יש מה לשלוח: השרת מריץ את hash-sync בפנייה הבאה שלו. תמיד עולה — גם באותה אלפית שנייה */
export async function wantHashSync(plantId: string): Promise<void> {
  try {
    await write(`want:${plantId}`, Math.max(Date.now(), (await read(`want:${plantId}`)) + 1));
    // אחרי הדגל: הסוכן שמתעורר מוצא אותו. ברקע: הפקת התעודה לא מחכה לפעמון ולא נופלת בגללו
    waitUntil((await hashWakeServer()).ringForSync(plantId).catch(() => {}));
  } catch {
    // בלי הדגל — הריצה השעתית בשרת שולחת
  }
}

/** hash-sync לקח את הממתינות: מה שנדרש עד עכשיו טופל (תעודה שתונפק אחרי זה — מרימה שוב) */
export async function hashSyncTaken(plantId: string): Promise<void> {
  try {
    await write(`done:${plantId}`, await read(`want:${plantId}`));
  } catch {
    // הדגל יישאר — לכל היותר ריצה מיותרת אחת
  }
}

/** לשרת: להריץ עכשיו את hash-sync? */
export async function hashSyncWanted(plantId: string): Promise<boolean> {
  try {
    return (await read(`want:${plantId}`)) > (await read(`done:${plantId}`));
  } catch {
    return false;
  }
}
