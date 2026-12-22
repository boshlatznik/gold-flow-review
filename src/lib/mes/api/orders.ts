/**
 * הזמנות לקוח: קליטה, רשימות, לקוחות ופריטים.
 *
 * • listOpenOrders: שורות הזמנה שעדיין לא נפתחה להן פקע ברצפה. מסמן 'חוזרת' כשהמק״ט כבר יוצר בעבר.
 * • createOrder: קליטה ידנית של שורה אחת. תאריך האספקה לא יכול להיות לפני 20 ימי עבודה (notBeforeDue).
 * • readOrderFile: קריאת קובץ הזמנה. PDF עם טקסט נקרא בפענוח הרגיל (po-read). סריקה או תמונה נקראות ב־AI (scan-read). אחר כך משלימים פרטי חברה וכתובות.
 * • createPurchaseOrder: קליטת הזמנה שלמה: לקוח, כמה שורות, מספרי פקע, הערות לתחנות, וקובץ ההזמנה. אם שורה באמצע נכשלת, מה שנכנס נמחק כדי שאפשר יהיה לנסות שוב.
 * • deleteOpenOrders: מחיקת הזמנות שלא הגיעו לרצפה. בודק את כולן לפני שמוחק אחת.
 * • upsertCustomer / upsertItem: כרטיס לקוח ופריט נשמרים או מתעדכנים לפי שם ומק״ט.
 *
 * לא עושה: לא פותח פקע (open.ts) ולא משנה תאריך אספקה (due-date-api.ts).
 */
import { TRIAGE_BY } from "@/lib/mes/rules/triage-by";
import { itemCardFor } from "./aux-items";
import { PRODUCT_SPEC } from "./copy";
import { auxJobNo } from "@/lib/mes/rules/aux-item";
import { deliveryMethodOf, inheritDeliveryMethod, type DeliveryMethod } from "@/lib/mes/rules/delivery-method";
import { customerDeliveryDefault } from "./customer-delivery";
import { DIE_ORDER_ITEM } from "@/lib/mes/rules/die-line";
import { hasRole } from "@/lib/mes/rules/roles";
import { shipPlaceToSave, siteForOrder } from "@/lib/mes/rules/order-form";
import { addShipPlace } from "./customer-sites";
import { itemIndex, itemKey as sameItemKey } from "@/lib/mes/rules/item-key";
import { createServerFn, createServerOnlyFn } from "@tanstack/react-start";
import { orderCurrency } from "@/lib/mes/rules/order-currency";
import { localeOf, vatRateFor } from "@/lib/mes/rules/plant-locale";
// trialAuthMiddleware: פעולות שנפתחו גם למפעלי ניסיון (בעלים 24.10, רצפת הניסיון) — הבידוד לפי plant_id, הנעילה ב־assertTrialOpen
import { authMiddleware, trialAuthMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction } from "@/lib/db";
import { grossFromWaste, isCenterId, parseSpec, type OrderListRow, type OrderRow, type OrderSpec, type CustomerCard, type ItemCard, ORDER_SOURCES } from "@/lib/mes/catalog";
import { noteLineDetails } from "@/lib/mes/rules/delivery-pack";
import type { PulledOrder } from "@/lib/mes/po-read";
import type { CodeFix } from "@/lib/mes/code-fix";
import { draftStationNotes, parseStationNotes, sortOrderNotes, unassignedInstructions } from "@/lib/mes/note-ai";
import { intakeDue, notBeforeDue } from "@/lib/mes/rules/business-days";
import { lineCustomerPo } from "@/lib/mes/rules/po-refs";
import { cleanLineSpec, fillSpec } from "@/lib/mes/rules/po-spec";
import { assertPlanAllows } from "./plan-limits";
import { assertTrialOpen,MesError, num, obj, requireManager, requireRole, requireMember, settle, specSummary, str, type Member } from "./core";
import { agentScope, assertCustomerInScope, isMyCustomer } from "./scope";
import { itemKey } from "@/lib/mes/rules/items";
import { cleanUnitPrice } from "@/lib/mes/rules/unit-price";
import { hashItemCode, noItemCode } from "@/lib/mes/rules/hash-guard";
import { hashCardMark, orderHashRefusal } from "@/lib/mes/rules/order-hash-checks";
import { assertSalesAgent, salesAgents } from "./sales-agents";
import { removedText } from "@/lib/mes/rules/order-change";
import { orderLang } from "@/lib/mes/rules/doc-lang";
import type { Result } from "./core";
import { logOrderCancel } from "./order-cancel-log";
import { syncPriceTaskSafe } from "@/lib/mes/order-price-alert.server";
import { firstHard, hashDetailsChoice, hashDetailsSpec, lineHashIssues, orderNoFromRef, orderNoIssue } from "@/lib/mes/rules/order-hash";
import { SIDE_MARK } from "./open";
import { orderQtyIssue, orderQtyRefusal, orderQtyValue } from "@/lib/mes/rules/order-qty";
import { jobDotKeys } from "./dies";
import { allocateJobNos, bumpJobCounter, takeJobNos, takeOrderNo } from "./numbering";

function mapOrder(r: OrderSql): OrderRow {
  return {
    id: r.id,
    jobNo: r.job_no,
    orderNo: r.order_no,
    internalNo: Number(r.internal_no) || 0,
    orderCode: r.order_code || "",
    customer: r.customer,
    itemCode: r.item_code,
    description: r.description,
    details: r.details,
    lot: r.lot ?? "",
    qtyOrdered: Number(r.qty_ordered),
    perSheet: Number(r.per_sheet),
    qtyForWo: Number(r.qty_for_wo),
    grossQty: Number(r.gross_qty),
    dueDate: String(r.due_date).slice(0, 10),
    dueWaiting: Boolean(r.due_waiting),
    originalDueDate: String(r.original_due_date ?? r.due_date).slice(0, 10),
    openedAt: r.created_at ? new Date(r.created_at).toISOString() : "",
    jobType: r.job_type,
    unitsPerHour: Number(r.units_per_hour),
    spec: parseSpec(r.spec),
    stationNotes: parseStationNotes(r.station_notes),
    archived: Boolean(r.archived_at),
    aux: Boolean(r.aux),
    stockBuild: r.kind === "stock_build",
  };
}

type OrderSql = {
  id: string;
  job_no: string;
  order_no: string;
  internal_no: number | null;
  order_code: string | null;
  customer: string;
  item_code: string;
  description: string;
  details: string;
  lot?: string | null;
  qty_ordered: number;
  per_sheet: number;
  qty_for_wo: number;
  gross_qty: number;
  due_date: string;
  /** נשלף רק ברשימת ההזמנות; בשאר — לא ממתין */
  due_waiting?: boolean;
  original_due_date?: string | null;
  created_at?: string | Date | null;
  job_type: string;
  units_per_hour: number;
  spec: string;
  station_notes: string | null;
  center_traits?: string | null;
  archived_at?: string | null;
  aux?: boolean;
  kind?: string;
};

/** פקעות שמחכות לפתיחה: מכאן נפתחת פקע, נמחקת, או מאוחדת. אחרי "העבר לשחרור" או איחוד היא במסך השחרור בלבד, וחוזרת לכאן ב"החזרה לפתיחה" או בהוצאה מהאיחוד. */
export const listOpenOrders = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<OrderRow[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "production", "admin", "prepress");
      const sql = await getSql();
      const rows = await sql<OrderSql>`
        select o.id, o.job_no, o.order_no, o.internal_no, o.order_code, o.customer, o.item_code, o.description, o.details, o.lot,
               o.qty_ordered, o.per_sheet, o.qty_for_wo, o.gross_qty, o.due_date, o.due_waiting, o.original_due_date, o.job_type,
               o.units_per_hour, o.spec, o.station_notes, o.center_traits, o.created_at, o.kind
        from orders o
        where o.plant_id = ${member.plantId}
          -- ארכיון (הזמנות ישנות שהוסתרו) — לא מחכות לפתיחה
          and o.archived_at is null
          -- חומר עזר (SH02): לא נכנס לייצור, מחויב עם האספקה (בעלים 2.11)
          and not o.aux
          -- הזמנת לקוח שסופקה כולה מהמלאי (0304, calloffForOrder): אין מה לייצר. חלקית — נשארת, עם היתרה בלבד (qty_for_wo)
          and o.from_stock_qty < o.qty_ordered
          -- שורה שבוטלה ואין לה פקע — לא מחכה לפתיחה (בוטלה בשינוי הזמנה עם טיוטה — נשארת, כדי שיחליטו עליה)
          and not (o.cancelled_at is not null and not exists (select 1 from work_orders w where w.order_id = o.id and w.status <> 'cancelled'))
          and not exists (
            select 1 from work_orders w
            where w.order_id = o.id and w.status in ('released', 'done', 'held')
          )
          -- עברה לשחרור: לא באותו זמן בשני המסכים (בעלים 2.11, כמו בישנה). שורה שבוטלה עם טיוטה נשארת, כדי שיחליטו עליה
          and not (
            o.cancelled_at is null
            and exists (select 1 from work_orders w where w.order_id = o.id and w.status = 'draft')
          )
          -- צד ב׳ של פקע דו צדדית נפתח יחד עם צד א׳ (מספר עם D) — לא שורה שמחכה לפתיחה בפני עצמה
          and o.item_code not like ${'%' + SIDE_MARK}
          -- פקע שהגיעה מהמערכת הישנה כבר נפתחה שם (גם אם היא במסך השחרור) — לא מחכה לפתיחה
          and not exists (select 1 from work_orders w where w.order_id = o.id and coalesce(w.legacy_no, '') <> '')
          -- גם איחוד שעוד לא שוחרר (בעלים 4.11: "הפקע אמורה להיות בשחרור ... זו כפילות"): מוציאים ממנו ומפרקים אותו במסך השחרור
          and not exists (
            select 1 from wo_parts p
            join work_orders w on w.id = p.parent_wo_id
            where p.order_id = o.id and w.status in ('draft', 'released', 'done')
          )
        order by o.due_date, o.job_no
      `;
      // "חוזר": המוצר כבר יוצר — אותו מק״ט, או אותו DOT (ממאפייני השטאנץ, מהתיאור / הפרטים, או מק״ט ישן שהוא ה־DOT)
      // ההיסטוריה של מה שיוצר היא אלפי שורות עם details / spec (12.6 אלף שורות בכל פתיחת מסך — מפרט 06, Neon egress), ומה שנשאר ממנה הוא רק
      // רשימת מק״טים ומפתחות DOT. לכן היא נקראת פעם בדקה למפעל (cachedForPlant) ומה שנשמר הוא הרשימות בלבד, לא השורות
      const { cachedForPlant } = await import("@/lib/mes/plant-cache.server");
      const history = await cachedForPlant("open-orders-made", member.plantId, async () => {
        const made = await sql<{ item_code: string; description: string; details: string; center_traits: string | null; spec: string | null }>`
          select o.item_code, o.description, o.details, o.center_traits, o.spec
          from orders o
          where o.plant_id = ${member.plantId}
            and exists (select 1 from work_orders w where w.order_id = o.id and w.status in ('released', 'done', 'held'))
        `;
        const dots = new Set<string>();
        for (const row of made) for (const k of jobDotKeys(row)) dots.add(k);
        return { codes: [...new Set(made.map((row) => row.item_code))], dots: [...dots] };
      });
      // אותו מק״ט גם בכתיב אחר: IM#255016/524509 מהישנה מול 255016-524509 מהזמנת הרכש (rules/item-key.ts)
      const knownItems = itemIndex(history.codes);
      const knownDots = new Set<string>(history.dots);
      const repeatOf = (row: (typeof rows)[number]) => knownItems.has(row.item_code) || jobDotKeys(row).some((k) => knownDots.has(k));
      // אותו מק״ט שמחכה גם בשורה אחרת במסך, והיא חוזרת (IM#329183/690109 מהישנה עם ה־DOT שלו מול 329183-690109 מהזמנת הרכש): גם השורה הזו
      const openRepeats = itemIndex(rows.filter(repeatOf).map((row) => row.item_code));
      return rows.map((row) => ({ ...mapOrder(row), repeat: repeatOf(row) || openRepeats.has(row.item_code) }));
    });
  });

