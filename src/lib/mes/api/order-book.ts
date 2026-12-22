/**
 * מסך פתיחת הזמנה — ההזמנות שכבר נפתחו, וטיוטות (משתמש, 14.10.2026).
 *
 * • listOpenedOrders: הזמנה = כל השורות עם אותו מספר פנימי (26/00012). חיפוש לפי לקוח, מספר הזמנת לקוח,
 *   מספר פנימי, פקע, מק״ט; טווח תאריכי פתיחה (שעון ישראל); 50 בעמוד, מהחדשה לישנה.
 * • getOpenedOrder: ההזמנה לצפייה — הפרטים מהשורה הראשונה, וכל השורות (פקע, מק״ט, תיאור, כמות, אספקה, מחיר).
 * • saveOrderDraft / listOrderDrafts / getOrderDraft / deleteOrderDraft: הטופס כמו שהוא, בלי לפתוח הזמנה.
 *   הטיוטה של המפעל (כל מי שפותח הזמנות רואה אותה), בלי קובץ ההזמנה. פתיחת ההזמנה מטיוטה מוחקת את הטיוטה.
 *
 * • updateOpenedOrder: שינוי הזמנה שנפתחה (משתמש, 15.10.2026) — מספר הזמנת לקוח ופרטי הקשר לכל השורות;
 *   בכל שורה מק״ט, תיאור, מחיר וכמות; הוספת שורה (פקע חדשה בהזמנה), מחיקת שורה בלי המשך, ביטול שורה עם המשך
 *   (עם סיבה, ומשימה למנהל הייצור), והחזרת שורה שבוטלה — הכללים ב־rules/order-change. כמות: לשורה בלי פקע ברצפה —
 *   גם כמות הפקע; פקע שכבר ברצפה — רק הכמות שהלקוח הזמין (נאמר בתשובה). כל שמירה עם שינוי = עדכון ממוספר ביומן
 *   (order_changes). תאריך אספקה — בחלון שינוי התאריך (סיבה והיסטוריה), והוא מופיע ביומן של ההזמנה.
 *
 * לא עושה: לא פותח הזמנות (createPurchaseOrder ב־orders.ts); לא מחליף לקוח.
 */
import { deliveryMethodOf } from "@/lib/mes/rules/delivery-method";
import { orderLang } from "@/lib/mes/rules/doc-lang";
import { createServerFn } from "@tanstack/react-start";
import { orderCurrency } from "@/lib/mes/rules/order-currency";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction, type Sql } from "@/lib/db";
import { grossFromWaste, parseSpec } from "@/lib/mes/catalog";
import { mergeLogText, mergeTotal } from "@/lib/mes/rules/order-line-merge";
import { addedText, canCancel, canDelete, headChanges, lineChanges, removeBlock, removedText, type LineAction, type LineFollow } from "@/lib/mes/rules/order-change";
import { takeJobNos } from "./numbering";
import { likePattern } from "@/lib/mes/rules/text";
import { dieSearchKeys } from "@/lib/mes/rules/die-search";
import { cleanUnitPrice } from "@/lib/mes/rules/unit-price";
import { MesError, num, obj, requireMember, requireRole, settle, str, type Result } from "./core";
import { assertPlanAllows } from "./plan-limits";
import { logOrderCancel } from "./order-cancel-log";
import { agentScope } from "./scope";
import { searchVariants } from "./delivery-desk";
import { dueLabel } from "@/lib/mes/rules/due-waiting";
import { draftStationNotes } from "@/lib/mes/note-ai";
import { itemCardFor, nextAuxJobNo, type AuxCard } from "./aux-items";
import { PRODUCT_SPEC } from "./copy";
import { dropSideB } from "./side-b";
import { auxStatusText, isAuxJobNo, typedPrice } from "@/lib/mes/rules/aux-item";
import { docLabel } from "@/lib/mes/rules/delivery-status";
import { SIDE_B_MARK } from "@/lib/mes/rules/two-sided";
import { syncPriceTaskSafe } from "@/lib/mes/order-price-alert.server";
import { firstHard, hashDetailsChoice, hashDetailsSpec, hashLineDetails, lineHashIssues } from "@/lib/mes/rules/order-hash";
import { hashItemCode, noItemCode } from "@/lib/mes/rules/hash-guard";
import { hashCardMark, hashCardText, orderHashRefusal, type HashCardMark } from "@/lib/mes/rules/order-hash-checks";

export const ORDER_PAGE_SIZE = 50;
/** טיוטה גדולה מזה היא כנראה קובץ שנכנס בטעות — עוצרים */
const DRAFT_MAX = 300_000;

export type OpenedOrderRow = {
  orderCode: string;
  orderNo: string;
  customer: string;
  openedAt: string;
  /** האספקה הקרובה מבין השורות עם תאריך */
  dueDate: string;
  /** כל השורות הפעילות "ממתין ללא תאריך" */
  dueWaiting: boolean;
  lines: number;
  qty: number;
  jobNos: string[];
  archived: boolean;
  /** כל השורות מבוטלות */
  cancelled: boolean;
};

export type OrderDraftRow = { id: string; title: string; customer: string; orderNo: string; lines: number; updatedAt: string; by: string };

export const listOpenedOrders = createServerFn({ method: "GET" })
  .validator((input: unknown) => {
    const o = obj(input);
    return {
      q: str(o.q, 80),
      from: /^\d{4}-\d{2}-\d{2}$/.test(str(o.from, 10)) ? str(o.from, 10) : "",
      to: /^\d{4}-\d{2}-\d{2}$/.test(str(o.to, 10)) ? str(o.to, 10) : "",
      page: Math.max(1, Math.floor(num(o.page, 1))),
    };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ rows: OpenedOrderRow[]; total: number; page: number; pageSize: number }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      const sql = await getSql();
      const words = data.q ? searchVariants(data.q).map(likePattern) : [];
      // מספר מבלט בכל אחת משורות ההזמנה (Dies PR A3)
      const dieKeys = dieSearchKeys(data.q);
      const offset = (data.page - 1) * ORDER_PAGE_SIZE;
      // הזמנה אחת לכל מספר פנימי; חיפוש בכל השורות שלה
      const rows = await sql<{
        order_code: string;
        order_no: string;
        customer: string;
        opened_at: string;
        due_date: string;
        due_waiting: boolean;
        lines: number;
        qty: number;
        job_nos: string[];
        archived: boolean;
        cancelled: boolean;
        total: number;
      }>`
        with o as (
          select order_code, min(order_no) as order_no, min(customer) as customer,
                 min(created_at) as opened_at,
                 coalesce(min(due_date) filter (where cancelled_at is null and not due_waiting and not aux), min(due_date) filter (where cancelled_at is null and not aux), min(due_date))::text as due_date,
                 coalesce(bool_and(due_waiting) filter (where cancelled_at is null and not aux), false) as due_waiting,
                 count(*)::int as lines, coalesce(sum(qty_ordered) filter (where cancelled_at is null and not aux and item_code not like ${"%" + SIDE_B_MARK}), 0)::int as qty,
                 coalesce(array_agg(job_no order by job_no) filter (where not aux), '{}') as job_nos,
                 bool_and(archived_at is not null) as archived, bool_and(cancelled_at is not null) as cancelled
          from orders oo
          where oo.plant_id = ${member.plantId} and coalesce(order_code, '') <> ''
          group by order_code
          having (${words.length} = 0 or bool_or(
                   order_code ilike any (${words}) or order_no ilike any (${words}) or customer ilike any (${words})
                   or job_no ilike any (${words}) or item_code ilike any (${words})
                   -- זרוע המבלט (Dies PR A3): תת־שאילתה נפרדת, כדי שהאינדקס GIN (מיגרציה 0307) ישמש אותה ולא ייבלע בסריקת הטקסט
                   or order_code in (select d.order_code from orders d where d.plant_id = ${member.plantId} and coalesce(d.order_code, '') <> ''
                                       and mes_job_search_keys(d.center_traits, d.spec, d.description, d.details, d.item_code) && ${dieKeys}::text[])))
             and (${data.from} = '' or (min(created_at) at time zone 'Asia/Jerusalem')::date >= nullif(${data.from}, '')::date)
             and (${data.to} = '' or (min(created_at) at time zone 'Asia/Jerusalem')::date <= nullif(${data.to}, '')::date)
        )
        select o.*, o.opened_at::text as opened_at, count(*) over ()::int as total
        from o
        order by (case when ${dieKeys.length > 0} and o.archived then 1 else 0 end), o.opened_at desc, o.order_code desc
        limit ${ORDER_PAGE_SIZE} offset ${offset}
      `;
      return {
        rows: rows.map((r) => ({
          orderCode: r.order_code,
          orderNo: r.order_no ?? "",
          customer: r.customer ?? "",
          openedAt: r.opened_at,
          dueDate: String(r.due_date ?? "").slice(0, 10),
          dueWaiting: Boolean(r.due_waiting),
          lines: Number(r.lines),
          qty: Number(r.qty),
          jobNos: (r.job_nos ?? []).filter(Boolean),
          archived: Boolean(r.archived),
          cancelled: Boolean(r.cancelled),
        })),
        total: Number(rows[0]?.total ?? 0),
        page: data.page,
        pageSize: ORDER_PAGE_SIZE,
      };
    });
  });

