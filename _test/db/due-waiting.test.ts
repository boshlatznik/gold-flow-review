// "ממתין ללא תאריך" (בעלים 29.10.2026: "תוסיף אפשרות - ממתין ללא תאריך"): אפשרות בחלון שינוי תאריך האספקה.
// ההזמנה מחכה לתאריך מהלקוח — התאריך האחרון נשאר מתחת (orders.due_date not null), ההמתנה בדגל (orders.due_waiting):
// בלי התראות איחור ובלי סיכון, ובכל מסך "ממתין ללא תאריך". בחירת תאריך מנקה; ביטול צעד אחורה מחזיר בשני הכיוונים.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as brief from "@/lib/mes/brief-api";
import * as due from "@/lib/mes/due-date-api";
import { loadRisk } from "@/lib/mes/risk-api";
import { loadGantt } from "@/modules/gantt/api";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
function fails<T>(r: R<T>, re?: RegExp): string {
  assert.equal(r.ok, false, `expected failure, got ok: ${JSON.stringify((r as { data: unknown }).data)?.slice(0, 200)}`);
  const e = (r as { error: string }).error;
  if (re) assert.match(e, re);
  return e;
}

async function newPlant(name: string) {
  const uid = `dw-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל בדיקה", `${uid}@t.test`]);
  asUser(uid);
  return must(await api.bootstrap({ plantName: name }));
}
const orderOf = async (orderId: string) =>
  (await raw(`select due_date, due_waiting, spec from orders where id = $1`, [orderId]))[0] as { due_date: string; due_waiting: boolean; spec: string };
const lastSlip = async (woId: string) =>
  ((await raw(`select id from movements where work_order_id = $1 and kind = 'slip' and undone_at is null order by created_at desc limit 1`, [woId]))[0] as { id: string }).id;

test("waiting without a date: the dialog option keeps the last date underneath; no lateness alert, unknown risk, no due on the Gantt; shown as waiting on the job card, search and order book; picking a date clears it; undo goes back both ways", async () => {
  const p = await newPlant("מפעל ממתין ללא תאריך");
  const wo = (await raw(`select id, order_id from work_orders where plant_id = $1 and wo_no = '241102'`, [p.plantId]))[0] as { id: string; order_id: string };
  const code = `DW${p.plantId.slice(0, 6)}`;
  // תאריך שכבר עבר: הפקע מאחרת (הבדיקה לא תלויה ביום שבו היא רצה)
  await raw(`update orders set due_date = '2026-01-05', order_code = $2 where id = $1`, [wo.order_id, code]);
  assert.equal(must(await brief.dailyBrief()).jobs.find((j) => j.woNo === "241102")?.level, "late", "late before");

  // בדיקה: בלי תאריך, בלי התראות איחור
  const pre = must(await due.previewDueChange({ woId: wo.id, waiting: true, reason: "בקשת לקוח" }));
  assert.deepEqual([pre.currentWaiting, pre.nextWaiting, pre.next, pre.gapDays], [false, true, "", 0]);
  assert.match(pre.alertAfter, /אין התראות איחור/);
  must(await due.changeDueDate({ woId: wo.id, waiting: true, reason: "בקשת לקוח" }));
  let o = await orderOf(wo.order_id);
  assert.deepEqual([o.due_date, o.due_waiting], ["2026-01-05", true], "the last date stays underneath");
  assert.equal(JSON.parse(o.spec).promisedDate, "", "no promised date on the order while waiting");
  const slip = (await raw(`select from_date, to_date, from_waiting, to_waiting from delivery_slips where order_id = $1`, [wo.order_id]))[0] as Record<string, unknown>;
  assert.deepEqual([slip.from_date, slip.to_date, slip.from_waiting, slip.to_waiting], ["2026-01-05", "2026-01-05", false, true]);
  fails(await due.changeDueDate({ woId: wo.id, waiting: true, reason: "בקשת לקוח" }), /כבר ממתינה/);

  // בלי איחור: לא במסך ההתראות, "לא ידוע" בדוח הסיכון, בלי "נדרש" בגאנט
  assert.equal(must(await brief.dailyBrief()).jobs.find((j) => j.woNo === "241102"), undefined, "no alert while waiting");
  const risk = must(await loadRisk());
  const row = [...risk.rows, ...risk.hidden.ship, ...risk.hidden.stale].find((x) => x.woNo === "241102")!;
  assert.deepEqual([row.waiting, row.due, row.level, row.daysLate], [true, "", "unknown", 0]);
  assert.ok(row.missing.some((m) => m.includes("ממתין ללא תאריך")), row.missing.join(" | "));
  assert.deepEqual(row.slips.at(-1) && [row.slips.at(-1)!.fromWaiting, row.slips.at(-1)!.toWaiting], [false, true]);
  const gantt = must(await loadGantt("week"));
  const bar = [...gantt.bars, ...gantt.pending].find((b) => b.woNo === "241102")!;
  assert.deepEqual([bar.dueWaiting, bar.due], [true, ""]);
  assert.notEqual(bar.state, "late");

  // מוצג כממתין: כרטיס הפקע, החיפוש, ספר ההזמנות ותיעוד השאילתא
  const card = must(await api.getJobCard(wo.id));
  assert.equal(card.dueWaiting, true);
  assert.ok(card.movements.some((m) => m.kind === "slip" && m.summary.includes("→ ממתין ללא תאריך")), "the movement says waiting");
  assert.equal(must(await api.searchJobs({ q: "241102" })).rows.find((x) => x.id === wo.id)?.dueWaiting, true);
  const book = must(await api.getOpenedOrder(code));
  assert.equal(book.dueWaiting, true);
  assert.equal(book.items.find((i) => i.orderId === wo.order_id)?.dueWaiting, true);
  assert.ok(book.history.some((h) => h.changes.some((c) => c.includes("→ ממתין ללא תאריך"))), JSON.stringify(book.history));
  // אישור ההזמנה ללקוח: "ייקבע בהמשך", לא התאריך הישן; רשימת הפקעות שהודפסו / החיפוש בניהול
  assert.equal(must(await api.getOrderConfirmation(code as never)).lines.find((l) => l.jobNo === "241102")?.dueWaiting, true);
  assert.equal(must(await api.listWorkOrders()).find((x) => x.woNo === "241102")?.dueWaiting, true);

  // ביטול צעד אחורה: חוזר לתאריך, וההתראה חוזרת
  const back = must(await api.previewUndo(await lastSlip(wo.id)));
  assert.ok(back.effects.some((e) => e.includes("יחזור ל")), back.effects.join(" | "));
  must(await api.undoMovement({ id: await lastSlip(wo.id), reason: "בדיקה" }));
  o = await orderOf(wo.order_id);
  assert.deepEqual([o.due_date, o.due_waiting], ["2026-01-05", false]);
  assert.equal(must(await brief.dailyBrief()).jobs.find((j) => j.woNo === "241102")?.level, "late", "late again after undo");

  // שוב ממתין, ואז בחירת תאריך — מנקה את ההמתנה
  must(await due.changeDueDate({ woId: wo.id, waiting: true, reason: "בקשת לקוח" }));
  const pick = must(await due.previewDueChange({ woId: wo.id, dueDate: "2030-01-08", reason: "בקשת לקוח" }));
  assert.deepEqual([pick.currentWaiting, pick.nextWaiting, pick.next], [true, false, "2030-01-08"]);
  must(await due.changeDueDate({ woId: wo.id, dueDate: "2030-01-08", reason: "בקשת לקוח" }));
  o = await orderOf(wo.order_id);
  assert.deepEqual([o.due_date, o.due_waiting], ["2030-01-08", false]);
  assert.equal(must(await api.getJobCard(wo.id)).dueWaiting, false);
  // ביטול הבחירה: ההזמנה חוזרת להמתין (עם התאריך שהיה מתחת)
  const toWaiting = must(await api.previewUndo(await lastSlip(wo.id)));
  assert.ok(toWaiting.effects.some((e) => e.includes("ממתין ללא תאריך")), toWaiting.effects.join(" | "));
  must(await api.undoMovement({ id: await lastSlip(wo.id), reason: "בדיקה" }));
  o = await orderOf(wo.order_id);
  assert.deepEqual([o.due_date, o.due_waiting], ["2026-01-05", true], "back to waiting");

  // ממתינה: גם התאריך שמתחת הוא בחירה חדשה (לא "כבר תאריך האספקה")
  await raw(`update orders set due_date = '2030-01-08' where id = $1`, [wo.order_id]);
  must(await due.changeDueDate({ woId: wo.id, dueDate: "2030-01-08", reason: "בקשת לקוח" }));
  assert.equal((await orderOf(wo.order_id)).due_waiting, false);
});

test("waiting without a date: a two-sided job's side B, synced while still a draft, waits with side A", async () => {
  const p = await newPlant("מפעל ממתין דו צדדי");
  const { id: orderId } = must(
    await api.createOrder({ jobNo: "771100", orderNo: "PO-771100", customer: "לקוח בדיקה", itemCode: "IT-771100", description: "מוצר בדיקה", qty: 1000, gross: 1050, dueDate: "2030-01-08" }),
  );
  const { id: woA } = must(await api.advanceOrder({ orderId, qty: 1000, gross: 1050, jobType: "דו צדדי" }));
  must(await due.changeDueDate({ woId: woA, waiting: true, reason: "בקשת לקוח" }));
  must(await api.advanceOrder({ orderId, qty: 1000, gross: 1050, jobType: "דו צדדי" }));
  const sideB = (await raw(`select o.due_waiting from orders o join work_orders w on w.order_id = o.id where w.plant_id = $1 and w.wo_no = '771100D'`, [p.plantId]))[0] as { due_waiting: boolean } | undefined;
  assert.ok(sideB, "side B exists");
  assert.equal(sideB.due_waiting, true);
});

test("two-sided (owner 30.10: \"כן\" — a date change applies to both sides): a date or 'waiting' from either side changes both orders; the other side's history says so; undo puts both back", async () => {
  const p = await newPlant("מפעל תאריך דו צדדי");
  const { id: orderId } = must(
    await api.createOrder({ jobNo: "772200", orderNo: "PO-772200", customer: "לקוח בדיקה", itemCode: "IT-772200", description: "מוצר בדיקה", qty: 1000, gross: 1050, dueDate: "2030-01-08" }),
  );
  const { id: woA } = must(await api.advanceOrder({ orderId, qty: 1000, gross: 1050, jobType: "דו צדדי" }));
  const sideB = (await raw(`select id, order_id from work_orders where plant_id = $1 and wo_no = '772200D'`, [p.plantId]))[0] as { id: string; order_id: string };
  assert.ok(sideB && sideB.order_id !== orderId, "side B has its own order");
  const both = async () => [await orderOf(orderId), await orderOf(sideB.order_id)].map((o) => `${o.due_date}${o.due_waiting ? " ממתין" : ""}`);

  // from side A: the preview lists both sides, and both orders get the date
  const pre = must(await due.previewDueChange({ woId: woA, dueDate: "2030-01-15", reason: "בקשת לקוח" }));
  assert.deepEqual([...pre.openJobs].sort(), ["772200", "772200D"]);
  must(await due.changeDueDate({ woId: woA, dueDate: "2030-01-15", reason: "בקשת לקוח" }));
  assert.deepEqual(await both(), ["2030-01-15", "2030-01-15"]);
  assert.ok(must(await api.getJobCard(sideB.id)).movements.some((m) => m.kind === "due" && m.summary.includes("שני הצדדים")), "side B's history says it came from side A");
  fails(await due.changeDueDate({ woId: sideB.id, dueDate: "2030-01-15", reason: "בקשת לקוח" }), /כבר תאריך/);

  // from side B: both wait
  must(await due.changeDueDate({ woId: sideB.id, waiting: true, reason: "בקשת לקוח" }));
  assert.deepEqual(await both(), ["2030-01-15 ממתין", "2030-01-15 ממתין"]);
  // undo on side B: both back to the date
  const back = must(await api.previewUndo(await lastSlip(sideB.id)));
  assert.ok(back.effects.some((e) => e.includes("הצד השני")), back.effects.join(" | "));
  must(await api.undoMovement({ id: await lastSlip(sideB.id), reason: "בדיקה" }));
  assert.deepEqual(await both(), ["2030-01-15", "2030-01-15"]);
});
