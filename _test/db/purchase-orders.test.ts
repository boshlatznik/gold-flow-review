// מודול הרכש, חלק 2 (בעלים 16.11.2026: "תתקדם כמובן תבנה את ההמשך"): הזמנת רכש ב־GOLD FLOW — טיוטה מבקשות, בדיקות, אישור בעלים
// או אדמיניסטרציה, מספר משלנו (26/R00001), שינוי אחרי אישור = אישור מחדש, ביטול. עדיין לא יוצא כלום לחשבשבת או לספק.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as pu from "@/modules/purchasing/api";
import * as mods from "@/modules/api";
import { checkOrder, currencyOf, poNumber, poNumberText, priceRise, totalsByCurrency, type OrderLineInput } from "@/modules/purchasing/rules/order";
import { israelYmd } from "@/lib/mes/rules/dates";

// the order's due date. It was "2026-12-01": from 2.12 the order counted as late and the "ordered, not late" check failed (a time bomb,
// like the plan clock of #320). A day that never comes keeps the test about the flow, not about the calendar
const DUE = "2099-12-01";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const err = (r: R<unknown>) => (r.ok ? "" : r.error);

const line = (o: Partial<OrderLineInput> = {}): OrderLineInput => ({
  itemKey: "MIT429",
  itemName: "דבק",
  details: "",
  qty: 4,
  unit: "",
  price: 7.6,
  currency: "אירו",
  due: null,
  jobNo: "",
  requestId: null,
  lastPrice: 7.6,
  lastCurrency: "אירו",
  lastNumber: 14403,
  lastDate: "2026-11-03",
  ...o,
});
const head = { supplierKey: "21728", supplierName: "לקוח ז", due: null, note: "", internalNote: "" };

test("our number: year + 2 + counter, shown 26/R00001; a number typed in Hashavshevet stays as it is", () => {
  assert.equal(poNumber(2026, 1), 26200001);
  assert.equal(poNumber(2027, 345), 27200345);
  assert.equal(poNumberText(26200001), "26/R00001");
  assert.equal(poNumberText(14438), "14438");
  assert.equal(poNumberText(26900021), "26900021", "the trial range isn't ours");
  assert.equal(poNumberText(null), "");
  assert.throws(() => poNumber(2026, 100_000), /נגמרו/);
});

test("checks before approval: stop = what Hashavshevet would refuse or cut silently, or an order that isn't whole; a higher price is never approved by itself (owner 12.11: 'לא מאשר אוטומטית')", () => {
  assert.deepEqual(checkOrder(head, [line()]), { stop: [], warn: [] });
  const bad = checkOrder({ ...head, supplierKey: "" }, [line({ itemKey: "", qty: 0, currency: "פסו", jobNo: "1".repeat(21) }), line({ itemKey: "X".repeat(21), price: -1 })]);
  assert.deepEqual(bad.stop, [
    "חסר ספק (מפתח החשבון בחשבשבת)",
    'שורה 1: חסר מק"ט',
    "שורה 1: כמות חייבת להיות גדולה מאפס",
    "שורה 1: מטבע לא מוכר (פסו)",
    "שורה 1: מספר פקע ארוך מ־20 תווים",
    'שורה 2: מק"ט ארוך מ־20 תווים',
    "שורה 2: מחיר שלילי",
  ]);
  assert.deepEqual(checkOrder(head, []).stop, ["אין שורות בהזמנה"]);
  const up = checkOrder(head, [line({ price: 8.36 })]);
  assert.deepEqual(up.stop, []);
  assert.match(up.warn[0]!, /שורה 1: מחיר גבוה מהרכש האחרון ב־10% .*לאישור/);
  assert.equal(priceRise(line({ price: 8.36, lastCurrency: "דולר" })), null, "another currency: no comparison");
  const dup = checkOrder(head, [line(), line({ price: 0 })], [{ itemKey: "mit429", where: "הזמנה 14438 בחשבשבת" }]);
  assert.ok(dup.warn.includes("שורה 2: בלי מחיר"));
  assert.ok(dup.warn.includes('שורה 2: אותו מק"ט כמו בשורה 1'));
  assert.ok(dup.warn.includes("שורה 1: MIT429 כבר בהזמנה פתוחה (הזמנה 14438 בחשבשבת)"));
  assert.deepEqual(totalsByCurrency([line(), line({ qty: 2, price: 10, currency: 'ש"ח' })]), [
    { currency: "אירו", total: 30.4 },
    { currency: 'ש"ח', total: 20 },
  ]);
  assert.equal(currencyOf("$"), "דולר");
  assert.equal(currencyOf(""), 'ש"ח');
  assert.equal(currencyOf("אירו"), "אירו");
});