/**
 * "ביטול פקע" במסך פתיחת הפקע (בעלים, 20.10.2026 — "ביטול השורה בהזמנה"; עד 2.11 הכפתור נקרא "מחיקה"): הפקע (הטיוטה והניתוב) נמחקת, אבל השורה נשארת
 * בהזמנה — מסומנת "בוטלה" עם הסיבה — ונרשם עדכון בהיסטוריה של ההזמנה (מי, מתי, למה). ההזמנה לא נעלמת גם כשזו השורה
 * היחידה. הקלט: { ids, reason } (או רשימת מזהים, כמו קודם — אז הסיבה "בוטלה ממסך פתיחת הפקע").
 */
export const deleteOpenOrders = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = Array.isArray(input) ? { ids: input, reason: "" } : obj(input);
    const ids = Array.isArray(o.ids) ? o.ids : [];
    return { ids: [...new Set(ids.map((id) => str(id, 80)).filter(Boolean))].slice(0, 40), reason: str(o.reason, 200).trim() };
  })
  .middleware([trialAuthMiddleware])
  .handler(async ({ data, context }): Promise<Result<number>> => {
    const orderIds = data.ids;
    return settle(async () => {
      const member = await requireMember(context.userId, { trial: true });
      await assertTrialOpen(member.plantId);
      requireRole(member, "production", "admin", "prepress");
      if (orderIds.length === 0) throw new MesError("לא נבחרו פקעות למחיקה");
      const sql = await getSql();
      // קודם בודקים את כולן. אחרת שגיאה בפקע השלישית משאירה שתיים נמחקות וההודעה לא אומרת איזה.
      const targets: { id: string; job_no: string; order_code: string | null; item_code: string; description: string; qty_ordered: number; aux?: boolean }[] = [];
      for (const orderId of orderIds) {
        const orders = await sql<{ id: string; job_no: string; order_code: string | null; item_code: string; description: string; qty_ordered: number; aux: boolean }>`
          select id, job_no, order_code, item_code, description, qty_ordered, aux from orders where id = ${orderId} and plant_id = ${member.plantId}
        `;
        const order = orders[0];
        if (!order) throw new MesError("אחת הפקעות לא נמצאה");
        if (order.aux) throw new MesError(`${order.item_code} הוא חומר עזר: משנים אותו בחלון ההזמנה`);
        const combo = await sql<{ code: string }>`
          select coalesce(pw.comb_code, pw.wo_no) as code from wo_parts p join work_orders pw on pw.id = p.parent_wo_id
          where p.order_id = ${order.id} and pw.status = 'draft' limit 1
        `;
        if (combo[0]) throw new MesError(`פקע ${order.job_no} באיחוד ${combo[0].code}. מוציאים אותה מהאיחוד קודם`);
        const floor = await sql<{ wo_no: string }>`
          select wo_no from work_orders
          where order_id = ${order.id} and status in ('released', 'done', 'held')
          limit 1
        `;
        if (floor[0]) throw new MesError(`פקע ${order.job_no} כבר ברצפה ואי אפשר למחוק אותה`);
        const reported = await sql<{ id: string }>`
          select r.id from runs r
          join work_orders w on w.id = r.work_order_id
          where w.order_id = ${order.id}
          limit 1
        `;
        if (reported[0]) throw new MesError(`פקע ${order.job_no} כבר דווחה ואי אפשר למחוק אותה`);
        const shipped = await sql<{ id: string }>`
          select id from delivery_lines where order_id = ${order.id} limit 1
        `;
        if (shipped[0]) throw new MesError(`פקע ${order.job_no} כבר מופיעה בתעודת משלוח`);
        targets.push(order);
      }
      const reason = data.reason || "בוטלה ממסך פתיחת הפקע";
      let removed = 0;
      await withTransaction(async (tx) => {
        for (const order of targets) {
          await tx`delete from wo_parts where order_id = ${order.id} and plant_id = ${member.plantId}`;
          await tx`
            delete from route_steps where work_order_id in (
              select id from work_orders where order_id = ${order.id} and plant_id = ${member.plantId} and status = 'draft'
            )
          `;
          await tx`delete from work_orders where order_id = ${order.id} and plant_id = ${member.plantId} and status = 'draft'`;
          // השורה נשארת בהזמנה, מבוטלת (ההצעה נשארת מקושרת אליה — ההיסטוריה של מאיפה באה)
          await tx`update orders set cancelled_at = now(), cancel_reason = ${reason}, cancelled_by_name = ${member.displayName} where id = ${order.id} and plant_id = ${member.plantId}`;
          await logOrderCancel(tx, member.plantId, [{ orderId: order.id, jobNo: order.job_no }], "cancel", member.displayName, reason);
          removed += 1;
        }
        // עדכון בהיסטוריה של כל הזמנה (26/00014): שורה לכל שורה שבוטלה
        const byCode = new Map<string, typeof targets>();
        for (const t of targets) if (t.order_code) byCode.set(t.order_code, [...(byCode.get(t.order_code) ?? []), t]);
        for (const [code, list] of byCode) {
          const last = await tx<{ n: number }>`select coalesce(max(revision), 0)::int as n from order_changes where plant_id = ${member.plantId} and order_code = ${code}`;
          const changes = list.map((t) => removedText({ jobNo: t.job_no, itemCode: t.item_code === "—" ? "" : t.item_code, description: t.description, qty: Number(t.qty_ordered), unitPrice: "" }, "cancel", reason));
          await tx`
            insert into order_changes (id, plant_id, order_code, revision, reason, changes, changed_by_name)
            values (${crypto.randomUUID()}, ${member.plantId}, ${code}, ${Number(last[0]?.n ?? 0) + 1}, ${`ביטול ממסך פתיחת הפקע: ${reason}`}, ${JSON.stringify(changes)}, ${member.displayName})
          `;
        }
      });
      // שורה בלי מחיר שבוטלה: משימת המחיר של ההזמנה מתעדכנת / נסגרת (order-price-alert.server.ts)
      for (const code of new Set(targets.map((t) => t.order_code ?? "").filter(Boolean))) await syncPriceTaskSafe(sql, member.plantId, code);
      return removed;
    });
  });

export type CancelledLine = { id: string; jobNo: string; orderCode: string; customer: string; itemCode: string; description: string; qty: number; reason: string; at: string };

/**
 * הדרך חזרה ממסך הפתיחה (בעלים, 2.11.2026): שורות שבוטלו ב־30 הימים האחרונים ואין להן המשך (פקע, משלוח).
 * שורה שבוטלה כשהפקע שלה ברצפה לא כאן: שם מחליט מנהל הייצור, והיא חוזרת מחלון ההזמנה.
 */
export const listCancelledOpen = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<CancelledLine[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      const sql = await getSql();
      const rows = await sql<{ id: string; job_no: string; order_code: string | null; customer: string; item_code: string; description: string; qty_ordered: number; cancel_reason: string; cancelled_at: string }>`
        select o.id, o.job_no, o.order_code, o.customer, o.item_code, o.description, o.qty_ordered, o.cancel_reason, o.cancelled_at::text as cancelled_at
        from orders o
        where o.plant_id = ${member.plantId} and o.archived_at is null
          and o.cancelled_at > now() - interval '30 days'
          and not o.aux
          -- צד ב׳ לא מגיע למסך הפתיחה, ולכן אין לאן להחזיר אותו
          and o.item_code not like ${'%' + SIDE_MARK}
          -- פקע מבוטלת היא לא פקע (איחוד שפורק). פקע מהישנה לא חוזרת מכאן: העותקים שבוטלו (0146)
          and not exists (select 1 from work_orders w where w.order_id = o.id and (w.status <> 'cancelled' or coalesce(w.legacy_no, '') <> ''))
          and not exists (select 1 from delivery_lines d where d.order_id = o.id)
        order by o.cancelled_at desc
        limit 20
      `;
      return rows.map((r) => ({ id: r.id, jobNo: r.job_no, orderCode: r.order_code ?? "", customer: r.customer, itemCode: r.item_code === "—" ? "" : r.item_code, description: r.description, qty: Number(r.qty_ordered), reason: r.cancel_reason ?? "", at: r.cancelled_at }));
    });
  });

