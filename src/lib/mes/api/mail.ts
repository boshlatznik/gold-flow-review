/**
 * מייל: חיבור תיבות (מנהל), תור "ממתין לאישור" (מנהל מורשה בלבד), יומן, רשימת התעלמות, ותזכורות לעובדים.
 *
 * שום פעולה לא קורית בלי אישור במסך האישורים:
 *   • הוראה / הערת תחנה — נכתבת להערות התחנה של ההזמנה רק כשהפקע והתחנה חד־משמעיות. אחרת נשארת בתור.
 *   • תזכורת — לעובד המקושר, פעם אחת לכל מייל.
 *   • סטטוס — טיוטת תשובה. נשלחת רק כשהמנהל מאשר אותה.
 *   • הזמנה חדשה — נפתחת כטיוטה במסך פתיחת הזמנה. כפילות אפשרית חוסמת עד החלטה.
 * עובד רגיל לא רואה דואר ולא מאשר.
 *
 * לא עושה: לא שולח ולא משנה ייצור בלי אישור מנהל; הסריקה והסיווג ב־mail/.
 */
import { incident } from "@/lib/incidents/hook";
import { createServerFn } from "@tanstack/react-start";
import { duplicateText, findOrderDuplicates, type DupHit } from "@/lib/mes/mail/duplicates";
import type { OrderUpdate } from "@/lib/mes/mail/order-update";
import { scoreOrder, type Confidence } from "@/lib/mes/mail/confidence";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction } from "@/lib/db";
import { centerName } from "@/lib/mes/catalog";
import type { PulledOrder } from "@/lib/mes/po-read";
import { graph, graphConfigured, GraphError, mailDomain } from "@/lib/mes/mail/graph";
import { dropSubscription, ensureSubscription, logMail, scanMailbox, type Match, type MailboxRow } from "@/lib/mes/mail/ingest";
import type { IntakeHealth } from "@/lib/mes/mail/intake-health.server";
import { MesError, num, obj, requireManager, requireMember, settle, str, type Member, requireRole } from "./core";
import { duplicateReason, existingFor, inboxCustomer, orderNoKey, readFailed, type ExistingMatch, type ExistingRow, type InboxCustomer } from "@/lib/mes/mail/inbox-match";
import type { Result } from "./core";
import { hasRole } from "@/lib/mes/rules/roles";
import { captureSnap } from "./movements";
import { codesToCheck, itemStateOf, orderLineHashChecks, hasFinding, type HashItemState, type OrderLineFinding } from "@/lib/mes/rules/order-hash-checks";
import { approveGate, checkNumbers, gateRefusal, hashCheckText, hashDocsText, hashDuplicateReason, hashNoKey, type HashCheck, type HashGate } from "@/lib/mes/mail/hash-check";
// .server modules load inside the handlers, never at the top (TanStack Start import protection, CTO review on #84)
const intakeHealthServer = () => import("@/lib/mes/mail/intake-health.server");
const hashCheckServer = () => import("@/lib/mes/mail/hash-check.server");
const sendServer = () => import("@/lib/mes/mail/send.server");

async function approver(userId: string): Promise<Member> {
  const member = await requireMember(userId);
  requireRole(member, "admin");
  const sql = await getSql();
  const rows = await sql<{ ok: boolean }>`select can_approve_mail as ok from members where user_id = ${member.userId} and plant_id = ${member.plantId}`;
  if (!rows[0]?.ok) throw new MesError("אישור פעולות מהמייל שמור למנהל מורשה. מנהל אחר יכול להרשות לך בניהול → עובדים ומנהלים");
  return member;
}

/* ───────────── תיבות ───────────── */

export type MailboxCard = {
  userId: string;
  displayName: string;
  role: string;
  canApprove: boolean;
  mailboxId: string;
  address: string;
  status: "" | "connected" | "disconnected" | "error";
  lastError: string;
  lastScanAt: string;
  lastTestAt: string;
  realtime: boolean;
};

export const listMailboxes = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<{ boxes: MailboxCard[]; configured: boolean; domain: string }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      const sql = await getSql();
      const rows = await sql<{
        user_id: string;
        display_name: string;
        role: string;
        can_approve_mail: boolean;
        id: string | null;
        address: string | null;
        status: string | null;
        last_error: string | null;
        last_scan_at: string | null;
        last_test_at: string | null;
        subscription_id: string | null;
        subscription_expires: string | null;
      }>`
        select m.user_id, m.display_name, m.role, m.can_approve_mail,
               b.id, b.address, b.status, b.last_error, b.last_scan_at::text as last_scan_at, b.last_test_at::text as last_test_at,
               b.subscription_id, b.subscription_expires::text as subscription_expires
        from members m left join mailboxes b on b.user_id = m.user_id and b.plant_id = m.plant_id
        where m.plant_id = ${member.plantId}
        order by m.role desc, m.display_name
      `;
      return {
        configured: graphConfigured(),
        domain: mailDomain(),
        boxes: rows.map((r) => ({
          userId: r.user_id,
          displayName: r.display_name,
          role: r.role,
          canApprove: Boolean(r.can_approve_mail),
          mailboxId: r.id ?? "",
          address: r.address ?? "",
          status: (r.status ?? "") as MailboxCard["status"],
          lastError: r.last_error ?? "",
          lastScanAt: r.last_scan_at ?? "",
          lastTestAt: r.last_test_at ?? "",
          realtime: Boolean(r.subscription_id && r.subscription_expires && new Date(r.subscription_expires).getTime() > Date.now()),
        })),
      };
    });
  });

async function testBox(plantId: string, id: string): Promise<string> {
  const sql = await getSql();
  const box = (await sql<MailboxRow>`select * from mailboxes where id = ${id} and plant_id = ${plantId}`)[0];
  if (!box) throw new MesError("התיבה לא נמצאה");
  try {
    await graph(`/users/${encodeURIComponent(box.address)}/mailFolders/inbox?$select=id,totalItemCount`);
    await sql`update mailboxes set status = case when status = 'disconnected' then status else 'connected' end, last_error = '', last_test_at = now() where id = ${id}`;
    return "";
  } catch (error) {
    const message = error instanceof GraphError || error instanceof Error ? error.message : "הבדיקה נכשלה";
    await sql`update mailboxes set status = case when status = 'disconnected' then status else 'error' end, last_error = ${message}, last_test_at = now() where id = ${id}`;
    await logMail(plantId, "error", `בדיקת חיבור נכשלה: ${message}`, { mailboxId: id });
    return message;
  }
}

export const connectMailbox = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { userId: str(o.userId, 80), address: str(o.address, 160).toLowerCase() };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ mailboxId: string; warning: string }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      const domain = mailDomain();
      if (!new RegExp(`^[^@\\s]+@${domain.replace(/\./g, "\\.")}$`).test(data.address)) throw new MesError(`אפשר לחבר רק תיבות של @${domain}`);
      const sql = await getSql();
      const target = await sql<{ display_name: string }>`select display_name from members where user_id = ${data.userId} and plant_id = ${member.plantId}`;
      if (!target[0]) throw new MesError("המשתמש לא נמצא במפעל");
      const taken = await sql<{ user_id: string }>`select user_id from mailboxes where plant_id = ${member.plantId} and address = ${data.address} and user_id <> ${data.userId}`;
      if (taken[0]) throw new MesError("התיבה הזו כבר מחוברת למשתמש אחר");
      const rows = await sql<{ id: string }>`
        insert into mailboxes (id, plant_id, user_id, address, status, connected_by_name)
        values (${crypto.randomUUID()}, ${member.plantId}, ${data.userId}, ${data.address}, 'connected', ${member.displayName})
        on conflict (plant_id, user_id) do update
          set address = excluded.address, status = 'connected', last_error = '', connected_by_name = excluded.connected_by_name,
              delta_link = case when mailboxes.address = excluded.address then mailboxes.delta_link else '' end
        returning id
      `;
      const id = rows[0]!.id;
      await logMail(member.plantId, "connect", `חיבור ${data.address} ל${target[0].display_name}`, { mailboxId: id }, member.displayName);
      if (!graphConfigured()) return { mailboxId: id, warning: "התיבה נשמרה, אבל החיבור ל־Microsoft 365 עוד לא הוגדר באתר. היא תיסרק אחרי ההגדרה" };
      const problem = await testBox(member.plantId, id);
      if (problem) return { mailboxId: id, warning: problem };
      let warning = "";
      try {
        warning = await ensureSubscription(id);
      } catch (error) {
        warning = `החיבור תקין, אבל מנוי השינויים לא נוצר (${error instanceof Error ? error.message : "שגיאה"}). התיבה תיסרק תקופתית`;
      }
      return { mailboxId: id, warning };
    });
  });

export const testMailbox = createServerFn({ method: "POST" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data: id, context }): Promise<Result<{ problem: string }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      return { problem: await testBox(member.plantId, id) };
    });
  });

export const disconnectMailbox = createServerFn({ method: "POST" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data: id, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      const sql = await getSql();
      const box = (await sql<MailboxRow>`select * from mailboxes where id = ${id} and plant_id = ${member.plantId}`)[0];
      if (!box) throw new MesError("התיבה לא נמצאה");
      await dropSubscription(box);
      await sql`
        update mailboxes set status = 'disconnected', subscription_id = '', subscription_expires = null, client_state = '', delta_link = ''
        where id = ${id}
      `;
      await logMail(member.plantId, "disconnect", `ניתוק ${box.address}`, { mailboxId: id }, member.displayName);
      return true;
    });
  });

export const scanMailboxNow = createServerFn({ method: "POST" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data: id, context }): Promise<Result<{ read: number; proposals: number; skipped: string }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      const sql = await getSql();
      const box = (await sql<{ id: string }>`select id from mailboxes where id = ${id} and plant_id = ${member.plantId}`)[0];
      if (!box) throw new MesError("התיבה לא נמצאה");
      return scanMailbox(id);
    });
  });

