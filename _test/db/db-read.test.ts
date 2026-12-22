// Production read tool (scripts/db-read.mjs): the database itself refuses a write inside the runner, even if the text guard were bypassed,
// and the first committed query finds exactly the short combined jobs in synthetic rows.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
// @ts-expect-error plain .mjs
import { executeReadOnly, runQuery } from "../../scripts/db-read.mjs";

const db = new PGlite({ parsers: { 1082: (v: string) => v } });
const ready = (async () => {
  const names = readdirSync("migrations").filter((n) => n.endsWith(".sql")).sort((a, b) => a.localeCompare(b));
  for (const n of names) await db.exec(readFileSync(join("migrations", n), "utf8"));
})();
const client = { query: (text: string) => db.query(text) };

let seq = 0;
async function order(plant: string, item: string, qty: number, lot = "") {
  const id = `o${++seq}`;
  await db.query(
    `insert into orders (id, plant_id, job_no, order_no, customer, item_code, description, lot, qty_ordered, qty_for_wo, gross_qty, due_date, created_by)
     values ($1,$2,$3,$3,'c',$4,'d',$5,$6,$6,$6,'2026-12-01','t')`,
    [id, plant, `j${seq}`, item, lot, qty],
  );
  return id;
}
async function job(plant: string, no: string, orderId: string, qty: number, status: string, extra: { sheetUps?: number; comb?: string } = {}) {
  const id = `w${++seq}`;
  await db.query(
    `insert into work_orders (id, plant_id, wo_no, order_id, qty, gross_qty, status, created_by, sheet_ups, comb_code) values ($1,$2,$3,$4,$5,$5,$6,'t',$7,$8)`,
    [id, plant, no, orderId, qty, status, extra.sheetUps ?? 0, extra.comb ?? ""],
  );
  return id;
}
async function part(plant: string, parent: string, orderId: string, child: string | null, item: string, qty: number, ups: number) {
  await db.query(
    `insert into wo_parts (id, plant_id, parent_wo_id, order_id, child_wo_id, item_code, description, qty, ups) values ($1,$2,$3,$4,$5,$6,'d',$7,$8)`,
    [`p${++seq}`, plant, parent, orderId, child, item, qty, ups],
  );
}
const sheetMove = (plant: string, wo: string) =>
  db.query(`insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot) values ($1,$2,$3,'sheet','s','t','{}')`, [`m${++seq}`, plant, wo]);

test("a write inside the runner fails because the transaction is read only, with the text guard bypassed (executeReadOnly has none)", async () => {
  await ready;
  await db.query(`insert into plants (id, name) values ('pw', 'p')`);
  for (const text of [
    `insert into plants (id, name) values ('hacked', 'x')`,
    `update plants set name = 'hacked'`,
    `delete from plants`,
    `create table leak (a int)`,
    `truncate plants cascade`,
    `with x as (delete from plants returning id) select * from x`,
  ]) {
    await assert.rejects(executeReadOnly(client, text), /read-only transaction/i, text);
  }
  // the connection is clean afterwards (rolled back, no transaction left open) and nothing changed
  const rows = (await db.query(`select id, name from plants where id in ('pw', 'hacked')`)).rows as { id: string; name: string }[];
  assert.deepEqual(rows, [{ id: "pw", name: "p" }]);
  await db.query(`insert into plants (id, name) values ('after', 'ok')`);
  assert.equal(((await db.query(`select count(*)::int as n from plants where id = 'after'`)).rows[0] as { n: number }).n, 1);
});

test("a function-based write is stopped by the same transaction (a function the text guard does not know)", async () => {
  await ready;
  await db.query(`create function bump_it() returns int language sql as $$ update plants set name = 'bumped' returning 1 $$`);
  await assert.rejects(executeReadOnly(client, `select bump_it()`), /read-only transaction/i);
  assert.equal(((await db.query(`select count(*)::int as n from plants where name = 'bumped'`)).rows[0] as { n: number }).n, 0);
});

test("the runner end to end: refuses before running, caps the rows, refuses a secret column in the result", async () => {
  await ready;
  await assert.rejects(runQuery(client, "delete from plants", 10), /refused/);
  const cut = await runQuery(client, "select generate_series(1, 25) as n", 10);
  assert.equal(cut.rows.length, 10);
  assert.equal(cut.truncated, true);
  const whole = await runQuery(client, "select generate_series(1, 5) as n", 10);
  assert.equal(whole.truncated, false);
  // a column named by the query's own alias is refused by the guard; one produced by `*` is refused by the result check
  await assert.rejects(runQuery(client, "select 1 as password", 10), /refused/);
  await db.query(`create table leaky (id int, api_key text)`);
  await assert.rejects(runQuery(client, "select * from leaky", 10), /api_key/);
});

