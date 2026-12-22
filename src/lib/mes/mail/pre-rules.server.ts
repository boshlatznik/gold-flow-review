/**
 * הצד של המסד לכללים הקשיחים שלפני ה־AI (mail/pre-rules.ts, תוכנית קליטת ההזמנות P1-3):
 * • hardRule — הכלל שחל על מייל: הכללים מהנושא ומהקבצים, ואז תגובה בשרשור של הזמנה שכבר יש לה פקע.
 * • ordersWithJobs — ההזמנות הקיימות עם מספר מהנושא (לא בוטלו, לא חומר עזר).
 * • knownCustomerSender — השולח הוא לקוח מוכר (לקוח בלבד / לקוח וגם ספק): נבדק לפני מסלול ספק המבלטים.
 * • regatePreview — בדיקה בלבד: אילו פריטים שממתינים בתור היו נסגרים היום בכללים. לא כותב כלום.
 *
 * לא עושה: לא מחליט על המייל (route.server.ts / gmail.server.ts), לא משנה הצעות ולא שואל AI.
 */
import { getSql } from "@/lib/db";
import { replyRecipient } from "@/lib/mes/mail/send.server";
import { signatureImage } from "@/lib/mes/mail/same-mail";
import { findPartner, isInternal, loadPartners, type Partner, type PartnerBook } from "@/lib/mes/mail/partners.server";
import { updateMarkers } from "@/lib/mes/mail/order-update";
import { ordersQuantity, replyOwnText } from "@/lib/mes/mail/approval-reply";
import { threadJob } from "@/lib/mes/mail/thread-jobs.server";
import { customerPoText, orderFileName, orderWordInSubject } from "@/lib/mes/mail/pre-rules";
import { PREPRESS_FILES_REASON } from "@/lib/mes/mail/prepress-files";
import { orderNoKeys, preRule, subjectOrderNos, threadOnExistingOrder, type ExistingOrder, type PreRule } from "@/lib/mes/mail/pre-rules";

/** הזמנות קיימות עם אחד מהמספרים (מנורמל כמו duplicates.normOrderNo): שורה לכל פקע. הזמנה שבוטלה וחומר עזר — לא */
export async function ordersWithJobs(plantId: string, orderNos: string[]): Promise<ExistingOrder[]> {
  const keys = orderNoKeys(orderNos);
  if (!keys.length) return [];
  const sql = await getSql();
  const rows = await sql<{ order_no: string; job_no: string; customer: string }>`
    select o.order_no, o.job_no, o.customer
    from orders o
    where o.plant_id = ${plantId} and not o.aux and o.cancelled_at is null and o.order_no <> ''
      and regexp_replace(lower(o.order_no), '[^a-z0-9א-ת]', '', 'g') in (select jsonb_array_elements_text(${JSON.stringify(keys)}::jsonb))
    order by o.job_no
    limit 60
  `;
  return rows.map((r) => ({ orderNo: r.order_no, jobNo: r.job_no, customer: r.customer }));
}

export type HardRuleMail = {
  subject: string;
  body: string;
  files: { name: string; size: number }[];
  texts?: string[];
  partner?: Pick<Partner, "name" | "role" | "customerName"> | null;
  /** כתובת השולח (From) כמו שהגיעה */
  from?: string;
  /** Message-ID של המיילים הקודמים בשרשור (In-Reply-To / References) */
  refs?: string[];
};

/**
 * הכלל שחל על המייל, או null — הניתוב הרגיל ממשיך.
 * תגובה בשרשור בלי קובץ הזמנה נבדקת גם מול עבודה שכבר קיימת (thread-jobs.server.ts): הזמנה שנפתחה מאותו שרשור, או פקע עם המבלט
 * שבשרשור. אישור גרפיקה מקבל את הפקע בסיבה; תגובה אחרת נסגרת כ"תגובה בשרשור" — אלא אם היא מבקשת כמות או אומרת עדכון / ביטול.
 */
