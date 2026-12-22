/**
 * החלקים המשותפים של "פתיחת מפעל בעצמי" (the owner 8.12.2026): מפעל הניסיון (מודול trial_demo, `/trial`) והאשף של מפעל אמיתי (`/start`)
 * נכנסים מאותה דלת: שדות, מלכודת לרובוטים, בדיקת רובוט, הגבלות לפי IP וליום, מייל תפוס, ואישור מייל בקישור חד־פעמי.
 * כאן החלק הטהור (בדפדפן ובבדיקות); החלק שמדבר עם השרת והמסד — signup-shared.server.ts.
 *
 * כל הפונקציות מחזירות מפתח הודעה (לא טקסט): כל מי שמשתמש בהן מתרגם בעצמו (trialText לניסיון, t() לאשף).
 * לא יודעות על trial_plants או על טבלה אחרת — הטבלה והמספרים של כל דלת שלה.
 */

/** כתובת מייל סבירה (כמו בדלת של הניסיון) */
export const SIGNUP_EMAIL_RE = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;

export const SIGNUP_MIN_PASSWORD = 8;

/** שם השדה של המלכודת: אדם לא רואה אותו (display:none), רובוט ממלא */
export const SIGNUP_TRAP_FIELD = "website";

export type SignupFieldIssue = "needName" | "needEmail" | "shortPassword";

/** שם, מייל וסיסמה — לפי הסדר הזה; מחזיר את הבעיה הראשונה, או null */
export function signupFieldIssue(f: { name: string; email: string; password: string }): SignupFieldIssue | null {
  if (f.name.length < 2) return "needName";
  if (!SIGNUP_EMAIL_RE.test(f.email)) return "needEmail";
  if (f.password.length < SIGNUP_MIN_PASSWORD) return "shortPassword";
  return null;
}

export type SignupRateIssue = "tooManyHere" | "busy";

/**
 * ההגבלה: `here` = כמה נפתחו היום מאותו IP (מגובב), `total` = כמה נפתחו היום בסך הכל (שתי הספירות מהטבלה של הדלת, 24 שעות אחרונות).
 * IP ריק (אין כתובת) לא נספר כ"מכאן" — כך שאי אפשר לחסום את כולם בגלל שהכתובת לא ידועה.
 */
export function signupRateIssue(counts: { here: number; total: number }, limits: { perIpDay: number; perDay: number }): SignupRateIssue | null {
  if (Number(counts.here) >= limits.perIpDay) return "tooManyHere";
  if (Number(counts.total) >= limits.perDay) return "busy";
  return null;
}
