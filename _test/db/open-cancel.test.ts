// "מחיקה" במסך פתיחת הפקע (בעלים, 20.10.2026 — ביטול השורה בהזמנה): הפקע נמחקת, השורה נשארת בהזמנה מבוטלת עם הסיבה,
// נרשם עדכון בהיסטוריה של ההזמנה, וההזמנה לא נעלמת גם כשזו השורה היחידה.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { raw, asUser, execSql } from "@/lib/db";
import * as api from "@/lib/mes/api";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

test("deleting on the job-opening screen cancels the line in the order: the job is gone from the opening list, the line stays 'בוטלה' with the reason, the order's history has the update, and an order whose only line it was does not disappear", async () => {
  const uid = `oc-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "תם", `${uid}@t.test`]);
  asUser(uid);
  const { plantId } = must(await api.bootstrap({ plantName: "מפעל ביטולים" }));
  const jobNo = String(720000 + Math.floor(Math.random() * 99999));
  const { id } = must(await api.createOrder({ jobNo, orderNo: "PO-CANCEL", customer: "לקוח ביטול", itemCode: "CAN-1", description: "מארז", qty: 1000, gross: 1000, dueDate: "2026-12-01" } as never));
  const code = ((await raw(`select order_code from orders where id = $1`, [id]))[0] as { order_code: string }).order_code;
  assert.ok(must(await api.listOpenOrders({} as never)).some((r) => r.id === id));

  const n = must(await api.deleteOpenOrders({ ids: [id], reason: "נפתחה פעמיים" } as never));
  assert.equal(n, 1);
  assert.ok(!must(await api.listOpenOrders({} as never)).some((r) => r.id === id), "no longer waiting to be opened");
  const row = (await raw(`select cancelled_at is not null as cancelled, cancel_reason from orders where id = $1`, [id]))[0] as { cancelled: boolean; cancel_reason: string };
  assert.deepEqual(row, { cancelled: true, cancel_reason: "נפתחה פעמיים" }, "the line stays in the order");
  assert.equal(Number((await raw(`select count(*)::int as n from work_orders where order_id = $1`, [id]))[0]!.n), 0, "the job is deleted");
  const doc = must(await api.getOrderConfirmation(code as never));
  assert.deepEqual([doc.lines.length, doc.lines[0]!.cancelled, doc.lines[0]!.cancelReason, doc.revision], [1, true, "נפתחה פעמיים", 1], "the order is still there, its only line cancelled, revision 1");
  const hist = (await raw(`select reason, changes, changed_by_name from order_changes where plant_id = $1 and order_code = $2`, [plantId, code]))[0] as { reason: string; changes: string; changed_by_name: string };
  assert.match(hist.reason, /ביטול ממסך פתיחת הפקע: נפתחה פעמיים/);
  assert.match(JSON.parse(hist.changes)[0], new RegExp(`בוטלה שורה ${jobNo} · CAN-1 מארז · 1,000 — נפתחה פעמיים`));
  assert.equal(hist.changed_by_name.length > 0, true);

  // בעלים 8.11, 192289: ברשימת השאילתא רואים מי ביטל ולמה
  const found = must(await api.searchJobs({ q: jobNo } as never)).rows.find((r) => r.woNo === jobNo)!;
  assert.deepEqual([found.status, found.cancel?.by, found.cancel?.reason, found.cancel?.legacy, Boolean(found.cancel?.at)], ["cancelled", hist.changed_by_name, "נפתחה פעמיים", false, true]);

  // בעלים 8.11, 192289: הזמנה בלי מספר פנימי (מהישנה) אין לה יומן שינויים, והשם נשמר על השורה; החזרה מביטול מנקה הכל
  await raw(`update orders set order_code = null where id = $1`, [id]);
  must(await api.restoreOpenOrders({ ids: [id] } as never));
  assert.ok(must(await api.listOpenOrders({} as never)).some((r) => r.id === id), "back on the opening screen");
  assert.equal(must(await api.searchJobs({ q: jobNo } as never)).rows.find((r) => r.woNo === jobNo)!.status, "open");
  must(await api.deleteOpenOrders({ ids: [id], reason: "שוב" } as never));
  const again = must(await api.searchJobs({ q: jobNo } as never)).rows.find((r) => r.woNo === jobNo)!;
  assert.deepEqual([again.cancel?.by, again.cancel?.reason, again.orderOnly], [hist.changed_by_name, "שוב", true]);

  // a job already on the floor is still refused here: flows.test.ts ("deleteOpenOrders is all-or-nothing")
});

test("a job cancelled in the old system (owner 8.11): the card says so and that nobody recorded who or why; a job that isn't cancelled has no note", async () => {
  const uid = `oc-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "תם", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל ביטולים ישן" }));
  const jobNo = String(730000 + Math.floor(Math.random() * 99999));
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: "PO-OLD", customer: "לקוח ישן", itemCode: "OLD-1", description: "מארז", qty: 1000, gross: 1000, dueDate: "2026-12-01" } as never));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 1000, gross: 1000 } as never));
  assert.equal(must(await api.getJobCard(woId as never)).cancel, null);
  await raw(`update work_orders set status = 'cancelled', legacy_no = $1 where id = $2`, [jobNo, woId]);
  const c = must(await api.getJobCard(woId as never)).cancel;
  assert.deepEqual(c, { by: "", at: "", reason: "", legacy: true });
});

