// אותו מק״ט בכתיב אחר הוא עבודה חוזרת (בעלים 1.11.2026: "אותם מקטים נפתחו בשני מקומות שונים. הפתיחה האוטומטית לא זוהתה כמקטים חוזרים").
// custr: בהזמנת הרכש "IM#255016" בתיאור ו־"PCX# 255016-524509" מתחתיו. GOLD FLOW שומר 255016-524509; בישנה ובחשבשבת זה IM#255016/524509, ולפעמים רק IM#254994.
// וגם אישור ההזמנה: מדפסת ברירת המחדל משרד איש ה־IT לשעבר, טופס של לקוח חו״ל באנגלית, ומקום האספקה על הטופס.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { orderLang } from "@/lib/mes/rules/doc-lang";
import { itemIndex, itemKey, itemMatch, sameItem } from "@/lib/mes/rules/item-key";
import { deliveryFromSite, orderPrinter, siteForOrder } from "@/lib/mes/rules/order-form";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

test("the same item in another spelling", () => {
  for (const [a, b] of [
    ["IM#255016/524509", "255016-524509"],
    ["IM#255016/524509", "PCX# 255016-524509"],
    ["255016/524509", "255016-524509"],
    ["IM# 255016 / 524509", "255016-524509"],
    ["IM#254994", "254994-524464"],
    ["254994-524464", "IM#254994"],
    ["PAC16002-D2", "pac16002 d2"],
    ["BOX1640", "BOX1640"],
  ] as const) {
    assert.equal(sameItem(a, b), true, `${a} = ${b}`);
    assert.equal(itemIndex([a]).has(b), true, `index: ${a} = ${b}`);
  }
  for (const [a, b] of [
    ["255016-524509", "255016-999999"], // same first number, another version
    ["IM#255016/524509", "IM#255016/999999"],
    ["IM#254994", "254995-524464"],
    ["254994", "254994-524464"], // a bare number isn't marked as IM#
    ["1/2", "12"], // too short to ignore the punctuation
    ["—", "—1"],
    ["", ""],
  ] as const) {
    assert.equal(sameItem(a, b), false, `${a} ≠ ${b}`);
    assert.equal(itemIndex([a]).has(b), false, `index: ${a} ≠ ${b}`);
  }
  assert.equal(itemKey("IM#255016/524509"), "255016524509");
  assert.deepEqual(itemMatch("254994-524464"), { key: "254994524464", looseKey: "^254994$", needsIm: true });
  assert.deepEqual(itemMatch("IM#254994"), { key: "254994", looseKey: "^254994[0-9]{5,7}$", needsIm: false });
  assert.deepEqual(itemMatch("1/2"), { key: "", looseKey: "", needsIm: false });
});

