/**
 * תיבת ההזמנות ב־Gmail: חיבור (כתובת + App Password), בקרה, "משוך עכשיו" וניתוק. מנהל בלבד.
 * הסיסמה נבדקת מול גוגל לפני שמירה, נשמרת מוצפנת, ולא חוזרת למסך. ניתוק עוצר משיכה ולא מוחק את התור.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { MesError, obj, requireManager, requireMember, requireRole, settle, str } from "./core";
import type { Result } from "./core";

export type GmailStatus = {
  connected: boolean;
  status: "connected" | "disconnected" | "none";
  address: string;
  lastPullAt: string | null;
  /** המשיכה האחרונה שהתחברה לגוגל וקראה את התיבה (בלי — עוד לא הייתה) */
  lastOkPullAt: string | null;
  pulling: boolean;
  pulledTotal: number;
  pending: number;
  failedTotal: number;
  /** סוננו כ"לא הזמנה" (נשארו בתיבה) */
  notOrders: number;
  lastError: string;
  /** המשיכה נעצרה: יותר מ־3 שעות בלי משיכה מוצלחת בשעות העבודה (rules/mail-stale.ts) */
  stale: boolean;
  /** ה־AI של שער ההזמנות לא עונה: כמה משיכות ברצף, ממתי ומה הוא ענה. null — עונה */
  aiDown: { pulls: number; since: string; detail: string } | null;
};

async function statusOf(plantId: string): Promise<GmailStatus> {
  const sql = await getSql();
  const box = (await sql<{ id: string; address: string; status: string; last_pull_at: string | null; last_ok_pull_at: string | null; pull_started_at: string | null; pulled_total: number; failed_total: number; last_error: string }>`
    select id, address, status, last_pull_at::text as last_pull_at, last_ok_pull_at::text as last_ok_pull_at, pull_started_at::text as pull_started_at, pulled_total, failed_total, last_error
    from mailboxes where plant_id = ${plantId} and source = 'gmail' limit 1
  `)[0];
  if (!box) return { connected: false, status: "none", address: "", lastPullAt: null, lastOkPullAt: null, pulling: false, pulledTotal: 0, pending: 0, failedTotal: 0, notOrders: 0, lastError: "", stale: false, aiDown: null };
  const pending = (await sql<{ n: number }>`
    select count(*)::int as n from mail_proposals p join mail_messages m on m.id = p.message_id
    where m.mailbox_id = ${box.id} and p.status in ('pending', 'blocked')
  `)[0];
  const { intakeHealth } = await import("@/lib/mes/mail/intake-health.server");
  const health = await intakeHealth(sql, plantId);
  return {
    connected: box.status === "connected",
    status: box.status === "connected" ? "connected" : "disconnected",
    address: box.address,
    lastPullAt: box.last_pull_at,
    lastOkPullAt: box.last_ok_pull_at,
    pulling: Boolean(box.pull_started_at),
    pulledTotal: Number(box.pulled_total),
    pending: Number(pending?.n ?? 0),
    failedTotal: Number(box.failed_total),
    notOrders: Number((await sql<{ n: number }>`select count(*)::int as n from mail_messages where mailbox_id = ${box.id} and state = 'skipped'`)[0]?.n ?? 0),
    lastError: box.last_error,
    stale: Boolean(health?.stale),
    aiDown: health?.aiDown ?? null,
  };
}

export const gmailStatus = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<GmailStatus>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      return statusOf(member.plantId);
    });
  });

