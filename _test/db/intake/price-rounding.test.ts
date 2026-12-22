// קליטת הזמנות P1-4 (בעלים 18.11.2026, החלטה D2): מחיר ליחידה שהמערכת מחשבת — שורה מאוחדת (הדפסה + גימור) ומחיר שנקרא
// ממסמך — נשמר נקי: בלי רעש חישוב (0.35000000000000003, 2.016002775850104, 1.066269592476489), עד 6 ספרות, בלי אפסים בסוף.
// הסך של הלקוח לא משתנה, והכלל של חשבשבת (מחיר ב־3 ספרות + הנחה) נשאר כמו שהיה. מחיר שמוקלד ביד נשאר מלא (בעלים 1.11).
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { purchaseOrderInput } from "@/lib/mes/api/orders";
import { unitFromTotal } from "@/lib/mes/catalog";
import { pullPurchaseOrder } from "@/lib/mes/po-read";
import { hashRounding, mergedFields, mergedFromText, mergedUnitPrice, mergeTotal, type MergeLine } from "@/lib/mes/rules/order-line-merge";
import { cleanUnitPrice, UNIT_PRICE_DECIMALS, unitPriceGap, unitPriceOf } from "@/lib/mes/rules/unit-price";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const decimals = (price: string) => (price.split(".")[1] ?? "").length;
const round2 = (n: number) => Math.round(Number((n * 100).toPrecision(12))) / 100;

test("the normaliser: float noise goes, at most 6 decimals, no trailing zeros, never an exponent", () => {
  assert.equal(cleanUnitPrice(0.1 + 0.25), "0.35", "0.1 + 0.25 is 0.35000000000000003 in a double");
  assert.equal(cleanUnitPrice((1209.65 + 831.19) / 1914), "1.06627", "the audit's 1.066269592476489");
  // שלושת הערכים מהביקורת, כמו שנשמרו ב־GOLD FLOW
  assert.equal(cleanUnitPrice("0.35000000000000003"), "0.35");
  assert.equal(cleanUnitPrice("2.016002775850104"), "2.016003");
  assert.equal(cleanUnitPrice("1.066269592476489"), "1.06627");
  // מחיר כמו שמודפס במסמך לא משתנה
  for (const printed of ["0.77", "1.246", "1.096", "0.0872", "0.0289", "0.1155", "0.10465", "1.55", "0.78", "0.41", "2", "61249"]) assert.equal(cleanUnitPrice(printed), printed);
  assert.equal(cleanUnitPrice("0.126500"), "0.1265");
  assert.equal(cleanUnitPrice("0,5"), "0.5", "a comma typed as a decimal point");
  assert.equal(cleanUnitPrice(100 / 3), "33.333333");
  assert.equal(cleanUnitPrice(2 / 3), "0.666667", "rounded, not cut");
  assert.equal(cleanUnitPrice(1.0000005), "1.000001", "half goes up by the decimal value, not by its binary form");
  assert.equal(cleanUnitPrice(0.0000001), "0", "no 1e-7");
  assert.equal(cleanUnitPrice(0), "0");
  for (const bad of ["", "  ", "abc", "-1", "1.2.3"]) assert.equal(cleanUnitPrice(bad), "", `"${bad}" is not a price`);
  assert.equal(cleanUnitPrice(Number.NaN), "");
  assert.equal(cleanUnitPrice(Number.POSITIVE_INFINITY), "");
  assert.equal(UNIT_PRICE_DECIMALS, 6);
});

test("never more than 6 decimals, and never an 'e', for any total over any quantity", () => {
  let seed = 20261118;
  const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (let i = 0; i < 20000; i += 1) {
    const total = Math.round(next() * 5_000_000) / 100;
    const units = 1 + Math.floor(next() * 250_000);
    const price = unitPriceOf(total, units);
    assert.match(price, /^\d+(\.\d{1,6})?$/, `${total} / ${units} gave ${price}`);
    assert.ok(decimals(price) <= 6);
    assert.ok(!/0$/.test(price) || !price.includes("."), `trailing zero in ${price}`);
  }
  assert.equal(unitPriceOf(100, 0), "");
  assert.equal(unitPriceOf(-5, 3), "");
  assert.equal(unitPriceOf(Number.NaN, 3), "");
});

// לקוח א (D2): פריט אחד בשתי שורות מחיר, הדפסה 0.77 וגימור 1.246, אותה כמות
const CUSTA: MergeLine[] = [
  { itemCode: "109547-2609#12", description: "מארז לקוח א", details: "הדפסה", qty: 2757, unitPrice: "0.77", due: "2026-12-02" },
  { itemCode: "109547-2609#12", description: "מארז לקוח א", details: "גימור", qty: 2757, unitPrice: "1.246", due: "2026-12-02" },
];

