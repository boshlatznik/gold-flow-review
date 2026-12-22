/**
 * מחסן סופרמרקט: מזהי פקעות/משטחים של הזמנות "stock" שאינם בשטח היום־יומי (אין משיכה פתוחה למשטח עצמו).
 * התנאי הוא DAY_TO_DAY_SQL, הנוסח היחיד (rules/supply-mode.ts). משמש את לוח הסיכון ואת מונה "ממתינות למשלוח" בתרשים.
 */
import { type Sql } from "@/lib/db";
import { DAY_TO_DAY_SQL } from "@/lib/mes/rules/supply-mode";

export async function offFieldWoIds(sql: Sql, plantId: string): Promise<Set<string>> {
  const rows = await sql.query<{ id: string }>(
    `select w.id from work_orders w join orders o on o.id = w.order_id
     where w.plant_id = $1 and w.status in ('draft', 'released', 'held') and o.supply_mode = 'stock' and not ${DAY_TO_DAY_SQL}`,
    [plantId],
  );
  return new Set(rows.map((r) => r.id));
}
