/**
 * מתג "סוג אספקה" של הזמנה (מחסן סופרמרקט, בעלים 22.11.2026): העבר לסופרמרקט / החזר להזמנה רגילה. הכללים ב־rules/supply-mode.ts.
 * הרשאה: מנהל (requireManager). כל שינוי נרשם ב־delivery_actions (לפני / אחרי), לא רק בעמודות.
 * מעבר ל־stock נחסם כשיש משטח בטיוטת סריקה פתוחה, או שיבוץ למשאית מהיום והלאה. תעודה מונפקת פתוחה לא חוסמת: היא נשארת "הופקה".
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { withTransaction } from "@/lib/db";
import { MesError, obj, requireManager, requireMember, settle, str, type Member, type Result } from "./core";
import { israelYmd } from "@/lib/mes/rules/dates";
import { DEFAULT_FG_LOCATION, isSupplyMode, stockMoveBlock, type SupplyMode } from "@/lib/mes/rules/supply-mode";

export type SupplySource = "manual" | "suggestion" | "migration" | "program" | "intake";

/** הפעולה עצמה: אותה פעולה מהמסך (setSupplyMode) ומאישור הצעה (api/stock-calloff.ts) */
export async function setSupplyModeCore(member: Member, orderId: string, mode: SupplyMode, reason: string, source: SupplySource = "manual"): Promise<{ mode: SupplyMode; changed: boolean }> {
  // הבדיקה והעדכון בעסקה אחת: שורה נעולה, ועדכון רק אם המצב עדיין כמו שנקרא (שני מנהלים באותו רגע)
  return withTransaction(async (sql) => {
    const order = (await sql<{ id: string; job_no: string; supply_mode: string }>`
      select id, job_no, supply_mode from orders where id = ${orderId} and plant_id = ${member.plantId} for update
    `)[0];
    if (!order) throw new MesError("ההזמנה לא נמצאה");
    if (order.supply_mode === mode) return { mode, changed: false };
    if (mode === "stock") {
      const draft = await sql<{ x: number }>`
        select 1 as x from ship_scan_pallets sp join work_orders w on w.id = sp.wo_id where w.order_id = ${order.id} limit 1
      `;
      const planned = (await sql<{ day: string; name: string | null }>`
        select p.day::text as day, d.name from truck_planned_jobs p left join driver_devices d on d.id = p.device_id
        where p.plant_id = ${member.plantId} and p.order_id = ${order.id} and p.device_id is not null and p.day >= ${israelYmd()}::date
        order by p.day limit 1
      `)[0];
      const block = stockMoveBlock({ inScanDraft: Boolean(draft[0]), plannedTruck: planned ? planned.name || "משאית" : "", plannedDay: planned?.day ?? "" });
      if (block) throw new MesError(block);
    }
    // חזרה להזמנה רגילה: משיכות פתוחות של ההזמנה (בלי תעודה שיצאה עליהן) מתבטלות והשורות שלהן יורדות. משיכה שהונפקה עליה תעודה חוסמת: מבטלים את התעודה קודם
    if (mode === "mto" && order.supply_mode === "stock") {
      const lines = await sql<{ id: string; calloff_id: string; noted: boolean; shipped: number }>`
        select cl.id, cl.calloff_id, c.status = 'noted' as noted,
               coalesce((select sum(dp.qty) from delivery_pallets dp join deliveries d on d.id = dp.delivery_id
                         where d.status <> 'cancelled' and dp.wo_id in (select jsonb_array_elements_text(cl.wo_ids))), 0)::int as shipped
        from stock_calloff_lines cl join stock_calloffs c on c.id = cl.calloff_id
        where cl.order_id = ${order.id} and c.status in ('open', 'noted') order by cl.id for update of cl
      `;
      if (lines.some((l) => l.noted || Number(l.shipped) > 0)) throw new MesError("יש משיכה של ההזמנה שכבר הונפקה עליה תעודה. מבטלים את התעודה או משלימים את המשיכה, ורק אז מחזירים להזמנה רגילה");
      for (const l of lines) await sql`delete from stock_calloff_lines where id = ${l.id}`;
      for (const id of new Set(lines.map((l) => l.calloff_id))) {
        const rest = Number((await sql<{ q: number }>`select coalesce(sum(qty), 0)::int as q from stock_calloff_lines where calloff_id = ${id}`)[0]?.q ?? 0);
        if (rest > 0) await sql`update stock_calloffs set qty = ${rest} where id = ${id}`;
        else await sql`update stock_calloffs set status = 'cancelled', cancelled_at = now(), cancelled_by_name = ${member.displayName}, cancel_reason = 'ההזמנה הוחזרה להזמנה רגילה' where id = ${id}`;
      }
    }
    const updated = await sql<{ id: string }>`
      update orders set supply_mode = ${mode}, supply_mode_source = ${source}, supply_mode_by_name = ${member.displayName}, supply_mode_at = now()
      where id = ${order.id} and plant_id = ${member.plantId} and supply_mode = ${order.supply_mode}
      returning id
    `;
    if (!updated.length) throw new MesError("ההזמנה השתנתה בינתיים. מרעננים ומנסים שוב");
    // מעבר לסופרמרקט מציע מקום "תוצג" למשטחים שעוד בלי מקום (ש-3); המחסנאי משנה בסריקה
    if (mode === "stock") {
      await sql`update work_orders set fg_location = ${DEFAULT_FG_LOCATION} where order_id = ${order.id} and plant_id = ${member.plantId} and status = 'released' and fg_location = ''`;
    }
    // כל שינוי נרשם עם לפני / אחרי (delivery_actions), באותה עסקה
    const { logUserAction } = await import("@/lib/mes/delivery-actions.server");
    await logUserAction(sql, member, "setSupplyMode", { orderId: order.id, jobNo: order.job_no, from: order.supply_mode, to: mode, reason, source }, [order.id]);
    return { mode, changed: true };
  });
}

export const setSupplyMode = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { orderId: str(o.orderId, 80), mode: isSupplyMode(o.mode) ? (o.mode as SupplyMode) : null, reason: str(o.reason, 200) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ mode: SupplyMode; changed: boolean }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      if (!data.orderId || !data.mode) throw new MesError("חסרה הזמנה או סוג אספקה");
      return setSupplyModeCore(member, data.orderId, data.mode, data.reason);
    });
  });
