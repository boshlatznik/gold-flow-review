// 192561 (בעלים 22.11): "משטח 1+2+3 ... המשטחים נמצאים אצל אמג'ד אבל הסריקה נותנת הודעה שהמשטחים נסרקו", ואחרי ההסבר "כן תתקן".
// הסריקה סירבה ("הכמות של ההזמנה כבר יצאה בתעודה"): במלאי 5,000 − 3,724 = 1,276, ועל המשטחים 2,600. H192561 (1,324, 25.10) יצאה
// לפני החזרה לשטאנץ של 15.11 ונספרה פעמיים. מיגרציה 0259: תיקון מלאי +1,324 עם תנועה בפקע, וביטול התנועה מבטל אותו.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { raw, asUser, execSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { stockByOrder } from "@/lib/mes/api/stock";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const run = (f: string) => execSql(readFileSync(`migrations/${f}`, "utf8"));
const migrate = async () => {
  await run("0259_stock_fix_192561.sql");
  await run("0260_stock_fix_192561_done.sql");
};

test("0259 + 0260: +1,324 to order 73/051184's stock with a 'תיקון מלאי' movement on 192561; only on an exact match, once; undoing the movement takes it back out", async () => {
  const uid = `sf-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים', $2, true)`, [uid, `${uid}@t.test`]);
  asUser(uid);
  const { plantId } = must(await api.bootstrap({ plantName: "מפעל מלאי" })) as { plantId: string };
  const job = async (jobNo: string, orderNo: string) => {
    const { id: orderId } = must(await api.createOrder({ jobNo, orderNo, customer: "מיכלי דוגמה", itemCode: "52319", description: "מגש אירוח", qty: 4000, gross: 4000, dueDate: "2026-12-08" }));
    const { id: woId } = must(await api.advanceOrder({ orderId, qty: 4000, gross: 4000 }));
    must(await api.saveRoute({ woId, centers: ["glue", "ship"] }));
    must(await api.releaseWork([woId]));
    const machine = (await raw(`select id from machines where plant_id = $1 and center_id = 'glue' limit 1`, [plantId]))[0] as { id: string };
    must(await api.startSetup({ woId, machineId: machine.id }));
    must(await api.startRun(woId));
    must(await api.finishStep({ woId }));
    // התעודה של אוקטובר: 1,324, כמו H192561
    const note = must(await api.createDelivery({ lines: [{ orderId, qty: 1324 }] } as never)) as { id: string };
    must(await api.issueDelivery(note.id));
    return { orderId, woId, noteId: note.id };
  };
  const real = await job("192561", "73/051184");
  const other = await job("192562", "73/051185");
  const stock = async (orderId: string) => (await stockByOrder(plantId, [orderId])).get(orderId)!;
  const before = await stock(real.orderId);
  assert.equal(before.available, 4000 - 1324);

  // לא התאמה מדויקת: התעודה בשם אחר, הפקע לא מהישנה — כלום
  await migrate();
  assert.equal(Number(((await raw(`select count(*)::int as n from stock_fixes`))[0] as { n: number }).n), 0);

  await raw(`update deliveries set doc_no = 'H192561' where id = $1`, [real.noteId]);
  await raw(`update work_orders set legacy_no = wo_no where id in ($1, $2)`, [real.woId, other.woId]);
  await raw(`update deliveries set doc_no = 'H192562' where id = $1`, [other.noteId]);
  // באתר החי האב "פוצלה": done, כל הכמות יצאה במשטחים. 0259 בדקה רק released ולא נגעה בו
  await raw(`update work_orders set status = 'done' where id = $1`, [real.woId]);
  await run("0259_stock_fix_192561.sql");
  assert.equal(Number(((await raw(`select count(*)::int as n from stock_fixes`))[0] as { n: number }).n), 0, "0259 alone: nothing on a done job (live 22.11)");
  const deltas = async () => must(await api.getJobCard(real.woId)).movements.filter((m) => m.kind !== "stock").map((m) => [m.id, m.qtyDelta]);
  const deltasBefore = await deltas();
  await migrate();
  // באתר החי 22.11 הכרטיס הראה +3,854 בתיקון ו־−3,854 בפחת שלפניו: צילום בלי ריצות נמדד ככמות
  assert.deepEqual(await deltas(), deltasBefore, "the movements before it keep their quantities");
  assert.equal(must(await api.getJobCard(real.woId)).movements.find((m) => m.kind === "stock")!.qtyDelta, null, "a stock fix has no station quantity");
  const fixes = (await raw(`select order_id, qty, undone_at from stock_fixes`)) as { order_id: string; qty: number; undone_at: string | null }[];
  assert.deepEqual(fixes.map((f) => [f.order_id, Number(f.qty), f.undone_at]), [[real.orderId, 1324, null]], "only 192561's order");
  await migrate();
  assert.equal(Number(((await raw(`select count(*)::int as n from stock_fixes`))[0] as { n: number }).n), 1, "running again changes nothing");

  // החשבון: בפקע שאינה מהישנה המלאי הוא הכמות בממתין, כדי לראות את התיקון לבד
  await raw(`update work_orders set legacy_no = '' where id = $1`, [real.woId]);
  assert.equal((await stock(real.orderId)).available, 4000, "1,324 back in the warehouse");
  assert.equal((await stock(real.orderId)).taken, 1324, "what went out is still what went out");
  assert.equal((await stock(other.orderId)).available, 4000 - 1324, "another order untouched");

  const move = must(await api.getJobCard(real.woId)).movements.find((m) => m.id === "sf-192561-1324")!;
  assert.equal(move.kind, "stock");
  assert.match(move.summary, /תיקון מלאי.*\+1,324/);
  assert.equal(move.canUndo, true);
  const steps = async () => ((await raw(`select center_id, status from route_steps where work_order_id = $1 order by seq`, [real.woId])) as { center_id: string; status: string }[]).map((s) => `${s.center_id}:${s.status}`);
  const routeBefore = await steps();
  must(await api.undoMovement({ id: move.id, reason: "בדיקה" } as never));
  assert.equal((await stock(real.orderId)).available, 4000 - 1324, "undo takes the correction out");
  assert.deepEqual(await steps(), routeBefore, "the job itself doesn't move");
  const row = (await raw(`select undone_at from stock_fixes where id = 'sf-192561-1324'`))[0] as { undone_at: string | null };
  assert.ok(row.undone_at, "the row stays, marked undone");
});
