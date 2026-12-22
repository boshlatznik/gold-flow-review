// איחוד שורות הזמנה (בעלים 9.11, 10.11): שורות של שלבים של פריט אחד הופכות לשורה אחת ביחידות, בפתיחה ובשינוי הזמנה.
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { hashRounding, keepIndex, mergedFields, mergedFromText, mergedUnitPrice, mergeTotal, partlyPriced, suggestMergeGroups, type MergeLine } from "@/lib/mes/rules/order-line-merge";
import { custaLines } from "@/lib/mes/rules/po-custa";
import { noteLineDetails } from "@/lib/mes/rules/delivery-pack";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
function fails<T>(r: R<T>, re: RegExp) {
  assert.equal(r.ok, false, "expected a refusal");
  assert.match((r as { error: string }).error, re);
}

// הזמנה 660080 של לקוח א: אותו פריט, אותה כמות, שתי פעולות
const CASHMERE: MergeLine[] = [
  { itemCode: "67066002", description: "קשמיר מארז לה דיוה", details: "ציפוי פוליפרופילן מט", qty: 2757, unitPrice: "0.77", due: "2026-10-11" },
  { itemCode: "67066002", description: "קשמיר מארז לה דיוה", details: "לכה UV מוגבה", qty: 2757, unitPrice: "1.096", due: "2026-10-07" },
];

test("660080: the job name is the description, the operations go to the details, the later date, and the customer's total is kept to the agora", () => {
  const f = mergedFields(CASHMERE);
  assert.equal(f.description, "קשמיר מארז לה דיוה");
  assert.equal(f.details, "ציפוי פוליפרופילן מט + לכה UV מוגבה");
  assert.equal(f.due, "2026-10-11");
  assert.equal(f.total, 5144.56);
  assert.equal(f.itemCode, "67066002");
  const unit = mergedUnitPrice(f.total, 11028);
  // בעלים 18.11 (D2): המחיר המאוחד נשמר נקי, עד 6 ספרות (rules/unit-price), והכפלה חזרה נותנת את הסך לאגורה
  assert.equal(unit, "0.4665");
  assert.equal(Math.round(11028 * Number(unit) * 100) / 100, 5144.56, "the unit price multiplies back to the total, to the agora");
  assert.equal(keepIndex(CASHMERE), 0, "the line with the later date stays, so no date moves outside the date window");
  assert.match(mergedFromText(CASHMERE), /ציפוי פוליפרופילן מט · 2,757 × 0\.77 = 2,122\.89/);
});

test("a read that glued the operation to the description still finds the job name; identical details appear once", () => {
  const glued = CASHMERE.map((l, i) => ({ ...l, description: `קשמיר מארז ${["ציפוי מט", "לכה UV"][i]}`, details: "PO26" }));
  const f = mergedFields(glued);
  assert.equal(f.description, "קשמיר מארז");
  assert.equal(f.details, "ציפוי מט PO26 + לכה UV PO26");
  assert.equal(mergedFields(CASHMERE.map((l) => ({ ...l, details: "אותו דבר" }))).details, "אותו דבר");
  assert.equal(mergedFields([{ ...CASHMERE[0]!, description: "מכסה" }, { ...CASHMERE[1]!, description: "בסיס" }]).description, "מכסה", "nothing in common: the first name, to be fixed in the window");
});

test("Hashavshevet gets every digit of the price that row 24 takes (the owner 25.11): the window shows what will be there and how far the sum moves", () => {
  const unit = mergedUnitPrice(5144.56, 11028);
  const r = hashRounding(5144.56, 11028, unit);
  // 0.4665 fits whole: the sum is the customer's total (until 25.11 it went in as 0.467, 5.52 above it)
  assert.deepEqual([r.price, r.discount, r.rounded], [0.4665, 0, false]);
  assert.deepEqual([r.sum, r.gap], [5144.56, 0]);
  const long = hashRounding(1, 3, "0.33333333333");
  assert.deepEqual([long.price, long.rounded, long.gap], [0.33333333, true, 0], "longer than the field: rounded at the last digit it takes, and the sum hardly moves");
  const plain = hashRounding(1000, 4000, "0.25");
  assert.deepEqual([plain.discount, plain.gap, plain.rounded], [0, 0, false], "a price with 3 decimals moves nothing");
});

test("a total with only some prices would be silently low; no prices at all is allowed", () => {
  assert.equal(partlyPriced([CASHMERE[0]!, { ...CASHMERE[1]!, unitPrice: "" }]), true);
  assert.equal(partlyPriced(CASHMERE), false);
  assert.equal(partlyPriced(CASHMERE.map((l) => ({ ...l, unitPrice: "" }))), false);
  assert.equal(mergeTotal(CASHMERE.map((l) => ({ ...l, unitPrice: "" }))), 0);
  assert.equal(mergedUnitPrice(0, 100), "");
});