/** החזרה למסך הפתיחה של שורה שבוטלה, עם עדכון בהיסטוריה של ההזמנה */
export const restoreOpenOrders = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const ids = obj(input).ids;
    return { ids: [...new Set((Array.isArray(ids) ? ids : []).map((id) => str(id, 80)).filter(Boolean))].slice(0, 40) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<string[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      if (!data.ids.length) throw new MesError("לא נבחרו פקעות להחזרה");
      const codes = new Set<string>();
      const restored = await withTransaction(async (tx) => {
        const lines = await tx<{ id: string; job_no: string; order_code: string | null; item_code: string; description: string; qty_ordered: number; cancelled_at: string | null; wo: boolean; shipped: boolean }>`
          select o.id, o.job_no, o.order_code, o.item_code, o.description, o.qty_ordered, o.cancelled_at::text as cancelled_at,
                 exists (select 1 from work_orders w where w.order_id = o.id and w.status <> 'cancelled') as wo,
                 exists (select 1 from delivery_lines d where d.order_id = o.id) as shipped
          from orders o
          where o.plant_id = ${member.plantId} and o.id in (select jsonb_array_elements_text(${JSON.stringify(data.ids)}::jsonb))
        `;
        if (lines.length !== data.ids.length) throw new MesError("אחת הפקעות לא נמצאה");
        for (const line of lines) {
          if (!line.cancelled_at) throw new MesError(`פקע ${line.job_no} לא בוטלה`);
          if (line.wo) throw new MesError(`לפקע ${line.job_no} יש פקע ברצפה — מחזירים אותה מחלון ההזמנה`);
          if (line.shipped) throw new MesError(`פקע ${line.job_no} כבר יצאה בתעודת משלוח`);
        }
        await tx`update orders set cancelled_at = null, cancel_reason = '', cancelled_by_name = '' where plant_id = ${member.plantId} and id in (select jsonb_array_elements_text(${JSON.stringify(data.ids)}::jsonb))`;
        // הביטול שקדם נשאר ביומן; ההחזרה נרשמת לידו
        await logOrderCancel(tx, member.plantId, lines.map((l) => ({ orderId: l.id, jobNo: l.job_no })), "restore", member.displayName, "הוחזרה ממסך פתיחת הפקע");
        const byCode = new Map<string, typeof lines>();
        for (const line of lines) if (line.order_code) byCode.set(line.order_code, [...(byCode.get(line.order_code) ?? []), line]);
        for (const [code, list] of byCode) {
          const last = await tx<{ n: number }>`select coalesce(max(revision), 0)::int as n from order_changes where plant_id = ${member.plantId} and order_code = ${code}`;
          const changes = list.map((t) => removedText({ jobNo: t.job_no, itemCode: t.item_code === "—" ? "" : t.item_code, description: t.description, qty: Number(t.qty_ordered), unitPrice: "" }, "restore"));
          await tx`
            insert into order_changes (id, plant_id, order_code, revision, reason, changes, changed_by_name)
            values (${crypto.randomUUID()}, ${member.plantId}, ${code}, ${Number(last[0]?.n ?? 0) + 1}, 'הוחזרה ממסך פתיחת הפקע', ${JSON.stringify(changes)}, ${member.displayName})
          `;
          codes.add(code);
        }
        return lines.map((line) => line.job_no);
      });
      // שורה בלי מחיר שחזרה: משימת המחיר של ההזמנה נפתחת שוב (order-price-alert.server.ts)
      const sql = await getSql();
      for (const code of codes) await syncPriceTaskSafe(sql, member.plantId, code);
      return restored;
    });
  });

/** year = 0 — בשוטף: 18 חודשים אחרונים (לפי תאריך האספקה), בלי הארכיון. year = שנה — כל ההזמנות של אותה שנה (גם בארכיון) */
export const listOrders = createServerFn({ method: "GET" })
  .validator((input: unknown) => ({ year: Math.max(0, Math.min(2100, Math.trunc(Number(obj(input).year) || 0))) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<OrderListRow[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      const sql = await getSql();
      const rows = await sql<Pick<OrderSql, "id" | "job_no" | "customer" | "item_code" | "description" | "qty_ordered" | "due_date" | "due_waiting" | "spec" | "archived_at" | "aux">>`
        select id, job_no, customer, item_code, description, qty_ordered, due_date, due_waiting, spec, archived_at, aux
        from orders
        where plant_id = ${member.plantId}
          and (
            (${data.year} = 0 and archived_at is null
              -- לפי תאריך האספקה בלבד: פקע שיובאה מהישנה נוצרה כאן ביום הייבוא
              and due_date >= (now() - interval '18 months')::date)
            or (${data.year} > 0 and extract(year from due_date) = ${data.year})
          )
        order by created_at desc
      `;
      return rows.map((r) => {
        const spec = parseSpec(r.spec);
        const dueDate = String(r.due_date).slice(0, 10);
        return {
          id: r.id,
          jobNo: r.job_no,
          customer: r.customer,
          itemCode: r.item_code,
          description: r.description,
          qtyOrdered: Number(r.qty_ordered),
          dueDate,
          dueWaiting: Boolean(r.due_waiting),
          originalDueDate: dueDate,
          spec: { productKind: spec.productKind, material: spec.material },
          archived: Boolean(r.archived_at),
          aux: Boolean(r.aux),
        };
      });
    });
  });

/** לקוח חו״ל לפי הכרטיס: התעודה שלו נשלחת לחשבשבת כתעודת יצוא, ב־0 (api/delivery.ts hashLinesFor) */
async function foreignCustomer(sql: Awaited<ReturnType<typeof getSql>>, plantId: string, name: string): Promise<boolean> {
  return Boolean((await sql<{ f: boolean }>`select foreign_customer as f from customers where plant_id = ${plantId} and name = ${name} limit 1`)[0]?.f);
}

/** קליטת הזמנת לקוח: לקוח, מקט, כמויות, מפרט ומחיר. */
export const createOrder = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const due = str(o.dueDate, 10);
    return {
      jobNo: str(o.jobNo, 40),
      orderNo: str(o.orderNo, 40),
      customer: str(o.customer, 80),
      itemCode: str(o.itemCode, 40),
      description: str(o.description, 160),
      details: str(o.details, 200),
      qty: num(o.qty),
      perSheet: Math.max(1, num(o.perSheet, 1)),
      gross: num(o.gross),
      due,
      jobType: str(o.jobType, 20) || "רגיל",
      unitsPerHour: num(o.unitsPerHour),
      spec: parseSpec(o.spec) satisfies OrderSpec,
    };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ id: string }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin", "sales", "production");
      await assertPlanAllows(member.plantId, "create_order");
      if (!data.jobNo || !data.orderNo || !data.customer || !data.itemCode || !data.description) {
        throw new MesError("חסרים שדות חובה בהזמנה");
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(data.due)) throw new MesError("תאריך נדרש לא תקין");
      if (data.qty <= 0) throw new MesError("כמות חייבת להיות גדולה מאפס");
      // מה שלא יעבור לחשבשבת לא נשמר (CTO 25.11, rules/order-hash-checks.ts): חסר מק״ט, תיאור מעל 100, מחיר שלא נכנס לשורה 24. ומה שהבדיקה
      // ההיא לא רואה (CTO 24.11, rules/order-hash): מק״ט ארוך מ־20 או בתווים שאין בקובץ, מספר הזמנת לקוח מעל 50. מפעל ניסיון — בלי חשבשבת
      const sql = await getSql();
      const refusal = member.trial
        ? ""
        : orderHashRefusal([{ label: `פקע ${data.jobNo}`, line: { itemCode: data.itemCode, description: data.description, unitPrice: data.spec.unitPrice } }], data.spec.foreign === "כן" || (await foreignCustomer(sql, member.plantId, data.customer))) ||
          firstHard(lineHashIssues({ itemCode: data.itemCode, description: data.description, unitPrice: data.spec.unitPrice, qty: data.qty }, { label: `פקע ${data.jobNo}` })) ||
          (orderNoIssue(data.orderNo)?.text ?? "");
      if (refusal) throw new MesError(refusal);
      // ברירת המחדל של הלקוח (איסוף עצמי): הזמנה חדשה שלו נפתחת כאיסוף; איסוף שנבחר במפורש נשאר
      data.spec.deliveryMethod = inheritDeliveryMethod(data.spec.deliveryMethod, await customerDeliveryDefault(sql, member.plantId, data.customer)) === "pickup" ? "pickup" : "";
      const gross = data.gross > 0 ? data.gross : data.qty;
      const id = crypto.randomUUID();
      const duplicate = await sql<{ id: string }>`
        select id from orders where plant_id = ${member.plantId} and job_no = ${data.jobNo} limit 1
      `;
      if (duplicate[0]) throw new MesError("מספר הפקע כבר קיים במפעל");
      // אותו כלל כמו בקליטה מהזמנת רכש: לא לפני 20 ימי עבודה, ותמיד ביום עבודה
      const due = notBeforeDue(data.due);
      const issued = await takeOrderNo(sql, member.plantId);
      try {
        // "פרטים" של השורה נשמרים גם ב־lot, כמו בקליטת הזמנה: משם מציגים אותם (rules/delivery-pack: noteLineDetails)
        await sql`
          insert into orders (
            id, plant_id, job_no, order_no, internal_no, order_code, customer, item_code, description, details, lot,
            qty_ordered, per_sheet, qty_for_wo, gross_qty, due_date, job_type,
            units_per_hour, created_by, spec, delivery_method
          ) values (
            ${id}, ${member.plantId}, ${data.jobNo}, ${data.orderNo}, ${issued.seq}, ${issued.code}, ${data.customer},
            ${data.itemCode}, ${data.description}, ${data.details}, ${data.details}, ${data.qty},
            ${data.perSheet}, ${data.qty}, ${gross}, ${due}, ${data.jobType},
            ${data.unitsPerHour}, ${member.userId}, ${JSON.stringify(data.spec)}, ${deliveryMethodOf(data.spec.deliveryMethod)}
          )
        `;
      } catch {
        throw new MesError("מספר הפקע כבר קיים במפעל");
      }
      // נפתחה בלי מחיר: משימה לאדמיניסטרציה להשלים לפני המשלוח (CTO 24.11; בלי מחיר היא נשלחת לחשבשבת ב־0)
      await syncPriceTaskSafe(sql, member.plantId, issued.code);
      // נפתחה ידנית: אולי זו הזמנה שהמסנן של תיבת ה־Gmail סימן "לא הזמנה" — דוגמה חיובית לפעם הבאה
      const { learnMissedOrder } = await import("@/lib/mes/mail/order-gate.server");
      await learnMissedOrder(member.plantId, { orderNo: data.orderNo, customer: data.customer }).catch(() => 0);
      // התור מול ההזמנות שנפתחו (T1): פריט בתור של אותה הזמנה מתעדכן / נסגר עכשיו, לא רק במשיכה הבאה
      const { reconcileAfterSave } = await import("@/lib/mes/mail/reconcile.server");
      await reconcileAfterSave(member.plantId);
      return { id };
    });
  });

/** מקומות האספקה מהכרטיס, מהשאילתה */
function placesOf(sites: NonNullable<CustomerCard["sites"]> | string | null): NonNullable<CustomerCard["sites"]> {
  return (typeof sites === "string" ? (JSON.parse(sites) as NonNullable<CustomerCard["sites"]>) : sites) ?? [];
}

