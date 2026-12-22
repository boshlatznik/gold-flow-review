/**
 * מיון אוטומטי של תור הקליטה, שלב 3 — מצב פעיל (בעלים 25.11.2026, דרך ה־CTO: הקליטה עוברת לאתר, במקום הביקורת השעתית של הבוט).
 * כשהמתג (plants.intake_auto_triage) הוא on, אחרי שהצעה נשמרת ובכל משיכה:
 *   א. כפילות קודם — העבודה העיקרית של הבוט (21 מתוך 27 פעולות ב־48 שעות): הצעה שההזמנה שלה כבר נפתחה ביד נסגרת ככפילות,
 *      בנוסח של הבוט: "כפילות – נפתח כ-26/00119 (פק"ע 1003535; הזמנת לקוח 5067, …)". גם מייל המשך בלי שורות, לפי מספר ההזמנה
 *      ואותו לקוח. לא נסגר: מייל שההזמנה בו שונה מההזמנה שנפתחה (הבדל בשורות, סימן עדכון / ביטול / חוזר), הזמנה שכל הפקעות שלה
 *      הסתיימו (אולי הזמנה חוזרת), ומה שמנהל כבר החליט עליו.
 *   ב. לא רלוונטי (rules/intake-triage.ts dismiss) — נדחה בידי "מערכת (מיון אוטומטי)" עם הסיבה; לא נהיה דוגמה שלילית למסנן.
 *   ג. טיוטה — שוב בדיקת "כבר נפתחה"; אחרת טיוטת הזמנה (order_drafts, נפתחת ב־/order?draft=) והודעה אחת לעובדת המשרד (intake_notices).
 *   ד. לבדיקה — נשאר בתור ("לבדיקה" במסך האישורים).
 * "החזר לתור" (undoTriage) מבטל כל אחת מהן. shadow — רק רושם (triage-shadow.server.ts); off — כלום.
 */
import { getSql, withTransaction, type Sql } from "@/lib/db";
import { MesError } from "@/lib/mes/api/core";
import type { PulledOrder } from "@/lib/mes/po-read";
import type { OrderUpdate } from "@/lib/mes/mail/order-update";
import { sureDuplicate } from "@/lib/mes/mail/content-match";
import { noticeText } from "@/lib/mes/rules/intake-notice";
import { TRIAGE_BY, TRIAGE_CATEGORY_HE, type Triage } from "@/lib/mes/rules/intake-triage";

export { TRIAGE_BY };
/** מי פתח את הטיוטה (order_drafts.created_by_name) */
export const DRAFT_BY = "בוט הקליטה";
/** תחילת התוצאה של הצעה שנפתחה לה טיוטה אוטומטית (mail_proposals.result) — פתיחת ההזמנה מהטיוטה מסמנת אותה (api/orders.ts) */
export const AUTO_DRAFT_RESULT = "טיוטה נפתחה אוטומטית";

const siteOrigin = () => (process.env.SITE_URL?.trim() || "https://gold-mes.vercel.app").replace(/\/+$/, "");

type Gate = { orderNo?: string; customer?: string; reason?: string; by?: string };
type Payload = {
  order?: PulledOrder | null;
  update?: OrderUpdate;
  file?: string;
  gate?: Gate | null;
  dupReleased?: boolean;
  triageReleased?: boolean;
  autoDuplicate?: boolean;
  kindBefore?: string;
  triage?: { decision?: string; acted?: boolean };
  autoDraft?: { draftId: string; at: string };
};

export type ProposalRow = {
  id: string;
  kind: string;
  status: string;
  payload: string;
  decided_by_name: string;
  message_id: string;
  mailbox_id: string;
  from_address: string;
  from_name: string;
  subject: string;
  excerpt: string;
  received_at: string | null;
  internet_message_id: string;
  attachments: string;
};

const parsePayload = (text: string): Payload => {
  try {
    return (JSON.parse(text || "{}") as Payload) ?? {};
  } catch {
    return {};
  }
};

