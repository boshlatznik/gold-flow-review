// the owner 13.12.2026, 1003530/1/1 + 1003530/1/1/1 and 1003532/1/1 + 1003532/1/1/3 at packing: "לא ניתן לאחד את הפקעות".
// A job saved in sheets (qty_in_sheets) is in units after the die split; the pallet cut from it at the die exit is saved in units
// (qty_in_sheets false). The merge compared the raw flag and said "גיליונות מול יחידות" for two quantities that are both units.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as pallet from "@/lib/mes/pallet-api";
import { giveDots } from "./die-helper.ts";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const row = async (woNo: string) =>
  (await raw(`select id, qty, status, qty_in_sheets from work_orders where wo_no = $1 order by created_at desc limit 1`, [woNo]))[0] as any;
const at = async (woId: string) =>
  ((await raw(`select center_id from route_steps where work_order_id = $1 and status = 'active' order by seq limit 1`, [woId]))[0] as any)?.center_id ?? "";

test("1003530: after the die, the job in sheets and its pallet in units merge at packing", async () => {
  const uid = `pmu-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל איחוד יחידות" }));
  const no = String(640000 + Math.floor(Math.random() * 29999));
  const { id: orderId } = must(await api.createOrder({ jobNo: no, orderNo: `PO-${no}`, customer: "לקוח", itemCode: `IT-${no}`, description: "מוצר", qty: 9000, gross: 9000, dueDate: "2026-12-30" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 9000, gross: 9000 }));
  must(await api.saveRoute({ woId, centers: ["print", "die", "pack"] }));
  // 1,000 sheets, 9 per sheet (as 1003532: 300 sheets × 9 = 2,700)
  must(await api.saveReleaseLine({ woId, qty: 1000, perSheet: 9 }));
  must(await api.releaseWork([woId]));
  const run = async (id: string, machine: string) => {
    if (machine === "bobst") await giveDots();
    must(await api.startSetup({ woId: id, machineId: `${p.plantId}-${machine}` }));
    must(await api.startRun(id));
  };
  await run(woId, "kba");
  must(await api.finishStep({ woId }));
  await run(woId, "bobst");
  must(await pallet.createPallet({ woId, qty: 300, print: false }));
  const kid = await row(`${no}/1`);
  assert.deepEqual([Number(kid.qty), kid.qty_in_sheets, await at(kid.id)], [2700, false, "pack"], "the pallet out of the die is in units");
  must(await api.finishStep({ woId }));
  const job = await row(no);
  assert.deepEqual([Number(job.qty), job.qty_in_sheets, await at(job.id)], [6300, true, "pack"], "the job keeps its flag, its quantity is units");

  const list = must(await pallet.palletsToMerge(woId));
  assert.deepEqual(list.map((m) => [m.woNo, m.blocked]), [[`${no}/1`, ""]], "both in units at packing: nothing blocks");
  const fromKid = must(await pallet.palletsToMerge(kid.id));
  assert.deepEqual(fromKid.map((m) => [m.woNo, m.blocked]), [[no, ""]], "and from the pallet's side too");
  const done = must(await pallet.mergePallets({ woId: kid.id, from: [woId] }));
  assert.equal(done.qty, 9000);
  assert.equal((await row(no)).status, "done");
});