export type OpenedOrderItem = {
  orderId: string;
  jobNo: string;
  itemCode: string;
  description: string;
  /** "פרטים" של השורה (טעם, גרסה, סניף): orders.lot, מה שהעובד רואה על הפקע */
  details: string;
  /** "פרטים" לחשבשבת שנקבעו לפרטים האלה (the owner 16.12, rules/order-hash hashLineDetails); "" — לא נקבע, או שהפרטים השתנו מאז */
  hashDetails: string;
  qty: number;
  due: string;
  dueWaiting: boolean;
  unitPrice: string;
  status: string;
  /** מצב הפקע ("" = לא נפתחה), לכללי השינוי (rules/order-change) */
  woStatus: string;
  /** הפקע ("" = לא נפתחה) והאיחוד שהשורה בו, ללאן שהכפתור בחלון מוביל (rules/job-place) */
  woId: string;
  /** האיחוד שעוד לא שוחרר שהשורה בו ("" = לא באיחוד כזה) */
  draftComboId: string;
  /** השורה אוחדה משורות של הלקוח: הפירוט המקורי */
  mergedFrom: string;
  inLiveCombo: boolean;
  combined: boolean;
  shipped: boolean;
  cancelled: boolean;
  cancelReason: string;
  /** חומר עזר: לא נכנס לייצור, מחויב עם האספקה */
  aux: boolean;
  /** התעודה שחייבה אותו ("" = עוד לא) */
  chargedDoc: string;
  /** פריט שלא נמצא בחשבשבת בפתיחה (בעלים 25.11): "open" אושר לפתיחת כרטיס · "missing" פריט חסר בחשבשבת · "" לא נשאל */
  hashCard: HashCardMark;
};

/** רשומה ביומן השינויים: עדכון ממוספר, או שינוי תאריך אספקה (מחלון התאריך) */
export type OrderChangeEntry = { revision: number | null; at: string; by: string; reason: string; changes: string[] };

export type OpenedOrder = OpenedOrderRow & {
  contact: string;
  phone: string;
  email: string;
  address: string;
  city: string;
  taxId: string;
  customerNo: string;
  orderSource: string;
  foreign: boolean;
  /** מטבע המחירים (הזמנה מחו״ל: לא שקלים) */
  currency: string;
  /** שפת המסמכים של ההזמנה */
  docLang: "he" | "en";
  createdBy: string;
  /** עדכון אחרון (0 = כפי שנפתחה) */
  revision: number;
  items: OpenedOrderItem[];
  history: OrderChangeEntry[];
};

/** כל השורות של הזמנה, עם ההמשך של כל אחת (פקע, איחוד, משלוח) */
async function orderLines(sql: Sql, plantId: string, orderCode: string) {
  return sql<{
    id: string;
    order_no: string;
    customer: string;
    created_at: string;
    due_date: string;
    due_waiting: boolean;
    job_no: string;
    item_code: string;
    description: string;
    lot: string | null;
    qty_ordered: number;
    gross_qty: number;
    spec: string;
    archived_at: string | null;
    cancelled_at: string | null;
    cancel_reason: string;
    created_by_name: string | null;
    wo_id: string | null;
    wo_status: string | null;
    combined: boolean;
    draft_combo_id: string | null;
    in_live_combo: boolean;
    shipped: boolean;
    aux: boolean;
    aux_delivery_id: string | null;
    aux_doc: string | null;
  }>`
    select o.id, o.order_no, o.customer, o.created_at::text as created_at, o.due_date::text as due_date, o.due_waiting, o.job_no, o.item_code,
           o.description, o.lot, o.qty_ordered, o.gross_qty, o.spec, o.archived_at::text as archived_at,
           o.cancelled_at::text as cancelled_at, o.cancel_reason,
           (select m.display_name from members m where m.user_id = o.created_by and m.plant_id = o.plant_id) as created_by_name,
           w.id as wo_id, w.status as wo_status, o.aux, o.aux_delivery_id,
           (select d.doc_no from deliveries d where d.id = o.aux_delivery_id) as aux_doc,
           exists (select 1 from wo_parts p where p.order_id = o.id) as combined,
           (select pw.id from wo_parts p join work_orders pw on pw.id = p.parent_wo_id where p.order_id = o.id and pw.status = 'draft' limit 1) as draft_combo_id,
           exists (select 1 from wo_parts p join work_orders pw on pw.id = p.parent_wo_id where p.order_id = o.id and pw.status in ('released', 'done')) as in_live_combo,
           (exists (select 1 from delivery_lines d where d.order_id = o.id) or exists (select 1 from delivery_stock_moves s where s.order_id = o.id)) as shipped
    from orders o
    left join lateral (select lw.id, lw.status from work_orders lw where lw.order_id = o.id and lw.plant_id = ${plantId} order by (lw.status = 'cancelled'), lw.created_at limit 1) w on true
    where o.plant_id = ${plantId} and o.order_code = ${orderCode}
    order by o.job_no
  `;
}

const WO_STATUS_TEXT = (s: string | null) => (s === "done" ? "הסתיימה" : s === "released" ? "ברצפה" : s === "held" ? "מוחזקת" : s === "draft" ? "במסך השחרור" : s === "cancelled" ? "עוד לא נפתחה פקע" : s ? s : "עוד לא נפתחה פקע");

