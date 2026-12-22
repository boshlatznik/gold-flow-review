// מיגרציה 0329 (הבעלים 2.12): COMB/0066 בשטאנץ — החיתוך ×13 שהיה לפני השטאנץ בוטל, השטאנץ לפני החיתוך. התאמה מדויקת בלבד.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { giveDots } from "./die-helper.ts";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const MIGRATION = readFileSync(fileURLToPath(new URL("../../migrations/0329_comb_0066_die_before_cut.sql", import.meta.url)), "utf8");
/** migrate.mjs runs the file as one simple query; the test driver takes one statement at a time: each `do $$` block apart */
async function runMigration() {
  for (const part of MIGRATION.split(/\n(?=do \$\$)/)) if (/^do \$\$/m.test(part)) await raw(part.slice(part.indexOf("do $$")));
}
const jobNo = () => String(660000 + Math.floor(Math.random() * 29999));

/** the live shape: a sheet of COMB/0066 with lam done, cut done ×13 (70,200), die active */
async function setup() {
  const uid = `q66-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל COMB/0066" }));
  const order = async (q: number, item: string) => {
    const n = jobNo();
    return must(await api.createOrder({ jobNo: n, orderNo: `PO-${n}`, customer: "לקוח", itemCode: `${item}-${n}`, description: item, qty: q, gross: q, dueDate: "2036-12-01" })).id;
  };
  const combo = must(await api.mergeOrders({ name: "", parts: [{ orderId: await order(5400, "A"), qty: 5400, ups: 1 }, { orderId: await order(5400, "B"), qty: 5400, ups: 1 }] }));
  const detail = must(await api.getWo(combo.id));
  must(await api.saveRoute({ woId: combo.id, centers: ["lam", "cut", "die"], parts: detail.parts.map((part) => ({ id: part.id, after: ["glue"] })) }));
  must(await api.releaseWork([combo.id]));
  const cut = ((await raw(`select id from route_steps where work_order_id = $1 and center_id = 'cut'`, [combo.id]))[0] as { id: string }).id;
  await raw(`update route_steps set status = case center_id when 'die' then 'active' else 'done' end, cut_mult = (center_id = 'cut') where work_order_id = $1`, [combo.id]);
  await raw(`update work_orders set comb_code = 'COMB/0066', qty = 70200, gross_qty = 70200, sheet_cut = 13, sheet_ups = 13, cut_step_id = $2 where id = $1`, [combo.id, cut]);
  return combo.id;
}
const route = async (id: string) => (await raw(`select center_id, status, cut_mult, split from route_steps where work_order_id = $1 order by seq`, [id])).map((s: any) => `${s.center_id}:${s.status}${s.cut_mult ? ":mult" : ""}${s.split ? ":split" : ""}`);
const wo = async (id: string) => (await raw(`select qty, gross_qty, sheet_cut, sheet_ups, cut_step_id from work_orders where id = $1`, [id]))[0] as any;
const fixes = async (id: string) => (await raw(`select summary from movements where work_order_id = $1 and kind = 'fix'`, [id])).map((m: any) => m.summary as string);

test("0329: COMB/0066 at the die — 70,200 → 5,400 sheets, die before cut, sheet cut 1, places untouched, one fix line quoting the owner; twice = once", async () => {
  const id = await setup();
  await runMigration();
  const w = await wo(id);
  assert.deepEqual([Number(w.qty), Number(w.gross_qty), Number(w.sheet_cut), Number(w.sheet_ups), w.cut_step_id], [5400, 5400, 1, 13, null]);
  assert.deepEqual(await route(id), ["lam:done", "die:active", "cut:pending:split"]);
  const lines = await fixes(id);
  assert.equal(lines.length, 1);
  assert.match(lines[0]!, /קודם שטאנץ אחכ חיתוך/);
  assert.match(lines[0]!, /70,200 → 5,400 גיליונות/);
  await runMigration();
  assert.deepEqual([Number((await wo(id)).qty), (await fixes(id)).length], [5400, 1]);
});

test("0329: a pallet already out of it is not undone: nothing changes, and a 'לא תוקן' line says why", async () => {
  // another plant's run of the first test left its fix line: this one is a fresh case
  await raw(`delete from movements where id like 'fix-0066-die-cut-%'`);
  const id = await setup();
  await raw(`insert into pallets (id, plant_id, source_wo_id, dest_wo_id, pallet_no, qty, from_center, to_center, kind, created_by) values ('p66', (select plant_id from work_orders where id = $1), $1, $1, 1, 100, 'die', 'glue', 'split', 't')`, [id]).catch(async () => {
    // the pallets table may need more columns in this schema: a reported die run blocks it the same way
    const die = ((await raw(`select id from route_steps where work_order_id = $1 and center_id = 'die'`, [id]))[0] as { id: string }).id;
    const m = ((await raw(`select id from machines where plant_id = (select plant_id from work_orders where id = $1) limit 1`, [id]))[0] as { id: string }).id;
    await raw(`insert into runs (id, plant_id, work_order_id, step_id, machine_id, operator_id, phase, good_qty) values ('r66', (select plant_id from work_orders where id = $1), $1, $2, $3, (select id from "user" limit 1), 'run', 100)`, [id, die, m]);
  });
  await runMigration();
  const w = await wo(id);
  assert.deepEqual([Number(w.qty), Number(w.sheet_cut)], [70200, 13], "left as it is");
  assert.deepEqual(await route(id), ["lam:done", "cut:done:mult", "die:active"]);
  const lines = await fixes(id);
  assert.equal(lines.length, 1);
  assert.match(lines[0]!, /^לא תוקן/);
});

test("0329, COMB/0069: only the done sheet goes 41,600 → 3,200 and cut 1; its children stay; twice = once", async () => {
  await raw(`delete from movements where id like 'fix-0069-cut-%'`);
  const id = await setup();
  await raw(`update work_orders set comb_code = 'COMB/0069', qty = 41600, gross_qty = 41600, status = 'done' where id = $1`, [id]);
  const kids = (await raw(`select w.id, w.qty from wo_parts p join work_orders w on w.id = p.child_wo_id where p.parent_wo_id = $1`, [id])) as { id: string; qty: number }[];
  await runMigration();
  const w = await wo(id);
  assert.deepEqual([Number(w.qty), Number(w.gross_qty), Number(w.sheet_cut)], [3200, 3200, 1]);
  for (const k of kids) assert.equal(Number(((await raw(`select qty from work_orders where id = $1`, [k.id]))[0] as { qty: number }).qty), Number(k.qty), "children untouched");
  const lines = await fixes(id);
  assert.equal(lines.length, 1);
  assert.match(lines[0]!, /41,600 → 3,200 גיליונות/);
  await runMigration();
  assert.equal((await fixes(id)).length, 1);
});

test("0329 then the floor, the owner's model: the die runs the whole sheet (×1, no split), the final cut splits it by the places", async () => {
  await raw(`delete from movements where id like 'fix-0066-die-cut-%'`);
  // the earlier cases' sheets: not COMB/0066 any more, so this one is the only match
  await raw(`update work_orders set comb_code = 'COMB/old' where comb_code = 'COMB/0066'`);
  const id = await setup();
  await runMigration();
  const plant = ((await raw(`select plant_id from work_orders where id = $1`, [id]))[0] as { plant_id: string }).plant_id;
  const pass = async (machine: string) => {
    must(await api.startSetup({ woId: id, machineId: `${plant}-${machine}` }));
    must(await api.startRun(id));
    must(await api.finishStep({ woId: id }));
  };
  const kids = async () => (await raw(`select w.qty, w.status, p.ups from wo_parts p join work_orders w on w.id = p.child_wo_id where p.parent_wo_id = $1 order by w.wo_no`, [id])) as { qty: number; status: string; ups: number }[];
  await giveDots();
  await pass("bobst");
  assert.equal(Number((await wo(id)).qty), 5400, "the die: ×1");
  assert.ok((await kids()).every((k) => k.status !== "released"), "the die does not split");
  const cutMachine = ((await raw(`select id from machines where plant_id = $1 and center_id = 'cut' limit 1`, [plant]))[0] as { id: string }).id.replace(`${plant}-`, "");
  await pass(cutMachine);
  const out = await kids();
  assert.deepEqual(out.map((k) => Number(k.qty)), out.map((k) => 5400 * Number(k.ups)), "the final cut: each child sheets × its places, no extra ×13");
  assert.ok(out.every((k) => k.status === "released"), "and the children are out");
});
