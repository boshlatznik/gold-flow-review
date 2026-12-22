/**
 * בנים של קומבינציה הולכים אחרי האב: לתחנה שאין לבן בה מאפיינים משלו — מאפייני האב (הקומבינציה).
 * כמו במערכת הישנה, שבה אין מאפיינים נפרדים לבנים. בן עם מאפיינים משלו (רק בחדשה) — שלו.
 * גם תת־פק״ע של משטח של בן (אותה הזמנה) מקבלת מהאב.
 *
 * לא עושה: לא כותב לבן — רק מה שמוצג (הוראות, תחנה, שאילתא). שמירה בתחנה של הבן — נשמרת לבן.
 */
import type { Sql } from "@/lib/db";

type Traits = Record<string, Record<string, unknown>>;

function read(raw: string | null | undefined): Traits {
  try {
    const parsed = JSON.parse(raw || "{}") as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Traits) : {};
  } catch {
    return {};
  }
}

const filled = (center: Record<string, unknown> | undefined) =>
  Boolean(center) && Object.values(center!).some((v) => (typeof v === "string" ? v.trim() !== "" : v != null));

/** מיזוג טהור: לכל תחנה שאין לבן בה ערך — של האב */
export function mergeParentTraits(own: string | null | undefined, parent: string | null | undefined): string {
  const mine = read(own);
  const dad = read(parent);
  let changed = false;
  for (const [center, values] of Object.entries(dad)) {
    if (!filled(values) || filled(mine[center])) continue;
    mine[center] = values;
    changed = true;
  }
  return changed ? JSON.stringify(mine) : own || "{}";
}

/** מאפייני הבן כמו שמוצגים: שלו, ומה שחסר — מהאב (הקומבינציה האחרונה שהוא חלק בה) */
export async function traitsWithParent(sql: Sql, woId: string, own: string | null): Promise<string> {
  const parent = (await sql<{ center_traits: string | null }>`
    select po.center_traits
    from work_orders w
    join wo_parts p on p.order_id = w.order_id
    join work_orders pw on pw.id = p.parent_wo_id
    join orders po on po.id = pw.order_id
    where w.id = ${woId} and p.plant_id = w.plant_id and pw.plant_id = w.plant_id and po.plant_id = w.plant_id
      and pw.order_id <> w.order_id and pw.status <> 'cancelled'
    order by pw.created_at desc
    limit 1
  `)[0];
  return parent ? mergeParentTraits(own, parent.center_traits) : own || "{}";
}
