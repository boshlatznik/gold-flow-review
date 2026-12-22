/**
 * מי רשאי להירשם בעצמו, ומי רשאי לקבל מפעל הדגמה (מסמך 22 §7, מתאמים 1 ו־4) — כללים טהורים (auth/server.ts, api/seed.ts, בדיקות).
 *
 * • signupDecision: באתר עם מסד אמיתי רק המשתמש הראשון נרשם בעצמו (כמו היום). NATIV_SIGNUP_CLAIM_GATED=true — "משבצת חמה" ריקה שעוד לא
 *   נתבעה: ההרשמה סגורה גם למשתמש הראשון, ו־NATIV_OPEN_SIGNUP לא פותח אותה. הבעלים נוצר רק בתביעה (מישהו שהמערכת פתחה לו), לא בהרשמה.
 *   כך מסד ריק שנחשף לאינטרנט לא הופך למפעל של הראשון שמגיע.
 * • seedAllowed: seedFloor (8 הזמנות הדגמה ו־3 פקעות, api/seed.ts) רק למפעל "internal" שאינו של משתמש מהאשף. מפעל /start לא מקבל נתוני הדגמה
 *   לעולם — לא בפתיחה, ולא אם הבעלים נכנס אחר כך ל־bootstrap.
 *
 * לא עושה: לא קורא מהמסד ולא מהסביבה (המתקשר מעביר את הערכים).
 */

export function signupDecision(f: { hasDatabaseUrl: boolean; openSignup: boolean; claimGated: boolean; users: number }): boolean {
  if (f.claimGated) return false;
  if (!f.hasDatabaseUrl || f.openSignup) return true;
  return f.users === 0;
}

/** מפעל חדש שנפתח ב־bootstrap מקבל נתוני הדגמה רק כשהוא "internal" ולמשתמש אין מסע באשף /start */
export function seedAllowed(f: { edition: string; hasJourney: boolean }): boolean {
  return f.edition === "internal" && !f.hasJourney;
}

export const claimGatedFrom = (value: string | undefined): boolean => value?.trim().toLowerCase() === "true";