export const getOpenedOrder = createServerFn({ method: "GET" })
  .validator((input: unknown) => str(input, 40))
  .middleware([authMiddleware])
  .handler(async ({ data: orderCode, context }): Promise<Result<OpenedOrder>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      const sql = await getSql();
      const rows = await orderLines(sql, member.plantId, orderCode);
      const first = rows.find((r) => !r.aux) ?? rows[0];
      if (!first) throw new MesError("ההזמנה לא נמצאה");
      const spec = parseSpec(first.spec);
      // חומר עזר לא נכנס לסיכום: יחידות של מבלט לא מתחברות ליחידות של מוצר, ואין לו תאריך אספקה משלו
      const active = rows.filter((r) => !r.cancelled_at && !r.aux);
      // שורות שעוד יכולה לצאת עליהן תעודה (כמו listAuxWaiting): בלי כאלה חומר העזר לא יחויב מעצמו. צד ב׳ לא נשלח: הוא מתחבר לצד א׳
      const moved = await sql<{ order_id: string; qty: string }>`
        select order_id, sum(qty)::text as qty from delivery_stock_moves
        where plant_id = ${member.plantId} and order_id in (select jsonb_array_elements_text(${JSON.stringify(active.map((r) => r.id))}::jsonb)) group by order_id
      `;
      const supplied = new Map(moved.map((m) => [m.order_id, Number(m.qty)]));
      const openLines = active.filter((r) => !r.archived_at && !r.item_code.includes(SIDE_B_MARK) && (supplied.get(r.id) ?? 0) < Number(r.qty_ordered)).length;
      const changes = await sql<{ revision: number; reason: string; changes: string; changed_by_name: string; created_at: string }>`
        select revision, reason, changes, changed_by_name, created_at::text as created_at
        from order_changes where plant_id = ${member.plantId} and order_code = ${orderCode}
      `;
      const slips = await sql<{ job_no: string; from_date: string; to_date: string; from_waiting: boolean; to_waiting: boolean; reason: string; note: string; changed_by_name: string | null; created_at: string }>`
        select o.job_no, s.from_date::text as from_date, s.to_date::text as to_date, s.from_waiting, s.to_waiting, s.reason, s.note, s.changed_by_name, s.created_at::text as created_at
        from delivery_slips s join orders o on o.id = s.order_id
        where o.plant_id = ${member.plantId} and o.order_code = ${orderCode}
      `;
      const parse = (t: string): string[] => {
        try {
          const v = JSON.parse(t);
          return Array.isArray(v) ? v.map(String) : [];
        } catch {
          return [];
        }
      };
      const history: OrderChangeEntry[] = [
        ...changes.map((c) => ({ revision: Number(c.revision), at: c.created_at, by: c.changed_by_name, reason: c.reason, changes: parse(c.changes) })),
        ...slips.map((s) => ({
          revision: null,
          at: s.created_at,
          by: s.changed_by_name ?? "",
          reason: [s.reason, s.note].filter(Boolean).join(" · "),
          changes: [`${s.job_no} · אספקה: ${dueLabel(s.from_date.slice(0, 10), Boolean(s.from_waiting))} → ${dueLabel(s.to_date.slice(0, 10), Boolean(s.to_waiting))}`],
        })),
      ].sort((a, b) => (a.at < b.at ? 1 : -1));
      return {
        orderCode,
        orderNo: first.order_no ?? "",
        customer: first.customer ?? "",
        openedAt: rows.map((r) => r.created_at).sort()[0] ?? "",
        dueDate: (active.length ? active : rows).filter((r) => !r.due_waiting).map((r) => String(r.due_date ?? "").slice(0, 10)).sort()[0] ?? "",
        dueWaiting: active.length > 0 && active.every((r) => r.due_waiting),
        lines: rows.length,
        // side B is the back of the same product: its quantity is side A's again (QA N2: 8,000 units shown instead of 6,000)
        qty: active.filter((r) => !r.item_code.includes(SIDE_B_MARK)).reduce((sum, r) => sum + Number(r.qty_ordered), 0),
        jobNos: rows.filter((r) => !r.aux).map((r) => r.job_no).filter(Boolean),
        archived: rows.every((r) => Boolean(r.archived_at)),
        cancelled: rows.every((r) => Boolean(r.cancelled_at)),
        contact: spec.contact,
        phone: spec.phone,
        email: spec.email,
        address: spec.shipAddress,
        city: spec.city,
        taxId: spec.taxId,
        customerNo: spec.customerNo,
        orderSource: spec.orderSource,
        foreign: spec.foreign === "כן",
        currency: orderCurrency(spec),
        docLang: orderLang(spec),
        createdBy: first.created_by_name ?? "",
        revision: changes.reduce((m, c) => Math.max(m, Number(c.revision)), 0),
        items: rows.map((r) => ({
          orderId: r.id,
          jobNo: r.job_no,
          itemCode: r.item_code === "—" ? "" : r.item_code,
          description: r.description,
          details: r.lot ?? "",
          hashDetails: ((lot, saved) => (saved !== lot.trim() ? saved : ""))(r.lot ?? "", hashLineDetails(r.lot ?? "", parseSpec(r.spec))),
          qty: Number(r.qty_ordered),
          due: String(r.due_date ?? "").slice(0, 10),
          dueWaiting: Boolean(r.due_waiting),
          unitPrice: parseSpec(r.spec).unitPrice,
          status: r.cancelled_at ? "בוטלה" : r.aux ? (r.archived_at && !r.aux_doc ? "חומר עזר · בארכיון: לא יחויב" : auxStatusText(r.aux_doc ? docLabel(r.aux_doc) : "", parseSpec(r.spec).unitPrice, openLines)) : (!r.wo_status || r.wo_status === "cancelled") && r.item_code.includes(SIDE_B_MARK) ? "צד ב׳ בלי פקע פעילה" : r.draft_combo_id ? "באיחוד · במסך השחרור" : r.archived_at && r.wo_status === "draft" ? "טיוטת פקע · בארכיון" : WO_STATUS_TEXT(r.wo_status),
          woStatus: r.wo_status ?? "",
          woId: r.wo_id ?? "",
          draftComboId: r.draft_combo_id ?? "",
          mergedFrom: parseSpec(r.spec).mergedFrom,
          inLiveCombo: Boolean(r.in_live_combo),
          combined: Boolean(r.combined),
          shipped: Boolean(r.shipped),
          cancelled: Boolean(r.cancelled_at),
          cancelReason: r.cancel_reason ?? "",
          aux: Boolean(r.aux),
          chargedDoc: r.aux_doc ? docLabel(r.aux_doc) : "",
          hashCard: hashCardMark(parseSpec(r.spec).hashCard),
        })),
        history,
      };
    });
  });

export const saveOrderDraft = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return {
      id: str(o.id, 80),
      /** מתי הטיוטה נשמרה בפעם האחרונה שהמסך ראה אותה. בלעדיו: כתיבה בלי בדיקה */
      base: str(o.base, 60),
      title: str(o.title, 160),
      customer: str(o.customer, 120),
      orderNo: str(o.orderNo, 80),
      lines: Math.min(40, num(o.lines)),
      data: typeof o.data === "string" ? o.data : JSON.stringify(o.data ?? {}),
    };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ id: string; updatedAt: string; conflict?: "changed" | "gone"; by?: string }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      // אדמיניסטרציה; מנהל מכירות — רק הטיוטות שלו (הזמנה חוזרת מחשבשבת, בעלים 1.11.2026)
      requireRole(member, "admin", "sales");
      const mine = agentScope(member);
      if (data.data.length > DRAFT_MAX) throw new MesError("הטיוטה גדולה מדי לשמירה");
      try {
        JSON.parse(data.data);
      } catch {
        throw new MesError("הטיוטה לא נשמרה: הנתונים לא תקינים");
      }
      const sql = await getSql();
      // טיוטות משותפות: מי שהטיוטה השתנתה או נמחקה מאז שראה אותה לא דורס. המסך שומר את מה שהוקלד אצלו כטיוטה נפרדת
      if (data.id && data.base) {
        const written = await sql<{ updated_at: string }>`
          update order_drafts set title = ${data.title}, customer = ${data.customer}, order_no = ${data.orderNo}, lines = ${data.lines}, data = ${data.data},
            updated_by_name = ${member.displayName}, updated_at = now()
          where id = ${data.id} and plant_id = ${member.plantId} and (${mine} = '' or created_by = ${mine}) and updated_at = ${data.base}::timestamptz
          returning updated_at::text as updated_at
        `;
        if (written[0]) return { id: data.id, updatedAt: written[0].updated_at };
        const now = (await sql<{ updated_at: string; updated_by_name: string }>`
          select updated_at::text as updated_at, updated_by_name from order_drafts where id = ${data.id} and plant_id = ${member.plantId} and (${mine} = '' or created_by = ${mine})
        `)[0];
        return now ? { id: data.id, updatedAt: now.updated_at, conflict: "changed", by: now.updated_by_name } : { id: data.id, updatedAt: "", conflict: "gone" };
      }
      const id = data.id || crypto.randomUUID();
      const rows = await sql<{ updated_at: string }>`
        insert into order_drafts (id, plant_id, title, customer, order_no, lines, data, created_by, created_by_name, updated_by_name)
        values (${id}, ${member.plantId}, ${data.title}, ${data.customer}, ${data.orderNo}, ${data.lines}, ${data.data},
                ${member.userId}, ${member.displayName}, ${member.displayName})
        on conflict (id) do update set title = excluded.title, customer = excluded.customer, order_no = excluded.order_no,
          lines = excluded.lines, data = excluded.data, updated_by_name = excluded.updated_by_name, updated_at = now()
        where order_drafts.plant_id = ${member.plantId} and (${mine} = '' or order_drafts.created_by = ${mine})
        returning updated_at::text as updated_at
      `;
      if (!rows[0]) throw new MesError("הטיוטה לא נמצאה");
      return { id, updatedAt: rows[0].updated_at };
    });
  });

