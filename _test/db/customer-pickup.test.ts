// איסוף עצמי ברמת הלקוח (30.11.2026, "לקוח נהג: כל העבודות איסוף עצמי"): ברירת מחדל בכרטיס הלקוח, ירושה להזמנות חדשות,
// ו"להחיל על כל הפתוחים" שמריץ את setDeliveryMethod על כל ההזמנות הפתוחות של הלקוח (ולא נוגע בסגורות / שסופקו).
import assert from "node:assert/strict";
import { test } from "node:test";
import { asUser, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { israelYmd } from "@/lib/mes/rules/dates";
import { inheritDeliveryMethod } from "@/lib/mes/rules/delivery-method";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
function fails(r: R<unknown>, pattern: RegExp) {
  assert.equal(r.ok, false, "expected a refusal");
  if (!r.ok) assert.match(r.error, pattern);
}
const DAY = israelYmd();
let seq = 0;
const usedJobNos = new Set<string>();
function freshJobNo(): string {
  let no: string;
  do no = String(610000 + Math.floor(Math.random() * 50000) + ++seq);
  while (usedJobNos.has(no));
  usedJobNos.add(no);
  return no;
}

async function plant(name = "מפעל איסוף לקוח") {
  const uid = `cp-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: name }));
  return { uid, plantId: p.plantId as string };
}

/** כרטיס לקוח (דרך פתיחת הזמנה עם רישום לקוח) והמזהה שלו */
async function customerCard(plantId: string, name: string): Promise<string> {
  const orderNo = `13/0${String(++seq).padStart(5, "0")}`;
  must(await api.createPurchaseOrder({ customer: name, orderNo, dueDate: "2026-12-01", orderSource: "הזמנת רכש", sourceRef: "", spec: {}, registerCustomer: true, lines: [{ itemCode: `CARD-${seq}`, description: "כרטיס", qty: 10, unitPrice: "", due: "", details: "" }] } as never));
  const row = (await raw(`select id from customers where plant_id = $1 and name = $2`, [plantId, name])) as { id: string }[];
  assert.equal(row.length, 1);
  return row[0]!.id;
}
const methodOf = async (id: string) => ((await raw(`select delivery_method, spec from orders where id = $1`, [id]))[0] as { delivery_method: string; spec: string });

/** פקע במחסן (משטח אחד) של לקוח: מוכנה לתעודה */
async function readyJob(customer: string, qty = 100) {
  const jobNo = freshJobNo();
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer, itemCode: "ITEM-1", description: "קופסה", qty, dueDate: DAY, spec: {} } as never));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty, gross: qty } as never));
  must(await api.saveRoute({ woId, centers: ["pack"] } as never));
  must(await api.releaseWork([woId] as never));
  const plantId = ((await raw(`select plant_id from work_orders where id = $1`, [woId]))[0] as { plant_id: string }).plant_id;
  must(await api.startSetup({ woId, machineId: `${plantId}-pack` } as never));
  must(await api.startRun(woId as never));
  must(await createPallet({ woId, qty, print: false } as never));
  return { orderId, woId, qty };
}
async function issued(job: { orderId: string; qty: number }) {
  const id = must(await api.createDelivery({ lines: [{ orderId: job.orderId, qty: job.qty }], shipAddress: "הרצל 1" } as never)).id;
  must(await api.issueDelivery({ id } as never));
  return id;
}
const count = async (sqlText: string, args: unknown[]) => ((await raw(sqlText, args))[0] as { n: number }).n;

test("rule: pickup wins over delivery, from either the order or the customer default", () => {
  assert.equal(inheritDeliveryMethod("", "pickup"), "pickup");
  assert.equal(inheritDeliveryMethod("pickup", "delivery"), "pickup", "what the document said stays pickup");
  assert.equal(inheritDeliveryMethod("", "delivery"), "delivery");
  assert.equal(inheritDeliveryMethod(undefined, undefined), "delivery");
});

test("a new order inherits the customer's default (manual form and purchase order); other customers and an explicit pickup are unchanged", async () => {
  const { plantId } = await plant();
  const asadi = await customerCard(plantId, "נהג");
  await customerCard(plantId, "לקוח רגיל");
  // לפני ההגדרה: משלוח
  const before = await readyJob("נהג");
  assert.equal((await methodOf(before.orderId)).delivery_method, "delivery");

  must(await api.setCustomerDeliveryDefault({ customerId: asadi, method: "pickup" } as never));
  assert.equal(must(await api.customerSites({ id: asadi } as never))!.defaultDelivery, "pickup", "the card reads it back");

  const manual = await readyJob("נהג");
  const m = await methodOf(manual.orderId);
  assert.equal(m.delivery_method, "pickup");
  assert.equal(JSON.parse(m.spec).deliveryMethod, "pickup");

  const orderNo = `13/0${String(++seq).padStart(5, "0")}`;
  must(await api.createPurchaseOrder({ customer: "נהג", orderNo, dueDate: "2026-12-01", orderSource: "הזמנת רכש", sourceRef: "", spec: {}, registerCustomer: false, lines: [{ itemCode: `A-${seq}`, description: "קופסה", qty: 5, unitPrice: "", due: "", details: "" }] } as never));
  const po = (await raw(`select id from orders where order_no = $1`, [orderNo])) as { id: string }[];
  assert.equal((await methodOf(po[0]!.id)).delivery_method, "pickup", "a purchase order / mail draft / file upload starts as pickup");

  const other = await readyJob("לקוח רגיל");
  assert.equal((await methodOf(other.orderId)).delivery_method, "delivery", "another customer is untouched");

  // איסוף שנבחר במפורש בהזמנה של לקוח רגיל נשאר איסוף
  const jobNo = freshJobNo();
  const { id: explicit } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח רגיל", itemCode: "X", description: "x", qty: 5, dueDate: DAY, spec: { deliveryMethod: "pickup" } } as never));
  assert.equal((await methodOf(explicit)).delivery_method, "pickup");

  // ביטול ברירת המחדל: הזמנות חדשות חוזרות למשלוח, ומנהל משנה הזמנה בודדת
  must(await api.setCustomerDeliveryDefault({ customerId: asadi, method: "delivery" } as never));
  const after = await readyJob("נהג");
  assert.equal((await methodOf(after.orderId)).delivery_method, "delivery");
  must(await api.setDeliveryMethod({ orderId: after.orderId, method: "pickup" } as never));
  assert.equal((await methodOf(after.orderId)).delivery_method, "pickup", "a single order can still be changed");
});

test("apply to all open: open orders and their open notes become pickup and leave the truck plan; closed, cancelled and delivered stay; idempotent", async () => {
  const { plantId } = await plant();
  const customerId = await customerCard(plantId, "נהג");
  const { pairCode } = must(await api.addDriverDevice({ name: "משאית 1" } as never));
  assert.ok(pairCode);
  const device = must(await api.dayPlanView({ day: DAY } as never)).devices.find((d) => d.name === "משאית 1")!;

  const onTruck = await readyJob("נהג");
  const onTruckNote = await issued(onTruck);
  assert.equal(must(await api.assignTrucks({ day: DAY, ids: [onTruckNote], deviceId: device.id } as never)).moved, 1);
  const noNote = await readyJob("נהג");
  const closed = await readyJob("נהג");
  await raw(`update orders set archived_at = now() where id = $1`, [closed.orderId]);
  const cancelled = await readyJob("נהג");
  await raw(`update orders set cancelled_at = now() where id = $1`, [cancelled.orderId]);
  const delivered = await readyJob("נהג");
  const deliveredNote = await issued(delivered);
  await raw(`update deliveries set status = 'shipped' where id = $1`, [deliveredNote]);

  must(await api.setCustomerDeliveryDefault({ customerId, method: "pickup" } as never));
  const res = must(await api.applyCustomerDeliveryMethod({ customerId } as never));
  assert.equal(res.method, "pickup");
  assert.equal(res.notes, 1, "only the open note");
  assert.equal(res.removedFromPlans, 1, "one truck plan changed");
  assert.ok(res.orders >= 2);

  assert.equal((await methodOf(onTruck.orderId)).delivery_method, "pickup");
  assert.equal((await methodOf(noNote.orderId)).delivery_method, "pickup");
  assert.equal(((await raw(`select delivery_method from deliveries where id = $1`, [onTruckNote]))[0] as { delivery_method: string }).delivery_method, "pickup");
  assert.equal(await count(`select count(*)::int as n from truck_assignments where delivery_id = $1`, [onTruckNote]), 0, "taken off the truck");
  assert.equal(must(await api.dayPlanView({ day: DAY } as never)).notes.some((n) => n.id === onTruckNote), false);

  for (const o of [closed, cancelled, delivered]) assert.equal((await methodOf(o.orderId)).delivery_method, "delivery", "closed / cancelled / delivered are left as they are");
  assert.equal(((await raw(`select delivery_method from deliveries where id = $1`, [deliveredNote]))[0] as { delivery_method: string }).delivery_method, "delivery");

  const again = must(await api.applyCustomerDeliveryMethod({ customerId } as never));
  assert.equal(again.orders, res.orders);
  assert.equal(again.removedFromPlans, 0, "nothing left on a truck");
  assert.equal((await methodOf(onTruck.orderId)).delivery_method, "pickup");
  assert.equal(await count(`select count(*)::int as n from delivery_events where delivery_id = $1 and detail like '%איסוף עצמי'`, [onTruckNote]) >= 1, true);
  fails(await api.applyCustomerDeliveryMethod({ customerId: "nope" } as never), /לא נמצא/);
});

test("tenant isolation: another plant's customer, orders and card are never touched", async () => {
  const a = await plant("מפעל א");
  const cardA = await customerCard(a.plantId, "נהג");
  const orderA = await readyJob("נהג");
  const b = await plant("מפעל ב");
  const cardB = await customerCard(b.plantId, "נהג");
  const orderB = await readyJob("נהג");

  // מנהל מפעל ב׳ לא יכול לגעת בכרטיס של א׳
  fails(await api.setCustomerDeliveryDefault({ customerId: cardA, method: "pickup" } as never), /לא נמצא/);
  fails(await api.applyCustomerDeliveryMethod({ customerId: cardA } as never), /לא נמצא/);
  assert.equal(((await raw(`select default_delivery_method as m from customers where id = $1`, [cardA]))[0] as { m: string }).m, "delivery");

  // החלה במפעל ב׳ לא נוגעת בהזמנות של א׳ (אותו שם לקוח)
  must(await api.setCustomerDeliveryDefault({ customerId: cardB, method: "pickup" } as never));
  must(await api.applyCustomerDeliveryMethod({ customerId: cardB } as never));
  assert.equal((await methodOf(orderB.orderId)).delivery_method, "pickup");
  assert.equal((await methodOf(orderA.orderId)).delivery_method, "delivery");
  // ומהזמנה חדשה של א׳ לא נורשת ברירת המחדל של ב׳
  asUser(a.uid);
  const newA = await readyJob("נהג");
  assert.equal((await methodOf(newA.orderId)).delivery_method, "delivery");
});

test("a non-manager is refused and nothing changes", async () => {
  const { plantId, uid } = await plant();
  const customerId = await customerCard(plantId, "נהג");
  const job = await readyJob("נהג");
  const worker = `cpw-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'עובד', $2, true)`, [worker, `${worker}@t.test`]);
  await raw(`insert into members (user_id, plant_id, role, display_name) values ($1, $2, 'operator', 'עובד')`, [worker, plantId]);
  asUser(worker);
  fails(await api.setCustomerDeliveryDefault({ customerId, method: "pickup" } as never), /שמורה למנהל/);
  fails(await api.applyCustomerDeliveryMethod({ customerId } as never), /שמורה למנהל/);
  asUser(uid);
  assert.equal(((await raw(`select default_delivery_method as m from customers where id = $1`, [customerId]))[0] as { m: string }).m, "delivery");
  assert.equal((await methodOf(job.orderId)).delivery_method, "delivery");
});
