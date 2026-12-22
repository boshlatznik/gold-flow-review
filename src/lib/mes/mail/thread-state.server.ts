/**
 * תגובה מאוחרת בשרשור מעדכנת את הפריט של אותו שרשור (18.11.2026, פריט cf11fa10): פריט אחד לכל שיחה, והתגובות שאחריו משנות את
 * המצב שלו — לא נזרקות כ"תגובה בשרשור" ולא פותחות פריט חדש.
 *
 * השרשור: המיילים הקודמים לפי References / In-Reply-To, אותו נושא (בלי RE / FW), או מספר ההזמנה שבנושא.
 * • הפריט עוד ממתין בתור: ביטול — נדחה לבד עם "לא רלוונטי – בוטלה (…)" · בקשה לביטול / לעצור / לשנות — נחסם עם הערה ·
 *   אישור — הערה בלבד.
 * • ההזמנה כבר נפתחה (יש פקע): ביטול / בקשה לביטול / לעצור — פריט "עדכון" חדש למנהל, עם הפקעות. שום דבר לא מבוטל לבד.
 * • אחרי ביטול: אם ההזמנה עוד פתוחה בחשבשבת (הזמנה בלי תעודת משלוח וחשבונית) — משימה לבעלים. לא נסגר שום מסמך.
 *
 * רק מה שמגיע לתיבת ה־Gmail נראה כאן: תגובה שנשארה רק בתיבה אחרת (tom@) ולא הועברה — לא נסרקת.
 */
import { incident } from "@/lib/incidents/hook";
import { getSql } from "@/lib/db";
import { logMail } from "@/lib/mes/mail/ingest";
import { hashNoKey } from "@/lib/mes/mail/hash-check";
import type { KnownJob, OrderUpdate } from "@/lib/mes/mail/order-update";
import { subjectOrderNos } from "@/lib/mes/mail/pre-rules";
import { ordersWithJobs } from "@/lib/mes/mail/pre-rules.server";
import { threadTopic } from "@/lib/mes/mail/same-mail";
import { israelYmd } from "@/lib/mes/rules/dates";
import { replyRecipient } from "@/lib/mes/mail/send.server";
import { cancelReason, dayOf, quoteOf, SIGNAL_LABEL, type ThreadSignal } from "@/lib/mes/mail/thread-state";

/** a cancelled order whose open Hashavshevet documents could not be flagged: they may still be invoiced (the owner 10.12.2026: an incident) */
const hashFlagFailed = (plantId: string, e: unknown) =>
  incident({ plantId, area: "hash", kind: "cancel-flag", severity: "high", key: "hash:cancel-flag-failed", message: "הזמנה בוטלה במייל, אבל סימון המסמכים הפתוחים בחשבשבת נכשל", detail: { error: e }, fixHint: "בדקו בחשבשבת אם נשארו מסמכים פתוחים להזמנה שבוטלה" });

export type ThreadReply = {
  mailboxId: string;
  /** Message-ID של התגובה */
  messageKey: string;
  from: string;
  fromName: string;
  /** השולח האמיתי (בהעברה — המקורי) */
  sender: string;
  subject: string;
  own: string;
  at: Date | null;
  refs: string[];
  contentKey: string;
  /** התגובה נכתבה ע״י איש צוות שלנו (outgoing.ts authoredByUs) */
  byUs?: boolean;
};

export type ThreadOutcome = { handled: boolean; what: string };

/** המפתח של השיחה: המייל הראשון ב־References, אחרת המייל שעונים לו, אחרת המייל עצמו */
export function threadRoot(messageKey: string, refs: string[]): string {
  return (refs.find((r) => r.trim().length > 3) ?? messageKey).slice(0, 300);
}

type Queued = { id: string; kind: string; status: string; payload: string; ambiguity: string; subject: string };