export const listOrderDrafts = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<OrderDraftRow[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin", "sales");
      const mine = agentScope(member);
      const sql = await getSql();
      const rows = await sql<{ id: string; title: string; customer: string; order_no: string; lines: number; updated_at: string; updated_by_name: string }>`
        select id, title, customer, order_no, lines, updated_at::text as updated_at, updated_by_name
        from order_drafts where plant_id = ${member.plantId} and (${mine} = '' or created_by = ${mine})
        order by updated_at desc
        limit 200
      `;
      return rows.map((r) => ({ id: r.id, title: r.title, customer: r.customer, orderNo: r.order_no, lines: Number(r.lines), updatedAt: r.updated_at, by: r.updated_by_name }));
    });
  });

export const getOrderDraft = createServerFn({ method: "GET" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data: id, context }): Promise<Result<{ id: string; data: string; updatedAt: string }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin", "sales");
      const mine = agentScope(member);
      const sql = await getSql();
      const row = (await sql<{ data: string; updated_at: string }>`select data, updated_at::text as updated_at from order_drafts where id = ${id} and plant_id = ${member.plantId} and (${mine} = '' or created_by = ${mine})`)[0];
      if (!row) throw new MesError("הטיוטה לא נמצאה (אולי נמחקה או שנפתחה ממנה הזמנה)");
      return { id, data: row.data, updatedAt: row.updated_at };
    });
  });

export const deleteOrderDraft = createServerFn({ method: "POST" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data: id, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin", "sales");
      const mine = agentScope(member);
      const sql = await getSql();
      await sql`delete from order_drafts where id = ${id} and plant_id = ${member.plantId} and (${mine} = '' or created_by = ${mine})`;
      return true;
    });
  });

export type OrderEdit = {
  orderCode: string;
  orderNo: string;
  contact: string;
  phone: string;
  email: string;
  address: string;
  city: string;
  /** סיבת השינוי (לא חובה — "בקשת לקוח במייל") */
  reason: string;
  /** details: null = המסך לא שלח פרטים (חלון ישן שנשאר פתוח) — לא נוגעים בהם */
  /**
   * hashCard: פריט שלא נמצא בחשבשבת (בעלים 25.11, rules/order-hash-checks.ts) — "open" אושר לפתיחת כרטיס, "missing" לא אושר, "" נמחק.
   * null = המסך לא שאל עכשיו: הסימון נשאר, אלא אם המק״ט השתנה
   */
  lines: { orderId: string; itemCode: string; description: string; details: string | null; qty: number; unitPrice: string; action: LineAction; cancelReason: string; hashCard: HashCardMark | null; hashDetails: string | null }[];
  added: { itemCode: string; description: string; details: string; qty: number; due: string; unitPrice: string; aux: boolean; hashCard: HashCardMark; hashDetails: string }[];
  /** איחוד שורות: השורה שנשארת, השורות שנמחקות, והפירוט המקורי */
  merged: { keepId: string; fromIds: string[]; text: string }[];
};

/** פקע שכבר ברצפה (או אחריה): כמות הייצור שלה לא משתנה משינוי בהזמנה */
const ON_FLOOR = new Set(["released", "held", "done"]);
const ACTIONS: LineAction[] = ["keep", "delete", "cancel", "restore"];
const isDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v);

