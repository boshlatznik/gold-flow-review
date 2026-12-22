// איסוף עצמי (23.11.2026, הזמנה 13/019801): אופן אספקה ברמת ההזמנה — משלוח (ברירת מחדל) או איסוף. הזמנה כזו נשארת בתור "ממתינות למשלוח"
// ומקבלת תעודה, אבל אף פעם לא תחנה בסידור המשאיות. הקורא מזהה "איסוף עצמי" בטקסט, ו"אספקה ל…" לבדה נשארת משלוח.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { asUser, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { finishPulled } from "@/lib/mes/order-read.server";
import type { PulledOrder } from "@/lib/mes/po-read";
import { deliveryMethodOf, methodFromRead, pickupFromText, withDeliveryMethod } from "@/lib/mes/rules/delivery-method";
import { israelYmd } from "@/lib/mes/rules/dates";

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

async function plant(name = "מפעל איסוף") {
  const uid = `sp-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: name }));
  return p.plantId as string;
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
/** הזמנה אחת (שורה אחת) דרך הטופס: spec עם אופן האספקה, או בלי */
async function openOrder(spec: Record<string, string> = {}, customer = "לקוח לה הצפון") {
  const orderNo = `13/0198${String(++seq).padStart(2, "0")}`;
  must(
    await api.createPurchaseOrder({
      customer,
      orderNo,
      dueDate: "2026-12-01",
      orderSource: "הזמנת רכש",
      sourceRef: "",
      spec,
      registerCustomer: false,
      lines: [{ itemCode: `BOX-${seq}`, description: "קופסה", qty: 2500, unitPrice: "", due: "", details: "" }],
    } as never),
  );
  const row = (await raw(`select id, order_code, delivery_method, spec from orders where order_no = $1`, [orderNo])) as { id: string; order_code: string; delivery_method: string; spec: string }[];
  assert.equal(row.length, 1);
  return { orderNo, id: row[0]!.id, code: row[0]!.order_code };
}

const methodOf = async (id: string) => ((await raw(`select delivery_method, spec from orders where id = $1`, [id]))[0] as { delivery_method: string; spec: string });

/** פקע במחסן (משטח אחד): מוכנה לתעודה. spec עם האופן, כמו מהטופס */
async function readyJob(customer: string, spec: Record<string, string> = {}, qty = 100) {
  const jobNo = freshJobNo(520000, 50000);
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer, itemCode: "ITEM-1", description: "קופסה", qty, dueDate: DAY, spec } as never));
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

test("the form and the API: a new order is a delivery by default; pickup is saved on the order and its spec, reloads, and can be flipped back", async () => {
  await plant();
  const normal = await openOrder();
  const m = await methodOf(normal.id);
  assert.equal(m.delivery_method, "delivery");
  assert.equal(JSON.parse(m.spec).deliveryMethod, "", "an empty spec value means delivery");

  const pick = await openOrder({ deliveryMethod: "pickup" });
  const p = await methodOf(pick.id);
  assert.equal(p.delivery_method, "pickup");
  assert.equal(JSON.parse(p.spec).deliveryMethod, "pickup");
  assert.equal(must(await api.getOrderConfirmation(pick.code as never)).deliveryMethod, "pickup", "the order print reads it");
  assert.equal(must(await api.getOrderConfirmation(normal.code as never)).deliveryMethod, "delivery");

  // לא ערך חוקי = משלוח
  const odd = await openOrder({ deliveryMethod: "teleport" });
  assert.equal((await methodOf(odd.id)).delivery_method, "delivery");

  const back = must(await api.setDeliveryMethod({ orderId: pick.id, method: "delivery" } as never));
  assert.equal(back.method, "delivery");
  const after = await methodOf(pick.id);
  assert.equal(after.delivery_method, "delivery");
  assert.equal(JSON.parse(after.spec).deliveryMethod, "");
  must(await api.setDeliveryMethod({ orderId: pick.id, method: "pickup" } as never));
  assert.equal((await methodOf(pick.id)).delivery_method, "pickup");
  fails(await api.setDeliveryMethod({ orderId: "nope", method: "pickup" } as never), /לא נמצאה/);
});

test("intake: the Hebrew and English words for pickup set it; 'אספקה ל…' alone (13/019801) stays a delivery", async () => {
  for (const text of [
    "איסוף עצמי",
    "הזמנה לאיסוף עצמי מהמפעל",
    "הסחורה יאסף על ידי הלקוח",
    "הלקוח יאספו ביום ראשון",
    "הסחורה תיאסף מהמפעל",
    "איסוף מהמפעל",
    "ויאסף ע״י נהג הלקוח",
    "Customer pickup",
    "self-pickup at our gate",
    "Goods will be collected by the buyer",
    "Delivery: pickup",
    "pickup by the customer",
  ]) assert.equal(pickupFromText(text), true, text);
  for (const text of [
    "אספקה לדגניה פארק אדיסון",
    "אספקה לדגניה פארק אדיסון 8614028 מבלט 1 x 2500",
    "אספקה ללקוח בחיפה",
    "pickup truck cartons",
    "Pickup_Plate_Print.pdf",
    "",
    "משלוח עד הלקוח",
  ]) assert.equal(pickupFromText(text), false, text);
  assert.equal(deliveryMethodOf("pickup"), "pickup");
  assert.equal(deliveryMethodOf(undefined), "delivery");
  assert.equal(methodFromRead("pickup", "אספקה לדגניה"), "pickup", "a choice already made is kept");

  const order: PulledOrder = {
    customer: "לקוח לה הצפון", taxId: "", contact: "", phone: "", email: "", address: "", city: "", orderNo: "13/019801", openedOn: "", dueDate: "",
    supplierNo: "", docTitle: "", endCustomer: "", notes: "אספקה לדגניה פארק אדיסון", lines: [], shipToName: "", shipToContact: "", shipToAddress: "",
    shipToCity: "", shipToPhone: "", supplierContact: "", supplierEmail: "", registryNote: "",
  };
  assert.equal(withDeliveryMethod(order).deliveryMethod, undefined, "the destination wording is not pickup");
  assert.equal(withDeliveryMethod({ ...order, notes: "איסוף עצמי — יאסף ביום ראשון" }).deliveryMethod, "pickup");
  // כל הדרך דרך finishPulled (מסלול הקריאה מקובץ ומהמייל)
  const plantId = await plant("מפעל קריאה");
  assert.equal((await finishPulled(plantId, order)).pulled.deliveryMethod, undefined);
  assert.equal((await finishPulled(plantId, { ...order, notes: "הלקוח יאסף את הסחורה" })).pulled.deliveryMethod, "pickup");
});

test("ship queue: a ready pickup job is listed (tagged) and its note can be issued; the note keeps the method; a delivery and a pickup are not mixed on one note", async () => {
  await plant();
  const pick = await readyJob("לקוח איסוף", { deliveryMethod: "pickup" });
  const normal = await readyJob("לקוח איסוף");
  const rows = must(await api.listShipCandidates());
  assert.equal(rows.find((r) => r.id === pick.orderId)?.deliveryMethod, "pickup", "listed, not hidden");
  assert.equal(rows.find((r) => r.id === normal.orderId)?.deliveryMethod, "delivery");
  assert.equal((rows.find((r) => r.id === pick.orderId)?.qty ?? 0) > 0, true);

  fails(await api.createDelivery({ lines: [{ orderId: pick.orderId, qty: 10 }, { orderId: normal.orderId, qty: 10 }] } as never), /איסוף עצמי ומשלוח לא באותה תעודה/);

  const id = await issued(pick);
  const doc = must(await api.getDelivery(id as never));
  assert.equal(doc.status, "issued");
  assert.equal(doc.deliveryMethod, "pickup", "the note carries the method");
  assert.equal(((await raw(`select delivery_method from deliveries where id = $1`, [id]))[0] as { delivery_method: string }).delivery_method, "pickup");
  const normalNote = await issued(normal);
  assert.equal(must(await api.getDelivery(normalNote as never)).deliveryMethod, "delivery");

  // התעודה נשארת נכונה גם אם ההזמנה נערכת אחר כך: מה שנכתב בהפקה לא משתנה בלי הפעולה המפורשת
  await raw(`update orders set delivery_method = 'delivery' where id = $1`, [pick.orderId]);
  assert.equal(must(await api.getDelivery(id as never)).deliveryMethod, "pickup");
});

test("truck planning: an issued pickup note is not a candidate and cannot be assigned; a normal note still is; a job that becomes pickup leaves its truck and the plan", async () => {
  await plant();
  const { pairCode } = must(await api.addDriverDevice({ name: "משאית 1" } as never));
  assert.ok(pairCode);
  const device = must(await api.dayPlanView({ day: DAY } as never)).devices.find((d) => d.name === "משאית 1")!;

  const pick = await readyJob("לקוח איסוף", { deliveryMethod: "pickup" });
  const normal = await readyJob("לקוח משלוח");
  const pickNote = await issued(pick);
  const normalNote = await issued(normal);

  const view = must(await api.dayPlanView({ day: DAY } as never));
  assert.equal(view.notes.some((n) => n.id === pickNote), false, "a pickup note is not on the day plan");
  assert.equal(view.notes.some((n) => n.id === normalNote), true, "a normal note is");
  assert.equal(view.jobs.some((j) => j.orderId === pick.orderId), false, "nor a waiting job of a pickup order");

  fails(await api.assignTruck({ day: DAY, deliveryId: pickNote, deviceId: device.id, reason: "" } as never), /איסוף עצמי/);
  fails(await api.assignTrucks({ day: DAY, ids: [pickNote], deviceId: device.id } as never), /איסוף עצמי/);
  assert.equal(((await raw(`select count(*)::int as n from truck_assignments where delivery_id = $1`, [pickNote]))[0] as { n: number }).n, 0);
  assert.equal(must(await api.assignTrucks({ day: DAY, ids: [normalNote], deviceId: device.id } as never)).moved, 1, "a normal note is assigned as before");

  // הזמנה שהפכה לאיסוף אחרי ששובצה: יוצאת מהמשאית ומהסידור
  must(await api.setDeliveryMethod({ orderId: normal.orderId, method: "pickup" } as never));
  assert.equal(((await raw(`select count(*)::int as n from truck_assignments where delivery_id = $1`, [normalNote]))[0] as { n: number }).n, 0, "taken off the truck");
  assert.equal(((await raw(`select delivery_method from deliveries where id = $1`, [normalNote]))[0] as { delivery_method: string }).delivery_method, "pickup", "its open note follows");
  assert.equal(must(await api.dayPlanView({ day: DAY } as never)).notes.some((n) => n.id === normalNote), false);

  // תכנון שבוע: הזמנת איסוף לא מוצעת לשיבוץ ולא ניתנת לשיבוץ
  const week = must(await api.weekPlanView({ from: DAY } as never));
  assert.equal(week.jobs.some((j) => j.orderId === pick.orderId || j.orderId === normal.orderId), false, "pickup orders are not week-plan jobs");
  fails(await api.planJob({ orderId: pick.orderId, day: DAY, deviceId: device.id, reason: "" } as never), /איסוף עצמי/);
  assert.equal(must(await api.planJob({ orderId: pick.orderId, day: DAY, deviceId: "", reason: "" } as never)) !== undefined, true, "taking a job off a truck is always allowed");
});

test("print and screens: the order print, the delivery note and the job card say pickup, and every text has he / en / th / hi", async () => {
  const doc = readFileSync("src/components/delivery-docs.tsx", "utf8");
  assert.match(doc, /doc\.deliveryMethod === "pickup"/);
  assert.match(doc, /איסוף עצמי במפעל/);
  assert.match(doc, /Customer pickup at the plant/);
  const print = readFileSync("src/routes/_app/order-print.$code.tsx", "utf8");
  assert.match(print, /doc\.deliveryMethod === "pickup"/);
  assert.match(print, /pickup: "איסוף עצמי במפעל/);
  assert.match(print, /pickup: "Customer pickup at the plant/);
  const card = readFileSync("src/components/job-card.tsx", "utf8");
  assert.match(card, /wo\.spec\.deliveryMethod === "pickup"/);
  assert.match(card, /pickup\.pickup/);
  const ship = readFileSync("src/routes/_app/ship.tsx", "utf8");
  assert.match(ship, /pickup\.queue/, "the queue label «ממתינות לאיסוף»");
  assert.match(ship, /deliveryMethod === "pickup"/);
  const order = readFileSync("src/routes/_app/order.tsx", "utf8");
  assert.match(order, /name="deliveryMethod"/, "the toggle on the order form");
  for (const lang of ["he", "en", "th", "hi"]) {
    const book = readFileSync(`src/lib/i18n/${lang}.ts`, "utf8");
    for (const key of ["method", "delivery", "pickup", "sectionPickup", "hint", "badge", "queue", "queueAll", "atPlant"]) assert.match(book, new RegExp(`"pickup\\.${key}":`), `${lang} pickup.${key}`);
  }
  assert.match(readFileSync("src/lib/i18n/he.ts", "utf8"), /"pickup\.queue": "ממתינות לאיסוף/);
  assert.match(readFileSync("src/lib/i18n/en.ts", "utf8"), /"pickup\.queue": "Awaiting pickup/);
});
