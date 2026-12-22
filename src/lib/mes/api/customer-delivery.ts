/**
 * אופן אספקה כברירת מחדל ברמת הלקוח (30.11.2026, "לקוח נהג: כל העבודות איסוף עצמי"):
 * • setCustomerDeliveryDefault: מנהל מסמן / מבטל "איסוף עצמי כברירת מחדל" בכרטיס הלקוח. משפיע על הזמנות חדשות בלבד (customerDeliveryDefault).
 * • applyCustomerDeliveryMethod: "להחיל על כל הפתוחים" — מריץ את אותה לוגיקה של setDeliveryMethod (moveOrdersToMethod) על כל ההזמנות
 *   הפתוחות של הלקוח: תעודות טיוטה / הונפקה מקבלות את האופן, איסוף יוצא מסידורי משאית. סגורות / שסופקו — לא נוגעים. אידמפוטנטי.
 * שום דבר לא נשלח לחשבשבת ולא יוצא החוצה.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, type Sql } from "@/lib/db";
import { DELIVERY_METHODS, deliveryMethodOf, type DeliveryMethod } from "@/lib/mes/rules/delivery-method";
import { moveOrdersToMethod, type SetDeliveryMethodResult } from "./delivery-method";
import { MesError, obj, requireManager, requireMember, settle, str, type Result } from "./core";

/** ברירת המחדל של לקוח לפי שם (כמו שההזמנה שומרת אותו); בלי כרטיס — משלוח */
export async function customerDeliveryDefault(sql: Sql, plantId: string, customer: string): Promise<DeliveryMethod> {
  const row = (await sql<{ m: string }>`select default_delivery_method as m from customers where plant_id = ${plantId} and name = ${customer} limit 1`)[0];
  return deliveryMethodOf(row?.m);
}

const methodInput = (v: unknown): DeliveryMethod => ((DELIVERY_METHODS as readonly string[]).includes(str(v, 12)) ? (str(v, 12) as DeliveryMethod) : "delivery");

export const setCustomerDeliveryDefault = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { customerId: str(o.customerId, 80), method: methodInput(o.method) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ method: DeliveryMethod }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      const sql = await getSql();
      const done = await sql<{ id: string }>`update customers set default_delivery_method = ${data.method} where id = ${data.customerId} and plant_id = ${member.plantId} returning id`;
      if (!done[0]) throw new MesError("הלקוח לא נמצא");
      return { method: data.method };
    });
  });

export type ApplyCustomerMethodResult = SetDeliveryMethodResult;

export const applyCustomerDeliveryMethod = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ customerId: str(obj(input).customerId, 80) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<ApplyCustomerMethodResult>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      const sql = await getSql();
      const card = (await sql<{ name: string; m: string }>`select name, default_delivery_method as m from customers where id = ${data.customerId} and plant_id = ${member.plantId}`)[0];
      if (!card) throw new MesError("הלקוח לא נמצא");
      // פתוחה: לא בארכיון, לא בוטלה, ולא סופקה כולה (שורות על תעודות שנשלחו מכסות את הכמות). חומר עזר נגרר עם ההזמנה שלו (אותו מספר הזמנה)
      const open = await sql<{ id: string }>`
        select o.id from orders o
        where o.plant_id = ${member.plantId} and o.customer = ${card.name} and o.archived_at is null and o.cancelled_at is null
          and coalesce((select sum(l.qty) from delivery_lines l join deliveries d on d.id = l.delivery_id where l.order_id = o.id and d.status = 'shipped'), 0) < o.qty_ordered
      `;
      if (!open.length) return { method: deliveryMethodOf(card.m), orders: 0, notes: 0, removedFromPlans: 0 };
      return moveOrdersToMethod(member, open.map((o) => o.id), deliveryMethodOf(card.m));
    });
  });