async function loadRow(sql: Sql, plantId: string, id: string): Promise<ProposalRow | null> {
  return (
    (
      await sql<ProposalRow>`
        select p.id, p.kind, p.status, p.payload, p.decided_by_name, m.id as message_id, m.mailbox_id, m.from_address, m.from_name, m.subject,
               m.excerpt, m.received_at::text as received_at, m.internet_message_id, m.attachments
        from mail_proposals p join mail_messages m on m.id = p.message_id
        where p.id = ${id} and p.plant_id = ${plantId}
      `
    )[0] ?? null
  );
}

/** מנהל כבר אמר "זו הזמנה" / "הזמנה חדשה בכל זאת", או החזיר לתור: ההחלטה שלו */
const managerDecided = (p: Payload) => Boolean(p.dupReleased) || Boolean(p.triageReleased) || /^המנהל סימן/.test(String(p.gate?.reason ?? ""));

/** מספר ההזמנה והלקוח של ההצעה: מהקורא, אחרת ממה שהשער ראה */
function refsOf(p: Payload): { orderNo: string; customer: string } {
  return { orderNo: String(p.order?.orderNo || p.gate?.orderNo || "").trim(), customer: String(p.order?.customer || p.gate?.customer || "").trim() };
}

/** ההזמנה שכבר נפתחה להצעה הזו, או null. לא סוגר — רק מחשב */
export async function openedFor(plantId: string, r: ProposalRow, p: Payload): Promise<OrderUpdate | null> {
  if (managerDecided(p)) return null;
  const order = p.order ?? null;
  const { orderNo, customer } = refsOf(p);
  const { knownOrder, openedByNumber } = await import("@/lib/mes/mail/order-update.server");
  let update: OrderUpdate | null = null;
  if (order?.lines?.length) update = await knownOrder(plantId, order, { subject: r.subject, file: p.file ?? "", skipProposalId: r.id });
  if (!update && r.kind === "already_open" && p.update) update = p.update;
  if (!update && order?.lines?.length && customer) {
    const { contentKnown } = await import("@/lib/mes/mail/content-match.server");
    update = (await contentKnown(plantId, order, { at: r.received_at ? new Date(r.received_at) : null, from: r.from_address, fromName: r.from_name, subject: r.subject, body: r.excerpt })).known;
  }
  // מייל המשך בלי שורות (אישור קבלה, "RE:"): לפי מספר ההזמנה ואותו לקוח
  if (!update && !order?.lines?.length && orderNo && customer) update = await openedByNumber(plantId, orderNo, customer, { subject: r.subject, file: p.file ?? "" });
  return update;
}

/** האם לסגור: הכלל הקיים (sureDuplicate), או "כבר נפתחה" בלי שום הבדל, הזמנה שעוד לא הסתיימה, ולקוח ידוע */
export function closeable(update: OrderUpdate | null, order: PulledOrder | null | undefined, customer: string): boolean {
  if (!update) return false;
  if (order && sureDuplicate(update, order)) return true;
  if (update.kind !== "already_open" || update.state !== "open" || !update.jobs.length) return false;
  if (update.markers.length || update.diffs.length || !customer.trim()) return false;
  return update.basis === "order" || update.basis === "document" || (update.basis === "content" && update.sure === true);
}

/** "כפילות – נפתח כ-26/00119 (פק"ע 1003535; הזמנת לקוח 5067, דורון יצרן כלים)" — כמו הבוט */
export async function duplicateText(sql: Sql, plantId: string, update: OrderUpdate, orderNo: string): Promise<string> {
  const jobs = update.jobs.map((j) => j.jobNo).slice(0, 8);
  const codes = jobs.length
    ? (
        await sql<{ code: string }>`
          select distinct order_code as code from orders
          where plant_id = ${plantId} and job_no in (select jsonb_array_elements_text(${JSON.stringify(jobs)}::jsonb)) and coalesce(order_code, '') <> ''
        `
      ).map((r) => r.code)
    : [];
  const opened = codes.length ? codes.join(", ") : `פק"ע ${jobs.join(", ")}`;
  const inner = [codes.length ? `פק"ע ${jobs.join(", ")}` : "", `הזמנת לקוח ${update.orderNo || orderNo}${update.customer ? `, ${update.customer}` : ""}`].filter(Boolean).join("; ");
  return `כפילות – נפתח כ-${opened} (${inner})`.slice(0, 300);
}