export const updateOpenedOrder = createServerFn({ method: "POST" })
  .validator((input: unknown): OrderEdit => {
    const o = obj(input);
    const lines = Array.isArray(o.lines) ? o.lines.slice(0, 200).map(obj) : [];
    const added = Array.isArray(o.added) ? o.added.slice(0, 50).map(obj) : [];
    const merged = Array.isArray(o.merged) ? o.merged.slice(0, 50).map(obj) : [];
    return {
      orderCode: str(o.orderCode, 40),
      orderNo: str(o.orderNo, 40),
      contact: str(o.contact, 120),
      phone: str(o.phone, 60),
      email: str(o.email, 160),
      address: str(o.address, 200),
      city: str(o.city, 80),
      reason: str(o.reason, 300),
      lines: lines.map((l) => ({
        orderId: str(l.orderId, 80),
        itemCode: str(l.itemCode, 80),
        description: str(l.description, 500),
        details: typeof l.details === "string" ? str(l.details, 2000).trim() : null,
        qty: num(l.qty),
        unitPrice: typedPrice(str(l.unitPrice, 40)),
        action: ACTIONS.includes(l.action as LineAction) ? (l.action as LineAction) : "keep",
        cancelReason: str(l.cancelReason, 300),
        hashCard: typeof l.hashCard === "string" ? hashCardMark(l.hashCard) : null,
        // "פרטים" לחשבשבת (עד 20) כשהפרטים ארוכים מזה (the owner 16.12, rules/order-hash hashDetailsChoice). null — חלון ישן: לפי הפרטים בלבד
        hashDetails: typeof l.hashDetails === "string" ? str(l.hashDetails, 80) : null,
      })),
      added: added.map((l) => ({ itemCode: str(l.itemCode, 80), description: str(l.description, 500), details: str(l.details, 2000).trim(), qty: num(l.qty), due: str(l.due, 10), unitPrice: typedPrice(str(l.unitPrice, 40)), aux: l.aux === true, hashCard: hashCardMark(l.hashCard), hashDetails: str(l.hashDetails, 80) })),
      merged: merged.map((m) => ({ keepId: str(m.keepId, 80), fromIds: (Array.isArray(m.fromIds) ? m.fromIds : []).slice(0, 40).map((id) => str(id, 80)).filter(Boolean), text: str(m.text, 4000) })),
    };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ revision: number; changes: string[]; kept: string[]; added: string[]; addedAux: string[]; restored: string[] }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      // adding lines opens WOs: the subscription guard of createOrder (release-1209 review of #465)
      if (data.added.length) await assertPlanAllows(member.plantId, "create_order");
      if (!data.orderNo) throw new MesError("חסר מספר הזמנת לקוח");
      const sql = await getSql();
      const rows = await orderLines(sql, member.plantId, data.orderCode);
      if (!rows.length) throw new MesError("ההזמנה לא נמצאה");
      const byId = new Map(rows.map((r) => [r.id, r]));
      const follow = (r: (typeof rows)[number]): LineFollow => ({ woStatus: r.wo_status ?? "", combined: Boolean(r.combined), shipped: Boolean(r.shipped), cancelled: Boolean(r.cancelled_at), aux: Boolean(r.aux), charged: Boolean(r.aux_delivery_id) });
      // בדיקות לפני שנוגעים במשהו
      for (const line of data.lines) {
        const r = byId.get(line.orderId);
        if (!r) throw new MesError("שורה שלא בהזמנה הזו");
        const f = follow(r);
        // לשורת חומר עזר אין מספר פקע
        const name = r.aux ? r.item_code : `פקע ${r.job_no}`;
        if (line.action === "delete" && !canDelete(f)) throw new MesError(f.charged ? `${name}: ${removeBlock(f)}` : `פקע ${r.job_no} כבר ${f.shipped ? "נשלחה" : f.combined ? "באיחוד" : "ברצפה"} — אי אפשר למחוק את השורה, רק לבטל אותה עם סיבה`);
        if (line.action === "cancel") {
          if (!canCancel(f)) throw new MesError(removeBlock(f) || `${name} — שורה בלי המשך נמחקת, לא מבוטלת`);
          if (!line.cancelReason) throw new MesError(`חסרה סיבת ביטול ל${name}`);
        }
        if (line.action === "restore" && !f.cancelled) throw new MesError(`${name} לא בוטלה`);
        if (((line.action === "keep" && !r.cancelled_at) || line.action === "restore") && r.aux && !line.itemCode) throw new MesError("בשורת חומר עזר חובה מק״ט: ככה היא מחויבת");
        if (line.action === "keep" && f.charged) {
          const was = { code: r.item_code === "—" ? "" : r.item_code, description: r.description, qty: Number(r.qty_ordered), price: typedPrice(parseSpec(r.spec).unitPrice) };
          if (line.itemCode !== was.code || line.description !== was.description || line.qty !== was.qty || line.unitPrice !== was.price) {
            throw new MesError(`${was.code || "השורה"} כבר חויב ב־${docLabel(r.aux_doc ?? "")} בחשבשבת: כדי לשנות, מבטלים קודם את התעודה`);
          }
        }
        if ((line.action === "keep" && !f.cancelled) || line.action === "restore") {
          if (line.qty < 1) throw new MesError(`חסרה כמות ב${name}`);
          if (!line.description && !line.itemCode) throw new MesError(`חסר תיאור ב${name}`);
          // מה שהשתנה: הקלט מגיע חתוך מרווחים (str), והשמור אולי לא — משווים בלי רווחים בקצוות, כדי ששורה ישנה שלא נגעו בה לא תיבדק
          const was = { code: r.item_code.trim() === "—" ? "" : r.item_code.trim(), description: r.description.trim(), price: typedPrice(parseSpec(r.spec).unitPrice) };
          const problem = firstHard(
            lineHashIssues(
              { itemCode: line.itemCode, description: line.description || line.itemCode, unitPrice: line.unitPrice, qty: line.qty },
              { label: name, changed: { itemCode: line.itemCode !== was.code, description: line.description !== was.description, unitPrice: line.unitPrice !== was.price } },
            ),
          );
          if (problem) throw new MesError(problem);
          // "פרטים" לחשבשבת שהוקלדו (the owner 16.12): מעל 20 או תו שאין בחשבשבת — נדחה, כמו במסך
          const chosen = line.details !== null ? hashDetailsChoice(line.details, line.hashDetails) : null;
          if (chosen?.issue) throw new MesError(`${name}: ${chosen.issue.text}`);
        }
      }
      for (const [i, a] of data.added.entries()) {
        if (a.qty < 1) throw new MesError(`חסרה כמות בשורה החדשה ${i + 1}`);
        if (!a.description && !a.itemCode) throw new MesError(`חסר מק״ט או תיאור בשורה החדשה ${i + 1}`);
        if (!isDate(a.due)) throw new MesError(`חסר תאריך אספקה בשורה החדשה ${i + 1}`);
        if (a.aux && !a.itemCode) throw new MesError(`לחומר עזר צריך מק״ט בשורה החדשה ${i + 1}`);
        const problem = firstHard(lineHashIssues({ itemCode: a.itemCode, description: a.description || a.itemCode, unitPrice: a.unitPrice, qty: a.qty }, { label: `השורה החדשה ${i + 1}` }));
        if (problem) throw new MesError(problem);
        const chosen = hashDetailsChoice(a.details, a.hashDetails);
        if (chosen.issue) throw new MesError(`השורה החדשה ${i + 1}: ${chosen.issue.text}`);
      }
      // איחוד: מותר רק לשורות שאין להן המשך (פקע ברצפה, איחוד גיליון, משלוח). כמות של פקע ברצפה היא בגיליונות, ולא הופכים אותה ליחידות
      for (const m of data.merged) {
        if (!m.fromIds.length) throw new MesError("איחוד בלי שורות");
        for (const id of [m.keepId, ...m.fromIds]) {
          const r = byId.get(id);
          if (!r) throw new MesError("שורה שלא בהזמנה הזו");
          if (r.aux || !canDelete(follow(r))) throw new MesError(`אי אפשר לאחד את פקע ${r.job_no}: ${r.aux ? "חומר עזר" : r.shipped ? "כבר נשלח ממנה" : r.combined ? "היא באיחוד גיליון" : "היא כבר ברצפה"}`);
          const wanted = id === m.keepId ? "keep" : "delete";
          if (data.lines.find((l) => l.orderId === id)?.action !== wanted) throw new MesError(`פקע ${r.job_no}: האיחוד לא נשמר. פותחים את השינוי מחדש`);
        }
      }
      // מה שלא יעבור לחשבשבת לא נשמר (CTO 25.11, rules/order-hash-checks.ts — אותו כלל כמו בפתיחה ובחלון): רק שורות חדשות, שורות שמוחזרות,
      // ושורות שהמק״ט, התיאור או המחיר שלהן השתנו. שורה ישנה שלא נגעו בה לא עוצרת שינוי אחר (גם אם נפתחה לפני הכלל)
      const touched = data.lines.flatMap((line, i) => {
        const r = byId.get(line.orderId)!;
        if (line.action === "restore" || (line.action === "keep" && !r.cancelled_at)) {
          // הקלט מגיע חתוך מרווחים (str), והשמור אולי לא: משווים בלי רווחים בקצוות, כדי ששורה ישנה שלא נגעו בה לא תיבדק (כמו למעלה)
          const was = { code: r.item_code.trim() === "—" ? "" : r.item_code.trim(), description: r.description.trim(), price: typedPrice(parseSpec(r.spec).unitPrice) };
          if (line.action === "keep" && line.itemCode === was.code && line.description === was.description && line.unitPrice === was.price) return [];
          // שורה שמאוחדת עכשיו: המחיר שלה מחושב (סך חלקי יחידות, D2) ולא נבדק
          return [{ label: `שורה ${i + 1}${r.aux ? "" : ` · פקע ${r.job_no}`}`, line, merged: data.merged.some((m) => m.keepId === r.id) || Boolean(parseSpec(r.spec).mergedFrom) }];
        }
        return [];
      });
      const hashRefusal = orderHashRefusal([...touched, ...data.added.map((line, i) => ({ label: `שורה חדשה ${i + 1}`, line }))], parseSpec(rows[0]!.spec).foreign === "כן" || Boolean((await sql<{ f: boolean }>`select foreign_customer as f from customers where plant_id = ${member.plantId} and name = ${rows[0]!.customer} limit 1`)[0]?.f));
      if (hashRefusal) throw new MesError(hashRefusal);
      const deleting = new Set(data.lines.filter((l) => l.action === "delete").map((l) => l.orderId));
      // צד B (טיוטה) של שורה שנמחקת יורד איתה (dropSideB, QA F4): גם הוא לא נשאר בהזמנה
      const sideBGoing = new Set(rows.filter((r) => deleting.has(r.id)).map((r) => `${r.job_no}D`));
      const going = (r: (typeof rows)[number]) => deleting.has(r.id) || (sideBGoing.has(r.job_no) && r.item_code.includes(SIDE_B_MARK) && r.wo_status === "draft");
      if (rows.every(going) && !data.added.length) throw new MesError("אי אפשר למחוק את כל השורות — לבטל את ההזמנה: לבטל כל שורה עם סיבה");

      const base = rows.find((r) => !going(r) && !r.aux) ?? rows.find((r) => !going(r)) ?? rows[0]!;
      const baseSpec = parseSpec(base.spec);
      const before = { orderNo: base.order_no ?? "", contact: baseSpec.contact, phone: baseSpec.phone, email: baseSpec.email, address: baseSpec.shipAddress, city: baseSpec.city };
      const after = { orderNo: data.orderNo, contact: data.contact, phone: data.phone, email: data.email, address: data.address, city: data.city };
      const changes = headChanges(before, after);
      const kept: string[] = [];
      const addedJobs: string[] = [];
      const restored: string[] = [];
      const addedAux: string[] = [];
      let revision = 0;
      await withTransaction(async (tx) => {
        // חומר עזר שתעודה חייבה בינתיים: לא משנים ולא מוחקים אותו מתחת לחיוב. no key: מחכה לתעודה, ולא עוצר מי שפותח פקע על השורות (מפתח זר), אחרת הוא ננעל מול מספרי הפקע
        const latest = await tx<{ id: string; aux_delivery_id: string | null }>`
          select id, aux_delivery_id from orders where plant_id = ${member.plantId} and id in (select jsonb_array_elements_text(${JSON.stringify(rows.map((r) => r.id))}::jsonb)) for no key update
        `;
        if (latest.some((l) => l.aux_delivery_id && !byId.get(l.id)?.aux_delivery_id)) throw new MesError("שורת חומר עזר חויבה בינתיים בתעודה. פותחים את ההזמנה מחדש ומשנים שוב");
        // the details a new line takes from the order (customer, spec, per sheet, job type…): read now, before any line is deleted. When the only
        // line is deleted and a new one added in the same save, the base row is the deleted one ("ההזמנה לא נמצאה" before)
        const src = data.added.length
          ? (
              await tx<{ order_no: string; internal_no: number | null; customer: string; details: string; per_sheet: number; job_type: string; units_per_hour: number; spec: string }>`
                select order_no, internal_no, customer, details, per_sheet, job_type, units_per_hour, spec from orders where id = ${base.id} and plant_id = ${member.plantId}
              `
            )[0]
          : undefined;
        if (data.added.length && !src) throw new MesError("ההזמנה לא נמצאה");
        const droppedSideB = new Set<string>();
        for (const r of rows) {
          // צד B שירד עם צד A שנמחק בשורה קודמת
          if (droppedSideB.has(r.job_no)) continue;
          const line = data.lines.find((l) => l.orderId === r.id);
          const fields = { jobNo: r.aux ? "חומר עזר" : r.job_no, itemCode: r.item_code === "—" ? "" : r.item_code, description: r.description, details: r.lot ?? "", qty: Number(r.qty_ordered), unitPrice: parseSpec(r.spec).unitPrice };
          if (line?.action === "delete") {
            // אין לה המשך: טיוטת פקע (אם יש) נמחקת יחד איתה
            await tx`delete from work_orders where order_id = ${r.id} and plant_id = ${member.plantId} and status = 'draft'`;
            // צד B שעוד טיוטה, ושורת ההזמנה שלו, יורדים איתה (QA F4)
            for (const no of await dropSideB(tx, member.plantId, r.job_no)) droppedSideB.add(no);
            await tx`delete from orders where id = ${r.id} and plant_id = ${member.plantId}`;
            // הצעת מחיר שהפכה לשורה הזו (convertQuote כותב רק quotes.order_id): עוברת לשורה אחרת שנפתחה מאותה הצעה, ואם אין —
            // order_id ריק, וההצעה חוזרת למצב שלפני ההפיכה ואפשר להפוך אותה שוב (QA F10). quotes.order_id בלי מפתח זר — לא מתנקה לבד
            await tx`
              update quotes q set order_id = (
                select o.id from orders o where o.plant_id = ${member.plantId} and o.quote_id = q.id and o.id <> ${r.id} order by o.created_at limit 1
              )
              where q.plant_id = ${member.plantId} and q.order_id = ${r.id}
            `;
            // השורה נמחקת, הרישום נשאר (בעלים 18.11: "ביטול הזמנה צריך להיות מתועד")
            await logOrderCancel(tx, member.plantId, [{ orderId: r.id, jobNo: fields.jobNo }], "cancel", member.displayName, `נמחקה מהזמנה ${data.orderCode}`);
            changes.push(removedText(fields, "delete"));
            continue;
          }
          const spec = { ...parseSpec(r.spec), poRef: data.orderNo, contact: data.contact, phone: data.phone, email: data.email, shipAddress: data.address, city: data.city };
          if ((line?.action === "keep" && !r.cancelled_at) || line?.action === "restore") {
            spec.unitPrice = line.unitPrice;
            // פריט שחסר בחשבשבת (בעלים 25.11): ההחלטה מהשאלה בשמירה; מק״ט שהשתנה בלי שאלה — הסימון הישן לא שלו; בלי מק״ט — אין כרטיס
            const code = hashItemCode(line.itemCode).trim();
            const was = spec.hashCard;
            if (noItemCode(code)) spec.hashCard = "";
            else if (line.hashCard !== null) spec.hashCard = line.hashCard;
            else if (code.toLowerCase() !== fields.itemCode.trim().toLowerCase()) spec.hashCard = "";
            if (spec.hashCard !== was && spec.hashCard) changes.push(hashCardText(code, hashCardMark(spec.hashCard)));
            // "פרטים" לחשבשבת (the owner 16.12): נקבעים מחדש כשהפרטים השתנו או כשהמסך שלח בחירה. פרטים שלא נגעו בהם — מה שנקבע קודם נשאר
            if (line.details !== null && (line.details !== (r.lot ?? "").trim() || line.hashDetails !== null)) {
              Object.assign(spec, hashDetailsSpec(line.details, hashDetailsChoice(line.details, line.hashDetails).text));
            }
          }
          const mergedHere = data.merged.find((m) => m.keepId === r.id);
          if (mergedHere) {
            spec.mergedFrom = mergedHere.text;
            // המחיר של שורה מאוחדת חושב (סך חלקי יחידות): נשמר נקי, עד 6 ספרות (בעלים 18.11, D2)
            if (spec.unitPrice) spec.unitPrice = cleanUnitPrice(spec.unitPrice) || spec.unitPrice;
          }
          await tx`update orders set order_no = ${data.orderNo}, spec = ${JSON.stringify(spec)} where id = ${r.id} and plant_id = ${member.plantId}`;
          if (!line) continue;
          if (line.action === "cancel") {
            await tx`update orders set cancelled_at = now(), cancel_reason = ${line.cancelReason}, cancelled_by_name = ${member.displayName} where id = ${r.id}`;
            await logOrderCancel(tx, member.plantId, [{ orderId: r.id, jobNo: r.job_no }], "cancel", member.displayName, line.cancelReason);
            changes.push(removedText(fields, "cancel", line.cancelReason));
            // הפקע עצמה לא נעצרת מכאן: מנהל הייצור מחליט (לעצור / למחוק בשאילתא)
            if (r.wo_id && r.wo_status !== "cancelled") {
              await tx`
                insert into tasks (id, plant_id, title, description, status, priority, assignee_role, work_order_id, created_by, created_by_name)
                values (${crypto.randomUUID()}, ${member.plantId}, ${`שורה בוטלה בהזמנה ${data.orderCode} — פקע ${r.job_no}`},
                        ${`הלקוח ביטל: ${line.cancelReason}\nהפקע ${WO_STATUS_TEXT(r.wo_status)}. להחליט: לעצור / למחוק בשאילתא, או להשאיר למלאי.`},
                        'todo', 'high', 'production', ${r.wo_id}, ${member.userId}, ${member.displayName})
              `;
            }
            continue;
          }
          if (line.action === "restore") {
            await tx`update orders set cancelled_at = null, cancel_reason = '', cancelled_by_name = '' where id = ${r.id}`;
            await logOrderCancel(tx, member.plantId, [{ orderId: r.id, jobNo: r.job_no }], "restore", member.displayName, `הוחזרה בחלון ההזמנה ${data.orderCode}`);
            changes.push(removedText(fields, "restore"));
            // בלי פקע: חוזרת למסך הפתיחה. השינויים בשורה נשמרים יחד עם ההחזרה (בעלים 2.11: "להחזיר אותה ולהוסיף פרטים")
            if ((!r.wo_id || r.wo_status === "cancelled") && !r.aux && !r.item_code.includes(SIDE_B_MARK)) restored.push(r.job_no);
          } else if (r.cancelled_at) continue;
          const next = { jobNo: fields.jobNo, itemCode: line.itemCode, description: line.description || line.itemCode, details: line.details ?? r.lot ?? "", qty: line.qty, unitPrice: line.unitPrice };
          changes.push(...lineChanges(fields, next));
          await tx`update orders set item_code = ${line.itemCode || "—"}, description = ${next.description}, lot = ${next.details} where id = ${r.id}`;
          if ((!r.wo_id || r.wo_status === "cancelled") && !r.combined && !r.shipped && !r.aux_delivery_id && line.itemCode !== fields.itemCode) {
            // הכרטיס קובע. קוד בלי כרטיס בשורת חומר עזר: נשארת חומר עזר, ונפתח לה כרטיס מסומן (לא הופכת בשקט לפקע)
            const card = await itemCardFor(tx, member.plantId, line.itemCode);
            const aux = card ? card.aux : Boolean(r.aux);
            if (aux && !card && line.itemCode) {
              await tx`insert into items (id, plant_id, item_code, description, origin, aux) values (${crypto.randomUUID()}, ${member.plantId}, ${line.itemCode}, ${next.description}, 'order', true) on conflict (plant_id, item_code) do nothing`;
            }
            const number = !aux && isAuxJobNo(r.job_no) ? String((await takeJobNos(tx, member.plantId, 1))[0]) : r.job_no;
            // חומר עזר בכתיב של הכרטיס: כך נפתח פריט אחד בחשבשבת
            await tx`update orders set aux = ${aux}, job_no = ${number}, item_code = ${(aux && card?.itemCode) || line.itemCode || "—"} where id = ${r.id}`;
          }
          if (line.qty === Number(r.qty_ordered)) continue;
          if (r.wo_status && ON_FLOOR.has(r.wo_status)) {
            // הפקע כבר ברצפה: רק מה שהלקוח הזמין; כמות הייצור — בפקע עצמה
            await tx`update orders set qty_ordered = ${line.qty} where id = ${r.id}`;
            kept.push(r.job_no);
            continue;
          }
          // עוד לא ברצפה: גם כמות הפקע, והברוטו באותו יחס (הפחת נשמר)
          const ratio = Number(r.qty_ordered) > 0 ? Number(r.gross_qty) / Number(r.qty_ordered) : 1;
          const gross = Math.max(line.qty, Math.ceil(line.qty * ratio));
          await tx`update orders set qty_ordered = ${line.qty}, qty_for_wo = ${line.qty}, gross_qty = ${gross} where id = ${r.id}`;
          if (r.wo_id) await tx`update work_orders set qty = ${line.qty}, gross_qty = ${gross} where id = ${r.wo_id} and status = 'draft'`;
        }
        for (const m of data.merged) {
          const group = [m.keepId, ...m.fromIds].map((id) => byId.get(id)!);
          const line = data.lines.find((l) => l.orderId === m.keepId)!;
          changes.push(mergeLogText(group.map((r) => r.job_no), byId.get(m.keepId)!.job_no, line.qty, mergeTotal(group.map((r) => ({ qty: Number(r.qty_ordered), unitPrice: parseSpec(r.spec).unitPrice })))));
        }
        if (data.added.length && src) {
          // שורה חדשה = פקע חדשה בהזמנה, כמו בפתיחת הזמנה: אותו לקוח, אותה הזמנה, אותם פרטים (src, נקרא לפני המחיקות); עוד לא נפתחה לה פקע
          // חומר עזר (בעלים 2.11): לפי כרטיס הפריט. פריט חדש — לפי הסימון בשורה. לא תופס מספר פקע
          const flags: boolean[] = [];
          const addCards: (AuxCard | null)[] = [];
          for (const a of data.added) {
            const card = a.itemCode ? await itemCardFor(tx, member.plantId, a.itemCode) : null;
            addCards.push(card);
            flags.push(card ? card.aux : a.aux && Boolean(a.itemCode));
          }
          const nos = (await takeJobNos(tx, member.plantId, flags.filter((f) => !f).length)).map(String);
          let nextNo = 0;
          let auxSeen = 0;
          const waste = Number(parseSpec(src.spec).wastePct) || 0;
          for (const [i, a] of data.added.entries()) {
            const aux = flags[i]!;
            const jobNo = aux ? await nextAuxJobNo(tx, member.plantId, data.orderCode, auxSeen++) : nos[nextNo++]!;
            // hashCard של השורה החדשה בלבד, לא של השורה שהמפרט הועתק ממנה
            const spec = { ...parseSpec(src.spec), poRef: data.orderNo, contact: data.contact, phone: data.phone, email: data.email, shipAddress: data.address, city: data.city, unitPrice: a.unitPrice, barcode: "", hashCard: noItemCode(hashItemCode(a.itemCode)) ? "" : a.hashCard, ...hashDetailsSpec(a.details, hashDetailsChoice(a.details, a.hashDetails).text) };
            if (aux) for (const key of PRODUCT_SPEC) spec[key] = "";
            // פריט חדש שסומן חומר עזר: נפתח לו כרטיס, כדי שהסימון יישאר להזמנות הבאות
            if (aux && !addCards[i]) {
              await tx`insert into items (id, plant_id, item_code, description, origin, aux) values (${crypto.randomUUID()}, ${member.plantId}, ${a.itemCode}, ${a.description}, 'order', true) on conflict (plant_id, item_code) do nothing`;
            }
            await tx`
              insert into orders (
                id, plant_id, job_no, order_no, internal_no, order_code, customer, item_code, description, details, lot,
                qty_ordered, per_sheet, qty_for_wo, gross_qty, due_date, job_type, units_per_hour, created_by, spec, station_notes, aux, delivery_method
              ) values (
                ${crypto.randomUUID()}, ${member.plantId}, ${jobNo}, ${data.orderNo}, ${src.internal_no}, ${data.orderCode}, ${src.customer},
                ${(aux && addCards[i]?.itemCode) || a.itemCode || "—"}, ${a.description || a.itemCode}, ${aux ? "" : src.details}, ${a.details}, ${a.qty}, ${aux ? 1 : src.per_sheet}, ${a.qty},
                ${aux ? a.qty : grossFromWaste(a.qty, waste)}, ${a.due}, ${aux ? "רגיל" : src.job_type}, ${aux ? 0 : src.units_per_hour}, ${member.userId}, ${JSON.stringify(spec)}, ${JSON.stringify(!aux && a.details ? draftStationNotes(a.details) : [])}, ${aux}, ${deliveryMethodOf(spec.deliveryMethod)}
              )
            `;
            if (aux) addedAux.push(a.itemCode);
            else addedJobs.push(jobNo);
            changes.push(addedText({ jobNo: aux ? "חומר עזר" : jobNo, itemCode: a.itemCode, description: a.description, details: a.details, qty: a.qty, unitPrice: a.unitPrice, due: a.due }));
          }
        }
        if (!changes.length) return;
        const last = await tx<{ n: number }>`select coalesce(max(revision), 0)::int as n from order_changes where plant_id = ${member.plantId} and order_code = ${data.orderCode}`;
        revision = Number(last[0]?.n ?? 0) + 1;
        await tx`
          insert into order_changes (id, plant_id, order_code, revision, reason, changes, changed_by_name)
          values (${crypto.randomUUID()}, ${member.plantId}, ${data.orderCode}, ${revision}, ${data.reason}, ${JSON.stringify(changes)}, ${member.displayName})
        `;
      });
      // מחיר שהושלם / נמחק, שורה בלי מחיר שנוספה, בוטלה או הוחזרה: משימת המחיר של ההזמנה מתעדכנת (order-price-alert.server.ts)
      await syncPriceTaskSafe(sql, member.plantId, data.orderCode);
      // שורה שנוספה להזמנה / הזמנה שבוטלה: התור נבדק שוב מול ההזמנות הפתוחות (T1)
      const { reconcileAfterSave } = await import("@/lib/mes/mail/reconcile.server");
      await reconcileAfterSave(member.plantId);
      return { revision, changes, kept, added: addedJobs, addedAux, restored };
    });
  });