async function setup() {
  const owner = `po-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [owner, "בעלים", `${owner}@t.test`]);
  asUser(owner);
  const p = must(await api.bootstrap({ plantName: "מפעל הזמנות" }));
  must(await mods.setModule({ id: "purchasing", enabled: true }));
  must(await api.createOperator({ name: "אביתר", username: `avi${crypto.randomUUID().slice(0, 4)}`, password: "12345678", role: "operator", machineIds: [`${p.plantId}-bobst`] }));
  must(await api.createOperator({ name: "מנהל ייצור", email: `prod-${crypto.randomUUID().slice(0, 5)}@t.test`, password: "12345678", role: "manager", roles: ["production"] } as never));
  const idOf = async (name: string) => ((await raw(`select m.user_id from members m join "user" u on u.id = m.user_id where u.name = $1 and m.plant_id = $2`, [name, p.plantId]))[0] as any).user_id as string;
  const worker = await idOf("אביתר");
  const production = await idOf("מנהל ייצור");
  const request = async (name: string, key: string, supplier: string, price: number, currency = "אירו") => {
    const mat = crypto.randomUUID();
    await raw(`insert into station_materials (id, plant_id, center_id, name) values ($1, $2, 'die', $3)`, [mat, p.plantId, name]);
    const id = crypto.randomUUID();
    const item = { status: "found", at: new Date().toISOString(), item: { itemKey: key, itemName: `${name} (חשבשבת)`, details: "גלון", number: 14403, date: "2026-11-03", accountKey: supplier, accountName: supplier === "21728" ? "לקוח ז" : "ספק אחר", price, currency, qty: 4 } };
    await raw(`insert into material_requests (id, plant_id, center_id, material_id, qty, requested_by, requested_by_name, sent_at, hash_item) values ($1, $2, 'die', $3, 3, $4, 'אביתר', now(), $5::jsonb)`, [id, p.plantId, mat, worker, JSON.stringify(item)]);
    return id;
  };
  return { p, owner, worker, production, request };
}

const history = async (id: string) => must(await api.listMaterials("die")).history.find((h) => h.id === id)!;

test("the order flow: a draft from requests of one supplier (item, price and currency from the last purchase) → checks → approval by the owner locks number and date and marks the requests ordered → a change after approval needs approval again, same number → cancel releases the requests", async () => {
  const f = await setup();
  const glue = await f.request("דבק", "MIT429", "21728", 7.6);
  const ink = await f.request("דיו", "INK7", "21728", 120, "$");
  const tape = await f.request("סרט", "TP1", "30001", 12, 'ש"ח');

  asUser(f.owner);
  assert.match(err(await pu.purchaseDraft({ requestIds: [glue, tape] })), /מספקים שונים/);
  const { id } = must(await pu.purchaseDraft({ requestIds: [glue, ink] }));
  assert.match(err(await pu.purchaseDraft({ requestIds: [glue] })), /כבר בטיוטה/, "a request is in one draft only");
  let o = must(await pu.purchaseOrder(id));
  assert.equal(o.status, "draft");
  assert.equal(o.number, null, "no number before approval");
  assert.deepEqual(o.head, { supplierKey: "21728", supplierName: "לקוח ז", due: null, note: "", internalNote: "", urgency: "regular" });
  assert.deepEqual(
    o.lines.map((l) => [l.itemKey, l.qty, l.price, l.currency, l.lastPrice, l.lastNumber, l.requestId]),
    [
      ["MIT429", 3, 7.6, "אירו", 7.6, 14403, glue],
      ["INK7", 3, 120, "דולר", 120, 14403, ink],
    ],
  );
  const today = must(await pu.purchaseToday({ read: false }));
  assert.equal(today.open.find((r) => r.id === glue)?.gfOrder?.status, "draft");
  assert.equal(today.orders.length, 1);
  asUser(f.worker);
  assert.equal((await history(glue)).purchase?.status, "open", "a draft isn't ordered yet");

  // מחיר גבוה יותר וספק חסר
  asUser(f.owner);
  const lines = o.lines.map((l) => (l.itemKey === "MIT429" ? { ...l, price: 8.36 } : l));
  o = must(await pu.purchaseOrderSave({ id, head: { ...o.head, supplierKey: "" }, lines }));
  assert.ok(o.check.stop.includes("חסר ספק (מפתח החשבון בחשבשבת)"));
  assert.ok(o.check.warn.some((w) => /גבוה מהרכש האחרון ב־10%/.test(w)));
  assert.match(err(await pu.purchaseApprove({ id })), /אי אפשר לאשר: חסר ספק/);

  // מנהל הייצור והעובד: לא
  asUser(f.production);
  assert.match(err(await pu.purchaseOrder(id)), /לבעלים ולאדמיניסטרציה/);
  assert.match(err(await pu.purchaseDraft({ requestIds: [tape] })), /לבעלים ולאדמיניסטרציה/);
  asUser(f.worker);
  assert.equal((await pu.purchaseApprove({ id })).ok, false);

  asUser(f.owner);
  o = must(await pu.purchaseOrderSave({ id, head: { ...o.head, supplierKey: "21728", due: DUE }, lines }));
  o = must(await pu.purchaseApprove({ id }));
  const year = Number(israelYmd().slice(0, 4));
  assert.equal(o.number, poNumber(year, 1));
  assert.equal(o.numberText, `${String(year % 100)}/R00001`);
  assert.equal(o.status, "approved");
  assert.equal(o.docDate, israelYmd(), "the date locks at approval");
  assert.match(err(await pu.purchaseApprove({ id })), /כבר אושרה/);
  asUser(f.worker);
  assert.deepEqual((await history(glue)).purchase, { status: "ordered", number: poNumber(year, 1), due: DUE, qty: 3, received: 0, late: false });
  assert.doesNotMatch(JSON.stringify(must(await api.listMaterials("die"))), /(?<![\d.])8\.36(?!\d)|לקוח ז/, "no price or supplier at the station");

  // שינוי אחרי אישור: חזרה לטיוטה, הבקשות חוזרות לממתין, אותו מספר באישור מחדש
  asUser(f.owner);
  const saved = must(await pu.purchaseOrderSave({ id, head: o.head, lines: o.lines.filter((l) => l.itemKey !== "INK7") }));
  assert.equal(saved.reapprove, true);
  assert.equal(saved.status, "draft");
  assert.equal(saved.version, 2);
  asUser(f.worker);
  assert.equal((await history(glue)).purchase?.status, "open", "until approved again");
  asUser(f.owner);
  assert.equal(must(await pu.purchaseToday({ read: false })).open.find((r) => r.id === ink)?.gfOrder, null, "the removed line released its request");
  o = must(await pu.purchaseApprove({ id }));
  assert.equal(o.number, poNumber(year, 1), "same number");
  assert.equal(o.version, 2);

  // הזמנה שנייה: המספר הבא
  const second = must(await pu.purchaseDraft({ requestIds: [ink] })).id;
  const o2 = must(await pu.purchaseApprove({ id: second }));
  assert.equal(o2.numberText, `${String(year % 100)}/R00002`);

  // ביטול: הבקשות משתחררות; טיוטה בלי מספר נמחקת
  must(await pu.purchaseCancel({ id, reason: "הספק לא עונה" }));
  assert.equal(must(await pu.purchaseOrder(id)).status, "cancelled");
  asUser(f.worker);
  assert.equal((await history(glue)).purchase?.status, "open");
  asUser(f.owner);
  const empty = must(await pu.purchaseDraft({ requestIds: [] })).id;
  assert.deepEqual(must(await pu.purchaseCancel({ id: empty, reason: "" })), { deleted: true });
  assert.match(err(await pu.purchaseOrder(empty)), /לא נמצאה/);

  const log = must(await pu.purchaseOrder(id)).events.map((e) => e.text);
  assert.deepEqual(log, ["נוצרה טיוטה", "נשמרה", "נשמרה", `אושרה · ${String(year % 100)}/R00001`, "שונתה אחרי אישור — חזרה לטיוטה", `אושרה · ${String(year % 100)}/R00001`, "בוטלה · הספק לא עונה"]);
  await assert.rejects(raw(`update purchase_order_events set by_name = 'x' where order_id = $1`, [id]), /append only/);
  await assert.rejects(raw(`delete from purchase_order_events where order_id = $1`, [id]), /append only/);
});

test("the same item in another open order is flagged before approval, and the module off closes the orders too", async () => {
  const f = await setup();
  const a = await f.request("דבק", "MIT429", "21728", 7.6);
  const b = await f.request("דבק לתחנה אחרת", "MIT429", "21728", 7.6);
  asUser(f.owner);
  must(await pu.purchaseDraft({ requestIds: [a] }));
  const second = must(await pu.purchaseDraft({ requestIds: [b] })).id;
  const o = must(await pu.purchaseOrder(second));
  assert.ok(o.check.warn.includes("שורה 1: MIT429 כבר בהזמנה פתוחה (טיוטה אחרת)"));
  must(await mods.setModule({ id: "purchasing", enabled: false }));
  assert.match(err(await pu.purchaseOrder(second)), /מודול רכש לא פעיל במפעל/);
});