const OUR_DOMAIN = "plant.example";
const PUBLIC_MAIL = /^(?:gmail|googlemail|walla|hotmail|outlook|yahoo|icloud|live|me|012|bezeqint|netvision|zahav)\./;
/** אותו צד: אותה כתובת, או אותו דומיין של חברה (לא gmail וכד׳) */
function sameParty(a: string, b: string): boolean {
  const x = a.trim().toLowerCase();
  const y = b.trim().toLowerCase();
  if (!x || !y) return false;
  const dx = x.split("@")[1] ?? "";
  // שני אנשי צוות שלנו אינם "אותו לקוח": מייל שהועבר מאיתנו בלי כותרות לא מזהה את הצד השני
  if (dx === OUR_DOMAIN) return false;
  if (x === y) return true;
  return Boolean(dx) && dx === (y.split("@")[1] ?? "") && !PUBLIC_MAIL.test(dx);
}

/** הפריטים של השרשור שעוד ממתינים בתור: לפי References, אותו נושא, או מספר ההזמנה שבנושא */
async function openProposals(plantId: string, reply: ThreadReply): Promise<Queued[]> {
  const sql = await getSql();
  const refs = [...new Set(reply.refs.map((r) => r.trim()).filter((r) => r.length > 3))].slice(0, 30);
  const topic = threadTopic(reply.subject);
  const rows = await sql<Queued & { internet_message_id: string; conversation_id: string; from_address: string; excerpt: string }>`
    select p.id, p.kind, p.status, p.payload, p.ambiguity, m.subject, m.internet_message_id, m.conversation_id, m.from_address, m.excerpt
    from mail_proposals p join mail_messages m on m.id = p.message_id
    where p.plant_id = ${plantId} and p.status in ('pending', 'blocked') and p.kind in ('new_order', 'update', 'already_open')
      and m.created_at > now() - interval '120 days'
    order by p.created_at
    limit 400
  `;
  const numbers = new Set(subjectOrderNos(reply.subject).map(hashNoKey).filter(Boolean));
  const sure: typeof rows = [];
  const byTopic: typeof rows = [];
  for (const r of rows) {
    if (refs.includes(r.internet_message_id) || (r.conversation_id && refs.includes(r.conversation_id))) {
      sure.push(r);
      continue;
    }
    let no = "";
    try {
      no = hashNoKey(String((JSON.parse(r.payload || "{}") as { order?: { orderNo?: string } }).order?.orderNo ?? ""));
    } catch {
      no = "";
    }
    if (no && numbers.has(no)) {
      sure.push(r);
      continue;
    }
    if (topic.length < 6 || threadTopic(r.subject) !== topic) continue;
    // אותו נושא בלבד ("הזמנה חדשה" של שני לקוחות) אינו אותו שרשור: צריך מספר בנושא, או אותו צד שכתב
    if (/\d{4,}/.test(topic) || sameParty(reply.sender || reply.from, replyRecipient(r.from_address, r.excerpt))) sure.push(r);
    else byTopic.push(r);
  }
  // איש צוות שלנו שעונה בשרשור: הנושא מספיק רק כשיש פריט אחד כזה בתור
  if (!sure.length && reply.byUs && byTopic.length === 1) return byTopic;
  return sure;
}

/** השרשור כבר נסגר כאן כ"בוטלה": תגובה נוספת על הביטול ("תודה, בוטלה") לא פותחת כלום */
async function alreadyCancelled(plantId: string, reply: ThreadReply): Promise<boolean> {
  const sql = await getSql();
  const refs = [...new Set(reply.refs.map((r) => r.trim()).filter((r) => r.length > 3))].slice(0, 30);
  const topic = threadTopic(reply.subject);
  const numbers = new Set(subjectOrderNos(reply.subject).map(hashNoKey).filter(Boolean));
  const rows = await sql<{ payload: string; subject: string; internet_message_id: string; conversation_id: string }>`
    select p.payload, m.subject, m.internet_message_id, m.conversation_id
    from mail_proposals p join mail_messages m on m.id = p.message_id
    where p.plant_id = ${plantId} and p.status = 'rejected' and p.decided_by_name = 'מערכת' and p.reason like 'לא רלוונטי – בוטלה%'
      and p.decided_at > now() - interval '120 days'
    order by p.decided_at desc
    limit 200
  `;
  return rows.some((r) => {
    if (refs.includes(r.internet_message_id) || (r.conversation_id && refs.includes(r.conversation_id))) return true;
    if (topic.length >= 6 && /\d{4,}/.test(topic) && threadTopic(r.subject) === topic) return true;
    try {
      const no = hashNoKey(String((JSON.parse(r.payload || "{}") as { order?: { orderNo?: string } }).order?.orderNo ?? ""));
      return Boolean(no) && numbers.has(no);
    } catch {
      return false;
    }
  });
}

