// פקע 193274 (בעלים 16.11, באריזה: "תקן פקע זו - 2 יח' במבלט. תכפיל את הכמות בתחנה").
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

test("migration 0207: 193274 at packing goes to 2 per sheet and 10,000 units; undo brings back 5,000; only on an exact match", async () => {
  const uid = `x9-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל 193274" }));
  const { id: orderId } = must(await api.createOrder({ jobNo: "883274", orderNo: "5365", customer: "לקוח ב", itemCode: "MY184109", description: "חלוקה", qty: 5000, gross: 5000, dueDate: "2026-12-08" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 5000, gross: 5000 }));
  must(await api.saveRoute({ woId, centers: ["pack", "ship"] }));
  must(await api.releaseWork([woId]));
  await raw(`update orders set per_sheet = 1 where id = $1`, [orderId]);
  const machine = (await raw(`select id from machines where plant_id = $1 and center_id = 'pack' limit 1`, [p.plantId]))[0] as { id: string };
  must(await api.startSetup({ woId, machineId: machine.id }));
  const state = async () => {
    const w = (await raw(`select w.qty, o.per_sheet from work_orders w join orders o on o.id = w.order_id where w.id = $1`, [woId]))[0] as { qty: number; per_sheet: number };
    return [Number(w.qty), Number(w.per_sheet)];
  };
  const file = readFileSync(fileURLToPath(new URL("../../migrations/0207_job_193274_two_per_sheet.sql", import.meta.url)), "utf8");
  await raw(file);
  assert.deepEqual(await state(), [5000, 1], "another job number: untouched");
  await raw(`update work_orders set wo_no = '193274' where id = $1`, [woId]);
  await raw(file);
  assert.deepEqual(await state(), [10000, 2]);
  await raw(file);
  assert.deepEqual(await state(), [10000, 2], "running again changes nothing");
  const fix = must(await api.getJobCard(woId)).movements.find((m) => m.id === "fix-193274-two-per-sheet")!;
  assert.equal(fix.canUndo, true);
  must(await api.undoMovement({ id: fix.id, reason: "בדיקה" } as never));
  assert.equal((await state())[0], 5000, "undo: the quantity comes back");
});
