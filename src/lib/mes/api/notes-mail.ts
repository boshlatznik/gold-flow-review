/**
 * התעודות המסומנות במייל (בעלים 12.11.2026: "בסימון מספר תעודות משלוח, להוסיף כפתור שליחה במייל. המערכת תציג למי נשלח, ניתן להוריד או
 * להוסיף נמענים. לינק לחתימה במייל ללקוח עם התעודות. ניתן לחתום אחת אחת, או על כולן יחד"; "גם בסימון אחת בלבד").
 *
 * • notesMailInfo: לכל לקוח שבסימון — הכתובות מהכרטיס, מה עוצר כל תעודה, ומתי נשלחה בפעם האחרונה.
 * • sendNotesMail: מייל אחד ללקוח אחד, עם כל התעודות שלו כ־PDF וקישור חתימה משותף לאלה שעוד לא נחתמו (api/sign-link-batch.server).
 *   הנמענים הם מה שהלוחץ ראה וערך (להורדה או להוספה), לשליחה הזו בלבד; save — גם לכרטיס הלקוח לפעמים הבאות.
 *   כמו בתעודה אחת (api/delivery-mail): שליחה נוספת רק כשאמרו במפורש (again), ההיסטוריה נכתבת לפני השליחה בנעילה של התעודות,
 *   ושליחה שנכשלה מוחקת את מה שנכתב, כולל הקישור.
 *
 * לא עושה: לא מסמן את התעודות כהודפסו ולא משנה סטטוס. לקוחות שונים — מייל לכל אחד, והמסך שולח אותם בזה אחר זה.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction, type Sql } from "@/lib/db";
import { docLabel, heDateTime } from "@/lib/mes/rules/delivery-status";
import { MAX_NOTE_MAILS, mailsText, noteMailBlock, noteMailContent, notesMailContent, parseMails } from "@/lib/mes/rules/note-mail";
import { MesError, obj, requireMember, requireRole, settle, str, type Result } from "./core";

/** מעל זה הבקשה לא עוברת ב־Vercel (4.5MB כולל הקידוד). עמוד של תעודה: כ־300KB, אז כ־12 תעודות במייל */
const MAX_PDF_BASE64 = 4_300_000;
export const MAX_NOTES_PER_MAIL = 12;

export type NotesMailNote = { id: string; label: string; status: string; block: string; signed: boolean; last: { at: string; by: string; detail: string } | null };
export type NotesMailGroup = { customer: string; hasCard: boolean; to: string[]; general: string; lang: "he" | "en"; notes: NotesMailNote[] };
export type NotesMailInfo = { block: string; groups: NotesMailGroup[] };

type Doc = { id: string; doc_no: string; customer: string; status: string; lang: string; kind: string; pod_name: string };

async function docsOf(sql: Sql, plantId: string, ids: string[]): Promise<Doc[]> {
  const docs = await sql<Doc>`select id, doc_no, customer, status, lang, kind, pod_name from deliveries where plant_id = ${plantId} and id = any(${ids}::text[]) order by doc_no`;
  if (docs.length !== ids.length) throw new MesError("חלק מהתעודות לא נמצאו. מרעננים את המסך ובוחרים שוב");
  return docs;
}

async function cardOf(sql: Sql, plantId: string, customer: string) {
  return (await sql<{ id: string; docs_emails: string; email: string }>`select id, docs_emails, coalesce(email, '') as email from customers where plant_id = ${plantId} and name = ${customer} limit 1`)[0] ?? null;
}

async function lastMails(sql: Sql, plantId: string, ids: string[]) {
  const rows = await sql<{ delivery_id: string; detail: string; user_name: string; created_at: string }>`
    select distinct on (delivery_id) delivery_id, detail, user_name, created_at::text as created_at from delivery_events
    where plant_id = ${plantId} and delivery_id = any(${ids}::text[]) and action = 'mail' order by delivery_id, created_at desc
  `;
  return new Map(rows.map((r) => [r.delivery_id, { at: r.created_at, by: r.user_name, detail: r.detail }]));
}

const idsOf = (v: unknown) => [...new Set((Array.isArray(v) ? v : []).slice(0, 200).map((x) => str(x, 80)).filter(Boolean))];

