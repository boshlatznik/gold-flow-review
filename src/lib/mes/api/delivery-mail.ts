/**
 * שליחת תעודת משלוח במייל, לכתובות שמוגדרות בכרטיס הלקוח (בעלים 4.11: "כפתור שליחה ישירה למייל שמוגדר כמייל קבלת תעודות משלוח (ניתן גם לכמה מיילים יחד)").
 *
 * • deliveryMailInfo: למי תישלח התעודה, מה עוצר, ומתי נשלחה בפעם האחרונה.
 * • saveNoteMails: שמירת הכתובות בכרטיס של לקוח התעודה, בלי לצאת מהמסך.
 * • sendDeliveryMail: שליחה מתיבת המפעל, עם התעודה כ־PDF שצויר בדפדפן. הכתובות נקראות מהכרטיס ברגע השליחה, והן חייבות להיות אלה שהוצגו
 *   ללוחץ. שליחה נוספת של אותה תעודה רק כשאמרו במפורש (again). השורה בהיסטוריה נכתבת לפני השליחה, בנעילה של התעודה, כדי ששתי לחיצות
 *   יחד לא ישלחו פעמיים. השליחה נכשלה: השורה נמחקת.
 *
 * לא עושה: לא מסמן את התעודה כהודפסה (המקור נשאר להדפסה), לא משנה סטטוס, ולא יודע אם המייל חזר מהשרת של הלקוח.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction, type Sql } from "@/lib/db";
import { docLabel, heDateTime } from "@/lib/mes/rules/delivery-status";
import { mailsProblem, mailsText, noteMailBlock, noteMailContent, parseMails, sameMails } from "@/lib/mes/rules/note-mail";
import { MesError, obj, requireMember, requireRole, settle, str, type Result } from "./core";

/** מעל זה הבקשה לא עוברת ב־Vercel (4.5MB כולל הקידוד). עמוד של תעודה: כ־300KB */
const MAX_PDF_BASE64 = 4_300_000;

export type NoteMailLast = { at: string; by: string; detail: string };

export type NoteMailInfo = {
  /** מה עוצר שליחה עכשיו. ריק = אפשר */
  block: string;
  customer: string;
  /** אין כרטיס ללקוח: אין לאן לשמור כתובות */
  hasCard: boolean;
  to: string[];
  /** "מייל למסמכים" מהכרטיס: הצעה כשעוד לא הוגדרו כתובות, לא נשלח אליו מעצמו */
  general: string;
  last: NoteMailLast | null;
};

async function noteOf(sql: Sql, plantId: string, id: string) {
  const doc = (await sql<{ id: string; doc_no: string; customer: string; status: string; lang: string; kind: string }>`select id, doc_no, customer, status, lang, kind from deliveries where id = ${id} and plant_id = ${plantId}`)[0];
  if (!doc) throw new MesError("תעודת המשלוח לא נמצאה");
  return doc;
}

async function cardOf(sql: Sql, plantId: string, customer: string) {
  return (await sql<{ id: string; docs_emails: string; email: string }>`select id, docs_emails, coalesce(email, '') as email from customers where plant_id = ${plantId} and name = ${customer} limit 1`)[0] ?? null;
}

async function lastMail(sql: Sql, plantId: string, id: string): Promise<NoteMailLast | null> {
  const row = (await sql<{ detail: string; user_name: string; created_at: string }>`
    select detail, user_name, created_at::text as created_at from delivery_events
    where delivery_id = ${id} and plant_id = ${plantId} and action = 'mail' order by created_at desc limit 1
  `)[0];
  return row ? { at: row.created_at, by: row.user_name, detail: row.detail } : null;
}

export const deliveryMailInfo = createServerFn({ method: "GET" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data: id, context }): Promise<Result<NoteMailInfo>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      const sql = await getSql();
      const doc = await noteOf(sql, member.plantId, id);
      const card = await cardOf(sql, member.plantId, doc.customer);
      // "נשלחת" במייל האוטומטי שלא הסתיימה תוך 10 דקות: כשל, לא "נשלחה" (audit 10.12 #11)
      await (await import("@/lib/mes/api/note-auto-mail.server")).settleStaleAutoMail(sql, member.plantId, [doc.id]);
      const { canSendPlantMail } = await import("@/lib/mes/mail/send.server");
      const block = noteMailBlock(doc.status, doc.kind, doc.doc_no) || ((await canSendPlantMail(member.plantId)) ? "" : "אין תיבת מייל מחוברת לשליחה (ניהול ← תיבת הזמנות)");
      return { block, customer: doc.customer, hasCard: Boolean(card), to: parseMails(card?.docs_emails ?? "").mails, general: parseMails(card?.email ?? "").mails.join(", "), last: await lastMail(sql, member.plantId, doc.id) };
    });
  });

