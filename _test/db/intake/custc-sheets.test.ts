// לקוח ג (ח.פ. 519000053) נפתחת בגיליונות ולא ביחידות (בעלים 18.11.2026, החלטה D3): הכמות היא הגיליונות שבשורת השירות 700xx,
// המחיר לגיליון הוא הסך של שורת המוצר חלקי הגיליונות, סט משותף מתחלק שווה בין המק״טים, ושני שירותים על אותם גיליונות לא נסכמים.
//
// המספרים הם המקרים שאומתו בביקורת (PO262724, PO262746, PO262927, PO263046, PO263049). קובצי הלקוח לא נמצאים כאן ולא נכנסים
// לגיט: צורת השורות (מה בעמודת הכמות, איפה כתוב "פע'", מה הסך של כל מוצר) נבנתה מהעובדות שבתוכנית, ורק הגיליונות והמחיר
// לגיליון של 263046 / 263049 הם מספרים אמיתיים.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { completeOrder } from "@/lib/mes/mail/ingest";
import { finishPulled } from "@/lib/mes/order-read.server";
import { UNIT_BASIS_NOTE } from "@/lib/mes/rules/po-totals";
import { pullPurchaseOrder, type PulledLine, type PulledOrder } from "@/lib/mes/po-read";
import { normalizeByTemplate, templateFor } from "@/lib/mes/po-templates/index";
import { CUSTC_NOTE, CUSTC_TAX_ID, custcSheets, productTotal, serviceSheets } from "@/lib/mes/rules/custc-sheets";
import { parseMergedFrom } from "@/lib/mes/mail/order-update";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const order = (lines: PulledLine[], over: Partial<PulledOrder> = {}): PulledOrder => ({ ...pullPurchaseOrder(""), customer: "לקוח ג בע\"מ", taxId: CUSTC_TAX_ID, orderNo: "PO263046", lines, ...over });
const line = (over: Partial<PulledLine>): PulledLine => ({ itemCode: "", barcode: "", description: "", qty: "", unitPrice: "", due: "", details: "", ...over });
/** שורת מוצר כמו במסמך: כמות באלפים, מחיר לאלף, והסך המודפס */
const product = (itemCode: string, thousands: string, per1000: string, total: string, over: Partial<PulledLine> = {}) =>
  line({ itemCode, description: `קרטון מודפס ${itemCode}`, qty: thousands, unit: "thousand", unitPrice: per1000, priceUnit: 1000, lineTotal: total, ...over });
/** שורת שירות 700xx: הגיליונות בעמודת הכמות ("פע'"), וגודל הגיליון בתיאור */
const service = (itemCode: string, description: string, sheets: string, over: Partial<PulledLine> = {}) => line({ itemCode, description, qty: sheets, unit: "sheets", ...over });
const brief = (o: PulledOrder) => o.lines.map((l) => [l.itemCode, l.qty, l.unit, l.unitPrice]);

