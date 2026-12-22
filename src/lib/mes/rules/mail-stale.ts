/**
 * תיבת הזמנות מחוברת שלא נמשכה בהצלחה זמן רב (18.11.2026: לא נקלט כלום מ־7.11 12:42 ואף אחד לא ידע).
 * בשעות העבודה (ראשון–חמישי 07:00–19:00, שישי 07:00–13:00 שעון ישראל) ויותר מ־MAIL_STALE_HOURS שעות מהמשיכה המוצלחת האחרונה — משימה לבעלים.
 *
 * לא עושה: לא קורא למסד — רק מחשב. ההתראה עצמה: mail/stale-alert.server.ts.
 */
import { minuteInIsrael } from "./dates";

/** כמה שעות בלי משיכה מוצלחת עד ההתראה */
export const MAIL_STALE_HOURS = 2;
/** שעות העבודה של ההתראה: ראשון (0) עד חמישי (4), 07:00 עד 19:00 */
export const MAIL_STALE_WINDOW = { firstDay: 0, lastDay: 4, from: 7 * 60, to: 19 * 60 } as const;
/** שישי (5): 07:00 עד 13:00 (הנהלת הקליטה, 22.11.2026). שבת — אף פעם */
export const MAIL_STALE_FRIDAY = { day: 5, from: 7 * 60, to: 13 * 60 } as const;

function israelWeekday(at: Date): number {
  const name = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Jerusalem", weekday: "short" }).format(at);
  return ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(name);
}

/** עכשיו בתוך שעות ההתראה */
export function inMailAlertHours(now: Date): boolean {
  const day = israelWeekday(now);
  const minute = minuteInIsrael(now);
  if (day === MAIL_STALE_FRIDAY.day) return minute >= MAIL_STALE_FRIDAY.from && minute < MAIL_STALE_FRIDAY.to;
  return day >= MAIL_STALE_WINDOW.firstDay && day <= MAIL_STALE_WINDOW.lastDay && minute >= MAIL_STALE_WINDOW.from && minute < MAIL_STALE_WINDOW.to;
}

/**
 * תיבה מחוברת שהמשיכה בה נעצרה. lastOk: המשיכה המוצלחת האחרונה; בלי — מאז שחוברה (connectedAt).
 * מחוץ לשעות ההתראה: לא נעצרה (גם אם עבר זמן), כדי שלא תיפתח משימה בלילה או בשבת.
 */
export function mailPullStale(now: Date, lastOk: Date | null, connectedAt: Date | null): boolean {
  if (!inMailAlertHours(now)) return false;
  const since = lastOk ?? connectedAt;
  if (!since) return true;
  return now.getTime() - since.getTime() > MAIL_STALE_HOURS * 3_600_000;
}

/** התיבה חזרה: יש משיכה מוצלחת בתוך החלון (בכל שעה) */
export function mailPullHealthy(now: Date, lastOk: Date | null): boolean {
  return Boolean(lastOk) && now.getTime() - lastOk!.getTime() <= MAIL_STALE_HOURS * 3_600_000;
}

/** איש ה־IT לשעבר המשיכה המוצלחת האחרונה, לשורה במסך ("לפני 25 דקות" / "לפני 3 שעות" / "לפני 2 ימים"). null — עוד לא הייתה */
export function pullAge(now: Date, lastOk: Date | null): { unit: "min" | "hour" | "day"; n: number } | null {
  if (!lastOk) return null;
  const minutes = Math.max(0, Math.round((now.getTime() - lastOk.getTime()) / 60_000));
  if (minutes < 60) return { unit: "min", n: minutes };
  if (minutes < 48 * 60) return { unit: "hour", n: Math.floor(minutes / 60) };
  return { unit: "day", n: Math.floor(minutes / (24 * 60)) };
}
