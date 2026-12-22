/**
 * כניסת עובד עם שם משתמש וסיסמה, בלי אימייל — כלל אחד לדפדפן ולשרת.
 *
 * אחריות: שם משתמש תקין, והכתובת הפנימית שמתחת לו. Better Auth צריך אימייל לכל משתמש; לעובד אנחנו נותנים
 * כתובת קבועה שנגזרת משם המשתמש, בדומיין השמור .invalid שאי אפשר לשלוח אליו דואר. העובד לא רואה אותה ולא מקליד אותה.
 * כך הכניסה, הסשן והסיסמה עובדים בדיוק כמו אצל מנהל, בלי לשנות את הגדרות ההתחברות.
 * לא עושה: לא יוצר משתמש, לא בודק סיסמה ולא מתחבר — זה ב־people.ts ובמסך הכניסה.
 */

export const WORKER_DOMAIN = "workers.nativ.invalid";

/** שם משתמש כמו שנשמר ומושווה: בלי רווחים בקצוות, אותיות קטנות */
export function normalizeUsername(raw: string): string {
  return raw.trim().toLowerCase();
}

/** "" כשהשם תקין, אחרת הסבר בעברית. 2–30 תווים: אותיות (עברית או אנגלית), ספרות, נקודה, מקף, קו תחתון */
export function usernameProblem(raw: string): string {
  const name = normalizeUsername(raw);
  if (name.length < 2) return "שם משתמש צריך לפחות 2 תווים";
  if (name.length > 30) return "שם משתמש עד 30 תווים";
  if (!/^[a-z0-9֐-׿._-]+$/.test(name)) return "שם משתמש: אותיות, ספרות, נקודה, מקף או קו תחתון, בלי רווחים";
  return "";
}

/**
 * הכתובת הפנימית של עובד. שם באנגלית נשאר קריא (matan@workers.nativ.invalid);
 * שם עם עברית מקודד ל־hex, כי אימייל לא מקבל עברית (u-d79ed7aa…@workers.nativ.invalid).
 */
export function workerEmail(raw: string): string {
  const name = normalizeUsername(raw);
  const local = /^[a-z0-9._-]+$/.test(name) && !/^u-/.test(name)
    ? name
    : `u-${Array.from(new TextEncoder().encode(name), (b) => b.toString(16).padStart(2, "0")).join("")}`;
  return `${local}@${WORKER_DOMAIN}`;
}

/** האם זו כתובת פנימית של עובד (לא להציג אותה כאימייל) */
export function isWorkerEmail(email: string): boolean {
  return email.toLowerCase().endsWith(`@${WORKER_DOMAIN}`);
}

/**
 * אורך סיסמה מינימלי: עובד — 4 (אפשר 4 ספרות, קל להקליד בטאבלט ליד המכונה); מנהל — 8.
 * משתמש, 31.10.2026: "תאפשר סיסמא פשוטה לעובד. אפשר 4 מספרים"
 */
export const MIN_PASSWORD = { operator: 4, manager: 8 } as const;

/** "" כשהסיסמה באורך מספיק לתפקיד, אחרת הסבר בעברית */
export function passwordProblem(password: string, role: "operator" | "manager"): string {
  const min = MIN_PASSWORD[role];
  return password.length < min ? `סיסמה חייבת להכיל לפחות ${min} תווים` : "";
}
