/**
 * יומן שינויים בהגדרות הקליטה האוטומטית לחשבשבת (מצב, בדיקה לפני שליחה, מפתח לשרת): מי, מתי, מה היה ומה נהיה, ומאיזה דפדפן.
 * נכתב ל־delivery_actions (אותו יומן פעולות עם before/after, 0288; בלי טבלה חדשה), באותה טרנזקציה של השינוי — בלי רישום, אין שינוי.
 * מקרה שהוביל לזה (23.11): המצב עבר live → off → live ואי אפשר היה לדעת מי עשה.
 * לא נרשם: הערך של המפתח עצמו (רק שנוצר מפתח חדש).
 */
import { getRequest } from "@tanstack/react-start/server";
import type { Sql } from "@/lib/db";
import { logUserAction } from "@/lib/mes/delivery-actions.server";
import { fmtDateTime, fmtTime, israelYmd } from "@/lib/mes/rules/dates";

export type HashSettingAction = "hash.mode" | "hash.guard" | "hash.token";

/** ה־User-Agent של הבקשה הנוכחית ("" מחוץ לבקשה, למשל בבדיקות) */
export function requestUserAgent(): string {
  try {
    return (getRequest()?.headers.get("user-agent") ?? "").slice(0, 300);
  } catch {
    return "";
  }
}

export type HashSettingChange = { action: HashSettingAction; by: string; at: string; what: string; from: string; to: string };

/** שורה ביומן. strict: נכשל הרישום — נכשל השינוי (הקורא בתוך withTransaction) */
export async function logHashSetting(sql: Sql, member: { plantId: string; userId: string; displayName: string }, action: HashSettingAction, change: { from: string; to: string }, userAgent = requestUserAgent()): Promise<void> {
  await logUserAction(sql, member, action, { userAgent }, [], { strict: true, before: { value: change.from }, after: { value: change.to } });
}

const WHAT: Record<HashSettingAction, string> = { "hash.mode": "מצב הקליטה", "hash.guard": "הבדיקה לפני שליחה", "hash.token": "מפתח חדש לשרת" };

/** השינוי האחרון בהגדרות הקליטה (כל סוג): לשורה מתחת לתפריט המצב. היום — שעה בלבד, אחרת תאריך ושעה */
export async function lastHashSettingChange(sql: Sql, plantId: string): Promise<HashSettingChange | null> {
  const row = (
    await sql<{ actor_name: string; at: string; action: HashSettingAction; before: { value?: string } | null; after: { value?: string } | null }>`
      select actor_name, at::text as at, action, before, after from delivery_actions
      where plant_id = ${plantId} and action in ('hash.mode', 'hash.guard', 'hash.token')
      order by at desc limit 1
    `
  )[0];
  if (!row) return null;
  const today = israelYmd() === israelYmd(new Date(row.at));
  return { action: row.action, by: row.actor_name, at: today ? fmtTime(row.at) : fmtDateTime(row.at), what: WHAT[row.action] ?? row.action, from: row.before?.value ?? "", to: row.after?.value ?? "" };
}