export const setMailApprover = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { userId: str(o.userId, 80), on: o.on === true };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      const sql = await getSql();
      const approvers = await sql<{ user_id: string }>`select user_id from members where plant_id = ${member.plantId} and role = 'manager' and can_approve_mail`;
      // מי שמרשה — מנהל מורשה; כשאין אף מורשה במפעל, כל מנהל יכול להרשות את הראשון
      if (approvers.length && !approvers.some((a) => a.user_id === member.userId)) {
        throw new MesError("רק מנהל שמורשה לאשר פעולות מהמייל יכול לתת או להסיר את ההרשאה");
      }
      if (!data.on && approvers.length === 1 && approvers[0]!.user_id === data.userId) {
        throw new MesError("צריך לפחות מנהל אחד שמאשר פעולות מהמייל. קודם מסמנים מנהל אחר");
      }
      const rows = await sql<{ role: string }>`
        update members set can_approve_mail = ${data.on}
        where user_id = ${data.userId} and plant_id = ${member.plantId} and (role = 'manager' or ${data.on} = false)
        returning role
      `;
      if (!rows[0]) throw new MesError("רק מנהל יכול לקבל הרשאה לאשר פעולות מהמייל");
      await logMail(member.plantId, "permission", `${data.on ? "ניתנה" : "הוסרה"} הרשאת אישור מייל`, {}, member.displayName);
      return true;
    });
  });

/* ───────────── תור אישורים ───────────── */

export type ProposalCard = {
  id: string;
  kind: string;
  status: string;
  confidence: number;
  summary: string;
  ambiguity: string;
  /** השליחה האחרונה נכשלה (טיוטה עם שגיאה) */
  sendError: string;
  payload: {
    text?: string;
    topic?: string;
    draft?: { to: string; subject: string; body: string };
    order?: PulledOrder | null;
    customerNew?: boolean;
    /** איפה ההזמנה כבר קיימת (פתיחת פק״ע / שחרור / ברצפה) */
    duplicates?: DupHit[];
    /** מנהל החליט במפורש להמשיך למרות החשד */
    dupReleased?: boolean;
    /** כפילות בביטחון גבוה שהמערכת סגרה לבד (content-match.ts sureDuplicate) */
    autoDuplicate?: boolean;
    /** המיון האוטומטי (mail/triage-shadow.server.ts): ההחלטה, ו־acted כשהמתג פעיל וההחלטה בוצעה */
    triage?: { decision?: string; acted?: boolean; mode?: string; reasons?: string[] };
    /** המיון הפעיל פתח לה טיוטת הזמנה (mail/triage-act.server.ts) — "החזר לתור" מוחק אותה אם לא נגעו בה */
    autoDraft?: { draftId: string; at: string };
    /** ציון הביטחון ומרכיביו (mail/confidence.ts) */
    confidence?: Confidence;
    /** מה שהבדיקה החיה מול ההזמנות הפתוחות מצאה (mail/reconcile.server.ts): sure — אותה הזמנה בוודאות */
    reconcile?: { at: string; sure: boolean; text: string; orderCode: string; jobs: string[] };
    /** המספר כבר קיים אצל אותו לקוח (kind already_open / update): הפקעות, וההבדלים מול מה שבמערכת */
    update?: OrderUpdate;
    /** מה שהשער זיהה במייל (לקוח, מספר, פריטים) — לפני קריאת הקובץ */
    gate?: { customer?: string; orderNo?: string; items?: { item?: string; qty?: string }[] } | null;
    /** הבדיקה האחרונה בחשבשבת: הזמנה / תעודת משלוח / חשבונית עם מספר ההזמנה של הלקוח (mail/hash-check.ts) */
    hashCheck?: HashCheck;
    /** טיוטת ההזמנה נפתחה באישור מפורש, בלי בדיקה או למרות מה שהיא אמרה: מי, מתי ומה היה המצב */
    hashOverride?: { at: string; by: string; gate: HashGate; said: string };
    /** הפריטים בחשבשבת מהבדיקה האחרונה (hashCheckProposal; order-hash-items.server.ts): מק״ט באותיות קטנות → קיים / חסר / לא ידוע */
    hashItems?: { at: string; states: Record<string, HashItemState> };
  };
  /**
   * בדיקות חשבשבת של השורות, כמו בפתיחת ההזמנה (בעלים 25.11, rules/order-hash-checks.ts) — סימון על הטיוטה במקום חלון: פריט חסר בחשבשבת
   * (לאשר פתיחת כרטיס), חסר מק״ט, תיאור מעל 100, מחיר שלא נכנס לשורה 24, מחיר אפס לאישור. index = מספר השורה בהזמנה. רק להזמנה חדשה פתוחה בתור
   */
  hashLines?: (OrderLineFinding & { index: number })[];
  /** המפעל מחובר לחשבשבת: הכרטיס מראה את שורת הבדיקה. מפעל בלי חיבור — אין שורה ואין חובה */
  hashConnected?: boolean;
  /** מה חוסם פתיחה של הזמנה חדשה בלי אישור מפורש ("" — עובר). רק להזמנה חדשה שפתוחה בתור, במפעל מחובר */
  hashGate?: HashGate;
  /** הלקוח של ההזמנה לפי הכרטיסים (ח.פ. / שם). רק להזמנה מהמייל שעוד פתוחה בתור */
  customer?: InboxCustomer;
  /** ההזמנה כבר נפתחה: אותו מספר קיים במערכת (גם פקע שהסתיימה או שיובאה מהמערכת הישנה) */
  existing?: ExistingMatch | null;
  /** השער ראה פריטים, ומהמסמך לא נקראה אף שורה: מה שהשער ראה */
  readFailed?: { item: string; qty: string }[] | null;
  match: Partial<Match>;
  mail: { from: string; fromName: string; subject: string; receivedAt: string; excerpt: string; attachments: { name: string }[]; mailbox: string; owner: string; files: { id: string; name: string }[] };
  decidedBy: string;
  decidedAt: string;
  reason: string;
  result: string;
  createdAt: string;
  /** אפשרויות לעריכה */
  options: { jobs: { id: string; woNo: string; station: string; route: string[] }[]; workers: { userId: string; name: string }[] };
};

const parse = <T>(raw: string, fallback: T): T => {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
};

/** דף בתור האישורים: 100 כברירת מחדל, עד 300 (טעינה מחדש של מה שכבר נטען אחרי פעולה) — אף פעם לא כל התור בבת אחת */
export const PROPOSAL_PAGE = 100;
export const PROPOSAL_PAGE_MAX = 300;

/** הסוגים שאפשר לסנן לפיהם */
export const PROPOSAL_KINDS = ["new_order", "update", "already_open", "instruction", "station_note", "reminder", "status", "customer_status"] as const;
/** גודל דף שהמסך מבקש במפורש (page / pageSize) */
export const PROPOSAL_PAGE_SIZE_MAX = 200;

export type ProposalFilter = {
  tab: "pending" | "blocked" | "done";
  offset: number;
  limit: number;
  /** חיפוש חופשי: נושא, שולח, סיכום ההצעה, מספר ההזמנה והלקוח שנקראו */
  q: string;
  /** תאריך קבלת המייל, לפי שעון ישראל (YYYY-MM-DD) */
  from: string;
  to: string;
  customer: string;
  kind: string;
  /** new — המייל החדש קודם (ברירת המחדל); old — הוותיק קודם, כמו שהיה עד 18.11 */
  sort: "new" | "old" | "conf_low" | "conf_high";
  /** רמת הביטחון (mail/confidence.ts): low מתחת ל־50%, mid 50–80%, high מ־80% ומעלה; "" — הכול */
  conf: "" | "low" | "mid" | "high";
  /** "לבדיקה": מה שהמיון האוטומטי השאיר לאדם (payload.triage.decision = review); "" — הכול */
  triage: "" | "review";
};

/** תאריך אמיתי בלוח (YYYY-MM-DD; לא 2026-13-45), אחרת "" — כדי שסינון גרוע לא יפיל את השאילתה */
function ymd(v: unknown): string {
  const text = str(v, 12);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!m) return "";
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]) ? text : "";
}

/**
 * קלט: "pending" כמו פעם, או { tab, offset, limit } לדפדוף, או { tab, page, pageSize ≤ 200 }, עם הסינון:
 * { q, from, to, customer, kind, sort, conf, triage }. קלט גרוע לא פותח את כל התור ולא נופל.
 */
export function proposalQuery(input: unknown): ProposalFilter {
  const o = typeof input === "string" ? { tab: input } : obj(input);
  const s = str(o.tab, 20);
  let limit = Math.min(PROPOSAL_PAGE_MAX, Math.max(1, num(o.limit, PROPOSAL_PAGE) || PROPOSAL_PAGE));
  let offset = Math.min(1_000_000, num(o.offset, 0));
  if (o.page !== undefined || o.pageSize !== undefined) {
    limit = Math.min(PROPOSAL_PAGE_SIZE_MAX, Math.max(1, num(o.pageSize, PROPOSAL_PAGE) || PROPOSAL_PAGE));
    offset = Math.min(1_000_000, (Math.max(1, num(o.page, 1) || 1) - 1) * limit);
  }
  const kind = str(o.kind, 30);
  return {
    tab: s === "blocked" || s === "done" ? s : "pending",
    offset,
    limit,
    q: str(o.q, 80),
    from: ymd(o.from),
    to: ymd(o.to),
    customer: str(o.customer, 80),
    kind: (PROPOSAL_KINDS as readonly string[]).includes(kind) ? kind : "",
    sort: o.sort === "old" || o.sort === "conf_low" || o.sort === "conf_high" ? o.sort : "new",
    conf: o.conf === "low" || o.conf === "mid" || o.conf === "high" ? o.conf : "",
    triage: o.triage === "review" ? "review" : "",
  };
}

const likeText = (v: string) => `%${v.replace(/[\\%_]/g, "\\$&")}%`;

/**
 * ההזמנות הקיימות של מה שמוצג בדף — שאילתה אחת לכל הדף, לא אחת לכל כרטיס. לכל מספר הזמנה שנקרא: השורות שהמספר שלהן
 * זהה או מכיל אותו (לא מבוטלות, לא חומר עזר), עם המקום של כל פקע. ההכרעה עצמה ב־mail/inbox-match.ts.
 */
