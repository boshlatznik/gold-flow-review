// פקע 191892 (בעלים 15.11): "אמור להיות 20000 יח', תבדוק ותתקן" — 8,180 שנרשמו כפחת בהדבקה ב־191892/6 המשיכו לאריזה.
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
  await raw(`delete from runs where machine_id = $1 and phase in ('setup', 'run')`, [machine.id]);
  must(await api.startSetup({ woId, machineId: machine.id }));
  must(await api.startRun(woId));
}

async function jobAt(jobNo: string, centers: string[], qty: number) {
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: "13/019709", customer: "לקוח לה", itemCode: "861498", description: "דגניה", qty, gross: qty, dueDate: "2026-12-08" }));
  const { id } = must(await api.advanceOrder({ orderId, qty, gross: qty }));
  must(await api.saveRoute({ woId: id, centers }));
  must(await api.releaseWork([id]));
  return id;
}

test("migration 0199: the 8,180 written off at glue on 191892/6 are not scrap, and 191892/1/1 opens 8,000 at pack (20,000 in all); undoable; only on the exact state, once", async () => {
  const uid = `s99-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל 191892" }));
  // 191892/6 בהדבקה: 8,180 שנרשמו כפחת וסגרו את הפקע
  const six = await jobAt("881896", ["glue", "ship"], 8180);
  await start(p.plantId, six, "glue");
  must(await api.reportScrap({ woId: six, qty: 8180, reason: "אחר", closeRest: true } as never));
  // 191892/1/1 באריזה: 12,000 יצאו בשישה משטחים
  const one = await jobAt("881897", ["pack", "ship"], 12000);
  await start(p.plantId, one, "pack");
  for (let i = 0; i < 6; i++) must(await pallet.createPallet({ woId: one, qty: 2000, print: false } as never));
  const state = async (id: string) => {
    const w = (await raw(`select qty, status from work_orders where id = $1`, [id]))[0] as { qty: number; status: string };
    const at = ((await raw(`select center_id from route_steps where work_order_id = $1 and status = 'active'`, [id])) as { center_id: string }[]).map((s) => s.center_id).join();
    return `${w.status}:${Number(w.qty)}:${at}`;
  };
  const scrap = async () => Number(((await raw(`select coalesce(sum(scrap_qty), 0)::int as n from runs where work_order_id = $1`, [six]))[0] as { n: number }).n);
  assert.equal(await state(six), "done:0:");
  assert.equal(await state(one), "done:0:");
  assert.equal(await scrap(), 8180);

  const file = readFileSync(fileURLToPath(new URL("../../migrations/0199_job_191892_glue_scrap.sql", import.meta.url)), "utf8");
  await raw(file);
  assert.equal(await state(one), "done:0:", "other job numbers: untouched");
  await raw(`update work_orders set wo_no = '191892/6' where id = $1`, [six]);
  await raw(`update work_orders set wo_no = '191892/1/1' where id = $1`, [one]);
  // not as checked (a seventh pallet): nothing
  await raw(`update pallets set qty = 2001 where id = (select id from pallets where source_wo_id = $1 limit 1)`, [one]);
  await raw(file);
  assert.equal(await scrap(), 8180);
  await raw(`update pallets set qty = 2000 where source_wo_id = $1`, [one]);

  await raw(file);
  assert.equal(await scrap(), 0, "no scrap at glue any more");
  assert.equal(await state(six), "done:0:", "191892/6 stays closed: the goods went on");
  const sixMoves = must(await api.getJobCard(six)).movements;
  assert.equal(sixMoves.find((m) => m.kind === "scrap")?.undone, true);
  assert.ok(sixMoves.some((m) => m.kind === "undo" && /8,180 יח׳ לא היו פחת/.test(m.summary)));
  assert.equal(await state(one), "released:8000:pack");
  await raw(file);
  assert.equal(await state(one), "released:8000:pack", "running again changes nothing");

  // the addition undoes like any quantity report
  const add = must(await api.getJobCard(one)).movements.find((m) => m.id === "fix-191892-1-1-8000")!;
  assert.equal(add.canUndo, true);
  must(await api.undoMovement({ id: add.id, reason: "בדיקה" } as never));
  assert.equal(await state(one), "done:0:");
  await raw(`delete from movements where work_order_id = $1 and (id = 'fix-191892-1-1-8000' or kind = 'undo')`, [one]);
  await raw(`update movements set undone_at = null where work_order_id = $1 and kind = 'scrap'`, [six]);
  await raw(`update runs set scrap_qty = 8180 where work_order_id = $1 and scrap_qty = 0`, [six]);
  await raw(file);
  assert.equal(await state(one), "released:8000:pack");

  // at pack the worker reports the rest as usual
  await start(p.plantId, one, "pack");
  must(await pallet.createPallet({ woId: one, qty: 8000, print: false } as never));
  assert.equal(await state(one), "done:0:");
});