test("D2, Custa print 0.77 + finish 1.246: one line, a clean price, and the customer's total to the agora", () => {
  const fields = mergedFields(CUSTA);
  assert.equal(fields.total, 5558.11, "2,122.89 + 3,435.22, each line rounded to the agora as on the customer's order");
  assert.equal(mergeTotal(CUSTA), 5558.11);
  const price = mergedUnitPrice(fields.total, 2757);
  assert.equal(price, "2.015999");
  assert.ok(String(5558.11 / 2757).length > 12, "the raw division is the long number that used to be saved");
  assert.equal(round2(2757 * Number(price)), 5558.11, "quantity × price is the customer's total");
  assert.equal(unitPriceGap(fields.total, 2757, price), 0);
  // אותן שורות, 1,000 גיליונות: 770 + 1,246 = 2,016 חלקי 1,000 = 2.016 בדיוק
  const round = CUSTA.map((l) => ({ ...l, qty: 1000 }));
  assert.equal(mergedUnitPrice(mergeTotal(round), 1000), "2.016");
  // הפירוט של הלקוח נשאר על השורה כמו שהיה, עם המחירים והסכומים שלו
  assert.match(mergedFromText(CUSTA), /הדפסה · 2,757 × 0\.77 = 2,122\.89/);
  assert.match(mergedFromText(CUSTA), /גימור · 2,757 × 1\.246 = 3,435\.22/);
});

test("the audit's merged lines: 0.1 + 0.25 over 2,757 and (1,209.65 + 831.19) / 1,914", () => {
  const cheap: MergeLine[] = [
    { itemCode: "A", description: "פריט", details: "הדפסה", qty: 2757, unitPrice: "0.1", due: "" },
    { itemCode: "A", description: "פריט", details: "גימור", qty: 2757, unitPrice: "0.25", due: "" },
  ];
  assert.equal(mergeTotal(cheap), 964.95);
  assert.equal(String(964.95 / 2757), "0.35000000000000003", "what the plain division gives");
  assert.equal(mergedUnitPrice(mergeTotal(cheap), 2757), "0.35");
  assert.equal(mergedUnitPrice(1209.65 + 831.19, 1914), "1.06627");
  assert.equal(round2(1914 * 1.06627), 2040.84);
  assert.equal(mergedUnitPrice(0, 100), "");
  assert.equal(mergedUnitPrice(100, 0), "");
});

test("the total stays exact: up to 9,999 units quantity × price is always the customer's total; above it the gap is at most quantity × 0.0000005", () => {
  let seed = 4;
  const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (let i = 0; i < 30000; i += 1) {
    const units = 1 + Math.floor(next() * 9999);
    const total = Math.round(next() * 2_000_000) / 100;
    assert.equal(unitPriceGap(total, units, unitPriceOf(total, units)), 0, `${total} / ${units}`);
  }
  // כמות גדולה: 5,000.00 על 30,000 יחידות = 0.1666…, ובשש ספרות 0.166667 × 30,000 = 5,000.01
  assert.equal(unitPriceOf(5000, 30000), "0.166667");
  assert.equal(unitPriceGap(5000, 30000, "0.166667"), 0.01);
  for (let i = 0; i < 30000; i += 1) {
    const units = 10000 + Math.floor(next() * 990000);
    const total = Math.round(next() * 50_000_000) / 100;
    const gap = Math.abs(unitPriceGap(total, units, unitPriceOf(total, units)));
    assert.ok(gap <= units * 0.0000005 + 0.005, `${total} / ${units}: gap ${gap}`);
  }
});

// the owner 25.11: "מחיר צריך להיות מקסימום שדות שחשבשבת מאפשרת" — row 24 takes 10 characters, so 0.4665 goes in whole (no longer 0.467 less
// 0.11%, and not 0.467 with the sum 5.52 above as on 23.11), and the long price saved until 18.11 goes in to its 8th decimal.
test("Hashavshevet gets every digit row 24 takes: 660080 = 0.4665 × 11,028 = 5,144.56, the customer's total; the long price saved until 18.11 moves it by nothing", () => {
  const unit = mergedUnitPrice(5144.56, 11028);
  assert.equal(unit, "0.4665");
  assert.equal(round2(11028 * Number(unit)), 5144.56);
  const r = hashRounding(5144.56, 11028, unit);
  assert.deepEqual([r.price, r.discount, r.sum, r.gap, r.rounded], [0.4665, 0, 5144.56, 0, false]);
  const long = hashRounding(5144.56, 11028, String(5144.56 / 11028));
  assert.deepEqual([long.price, long.discount, long.sum, long.gap], [0.46649982, 0, 5144.56, 0]);
});

