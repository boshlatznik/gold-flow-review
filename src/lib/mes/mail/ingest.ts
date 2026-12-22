/**
 * סריקת תיבות ויצירת הצעות. צד שרת בלבד.
 *
 * זרימה: scanMailbox (שינויים מאז הסריקה הקודמת, delta) → processMessage לכל מייל חדש:
 *   1. פעם אחת בלבד: (תיבה, מזהה Graph) ייחודי, ו־internet_message_id מונע כפילות בין תיבות.
 *   2. דילוג: שולח/דומיין/תיקייה שסומנו כלא־רלוונטיים, ושרשורים של כוח אדם/שכר/אישי (רק מטא־דאטה נשמר).
 *   3. סיווג (classify.ts) → לכל כוונה: התאמה מול לקוחות, הזמנות ופקעות קיימים → הצעה בתור "ממתין לאישור".
 *      התאמה לא חד־משמעית נשמרת עם הסבר (ambiguity) ולא תיכתב לייצור עד שהמנהל מכריע.
 * שום דבר כאן לא כותב לייצור, לא שולח מייל ולא פותח הזמנה — רק אישור במסך האישורים (api/mail.ts).
 */
import { getSql } from "@/lib/db";
import { replyRecipient } from "@/lib/mes/mail/send.server";
import { dieSupplierMail, mailDieSummary, noteMailDies } from "@/lib/mes/mail/die-mail.server";
import { centerName } from "@/lib/mes/catalog";
import { pullPurchaseOrder, type PulledOrder } from "@/lib/mes/po-read";
import { mailInstructions, readOrderText } from "@/lib/mes/scan-read";
import { classify, mailExcerpt, type Intent } from "./classify";
import { duplicateText, findOrderDuplicates } from "./duplicates";
import { noOrderFileNote, pickOrderFiles } from "./order-files";
import { knownOrder } from "@/lib/mes/mail/order-update.server";
import { graph, graphConfigured, GraphError, publicBaseUrl } from "./graph";
import { fmtDate, israelYmd } from "@/lib/mes/rules/dates";
import { deliveryDateInText } from "@/lib/mes/rules/doc-due";
import { headerDue, withNoDueNote } from "@/lib/mes/rules/intake-dates";
import { resolveCustomer } from "@/lib/mes/mail/customer-resolve.server";
import { withTotalsCheck } from "@/lib/mes/rules/po-totals";
import { normalizeByTemplate } from "@/lib/mes/po-templates/index";

export type MailboxRow = {
  id: string;
  plant_id: string;
  user_id: string;
  address: string;
  status: string;
  subscription_id: string;
  subscription_expires: string | null;
  client_state: string;
  delta_link: string;
};

export async function logMail(plantId: string, action: string, detail: string, ids: { mailboxId?: string; messageId?: string; proposalId?: string } = {}, userName = "") {
  const sql = await getSql();
  await sql`
    insert into mail_events (id, plant_id, mailbox_id, message_id, proposal_id, action, detail, user_name)
    values (${crypto.randomUUID()}, ${plantId}, ${ids.mailboxId ?? null}, ${ids.messageId ?? null}, ${ids.proposalId ?? null}, ${action}, ${detail.slice(0, 900)}, ${userName})
  `;
}

type GraphMessage = {
  id: string;
  subject?: string;
  from?: { emailAddress?: { address?: string; name?: string } };
  receivedDateTime?: string;
  conversationId?: string;
  internetMessageId?: string;
  bodyPreview?: string;
  body?: { content?: string; contentType?: string };
  hasAttachments?: boolean;
  parentFolderId?: string;
  toRecipients?: { emailAddress?: { address?: string } }[];
  ccRecipients?: { emailAddress?: { address?: string } }[];
  "@removed"?: unknown;
};

const SELECT = "id,subject,from,toRecipients,ccRecipients,receivedDateTime,conversationId,internetMessageId,bodyPreview,hasAttachments,parentFolderId";