export async function hardRule(plantId: string, mail: HardRuleMail): Promise<PreRule | null> {
  const fixed = await builtInRule(plantId, mail);
  // "מייל יוצא" הוא הכלל הכללי ביותר שבקוד: כלל סינון שבמסד (עם קטגוריה מדויקת) קודם לו
  if (fixed && fixed.kind !== "our_mail") return fixed;
  // כללי הסינון שבמסד (mail-rules.server.ts), אחרי הכללים הקבועים. כמו הכללים הרכים: לא חלים כשמצורף קובץ שנראה כמו הזמנת
  // רכש של לקוח — אז המייל ממשיך לניתוב הרגיל
  const names = mail.files.filter((f) => !signatureImage(f)).map((f) => f.name);
  if (customerPoText(mail.texts ?? []) || names.some(orderFileName)) return fixed;
  const { dataRule } = await import("@/lib/mes/mail/mail-rules.server");
  const hit = await dataRule(plantId, { subject: mail.subject, body: replyOwnText(mail.body), from: mail.from ?? "", fileNames: names });
  // נושא שאומר "הזמנה" נסגר רק על מסמך שלנו או של ספק (הקטגוריות שהנושא שלהן הוא הזמנה), לא על גרפיקה / סטטוס / הצעה
  if (hit && orderWordInSubject(mail.subject) && hit.category !== "our_purchase_order" && hit.category !== "supplier_document") return fixed;
  // גוף שמזמין כמות ("נא לייצר 12,000 יח׳") ליד קובץ גרפיקה / דוח / הצעה: כמו הכלל הקבוע של קדם הדפוס — ממשיך לשער
  if (hit && ordersQuantity(replyOwnText(mail.body)) && hit.category !== "our_purchase_order" && hit.category !== "supplier_document") return fixed;
  return hit ?? fixed;
}

/** הכללים הקבועים שבקוד (pre-rules.ts), עם מה שצריך מהמסד: תגובה בשרשור של עבודה שכבר קיימת */
async function builtInRule(plantId: string, mail: HardRuleMail): Promise<PreRule | null> {
  const attached = mail.files.filter((f) => !signatureImage(f));
  const names = attached.map((f) => f.name);
  const found = preRule({
    subject: mail.subject, body: mail.body, fileNames: names, texts: mail.texts ?? [], role: mail.partner?.role ?? "", from: mail.from,
    customer: mail.partner ? `${mail.partner.name} · ${mail.partner.customerName}` : "",
  });
  // כלל לפי לקוח ("רק ממייל עם תעודות משלוח", customer-rules.ts): נושא שאומר עדכון / ביטול של הזמנה קיימת לא נסגר כהודעה מוקדמת —
  // ממשיך לניתוב, ושם נבדק מול ההזמנה הקיימת (order-update.ts)
  const rule = found?.kind === "customer_heads_up" && updateMarkers(mail.subject).some((m) => m === "change" || m === "cancel") ? null : found;
  // "מייל יוצא" הוא הכלל הכללי ביותר: תגובה בשרשור של עבודה קיימת מדויקת ממנו, ולכן נבדקת קודם
  // כך גם "קובצי קדם דפוס" (prepress-files.ts): תגובה בשרשור של עבודה קיימת אומרת גם איזו פקע
  const weak = rule?.kind === "our_mail" || (rule?.kind === "graphics" && rule.reason.startsWith(PREPRESS_FILES_REASON));
  if (rule && rule.kind !== "graphics" && !weak) return rule;
  const reply = /^\s*(?:fwd?|fw|re|הועבר|השב|תשובה)\s*:/i.test(mail.subject);
  const customer = mail.partner && mail.partner.role !== "supplier" ? mail.partner.customerName || mail.partner.name : "";
  const changes = updateMarkers(mail.subject).some((m) => m === "change" || m === "cancel");
  const orderFile = customerPoText(mail.texts ?? []) || names.some(orderFileName);
  if (reply && !orderFile) {
    const known = await threadJob(plantId, { subject: mail.subject, body: mail.body, fileNames: names, refs: mail.refs, texts: mail.texts }, customer).catch(() => null);
    if (rule && !weak) return known ? { ...rule, reason: `${rule.reason} · העבודה כבר נפתחה: ${known.text}` } : rule;
    // הנושא אומר עדכון / ביטול, או שהתגובה מבקשת כמות: לא נסגר כאן — ממשיך לניתוב (ושם נבדק מול ההזמנה הקיימת)
    if (known && !changes && !ordersQuantity(replyOwnText(mail.body))) {
      return { kind: "thread_reply", docType: "other_topic", reason: `תגובה בשרשור על עבודה שכבר נפתחה: ${known.text} — לא הזמנה חדשה` };
    }
  }
  if (rule && !weak) return rule;
  const fallback = rule ?? null;
  // תגובה בשרשור: רק RE / FW בלי קובץ, ורק כשיש מספר הזמנה בנושא — אז שאילתה אחת
  if (attached.length || !reply) return fallback;
  const numbers = subjectOrderNos(mail.subject);
  if (!numbers.length) return fallback;
  // הנושא אומר עדכון / תיקון / ביטול של ההזמנה: לא נסגר כתגובה בשרשור — ממשיך לניתוב, ושם נבדק מול ההזמנה הקיימת (order-update.ts)
  if (changes) return fallback;
  return threadOnExistingOrder(mail.subject, 0, await ordersWithJobs(plantId, numbers), customer) ?? fallback;
}