/** סוגר את ההצעה ככפילות אם ההזמנה שלה כבר נפתחה. true — נסגרה */
export async function closeIfOpened(plantId: string, r: ProposalRow): Promise<boolean> {
  if (!["new_order", "already_open"].includes(r.kind) || !["pending", "blocked"].includes(r.status)) return false;
  const p = parsePayload(r.payload);
  const update = await openedFor(plantId, r, p);
  const { customer, orderNo } = refsOf(p);
  if (!closeable(update, p.order, customer)) return false;
  const sql = await getSql();
  const reason = await duplicateText(sql, plantId, update!, orderNo);
  const { closeAsDuplicate } = await import("@/lib/mes/mail/content-match.server");
  return closeAsDuplicate(plantId, r.id, update!, { reason, by: TRIAGE_BY, statuses: ["pending", "blocked"] });
}

/** "לא רלוונטי: גרפיקה / קדם דפוס · <הסיבה הראשונה>" */
export function dismissReason(t: Pick<Triage, "category" | "reasons">): string {
  const category = t.category ? TRIAGE_CATEGORY_HE[t.category] : "";
  // הסיבה הראשונה של הכלל כבר אומרת "לא רלוונטי: <הקטגוריה>" — אז הסיבה שאחריה
  const why = t.reasons.find((r) => r && !r.startsWith("לא רלוונטי")) ?? "";
  return `לא רלוונטי: ${[category, why].filter(Boolean).join(" · ") || "—"}`.slice(0, 300);
}

/** סגירה כ"לא רלוונטי". לא נכתבת דוגמה שלילית (mail_examples): הסגירה של המערכת לא מלמדת את המסנן */
async function dismiss(sql: Sql, plantId: string, r: ProposalRow, t: Triage): Promise<boolean> {
  const reason = dismissReason(t);
  const done = await sql<{ id: string }>`
    update mail_proposals set status = 'rejected', decided_by_name = ${TRIAGE_BY}, decided_at = now(), reason = ${reason}
    where id = ${r.id} and plant_id = ${plantId} and status in ('pending', 'blocked') returning id
  `;
  if (!done[0]) return false;
  await sql`
    insert into mail_events (id, plant_id, mailbox_id, message_id, proposal_id, action, detail, user_name)
    values (${crypto.randomUUID()}, ${plantId}, ${r.mailbox_id}, ${r.message_id}, ${r.id}, 'triage-dismiss', ${`נסגר לבד — ${reason}`.slice(0, 600)}, ${TRIAGE_BY})
  `;
  return true;
}

/** הטופס של מסך פתיחת ההזמנה מבין את הצורה הזו (order.tsx openDraft): ההזמנה שנקראה, כמו באישור ידני של הצעה */
export type MailDraftData = { source: "mail"; mailProposalId: string; pulled: PulledOrder; /** קודי אזהרה (rules/intake-triage.ts), מוצגים על הטיוטה */ warnings?: string[] };

