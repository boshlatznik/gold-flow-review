/**
 * מסך פתיחת הזמנה: מספר הזמנת לקוח שכבר נקלט (בעלים 11.11.2026). נקרא כשעוזבים את השדה "מס׳ הזמנת לקוח".
 *
 * • checkOrderNo: ההזמנות שנפתחו עם אותו מספר (מפתח ההשוואה ב־rules/order-no-match: רווחים, אותיות, קידומת PO-, אפסים),
 *   כולל שבוטלו ובארכיון — הזמנה לכל מספר פנימי, עם הפקעות; והטיוטות עם אותו מספר, בלי הטיוטה שפתוחה עכשיו.
 *   מנהל מכירות בלבד: הזמנה של לקוח שאינו שלו — רק שקיימת, בלי לקוח, פקעות וקישור; טיוטות — רק שלו (כמו listOrderDrafts).
 *
 * לא עושה: לא חוסם ולא משנה כלום. החסימה של אותו מספר בדיוק נשארת בשמירה (orders.ts openPurchaseOrder).
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { groupOrderNoMatches, orderNoKey, type OrderNoCheck, type OrderNoDraft } from "@/lib/mes/rules/order-no-match";
import { obj, requireMember, requireRole, settle, str, type Result } from "./core";
import { agentScope } from "./scope";


export const checkOrderNo = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { orderNo: str(o.orderNo, 80), draftId: str(o.draftId, 80) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<OrderNoCheck>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin", "sales");
      const key = orderNoKey(data.orderNo);
      if (!key) return { orderNo: data.orderNo, orders: [], drafts: [] };
      const sql = await getSql();
      // order_no בלי שום תו מלבד אותיות וספרות, באותיות גדולות (לפני הורדת הקידומת) — המפתח מוכל בו. המפתח רק אותיות וספרות: בטוח בתוך like
      const like = `%${key}%`;
      const rows = await sql<{ order_code: string | null; order_no: string; customer: string; opened_at: string; job_no: string; aux: boolean; cancelled: boolean; archived: boolean }>`
        select order_code, order_no, customer, created_at::text as opened_at, job_no, aux,
               cancelled_at is not null as cancelled, archived_at is not null as archived
        from orders
        where plant_id = ${member.plantId} and upper(regexp_replace(order_no, '[^0-9A-Za-zא-ת]', '', 'g')) like ${like}
        order by created_at desc
        limit 2000
      `;
      let orders = groupOrderNoMatches(
        data.orderNo,
        rows.map((r) => ({ orderCode: r.order_code ?? "", orderNo: r.order_no, customer: r.customer, openedAt: r.opened_at, jobNo: r.job_no, aux: r.aux, cancelled: r.cancelled, archived: r.archived })),
      ).slice(0, 12);
      const mine = agentScope(member);
      if (mine) {
        const own = new Set((await sql<{ name: string }>`select name from customers where plant_id = ${member.plantId} and agent_user_id = ${mine}`).map((r) => r.name));
        orders = orders.map((o) => (own.has(o.customer) ? o : { orderCode: "", orderNo: o.orderNo, customer: "", openedAt: "", jobNos: [], cancelled: o.cancelled, archived: o.archived, hidden: true }));
      }
      const draftRows = await sql<{ id: string; title: string; customer: string; order_no: string; updated_at: string; updated_by_name: string }>`
        select id, title, customer, order_no, updated_at::text as updated_at, updated_by_name
        from order_drafts
        where plant_id = ${member.plantId} and id <> ${data.draftId} and (${mine} = '' or created_by = ${mine})
          and upper(regexp_replace(order_no, '[^0-9A-Za-zא-ת]', '', 'g')) like ${like}
        order by updated_at desc
        limit 50
      `;
      const drafts: OrderNoDraft[] = draftRows
        .filter((r) => orderNoKey(r.order_no) === key)
        .slice(0, 5)
        .map((r) => ({ id: r.id, title: r.title, customer: r.customer, orderNo: r.order_no, updatedAt: r.updated_at, by: r.updated_by_name ?? "" }));
      return { orderNo: data.orderNo, orders, drafts };
    });
  });
