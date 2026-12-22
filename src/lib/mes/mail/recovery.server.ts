/**
 * שחזור סיסמה ממסך הכניסה: הבקשה לא נשלחת למשתמש (לעובד אין אימייל אמיתי) אלא למנהלים שסומנו "מקבל בקשות שחזור".
 * הם מקבלים קישור חד־פעמי (שעה), קובעים סיסמה חדשה ומוסרים אותה. better-auth יוצר את הקישור ובודק אותו.
 * מפעל ניסיון (קונה מבחוץ, api/trial.ts) — אחרת: הקישור נשלח לקונה עצמו, ב־OUT של GOLD FLOW, והוא קובע לעצמו;
 * אחרי הקביעה (afterPasswordReset) — ההתחברויות שלו נסגרות ומייל "הסיסמה שונתה".
 *
 * לא עושה: לא מגלה למבקש אם המשתמש קיים, ולא שולח את הסיסמה במייל.
 */
import { getSql } from "@/lib/db";
import { sendPlantMail } from "@/lib/mes/mail/send.server";
import { isWorkerEmail } from "@/lib/mes/rules/worker-login";
import { isTrialUserId } from "@/lib/auth/trial-user";
import { afterTrialPasswordReset, sendTrialRecoveryMail } from "@/lib/mes/trial-recovery-hook";
import { escapeHtml } from "@/lib/html-escape";

export async function sendRecoveryRequest(user: { id: string; email: string; name?: string | null }, url: string): Promise<void> {
  // מפעל ניסיון (קונה מבחוץ): הקישור נשלח לקונה עצמו (sendTrialReset) — לא למנהלים, בטח לא למנהלי אות הזהב
  if (isTrialUserId(user.id)) return sendTrialRecoveryMail(user, url);
  const sql = await getSql();
  const member = (await sql<{ plant_id: string; display_name: string; role: string }>`
    select plant_id, display_name, role from members where user_id = ${user.id}
  `)[0];
  if (!member) return;
  const to = (await sql<{ email: string }>`
    select u.email from members m join "user" u on u.id = m.user_id
    where m.plant_id = ${member.plant_id} and m.role = 'manager' and m.gets_recovery
  `).map((r) => r.email);
  const who = member.display_name || user.name || "משתמש";
  const login = isWorkerEmail(user.email) ? "" : ` (${user.email})`;
  if (!to.length) {
    console.error("password-recovery: no manager marked to receive recovery requests", member.plant_id);
    return;
  }
  const subject = `GOLD FLOW · בקשה לשחזור סיסמה: ${who}`;
  const text = [
    `${who}${login} ביקש/ה לשחזר סיסמה במסך הכניסה של GOLD FLOW.`,
    ``,
    `כדי לקבוע סיסמה חדשה (הקישור תקף שעה אחת ולשימוש אחד):`,
    url,
    ``,
    `אחרי הקביעה מוסרים את הסיסמה החדשה ל${who}. אם לא ביקשתם — מתעלמים מהמייל, שום דבר לא ישתנה.`,
  ].join("\n");
  const html = `<div dir="rtl" style="font-family:Arial,sans-serif;font-size:15px">
<p><b>${escapeHtml(who)}</b>${escapeHtml(login)} ביקש/ה לשחזר סיסמה במסך הכניסה של GOLD FLOW.</p>
<p><a href="${escapeHtml(url)}" style="background:#0f766e;color:#fff;padding:10px 16px;border-radius:8px;text-decoration:none">קביעת סיסמה חדשה ל${escapeHtml(who)}</a></p>
<p style="color:#555">הקישור תקף שעה אחת ולשימוש אחד. אחרי הקביעה מוסרים את הסיסמה החדשה. אם לא ביקשתם — מתעלמים, שום דבר לא ישתנה.</p></div>`;
  try {
    await sendPlantMail(member.plant_id, { to, subject, text, html });
  } catch (error) {
    console.error("password-recovery: send failed", error instanceof Error ? error.message : error);
  }
}

/**
 * אחרי קביעת סיסמה מהקישור (better-auth onPasswordReset, auth/server.ts). קונה במפעל ניסיון: ההתחברויות נסגרות והמייל "הסיסמה שונתה"
 * (מודול trial_demo, server/recovery.server.ts). משתמש של מפעל רגיל — בלי שינוי (מסופונים בקומה נשארים מחוברים).
 */
export async function afterPasswordReset(user: { id: string; email: string; name?: string | null }): Promise<void> {
  if (!isTrialUserId(user.id)) return;
  await afterTrialPasswordReset(user);
}