/** ההזמנה של השרשור שכבר נפתחה: לפי מספר ההזמנה שבנושא, או הצעה מאושרת של מייל קודם בשרשור */
async function openedOrder(plantId: string, reply: ThreadReply): Promise<{ orderNo: string; customer: string; jobs: KnownJob[] } | null> {
  const sql = await getSql();
  const numbers = subjectOrderNos(reply.subject);
  const topic = threadTopic(reply.subject);
  if (topic.length >= 6 || reply.refs.length) {
    const approved = await sql<{ payload: string; subject: string; internet_message_id: string }>`
      select p.payload, m.subject, m.internet_message_id from mail_proposals p join mail_messages m on m.id = p.message_id
      where p.plant_id = ${plantId} and p.status = 'approved' and p.kind in ('new_order', 'update', 'already_open') and m.created_at > now() - interval '180 days'
      order by p.created_at desc limit 300
    `;
    for (const a of approved) {
      if (!reply.refs.includes(a.internet_message_id) && !(topic.length >= 6 && threadTopic(a.subject) === topic)) continue;
      try {
        const no = String((JSON.parse(a.payload || "{}") as { order?: { orderNo?: string } }).order?.orderNo ?? "").trim();
        if (no.length >= 3) numbers.push(no);
      } catch {
        // הצעה בלי הזמנה קריאה
      }
    }
  }
  const found = await ordersWithJobs(plantId, [...new Set(numbers)]);
  if (!found.length) return null;
  // מספר שקיים אצל כמה לקוחות: לא מנחשים של מי
  if (new Set(found.map((f) => f.customer.trim())).size > 1) return null;
  const orderNo = found[0]!.orderNo;
  const jobs = found.filter((f) => f.orderNo === orderNo && f.jobNo).slice(0, 12).map((f) => ({ jobNo: f.jobNo, screen: "floor" as const, itemCode: "", qty: 0 }));
  return { orderNo, customer: found[0]!.customer, jobs };
}

/** מי כתב, לסיבה וליומן: השם, אחרת הכתובת */
const whoOf = (reply: ThreadReply) => reply.fromName.trim() || reply.sender || reply.from;

/**
 * מעדכן את הפריט של השרשור לפי התגובה. handled — התגובה טופלה כאן (נרשמה, ולא ממשיכה לניתוב). אישור ושינוי רק מוסיפים הערה
 * לפריט שממתין, והתגובה ממשיכה במסלול הרגיל.
 */