export const listCustomers = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<CustomerCard[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      const sql = await getSql();
      const rows = await sql<{
        id: string;
        name: string;
        customer_no: string;
        tax_id: string;
        contact: string;
        phone: string;
        email: string;
        address: string;
        city: string;
        agent_user_id: string | null;
        agent_name: string | null;
        foreign_customer: boolean;
        currency: string;
        doc_lang: string;
        payment_terms: string;
        sites: NonNullable<CustomerCard["sites"]> | string | null;
      }>`
        select (select json_agg(json_build_object('label', l.label, 'address', l.address, 'contact', l.contact_name, 'phone', l.contact_phone, 'hours', l.hours, 'needsCoord', l.needs_coord) order by l.seq) from customer_ship_locations l where l.customer_id = c.id) as sites,
               c.id, c.name, c.customer_no, c.tax_id, c.contact, c.phone, c.email, c.address, c.city, c.agent_user_id, c.foreign_customer, c.currency, c.doc_lang, c.payment_terms,
               (select m.display_name from members m where m.user_id = c.agent_user_id and m.plant_id = c.plant_id) as agent_name
        from customers c
        where c.plant_id = ${member.plantId}
          and (${agentScope(member)} = '' or c.agent_user_id = ${agentScope(member)})
        order by c.name
      `;
      return rows.map((row) => ({
        id: row.id,
        name: row.name,
        customerNo: row.customer_no,
        taxId: row.tax_id,
        contact: row.contact,
        phone: row.phone,
        email: row.email,
        address: row.address,
        city: row.city,
        agentUserId: row.agent_user_id ?? "",
        agentName: row.agent_name ?? "",
        foreign: Boolean(row.foreign_customer),
        currency: row.currency ?? "",
        docLang: row.doc_lang ?? "",
        paymentTerms: row.payment_terms ?? "",
        sites: placesOf(row.sites),
      }));
    });
  });

type ItemCardRow = { id: string; item_code: string; barcode: string; description: string; details: string; aux: boolean };
const toItemCard = (row: ItemCardRow): ItemCard => ({ id: row.id, itemCode: row.item_code, barcode: row.barcode, description: row.description, aux: Boolean(row.aux), details: row.details ?? "" });

/** הפריטים שנטענים עם המסך: 400 האחרונים שהיו בשימוש (הזמנה אחרונה, אחר כך עדכון אחרון) — בעלים 1.11. השאר — searchItems */
export const RECENT_ITEMS = 400;

export const listItems = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<ItemCard[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      const sql = await getSql();
      const rows = await sql<ItemCardRow>`
        with used as (
          select uo.item_code, max(uo.created_at) as last from orders uo where uo.plant_id = ${member.plantId} group by uo.item_code
        )
        select i.id, i.item_code, i.barcode, i.description, i.details, i.aux
        from items i left join used u on u.item_code = i.item_code
        where i.plant_id = ${member.plantId} and i.status <> 'merged' and i.item_code not like ${`%${SIDE_MARK}`}
        order by u.last desc nulls last, i.updated_at desc, i.item_code
        limit ${RECENT_ITEMS}
      `;
      return rows.map(toItemCard);
    });
  });

/**
 * פריטי הלקוח למסך ההזמנה (בעלים 3.11: "התצוגה תראה רק מקטים של הלקוח. חיפוש יפתח מקטים נוספים"):
 * רשום על הלקוח, או שהלקוח הזמין אותו, גם בכתיב אחר (קוד שמוזג נחשב למה שמוזג אליו). שורה שבוטלה לא נחשבת, בארכיון — רק בחיפוש,
 * וצד ב׳ לא נפתח מכאן: הזמנה עליו לא מגיעה למסך הפתיחה. האחרון שהוזמן קודם, עד RECENT_ITEMS
 */
export const listCustomerItems = createServerFn({ method: "GET" })
  .validator((input: unknown) => str(input, 200))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<ItemCard[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      const name = data.trim();
      if (!name) return [];
      const sql = await getSql();
      // מנהל מכירות: רק לקוח שלו, כמו ברשימת הלקוחות ובמסך הפריטים
      const agent = agentScope(member);
      if (agent && !(await isMyCustomer(sql, member.plantId, agent, name))) return [];
      const rows = await sql<ItemCardRow>`
        with ordered as (
          select regexp_replace(regexp_replace(lower(o.item_code), '[^a-z0-9א-ת]', '', 'g'), '^(im|pcx)', '') as bare, max(o.created_at) as last
          from orders o
          where o.plant_id = ${member.plantId} and btrim(o.customer) = ${name} and o.cancelled_at is null
          group by 1
        ), used as (
          select coalesce(i.merged_into, i.id) as id, max(s.last) as last
          from ordered s join items i on i.plant_id = ${member.plantId} and s.bare <> '' and i.code_key in (s.bare, 'im' || s.bare, 'pcx' || s.bare)
          group by 1
        )
        select i.id, i.item_code, i.barcode, i.description, i.details, i.aux
        from items i left join used u on u.id = i.id
        where i.plant_id = ${member.plantId} and i.status in ('active', 'prospect') and i.item_code not like ${`%${SIDE_MARK}`}
          and (u.id is not null or i.customer_id in (select id from customers where plant_id = ${member.plantId} and btrim(name) = ${name}))
        order by u.last desc nulls last, i.updated_at desc, i.item_code
        limit ${RECENT_ITEMS}
      `;
      return rows.map(toItemCard);
    });
  });

/**
 * חיפוש בכל הפריטים (בעלים 1.11: "בחיפוש יוצג כל פריט לפי פרמטר החיפוש"): מק״ט (גם בלי מקפים / רווחים), תיאור או ברקוד.
 * מסך ההזמנה מצרף את מה שנמצא לרשימה שלו — 8,695 פריטים לא נטענים מראש
 */
export const searchItems = createServerFn({ method: "GET" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<ItemCard[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      const q = data.trim();
      if (q.length < 2) return [];
      const sql = await getSql();
      const text = q.replace(/[%_\\]/g, (m) => `\\${m}`);
      const like = `%${text}%`;
      const key = itemKey(q);
      const rows = await sql.query<ItemCardRow>(
        `select id, item_code, barcode, description, details, aux from items
         where plant_id = $1 and status <> 'merged' and item_code not like $5
           and (item_code ilike $2 or description ilike $2 or barcode ilike $2 or ($3 <> '' and code_key like '%' || $3 || '%'))
         order by (item_code ilike $4) desc, updated_at desc, item_code
         limit 60`,
        [member.plantId, like, key, `${text}%`, `%${SIDE_MARK}`],
      );
      return rows.map(toItemCard);
    });
  });

/** קריאת קובץ הזמנה (PDF או תמונה) ומשיכת השורות שאפשר לזהות. */
export const readOrderFile = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return {
      name: str(o.name, 180),
      mime: str(o.mime, 80),
      data: str(o.data, 8_000_001),
    };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ pulled: PulledOrder; textFound: boolean; existing: string; fixes: CodeFix[] }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      if (!data.data) throw new MesError("לא נבחר קובץ");
      // str() חותכת בשקט. קובץ שנחתך מפוענח כזבל, אז בודקים גודל במפורש.
      if (data.data.length > 8_000_000) throw new MesError("הקובץ גדול מדי. עד כ־6MB");
      let bytes: Buffer;
      try {
        bytes = Buffer.from(data.data, "base64");
      } catch {
        throw new MesError("הקובץ לא תקין");
      }
      if (bytes.length < 20) throw new MesError("הקובץ ריק");
      const { readOrderFileCore } = await import("@/lib/mes/order-read.server");
      let done: Awaited<ReturnType<typeof readOrderFileCore>>;
      try {
        done = await readOrderFileCore(member.plantId, bytes, data.mime, data.name, { reuse: true });
      } catch (error) {
        throw new MesError(error instanceof Error ? error.message : "לא הצלחתי לקרוא את הקובץ");
      }
      const textFound = Boolean(done.pulled.customer || done.pulled.orderNo || done.pulled.lines.length);
      return { pulled: done.pulled, textFound, existing: done.existing, fixes: done.fixes };
    });
  });

export const saveCustomer = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { ...partyInput(o), agentUserId: typeof o.agentUserId === "string" ? str(o.agentUserId, 80) : null };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<CustomerCard>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      if (!data.name) throw new MesError("חסר שם לקוח");
      const sql = await getSql();
      const own = agentScope(member);
      const cur = (await sql<{ agent_user_id: string | null }>`select agent_user_id from customers where plant_id = ${member.plantId} and name = ${data.name}`)[0];
      // מנהל מכירות: לקוח חדש נרשם עליו; לקוח של סוכן אחר — לא נוגע
      if (own && cur && cur.agent_user_id && cur.agent_user_id !== own) throw new MesError("הלקוח הזה שייך לסוכן אחר");
      const agent = own || (data.agentUserId === null ? undefined : data.agentUserId);
      if (agent) await assertSalesAgent(sql, member.plantId, agent);
      const id = await upsertCustomer(sql, member.plantId, data, agent);
      return { id, ...data, customerNo: data.customerNo, agentUserId: agent ?? cur?.agent_user_id ?? "" };
    });
  });

/** סוכן = מנהל עם תפקיד מכירות (או בעלים) באותו מפעל */
/** סוכני המכירות (לבחירה בפתיחת לקוח ובניהול): מנהלי מכירות ועובדים שסומנו סוכן (api/sales-agents.ts) */
export const listAgents = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<{ userId: string; name: string }[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      const sql = await getSql();
      return (await salesAgents(sql, member.plantId)).map((a) => ({ userId: a.userId, name: a.name }));
    });
  });

/**
 * לקוחות למסך "לקוחות": עם הסוכן, עבודות פתוחות והצעות. מנהל מכירות — רק שלו. בעלים / אדמיניסטרטיבי משייכים סוכן.
 */
export const customerBoard = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<{ id: string; name: string; city: string; agentUserId: string; agentName: string; hashAgentName: string; openJobs: number; quotes: number }[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "sales", "admin");
      const sql = await getSql();
      const agent = agentScope(member);
      const rows = await sql<{ id: string; name: string; city: string; agent_user_id: string | null; agent_name: string | null; hash_agent_name: string; open_jobs: number; quotes: number }>`
        select c.id, c.name, c.city, c.agent_user_id, c.hash_agent_name,
               (select m.display_name from members m where m.user_id = c.agent_user_id and m.plant_id = c.plant_id) as agent_name,
               (select count(*)::int from work_orders w join orders o on o.id = w.order_id
                 where o.plant_id = c.plant_id and o.customer = c.name and w.status in ('draft', 'released', 'held')) as open_jobs,
               (select count(*)::int from quotes q where q.plant_id = c.plant_id and q.customer = c.name and q.status <> 'cancelled') as quotes
        from customers c
        where c.plant_id = ${member.plantId} and (${agent} = '' or c.agent_user_id = ${agent})
        order by c.name
      `;
      return rows.map((r) => ({
        id: r.id,
        name: r.name,
        city: r.city,
        agentUserId: r.agent_user_id ?? "",
        agentName: r.agent_name ?? "",
        // הסוכן בחשבשבת (בעלים 30.10) — גם כשאין לו משתמש ב־GOLD FLOW
        hashAgentName: r.hash_agent_name ?? "",
        openJobs: Number(r.open_jobs),
        quotes: Number(r.quotes),
      }));
    });
  });

