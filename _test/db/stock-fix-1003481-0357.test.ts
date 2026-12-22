// 1003481 (הבעלים 9.12, הועבר דרך ה־CTO): "264 יח שלא יצא להם שלט - תוסיף כמות של 264 לתעודה". מיגרציה 0357: תיקון מלאי +264 להזמנה 73/051335,
// עם תנועה 'stock' בפקע. נכשלת (RAISE) כשההזמנה / הפקע לא כפי שצריך, או כשהתיקון כבר קיים. מזהה ההזמנה החי מוחלף כאן במזהה של הבדיקה.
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
const LIVE = "484bd47b-c5a0-414f-9e93-41eeca98e393";
const sqlFor = (orderId: string) => readFileSync("migrations/0357_stock_fix_1003481_264.sql", "utf8").replaceAll(LIVE, orderId);

test("0357: +264 to order 73/051335 with a 'stock' movement on 1003481; refuses a second run and a wrong order", async () => {
  const uid = `sf-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים', $2, true)`, [uid, `${uid}@t.test`]);
  asUser(uid);
  const { plantId } = must(await api.bootstrap({ plantName: "מפעל 0357" })) as { plantId: string };
  const { id: orderId } = must(await api.createOrder({ jobNo: "1003481", orderNo: "73/051335", customer: "לקוח ד", itemCode: "52175", description: "קופסה", qty: 4000, gross: 4000, dueDate: "2026-12-20" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 4000, gross: 4000 }));
  const before = (await stockByOrder(plantId, [orderId])).get(orderId)!;

  await execSql(sqlFor(orderId));
  const fix = (await raw(`select qty, work_order_id, by_name, undone_at from stock_fixes where order_id = $1`, [orderId])) as { qty: number; work_order_id: string; by_name: string; undone_at: string | null }[];
  assert.equal(fix.length, 1);
  assert.deepEqual([Number(fix[0]!.qty), fix[0]!.work_order_id, fix[0]!.by_name, fix[0]!.undone_at], [264, woId, "CTO (the owner approved 9.12)", null]);
  const mv = (await raw(`select kind, summary from movements where id = 'sf-1003481-264' and work_order_id = $1`, [woId])) as { kind: string; summary: string }[];
  assert.equal(mv[0]?.kind, "stock");
  assert.match(mv[0]!.summary, /\+264/);
  const after = (await stockByOrder(plantId, [orderId])).get(orderId)!;
  assert.equal(after.limit - before.limit, 264);

  await assert.rejects(() => execSql(sqlFor(orderId)), /already exists/);
  // another database (no such order): nothing happens, no error
  await execSql(sqlFor("no-such-order"));
  // the order is there but is not 52175 / 73/051335: refused
  await raw(`update orders set item_code = '99999' where id = $1`, [orderId]);
  await assert.rejects(() => execSql(sqlFor(orderId)), /expected 52175/);
  assert.equal(((await raw(`select count(*)::int as n from stock_fixes where order_id = $1`, [orderId])) as { n: number }[])[0]!.n, 1);
});
