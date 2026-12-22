// פקע 1003393/1 (בעלים 15.11): "תוסיף 700 יח בתחנת ההצמדה שאוכל לדווח. הבעיה שבפועל היה עוד משטח אבל הכמות הסתיימה והפקע נסגרה".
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

test("migration 0192 opens 700 at mount on 1003393/1 after its five pallets emptied it; a pallet of 700 then goes out, and undoing the addition closes it again; only on an exact match", async () => {
  const uid = `x7-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל הצמדה" }));
  const { id: orderId } = must(await api.createOrder({ jobNo: "880001", orderNo: "660391", customer: "לקוח", itemCode: "108542-2606#06", description: "טישו", qty: 4429, gross: 4429, dueDate: "2026-12-08" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 4429, gross: 4429 }));
  must(await api.saveRoute({ woId, centers: ["mount", "ship"] }));
  must(await api.releaseWork([woId]));
  await start(p.plantId, woId, "mount");
  for (const qty of [950, 970, 970, 970, 569]) must(await pallet.createPallet({ woId, qty, print: false } as never));
  const job = async () => (await raw(`select qty, status from work_orders where id = $1`, [woId]))[0] as { qty: number; status: string };
  const active = async () => ((await raw(`select center_id from route_steps where work_order_id = $1 and status = 'active'`, [woId])) as { center_id: string }[]).map((s) => s.center_id);
  assert.equal((await job()).qty, 0);
  assert.deepEqual(await active(), [], "the owner's screen: closed at mount, nothing to report");

  const file = readFileSync(fileURLToPath(new URL("../../migrations/0192_job_1003393_1_extra_700.sql", import.meta.url)), "utf8");
  await raw(file);
  assert.equal((await job()).qty, 0, "another job number: untouched");
  await raw(`update work_orders set wo_no = '1003393/1' where id = $1`, [woId]);
  await raw(file);
  assert.deepEqual([(await job()).qty, (await job()).status, await active()], [700, "released", ["mount"]]);
  await raw(file);
  assert.equal((await job()).qty, 700, "running again changes nothing");

  // undo the addition: back to 0 and closed
  const add = must(await api.getJobCard(woId)).movements.find((m) => m.id === "fix-1003393-1-700")!;
  assert.equal(add.canUndo, true);
  must(await api.undoMovement({ id: add.id, reason: "בדיקה" } as never));
  assert.deepEqual([(await job()).qty, await active()], [0, []]);
  await raw(`delete from movements where work_order_id = $1 and (id = 'fix-1003393-1-700' or kind = 'undo')`, [woId]);
  await raw(file);
  assert.equal((await job()).qty, 700);

  // the worker reports pallet 6 of 700 as usual
  await start(p.plantId, woId, "mount");
  must(await pallet.createPallet({ woId, qty: 700, print: false } as never));
  assert.deepEqual([(await job()).qty, await active()], [0, []]);
  const out = (await raw(`select count(*)::int as n, sum(qty)::int as q from pallets where source_wo_id = $1 and kind = 'split'`, [woId]))[0] as { n: number; q: number };
  assert.deepEqual([out.n, out.q], [6, 5129]);
});

function fails<T>(r: R<T>, re: RegExp) {
  assert.equal(r.ok, false, "expected a refusal");
  assert.match((r as { error: string }).error, re);
}
let seq = 880100;
async function emptied(plantId: string, centers: string[], qty: number, pallets: number[]) {
  const jobNo = String(++seq);
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח", itemCode: `IT-${jobNo}`, description: "מוצר", qty, gross: qty, dueDate: "2026-12-08" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty, gross: qty }));
  must(await api.saveRoute({ woId, centers }));
  must(await api.releaseWork([woId]));
  await start(plantId, woId, centers[0]!);
  if (centers[1] !== "ship") {
    must(await api.finishStep({ woId }));
    await start(plantId, woId, centers[1]!);
  }
  for (const q of pallets) must(await pallet.createPallet({ woId, qty: q, print: false } as never));
  return woId;
}
const state = async (woId: string) => {
  const w = (await raw(`select qty, status from work_orders where id = $1`, [woId]))[0] as { qty: number; status: string };
  const act = ((await raw(`select center_id from route_steps where work_order_id = $1 and status = 'active'`, [woId])) as { center_id: string }[]).map((s) => s.center_id);
  return [Number(w.qty), act] as const;
};

test("adding quantity at the station (owner 15.11, \"כן, לבנות\"): a manager opens more where pallets emptied the job; a worker can't, a reason is a must, no more than went out; the worker then reports a pallet, and undoing the addition closes it again", async () => {
    const uid = `xa-${crypto.randomUUID().slice(0, 8)}`;
    await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
    asUser(uid);
    const p = must(await api.bootstrap({ plantName: "מפעל תוספת" }));
    // הצמדה כתחנה הראשונה של הפקע: רק שם מוסיפים כמות
    const woId = await emptied(p.plantId, ["mount", "ship"], 2000, [1000, 1000]);
    assert.deepEqual(await state(woId), [0, []], "closed at mount");
    assert.deepEqual(must(await api.getJobCard(woId)).addQty, { centerId: "mount", max: 2000 });

    fails(await api.addStationQty({ woId, qty: 700, reason: "" } as never), /סיבה/);
    fails(await api.addStationQty({ woId, qty: 2001, reason: "עוד משטח" } as never), /עד 2,000/);
    await raw(`update members set role = 'operator', roles = '' where user_id = $1`, [uid]);
    fails(await api.addStationQty({ woId, qty: 700, reason: "עוד משטח" } as never), /למנהל/);
    assert.equal(must(await api.getJobCard(woId)).addQty, null, "a worker doesn't see it");
    await raw(`update members set role = 'manager', roles = 'owner' where user_id = $1`, [uid]);

    must(await api.addStationQty({ woId, qty: 700, reason: "עוד משטח ברצפה" } as never));
    assert.deepEqual(await state(woId), [700, ["mount"]]);
    const card = must(await api.getJobCard(woId));
    assert.equal(card.addQty, null, "open again: nothing to add");
    const move = card.movements.find((m) => /הוספת כמות בתחנה: \+700 בהצמדה/.test(m.summary))!;
    assert.match(move.summary, /עוד משטח ברצפה/);
    fails(await api.addStationQty({ woId, qty: 10, reason: "שוב" } as never), /יש עוד כמות|פעילה/);

    // undo closes it again
    assert.equal(move.canUndo, true);
    must(await api.undoMovement({ id: move.id, reason: "טעות" } as never));
    assert.deepEqual(await state(woId), [0, []]);

    // again, and the worker reports the pallet
    must(await api.addStationQty({ woId, qty: 700, reason: "עוד משטח ברצפה" } as never));
    await start(p.plantId, woId, "mount");
    must(await pallet.createPallet({ woId, qty: 700, print: false } as never));
    assert.deepEqual(await state(woId), [0, []]);
    const out = (await raw(`select sum(qty)::int as q from pallets where source_wo_id = $1 and kind = 'split' and from_center = 'mount'`, [woId]))[0] as { q: number };
    assert.equal(out.q, 2700);
});

test("adding quantity at the station only at the job's first station; not while it is open or moved on", async () => {
  {
    const uid = `xb-${crypto.randomUUID().slice(0, 8)}`;
    await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
    asUser(uid);
    const p = must(await api.bootstrap({ plantName: "מפעל אחרי השבוע" }));
    const later = await emptied(p.plantId, ["print", "mount", "ship"], 2000, [2000]);
    assert.equal(must(await api.getJobCard(later)).addQty, null);
    fails(await api.addStationQty({ woId: later, qty: 100, reason: "עוד משטח" } as never), /בתחנה הראשונה/);

    const first = await emptied(p.plantId, ["mount", "ship"], 1000, [1000]);
    assert.deepEqual(must(await api.getJobCard(first)).addQty, { centerId: "mount", max: 1000 });
    must(await api.addStationQty({ woId: first, qty: 100, reason: "עוד משטח" } as never));
    assert.deepEqual(await state(first), [100, ["mount"]]);

    // still open at the station: report what is there
    const open = await emptied(p.plantId, ["mount", "ship"], 1000, [600]);
    assert.equal(must(await api.getJobCard(open)).addQty, null);
    fails(await api.addStationQty({ woId: open, qty: 100, reason: "עוד משטח" } as never), /יש עוד כמות|פעילה/);
  }
});