/** שיוך סוכן ללקוח (בעלים / אדמיניסטרטיבי). ריק = בלי סוכן */
export const setCustomerAgent = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { customerId: str(o.customerId, 80), agentUserId: str(o.agentUserId, 80) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      const sql = await getSql();
      if (data.agentUserId) await assertSalesAgent(sql, member.plantId, data.agentUserId);
      const rows = await sql<{ id: string }>`
        update customers set agent_user_id = ${data.agentUserId || null} where id = ${data.customerId} and plant_id = ${member.plantId} returning id
      `;
      if (!rows[0]) throw new MesError("הלקוח לא נמצא");
      return true;
    });
  });

/** הקלט של פתיחת הזמנה אחרי ניקוי — גם "Open an order" של מפעל ניסיון (api/trial.ts) */
export function purchaseOrderInput(input: unknown) {
  const o = obj(input);
  const rawLines = Array.isArray(o.lines) ? o.lines.slice(0, 40) : [];
  const lines = rawLines.map((item) => {
    const row = obj(item);
    // המחיר נשמר במלואו, בלי עיגול (בעלים 1.11: "אין סוף למספרים אחרי הנקודה"); המסכים מציגים 3 ספרות (unitPriceShown)
    const price = str(row.unitPrice, 30).replace(",", ".");
    const unit = Number(price);
    return {
      itemCode: str(row.itemCode, 60),
      barcode: str(row.barcode, 40),
      description: str(row.description, 400),
      details: str(row.details, 2000),
      mergedFrom: str(row.mergedFrom, 4000),
      // ההזמנה של הלקוח של הלקוח בשורה הזו, כשהמסמך נותן אותה לכל שורה (לקוח א) — rules/po-refs.ts
      customerPo: str(row.customerPo, 80),
      // פריט חדש שסומן חומר עזר בפתיחת ההזמנה (בעלים 2.11). רק בקשה: כרטיס קיים קובע, ורק אדמיניסטרציה מסמנת
      aux: row.aux === true,
      // "1,000" נקרא 1000; שלילי, שבר או טקסט נשארים כמו שהם ונדחים ב־openPurchaseOrder, לא נשמטים בשקט (QA F14, rules/order-qty)
      qty: orderQtyValue(row.qty),
      qtyTyped: typeof row.qty === "string" ? row.qty.trim().slice(0, 20) : row.qty === undefined || row.qty === null ? "" : String(row.qty).slice(0, 20),
      // שורה מאוחדת: המחיר חושב (סך חלקי יחידות) ונשמר נקי, עד 6 ספרות (בעלים 18.11, D2). מחיר שהוקלד נשמר במלואו
      unitPrice: price && Number.isFinite(unit) && unit >= 0 ? (str(row.mergedFrom, 4000) ? cleanUnitPrice(unit) : String(unit)) : "",
      due: str(row.due, 10),
      // התאריך שהלקוח ביקש לשורה הזו במסמך (מהטופס: applyPulled). רק תאריך אמיתי; בלי — התאריך המבוקש של ההזמנה
      requested: /^\d{4}-\d{2}-\d{2}$/.test(str(row.requested, 10)) ? str(row.requested, 10) : "",
      // מפרט שנקרא מהמסמך לשורה הזו (rules/po-spec): רק השדות המותרים. ממלא שדות ריקים במפרט של הפקע שלה
      spec: cleanLineSpec(row.spec),
      // פריט שלא נמצא בחשבשבת (בעלים 25.11): "open" — אושר לפתיחת כרטיס · "missing" — לא אושר (rules/order-hash-checks.ts)
      hashCard: hashCardMark(row.hashCard),
      // "פרטים" לחשבשבת (עד 20) שהמשרד קבע כשהפרטים ארוכים מזה (the owner 16.12, rules/order-hash hashDetailsChoice). ריק — החיתוך בגבול מילה
      hashDetails: str(row.hashDetails, 80),
    };
  });
  return {
    customer: str(o.customer, 120),
    customerNo: str(o.customerNo, 40),
    taxId: str(o.taxId, 20),
    contact: str(o.contact, 80),
    phone: str(o.phone, 40),
    email: str(o.email, 80),
    address: str(o.address, 160),
    city: str(o.city, 40),
    orderSource: ORDER_SOURCES.includes(str(o.orderSource, 40) as (typeof ORDER_SOURCES)[number])
      ? str(o.orderSource, 40)
      : "הזמנת רכש",
    sourceRef: str(o.sourceRef, 4000),
    orderNo: str(o.orderNo, 80),
    due: str(o.dueDate, 10),
    firstJobNo: str(o.firstJobNo, 40),
    perSheet: Math.max(1, num(o.perSheet, 1)),
    unitsPerHour: num(o.unitsPerHour),
    jobType: str(o.jobType, 20) || "רגיל",
    spec: parseSpec(o.spec),
    lines,
    stationNotes: (Array.isArray(o.stationNotes) ? o.stationNotes : []).slice(0, 24).map((item) => {
      const row = obj(item);
      return { centerId: str(row.centerId, 40), text: str(row.text, 400) };
    }).filter((row) => isCenterId(row.centerId) && row.text),
    registerCustomer: o.registerCustomer !== false,
    /** הבעלים 24.11: "מראש בפתיחה אני רוצה לסמן סופרמרקט במקום מספר הזמנה" — ייצור למלאי (orders.kind='stock_build'), בלי מספר הזמנה של הלקוח */
    supermarket: o.supermarket === true,
    fileName: str(o.fileName, 180),
    fileMime: str(o.fileMime, 80),
    fileData: str(o.fileData, 8_000_001),
    /** נפתחה מהצעה במסך האישורים: ההצעה מסומנת "טופל" עם השמירה */
    mailProposalId: str(o.mailProposalId, 80),
    /** קובץ שנגרר למסך: מזהה הקריאה שנשמרה בשרת (order_read_snapshots) — ליומן המקור של כל שדה (order-audit.server.ts) */
    readId: str(o.readId, 80),
    /** "+ מקום אספקה חדש" בטופס (הבעלים 13.12): מקום האספקה שהוקלד נשמר גם בכרטיס הלקוח, לפעם הבאה */
    savePlace: o.savePlace === true,
  };
}

export type PurchaseOrderInput = ReturnType<typeof purchaseOrderInput>;

export const createPurchaseOrder = createServerFn({ method: "POST" })
  .validator(purchaseOrderInput)
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ jobNos: string[]; orderCode: string; notes: { centerId: string; text: string }[] }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      // אדמיניסטרציה; מנהל מכירות — רק ללקוח שלו (בעלים 1.11.2026: הזמנה חוזרת — "שתי האפשרויות")
      requireRole(member, "admin", "sales");
      // the main order screen opens WOs too: the same subscription guard as createOrder (release-1209 review of #465)
      await assertPlanAllows(member.plantId, "create_order");
      await assertCustomerInScope(await getSql(), member, data.customer);
      return openPurchaseOrder(member, data);
    });
  });

/**
 * פתיחת הזמנה: לקוח, מספור, שורה = פקע, קובץ ההזמנה ולמידה. הגוף של createPurchaseOrder —
 * מסך פתיחת ההזמנה, ההזמנות מהמייל, ו"Open an order" של מפעל ניסיון (במספור של מפעל הניסיון) עוברים כאן.
 */