test("the five verified orders: the quantity is the sheets on the service line and the price is the product line's total over the sheets", () => {
  // PO263046: 2.5 אלף ב־780 לאלף = 1,950; שירות 2,500 גיליונות → 2,500 ב־0.78, והתאריך של השורה 18/11/26
  const a = custcSheets(order([product("DK-3046", "2.5", "780", "1950", { due: "2026-11-18" }), service("70021", "הדפסה 70*100", "2500")], { docTotals: { subtotal: 1950 } }));
  assert.deepEqual(brief(a), [["DK-3046", "2500", "sheets", "0.78"]]);
  assert.equal(a.lines[0]!.due, "2026-11-18");
  assert.deepEqual(a.lines[0]!.spec, { sheetW: "700", sheetL: "1000" }, "the sheet size from the service line");
  assert.equal(a.lines[0]!.details, "הדפסה 70*100", "the service is the line's operation");
  assert.deepEqual([a.totalsCheck?.ok, a.totalsCheck?.linesTotal, a.totalsCheck?.perThousand], [true, 1950, undefined], "sheets × price is the document's money, with no per-thousand guess");

  // PO263049: 2,600 גיליונות ב־0.41
  const b = custcSheets(order([product("DK-3049", "2.6", "410", "1066"), service("70021", "הדפסה 50*70", "2600")], { orderNo: "PO263049" }));
  assert.deepEqual(brief(b), [["DK-3049", "2600", "sheets", "0.41"]]);
  assert.deepEqual(b.lines[0]!.spec, { sheetW: "500", sheetL: "700" });

  // PO262724: 2,000 גיליונות
  const c = custcSheets(order([product("DK-2724", "4", "350", "1400"), service("70021", "הדפסה 50*70", "2000")], { orderNo: "PO262724" }));
  assert.deepEqual(brief(c), [["DK-2724", "2000", "sheets", "0.7"]]);

  // PO262746: סט משותף — שלושה מק״טים על שורת שירות אחת של 3,225 → 1,075 לכל אחד
  const d = custcSheets(
    order([product("DK-2746-A", "5", "430", "2150"), product("DK-2746-B", "5", "430", "2150"), product("DK-2746-C", "4", "430", "1720"), service("70021", "הדפסה 70*100", "3225")], { orderNo: "PO262746", docTotals: { subtotal: 6020 } }),
  );
  assert.deepEqual(brief(d), [["DK-2746-A", "1075", "sheets", "2"], ["DK-2746-B", "1075", "sheets", "2"], ["DK-2746-C", "1075", "sheets", "1.6"]]);
  assert.equal(d.totalsCheck?.ok, true);
  assert.match(d.lines[0]!.mergedFrom ?? "", /3,225 גיל׳ \(סט משותף ל־3 מק״טים\)/);

  // PO262927: שני שירותים על אותם גיליונות (BOPP גב + PE חזית, שניהם 2,688) — עבודה אחת של 2,688, לא 5,376
  const e = custcSheets(order([product("DK-2927", "8", "420", "3360"), service("70021", "למינציה BOPP גב 70*100", "2688"), service("70034", "למינציה PE חזית 70*100", "2688")], { orderNo: "PO262927" }));
  assert.deepEqual(brief(e), [["DK-2927", "2688", "sheets", "1.25"]]);
  assert.equal(e.lines[0]!.details, "למינציה BOPP גב 70*100 + למינציה PE חזית 70*100");
});

test("the customer's own lines stay on the line, and are not mistaken for a plain merge of lines", () => {
  const got = custcSheets(order([product("DK-3046", "2.5", "780", "1950"), service("70021", "הדפסה 70*100", "2500")]));
  assert.equal(got.lines[0]!.mergedFrom, "DK-3046 קרטון מודפס DK-3046 · 2.5 אלף × 780 לאלף = 1,950 ₪\n70021 הדפסה 70*100 · 2,500 גיל׳");
  // פירוט של איחוד רגיל נקרא חזרה ככמויות ומחירים (order-update.ts); כאן הכמות באלפים והשירות בגיליונות — לא נקרא, ולא מנוחש
  assert.equal(parseMergedFrom(got.lines[0]!.mergedFrom ?? ""), null);
});

test("however the line was read: thousands at a price per 1,000, units at a price per 1,000, units at a unit price, or the sheets written beside פע' — the same job", () => {
  const want = [["DK-3046", "2500", "sheets", "0.78"]];
  const svc = service("70021", "הדפסה 70*100", "2500");
  // יחידות (2,500) במחיר לאלף, בלי סך מודפס
  assert.deepEqual(brief(custcSheets(order([line({ itemCode: "DK-3046", description: "קרטון", qty: "2500", unitPrice: "780", priceUnit: 1000 }), svc]))), want);
  // יחידות במחיר ליחידה
  assert.deepEqual(brief(custcSheets(order([line({ itemCode: "DK-3046", description: "קרטון", qty: "2500", unitPrice: "0.78" }), svc]))), want);
  // הקורא לא אמר מה הבסיס (2,500 × 780): הסכום שבמסמך מכריע שזה מחיר לאלף
  assert.deepEqual(brief(custcSheets(order([line({ itemCode: "DK-3046", description: "קרטון", qty: "2500", unitPrice: "780" }), svc], { docTotals: { subtotal: 1950 } }))), want);
  // הגיליונות כתובים בפרטים של שורת השירות ולא בעמודת הכמות
  assert.deepEqual(brief(custcSheets(order([product("DK-3046", "2.5", "780", "1950"), line({ itemCode: "70021", description: "הדפסה 70*100", details: "פע' 2,500" })]))), want);
  assert.equal(serviceSheets(line({ description: "למינציה BOPP 70*100 פע' 2,688" })), 2688, "not the 100 of the sheet size");
  assert.equal(serviceSheets(line({ description: "הדפסה 50*70", details: "2,600 יח'" })), 2600);
  assert.equal(serviceSheets(line({ description: "הדפסה", qty: "2.5", unit: "thousand" })), 0, "thousands are not sheets");
  assert.deepEqual(productTotal(line({ qty: "2.5", unitPrice: "780", unit: "thousand" })), { total: 1950, printed: false });
  assert.equal(productTotal(line({ qty: "2.5" })), null, "no price");
  // מוצר בלי מחיר: בגיליונות, והמחיר נשאר ריק
  assert.deepEqual(brief(custcSheets(order([line({ itemCode: "DK-1", description: "קרטון", qty: "2.5", unit: "thousand" }), svc]))), [["DK-1", "2500", "sheets", ""]]);
});

