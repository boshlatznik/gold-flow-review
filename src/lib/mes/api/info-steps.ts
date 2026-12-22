/**
 * תחנות אינפורמטיביות (נייר): מופיעות בניתוב, אבל פקע לא עוצרת בהן — כשהן הופכות לשלב הפעיל ברצפה, הן נסגרות והפקע עוברת לשלב הבא.
 * רק בפקע שברצפה (לא טיוטה, לא סגורה), ורק כשאין בתחנה ריצה פתוחה.
 *
 * לא עושה: לא רושם תנועה (הפעולה שגרמה למעבר רושמת את שלה), לא נוגע בפקע שלא ברצפה.
 */
import type { Sql } from "@/lib/db";
import { kindOfCenter } from "@/lib/mes/catalog";
import { centersOfKind, kindOfStage } from "@/lib/mes/plant-stages";

/** תחנות אינפורמטיביות לפי סוג התחנה (kind = info, migration 0353): הנייר המובנה, וכל תחנה שהמפעל סימן כך */
export async function infoCenters(sql: Sql, plantId: string): Promise<string[]> {
  return centersOfKind(plantId, "info", sql);
}

/** התחנה הראשונה שבה הפקע תופיע אחרי השחרור — לא תחנה אינפורמטיבית שמדלגים עליה (נייר). "" — אין תחנה כזו. בדפדפן: הסוג מרשימת המפעל */
export function firstFloorCenter(centers: readonly string[], isInfo: (id: string) => boolean = (id) => kindOfCenter(id) === "info"): { center: string; skipped: string[] } {
  const at = centers.findIndex((c) => !isInfo(c));
  return at < 0 ? { center: "", skipped: [...centers] } : { center: centers[at]!, skipped: centers.slice(0, at) };
}

/** טיוטה שיובאה מהישנה: כל השלבים ממתינים (legacy/steps). בשחרור השלב הראשון נפתח, אחרת הפקע ברצפה ובשום תור */
export async function openFirstStep(sql: Sql, woId: string): Promise<void> {
  await sql`
    update route_steps set status = 'active'
    where id = (select id from route_steps where work_order_id = ${woId} order by seq limit 1)
      and not exists (select 1 from route_steps where work_order_id = ${woId} and status <> 'pending')
  `;
}

/** מקדם את הפקע מעבר לתחנות אינפורמטיביות. מחזיר כמה שלבים דולגו */
export async function skipInfoSteps(sql: Sql, woId: string): Promise<number> {
  let skipped = 0;
  for (let guard = 0; guard < 20; guard++) {
    const active = (await sql<{ id: string; seq: number; center_id: string; wo_status: string; open_runs: number; plant_id: string }>`
      select s.id, s.seq, s.center_id, w.status as wo_status, w.plant_id,
             (select count(*) from runs r where r.step_id = s.id and r.phase <> 'done') as open_runs
      from route_steps s join work_orders w on w.id = s.work_order_id
      where s.work_order_id = ${woId} and s.status = 'active'
      order by s.seq limit 1
    `)[0];
    if (!active || (await kindOfStage(active.plant_id, active.center_id, sql)) !== "info") break;
    if (active.wo_status === "draft" || active.wo_status === "done" || Number(active.open_runs) > 0) break;
    const next = (await sql<{ id: string }>`
      select id from route_steps where work_order_id = ${woId} and status = 'pending' and seq > ${active.seq} order by seq limit 1
    `)[0];
    if (!next) break;
    await sql`update route_steps set status = 'done' where id = ${active.id} and status = 'active'`;
    await sql`update route_steps set status = 'active' where id = ${next.id}`;
    skipped++;
  }
  return skipped;
}
