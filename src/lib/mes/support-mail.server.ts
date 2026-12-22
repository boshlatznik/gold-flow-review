/**
 * המייל לבעל הפלטפורמה על פניות תמיכה (הבעלים 9.12.2026: "אני רוצה מייל אוטומטי אלי"; הכללים: rules/support.ts planMail).
 *
 * • למי: הבעלים (תפקיד owner) של מפעל הבית — המפעל הרגיל הראשון בהתקנה (אות הזהב), הכתובת מטבלת המשתמשים. שום כתובת בקוד.
 * • מאיפה: ה־OUT של GOLD FLOW — אותה דרך כמו מיילי הניסיון ו־/start (trialOutPlant + sendPlantMail). בלי ספק מייל חדש.
 * • מתי: חמורה — מיד; רגילות — מייל אחד למפעל אחרי רבע שעה; עד 20 בשעה, ואחריהם תקציר אחד. מפעל פנימי לא מגיע לכאן בכלל
 *   (אין לו פניות — support.server.ts captureIssue).
 * • מה: מפעל, משתמש, שלב, מה קרה, סיכום השיחה עם העוזר, קישור ל־/platform/issues. הכול כבר מנוקה; נשמר ב־support_sent_log
 *   (בלי כתובת הנמען).
 * • כפילות: הפניות "נתפסות" (mailed_at) לפני השליחה; שליחה שנכשלה משחררת אותן לסיבוב הבא.
 */
import { getSql, type Sql } from "@/lib/db";
import { rolesOf } from "@/lib/mes/rules/roles";
import { planMail, redact, type MailItem, type PendingIssue, type Severity } from "@/lib/mes/rules/support";

/** מפעל הבית: המפעל הרגיל הראשון (לא ניסיון). "" — אין */
export async function platformHome(sql: Sql): Promise<string> {
  const row = await sql<{ id: string }>`
    select p.id from plants p where not exists (select 1 from trial_plants t where t.plant_id = p.id) order by p.created_at, p.id limit 1
  `;
  return row[0]?.id ?? "";
}

/** בעל הפלטפורמה: בעלים (owner) של מפעל הבית, מנהל, לא ספק */
export async function isPlatformOwner(sql: Sql, member: { userId: string; plantId: string; role: string; roles: string[]; partnerId?: string; trial?: unknown }): Promise<boolean> {
  if (member.role !== "manager" || !member.roles.includes("owner") || member.partnerId || member.trial) return false;
  return member.plantId === (await platformHome(sql));
}

/** הכתובות של בעלי מפעל הבית, מהמסד */
export async function platformOwnerEmails(sql: Sql): Promise<string[]> {
  const home = await platformHome(sql);
  if (!home) return [];
  const rows = await sql<{ email: string; roles: string; role: string; partner_id: string | null }>`
    select u.email, m.roles, m.role, m.partner_id from members m join "user" u on u.id = m.user_id where m.plant_id = ${home} order by m.user_id
  `;
  return [...new Set(rows.filter((r) => r.role === "manager" && !r.partner_id && rolesOf(r.roles).includes("owner") && /@/.test(r.email)).map((r) => r.email.trim().toLowerCase()))];
}

type IssueRow = {
  id: string;
  plant_id: string | null;
  plant_name: string | null;
  user_name: string;
  kind: string;
  severity: Severity;
  screen: string;
  step: string;
  what: string;
  ai_summary: string;
  occurrences: number;
  first_at: string | Date;
};

async function siteUrl(): Promise<string> {
  return (await import("@/lib/mes/trial-mail-hook")).outSiteUrl();
}

function issueBlock(r: IssueRow, site: string): string {
  return [
    `• ${r.severity === "high" ? "‼ " : ""}${r.kind}${r.occurrences > 1 ? ` ×${r.occurrences}` : ""} — ${redact(r.what, 400)}`,
    `  מפעל / Plant: ${redact(r.plant_name ?? "(אשף /start — לפני שהמפעל נוצר)", 80)}`,
    `  משתמש / User: ${redact(r.user_name || "—", 80)}`,
    `  מסך / Screen: ${r.screen || "—"}${r.step ? ` · שלב / step ${r.step}` : ""}`,
    r.ai_summary ? `  השיחה עם העוזר / Assistant chat:\n    ${redact(r.ai_summary, 900).replace(/\n/g, "\n    ")}` : "",
    `  ${site}/platform/issues?id=${encodeURIComponent(r.id)}`,
  ]
    .filter(Boolean)
    .join("\n");
}

/** מייל אחד: נושא + גוף, מהפניות שבו */
export function composeMail(item: MailItem, rows: IssueRow[], site: string): { subject: string; text: string } {
  const plant = redact(rows[0]?.plant_name ?? "אשף /start", 60);
  const subject =
    item.kind === "digest"
      ? `GOLD FLOW · תקציר פניות: ${rows.length} פניות נוספות בשעה האחרונה`
      : item.kind === "issue"
        ? `GOLD FLOW · פנייה דחופה · ${plant} · ${rows[0]?.kind ?? ""}`
        : `GOLD FLOW · ${rows.length} פניות · ${plant}`;
  const intro =
    item.kind === "digest"
      ? "הגעתם למכסת המיילים לשעה (20). כאן כל מה שנוסף — הכול גם ב־/platform/issues."
      : "פנייה חדשה ממפעל לקוח. הפרטים מנוקים (בלי טלפון, מייל, ת\"ז, מחיר או כתובת).";
  return { subject, text: [intro, "", ...rows.map((r) => issueBlock(r, site)), "", `${site}/platform/issues`].join("\n") };
}