test("the suggestion: same item and quantity at different prices. The same item at one price on several dates, different items, and auxiliary items are not suggested", () => {
  assert.deepEqual(suggestMergeGroups(CASHMERE), [[0, 1]]);
  assert.deepEqual(suggestMergeGroups(CASHMERE.map((l) => ({ ...l, unitPrice: "0.77" }))), [], "deliveries of one item");
  assert.deepEqual(suggestMergeGroups([CASHMERE[0]!, { ...CASHMERE[1]!, itemCode: "OTHER" }]), [], "two items");
  assert.deepEqual(suggestMergeGroups([CASHMERE[0]!, { ...CASHMERE[1]!, qty: 100 }]), [], "another quantity");
  assert.deepEqual(suggestMergeGroups([CASHMERE[0]!, { ...CASHMERE[1]!, aux: true } as never]), [], "aux item");
});

test("the real 660080 file: quantity 2,757 (cut in the text as '2 757.00'), prices, dates, job name and operations", async () => {
  const { extractText, getDocumentProxy } = await import("unpdf");
  const pdf = await getDocumentProxy(new Uint8Array(fs.readFileSync("_test/fixtures/po-660080.pdf")));
  const { text } = await extractText(pdf, { mergePages: true });
  const lines = custaLines(String(text));
  // מספר המבלט של לקוח א נשמר כהערה במפרט השורה, לא כ־DOT (rules/po-spec, תוכנית הקליטה P1-6)
  assert.deepEqual(lines, [
    { itemCode: "67066002", barcode: "", description: "קשמיר מארז לה דיוה", qty: "2757", unitPrice: "0.77", due: "2026-10-11", details: "ציפוי פוליפרופילן מט", spec: { finishNote: "מס' מבלט אצל הלקוח: S080802-646X990-2" } },
    { itemCode: "67066002", barcode: "", description: "קשמיר מארז לה דיוה", qty: "2757", unitPrice: "1.096", due: "2026-10-07", details: "לכה UV מוגבה", spec: { finishNote: "מס' מבלט אצל הלקוח: S080802-646X990-2" } },
  ]);
  const asLines = lines!.map((l) => ({ ...l, qty: Number(l.qty) }));
  assert.deepEqual(suggestMergeGroups(asLines), [[0, 1]], "the file itself gets the suggestion");
  assert.equal(mergeTotal(asLines), 5144.56, "the order's own total");
  assert.equal(custaLines("custa, אבל בלי שורות"), null, "another format stays with the AI");
  assert.equal(custaLines(String(text).replace("2,122.89", "9,999.99")), null, "a row that doesn't add up stays with the AI");
});

test("the operations print on the delivery note through the details", () => {
  assert.match(noteLineDetails("ציפוי פוליפרופילן מט + לכה UV מוגבה", ""), /לכה UV מוגבה/);
});