/** טיוטת הזמנה והודעה לעובדת המשרד. "duplicate" — בבדיקה החוזרת התברר שההזמנה כבר נפתחה, והיא נסגרה ככפילות */
async function autoDraft(plantId: string, r: ProposalRow, p: Payload, warnings: string[] = []): Promise<"draft" | "duplicate" | "none"> {
  const order = p.order;
  if (!order?.lines?.length) return "none";
  if (await closeIfOpened(plantId, r)) return "duplicate";
  const draftId = crypto.randomUUID();
  const customer = String(order.customer ?? "").trim();
  const orderNo = String(order.orderNo ?? "").trim();
  // ההזמנה כבר נפתחה אצלנו, אבל מה שבמייל שונה ממנה (לכן לא נסגרה ככפילות): זה עדכון או הזמנה חוזרת, ואדם מחליט. לא טיוטה שנייה
  if (await openedFor(plantId, r, p)) {
    await stayProposal(plantId, r, OPENED_DIFFERS_REASON);
    return "none";
  }
  // טיוטה של אותה הזמנה (אותו לקוח ואותו מספר) כבר מחכה: לא נפתחת שנייה. ההצעה נשארת בתור, והסיבה כתובה עליה
  if (await draftWaiting(plantId, r, customer, orderNo)) return "none";
  const title = `מהמייל · ${customer || "לקוח לא ידוע"}${orderNo ? ` · ${orderNo}` : ""}`.slice(0, 160);
  const link = `${siteOrigin()}/order?draft=${draftId}`;
  const data: MailDraftData = { source: "mail", mailProposalId: r.id, pulled: order, ...(warnings.length ? { warnings } : {}) };
  const at = new Date().toISOString();
  const made = await withTransaction(async (tx) => {
    const done = await tx<{ id: string }>`
      update mail_proposals set status = 'approved', decided_by_name = ${TRIAGE_BY}, decided_at = now(), result = ${`${AUTO_DRAFT_RESULT}: ${draftId}`},
             payload = (coalesce(nullif(payload, ''), '{}')::jsonb || jsonb_build_object('autoDraft', ${JSON.stringify({ draftId, at })}::jsonb))::text
      where id = ${r.id} and plant_id = ${plantId} and status = 'pending' returning id
    `;
    if (!done[0]) return false;
    await tx`
      insert into order_drafts (id, plant_id, title, customer, order_no, lines, data, created_by, created_by_name, updated_by_name)
      values (${draftId}, ${plantId}, ${title}, ${customer}, ${orderNo}, ${Math.min(40, order.lines.length)}, ${JSON.stringify(data)}, '', ${DRAFT_BY}, ${DRAFT_BY})
    `;
    await tx`
      insert into intake_notices (id, plant_id, proposal_id, draft_id, kind, text, link)
      values (${crypto.randomUUID()}, ${plantId}, ${r.id}, ${draftId}, 'draft', ${noticeText({ customer, orderNo, lines: order.lines.length, link })}, ${link})
      on conflict (plant_id, proposal_id, kind) do nothing
    `;
    await tx`
      insert into mail_events (id, plant_id, mailbox_id, message_id, proposal_id, action, detail, user_name)
      values (${crypto.randomUUID()}, ${plantId}, ${r.mailbox_id}, ${r.message_id}, ${r.id}, 'triage-draft',
              ${`נפתחה טיוטת הזמנה אוטומטית${customer ? ` · ${customer}` : ""}${orderNo ? ` · הזמנה ${orderNo}` : ""} · ${order.lines.length} שורות`.slice(0, 600)}, ${TRIAGE_BY})
    `;
    return true;
  });
  return made ? "draft" : "none";
}

/** הסיבה שמוצגת על הצעה שנשארה בתור כי כבר יש טיוטה של אותה הזמנה */
export const DRAFT_WAITING_REASON = "כבר יש טיוטה של ההזמנה הזו";

/**
 * כבר יש טיוטת הזמנה של אותו לקוח עם אותו מספר הזמנה (בלי מספר — אין לפי מה לדעת, ולכן לא). אם כן: הסיבה נרשמת על ההצעה
 * (payload.triage → "לבדיקה") וביומן, פעם אחת, והיא נשארת לאדם.
 */
async function draftWaiting(plantId: string, r: ProposalRow, customer: string, orderNo: string): Promise<boolean> {
  if (!customer || !orderNo) return false;
  const sql = await getSql();
  const have = (
    await sql<{ title: string }>`
      select title from order_drafts
      where plant_id = ${plantId} and btrim(customer) = ${customer} and lower(replace(btrim(order_no), ' ', '')) = ${orderNo.toLowerCase().replace(/\s+/g, "")}
      limit 1
    `
  )[0];
  if (!have) return false;
  await stayProposal(plantId, r, `${DRAFT_WAITING_REASON}: ${have.title}`.slice(0, 200));
  return true;
}

/** הסיבה על הצעה שנשארה בתור כי ההזמנה כבר נפתחה והמייל שונה ממנה */
export const OPENED_DIFFERS_REASON = "ההזמנה כבר נפתחה אצלנו, והמייל שונה ממנה: עדכון או הזמנה חוזרת, לא טיוטה חדשה";