export async function applyThreadReply(plantId: string, reply: ThreadReply, signal: ThreadSignal): Promise<ThreadOutcome> {
  if (!signal) return { handled: false, what: "" };
  const sql = await getSql();
  const who = whoOf(reply);
  const said = quoteOf(reply.own);
  const label = SIGNAL_LABEL[signal];
  const event = { at: reply.at ? reply.at.toISOString() : new Date().toISOString(), from: reply.sender || reply.from, signal, text: said };
  const queued = await openProposals(plantId, reply);
  const terminal = signal === "cancelled" || signal === "cancel_requested" || signal === "hold";

  const done: string[] = [];
  let closed = false;
  for (const q of queued) {
    let payload: Record<string, unknown> = {};
    try {
      payload = JSON.parse(q.payload || "{}") as Record<string, unknown>;
    } catch {
      payload = {};
    }
    const before = (payload.thread as { signal?: string }[] | undefined) ?? [];
    // הלקוח ביקש אישור לביטול, ואיש צוות שלנו אישר ("מאושר"): ההזמנה בוטלה
    const staffOk = signal === "approved" && Boolean(reply.byUs) && before.at(-1)?.signal === "cancel_requested";
    const thread = [...before, staffOk ? { ...event, signal: "cancelled" } : event].slice(-20);
    const next = JSON.stringify({ ...payload, thread });
    const orderNo = String((payload.order as { orderNo?: string } | null | undefined)?.orderNo ?? "");
    if (signal === "cancelled" || staffOk) {
      closed = true;
      const reason = cancelReason(who, reply.at, reply.subject);
      await sql`
        update mail_proposals set status = 'rejected', decided_by_name = 'מערכת', decided_at = now(), reason = ${reason}, payload = ${next}
        where id = ${q.id} and plant_id = ${plantId} and status in ('pending', 'blocked')
      `;
      await logMail(plantId, "thread", `${reason} · "${said}"`, { mailboxId: reply.mailboxId, proposalId: q.id });
      done.push(`פריט ${orderNo || q.subject} נדחה: בוטלה`);
      await flagOpenHashDocs(plantId, orderNo, String((payload.order as { customer?: string } | null | undefined)?.customer ?? ""), reason).catch((e: unknown) => hashFlagFailed(plantId, e));
      continue;
    }
    const note = `בשרשור (${[who, dayOf(reply.at)].filter(Boolean).join(", ")}): ${label} — "${said}"`;
    const ambiguity = [q.ambiguity, note].filter(Boolean).join(" · ").slice(0, 3000);
    // בקשה לבטל / לעצור / לשנות: הפריט נחסם עד שאדם מחליט. אישור: הערה בלבד
    const status = signal === "approved" ? q.status : "blocked";
    await sql`update mail_proposals set status = ${status}, ambiguity = ${ambiguity}, payload = ${next} where id = ${q.id} and plant_id = ${plantId} and status in ('pending', 'blocked')`;
    await logMail(plantId, "thread", `${label} בשרשור של פריט בתור (${who}): "${said}"`, { mailboxId: reply.mailboxId, proposalId: q.id });
    done.push(`פריט ${orderNo || q.subject}: ${label}`);
  }
  if (queued.length) return { handled: terminal || closed, what: done.join("; ") };

  // אין פריט ממתין: אולי ההזמנה כבר נפתחה. ביטול / בקשה לביטול / לעצור — פריט "עדכון" למנהל; שום דבר לא מבוטל לבד
  if (!terminal) return { handled: false, what: "" };
  const opened = await openedOrder(plantId, reply);
  if (!opened) {
    if (signal !== "hold" && (await alreadyCancelled(plantId, reply))) {
      await logMail(plantId, "thread", `עוד תגובה על ביטול בשרשור שכבר נסגר כ"בוטלה" (${who}): "${said}"`, { mailboxId: reply.mailboxId });
      return { handled: true, what: "השרשור כבר נסגר: בוטלה" };
    }
    return { handled: false, what: "" };
  }
  const jobsText = opened.jobs.length ? ` · ${opened.jobs.length === 1 ? "פקע" : "פקעות"} ${opened.jobs.map((j) => j.jobNo).join(", ")}` : "";
  const update: OrderUpdate = {
    kind: "update",
    orderNo: opened.orderNo,
    customer: opened.customer,
    state: "open",
    jobs: opened.jobs,
    diffs: [],
    markers: [signal === "hold" ? "change" : "cancel"],
    basis: "order",
    summary: `${label} בשרשור: הזמנה ${opened.orderNo} של ${opened.customer}${jobsText} — ${who}${reply.at ? `, ${dayOf(reply.at)}` : ""}`.slice(0, 600),
    text: `"${said}"`.slice(0, 900),
  };
  const messageRow = crypto.randomUUID();
  const proposalId = crypto.randomUUID();
  const inserted = await sql<{ id: string }>`
    insert into mail_messages (id, plant_id, mailbox_id, graph_id, internet_message_id, conversation_id, from_address, from_name, subject, received_at, excerpt, attachments, state, skip_reason, content_key)
    values (${messageRow}, ${plantId}, ${reply.mailboxId}, ${`gmail:${reply.messageKey}`}, ${reply.messageKey}, ${threadRoot(reply.messageKey, reply.refs)}, ${reply.from}, ${reply.fromName},
            ${reply.subject}, ${reply.at ? reply.at.toISOString() : null}, ${reply.own.slice(0, 6000)}, '[]', 'processed', '', ${reply.contentKey})
    on conflict (mailbox_id, graph_id) do nothing
    returning id
  `;
  if (!inserted[0]) return { handled: true, what: "כבר נרשם" };
  await sql`
    insert into mail_proposals (id, plant_id, message_id, kind, confidence, summary, payload, match, ambiguity, status)
    values (${proposalId}, ${plantId}, ${messageRow}, 'update', 1, ${update.summary},
            ${JSON.stringify({ text: said, order: { orderNo: opened.orderNo, customer: opened.customer, lines: [] }, duplicates: [], update, thread: [event] })}, '{}', '', 'pending')
  `;
  await logMail(plantId, "thread", `${update.summary} · "${said}"`, { mailboxId: reply.mailboxId, messageId: messageRow, proposalId });
  if (signal === "cancelled") await flagOpenHashDocs(plantId, opened.orderNo, opened.customer, update.summary).catch((e: unknown) => hashFlagFailed(plantId, e));
  return { handled: true, what: update.summary };
}

