// פקע 190631 (בעלים 17.11, צילום השאילתא: "תוסיף עוד 3000 יח' בממתין למשלוח").
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { stockByOrder } from "@/lib/mes/api/stock";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

test("migration 0220 puts 190631 back at shipping with 3,000 in the warehouse (6,000 already out on H190631); only on an exact match, once", async () => {
  const uid = `x9-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל 190631" }));
  const { id: orderId } = must(await api.createOrder({ jobNo: "880631", orderNo: "תם ווטסאפ 17.9", customer: "לקוח יט", itemCode: "BOX1681", description: "חבק לשמיכה", qty: 6000, gross: 6000, dueDate: "2026-10-08" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 7800, gross: 7800 }));
  must(await api.saveRoute({ woId, centers: ["paper", "prepress", "print", "lam", "die", "cut", "pack", "ship"] }));
  // as on live: imported from the old system, every station done, closed by the Hashavshevet match of 1.11
  await raw(`update work_orders set legacy_no = '190631', status = 'done', legacy_shipped = true, qty = 7800, gross_qty = 7800, qty_in_sheets = false where id = $1`, [woId]);
  await raw(`update route_steps set status = 'done' where work_order_id = $1`, [woId]);
  await raw(`insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot) values ($1, $2, $3, 'legacy', 'העברה: אריזה → ממתין למשלוח · 5,000 יח׳', 'system', '{}')`, [`lg-${woId}`, p.plantId, woId]);
  await raw(`insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot) values ($1, $2, $3, 'shipped', 'יצאה ללקוח בחשבשבת', 'system', '{}')`, [`sh-${woId}`, p.plantId, woId]);
  const docId = `d-${woId}`;
  await raw(
    `insert into deliveries (id, plant_id, doc_no, customer, status, created_by, created_by_name, doc_date, issued_at, issued_by_name, shipped_at, shipped_by_name, internal_note)
     values ($1, $2, 'H190631', 'לקוח יט', 'shipped', $3, 'מנהל', '2026-11-01', now(), 'מנהל', now(), 'מנהל', 'יצא בחשבשבת')`,
    [docId, p.plantId, uid],
  );
  await raw(`insert into delivery_lines (id, delivery_id, order_id, item_code, description, qty, order_no, job_no, details) values ($1, $2, $3, 'BOX1681', 'חבק לשמיכה', 6000, 'תם ווטסאפ 17.9', '190631', '')`, [`l-${woId}`, docId, orderId]);
  await raw(`insert into delivery_stock_moves (id, plant_id, delivery_id, line_id, order_id, job_no, item_code, qty, kind, created_by_name) values ($1, $2, $3, $4, $5, '190631', 'BOX1681', 6000, 'issue', 'מנהל')`, [`mv-${woId}`, p.plantId, docId, `l-${woId}`, orderId]);

  const job = async () => (await raw(`select qty, status, legacy_shipped from work_orders where id = $1`, [woId]))[0] as { qty: number; status: string; legacy_shipped: boolean };
  const active = async () => ((await raw(`select center_id from route_steps where work_order_id = $1 and status = 'active'`, [woId])) as { center_id: string }[]).map((s) => s.center_id);
  const inStock = async () => (await stockByOrder(p.plantId, [orderId])).get(orderId)?.available ?? 0;
  assert.equal(await inStock(), 0, "the owner's screen: nothing waiting");

  const file = readFileSync(fileURLToPath(new URL("../../migrations/0220_job_190631_add_3000.sql", import.meta.url)), "utf8");
  await raw(file);
  assert.equal((await job()).status, "done", "another job number: untouched");
  await raw(`update work_orders set wo_no = '190631' where id = $1`, [woId]);

  // a second note on the order: not as checked, nothing done
  await raw(`update delivery_stock_moves set qty = 5000 where id = $1`, [`mv-${woId}`]);
  await raw(file);
  assert.equal((await job()).status, "done", "stock moves differ: untouched");
  await raw(`update delivery_stock_moves set qty = 6000 where id = $1`, [`mv-${woId}`]);

  await raw(file);
  const after = await job();
  assert.deepEqual([after.status, Number(after.qty), after.legacy_shipped, await active()], ["released", 9000, false, ["ship"]]);
  assert.equal(await inStock(), 3000, "3,000 waiting to ship");
  const shipped = (await raw(`select undone_at from movements where id = $1`, [`sh-${woId}`]))[0] as { undone_at: string | null };
  assert.ok(shipped.undone_at, "the closing by Hashavshevet is no longer the job's state");
  const note = (await raw(`select summary from movements where id = 'fix-190631-add-3000'`))[0] as { summary: string };
  assert.match(note.summary, /תוספת 3,000 יח׳ בממתין למשלוח/);

  await raw(file);
  assert.deepEqual([Number((await job()).qty), await inStock()], [9000, 3000], "running again changes nothing");
});
