// The one query behind the nightly pg_stat_statements snapshot (spec 05A) and scripts/query-stats.mjs. Read only.
// pg_stat_statements stores the statement with constants replaced by $1, $2…, so no customer data is in `query`.
// Counters live in the compute's memory and reset when Neon suspends: the snapshot runs at 20:45 UTC, in work time, before the idle night.

export const QUERY_STATS_LIMIT = 30;

export const QUERY_STATS_SQL = `
  select queryid::text as queryid,
         calls::bigint as calls,
         round(total_exec_time::numeric, 1)::float8 as total_ms,
         round(mean_exec_time::numeric, 2)::float8 as mean_ms,
         rows::bigint as rows,
         shared_blks_read::bigint as blks_read,
         left(query, 300) as query
  from pg_stat_statements
  where dbid = (select oid from pg_database where datname = current_database())
  order by total_exec_time desc
  limit ${QUERY_STATS_LIMIT}
`;

export const HAS_EXTENSION_SQL = "select 1 as ok from pg_extension where extname = 'pg_stat_statements'";
