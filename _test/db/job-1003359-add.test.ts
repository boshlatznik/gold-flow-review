// פקע 1003359/1/1 (בעלים 17.11: משטח חלקי 11,520 בהדבקה מול יתרה 7,200, "תתקן את הכמות בתחנה").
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

test("migration 0226 adds 4,320 at glue on 1003359/1/1 (7,200 left after 6 pallets of 12,800); undo brings back 7,200; the partial pallet of 11,520 then goes out; only on an exact match, once", async () => {
  const uid = `x9-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל תחתיות" }));
  const { id: orderId } = must(await api.createOrder({ jobNo: "883359", orderNo: "5354", customer: "לקוח ב", itemCode: "MY176651", description: "תחתיות רוסטיק", qty: 84000, gross: 84000, dueDate: "2026-12-06" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 84000, gross: 84000 }));
  must(await api.saveRoute({ woId, centers: ["glue", "ship"] }));
  must(await api.releaseWork([woId]));
  const machine = (await raw(`select id from machines where plant_id = $1 and center_id = 'glue' limit 1`, [p.plantId]))[0] as { id: string };
  must(await api.startSetup({ woId, machineId: machine.id }));
  must(await api.startRun(woId));
  for (let i = 0; i < 6; i++) must(await pallet.createPallet({ woId, qty: 12800, print: false } as never));
  const job = async () => (await raw(`select qty, status from work_orders where id = $1`, [woId]))[0] as { qty: number; status: string };
  const active = async () => ((await raw(`select center_id from route_steps where work_order_id = $1 and status = 'active'`, [woId])) as { center_id: string }[]).map((s) => s.center_id);
  assert.deepEqual([Number((await job()).qty), await active()], [7200, ["glue"]], "the owner's screen: 7,200 left at glue");

  const file = readFileSync(fileURLToPath(new URL("../../migrations/0226_job_1003359_1_1_add_4320.sql", import.meta.url)), "utf8");
  await raw(file);
  assert.equal(Number((await job()).qty), 7200, "another job number: untouched");
  await raw(`update work_orders set wo_no = '1003359/1/1' where id = $1`, [woId]);
  await raw(file);
  assert.deepEqual([Number((await job()).qty), (await job()).status, await active()], [11520, "released", ["glue"]]);
  await raw(file);
  assert.equal(Number((await job()).qty), 11520, "running again changes nothing");

  // undo the addition: back to 7,200, still at glue
  const add = must(await api.getJobCard(woId)).movements.find((m) => m.id === "fix-1003359-1-1-add-4320")!;
  assert.equal(add.canUndo, true);
  must(await api.undoMovement({ id: add.id, reason: "בדיקה" } as never));
  assert.deepEqual([Number((await job()).qty), await active()], [7200, ["glue"]]);
  await raw(`delete from movements where work_order_id = $1 and (id = 'fix-1003359-1-1-add-4320' or kind = 'undo')`, [woId]);
  await raw(file);
  assert.equal(Number((await job()).qty), 11520);

  // the partial pallet of 11,520 goes out as usual, and the job is empty at glue
  must(await pallet.createPallet({ woId, qty: 11520, print: false } as never));
  assert.equal(Number((await job()).qty), 0);
});
