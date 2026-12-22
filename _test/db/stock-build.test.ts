// מחסן סופרמרקט, ייצור למלאי בלי הזמנה (הבעלים 24.11, 0304): הזמנה פנימית stock_build לפי תכנית מלאי; הזמנת לקוח אמיתית מושכת ממנה FIFO, והתעודה וחשבשבת
// נושאות את מספר ההזמנה של הלקוח — לא של הזמנת המלאי; מה שחסר נשאר לייצור רגיל; יתרה יוצר / נמשך / נשאר; מלאי בלי הזמנה לא במשלוחים ולא בשיבוץ.
import assert from "node:assert/strict";
import { test } from "node:test";
import { asUser, getSql, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { waitingJobs } from "@/lib/mes/dispatch.server";
import { waitingPallets } from "@/lib/mes/driver-load.server";
import { createPallet } from "@/lib/mes/pallet-api";
import { stockBalance } from "@/lib/mes/stock-build.server";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const fails = (r: R<unknown>, re: RegExp) => {
  assert.equal(r.ok, false, "expected a refusal");
  assert.match((r as { error: string }).error, re);
};

const CUSTOMER = "לקוח מלאי";
async function plant() {
  const uid = `sb-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל מחסן", `${uid}@x.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל מלאי" }));
  return { owner: uid, plantId: p.plantId };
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
/** הזמנת לקוח שמחכה לפתיחה (בלי פקע) */
async function customerOrder(item: string, qty: number, orderNo: string) {
  const jobNo = freshJobNo(670000, 20000);
  const { id } = must(await api.createOrder({ jobNo, orderNo, customer: CUSTOMER, itemCode: item, description: "קופסה", qty, dueDate: "2026-12-30" } as never));
  return { id, jobNo };
}
/** הפקע של הזמנה עד ממתין למשלוח, עם משטח לכל כמות */
async function produce(p: { plantId: string }, orderId: string, pallets: number[]) {
  const total = pallets.reduce((a, b) => a + b, 0);
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: total, gross: total } as never));
  must(await api.saveRoute({ woId, centers: ["pack", "ship"] } as never));
  must(await api.releaseWork([woId] as never));
  must(await api.startSetup({ woId, machineId: `${p.plantId}-pack` } as never));
  must(await api.startRun(woId as never));
  const nos: string[] = [];
  for (const q of pallets) nos.push((must(await createPallet({ woId, qty: q, print: false } as never)) as { destWoNo: string }).destWoNo);
  return { woId, nos };
}
const program = (plantId: string, item: string) =>
  raw(`insert into stock_programs (id, plant_id, customer, item_code, active, min_qty, target_qty) values ($1, $2, $3, $4, true, 0, 1000)`, [crypto.randomUUID(), plantId, CUSTOMER, item]);

