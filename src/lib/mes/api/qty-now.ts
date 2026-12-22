/**
 * הכמות של פקע ביחידה של עכשיו, לכל מי שמחשב ממנה גיליונות או יחידות בשרת (הדף הטכני, שורת קבלן משנה).
 * qty_in_sheets נשאר דלוק אחרי השטאנץ, אבל שם הכמות כבר נכתבה ביחידות (api/station.ts). אותו כלל כמו כרטיס הפקע (jobQtyUnit).
 *
 * לא עושה: לא כותב כלום.
 */
import type { Sql } from "@/lib/db";
import { centerName, type WoDetail } from "@/lib/mes/catalog";
import { movedByStation } from "@/lib/mes/rules/legacy-moves";
import { splitStepOf } from "@/lib/mes/rules/rework";
import { asOfNow } from "@/lib/mes/rules/tech-sheet";

/**
 * מה דווח בשלב הפיצול (השטאנץ), כמו בכרטיס הפקע (api/lookup.ts): ריצות, משטחים שיצאו ממנו, או העברה בישנה.
 * לפי זה asOfNow יודע אם הכמות כבר ביחידות.
 */
export async function dieReports(sql: Sql, plantId: string, wo: Pick<WoDetail, "id" | "steps">): Promise<{ seq: number; good: number; scrap: number; fromOld?: boolean }[]> {
  const die = splitStepOf(wo.steps);
  if (!die || die.status !== "done") return [];
  const r = (
    await sql<{ good: number; scrap: number; out: number }>`
      select coalesce((select sum(r1.good_qty) from runs r1 where r1.work_order_id = ${wo.id} and r1.plant_id = ${plantId} and r1.step_id = ${die.id}), 0)::int as good,
             coalesce((select sum(r2.scrap_qty) from runs r2 where r2.work_order_id = ${wo.id} and r2.plant_id = ${plantId} and r2.step_id = ${die.id}), 0)::int as scrap,
             coalesce((select sum(coalesce(p.own_qty, p.qty)) from pallets p where p.source_wo_id = ${wo.id} and p.plant_id = ${plantId} and p.kind = 'split' and p.from_stock = 0 and p.from_center = ${die.centerId}), 0)::int as out
    `
  )[0];
  const good = Number(r?.good ?? 0) + Number(r?.out ?? 0);
  const scrap = Number(r?.scrap ?? 0);
  if (good > 0 || scrap > 0) return [{ seq: die.seq, good, scrap }];
  const old = await sql<{ summary: string }>`
    select summary from movements
    where work_order_id = ${wo.id} and plant_id = ${plantId} and kind = 'legacy' and undone_at is null and summary like 'העברה:%'
  `;
  const moved = movedByStation(old.map((m) => m.summary)).get(centerName(die.centerId)) ?? 0;
  return moved ? [{ seq: die.seq, good: moved, scrap: 0, fromOld: true }] : [];
}

/** הפקע ביחידה של עכשיו: אחרי הפיצול הכמות כבר ביחידות גם כשהסימון בגיליונות נשאר דלוק */
export async function nowWo(sql: Sql, plantId: string, wo: WoDetail): Promise<WoDetail> {
  return wo.qtyInSheets ? asOfNow(wo, await dieReports(sql, plantId, wo)) : wo;
}