/** ההצעה נשארת לאדם: הסיבה נרשמת עליה (payload.triage → "לבדיקה", מוצגת במסך האישורים) וביומן */
async function stayProposal(plantId: string, r: ProposalRow, reason: string) {
  const sql = await getSql();
  await sql`
    update mail_proposals
    set payload = jsonb_set(jsonb_set(coalesce(nullif(payload, ''), '{}')::jsonb, '{triage,decision}', '"review"'::jsonb, true), '{triage,reasons}', ${JSON.stringify([reason])}::jsonb, true)::text
    where id = ${r.id} and plant_id = ${plantId}
  `;
  await sql`
    insert into mail_events (id, plant_id, mailbox_id, message_id, proposal_id, action, detail, user_name)
    values (${crypto.randomUUID()}, ${plantId}, ${r.mailbox_id}, ${r.message_id}, ${r.id}, 'triage', ${`לא נפתחה טיוטה: ${reason}`.slice(0, 600)}, ${TRIAGE_BY})
  `;
}

export type ActResult = "duplicate" | "dismiss" | "draft" | "review" | "keep" | "none";

/** מצב פעיל, הצעה אחת: כפילות → לא רלוונטי / טיוטה / לבדיקה. ההחלטה נרשמת (recordTriage) לפני הפעולה */
export async function actOn(plantId: string, proposalId: string, now = new Date()): Promise<ActResult> {
  const sql = await getSql();
  const r = await loadRow(sql, plantId, proposalId);
  if (!r || !["pending", "blocked"].includes(r.status)) return "none";
  const p = parsePayload(r.payload);
  if (managerDecided(p)) return "none";
  if (await closeIfOpened(plantId, r)) return "duplicate";
  if (r.kind !== "new_order") return "keep";
  const { recordTriage } = await import("@/lib/mes/mail/triage-shadow.server");
  const t = await recordTriage(sql, plantId, proposalId, now, "on");
  if (!t) return "none";
  if (t.decision === "dismiss") return (await dismiss(sql, plantId, r, t)) ? "dismiss" : "none";
  if (t.decision === "draft" && r.status === "pending") {
    const out = await autoDraft(plantId, r, p, t.warnings ?? []);
    return out === "none" ? "review" : out;
  }
  return "review";
}

/**
 * בכל משיכה, במצב פעיל: הצעות שממתינות (או חסומות) מ־30 הימים האחרונים, שההזמנה שלהן נפתחה ביד מאז — נסגרות ככפילות.
 * זה מה שהבוט עשה פעם בשעה. עד limit בכל פעם, הוותיקות קודם.
 */