let hashWaitMs = 20_000;
/** לבדיקות: כמה מחכים לחשבשבת אחרי ביטול */
export function useCancelHashWait(ms: number | null) {
  hashWaitMs = ms ?? 20_000;
}

/**
 * אחרי ביטול: ההזמנה עוד פתוחה בחשבשבת? (מסמך הזמנה עם המספר של הלקוח, בלי תעודת משלוח ובלי חשבונית) — משימה לבעלים.
 * חשבשבת לא ענתה — משימה שאומרת שלא נבדק. לא נסגר ולא משתנה שום מסמך: רק הבעלים מחליט.
 */
export async function flagOpenHashDocs(plantId: string, orderNo: string, customer: string, why: string): Promise<boolean> {
  if (!orderNo.trim()) return false;
  const { hashConnected, runHashCheck } = await import("@/lib/mes/mail/hash-check.server");
  if (!(await hashConnected(plantId))) return false;
  const check = await runHashCheck(plantId, `system:${plantId}`, "מערכת", { orderNo }, { name: customer }, { waitMs: hashWaitMs });
  const ours = check.docs.filter((d) => d.sameCustomer);
  const orders = ours.filter((d) => /הזמנ/.test(d.typeName));
  const closed = ours.some((d) => /משלוח|ת\.?\s*מ\.?|חשבונית|invoice|packing/i.test(d.typeName));
  let body = "";
  if (check.state === "unreachable") body = `חשבשבת לא ענתה (${check.note ?? ""}): לא נבדק אם יש מסמך פתוח להזמנה ${orderNo}.`;
  else if (orders.length && !closed) body = `בחשבשבת עדיין פתוח: ${orders.map((d) => `${d.typeName} ${d.number} (${d.date})`).join(", ")} — בלי תעודת משלוח ובלי חשבונית.`;
  else return false;
  const sql = await getSql();
  const today = israelYmd();
  const id = `mail-cancel-hash-${plantId}-${hashNoKey(orderNo)}`.slice(0, 200);
  const made = await sql<{ id: string }>`
    insert into tasks (id, plant_id, title, description, status, priority, assignee_role, start_date, due_date, created_by_name)
    values (${id}, ${plantId}, ${`הזמנה ${orderNo} בוטלה ע״י הלקוח — לבדוק את המסמך בחשבשבת`.slice(0, 200)},
            ${[why, body, "לא לסגור את המסמך בלי אישור מפורש של הבעלים."].join("\n").slice(0, 2000)}, 'todo', 'high', 'owner', ${today}::date, ${today}::date, 'מייל')
    on conflict (id) do nothing
    returning id
  `;
  return Boolean(made[0]);
}
