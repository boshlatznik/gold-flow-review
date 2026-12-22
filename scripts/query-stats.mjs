#!/usr/bin/env node
/**
 * Top queries by total time from pg_stat_statements (spec 05A). READ ONLY.
 *   DATABASE_URL=… node scripts/query-stats.mjs
 * The nightly snapshot (src/lib/mes/query-stats.server.ts) stores the same rows in query_stats_snapshots.
 */
import pg from "pg";
import { readConnection } from "./read-connection.mjs";
import { HAS_EXTENSION_SQL, QUERY_STATS_SQL } from "./query-stats-sql.mjs";

const url = readConnection(process.env).url;
if (!url) {
  console.error("DATABASE_URL_READONLY / DATABASE_URL is not set");
  process.exit(1);
}
const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  await client.query("BEGIN READ ONLY");
  if ((await client.query(HAS_EXTENSION_SQL)).rowCount === 0) {
    console.log("pg_stat_statements is not installed in this database");
  } else {
    for (const r of (await client.query(QUERY_STATS_SQL)).rows) {
      console.log(`${String(r.total_ms).padStart(12)} ms  ${String(r.calls).padStart(9)} calls  ${String(r.mean_ms).padStart(8)} ms/call  ${r.query.replace(/\s+/g, " ")}`);
    }
  }
  await client.query("ROLLBACK");
} finally {
  await client.end();
}