async function existingForPage(plantId: string, orderNos: string[]): Promise<ExistingRow[]> {
  const keys = [...new Set(orderNos.map(orderNoKey).filter(Boolean))].slice(0, 300);
  if (!keys.length) return [];
  const sql = await getSql();
  const rows = await sql<{ order_no: string; job_no: string; order_code: string | null; customer: string; floor: number; draft: number; any_wo: number }>`
    select o.order_no, o.job_no, o.order_code, o.customer,
           (select count(*) from work_orders w where w.order_id = o.id and w.status in ('released', 'held'))::int as floor,
           (select count(*) from work_orders w where w.order_id = o.id and w.status = 'draft')::int as draft,
           (select count(*) from work_orders w where w.order_id = o.id and w.status <> 'cancelled')::int as any_wo
    from orders o
    where o.plant_id = ${plantId} and o.cancelled_at is null and not o.aux and o.order_no <> ''
      and regexp_replace(lower(o.order_no), '[^a-z0-9א-ת]', '', 'g') like any (select jsonb_array_elements_text(${JSON.stringify(keys.map((k) => `%${k}%`))}::jsonb))
    order by o.created_at, o.job_no
    limit 3000
  `;
  return rows.map((r) => ({ orderNo: r.order_no, jobNo: r.job_no, orderCode: r.order_code ?? "", customer: r.customer, floor: Number(r.floor), draft: Number(r.draft), anyWo: Number(r.any_wo) }));
}

/** הבדיקה שנשמרה, רק אם היא על המספרים של ההזמנה כמו שהיא עכשיו (קריאה מחדש יכולה לשנות את המספר) */
function freshCheck(payload: ProposalCard["payload"]): HashCheck | undefined {
  const check = payload.hashCheck;
  if (!check) return undefined;
  const now = checkNumbers(payload.order).map(hashNoKey).sort().join("|");
  const then = (check.orderNos ?? []).map(hashNoKey).sort().join("|");
  return now === then ? check : undefined;
}

/** הלקוח לפי הכרטיסים וההזמנה הקיימת, לכרטיסים של הזמנה מהמייל שעוד פתוחים בתור. הכרעה של מנהל ("לא כפילות") נשארת */
async function matchCards(plantId: string, cards: ProposalCard[]): Promise<void> {
  const open = cards.filter((c) => (c.status === "pending" || c.status === "blocked") && c.kind === "new_order" && c.payload.order);
  for (const c of cards) c.readFailed = c.status === "pending" || c.status === "blocked" ? readFailed(c.kind, c.payload) : null;
  // בדיקת חשבשבת: השורה בכרטיס של הזמנה מהמייל, והחובה לפני פתיחה של הזמנה חדשה — רק במפעל שמחובר לחשבשבת (שאילתה אחת לדף)
  const orders = cards.filter((c) => (c.status === "pending" || c.status === "blocked") && ["new_order", "update", "already_open"].includes(c.kind));
  if (orders.length && (await (await hashCheckServer()).hashConnected(plantId))) {
    for (const c of orders) {
      c.hashConnected = true;
      // בדיקה על מספר אחר (ההזמנה נקראה מחדש) לא מוצגת ולא נחשבת
      const check = freshCheck(c.payload);
      if (check) c.payload.hashCheck = check;
      else delete c.payload.hashCheck;
      if (c.kind === "new_order") c.hashGate = approveGate(check);
    }
  }
  if (!open.length) return;
  const sql = await getSql();
  const customers = await sql<{ name: string; tax_id: string }>`select name, tax_id from customers where plant_id = ${plantId}`;
  const rows = await existingForPage(plantId, open.map((c) => c.payload.order?.orderNo ?? ""));
  for (const c of open) {
    const order = c.payload.order!;
    // אותן בדיקות כמו בפתיחת ההזמנה, בלי לשאול את חשבשבת בטעינת הדף: מצב הפריטים מהבדיקה האחרונה שנשמרה על ההצעה
    const states = c.payload.hashItems?.states ?? {};
    c.hashLines = (order.lines ?? [])
      .map((l, index) => {
        const checks = orderLineHashChecks(l, Boolean(order.foreign));
        return { ...checks, item: itemStateOf(checks, states), index };
      })
      .filter(hasFinding);
    c.customer = inboxCustomer(order, customers);
    c.existing = c.payload.dupReleased ? null : existingFor({ orderNo: order.orderNo, customer: c.customer.name || order.customer }, rows);
  }
}

export const listProposals = createServerFn({ method: "GET" })
  .validator(proposalQuery)
  .middleware([authMiddleware])
  .handler(async ({ data: { tab, offset, limit, q, from, to, customer, kind, sort, conf, triage }, context }): Promise<Result<{ items: ProposalCard[]; counts: { pending: number; blocked: number }; total: number; tabTotal: number; offset: number; health: IntakeHealth | null }>> => {
    return settle(async () => {
      const member = await approver(context.userId);
      const sql = await getSql();
      const statuses = tab === "done" ? ["approved", "rejected"] : [tab];
      const filtered = Boolean(q || from || to || customer || kind || conf || triage);
      const qLike = q ? likeText(q) : "";
      const customerLike = customer ? likeText(customer) : "";
      const rows = await sql<{
        id: string;
        kind: string;
        status: string;
        confidence: number;
        summary: string;
        ambiguity: string;
        send_error: string;
        payload: string;
        match: string;
        decided_by_name: string;
        decided_at: string | null;
        reason: string;
        result: string;
        created_at: string;
        from_address: string;
        from_name: string;
        subject: string;
        received_at: string | null;
        excerpt: string;
        attachments: string;
        address: string;
        owner: string | null;
        files: string | null;
      }>`
        select p.id, p.kind, p.status, p.confidence, p.summary, p.ambiguity, p.send_error, p.payload, p.match, p.decided_by_name,
               p.decided_at::text as decided_at, p.reason, p.result, p.created_at::text as created_at,
               m.from_address, m.from_name, m.subject, m.received_at::text as received_at, m.excerpt, m.attachments,
               b.address, (select x.display_name from people_names x where x.user_id = b.user_id and x.plant_id = b.plant_id) as owner,
               (select json_agg(json_build_object('id', f.id, 'name', f.name) order by f.created_at)::text from mail_files f where f.message_id = m.id) as files
        from mail_proposals p
        join mail_messages m on m.id = p.message_id
        join mailboxes b on b.id = m.mailbox_id
        where p.plant_id = ${member.plantId} and p.status in (select jsonb_array_elements_text(${JSON.stringify(statuses)}::jsonb))
          and (${kind} = '' or p.kind = ${kind})
          and (${conf} = '' or (${conf} = 'low' and p.confidence < 0.5) or (${conf} = 'mid' and p.confidence >= 0.5 and p.confidence < 0.8) or (${conf} = 'high' and p.confidence >= 0.8))
          and (${triage} = '' or coalesce((p.payload::jsonb) -> 'triage' ->> 'decision', '') = ${triage})
          and (${qLike} = '' or m.subject ilike ${qLike} or m.from_address ilike ${qLike} or m.from_name ilike ${qLike} or p.summary ilike ${qLike}
               or coalesce((p.payload::jsonb) -> 'order' ->> 'orderNo', '') ilike ${qLike} or coalesce((p.payload::jsonb) -> 'order' ->> 'customer', '') ilike ${qLike})
          and (${customerLike} = '' or coalesce((p.payload::jsonb) -> 'order' ->> 'customer', '') ilike ${customerLike}
               or coalesce((p.match::jsonb) ->> 'customer', '') ilike ${customerLike} or p.summary ilike ${customerLike})
          and (nullif(${from}, '') is null or (coalesce(m.received_at, p.created_at) at time zone 'Asia/Jerusalem')::date >= nullif(${from}, '')::date)
          and (nullif(${to}, '') is null or (coalesce(m.received_at, p.created_at) at time zone 'Asia/Jerusalem')::date <= nullif(${to}, '')::date)
        order by case when ${tab} = 'done' then p.decided_at end desc nulls last,
                 case when ${sort} = 'conf_low' then p.confidence end asc nulls last,
                 case when ${sort} = 'conf_high' then p.confidence end desc nulls last,
                 case when ${sort} in ('new', 'conf_low', 'conf_high') then coalesce(m.received_at, p.created_at) end desc nulls last,
                 case when ${sort} in ('new', 'conf_low', 'conf_high') then p.created_at end desc nulls last,
                 case when ${sort} = 'old' then p.created_at end asc nulls last,
                 p.id
        limit ${limit} offset ${offset}
      `;
      // כמה מתאימים לסינון (בלי סינון: כמה יש בלשונית) — כדי שהמסך יגיד "מציג 100 מתוך 173"
      const matched = filtered
        ? await sql<{ n: number }>`
            select count(*)::int as n
            from mail_proposals p join mail_messages m on m.id = p.message_id
            where p.plant_id = ${member.plantId} and p.status in (select jsonb_array_elements_text(${JSON.stringify(statuses)}::jsonb))
          and (${kind} = '' or p.kind = ${kind})
          and (${conf} = '' or (${conf} = 'low' and p.confidence < 0.5) or (${conf} = 'mid' and p.confidence >= 0.5 and p.confidence < 0.8) or (${conf} = 'high' and p.confidence >= 0.8))
          and (${triage} = '' or coalesce((p.payload::jsonb) -> 'triage' ->> 'decision', '') = ${triage})
          and (${qLike} = '' or m.subject ilike ${qLike} or m.from_address ilike ${qLike} or m.from_name ilike ${qLike} or p.summary ilike ${qLike}
               or coalesce((p.payload::jsonb) -> 'order' ->> 'orderNo', '') ilike ${qLike} or coalesce((p.payload::jsonb) -> 'order' ->> 'customer', '') ilike ${qLike})
          and (${customerLike} = '' or coalesce((p.payload::jsonb) -> 'order' ->> 'customer', '') ilike ${customerLike}
               or coalesce((p.match::jsonb) ->> 'customer', '') ilike ${customerLike} or p.summary ilike ${customerLike})
          and (nullif(${from}, '') is null or (coalesce(m.received_at, p.created_at) at time zone 'Asia/Jerusalem')::date >= nullif(${from}, '')::date)
          and (nullif(${to}, '') is null or (coalesce(m.received_at, p.created_at) at time zone 'Asia/Jerusalem')::date <= nullif(${to}, '')::date)
          `
        : null;
      // כמה יש בכל לשונית — כדי שהמסך יגיד "מציג 100 מתוך 173" ולא יסתיר את השאר
      const counts = await sql<{ status: string; n: number }>`
        select status, count(*)::int as n from mail_proposals where plant_id = ${member.plantId} and status in ('pending', 'blocked', 'approved', 'rejected') group by status
      `;
      const countOf = (...st: string[]) => counts.filter((c) => st.includes(c.status)).reduce((a, c) => a + Number(c.n), 0);
      const jobs = await sql<{ id: string; wo_no: string; station: string | null; route: string | null; customer: string }>`
        select w.id, w.wo_no, o.customer,
               (select s.center_id from route_steps s where s.work_order_id = w.id and s.status = 'active' limit 1) as station,
               (select string_agg(s.center_id, ',' order by s.seq) from route_steps s where s.work_order_id = w.id) as route
        from work_orders w join orders o on o.id = w.order_id
        where w.plant_id = ${member.plantId} and w.status in ('released', 'draft') and w.sheet_ups = 0
        order by w.wo_no desc limit 300
      `;
      const workers = await sql<{ user_id: string; display_name: string }>`
        select user_id, display_name from members where plant_id = ${member.plantId} order by display_name
      `;
      const items: ProposalCard[] = rows.map((r) => {
        const match = parse<Partial<Match>>(r.match, {});
        return {
          id: r.id,
          kind: r.kind,
          status: r.status,
          confidence: Number(r.confidence),
          summary: r.summary,
          ambiguity: r.ambiguity,
          sendError: r.send_error ?? "",
          payload: parse(r.payload, {}),
          match,
          mail: {
            from: r.from_address,
            fromName: r.from_name,
            subject: r.subject,
            receivedAt: r.received_at ?? "",
            excerpt: r.excerpt,
            attachments: parse<{ name: string }[]>(r.attachments, []),
            mailbox: r.address,
            owner: r.owner ?? "",
            files: parse<{ id: string; name: string }[]>(r.files ?? "", []),
          },
          decidedBy: r.decided_by_name,
          decidedAt: r.decided_at ?? "",
          reason: r.reason,
          result: r.result,
          createdAt: r.created_at,
          options: {
            jobs: jobs
              .filter((j) => !match.customer || j.customer === match.customer)
              .slice(0, 80)
              .map((j) => ({ id: j.id, woNo: j.wo_no, station: j.station ?? "", route: (j.route ?? "").split(",").filter(Boolean) })),
            workers: workers.map((w) => ({ userId: w.user_id, name: w.display_name })),
          },
        };
      });
      // הלקוח לפי הכרטיסים, "כבר נפתחה" ו"הקריאה נכשלה" — לכל הדף בשתי שאילתות
      await matchCards(member.plantId, items);
      return {
        items,
        counts: { pending: countOf("pending"), blocked: countOf("blocked") },
        // total — כמה מתאימים לסינון; tabTotal — כמה יש בלשונית בלי סינון
        total: matched ? Number(matched[0]?.n ?? 0) : countOf(...statuses),
        tabTotal: countOf(...statuses),
        offset,
        // הקליטה מהמייל נעצרה / ה־AI לא זמין: המסך אומר את זה מעל התור (רק בדף הראשון)
        health: offset === 0 ? await (await intakeHealthServer()).intakeHealth(sql, member.plantId).catch(() => null) : null,
      };
    });
  });

