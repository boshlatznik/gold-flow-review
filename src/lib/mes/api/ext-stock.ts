/**
 * ספק חיצוני × מלאי: מה שאצל ספק הוא תוצר בעבודה (WIP, "אצל ספק"), לא מלאי מוגמר שאפשר להנפיק ממנו תעודה.
 * • atSupplier: כמה מכל הזמנה אצל ספק — יעד שנשלח אליו / אצלו / חזר חלקית, פחות מה שכבר התקבל בחזרה.
 * • excluded: פקעות (משטחי פלט של ספק) שלא נספרות כ"מוכן": יעד "ישר ללקוח" (לא עובר במחסן שלנו), ויעד "חוזר אלינו" עד סריקת הקבלה.
 * מחזיר ריקים לפני 0300 (הטבלאות לא קיימות). לא כותב.
 */
import type { Sql } from "@/lib/db";
import { extSchemaReady } from "./core";

/**
 * הספק טיפל במשטח הפלט (dw) של יעד "ישר ללקוח": תעודה שלו, סריקה שלו, או רישום ביומן בידי משתמש של הספק — אותה בדיקה כמו supplierHandled
 * בלי השלט (הבעלים 7.12: שלט שהספק הדפיס לבד לא אומר שהמשטח אצלו). בלי אחד מאלה המשטח אצלנו ונספר במלאי (הבעלים 9.12, 1003481: "המשטחים לא מופיעים",
 * וסריקת /4 סורבה "הכמות של ההזמנה כבר יצאה"). SQL בתוך שאילתה עם a (ext_allocations), dw (work_orders של המשטח), pl (pallets)
 */
const SUPPLIER_HAS_IT = `exists (select 1 from delivery_pallets dp join deliveries d on d.id = dp.delivery_id where dp.wo_id = dw.id and d.plant_id = pl.plant_id and d.partner_id <> '' and d.status <> 'cancelled')
        or exists (select 1 from ship_scan_pallets sp join ship_scans s on s.id = sp.scan_id where sp.wo_id = dw.id and s.plant_id = pl.plant_id and s.partner_id <> '')
        or exists (select 1 from ext_events e join members m on m.user_id = e.by_id and m.plant_id = e.plant_id where e.plant_id = pl.plant_id and e.detail->>'pallet' = dw.wo_no and m.partner_id <> '')`;

export async function extStockFacts(sql: Sql, plantId: string, orderIds: string[] | null): Promise<{ atSupplier: Map<string, number>; excluded: string[] }> {
  if (!(await extSchemaReady(sql))) return { atSupplier: new Map(), excluded: [] };
  const all = orderIds === null;
  const ids = JSON.stringify(orderIds ?? []);
  const wip = await sql<{ order_id: string; qty: number }>`
    select w.order_id, sum(a.qty - a.returned_qty)::int as qty
    from ext_allocations a join work_orders w on w.id = a.pallet_wo_id
    where a.plant_id = ${plantId} and a.partner_id <> '' and a.status in ('shipped_to_supplier', 'at_supplier', 'returned')
      and (${all} or w.order_id in (select jsonb_array_elements_text(${ids}::jsonb)))
    group by w.order_id
  `;
  const out = await sql.query<{ id: string }>(
    `select pl.dest_wo_id as id
     from pallets pl join ext_allocations a on a.pallet_wo_id = pl.source_wo_id and a.plant_id = pl.plant_id
       join ext_routes r on r.id = a.route_id join work_orders dw on dw.id = pl.dest_wo_id
     where pl.plant_id = $1 and pl.from_center = r.center_id and a.partner_id <> '' and a.status in ('shipped_to_supplier', 'at_supplier', 'returned')
       and not exists (select 1 from ext_allocations x where x.pallet_wo_id = pl.dest_wo_id and x.status <> 'cancelled')
       and ($2 or dw.order_id in (select jsonb_array_elements_text($3::jsonb)))
       and (
         (a.after = 'direct' and (${SUPPLIER_HAS_IT}))
         or (a.after <> 'direct' and not exists (select 1 from ext_events e where e.allocation_id = a.id and e.action = 'return_scan' and e.detail->>'pallet' = dw.wo_no))
       )`,
    [plantId, all, ids],
  );
  // משטח פלט של "ישר ללקוח" שאין עליו רישום של הספק נמצא אצלנו (הבעלים 9.12, 1003481): לא "אצל ספק" — הכמות שלו יורדת מ־atSupplier
  const here = await sql.query<{ order_id: string; qty: number }>(
    `select dw.order_id, sum(pl.qty)::int as qty
     from pallets pl join ext_allocations a on a.pallet_wo_id = pl.source_wo_id and a.plant_id = pl.plant_id
       join ext_routes r on r.id = a.route_id join work_orders dw on dw.id = pl.dest_wo_id
     where pl.plant_id = $1 and pl.from_center = r.center_id and a.partner_id <> '' and a.after = 'direct' and a.status in ('shipped_to_supplier', 'at_supplier', 'returned')
       and dw.status <> 'cancelled'
       and not exists (select 1 from ext_allocations x where x.pallet_wo_id = pl.dest_wo_id and x.status <> 'cancelled')
       and ($2 or dw.order_id in (select jsonb_array_elements_text($3::jsonb)))
       and not (${SUPPLIER_HAS_IT})
     group by dw.order_id`,
    [plantId, all, ids],
  );
  const hereOf = new Map(here.map((h) => [h.order_id, Number(h.qty)]));
  return { atSupplier: new Map(wip.map((w) => [w.order_id, Math.max(0, Number(w.qty) - (hereOf.get(w.order_id) ?? 0))])), excluded: out.map((o) => o.id) };
}

/**
 * משטח פלט של יעד "ישר ללקוח" שהספק עצמו סורק לתעודה שלו: הוא לא נספר במלאי שלנו (אצל ספק), אבל הספק מוציא אותו על אחריותו —
 * הכמות שלו מתווספת לבדיקת הכמות בסריקה. 0 = לא כזה (או לפני 0300)
 */
export async function directOwnQty(sql: Sql, plantId: string, woId: string, partnerId: string): Promise<number> {
  if (!partnerId || !(await extSchemaReady(sql))) return 0;
  const r = await sql<{ qty: number }>`
    select coalesce(max(pl.qty), 0)::int as qty
    from pallets pl join ext_allocations a on a.pallet_wo_id = pl.source_wo_id and a.plant_id = pl.plant_id join ext_routes r on r.id = a.route_id
    where pl.plant_id = ${plantId} and pl.dest_wo_id = ${woId} and pl.from_center = r.center_id and a.partner_id = ${partnerId} and a.after = 'direct'
      and a.status in ('shipped_to_supplier', 'at_supplier', 'returned')
      and not exists (select 1 from ext_allocations x where x.pallet_wo_id = pl.dest_wo_id and x.status <> 'cancelled')
  `;
  return Number(r[0]?.qty ?? 0);
}