export const notesMailInfo = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ ids: idsOf(obj(input).ids) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<NotesMailInfo>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      if (!data.ids.length) throw new MesError("לא נבחרו תעודות");
      const sql = await getSql();
      const docs = await docsOf(sql, member.plantId, data.ids);
      // "נשלחת" במייל האוטומטי שלא הסתיימה תוך 10 דקות: כשל, לא "נשלחה" (audit 10.12 #11)
      await (await import("@/lib/mes/api/note-auto-mail.server")).settleStaleAutoMail(sql, member.plantId, data.ids);
      const last = await lastMails(sql, member.plantId, data.ids);
      const { canSendPlantMail } = await import("@/lib/mes/mail/send.server");
      const block = (await canSendPlantMail(member.plantId)) ? "" : "אין תיבת מייל מחוברת לשליחה (ניהול ← תיבת הזמנות)";
      const groups: NotesMailGroup[] = [];
      for (const customer of [...new Set(docs.map((d) => d.customer))]) {
        const mine = docs.filter((d) => d.customer === customer);
        const card = await cardOf(sql, member.plantId, customer);
        groups.push({
          customer,
          hasCard: Boolean(card),
          to: parseMails(card?.docs_emails ?? "").mails,
          general: parseMails(card?.email ?? "").mails.join(", "),
          lang: mine.every((d) => d.lang === "en") ? "en" : "he",
          notes: mine.map((d) => ({ id: d.id, label: docLabel(d.doc_no), status: d.status, block: noteMailBlock(d.status, d.kind, d.doc_no), signed: d.status !== "issued" || d.pod_name !== "", last: last.get(d.id) ?? null })),
        });
      }
      return { block, groups };
    });
  });