test("a stock build is an internal order (kind stock_build, no customer order number) tied to an active stock program; it is opened and produced like any order, and never shows in shipping or truck planning", async () => {
  const p = await plant();
  const item = "SB-100";
  // the product as it was last ordered (with that customer's PO reference in its spec)
  const old = await customerOrder(item, 100, "4500001");
  await raw(`update orders set spec = $2 where id = $1`, [old.id, JSON.stringify({ unitPrice: "2", poRef: "4500001" })]);
  fails(await api.createStockBuild({ customer: CUSTOMER, itemCode: item, qty: 600, dueDate: "2026-12-20" } as never) as never, /אין תכנית מלאי/);
  await program(p.plantId, item);
  fails(await api.createStockBuild({ customer: CUSTOMER, itemCode: "NO-SUCH", qty: 600, dueDate: "2026-12-20" } as never) as never, /אין תכנית מלאי/);
  const b = must(await api.createStockBuild({ customer: CUSTOMER, itemCode: item, qty: 600, dueDate: "2026-12-20" } as never));
  const row = (await raw(`select kind, supply_mode, order_no, job_no, spec, qty_for_wo, order_code from orders where id = $1`, [b.id]))[0] as { kind: string; supply_mode: string; order_no: string; job_no: string; spec: string; qty_for_wo: number; order_code: string };
  assert.deepEqual([row.kind, row.supply_mode, row.order_no, Number(row.qty_for_wo)], ["stock_build", "stock", "", 600]);
  assert.equal(row.job_no, b.jobNo);
  assert.equal(JSON.parse(row.spec).poRef, undefined, "the old customer's PO reference is not copied");
  assert.equal(JSON.parse(row.spec).unitPrice, "2", "the product is the same");
  assert.ok(must(await api.listOpenOrders()).some((o) => o.id === b.id), "it waits on the open-WO screen like any order");
  // produced to the warehouse: 300 + 300 at shipping
  const made = await produce(p, b.id, [300, 300]);
  assert.ok(!must(await api.listShipCandidates()).some((c) => c.id === b.id), "not in the ship queue");
  assert.equal((await waitingJobs(await getSql(), p.plantId)).some((j) => j.orderId === b.id), false, "not in truck planning");
  assert.equal((await waitingPallets({ plant_id: p.plantId } as never)).some((r) => made.nos.includes(r.woNo)), false, "not on the driver's list");
  const week = must(await api.weekPlanView({ from: "2026-12-14" } as never));
  assert.equal(week.jobs.some((j) => j.orderId === b.id), false, "not in the week plan");
  const bal = (await stockBalance(await getSql(), p.plantId)).find((r) => r.itemCode === item)!;
  assert.deepEqual([bal.built, bal.calledOff, bal.remaining, bal.free, bal.buildOrders], [600, 0, 600, 600, 1]);
  assert.equal(bal.description, "קופסה", "the balance row carries the item description (the owner 6.12: a code alone says nothing)");
});

test("a real customer order takes the stock FIFO by pallet; the delivery note and the Hashavshevet file carry the customer's order number and WO, never the stock order's; what stock cannot cover stays a normal production order", async () => {
  const p = await plant();
  const item = "SB-200";
  const old = await customerOrder(item, 100, "4500002");
  await raw(`update orders set spec = $2 where id = $1`, [old.id, JSON.stringify({ unitPrice: "2" })]);
  await program(p.plantId, item);
  const b = must(await api.createStockBuild({ customer: CUSTOMER, itemCode: item, qty: 600, dueDate: "2026-12-20" } as never));
  const made = await produce(p, b.id, [300, 300]);
  // the customer's order arrives: 700, only 600 in stock
  const demand = await customerOrder(item, 700, "4500777");
  const r = must(await api.calloffForOrder({ orderId: demand.id } as never));
  assert.deepEqual([r.fromStock, r.toProduce, r.collected], [600, 100, 600], "600 from stock (two whole pallets), 100 left to produce");
  const d = (await raw(`select qty_for_wo, from_stock_qty from orders where id = $1`, [demand.id]))[0] as { qty_for_wo: number; from_stock_qty: number };
  assert.deepEqual([Number(d.qty_for_wo), Number(d.from_stock_qty)], [100, 600]);
  assert.ok(must(await api.listOpenOrders()).some((o) => o.id === demand.id), "the remainder waits to be produced as a normal order");
  const c = (await raw(`select order_id, order_no, customer_ref, source, qty from stock_calloffs where id = $1`, [r.calloffId]))[0] as { order_id: string; order_no: string; customer_ref: string; source: string; qty: number };
  assert.deepEqual([c.order_id, c.order_no, c.source, Number(c.qty)], [demand.id, "4500777", "order", 600]);
  // the collected pallets are day-to-day now: the build order shows in the ship queue with what was called off
  assert.equal(must(await api.listShipCandidates()).find((x) => x.id === b.id)?.limit, 600);
  const doc = must(await api.createDelivery({ lines: [{ orderId: b.id, qty: 600 }], shipAddress: "", shipNote: "", docDate: "", lang: "he" } as never));
  must(await api.issueDelivery({ id: doc.id } as never));
  const line = (await raw(`select order_no, job_no, order_id from delivery_lines where delivery_id = $1`, [doc.id]))[0] as { order_no: string; job_no: string; order_id: string };
  assert.deepEqual([line.order_no, line.job_no], ["4500777", demand.jobNo], "the customer's order number and WO on the note");
  assert.equal(line.order_id, b.id, "the stock still leaves from the stock order (the balance is right)");
  const hashDoc = ((await raw(`select hash_doc from deliveries where id = $1`, [doc.id]))[0] as { hash_doc: string }).hash_doc;
  assert.ok(hashDoc.includes("4500777"), "the Hashavshevet file carries the customer's order number");
  assert.ok(!hashDoc.includes(b.jobNo) || hashDoc.includes(demand.jobNo), "and not the stock order's WO alone");
  const bal = (await stockBalance(await getSql(), p.plantId)).find((x) => x.itemCode === item)!;
  assert.deepEqual([bal.built, bal.calledOff, bal.remaining], [600, 600, 0]);
  void made;
});

