// Multi-plant push (8.12.2026): every SQL statement on a plant-scoped table is bound to the caller's plant, or reviewed with a reason
// (scripts/plant-scope-audit.mjs, scripts/plant-scope-allow.json). New code without scoping fails here.
import assert from "node:assert/strict";
import { test } from "node:test";
import { analyseSql, audit, auditSource, keyOf, loadAllow, plantTablesFrom, repoPlantTables } from "./plant-scope-audit.mjs";

const TABLES = new Set(["work_orders", "orders", "customers", "pallets", "people_names"]);

test("the repo: no statement on a plant-scoped table is unscoped and unreviewed, and the allow-list has no stale entry", () => {
  const { findings, fix, stale } = audit();
  assert.ok(findings.length > 4000, `found ${findings.length} plant-table uses: the scan works`);
  assert.deepEqual(
    fix.map((f) => `${f.file}:${f.line} ${f.fn} ${f.table}: ${f.why}`),
    [],
    "add the plant condition at the source (alias.plant_id = member.plantId), or a reviewed reason in scripts/plant-scope-allow.json",
  );
  assert.deepEqual(stale, [], "remove allow-list entries that match nothing any more");
});

test("every allow-list entry names a real reason", () => {
  for (const [key, reason] of Object.entries(loadAllow())) {
    if (key.startsWith("_")) continue;
    assert.match(key, /^src\/.+#.+#[a-z_]+$/, `${key}: the key is file#function#table`);
    assert.ok(typeof reason === "string" && reason.trim().length >= 15, `${key}: a reason of a few words, not "${reason}"`);
  }
});

test("plant-scoped tables come from the migrations: created with plant_id, given one later, a view that carries it; dropped tables go", () => {
  const t = plantTablesFrom([
    "create table if not exists jobs (id text primary key, plant_id text not null references plants(id), name text);",
    "create table plants (id text primary key, name text);",
    "create table notes (id text, body text); -- plant_id later\nalter table notes add column if not exists plant_id text;",
    "create or replace view names_v as select plant_id, name from jobs;",
    "create table gone (id text, plant_id text); drop table if exists gone;",
  ]);
  assert.deepEqual([...t].sort(), ["jobs", "names_v", "notes"]);
  const repo = repoPlantTables();
  assert.ok(repo.size > 200 && repo.has("work_orders") && repo.has("people_names") && !repo.has("plants"), `${repo.size} plant tables`);
});

test("a statement is covered by its own plant condition, or by an id join to a covered table; a join by name or a plant id from the body is not", () => {
  const one = (sql) => analyseSql(sql, TABLES).map((t) => `${t.table}:${t.covered ? "ok" : t.fromInput ? "input" : "open"}`);
  assert.deepEqual(one("select * from work_orders where id = $(woId)"), ["work_orders:open"]);
  assert.deepEqual(one("select * from work_orders where id = $(woId) and plant_id = $(member.plantId)"), ["work_orders:ok"]);
  assert.deepEqual(one("select w.* from work_orders w join orders o on o.id = w.order_id where w.plant_id = $(plantId)"), ["work_orders:ok", "orders:ok"]);
  assert.deepEqual(one("select o.* from orders o join customers c on c.name = o.customer where o.plant_id = $(plantId)"), ["orders:ok", "customers:open"], "same name in another plant");
  assert.deepEqual(one("select * from work_orders where plant_id = $(data.plantId)"), ["work_orders:input"], "the plant comes from the session");
  assert.deepEqual(one("insert into pallets (id, plant_id, qty) values ($(id), $(plantId), 1)"), ["pallets:ok"]);
  assert.deepEqual(one("update pallets set qty = 1 where id = $(id)"), ["pallets:open"]);
  assert.deepEqual(one("select * from route_steps where work_order_id in (select id from work_orders where plant_id = $(p))"), ["route_steps:ok", "work_orders:ok"]);
  assert.deepEqual(one("select * from route_steps where work_order_id = $(woId)"), ["route_steps:open"], "a child table by its parent id alone");
  assert.deepEqual(one("select 'plant_id' from work_orders -- plant_id\n where id = $(x)"), ["work_orders:open"], "a string or a comment is not a condition");
  assert.deepEqual(one("with mine as (select id from orders where plant_id = $(p)) select * from mine"), ["orders:ok"], "a CTE name is not a table");
  // the column alone is no condition: a lookup by a token's hash that selects plant_id is reviewed, not ok
  assert.deepEqual(one("select plant_id, name from pallets where token_hash = $(hash)"), ["pallets:open"]);
  assert.deepEqual(one("select w.plant_id from work_orders w where w.id = $(id)"), ["work_orders:open"]);
  // a.plant_id = b.plant_id carries a bound side only
  assert.deepEqual(one("select * from work_orders w join orders o on o.plant_id = w.plant_id where w.id = $(id)"), ["work_orders:open", "orders:open"]);
  assert.deepEqual(one("select * from work_orders w join customers c on c.plant_id = w.plant_id and c.name = w.customer where w.plant_id = $(p)"), ["work_orders:ok", "customers:ok"]);
  // a bare condition belongs to the tables of its own (sub)query
  assert.deepEqual(
    one("select id, (select count(*) from pallets x where x.qty > 0) as n from orders where plant_id = $(p)"),
    ["pallets:open", "orders:ok"],
    "the outer bare plant_id is the orders', not the subquery's pallets'",
  );
});

test("an id resolved by a scoped statement earlier in the same function is resolved; a helper that only gets the id is FIX", () => {
  const src = `
    export async function good(sql, member, woId) {
      const wo = (await sql\`select id, order_id from work_orders where id = \${woId} and plant_id = \${member.plantId}\`)[0];
      await sql\`update work_orders set qty = 1 where id = \${woId}\`;
      await sql\`update orders set qty = 1 where id = \${wo.order_id}\`;
      const ids = [wo].map((r) => r.order_id);
      for (const id of ids) await sql\`update orders set note = '' where id = \${id}\`;
    }
    async function helper(sql, woId) {
      return sql\`select * from pallets where work_order_id = \${woId}\`;
    }`;
  const out = auditSource("src/x.ts", src, TABLES).map((f) => `${f.fn}:${f.table}:${f.verdict}`);
  assert.deepEqual(out, ["good:work_orders:ok", "good:work_orders:resolved", "good:orders:resolved", "good:orders:resolved", "helper:pallets:FIX"]);
});

test("the allow-list turns a FIX into reviewed, and an entry that matches nothing is stale", () => {
  const files = { "src/a.ts": "export async function f(sql, id) { return sql`select * from pallets where id = ${id}`; }" };
  const run = (allow) => audit({ files: Object.keys(files), read: (f) => files[f], plantTables: TABLES, allow });
  assert.equal(run({}).fix.length, 1);
  const key = keyOf(run({}).fix[0]);
  assert.equal(key, "src/a.ts#f#pallets");
  const reviewed = run({ [key]: "the id is checked by the caller" });
  assert.deepEqual([reviewed.fix.length, reviewed.findings[0].verdict, reviewed.stale], [0, "reviewed", []]);
  assert.deepEqual(run({ "src/a.ts#gone#pallets": "old reason here" }).stale, ["src/a.ts#gone#pallets"]);
});