test("every cancel and every restore is logged and never erased (owner 18.11, 192289: \"תחזיר חזרה ותנהל רישום לדבר כזה - ביטול הזמנה צריך להיות מתועד!\"): who, when, why; after a restore the job card still shows the cancellation; lines already cancelled enter the log, and 192289 gets its history", async () => {
  const uid = `ol-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "תם", `${uid}@t.test`]);
  asUser(uid);
  const { plantId } = must(await api.bootstrap({ plantName: "מפעל יומן ביטולים" }));
  const jobNo = String(740000 + Math.floor(Math.random() * 99999));
  const { id } = must(await api.createOrder({ jobNo, orderNo: "PO-LOG", customer: "לקוח יומן", itemCode: "LOG-1", description: "מארז", qty: 1000, gross: 1000, dueDate: "2026-12-01" } as never));
  // a line from the old system: no internal order number, so no order history either
  await raw(`update orders set order_code = null where id = $1`, [id]);

  must(await api.deleteOpenOrders({ ids: [id], reason: "לא נכונה" } as never));
  must(await api.restoreOpenOrders({ ids: [id] } as never));
  const row = (await raw(`select cancelled_at, cancel_reason, cancelled_by_name from orders where id = $1`, [id]))[0] as { cancelled_at: Date | null; cancel_reason: string; cancelled_by_name: string };
  assert.deepEqual([row.cancelled_at, row.cancel_reason, row.cancelled_by_name], [null, "", ""], "the line itself is open again");
  const log = (await raw(`select action, reason, by_name from order_cancellations where order_id = $1 order by at, id`, [id])) as { action: string; reason: string; by_name: string }[];
  assert.deepEqual(log.map((l) => [l.action, l.reason, l.by_name]), [["cancel", "לא נכונה", "תם"], ["restore", "הוחזרה ממסך פתיחת הפקע", "תם"]], "both stay in the log");

  // opened as a job: the card shows the history
  const { id: woId } = must(await api.advanceOrder({ orderId: id, qty: 1000, gross: 1000 } as never));
  const card = must(await api.getJobCard(woId as never));
  assert.equal(card.cancel, null, "not cancelled now");
  assert.deepEqual(card.cancelLog.map((e) => [e.action, e.by, e.reason]), [["cancel", "תם", "לא נכונה"], ["restore", "תם", "הוחזרה ממסך פתיחת הפקע"]]);

  // the migration: a line already cancelled enters the log as recorded (no name = not recorded); 192289 gets its cancel and restore; running twice adds nothing
  const { id: old } = must(await api.createOrder({ jobNo: String(Number(jobNo) + 1), orderNo: "PO-OLD", customer: "לקוח יומן", itemCode: "LOG-2", description: "מארז", qty: 500, gross: 500, dueDate: "2026-12-01" } as never));
  await raw(`update orders set cancelled_at = '2026-11-03T10:00:00Z', cancel_reason = 'ישן', cancelled_by_name = '' where id = $1`, [old]);
  const { id: g } = must(await api.createOrder({ jobNo: "192289", orderNo: "73/051152", customer: 'לקוח ד בע"מ', itemCode: "51502", description: "במה לבנה", qty: 4000, gross: 4000, dueDate: "2026-11-01" } as never));
  const file = readFileSync("migrations/0242_order_cancellations.sql", "utf8");
  await execSql(file);
  await execSql(file);
  const of = async (orderId: string) => ((await raw(`select action, reason, by_name from order_cancellations where order_id = $1 order by at, id`, [orderId])) as { action: string; reason: string; by_name: string }[]).map((l) => [l.action, l.reason, l.by_name]);
  assert.deepEqual(await of(old), [["cancel", "ישן", ""]]);
  const g289 = await of(g);
  assert.deepEqual(g289.map((l) => [l[0], l[2]]), [["cancel", ""], ["restore", "תם"]], "192289: cancelled with no name, restored by the owner");
  assert.equal(g289[0]![1], "לא נכונה");
  assert.equal(((await raw(`select count(*)::int as n from order_cancellations where order_id = $1`, [id]))[0] as { n: number }).n, 2, "the migration doesn't touch lines already logged");
  void plantId;
});