const NOTE_LABEL: Record<string, string> = { stop: "עצירה", qty: "כמות", date: "תאריך", address: "כתובת אספקה", change: "שינוי" };


export const approveProposal = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const e = obj(o.edits);
    return {
      id: str(o.id, 80),
      edits: { text: str(e.text, 400), woId: str(e.woId, 80), centerId: str(e.centerId, 40), userId: str(e.userId, 80), body: str(e.body, 6000) },
      /** אישור מפורש לפתוח הזמנה חדשה בלי בדיקת חשבשבת, או למרות מה שהיא אמרה */
      hashOk: o.hashOk === true,
      /** אישור מפורש לפתוח הזמנה שחסרות בה שורות מול המסמך (rules/po-complete.ts) */
      linesOk: o.linesOk === true,
    };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ result: string; order?: PulledOrder | null; proposalId?: string }>> => {
    return settle(async () => {
      const member = await approver(context.userId);
      const sql = await getSql();
      const rows = await sql<{ id: string; kind: string; status: string; payload: string; match: string; message_id: string; graph_id: string; address: string; from_address: string; mailbox_id: string; conversation_id: string; subject: string; internet_message_id: string; excerpt: string }>`
        select p.id, p.kind, p.status, p.payload, p.match, p.message_id, m.graph_id, b.address, m.from_address, b.id as mailbox_id, m.conversation_id,
               m.subject, m.internet_message_id, m.excerpt
        from mail_proposals p join mail_messages m on m.id = p.message_id join mailboxes b on b.id = m.mailbox_id
        where p.id = ${data.id} and p.plant_id = ${member.plantId}
      `;
      const p = rows[0];
      if (!p) throw new MesError("ההצעה לא נמצאה");
      if (p.status === "blocked") throw new MesError("כפילות אפשרית. קודם מחליטים: דחייה, או \"הזמנה חדשה בכל זאת\" עם סיבה");
      if (p.status !== "pending") throw new MesError("ההצעה כבר טופלה");
      const payload = parse<ProposalCard["payload"]>(p.payload, {});
      const match = parse<Partial<Match>>(p.match, {});
      const ids = { mailboxId: p.mailbox_id, messageId: p.message_id, proposalId: p.id };
      const decide = async (tx: typeof sql, result: string, from = "pending") => {
        const done = await tx<{ id: string }>`
          update mail_proposals set status = 'approved', decided_by_name = ${member.displayName}, decided_at = now(), result = ${result}
          where id = ${p.id} and status = ${from} returning id
        `;
        if (!done[0]) throw new MesError("ההצעה כבר טופלה");
        await tx`
          insert into mail_events (id, plant_id, mailbox_id, message_id, proposal_id, action, detail, user_name)
          values (${crypto.randomUUID()}, ${member.plantId}, ${ids.mailboxId}, ${ids.messageId}, ${ids.proposalId}, 'approve', ${result.slice(0, 900)}, ${member.displayName})
        `;
      };

      if (p.kind === "instruction" || p.kind === "station_note") {
        const woId = data.edits.woId || match.woId || "";
        const centerId = data.edits.centerId || match.centerId || "";
        const text = (data.edits.text || payload.text || "").trim();
        if (!woId || !centerId) throw new MesError("ההתאמה לא חד־משמעית: בחרו פקע ותחנה לפני האישור. עד אז ההוראה נשארת בתור");
        if (!text) throw new MesError("חסר תוכן להוראה");
        const wo = (
          await sql<{ id: string; wo_no: string; order_id: string; station_notes: string; status: string }>`
            select w.id, w.wo_no, w.order_id, o.station_notes, w.status from work_orders w join orders o on o.id = w.order_id
            where w.id = ${woId} and w.plant_id = ${member.plantId}
          `
        )[0];
        if (!wo || wo.status === "done" || wo.status === "cancelled") throw new MesError("הפקע לא פתוחה. ההוראה לא נכתבה");
        const route = await sql<{ center_id: string }>`select center_id from route_steps where work_order_id = ${woId}`;
        if (!route.some((s) => s.center_id === centerId)) throw new MesError(`התחנה ${centerName(centerId)} לא במסלול של פקע ${wo.wo_no}`);
        const label = p.kind === "instruction" ? `הוראה מהלקוח (${NOTE_LABEL[payload.topic ?? ""] ?? "שינוי"})` : "הערה מהמייל";
        const note = `${label}: ${text} · מ־${p.from_address} · אושר ע״י ${member.displayName}`.slice(0, 400);
        const notes = parse<{ centerId: string; text: string }[]>(wo.station_notes || "[]", []);
        notes.push({ centerId, text: note });
        const snap = await captureSnap(member.plantId, woId);
        const result = `נכתב ל${centerName(centerId)} בפקע ${wo.wo_no}: ${text}`;
        await withTransaction(async (tx) => {
          await decide(tx, result);
          await tx`update orders set station_notes = ${JSON.stringify(notes)} where id = ${wo.order_id}`;
          await tx`
            insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot)
            values (${crypto.randomUUID()}, ${member.plantId}, ${woId}, 'mail', ${`${label} ל${centerName(centerId)}: ${text}`.slice(0, 900)}, ${member.userId}, ${JSON.stringify(snap)})
          `;
        });
        return { result };
      }

      if (p.kind === "reminder") {
        const userId = data.edits.userId || match.userId || "";
        const woId = data.edits.woId || match.woId || null;
        const text = (data.edits.text || payload.text || "").trim();
        if (!userId) throw new MesError("בחרו לאיזה עובד התזכורת");
        const worker = (await sql<{ display_name: string }>`select display_name from members where user_id = ${userId} and plant_id = ${member.plantId}`)[0];
        if (!worker) throw new MesError("העובד לא נמצא");
        let result = "";
        await withTransaction(async (tx) => {
          const made = await tx<{ id: string }>`
            insert into reminders (id, plant_id, user_id, work_order_id, text, source, source_message_id, created_by_name)
            values (${crypto.randomUUID()}, ${member.plantId}, ${userId}, ${woId}, ${text}, ${`מייל מ־${p.from_address}`}, ${p.message_id}, ${member.displayName})
            on conflict do nothing
            returning id
          `;
          result = made[0] ? `נוצרה תזכורת ל${worker.display_name}: ${text}` : `לא נוצרה תזכורת כפולה — כבר קיימת ל${worker.display_name} מאותו מייל`;
          await decide(tx, result);
        });
        return { result };
      }

      if (p.kind === "status" || p.kind === "customer_status") {
        const draft = payload.draft;
        const body = (data.edits.body || draft?.body || "").trim();
        if (!body) throw new MesError("טיוטת התשובה ריקה");
        // כל מענה יוצא מתיבת ה־Gmail. מייל שהועבר מתיבה שלנו — לשולח המקורי
        const to = draft?.to && !draft.to.toLowerCase().endsWith("@plant.example") ? draft.to : (await sendServer()).replyRecipient(p.from_address, p.excerpt);
        const result = `התשובה אושרה ונשלחה ל־${to}`;
        const finish = async () =>
          withTransaction(async (tx) => {
            await decide(tx, result);
            await tx`update mail_proposals set send_started_at = null, send_error = '' where id = ${p.id}`;
          });
        // ההצעה נשארת 'pending' (טיוטה) עד שהתשובה יצאה ונרשמה — אין סטטוס ביניים.
        // send_started_at מסמן ניסיון; לחיצה במקביל נחסמת, וניסיון קודם בלי תוצאה נבדק בפריטים שנשלחו.
        const claim = await sql<{ prev: string | null }>`
          with old as (select id, send_started_at from mail_proposals where id = ${p.id} for update)
          update mail_proposals m set send_started_at = now(), send_error = ''
          from old
          where m.id = old.id and m.status = 'pending'
            and (m.send_started_at is null or m.send_error <> '' or m.send_started_at < now() - interval '2 minutes')
          returning old.send_started_at::text as prev
        `;
        if (!claim[0]) {
          const now = (await sql<{ status: string }>`select status from mail_proposals where id = ${p.id}`)[0];
          throw new MesError(now?.status === "pending" ? "התשובה בשליחה כרגע. נסו שוב בעוד רגע" : "ההצעה כבר טופלה");
        }
        const keepDraft = async (error: string) => {
          await sql`update mail_proposals set send_error = ${error.slice(0, 400)} where id = ${p.id} and status = 'pending'`.catch(() => undefined);
          await incident({ plantId: member.plantId, area: "mail", kind: "reply-send", severity: "high", key: "mail:reply-send", message: `התשובה ללקוח לא נשלחה: ${error}`, fixHint: "בדקו את חיבור תיבת היציאה (ניהול ← תיבת הזמנות) ושלחו שוב" });
        };
        if (claim[0].prev) {
          // ניסיון קודם לא נרשם עד הסוף: בודקים אם התשובה כבר יצאה, ולא שולחים פעמיים
          let already = false;
          try {
            already = await (await sendServer()).plantMailSent(member.plantId, p.id);
          } catch (error) {
            const msg = `לא הצלחתי לבדוק אם התשובה כבר נשלחה (${error instanceof Error ? error.message : "שגיאה"}). לא נשלח שוב`;
            await keepDraft(msg);
            throw new MesError(msg);
          }
          if (already) {
            try {
              await finish();
            } catch {
              await keepDraft("התשובה כבר נשלחה, אבל הסימון נכשל. לחיצה חוזרת תסמן אותה כנשלחה בלי לשלוח שוב");
              throw new MesError("התשובה כבר נשלחה, אבל הסימון נכשל. לחיצה חוזרת תסמן אותה כנשלחה בלי לשלוח שוב");
            }
            return { result };
          }
        }
        try {
          await (await sendServer()).sendPlantMail(member.plantId, {
            to: [to],
            subject: /^\s*re\s*:/i.test(p.subject) ? p.subject : `Re: ${p.subject}`,
            text: body,
            inReplyTo: p.internet_message_id || undefined,
            ref: p.id,
          });
        } catch (error) {
          const msg = error instanceof Error ? error.message : "שגיאה";
          await sql`update mail_proposals set send_started_at = null, send_error = ${`התשובה לא נשלחה: ${msg}`.slice(0, 400)} where id = ${p.id} and status = 'pending'`;
          await logMail(member.plantId, "error", `שליחת התשובה נכשלה: ${msg}`, ids, member.displayName);
          throw new MesError(`התשובה לא נשלחה: ${msg}. ההצעה נשארה בתור`);
        }
        try {
          await finish();
        } catch {
          // נשלח, אבל הרישום נכשל: ההצעה נשארת טיוטה עם שגיאה, ולחיצה חוזרת תמצא את התשובה בפריטים שנשלחו
          await keepDraft("התשובה נשלחה, אבל הסימון נכשל. לחיצה חוזרת תסמן אותה כנשלחה בלי לשלוח שוב");
          throw new MesError("התשובה נשלחה, אבל הסימון נכשל. לחיצה חוזרת תסמן אותה כנשלחה בלי לשלוח שוב");
        }
        return { result };
      }

      if (p.kind === "already_open" || p.kind === "update") {
        // שום דבר לא נכתב להזמנה מכאן: "כבר נפתחה" נסגר, ועדכון מסומן כטופל אחרי שהשינוי נעשה בחלון שינוי ההזמנה
        const u = payload.update;
        const jobs = (u?.jobs ?? []).map((j) => j.jobNo).join(", ");
        const result =
          p.kind === "already_open"
            ? `כבר נפתחה: הזמנה ${u?.orderNo ?? ""}${jobs ? ` · פקע ${jobs}` : ""} — נסגר בלי פתיחה`
            : `עדכון להזמנה ${u?.orderNo ?? ""} סומן כטופל (השינוי נעשה בחלון שינוי ההזמנה): ${u?.text ?? ""}`;
        await withTransaction(async (tx) => decide(tx, result));
        return { result };
      }

      if (p.kind === "new_order") {
        // בדיקה שוב ממש לפני הפתיחה: אולי ההזמנה הגיעה בינתיים (מהמשרד, מתיבה אחרת). בלי החלטה מפורשת — אין שכפול
        if (!payload.dupReleased) {
          const hits = await findOrderDuplicates(member.plantId, payload.order ?? null);
          if (hits.length) {
            const text = duplicateText(hits);
            await sql`
              update mail_proposals set status = 'blocked', payload = ${JSON.stringify({ ...payload, duplicates: hits })},
                     ambiguity = case when ambiguity = '' then ${text} else ambiguity || ${` · ${text}`} end
              where id = ${p.id} and status = 'pending'
            `;
            throw new MesError(`לא נפתח: ${text}. ממשיכים רק בהחלטה מפורשת ("הזמנה חדשה בכל זאת") או דוחים`);
          }
        }
        // חסרות שורות מול המסמך (לקוח ה PO26000104, 19.11: נקלטו 5 מתוך 8): לא נפתח בשקט — רק באישור מפורש של המאשר, שנרשם ביומן
        const missing = payload.order?.linesCheck;
        if (missing && missing.ok === false) {
          if (!data.linesOk) throw new MesError(`לא נפתח: ${missing.note}. אפשר לפתוח בכל זאת באישור מפורש, ולהשלים את השורות במסך ההזמנה`);
          await logMail(member.plantId, "lines_override", `טיוטת הזמנה נפתחה באישור מפורש של ${member.displayName} · ${missing.note}`, ids, member.displayName);
        }
        // חשבשבת (בעלים 18.11: "אין פקע ב־GOLD FLOW" לא מספיק): במפעל מחובר, הזמנה חדשה נפתחת רק אחרי בדיקה מהיממה האחרונה
        // שלא מצאה מסמך — או באישור מפורש של המאשר, שנרשם ביומן עם מה שהבדיקה אמרה
        if (await (await hashCheckServer()).hashConnected(member.plantId)) {
          const check = freshCheck(payload);
          const gate = approveGate(check);
          if (gate && !data.hashOk) throw new MesError(gateRefusal(gate, check));
          if (gate) {
            const said = check ? hashCheckText(check) : "לא נבדק בחשבשבת";
            const override = { at: new Date().toISOString(), by: member.displayName, gate, said };
            await sql`update mail_proposals set payload = jsonb_set(payload::jsonb, '{hashOverride}', ${JSON.stringify(override)}::jsonb)::text where id = ${p.id} and status = 'pending'`;
            await logMail(member.plantId, "hash_override", `טיוטת הזמנה נפתחה באישור מפורש של ${member.displayName} · ${said}`, ids, member.displayName);
          }
        }
        // נפתחת טיוטה במסך פתיחת ההזמנה. ההצעה נשארת ממתינה — ומסומנת "טופל" רק כשההזמנה נשמרת שם
        // (createPurchaseOrder עם mailProposalId). ביטול בלי שמירה — היא עדיין כאן, לא טופלה
        return { result: "נפתחה טיוטת הזמנה לעריכה — ההצעה תסומן כטופלה כשההזמנה תישמר", order: payload.order ?? null, proposalId: p.id };
      }
      throw new MesError("סוג הצעה לא מוכר");
    });
  });

