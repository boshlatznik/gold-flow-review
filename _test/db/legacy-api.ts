// פונקציות השרת של מודול המערכת הישנה (src/modules/legacy), לבדיקות. הליבה (@/lib/mes/api) כבר לא מייצאת אותן: מודול לא עובר דרך הליבה.
// createLegacyToken כאן מדליק קודם את המודול במפעל של המשתמש, כמו שבעלים עושה בניהול ← מודולים לפני שהוא מחבר סוכן. מפעל שכבר יש לו
// שורה (דולק או כבוי) לא משתנה: בדיקה שכיבתה את המודול נשארת כבויה.
import { raw } from "@/lib/db";
import * as real from "@/modules/legacy/api";

export * from "@/modules/legacy/api";
export * from "@/modules/legacy/api-reset";
export * from "@/modules/legacy/api-prepress";

export async function legacyOn(userId = (globalThis as { __netiv?: { userId?: string } }).__netiv?.userId ?? ""): Promise<void> {
  await raw(`insert into plant_modules (plant_id, module_id, enabled, updated_by_name) select plant_id, 'legacy', true, 'בדיקה' from members where user_id = $1 on conflict do nothing`, [userId]);
}

export const createLegacyToken = (async (...args: Parameters<typeof real.createLegacyToken>) => {
  await legacyOn();
  return real.createLegacyToken(...args);
}) as typeof real.createLegacyToken;
