/**
 * כל כמה שניות סוכן ההדפסה שואל את האתר אם יש עבודה.
 *
 * עד 14.10.2026 הסוכן שאל כל 2 שניות, יום ולילה: כ־43,000 פניות ביממה, והמסד (Neon) לא נרדם אף פעם —
 * מכסת החודש נגמרה אחרי 11 יום והאתר נפל. עכשיו האתר אומר לסוכן כמה לחכות:
 *   • הסוכן הזה הדפיס (שלט או מדבקה) בשתי הדקות האחרונות — 2 שניות: מדפיסים עכשיו, ברצף
 *     (משתמש, 18.10.2026: "צריך לבדוק רק אם מישהו מדפיס בפועל, אחרת זה מעמיס". קודם — כל הדפסה במפעל
 *     ב־10 הדקות האחרונות, וביום עבודה שני הסוכנים שאלו כל 2 שניות כמעט כל היום: ~3,600 פניות בשעה)
 *   • עובד פתח עכשיו חלון שמדפיס (תווית מיכל, משטח; עד שתי דקות) — גם 2 שניות: ההדפסה הראשונה לא מחכה עד 10
 *     (בעלים 3.11: "יש איטיות בהדפסה של המדבקות")
 *   • שעות עבודה (א׳–ה׳ 05:00–23:00, ו׳ 05:00–15:00, שעון ישראל) — 10 שניות (משתמש, 19.10.2026: חריגה ממכסת
 *     Vercel — הסוכן היה רוב הפניות. השלט הראשון אחרי הפסקה עד 10 שניות; ברצף הדפסות — 2 שניות כמו קודם)
 *   • מחוץ לשעות העבודה — 330 שניות (בעלים, 25.10.2026: "האם אפשר לחזור למודל חינמי"). Neon נרדם אחרי
 *     5 דקות בלי פנייה; כשהסוכנים שאלו כל דקה המסד היה ער כל לילה וכל שבת. עכשיו הם שואלים כל 5.5 דקות,
 *     ומתעוררים בדיוק בתחילת שעות העבודה (`secondsToWork`). השלט הראשון בלילה מחכה עד 5.5 דקות;
 *     ברצף הדפסות — 2 שניות כמו ביום.
 *   • "מחובר" (`agentOnlineMinutes`): ביום 3 דקות, בלילה 8 — אחרת סוכן תקין נראה מנותק בין פנייה לפנייה
 *     והגיבוי היה לוקח עבודות.
 *
 * לא עושה: לא קורא למסד — רק מחשב.
 */

export const AGENT_WAIT = { busy: 2, work: 10, idle: 330 } as const;

/** גרסת סוכן ההדפסה העדכנית (public/print-agent/netiv-print-agent.ps1). סוכן בגרסה אחרת מסומן "ישן" בניהול */
export const AGENT_VERSION = "1.7.0";
export const BUSY_SECONDS = 2 * 60;

/** שעה ויום בשבוע בשעון ישראל (גם כשהשרת רץ ב־UTC) */
function israelClock(now: Date): { day: number; hour: number } {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Jerusalem", weekday: "short", hour: "numeric", hourCycle: "h23" }).formatToParts(now);
  const weekday = parts.find((p) => p.type === "weekday")?.value ?? "Sun";
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? 0);
  return { day: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(weekday), hour };
}

export function isWorkTime(now: Date): boolean {
  const { day, hour } = israelClock(now);
  if (day >= 0 && day <= 4) return hour >= 5 && hour < 23;
  if (day === 5) return hour >= 5 && hour < 15;
  return false;
}

/** כמה שניות לחכות עד הפנייה הבאה. sinceLastJob: לפני כמה שניות הסוכן הזה לקח עבודת הדפסה (null — אף פעם). awake: עובד פתח עכשיו חלון שמדפיס */
export function agentWait(now: Date, sinceLastJob: number | null, awake = false): number {
  if (awake) return AGENT_WAIT.busy;
  if (sinceLastJob != null && Number.isFinite(sinceLastJob) && sinceLastJob < BUSY_SECONDS) return AGENT_WAIT.busy;
  if (isWorkTime(now)) return AGENT_WAIT.work;
  return Math.min(AGENT_WAIT.idle, secondsToWork(now) ?? AGENT_WAIT.idle);
}

/** כמה שניות עד שמתחילות שעות העבודה, אם זה בתוך ההמתנה של הלילה (אחרת null). לפחות 10 שניות */
export function secondsToWork(now: Date): number | null {
  for (let s = 60; s <= AGENT_WAIT.idle; s += 60) {
    if (isWorkTime(new Date(now.getTime() + s * 1000))) {
      // תחילת השעה העגולה: מחשבים לפי הדקות שעברו בשעה הנוכחית
      const intoHour = now.getUTCMinutes() * 60 + now.getUTCSeconds();
      return Math.max(10, 3600 - intoHour);
    }
  }
  return null;
}

/** כמה דקות בלי פנייה סוכן עדיין "מחובר": ביום 3, בלילה 8 (ההמתנה בלילה 5.5 דקות) */
export function agentOnlineMinutes(now: Date): number {
  return isWorkTime(now) ? 3 : 8;
}

/** אותו חלון כ־interval של Postgres, לשאילתות last_seen */
export function agentOnlineInterval(now: Date): string {
  return `${agentOnlineMinutes(now)} minutes`;
}
