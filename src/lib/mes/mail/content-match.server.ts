/**
 * אותה הזמנה בלי אותו מספר, ומה שנסגר לבד ככפילות (content-match.ts): הטעינה מהמסד, והסריקה של מה שכבר ממתין בתור.
 *
 * contentKnown — להזמנה מהמייל שהמספר שלה לא נמצא אצלנו: פקעות של אותו לקוח, שנפתחו סביב המייל, בלי מספר הזמנה אחר בשדה
 *   "הזמנת לקוח", ובאותם פריטים / מבלט וכמויות. "כבר נפתחה"; ודאי — כשהטקסט שם מפנה למייל הזה.
 * closeSureDuplicates — פריטים שכבר ממתינים בתור (נכנסו לפני שהפקע נפתחה ידנית, או לפני הכלל): כפילות ודאית נסגרת לבד,
 *   עם שורה ביומן. מה שמנהל שחרר ("הזמנה חדשה בכל זאת") או סימן "זו הזמנה" — לא נוגעים.
 *
 * לא עושה: לא פותח, לא משנה ולא מבטל שום הזמנה. רק מסמן את הפריט שבתור.
 */
import { getSql } from "@/lib/db";
import { contentUpdate, duplicateReason, hasOrderNumber, lineDies, mailRef, refMatches, sameContent, sharesItem, sureDuplicate, type DocItem, type JobItem, type RefMail } from "@/lib/mes/mail/content-match";
import type { KnownJob, OrderUpdate } from "@/lib/mes/mail/order-update";
import { knownOrder, withoutAux } from "@/lib/mes/mail/order-update.server";
import { customerJobs, dieOf, screenOf, type JobRow } from "@/lib/mes/mail/thread-jobs.server";
import { replyRecipient } from "@/lib/mes/mail/send.server";
import type { PulledOrder } from "@/lib/mes/po-read";
import { israelYmd } from "@/lib/mes/rules/dates";

export type ContentMail = {
  at: Date | null;
  from: string;
  fromName: string;
  subject: string;
  body: string;
  /** שכבת הטקסט של הקבצים, למבלט שנכתב רק בקובץ */
  texts?: string[];
};

const num = (v: unknown) => Number(String(v ?? "").replace(/[,\s]/g, "")) || 0;
const DAY = 86_400_000;