/** סריקה של תיבה: רק תיבת הדואר הנכנס (לא מחוקים, זבל או ארכיון), רק מה שהשתנה מאז הפעם הקודמת */
export async function scanMailbox(mailboxId: string): Promise<{ read: number; proposals: number; skipped: string }> {
  const sql = await getSql();
  const rows = await sql<MailboxRow>`select * from mailboxes where id = ${mailboxId}`;
  const box = rows[0];
  if (!box) return { read: 0, proposals: 0, skipped: "התיבה לא נמצאה" };
  if (box.status === "disconnected") return { read: 0, proposals: 0, skipped: "התיבה מנותקת ולא נסרקת" };
  if (!graphConfigured()) return { read: 0, proposals: 0, skipped: "החיבור ל־Microsoft 365 עוד לא הוגדר" };
  let read = 0;
  let proposals = 0;
  try {
    const since = new Date(Date.now() - 7 * 86400_000).toISOString();
    let next: string | undefined =
      box.delta_link ||
      `/users/${encodeURIComponent(box.address)}/mailFolders/inbox/messages/delta?$select=${SELECT}&$filter=receivedDateTime+ge+${since}`;
    let delta = "";
    for (let page = 0; next && page < 10; page++) {
      const res: { value?: GraphMessage[]; "@odata.nextLink"?: string; "@odata.deltaLink"?: string } = await graph(next, {
        headers: { Prefer: "odata.maxpagesize=25" },
      });
      for (const meta of res.value ?? []) {
        if (meta["@removed"]) continue;
        const out = await processMessage(box, meta);
        if (out.read) read += 1;
        proposals += out.proposals;
      }
      next = res["@odata.nextLink"];
      if (res["@odata.deltaLink"]) delta = res["@odata.deltaLink"];
    }
    await sql`
      update mailboxes set last_scan_at = now(), status = 'connected', last_error = '', delta_link = ${delta || box.delta_link}
      where id = ${box.id} and plant_id = ${box.plant_id} and status <> 'disconnected'
    `;
    return { read, proposals, skipped: "" };
  } catch (error) {
    const message = error instanceof GraphError || error instanceof Error ? error.message : "הסריקה נכשלה";
    await sql`update mailboxes set status = 'error', last_error = ${message} where id = ${box.id} and plant_id = ${box.plant_id} and status <> 'disconnected'`;
    await logMail(box.plant_id, "error", `סריקה נכשלה: ${message}`, { mailboxId: box.id });
    return { read, proposals, skipped: message };
  }
}

/** מייל אחד: פעם אחת, דילוגים, סיווג, התאמה והצעות */
export async function processMessage(box: MailboxRow, meta: GraphMessage): Promise<{ read: boolean; proposals: number }> {
  const sql = await getSql();
  const seen = await sql<{ id: string }>`select id from mail_messages where plant_id = ${box.plant_id} and mailbox_id = ${box.id} and graph_id = ${meta.id}`;
  if (seen[0]) return { read: false, proposals: 0 };
  const from = (meta.from?.emailAddress?.address ?? "").toLowerCase();
  const fromName = meta.from?.emailAddress?.name ?? "";
  const domain = from.split("@")[1] ?? "";
  const imid = meta.internetMessageId ?? "";
  const messageId = crypto.randomUUID();
  const record = async (state: string, reason: string, extra: { subject?: string; excerpt?: string; attachments?: string } = {}) => {
    const inserted = await sql<{ id: string }>`
      insert into mail_messages (id, plant_id, mailbox_id, graph_id, internet_message_id, conversation_id, from_address, from_name,
                                 subject, received_at, excerpt, attachments, state, skip_reason)
      values (${messageId}, ${box.plant_id}, ${box.id}, ${meta.id}, ${imid}, ${meta.conversationId ?? ""}, ${from}, ${fromName},
              ${extra.subject ?? ""}, ${meta.receivedDateTime ?? null}, ${extra.excerpt ?? ""}, ${extra.attachments ?? "[]"}, ${state}, ${reason})
      on conflict (mailbox_id, graph_id) do nothing
      returning id
    `;
    return Boolean(inserted[0]);
  };

  // אותו מייל כבר עובד בתיבה אחרת (נשלח לכמה אנשים)
  if (imid) {
    const dup = await sql<{ id: string }>`select id from mail_messages where plant_id = ${box.plant_id} and internet_message_id = ${imid} and state = 'processed' limit 1`;
    if (dup[0]) {
      await record("skipped", "כבר עובד מתיבה אחרת");
      return { read: false, proposals: 0 };
    }
  }
  // סומן כלא־רלוונטי
  const ignore = await sql<{ kind: string; value: string }>`select kind, value from mail_ignore where plant_id = ${box.plant_id}`;
  const ignored = ignore.find(
    (r) => (r.kind === "sender" && r.value === from) || (r.kind === "domain" && r.value === domain) || (r.kind === "folder" && r.value === (meta.parentFolderId ?? "")),
  );
  if (ignored) {
    await record("skipped", ignored.kind === "folder" ? "תיקייה שסומנה כלא־רלוונטית" : "שולח שסומן כלא־רלוונטי");
    return { read: false, proposals: 0 };
  }
  // שרשור שכבר סווג כאישי — כל ההמשך שלו לא נקרא
  if (meta.conversationId) {
    const personal = await sql<{ id: string }>`
      select id from mail_messages where plant_id = ${box.plant_id} and conversation_id = ${meta.conversationId} and skip_reason = 'personal' limit 1
    `;
    if (personal[0]) {
      await record("skipped", "personal");
      return { read: false, proposals: 0 };
    }
  }
  // מייל שלנו לעצמנו (מתוך הארגון) לא מסווג כלקוח, אבל עדיין יכול להכיל הערה/תזכורת
  const full = await graph<GraphMessage>(`/users/${encodeURIComponent(box.address)}/messages/${encodeURIComponent(meta.id)}?$select=${SELECT},body`, {
    headers: { Prefer: 'outlook.body-content-type="text"' },
  });
  const body = String(full.body?.content ?? meta.bodyPreview ?? "");
  const attachments: { id: string; name: string; contentType: string; size: number }[] = [];
  if (full.hasAttachments) {
    const list = await graph<{ value?: { id: string; name?: string; contentType?: string; size?: number }[] }>(
      `/users/${encodeURIComponent(box.address)}/messages/${encodeURIComponent(meta.id)}/attachments?$select=id,name,contentType,size`,
    );
    for (const a of list.value ?? []) attachments.push({ id: a.id, name: a.name ?? "", contentType: a.contentType ?? "", size: Number(a.size ?? 0) });
  }
  const subject = full.subject ?? meta.subject ?? "";
  // ספק מבלטים: המבלטים שבמייל נרשמים ל"ממתין למבלט" עם משימה; המייל עצמו לא נקרא כבקשה
  const dieSender = replyRecipient(from, body);
  const dieTo = [...(full.toRecipients ?? []), ...(full.ccRecipients ?? [])].map((r) => (r.emailAddress?.address ?? "").toLowerCase());
  if (dieSupplierMail({ sender: dieSender, recipients: dieTo, body })) {
    const said = mailDieSummary(await noteMailDies(box.plant_id, { sender: dieSender, subject, body, files: attachments.map((a) => a.name) }, "supplier"));
    await record("skipped", `ספק מבלטים${said ? ` — ${said}` : ""}`.slice(0, 300), { subject });
    return { read: true, proposals: 0 };
  }
  const verdict = await classify({ subject, body, from, attachments });
  if (verdict.sensitive) {
    // רק מטא־דאטה: בלי נושא ובלי תוכן
    await record("skipped", "personal");
    await logMail(box.plant_id, "skip", "מייל אישי / כוח אדם / שכר — לא נקרא", { mailboxId: box.id, messageId });
    return { read: false, proposals: 0 };
  }
  if (verdict.intents.length === 0) {
    await record("skipped", "אין בקשה שקשורה לייצור", { subject });
    return { read: true, proposals: 0 };
  }
  const fresh = await record("processed", "", {
    subject,
    excerpt: mailExcerpt(body, 1200),
    attachments: JSON.stringify(attachments.map((a) => ({ name: a.name, contentType: a.contentType, size: a.size }))),
  });
  if (!fresh) return { read: false, proposals: 0 };
  await logMail(box.plant_id, "read", `נקרא: ${subject || "(בלי נושא)"} · מ־${from}`, { mailboxId: box.id, messageId });
  let count = 0;
  for (const intent of verdict.intents) {
    const proposal = await buildProposal(box, { id: messageId, graphId: meta.id, from, fromName, subject, body, attachments }, intent);
    if (proposal) count += 1;
  }
  return { read: true, proposals: count };
}