async function plant() {
  const uid = `lm-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  return must(await api.bootstrap({ plantName: "מפעל איחוד שורות" }));
}

async function order(plantId: string, code: string, lines: { due: string; price: string; desc: string }[]) {
  const ids: string[] = [];
  for (const [i, l] of lines.entries()) {
    const id = crypto.randomUUID();
    ids.push(id);
    await raw(
      `insert into orders (id, plant_id, job_no, order_no, internal_no, order_code, customer, item_code, description, details, lot, qty_ordered, per_sheet, qty_for_wo, gross_qty, due_date, job_type, units_per_hour, created_by, spec, station_notes)
       values ($1, $2, $3, 'PO-1', 500, $4, 'לקוח איחוד', 'IT-1', 'קשמיר', '', $5, 2757, 1, 2757, 3033, $6, 'רגיל', 0, 'x', $7, '[]')`,
      [id, plantId, `50${code.slice(-3)}${i}`, code, l.desc, l.due, JSON.stringify({ unitPrice: l.price })],
    );
  }
  return ids;
}

const TWO = [
  { due: "2026-12-11", price: "0.77", desc: "ציפוי מט" },
  { due: "2026-12-07", price: "1.096", desc: "לכה UV" },
];

function editOf(view: Awaited<ReturnType<typeof api.getOpenedOrder>> extends R<infer T> ? T : never, ids: string[], keep: string, price: string) {
  return {
    orderCode: view.orderCode,
    orderNo: view.orderNo,
    contact: "", phone: "", email: "", address: "", city: "",
    reason: "",
    added: [],
    merged: [{ keepId: keep, fromIds: ids.filter((id) => id !== keep), text: "ציפוי מט · 2,757\nלכה UV · 2,757" }],
    lines: view.items.map((it) => ({
      orderId: it.orderId, itemCode: it.itemCode, description: it.description,
      details: it.orderId === keep ? "ציפוי מט + לכה UV" : it.details,
      qty: it.orderId === keep ? 11028 : it.qty,
      unitPrice: it.orderId === keep ? price : it.unitPrice,
      action: it.orderId === keep ? "keep" : "delete",
      cancelReason: "",
    })),
  };
}

test("change order: the lines become one in units; the other job numbers go, the later date stays, the draft job follows, the customer's lines are kept and the log says so", async () => {
  const p = await plant();
  const ids = await order(p.plantId, "26/70001", TWO);
  await raw(`insert into work_orders (id, plant_id, wo_no, order_id, qty, gross_qty, status, created_by) values ($1, $2, '5000010', $3, 2757, 3033, 'draft', 'x')`, [crypto.randomUUID(), p.plantId, ids[0]]);
  const view = must(await api.getOpenedOrder("26/70001"));
  const price = mergedUnitPrice(5144.56, 11028);
  const res = must(await api.updateOpenedOrder(editOf(view, ids, ids[0]!, price) as never));
  assert.equal(res.revision, 1);
  assert.ok(res.changes.some((c) => /אוחדו שורות .* לשורה .* 11,028 יח׳ · סך 5,144\.56/.test(c)), res.changes.join(" | "));
  const after = must(await api.getOpenedOrder("26/70001"));
  assert.equal(after.items.length, 1);
  const line = after.items[0]!;
  assert.equal(line.orderId, ids[0]);
  assert.equal(line.qty, 11028);
  assert.equal(line.due, "2026-12-11");
  assert.equal(line.details, "ציפוי מט + לכה UV");
  assert.match(line.mergedFrom, /לכה UV · 2,757/);
  assert.equal(line.unitPrice, "0.4665");
  assert.equal(Math.round(line.qty * Number(line.unitPrice) * 100) / 100, 5144.56);
  const wo = (await raw(`select qty from work_orders where order_id = $1`, [ids[0]]))[0] as { qty: number };
  assert.equal(Number(wo.qty), 11028, "the draft job takes the units");
});

for (const [name, sqlRow, why] of [
  ["on the floor", `insert into work_orders (id, plant_id, wo_no, order_id, qty, gross_qty, status, created_by) values ($1, $2, 'F1', $3, 2757, 3033, 'released', 'x')`, /כבר ברצפה/],
] as const) {
  test(`change order: a line ${name} is not merged, on either side, and nothing changes`, async () => {
    const p = await plant();
    const ids = await order(p.plantId, "26/70002", TWO);
    await raw(sqlRow, [crypto.randomUUID(), p.plantId, ids[1]]);
    const view = must(await api.getOpenedOrder("26/70002"));
    fails(await api.updateOpenedOrder(editOf(view, ids, ids[0]!, "0.5") as never), why);
    fails(await api.updateOpenedOrder(editOf(view, ids, ids[1]!, "0.5") as never), why);
    const after = must(await api.getOpenedOrder("26/70002"));
    assert.deepEqual(after.items.map((i) => i.qty), [2757, 2757]);
  });
}

test("opening an order: the merged line keeps the customer's original lines, and the operations reach the job's details", async () => {
  const p = await plant();
  const orderNo = `PO-${crypto.randomUUID().slice(0, 6)}`;
  must(await api.createPurchaseOrder({ customer: "לקוח פתיחה", orderNo, dueDate: "2026-12-01", orderSource: "הזמנת רכש", sourceRef: "", spec: {}, registerCustomer: false, lines: [{ itemCode: "IT-9", description: "קשמיר", qty: 11028, unitPrice: mergedUnitPrice(5144.56, 11028), due: "", details: "ציפוי מט + לכה UV", mergedFrom: "ציפוי מט · 2,757\nלכה UV · 2,757" }] } as never));
  const code = ((await raw(`select order_code from orders where order_no = $1 and plant_id = $2`, [orderNo, p.plantId]))[0] as { order_code: string }).order_code;
  const line = must(await api.getOpenedOrder(code)).items[0]!;
  assert.equal(line.details, "ציפוי מט + לכה UV");
  assert.match(line.mergedFrom, /לכה UV · 2,757/);
});

test("change order: a merge whose lines were not marked keep and delete is refused", async () => {
  const p = await plant();
  const ids = await order(p.plantId, "26/70003", TWO);
  const view = must(await api.getOpenedOrder("26/70003"));
  const edit = editOf(view, ids, ids[0]!, "0.5");
  edit.lines[1]!.action = "keep";
  fails(await api.updateOpenedOrder(edit as never), /האיחוד לא נשמר/);
});

