// /ops (audit 2026-12, PR-4): the heaviest queries from the nightly pg_stat_statements snapshot, ranked, with the mean compared to a
// week before — for the owner only (they are every plant's), read-only. The db-read file for index use runs as one plain read.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as opsApi from "@/modules/ops_center/api";
import { topQueries, QUERY_STATS_SHOW, type StatRow } from "@/lib/mes/rules/query-stats";
import { checkStatement } from "../../scripts/db-read.mjs";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const row = (id: string, total: number, mean: number, calls = 10): StatRow => ({ queryid: id, calls, total_ms: total, mean_ms: mean, rows: 1, blks_read: 0, query: `select ${id} from t where id = $1` });

test("rules: ranked by total time, at most 15, with the mean's change vs a week before only where that snapshot had the query", () => {
  const latest = [row("a", 100, 1), row("b", 900, 30), row("c", 500, 5), ...Array.from({ length: 20 }, (_, i) => row(`z${i}`, 1, 1))];
  const previous = [row("b", 400, 20), row("c", 300, 10), row("x", 999, 0)];
  const top = topQueries(latest, previous);
  assert.equal(top.length, QUERY_STATS_SHOW);
  assert.deepEqual(top.slice(0, 3).map((r) => r.queryid), ["b", "c", "a"]);
  assert.deepEqual(top.slice(0, 3).map((r) => r.changePct), [50, -50, null], "slower +50%, faster -50%, new: none");
  assert.equal(top[0]!.prevMeanMs, 20);
  assert.deepEqual(topQueries([row("q", 1, 3)], [row("q", 1, 0)]).map((r) => r.changePct), [null], "no division by a zero mean");
  assert.deepEqual(topQueries([], null), []);
});

async function plant(name: string) {
  const uid = `qs-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const plantId = must(await api.bootstrap({ plantName: name })).plantId as string;
  return { uid, plantId };
}

test("the owner sees the newest snapshot ranked and compared with the one a week before; an administrator does not; none yet is null", async () => {
  const { uid, plantId } = await plant("מפעל שאילתות");
  await raw(`delete from query_stats_snapshots`);
  assert.equal(must(await opsApi.getQueryStats()), null, "no snapshot stored yet");

  await raw(`insert into query_stats_snapshots (at, payload) values (now() - interval '8 days', $1::jsonb)`, [JSON.stringify([row("b", 400, 20)])]);
  await raw(`insert into query_stats_snapshots (at, payload) values (now() - interval '1 day', $1::jsonb)`, [JSON.stringify([row("b", 50, 99)])]);
  await raw(`insert into query_stats_snapshots (at, payload) values (now(), $1::jsonb)`, [JSON.stringify([row("a", 100, 1), row("b", 900, 30)])]);
  const s = must(await opsApi.getQueryStats())!;
  assert.deepEqual(s.rows.map((r) => [r.queryid, r.changePct]), [["b", 50], ["a", null]], "compared with the snapshot of 8 days ago, not yesterday's");
  assert.ok(s.previousAt && new Date(s.at).getTime() - new Date(s.previousAt).getTime() >= 6 * 86400_000);

  // a second manager with the administration role only: /ops opens for them, the database-wide queries do not
  const admin = `qs-adm-${crypto.randomUUID().slice(0, 6)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'אדמיניסטרציה', $2, true)`, [admin, `${admin}@t.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles) values ($1, $2, 'אדמיניסטרציה', 'manager', 'admin')`, [admin, plantId]);
  asUser(admin);
  assert.ok(must(await (opsApi.getOpsCenter as unknown as () => Promise<R<unknown>>)()), "the administrator opens /ops");
  const refused = await opsApi.getQueryStats();
  assert.equal(refused.ok, false, "but not the queries of every plant");
  asUser(uid);
});

test("the index-use file for the db-read workflow is one plain read, and it runs", async () => {
  const sql = readFileSync("scripts/db-read/index-usage.sql", "utf8");
  assert.equal(checkStatement(sql).ok, true, JSON.stringify(checkStatement(sql)));
  const rows = (await raw(`select * from (${sql.replace(/;\s*$/, "")}) q limit 500`)) as { kind: string; table_name: string }[];
  assert.ok(rows.some((r) => r.kind === "table" && r.table_name === "work_orders"), "the hot tables are listed");
  assert.ok(rows.some((r) => r.kind === "index" && r.table_name === "work_orders"), "with their indexes");
});