// createServerOnlyFn: בדפדפן הגוף מוחלף — הייבוא של מודולי .server לא נכנס לקוד של המסך
export const openPurchaseOrder = createServerOnlyFn(async (member: Member, data: PurchaseOrderInput): Promise<{ jobNos: string[]; orderCode: string; notes: { centerId: string; text: string }[] }> => {
  if (!data.customer) throw new MesError("חסר שם לקוח");
  if (data.fileData.length > 8_000_000) throw new MesError("קובץ ההזמנה גדול מדי. עד כ־6MB");
  // סופרמרקט (0304): ייצור למלאי בלי מספר הזמנה — המספר האמיתי מגיע אחר כך במשיכה מהזמנת הלקוח. בלי הסימון — מספר ההזמנה חובה, כמו תמיד.
  // בלי מספר, כשהיא לא הזמנת רכש: ההוראה עצמה משמשת כמספר — עד 50 תווים בגבול מילה, כמו "הזמנת לקוח:" בחשבשבת (CTO 24.11)
  const stockBuild = data.supermarket === true;
  const orderNo = stockBuild ? "" : data.orderNo || (data.orderSource !== "הזמנת רכש" ? orderNoFromRef(data.sourceRef) : "");
  if (!stockBuild && !orderNo) throw new MesError("חסר מספר הזמנת הלקוח");
  if (!stockBuild && data.orderSource !== "הזמנת רכש" && !data.sourceRef) {
    throw new MesError(data.orderSource === "הוראה במייל" ? "חסרה ההוראה מהמייל" : "חסר מה שהלקוח אישר");
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(data.due)) throw new MesError("תאריך אספקה לא תקין");
  // שורה עם מק״ט או תיאור וכמות שלילית, שבר או לא מספר — נדחית בהודעה, לא נשמטת בשקט (QA F14: "-500", "0.4" ו־"1,000" נשמטו). שורה בלי כמות — כמו קודם
  data.lines.forEach((line, i) => {
    if ((line.itemCode || line.description) && orderQtyIssue(line.qty)) throw new MesError(orderQtyRefusal(i + 1, line.qtyTyped || String(line.qty)));
  });
  const lines = data.lines.filter((line) => line.qty > 0);
  if (lines.length === 0) throw new MesError("צריך לפחות שורה אחת עם כמות");
  for (const line of lines) {
    if (!line.itemCode && !line.description) throw new MesError("לכל שורה צריך מק״ט או תיאור");
    if (line.due && !/^\d{4}-\d{2}-\d{2}$/.test(line.due)) throw new MesError("תאריך אספקה בשורה לא תקין");
  }
  // מה שלא יעבור לחשבשבת (CTO 24.11, תוכנית C; rules/order-hash): מק״ט ארוך או בתווים שאין בקובץ, מספר הזמנת לקוח מעל 50 — אותה הודעה שהמסך
  // צובע (order-missing). בלי מק״ט, תיאור מעל 100 ומחיר: orderHashRefusal למטה (CTO 25.11). מפעל ניסיון — בלי חשבשבת
  if (!member.trial) {
    for (const line of lines) {
      const problem = firstHard(lineHashIssues({ itemCode: line.itemCode, description: line.description || line.itemCode, unitPrice: line.unitPrice, qty: line.qty }, { label: `שורה ${data.lines.indexOf(line) + 1}` }));
      if (problem) throw new MesError(problem);
      const chosen = hashDetailsChoice(line.details, line.hashDetails);
      if (chosen.issue) throw new MesError(`שורה ${data.lines.indexOf(line) + 1}: ${chosen.issue.text}`);
    }
    const badNo = orderNoIssue(orderNo);
    if (badNo) throw new MesError(badNo.text);
  }
  const sql = await getSql();
  let customerId = "";
  // אותו ח.פ. כבר קיים: משייכים אליו, גם אם השם במסמך שונה (מותג)
  const { customerByTaxId, existingOrderText } = await import("@/lib/mes/order-read.server");
  const sameTax = data.taxId ? await customerByTaxId(member.plantId, data.taxId) : null;
  if (sameTax) data.customer = sameTax.name;
  // אותו מספר בדיוק אצל אותו לקוח — נחסם. אצל לקוח אחר — עובר (בעלים 12.11: "רק אצל אותו לקוח"); ההתראה במסך מראה אותו
  const already = stockBuild ? "" : await existingOrderText(sql, member.plantId, orderNo, data.customer);
  if (already) throw new MesError(already);
  // מה שלא יעבור לחשבשבת לא נשמר (CTO 25.11, rules/order-hash-checks.ts — אותו כלל כמו החלון במסך): שורה בלי מק״ט (גם "—" של הקליטה),
  // תיאור מעל 100, מחיר שלא נכנס לשורה 24. הזמנה מחו״ל (בהזמנה או בכרטיס הלקוח, כמו בתעודה — hashLinesFor) נשלחת ב־0: המחיר שלה לא נבדק.
  // כל דרך שפותחת הזמנה עוברת כאן: המסך, טיוטה מהקליטה, הבוט. מפעל ניסיון — אין לו חשבשבת. לפני שנכתב משהו (כרטיס לקוח, מספרים)
  if (!member.trial) {
    const refusal = orderHashRefusal(
      data.lines.flatMap((line, i) => (line.qty > 0 ? [{ label: `שורה ${i + 1}`, line, merged: Boolean(line.mergedFrom) }] : [])),
      data.spec.foreign === "כן" || (await foreignCustomer(sql, member.plantId, data.customer)),
    );
    if (refusal) throw new MesError(refusal);
  }
  if (sameTax) {
    customerId = sameTax.id;
  } else if (data.registerCustomer) {
    customerId = await upsertCustomer(sql, member.plantId, {
      name: data.customer,
      customerNo: data.customerNo,
      taxId: data.taxId,
      contact: data.contact,
      phone: data.phone,
      email: data.email,
      address: data.address,
      city: data.city,
    }, undefined, true);
  } else {
    const known = await sql<{ id: string }>`
      select id from customers
      where plant_id = ${member.plantId} and name = ${data.customer}
      limit 1
    `;
    customerId = known[0]?.id ?? "";
  }
  // ברירת המחדל של הלקוח (איסוף עצמי): טופס, טיוטה מהמייל, קובץ, בוט — כולם עוברים כאן. איסוף שהמסמך אמר במפורש נשאר איסוף
  data.spec.deliveryMethod = inheritDeliveryMethod(data.spec.deliveryMethod, await customerDeliveryDefault(sql, member.plantId, data.customer)) === "pickup" ? "pickup" : "";
  // חומר עזר (בעלים 2.11, SH02): לפי כרטיס הפריט, בכל כתיב. פריט חדש: הסימון מפתיחת ההזמנה, ורק מאדמיניסטרציה. שורה כזו לא תופסת מספר פקע
  const canMarkAux = hasRole(member, "admin");
  const cards = await Promise.all(lines.map((line) => (line.itemCode ? itemCardFor(sql, member.plantId, line.itemCode) : null)));
  // SH03 (שורת מבלט בהזמנת לקוח, 23.11) בלי כרטיס: חומר עזר מכל מי שפותח הזמנה, לא רק מאדמיניסטרציה — המק״ט הקבוע נפתח עם הסימון (rules/die-line.ts)
  const isAux = lines.map((line, i) => (cards[i] ? cards[i]!.aux : (line.itemCode.trim().toUpperCase() === DIE_ORDER_ITEM || (Boolean(line.aux) && canMarkAux)) && Boolean(line.itemCode)));
  if (stockBuild && isAux.some(Boolean)) throw new MesError("חומר עזר לא נפתח כייצור למלאי (סופרמרקט): פותחים אותו בהזמנה רגילה");
  if (stockBuild && lines.some((line) => !line.itemCode.trim())) throw new MesError("בסופרמרקט לכל שורה צריך מק״ט: המלאי נשמר לפי לקוח ומק״ט");
  const jobCount = isAux.filter((aux) => !aux).length;
  const waste = Number(data.spec.wastePct) || 0;
  const summary = specSummary(data.spec);
  const written = parseStationNotes(data.stationNotes);
  // בהזמנה מחו״ל לא מעבירים את הטקסט דרך AI (הוא מנסח בעברית): שום שדה לא מתורגם
  const sorted = data.spec.foreign === "כן" ? [] : await sortOrderNotes([data.sourceRef, data.spec.internalNote].filter(Boolean).join("\n"));
  const sharedNotes = parseStationNotes([...written, ...sorted]);
  const savedNotes = [...sharedNotes];
  // הבדיקה "כבר קלוטה" והכתיבה — יחד, בטרנזקציה אחת (QA N1, 13.12: לחיצה כפולה על "שמירה" פתחה את 26/00265 ו־26/00266 עם אותו לקוח ואותו מספר).
  // נעילה לאותו מפעל + לקוח + מספר הזמנה: שמירה שנייה מחכה לראשונה, ואז רואה אותה ונדחית בהודעה הרגילה. המספרים (הזמנה, פקעות) נלקחים בתוך
  // אותה טרנזקציה, כך שבשמירה שנדחתה (או בשורה שנכשלה באמצע) הם חוזרים ולא נשאר חור במספור; וגם חצי הזמנה לא נשאר
  // the plant's job numbers, only when the user picked the first number (read before the lock; a number taken meanwhile fails the insert)
  const taken = jobCount && data.firstJobNo ? new Set((await sql<{ job_no: string }>`select job_no from orders where plant_id = ${member.plantId}`).map((row) => row.job_no)) : null;
  const { issued, jobNos } = await withTransaction(async (tx) => {
    if (!stockBuild) {
      await tx`select pg_advisory_xact_lock(hashtext(${`order-po|${member.plantId}|${data.customer.trim()}|${orderNo}`}))`;
      const again = await existingOrderText(tx, member.plantId, orderNo, data.customer);
      if (again) throw new MesError(again);
    }
    const issued = await takeOrderNo(tx, member.plantId);
    const jobNos = !jobCount
      ? []
      : data.firstJobNo
        ? // every job number of the plant is read only when the user picked the first number (audit PR-5): it was read on every order
          allocateJobNos(taken ?? new Set(), data.firstJobNo, jobCount)
        : (await takeJobNos(tx, member.plantId, jobCount)).map(String);
    if (data.firstJobNo && jobCount) await bumpJobCounter(tx, member.plantId, jobNos);
    let nextJob = 0;
    let nextAux = 0;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line) continue;
      // מפעל ניסיון בחו״ל: לא לוח ישראל — התאריך כמו שנשלח (api/trial.ts: 20 ימי עבודה באזור הזמן שלו)
      // תאריך השורה, אחרת של ההזמנה — כמו שנכתבו (מהמסמך או מהמסך), בלי דחייה ל־20 ימי עבודה (בעלים 18.11: intakeDue)
      const due = member.trial ? line.due || data.due : intakeDue(line.due, data.due);
      const gross = grossFromWaste(line.qty, waste);
      const description = line.description || line.itemCode;
      const aux = isAux[i]!;
      const ownNotes = !aux && line.details ? draftStationNotes(line.details) : [];
      // הוראה בלי תחנה חד־משמעית: נשמרת על העבודה ומסומנת לאישור, לא נזרקת
      const loose = !aux && line.details ? unassignedInstructions(line.details) : [];
      const stationNotes = aux ? [] : ownNotes.length ? ownNotes : sharedNotes;
      for (const note of stationNotes) {
        if (!savedNotes.some((item) => item.centerId === note.centerId && item.text === note.text)) savedNotes.push(note);
      }
      const stationJson = JSON.stringify(stationNotes);
      // מה שנקרא מהמסמך לשורה ממלא רק שדות שנשארו ריקים בטופס: מה שהוקלד בראש ההזמנה גובר (תוכנית הקליטה P1-6)
      const fromDoc = Object.keys(line.spec).length > 0;
      const lineSummary = fromDoc ? specSummary(fillSpec(data.spec, line.spec)) : summary;
      const spec = {
        ...fillSpec(data.spec, line.spec),
        internalNote: [data.spec.internalNote, loose.length ? `לאישור — הוראות בלי תחנה: ${loose.join(" · ")}` : ""].filter(Boolean).join("\n"),
        barcode: line.barcode,
        unitPrice: line.unitPrice,
        mergedFrom: line.mergedFrom,
        // תאריך האספקה המבוקש של השורה עצמה כשיש לה תאריך משלה במסמך (MES 26-616165: 1.1.27 / 1.7.27 / 1.3.27 — לא התאריך של השורה הראשונה לכולן)
        requestedDate: line.requested || data.spec.requestedDate,
        customerPo: lineCustomerPo(line.customerPo, data.spec.customerPo),
        poRef: orderNo,
        orderSource: data.orderSource,
        sourceRef: data.sourceRef,
        customerNo: data.customerNo,
        taxId: data.taxId,
        contact: data.contact,
        phone: data.phone,
        email: data.email,
        // כתובת האספקה מהטופס (מקום אחר מהלקוח); בלי — כתובת הלקוח. קודם נדרסה תמיד בכתובת הלקוח (19.10.2026)
        shipAddress: data.spec.shipAddress || data.address,
        // איסוף עצמי (rules/delivery-method): נשמר גם בעמודה orders.delivery_method; ריק במפרט = משלוח
        deliveryMethod: deliveryMethodOf(data.spec.deliveryMethod) === "pickup" ? "pickup" : "",
        city: data.city,
        // ההחלטה על פריט שחסר בחשבשבת נשמרת על השורה. שורה בלי מק״ט ("—") היא "חסר מק״ט", לעולם לא כרטיס לפתיחה
        hashCard: noItemCode(hashItemCode(line.itemCode)) ? "" : line.hashCard,
        // "פרטים" לחשבשבת שנקבעו עכשיו (the owner 16.12): כך שום דבר לא נחתך בשליחה. מפעל ניסיון — בלי חשבשבת
        ...(member.trial ? hashDetailsSpec("", "") : hashDetailsSpec(line.details, hashDetailsChoice(line.details, line.hashDetails).text)),
      };
      if (line.itemCode) {
        // SH03 הוא פריט משותף לכל הלקוחות: לא מקשרים אותו ללקוח שפתח אותו ראשון
        await upsertItem(tx, member.plantId, line.itemCode.trim().toUpperCase() === DIE_ORDER_ITEM ? "" : customerId, line, aux);
      }
      const id = crypto.randomUUID();
      const jobNo = aux ? auxJobNo(issued.code, ++nextAux) : (jobNos[nextJob++] ?? "");
      // שורת חומר עזר: בלי מפרט ייצור (מבלט, נייר, צבעים), בלי יח׳ במבלט ובלי פחת, ובכתיב של הכרטיס — כך נפתח פריט אחד בחשבשבת
      if (aux) for (const key of PRODUCT_SPEC) spec[key] = "";
      try {
        await tx`
          insert into orders (
            id, plant_id, job_no, order_no, internal_no, order_code, customer, item_code, description, details, lot,
            qty_ordered, per_sheet, qty_for_wo, gross_qty, due_date, job_type,
            units_per_hour, created_by, spec, station_notes, aux, delivery_method,
            kind, supply_mode, supply_mode_source, supply_mode_by_name, supply_mode_at
          ) values (
            ${id}, ${member.plantId}, ${jobNo}, ${orderNo}, ${issued.seq}, ${issued.code}, ${data.customer},
            ${(aux && cards[i]?.itemCode) || line.itemCode || "—"}, ${description}, ${aux ? "" : lineSummary}, ${line.details.trim()}, ${line.qty},
            ${aux ? 1 : data.perSheet}, ${line.qty}, ${aux ? line.qty : gross}, ${due}, ${aux ? "רגיל" : data.jobType},
            ${aux ? 0 : data.unitsPerHour}, ${member.userId}, ${JSON.stringify(spec)}, ${stationJson}, ${aux}, ${deliveryMethodOf(data.spec.deliveryMethod)},
            ${stockBuild ? "stock_build" : "order"}, ${stockBuild ? "stock" : "mto"}, ${stockBuild ? "program" : ""}, ${stockBuild ? member.displayName : ""}, ${stockBuild ? new Date().toISOString() : null}
          )
        `;
      } catch {
        throw new MesError("מספר הפקע כבר קיים במפעל");
      }
    }
    return { issued, jobNos };
  });
  // סופרמרקט: כל לקוח+מק״ט שנפתח למלאי נקשר לתכנית מלאי (stock_programs) — יוצרים / מפעילים אותה
  if (stockBuild) {
    for (const code of new Set(lines.map((line) => line.itemCode.trim()).filter(Boolean))) {
      await sql`
        insert into stock_programs (id, plant_id, customer, customer_id, item_code, active, created_by_name)
        values (${crypto.randomUUID()}, ${member.plantId}, ${data.customer}, ${customerId || null}, ${code}, true, ${member.displayName})
        on conflict (plant_id, customer, item_code) do update set active = true, updated_at = now()
      `;
    }
  }
  if (data.fileData && data.fileName) {
    await sql`
      insert into order_files (id, plant_id, order_no, file_name, mime, data)
      values (
        ${crypto.randomUUID()}, ${member.plantId}, ${orderNo || issued.code},
        ${data.fileName}, ${data.fileMime || "application/octet-stream"}, ${data.fileData}
      )
    `;
  }
  // שורת ייצור שנפתחה בלי מחיר: משימה לאדמיניסטרציה להשלים לפני המשלוח (CTO 24.11; בלי מחיר היא נשלחת לחשבשבת ב־0).
  // מפעל ניסיון — בלי: אין לו חשבשבת ואין מי שיטפל במשימה
  if (!member.trial) await syncPriceTaskSafe(sql, member.plantId, issued.code);
  // מקום אספקה חדש שהוקלד בטופס נכנס לכרטיס הלקוח (הבעלים 13.12). כתובת שכבר בכרטיס לא נפתחת שוב; כרטיס מלא — ההזמנה נפתחת בכל מקרה
  const newPlace = data.savePlace ? shipPlaceToSave(data.spec) : null;
  if (newPlace) await addShipPlace(sql, member.plantId, data.customer, newPlace).catch(() => "");
  // לקוח בלי מפתח בחשבשבת: נכנס לתור פתיחת החשבון (הבעלים 13.12, hash-account.server.ts). לא זורק, לא כותב לחשבשבת
  if (!stockBuild && !member.trial) await (await import("@/lib/mes/hash-account.server")).queueAccount(sql, member.plantId, { customerId, name: data.customer, taxId: data.taxId, orderNo });
  const { learnMissedOrder } = await import("@/lib/mes/mail/order-gate.server");
  // סופרמרקט: אין מספר הזמנה — אין מה ללמוד ממנו (שער המייל, קריאת ההזמנה)
  if (!stockBuild) await learnMissedOrder(member.plantId, { orderNo, customer: data.customer }).catch(() => 0);
  // למידה: מה שנשמר הוא האמת לקריאות המודלים של ההזמנה הזו
  const { learnFromSaved } = await import("@/lib/mes/ai/compare.server");
  if (!stockBuild) await learnFromSaved(member.plantId, { orderNo, customer: data.customer, taxId: data.taxId, lines });
  // הזמנה שנמחקה ונפתחה שוב עם לקוח אחר: הפתיחה האוטומטית טעתה, והתיקון נלמד (mail/customer-correction.server.ts). לפני עדכון ההצעה, שתוצאתה עוד מכילה את הפתיחה הקודמת. לא זורק
  if (!stockBuild) await (await import("@/lib/mes/mail/customer-correction.server")).learnCustomerCorrection(member, { orderNo, customer: data.customer, taxId: data.taxId, orderCode: issued.code, mailProposalId: data.mailProposalId });
  // נפתחה מהצעה במסך האישורים: עכשיו היא טופלה (עד השמירה היא נשארה ממתינה — ביטול לא סגר אותה).
  // וגם מטיוטה שהמיון האוטומטי פתח (mail/triage-act.server.ts): התוצאה "טיוטה נפתחה" מתעדכנת להזמנה שנפתחה
  if (data.mailProposalId)
    await sql`
      update mail_proposals set status = 'approved', decided_by_name = ${member.displayName}, decided_at = now(),
             result = ${`נפתחה הזמנה ${issued.code}${jobNos.length ? ` · פקעות ${jobNos.join(", ")}` : ""}`}
      where id = ${data.mailProposalId} and plant_id = ${member.plantId} and kind = 'new_order'
        and (status = 'pending' or (status = 'approved' and decided_by_name = ${TRIAGE_BY} and result like 'טיוטה נפתחה אוטומטית%'))
    `;
  // יומן המקור של כל שדה (P3): מה שהקורא נתן מול מה שנשמר. לא זורק ולא עוצר את הפתיחה; הזמנה בלי מסמך לא נרשמת
  if (data.mailProposalId || data.readId) {
    const { auditSavedOrder } = await import("@/lib/mes/order-audit.server");
    await auditSavedOrder(member, { mailProposalId: data.mailProposalId, readId: data.readId }, { customer: data.customer, taxId: data.taxId, orderNo, due: data.due, spec: data.spec, lines }, { orderCode: issued.code, orderNo });
    // The customer's item memory (INTAKE-C): what was saved teaches it, and its own values are audited apart. Never throws
    await (await import("@/lib/mes/mail/item-memory.server")).rememberFromSave(member, { mailProposalId: data.mailProposalId, readId: data.readId }, { customer: data.customer, lines, spec: data.spec }, { orderCode: issued.code, orderNo });
  } else if (!stockBuild) await (await import("@/lib/mes/mail/typed-order.server")).auditTypedOrder(member, { customer: data.customer, taxId: data.taxId, orderNo, due: data.due, spec: data.spec, lines }, { orderCode: issued.code, orderNo, jobNos }); // typed by hand: matched to its waiting mail when sure, then audited like any other (INTAKE-C). Never throws
  // התור מול ההזמנות שנפתחו (T1), בכל מסלול שמירה ולא רק כשנפתחה מהצעה: פריטים אחרים בתור של אותה הזמנה מתעדכנים / נסגרים
  const { reconcileAfterSave } = await import("@/lib/mes/mail/reconcile.server");
  await reconcileAfterSave(member.plantId);
  return { jobNos, orderCode: issued.code, notes: savedNotes };
});

