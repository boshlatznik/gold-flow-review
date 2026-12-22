/**
 * משתמש של מפעל ניסיון (קונה מבחוץ): המזהה שנוצר ב־startTrial (api/trial.ts) מתחיל ב־"trial-".
 * משתמשי המפעל לא מתחילים כך (better-auth: אותיות וספרות; createOperator: UUID; פיתוח מקומי: dev-user).
 * בלי תלויות — השער (middleware.ts) בודק לפיו בכל קריאה, בלי שאילתה למסד.
 */
export const TRIAL_USER_PREFIX = "trial-";

export function isTrialUserId(userId: string | null | undefined): boolean {
  return typeof userId === "string" && userId.startsWith(TRIAL_USER_PREFIX);
}

/** סוף הניסיון: נעול לקריאה בלבד מ־locksAt (נקרא גם מ־loadMember בליבה, לכן כאן ולא במודול trial_demo) */
export function trialLocked(locksAt: string | Date, now = new Date()): boolean {
  const end = locksAt instanceof Date ? locksAt : new Date(locksAt);
  return !Number.isFinite(end.getTime()) || now.getTime() >= end.getTime();
}
