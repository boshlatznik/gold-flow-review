/**
 * שחזור סיסמה של קונה במפעל ניסיון (מודול trial_demo). הליבה (mail/recovery.server.ts) מזהה משתמש ניסיון ומעבירה לכאן דרך
 * lib/mes/trial-hook.ts; משתמש של מפעל רגיל לא מגיע לכאן.
 */
import { getSql } from "@/lib/db";
import { isTrialUserId } from "@/lib/auth/trial-user";
import { trialText, type TrialLang } from "@/modules/trial_demo/rules/trial-text";
import { sendTrialMail, sendTrialPasswordChanged, trialContact } from "@/modules/trial_demo/server/mail.server";
/**
 * "שכחתי סיסמה" של קונה במפעל ניסיון (משתמש, 20.10.2026: "תשתמש ב־OUT של GOLD-FLOW, אל תבנה שם תיקייה מיוחדת"):
 * למפעל הניסיון אין תיבה, ולכן הקישור יוצא ב־OUT של GOLD FLOW — sendPlantMail מתיבת ה־Gmail המחוברת של המפעל
 * (הראשון שאינו מפעל ניסיון) — אל המייל של הקונה בלבד, בשפה שלו. בלי תיקייה או תווית: נשאר ב"נשלח" כמו כל מייל של המערכת.
 */
export async function sendTrialReset(user: { id: string; email: string; name?: string | null }, url: string): Promise<void> {
  const c = await trialOfUser(user.id);
  if (!c) return;
  const t = trialText(c.lang);
  await sendTrialMail(user.email, c.lang, { subject: t.mailSubject, intro: t.mailIntro(c.name || user.name || "", c.plantName), link: { url: trialResetLink(url, c.lang), label: t.mailLink }, note: t.mailNote }, "password reset");
}

/**
 * אחרי קביעת סיסמה מהקישור (better-auth onPasswordReset, auth/server.ts). קונה במפעל ניסיון: כל ההתחברויות שלו נסגרות
 * (מי שנכנס עם הסיסמה הישנה בחוץ), ונשלח לו מייל "הסיסמה שונתה" ב־OUT של GOLD FLOW (OWASP Forgot Password).
 * משתמש של מפעל רגיל — כמו קודם, בלי שינוי (מסופונים בקומה נשארים מחוברים).
 */
export async function afterTrialPasswordReset(user: { id: string; email: string; name?: string | null }): Promise<void> {
  if (!isTrialUserId(user.id)) return;
  const sql = await getSql();
  await sql`delete from "session" where "userId" = ${user.id}`;
  const c = await trialOfUser(user.id);
  if (c) await sendTrialPasswordChanged({ ...c, email: user.email || c.email });
}

async function trialOfUser(userId: string) {
  const sql = await getSql();
  const plant = (await sql<{ plant_id: string }>`select plant_id from trial_plants where user_id = ${userId}`)[0];
  return plant ? trialContact(plant.plant_id) : null;
}

/** הקישור של better-auth, עם חזרה לעמוד הקביעה של הניסיון (בשפת הקונה) — גם כשביקש ממסך הכניסה הרגיל */
export function trialResetLink(url: string, lang: TrialLang): string {
  try {
    const u = new URL(url);
    u.searchParams.set("callbackURL", `/reset-password?trial=${lang}`);
    return u.toString();
  } catch {
    return url;
  }
}