/** חיבור: בודקים מול גוגל, ורק אם הצליח שומרים (מוצפן). נכשל — השגיאה כמו שגוגל ניסח, ושום סיסמה לא נשמרת */
export const connectGmail = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { address: str(o.address, 200).trim().toLowerCase(), password: str(o.password, 200).replace(/\s+/g, "") };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<GmailStatus>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      requireRole(member, "owner");
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(data.address)) throw new MesError("כתובת מייל לא תקינה");
      if (data.password.length < 8) throw new MesError("חסרה סיסמת אפליקציה (16 תווים מגוגל)");
      const { testGmail } = await import("@/lib/mes/mail/gmail.server");
      const { sealSecret } = await import("@/lib/mes/mail/secret.server");
      const sql = await getSql();
      const failure = await testGmail(data.address, data.password);
      if (failure) {
        await sql`update mailboxes set last_error = ${`החיבור נכשל: ${failure}`.slice(0, 400)} where plant_id = ${member.plantId} and source = 'gmail'`;
        throw new MesError(`גוגל דחה את החיבור: ${failure}`);
      }
      const sealed = sealSecret(data.password);
      await sql`
        insert into mailboxes (id, plant_id, user_id, address, status, source, secret_enc, connected_by_name, last_test_at, last_error)
        values (${`gmail-${member.plantId}`}, ${member.plantId}, 'gmail', ${data.address}, 'connected', 'gmail', ${sealed}, ${member.displayName}, now(), '')
        on conflict (plant_id, user_id) do update
          set address = excluded.address, status = 'connected', source = 'gmail', secret_enc = excluded.secret_enc,
              connected_by_name = excluded.connected_by_name, last_test_at = now(), last_error = ''
      `;
      await sql`
        insert into mail_events (id, plant_id, mailbox_id, action, detail, user_name)
        values (${crypto.randomUUID()}, ${member.plantId}, ${`gmail-${member.plantId}`}, 'connect', ${`חוברה תיבת ההזמנות ${data.address}`}, ${member.displayName})
      `;
      // המשיכה הראשונה מגיעה עם הפנייה הבאה של הסוכן, ואולי הוא ישן עכשיו (legacy/bell.server.ts)
      const { ringLegacyAgent } = await import("@/lib/mes/legacy/bell.server");
      ringLegacyAgent(member.plantId);
      return statusOf(member.plantId);
    });
  });

/** ניתוק: המשיכה נעצרת והסיסמה נמחקת. התור ("ממתין לאישור") והקבצים נשארים */
export const disconnectGmail = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<GmailStatus>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      requireRole(member, "owner");
      const sql = await getSql();
      await sql`update mailboxes set status = 'disconnected', secret_enc = '', pull_started_at = null where plant_id = ${member.plantId} and source = 'gmail'`;
      await sql`
        insert into mail_events (id, plant_id, mailbox_id, action, detail, user_name)
        values (${crypto.randomUUID()}, ${member.plantId}, ${`gmail-${member.plantId}`}, 'disconnect', 'תיבת ההזמנות נותקה. התור נשאר', ${member.displayName})
      `;
      return statusOf(member.plantId);
    });
  });

/** "משוך עכשיו": בלי לחכות לשעה */
export const pullGmailNow = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<{ status: GmailStatus; read: number; saved: number; duplicates: number; failed: number; error: string; ran: boolean; notOrders: number; reviewed: number }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      const { pullGmail } = await import("@/lib/mes/mail/gmail.server");
      const res = await pullGmail(member.plantId, { force: true });
      return { ...res, status: await statusOf(member.plantId) };
    });
  });

export type FilteredMail = { id: string; from: string; subject: string; receivedAt: string; reason: string };

/** מה שהמסנן סימן "לא הזמנה" בשבועיים האחרונים */
export const listFilteredMail = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<FilteredMail[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      const { listFiltered } = await import("@/lib/mes/mail/gmail.server");
      return listFiltered(member.plantId);
    });
  });

/** "זו הזמנה, פספסת": דוגמה ללמידה, והמייל חוזר לתור האישור */
/* ───────────── כללי הסינון שבמסד (mail/mail-rules.server.ts) ───────────── */

export type MailRuleRow = import("@/lib/mes/mail/mail-rules.server").RuleRow;
export type MailRuleVersion = import("@/lib/mes/mail/mail-rules.server").RuleVersion;

/** הכללים של המפעל, עם כמה פעמים כל אחד תפס ומה מסומן. למי שמאשר דואר */
export const listMailRules = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<MailRuleRow[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      const { listRules } = await import("@/lib/mes/mail/mail-rules.server");
      return listRules(member.plantId);
    });
  });