/* ───────────── התאמה ───────────── */

export type Match = {
  customer: string;
  orderId: string;
  orderNo: string;
  woId: string;
  woNo: string;
  centerId: string;
  userId: string;
  userName: string;
  /** פקעות אפשריות (כשיש יותר מאחת) */
  candidates: { woId: string; woNo: string; station: string }[];
};

async function matchFor(plantId: string, from: string, intent: Intent): Promise<{ match: Match; ambiguity: string[] }> {
  const sql = await getSql();
  const ambiguity: string[] = [];
  const match: Match = { customer: "", orderId: "", orderNo: "", woId: "", woNo: "", centerId: "", userId: "", userName: "", candidates: [] };
  // לקוח: כתובת השולח, ואם אין — הדומיין (רק אם לקוח אחד)
  const domain = from.split("@")[1] ?? "";
  const byMail = await sql<{ name: string }>`select name from customers where plant_id = ${plantId} and lower(email) = ${from}`;
  const byDomain = byMail.length
    ? byMail
    : domain
      ? await sql<{ name: string }>`select name from customers where plant_id = ${plantId} and lower(email) like ${`%@${domain}`}`
      : [];
  if (byDomain.length === 1) match.customer = byDomain[0]!.name;
  else if (byDomain.length > 1) ambiguity.push(`כמה לקוחות עם הדומיין ${domain}: ${byDomain.map((c) => c.name).join(", ")}`);

  // פקעות: לפי מספר פקע שהוזכר, או לפי מספר הזמנה, רק פתוחות
  let jobs: { id: string; wo_no: string; order_id: string; order_no: string; customer: string; station: string | null }[] = [];
  if (intent.jobNos.length) {
    jobs = await sql`
      select w.id, w.wo_no, w.order_id, o.order_no, o.customer,
             (select s.center_id from route_steps s where s.work_order_id = w.id and s.status = 'active' limit 1) as station
      from work_orders w join orders o on o.id = w.order_id
      where w.plant_id = ${plantId} and w.status not in ('done', 'cancelled')
        and w.wo_no in (select jsonb_array_elements_text(${JSON.stringify(intent.jobNos)}::jsonb))
    `;
    if (!jobs.length) ambiguity.push(`פקע ${intent.jobNos.join(", ")} לא נמצאה בין הפקעות הפתוחות`);
  } else if (intent.orderNos.length) {
    jobs = await sql`
      select w.id, w.wo_no, w.order_id, o.order_no, o.customer,
             (select s.center_id from route_steps s where s.work_order_id = w.id and s.status = 'active' limit 1) as station
      from work_orders w join orders o on o.id = w.order_id
      where w.plant_id = ${plantId} and w.status not in ('done', 'cancelled')
        and o.order_no in (select jsonb_array_elements_text(${JSON.stringify(intent.orderNos)}::jsonb))
    `;
    if (!jobs.length) ambiguity.push(`הזמנה ${intent.orderNos.join(", ")} לא נמצאה בין ההזמנות הפתוחות`);
  }
  if (match.customer && jobs.length) {
    const own = jobs.filter((j) => j.customer === match.customer);
    if (own.length < jobs.length) ambiguity.push("חלק מהפקעות שהוזכרו שייכות ללקוח אחר מהשולח");
    jobs = own.length ? own : jobs;
  }
  match.candidates = jobs.map((j) => ({ woId: j.id, woNo: j.wo_no, station: j.station ?? "" }));
  if (jobs.length === 1) {
    const j = jobs[0]!;
    Object.assign(match, { woId: j.id, woNo: j.wo_no, orderId: j.order_id, orderNo: j.order_no });
    if (!match.customer) match.customer = j.customer;
  } else if (jobs.length > 1) {
    ambiguity.push(`${jobs.length} פקעות מתאימות (${jobs.map((j) => j.wo_no).join(", ")}) — צריך לבחור אחת`);
  } else if (!intent.jobNos.length && !intent.orderNos.length && ["instruction", "station_note", "reminder", "status"].includes(intent.kind)) {
    ambiguity.push("לא צוין מספר פקע או הזמנה");
  }
  // תחנה: מה שהוזכר, ורק אם היא במסלול של הפקע
  if (match.woId && (intent.kind === "instruction" || intent.kind === "station_note")) {
    const steps = await sql<{ center_id: string }>`select s.center_id from route_steps s join work_orders w on w.id = s.work_order_id where s.work_order_id = ${match.woId} and w.plant_id = ${plantId}`;
    if (intent.centerId && steps.some((s) => s.center_id === intent.centerId)) match.centerId = intent.centerId;
    else if (intent.centerId) ambiguity.push(`התחנה ${centerName(intent.centerId)} לא במסלול של פקע ${match.woNo}`);
    else ambiguity.push("לא צוינה תחנה — צריך לבחור לאיזו תחנה ההוראה");
  }
  // עובד לתזכורת: המפעיל האחרון על הפקע
  if (match.woId && intent.kind === "reminder") {
    const op = await sql<{ user_id: string; name: string }>`
      select r.operator_id as user_id, m.display_name as name from runs r join members m on m.user_id = r.operator_id and m.plant_id = r.plant_id
      where r.work_order_id = ${match.woId} order by r.started_at desc nulls last limit 1
    `;
    if (op[0]) Object.assign(match, { userId: op[0].user_id, userName: op[0].name });
    else ambiguity.push("עוד אין עובד שעבד על הפקע — צריך לבחור למי התזכורת");
  }
  return { match, ambiguity };
}

