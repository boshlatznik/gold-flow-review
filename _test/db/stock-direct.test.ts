// מחסן סופרמרקט, שלב ב׳ (חלק ג׳): תג "משיכה" בשורה (§10), עיגול לקרטון (§7.7), משיכה מהבוט (§7.1) ותעודה ישירה עם משיכה אוטומטית (§7.6).
import assert from "node:assert/strict";
import { test } from "node:test";
import { asUser, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as box from "@/lib/mes/box-api";
import { handleLogisticsBot } from "@/lib/mes/logistics-bot.server";
import { createPallet } from "@/lib/mes/pallet-api";
import { israelYmd } from "@/lib/mes/rules/dates";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const fails = (r: R<unknown>, re: RegExp) => {
  assert.equal(r.ok, false, "expected a refusal");
  assert.match((r as { error: string }).error, re);
};
async function plant() {
  const uid = `sd-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@x.test`]);
  asUser(uid);
  return { owner: uid, plantId: must(await api.bootstrap({ plantName: "מפעל ישיר" })).plantId };
}
let seq = 0;
/** מספר פקע לבדיקה: אקראי כמו קודם, אבל לא אחד שהקובץ כבר לקח — שני מספרים אקראיים זהים באותו מפעל נדחו ("מספר הפקע כבר קיים במפעל", CI 25.11).
 *  לא מונה רץ: המערכת עצמה פותחת פקע במספר הבא אחרי הגבוה, ומונה רץ היה נופל עליו */
const usedJobNos = new Set<string>();
function freshJobNo(base: number, range: number): string {
  let no: string;
  do no = String(base + Math.floor(Math.random() * range) + ++seq);
  while (usedJobNos.has(no));
  usedJobNos.add(no);
  return no;
}
async function order(p: { plantId: string }, o: { pallets: number[]; stock?: boolean; labels?: number; item?: string; qtyOrdered?: number }) {
  const jobNo = freshJobNo(670000, 20000);
  const total = o.pallets.reduce((a, b) => a + b, 0);
  const item = o.item ?? "SD-ITEM";
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח ישיר", itemCode: item, description: "קופסה", qty: o.qtyOrdered ?? total, price: 2, dueDate: israelYmd() } as never));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: total, gross: total } as never));
  must(await api.saveRoute({ woId, centers: ["pack", "ship"] } as never));
  must(await api.releaseWork([woId] as never));
  must(await api.startSetup({ woId, machineId: `${p.plantId}-pack` } as never));
  must(await api.startRun(woId as never));
  if (o.labels) must(await box.createBoxLabels({ woId, totalQty: total, unitsPerBox: o.labels, spool: false } as never));
  const nos: string[] = [];
  for (const q of o.pallets) nos.push((must(await createPallet({ woId, qty: q, print: false } as never)) as { destWoNo: string }).destWoNo);
  if (o.stock) must(await api.setSupplyMode({ orderId, mode: "stock" } as never));
  return { orderId, woId, jobNo, item, palletNos: nos };
}
const botCall = async (key: string, action: string, body: object) => {
  const res = await handleLogisticsBot(new Request(`http://x/api/bot/${action}`, { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify(body) }), action);
  return { status: res.status, body: (await res.json()) as any };
};
const qr = (code: string) => `קוד: ${code}\nפקע: 1 | מק״ט: X\nכמות: 100 | מיכל 1/20 | 100 יח׳ במיכל`;

test("the not-issued row of a supermarket order with a call-off carries the 'call-off · reference' tag; a regular order does not", async () => {
  const p = await plant();
  const a = await order(p, { pallets: [500, 500], stock: true });
  const regular = await order(p, { pallets: [100], item: "SD-REG" });
  must(await api.createCalloff({ customer: "לקוח ישיר", itemCode: a.item, qty: 500, needBy: "", customerRef: "קריאה 17" } as never));
  const rows = must(await api.listShipCandidates());
  const row = rows.find((r) => r.id === a.orderId)!;
  assert.deepEqual([row.calloff, row.calloffRef, row.bucket], [true, "קריאה 17", "ready"]);
  const plain = rows.find((r) => r.id === regular.orderId)!;
  assert.deepEqual([plain.calloff, plain.calloffRef], [false, ""]);
});

