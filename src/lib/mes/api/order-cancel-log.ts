/**
 * יומן ביטולים של שורות הזמנה (בעלים 18.11, 192289: "ביטול הזמנה צריך להיות מתועד!"): כל ביטול וכל החזרה מביטול — מי, מתי, למה.
 * השורה ביומן לא משתנה ולא נמחקת: החזרה מביטול מנקה את השורה בהזמנה, אבל הביטול נשאר כאן.
 * כותבים מכל מקום שמבטל או מחזיר (מסך הפתיחה, חלון ההזמנה), באותה טרנזקציה.
 */
import type { Sql } from "@/lib/db";

export type CancelEvent = { action: "cancel" | "restore"; at: string; by: string; reason: string };

export async function logOrderCancel(
  sql: Sql,
  plantId: string,
  rows: { orderId: string; jobNo: string }[],
  action: CancelEvent["action"],
  by: string,
  reason = "",
): Promise<void> {
  for (const r of rows) {
    await sql`
      insert into order_cancellations (id, plant_id, order_id, job_no, action, reason, by_name)
      values (${crypto.randomUUID()}, ${plantId}, ${r.orderId}, ${r.jobNo}, ${action}, ${reason}, ${by})
    `;
  }
}

/** היומן של כל שורה, מהישן לחדש */
export async function cancelLogOf(sql: Sql, plantId: string, orderIds: string[]): Promise<Map<string, CancelEvent[]>> {
  const out = new Map<string, CancelEvent[]>();
  if (!orderIds.length) return out;
  const rows = await sql<{ order_id: string; action: CancelEvent["action"]; at: string; by_name: string; reason: string }>`
    select order_id, action, at::text as at, by_name, reason from order_cancellations
    where plant_id = ${plantId} and order_id in (select jsonb_array_elements_text(${JSON.stringify(orderIds)}::jsonb))
    order by at, id
  `;
  for (const r of rows) out.set(r.order_id, [...(out.get(r.order_id) ?? []), { action: r.action, at: r.at, by: r.by_name, reason: r.reason }]);
  return out;
}
