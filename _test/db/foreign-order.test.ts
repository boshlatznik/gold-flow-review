// הזמנה מחו״ל: הזמנת רכש של custr במבנה של 0153545. הקובץ ב־_test/fixtures הוא דוגמה מזויפת באותה פריסה (שמות, כתובות ומותג בדויים; the owner 13.12).
// הטקסט נלקח משכבת הטקסט של ה־PDF, והשיוך לעמודות ולבלוקים לפי הקואורדינטות.
import assert from "node:assert/strict";
import { vatOf } from "@/lib/mes/rules/quote-doc";
import fs from "node:fs";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { pdfTextItems } from "@/lib/mes/pdf-layout";
import { pullCustrLayout } from "@/lib/mes/po-layout";
import type { TextItem } from "@/lib/mes/pdf-layout";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const PDF = fs.readFileSync("_test/fixtures/PO_153545.pdf");
// הנוהל של custr (rules/custr.ts): מק״ט = PCX#, פרטים = המק״ט של custr, תיאור בלי ה־PCX
const ITEM = "Brand Card US HQ8021 - 17.75 BAND";
const CUSTR_CODE = "SBBSBS-6700005973.99-A001";
const PCX = "310700-648894";

test("custr PO 0153545: buyer, numbers, ship-to, complete item description, net price — by position", async () => {
  const res = pullCustrLayout(await pdfTextItems(new Uint8Array(PDF)))!;
  assert.ok(res, "recognised as an custr purchase order");
  const o = res.order;
  assert.deepEqual(res.ambiguous, [], "nothing on this page sits between two columns");
  // המזמין: custr — לא אנחנו (TO) ולא יעד האספקה
  assert.equal(o.customer, "custr International LLC");
  assert.doesNotMatch(o.customer, /gold letter|sample textile/i);
  assert.equal(o.foreign, true);
  assert.equal(o.taxId, "", "no Israeli company number");
  // מספרים מהתיבות לפי הכותרת שמעליהן
  assert.equal(o.orderNo, "0153545");
  assert.equal(o.customerPo, "1420781");
  // תאריכים אמריקאיים: 8/24/26 ו־08/25/2026
  assert.equal(o.openedOn, "2026-08-24");
  assert.equal(o.dueDate, "2026-08-25");
  // יעד האספקה בנפרד, עם איש הקשר, כמו במסמך (בלי תרגום)
  assert.equal(o.shipToName, "SAMPLE TEXTILE MILLS");
  assert.equal(o.shipToAddress, "INDUSTRIAL ZONE-EXAMPLE");
  assert.equal(o.shipToCity, "EXAMPLE CITY, EGYPT");
  assert.equal(o.shipToContact, "JANE SAMPLE");
  // שורה אחת, לפי הנוהל: מק״ט = PCX# (בלי "PCX#"), פרטים = המק״ט של custr, תיאור — מעמודת custr ITEM (DESCRIPTION ריקה כאן)
  assert.equal(o.lines.length, 1);
  const line = o.lines[0]!;
  assert.equal(line.itemCode, PCX);
  assert.equal(line.details, CUSTR_CODE);
  assert.equal(line.description, ITEM);
  assert.doesNotMatch(line.description, /PCX#|310700/);
  assert.equal(o.reference, "", "the PCX# is the item code, not a reference");
  // כמות ומחיר נטו, בלי עיגול ובלי מע״מ: 200,000 × 0.1265 = 25,300.00 כמו במסמך
  assert.equal(line.qty, "200000");
  assert.equal(line.unitPrice, "0.1265");
  assert.equal(Math.round(Number(line.qty) * Number(line.unitPrice) * 100) / 100, 25300);
});

test("custr PO from the mail: proposal shows the fields and waits for a manager — no order opened, no VAT, nothing translated", async () => {
  process.env.MAIL_AI = "off";
  const uid = `fo-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל חו״ל" }));
  const fetched: string[] = [];
  (globalThis as any).__netivGraph = async (path: string) => {
    fetched.push(path);
    if (path.includes("/mailFolders/inbox?")) return { id: "inbox", totalItemCount: 1 };
    if (path.includes("/messages/delta") || path.startsWith("https://fake/delta")) {
      return {
        value: [{
          id: "custr1", subject: "PO 0153545", from: { emailAddress: { address: "user100@example.com", name: "custr" } },
          receivedDateTime: new Date().toISOString(), conversationId: "c1", internetMessageId: "<custr1@x>",
          bodyPreview: "Please see attached purchase order", hasAttachments: true, parentFolderId: "inbox",
        }],
        "@odata.deltaLink": "https://fake/delta?token=1",
      };
    }
    if (/\/attachments\?/.test(path)) return { value: [{ id: "a1", name: "PO_153545.pdf", contentType: "application/pdf", size: PDF.length }] };
    if (/\/attachments\/a1$/.test(path)) return { contentBytes: PDF.toString("base64"), contentType: "application/pdf", name: "PO_153545.pdf" };
    if (/\/messages\/custr1\?/.test(path)) {
      return { id: "custr1", subject: "PO 0153545", from: { emailAddress: { address: "user100@example.com", name: "custr" } }, body: { content: "Please see attached purchase order 0153545." }, hasAttachments: true, conversationId: "c1", internetMessageId: "<custr1@x>" };
    }
    throw new Error(`unexpected graph call ${path}`);
  };
  try {
    const box = must(await api.connectMailbox({ userId: uid, address: "user95@example.com" }));
    const ordersBefore = ((await raw(`select count(*)::int as n from orders where plant_id = $1`, [p.plantId]))[0] as any).n;
    must(await api.scanMailboxNow(box.mailboxId));
    const all = [...must(await api.listProposals("pending")).items, ...must(await api.listProposals("blocked")).items];
    const prop = all.find((x) => x.kind === "new_order");
    assert.ok(prop, JSON.stringify(all.map((x) => x.kind)));
    assert.equal(prop!.status, "pending", "waits for a manager");
    const order = prop!.payload.order!;
    assert.equal(order.customer, "custr International LLC");
    assert.equal(order.lines[0]!.description, ITEM);
    assert.equal(order.lines[0]!.unitPrice, "0.1265");
    assert.equal(order.shipToName, "SAMPLE TEXTILE MILLS", "not translated");
    assert.equal(prop!.payload.customerNew, true);
    assert.match(prop!.ambiguity, /לקוח חדש מחו״ל/);
    // שום הזמנה לא נפתחה ושום לקוח לא נוצר
    assert.equal(((await raw(`select count(*)::int as n from orders where plant_id = $1`, [p.plantId]))[0] as any).n, ordersBefore);
    assert.equal(((await raw(`select count(*)::int as n from customers where plant_id = $1 and name ilike 'custr%'`, [p.plantId]))[0] as any).n, 0);

    // אישור: נפתחת טיוטה לעריכה בלבד (לא הזמנה מאושרת)
    const opened = must(await api.approveProposal({ id: prop!.id }));
    assert.match(opened.result, /טיוטת הזמנה/);
    assert.equal(((await raw(`select count(*)::int as n from orders where plant_id = $1`, [p.plantId]))[0] as any).n, ordersBefore);
  } finally {
    delete (globalThis as any).__netivGraph;
  }
});

test("custr PO saved: net price kept exactly, marked foreign, nothing sent through the Israeli checks", async () => {
  const uid = `fs-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל חו״ל 2" }));
  // קריאת הקובץ במסך ההזמנה: אותו שיוך, בלי רשם החברות ובלי תרגום כתובות
  const read = must(await api.readOrderFile({ name: "PO_153545.pdf", mime: "application/pdf", data: PDF.toString("base64") }));
  assert.equal(read.pulled.customer, "custr International LLC");
  assert.equal(read.pulled.registryNote, "", "Israeli company registry not used");
  assert.equal(read.pulled.shipToName, "SAMPLE TEXTILE MILLS", "address not translated");
  assert.equal(read.pulled.lines[0]!.description, ITEM);

  const o = read.pulled;
  must(await api.createPurchaseOrder({
    customer: o.customer, orderNo: o.orderNo, dueDate: "2026-12-01", orderSource: "הזמנת רכש", sourceRef: "",
    spec: { foreign: "כן", customerPo: o.customerPo, reference: o.reference, shipToName: o.shipToName, shipToContact: o.shipToContact },
    lines: o.lines.map((l) => ({ ...l, qty: Number(l.qty) })),
    registerCustomer: false,
  }));
  const saved = (await raw(`select spec, qty_ordered, description from orders where plant_id = $1 and order_no = '0153545'`, [p.plantId]))[0] as any;
  const spec = JSON.parse(saved.spec);
  assert.equal(spec.unitPrice, "0.1265", "net price, not rounded to 0.127");
  assert.equal(spec.foreign, "כן");
  assert.equal(spec.customerPo, "1420781");
  assert.equal(spec.reference, "");
  assert.equal(spec.taxId, "");
  assert.equal(saved.qty_ordered, 200000);
  assert.equal(saved.description, ITEM);
});

test("custr procedure (PO# 154030): item code = the PCX# number, details = custr's item, description from DESCRIPTION without IM# and the brand tag at the end — also when the AI read it, and again changes nothing", async () => {
  const { normalizeCustr, custrDescription } = await import("@/lib/mes/rules/custr");
  const base = { customer: "custr International LLC", taxId: "", contact: "", phone: "", email: "", address: "", city: "", orderNo: "0154030", openedOn: "", dueDate: "", supplierNo: "", docTitle: "", endCustomer: "", notes: "", shipToName: "", shipToContact: "", shipToAddress: "", shipToCity: "", shipToPhone: "", supplierContact: "", supplierEmail: "", registryNote: "" };
  // כמו שנקרא במסך: מק״ט ותיאור = 540XX…, הפרטים = DESCRIPTION, ה־PCX# באסמכתה
  const read = normalizeCustr({ ...base, reference: "PCX# 254866-524191", lines: [{ itemCode: "540XX6700004489.99", barcode: "", description: "540XX6700004489.99", qty: "50000", unitPrice: "0.0289", due: "", details: "NikeTag IM#254866 SX7676 CONTENT HANGTAG" }] });
  assert.equal(read.lines[0]!.itemCode, "254866-524191");
  assert.equal(read.lines[0]!.description, "SX7676 CONTENT HANGTAG NikeTag");
  assert.equal(read.lines[0]!.details, "540XX6700004489.99");
  assert.equal(read.reference, "");
  assert.deepEqual(normalizeCustr(read), read, "again — no change");
  // מה שה־AI החזיר (מק״ט מקוצר, ה־PCX# בתיאור)
  const ai = normalizeCustr({ ...base, customer: "custr", reference: "", lines: [{ itemCode: "540XX670000", barcode: "", description: "NikeTag IM#254866 SX7676 CONTENT HANGTAG PCX# 254866-524191", qty: "50000", unitPrice: "0.0289", due: "", details: "540XX6700004489.99" }] });
  assert.equal(ai.lines[0]!.itemCode, "254866-524191");
  assert.equal(ai.lines[0]!.description, "SX7676 CONTENT HANGTAG NikeTag");
  assert.equal(ai.lines[0]!.details, "540XX6700004489.99");
  // לא custr — לא נוגעים
  const other = { ...base, customer: "לקוח אחר", reference: "PCX# 1-2", lines: read.lines };
  assert.equal(normalizeCustr(other), other);
  assert.equal(custrDescription("NikeTag IM#254866 SX7676 CONTENT HANGTAG", "254866-524191"), "SX7676 CONTENT HANGTAG NikeTag");
});

// PO# 154157 (1.11.2026): שני עמודים, ארבע שורות בכל עמוד, ו־Total Amount על כל השמונה. המיקומים מהקובץ האמיתי
function custrPage(page: number, rows: { y: number; qty: string; code: string; codeW: number; price: string; total: string; desc: [string, number][]; pcx: string }[]): TextItem[] {
  const T = (y: number, x: number, w: number, s: string): TextItem => ({ page, x, y, w, s });
  return [
    T(100, 49, 99, "PURCHASE ORDER#"), T(120, 80, 39, "0154157"), T(100, 212, 26, "DATE"), T(118, 206, 39, "10/29/26"),
    T(159, 37, 16, "TO:"), T(159, 283, 42, "SHIP TO:"), T(171, 37, 210, "GOLD LETTER PACKAGING & PRINTING IND"), T(171, 284, 170, "SAMPLE TEXTILE MILLS"),
    T(237, 55, 80, "CUSTOMER PO#"), T(238, 488, 81, "DATE REQUIRED"), T(254, 31, 39, "1427661"), T(255, 474, 49, "11/15/2026"),
    T(276, 41, 51, "QUANTITY"), T(276, 115, 23, "Units"), T(276, 157, 49, "custr ITEM"), T(277, 271, 68, "DESCRIPTION"), T(279, 474, 31, "PRICE"), T(279, 557, 32, "TOTAL"),
    ...rows.flatMap((r) => [
      T(r.y, 462, 33, r.price),
      T(r.y + 2, 261, r.desc[0]![1], r.desc[0]![0]),
      T(r.y + 2, 114, r.codeW, r.code),
      T(r.y + 2, 533, 61, r.total),
      T(r.y + 3, 43, 47, r.qty),
      ...r.desc.slice(1).map(([text, w], i) => T(r.y + 13 + i * 12, 261, w, text)),
      T(r.y + 48, 261, 98, r.pcx),
    ]),
    T(550, 270, 71, "Freight Amount:"), T(549, 572, 19, "0.00"),
    T(586, 270, 66, "Total Amount:"), T(585, 420, 66, "37,815.500000"), T(585, 524, 66, "37,815.500000"),
    T(616, 24, 164, "To ensure prompt payment you must:"), T(707, 29, 300, "*All invoices must be emailed only to: user101@example.com"),
  ];
}

const PO_154157: TextItem[] = [
  ...custrPage(1, [
    { y: 294, qty: "60000.000", code: "EACH 550XX6700004446.99", codeW: 131, price: "0.087200", total: "5,232.000000", pcx: "PCX# 255016-524509", desc: [["Nike Card IM#255016 Egypt EU SX7679 -", 185], ["11.00 BAND", 55], ["6700004446.99", 69]] },
    { y: 355, qty: "60000.000", code: "EACH 540XX 6700004447.99", codeW: 134, price: "0.028900", total: "1,734.000000", pcx: "PCX# 254872-524206", desc: [["NikeTag IM#254872 SX7679 - CONTENT", 183], ["HANGTAG", 49], ["6700004447.99", 69]] },
    { y: 416, qty: "220000.000", code: "EACH 550XX6700004488.99", codeW: 131, price: "0.076100", total: "16,742.000000", pcx: "PCX# 254994-524464", desc: [["Nike Card IM#254994 Egypt EU SX7676 -", 185], ["11.50 BAND", 55], ["6700004488.99", 69]] },
    { y: 477, qty: "150000.000", code: "EACH 540XX6700004489.99", codeW: 131, price: "0.028900", total: "4,335.000000", pcx: "PCX# 254866-524191", desc: [["NikeTag IM#254866 SX7676 EU -", 149], ["CONTENT HANGTAG", 100], ["6700004489.99", 69]] },
  ]),
  ...custrPage(2, [
    { y: 291, qty: "25000.000", code: "EACH SBBSBS-6700005737.99-A001", codeW: 171, price: "0.115500", total: "2,887.500000", pcx: "PCX# 328269-688108", desc: [["Nike Rider 328269/688108 IR6320 US -", 176], ["1.5” SPINE", 50], ["6700005737.99", 69]] },
    { y: 351, qty: "25000.000", code: "EACH 550XX 6700005738.99", codeW: 134, price: "0.126500", total: "3,162.500000", pcx: "PCX# 328386-688354", desc: [["Nike Card 328386/688354 IR6326 US -", 174], ["17.75 BAND", 55], ["6700005738.99", 69]] },
    { y: 412, qty: "25000.000", code: "EACH SHTSBS-6700006316.99-A001", codeW: 171, price: "0.028900", total: "722.500000", pcx: "PCX# 329183-690109", desc: [["Nike TAG 329183 / 690109 EU IR3626 -", 177], ["CONTENT HANGTAG", 100], ["6700006316.99", 69]] },
    { y: 473, qty: "25000.000", code: "EACH SBBSBS-6700005867.99-A001", codeW: 171, price: "0.120000", total: "3,000.000000", pcx: "PCX# 328265-688099", desc: [["Nike TAG 329183 / 690109 EU IR3626 -", 177], ["CONTENT HANGTAG", 100], ["6700006316.99", 69]] },
  ]),
];

test("custr PO 154157 (owner 1.11): every page is read, every line keeps its price and its whole description, and the code with a space inside stays one code", () => {
  const res = pullCustrLayout(PO_154157)!;
  assert.deepEqual(res.ambiguous, []);
  assert.equal(res.order.orderNo, "0154157");
  assert.deepEqual(
    res.order.lines.map((l) => [l.itemCode, l.details, l.description, l.qty, l.unitPrice]),
    [
      ["255016-524509", "550XX6700004446.99", "Nike Card Egypt EU SX7679 - 11.00 BAND 6700004446.99", "60000", "0.0872"],
      ["254872-524206", "540XX6700004447.99", "SX7679 - CONTENT HANGTAG 6700004447.99 NikeTag", "60000", "0.0289"],
      ["254994-524464", "550XX6700004488.99", "Nike Card Egypt EU SX7676 - 11.50 BAND 6700004488.99", "220000", "0.0761"],
      ["254866-524191", "540XX6700004489.99", "SX7676 EU - CONTENT HANGTAG 6700004489.99 NikeTag", "150000", "0.0289"],
      ["328269-688108", "SBBSBS-6700005737.99-A001", "Nike Rider IR6320 US - 1.5” SPINE 6700005737.99", "25000", "0.1155"],
      ["328386-688354", "550XX6700005738.99", "Nike Card IR6326 US - 17.75 BAND 6700005738.99", "25000", "0.1265"],
      ["329183-690109", "SHTSBS-6700006316.99-A001", "Nike TAG EU IR3626 - CONTENT HANGTAG 6700006316.99", "25000", "0.0289"],
      ["328265-688099", "SBBSBS-6700005867.99-A001", "Nike TAG 329183 / 690109 EU IR3626 - CONTENT HANGTAG 6700006316.99", "25000", "0.12"],
    ],
  );
  assert.equal(res.order.currency, "USD", "custr orders are in dollars");
  assert.deepEqual(res.warnings, [], "the lines add up to the document's Total Amount");
});

test("custr total check: lines that don't add up to Total Amount leave a note for the manager, not a silent order", () => {
  const res = pullCustrLayout(PO_154157.filter((i) => i.page === 1))!;
  assert.equal(res.order.lines.length, 4);
  assert.equal(res.warnings.length, 1);
  assert.match(res.warnings[0]!, /Total Amount/);
  assert.match(res.warnings[0]!, /28,?043/);
  assert.match(res.warnings[0]!, /37,?815\.5/);
});

test("order currency (owner 1.11): a local order is shekels whatever is stored; a foreign one is its own currency, dollars when none was stored", async () => {
  const { orderCurrency } = await import("@/lib/mes/rules/order-currency");
  const { heMoney } = await import("@/lib/mes/catalog");
  assert.equal(orderCurrency({}), "ILS");
  assert.equal(orderCurrency({ foreign: "", currency: "USD" }), "ILS");
  assert.equal(orderCurrency({ foreign: "כן" }), "USD", "an old foreign order, saved before the field");
  assert.equal(orderCurrency({ foreign: "כן", currency: "EUR" }), "EUR");
  assert.equal(orderCurrency({ foreign: "כן", currency: "XXX" }), "USD");
  assert.equal(heMoney(5232, "USD"), "$5,232.00");
  assert.equal(heMoney(0.0872, "USD", 6), "$0.0872", "a foreign unit price is not rounded to 0.09");
  assert.equal(heMoney(1.5, "EUR"), "€1.50");
  assert.match(heMoney(5232), /₪/);
});

test("foreign order: the card's currency reaches the order screen list, and the saved order's documents are in it, not in shekels", async () => {
  const uid = `fc-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל מטבע" }));
  await raw(`insert into customers (id, plant_id, name, foreign_customer, currency) values ($1, $2, 'Euro Buyer Ltd', true, 'EUR')`, [crypto.randomUUID(), p.plantId]);
  assert.equal(must(await api.listCustomers()).find((c) => c.name === "Euro Buyer Ltd")!.currency, "EUR");
  const open = async (orderNo: string, spec: Record<string, string>) => {
    must(await api.createPurchaseOrder({ customer: "Euro Buyer Ltd", orderNo, dueDate: "2026-12-01", orderSource: "הזמנת רכש", sourceRef: "", spec, lines: [{ itemCode: orderNo, description: "x", qty: 100, unitPrice: "0.0872", due: "", details: "" }], registerCustomer: false } as never));
    const row = (await raw(`select spec, order_code from orders where plant_id = $1 and order_no = $2`, [p.plantId, orderNo]))[0] as any;
    return { spec: JSON.parse(row.spec), code: row.order_code as string };
  };
  const eur = await open("CUR-EUR", { foreign: "כן", currency: "EUR" });
  assert.equal(eur.spec.currency, "EUR");
  assert.equal(must(await api.getOrderConfirmation(eur.code as never)).currency, "EUR");
  const old = await open("CUR-OLD", { foreign: "כן" });
  assert.equal(must(await api.getOrderConfirmation(old.code as never)).currency, "USD", "foreign with nothing stored");
  const il = await open("CUR-IL", {});
  assert.equal(must(await api.getOrderConfirmation(il.code as never)).currency, "ILS");
  // בעלים 8.11, 26/00041: מע״מ על אישור הזמנה מקומית, ובלי מע״מ בהזמנה מחו״ל
  assert.equal(must(await api.getOrderConfirmation(il.code as never)).vatRate, 0.18);
  assert.equal(must(await api.getOrderConfirmation(eur.code as never)).vatRate, 0);
  assert.deepEqual(vatOf(13440, 0.18), { vat: 2419.2, gross: 15859.2 });
  assert.deepEqual(vatOf(100.05, 0.18), { vat: 18.01, gross: 118.06 }, "rounded to agorot");
  assert.deepEqual(vatOf(500, 0), { vat: 0, gross: 500 });
});