test("repeat: an order from a purchase order is a repeat of the old job with IM#, and offers it to copy from; another version isn't", async () => {
  const uid = `ir-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל מק״ט חוזר" }));
  const order = async (item: string, jobNo: string, opts: { made?: boolean } = {}) => {
    const id = crypto.randomUUID();
    await raw(`insert into orders (id, plant_id, job_no, order_no, customer, item_code, description, qty_ordered, qty_for_wo, gross_qty, due_date, created_by, spec) values ($1, $2, $3, 'PO1', 'לקוח חוזר', $4, 'תיאור', 1000, 1000, 1000, '2026-12-01', $5, '{}')`, [id, p.plantId, jobNo, item, uid]);
    if (opts.made) {
      const wo = crypto.randomUUID();
      await raw(`insert into work_orders (id, plant_id, wo_no, order_id, qty, gross_qty, status, created_by) values ($1, $2, $3, $4, 1000, 1000, 'done', $5)`, [wo, p.plantId, `W${jobNo}`, id, uid]);
    }
    return id;
  };
  // old jobs, as they came from the old system
  await order("IM#255016/524509", "9001", { made: true });
  await order("IM#254994", "9002", { made: true });
  await order("IM#328269/688108", "9003", { made: true });
  // the new purchase order
  const same = await order("255016-524509", "9101");
  const onlyIm = await order("254994-524464", "9102");
  const otherVersion = await order("328269-111111", "9103");
  const brandNew = await order("777777-888888", "9104");

  const list = must(await api.listOpenOrders());
  const flag = (id: string) => list.find((r) => r.id === id)?.repeat;
  assert.equal(flag(same), true, "IM#255016/524509 = 255016-524509");
  assert.equal(flag(onlyIm), true, "IM#254994 = 254994-524464");
  assert.equal(flag(otherVersion), false, "another version of the same number");
  assert.equal(flag(brandNew), false);

  assert.deepEqual(must(await api.findRepeats(same)).map((h) => h.itemCode), ["IM#255016/524509"]);
  assert.deepEqual(must(await api.findRepeats(onlyIm)).map((h) => h.itemCode), ["IM#254994"]);
  assert.deepEqual(must(await api.findRepeats(otherVersion)), []);
  // the same item waiting in another row, which is a repeat by its DOT: this row is a repeat too, and offers what that DOT made
  await order("OTHER-77", "9301", { made: true });
  await raw(`update orders set description = 'קרטון Dot151460' where job_no = '9301' and plant_id = $1`, [p.plantId]);
  const waiting = await order("IM#329183/690109", "9302");
  await raw(`update orders set description = 'תג Dot151460' where id = $1`, [waiting]);
  const fresh = await order("329183-690109", "9303");
  const again = must(await api.listOpenOrders());
  assert.equal(again.find((r) => r.id === waiting)?.repeat, true, "by its DOT");
  assert.equal(again.find((r) => r.id === fresh)?.repeat, true, "the same item as a waiting row");
  assert.deepEqual(must(await api.findRepeats(fresh)).map((h) => h.itemCode), ["OTHER-77"]);
  // two waiting rows that nobody made: not a repeat
  const a = await order("555555-111111", "9304");
  await order("IM#555555/111111", "9305");
  assert.equal(must(await api.listOpenOrders()).find((r) => r.id === a)?.repeat, false);
  // and the search in the copy window
  assert.ok(must(await api.searchCopyJobs("255016-524509")).some((h) => h.itemCode === "IM#255016/524509"));
});

test("order form: the default printer is the former IT person's office; a foreign customer's form is in English unless Hebrew was chosen; the delivery place is on it", async () => {
  const printers = [
    { id: "a", name: "מדפסת הדבקה", location: "שילוט · הדבקה", ready: true },
    { id: "b", name: "מדפסת משרד ב", location: "שילוט · משרד ב", ready: true },
  ];
  assert.equal(orderPrinter(printers), "b", "not the first in the list");
  assert.equal(orderPrinter([printers[0]!, { id: "c", name: "מדפסת משרד רונית", location: "", ready: true }, { ...printers[1]!, ready: false }]), "c", "another office is second");
  assert.equal(orderPrinter([printers[0]!, { ...printers[1]!, ready: false }]), "a", "not available: the first that is");
  assert.equal(orderPrinter([]), "");

  assert.equal(orderLang({ foreign: "כן" }), "en", "opened automatically, no language saved");
  assert.equal(orderLang({ foreign: "כן", docLang: "he" }), "he", "Hebrew chosen");
  assert.equal(orderLang({ foreign: "", docLang: "en" }), "en");
  assert.equal(orderLang({}), "he");

  const uid = `io-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל טופס" }));
  await raw(`insert into customers (id, plant_id, name, address, city) values ($1, $2, 'Globe Tags Corp', '36th Street, New York', 'NY')`, [crypto.randomUUID(), p.plantId]);
  const spec = JSON.stringify({ foreign: "כן", currency: "USD", shipToName: "NILE TEXTILE", shipToContact: "ATT NOUR", shipAddress: "INDUSTRIAL ZONE", shipToCity: "EL-MENIA, EGYPT" });
  await raw(`insert into orders (id, plant_id, job_no, order_no, order_code, customer, item_code, description, qty_ordered, qty_for_wo, gross_qty, due_date, created_by, spec) values ($1, $2, '9201', 'PO9', '26/00901', 'Globe Tags Corp', '111111-222222', 'Tag', 1000, 1000, 1000, '2026-12-01', $3, $4)`, [crypto.randomUUID(), p.plantId, uid, spec]);
  const doc = must(await api.getOrderConfirmation("26/00901"));
  assert.equal(doc.lang, "en");
  assert.equal(doc.address, "36th Street, New York", "the customer's own address");
  assert.equal(doc.city, "NY");
  assert.deepEqual(doc.shipTo, { name: "NILE TEXTILE", address: "INDUSTRIAL ZONE", city: "EL-MENIA, EGYPT", contact: "ATT NOUR", phone: "" });

  // nothing written at opening: from the customer's card, when it has exactly one place
  const cust = crypto.randomUUID();
  await raw(`insert into customers (id, plant_id, name, address, city) values ($1, $2, 'לקוח מקום אחד', 'הרצל 1', 'חיפה')`, [cust, p.plantId]);
  await raw(`insert into customer_ship_locations (id, plant_id, customer_id, seq, label, address, contact_name, contact_phone) values ($1, $3, $2, 1, 'מחסן צפון', 'התעשייה 5, עכו', 'רונית', '04-1234567')`, [crypto.randomUUID(), cust, p.plantId]);
  await raw(`insert into orders (id, plant_id, job_no, order_no, order_code, customer, item_code, description, qty_ordered, qty_for_wo, gross_qty, due_date, created_by, spec) values ($1, $2, '9203', 'PO11', '26/00903', 'לקוח מקום אחד', '112', 'תיאור', 10, 10, 10, '2026-12-01', $3, '{}')`, [crypto.randomUUID(), p.plantId, uid]);
  assert.deepEqual(must(await api.getOrderConfirmation("26/00903")).shipTo, { name: "מחסן צפון", address: "התעשייה 5, עכו", city: "", contact: "רונית", phone: "04-1234567" });
  const card = must(await api.listCustomers()).find((c) => c.id === cust)!;
  const north = { label: "מחסן צפון", address: "התעשייה 5, עכו", contact: "רונית", phone: "04-1234567", hours: "", needsCoord: false };
  assert.deepEqual(card.sites, [north]);
  assert.deepEqual(siteForOrder(card.sites, {}), north, "one place and nothing in the order");
  assert.equal(deliveryFromSite(north).deliverTo, "מחסן צפון");
  // two places: not guessing
  await raw(`insert into customer_ship_locations (id, plant_id, customer_id, seq, label, address) values ($1, $3, $2, 2, 'מחסן דרום', 'באר שבע')`, [crypto.randomUUID(), cust, p.plantId]);
  assert.deepEqual(must(await api.getOrderConfirmation("26/00903")).shipTo, { name: "", address: "", city: "", contact: "", phone: "" });
  const places = must(await api.listCustomers()).find((c) => c.id === cust)!.sites!;
  assert.equal(places.length, 2, "both are offered in a list");
  assert.equal(siteForOrder(places, {}), null, "several and nothing in the order: chosen from the list");
  assert.equal(siteForOrder(places, { name: "לקוח אחר לגמרי", address: "רחוב אחר" }), null);
  // אחד מהמקומות מוזכר בהזמנה: נבחר לבד
  assert.equal(siteForOrder(places, { name: "מחסן דרום" })?.label, "מחסן דרום");
  assert.equal(siteForOrder(places, { address: "התעשייה 5, עכו" })?.label, "מחסן צפון");
  assert.equal(siteForOrder(places, { name: "מחסן דרום", address: "התעשייה 5, עכו" }), null, "two places mentioned: not guessing");
  assert.equal(siteForOrder(places, { name: "מחסן" }), null, "part of a name isn't a place");

  // an order with no delivery place: nothing extra
  await raw(`insert into orders (id, plant_id, job_no, order_no, order_code, customer, item_code, description, qty_ordered, qty_for_wo, gross_qty, due_date, created_by, spec) values ($1, $2, '9202', 'PO10', '26/00902', 'לקוח מקומי', '111', 'תיאור', 10, 10, 10, '2026-12-01', $3, $4)`, [crypto.randomUUID(), p.plantId, uid, JSON.stringify({ shipAddress: "הרצל 1", city: "חיפה" })]);
  const local = must(await api.getOrderConfirmation("26/00902"));
  assert.equal(local.lang, "he");
  assert.equal(local.address, "הרצל 1");
  assert.deepEqual(local.shipTo, { name: "", address: "", city: "", contact: "", phone: "" });
});