test("rounding to a carton: a call-off of 1,050 with cartons of 100 may take a carton past it (not two), and the note that completes it is within a carton", async () => {
  const p = await plant();
  const a = await order(p, { pallets: [1000, 1000], stock: true, labels: 100 });
  const call = must(await api.createCalloff({ customer: "לקוח ישיר", itemCode: a.item, qty: 1050, needBy: "", customerRef: "" } as never));
  assert.deepEqual([call.collected, call.toCut], [1000, 50]);
  const codes = ((await raw(`select code from box_labels where work_order_id = $1 order by box_no`, [a.woId])) as { code: string }[]).map((r) => r.code);
  must((await api.scanCarton({ code: qr(codes[0]!) } as never)) as R<unknown>);
  fails((await api.scanCarton({ code: qr(codes[1]!) } as never)) as R<unknown>, /יתרה 0/);
  const draft = (await raw(`select id from ship_scans where plant_id = $1 and mode = 'cartons'`, [p.plantId]))[0] as { id: string };
  must(await api.confirmScanDraft({ scanId: draft.id, weights: { [a.item]: 5 } } as never));
  const second = must(await api.createDelivery({ lines: [{ orderId: a.orderId, qty: 1000 }], shipAddress: "", shipNote: "", docDate: "", lang: "he" } as never));
  must(await api.issueDelivery({ id: second.id } as never));
  const c = (await raw(`select status, shipped_qty from stock_calloffs where id = $1`, [call.id]))[0] as { status: string; shipped_qty: number };
  assert.deepEqual([c.status, Number(c.shipped_qty)], ["noted", 1100], "1,100 against 1,050: within one carton");
});

test("the bot creates a call-off through /api/bot with the same checks as the screen, and it is logged", async () => {
  const p = await plant();
  const a = await order(p, { pallets: [700, 300], stock: true });
  const { key } = must(await api.createLogisticsBotKey());
  const denied = await botCall(key, "calloff", { customer: "לקוח ישיר", item: a.item, qty: 700 });
  assert.equal(denied.status, 403, "a key has no 'stock' scope until a manager turns it on");
  assert.match(denied.body.error, /'stock' scope/);
  assert.deepEqual(must(await api.setStockBotScope({ on: true } as never)), { on: true });
  const ok = await botCall(key, "calloff", { customer: "לקוח ישיר", item: a.item, qty: 700, need_by: israelYmd(), ref: "בוט 1" });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.collected, 700);
  const row = (await raw(`select source, customer_ref, qty from stock_calloffs where plant_id = $1`, [p.plantId]))[0] as { source: string; customer_ref: string; qty: number };
  assert.deepEqual([row.source, row.customer_ref, Number(row.qty)], ["bot", "בוט 1", 700]);
  assert.equal(((await raw(`select count(*)::int as n from delivery_actions where plant_id = $1 and action = 'createCalloff'`, [p.plantId]))[0] as any).n, 1);
  const tooMuch = await botCall(key, "calloff", { customer: "לקוח ישיר", item: a.item, qty: 400 });
  assert.equal(tooMuch.status, 400);
  assert.match(tooMuch.body.error, /עד 300/);
  assert.equal((await botCall(key, "calloff", { customer: "לקוח ישיר", item: a.item, qty: 10, need_by: "tomorrow" })).status, 400);
  assert.equal(((await raw(`select count(*)::int as n from stock_calloffs where plant_id = $1`, [p.plantId]))[0] as any).n, 1, "nothing was created by the refusals");
});

