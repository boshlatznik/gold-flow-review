// פקע 192561 (בעלים 16.11, מסך התחנה אצל הספק החיצוני עם יתרה 14: "תוסיף עוד 1160 לתחנה").
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as pallet from "@/lib/mes/pallet-api";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
async function start(plantId: string, woId: string, center: string) {
  const machine = (await raw(`select id from machines where plant_id = $1 and center_id = $2 limit 1`, [plantId, center]))[0] as { id: string };
  must(await api.startSetup({ woId, machineId: machine.id }));
  must(await api.startRun(woId));
}

test("migration 0201 adds 1,160 at the supplier's station on 192561 (14 left after 8 pallets of 480); undo brings back 14; a pallet of 1,174 then goes out; only on an exact match", async () => {
  const uid = `x8-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל ספק" }));
  const { id: orderId } = must(await api.createOrder({ jobNo: "880561", orderNo: "73/051184", customer: "לקוח", itemCode: "52319", description: "מגש אירוח", qty: 3854, gross: 3854, dueDate: "2026-12-08" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 3854, gross: 3854 }));
  must(await api.saveRoute({ woId, centers: ["print", "glue", "ship"] }));
  must(await api.releaseWork([woId]));
  await start(p.plantId, woId, "print");
  must(await api.finishStep({ woId }));
  // the real job passed die-cut (192561 went back to it on 15.11); the die gate is not this test's subject
  await raw(`update route_steps set center_id = 'die' where work_order_id = $1 and center_id = 'print'`, [woId]);
  await start(p.plantId, woId, "glue");
  for (let i = 0; i < 8; i++) must(await pallet.createPallet({ woId, qty: 480, print: false } as never));
  const job = async () => (await raw(`select qty, status from work_orders where id = $1`, [woId]))[0] as { qty: number; status: string };
  const active = async () => ((await raw(`select center_id from route_steps where work_order_id = $1 and status = 'active'`, [woId])) as { center_id: string }[]).map((s) => s.center_id);
  assert.deepEqual([Number((await job()).qty), await active()], [14, ["glue"]], "the owner's screen: 14 left at the station");

  const file = readFileSync(fileURLToPath(new URL("../../migrations/0201_job_192561_add_1160.sql", import.meta.url)), "utf8");
  await raw(file);
  assert.equal(Number((await job()).qty), 14, "another job number: untouched");
  await raw(`update work_orders set wo_no = '192561' where id = $1`, [woId]);
  await raw(file);
  assert.deepEqual([Number((await job()).qty), (await job()).status, await active()], [1174, "released", ["glue"]]);
  await raw(file);
  assert.equal(Number((await job()).qty), 1174, "running again changes nothing");

  // undo the addition: back to 14, still at the station
  const add = must(await api.getJobCard(woId)).movements.find((m) => m.id === "fix-192561-add-1160")!;
  assert.equal(add.canUndo, true);
  must(await api.undoMovement({ id: add.id, reason: "בדיקה" } as never));
  assert.deepEqual([Number((await job()).qty), await active()], [14, ["glue"]]);
  await raw(`delete from movements where work_order_id = $1 and (id = 'fix-192561-add-1160' or kind = 'undo')`, [woId]);
  await raw(file);
  assert.equal(Number((await job()).qty), 1174);

  // the supplier reports the rest as a pallet, as usual
  must(await pallet.createPallet({ woId, qty: 1174, print: false } as never));
  assert.equal(Number((await job()).qty), 0);
  const out = (await raw(`select count(*)::int as n, sum(qty)::int as q from pallets where source_wo_id = $1 and kind = 'split'`, [woId]))[0] as { n: number; q: number };
  assert.deepEqual([out.n, out.q], [9, 5014]);
});
