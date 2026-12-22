/**
 * שימוש בטוקנים של קריאת מודל (השדה usage בתשובה של Chat Completions, בשני המסלולים: Gateway ו־xAI ישירות).
 * טהור — נטען גם בקוד שרץ בדפדפן, ולכן בלי תלות בשרת. התוצאה נשמרת ליד אובייקט ההזמנה שנקרא (WeakMap), כדי שפונקציות
 * הקריאה לא ישנו את מה שהן מחזירות: מי שמשווה בין מודלים ושומר (compare.server.ts) שולף אותו משם.
 */
export type TokenUsage = {
  /** כל טוקני הקלט, כולל אלה שנקראו מהמטמון */
  prompt: number;
  completion: number;
  /** מתוך הקלט: כמה נקראו מהמטמון של הספק (0 — לא דווח) */
  cached: number;
};

const count = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.round(v) : null);

/** usage מתשובה (פורמט OpenAI: prompt_tokens / completion_tokens, או input_tokens / output_tokens). null — לא דווח */
export function parseUsage(raw: unknown): TokenUsage | null {
  if (!raw || typeof raw !== "object") return null;
  const u = raw as Record<string, unknown>;
  const prompt = count(u.prompt_tokens) ?? count(u.input_tokens);
  const completion = count(u.completion_tokens) ?? count(u.output_tokens);
  if (prompt === null || completion === null) return null;
  const details = (u.prompt_tokens_details ?? u.input_tokens_details) as Record<string, unknown> | undefined;
  const cached = Math.min(prompt, count(details?.cached_tokens) ?? count(u.cached_tokens) ?? 0);
  return { prompt, completion, cached };
}

const seen = new WeakMap<object, TokenUsage>();

/** מחבר את השימוש לתוצאה שנקראה */
export function rememberUsage(read: object | null | undefined, usage: TokenUsage | null): void {
  if (read && usage) seen.set(read, usage);
}

export function usageOf(read: object | null | undefined): TokenUsage | null {
  return (read && seen.get(read)) || null;
}

/** תוצאה שהועתקה (למשל אחרי מילוי תיאורים מהקובץ) לא מאבדת את השימוש */
export function carryUsage<T extends object>(from: object | null | undefined, to: T): T {
  rememberUsage(to, usageOf(from));
  return to;
}