// "העתק מפקע" (CTO + the owner 29.11): searching X1185 listed sub-jobs 1003310/1/1/1, /1/3 … and 192378/1/1/30 — they have no process of their own
test("the copy window lists only main jobs and combinations — no sub-job (pallet / split), even one with its own route — and copying from a sub-job is refused", async () => {
  const uid = `cp-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל העתקה בלי בנים" }));
  const main = String(1003310 + Math.floor(Math.random() * 900));
  const orderId = crypto.randomUUID();
  await raw(`insert into orders (id, plant_id, job_no, order_no, customer, item_code, description, qty_ordered, qty_for_wo, gross_qty, due_date, created_by, spec) values ($1, $2, $3, '73/051245', 'לקוח', '52248', 'מגש אירוח X1185', 1000, 1000, 1000, '2026-11-30', $4, '{}')`, [orderId, p.plantId, main, uid]);
  const wo = async (woNo: string, pallet: boolean) => {
    const id = crypto.randomUUID();
    await raw(`insert into work_orders (id, plant_id, wo_no, order_id, qty, gross_qty, status, created_by) values ($1, $2, $3, $4, 1000, 1000, 'released', $5)`, [id, p.plantId, woNo, orderId, uid]);
    await raw(`insert into route_steps (id, work_order_id, seq, center_id, status) values ($1, $2, 1, 'glue', 'active')`, [crypto.randomUUID(), id]);
    if (pallet) await raw(`insert into pallets (id, plant_id, source_wo_id, dest_wo_id, pallet_no, qty, from_center, to_center) select $1, $2, $3, $3, 1, 100, 'die', 'glue'`, [crypto.randomUUID(), p.plantId, id]);
    return id;
  };
  const mainId = await wo(main, false);
  const subs = [await wo(`${main}/1/1/1`, true), await wo(`${main}/1/3`, false), await wo(`${main}/1/2`, true)];
  const hits = must(await api.searchCopyJobs("X1185"));
  assert.deepEqual(hits.map((h) => h.jobNo), [main], JSON.stringify(hits.map((h) => h.jobNo)));
  // the server refuses a sub-job as the source too
  const target = crypto.randomUUID();
  await raw(`insert into orders (id, plant_id, job_no, order_no, customer, item_code, description, qty_ordered, qty_for_wo, gross_qty, due_date, created_by, spec) values ($1, $2, $3, 'PO2', 'לקוח', '52248', 'חדשה', 500, 500, 500, '2027-01-10', $4, '{}')`, [target, p.plantId, String(Number(main) + 5000), uid]);
  const refused = await api.advanceOrder({ orderId: target, qty: 500, gross: 500, sourceWoId: subs[0] } as never);
  assert.equal(refused.ok, false);
  assert.match((refused as { error: string }).error, /תת־פקע/);
  assert.ok(mainId);
});