/**
 * דחייה של הצעה אחת — המסלול היחיד לדחייה (כפתור בכרטיס, "כבר נפתחה" בלחיצה אחת, ודחייה של כמה יחד).
 * learn = false: הדחייה אינה אומרת "זו לא הזמנה" (כפילות) — לא נשמרת כדוגמה שלילית למסנן.
 */
async function rejectOne(member: Member, id: string, reason: string, learn: boolean): Promise<void> {
  const why = reason.trim();
  if (why.length < 3) throw new MesError("חובה לכתוב סיבת דחייה");
  await withTransaction(async (tx) => {
    const rows = await tx<{ id: string; message_id: string }>`
      update mail_proposals set status = 'rejected', decided_by_name = ${member.displayName}, decided_at = now(), reason = ${why}
      where id = ${id} and plant_id = ${member.plantId} and status in ('pending', 'blocked') returning id, message_id
    `;
    if (!rows[0]) throw new MesError("ההצעה כבר טופלה או לא נמצאה");
    await tx`
      insert into mail_events (id, plant_id, message_id, proposal_id, action, detail, user_name)
      values (${crypto.randomUUID()}, ${member.plantId}, ${rows[0].message_id}, ${id}, 'reject', ${`נדחה: ${why}`}, ${member.displayName})
    `;
  });
  if (!learn) return;
  // הזמנה מתיבת ה־Gmail שנדחתה: דוגמה שלילית למסנן (שולח, נושא, צורת הקבצים). אחרי הטרנזקציה
  const { learnRejected } = await import("@/lib/mes/mail/order-gate.server");
  await learnRejected(member.plantId, id, why).catch(() => undefined);
}

/** "כבר נפתחה": הסיבה נבנית בשרת מההזמנה הקיימת עכשיו (לא ממה שהמסך שלח). אין הזמנה כזו של אותו לקוח — מסרבים */
async function duplicateReasonFor(plantId: string, id: string): Promise<{ reason: string; jobNos: string[] }> {
  const sql = await getSql();
  const p = (await sql<{ kind: string; payload: string }>`select kind, payload from mail_proposals where id = ${id} and plant_id = ${plantId}`)[0];
  if (!p) throw new MesError("ההצעה כבר טופלה או לא נמצאה");
  const order = parse<ProposalCard["payload"]>(p.payload, {}).order;
  if (p.kind !== "new_order" || !order) throw new MesError("רק הזמנה מהמייל נדחית ככפילות");
  const customers = await sql<{ name: string; tax_id: string }>`select name, tax_id from customers where plant_id = ${plantId}`;
  const found = existingFor({ orderNo: order.orderNo, customer: inboxCustomer(order, customers).name || order.customer }, await existingForPage(plantId, [order.orderNo]));
  // גם מה שנמצא בחשבשבת (בדיקה מהיממה האחרונה, של אותו לקוח) הוא "כבר נפתחה": ההזמנה קיימת שם גם כשאין לה פקע כאן
  const payload = parse<ProposalCard["payload"]>(p.payload, {});
  const check = freshCheck(payload);
  const inHash = check && approveGate(check) === "found" ? check : null;
  if (found?.canReject) {
    const reason = inHash ? `${duplicateReason(found)} · בחשבשבת: ${hashDocsText(inHash.docs.filter((d) => d.sameCustomer))}`.slice(0, 300) : duplicateReason(found);
    return { reason, jobNos: found.jobs.map((j) => j.jobNo).filter(Boolean) };
  }
  if (inHash) return { reason: hashDuplicateReason(inHash), jobNos: [] };
  throw new MesError("לא נמצאה הזמנה קיימת עם המספר הזה אצל אותו לקוח — דחייה רגילה, עם סיבה");
}

