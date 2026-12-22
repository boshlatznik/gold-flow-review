/**
 * צילום לילי של pg_stat_statements (מפרט 05A): 30 השאילתות הכבדות לפי זמן כולל, ל־query_stats_snapshots. הספירה יושבת בזיכרון
 * של שרת המסד ומתאפסת כש־Neon נרדם, ולכן הצילום רץ ב־cron הלילי (22:45 בישראל, בשעות העבודה) ולא אחרי הלילה.
 * בלי התוסף (PGlite, מסד בלי O9) — מדלג. לא זורק: לוח הבקרה הלילי לא נעצר בגללו. נשמר 60 יום.
 */
import type { Sql } from "@/lib/db";
import { topQueries, type QueryStats, type StatRow } from "@/lib/mes/rules/query-stats";
import { HAS_EXTENSION_SQL, QUERY_STATS_SQL } from "../../../scripts/query-stats-sql.mjs";

export const QUERY_STATS_KEEP_DAYS = 60;

export type QueryStat = { queryid: string; calls: number; total_ms: number; mean_ms: number; rows: number; blks_read: number; query: string };

export async function snapshotQueryStats(sql: Sql): Promise<{ stored: number } | { skipped: string }> {
  try {
    if ((await sql.query(HAS_EXTENSION_SQL)).length === 0) return { skipped: "pg_stat_statements is not installed" };
    const rows = await sql.query<QueryStat>(QUERY_STATS_SQL);
    if (rows.length === 0) return { skipped: "no statements recorded" };
    await sql`insert into query_stats_snapshots (payload) values (${JSON.stringify(rows)}::jsonb)`;
    await sql`delete from query_stats_snapshots where at < now() - (${QUERY_STATS_KEEP_DAYS}::int * interval '1 day')`;
    return { stored: rows.length };
  } catch (e) {
    return { skipped: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * /ops (audit PR-4): the newest snapshot ranked, with each query's mean compared to the snapshot of about a week before. Null when the
 * nightly job has never stored one (PGlite, or pg_stat_statements not installed). Two small reads on the (at desc) index.
 */
export async function latestQueryStats(sql: Sql): Promise<QueryStats | null> {
  const [last] = await sql<{ at: string; payload: StatRow[] }>`select at::text as at, payload from query_stats_snapshots order by at desc limit 1`;
  if (!last) return null;
  const [prev] = await sql<{ at: string; payload: StatRow[] }>`
    select at::text as at, payload from query_stats_snapshots where at <= ${last.at}::timestamptz - interval '6 days' order by at desc limit 1`;
  return { at: last.at, previousAt: prev?.at ?? null, rows: topQueries(last.payload ?? [], prev?.payload ?? null) };
}
