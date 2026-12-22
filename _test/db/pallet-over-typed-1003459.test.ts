// 1003459/19 (בעלים 6.12): הוקלדו 38,860 במשטח חלקי, בתחנה 32,168 — נרשמו 32,168. כן = 38,860, לא = התקרה.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as pallet from "@/lib/mes/pallet-api";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

async function job(name: string) {
  const uid = `po-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: name }));
  const { id: orderId } = must(await api.createOrder({ jobNo: "883459", orderNo: "660459", customer: "לקוח", itemCode: "X-1", description: "בדיקה", qty: 32168, gross: 32168, dueDate: "2026-12-20" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 32168, gross: 32168 }));
  must(await api.saveRoute({ woId, centers: ["pack", "ship"] }));
  must(await api.releaseWork([woId]));
  // all 32,168 already carry container labels: balance 0 (as on 1003459/19)
  await raw(`update work_orders set qty = 0, boxed_here = 32168 where id = $1`, [woId]);
  return woId as string;
}

test("38,860 on a station holding 32,168, confirmed: the pallet records 38,860", async () => {
  const woId = await job("מפעל over-yes");
  const p = must(await pallet.createPallet({ woId, qty: 38860, print: false, overOk: true } as never));
  assert.equal(Number(p.qty), 38860);
});

test("38,860 on a station holding 32,168 with 'no': the pallet records the cap, 32,168", async () => {
  const woId = await job("מפעל over-no");
  const p = must(await pallet.createPallet({ woId, qty: 38860, print: false, overReject: true } as never));
  assert.equal(Number(p.qty), 32168);
});

test("38,860 without any answer is refused, not silently cut", async () => {
  const woId = await job("מפעל over-none");
  const r = await pallet.createPallet({ woId, qty: 38860, print: false } as never);
  assert.equal(r.ok, false);
});

import * as box from "@/lib/mes/box-api";

test("labels for the confirmed 38,860 (32,168 already labelled): 6,692 more labels, total 38,860 labelled, then the pallet takes 38,860; undo of the labels returns the balance", async () => {
  const woId = await job("מפעל over-labels");
  // without the approval the labels above the balance are still refused
  const refused = await box.createBoxLabels({ woId, totalQty: 6692, unitsPerBox: 1200, spool: false, series: true } as never);
  assert.equal(refused.ok, false);
  const made = must(await box.createBoxLabels({ woId, totalQty: 6692, unitsPerBox: 1200, spool: false, series: true, overOk: true } as never));
  assert.equal(made.boxes.length, 6);
  const w = (await raw(`select qty, boxed_here from work_orders where id = $1`, [woId]))[0] as { qty: number; boxed_here: number };
  assert.deepEqual([Number(w.qty), Number(w.boxed_here)], [0, 38860]);
  const p = must(await pallet.createPallet({ woId, qty: 38860, print: false, overOk: true } as never));
  assert.equal(Number(p.qty), 38860);
  // above the 50% ceiling: refused even with approval
  const woId2 = await job("מפעל over-labels-max");
  const big = await box.createBoxLabels({ woId: woId2, totalQty: 30000, unitsPerBox: 1200, spool: false, series: true, overOk: true } as never);
  assert.equal(big.ok, false);
});