/* ───────────── בניית הצעה ───────────── */

type Mail = { id: string; graphId: string; from: string; fromName: string; subject: string; body: string; attachments: { id: string; name: string; contentType: string; size: number }[] };

const TOPIC: Record<string, string> = { stop: "עצירה", qty: "שינוי כמות", date: "שינוי תאריך", address: "כתובת אספקה", change: "שינוי" };

async function buildProposal(box: MailboxRow, mail: Mail, intent: Intent): Promise<string | null> {
  const sql = await getSql();
  const { match, ambiguity } = intent.kind === "new_order" ? { match: null, ambiguity: [] as string[] } : await matchFor(box.plant_id, mail.from, intent);
  let payload: Record<string, unknown> = { text: intent.text, topic: intent.topic };
  let summary = "";
  let status = "pending";
  let kind: string = intent.kind;

  if (intent.kind === "instruction") summary = `הוראה (${TOPIC[intent.topic] ?? "שינוי"}) ${match?.woNo ? `לפקע ${match.woNo}` : ""}: ${intent.text}`;
  if (intent.kind === "station_note") summary = `הערה ל${match?.centerId ? centerName(match.centerId) : "תחנה"}${match?.woNo ? ` בפקע ${match.woNo}` : ""}: ${intent.text}`;
  if (intent.kind === "reminder") summary = `תזכורת${match?.userName ? ` ל${match.userName}` : ""}${match?.woNo ? ` על פקע ${match.woNo}` : ""}: ${intent.text}`;
  if (intent.kind === "status" || intent.kind === "customer_status") {
    const draft = await statusDraft(box.plant_id, intent.kind, match!, mail);
    payload = { ...payload, draft };
    summary = intent.kind === "status" ? `שאלת סטטוס${match?.woNo ? ` על פקע ${match.woNo}` : ""} — הוכנה טיוטת תשובה` : `שאלה על כל העבודות הפתוחות${match?.customer ? ` של ${match.customer}` : ""} — הוכנה טיוטת תשובה`;
    if (intent.kind === "customer_status" && !match?.customer) ambiguity.push("לא זוהה לקוח לפי השולח");
  }
  if (intent.kind === "new_order") {
    const { withItemMemory } = await import("@/lib/mes/mail/item-memory.server");
    const order = await withItemMemory(box.plant_id, await completeOrder(box.plant_id, await orderFromMail(box, mail), intent, mail));
    // לקוח מחו״ל שלא קיים אצלנו: ההצעה מציגה את מה שזוהה ומחכה לאישור מנהל. שום דבר לא נפתח לבד
    const customerNew = order?.foreign && order.customer
      ? !(await (await getSql())<{ id: string }>`select id from customers where plant_id = ${box.plant_id} and lower(name) = lower(${order.customer}) limit 1`)[0]
      : false;
    const duplicates = await findOrderDuplicates(box.plant_id, order);
    // המספר כבר קיים אצל אותו לקוח: "כבר נפתחה" או עדכון עם ההבדלים, לא כפילות חסומה (order-update.server.ts)
    const known = await knownOrder(box.plant_id, order, { subject: mail.subject });
    if (known) kind = known.kind;
    payload = { ...payload, order, customerNew, duplicates: known ? [] : duplicates, ...(known ? { update: known } : {}) };
    summary = `${order?.foreign ? "הזמנה מחו״ל" : "הזמנה חדשה"}${order?.customer ? ` מ${order.customer}` : ""}${order?.orderNo ? ` · ${order.orderNo}` : ""}${order ? ` · ${order.lines.length} שורות` : ""}`;
    if (customerNew) ambiguity.push(`לקוח חדש מחו״ל: ${order!.customer} לא קיים במערכת. ייפתח רק אחרי אישור מנהל`);
    for (const note of order?.layoutNotes ?? []) ambiguity.push(note);
    if (!order || (!order.customer && !order.lines.length)) ambiguity.push("לא הצלחתי לקרוא את פרטי ההזמנה — יש להשלים ידנית");
    const dup = known ? "" : duplicateText(duplicates);
    if (dup) {
      ambiguity.push(dup);
      status = "blocked";
    }
    if (known) summary = known.summary;
  }
  const id = crypto.randomUUID();
  await sql`
    insert into mail_proposals (id, plant_id, message_id, kind, confidence, summary, payload, match, ambiguity, status)
    values (${id}, ${box.plant_id}, ${mail.id}, ${kind}, ${intent.confidence}, ${summary.slice(0, 600)},
            ${JSON.stringify(payload)}, ${JSON.stringify(match ?? {})}, ${ambiguity.join(" · ")}, ${status})
  `;
  await logMail(box.plant_id, "propose", `${summary}${ambiguity.length ? ` · לא חד־משמעי: ${ambiguity.join(" · ")}` : ""}`, { mailboxId: box.id, messageId: mail.id, proposalId: id });
  return id;
}