test("a direct note from the supermarket: an automatic call-off (source 'note') on that order, then the note is issued the usual way", async () => {
  const p = await plant();
  const a = await order(p, { pallets: [600, 400], stock: true });
  fails(await api.createDelivery({ lines: [{ orderId: a.orderId, qty: 600 }], shipAddress: "", shipNote: "", docDate: "", lang: "he" } as never) as never, /רק מה שנאסף/);
  const made = must(await api.createDirectCalloff({ orderId: a.orderId, qty: 600 } as never));
  assert.deepEqual([made.collected, made.jobNo], [600, a.jobNo]);
  const row = (await raw(`select source, customer_ref from stock_calloffs where id = $1`, [made.id]))[0] as { source: string; customer_ref: string };
  assert.deepEqual([row.source, row.customer_ref], ["note", "תעודה ישירה"]);
  const doc = must(await api.createDelivery({ lines: [{ orderId: a.orderId, qty: 600 }], shipAddress: "", shipNote: "", docDate: "", lang: "he" } as never));
  must(await api.issueDelivery({ id: doc.id } as never));
  assert.equal(((await raw(`select status from stock_calloffs where id = $1`, [made.id]))[0] as any).status, "noted");
  fails(await api.createDirectCalloff({ orderId: a.orderId, qty: 500 } as never), /עד 400/);
  const regular = await order(p, { pallets: [50], item: "SD-REG2" });
  fails(await api.createDirectCalloff({ orderId: regular.orderId, qty: 10 } as never), /לא בסופרמרקט/);
});

test("the dry run counts the suggestions and the signs without writing anything", async () => {
  const p = await plant();
  await order(p, { pallets: [8000, 8000, 8000], item: "DR-1" });
  must(await api.saveStockProgram({ customer: "לקוח ישיר", itemCode: "DR-1", minQty: 0, targetQty: 0, leadDays: 14 } as never));
  const { suggestStockMode } = await import("@/lib/mes/stock-mode.server");
  const { getSql } = await import("@/lib/db");
  const dry = await suggestStockMode(await getSql(), p.plantId, israelYmd(), { dryRun: true });
  assert.deepEqual(dry, { suggested: 1, signs: { B: 1, R: 1 } });
  assert.equal(((await raw(`select count(*)::int as n from stock_mode_suggestions where plant_id = $1`, [p.plantId]))[0] as any).n, 0, "nothing written");
});

test("suggestions use the ship queue itself (SHIP_QUEUE_SQL, shared with stockByOrder): a legacy work order in the queue with 'partly pulled' + 'old' is suggested; an order outside the queue is not", async () => {
  const p = await plant();
  const { suggestStockMode } = await import("@/lib/mes/stock-mode.server");
  const { getSql } = await import("@/lib/db");
  const sql = await getSql();
  const old = new Date(Date.now() - 20 * 86_400_000).toISOString().slice(0, 10);
  // הזמנה 10,000 ב־2 משטחים: 4,000 יצאו בתעודה (נמשך חלקית), 6,000 נשארו (≥ 10% ו־≥ משטח), והאספקה לפני 20 יום (ישן)
  const a = await order(p, { pallets: [4000, 6000], item: "LG-1" });
  await raw(`update orders set due_date = $2::date where id = $1`, [a.orderId, old]);
  const doc = must(await api.createDelivery({ lines: [{ orderId: a.orderId, qty: 4000 }], shipAddress: "", shipNote: "", docDate: "", lang: "he" } as never));
  must(await api.issueDelivery({ id: doc.id } as never));
  // הפקע של ההזמנה מהמערכת הישנה: legacy_no על הפקעות (הן בתור, בלי jobOutputs)
  await raw(`update work_orders set legacy_no = 'L-' || wo_no where order_id = $1`, [a.orderId]);
  // הזמנה שלא בתור: הפקע עוד באריזה (אין תחנת משלוח פעילה), גם אם היא ישנה
  const outside = await order(p, { pallets: [100], item: "LG-2" });
  await raw(`update orders set due_date = $2::date where id = $1`, [outside.orderId, old]);
  await raw(`update route_steps set status = 'pending' where work_order_id in (select id from work_orders where order_id = $1) and center_id = 'ship'`, [outside.orderId]);
  await raw(`update route_steps set status = 'active' where work_order_id in (select id from work_orders where order_id = $1) and center_id = 'pack'`, [outside.orderId]);
  const dry = await suggestStockMode(sql, p.plantId, israelYmd(), { dryRun: true });
  assert.deepEqual(dry, { suggested: 1, signs: { P: 1, O: 1 } });
  assert.equal((await suggestStockMode(sql, p.plantId, israelYmd())).suggested, 1);
  const rows = (await raw(`select order_id from stock_mode_suggestions where plant_id = $1`, [p.plantId])) as { order_id: string }[];
  assert.deepEqual(rows.map((r) => r.order_id), [a.orderId]);
});

