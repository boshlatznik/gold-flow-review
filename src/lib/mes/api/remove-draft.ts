/**
 * מחיקת פקע ממסך השחרור — שתי בחירות:
 * • reopen (ברירת המחדל): החזרה למסך הפתיחה. הטיוטה יורדת, ההזמנות חוזרות לפתיחה כמו שנכנסו (בלי תהליך, בלי יח׳ במבלט ופחת).
 *   קומבינציה מתפרקת: כל חלק חוזר כשורה נפרדת; האיחוד עצמו (COMB/…) נשאר בהיסטוריה כמבוטל, עם תנועה.
 * • delete: מחיקה מלאה — גם ההזמנות עצמן (בקומבינציה — כל ההזמנות שבה). אי אפשר לפתוח אותן שוב.
 * שתיהן רק לפקע שעוד לא דווחה ולא שוחררה, ובלי תעודת משלוח.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { withTransaction, type Sql } from "@/lib/db";
import { auxFollowCard } from "./aux-items";
import { cancelCombo } from "./combo";
import { dropSideB } from "./side-b";
import { MesError, obj, requireRole, requireMember, settle, str, type Member, type Result } from "./core";
import { readWo } from "./workorder";

export type RemoveMode = "reopen" | "delete";
/** rows: מה שחזר למסך הפתיחה (במחיקה מלאה: מה שנמחק). toAux: מה שעבר לחומר עזר לפי כרטיס הפריט */
export type RemoveResult = { mode: RemoveMode; rows: string[]; toAux: string[]; code: string };

/** הטקסט במסכי ההשוואה מול הישנה */
export function reopenedText(done: RemoveResult): string {
  return [done.rows.length ? `${done.rows.join(", ")} חזרו למסך הפתיחה כמו בישנה` : "הטיוטה ירדה", done.toAux.length ? `${done.toAux.join(", ")} עברו לחומר עזר` : ""].filter(Boolean).join(" · ");
}

/** הזמנות שנשארו בלי פקע פעילה חוזרות כמו שנכנסו: היחידות שהוזמנו, בלי יח׳ במבלט ובלי פחת */
async function resetOrders(sql: Sql, plantId: string, orderIds: string[]) {
  await sql`
    update orders set qty_for_wo = qty_ordered, gross_qty = qty_ordered, per_sheet = 1
    where plant_id = ${plantId} and id in (select jsonb_array_elements_text(${JSON.stringify(orderIds)}::jsonb))
      and not exists (select 1 from work_orders x where x.order_id = orders.id and x.status <> 'cancelled')
  `;
}

export const removeDraft = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { woId: str(o.woId, 80), mode: (o.mode === "delete" ? "delete" : "reopen") as RemoveMode };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<RemoveResult>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "production", "admin", "prepress");
      return removeDraftCore(member, data);
    });
  });

/** הליבה של removeDraft (גם "להחזיר כמו בישנה" במסך המערכת הישנה) */
export async function removeDraftCore(member: Member, data: { woId: string; mode: RemoveMode }): Promise<RemoveResult> {
      const wo = await readWo(member.plantId, data.woId);
      if (wo.status !== "draft") throw new MesError("הפקע כבר שוחררה לרצפה — מוחקים רק טיוטה ממסך השחרור");
      if (wo.locked || wo.activeRun) throw new MesError("אי אפשר למחוק פקע שכבר דווחה");
      return withTransaction(async (sql) => {
        const parts = await sql<{ order_id: string; job_no: string; cancelled: boolean }>`
          select p.order_id, o.job_no, o.cancelled_at is not null as cancelled from wo_parts p join orders o on o.id = p.order_id where p.parent_wo_id = ${wo.id} and p.plant_id = ${member.plantId} and o.plant_id = ${member.plantId} order by o.job_no
        `;
        const combo = parts.length > 0;
        const orderIds = combo ? [...new Set([wo.orderId, ...parts.map((p) => p.order_id)])] : [wo.orderId];
        const rows = combo ? parts.map((p) => p.job_no) : [wo.woNo];
        const code = wo.combCode || wo.woNo;
        const shipped = (await sql<{ id: string }>`
          select l.id from delivery_lines l where l.order_id in (select jsonb_array_elements_text(${JSON.stringify(orderIds)}::jsonb))
            and l.delivery_id in (select d.id from deliveries d where d.plant_id = ${member.plantId}) limit 1
        `)[0];
        if (shipped) throw new MesError("אחת ההזמנות כבר בתעודת משלוח — אי אפשר למחוק");

        if (data.mode === "reopen") {
          const own = combo ? parts : [{ order_id: wo.orderId, job_no: wo.woNo, cancelled: Boolean((await sql<{ cancelled: boolean }>`select cancelled_at is not null as cancelled from orders where id = ${wo.orderId} and plant_id = ${member.plantId}`)[0]?.cancelled) }];
          // מה שבאמת חוזר למסך הפתיחה: לא שורה שבוטלה בהזמנה, ולא שורה שעוברת לחומר עזר לפי הכרטיס
          let toAux: string[] = [];
          const back = () => own.filter((p) => !p.cancelled && !toAux.includes(p.order_id)).map((p) => p.job_no);
          if (combo) {
            await cancelCombo(sql, member.plantId, member.userId, wo.id, async () => {
              toAux = await auxFollowCard(sql, member.plantId, orderIds);
              return back().length ? `האיחוד ${code} הוחזר למסך הפתיחה: ${back().join(", ")} חזרו כשורות נפרדות` : `האיחוד ${code} ירד. אף שורה לא חזרה למסך הפתיחה`;
            });
          } else {
            await sql`delete from work_orders where id = ${wo.id} and plant_id = ${member.plantId} and status = 'draft'`;
            // צד B שעוד טיוטה יורד איתו (QA F4). באיחוד cancelCombo מבטל אותו
            await dropSideB(sql, member.plantId, wo.woNo);
            toAux = await auxFollowCard(sql, member.plantId, orderIds);
          }
          await resetOrders(sql, member.plantId, orderIds);
          return { mode: data.mode, rows: back(), toAux: own.filter((p) => toAux.includes(p.order_id)).map((p) => p.job_no), code };
        }

        // מחיקה מלאה: האיחוד והחלקים, הטיוטות, וההזמנות עצמן (פקעות שלהן נמחקות איתן)
        const reported = (await sql<{ id: string }>`
          select r.id from runs r join work_orders w on w.id = r.work_order_id
          where w.plant_id = ${member.plantId} and r.plant_id = ${member.plantId} and w.order_id in (select jsonb_array_elements_text(${JSON.stringify(orderIds)}::jsonb)) limit 1
        `)[0];
        if (reported) throw new MesError("לאחת ההזמנות יש דיווח ברצפה — אי אפשר למחוק אותה לגמרי");
        const ids = JSON.stringify(orderIds);
        await sql`delete from wo_parts where plant_id = ${member.plantId} and (parent_wo_id = ${wo.id} or order_id in (select jsonb_array_elements_text(${ids}::jsonb)))`;
        await sql`update quotes set order_id = null where plant_id = ${member.plantId} and order_id in (select jsonb_array_elements_text(${ids}::jsonb))`;
        await sql`delete from work_orders where id = ${wo.id} and plant_id = ${member.plantId}`;
        // צד B שעוד טיוטה, ושורת ההזמנה שלו, יורדים איתו (QA F4)
        await dropSideB(sql, member.plantId, wo.woNo);
        await sql`delete from orders where plant_id = ${member.plantId} and id in (select jsonb_array_elements_text(${ids}::jsonb))`;
        return { mode: data.mode, rows, toAux: [], code };
      });
}
