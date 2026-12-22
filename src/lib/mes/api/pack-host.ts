/**
 * התחנה שמחזיקה את מאפייני האריזה של פקע (rules/pack-host.ts), עם מה שרק המסד יודע:
 * • צד ב׳ ואיחוד: לפי הפקע עצמה.
 * • תת־פקע שיצאה אחרי האריזה (הדפסה ← אריזה ← הצמדה: משטח שיצא מאריזה): תחנת אריזה פעילה או שבוצעה אצל פקע שממנה היא יצאה — כבר נארזה.
 *   אריזה שרק ממתינה אצל האב, או אצל משטח אחר שיצא מאותה פקע, לא נחשבת (בעלים 9.11, 192893/1: משטח ראשון יצא לאריזה, אחר כך הניתוב שונה להדבקה ← ממתין למשלוח).
 * • מפעל שהסיר את כל שדות האריזה: אין מה להציג.
 *
 * seq: המעבר האחרון של התחנה בניתוב. מעבר קודם של אותה תחנה (חיתוך ← הדפסה ← חיתוך) עוד לא אורז. 0 — התחנה בהמשך של איחוד.
 * לא עושה: לא כותב.
 */
import type { Sql } from "@/lib/db";
import { parseAfter } from "./core";
import { plantTraitFields } from "./trait-fields";
import { packHost } from "@/lib/mes/rules/pack-host";
import { legacySideBase, sideBShips, sideOf, TWO_SIDED } from "@/lib/mes/rules/two-sided";

export type PackHostStep = { center: string; seq: number };

export async function jobPackHost(sql: Sql, plantId: string, woId: string): Promise<PackHostStep> {
  const none = { center: "", seq: 0 };
  const wo = (
    await sql<{ wo_no: string; job_type: string | null; sheet_ups: number; after_route: string | null; order_id: string; item_code: string; description: string; legacy_no: string | null }>`
      select w.wo_no, w.job_type, w.legacy_no, w.sheet_ups, w.after_route, w.order_id, o.item_code, o.description
      from work_orders w join orders o on o.id = w.order_id
      where w.id = ${woId} and w.plant_id = ${plantId}
    `
  )[0];
  if (!wo) return none;
  const route = await sql<{ center_id: string; seq: number }>`select center_id, seq from route_steps where work_order_id = ${woId} order by seq`;
  const side = sideOf({ woNo: wo.wo_no, itemCode: wo.item_code, description: wo.description, jobType: wo.job_type });
  // צד ב׳ מהישנה בלי סימון, גם 82741CD וגם משטח שלו (191622D/2)
  const oldSideB = wo.job_type === TWO_SIDED && Boolean(legacySideBase(wo.wo_no.replace(/\/\d+$/, "")));
  // צד B שנבחר להישלח ללקוח (ממתין למשלוח בניתוב) הוא פקע גמורה משלו: אורז כמו כל פקע
  // צד ב׳ מהישנה בלי סימון — תמיד מצטרף לצד א׳ (הניתוב שלו הועתק משם)
  const joinsA = (side === "b" || oldSideB) && !sideBShips(route.map((s) => s.center_id), Boolean(wo.legacy_no) || side !== "b");
  const center = packHost(route.map((s) => s.center_id), parseAfter(wo.after_route ?? ""), { sideB: joinsA, combo: Number(wo.sheet_ups) > 0 });
  if (!center) return none;
  // הפקעות שממנה יצאה: 192893/1/2 ← 192893/1 ← 192893
  const upstream = [...wo.wo_no.matchAll(/\/\d+/g)].map((m) => wo.wo_no.slice(0, m.index));
  if (upstream.length) {
    const packed = await sql`
      select 1 from route_steps s join work_orders x on x.id = s.work_order_id
      where x.plant_id = ${plantId} and x.order_id = ${wo.order_id} and x.wo_no = any(${upstream}) and x.status <> 'cancelled' and s.center_id = 'pack' and s.status in ('active', 'done') limit 1
    `;
    if (packed.length) return none;
  }
  if (!(await plantTraitFields(sql, plantId)).pack?.length) return none;
  const seq = route.filter((s) => s.center_id === center).reduce((last, s) => Math.max(last, Number(s.seq)), 0);
  return { center, seq };
}