test("one definition of the ship queue: stockByOrder and the suggestion job both use SHIP_QUEUE_SQL", async () => {
  const { readFileSync } = await import("node:fs");
  assert.match(readFileSync("src/lib/mes/api/stock.ts", "utf8"), /export const SHIP_QUEUE_SQL/);
  assert.equal((readFileSync("src/lib/mes/api/stock.ts", "utf8").match(/\$\{SHIP_QUEUE_SQL\}/g) ?? []).length, 1, "stockByOrder");
  assert.match(readFileSync("src/lib/mes/stock-mode.server.ts", "utf8"), /\$\{SHIP_QUEUE_SQL\}/);
  assert.doesNotMatch(readFileSync("src/lib/mes/stock-mode.server.ts", "utf8"), /legacy_no/, "legacy orders are not skipped");
});

test("the bot's call-off is idempotent: the same key, or the same open call-off within 24 hours, returns the existing one and creates nothing; the scope can be turned off", async () => {
  const p = await plant();
  const a = await order(p, { pallets: [500, 500, 500], stock: true });
  const { key } = must(await api.createLogisticsBotKey());
  must(await api.setStockBotScope({ on: true } as never));
  const count = async () => Number(((await raw(`select count(*)::int as n from stock_calloffs where plant_id = $1`, [p.plantId]))[0] as any).n);
  const first = await botCall(key, "calloff", { customer: "לקוח ישיר", item: a.item, qty: 500, ref: "R1", idempotency_key: "k-1" });
  assert.equal(first.status, 200);
  assert.equal(first.body.repeated, undefined);
  const again = await botCall(key, "calloff", { customer: "לקוח ישיר", item: a.item, qty: 500, ref: "R1", idempotency_key: "k-1" });
  assert.deepEqual([again.status, again.body.id, again.body.repeated], [200, first.body.id, true]);
  // אותו מפתח עם כמות אחרת (בקשה חוזרת שהשתנתה): עדיין הקיימת, לא חדשה
  assert.equal((await botCall(key, "calloff", { customer: "לקוח ישיר", item: a.item, qty: 400, ref: "R1", idempotency_key: "k-1" })).body.id, first.body.id);
  assert.equal(await count(), 1);
  // בלי מפתח: אותה משיכה פתוחה מ־24 השעות האחרונות (לקוח, מק״ט, אסמכתה וכמות)
  const noKey = await botCall(key, "calloff", { customer: "לקוח ישיר", item: a.item, qty: 500, ref: "R1" });
  assert.deepEqual([noKey.body.id, noKey.body.repeated], [first.body.id, true]);
  assert.equal(await count(), 1);
  // אסמכתה אחרת, או מפתח אחר: משיכה חדשה
  assert.notEqual((await botCall(key, "calloff", { customer: "לקוח ישיר", item: a.item, qty: 500, ref: "R2" })).body.id, first.body.id);
  assert.equal(await count(), 2);
  // אחרי יותר מ־24 שעות אותה בקשה היא חדשה
  await raw(`update stock_calloffs set created_at = now() - interval '25 hours' where id = $1`, [first.body.id]);
  const later = await botCall(key, "calloff", { customer: "לקוח ישיר", item: a.item, qty: 500, ref: "R1" });
  assert.notEqual(later.body.id, first.body.id);
  assert.equal(((await raw(`select count(*)::int as n from delivery_actions where plant_id = $1 and action = 'createCalloff'`, [p.plantId]))[0] as any).n, 3, "a repeat is not logged again");
  // הרשאה כבויה: 403
  must(await api.setStockBotScope({ on: false } as never));
  assert.equal((await botCall(key, "calloff", { customer: "לקוח ישיר", item: a.item, qty: 10 })).status, 403);
  assert.equal(((await raw(`select count(*)::int as n from delivery_actions where plant_id = $1 and action = 'setStockBotScope'`, [p.plantId]))[0] as any).n, 2);
});

