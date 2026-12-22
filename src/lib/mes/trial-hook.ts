/**
 * השקע של מפעלי הניסיון בליבה (מודול trial_demo, src/modules/trial_demo; בעלים 8.12.2026: "להעביר את זה מודול נפרד").
 * הליבה לא מייבאת מתוך המודול אלא מכאן ומ־auth/trial-user.ts (זיהוי משתמש ניסיון). כל פונקציה כאן טוענת את המודול בעצלות,
 * רק כשצריך — מפעל רגיל לא טוען אותו בכלל.
 *
 * - takeTrialReading / finishTrialReading: קריאת קובץ של מפעל ניסיון (api/order-read.ts) סופרת מול 8 הקריאות.
 * - trialHousekeepingTick: הריצה הלילית — תזכורות לפני הנעילה והמחיקה, ומחיקה 60 יום אחרי הנעילה (routes/api/control).
 * - trialOutPlant: מפעל ה־OUT של GOLD FLOW (ממנו יוצאים מיילים בלי תיבה משלהם), גם לטופס יצירת הקשר.
 * - שחזור סיסמה של קונה בניסיון: trial-recovery-hook.ts (קובץ נפרד: recovery.server נטען מהשער, ושם אסור מעגל ייבוא אל ה־API של הניסיון).
 * - trialDoorOpen: המתג של הפלטפורמה — האם נפתחים עכשיו מפעלי ניסיון חדשים (TRIAL_SIGNUP=off סוגר; מפעלים קיימים לא מושפעים).
 */
import type { Member } from "@/lib/mes/api/core";
import type { PulledOrder } from "@/lib/mes/po-read";
import { trialSignupOpen } from "@/modules/trial_demo/rules/switch";

export { isTrialUserId } from "@/lib/auth/trial-user";

/** מפעל ניסיון? (Member.trial קיים רק לקונה במפעל ניסיון) */
export const isTrialPlant = (member: { trial?: unknown } | null | undefined): boolean => Boolean(member?.trial);

/** המתג של הפלטפורמה (TRIAL_SIGNUP): האם נפתחים מפעלי ניסיון חדשים. טהור לפי הסביבה, בלי לטעון את המודול */
export const trialDoorOpen = (): boolean => trialSignupOpen(process.env.TRIAL_SIGNUP);

export async function takeTrialReading(member: Member, file: { kind: "pack" | "order"; name: string; mime: string }) {
  return (await import("@/modules/trial_demo/api")).takeTrialReading(member, file);
}

export async function finishTrialReading(plantId: string, fileId: string, pulled: PulledOrder | null): Promise<void> {
  return (await import("@/modules/trial_demo/api")).finishTrialReading(plantId, fileId, pulled);
}

export async function trialHousekeepingTick(now: Date, origin: string) {
  return (await import("@/modules/trial_demo/server/care.server")).trialHousekeeping(now, origin);
}

export async function trialOutPlant(): Promise<string | null> {
  return (await import("@/modules/trial_demo/server/mail.server")).trialOutPlant();
}

