// פקע 192561 (בעלים 15.11): "את הכמות הזאת בלבד תחזיר לתחנת השטאנץ" — 3,854 יח׳ בממתין למשלוח חוזרות לשטאנץ כ־1,927 גל׳.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as pallet from "@/lib/mes/pallet-api";
import { giveDots } from "./die-helper.ts";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

test("migration 0197 sends 192561's 3,854 units at 'ממתין למשלוח' back to the die as 1,927 sheets; the die pallet turns them back into 3,854 units; undoing it returns the job to shipping; only on an exact match", async () => {
  const uid = `d97-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל 192561" }));
  const { id: orderId } = must(await api.createOrder({ jobNo: "880561", orderNo: "73/051184", customer: "לקוח ד", itemCode: "52319", description: "מגש אירוח", qty: 4000, gross: 4000, dueDate: "2026-12-08" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 4000, gross: 4000 }));
  must(await api.saveRoute({ woId, centers: ["print", "die", "glue", "pack", "ship"] }));
  must(await api.releaseWork([woId]));
  // המצב שבצילום: הכול בוצע, ממתין למשלוח פעיל עם 3,854 יח׳, 2 יח׳ במבלט
  await raw(`update orders set per_sheet = 2 where id = $1`, [orderId]);
  await raw(`update route_steps set status = case when center_id = 'ship' then 'active' else 'done' end where work_order_id = $1`, [woId]);
  await raw(`update work_orders set qty = 3854, gross_qty = 3854, qty_in_sheets = true where id = $1`, [woId]);
  const job = async () => (await raw(`select qty, status from work_orders where id = $1`, [woId]))[0] as { qty: number; status: string };
  const steps = async () => ((await raw(`select center_id, status from route_steps where work_order_id = $1 order by seq`, [woId])) as { center_id: string; status: string }[]).map((s) => `${s.center_id}:${s.status}`).join(" ");

  const file = readFileSync(fileURLToPath(new URL("../../migrations/0197_job_192561_back_to_die.sql", import.meta.url)), "utf8");
  await raw(file);
  assert.equal(Number((await job()).qty), 3854, "another job number: untouched");
  await raw(`update work_orders set wo_no = '192561' where id = $1`, [woId]);
  await raw(file);
  assert.equal(Number((await job()).qty), 1927);
  assert.equal(await steps(), "print:done die:active glue:pending pack:pending ship:pending");
  await raw(file);
  assert.equal(Number((await job()).qty), 1927, "running again changes nothing");
  const move = must(await api.getJobCard(woId)).movements.find((m) => m.id === "fix-192561-die")!;
  assert.match(move.summary, /3,854 יח׳, חזרה לשטאנץ = 1,927 גל׳/);

  // ביטול: חוזרת לממתין למשלוח עם 3,854
  assert.equal(move.canUndo, true);
  must(await api.undoMovement({ id: move.id, reason: "בדיקה" } as never));
  assert.equal(Number((await job()).qty), 3854);
  assert.equal(await steps(), "print:done die:done glue:done pack:done ship:active");
  await raw(`delete from movements where work_order_id = $1 and (id = 'fix-192561-die' or kind = 'undo')`, [woId]);
  await raw(file);
  assert.equal(Number((await job()).qty), 1927);

  // בשטאנץ: משטח של 1,927 גל׳ יוצא כ־3,854 יח׳ להדבקה
  await giveDots();
  const machine = (await raw(`select id from machines where plant_id = $1 and center_id = 'die' limit 1`, [p.plantId]))[0] as { id: string };
  must(await api.startSetup({ woId, machineId: machine.id }));
  must(await api.startRun(woId));
  must(await pallet.createPallet({ woId, qty: 1927, print: false } as never));
  const out = (await raw(`select w.qty, (select center_id from route_steps s where s.work_order_id = w.id and s.status = 'active') as at from work_orders w where w.wo_no = '192561/1'`))[0] as { qty: number; at: string };
  assert.deepEqual([Number(out.qty), out.at], [3854, "glue"]);
});

test("migration 0197 leaves 192561 alone when it is on a delivery draft", async () => {
  const uid = `d98-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל 192561 טיוטה" }));
  // הפקע מהבדיקה הקודמת כבר לא תואמת; כאן פקע חדשה באותו מספר במפעל אחר
  await raw(`update work_orders set wo_no = '192561-old' where wo_no = '192561'`);
  const { id: orderId } = must(await api.createOrder({ jobNo: "880562", orderNo: "PO", customer: "לקוח", itemCode: "52319", description: "מגש", qty: 4000, gross: 4000, dueDate: "2026-12-08" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 4000, gross: 4000 }));
  must(await api.saveRoute({ woId, centers: ["print", "die", "glue", "pack", "ship"] }));
  must(await api.releaseWork([woId]));
  await raw(`update orders set per_sheet = 2 where id = $1`, [orderId]);
  await raw(`update route_steps set status = case when center_id = 'ship' then 'active' else 'done' end where work_order_id = $1`, [woId]);
  await raw(`update work_orders set qty = 3854, gross_qty = 3854, qty_in_sheets = true, wo_no = '192561' where id = $1`, [woId]);
  await raw(`insert into deliveries (id, plant_id, doc_no, customer, status) values ('dr-192561', $1, '26/M09999', 'לקוח', 'draft')`, [p.plantId]);
  await raw(`insert into delivery_lines (id, delivery_id, order_id, item_code, description, qty, order_no, job_no) values ('dl-192561', 'dr-192561', $1, '52319', 'מגש', 100, 'PO', '192561')`, [orderId]);
  await raw(readFileSync(fileURLToPath(new URL("../../migrations/0197_job_192561_back_to_die.sql", import.meta.url)), "utf8"));
  assert.equal(Number(((await raw(`select qty from work_orders where id = $1`, [woId]))[0] as { qty: number }).qty), 3854);
});