/** השולח (במייל מועבר — השולח המקורי) הוא לקוח מוכר: כתובת או דומיין ברשימת הספקים והלקוחות, לא "ספק בלבד" */
export async function knownCustomerSender(plantId: string, sender: string, book?: PartnerBook): Promise<boolean> {
  if (!sender || isInternal(sender)) return false;
  const partner = findPartner(book ?? (await loadPartners(plantId)), { email: sender });
  return Boolean(partner) && partner!.role !== "supplier";
}

export type RegateRow = { id: string; status: string; from: string; subject: string; kind: string; reason: string };

/**
 * בדיקת הקבלה של P1-3, בלי לשנות כלום: הפריטים שממתינים בתור ("ממתין" / "חסום", הזמנה חדשה) עוברים שוב דרך הכללים,
 * ומוחזרים אלה שהיום לא היו נכנסים כהזמנה חדשה. בלי טקסט הקבצים (לא נקראים כאן) — רק נושא, גוף, שמות קבצים ושולח.
 */
export async function regatePreview(plantId: string): Promise<{ checked: number; wouldClose: RegateRow[] }> {
  const { newFileOnOurNote, orderConfirmation, ourOutgoingSubject } = await import("@/lib/mes/mail/route.server");
  const sql = await getSql();
  const rows = await sql<{ id: string; status: string; from_address: string; subject: string; excerpt: string; attachments: string }>`
    select p.id, p.status, m.from_address, m.subject, m.excerpt, m.attachments
    from mail_proposals p join mail_messages m on m.id = p.message_id
    where p.plant_id = ${plantId} and p.kind = 'new_order' and p.status in ('pending', 'blocked')
    order by p.created_at
    limit 1000
  `;
  const book = await loadPartners(plantId);
  const wouldClose: RegateRow[] = [];
  for (const r of rows) {
    let files: { name: string; size: number }[] = [];
    try {
      files = (JSON.parse(r.attachments || "[]") as { name?: string; size?: number }[]).map((f) => ({ name: String(f.name ?? ""), size: Number(f.size) || 0 }));
    } catch {
      files = [];
    }
    const sender = replyRecipient(r.from_address, r.excerpt);
    const partner = findPartner(book, { email: isInternal(sender) ? "" : sender });
    const outgoing = ourOutgoingSubject(r.subject);
    const found: { kind: string; reason: string } | null =
      outgoing && !newFileOnOurNote(r.subject, files)
        ? { kind: "our_document", reason: outgoing }
        : partner?.role === "supplier"
          ? { kind: "supplier", reason: `${partner.name} ברשימת הספקים — שרשור מספק לא נבדק כהזמנת לקוח` }
          : partner?.role !== "customer" && orderConfirmation(r.subject, files.map((f) => f.name))
            ? { kind: "supplier_document", reason: "אישור הזמנה של ספק לאות הזהב — לא הזמנה של לקוח" }
            : await hardRule(plantId, { subject: r.subject, body: r.excerpt, files, partner, from: r.from_address });
    if (found) wouldClose.push({ id: r.id, status: r.status, from: r.from_address, subject: r.subject, kind: found.kind, reason: found.reason });
  }
  return { checked: rows.length, wouldClose };
}