test("partial and full coverage, refusals: an order fully covered by stock leaves the open-WO screen; no stock, an order already in production, or a stock note with no customer order number are refused; two customer orders cannot share one note line", async () => {
  const p = await plant();
  const item = "SB-300";
  await customerOrder(item, 100, "4500003");
  await program(p.plantId, item);
  const b = must(await api.createStockBuild({ customer: CUSTOMER, itemCode: item, qty: 900, dueDate: "2026-12-20" } as never));
  await produce(p, b.id, [300, 300, 300]);
  // full coverage
  const small = await customerOrder(item, 300, "4500888");
  const r1 = must(await api.calloffForOrder({ orderId: small.id } as never));
  assert.deepEqual([r1.fromStock, r1.toProduce], [300, 0]);
  assert.ok(!must(await api.listOpenOrders()).some((o) => o.id === small.id), "fully supplied from stock: nothing to open");
  fails(await api.calloffForOrder({ orderId: small.id } as never) as never, /אין כמות/);
  // an order already in production is not switched silently
  const inProd = await customerOrder(item, 200, "4500999");
  must(await api.advanceOrder({ orderId: inProd.id, qty: 200, gross: 200 } as never));
  fails(await api.calloffForOrder({ orderId: inProd.id } as never) as never, /כבר נפתחה פקע/);
  // a second customer order on the same stock order: one note per customer order
  const other = await customerOrder(item, 300, "4500444");
  must(await api.calloffForOrder({ orderId: other.id } as never));
  const both = must(await api.createDelivery({ lines: [{ orderId: b.id, qty: 600 }], shipAddress: "", shipNote: "", docDate: "", lang: "he" } as never));
  fails(await api.issueDelivery({ id: both.id } as never) as never, /שתי הזמנות לקוח/);
  assert.equal(((await raw(`select status from deliveries where id = $1`, [both.id]))[0] as { status: string }).status, "draft", "nothing was issued");
  must(await api.cancelDelivery({ id: both.id, reason: "שתי הזמנות" } as never));
  // a manual call-off with no reference on stock that has no order: refused at issue
  const item2 = "SB-301";
  await customerOrder(item2, 100, "4500004");
  await program(p.plantId, item2);
  const b2 = must(await api.createStockBuild({ customer: CUSTOMER, itemCode: item2, qty: 300, dueDate: "2026-12-20" } as never));
  await produce(p, b2.id, [300]);
  must(await api.createCalloff({ customer: CUSTOMER, itemCode: item2, qty: 300, needBy: "", customerRef: "" } as never));
  const bare = must(await api.createDelivery({ lines: [{ orderId: b2.id, qty: 300 }], shipAddress: "", shipNote: "", docDate: "", lang: "he" } as never));
  fails(await api.issueDelivery({ id: bare.id } as never) as never, /ייצור למלאי בלי הזמנה/);
  // no free stock at all
  const empty = await customerOrder("SB-NONE", 100, "4500555");
  await program(p.plantId, "SB-NONE");
  fails(await api.calloffForOrder({ orderId: empty.id } as never) as never, /אין מלאי פנוי/);
});