test("the carton rounding never lets the call-offs of an order pass what was ordered", async () => {
  const p = await plant();
  // הוזמנו 1,050 ויוצרו 1,100 (עודף ייצור): הקרטון העגול האחרון (100) יעבור את 1,050 שהוזמנו
  const a = await order(p, { pallets: [1000, 100], stock: true, labels: 100, qtyOrdered: 1050 });
  must(await api.createCalloff({ customer: "לקוח ישיר", itemCode: a.item, qty: 1050, needBy: "", customerRef: "" } as never));
  const codes = ((await raw(`select code from box_labels where work_order_id = $1 order by box_no`, [a.woId])) as { code: string }[]).map((r) => r.code);
  fails((await api.scanCarton({ code: qr(codes[0]!) } as never)) as R<unknown>, /מה שנשאר מהכמות שהוזמנה/);
  // הזמנה עם מקום (הוזמנו 2,000): אותו עיגול מותר
  const b = await order(p, { pallets: [1000, 1000], stock: true, labels: 100, item: "SD-ROOM" });
  must(await api.createCalloff({ customer: "לקוח ישיר", itemCode: b.item, qty: 1050, needBy: "", customerRef: "" } as never));
  const codesB = ((await raw(`select code from box_labels where work_order_id = $1 order by box_no`, [b.woId])) as { code: string }[]).map((r) => r.code);
  must((await api.scanCarton({ code: qr(codesB[0]!) } as never)) as R<unknown>);
});

test("a direct note that was never issued is cancelled after 24 hours (and at once when the dialog closes); one with a note, or from the office, is left alone", async () => {
  const p = await plant();
  const { expireAutoCalloffs } = await import("@/lib/mes/stock-calloff.server");
  const { getSql } = await import("@/lib/db");
  const a = await order(p, { pallets: [300, 300, 300], stock: true });
  const direct = must(await api.createDirectCalloff({ orderId: a.orderId, qty: 300 } as never));
  const office = must(await api.createCalloff({ customer: "לקוח ישיר", itemCode: a.item, qty: 300, needBy: "", customerRef: "משרד" } as never));
  assert.equal(await expireAutoCalloffs(await getSql(), p.plantId), 0, "not yet 24 hours");
  await raw(`update stock_calloffs set created_at = now() - interval '25 hours' where plant_id = $1`, [p.plantId]);
  assert.equal(await expireAutoCalloffs(await getSql(), p.plantId), 1, "only the automatic one");
  const rows = (await raw(`select id, status, cancel_reason from stock_calloffs where plant_id = $1`, [p.plantId])) as { id: string; status: string; cancel_reason: string }[];
  assert.equal(rows.find((r) => r.id === direct.id)!.status, "cancelled");
  assert.match(rows.find((r) => r.id === direct.id)!.cancel_reason, /לא הונפקה/);
  assert.equal(rows.find((r) => r.id === office.id)!.status, "open");
  // סגירת החלון בלי להמשיך: ביטול מיידי של המשיכה האוטומטית (cancelCalloff של המסך)
  const second = must(await api.createDirectCalloff({ orderId: a.orderId, qty: 300 } as never));
  must(await api.cancelCalloff({ id: second.id, reason: "תעודה ישירה בוטלה לפני ההפקה" } as never));
  assert.equal(((await raw(`select status from stock_calloffs where id = $1`, [second.id]))[0] as any).status, "cancelled");
});