test("services after their products, block by block; and the other way round", () => {
  const two = custcSheets(order([product("DK-A", "2", "500", "1000"), service("70021", "הדפסה 70*100", "1000"), product("DK-B", "6", "300", "1800"), service("70034", "למינציה 50*70", "3000")]));
  assert.deepEqual(brief(two), [["DK-A", "1000", "sheets", "1"], ["DK-B", "3000", "sheets", "0.6"]]);
  assert.deepEqual(two.lines.map((l) => l.spec), [{ sheetW: "700", sheetL: "1000" }, { sheetW: "500", sheetL: "700" }]);
  const serviceFirst = custcSheets(order([service("70021", "הדפסה 70*100", "1000"), product("DK-A", "2", "500", "1000")]));
  assert.deepEqual(brief(serviceFirst), [["DK-A", "1000", "sheets", "1"]]);
});

test("what is not clear is left exactly as read, with a note for the manager — sheets are never invented", () => {
  const unchanged = (o: PulledOrder, why: RegExp) => {
    const got = custcSheets(o);
    assert.deepEqual(got.lines, o.lines);
    const notes = (got.layoutNotes ?? []).filter((n) => n.startsWith(CUSTC_NOTE));
    assert.equal(notes.length, 1);
    assert.match(notes[0]!, why);
    // פעם שנייה: אותה הערה, לא שתיים
    assert.equal((custcSheets(got).layoutNotes ?? []).filter((n) => n.startsWith(CUSTC_NOTE)).length, 1);
  };
  const p = product("DK-A", "2", "500", "1000");
  unchanged(order([p]), /אין שורת שירות/);
  unchanged(order([service("70021", "הדפסה 70*100", "1000")]), /רק שורות שירות/);
  // שתי שורות שירות עם כמויות שונות על אותם מוצרים: לא ברור מה שייך למה
  unchanged(order([p, product("DK-B", "6", "300", "1800"), service("70021", "הדפסה 70*100", "1000"), service("70034", "למינציה 50*70", "3000")]), /כמויות שונות/);
  // 3,226 גיליונות לשלושה מק״טים: לא מתחלק שווה
  unchanged(order([p, product("DK-B", "2", "500", "1000"), product("DK-C", "2", "500", "1000"), service("70021", "הדפסה", "3226")]), /לא מתחלקים שווה/);
  // מוצר אחרון בלי שורת שירות אחריו
  unchanged(order([p, service("70021", "הדפסה 70*100", "1000"), product("DK-B", "6", "300", "1800")]), /לא ברור איזו שורת שירות/);
  // שורת שירות שיש בה מחיר: הכלל של D3 מדבר רק על הסך של שורת המוצר
  unchanged(order([p, service("70021", "הדפסה 70*100", "1000", { unitPrice: "0.2" })]), /יש מחיר/);
  // שורת שירות בלי כמות ברורה
  unchanged(order([p, line({ itemCode: "70021", description: "הדפסה 70*100" })]), /אין כמות גיליונות ברורה/);
  assert.deepEqual(custcSheets(order([])).lines, []);
});

