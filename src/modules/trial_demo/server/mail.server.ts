/**
 * המיילים של מפעלי הניסיון — כולם יוצאים ב־OUT של GOLD FLOW (משתמש, 20.10.2026: "תשתמש ב־OUT של GOLD-FLOW, אל תבנה שם
 * תיקייה מיוחדת"): sendPlantMail מתיבת ה־Gmail המחוברת של המפעל הראשון שאינו מפעל ניסיון, אל המייל של הקונה בלבד,
 * בשפה שלו. למפעל הניסיון עצמו אין תיבה (send.server.ts plantBox מסרב).
 *
 * • sendTrialVerify — אישור המייל (8 הקריאות נפתחות אחריו).
 * • sendTrialLockMail / sendTrialDeleteMail — תזכורות לפני הנעילה ולפני המחיקה (trial-care.server.ts).
 * • sendTrialPasswordChanged — אחרי קביעת סיסמה מהקישור (recovery.server.ts afterPasswordReset).
 * • sendTrialMail — הבסיס; גם "שכחתי סיסמה" של קונה (recovery.server.ts sendTrialReset) עובר כאן.
 * • sendHotLeadMail — ליד חם: מייל אחד לבעלים של אות הזהב (לא לקונה), ברגע שהמפעל נעשה חם.
 *
 * לא עושה: לא שולח למנהלי אות הזהב, לא שולח ממפעל הניסיון, ולא זורק כשאין תיבה מחוברת — מחזיר false.
 */
import { getSql } from "@/lib/db";
import { sendPlantMail } from "@/lib/mes/mail/send.server";
import { publicBaseUrl } from "@/lib/mes/mail/graph";
import { readMachines, readStations, trialDay, trialDeletesAt, trialTimeZone } from "@/modules/trial_demo/rules/trial";
import { trialLangOf, trialText, type TrialLang, type TrialText } from "@/modules/trial_demo/rules/trial-text";

/** tz — אזור הזמן של המדינה שלו (התאריכים במייל) */
export type TrialContact = { plantId: string; email: string; name: string; plantName: string; lang: TrialLang; locksAt: Date; tz: string };

/** הקונה של מפעל ניסיון: מייל, שם, שם המפעל ושפה */
export async function trialContact(plantId: string): Promise<TrialContact | null> {
  const sql = await getSql();
  const row = (await sql<{ email: string; contact_name: string; plant_name: string; lang: string; locks_at: string | Date; country: string }>`
    select t.email, t.contact_name, p.name as plant_name, t.lang, t.locks_at, t.country from trial_plants t join plants p on p.id = t.plant_id where t.plant_id = ${plantId}
  `)[0];
  if (!row) return null;
  return { plantId, email: row.email, name: row.contact_name, plantName: row.plant_name, lang: trialLangOf(row.lang), locksAt: new Date(row.locks_at), tz: trialTimeZone(row.country) };
}

/** ה־OUT של GOLD FLOW: תיבת ה־Gmail המחוברת של המפעל הראשון שאינו מפעל ניסיון */
export async function trialOutPlant(): Promise<string | null> {
  const sql = await getSql();
  const out = (await sql<{ plant_id: string }>`
    select m.plant_id from mailboxes m join plants p on p.id = m.plant_id
    where m.source = 'gmail' and m.status = 'connected' and m.secret_enc <> ''
      and not exists (select 1 from trial_plants t where t.plant_id = m.plant_id)
    order by p.created_at limit 1
  `)[0];
  return out?.plant_id ?? null;
}

/** כתובת האתר לקישורים במייל: הבקשה הנוכחית (גם בתצוגה מקדימה), אחרת BETTER_AUTH_URL / כתובת האתר הקבועה */
export function trialSiteUrl(origin?: string): string {
  const base = origin || process.env.BETTER_AUTH_URL?.trim() || publicBaseUrl() || "http://localhost:8080";
  return base.replace(/\/$/, "");
}

