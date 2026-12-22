/**
 * כללי קליטה לפי לקוח (customer-rules.ts) — הצד של המסד: פריטים שכבר ממתינים בתור.
 *
 * מייל חדש נסגר בשער (pre-rules.ts, customer_heads_up) ולא נכנס לתור. כאן הפריטים שנכנסו לפני הכלל (כמו ef007e00):
 * closeQueuedHeadsUps עובר על התור בכל משיכה של התיבה, ופריט שהוא הודעה מוקדמת של לקוח כזה נדחה על ידי המערכת, עם שורה ביומן:
 * • "כפילות – הזמנות מ.מ. נפתחו…" — רק כשיש ראיה שההזמנות נפתחו אחרי ההודעה (openedAfter).
 * • "לא הזמנה – ממתין למייל עם תעודות משלוח…" — בכל מקרה אחר. בספק — לא "כפילות".
 * דחייה של המערכת אינה נשמרת כדוגמה שלילית למסנן (learnRejected נקרא רק מדחייה של מנהל).
 *
 * לא נוגע: פריט שמנהל סימן "זו הזמנה", פריט עם קובץ שלא נקרא (אולי תעודה סרוקה), ופריט שכלל אחר חל עליו.
 */
import { getSql } from "@/lib/db";
import { logMail } from "@/lib/mes/mail/ingest";
import { signatureImage } from "@/lib/mes/mail/same-mail";
import { findPartner, isInternal, loadPartners, type PartnerBook } from "@/lib/mes/mail/partners.server";
import { hardRule } from "@/lib/mes/mail/pre-rules.server";
import { customerRuleFor, duplicateReason, headsUpQuantities, mailSender, waitingReason, type CustomerRule } from "@/lib/mes/mail/customer-rules";

/** כמה ימים אחרי ההודעה המוקדמת הזמנה שנפתחה עוד נחשבת "ההזמנות שלה" */
const OPENED_WITHIN_DAYS = 30;

type QueuedFile = { name: string; size: number };

function filesOf(attachments: string): QueuedFile[] {
  try {
    return (JSON.parse(attachments || "[]") as { name?: string; size?: number }[])
      .map((f) => ({ name: String(f.name ?? ""), size: Number(f.size) || 0 }))
      .filter((f) => !signatureImage(f));
  } catch {
    return [];
  }
}

function ruleOfMail(book: PartnerBook, from: string, body: string, extraNames: string[] = []): CustomerRule | null {
  const sender = mailSender(from, body);
  const partner = findPartner(book, { email: isInternal(sender) ? "" : sender });
  return customerRuleFor({ sender, names: [partner?.name, partner?.customerName, ...extraNames] });
}

/**
 * ההזמנות של הלקוח נפתחו אחרי ההודעה המוקדמת? מחזיר במילים מה נמצא, או "" — לא ידוע.
 * 1. הצעה מהמייל שאושרה (נפתחה ממנה הזמנה), ממייל של אותו לקוח שהגיע אחרי ההודעה ויש בו קבצים — "המייל עם תעודות המשלוח".
 * 2. הזמנה של אותו לקוח שנפתחה אחרי ההודעה, באחת הכמויות שבהודעה.
 * הזמנה אחרת של הלקוח, בלי קשר להודעה — לא ראיה.
 */