export async function closeOpenedDuplicates(plantId: string, mailboxId = "", limit = 40): Promise<number> {
  const sql = await getSql();
  const rows = await sql<ProposalRow>`
    select p.id, p.kind, p.status, p.payload, p.decided_by_name, m.id as message_id, m.mailbox_id, m.from_address, m.from_name, m.subject,
           m.excerpt, m.received_at::text as received_at, m.internet_message_id, m.attachments
    from mail_proposals p join mail_messages m on m.id = p.message_id
    where p.plant_id = ${plantId} and p.status in ('pending', 'blocked') and p.kind in ('new_order', 'already_open')
      and (${mailboxId} = '' or m.mailbox_id = ${mailboxId}) and p.created_at > now() - interval '30 days'
    order by p.created_at
    limit ${limit}
  `;
  let closed = 0;
  for (const r of rows) {
    try {
      if (await closeIfOpened(plantId, r)) closed += 1;
    } catch (error) {
      console.error(`intake triage duplicate sweep failed for a proposal: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return closed;
}

export type UndoResult = { undone: boolean; was: "duplicate" | "dismiss" | "draft" | ""; draftKept?: boolean };

/**
 * "החזר לתור": מבטל סגירה / טיוטה של המיון האוטומטי. ההצעה חוזרת לממתין, ומסומנת שמנהל החליט (המיון לא נוגע בה שוב).
 * לא רלוונטי שהוחזר — דוגמה חיובית למסנן (זו הייתה הזמנה). טיוטה שעוד לא נערכה — נמחקת, וההודעה לעובדת המשרד שעוד לא יצאה — מבוטלת.
 * פעם שנייה — undone: false.
 */
export async function undoTriage(plantId: string, proposalId: string, by: string): Promise<UndoResult> {
  const sql = await getSql();
  const r = await loadRow(sql, plantId, proposalId);
  if (!r) throw new MesError("ההצעה לא נמצאה");
  if (r.status === "pending" || r.status === "blocked") return { undone: false, was: "" };
  const p = parsePayload(r.payload);
  const system = r.decided_by_name === TRIAGE_BY || r.decided_by_name === "מערכת";
  const event = async (detail: string) =>
    sql`
      insert into mail_events (id, plant_id, mailbox_id, message_id, proposal_id, action, detail, user_name)
      values (${crypto.randomUUID()}, ${plantId}, ${r.mailbox_id}, ${r.message_id}, ${r.id}, 'triage-undo', ${detail.slice(0, 600)}, ${by})
    `;
  if (r.status === "rejected" && system && p.autoDuplicate) {
    const kind = p.kindBefore === "new_order" || p.kindBefore === "already_open" ? p.kindBefore : r.kind;
    const next = { ...p, autoDuplicate: false, dupReleased: true };
    await sql`
      update mail_proposals set status = 'pending', kind = ${kind}, decided_by_name = '', decided_at = null, reason = '', payload = ${JSON.stringify(next)}
      where id = ${r.id} and plant_id = ${plantId} and status = 'rejected'
    `;
    await event(`הוחזר לתור: הסגירה ככפילות בוטלה (${by})`);
    return { undone: true, was: "duplicate" };
  }
  if (r.status === "rejected" && r.decided_by_name === TRIAGE_BY) {
    await sql`
      update mail_proposals set status = 'pending', decided_by_name = '', decided_at = null, reason = '',
             payload = (coalesce(nullif(payload, ''), '{}')::jsonb || '{"triageReleased": true}'::jsonb)::text
      where id = ${r.id} and plant_id = ${plantId} and status = 'rejected'
    `;
    // זו הייתה הזמנה (או לפחות לא "לא רלוונטי"): דוגמה חיובית למסנן, כמו "זו הזמנה, פספסת"
    const { fileShape } = await import("@/lib/mes/mail/order-gate.server");
    let files: { name?: string; contentType?: string }[] = [];
    try {
      files = JSON.parse(r.attachments || "[]") as { name?: string; contentType?: string }[];
    } catch {
      files = [];
    }
    await sql`
      insert into mail_examples (id, plant_id, kind, message_id, sender, subject, file_shape, note)
      values (${crypto.randomUUID()}, ${plantId}, 'positive', ${r.internet_message_id}, ${r.from_address}, ${r.subject.slice(0, 200)},
              ${fileShape(files.map((f) => ({ name: f.name ?? "", mime: f.contentType ?? "" })))}, ${`הוחזר לתור אחרי סגירה אוטומטית ("לא רלוונטי") — ${by}`})
      on conflict (plant_id, message_id, kind) do nothing
    `;
    await event(`הוחזר לתור: הסגירה כ"לא רלוונטי" בוטלה (${by})`);
    return { undone: true, was: "dismiss" };
  }
  if (r.status === "approved" && r.decided_by_name === TRIAGE_BY && p.autoDraft?.draftId) {
    const draftId = p.autoDraft.draftId;
    // טיוטה שמישהו כבר ערך נשארת (העבודה שלו לא נמחקת); שלא נגעו בה — נמחקת
    const gone = await sql<{ id: string }>`
      delete from order_drafts where id = ${draftId} and plant_id = ${plantId} and updated_by_name = ${DRAFT_BY} and updated_at = created_at returning id
    `;
    await sql`
      update intake_notices set cancelled_at = now(), cancel_reason = ${`הוחזר לתור (${by})`.slice(0, 200)}
      where plant_id = ${plantId} and proposal_id = ${r.id} and sent_at is null and cancelled_at is null
    `;
    const next: Payload = { ...p, triageReleased: true };
    delete next.autoDraft;
    await sql`
      update mail_proposals set status = 'pending', decided_by_name = '', decided_at = null, result = '', payload = ${JSON.stringify(next)}
      where id = ${r.id} and plant_id = ${plantId} and status = 'approved'
    `;
    await event(`הוחזר לתור: הטיוטה האוטומטית בוטלה${gone[0] ? " ונמחקה" : " (נערכה בינתיים — נשארה בטיוטות)"} (${by})`);
    return { undone: true, was: "draft", draftKept: !gone[0] };
  }
  throw new MesError("ההצעה לא נסגרה ולא נפתחה על ידי המיון האוטומטי");
}