/** מקור הבקשה הנוכחית (שרת) — אין בקשה (בדיקות, ריצה לילית) — "" */
export async function requestOrigin(): Promise<string> {
  try {
    const { getRequest } = await import("@tanstack/react-start/server");
    const url = getRequest()?.url;
    return url ? new URL(url).origin : "";
  } catch {
    return "";
  }
}

/** מייל מוכן (נושא, טקסט, HTML) מה־OUT של GOLD FLOW. false כשאין תיבה מחוברת או שהשליחה נכשלה */
export async function sendOutMail(to: string, mail: { subject: string; text: string; html: string }, why: string): Promise<boolean> {
  const out = await trialOutPlant();
  if (!out) {
    console.error(`out mail (${why}): no connected Gmail to send from`);
    return false;
  }
  try {
    await sendPlantMail(out, { to: [to], ...mail });
    return true;
  } catch (error) {
    console.error(`out mail (${why}): send failed`, error instanceof Error ? error.message : error);
    return false;
  }
}

/** מייל לקונה: פתיחה, כפתור עם קישור, והערה — בכיוון של השפה. false כשאין תיבה מחוברת או שהשליחה נכשלה */
export async function sendTrialMail(to: string, lang: TrialLang, mail: { subject: string; intro: string; link?: { url: string; label: string }; note: string }, why: string): Promise<boolean> {
  const out = await trialOutPlant();
  if (!out) {
    console.error(`trial mail (${why}): no connected Gmail to send from`);
    return false;
  }
  const text = [mail.intro, "", ...(mail.link ? [`${mail.link.label}:`, mail.link.url, ""] : []), mail.note].join("\n");
  const html = `<div dir="${lang === "he" ? "rtl" : "ltr"}" style="font-family:Arial,sans-serif;font-size:15px">
<p>${escapeHtml(mail.intro)}</p>
${mail.link ? `<p><a href="${escapeHtml(mail.link.url)}" style="background:#0f766e;color:#fff;padding:10px 16px;border-radius:8px;text-decoration:none">${escapeHtml(mail.link.label)}</a></p>` : ""}
<p style="color:#555">${escapeHtml(mail.note)}</p></div>`;
  try {
    await sendPlantMail(out, { to: [to], subject: mail.subject, text, html });
    return true;
  } catch (error) {
    console.error(`trial mail (${why}): send failed`, error instanceof Error ? error.message : error);
    return false;
  }
}

/** הקישור לאישור המייל — החלק המשותף לכל דלת של "פתיחת מפעל בעצמי" (lib/signup/signup-shared.server.ts) */
export { newVerifyToken, verifyHash } from "@/lib/signup/signup-shared.server";

export async function sendTrialVerify(c: TrialContact, token: string, origin?: string): Promise<boolean> {
  const t = trialText(c.lang);
  const url = `${trialSiteUrl(origin)}/trial/verify?token=${encodeURIComponent(token)}&lang=${c.lang}`;
  return sendTrialMail(c.email, c.lang, { subject: t.verifyMailSubject, intro: t.verifyMailIntro(c.name, c.plantName), link: { url, label: t.verifyMailLink }, note: t.verifyMailNote }, "verify");
}

export async function sendTrialLockMail(c: TrialContact, origin?: string): Promise<boolean> {
  const t = trialText(c.lang);
  const intro = t.lockMailIntro(c.name, c.plantName, trialDay(c.locksAt, c.lang, c.tz), trialDay(trialDeletesAt(c.locksAt), c.lang, c.tz));
  return sendTrialMail(c.email, c.lang, { subject: t.lockMailSubject, intro, link: openLink(t, origin), note: t.keepNote }, "lock reminder");
}

export async function sendTrialDeleteMail(c: TrialContact, origin?: string): Promise<boolean> {
  const t = trialText(c.lang);
  const intro = t.deleteMailIntro(c.name, c.plantName, trialDay(trialDeletesAt(c.locksAt), c.lang, c.tz));
  return sendTrialMail(c.email, c.lang, { subject: t.deleteMailSubject, intro, link: openLink(t, origin), note: t.keepNote }, "delete reminder");
}