/**
 * ביטול הזמנה שלמה (בעלים 7.12, 26/00215: "אי אפשר למחוק את ההזמנה, אין כפתור"): סיבה חובה, וכל שורה שלא בוטלה בכללים הקיימים.
 * שורה בלי המשך (בלי פקע, או טיוטה בלי איחוד ובלי משלוח): טיוטת הפקע יורדת והשורה נשארת מבוטלת (כמו "ביטול" במסך הפתיחה).
 * שורה עם המשך (ברצפה, מוחזקת, איחוד, משלוח): מבוטלת עם הסיבה, והפקע לא נעצרת מכאן — מנהל הייצור מקבל משימה. פקע שהסתיימה / שורה שחויבה: אין ביטול.
 * ההזמנה נשארת בספר ובהיסטוריה, מסומנת מבוטלת; לא נכתב דבר לחשבשבת (כרטיס שלא נפתח לא ייפתח: אין שורה פעילה שתיכנס לתעודה).
 */
export const cancelOpenedOrder = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { orderCode: str(o.orderCode, 40), reason: str(o.reason, 300).trim() };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ revision: number; cancelled: number; withTask: number }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      if (!data.reason) throw new MesError("חסרה סיבת ביטול להזמנה");
      const sql = await getSql();
      const rows = await orderLines(sql, member.plantId, data.orderCode);
      if (!rows.length) throw new MesError("ההזמנה לא נמצאה");
      const live = rows.filter((r) => !r.cancelled_at);
      if (!live.length) throw new MesError("ההזמנה כבר בוטלה");
      const follow = (r: (typeof rows)[number]): LineFollow => ({ woStatus: r.wo_status ?? "", combined: Boolean(r.combined), shipped: Boolean(r.shipped), cancelled: false, aux: Boolean(r.aux), charged: Boolean(r.aux_delivery_id) });
      // קודם בודקים את כולן: ביטול הזמנה הוא הכל או כלום
      for (const r of live) {
        const f = follow(r);
        if (r.aux ? !canCancel(f) : !canDelete(f) && !canCancel(f)) throw new MesError(`${r.aux ? r.item_code : `פקע ${r.job_no}`}: ${removeBlock(f) || "אי אפשר לבטל את השורה"}`);
      }
      let revision = 0;
      let withTask = 0;
      await withTransaction(async (tx) => {
        const latest = await tx<{ id: string; aux_delivery_id: string | null }>`
          select id, aux_delivery_id from orders where plant_id = ${member.plantId} and id in (select jsonb_array_elements_text(${JSON.stringify(live.map((r) => r.id))}::jsonb)) for no key update
        `;
        if (latest.some((l) => l.aux_delivery_id && !live.find((r) => r.id === l.id)?.aux_delivery_id)) throw new MesError("שורת חומר עזר חויבה בינתיים בתעודה. פותחים את ההזמנה מחדש");
        const changes: string[] = [];
        for (const r of live) {
          const fields = { jobNo: r.aux ? "חומר עזר" : r.job_no, itemCode: r.item_code === "—" ? "" : r.item_code, description: r.description, qty: Number(r.qty_ordered), unitPrice: parseSpec(r.spec).unitPrice };
          if (!r.aux && canDelete(follow(r))) {
            await tx`delete from route_steps where work_order_id in (select id from work_orders where order_id = ${r.id} and plant_id = ${member.plantId} and status = 'draft')`;
            await tx`delete from work_orders where order_id = ${r.id} and plant_id = ${member.plantId} and status = 'draft'`;
          }
          await tx`update orders set cancelled_at = now(), cancel_reason = ${data.reason}, cancelled_by_name = ${member.displayName} where id = ${r.id} and plant_id = ${member.plantId}`;
          await logOrderCancel(tx, member.plantId, [{ orderId: r.id, jobNo: r.job_no }], "cancel", member.displayName, data.reason);
          changes.push(removedText(fields, "cancel", data.reason));
          if (!r.aux && r.wo_id && r.wo_status !== "cancelled" && !canDelete(follow(r))) {
            await tx`
              insert into tasks (id, plant_id, title, description, status, priority, assignee_role, work_order_id, created_by, created_by_name)
              values (${crypto.randomUUID()}, ${member.plantId}, ${`ההזמנה ${data.orderCode} בוטלה — פקע ${r.job_no}`},
                      ${`הלקוח ביטל: ${data.reason}\nהפקע ${WO_STATUS_TEXT(r.wo_status)}. להחליט: לעצור / למחוק בשאילתא, או להשאיר למלאי.`},
                      'todo', 'high', 'production', ${r.wo_id}, ${member.userId}, ${member.displayName})
            `;
            withTask += 1;
          }
        }
        const last = await tx<{ n: number }>`select coalesce(max(revision), 0)::int as n from order_changes where plant_id = ${member.plantId} and order_code = ${data.orderCode}`;
        revision = Number(last[0]?.n ?? 0) + 1;
        await tx`
          insert into order_changes (id, plant_id, order_code, revision, reason, changes, changed_by_name)
          values (${crypto.randomUUID()}, ${member.plantId}, ${data.orderCode}, ${revision}, ${`ביטול ההזמנה: ${data.reason}`}, ${JSON.stringify(changes)}, ${member.displayName})
        `;
      });
      await syncPriceTaskSafe(sql, member.plantId, data.orderCode);
      const { reconcileAfterSave } = await import("@/lib/mes/mail/reconcile.server");
      await reconcileAfterSave(member.plantId);
      return { revision, cancelled: live.length, withTask };
    });
  });
