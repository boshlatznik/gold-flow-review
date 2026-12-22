/**
 * Vercel BotID על הדלת של מפעל הניסיון (api/trial.ts startTrial): הדפדפן מריץ אתגר בלתי נראה (botid/client/core,
 * components/trial-ui.tsx Door) ומצרף כותרות לבקשת הפתיחה; כאן השרת שואל את Vercel אם זה רובוט. רמה Basic — בחינם.
 * Deep Analysis (Pro) נדלק בלוח של Vercel: Firewall → Rules.
 *
 * • מחוץ ל־Vercel (מחשב מקומי, בדיקות) — אין BotID: לא רובוט.
 * • תקלה בבדיקה עצמה (למשל אין הקשר בקשה של Vercel) — נרשמת ב־console.error והבקשה עוברת: הדלת לא נסגרת בגלל
 *   הגדרה שגויה. ההגבלות לפי IP, המלכודת ואימות המייל לפני הקריאות נשארות.
 * • setBotCheck — לבדיקות בלבד.
 *
 * server-only: botid/server לא נשלח לדפדפן.
 */
type BotCheck = () => Promise<{ isBot: boolean }>;

let override: BotCheck | null = null;

/** בדיקות: מה BotID "עונה" (null — חזרה להתנהגות הרגילה) */
export function setBotCheck(fn: BotCheck | null): void {
  override = fn;
}

export async function isBotRequest(): Promise<boolean> {
  if (override) return (await override()).isBot;
  if (process.env.VERCEL !== "1") return false;
  try {
    const { checkBotId } = await import("botid/server");
    return (await checkBotId()).isBot;
  } catch (error) {
    console.error("botid: check failed, letting the request through", error instanceof Error ? error.message : error);
    return false;
  }
}
