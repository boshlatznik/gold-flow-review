/**
 * תקרת העלות היומית של ה־AI בקליטת המיילים (מיון הקליטה, שלב 3; CTO 25.11.2026). כל קריאה למודל בזמן משיכה (השער, הקוראים)
 * נספרת (ai/client.ts aiCallCount), ובסוף המשיכה נרשמת שורה ביומן הקליטה: "AI בקליטה: N קריאות · $X". המחיר לקריאה הוא הערכה
 * שמרנית — לא כל קריאה מחזירה טוקנים, ולכן לא מחשבים מהטוקנים. מעל התקרה: המיילים החדשים מחכים בתיבה עד מחר (או עד שמעלים את התקרה),
 * בלי קריאות AI; מה שכבר בתור נשאר "לבדיקה". טהור.
 *   INTAKE_AI_DAILY_USD — התקרה ליום למפעל (ברירת מחדל 5$) · INTAKE_AI_CALL_USD — ההערכה לקריאה (ברירת מחדל 0.02$)
 */
export const INTAKE_AI_DAILY_USD_DEFAULT = 5;
export const INTAKE_AI_CALL_USD_DEFAULT = 0.02;
/** הפעולה ביומן הקליטה (mail_events.action) */
export const AI_SPEND_ACTION = "ai-spend";

const positive = (raw: string | undefined, fallback: number) => {
  const n = Number(String(raw ?? "").trim());
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

export function intakeAiCap(env: Record<string, string | undefined> = process.env): { dailyUsd: number; callUsd: number } {
  return { dailyUsd: positive(env.INTAKE_AI_DAILY_USD, INTAKE_AI_DAILY_USD_DEFAULT), callUsd: positive(env.INTAKE_AI_CALL_USD, INTAKE_AI_CALL_USD_DEFAULT) };
}

/** השורה ביומן: גם לאדם וגם לחישוב (parseSpend) */
export function spendLine(calls: number, usd: number): string {
  return `AI בקליטה: ${Math.max(0, Math.floor(calls))} קריאות · $${Math.max(0, usd).toFixed(4)}`;
}

/** הסכום מהשורה ביומן. שורה אחרת — 0 */
export function parseSpend(detail: string | null | undefined): number {
  const m = /^AI בקליטה: \d+ קריאות · \$([0-9]+(?:\.[0-9]+)?)$/.exec(String(detail ?? "").trim());
  return m ? Number(m[1]) : 0;
}