test("a price read from the document keeps what is printed: 4 decimals are not cut to 3, and a total over a quantity multiplies back", () => {
  // מחיר בארבע ספרות צמוד לתאריך (הזמנה באנגלית): 5,000 × 0.0872 = 436.00
  const english = pullPurchaseOrder("Purchase Order No. 31348\nNIS 436.00 NIS 0.087205/08/265,000\nBOX MODEL 7\n");
  assert.equal(english.lines.length, 1);
  assert.equal(english.lines[0]!.unitPrice, "0.0872", "was 0.087: 5,000 × 0.087 = 435.00, a shekel under the document");
  // שורה של סכום וכמות בלי מחיר ליחידה: 2,040.84 על 1,914
  const hebrew = pullPurchaseOrder("הזמנת רכש מספר 5371\n2,040.84 1,914 מארז קרטון מודפס\n");
  assert.equal(hebrew.lines.length, 1);
  assert.equal(hebrew.lines[0]!.qty, "1914");
  assert.equal(hebrew.lines[0]!.unitPrice, "1.06627", "was 1.066: 1,914 × 1.066 = 2,040.32");
  assert.equal(round2(1914 * Number(hebrew.lines[0]!.unitPrice)), 2040.84);
});

test("saving an order: a merged line is saved clean even when an open screen sends the long number; a typed price stays whole (owner 1.11)", () => {
  const price = (unitPrice: string, mergedFrom = "") => purchaseOrderInput({ spec: {}, lines: [{ itemCode: "X", qty: 2757, unitPrice, mergedFrom }] }).lines[0]!.unitPrice;
  assert.equal(price("0.35000000000000003", "הדפסה · 2,757\nגימור · 2,757"), "0.35");
  assert.equal(price("1.066269592476489", "הדפסה\nגימור"), "1.06627");
  assert.equal(price("2.016002775850104", "הדפסה\nגימור"), "2.016003");
  assert.equal(price("0,5", "הדפסה\nגימור"), "0.5");
  const third = unitFromTotal("100", "3");
  assert.equal(third, String(100 / 3), "a typed total over a quantity is still the full number");
  assert.equal(price(third), third, "not a merged line: stored whole");
  assert.equal(price("0.1265"), "0.1265");
});

async function plant() {
  const uid = `pr-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  return must(await api.bootstrap({ plantName: "מפעל מחיר ליחידה" }));
}

test("change order: the merged line's price is stored clean, whatever the screen sent", async () => {
  const p = await plant();
  const ids: string[] = [];
  for (const [i, l] of [{ price: "1209.65", desc: "הדפסה" }, { price: "831.19", desc: "גימור" }].entries()) {
    const id = crypto.randomUUID();
    ids.push(id);
    await raw(
      `insert into orders (id, plant_id, job_no, order_no, internal_no, order_code, customer, item_code, description, details, lot, qty_ordered, per_sheet, qty_for_wo, gross_qty, due_date, job_type, units_per_hour, created_by, spec, station_notes)
       values ($1, $2, $3, 'PO-P14', 501, '26/71001', 'לקוח מחיר', 'IT-1', 'מארז', '', $4, 1, 1, 1, 1, '2026-12-11', 'רגיל', 0, 'x', $5, '[]')`,
      [id, p.plantId, `51001${i}`, l.desc, JSON.stringify({ unitPrice: l.price })],
    );
  }
  const view = must(await api.getOpenedOrder("26/71001"));
  const keep = ids[0]!;
  must(
    await api.updateOpenedOrder({
      orderCode: view.orderCode,
      orderNo: view.orderNo,
      contact: "", phone: "", email: "", address: "", city: "",
      reason: "",
      added: [],
      merged: [{ keepId: keep, fromIds: [ids[1]!], text: "הדפסה · 1 × 1209.65\nגימור · 1 × 831.19" }],
      lines: view.items.map((it) => ({
        orderId: it.orderId, itemCode: it.itemCode, description: it.description,
        details: it.orderId === keep ? "הדפסה + גימור" : it.details,
        qty: it.orderId === keep ? 1914 : it.qty,
        // מסך שנשאר פתוח מלפני השינוי שולח את החלוקה הארוכה
        unitPrice: it.orderId === keep ? String((1209.65 + 831.19) / 1914) : it.unitPrice,
        action: it.orderId === keep ? "keep" : "delete",
        cancelReason: "",
      })),
    } as never),
  );
  const line = must(await api.getOpenedOrder("26/71001")).items[0]!;
  assert.equal(line.unitPrice, "1.06627");
  assert.equal(round2(line.qty * Number(line.unitPrice)), 2040.84);
  assert.match(line.mergedFrom, /גימור · 1 × 831\.19/);
});