type Party = {
  name: string;
  customerNo: string;
  taxId: string;
  contact: string;
  phone: string;
  email: string;
  address: string;
  city: string;
};

function partyInput(o: Record<string, unknown>): Party {
  return {
    name: str(o.customer, 120) || str(o.name, 120),
    customerNo: str(o.customerNo, 40),
    taxId: str(o.taxId, 20),
    contact: str(o.contact, 80),
    phone: str(o.phone, 40),
    email: str(o.email, 80),
    address: str(o.address, 160),
    city: str(o.city, 40),
  };
}

/**
 * fromOrder: הזמנה רק משלימה — שדה ריק במסמך לא מוחק את מה שבכרטיס (ח.פ., טלפון, כתובת…).
 * מס׳ הלקוח בחשבשבת לא נכתב מכאן (בעלים 1.11: "לא ניתן יהיה לשנות את מספרו - זה שדה שנמשך אוטומטית"): לקוח חדש — ריק,
 * לקוח קיים — נשאר. המספר שבהזמנה ("מספר אצלנו") נשאר בהזמנה בלבד.
 */
async function upsertCustomer(sql: Awaited<ReturnType<typeof getSql>>, plantId: string, party: Party, agent?: string, fromOrder = false) {
  const id = crypto.randomUUID();
  const rows = await sql<{ id: string }>`
    insert into customers (
      id, plant_id, name, customer_no, tax_id, contact, phone, email, address, city, agent_user_id
    ) values (
      ${id}, ${plantId}, ${party.name}, '', ${party.taxId},
      ${party.contact}, ${party.phone}, ${party.email}, ${party.address}, ${party.city}, ${agent || null}
    )
    on conflict (plant_id, name) do update set
      tax_id = case when ${fromOrder} and excluded.tax_id = '' then customers.tax_id else excluded.tax_id end,
      contact = case when ${fromOrder} and excluded.contact = '' then customers.contact else excluded.contact end,
      phone = case when ${fromOrder} and excluded.phone = '' then customers.phone else excluded.phone end,
      email = case when ${fromOrder} and excluded.email = '' then customers.email else excluded.email end,
      address = case when ${fromOrder} and excluded.address = '' then customers.address else excluded.address end,
      city = case when ${fromOrder} and excluded.city = '' then customers.city else excluded.city end,
      agent_user_id = case when ${agent === undefined} then customers.agent_user_id else excluded.agent_user_id end
    returning id
  `;
  const saved = rows[0];
  if (!saved) throw new MesError("לא הצלחתי לשמור את הלקוח");
  return saved.id;
}