/** טיוטת תשובה מתוך הנתונים במערכת. לא נשלחת — רק אחרי אישור מנהל */
async function statusDraft(plantId: string, kind: string, match: Match, mail: Mail): Promise<{ to: string; subject: string; body: string }> {
  const sql = await getSql();
  const rows = await sql<{ wo_no: string; status: string; qty: number; item_code: string; description: string; due_date: string; waiting: boolean; station: string | null; order_no: string }>`
    select w.wo_no, w.status, w.qty, o.item_code, o.description, coalesce(w.due_date, o.due_date)::text as due_date, (w.due_date is null and o.due_waiting) as waiting, o.order_no,
           (select s.center_id from route_steps s where s.work_order_id = w.id and s.status = 'active' limit 1) as station
    from work_orders w join orders o on o.id = w.order_id
    where w.plant_id = ${plantId} and w.status not in ('done', 'cancelled') and w.sheet_ups = 0
      and (
        (${kind} = 'status' and w.id in (select jsonb_array_elements_text(${JSON.stringify(match.candidates.map((c) => c.woId))}::jsonb)))
        or (${kind} = 'customer_status' and o.customer = ${match.customer})
      )
    order by coalesce(w.due_date, o.due_date), w.wo_no
    limit 40
  `;
  const line = (r: (typeof rows)[number]) =>
    `• פקע ${r.wo_no} · ${r.item_code} ${r.description} · ${Number(r.qty).toLocaleString("he-IL")} יח׳ · ${r.station ? `כרגע ב${centerName(r.station)}` : r.status === "draft" ? "בהכנה" : "בתור"}${r.waiting ? " · מועד אספקה ייקבע בהמשך" : r.due_date ? ` · מועד אספקה ${fmtDate(String(r.due_date).slice(0, 10))}` : ""}${r.order_no ? ` · הזמנה ${r.order_no}` : ""}`;
  const hello = mail.fromName ? `שלום ${mail.fromName},` : "שלום,";
  const body = rows.length
    ? `${hello}\n\nלהלן מצב העבודות${kind === "customer_status" ? " הפתוחות" : ""}:\n${rows.map(line).join("\n")}\n\nבברכה,\nאות הזהב`
    : `${hello}\n\nבדקנו ולא מצאנו כרגע עבודה פתוחה שמתאימה לפנייה. נשמח לקבל מספר הזמנה או פקע.\n\nבברכה,\nאות הזהב`;
  return { to: mail.from, subject: mail.subject.startsWith("RE:") ? mail.subject : `RE: ${mail.subject}`, body };
}