test("applying it again changes nothing, and a note from an earlier failed try is gone once the order converts", () => {
  const once = custcSheets(order([product("DK-3046", "2.5", "780", "1950"), service("70021", "הדפסה 70*100", "2500")], { docTotals: { subtotal: 1950 }, layoutNotes: [`${CUSTC_NOTE} משהו ישן`, "הערה אחרת"] }));
  assert.deepEqual(once.layoutNotes, ["הערה אחרת"]);
  // קורא ה־AI מוסיף הערה על שורה באלפים / במחיר לאלף (scan-read UNIT_BASIS_NOTE): אחרי ההמרה לגיליונות היא יורדת, בכישלון נשארת
  const said = `${UNIT_BASIS_NOTE}, שורה 1 (DK-3046): באלפים, מחיר לאלף — הכמות והמחיר נשארו כמו במסמך`;
  const converted = custcSheets(order([product("DK-3046", "2.5", "780", "1950"), service("70021", "הדפסה 70*100", "2500")], { docTotals: { subtotal: 1950 }, layoutNotes: [said, "הערה אחרת"] }));
  assert.deepEqual(converted.layoutNotes, ["הערה אחרת"]);
  const unclear = custcSheets(order([product("DK-3046", "2.5", "780", "1950")], { layoutNotes: [said] }));
  assert.ok(unclear.layoutNotes?.includes(said), "no service line: nothing converted, the reader's note stays");
  assert.deepEqual(custcSheets(once), once);
  // הכמות כתובה בתיאור של שורת השירות ("פע' 2,688"): היא לא נשארת בפרטים, גודל הגיליון כן, והשורה לא נחשבת אחר כך שורת שירות
  const worded = custcSheets(order([product("DK-2927", "8", "420", "3360"), line({ itemCode: "70021", description: "למינציה BOPP גב 70*100 פע' 2,688" }), line({ itemCode: "70034", description: "למינציה PE חזית 70*100 2,688 פע'" })]));
  assert.deepEqual(brief(worded), [["DK-2927", "2688", "sheets", "1.25"]]);
  assert.equal(worded.lines[0]!.details, "למינציה BOPP גב 70*100 + למינציה PE חזית 70*100");
  assert.deepEqual(custcSheets(worded), worded);
  assert.equal(normalizeByTemplate(normalizeByTemplate(worded)).lines.length, 1);
});

test("only Custc: chosen by the company ID, on an order read by anyone; another customer with the same kind of lines is untouched", () => {
  const lines = [product("DK-3046", "2.5", "780", "1950"), service("70021", "הדפסה 70*100", "2500")];
  assert.equal(templateFor({ text: "", taxIds: [CUSTC_TAX_ID], fileName: "" })?.id, "custc");
  const ours = normalizeByTemplate(order(lines));
  assert.deepEqual(brief(ours), [["DK-3046", "2500", "sheets", "0.78"]]);
  assert.equal(ours.readBy?.template, "custc");
  const other = order(lines, { customer: "לקוח אחר", taxId: "519000129" });
  assert.equal(normalizeByTemplate(other), other);
});

test("through the reader's finish and through an order read from the mail body: the Custc order comes out in sheets, with the customer from the card", async () => {
  const uid = `dk-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל לקוח ג" })).plantId;
  await raw(`insert into customers (id, plant_id, name, tax_id) values ($1, $2, 'לקוח ג בע"מ', $3)`, [crypto.randomUUID(), p, CUSTC_TAX_ID]);
  const read = order([product("DK-3046", "2.5", "780", "1950"), service("70021", "הדפסה 70*100", "2500")], { customer: "Custc", docTotals: { subtotal: 1950 } });
  const done = await finishPulled(p, read, "ai");
  assert.equal(done.pulled.customer, 'לקוח ג בע"מ');
  assert.deepEqual(brief(done.pulled), [["DK-3046", "2500", "sheets", "0.78"]]);
  assert.deepEqual([done.pulled.readBy?.source, done.pulled.readBy?.template, done.pulled.readBy?.confidence], ["ai", "custc", 1]);
  // הזמנה שנקראה מגוף המייל (לקוח ג בלי PDF)
  const body = await completeOrder(p, order([product("DK-3049", "2.6", "410", "1066"), service("70021", "הדפסה 50*70", "2600")], { orderNo: "PO263049" }), { orderNos: [] }, { from: "user136@example.com", body: "" });
  assert.deepEqual(brief(body!), [["DK-3049", "2600", "sheets", "0.41"]]);
});
