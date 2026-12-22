/**
 * The heaviest database queries, for /ops (audit 2026-12, PR-4: "measure before indexing"). The nightly snapshot stores the top 30
 * statements of pg_stat_statements (query-stats.server.ts); this ranks the newest one and compares each query's mean time with the
 * snapshot of about a week before. Totals are not compared: the counters reset whenever Neon suspends, so only the mean is comparable.
 * Pure: no database, no React.
 */
export type StatRow = { queryid: string; calls: number; total_ms: number; mean_ms: number; rows: number; blks_read: number; query: string };

export type QueryStatView = {
  queryid: string;
  query: string;
  calls: number;
  totalMs: number;
  meanMs: number;
  rows: number;
  /** the same query's mean a week before, when that snapshot had it */
  prevMeanMs: number | null;
  /** mean now vs then, in whole percent (+ slower, - faster) */
  changePct: number | null;
};

export type QueryStats = { at: string; previousAt: string | null; rows: QueryStatView[] };

export const QUERY_STATS_SHOW = 15;

const num = (v: unknown) => (typeof v === "number" ? v : Number(v)) || 0;

export function topQueries(latest: StatRow[], previous: StatRow[] | null, n = QUERY_STATS_SHOW): QueryStatView[] {
  const before = new Map((previous ?? []).map((r) => [String(r.queryid), num(r.mean_ms)]));
  return [...latest]
    .sort((a, b) => num(b.total_ms) - num(a.total_ms))
    .slice(0, n)
    .map((r) => {
      const meanMs = num(r.mean_ms);
      const prev = before.get(String(r.queryid));
      const prevMeanMs = prev === undefined ? null : prev;
      const changePct = prevMeanMs && prevMeanMs > 0 ? Math.round(((meanMs - prevMeanMs) / prevMeanMs) * 100) : null;
      return { queryid: String(r.queryid), query: String(r.query ?? ""), calls: num(r.calls), totalMs: num(r.total_ms), meanMs, rows: num(r.rows), prevMeanMs, changePct };
    });
}