/** הכתובות נשמרות בכרטיס של הלקוח שעל התעודה: אותו שדה כמו בכרטיס הלקוח */
export const saveNoteMails = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { id: str(o.id, 80), mails: str(o.mails, 1000) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ to: string[] }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      const problem = mailsProblem(data.mails);
      if (problem) throw new MesError(problem);
      const sql = await getSql();
      const doc = await noteOf(sql, member.plantId, data.id);
      const card = await cardOf(sql, member.plantId, doc.customer);
      if (!card) throw new MesError(`ל${doc.customer} אין כרטיס לקוח, ולכן אין לאן לשמור את הכתובות`);
      await sql`update customers set docs_emails = ${mailsText(data.mails)} where id = ${card.id} and plant_id = ${member.plantId}`;
      return { to: parseMails(data.mails).mails };
    });
  });

export const sendDeliveryMail = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return {
      id: str(o.id, 80),
      to: Array.isArray(o.to) ? o.to.slice(0, 50).map((v) => str(v, 200).toLowerCase()) : [],
      pdf: typeof o.pdf === "string" ? o.pdf : "",
      again: o.again === true,
    };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ sentTo: string; refused: string[] }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      const sql = await getSql();
      const doc = await noteOf(sql, member.plantId, data.id);
      const block = noteMailBlock(doc.status, doc.kind, doc.doc_no);
      if (block) throw new MesError(block);
      const to = parseMails((await cardOf(sql, member.plantId, doc.customer))?.docs_emails ?? "").mails;
      if (!to.length) throw new MesError(`ל${doc.customer} לא הוגדר מייל לקבלת תעודות משלוח`);
      if (!sameMails(to, data.to)) throw new MesError(`הכתובות בכרטיס של ${doc.customer} השתנו. בודקים למי תישלח ושולחים שוב`);
      if (!data.pdf) throw new MesError("חסר מסמך התעודה (PDF)");
      if (data.pdf.length > MAX_PDF_BASE64) throw new MesError("קובץ התעודה גדול מדי למייל");
      const content = Buffer.from(data.pdf, "base64");
      if (content.subarray(0, 5).toString("latin1") !== "%PDF-") throw new MesError("מסמך התעודה לא תקין (PDF)");
      const { loadDocProfile } = await import("@/lib/mes/plant-profile.server");
      const { mailBrandOf } = await import("@/lib/mes/rules/plant-profile");
      const brand = mailBrandOf(await loadDocProfile(sql, member.plantId));
      const signer = member.displayName || brand.shortHe;
      const lang = doc.lang === "en" ? "en" : "he";
      const label = docLabel(doc.doc_no);
      const { subject, text, filename } = noteMailContent(label, doc.customer, signer, lang, brand);
      const { sendPlantMail } = await import("@/lib/mes/mail/send.server");
      const eventId = crypto.randomUUID();
      await withTransaction(async (tx) => {
        await tx`select id from deliveries where id = ${doc.id} and plant_id = ${member.plantId} for update`;
        const before = await lastMail(tx, member.plantId, doc.id);
        if (before && !data.again) throw new MesError(`התעודה כבר נשלחה ב־${heDateTime(before.at)}`);
        await tx`
          insert into delivery_events (id, plant_id, delivery_id, action, detail, user_name)
          values (${eventId}, ${member.plantId}, ${doc.id}, 'mail', ${`נשלחת במייל אל ${to.join(", ")}`.slice(0, 500)}, ${member.displayName})
        `;
      });
      let refused: string[] = [];
      try {
        ({ rejected: refused } = await sendPlantMail(member.plantId, {
          to,
          subject,
          text,
          fromName: [signer, lang === "en" ? brand.shortEn : brand.shortHe].filter(Boolean).join(" · "),
          attachments: [{ filename, content, contentType: "application/pdf" }],
        }));
      } catch (error) {
        await sql`delete from delivery_events where id = ${eventId}`;
        throw new MesError(`השליחה נכשלה: ${error instanceof Error ? error.message : "שגיאה לא ידועה"}`);
      }
      const sentTo = to.filter((mail) => !refused.includes(mail)).join(", ");
      const detail = `נשלחה במייל אל ${sentTo}${refused.length ? ` · השרת סירב ל־${refused.join(", ")}` : ""}`;
      // המייל כבר יצא: כישלון ברישום לא נראה כמו כישלון בשליחה, כדי שלא ישלחו שוב
      try {
        await sql`update delivery_events set detail = ${detail.slice(0, 500)} where id = ${eventId}`;
      } catch {
        throw new MesError(`התעודה נשלחה אל ${sentTo}. לא צריך לשלוח שוב`);
      }
      return { sentTo, refused };
    });
  });
