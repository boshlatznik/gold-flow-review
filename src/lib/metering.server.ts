/**
 * מדידת השימוש לכל מפעל (מיגרציה 0361, כללים ב־mes/rules/cost.ts). כל מופע של השרת צובר בזיכרון — בקשות, זמן פונקציה, שאילתות
 * וזמן מסד (מההיקף של הבקשה, lib/db-scope.ts), טוקנים של AI, מיילים, בתים ל־Blob — וכותב לטבלה בפקודה אחת לכל היותר פעם בחצי
 * דקה (אחרי התשובה, waitUntil). לא כותב בכל בקשה: כל קריאה לשרת נספרת (Hobby / Neon). METERING=off — כבוי.
 * תקלה בכתיבה (למשל לפני שהמיגרציה רצה) לא נוגעת בבקשה: הצבירה נזרקת, הודעה אחת ביומן.
 */
import { getSql } from "@/lib/db";
import { asPlatform, currentScope, type DbScope } from "@/lib/db-scope";
import { israelDay } from "@/lib/mes/rules/cost";

const FLUSH_MS = 30_000;
const FLUSH_SIZE = 200;

const g = globalThis as typeof globalThis & {
  __gfMeter__?: { buf: Map<string, number>; last: number; warned: boolean; flushing: Promise<void> | null };
  __gfMeterAi__?: (prompt: number, completion: number) => void;
};
const state = (g.__gfMeter__ ??= { buf: new Map(), last: Date.now(), warned: false, flushing: null });

export function meteringOn(env: Record<string, string | undefined> = process.env): boolean {
  return env.METERING?.trim().toLowerCase() !== "off";
}

/** מפעל להיקף: לא ידוע / סתירה — '' (פלטפורמה) */
function plantOf(scope: DbScope | undefined): string {
  const id = scope?.plantId ?? "";
  return id === "-conflict-" ? "" : id;
}

export function meterAdd(plantId: string, metric: string, qty: number, day: string = israelDay()): void {
  if (!meteringOn() || !Number.isFinite(qty) || qty === 0) return;
  const key = `${plantId}\u0001${day}\u0001${metric}`;
  state.buf.set(key, (state.buf.get(key) ?? 0) + qty);
}

/** למפעל של הבקשה הנוכחית */
export function meterHere(metric: string, qty: number): void {
  meterAdd(plantOf(currentScope()), metric, qty);
}

// הקריאה ל־AI (ai/usage.ts parseUsage) מדווחת לכאן בלי לייבא שרת
g.__gfMeterAi__ = (prompt, completion) => {
  meterHere("ai_calls", 1);
  meterHere("ai_in_tokens", prompt);
  meterHere("ai_out_tokens", completion);
};

/** סוף בקשה: בקשה אחת, זמן הפונקציה, השאילתות וזמן המסד שלה */
export function recordRequest(scope: DbScope, ms: number): void {
  const plant = plantOf(scope);
  meterAdd(plant, "requests", 1);
  meterAdd(plant, "fn_ms", Math.max(0, Math.round(ms)));
  if (scope.queries) meterAdd(plant, "db_queries", scope.queries);
  if (scope.dbMs) meterAdd(plant, "db_ms", Math.round(scope.dbMs));
}

/** הצבירה לטבלה בפקודה אחת (מוסיף לקיים; db_bytes מחליף). בלי RLS ובלי מדידה של עצמה */
export async function flushUsage(): Promise<void> {
  if (state.flushing) return state.flushing;
  if (!state.buf.size) return;
  const take = [...state.buf.entries()];
  state.buf.clear();
  state.last = Date.now();
  state.flushing = asPlatform(async () => {
    const plants: string[] = [];
    const days: string[] = [];
    const metrics: string[] = [];
    const qtys: number[] = [];
    for (const [key, qty] of take) {
      const [p, d, m] = key.split("\u0001") as [string, string, string];
      plants.push(p);
      days.push(d);
      metrics.push(m);
      qtys.push(qty);
    }
    const sql = await getSql();
    await sql`
      insert into plant_usage_daily (plant_id, day, metric, qty)
      select * from unnest(${plants}::text[], ${days}::date[], ${metrics}::text[], ${qtys}::numeric[])
      on conflict (plant_id, day, metric) do update
        set qty = case when excluded.metric = 'db_bytes' then excluded.qty else plant_usage_daily.qty + excluded.qty end, updated_at = now()
    `;
  })
    .catch((e) => {
      if (!state.warned) console.error("[metering] flush failed, usage dropped:", e instanceof Error ? e.message : e);
      state.warned = true;
    })
    .finally(() => {
      state.flushing = null;
    });
  return state.flushing;
}

/** אחרי בקשה: כותב רק כשעברה חצי דקה או שהצטבר הרבה, אחרי התשובה (waitUntil) */
export async function maybeFlush(): Promise<void> {
  if (!state.buf.size || (Date.now() - state.last < FLUSH_MS && state.buf.size < FLUSH_SIZE)) return;
  const run = flushUsage();
  try {
    const { waitUntil } = await import("@vercel/functions");
    waitUntil(run);
  } catch {
    await run;
  }
}
