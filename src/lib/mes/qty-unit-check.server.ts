/**
 * בדיקת עקביות של יחידות (הבעלים 2.12.2026: "חייב להיות מנגנון שבודק שאין טעויות"): פקע ברצפה שעומדת בתחנה שסופרת גיליונות
 * (עד שלב הפיצול בשטאנץ, קומבינציה או פקע שנשמרה בגיליונות), שהכמות שלה × היחידות בגיליון עוברת בהרבה את היחידות שתוכננו.
 * זה הסימן שכמות ביחידות נכתבה במקום גיליונות. אחרי חיתוך שכבר בוצע הגיליונות מוכפלים בחיתוך (כלל הבעלים 2.12), ולכן הצפוי מוכפל בו:
 * COMB/0066 בשטאנץ, 70,200 = 5,400 × חיתוך 13, תקין.
 *
 * קורא בלבד. מוצג ב־/ops כפריט פתוח (kind `qtyUnit`). אותו תנאי בשאילתת scripts/db-read/station-qty-unit.sql.
 */
import type { Sql } from "@/lib/db";
import { UNIT_TOLERANCE } from "@/lib/mes/rules/qty-unit";

export type UnitScaledJob = { id: string; woNo: string; customer: string; centerId: string; qty: number; ups: number; planned: number; at: string };

export async function unitScaledJobs(sql: Sql, plantId: string, limit = 8): Promise<UnitScaledJob[]> {
  const rows = await sql<{ id: string; wo_no: string; customer: string; center_id: string; qty: number; ups: number; planned: number; at: string }>`
    with j as (
      select w.id, w.wo_no, o.customer, s.center_id, s.seq, w.created_at,
             -- היתרה בתחנה, לא "כמות לייצור": בקומבינציה שכבר הוציאה משטחים מהשטאנץ החלקים כבר ירדו, וה־gross נשאר (CTO 2.12: 0 / 5,000 מול 744)
             (w.qty + w.boxed_here)::int as qty,
             exists (select 1 from wo_parts p where p.parent_wo_id = w.id) as combo,
             case when w.sheet_ups > 0 then w.sheet_ups
                  when exists (select 1 from wo_parts p where p.parent_wo_id = w.id) then (select coalesce(sum(p.ups), 0) from wo_parts p where p.parent_wo_id = w.id)
                  else coalesce(o.per_sheet, 1) end::int as ups,
             case when exists (select 1 from wo_parts p where p.parent_wo_id = w.id) then (select coalesce(sum(p.qty), 0) from wo_parts p where p.parent_wo_id = w.id)
                  else coalesce(o.qty_ordered, 0) end::int as planned,
             coalesce((select min(x.seq) from route_steps x where x.work_order_id = w.id and x.split),
                      (select min(x.seq) from route_steps x where x.work_order_id = w.id and x.center_id = 'die')) as split_seq,
             w.qty_in_sheets, w.sheet_ups,
             -- הבעלים 2.12: "חיתוך לגיליון מכפיל את מספר הגיליונות בצורה עיוורת ביציאה" — אחרי החיתוך הגיליונות × החיתוך, וזה נכון
             case when w.cut_step_id is not null then greatest(coalesce(w.sheet_cut, 1), 1) else 1 end as cut_factor
      from work_orders w
      join orders o on o.id = w.order_id
      join route_steps s on s.work_order_id = w.id and s.status = 'active'
      where w.plant_id = ${plantId} and w.status = 'released'
    )
    select id, wo_no, customer, center_id, qty, ups, planned, created_at::text as at from j
    where split_seq is not null and seq <= split_seq
      and (combo or sheet_ups > 0 or (qty_in_sheets and ups > 1))
      and ups > 1 and planned > 0
      and qty::numeric * ups > planned::numeric * cut_factor * ${UNIT_TOLERANCE}::numeric
    order by created_at limit ${limit}
  `;
  return rows.map((r) => ({ id: r.id, woNo: r.wo_no, customer: r.customer, centerId: r.center_id, qty: Number(r.qty), ups: Number(r.ups), planned: Number(r.planned), at: r.at }));
}
