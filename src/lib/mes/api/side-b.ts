/**
 * פקע דו צדדית: צד B (מספר עם D) עם המסלול עד ההצמדה. (פוצל מ־open.ts — בלי שינוי התנהגות)
 */
import { getSql } from "@/lib/db";
import { kindResolver } from "@/lib/mes/plant-stages";
import { SIDE_B_MARK, sideBRoute, sideBShipRoute, sideBShips } from "@/lib/mes/rules/two-sided";

/** צד B: עד ההצמדה, בלי ממתין למשלוח — הכלל ב־rules/two-sided, גם למסך הניתוב */
export { sideBRoute };

export async function writeRoute(sql: Awaited<ReturnType<typeof getSql>>, woId: string, centers: string[]) {
  await sql`delete from route_steps where work_order_id = ${woId}`;
  for (let i = 0; i < centers.length; i++) {
    await sql`
      insert into route_steps (id, work_order_id, seq, center_id, status)
      values (${crypto.randomUUID()}, ${woId}, ${i + 1}, ${centers[i]}, ${i === 0 ? "active" : "pending"})
    `;
  }
}

/** הסימון של צד ב׳ במק״ט ובתיאור (rules/two-sided) */
export const SIDE_MARK = SIDE_B_MARK;

/** פקע דו צדדית פותחת צד B: מספר עם D, מק״ט ותיאור עם «צד B», ניתוב עד ההצמדה. */
export async function syncSideB(sql: Awaited<ReturnType<typeof getSql>>, plantId: string, userId: string, parentWoId: string) {
  const rows = await sql<{
    wo_no: string;
    job_type: string;
    qty: number;
    gross_qty: number;
    item_code: string;
    description: string;
    customer: string;
    order_no: string;
    internal_no: number | null;
    order_code: string | null;
    details: string;
    lot: string | null;
    qty_ordered: number;
    per_sheet: number;
    due_date: string;
    due_waiting: boolean;
    units_per_hour: number;
    spec: string;
    station_notes: string;
    center_traits: string;
    comb_code: string | null;
    comb_name: string | null;
  }>`
    select w.wo_no, w.job_type, w.qty, w.gross_qty, w.comb_code,
           (select i.description from items i where i.plant_id = w.plant_id and i.item_code = w.comb_code limit 1) as comb_name,
           o.item_code, o.description, o.customer, o.order_no, o.internal_no, o.order_code,
           o.details, o.lot, o.qty_ordered, o.per_sheet, o.due_date, o.due_waiting, o.units_per_hour,
           o.spec, o.station_notes, o.center_traits
    from work_orders w
    join orders o on o.id = w.order_id
    where w.id = ${parentWoId} and w.plant_id = ${plantId}
  `;
  const parent = rows[0];
  if (!parent || parent.job_type !== "דו צדדי") return;
  if (parent.item_code.includes(SIDE_MARK) || parent.description.includes(SIDE_MARK)) {
    const started = await sql<{ n: number }>`select ((select count(*) from route_steps where work_order_id = ${parentWoId} and status = 'done') + (select count(*) from runs where work_order_id = ${parentWoId}))::int as n`;
    if (Number(started[0]?.n) > 0) return;
    const own = await sql<{ center_id: string }>`
      select center_id from route_steps where work_order_id = ${parentWoId} order by seq
    `;
    const legacy = Boolean((await sql<{ legacy_no: string | null }>`select legacy_no from work_orders where id = ${parentWoId}`)[0]?.legacy_no);
    // צד B שנשלח ללקוח (בחירה מפורשת בניתוב) שומר את ממתין למשלוח
    const ownIds = own.map((step) => step.center_id);
    if (own.length > 0) await writeRoute(sql, parentWoId, sideBShips(ownIds, legacy) ? sideBShipRoute(ownIds) : sideBRoute(ownIds, await kindResolver(plantId, sql)));
    return;
  }
  const sideNo = `${parent.wo_no}D`;
  const itemCode = `${parent.comb_code || parent.item_code}${SIDE_MARK}`;
  const description = `${parent.comb_code ? parent.comb_name || parent.comb_code : parent.description}${SIDE_MARK}`;
  const found = await sql<{ id: string; order_id: string; status: string; legacy_no: string | null }>`
    select id, order_id, status, legacy_no from work_orders
    where plant_id = ${plantId} and wo_no = ${sideNo}
    limit 1
  `;
  let sideWoId = found[0]?.id ?? "";
  if (found[0] && found[0].status !== "draft") return; // צד B כבר ברצפה: לא מאפסים לו מסלול והתקדמות
  if (found[0]) {
    await sql`
      update work_orders set qty = ${parent.qty}, gross_qty = ${parent.gross_qty}
      where id = ${found[0].id}
    `;
    await sql`
      update orders set qty_for_wo = ${parent.qty}, gross_qty = ${parent.gross_qty}, due_date = ${parent.due_date}, due_waiting = ${Boolean(parent.due_waiting)}
      where id = ${found[0].order_id}
    `;
  }
  if (!sideWoId) {
    const orderId = crypto.randomUUID();
    sideWoId = crypto.randomUUID();
    await sql`
      insert into items (id, plant_id, item_code, description)
      values (${crypto.randomUUID()}, ${plantId}, ${itemCode}, ${description})
      on conflict (plant_id, item_code) do update set description = excluded.description
    `;
    await sql`
      insert into orders (
        id, plant_id, job_no, order_no, internal_no, order_code, customer, item_code, description, details, lot,
        qty_ordered, per_sheet, qty_for_wo, gross_qty, due_date, due_waiting, job_type,
        units_per_hour, created_by, spec, station_notes, center_traits
      ) values (
        ${orderId}, ${plantId}, ${sideNo}, ${parent.order_no}, ${parent.internal_no}, ${parent.order_code},
        ${parent.customer}, ${itemCode}, ${description}, ${parent.details}, ${parent.lot ?? ""},
        ${parent.qty_ordered}, ${parent.per_sheet}, ${parent.qty}, ${parent.gross_qty}, ${parent.due_date}, ${Boolean(parent.due_waiting)},
        ${"דו צדדי"}, ${parent.units_per_hour}, ${userId}, ${parent.spec || "{}"}, ${parent.station_notes || "[]"},
        ${parent.center_traits || "{}"}
      )
    `;
    await sql`
      insert into work_orders (
        id, plant_id, wo_no, order_id, qty, gross_qty, job_type, linked, status, created_by
      ) values (
        ${sideWoId}, ${plantId}, ${sideNo}, ${orderId}, ${parent.qty}, ${parent.gross_qty},
        ${"דו צדדי"}, ${parent.wo_no}, ${"draft"}, ${userId}
      )
    `;
  }
  const steps = await sql<{ center_id: string }>`
    select center_id from route_steps where work_order_id = ${parentWoId} order by seq
  `;
  if (steps.length === 0) return;
  // צד B שנבחר להישלח ללקוח קיבל ניתוב משלו: שינוי ניתוב בצד A לא מחזיר אותו להצמדה
  if (found[0]) {
    const own = await sql<{ center_id: string }>`select center_id from route_steps where work_order_id = ${sideWoId}`;
    if (sideBShips(own.map((step) => step.center_id), Boolean(found[0].legacy_no))) return;
  }
  await writeRoute(sql, sideWoId, sideBRoute(steps.map((step) => step.center_id), await kindResolver(plantId, sql)));
}

