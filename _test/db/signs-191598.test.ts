// לקוח לח 191598, 191599 (בעלים 18.11, צילומי שלטים ישנים: "תוציא שילוט חדש למדפסת המשרד", "אתה תוציא את כולם בתור משטחים,
// גם אם אתה רואה שניים שהם משטח זהה כביכול. הם הוציאו שילוט על אותו מספר לשני משטחים שונים").
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { raw, asUser, execSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { listPallets } from "@/lib/mes/pallet-api";
import { stockByOrder } from "@/lib/mes/api/stock";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const migrate = () => execSql(readFileSync("migrations/0241_signs_191598_191599.sql", "utf8"));

test("migration 0241 records a pallet for every old sign of 191598 (5) and 191599 (3), each with its own number, waiting at shipping so the job card prints them; they already left on Hashavshevet notes, so the warehouse doesn't go up and no second note; only on an exact match, once", async () => {
  const uid = `sg-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים', $2, true)`, [uid, `${uid}@t.test`]);
  asUser(uid);
  const { plantId } = must(await api.bootstrap({ plantName: "מפעל שלטים" })) as { plantId: string };
  // כמו באתר החי: פקע ישנה בממתין למשלוח שיצאה במלואה בתעודות חשבשבת (התאמת הכמויות: H<פקע>, legacy_shipped, נלקח מהמחסן)
  const make = async (no: string, item: string) => {
    const { id: orderId } = must(await api.createOrder({ jobNo: `7${no}`, orderNo: "עובד מייל 6.10", customer: 'לקוח לח תעשייה ומסחר בע"מ', itemCode: item, description: "רביעיית פילטונה", qty: 200000, gross: 200000, dueDate: "2026-10-27" }));
    const { id } = must(await api.advanceOrder({ orderId, qty: 200000, gross: 200000 }));
    must(await api.saveRoute({ woId: id, centers: ["pack", "ship"] }));
    must(await api.releaseWork([id]));
    await raw(`update work_orders set wo_no = $1, legacy_no = $1 where id = $2`, [no, id]);
    await raw(`update route_steps set status = case center_id when 'ship' then 'active' else 'done' end where work_order_id = $1`, [id]);
    await raw(`insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot, created_at) values ($1, $2, $3, 'legacy', 'העברה: אריזה → ממתין למשלוח · 28,800 יח׳', $4, '{}', '2026-10-28T10:00:00Z')`, [`t-${no}`, plantId, id, uid]);
    must(await api.hashReconcile({ apply: true, rows: [{ job: no, cat: "full", qty: 200000, docs: [{ n: `8${no.slice(-3)}1`, q: 100000, d: "20261025" }, { n: `8${no.slice(-3)}2`, q: 100000, d: "20261029" }] }] } as never));
    return { id, orderId };
  };
  const a = await make("191598", "066582");
  const b = await make("191599", "066513");
  const shipped = (await raw(`select count(*)::int as n from work_orders where id in ($1, $2) and status = 'done' and legacy_shipped`, [a.id, b.id]))[0] as { n: number };
  assert.equal(shipped.n, 2, "as on live: both left in Hashavshevet");
  const stockBefore = await stockByOrder(plantId, [a.orderId, b.orderId]);
  assert.equal(stockBefore.get(a.orderId)?.taken, 200000);

  // לא כמו בבדיקה (כבר יש משטח לאחת מהן): לא נעשה כלום בשתיהן
  await raw(`insert into pallets (id, plant_id, source_wo_id, pallet_no, qty, from_center, to_center, kind, copies, with_logo, operator_name, machine_name, printer_name, customer, order_no, item_code, description, wo_no, dest_wo_no) values ('x', $1, $2, '9', 1, 'pack', 'ship', 'split', 1, true, '', '', '', '', '', '', '', '191599', '')`, [plantId, b.id]);
  await migrate();
  assert.equal(must(await listPallets(a.id as never)).length, 0, "one of them not as checked: nothing done");
  await raw(`delete from pallets where id = 'x'`);

  await migrate();
  const signs = async (id: string) => must(await listPallets(id as never)).map((p) => [p.palletNo, p.qty]).sort();
  assert.deepEqual(await signs(a.id), [["1", 28800], ["2", 28800], ["3", 28800], ["4", 28800], ["5", 22570]], "191598: five pallets, each its own number; the hand-corrected one 22,570");
  assert.deepEqual(await signs(b.id), [["1", 28800], ["2", 28800], ["3", 28800]], "191599: three pallets");
  const jobs = (await raw(`select wo_no, status, legacy_shipped, (select count(*)::int from route_steps s where s.work_order_id = w.id and s.status <> 'done') as open from work_orders w where wo_no like '19159_/%' order by wo_no`)) as { wo_no: string; status: string; legacy_shipped: boolean; open: number }[];
  assert.equal(jobs.length, 8);
  assert.ok(jobs.every((j) => j.status === "released" && !j.legacy_shipped && j.open === 1), "waiting at shipping, shown in its queue");
  const after = await stockByOrder(plantId, [a.orderId, b.orderId]);
  // כבר יצאו בתעודות חשבשבת: מה שמותר להנפיק נשאר 0, וסריקה לתעודה חדשה נעצרת — אין תעודה שנייה על אותה סחורה
  for (const o of [a.orderId, b.orderId]) {
    assert.equal(after.get(o)?.available, 0, "the warehouse doesn't go up");
    assert.equal(after.get(o)?.limit, 0, "nothing to issue again");
  }
  const date = (await raw(`select min(created_at) as at from pallets where source_wo_id = $1`, [a.id]))[0] as { at: Date };
  assert.equal(new Date(date.at).toISOString().slice(0, 10), "2026-10-28", "the sign's date is the last transfer into shipping");

  await migrate();
  const again = (await raw(`select count(*)::int as n from pallets where source_wo_id in ($1, $2)`, [a.id, b.id]))[0] as { n: number };
  assert.equal(again.n, 8, "running again changes nothing");
});