test("combined-jobs-short-sheets lists a combined job whose stored sheets are fewer than its parts need, and only that", async () => {
  await ready;
  await db.query(`insert into plants (id, name) values ('pq', 'q')`);
  const sql = readFileSync("scripts/db-read/combined-jobs-short-sheets.sql", "utf8");

  // short: same item and lot, 1000 + 1000 units, 2 per sheet -> 1000 sheets needed, 900 stored
  const oA = await order("pq", "A-1", 1000, "L1");
  const oB = await order("pq", "A-1", 1000, "L1");
  const shortJob = await job("pq", "900001", oA, 900, "released", { sheetUps: 2, comb: "COMB/0001" });
  await part("pq", shortJob, oA, null, "A-1", 1000, 1);
  await part("pq", shortJob, oB, null, "A-1", 1000, 1);
  await sheetMove("pq", shortJob);

  // enough sheets
  const okJob = await job("pq", "900002", oA, 1000, "released", { sheetUps: 2, comb: "COMB/0002" });
  await part("pq", okJob, oA, null, "A-1", 1000, 1);
  await part("pq", okJob, oB, null, "A-1", 1000, 1);
  await sheetMove("pq", okJob);

  // different items: each part needs ceil(qty / ups); the job's 400 stored sheets are short for the second (500 / 1)
  const oC = await order("pq", "C-1", 400, "");
  const oD = await order("pq", "D-1", 500, "");
  const mixedDraft = await job("pq", "900003", oC, 400, "draft", { sheetUps: 2, comb: "COMB/0003" });
  await part("pq", mixedDraft, oC, null, "C-1", 400, 1);
  await part("pq", mixedDraft, oD, null, "D-1", 500, 1);
  await sheetMove("pq", mixedDraft);

  // short but cancelled, and short but never planned by the sheet planner (no 'sheet' movement)
  const cancelled = await job("pq", "900004", oA, 10, "cancelled", { sheetUps: 2 });
  await part("pq", cancelled, oA, null, "A-1", 1000, 1);
  await sheetMove("pq", cancelled);
  const unplanned = await job("pq", "900005", oA, 10, "released", { sheetUps: 2 });
  await part("pq", unplanned, oA, null, "A-1", 1000, 1);

  const r = await runQuery(client, sql, 200);
  const rows = r.rows as Record<string, unknown>[];
  assert.deepEqual(rows.map((x) => x.job), ["900001", "900003"], "released ones first, the draft last");
  const a = rows[0];
  assert.equal(Number(a.stored_sheets), 900);
  assert.equal(Number(a.correct_sheets), 1000);
  assert.equal(a.same_item, true);
  assert.equal(Number(a.part_count), 2);
  assert.equal(a.comb_code, "COMB/0001");
  assert.equal(rows[1].same_item, false);
  assert.equal(Number(rows[1].correct_sheets), 500);
  assert.deepEqual(r.columns, ["plant_id", "job", "comb_code", "status", "stored_sheets", "correct_sheets", "per_sheet", "same_item", "kept_leftover", "part_count", "parts_detail"]);
  // the query wrote nothing
  assert.equal(((await db.query(`select count(*)::int as n from work_orders where plant_id = 'pq'`)).rows[0] as { n: number }).n, 5);
});

test("station-zero-qty lists a released job at an active step with 0 at the station, not one with goods or labelled goods", async () => {
  await ready;
  await db.query(`insert into plants (id, name) values ('pz', 'z')`);
  const sql = readFileSync("scripts/db-read/station-zero-qty.sql", "utf8");
  const o = await order("pz", "Z-1", 1000);
  const step = (wo: string, center: string, status: string) =>
    db.query(`insert into route_steps (id, work_order_id, seq, center_id, status) values ($1,$2,1,$3,$4)`, [`s${++seq}`, wo, center, status]);
  const zero = await job("pz", "800001", o, 0, "released");
  await step(zero, "ship", "active");
  const full = await job("pz", "800002", o, 500, "released");
  await step(full, "ship", "active");
  const boxed = await job("pz", "800003", o, 0, "released");
  await step(boxed, "glue", "active");
  await db.query(`update work_orders set boxed_here = 200 where id = $1`, [boxed]);
  const doneStep = await job("pz", "800004", o, 0, "released");
  await step(doneStep, "glue", "done");
  const r = await runQuery(client, sql, 200);
  const rows = (r.rows as Record<string, unknown>[]).filter((x) => x.plant_id === "pz");
  assert.deepEqual(rows.map((x) => [x.kind, x.center_id, x.wo_no]), [["station", "ship", "800001"]]);
});

test("station-zero-combo-kids runs on the migrated schema and passes the read guard", async () => {
  await ready;
  const r = await runQuery(client, readFileSync("scripts/db-read/station-zero-combo-kids.sql", "utf8"), 200);
  assert.ok(Array.isArray(r.rows));
});

test("meals-photo-16-12 runs on the migrated schema and passes the read guard", async () => {
  await ready;
  const r = await runQuery(client, readFileSync("scripts/db-read/meals-photo-16-12.sql", "utf8"), 200);
  assert.ok(Array.isArray(r.rows));
});

test("guide-usage-by-role runs on the migrated schema and passes the read guard (counts only, no names)", async () => {
  await ready;
  const sql = readFileSync("scripts/db-read/guide-usage-by-role.sql", "utf8");
  assert.ok(!/display_name|email|phone/i.test(sql), "no personal columns");
  const r = await runQuery(client, sql, 400);
  assert.ok(Array.isArray(r.rows));
});