test("the order form's Supermarket toggle: with it, no customer PO is needed (server side) and the lines open as stock_build tied to a stock program; without it, the PO stays required exactly as before", async () => {
  const p = await plant();
  const open = (o: { supermarket?: boolean; orderNo: string; item: string; aux?: boolean }) =>
    api.createPurchaseOrder({
      customer: CUSTOMER,
      orderNo: o.orderNo,
      dueDate: "2026-12-20",
      orderSource: "הזמנת רכש",
      sourceRef: "",
      spec: {},
      registerCustomer: false,
      supermarket: o.supermarket,
      lines: [{ itemCode: o.item, description: "קופסה", qty: 500, due: "", details: "", unitPrice: "2", aux: o.aux }],
    } as never) as Promise<R<{ jobNos: string[]; orderCode: string }>>;
  // off: the PO is required, as today
  fails(await open({ orderNo: "", item: "SB-400" }), /חסר מספר הזמנת הלקוח/);
  // on: no PO, a stock build
  const made = must(await open({ supermarket: true, orderNo: "", item: "SB-400" }));
  const row = (await raw(`select kind, supply_mode, order_no, supply_mode_source from orders where job_no = $1 and plant_id = $2`, [made.jobNos[0], p.plantId]))[0] as { kind: string; supply_mode: string; order_no: string; supply_mode_source: string };
  assert.deepEqual([row.kind, row.supply_mode, row.order_no, row.supply_mode_source], ["stock_build", "stock", "", "program"]);
  const prog = (await raw(`select active from stock_programs where plant_id = $1 and customer = $2 and item_code = 'SB-400'`, [p.plantId, CUSTOMER]))[0] as { active: boolean };
  assert.equal(prog.active, true, "tied to customer + item through a stock program");
  // on, even if a PO number was typed: it is not recorded (the real one comes with the call-off)
  const typed = must(await open({ supermarket: true, orderNo: "4501111", item: "SB-401" }));
  assert.equal(((await raw(`select order_no from orders where job_no = $1 and plant_id = $2`, [typed.jobNos[0], p.plantId]))[0] as { order_no: string }).order_no, "");
  // no PO is allowed ONLY as a stock build: every order without a number is kind stock_build
  const bare = (await raw(`select count(*)::int as n from orders where plant_id = $1 and order_no = '' and kind <> 'stock_build' and customer = $2`, [p.plantId, CUSTOMER]))[0] as { n: number };
  assert.equal(bare.n, 0);
  // the open-WO list and the job card say Supermarket
  const listed = must(await api.listOpenOrders()).find((o) => o.jobNo === made.jobNos[0])!;
  assert.equal(listed.stockBuild, true);
  // a supermarket order needs an item code per line (stock is kept by customer + item)
  // (מ־25.11 שורה בלי מק״ט נחסמת לכל הזמנה, עם "חסר מק״ט" — order-hash-checks.test.ts)
  fails(await open({ supermarket: true, orderNo: "", item: "" }), /צריך מק״ט|לכל שורה צריך|חסר מק״ט/);
  // the client-side rule matches
  const { orderMissing } = await import("@/lib/mes/rules/order-missing");
  const head = { customer: CUSTOMER, orderNo: "", orderSource: "הזמנת רכש", sourceRef: "", dueDate: "2026-12-20" };
  const lines = [{ key: "1", itemCode: "X", description: "x", qty: "1" }];
  assert.ok(orderMissing(head, lines).head.includes("orderNo"), "off: the PO is missing");
  assert.ok(!orderMissing({ ...head, supermarket: true }, lines).head.includes("orderNo"), "on: not required");
});
