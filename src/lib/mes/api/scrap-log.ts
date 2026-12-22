/**
 * יומן הפחת של פקע: כל דיווחי הפחת שלה ושל הפקעות שממנה הגיעה — משטח (pallets) ואב של קומבינציה (wo_parts),
 * כי הפחת של 191836 נרשם על האב לפני שהמשטח יצא. ביטול מוריד את השורה (undone_at).
 */
import type { Sql } from "@/lib/db";
import { parseScrapSummary, type ScrapEntry } from "@/lib/mes/rules/scrap-log";

export async function scrapLog(sql: Sql, plantId: string, woId: string): Promise<ScrapEntry[]> {
  const rows = await sql<{ id: string; created_at: string; summary: string; wo_no: string; actor: string | null }>`
    with recursive line(id, depth) as (
      select ${woId}::text, 0
      union
      select src.id, line.depth + 1
      from line
      join lateral (
        select p.source_wo_id as id from pallets p where p.dest_wo_id = line.id and p.plant_id = ${plantId}
        union
        select wp.parent_wo_id from wo_parts wp where wp.child_wo_id = line.id and wp.plant_id = ${plantId}
      ) src on src.id is not null
      where line.depth < 8
    )
    select m.id, m.created_at::text as created_at, m.summary, w.wo_no, n.display_name as actor
    from movements m
    join work_orders w on w.id = m.work_order_id
    left join people_names n on n.user_id = m.actor_id
    where m.plant_id = ${plantId} and m.kind = 'scrap' and m.undone_at is null
      and m.work_order_id in (select id from line)
    order by m.created_at desc
    limit 200
  `;
  const out: ScrapEntry[] = [];
  for (const r of rows) {
    const parsed = parseScrapSummary(r.summary);
    if (!parsed) continue;
    out.push({ id: r.id, at: r.created_at, woNo: r.wo_no, actor: r.actor ?? "", ...parsed });
  }
  return out;
}