export async function openedAfter(plantId: string, rule: CustomerRule, messageId: string, quantities: number[], book: PartnerBook): Promise<string> {
  const sql = await getSql();
  const approved = await sql<{ result: string; payload: string; from_address: string; excerpt: string; attachments: string }>`
    select p.result, p.payload, m.from_address, m.excerpt, m.attachments
    from mail_proposals p join mail_messages m on m.id = p.message_id and m.plant_id = ${plantId}
      join mail_messages h on h.id = ${messageId} and h.plant_id = ${plantId}
    where p.plant_id = ${plantId} and p.kind = 'new_order' and p.status = 'approved' and m.id <> h.id
      and coalesce(m.received_at, m.created_at) > coalesce(h.received_at, h.created_at)
      and coalesce(m.received_at, m.created_at) < coalesce(h.received_at, h.created_at) + make_interval(days => ${OPENED_WITHIN_DAYS})
    order by p.decided_at
    limit 200
  `;
  for (const a of approved) {
    if (!filesOf(a.attachments).length) continue;
    let customer = "";
    try {
      customer = String((JSON.parse(a.payload || "{}") as { order?: { customer?: string } }).order?.customer ?? "");
    } catch {
      customer = "";
    }
    if (ruleOfMail(book, a.from_address, a.excerpt, [customer])?.id === rule.id) return a.result.trim() || "נפתחה הזמנה מהמייל עם תעודות המשלוח";
  }
  if (!quantities.length) return "";
  const orders = await sql<{ customer: string; job_no: string; qty_ordered: number; qty_for_wo: number; gross_qty: number }>`
    select o.customer, o.job_no, o.qty_ordered, o.qty_for_wo, o.gross_qty
    from orders o join mail_messages h on h.id = ${messageId}
    where o.plant_id = ${plantId} and not o.aux and o.cancelled_at is null
      and o.created_at > coalesce(h.received_at, h.created_at)
      and o.created_at < coalesce(h.received_at, h.created_at) + make_interval(days => ${OPENED_WITHIN_DAYS})
    order by o.created_at
    limit 500
  `;
  const jobs = orders
    .filter((o) => customerRuleFor({ names: [o.customer] })?.id === rule.id)
    .filter((o) => [o.qty_ordered, o.qty_for_wo, o.gross_qty].some((q) => quantities.includes(Number(q))))
    .map((o) => o.job_no);
  return jobs.length ? `פקע ${[...new Set(jobs)].slice(0, 4).join(", ")}` : "";
}

/**
 * הפריטים שממתינים בתור ("ממתין" / "חסום", הזמנה חדשה) שהם הודעה מוקדמת של לקוח עם כלל: נדחים על ידי המערכת, כל אחד עם שורה ביומן.
 * מחזיר כמה נדחו. mailboxId — רק התיבה הזו.
 */
export async function closeQueuedHeadsUps(plantId: string, mailboxId = ""): Promise<number> {
  const sql = await getSql();
  const rows = await sql<{ id: string; payload: string; message_id: string; mailbox_id: string; from_address: string; subject: string; excerpt: string; attachments: string }>`
    select p.id, p.payload, m.id as message_id, m.mailbox_id, m.from_address, m.subject, m.excerpt, m.attachments
    from mail_proposals p join mail_messages m on m.id = p.message_id
    where p.plant_id = ${plantId} and p.kind = 'new_order' and p.status in ('pending', 'blocked')
      and (${mailboxId} = '' or m.mailbox_id = ${mailboxId})
    order by p.created_at
    limit 300
  `;
  if (!rows.length) return 0;
  let book: PartnerBook | null = null;
  let closed = 0;
  for (const r of rows) {
    book ??= await loadPartners(plantId);
    if (!ruleOfMail(book, r.from_address, r.excerpt)) continue;
    let payload: { order?: { lines?: { qty?: string }[] } | null; gate?: { reason?: string } | null } = {};
    try {
      payload = JSON.parse(r.payload || "{}") as typeof payload;
    } catch {
      payload = {};
    }
    // מנהל סימן "זו הזמנה": אדם החליט, המערכת לא סוגרת
    if (/המנהל סימן/.test(payload.gate?.reason ?? "")) continue;
    const sender = mailSender(r.from_address, r.excerpt);
    const partner = findPartner(book, { email: isInternal(sender) ? "" : sender });
    // אותו כלל כמו בשער: כלל מדויק יותר, קובץ הזמנה, תעודה או קובץ שלא נקרא — לא נסגר כאן
    const hard = await hardRule(plantId, { subject: r.subject, body: r.excerpt, files: filesOf(r.attachments), partner, from: r.from_address });
    if (hard?.kind !== "customer_heads_up") continue;
    const rule = ruleOfMail(book, r.from_address, r.excerpt)!;
    const opened = await openedAfter(plantId, rule, r.message_id, headsUpQuantities(payload.order?.lines ?? [], r.excerpt), book);
    const reason = opened ? duplicateReason(rule, opened) : waitingReason(rule);
    const done = await sql<{ id: string }>`
      update mail_proposals set status = 'rejected', decided_by_name = 'מערכת', decided_at = now(), reason = ${reason.slice(0, 300)}
      where id = ${r.id} and status in ('pending', 'blocked')
      returning id
    `;
    if (!done.length) continue;
    await logMail(plantId, opened ? "duplicate" : "skip", `ירד מהתור (כלל לפי לקוח): ${r.subject || "(בלי נושא)"} · מ־${r.from_address} · ${reason}`, { mailboxId: r.mailbox_id, messageId: r.message_id, proposalId: r.id });
    closed += 1;
  }
  return closed;
}