export const rejectProposal = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { id: str(o.id, 80), reason: str(o.reason, 300), duplicate: o.duplicate === true };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await approver(context.userId);
      // "כבר נפתחה" בלחיצה אחת: בלי הקלדת סיבה, ובלי ללמד את המסנן "לא הזמנה"
      if (data.duplicate) {
        const dup = await duplicateReasonFor(member.plantId, data.id);
        await rejectOne(member, data.id, dup.reason, false);
        // לולאת הלמידה (מתג, כבוי כברירת מחדל): איך המשרד הזין ביד את מה שהקורא כבר נתן. רק מתעד, אחרי הדחייה
        const { captureManualMatch } = await import("@/lib/mes/mail/learning-capture.server");
        await captureManualMatch(member.plantId, data.id, dup.jobNos, "manual-match", member.displayName);
      }
      else await rejectOne(member, data.id, data.reason, true);
      return true;
    });
  });

export type BulkRejectMode = "reject" | "not_relevant" | "duplicate";
export type BulkRejectResult = { done: number; failed: { id: string; subject: string; error: string }[] };
/** כמה הצעות נדחות בבקשה אחת */
export const BULK_REJECT_MAX = 200;

/**
 * דחייה של כמה הצעות יחד, עם סיבה אחת: כל אחת עוברת באותו מסלול של דחייה בודדת (rejectOne), ומה שלא נדחה חוזר עם הסיבה שלו.
 * reject — דחייה רגילה · not_relevant — "לא רלוונטי" (מלמד את המסנן, כמו דחייה) · duplicate — כפילות (לא מלמד "לא הזמנה").
 * אין אישור של כמה יחד: אישור פותח הזמנה, שולח תשובה או כותב לתחנה — אחד אחד.
 */
export const rejectProposals = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const ids = Array.isArray(o.ids) ? [...new Set(o.ids.map((x) => str(x, 80)).filter(Boolean))] : [];
    const mode: BulkRejectMode = o.mode === "not_relevant" || o.mode === "duplicate" ? o.mode : "reject";
    return { ids, reason: str(o.reason, 280), mode };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<BulkRejectResult>> => {
    return settle(async () => {
      const member = await approver(context.userId);
      if (!data.ids.length) throw new MesError("לא נבחרו הצעות");
      if (data.ids.length > BULK_REJECT_MAX) throw new MesError(`אפשר לדחות עד ${BULK_REJECT_MAX} הצעות בפעם אחת`);
      const typed = data.reason.trim();
      if (typed.length < 3) throw new MesError("חובה לכתוב סיבה אחת לכל מה שנבחר");
      const reason = data.mode === "not_relevant" ? `לא רלוונטי: ${typed}` : data.mode === "duplicate" ? `כפילות: ${typed}` : typed;
      const sql = await getSql();
      const subjects = await sql<{ id: string; subject: string }>`
        select p.id, m.subject from mail_proposals p join mail_messages m on m.id = p.message_id
        where p.plant_id = ${member.plantId} and p.id in (select jsonb_array_elements_text(${JSON.stringify(data.ids)}::jsonb))
      `;
      const out: BulkRejectResult = { done: 0, failed: [] };
      for (const id of data.ids) {
        try {
          await rejectOne(member, id, reason, data.mode !== "duplicate");
          out.done += 1;
        } catch (error) {
          out.failed.push({ id, subject: subjects.find((s) => s.id === id)?.subject ?? "", error: error instanceof MesError ? error.message : "הדחייה נכשלה" });
        }
      }
      return out;
    });
  });

/**
 * בדיקת חשבשבת להצעה אחת: יש שם הזמנה / תעודת משלוח / חשבונית עם מספר ההזמנה של הלקוח? (mail/hash-check.ts)
 * התוצאה נשמרת על ההצעה ונרשמת ביומן. קריאה בלבד מול חשבשבת; יכולה לקחת עד כדקה וחצי כשהסוכן בשרת מתעורר.
 */
export const hashCheckProposal = createServerFn({ method: "POST" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data: id, context }): Promise<Result<{ check: HashCheck; text: string }>> => {
    return settle(async () => {
      const member = await approver(context.userId);
      const sql = await getSql();
      const p = (await sql<{ id: string; kind: string; status: string; payload: string; message_id: string }>`
        select id, kind, status, payload, message_id from mail_proposals where id = ${id} and plant_id = ${member.plantId}
      `)[0];
      if (!p || !["new_order", "update", "already_open"].includes(p.kind)) throw new MesError("רק הזמנה מהמייל נבדקת בחשבשבת");
      if (p.status !== "pending" && p.status !== "blocked") throw new MesError("ההצעה כבר טופלה");
      const order = parse<ProposalCard["payload"]>(p.payload, {}).order ?? null;
      // הלקוח לפי הכרטיס (ח.פ. / שם), עם מספר הלקוח שלו בחשבשבת: מסמך על חשבון אחר אינו אותה הזמנה
      const cards = await sql<{ name: string; tax_id: string; customer_no: string }>`select name, tax_id, customer_no from customers where plant_id = ${member.plantId}`;
      const card = inboxCustomer(order, cards);
      const accountKey = card.name ? (cards.find((c) => c.name === card.name)?.customer_no ?? "") : "";
      const check: HashCheck = (await (await hashCheckServer()).hashConnected(member.plantId))
        ? await (await hashCheckServer()).runHashCheck(member.plantId, member.userId, member.displayName, order, { name: card.name || order?.customer || "", accountKey })
        : { at: new Date().toISOString(), by: member.displayName, orderNos: checkNumbers(order), state: "unreachable", docs: [], note: "המפעל לא מחובר לחשבשבת" };
      const text = hashCheckText(check);
      await sql`update mail_proposals set payload = jsonb_set(payload::jsonb, '{hashCheck}', ${JSON.stringify(check)}::jsonb)::text where id = ${p.id} and plant_id = ${member.plantId}`;
      // הזמנה חדשה: גם הפריטים שלה מול חשבשבת (בעלים 25.11) — הטיוטה מסמנת פריט חסר, לאישור פתיחת כרטיס. חשבשבת לא ענתה על ההזמנה —
      // לא שואלים שוב על הפריטים (נשארים "לא נבדקו"); פריט שלא ענו עליו — "לא ידוע", בלי סימון
      const codes = p.kind === "new_order" && check.state !== "unreachable" ? codesToCheck(order?.lines ?? []) : [];
      if (codes.length) {
        const { hashItemStates } = await import("@/lib/mes/order-hash-items.server");
        const hashItems = { at: new Date().toISOString(), states: await hashItemStates(member.plantId, member.userId, codes) };
        await sql`update mail_proposals set payload = jsonb_set(payload::jsonb, '{hashItems}', ${JSON.stringify(hashItems)}::jsonb)::text where id = ${p.id} and plant_id = ${member.plantId}`;
      }
      await logMail(member.plantId, "hash_check", text, { messageId: p.message_id, proposalId: p.id }, member.displayName);
      return { check, text };
    });
  });

/**
 * קריאה מחדש של הזמנה מהמייל: הקובץ השמור (סרוק — מהתמונה) יחד עם הוראות גוף המייל. ההצעה חוזרת ל"ממתין לאישור"
 * עם מה שנקרא עכשיו (גם אם אושרה — אישור רק פותח טיוטה, לא הזמנה).
 */
export const rereadProposal = createServerFn({ method: "POST" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data: id, context }): Promise<Result<{ summary: string }>> => {
    return settle(async () => {
      const member = await approver(context.userId);
      const sql = await getSql();
      const p = (await sql<{ id: string; kind: string; status: string; payload: string; message_id: string; from_address: string; subject: string }>`
        select p.id, p.kind, p.status, p.payload, p.message_id, m.from_address, m.subject
        from mail_proposals p join mail_messages m on m.id = p.message_id
        where p.id = ${id} and p.plant_id = ${member.plantId}
      `)[0];
      if (!p || !["new_order", "already_open", "update"].includes(p.kind)) throw new MesError("רק הזמנה מהמייל נקראת מחדש");
      if (p.status === "rejected") throw new MesError("ההצעה נדחתה");
      const payload = parse<ProposalCard["payload"] & Record<string, unknown>>(p.payload, {});
      const body = String((await sql<{ excerpt: string }>`select excerpt from mail_messages where id = ${p.message_id}`)[0]?.excerpt ?? "");
      // הודעה שנשמרה בלי הקבצים שלה (PDF מוטמע שנזרק עד 25.11): מושכים אותם שוב מהתיבה, כל עוד המייל שם
      const { refetchMissingFiles } = await import("@/lib/mes/mail/gmail.server");
      await refetchMissingFiles(member.plantId, p.message_id).catch((error: unknown) => console.error(`refetch mail files failed: ${error instanceof Error ? error.message : String(error)}`));
      const files = await sql<{ name: string; mime: string; data: string }>`select name, mime, data from mail_files where message_id = ${p.message_id} order by name`;
      // אותו מסלול כמו בקליטה (mailOrders): עם קובץ — רק מה שבקובץ, בלי השלמת לקוח מהשולח או מגוף המייל;
      // כמה PDF — הקובץ של ההצעה הזו. בלי קובץ — גוף המייל, השולח וההחלטה של השער
      const { mailOrders } = await import("@/lib/mes/mail/gmail.server");
      const { loadMailFile } = await import("@/lib/mes/files/mail-file-store.server");
      const gate = (payload.gate as Parameters<typeof mailOrders>[3] | undefined) ?? { isOrder: true, reason: "", customer: "", orderNo: "", items: [], by: "rule" };
      const drafts = await mailOrders(
        member.plantId,
        await Promise.all(files.map(async (f) => ({ name: f.name, contentType: f.mime, content: (await loadMailFile(f.data)) ?? failMissingFile(f.name) }))),
        { body, subject: p.subject, from: p.from_address },
        gate,
      );
      // טיוטה שאוחדה מכמה קבצים עם אותו מספר הזמנה נקראת "a.pdf + b.pdf" (order-files.ts)
      const draft = drafts.find((d) => d.file && (d.file === payload.file || d.file.split(" + ").includes(String(payload.file ?? "")))) ?? drafts[0];
      if (draft?.error && !draft.order) throw new MesError(draft.error);
      const { withItemMemory } = await import("@/lib/mes/mail/item-memory.server");
      const order: PulledOrder = await withItemMemory(member.plantId, draft?.order ?? ({ customer: "", orderNo: "", lines: [], foreign: false, layoutNotes: [] } as unknown as PulledOrder));
      // אחרי קריאה מחדש: שוב, המספר כבר קיים? ("הזמנה חדשה בכל זאת" של מנהל נשארת הזמנה חדשה)
      const { knownOrder } = await import("@/lib/mes/mail/order-update.server");
      const known = payload.dupReleased ? null : await knownOrder(member.plantId, order, { subject: p.subject, file: draft?.file ?? "", skipProposalId: p.id });
      const hits = known ? [] : await findOrderDuplicates(member.plantId, order);
      const dup = duplicateText(hits);
      // הקריאה מחדש מחשבת גם את ציון הביטחון מחדש (mail/confidence.ts)
      const confidence = scoreOrder({ order, file: draft?.file ?? "", known, duplicates: hits.length });
      const summary = known?.summary ?? `הזמנה מהמייל${order.customer ? ` מ${order.customer}` : ""}${order.orderNo ? ` · ${order.orderNo}` : ""}${order.lines.length ? ` · ${order.lines.length} שורות` : ""}`;
      await sql`
        update mail_proposals set status = ${dup && !payload.dupReleased ? "blocked" : "pending"}, summary = ${summary.slice(0, 600)},
               kind = ${known?.kind ?? "new_order"}, confidence = ${confidence.score},
               payload = ${JSON.stringify({ ...payload, order, file: draft?.file ?? "", duplicates: hits, update: known ?? undefined, confidence })},
               ambiguity = ${[...(order.layoutNotes ?? []), dup].filter(Boolean).join(" · ")}
        where id = ${id}
      `;
      await logMail(member.plantId, "reread", `קריאה מחדש: ${summary}`, { proposalId: id }, member.displayName);
      return { summary };
    });
  });