/**
 * השלמה מתוך המייל עצמו, כשהקריאה לא מצאה: מספר ההזמנה שזוהה, לקוח לפי כתובת השולח (רק אם לקוח אחד),
 * ושורה פשוטה "מק״ט X · כמות N" מגוף המייל. הכל נשאר טיוטה לעריכה.
 */
export async function completeOrder(plantId: string, order: PulledOrder | null, intent: Pick<Intent, "orderNos">, mail: Pick<Mail, "from" | "body">): Promise<PulledOrder | null> {
  // הזמנה מחו״ל: בלי התאמת לקוח מקומי ובלי השלמות מגוף המייל — רק מה שזוהה במסמך
  if (order?.foreign) return order;
  const base = order ?? pullPurchaseOrder("");
  const sql = await getSql();
  // קריאה של גוף מייל קצר לפעמים מחזירה את המשפט עצמו כ"לקוח" — לא שם לקוח
  if (base.customer && (base.customer.length > 60 || mail.body.trim().startsWith(base.customer.slice(0, 20)) || /\d{3,}/.test(base.customer))) base.customer = "";
  // שורת כותרת של מייל מועבר ("מאת: Michal Attias <user17@example.com>") או כתובת — לא שם לקוח
  const headerAddrs = (text: string) => [...text.matchAll(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g)].map((m) => m[0].toLowerCase());
  const fromHeader = base.customer && (/^\s*(מאת|from|אל|to|נשלח|sent)\s*:/i.test(base.customer) || base.customer.includes("@")) ? headerAddrs(base.customer) : [];
  if (fromHeader.length || (base.customer && /^\s*(מאת|from)\s*:/i.test(base.customer))) base.customer = "";
  // דומיין לבד ("custd.co.il") — כתובת, לא שם לקוח; מחפשים לפיו
  const bareDomain = base.customer && /^[\w-]+(\.[\w-]+)+$/.test(base.customer.trim()) && /\.(co\.il|org\.il|com|net|org|il|co|uk|de|eu|io)$/i.test(base.customer.trim()) ? base.customer.trim().toLowerCase() : "";
  if (bareDomain) {
    fromHeader.push(`@${bareDomain}`);
    base.customer = "";
  }
  if (!base.orderNo && intent.orderNos[0]) base.orderNo = intent.orderNos[0];
  // ח.פ. שמודפס בגוף המייל (בעלים 18.11, D4): הלקוח הוא הכרטיס עם אותו ח.פ. — לפני השולח, ובמקום שם שנקרא (איש קשר, מותג, מי שהעביר)
  // (הזמנה שנקראה מקובץ עם ח.פ. משלה: הקובץ קובע, לא חתימה בגוף המייל)
  const byTax = await resolveCustomer(plantId, { texts: base.taxId ? [] : [mail.body], taxId: base.taxId });
  if (byTax.by === "taxId") Object.assign(base, { customer: byTax.name, taxId: byTax.taxId });
  if (!base.customer) {
    // לפי השולח, ובמייל מועבר — גם לפי השולח המקורי (שורות "מאת:" בגוף): כתובת מדויקת, ואחר כך הדומיין — רק לקוח אחד
    const forwarded = [...mail.body.matchAll(/^\s*(?:מאת|From)\s*:.*$/gim)].flatMap((m) => headerAddrs(m[0]));
    const addrs = [...new Set([...fromHeader, mail.from.toLowerCase(), ...forwarded])].filter(Boolean);
    for (const addr of addrs) {
      const domain = addr.split("@")[1] ?? "";
      const byMail = await sql<{ name: string }>`select name from customers where plant_id = ${plantId} and lower(email) = ${addr}`;
      const found = byMail.length ? byMail : domain ? await sql<{ name: string }>`select name from customers where plant_id = ${plantId} and lower(email) like ${`%@${domain}`}` : [];
      if (found.length === 1) {
        base.customer = found[0]!.name;
        break;
      }
    }
    // לא לפי המייל שבכרטיס: איש קשר / דומיין ברשימת הספקים והלקוחות — השולח המקורי קודם
    if (!base.customer) base.customer = (await resolveCustomer(plantId, { sender: mail.from, forwardedSenders: [...fromHeader, ...forwarded].filter((a) => !a.startsWith("@")) })).name;
  }
  if (!base.lines.length) {
    const code = mail.body.match(/מק["״']?ט\s*[:-]?\s*([A-Z0-9][\w-]{1,30})/i)?.[1] ?? "";
    const qty = mail.body.match(/כמות\s*[:-]?\s*([\d,]+)/)?.[1]?.replace(/,/g, "") ?? "";
    if (code || qty) base.lines = [{ itemCode: code || "—", barcode: "", description: "", qty, unitPrice: "", due: "", details: "" }];
  }
  // הזמנה מגוף המייל לא עוברת ב־finishPulled: בדיקת הסכומים (אם יש סכום בגוף) נעשית כאן
  // הכללים של הלקוח לפי התבנית שלו (po-templates) גם על הזמנה שנקראה מגוף המייל: לקוח ג בגיליונות
  // תאריך האספקה שכתוב בגוף המייל ("ת. אספקה: 18/11", "אספקה עד 08/12"), רק כשבמסמך עצמו אין תאריך — לא בראש ולא בשורות
  if (base.lines.length && !headerDue(base) && !base.lines.some((line) => line.due)) {
    const said = deliveryDateInText(mailInstructions(mail.body), base.openedOn, israelYmd());
    if (said) base.dueDate = said;
  }
  // בלי תאריך אספקה במסמך ובמייל: ההערה נכנסת לפריט בתור — פתיחה + 20 ימי עבודה לא מוצעת בשקט (בעלים 18.11, rules/intake-dates.ts)
  return base.customer || base.orderNo || base.lines.length ? withNoDueNote(withTotalsCheck(normalizeByTemplate(base))) : order;
}

/** קובץ הזמנה: PDF או תמונה */
export function isOrderFile(f: { name: string; contentType: string }): boolean {
  return /pdf|image/.test(f.contentType) || /\.(pdf|jpe?g|png)$/i.test(f.name);
}

/** הזמנה מתוך קובץ: הפריסה, הטקסט, ואם אין טקסט — קריאת התמונה */
/** הזמנה מקובץ שצורף למייל: בדיוק הכללים של קליטת קובץ במסך פתיחת ההזמנה (readOrderFileCore) */
export async function orderFromFile(plantId: string, bytes: Buffer, contentType: string, name: string, opts: { /** השער כבר אמר שזו הזמנה של לקוח */ expectOrder?: boolean; /** the same bytes read before → that read, no AI (mail/read-cache.server.ts) */ reuse?: boolean } = {}): Promise<PulledOrder> {
  const { readOrderFileCore } = await import("@/lib/mes/order-read.server");
  return (await readOrderFileCore(plantId, bytes, contentType, name, { expectOrder: opts.expectOrder, reuse: opts.reuse })).pulled;
}

/**
 * מה שייחודי למייל: גוף המייל יכול להכיל הוראות נוספות (אריזה, נייר, משלוח, הדפסה...). xAI ממיין אותן לתחנות
 * (אותו מיון של שמירת ההזמנה, note-ai), והן ממלאות את התחנות בטיוטה; הטקסט נשמר גם בהערות ההזמנה.
 */
export async function withMailInstructions(order: PulledOrder, mailBody: string): Promise<PulledOrder> {
  const extra = mailInstructions(mailBody);
  if (!extra) return order;
  const { sortOrderNotes } = await import("@/lib/mes/note-ai");
  const sorted = await sortOrderNotes(extra, { preferAi: true }).catch(() => []);
  // להערה נכנסות רק ההוראות שמוינו לתחנה, לא כל גוף המייל
  const texts = [...new Set(sorted.map((n) => n.text))].filter((text) => !order.notes.includes(text));
  const notes = texts.length ? [order.notes, "מגוף המייל:", ...texts].filter(Boolean).join("\n") : order.notes;
  const have = order.stationNotes ?? [];
  const fresh = sorted.filter((n) => !have.some((h) => h.centerId === n.centerId && h.text === n.text));
  return { ...order, notes, stationNotes: [...have, ...fresh] };
}

/** הזמנה מגוף ההודעה, כשאין קובץ */
export async function orderFromBody(body: string): Promise<PulledOrder> {
  const pulled = pullPurchaseOrder(body);
  if (pulled.customer || pulled.lines.length || pulled.orderNo) return pulled;
  return process.env.XAI_API_KEY && process.env.MAIL_AI !== "off" ? await readOrderText(body) : pulled;
}

/** הזמנה מקובץ מצורף (PDF/תמונה) או מגוף המייל — כטיוטה לעריכה */
async function orderFromMail(box: MailboxRow, mail: Mail): Promise<PulledOrder | null> {
  // קובץ ההזמנה לפי הכלל המשותף (order-files.ts): לא תמונת חתימה ולא גרפיקה, PDF לפני תמונה
  const pick = pickOrderFiles(mail.attachments);
  const file = pick.chosen.find((f) => f.size < 6_000_000);
  try {
    if (file) {
      const att = await graph<{ contentBytes?: string; contentType?: string; name?: string }>(
        `/users/${encodeURIComponent(box.address)}/messages/${encodeURIComponent(mail.graphId)}/attachments/${encodeURIComponent(file.id)}`,
      );
      const order = await withMailInstructions(await orderFromFile(box.plant_id, Buffer.from(att.contentBytes ?? "", "base64"), file.contentType, file.name), mail.body);
      // במסלול הזה הצעה אחת למייל: קובצי הזמנה נוספים לא נקראים, ונרשמים כדי שלא ייעלמו
      const more = pick.chosen.filter((f) => f !== file).map((f) => f.name);
      return more.length ? { ...order, layoutNotes: [...(order.layoutNotes ?? []), `במייל עוד קובצי הזמנה שלא נקראו: ${more.join(", ")} — לפתוח ידנית`] } : order;
    }
    const order = await orderFromBody(mail.body);
    const big = pick.chosen[0] ? `קובץ ההזמנה ${pick.chosen[0].name} גדול מדי ולא נקרא — נקרא גוף המייל בלבד` : "";
    const noFile = big || (pick.dropped.every((d) => d.why === "logo") && order.lines.length ? "" : noOrderFileNote(pick));
    return noFile ? { ...order, layoutNotes: [...(order.layoutNotes ?? []), noFile] } : order;
  } catch {
    return null;
  }
}

/** כפילות אפשרית — מול פתיחת פק״ע, שחרור והזמנות פתוחות (duplicates.ts). ריק = אין */
export async function duplicateOrder(plantId: string, order: PulledOrder): Promise<string> {
  return duplicateText(await findOrderDuplicates(plantId, order));
}

/* ───────────── מנוי שינויים (קרוב לזמן אמת) ───────────── */

/** יצירה/חידוש של מנוי לתיבת הדואר הנכנס. בלי כתובת ציבורית (מחשב מקומי) — אין מנוי, רק סריקה */
export async function ensureSubscription(mailboxId: string): Promise<string> {
  const sql = await getSql();
  const box = (await sql<MailboxRow>`select * from mailboxes where id = ${mailboxId}`)[0];
  if (!box || box.status === "disconnected") return "";
  const base = publicBaseUrl();
  if (!base) return "בלי מנוי שינויים (אין כתובת ציבורית) — סריקה תקופתית בלבד";
  const expires = new Date(Date.now() + 2.5 * 86400_000).toISOString();
  if (box.subscription_id) {
    try {
      await graph(`/subscriptions/${encodeURIComponent(box.subscription_id)}`, { method: "PATCH", body: { expirationDateTime: expires } });
      await sql`update mailboxes set subscription_expires = ${expires} where id = ${box.id} and plant_id = ${box.plant_id}`;
      return "";
    } catch {
      // המנוי נפל — יוצרים חדש
    }
  }
  const clientState = crypto.randomUUID().replace(/-/g, "");
  const sub = await graph<{ id: string; expirationDateTime: string }>("/subscriptions", {
    method: "POST",
    body: {
      changeType: "created",
      notificationUrl: `${base}/api/graph/notify`,
      lifecycleNotificationUrl: `${base}/api/graph/notify`,
      resource: `users/${box.address}/mailFolders('inbox')/messages`,
      expirationDateTime: expires,
      clientState,
    },
  });
  await sql`
    update mailboxes set subscription_id = ${sub.id}, subscription_expires = ${sub.expirationDateTime ?? expires}, client_state = ${clientState}
    where id = ${box.id} and plant_id = ${box.plant_id}
  `;
  return "";
}

export async function dropSubscription(box: MailboxRow) {
  if (!box.subscription_id) return;
  try {
    await graph(`/subscriptions/${encodeURIComponent(box.subscription_id)}`, { method: "DELETE" });
  } catch {
    // כבר לא קיים — בסדר
  }
}
