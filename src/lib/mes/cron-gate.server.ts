/**
 * מתי רצה משיכת המייל בפעם האחרונה — בזיכרון הזמני של Vercel (Runtime Cache, namespace gold-cron), בלי המסד: הבדיקה "לדלג?"
 * חייבת לא לפתוח חיבור ל־Neon (מפרט 03a). בלי זיכרון זמני (מקומי, בדיקות) — לא ידוע, ואז רצים כמו קודם (נכשל פתוח).
 * הכללים: rules/cron-gate.ts.
 */
import { getCache } from "@vercel/functions";
import { runtimeCacheAvailable } from "@/lib/mes/hash-sync-flag";
import { shouldRunMailPull } from "@/lib/mes/rules/cron-gate";

const KEY = "cron:mail-pull:last";
const TTL_SECONDS = 2 * 3600;

async function lastRun(): Promise<number | null> {
  if (!process.env.VERCEL || !runtimeCacheAvailable()) return null;
  try {
    const v = Number(await getCache({ namespace: "gold-cron" }).get(KEY));
    return Number.isFinite(v) && v > 0 ? v : null;
  } catch {
    return null;
  }
}

/** { run: false } = מחוץ לשעות העבודה ורצה לפני פחות משעה: לא לייבא את המשיכה ולא לגעת במסד. mark() — אחרי שהמשיכה רצה */
export async function mailPullGate(now = new Date()): Promise<{ run: boolean; mark: () => Promise<void> }> {
  const run = shouldRunMailPull(now, await lastRun());
  const mark = async () => {
    if (!process.env.VERCEL || !runtimeCacheAvailable()) return;
    try {
      await getCache({ namespace: "gold-cron" }).set(KEY, now.getTime(), { ttl: TTL_SECONDS, name: "cron" });
    } catch {
      // בלי הסימון — הריצה הבאה לא תדלג, כמו היום
    }
  };
  return { run, mark };
}
