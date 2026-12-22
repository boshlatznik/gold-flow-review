// פקע 1003424 (בעלים 17.11: "1003424/8 ... 5,000 — תחזיר את זה לתחנת ההצמדה. דווח בטעות").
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

test("migration 0222 takes back only pallet 8 of 1003424 (5,000 by mistake): 5,000 back at mounting, pallets 9 on stay, later undo keeps them; only on an exact match, once", async () => {
  const uid = `p8-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל 1003424" }));
  const { id: orderId } = must(await api.createOrder({ jobNo: "883424", orderNo: "660409", customer: "לקוח א", itemCode: "105139-2503#04", description: "דיספליי", qty: 13325, gross: 13325, dueDate: "2026-12-09" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 13325, gross: 13325 }));
  await raw(`update work_orders set wo_no = '1003424' where id = $1`, [woId]);
  must(await api.saveRoute({ woId, centers: ["mount", "ship"] }));
  must(await api.releaseWork([woId]));
  for (let i = 0; i < 7; i++) must(await pallet.createPallet({ woId, qty: 1000, print: false } as never));
  const eight = must(await pallet.createPallet({ woId, qty: 5000, print: false } as never));
  assert.equal(eight.palletNo, "8");
  must(await pallet.createPallet({ woId, qty: 1000, print: false } as never));
  must(await pallet.createPallet({ woId, qty: 325, print: false } as never));

  const job = async () => (await raw(`select qty, status from work_orders where id = $1`, [woId]))[0] as { qty: number; status: string };
  const active = async () => ((await raw(`select center_id from route_steps where work_order_id = $1 and status = 'active'`, [woId])) as { center_id: string }[]).map((s) => s.center_id);
  const subs = async () => ((await raw(`select wo_no from work_orders where plant_id = $1 and wo_no like '1003424/%' order by created_at`, [p.plantId])) as { wo_no: string }[]).map((r) => r.wo_no);
  assert.deepEqual([(await job()).status, Number((await job()).qty)], ["done", 0], "as on live: everything left mounting");

  const file = readFileSync(fileURLToPath(new URL("../../migrations/0222_job_1003424_pallet8_back.sql", import.meta.url)), "utf8");
  // pallet 8 already in a scan draft: not as checked, nothing done
  const eightId = ((await raw(`select id from work_orders where wo_no = '1003424/8' and plant_id = $1`, [p.plantId]))[0] as { id: string }).id;
  await raw(`insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot) values ('p8-touch', $1, $2, 'trait', 'בדיקה', 'system', '{}')`, [p.plantId, eightId]);
  await raw(file);
  assert.equal((await subs()).length, 10, "pallet 8 was touched: untouched");
  await raw(`delete from movements where id = 'p8-touch'`);

  await raw(file);
  const after = await job();
  assert.deepEqual([after.status, Number(after.qty), await active()], ["released", 5000, ["mount"]], "5,000 back at mounting");
  assert.deepEqual(await subs(), ["1003424/1", "1003424/2", "1003424/3", "1003424/4", "1003424/5", "1003424/6", "1003424/7", "1003424/9", "1003424/10"], "only pallet 8 left");
  const signs = (await raw(`select pallet_no from pallets where source_wo_id = $1 order by created_at`, [woId])) as { pallet_no: string }[];
  assert.ok(!signs.some((s) => s.pallet_no === "8"), "its sign is gone too");
  const note = (await raw(`select summary from movements where id = 'fix-1003424-8'`))[0] as { summary: string };
  assert.match(note.summary, /5,000 חזרו להצמדה/);

  await raw(file);
  assert.deepEqual([Number((await job()).qty), (await subs()).length], [5000, 9], "running again changes nothing");

  // undo from the end afterwards: pallet 10 comes back to mounting, and the 5,000 stay
  const last = must(await api.getInquiry(woId as never)).movements.find((m) => m.kind === "pallet" && m.canUndo)!;
  assert.match(last.summary, /משטח 10/);
  must(await api.undoMovement({ id: last.id, reason: "בדיקה" } as never));
  assert.deepEqual([(await job()).status, Number((await job()).qty), await active()], ["released", 5325, ["mount"]]);
});
