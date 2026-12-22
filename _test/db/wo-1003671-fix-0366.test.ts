// 1003671 / 1003671D (the owner 13.12, decision card: "כן, לתקן ל־1,200"): order 26/00201 was entered with 2,400 and both sides of the
// two-sided job opened with it; each should be 1,200. Migration 0366 sets the order lines and both jobs to 1,200 with a 'fix' movement
// per job, and the whole-job move records (prepress -> print) to 1,200. It refuses a state other than the measured one, and does nothing on a database without the jobs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { raw, asUser, execSql } from "@/lib/db";
import * as api from "@/lib/mes/api";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const MIGRATION = readFileSync("migrations/0366_wo_1003671_qty_1200.sql", "utf8");
type Row = { wo_no: string; qty: number; gross_qty: number; qty_ordered: number; qty_for_wo: number; o_gross: number };
const state = async (plantId: string) =>
  ((await raw(
    `select w.wo_no, w.qty, w.gross_qty, o.qty_ordered, o.qty_for_wo, o.gross_qty as o_gross
     from work_orders w join orders o on o.id = w.order_id where w.plant_id = $1 and w.wo_no in ('1003671', '1003671D') order by w.wo_no`,
    [plantId],
  )) as Row[]).map((r) => [r.wo_no, Number(r.qty), Number(r.gross_qty), Number(r.qty_ordered), Number(r.qty_for_wo), Number(r.o_gross)]);

test("0366: 1003671 + 1003671D released at 2,400 → order lines and both jobs 1,200; refuses another state; no jobs → nothing", async () => {
  // another database first: nothing happens
  await execSql(MIGRATION);

  const uid = `fx-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים', $2, true)`, [uid, `${uid}@t.test`]);
  asUser(uid);
  const { plantId } = must(await api.bootstrap({ plantName: "מפעל 0366" })) as { plantId: string };
  const { id: orderId } = must(await api.createOrder({ jobNo: "1003671", orderNo: "32834", customer: "לקוח", itemCode: "999999", description: "גליונות - הדפסה פרוצס + למינציה", qty: 2400, dueDate: "2026-12-27" } as never));
  const { id: sideA } = must(await api.advanceOrder({ orderId, qty: 2400, gross: 2400, jobType: "דו צדדי" } as never)) as { id: string };
  const sideB = ((await raw(`select id from work_orders where plant_id = $1 and wo_no = '1003671D'`, [plantId]))[0] as { id: string }).id;
  must(await api.saveRoute({ woId: sideA, centers: ["prepress", "print", "lam", "ship"] } as never));
  must(await api.saveRoute({ woId: sideB, centers: ["prepress", "print", "lam", "ship"] } as never));
  must(await api.releaseWork([sideA]));
  await raw(`update orders set order_code = '26/00201' where plant_id = $1 and job_no in ('1003671', '1003671D')`, [plantId]);
  assert.deepEqual(await state(plantId), [
    ["1003671", 2400, 2400, 2400, 2400, 2400],
    ["1003671D", 2400, 2400, 2400, 2400, 2400],
  ], "the measured state (db-read 49123074310)");

  // finishing prepress wrote a whole-job move record per side (kind 'job', no sub-job), as live on 13.12
  for (const [id, no] of [[sideA, "1003671"], [sideB, "1003671D"]]) {
    await raw(`insert into pallets (id, plant_id, source_wo_id, pallet_no, qty, from_center, to_center, kind, wo_no) values ($1, $2, $3, '', 2400, 'prepress', 'print', 'job', $4)`, [`mv-${no}`, plantId, id, no]);
  }

  // a real pallet (a sub-job) is refused
  await raw(`insert into pallets (id, plant_id, source_wo_id, dest_wo_id, pallet_no, qty, from_center, to_center, kind, wo_no) values ('real-1', $1, $2, $2, '1', 600, 'print', 'lam', 'split', '1003671')`, [plantId, sideA]);
  await assert.rejects(() => execSql(MIGRATION), /already has 1 pallets/);
  await raw(`delete from pallets where id = 'real-1'`);

  // not the measured state: refused, nothing changed
  await raw(`update work_orders set qty = 2399 where id = $1`, [sideB]);
  await assert.rejects(() => execSql(MIGRATION), /expected 2400 \/ 0 \/ released \/ 2400/);
  await raw(`update work_orders set qty = 2400 where id = $1`, [sideB]);
  assert.equal((await raw(`select count(*)::int as n from movements where id like 'fix-0366-%'`))[0]!.n, 0);

  await execSql(MIGRATION);
  assert.deepEqual(await state(plantId), [
    ["1003671", 1200, 1200, 1200, 1200, 1200],
    ["1003671D", 1200, 1200, 1200, 1200, 1200],
  ]);
  const moves = (await raw(`select id, qty from pallets where id like 'mv-%' order by id`)) as { id: string; qty: number }[];
  assert.deepEqual(moves.map((m) => [m.id, Number(m.qty)]), [["mv-1003671", 1200], ["mv-1003671D", 1200]], "the move records follow the job");
  const mv = (await raw(`select id, kind, snapshot from movements where id like 'fix-0366-%' order by id`)) as { id: string; kind: string; snapshot: string }[];
  assert.deepEqual(mv.map((m) => `${m.id}:${m.kind}`), ["fix-0366-1003671:fix", "fix-0366-1003671D:fix"]);
  assert.equal(JSON.parse(mv[0]!.snapshot).qty, 2400);
  assert.equal(JSON.parse(mv[0]!.snapshot).moves[0].qty, 2400, "the snapshot keeps the move record as it was");

  // a second run: the jobs are no longer in that state
  await assert.rejects(() => execSql(MIGRATION), /expected 2400/);
});
