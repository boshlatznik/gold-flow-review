/**
 * אופן האספקה של הזמנה: משלוח או איסוף עצמי (rules/delivery-method.ts, migration 0297).
 * • setDeliveryMethod: מנהל משנה את האופן של הזמנה (כל השורות של אותו מספר הזמנה). תעודות פתוחות מקבלות את האופן החדש; הזמנה שהפכה
 *   לאיסוף יוצאת מכל סידור משאית (תעודות משובצות ופקעות משובצות), והמשאיות שהיא יצאה מהן מחושבות מחדש (אותו דפוס כמו הוצאת תעודה מהסידור).
 * • syncNoteMethod: האופן של תעודה נקבע לפי השורות שלה (איסוף רק כשכולן איסוף). נקרא אחרי כתיבת שורות של טיוטת סריקה.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction, type Sql } from "@/lib/db";
import { parseSpec } from "@/lib/mes/catalog";
import { DELIVERY_METHODS, deliveryMethodOf, type DeliveryMethod } from "@/lib/mes/rules/delivery-method";
import { MesError, obj, requireManager, requireMember, settle, str, type Result } from "./core";

/** האופן של תעודה לפי השורות שלה: איסוף רק כשכל ההזמנות בה איסוף */
export async function syncNoteMethod(sql: Sql, deliveryId: string): Promise<DeliveryMethod> {
  const rows = await sql<{ method: string }>`
    select o.delivery_method as method from delivery_lines l join orders o on o.id = l.order_id where l.delivery_id = ${deliveryId}
  `;
  const method: DeliveryMethod = rows.length > 0 && rows.every((r) => deliveryMethodOf(r.method) === "pickup") ? "pickup" : "delivery";
  await sql`update deliveries set delivery_method = ${method} where id = ${deliveryId} and status in ('draft', 'issued') and delivery_method <> ${method}`;
  return method;
}

export type SetDeliveryMethodResult = { method: DeliveryMethod; orders: number; notes: number; removedFromPlans: number };

type DeliveryMember = { plantId: string; displayName: string };

/**
 * הליבה המשותפת: משנה את האופן של כל השורות של ההזמנות שנבחרו (אותו מספר הזמנה), מסנכרנת תעודות פתוחות, מוציאה איסוף מסידורי משאית
 * ומחשבת מחדש את המשאיות. setDeliveryMethod (הזמנה אחת) ו־applyCustomerDeliveryMethod (כל הפתוחות של לקוח) קוראות לה. אידמפוטנטית.
 */
export async function moveOrdersToMethod(member: DeliveryMember, firstIds: string[], method: DeliveryMethod): Promise<SetDeliveryMethodResult> {
  const sql = await getSql();
  const moved = await withTransaction(async (tx) => {
    const seeds = await tx<{ id: string; order_code: string | null }>`select id, order_code from orders where plant_id = ${member.plantId} and id = any(${firstIds}::text[])`;
    const codes = seeds.map((s) => s.order_code ?? "").filter(Boolean);
    // כל שורות ההזמנה (אותו מספר הזמנה פנימי); בלי מספר — השורה עצמה
    const orders = await tx<{ id: string; spec: string }>`
      select id, spec from orders where plant_id = ${member.plantId} and (id = any(${seeds.map((s) => s.id)}::text[]) or (order_code <> '' and order_code = any(${codes}::text[])))
      for update
    `;
    for (const o of orders) {
      const spec = { ...parseSpec(o.spec), deliveryMethod: method === "pickup" ? "pickup" : "" };
      await tx`update orders set delivery_method = ${method}, spec = ${JSON.stringify(spec)} where id = ${o.id}`;
    }
    const orderIds = orders.map((o) => o.id);
    // תעודות פתוחות (טיוטה / הונפקה, לא נחתמו) של ההזמנה
    const notes = await tx<{ id: string }>`
      select distinct d.id from deliveries d join delivery_lines l on l.delivery_id = d.id
      where d.plant_id = ${member.plantId} and d.status in ('draft', 'issued') and l.order_id = any(${orderIds}::text[])
    `;
    for (const n of notes) await syncNoteMethod(tx, n.id);
    let places: { device_id: string; day: string }[] = [];
    if (method === "pickup") {
      const pickupNotes = await tx<{ id: string }>`select id from deliveries where id = any(${notes.map((n) => n.id)}::text[]) and delivery_method = 'pickup'`;
      const fromNotes = await tx<{ device_id: string; day: string }>`
        delete from truck_assignments where plant_id = ${member.plantId} and delivery_id = any(${pickupNotes.map((n) => n.id)}::text[]) and day >= (now() at time zone 'Asia/Jerusalem')::date
        returning device_id, day::text as day
      `;
      const fromJobs = await tx<{ device_id: string; day: string }>`
        delete from truck_planned_jobs where plant_id = ${member.plantId} and order_id = any(${orderIds}::text[]) and day >= (now() at time zone 'Asia/Jerusalem')::date returning device_id, day::text as day
      `;
      places = [...fromNotes, ...fromJobs];
    }
    await tx`
      insert into delivery_events (id, plant_id, delivery_id, action, detail, user_name)
      select ${crypto.randomUUID()}::text || x.id, ${member.plantId}, x.id, 'edit', ${method === "pickup" ? "אופן האספקה שונה: איסוף עצמי" : "אופן האספקה שונה: משלוח"}, ${member.displayName}
      from (select unnest(${notes.map((n) => n.id)}::text[]) as id) x
    `;
    return { orders: orders.length, notes: notes.length, places };
  });
  // המשאיות שההזמנה יצאה מהן: הסידור מחושב מחדש, או מסומן כלא מעודכן (הדפוס של הוצאת תעודה מהסידור)
  const { afterNoteRemoved } = await import("@/lib/mes/truck-plan.server");
  const seen = new Set<string>();
  for (const p of moved.places) {
    const key = `${p.device_id}|${p.day}`;
    if (seen.has(key)) continue;
    seen.add(key);
    await afterNoteRemoved(sql, member.plantId, p.device_id, p.day);
  }
  return { method, orders: moved.orders, notes: moved.notes, removedFromPlans: seen.size };
}

export const setDeliveryMethod = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const method = str(o.method, 12);
    return { orderId: str(o.orderId, 80), method: (DELIVERY_METHODS as readonly string[]).includes(method) ? (method as DeliveryMethod) : ("delivery" as DeliveryMethod) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<SetDeliveryMethodResult>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      const sql = await getSql();
      const first = (await sql<{ id: string }>`select id from orders where id = ${data.orderId} and plant_id = ${member.plantId}`)[0];
      if (!first) throw new MesError("ההזמנה לא נמצאה");
      return moveOrdersToMethod(member, [first.id], data.method);
    });
  });