test("the surplus tag shows the physical quantity beyond what is left of the order, and the quantity itself (and the CSV) stays whole", async () => {
  const p = await plant();
  const { stockCsv } = await import("@/lib/mes/stock-mode.server");
  const a = await order(p, { pallets: [1000, 300], stock: true, qtyOrdered: 1000, item: "SP-1" });
  const view = must(await api.stockView());
  const row = view.rows.find((r) => r.itemCode === a.item)!;
  assert.equal(row.onHand, 1300, "the physical quantity is not capped");
  assert.equal(row.orders[0]!.available, 1300);
  assert.equal(row.surplus, 300);
  assert.match(stockCsv([row]), /,1300,.*,300\r\n/);
  const normal = await order(p, { pallets: [500], stock: true, qtyOrdered: 800, item: "SP-2" });
  assert.equal(must(await api.stockView()).rows.find((r) => r.itemCode === normal.item)!.surplus, 0, "500 of 800 left: no surplus");
});

test("the bot's repeat: no reference means a new call-off; a key finds its call-off in any status, cancelled too, and says so", async () => {
  const p = await plant();
  const a = await order(p, { pallets: [300, 300, 300], stock: true });
  const { key } = must(await api.createLogisticsBotKey());
  must(await api.setStockBotScope({ on: true } as never));
  const one = await botCall(key, "calloff", { customer: "לקוח ישיר", item: a.item, qty: 100 });
  const two = await botCall(key, "calloff", { customer: "לקוח ישיר", item: a.item, qty: 100 });
  assert.notEqual(one.body.id, two.body.id, "without a reference there is no way to know it is the same request");
  assert.equal(one.body.repeated, undefined);
  const keyed = await botCall(key, "calloff", { customer: "לקוח ישיר", item: a.item, qty: 100, ref: "K", idempotency_key: "z-1" });
  assert.equal(keyed.body.status, "open");
  must(await api.cancelCalloff({ id: keyed.body.id, reason: "x" } as never));
  const again = await botCall(key, "calloff", { customer: "לקוח ישיר", item: a.item, qty: 100, ref: "K", idempotency_key: "z-1" });
  assert.deepEqual([again.body.id, again.body.repeated, again.body.status], [keyed.body.id, true, "cancelled"]);
  // בלי מפתח, משיכה מבוטלת עם אותה אסמכתה היא לא "קיימת": נוצרת חדשה
  const keyless = await botCall(key, "calloff", { customer: "לקוח ישיר", item: a.item, qty: 100, ref: "K" });
  assert.notEqual(keyless.body.id, keyed.body.id);
});

test("an abandoned direct note (over 2 hours, no note) is cleaned when the next call-off or note on that order is made; a fresh one is left", async () => {
  const p = await plant();
  const a = await order(p, { pallets: [300, 300, 300], stock: true });
  const status = async (id: string) => ((await raw(`select status from stock_calloffs where id = $1`, [id]))[0] as any).status as string;
  const stale = must(await api.createDirectCalloff({ orderId: a.orderId, qty: 300 } as never));
  const fresh = must(await api.createDirectCalloff({ orderId: a.orderId, qty: 300 } as never));
  await raw(`update stock_calloffs set created_at = now() - interval '3 hours' where id = $1`, [stale.id]);
  await raw(`update stock_calloffs set created_at = now() - interval '1 hour' where id = $1`, [fresh.id]);
  // משיכה חדשה על אותו לקוח ומק״ט מנקה את הנטושה
  must(await api.createCalloff({ customer: "לקוח ישיר", itemCode: a.item, qty: 100, needBy: "", customerRef: "" } as never));
  assert.deepEqual([await status(stale.id), await status(fresh.id)], ["cancelled", "open"]);
  // וגם הפקת תעודה על ההזמנה: משיכה נטושה שנייה לא מנפחת את התקרה
  const stale2 = must(await api.createDirectCalloff({ orderId: a.orderId, qty: 200 } as never));
  await raw(`update stock_calloffs set created_at = now() - interval '5 hours' where id = $1`, [stale2.id]);
  const note = await api.createDelivery({ lines: [{ orderId: a.orderId, qty: 600 }], shipAddress: "", shipNote: "", docDate: "", lang: "he" } as never);
  assert.equal(await status(stale2.id), "cancelled");
  assert.equal(note.ok, false, "the cap is what is really collected now");
});
