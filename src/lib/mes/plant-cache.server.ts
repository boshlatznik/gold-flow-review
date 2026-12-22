/**
 * מטמון קצר לקריאות ייחוס ברמת המפעל (מפרט 06, Neon egress): תוצאה שנגזרת מהרבה שורות וממנה מחזיקים מעט (אינדקס, קבוצה) לא נקראת מחדש
 * בכל פתיחת מסך. 60 שניות כברירת מחדל.
 *
 * • ב־Vercel עם Runtime Cache (getCache): משותף בין מופעים; ב־Vercel בלעדיו: זיכרון של המופע. מחוץ ל־Vercel (מקומי, בדיקות) אין מטמון, כדי שמה שנכתב
 *   נראה מיד — אלא אם GF_PLANT_CACHE=1 (הבדיקה של המטמון עצמו).
 * • הערך חייב להיות JSON. כשל במטמון (קריאה / כתיבה) — קוראים ישר מהמסד; מטמון לא מפיל מסך.
 * • רק לקריאות שאי־דיוק של דקה בהן לא משנה (דגל "חוזר" ברשימה). לא לשום דבר שמנפיק, סופר מלאי או נועל.
 *
 * הפעולות עם מפתח אחד לכל מפעל. קריאה במקביל באותו מופע חולקת טעינה אחת.
 */
import { getCache } from "@vercel/functions";
import { runtimeCacheAvailable } from "@/lib/mes/hash-sync-flag";

export const REFERENCE_TTL_S = 60;

const memory = new Map<string, { until: number; json: string }>();
const pending = new Map<string, Promise<unknown>>();

export async function cachedForPlant<T>(namespace: string, plantId: string, load: () => Promise<T>, ttlS = REFERENCE_TTL_S): Promise<T> {
  const key = `${namespace}:${plantId}`;
  if (!process.env.VERCEL && process.env.GF_PLANT_CACHE !== "1") return load();
  const shared = Boolean(process.env.VERCEL) && runtimeCacheAvailable();
  try {
    if (shared) {
      const hit = await getCache({ namespace: "gold-ref" }).get(key);
      if (typeof hit === "string") return JSON.parse(hit) as T;
    } else {
      const hit = memory.get(key);
      if (hit && hit.until > Date.now()) return JSON.parse(hit.json) as T;
    }
  } catch {
    // מטמון שבור: קוראים מהמסד
  }
  const running = pending.get(key) as Promise<T> | undefined;
  if (running) return running;
  const p = (async () => {
    const value = await load();
    try {
      const json = JSON.stringify(value);
      if (shared) await getCache({ namespace: "gold-ref" }).set(key, json, { ttl: ttlS, name: namespace });
      else {
        memory.set(key, { until: Date.now() + ttlS * 1000, json });
        if (memory.size > 200) memory.delete(memory.keys().next().value as string);
      }
    } catch {
      // לא נשמר — הקריאה הבאה תטען שוב
    }
    return value;
  })().finally(() => pending.delete(key));
  pending.set(key, p);
  return p;
}

/**
 * After a write the screen must see at once (audit 2026-12, PR-7): drop the plant's key, shared or in this instance. Called by the
 * actions that change what a cached read shows. A failure is ignored: the entry still expires on its own within its TTL.
 */
export async function forgetForPlant(namespace: string, plantId: string): Promise<void> {
  const key = `${namespace}:${plantId}`;
  memory.delete(key);
  if (!process.env.VERCEL || !runtimeCacheAvailable()) return;
  try {
    await getCache({ namespace: "gold-ref" }).delete(key);
  } catch {
    // expires by itself
  }
}

/** לבדיקות */
export function clearPlantCache(): void {
  memory.clear();
}
