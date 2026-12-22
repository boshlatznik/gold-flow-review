// בבדיקות שלא עוסקות במבלטים: לכל הזמנה בלי DOT — DOT משלה, כדי שהשטאנץ לא ייעצר ב"ממתין למבלט", ומיקום במחסן, כדי שלא ייעצר ב"איפה נשמר המבלט".
import { raw } from "@/lib/db";
import { dotKey } from "@/lib/mes/rules/dies";

export async function giveDots() {
  const rows = (await raw(`select id, plant_id, center_traits from orders`)) as { id: string; plant_id: string; center_traits: string | null }[];
  for (const r of rows) {
    let t: Record<string, Record<string, unknown>> = {};
    try {
      t = JSON.parse(r.center_traits || "{}");
    } catch {
      t = {};
    }
    if (t.die?.dot) continue;
    const dot = `T-${r.id.slice(0, 8)}`;
    t.die = { ...(t.die ?? {}), dot };
    await raw(`insert into dies (id, plant_id, dot, dot_key, status, location) values ($1, $2, $3, $4, 'stock', 'מדף בדיקה') on conflict (plant_id, dot_key) do nothing`, [crypto.randomUUID(), r.plant_id, dot, dotKey(dot)]);
    await raw(`update orders set center_traits = $2 where id = $1`, [r.id, JSON.stringify(t)]);
  }
}

/**
 * The plant keeps a die store, as אות הזהב does: one die record (any DOT). The DOT gate at the die applies only then (dieProblem,
 * usesDieStore; a new core-only plant with no die record isn't stopped — _test/db/core-only-sim.test.ts)
 */
export async function keepDieStore(plantId: string) {
  const dot = `STORE-${plantId.slice(0, 6)}`;
  await raw(`insert into dies (id, plant_id, dot, dot_key, status, location) values ($1, $2, $3, $4, 'stock', 'מדף') on conflict (plant_id, dot_key) do nothing`, [crypto.randomUUID(), plantId, dot, dotKey(dot)]);
}

/** The plant works with Hashavshevet, as אות הזהב does: a key for the agent (plantUsesHash). Without it the note screen shows nothing of it */
export async function connectHash(plantId: string) {
  await raw(`insert into hash_sync (plant_id, token_hash) values ($1, $2) on conflict do nothing`, [plantId, `h-${crypto.randomUUID()}`]);
}