/** לבדיקות ולמסך: מה יצא */
export type FlushResult = { sent: number; issues: number; skipped?: "no-owner" | "no-mailbox" };

/**
 * שולח את מה שהגיע זמנו (planMail). נקרא מיד אחרי פנייה חמורה, וב־cron (support tick). לא זורק על תקלת שליחה: הפניות
 * חוזרות לתור. מחזיר כמה מיילים יצאו.
 */
export async function flushSupportMail(opts: { sql?: Sql; now?: Date } = {}): Promise<FlushResult> {
  const sql = opts.sql ?? (await getSql());
  const now = opts.now ?? new Date();
  const nowIso = now.toISOString();
  const pendingRows = await sql<{ id: string; plant_id: string | null; user_id: string; severity: Severity; first_at: string | Date }>`
    select id, plant_id, user_id, severity, first_at from support_issues where mailed_at is null and status <> 'resolved' order by first_at, id limit 500
  `;
  if (!pendingRows.length) return { sent: 0, issues: 0 };
  const counts = (await sql<{ sent: number; digest: number }>`
    select count(*)::int as sent, count(*) filter (where kind = 'digest')::int as digest from support_sent_log
    where channel = 'mail' and at > ${nowIso}::timestamptz - interval '1 hour'
  `)[0];
  const pending: PendingIssue[] = pendingRows.map((r) => ({ id: r.id, plantKey: r.plant_id ?? `u:${r.user_id}`, severity: r.severity, firstAt: new Date(r.first_at) }));
  const items = planMail(pending, { now, sentLastHour: Number(counts?.sent ?? 0), digestLastHour: Number(counts?.digest ?? 0) > 0 });
  if (!items.length) return { sent: 0, issues: 0 };
  const to = await platformOwnerEmails(sql);
  if (!to.length) return { sent: 0, issues: 0, skipped: "no-owner" };
  const { outPlant } = await import("@/lib/mes/trial-mail-hook");
  const out = await outPlant();
  if (!out) return { sent: 0, issues: 0, skipped: "no-mailbox" };
  const { sendPlantMail } = await import("@/lib/mes/mail/send.server");
  const site = await siteUrl();
  let sent = 0;
  let issues = 0;
  for (const item of items) {
    // תופסים לפני השליחה: טיק מקביל לא ישלח את אותן פניות
    const claimed = (await sql<{ id: string }>`
      update support_issues set mailed_at = ${nowIso}::timestamptz where id = any(${item.ids}::text[]) and mailed_at is null returning id
    `).map((r) => r.id);
    if (!claimed.length) continue;
    const rows = await sql<IssueRow>`
      select i.id, i.plant_id, p.name as plant_name, i.user_name, i.kind, i.severity, i.screen, i.step, i.what, i.ai_summary, i.occurrences, i.first_at
      from support_issues i left join plants p on p.id = i.plant_id where i.id = any(${claimed}::text[]) order by i.first_at, i.id
    `;
    const mail = composeMail(item, rows, site);
    try {
      await sendPlantMail(out, { to, subject: mail.subject, text: mail.text, fromName: "GOLD FLOW · תמיכה", ref: `support-${item.kind}-${claimed[0]}` });
      await sql`
        insert into support_sent_log (channel, plant_id, issue_ids, kind, payload)
        values ('mail', ${item.kind === "digest" ? null : (rows[0]?.plant_id ?? null)}, ${claimed}::text[], ${item.kind}, ${`${mail.subject}\n\n${mail.text}`})
      `;
      sent += 1;
      issues += claimed.length;
    } catch (e) {
      console.error("[support] mail failed", e instanceof Error ? e.message : e);
      await sql`update support_issues set mailed_at = null where id = any(${claimed}::text[])`;
    }
  }
  return { sent, issues };
}

/**
 * הטיק של ה־cron: סריקת המצבים התקועים ושליחת מה שהגיע זמנו. scan = false — רק שליחה (טיק 5 הדקות, ורק כשיש מה לשלוח)
 */
export async function supportTick(opts: { scan?: boolean; now?: Date } = {}): Promise<{ stuck: number } & FlushResult> {
  if (opts.scan === false && process.env.VERCEL) {
    try {
      const { runtimeCacheAvailable } = await import("@/lib/mes/hash-sync-flag");
      if (runtimeCacheAvailable()) {
        const { getCache } = await import("@vercel/functions");
        // אין פנייה רגילה שמחכה — לא פותחים את המסד
        if (!Number(await getCache({ namespace: "gold-support" }).get("pending"))) return { stuck: 0, sent: 0, issues: 0 };
      }
    } catch {
      // לא ידוע — רצים
    }
  }
  const sql = await getSql();
  const { scanStuck } = await import("@/lib/mes/support.server");
  const stuck = opts.scan === false ? 0 : await scanStuck({ sql, now: opts.now });
  const flushed = await flushSupportMail({ sql, now: opts.now });
  if (process.env.VERCEL) {
    const left = (await sql<{ n: number }>`select count(*)::int as n from support_issues where mailed_at is null and status <> 'resolved'`)[0];
    if (!Number(left?.n ?? 0)) {
      try {
        const { getCache } = await import("@vercel/functions");
        await getCache({ namespace: "gold-support" }).delete("pending");
      } catch {
        // נשאר מסומן — הטיק הבא בודק שוב
      }
    }
  }
  return { stuck, ...flushed };
}