export const sendNotesMail = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return {
      customer: str(o.customer, 200),
      ids: idsOf(o.ids),
      to: Array.isArray(o.to) ? o.to.slice(0, 50).map((v) => str(v, 200)).join(", ") : "",
      save: o.save === true,
      again: o.again === true,
      pdfs: (Array.isArray(o.pdfs) ? o.pdfs : []).slice(0, MAX_NOTES_PER_MAIL + 1).map((p) => {
        const x = obj(p);
        return { id: str(x.id, 80), pdf: typeof x.pdf === "string" ? x.pdf : "" };
      }),
    };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ sentTo: string; refused: string[]; linked: number }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      if (!data.ids.length) throw new MesError("לא נבחרו תעודות");
      if (data.ids.length > MAX_NOTES_PER_MAIL) throw new MesError(`עד ${MAX_NOTES_PER_MAIL} תעודות במייל אחד`);
      const sql = await getSql();
      const docs = await docsOf(sql, member.plantId, data.ids);
      if (docs.some((d) => d.customer !== data.customer)) throw new MesError("במייל אחד תעודות של לקוח אחד בלבד");
      const blocked = docs.map((d) => ({ d, why: noteMailBlock(d.status, d.kind, d.doc_no) })).filter((x) => x.why);
      if (blocked.length) throw new MesError(`${docLabel(blocked[0]!.d.doc_no)}: ${blocked[0]!.why}`);
      const { mails: to, bad } = parseMails(data.to);
      if (bad.length) throw new MesError(`כתובת לא תקינה: ${bad[0]}`);
      if (!to.length) throw new MesError("אין נמענים. מוסיפים לפחות כתובת אחת");
      if (to.length > MAX_NOTE_MAILS) throw new MesError(`עד ${MAX_NOTE_MAILS} נמענים`);
      // הקבצים: אחד לכל תעודה, PDF תקין, ובגודל שעובר
      const files = docs.map((d) => {
        const pdf = data.pdfs.find((p) => p.id === d.id)?.pdf ?? "";
        if (!pdf) throw new MesError(`חסר מסמך התעודה ${docLabel(d.doc_no)} (PDF)`);
        const content = Buffer.from(pdf, "base64");
        if (content.subarray(0, 5).toString("latin1") !== "%PDF-") throw new MesError(`מסמך התעודה ${docLabel(d.doc_no)} לא תקין (PDF)`);
        return { doc: d, size: pdf.length, content };
      });
      if (files.reduce((n, f) => n + f.size, 0) > MAX_PDF_BASE64) throw new MesError("הקבצים גדולים מדי למייל אחד. שולחים פחות תעודות בכל פעם");
      const card = await cardOf(sql, member.plantId, data.customer);
      if (data.save) {
        if (!card) throw new MesError(`ל${data.customer} אין כרטיס לקוח, ולכן אין לאן לשמור את הכתובות`);
        await sql`update customers set docs_emails = ${mailsText(to.join(", "))} where id = ${card.id} and plant_id = ${member.plantId}`;
      }

      const { loadDocProfile } = await import("@/lib/mes/plant-profile.server");
      const { mailBrandOf } = await import("@/lib/mes/rules/plant-profile");
      const brand = mailBrandOf(await loadDocProfile(sql, member.plantId));
      const signer = member.displayName || brand.shortHe;
      const lang = docs.every((d) => d.lang === "en") ? "en" : "he";
      const mailEvents = docs.map(() => crypto.randomUUID());
      const { createBatchLink } = await import("@/lib/mes/api/sign-link-batch.server");
      const link = await withTransaction(async (tx) => {
        await tx`select id from deliveries where id = any(${data.ids}::text[]) and plant_id = ${member.plantId} for update`;
        const before = await lastMails(tx, member.plantId, data.ids);
        if (before.size && !data.again) {
          const sent = docs.filter((d) => before.has(d.id));
          throw new MesError(`כבר נשלחו: ${sent.map((d) => `${docLabel(d.doc_no)} (${heDateTime(before.get(d.id)!.at)})`).join(", ")}`);
        }
        for (const [i, d] of docs.entries()) {
          await tx`
            insert into delivery_events (id, plant_id, delivery_id, action, detail, user_name)
            values (${mailEvents[i]!}, ${member.plantId}, ${d.id}, 'mail', ${`נשלחת במייל אל ${to.join(", ")}`.slice(0, 500)}, ${member.displayName})
          `;
        }
        return createBatchLink(tx, member.plantId, data.ids, to.join(", "), member.displayName);
      });

      let origin = "https://gold-mes.vercel.app";
      try {
        const { getRequestUrl } = await import("@tanstack/react-start/server");
        origin = getRequestUrl().origin;
      } catch {
        // מחוץ לבקשה (בדיקות) — הכתובת הקבועה
      }
      const url = link.token ? `${origin}/s/${link.token}` : "";
      const { subject, text } = notesMailContent(docs.map((d) => docLabel(d.doc_no)), data.customer, signer, lang, url, brand);
      const { sendPlantMail } = await import("@/lib/mes/mail/send.server");
      let refused: string[] = [];
      try {
        ({ rejected: refused } = await sendPlantMail(member.plantId, {
          to,
          subject,
          text,
          fromName: [signer, lang === "en" ? brand.shortEn : brand.shortHe].filter(Boolean).join(" · "),
          attachments: files.map((f) => ({ filename: noteMailContent(docLabel(f.doc.doc_no), data.customer, signer, f.doc.lang === "en" ? "en" : "he").filename, content: f.content, contentType: "application/pdf" })),
        }));
      } catch (error) {
        // לא יצא: ההיסטוריה והקישור נמחקים, כאילו לא נלחץ
        await sql`delete from delivery_events where id = any(${[...mailEvents, ...link.eventIds]}::text[]) and plant_id = ${member.plantId}`;
        if (link.hash) await sql`delete from delivery_sign_links where batch_hash = ${link.hash}`;
        throw new MesError(`השליחה נכשלה: ${error instanceof Error ? error.message : "שגיאה לא ידועה"}`);
      }
      const sentTo = to.filter((mail) => !refused.includes(mail)).join(", ");
      const many = docs.length > 1 ? ` (מייל אחד עם ${docs.length} תעודות${link.ids.length ? ", קישור חתימה משותף" : ""})` : link.ids.length ? " (עם קישור חתימה)" : "";
      const detail = `נשלחה במייל אל ${sentTo}${many}${refused.length ? ` · השרת סירב ל־${refused.join(", ")}` : ""}`;
      // המייל כבר יצא: כישלון ברישום לא נראה כמו כישלון בשליחה, כדי שלא ישלחו שוב
      try {
        await sql`update delivery_events set detail = ${detail.slice(0, 500)} where id = any(${mailEvents}::text[]) and plant_id = ${member.plantId}`;
      } catch {
        throw new MesError(`התעודות נשלחו אל ${sentTo}. לא צריך לשלוח שוב`);
      }
      return { sentTo, refused, linked: link.ids.length };
    });
  });
