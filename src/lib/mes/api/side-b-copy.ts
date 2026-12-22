/**
 * צד ב׳ של פקע / קומבינציה דו צדדית חדשה שהועתקה ממקור:
 * • המקור דו צדדי (יש לו צד ב׳ — אותו מספר עם D): צד ב׳ מצד ב׳ — המאפיינים והניתוב שלו; צד א׳ מצד א׳ (כבר הועתק).
 * • המקור חד צדדי (פקע רגילה, קומבינציה) או הצעת מחיר: הכל גם לצד ב׳ — כל המאפיינים של צד א׳ אחרי ההעתקה,
 *   והניתוב של צד ב׳ כמו תמיד (עד ההצמדה, syncSideB).
 * לא עושה: לא פותח צד ב׳ (syncSideB), ולא נוגע בצד ב׳ שכבר התחיל או שנבחר לו מקור משלו.
 */
import type { getSql } from "@/lib/db";
import { copyOrderAttrs } from "./copy";
import { writeRoute } from "./side-b";

type Sql = Awaited<ReturnType<typeof getSql>>;

export async function sideBFromSource(sql: Sql, plantId: string, parentWoId: string, sourceWoId: string): Promise<string> {
  const head = (await sql<{ wo_no: string; order_id: string }>`select wo_no, order_id from work_orders where id = ${parentWoId} and plant_id = ${plantId}`)[0];
  if (!head) return "";
  const side = (await sql<{ id: string; order_id: string }>`
    select id, order_id from work_orders where plant_id = ${plantId} and wo_no = ${`${head.wo_no}D`} and status = 'draft' limit 1
  `)[0];
  if (!side) return "";
  const src = sourceWoId ? (await sql<{ wo_no: string }>`select wo_no from work_orders where id = ${sourceWoId} and plant_id = ${plantId}`)[0] : undefined;
  const srcSide = src
    ? (await sql<{ id: string; order_id: string; wo_no: string }>`
        select id, order_id, wo_no from work_orders where plant_id = ${plantId} and wo_no = ${`${src.wo_no}D`} and status <> 'cancelled' limit 1
      `)[0]
    : undefined;
  if (srcSide) {
    await copyOrderAttrs(sql, plantId, side.order_id, srcSide.order_id);
    const route = await sql<{ center_id: string }>`select center_id from route_steps where work_order_id = ${srcSide.id} order by seq`;
    if (route.length) await writeRoute(sql, side.id, route.map((r) => r.center_id));
    return ` · צד ב׳ מצד ב׳ של המקור (${srcSide.wo_no})`;
  }
  await copyOrderAttrs(sql, plantId, side.order_id, head.order_id);
  return " · צד ב׳ קיבל את כל המאפיינים של צד א׳";
}
