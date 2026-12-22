/**
 * המתג של הפלטפורמה למודול trial_demo (בעלים 8.12.2026: "להעביר את זה מודול נפרד"): האם נפתחים עכשיו מפעלי ניסיון חדשים.
 * ברירת המחדל: פתוח, בדיוק כמו לפני המתג. מפעלי ניסיון שכבר קיימים לא מושפעים — הם נפתחים, מאשרים מייל וממשיכים כרגיל; הם נעלמים
 * רק בנעילה אחרי 30 יום ובמחיקה אחרי 60 (server/care.server.ts), גם כשהמתג סגור.
 *
 * הערך: משתנה הסביבה TRIAL_SIGNUP. `off` (או 0 / false / closed / no) סוגר את פתיחת מפעלי הניסיון החדשים (startTrial מסרב בהודעה).
 * כל ערך אחר, או בלי משתנה — פתוח. טהור: מקבל את הערך, לא קורא סביבה.
 */
export const TRIAL_SIGNUP_ENV = "TRIAL_SIGNUP";

const CLOSED = new Set(["off", "0", "false", "closed", "no"]);

export function trialSignupOpen(value: string | null | undefined): boolean {
  return !CLOSED.has(String(value ?? "").trim().toLowerCase());
}