export async function sendTrialPasswordChanged(c: TrialContact, origin?: string): Promise<boolean> {
  const t = trialText(c.lang);
  return sendTrialMail(c.email, c.lang, { subject: t.pwMailSubject, intro: t.pwMailIntro(c.name, c.plantName), link: openLink(t, origin), note: t.pwMailNote }, "password changed");
}

function openLink(t: TrialText, origin?: string) {
  return { url: `${trialSiteUrl(origin)}/trial`, label: t.mailOpen };
}

import { escapeHtml } from "@/lib/html-escape";
export { escapeHtml };

/**
 * ליד חם (בעלים, 24.10.2026: "לבנות מייל אלי"): ברגע שמפעל ניסיון נעשה חם — מייל אחד לבעלים של אות הזהב (מפעל הבית),
 * מה־OUT של GOLD FLOW. לא לקונה. נרשם לפני השליחה (פעם אחת גם בשתי שמירות במקביל); שליחה שנכשלה — הרישום חוזר, ונשלח בפעם הבאה.
 */
export async function sendHotLeadMail(plantId: string, why: string): Promise<boolean> {
  const sql = await getSql();
  const claimed = await sql<{ plant_id: string }>`
    update trial_plants set hot_mailed_at = now() where plant_id = ${plantId} and hot_mailed_at is null returning plant_id
  `;
  if (!claimed[0]) return false;
  const release = async () => {
    await sql`update trial_plants set hot_mailed_at = null where plant_id = ${plantId}`;
    return false;
  };
  const out = await trialOutPlant();
  if (!out) {
    console.error("hot lead mail: no connected Gmail to send from");
    return release();
  }
  const owners = (
    await sql<{ email: string }>`
      select u.email from members m join "user" u on u.id = m.user_id
      where m.plant_id = ${out} and (',' || m.roles || ',') like '%,owner,%' and u.email <> ''
    `
  ).map((r) => r.email);
  const lead = (
    await sql<{ plant_name: string; contact_name: string; email: string; country: string; readings: number; stations: string; machines: string }>`
      select p.name as plant_name, t.contact_name, t.email, t.country, t.readings, t.stations, t.machines
      from trial_plants t join plants p on p.id = t.plant_id where t.plant_id = ${plantId}
    `
  )[0];
  if (!owners.length || !lead) return release();
  const stations = Object.entries(readStations(lead.stations))
    .filter(([, on]) => on)
    .map(([id]) => id)
    .join(", ");
  const machines = readMachines(lead.machines)
    .filter((m) => m.on)
    .map((m, i) => `${m.name || `מכונה ${i + 1}`} (${m.sheet === "half" ? "חצי גיליון" : "גיליון מלא"})`)
    .join(", ");
  const link = `${trialSiteUrl(await requestOrigin())}/trial-plants`;
  const lines = [
    `ליד חם במפעל ניסיון: ${lead.plant_name}`,
    `למה: ${why}`,
    "",
    `איש קשר: ${lead.contact_name} · ${lead.email}`,
    `מדינה: ${lead.country}`,
    `מכונות: ${machines}`,
    `תחנות: ${stations}`,
    `קריאות קובץ: ${Number(lead.readings) || 0}`,
    "",
    "לוח Trial plants:",
    link,
  ];
  const html = `<div dir="rtl" style="font-family:Arial,sans-serif;font-size:15px">${lines.map((l) => (l === link ? `<p><a href="${escapeHtml(link)}">${escapeHtml(link)}</a></p>` : l ? `<p style="margin:4px 0">${escapeHtml(l)}</p>` : "<br>")).join("")}</div>`;
  try {
    await sendPlantMail(out, { to: owners, subject: `ליד חם: ${lead.plant_name} (${lead.country})`, text: lines.join("\n"), html });
    return true;
  } catch (error) {
    console.error("hot lead mail: send failed", error instanceof Error ? error.message : error);
    return release();
  }
}