/**
 * צד B הולך עם צד A (QA F4): כשהטיוטה של צד A יורדת (החזרה לפתיחה / מחיקה ממסך השחרור), נמחקת בשינוי הזמנה,
 * או נכנסת לאיחוד — הטיוטה של צד B (`<מספר>D`) יורדת איתה. אחרת היא נשארת במסך השחרור בלי צד A, אפשר לשחרר אותה לבד,
 * והיא מחכה בהצמדה לצד A שלא קיים.
 * רק טיוטה: צד B שכבר שוחרר (ברצפה, או נשלח ללקוח בעצמו) לא נוגעים בו.
 * גם שורת ההזמנה של צד B יורדת — היא נבנתה מצד A (syncSideB) ונבנית שוב כשפותחים אותו כדו צדדי; שורה שנשארת הייתה
 * תופסת את מספר הפקע (orders unique plant_id, job_no) ופתיחה חוזרת כדו צדדי הייתה נכשלת. השורה נשארת כשיש לה עוד פקע או תעודת משלוח.
 * sql: הטרנזקציה של הקורא. מחזיר את מספרי צד B שירדו.
 */
export async function dropSideB(sql: Awaited<ReturnType<typeof getSql>>, plantId: string, woNo: string): Promise<string[]> {
  if (!woNo) return [];
  const sideNo = `${woNo}D`;
  const drafts = await sql<{ id: string; order_id: string }>`
    select id, order_id from work_orders where plant_id = ${plantId} and wo_no = ${sideNo} and status = 'draft'
  `;
  for (const side of drafts) {
    await sql`delete from work_orders where id = ${side.id} and plant_id = ${plantId} and status = 'draft'`;
    await sql`
      delete from orders o
      where o.id = ${side.order_id} and o.plant_id = ${plantId} and o.item_code like ${`%${SIDE_MARK}`}
        and not exists (select 1 from work_orders w where w.order_id = o.id)
        and not exists (select 1 from delivery_lines l where l.order_id = o.id)
    `;
  }
  return drafts.length ? [sideNo] : [];
}