/** כלל חדש, עריכה, הדלקה וכיבוי — לבעלים בלבד. כל שינוי שומר את הגרסה הקודמת ונרשם ביומן הדואר */
export const saveMailRule = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { id: str(o.id, 80), category: str(o.category, 40), signal: str(o.signal, 20), match: str(o.match, 20), pattern: str(o.pattern, 200), note: str(o.note, 300), enabled: o.enabled !== false };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<MailRuleRow>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      // עריכה, הדלקה וכיבוי של כללי סינון — בעלים בלבד (מנהל הקליטה, 22.11): כלל שגוי מסתיר הזמנות. אחרים רק רואים
      requireRole(member, "owner");
      const { saveRule } = await import("@/lib/mes/mail/mail-rules.server");
      const { logMail } = await import("@/lib/mes/mail/ingest");
      try {
        const row = await saveRule(member.plantId, member.displayName, data);
        await logMail(member.plantId, "rule", `כלל סינון #${row.no} ${data.id ? "עודכן" : "נוסף"} (גרסה ${row.version}): "${row.pattern}"${row.enabled ? "" : " — כבוי"}`, {}, member.displayName);
        return row;
      } catch (error) {
        throw new MesError(error instanceof Error ? error.message : "הכלל לא נשמר");
      }
    });
  });

/** הדלקה מחדש בלחיצה אחת של כלל כבוי — לבעלים בלבד. שורה "הופעל מחדש" בהיסטוריה, עם מי ומתי */
export const reenableMailRule = createServerFn({ method: "POST" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data: id, context }): Promise<Result<MailRuleRow>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "owner");
      const { reenableRule } = await import("@/lib/mes/mail/mail-rules.server");
      const { logMail } = await import("@/lib/mes/mail/ingest");
      try {
        const row = await reenableRule(member.plantId, member.displayName, id);
        await logMail(member.plantId, "rule", `כלל סינון #${row.no} הופעל מחדש (גרסה ${row.version}): "${row.pattern}"`, {}, member.displayName);
        return row;
      } catch (error) {
        throw new MesError(error instanceof Error ? error.message : "הכלל לא נשמר");
      }
    });
  });

/** הגרסאות הקודמות של כלל: מי שינה, מתי ומה היה */
export const mailRuleHistory = createServerFn({ method: "GET" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data: id, context }): Promise<Result<MailRuleVersion[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      const { ruleHistory } = await import("@/lib/mes/mail/mail-rules.server");
      return ruleHistory(member.plantId, id);
    });
  });

export const markMissedOrder = createServerFn({ method: "POST" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data: id, context }): Promise<Result<{ requeued: boolean; subject: string }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      const { markMissedOrder: mark } = await import("@/lib/mes/mail/gmail.server");
      try {
        return await mark(member.plantId, id, member.displayName);
      } catch (error) {
        throw new MesError(error instanceof Error ? error.message : "הסימון נכשל");
      }
    });
  });

/**
 * מזהה הקובץ: מחרוזת, או אובייקט { id } / { fileId } (כך קורא לה בוט הקליטה). עד 25.11.2026 רק מחרוזת נקראה, ואובייקט הפך ל־""
 * — "הקובץ לא נמצא" גם לקובץ שקיים.
 */
export function mailFileId(input: unknown): string {
  if (typeof input === "string") return str(input, 80);
  const o = obj(input);
  return str(o.id ?? o.fileId, 80);
}

/** קובץ שנשמר מההודעה (לצפייה במסך האישורים) */
export const mailFile = createServerFn({ method: "GET" })
  .validator((input: unknown) => mailFileId(input))
  .middleware([authMiddleware])
  .handler(async ({ data: id, context }): Promise<Result<{ name: string; mime: string; data: string }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      const sql = await getSql();
      if (!id) throw new MesError("חסר מזהה הקובץ (id)");
      const row = (await sql<{ name: string; mime: string; data: string }>`select name, mime, data from mail_files where id = ${id} and plant_id = ${member.plantId}`)[0];
      if (!row) throw new MesError("הקובץ לא נמצא");
      // למסך: base64, כמו תמיד (הקובץ עצמו עשוי להיות ב־Blob)
      const { loadMailFile } = await import("@/lib/mes/files/mail-file-store.server");
      const bytes = await loadMailFile(row.data);
      if (!bytes) throw new MesError("הקובץ לא נמצא באחסון");
      return { name: row.name, mime: row.mime, data: bytes.toString("base64") };
    });
  });