/** כפילות אפשרית: המנהל מחליט שזו בכל זאת הזמנה חדשה (עם סיבה) — ההצעה חוזרת לתור לאישור */
export const releaseDuplicate = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { id: str(o.id, 80), reason: str(o.reason, 300) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await approver(context.userId);
      if (data.reason.trim().length < 3) throw new MesError("כתבו למה זו לא כפילות");
      const sql = await getSql();
      const rows = await sql<{ id: string }>`
        update mail_proposals set status = 'pending', kind = 'new_order', ambiguity = ambiguity || ${` · שוחרר: ${data.reason.trim()} (${member.displayName})`},
               decided_by_name = '', decided_at = null, reason = '',
               payload = (jsonb_set(payload::jsonb, '{dupReleased}', 'true'::jsonb) - 'autoDuplicate')::text
        where id = ${data.id} and plant_id = ${member.plantId}
          and (status = 'blocked' or (status = 'pending' and kind in ('already_open', 'update'))
               -- כפילות שהמערכת סגרה לבד (content-match.server.ts): המנהל יכול להחזיר אותה לתור
               or (status = 'rejected' and decided_by_name = 'מערכת' and (payload::jsonb ->> 'autoDuplicate') = 'true')) returning id
      `;
      if (!rows[0]) throw new MesError("ההצעה לא חסומה");
      await logMail(member.plantId, "unblock", `לא כפילות: ${data.reason.trim()}`, { proposalId: data.id }, member.displayName);
      return true;
    });
  });

/** סגירה אוטומטית של כפילות ודאית: המתג של המפעל. כבוי כברירת מחדל; רק הבעלים מדליק ומכבה */
export const intakeAutoClose = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { set: o.on === true || o.on === false, on: o.on === true };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      const { autoCloseOn, setAutoClose } = await import("@/lib/mes/mail/content-match.server");
      if (!data.set) return autoCloseOn(member.plantId);
      requireRole(member, "owner");
      const on = await setAutoClose(member.plantId, data.on);
      await logMail(member.plantId, "settings", `סגירה אוטומטית של כפילות ודאית: ${on ? "דולקת" : "כבויה"}`, {}, member.displayName);
      return on;
    });
  });

export type QueueRecheck = import("@/lib/mes/mail/reconcile.server").ReconcileResult;

/**
 * "בדיקה מחדש" של התור מול ההזמנות שכבר נפתחו (mail/reconcile.server.ts, T1). ברירת המחדל — רק מה היה נסגר, בלי לכתוב כלום (גם dryRun: true).
 * apply: true: כפילות ודאית נסגרת רק כשהמתג של המפעל דולק; אחרת רק הטקסט שעל הכרטיס מתעדכן.
 */
export const recheckQueue = createServerFn({ method: "POST" })
  // ברירת המחדל: בדיקה בלי לכתוב כלום. מעבר אמיתי — רק עם apply: true (מנהל הקליטה, 22.11)
  .validator((input: unknown) => ({ dryRun: obj(input).apply !== true, includeWeak: obj(input).includeWeak === true }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<QueueRecheck>> => {
    return settle(async () => {
      const member = await approver(context.userId);
      const { reconcileOpenProposals } = await import("@/lib/mes/mail/reconcile.server");
      // "החל": ברירת המחדל — רק הודאיים; התאמות חלשות נכתבות רק כשסומן במפורש "כלול גם חלשות"
      const res = await reconcileOpenProposals(member.plantId, { dryRun: data.dryRun, writeWeak: data.includeWeak });
      if (!data.dryRun) await logMail(member.plantId, "recheck", `בדיקה מחדש של התור: ${res.checked} נבדקו · ${res.sure} כבר נפתחו בוודאות · ${res.weak} אולי · ${res.closed} נסגרו`, {}, member.displayName);
      return res;
    });
  });

/**
 * מפתח הקריאה בלבד של בוט הקליטה (GET /api/intake-health, mail/intake-bot.server.ts): מצב, יצירה (מוצג פעם אחת) וביטול. בעלים בלבד.
 * הבוט לא מקבל can_approve_mail ולא כותב כלום.
 */
export const intakeBotKey = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ action: obj(input).action === "create" ? "create" : obj(input).action === "revoke" ? "revoke" : "status" }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ active: boolean; keyAt: string; seenAt: string; createdBy: string; token: string }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "owner");
      const bot = await import("@/lib/mes/mail/intake-bot.server");
      const sql = await getSql();
      let token = "";
      if (data.action === "create") {
        token = await bot.createIntakeBotKey(sql, member.plantId, member.displayName);
        await logMail(member.plantId, "settings", "נוצר מפתח קריאה בלבד לבוט הקליטה", {}, member.displayName);
      } else if (data.action === "revoke") {
        await bot.revokeIntakeBotKey(sql, member.plantId);
        await logMail(member.plantId, "settings", "בוטל מפתח הקריאה של בוט הקליטה", {}, member.displayName);
      }
      return { ...(await bot.intakeBotStatus(sql, member.plantId)), token };
    });
  });

/**
 * מיון אוטומטי של תור הקליטה (CTO 24.11.2026): המתג של המפעל — off / shadow / on. בעלים בלבד, ונרשם ביומן.
 * mail/triage-shadow.server.ts (צל), mail/triage-act.server.ts (פעיל)
 */
export const intakeTriageMode = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { mode: o.mode === "off" || o.mode === "shadow" || o.mode === "on" ? o.mode : "" };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ mode: "off" | "shadow" | "on" }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "owner");
      const { triageMode } = await import("@/lib/mes/mail/triage-shadow.server");
      const sql = await getSql();
      if (data.mode && data.mode !== (await triageMode(sql, member.plantId))) {
        await sql`update plants set intake_auto_triage = ${data.mode} where id = ${member.plantId}`;
        const said =
          data.mode === "on"
            ? "מיון אוטומטי: פעיל — כפילות ו\"לא רלוונטי\" נסגרים לבד, הזמנה ברורה נפתחת כטיוטה והודעה לעובדת המשרד"
            : data.mode === "shadow"
              ? "מיון אוטומטי: מצב צל (רק רושם, לא פועל)"
              : "מיון אוטומטי: כבוי";
        await logMail(member.plantId, "settings", said, {}, member.displayName);
      }
      return { mode: await triageMode(sql, member.plantId) };
    });
  });

/**
 * The customer's item memory (INTAKE-C, docs/specs/intake-learning-build.md §5): the plant's switch — off / shadow / on — and the
 * entries the office contradicted (flagged, or stopped). Owner only, and written to the log. mail/item-memory.server.ts
 */
export const intakeItemMemory = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { mode: (o.mode === "off" || o.mode === "shadow" || o.mode === "on" ? o.mode : "") as "off" | "shadow" | "on" | "" };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ mode: "off" | "shadow" | "on"; contradicted: import("@/lib/mes/mail/item-memory.server").MemoryEntryCard[] }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "owner");
      const memory = await import("@/lib/mes/mail/item-memory.server");
      if (data.mode && data.mode !== (await memory.itemMemoryMode(member.plantId))) {
        await memory.setItemMemoryMode(member.plantId, data.mode);
        const said = data.mode === "on" ? "זיכרון הפריטים של הלקוח: פעיל — מק״ט שהמשרד תמיד מקליד מתמלא לבד ומסומן \"מהזיכרון\"" : data.mode === "shadow" ? "זיכרון הפריטים של הלקוח: מצב צל (רק רושם)" : "זיכרון הפריטים של הלקוח: כבוי";
        await logMail(member.plantId, "settings", said, {}, member.displayName);
      }
      return { mode: await memory.itemMemoryMode(member.plantId), contradicted: await memory.contradictedEntries(member.plantId, 20) };
    });
  });

/**
 * The cheapest model that is good enough for a format (INTAKE-C part 3, design §5): the plant's switch — off / shadow / on — the target
 * score, what the rule chose per format beside today's model, and "evaluate now" on stored orders (capped: 8 model calls a press).
 * Owner only, and written to the log. ai/model-choice.server.ts, ai/model-reeval.server.ts
 */
