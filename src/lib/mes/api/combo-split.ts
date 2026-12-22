/**
 * פיצול קומבינציה לבנים: משותף לסיום השטאנץ (station), למשטח שיוצא מהשטאנץ (pallet-api) ולביטול (inquiry).
 * • releaseSplit: הבנים יוצאים לרצפה בניתוב שלהם.
 * • holdSplit: הבנים חוזרים להמתנה לפיצול.
 */
import { getSql, type Sql } from "@/lib/db";
import { centerName } from "@/lib/mes/catalog";
import { parseAfter } from "./core";
import { captureSnap, writeMovement } from "./movements";

/**
 * אחרי השטאנץ של פקע מאוחדת: כל פקע בן משתחררת לרצפה עם הניתוב שלה (או זה שנבחר למאוחדת אחרי השטאנץ),
 * ובתנועות שלה נרשם שהיא נפתחה מהפקע המאוחדת.
 */
export async function releaseSplit(
  plantId: string,
  actorId: string,
  parent: { id: string; woNo: string; combCode: string },
  fallback: string[],
  sql: Sql,
): Promise<{ woNo: string; route: string[] }[]> {
  const parts = await sql<{ child_wo_id: string | null; after_route: string }>`
    select child_wo_id, after_route from wo_parts where parent_wo_id = ${parent.id} and plant_id = ${plantId}
  `;
  const released: { woNo: string; route: string[] }[] = [];
  for (const part of parts) {
    if (!part.child_wo_id) continue;
    const own = parseAfter(part.after_route);
    const after = own.length ? own : fallback;
    if (after.length === 0) continue;
    const existing = await sql<{ status: string }>`
      select status from work_orders where id = ${part.child_wo_id} and plant_id = ${plantId}
    `;
    if (existing[0]?.status === "released" || existing[0]?.status === "done") continue;
    await sql`delete from route_steps where work_order_id = ${part.child_wo_id}`;
    for (let i = 0; i < after.length; i++) {
      await sql`
        insert into route_steps (id, work_order_id, seq, center_id, status)
        values (
          ${crypto.randomUUID()}, ${part.child_wo_id}, ${i + 1}, ${after[i]},
          ${i === 0 ? "active" : "pending"}
        )
      `;
    }
    const child = await sql<{ wo_no: string }>`
      update work_orders set status = 'released' where id = ${part.child_wo_id} and plant_id = ${plantId} returning wo_no
    `;
    const woNo = child[0]?.wo_no ?? "";
    const snap = await captureSnap(plantId, part.child_wo_id, sql);
    await writeMovement(
      plantId,
      part.child_wo_id,
      actorId,
      "split",
      `נפתחה מהפקע המאוחדת ${parent.woNo}${parent.combCode ? ` (${parent.combCode})` : ""} אחרי השטאנץ · ניתוב: ${after.map((id) => centerName(id)).join(" ← ")}`,
      snap,
      sql,
    );
    released.push({ woNo, route: after });
  }
  return released;
}

/**
 * משטח של גיליון שנסגר לפני השטאנץ, כי מה שנשאר בו נפסל (בעלים 9.11, 191504C/1: 2,650 יצאו, 50 פחת, ולכל בן נשארו 46 "ממתינה לפיצול" של גיליון סגור):
 * מה שנשאר בתת־פק״עות של הבנים הוא החלק היחסי של הפחת, ואין ממנו גיליון שיצא. נסגרות על 0. הבן הראשי (בלי "/") לא נוגעים: בו ההזמנה עצמה.
 * מחזיר את מה שנדרש לביטול (restoreComboParts).
 */
export async function closeLeftoverShares(sql: Sql, plantId: string, sheetId: string) {
  const kids = await sql<{ part_id: string; part_qty: number; id: string; qty: number; gross_qty: number; linked: string }>`
    select p.id as part_id, p.qty as part_qty, w.id, w.qty, w.gross_qty, w.linked
    from wo_parts p join work_orders w on w.id = p.child_wo_id
    where p.parent_wo_id = ${sheetId} and w.plant_id = ${plantId} and w.status = 'held' and w.wo_no like '%/%'
  `;
  for (const k of kids) {
    await sql`update work_orders set qty = 0, gross_qty = 0, status = 'done' where id = ${k.id} and plant_id = ${plantId}`;
    await sql`update wo_parts set qty = 0 where id = ${k.part_id} and plant_id = ${plantId}`;
  }
  return kids.map((k) => ({ partId: k.part_id, childId: k.id, subId: null, share: 0, childQty: Number(k.qty), childGross: Number(k.gross_qty), linked: k.linked, partQty: Number(k.part_qty), heldAgain: true }));
}

export async function holdSplit(plantId: string, parentId: string, tx?: Sql) {
  const sql = tx ?? (await getSql());
  const parts = await sql<{ child_wo_id: string | null }>`
    select child_wo_id from wo_parts where parent_wo_id = ${parentId} and plant_id = ${plantId}
  `;
  for (const part of parts) {
    if (!part.child_wo_id) continue;
    await sql`delete from runs where work_order_id = ${part.child_wo_id} and plant_id = ${plantId}`;
    await sql`delete from route_steps where work_order_id = ${part.child_wo_id}`;
    await sql`
      update work_orders set status = 'held'
      where id = ${part.child_wo_id} and plant_id = ${plantId} and status <> 'done'
    `;
    // ביטול סיום השטאנץ: גם רישום "נפתחה מהפקע המאוחדת" בבן מתבטל
    await sql`
      update movements set undone_at = now()
      where work_order_id = ${part.child_wo_id} and plant_id = ${plantId} and kind = 'split' and undone_at is null
    `;
  }
}