/** מועדים ושמות מכותרות של מייל שהועבר ("From:", "Sent:", "מאת:", "נשלח:") */
function forwarded(body: string): { dates: Date[]; people: string[] } {
  const dates: Date[] = [];
  const people: string[] = [];
  for (const raw of String(body ?? "").split(/\r?\n/).slice(0, 200)) {
    const line = raw.replace(/^[>\s*]+/, "");
    const who = /^(?:from|מאת)\s*:\s*(.+)$/i.exec(line);
    if (who) people.push(who[1]!.replace(/[<>"]/g, " "));
    const when = /^(?:sent|date|נשלח|תאריך)\s*:\s*(.+)$/i.exec(line);
    if (!when) continue;
    const parsed = new Date(when[1]!);
    if (!Number.isNaN(parsed.getTime())) dates.push(parsed);
    const dmy = /(\d{1,2})[./](\d{1,2})[./](\d{4})/.exec(when[1]!);
    if (dmy) dates.push(new Date(Date.UTC(Number(dmy[3]), Number(dmy[2]) - 1, Number(dmy[1]), 10)));
  }
  return { dates: dates.slice(0, 6), people: people.slice(0, 6) };
}

function refMail(mail: ContentMail): RefMail {
  const fw = forwarded(mail.body);
  return { dates: [mail.at, ...fw.dates], people: [mail.from, mail.fromName, replyRecipient(mail.from, mail.body), ...fw.people] };
}

const none = { known: null as OrderUpdate | null, note: "" };

export async function contentKnown(plantId: string, order: PulledOrder | null, mail: ContentMail, preload?: JobRow[]): Promise<{ known: OrderUpdate | null; note: string }> {
  if (!order || !order.customer.trim() || !order.lines.length) return none;
  const lines = await withoutAux(plantId, order.lines);
  const doc: DocItem[] = lines.map((l) => ({ itemCode: String(l.itemCode ?? ""), qty: num(l.qty), dies: lineDies(l.itemCode, l.description, l.details) })).filter((l) => l.qty > 0);
  if (!doc.length) return none;
  const mailDies = lineDies(mail.subject, mail.body, order.notes, ...(mail.texts ?? []));
  const who = refMail(mail);
  const anchor = mail.at && !Number.isNaN(mail.at.getTime()) ? mail.at.getTime() : Date.now() - 30 * DAY;
  // נפתחו סביב המייל: לא יותר מיומיים לפניו (הפרשי שעון ותיבות), ולא מייל ישן מדי
  const from = israelYmd(new Date(Math.max(anchor - 2 * DAY, Date.now() - 90 * DAY)));
  const rows = (preload ?? (await customerJobs(plantId, [order.customer]))).filter(
    (r) => !hasOrderNumber(r.order_no) && String(r.opened_on ?? "") >= from && screenOf(r) !== "done",
  );
  if (!rows.length) return none;
  // כל "הזמנה" ידנית: אותו טקסט בשדה הזמנת לקוח; בלי טקסט — אותו יום פתיחה
  const groups = new Map<string, JobRow[]>();
  for (const r of rows) {
    const k = r.order_no.trim() ? `t:${r.order_no.trim().toLowerCase()}` : `d:${r.opened_on ?? ""}`;
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  let best: { rows: JobRow[]; hits: { jobNo: string; by: "item" | "die" }[]; ref: "date" | "name" | "" } | null = null;
  let hint = "";
  for (const group of groups.values()) {
    const jobs: JobItem[] = group.map((r) => ({ jobNo: r.job_no, itemCode: String(r.item_code ?? ""), qty: Number(r.qty_ordered ?? 0), dies: dieOf(r) }));
    const ref = refMatches(mailRef(group[0]!.order_no), who);
    const hits = sameContent(doc, jobs, mailDies);
    if (!hits) {
      // הטקסט מפנה למייל הזה ויש פריט משותף, אבל השורות לא זהות (כמות אחרת, שורה חסרה): רמז בלבד
      if (ref && !hint && sharesItem(doc, jobs)) hint = `${group.length === 1 ? "פקע" : "פקעות"} ${group.map((r) => r.job_no).sort().slice(0, 6).join(", ")} נפתחו עם "${group[0]!.order_no.trim()}" בשדה הזמנת לקוח — אולי אותה הזמנה (הפריטים או הכמויות לא זהים): לבדוק`;
      continue;
    }
    if (!best || (ref && !best.ref)) best = { rows: group, hits, ref };
  }
  if (!best) return { known: null, note: hint };
  const byJob = new Map(best.rows.map((r) => [r.job_no, r]));
  const jobs: KnownJob[] = best.hits.map((h) => {
    const r = byJob.get(h.jobNo)!;
    return { jobNo: r.job_no, screen: screenOf(r), itemCode: String(r.item_code ?? ""), qty: Number(r.qty_ordered ?? 0) };
  });
  const dies = [...new Set(best.hits.flatMap((h) => dieOf(byJob.get(h.jobNo)!)))].filter((d) => /\d{4,}/.test(d));
  return {
    known: contentUpdate({ orderNo: best.rows[0]!.order_no, customer: best.rows[0]!.customer, jobs, byDie: best.hits.some((h) => h.by === "die"), ref: best.ref, dies, more: best.rows.length - best.hits.length }),
    note: "",
  };
}

type Pending = { id: string; kind: string; payload: string; message_id: string; mailbox_id: string; from_address: string; from_name: string; subject: string; excerpt: string; received_at: string | null };
type Stored = { autoDuplicate?: boolean; duplicates?: unknown[]; order?: PulledOrder | null; update?: OrderUpdate; dupReleased?: boolean; file?: string; gate?: { reason?: string } };

/** המתג של המפעל (plants.intake_auto_close_duplicates), כבוי כברירת מחדל: רק הבעלים מדליק */
export async function autoCloseOn(plantId: string): Promise<boolean> {
  const sql = await getSql();
  return Boolean((await sql<{ on: boolean }>`select intake_auto_close_duplicates as on from plants where id = ${plantId}`)[0]?.on);
}

export async function setAutoClose(plantId: string, on: boolean): Promise<boolean> {
  const sql = await getSql();
  await sql`update plants set intake_auto_close_duplicates = ${on} where id = ${plantId}`;
  return on;
}

/**
 * סוגר פריט כפילות ודאית: נדחה על ידי המערכת, עם הסיבה והפקעות, ושורה ביומן. false — מישהו כבר טיפל בו.
 * opts (מיון הקליטה במצב פעיל, triage-act.server.ts): סיבה בנוסח של הבוט, מי סגר, ואילו סטטוסים (גם "חסום").
 * הסוג שהיה נשמר (payload.kindBefore), כדי ש"החזר לתור" יחזיר אותו.
 */
export async function closeAsDuplicate(plantId: string, proposalId: string, update: OrderUpdate, opts: { reason?: string; by?: string; statuses?: string[] } = {}): Promise<boolean> {
  const sql = await getSql();
  const statuses = JSON.stringify(opts.statuses?.length ? opts.statuses : ["pending"]);
  const by = opts.by ?? "מערכת";
  const row = (await sql<{ payload: string; message_id: string; mailbox_id: string; kind: string }>`
    select p.payload, p.message_id, m.mailbox_id, p.kind from mail_proposals p join mail_messages m on m.id = p.message_id
    where p.id = ${proposalId} and p.plant_id = ${plantId} and p.status in (select jsonb_array_elements_text(${statuses}::jsonb))
  `)[0];
  if (!row) return false;
  let payload: Stored = {};
  try {
    payload = JSON.parse(row.payload || "{}") as Stored;
  } catch {
    payload = {};
  }
  const reason = (opts.reason ?? duplicateReason(update)).slice(0, 300);
  const done = await sql<{ id: string }>`
    update mail_proposals set status = 'rejected', kind = 'already_open', decided_by_name = ${by}, decided_at = now(), reason = ${reason},
           summary = ${update.summary.slice(0, 600)}, payload = ${JSON.stringify({ ...payload, update, duplicates: [], autoDuplicate: true, kindBefore: row.kind })}
    where id = ${proposalId} and plant_id = ${plantId} and status in (select jsonb_array_elements_text(${statuses}::jsonb)) returning id
  `;
  if (!done[0]) return false;
  await sql`
    insert into mail_events (id, plant_id, mailbox_id, message_id, proposal_id, action, detail, user_name)
    values (${crypto.randomUUID()}, ${plantId}, ${row.mailbox_id}, ${row.message_id}, ${proposalId}, 'duplicate', ${`נסגר לבד — ${reason}`.slice(0, 600)}, ${by})
  `;
  // לולאת הלמידה (מתג, כבוי כברירת מחדל): מה שהקורא נתן מול ההזמנה שנפתחה ביד. רק מתעד, אחרי שההחלטה נעשתה
  const { captureManualMatch } = await import("@/lib/mes/mail/learning-capture.server");
  await captureManualMatch(plantId, proposalId, update.jobs.map((j) => j.jobNo), "auto-match", by);
  return true;
}

/**
 * מה שממתין בתור וכבר ודאי שהוא כפילות: "כבר נפתחה" באותו מספר ובאותן שורות, או הזמנה שהפקעות שלה נפתחו ידנית מאז
 * (אותו מספר, או לפי התוכן עם הפניה למייל). עד 40 פריטים מ־30 הימים האחרונים בכל משיכה.
 */
export async function closeSureDuplicates(plantId: string, mailboxId = ""): Promise<number> {
  if (!(await autoCloseOn(plantId))) return 0;
  const sql = await getSql();
  const rows = await sql<Pending>`
    select p.id, p.kind, p.payload, m.id as message_id, m.mailbox_id, m.from_address, m.from_name, m.subject, m.excerpt, m.received_at::text as received_at
    from mail_proposals p join mail_messages m on m.id = p.message_id
    where p.plant_id = ${plantId} and p.status = 'pending' and p.kind in ('already_open', 'new_order')
      and (${mailboxId} = '' or m.mailbox_id = ${mailboxId}) and p.created_at > now() - interval '30 days'
    order by p.created_at desc
    limit 40
  `;
  let closed = 0;
  const jobsOf = new Map<string, JobRow[]>();
  for (const r of rows) {
    let payload: Stored = {};
    try {
      payload = JSON.parse(r.payload || "{}") as Stored;
    } catch {
      continue;
    }
    const order = payload.order ?? null;
    // מנהל כבר אמר "הזמנה חדשה בכל זאת" / "זו הזמנה": ההחלטה שלו
    if (!order || payload.dupReleased || /^המנהל סימן/.test(String(payload.gate?.reason ?? ""))) continue;
    try {
      let update = r.kind === "already_open" ? (payload.update ?? null) : await knownOrder(plantId, order, { subject: r.subject, file: payload.file ?? "", skipProposalId: r.id });
      if (!update && r.kind === "new_order" && order.customer.trim()) {
        const name = order.customer.trim();
        if (!jobsOf.has(name)) jobsOf.set(name, await customerJobs(plantId, [name]));
        const mail: ContentMail = { at: r.received_at ? new Date(r.received_at) : null, from: r.from_address, fromName: r.from_name, subject: r.subject, body: r.excerpt };
        update = (await contentKnown(plantId, order, mail, jobsOf.get(name))).known;
      }
      if (update && sureDuplicate(update, order) && (await closeAsDuplicate(plantId, r.id, update))) closed += 1;
    } catch (error) {
      console.error(`duplicate sweep failed for ${r.id}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return closed;
}