async function upsertItem(
  sql: Awaited<ReturnType<typeof getSql>>,
  plantId: string,
  customerId: string,
  line: { itemCode: string; barcode: string; description: string },
  aux = false,
) {
  // ניהול פריטים (בעלים 25.10.2026): הזמנה לא דורסת פריט קיים — לא את הלקוח שלו ולא את התיאור; רק משלימה מה שחסר.
  // אותו מק״ט בכתיב אחר (pac16002-d2 מול PAC16002-D2) — לא נפתח פריט שני
  const twin = (await sql<{ id: string }>`
    select id from items where plant_id = ${plantId} and (code_key = regexp_replace(lower(${line.itemCode}), '[^a-z0-9א-ת]', '', 'g') or code_key = ${"im" + sameItemKey(line.itemCode)} or code_key = ${"pcx" + sameItemKey(line.itemCode)}) and item_code <> ${line.itemCode} limit 1
  `)[0];
  if (twin) return;
  const id = crypto.randomUUID();
  await sql`
    insert into items (id, plant_id, customer_id, item_code, barcode, description, origin, aux)
    values (
      ${id}, ${plantId}, ${customerId || null}, ${line.itemCode}, ${line.barcode}, ${line.description}, 'order', ${aux}
    )
    on conflict (plant_id, item_code) do update set
      customer_id = coalesce(items.customer_id, excluded.customer_id),
      barcode = case when items.barcode = '' then excluded.barcode else items.barcode end,
      description = case when items.description = '' then excluded.description else items.description end,
      status = case when items.status = 'prospect' then 'active' else items.status end
  `;
}

export type OrderConfirmation = {
  orderCode: string;
  customer: string;
  taxId: string;
  contact: string;
  phone: string;
  email: string;
  /** הכתובת של הלקוח (מהכרטיס; בלי כרטיס — מההזמנה) */
  address: string;
  city: string;
  /** מקום האספקה (בעלים 1.11: "בהזמנה תרשום גם את מקום האספקה בטופס") */
  shipTo: { name: string; address: string; city: string; contact: string; phone: string };
  /** איסוף עצמי (rules/delivery-method): המסמך מציג "איסוף עצמי במפעל" במקום מקום אספקה */
  deliveryMethod: DeliveryMethod;
  /** הזמנת הלקוח (מספר הרכש שלו) */
  customerPo: string;
  /** מטבע הסכומים במסמך */
  currency: string;
  /** מע״מ על המסמך: 0 בהזמנה מחו״ל (בעלים 8.11, 26/00041) */
  vatRate: number;
  openedAt: string;
  /** עדכון אחרון של ההזמנה (0 = כפי שנפתחה) ומתי — "עדכון 2 · 15.10.2026" על המסמך */
  revision: number;
  revisedAt: string;
  lines: { jobNo: string; aux: boolean; itemCode: string; description: string; details: string; qty: number; unitPrice: string; discountPct: string; due: string; dueWaiting: boolean; cancelled: boolean; cancelReason: string }[];
  /** שפת המסמכים של ההזמנה — אישור ההזמנה והמייל לאישור בשפה הזו */
  lang: "he" | "en";
};

/** אישור פתיחת הזמנה להדפסה: כל השורות (פקעות) של ההזמנה הפנימית, עם פרטי הלקוח וההזמנה שלו */
export const getOrderConfirmation = createServerFn({ method: "GET" })
  .validator((input: unknown) => str(input, 40))
  .middleware([authMiddleware])
  .handler(async ({ data: code, context }): Promise<Result<OrderConfirmation>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      const sql = await getSql();
      const rows = await sql<{ job_no: string; order_no: string; customer: string; item_code: string; description: string; details: string; lot: string | null; aux: boolean; qty_ordered: number; due_date: string; due_waiting: boolean; spec: string; created_at: string; cancelled_at: string | null; cancel_reason: string }>`
        select job_no, order_no, customer, item_code, description, details, lot, aux, qty_ordered, due_date::text as due_date, due_waiting, spec, created_at::text as created_at,
               cancelled_at::text as cancelled_at, cancel_reason
        from orders where plant_id = ${member.plantId} and order_code = ${code}
          -- side B ("<job>D … - B צד") is the back of the same product, not a line the customer pays for (QA N2, 26/00265: it doubled
          -- its line in the total, 3,000 ₪ instead of 2,000 ₪). Same filter as listOpenOrders
          and item_code not like ${"%" + SIDE_MARK}
        order by aux, job_no
      `;
      if (!rows.length) throw new MesError(`הזמנה ${code} לא נמצאה`);
      const rev = await sql<{ revision: number; created_at: string }>`
        select revision, created_at::text as created_at from order_changes where plant_id = ${member.plantId} and order_code = ${code} order by revision desc limit 1
      `;
      const first = parseSpec(rows[0]!.spec);
      // מע״מ ומטבע של המפעל (מיגרציה 0354); אות הזהב: 0.18 / ILS
      const locale = member.locale ?? localeOf(null);
      const card = (await sql<{ address: string | null; city: string | null; sites: NonNullable<CustomerCard["sites"]> | string | null }>`
        select c.address, c.city,
               (select json_agg(json_build_object('label', l.label, 'address', l.address, 'contact', l.contact_name, 'phone', l.contact_phone, 'hours', l.hours, 'needsCoord', l.needs_coord) order by l.seq) from customer_ship_locations l where l.customer_id = c.id) as sites
        from customers c where c.plant_id = ${member.plantId} and c.name = ${rows[0]!.customer} limit 1
      `)[0];
      const address = card?.address || (first.shipToName ? "" : first.shipAddress);
      // מקום האספקה: מה שנכתב בפתיחה (מהקובץ), אחרת מכרטיס הלקוח (בעלים 1.11: "יכול להילקח גם מכרטיס הלקוח")
      const fromOrder = first.shipToName || first.shipToCity || first.shipToContact || (first.shipAddress && first.shipAddress !== address);
      const site = fromOrder ? null : siteForOrder(placesOf(card?.sites ?? null), {});
      return {
        orderCode: code,
        customer: rows[0]!.customer,
        taxId: first.taxId,
        contact: first.contact,
        phone: first.phone,
        email: first.email,
        address,
        city: card?.city || first.city,
        // בשדה הכתובת של ההזמנה נשמרת כתובת האספקה, אם יש. שורה שזהה לכתובת הלקוח לא חוזרת פעמיים
        shipTo: site
          ? { name: site.label, address: site.address, city: "", contact: site.contact, phone: site.phone }
          : {
              name: first.shipToName,
              address: first.shipAddress && first.shipAddress !== address ? first.shipAddress : "",
              city: first.shipToCity,
              contact: first.shipToContact,
              phone: first.shipToPhone,
            },
        deliveryMethod: deliveryMethodOf(first.deliveryMethod),
        customerPo: rows[0]!.order_no || first.poRef || first.customerPo,
        currency: orderCurrency(first, locale.currency),
        vatRate: vatRateFor(locale, first.foreign === "כן"),
        openedAt: rows[0]!.created_at,
        revision: Number(rev[0]?.revision ?? 0),
        revisedAt: rev[0]?.created_at ?? "",
        lang: orderLang(first),
        lines: rows.map((r) => {
          const spec = parseSpec(r.spec);
          return {
            jobNo: r.job_no,
            aux: Boolean(r.aux),
            itemCode: r.item_code,
            description: r.description,
            // "פרטים" של השורה בלבד (orders.lot). details הוא תקציר המפרט של כל ההזמנה, לא פרט של השורה (בעלים 22.11)
            details: noteLineDetails(r.lot),
            qty: Number(r.qty_ordered),
            unitPrice: spec.unitPrice,
            discountPct: spec.discountPct,
            due: String(r.due_date ?? "").slice(0, 10),
            dueWaiting: Boolean(r.due_waiting),
            cancelled: Boolean(r.cancelled_at),
            cancelReason: r.cancel_reason ?? "",
          };
        }),
      };
    });
  });

/** נוסח המייל של הזמנה לאישור הלקוח (משתמש, 20.10.2026: "מצורפת הזמנה לאישורך" + שם הלקוח — נא להחזיר חתום) */
export function approvalMail(orderCode: string, customer: string, signer: string, lang: "he" | "en" = "he"): { subject: string; text: string } {
  if (lang === "en")
    return {
      subject: `Order ${orderCode} for your approval · ${customer}`,
      text: [`Please find attached our order for your approval – ${customer}.`, "Please return it signed.", "", "Best regards,", signer, "Gold Letter Packaging Ind Ltd"].join("\n"),
    };
  return {
    subject: `הזמנה ${orderCode} לאישורך · ${customer}`,
    text: [`מצורפת הזמנה לאישורך – ${customer}.`, "נא להחזיר חתום.", "", "בברכה,", signer, "אות הזהב תעשיית אריזות ודפוס בע״מ"].join("\n"),
  };
}

const MAIL_RE = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;

/** שליחת ההזמנה לאישור הלקוח מתיבת המפעל: אישור ההזמנה מצורף כ־PDF (מצויר במסך ההדפסה), והלקוח מחזיר חתום */
export const sendOrderForApproval = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const to = Array.isArray(o.to) ? o.to.slice(0, 10).map((v) => str(v, 200).trim().toLowerCase()).filter(Boolean) : [];
    return { code: str(o.code, 40), to: [...new Set(to)], pdf: typeof o.pdf === "string" ? o.pdf.slice(0, 8_000_000) : "" };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ sentTo: string }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      if (!data.to.length) throw new MesError("חסרה כתובת מייל של הלקוח");
      const bad = data.to.find((a) => !MAIL_RE.test(a));
      if (bad) throw new MesError(`כתובת לא תקינה: ${bad}`);
      if (!data.pdf) throw new MesError("חסר מסמך ההזמנה (PDF)");
      const sql = await getSql();
      const row = (await sql<{ customer: string; spec: string | null }>`select customer, spec from orders where plant_id = ${member.plantId} and order_code = ${data.code} order by job_no limit 1`)[0];
      if (!row) throw new MesError(`הזמנה ${data.code} לא נמצאה`);
      const signer = member.displayName || "אות הזהב";
      const lang = orderLang(parseSpec(row.spec));
      const mail = approvalMail(data.code, row.customer, signer, lang);
      const { sendPlantMail } = await import("@/lib/mes/mail/send.server");
      try {
        await sendPlantMail(member.plantId, {
          to: data.to,
          ...mail,
          fromName: lang === "en" ? `${signer} · Gold Letter` : `${signer} · אות הזהב`,
          attachments: [{ filename: `${lang === "en" ? "Order" : "הזמנה"} ${data.code.replace(/\//g, "-")}.pdf`, content: Buffer.from(data.pdf, "base64"), contentType: "application/pdf" }],
        });
      } catch (error) {
        throw new MesError(`השליחה נכשלה: ${error instanceof Error ? error.message : "שגיאה לא ידועה"}`);
      }
      return { sentTo: data.to.join(", ") };
    });
  });