export const intakeModelChoice = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const target = Math.round(Number(o.target));
    return { mode: (o.mode === "off" || o.mode === "shadow" || o.mode === "on" ? o.mode : "") as "off" | "shadow" | "on" | "", target: Number.isFinite(target) && target >= 50 && target <= 100 ? target : 0, evaluate: o.evaluate === true };
  })
  .middleware([authMiddleware])
  .handler(
    async ({ data, context }): Promise<Result<{ mode: "off" | "shadow" | "on"; target: number; formats: import("@/lib/mes/ai/model-choice.server").FormatChoiceRow[]; evaluated: { examples: number; calls: number; why: string } | null }>> => {
      return settle(async () => {
        const member = await requireMember(context.userId);
        requireRole(member, "owner");
        const choice = await import("@/lib/mes/ai/model-choice.server");
        const before = await choice.choiceSettings(member.plantId);
        if ((data.mode && data.mode !== before.mode) || (data.target && data.target !== before.target)) {
          const now = await choice.setChoiceSettings(member.plantId, { ...(data.mode ? { mode: data.mode } : {}), ...(data.target ? { target: data.target } : {}) });
          const said = now.mode === "on" ? "פעיל — המודל הזול שעומד ביעד קורא את הפורמט" : now.mode === "shadow" ? "מצב צל (רק רושם איזה מודל היה נבחר)" : "כבוי";
          await logMail(member.plantId, "settings", `בחירת המודל הזול שמספיק טוב: ${said} · יעד ${now.target}`, {}, member.displayName);
        }
        let evaluated: { examples: number; calls: number; why: string } | null = null;
        if (data.evaluate) {
          const { reevaluateFormats } = await import("@/lib/mes/ai/model-reeval.server");
          const res = await reevaluateFormats(member.plantId, { maxCalls: 8, budgetMs: 110_000 });
          evaluated = { examples: res.examples, calls: res.calls, why: res.why };
          await logMail(member.plantId, "settings", `בחירת המודל: נקראו שוב ${res.examples} הזמנות שמורות ב־${res.calls} קריאות מודל${res.why ? ` (${res.why})` : ""}`, {}, member.displayName);
        }
        const now = await choice.choiceSettings(member.plantId);
        return { mode: now.mode, target: now.target, formats: await choice.choiceReport(member.plantId, 30), evaluated };
      });
    },
  );

/** המפתח של בוט הוואטסאפ לתור ההודעות לעובדת המשרד (/api/intake-notices, mail/intake-notices.server.ts): מצב, יצירה (מוצג פעם אחת) וביטול. בעלים בלבד */
export const intakeNoticesKey = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ action: obj(input).action === "create" ? "create" : obj(input).action === "revoke" ? "revoke" : "status" }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ active: boolean; keyAt: string; seenAt: string; createdBy: string; token: string }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "owner");
      const bot = await import("@/lib/mes/mail/intake-notices.server");
      const sql = await getSql();
      let token = "";
      if (data.action === "create") {
        token = await bot.createNoticeBotKey(sql, member.plantId, member.displayName);
        await logMail(member.plantId, "settings", "נוצר מפתח לבוט ההודעות של הקליטה (וואטסאפ)", {}, member.displayName);
      } else if (data.action === "revoke") {
        await bot.revokeNoticeBotKey(sql, member.plantId);
        await logMail(member.plantId, "settings", "בוטל המפתח של בוט ההודעות של הקליטה", {}, member.displayName);
      }
      return { ...(await bot.noticeBotStatus(sql, member.plantId)), token };
    });
  });

/**
 * "החזר לתור" (מיון אוטומטי, שלב 3): מבטל סגירה ככפילות, סגירה כ"לא רלוונטי" או טיוטה אוטומטית — ההצעה חוזרת לממתין, והמיון לא
 * נוגע בה שוב. מי שמאשר מיילים. mail/triage-act.server.ts undoTriage
 */
export const undoTriage = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ id: str(obj(input).id, 80) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ undone: boolean; was: string; draftKept: boolean }>> => {
    return settle(async () => {
      const member = await approver(context.userId);
      if (!data.id) throw new MesError("חסרה הצעה");
      const { undoTriage: undo } = await import("@/lib/mes/mail/triage-act.server");
      const res = await undo(member.plantId, data.id, member.displayName);
      return { undone: res.undone, was: res.was, draftKept: Boolean(res.draftKept) };
    });
  });

/** למסך האישורים: המתג של הסגירה האוטומטית, והאם מי שמסתכל הוא הבעלים (רק הוא משנה) */
export const queueSettings = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<{ autoClose: boolean; owner: boolean }>> => {
    return settle(async () => {
      const member = await approver(context.userId);
      const { autoCloseOn } = await import("@/lib/mes/mail/content-match.server");
      return { autoClose: await autoCloseOn(member.plantId), owner: hasRole(member, "owner") };
    });
  });

/** לולאת הלמידה: מתג התיעוד של המפעל. כבוי כברירת מחדל; רק הבעלים רואה, מדליק ומכבה (docs/intake-learning-loop.md) */
export const intakeLearningCapture = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { set: o.on === true || o.on === false, on: o.on === true };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "owner");
      const { learningCaptureOn, setLearningCapture } = await import("@/lib/mes/mail/learning-capture.server");
      if (!data.set) return learningCaptureOn(member.plantId);
      const on = await setLearningCapture(member.plantId, data.on);
      await logMail(member.plantId, "settings", `תיעוד לולאת הלמידה (קריאה מול הזנה ידנית): ${on ? "דולק" : "כבוי"}`, {}, member.displayName);
      return on;
    });
  });

/** ההתכנסות לכל לקוח ופורמט ושבוע: כמה הצעות נבדקו וכמה מהן נקראו בלי תיקון. בעלים בלבד */
export const intakeLearningReport = createServerFn({ method: "GET" })
  .validator((input: unknown) => ({ weeks: Number(obj(input).weeks) || 8 }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ customer: string; formatKey: string; week: string; reads: number; clean: number }[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "owner");
      const { learningReport } = await import("@/lib/mes/mail/learning-capture.server");
      return learningReport(member.plantId, data.weeks);
    });
  });

/** עלות מוערכת לקריאה לפי מודל ופורמט (מחירי Vercel AI Gateway, שימוש בטוקנים מהקריאות שנשמרו). בעלים בלבד */
export const intakeCostReport = createServerFn({ method: "GET" })
  .validator((input: unknown) => ({ days: Number(obj(input).days) || 30 }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<import("@/lib/mes/ai/model-cost-report.server").CostReport>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "owner");
      const { costReport } = await import("@/lib/mes/ai/model-cost-report.server");
      return costReport(member.plantId, data.days);
    });
  });

/* ───────────── יומן והתעלמות ───────────── */

export const mailLog = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<{ id: string; action: string; detail: string; user: string; at: string }[]>> => {
    return settle(async () => {
      const member = await approver(context.userId);
      const sql = await getSql();
      const rows = await sql<{ id: string; action: string; detail: string; user_name: string; created_at: string }>`
        select id, action, detail, user_name, created_at::text as created_at from mail_events
        where plant_id = ${member.plantId} order by created_at desc limit 200
      `;
      return rows.map((r) => ({ id: r.id, action: r.action, detail: r.detail, user: r.user_name, at: r.created_at }));
    });
  });

export const listIgnore = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<{ id: string; kind: string; value: string; by: string }[]>> => {
    return settle(async () => {
      const member = await approver(context.userId);
      const sql = await getSql();
      const rows = await sql<{ id: string; kind: string; value: string; created_by_name: string }>`
        select id, kind, value, created_by_name from mail_ignore where plant_id = ${member.plantId} order by created_at desc
      `;
      return rows.map((r) => ({ id: r.id, kind: r.kind, value: r.value, by: r.created_by_name }));
    });
  });

export const addIgnore = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const kind = str(o.kind, 10);
    return { kind: kind === "domain" || kind === "folder" ? kind : "sender", value: str(o.value, 200).toLowerCase() };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await approver(context.userId);
      if (!data.value) throw new MesError("חסר ערך");
      const sql = await getSql();
      await sql`
        insert into mail_ignore (id, plant_id, kind, value, created_by_name) values (${crypto.randomUUID()}, ${member.plantId}, ${data.kind}, ${data.value}, ${member.displayName})
        on conflict (plant_id, kind, value) do nothing
      `;
      await logMail(member.plantId, "ignore", `סומן כלא־רלוונטי: ${data.kind} ${data.value}`, {}, member.displayName);
      return true;
    });
  });

export const removeIgnore = createServerFn({ method: "POST" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data: id, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await approver(context.userId);
      const sql = await getSql();
      await sql`delete from mail_ignore where id = ${id} and plant_id = ${member.plantId}`;
      return true;
    });
  });

/* ───────────── תזכורות לעובד ───────────── */

export type ReminderCard = { id: string; text: string; woId: string; woNo: string; source: string; by: string; at: string };

/** התזכורות הפתוחות של המשתמש עצמו (עובד רואה רק את שלו) */
export const myReminders = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<ReminderCard[]>> => {
    return settle(async () => {
      // רק התזכורות של המשתמש עצמו: פתוח גם לספק
      const member = await requireMember(context.userId, { partner: true });
      const sql = await getSql();
      const rows = await sql<{ id: string; text: string; work_order_id: string | null; wo_no: string | null; source: string; created_by_name: string; created_at: string }>`
        select r.id, r.text, r.work_order_id, w.wo_no, r.source, r.created_by_name, r.created_at::text as created_at
        from reminders r left join work_orders w on w.id = r.work_order_id
        where r.plant_id = ${member.plantId} and r.user_id = ${member.userId} and r.done_at is null
        order by r.created_at desc
      `;
      return rows.map((r) => ({ id: r.id, text: r.text, woId: r.work_order_id ?? "", woNo: r.wo_no ?? "", source: r.source, by: r.created_by_name, at: r.created_at }));
    });
  });

export const doneReminder = createServerFn({ method: "POST" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data: id, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId, { partner: true });
      const sql = await getSql();
      const rows = await sql<{ id: string }>`
        update reminders set done_at = now() where id = ${id} and plant_id = ${member.plantId} and user_id = ${member.userId} and done_at is null returning id
      `;
      if (!rows[0]) throw new MesError("התזכורת לא נמצאה");
      return true;
    });
  });

/** הפניה ל־Blob שהקובץ שלה חסר: קריאה מחדש בלי הקובץ הייתה מחזירה הזמנה ריקה בשקט */
function failMissingFile(name: string): never {
  throw new MesError(`הקובץ ${name} לא נמצא באחסון`);
}
