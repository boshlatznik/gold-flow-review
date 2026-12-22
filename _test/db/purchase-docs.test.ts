// מודול הרכש, חלקים 6–7: קריאת תעודת ספק בקבלה, חשבונית ספק (קריאה, התאמה, אישור, קובץ קוד 7, קריאה חוזרת),
// סגירת יתרה באישור, ומחירון קבלני משנה + טיוטה שנפתחת לבד כשעבודה עוברת לשלב של ספק. ה־AI מזויף (useDocAi).
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser, getSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as pu from "@/modules/purchasing/api";
import * as mods from "@/modules/api";
import { buildPoFile } from "@/modules/purchasing/rules/po-file";
import { docNo, invoiceReadAnswer, isoDay, matchLines, noteReadAnswer, sameSupplier } from "@/modules/purchasing/rules/doc-read";
import { checkInvoice, invoiceFileOrder, invoiceNumberText, type InvoiceHead, type InvoiceLine } from "@/modules/purchasing/rules/invoice";
import { checkReceipt, noteAgainstPo, openPos, recentPo } from "@/modules/purchasing/rules/receipt";
import type { PurchaseLine, ReceiptLineRead } from "@/modules/purchasing/rules/status";
import { useDocAi } from "@/modules/purchasing/server/doc-read.server";
import { israelYmd } from "@/lib/mes/rules/dates";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const err = (r: R<unknown>) => (r.ok ? "" : r.error);
const slice = (r: string, from: number, to: number) => [...r].slice(from - 1, to).join("");
const SHEKEL = 'ש"ח';
const PHOTO = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
const PO = 26200007;

const hashLine = (o: Partial<PurchaseLine>): PurchaseLine => ({
  lineId: 194000,
  docId: 99300,
  number: PO,
  date: israelYmd(),
  accountKey: "21728",
  accountName: "לקוח ז",
  line: 1,
  itemKey: "MIT429",
  itemName: "דבק אוקלין",
  details: "",
  qty: 3,
  open: 3,
  closed: 0,
  received: 0,
  receivedAt: null,
  due: "2026-12-01",
  price: 7.6,
  currency: SHEKEL,
  docClosed: false,
  ...o,
});
const TWO = [hashLine({}), hashLine({ lineId: 194001, line: 2, itemKey: "GFTEST-001", itemName: "פריט ניסוי", qty: 10, open: 10, price: 0.01 })];

// ───────── כללים טהורים ─────────

test("what the AI answers is read safely: JSON inside a fence, numbers with commas, dates as printed, nothing guessed", () => {
  const n = noteReadAnswer('```json\n{"supplierName":"לקוח ז בע\\"מ","supplierTaxId":"51-123456-7","noteNumber":"005512","date":"17/11/26","lines":[{"code":"MIT429","name":"דבק","qty":"1,200"},{"code":"","name":"","qty":3},{"code":"X","qty":0}]}\n```');
  assert.equal(n.supplierTaxId, "511234567");
  assert.equal(n.noteNumber, "005512");
  assert.equal(n.date, "2026-11-17");
  assert.deepEqual(n.lines.map((l) => [l.code, l.qty]), [["MIT429", 1200]], "empty and zero lines are dropped");
  const i = invoiceReadAnswer('{"invoiceNumber":"77123","currency":"₪","subtotal":"1,234.50","vat":"222.21","total":"1456.71","allocation":"123 456 789","noteRefs":"5512, 5513"}');
  assert.deepEqual([i.currency, i.subtotal, i.vat, i.total, i.allocation, i.noteRefs], [SHEKEL, 1234.5, 222.21, 1456.71, "123456789", ["5512", "5513"]]);
  assert.equal(invoiceReadAnswer("not json").invoiceNumber, "");
  assert.equal(isoDay("31/02/2026"), "");
  assert.equal(docNo("ת.מ. 005512"), "5512");
});

test("lines match by item key first, then by words in the name; each line once; the rest is 'extra'", () => {
  const items = [
    { itemKey: "MIT429", itemName: "דבק אוקלין" },
    { itemKey: "GFTEST-001", itemName: "פריט ניסוי" },
  ];
  const { pairs, extra } = matchLines(
    [
      { code: "mit-429", name: "", qty: 3, unit: "", price: 0, total: 0 },
      { code: "", name: "פריט ניסוי לבדיקה", qty: 5, unit: "", price: 0, total: 0 },
      { code: "XYZ", name: "משהו אחר", qty: 1, unit: "", price: 0, total: 0 },
    ],
    items,
  );
  assert.deepEqual(pairs.map((p) => [p.item.itemKey, p.doc.qty]), [["MIT429", 3], ["GFTEST-001", 5]]);
  assert.deepEqual(extra.map((d) => d.code), ["XYZ"]);
  assert.equal(sameSupplier({ supplierName: 'לקוח ז בע"מ', supplierTaxId: "" }, { name: "לקוח ז" }), true);
  assert.equal(sameSupplier({ supplierName: "ג.ר. אריזות", supplierTaxId: "" }, { name: "לקוח ז" }), false);
  assert.equal(sameSupplier({ supplierName: "", supplierTaxId: "" }, { name: "לקוח ז" }), null);
});

test("the note against the order: what it says per line, a line not on the order, another supplier — warnings, never a stop", () => {
  const po = openPos(TWO)[0]!;
  const note = noteAgainstPo(po, {
    supplierName: "ג.ר. אריזות",
    supplierTaxId: "",
    noteNumber: "5512",
    date: "",
    orderRefs: [],
    lines: [
      { code: "MIT429", name: "", qty: 3, unit: "", price: 0, total: 0 },
      { code: "", name: "פריט ניסוי", qty: 5, unit: "", price: 0, total: 0 },
      { code: "XYZ", name: "משהו", qty: 1, unit: "", price: 0, total: 0 },
    ],
  });
  assert.deepEqual(note.qty, { 194000: 3, 194001: 5 });
  assert.deepEqual(note.extra, ["XYZ משהו × 1"]);
  const c = checkReceipt(po, [{ lineId: 194000, qty: 3 }, { lineId: 194001, qty: 4 }], true, note);
  assert.deepEqual(c.stop, []);
  assert.ok(c.warn.includes("GFTEST-001: בתעודה 5, הגיע 4"));
  assert.ok(c.warn.includes("בתעודה שורה שלא בהזמנה: XYZ משהו × 1"));
  assert.ok(c.warn.includes("הספק בתעודה (ג.ר. אריזות) אינו הספק של ההזמנה"));
});

const head = (o: Partial<InvoiceHead> = {}): InvoiceHead => ({
  kind: "notes",
  supplierKey: "21728",
  supplierName: "לקוח ז",
  invoiceNumber: "77123",
  invoiceDate: "2026-11-17",
  allocation: "123456789",
  currency: SHEKEL,
  subtotal: 22.84,
  vat: 4.11,
  total: 26.95,
  ...o,
});
const iline = (o: Partial<InvoiceLine> = {}): InvoiceLine => ({
  itemKey: "MIT429",
  itemName: "דבק אוקלין",
  readText: "",
  qty: 3,
  price: 7.6,
  unit: "",
  baseKind: "receipt",
  baseLineId: 300010,
  baseLineNo: 1,
  baseDocNumber: 5512,
  baseQty: 3,
  basePrice: 7.6,
  baseCurrency: SHEKEL,
  ...o,
});

test("invoice checks: an unlinked line on an invoice for notes stops it (stock twice), a standalone line only warns; price, qty, totals, VAT, allocation, a long number", () => {
  const ok = [iline(), iline({ itemKey: "GFTEST-001", qty: 4, price: 0.01, baseLineId: 300011, baseLineNo: 2, baseQty: 4, basePrice: 0.01 })];
  assert.deepEqual(checkInvoice(head(), ok, { duplicate: "", today: "2026-11-17" }), { stop: [], warn: [] });
  const unlinked = [iline({ baseKind: "", baseLineId: null })];
  assert.match(checkInvoice(head({ subtotal: 22.8, vat: 4.1, total: 26.9 }), unlinked, { duplicate: "", today: "2026-11-17" }).stop.join(), /פעמיים/);
  assert.deepEqual(checkInvoice(head({ kind: "order", subtotal: 22.8, vat: 4.1, total: 26.9 }), unlinked, { duplicate: "", today: "2026-11-17" }).stop, []);
  const w = checkInvoice(head({ subtotal: 30, vat: 9, total: 50, allocation: "" }), [iline({ price: 8, qty: 2 })], { duplicate: "", today: "2026-11-17" }).warn.join(" | ");
  assert.match(w, /2 בחשבונית, 3 בתעודה/);
  assert.match(w, /גבוה מההזמנה/);
  assert.match(w, /סכום השורות/);
  assert.match(w, /מע"מ/);
  assert.match(w, /לא שווה/);
  assert.doesNotMatch(w, /הקצאה/, "under the allocation threshold");
  assert.match(checkInvoice(head({ subtotal: 6000, vat: 1080, total: 7080, allocation: "" }), [iline({ qty: 1, price: 6000 })], { duplicate: "", today: "2026-11-17" }).warn.join(), /הקצאה/);
  assert.match(checkInvoice(head({ invoiceNumber: "1234567890" }), ok, { duplicate: "", today: "2026-11-17" }).stop.join(), /9 ספרות/);
  assert.match(checkInvoice(head(), ok, { duplicate: "החשבונית כבר הוזנה (26/I00001)", today: "2026-11-17" }).stop.join(), /כבר הוזנה/);
  assert.equal(invoiceNumberText(26400001), "26/I00001");
});

test("the invoice file: code 7, the supplier's number, the base line in 61/55, the allocation number in row 87 — the order and receipt layout stays as proven", () => {
  const ok = [iline(), iline({ itemKey: "GFTEST-001", qty: 4, price: 0.01, baseLineId: 300011, baseLineNo: 2 })];
  const f = buildPoFile(invoiceFileOrder(head(), ok, "26/I00001", {}));
  assert.equal(f.length, 533, "513 + the allocation number");
  const a = f.doc.split("\r\n")[0]!;
  assert.equal(slice(a, 16, 24), "    77123");
  assert.equal(slice(a, 25, 26), " 7");
  assert.equal(slice(a, 27, 36), "17/11/2026");
  assert.equal(slice(a, 495, 503), "   300010");
  assert.equal(slice(a, 486, 494), "        1");
  assert.equal(slice(a, 514, 533), "123456789           ");
  const prm = f.prm.split("\r\n");
  assert.equal(prm[0], "533");
  assert.equal(prm[86], "514 533");
  const order = buildPoFile({ ...invoiceFileOrder(head(), ok, "", {}), code: 34 });
  assert.equal(order.length, 514, "a purchase order has the official 3-character document type; the receipt and the invoice keep the proven 2");
  assert.equal(order.prm.split("\r\n")[86], "0  0");
});

// ───────── מסד נתונים ─────────

async function setup() {
  const owner = `pd-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [owner, "בעלים", `${owner}@t.test`]);
  asUser(owner);
  const p = must(await api.bootstrap({ plantName: "מפעל מסמכים" }));
  must(await mods.setModule({ id: "purchasing", enabled: true }));
  must(await api.createOperator({ name: "אביתר", username: `avi${crypto.randomUUID().slice(0, 4)}`, password: "12345678", role: "operator", machineIds: [`${p.plantId}-bobst`] }));
  must(await api.createOperator({ name: "מחסנאי", username: `mhs${crypto.randomUUID().slice(0, 4)}`, password: "12345678", role: "operator", machineIds: [] }));
  const idOf = async (name: string) => ((await raw(`select m.user_id from members m join "user" u on u.id = m.user_id where u.name = $1 and m.plant_id = $2`, [name, p.plantId]))[0] as any).user_id as string;
  const worker = await idOf("אביתר");
  const keeper = await idOf("מחסנאי");
  must(await mods.setMemberGrant({ userId: keeper, grantId: "purchasing.receive", on: true }));
  const mat = crypto.randomUUID();
  await raw(`insert into station_materials (id, plant_id, center_id, name) values ($1, $2, 'die', 'פריט ניסוי')`, [mat, p.plantId]);
  const req = crypto.randomUUID();
  await raw(`insert into material_requests (id, plant_id, center_id, material_id, qty, requested_by, requested_by_name, sent_at) values ($1, $2, 'die', $3, 10, $4, 'אביתר', now())`, [req, p.plantId, mat, worker]);
  pu.usePoRates(async (cs) => Object.fromEntries(cs.map((c) => [c, 3.9])));
  const apply = await import("@/modules/purchasing/server/apply.server");
  return { p, owner, worker, keeper, req, apply };
}
const reqStatus = async (id: string) => ((await raw(`select status from material_requests where id = $1`, [id]))[0] as any).status as string;

test("the storekeeper photographs the note: it is read against the order, quantities come pre-filled, and what the note says differently goes with the receipt and the office task", async () => {
  const f = await setup();
  try {
    await f.apply.applyPurchasing(f.p.plantId, TWO, { at: new Date().toISOString() });
    useDocAi(async (kind) => {
      assert.equal(kind, "note");
      return JSON.stringify({ supplierName: "לקוח ז", noteNumber: "5512", lines: [{ code: "MIT429", qty: 3 }, { name: "פריט ניסוי GFTEST-001", qty: 5 }, { code: "XYZ-9", name: "משהו אחר", qty: 1 }] });
    });
    asUser(f.keeper);
    const note = must(await pu.receiveReadNote({ photo: PHOTO, poNumber: PO, supplierKey: "21728" }));
    assert.deepEqual(note.qty, { 194000: 3, 194001: 5 });
    assert.equal(note.noteNumber, "5512");
    assert.equal(note.supplierOk, true);
    assert.deepEqual(note.extra, ["XYZ-9 משהו אחר × 1"]);
    const done = must(
      await pu.receiveSubmit({ poNumber: PO, supplierKey: "21728", noteNumber: "5512", note: "", photo: PHOTO, lines: [{ lineId: 194000, qty: 3 }, { lineId: 194001, qty: 4 }], noteRead: note }),
    );
    assert.ok(done.warn.includes("GFTEST-001: בתעודה 5, הגיע 4"));
    assert.ok(done.warn.includes("בתעודה שורה שלא בהזמנה: XYZ-9 משהו אחר × 1"));
    const r = must(await pu.receiptGet(done.id));
    assert.deepEqual(r.lines.map((l) => l.noteQty), [3, 5]);
    assert.match(r.noteWarn, /בתעודה 5, הגיע 4/);
    const task = (await raw(`select description from tasks where id = $1`, [`purchase-receipt-${done.id}`]))[0] as any;
    assert.match(task.description, /בתעודה 5, הגיע 4/);

    // סריקה (PDF) במקום צילום
    useDocAi(async () => "{}");
    assert.ok(must(await pu.receiveReadNote({ photo: "data:application/pdf;base64,JVBERi0xLjQK", poNumber: PO, supplierKey: "21728" })));
    // AI לא זמין: הודעה ברורה, ממשיכים ידנית
    useDocAi(async () => {
      throw new Error("Gateway 402: A positive credit balance is required");
    });
    assert.match(err(await pu.receiveReadNote({ photo: PHOTO, poNumber: PO, supplierKey: "21728" })), /נגמר הקרדיט/);
  } finally {
    useDocAi(null);
    pu.usePoRates(null);
  }
});

test("closing the rest: the storekeeper asks, the office approves → the station's request is 'short', the line leaves the list, a task to close it in Hashavshevet; the next read sees it closed → done", async () => {
  const f = await setup();
  try {
    await f.apply.applyPurchasing(f.p.plantId, TWO, { at: new Date().toISOString() });
    asUser(f.owner);
    must(await pu.purchaseLink({ requestId: f.req, lineId: 194001 }));
    asUser(f.keeper);
    must(await pu.receiveSubmit({ poNumber: PO, supplierKey: "21728", noteNumber: "", note: "", photo: PHOTO, lines: [{ lineId: 194000, qty: 3 }, { lineId: 194001, qty: 4 }] }));
    assert.equal(await reqStatus(f.req), "partial");
    assert.match(err(await pu.closureRequest({ baseLineId: 194000, reason: "" })), /אין יתרה פתוחה|לא נמצאה/);
    const ask = must(await pu.closureRequest({ baseLineId: 194001, reason: "הספק הפסיק לייצר" }));
    assert.equal(ask.status, "pending");
    assert.match(err(await pu.closureRequest({ baseLineId: 194001, reason: "" })), /כבר יש בקשה/);
    assert.match(err(await pu.closureDecide({ id: ask.id, approve: true })), /.+/, "the storekeeper doesn't approve");
    assert.equal(((await raw(`select count(*)::int as n from tasks where id = $1`, [`purchase-close-ask-${ask.id}`]))[0] as any).n, 1);

    asUser(f.owner);
    const today = must(await pu.purchaseToday({ read: false }));
    assert.equal(today.closures[0]!.status, "pending");
    must(await pu.closureDecide({ id: ask.id, approve: true }));
    assert.equal(await reqStatus(f.req), "short");
    const gil = (await raw(`select title, description from tasks where id = $1`, [`purchase-close-${ask.id}`]))[0] as any;
    assert.match(gil.title, /לסגור יתרה/);
    assert.match(gil.description, /להקטין את הכמות ל־4/);
    asUser(f.keeper);
    assert.equal(must(await pu.receiveToday({ read: false })).pos.length, 0, "nothing left to receive on that order");

    // איש ה־IT לשעבר סגר בחשבשבת; הקבלה נקלטה
    const after = [hashLine({ open: 0, received: 3 }), { ...TWO[1]!, open: 0, received: 4, closed: 6 }];
    await f.apply.applyPurchasing(f.p.plantId, after, { at: new Date().toISOString() });
    assert.equal(((await raw(`select status from purchase_closures where id = $1`, [ask.id]))[0] as any).status, "done");
    assert.equal(await reqStatus(f.req), "short");

    // בקשה של הבעלים — מאושרת מיד
    await f.apply.applyPurchasing(f.p.plantId, [hashLine({ lineId: 194100, number: 26200008, open: 5, qty: 5 })], { at: new Date().toISOString() });
    asUser(f.owner);
    assert.equal(must(await pu.closureRequest({ baseLineId: 194100, reason: "" })).status, "approved");
  } finally {
    pu.usePoRates(null);
  }
});

const RECEIPTS = (): ReceiptLineRead[] => [
  { lineId: 300010, docId: 99600, number: 5512, date: israelYmd(), accountKey: "21728", baseId: 194000, itemKey: "MIT429", qty: 3, line: 1 },
  { lineId: 300011, docId: 99600, number: 5512, date: israelYmd(), accountKey: "21728", baseId: 194001, itemKey: "GFTEST-001", qty: 4, line: 2 },
];
const INVOICE_AI = JSON.stringify({
  supplierName: 'לקוח ז בע"מ',
  invoiceNumber: "77123",
  date: "17/11/2026",
  allocation: "123456789",
  currency: "ILS",
  subtotal: 22.84,
  vat: 4.11,
  total: 26.95,
  noteRefs: ["5512"],
  lines: [
    { code: "MIT429", name: "דבק אוקלין", qty: 3, price: 7.6, total: 22.8 },
    { code: "", name: "פריט ניסוי GFTEST-001", qty: 4, price: 0.01, total: 0.04 },
  ],
});

test("a supplier invoice on notes: read, matched to the note's lines in Hashavshevet, approved, code 7 file, found on the next read; a second upload is a duplicate", async () => {
  const f = await setup();
  try {
    const after = [hashLine({ open: 0, received: 3 }), { ...TWO[1]!, open: 6, received: 4 }];
    await f.apply.applyPurchasing(f.p.plantId, after, { at: new Date().toISOString(), receipts: RECEIPTS() });
    useDocAi(async (kind) => {
      assert.equal(kind, "invoice");
      return INVOICE_AI;
    });
    asUser(f.keeper);
    assert.ok(err(await pu.invoiceUpload({ data: PHOTO, name: "inv.png" })), "the storekeeper doesn't handle invoices");
    asUser(f.owner);
    const up = must(await pu.invoiceUpload({ data: PHOTO, name: "inv.png" }));
    assert.equal(up.readError, "");
    let v = must(await pu.invoiceGet(up.id));
    assert.deepEqual([v.kind, v.supplierKey, v.invoiceNumber, v.invoiceDate, v.allocation, v.currency], ["notes", "21728", "77123", "2026-11-17", "123456789", SHEKEL]);
    assert.deepEqual(v.lines.map((l) => [l.itemKey, l.baseKind, l.baseLineId, l.baseLineNo, l.baseQty]), [["MIT429", "receipt", 300010, 1, 3], ["GFTEST-001", "receipt", 300011, 2, 4]]);
    assert.deepEqual(v.check, { stop: [], warn: [] });
    assert.equal(v.candidates.filter((c) => c.kind === "receipt").length, 2);
    assert.match(err(await pu.invoiceFile({ id: up.id })), /רק לחשבונית מאושרת/);

    // שמירה עם שינוי: הקישור נבנה מחדש בשרת
    v = must(await pu.invoiceSave({ id: up.id, head: { ...v, note: "בדיקה" }, lines: v.lines.map((l) => ({ ...l, base: `${l.baseKind}:${l.baseLineId}`, price: l.itemKey === "MIT429" ? 8 : l.price })) }));
    assert.match(v.check.warn.join(), /גבוה מההזמנה/);
    v = must(await pu.invoiceSave({ id: up.id, head: { ...v, note: "" }, lines: v.lines.map((l) => ({ ...l, base: `${l.baseKind}:${l.baseLineId}`, price: l.itemKey === "MIT429" ? 7.6 : l.price })) }));
    v = must(await pu.invoiceApprove({ id: up.id }));
    assert.equal(v.status, "approved");
    const file = must(await pu.invoiceFile({ id: up.id }));
    const recs = Buffer.from(file.doc, "base64").toString("latin1").split("\r\n");
    assert.equal(recs[0]!.slice(15, 24), "    77123");
    assert.equal(recs[0]!.slice(24, 26), " 7");
    assert.equal(recs[1]!.slice(494, 503), "   300011");
    assert.equal(Buffer.from(file.prm, "base64").toString("latin1").split("\r\n")[0], "533");

    // שוב אותה חשבונית: כפולה
    const twin = must(await pu.invoiceUpload({ data: PHOTO, name: "inv2.png" }));
    const tv = must(await pu.invoiceGet(twin.id));
    assert.match(tv.check.stop.join(), /כבר הוזנה/);
    assert.equal(tv.candidates.filter((c) => c.kind === "receipt").length, 0, "the note's lines are already taken by the first invoice");
    must(await pu.invoiceCancel({ id: twin.id }));

    // נקלטה בחשבשבת
    const inv = (price2: number) => [
      { lineId: 400001, docId: 99700, number: 77123, date: israelYmd(), accountKey: "21728", baseId: 300010, itemKey: "MIT429", qty: 3, line: 1, price: 7.6 },
      { lineId: 400002, docId: 99700, number: 77123, date: israelYmd(), accountKey: "21728", baseId: 300011, itemKey: "GFTEST-001", qty: 4, line: 2, price: price2 },
    ];
    await f.apply.applyPurchasing(f.p.plantId, after, { at: new Date().toISOString(), receipts: RECEIPTS(), invoices: inv(0.01) });
    assert.equal(must(await pu.invoiceGet(up.id)).hashState, "verified");
    assert.match(err(await pu.invoiceFile({ id: up.id })), /כבר נמצאה בחשבשבת/);
    assert.match(err(await pu.invoiceCancel({ id: up.id })), /כבר בחשבשבת/);
    await f.apply.applyPurchasing(f.p.plantId, after, { at: new Date().toISOString(), receipts: RECEIPTS(), invoices: inv(0.02) });
    const m = must(await pu.invoiceGet(up.id));
    assert.equal(m.hashState, "mismatch");
    assert.equal(m.hashDiff, "GFTEST-001: מחיר 0.02 בחשבשבת, 0.01 אצלנו");
    assert.equal(must(await pu.purchaseToday({ read: false })).invoices.find((i) => i.id === up.id)!.hashState, "mismatch");
  } finally {
    useDocAi(null);
    pu.usePoRates(null);
  }
});

test("a standalone invoice (no notes) links to the open order lines; an unknown supplier is left for the office; the AI out of credit still opens the invoice to fill by hand", async () => {
  const f = await setup();
  try {
    await f.apply.applyPurchasing(f.p.plantId, TWO, { at: new Date().toISOString() });
    useDocAi(async () => JSON.stringify({ supplierName: "לקוח ז", invoiceNumber: "88001", date: "2026-11-17", currency: "ILS", lines: [{ code: "GFTEST-001", name: "", qty: 6, price: 0.02, total: 0.12 }] }));
    asUser(f.owner);
    const a = must(await pu.invoiceGet(must(await pu.invoiceUpload({ data: PHOTO, name: "a.png" })).id));
    assert.equal(a.kind, "order");
    assert.deepEqual(a.lines.map((l) => [l.baseKind, l.baseLineId, l.baseLineNo, l.baseQty]), [["order", 194001, 2, 10]]);
    assert.match(a.check.warn.join(), /גבוה מההזמנה/);
    assert.deepEqual(a.check.stop, []);

    useDocAi(async () => JSON.stringify({ supplierName: "ספק שלא קיים", invoiceNumber: "1", lines: [{ code: "Q", qty: 1, price: 1 }] }));
    const b = must(await pu.invoiceGet(must(await pu.invoiceUpload({ data: PHOTO, name: "b.png" })).id));
    assert.equal(b.supplierKey, "");
    assert.match(b.readHow, /לא זוהה/);
    assert.match(b.check.stop.join(), /חסר הספק/);
    // המשרד בוחר ספק → התאמה מחדש
    must(await pu.invoiceSave({ id: b.id, head: { ...b, supplierKey: "21728", note: "" }, lines: b.lines.map((l) => ({ ...l, base: "" })) }));
    assert.equal(must(await pu.invoiceRematch({ id: b.id, reread: false })).supplierKey, "21728");

    useDocAi(async () => {
      throw new Error("402 credit balance");
    });
    const c = must(await pu.invoiceUpload({ data: PHOTO, name: "c.png" }));
    assert.match(c.readError, /נגמר הקרדיט/);
    const cv = must(await pu.invoiceGet(c.id));
    assert.equal(cv.lines.length, 0);
    assert.equal(cv.status, "draft");
    assert.equal(((await raw(`select count(*)::int as n from tasks where plant_id = $1 and title like 'נגמר הקרדיט%'`, [f.p.plantId]))[0] as any).n, 1, "one owner task");
  } finally {
    useDocAi(null);
    pu.usePoRates(null);
  }
});

// ───────── חלק 7: קבלני משנה ─────────

let jobSeq = 880000;
async function job(plantId: string, centers: string[], qty = 1920) {
  const jobNo = String(++jobSeq);
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח", itemCode: `IT-${jobNo}`, description: "מוצר", qty, gross: qty, dueDate: "2026-12-01" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty, gross: qty }));
  must(await api.saveRoute({ woId, centers }));
  return { woId, jobNo };
}
async function startAt(plantId: string, woId: string, center: string) {
  const machine = (await raw(`select id from machines where plant_id = $1 and center_id = $2 and partner_id = '' limit 1`, [plantId, center]))[0] as any;
  must(await api.startSetup({ woId, machineId: machine.id }));
  must(await api.startRun(woId));
}
const autoLines = async (plantId: string) =>
  (await raw(
    `select o.supplier_key, o.status, l.line_no, l.item_key, l.qty, l.price, l.unit, l.job_no from purchase_orders o join purchase_lines l on l.order_id = o.id
     where o.plant_id = $1 and o.auto = 'subcontract' order by l.line_no`,
    [plantId],
  )) as any[];

test("a job moving to an outside supplier's stage opens a PO draft line priced from the list — once per job and stage; release into it too; mixed stage, no price, module off", async () => {
  const f = await setup();
  try {
    const pid = f.p.plantId;
    const partner = crypto.randomUUID();
    await raw(`insert into partners (id, plant_id, name, role) values ($1, $2, 'ג.ר', 'supplier')`, [partner, pid]);
    const packMachines = (await raw(`select count(*)::int as n from machines where plant_id = $1 and center_id = 'pack'`, [pid]))[0] as any;
    if (!packMachines.n) await raw(`insert into machines (id, plant_id, center_id, name) values ($1, $2, 'pack', 'אריזה')`, [`${pid}-packx`, pid]);
    await raw(`update machines set partner_id = $1 where plant_id = $2 and center_id = 'pack'`, [partner, pid]);

    asUser(f.owner);
    assert.match(err(await pu.subPriceSave({ partnerId: partner, centerId: "pack", supplierKey: "", itemKey: "SRV-PACK", basis: "unit" as const, price: 0.05, currency: SHEKEL })), /מפתח הספק/);
    const setupView = must(await pu.subPriceSave({ partnerId: partner, centerId: "pack", supplierKey: "30001", supplierName: "ג.ר אריזות", itemKey: "SRV-PACK", itemName: "אריזה אצל ג.ר", basis: "unit" as const, price: 0.05, currency: SHEKEL }));
    assert.equal(setupView.rows.length, 1);
    assert.deepEqual(setupView.centers.map((c) => c.id), ["pack"]);

    // סיום בתחנה → עברה לשלב של הספק
    const a = await job(pid, ["glue", "pack", "ship"]);
    must(await api.releaseWork([a.woId]));
    assert.equal((await autoLines(pid)).length, 0, "released into glue: nothing yet");
    await startAt(pid, a.woId, "glue");
    must(await api.finishStep({ woId: a.woId }));
    let lines = await autoLines(pid);
    assert.equal(lines.length, 1);
    assert.deepEqual([lines[0].supplier_key, lines[0].status, lines[0].item_key, Number(lines[0].qty), Number(lines[0].price), lines[0].unit, lines[0].job_no], ["30001", "draft", "SRV-PACK", 1920, 0.05, "יח", a.jobNo]);
    const sub = await import("@/modules/purchasing/server/subcontract.server");
    assert.equal(await sub.subcontractDraft(await getSql(), pid, a.woId), "exists", "once per job and stage");
    const task = (await raw(`select title from tasks where plant_id = $1 and id like 'purchase-sub-%' and id not like 'purchase-sub-missing-%'`, [pid]))[0] as any;
    assert.match(task.title, /טיוטת הזמנה לקבלן משנה: ג.ר אריזות/);

    // שחרור ישר לשלב של הספק — לאותה טיוטה, שורה 2
    const b = await job(pid, ["pack", "ship"], 2500);
    must(await api.releaseWork([b.woId]));
    lines = await autoLines(pid);
    assert.deepEqual(lines.map((l) => [l.line_no, l.job_no, Number(l.qty)]), [[1, a.jobNo, 1920], [2, b.jobNo, 2500]]);

    // אושרה → העבודה הבאה פותחת טיוטה חדשה
    const draftId = ((await raw(`select id from purchase_orders where plant_id = $1 and auto = 'subcontract'`, [pid]))[0] as any).id;
    await raw(`update purchase_orders set status = 'approved', number = 26200099 where id = $1`, [draftId]);
    const c = await job(pid, ["pack", "ship"], 1000);
    must(await api.releaseWork([c.woId]));
    assert.equal(((await raw(`select count(*)::int as n from purchase_orders where plant_id = $1 and auto = 'subcontract' and status = 'draft'`, [pid]))[0] as any).n, 1);

    // שלב מעורב: מכונה שלנו באותו שלב — לא יודעים מי יעשה
    await raw(`insert into machines (id, plant_id, center_id, name) values ($1, $2, 'pack', 'אריזה שלנו')`, [`${pid}-pack-own`, pid]);
    const d = await job(pid, ["pack", "ship"], 500);
    must(await api.releaseWork([d.woId]));
    assert.equal(await sub.subcontractDraft(await getSql(), pid, d.woId), "mixed");
    await raw(`delete from machines where id = $1`, [`${pid}-pack-own`]);

    // בלי מחירון: משימה, בלי טיוטה
    await raw(`delete from purchase_subcontract_prices where plant_id = $1`, [pid]);
    const e = await job(pid, ["pack", "ship"], 500);
    must(await api.releaseWork([e.woId]));
    assert.equal(((await raw(`select count(*)::int as n from purchase_subcontract_jobs where plant_id = $1 and wo_id = $2`, [pid, e.woId]))[0] as any).n, 0);
    assert.equal(((await raw(`select count(*)::int as n from tasks where plant_id = $1 and id like 'purchase-sub-missing-%'`, [pid]))[0] as any).n, 1);

    // המודול כבוי: כלום
    must(await mods.setModule({ id: "purchasing", enabled: false }));
    const g = await job(pid, ["pack", "ship"], 500);
    must(await api.releaseWork([g.woId]));
    assert.equal(((await raw(`select count(*)::int as n from purchase_subcontract_jobs where plant_id = $1 and wo_id = $2`, [pid, g.woId]))[0] as any).n, 0);
    assert.equal(sub.subQty("thousand", { qty: 1920, qtyInSheets: false, perSheet: 1 }), 1.92);
    assert.equal(sub.subQty("sheet", { qty: 1920, qtyInSheets: false, perSheet: 8 }), 240);
    assert.equal(sub.subQty("unit", { qty: 240, qtyInSheets: true, perSheet: 8 }), 1920);
  } finally {
    pu.usePoRates(null);
  }
});

// ───────── חלק 7: מחיר לפי מוצר — רכש אחרון בחשבשבת ולמידה באישור (בעלים 17.11) ─────────

test("the storekeeper's list shows recent orders: opened or due in the last six months (owner 17.11); a year-old open line waits behind the toggle", () => {
  assert.equal(recentPo({ date: "2026-06-01", due: null }, "2026-11-17"), true, "five and a half months ago");
  assert.equal(recentPo({ date: "2026-05-01", due: "2026-05-10" }, "2026-11-17"), false, "over six months");
  assert.equal(recentPo({ date: "2025-11-01", due: "2025-11-20" }, "2026-11-17"), false);
  assert.equal(recentPo({ date: "2025-11-01", due: "2026-10-01" }, "2026-11-17"), true, "due recently");
  assert.equal(recentPo({ date: "2026-09-20", due: null }, "2026-11-17"), true);
  assert.equal(recentPo({ date: null, due: null }, "2026-11-17"), false);
  assert.equal(sameSupplier({ supplierName: 'ג.ר אריזות והדבקות בע"מ', supplierTaxId: "" }, { name: "ג.ר אריזות - מנסור אמג'ד" }), true, "two accounts of the same supplier");
  assert.equal(sameSupplier({ supplierName: 'ג.ר אריזות והדבקות בע"מ', supplierTaxId: "" }, { name: 'לקוח לה הצפון בע"מ' }), false, '"אריזות" alone is not the same supplier');
});

async function jobOf(plantId: string, centers: string[], itemCode: string, qty = 1000) {
  const jobNo = String(++jobSeq);
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח", itemCode, description: `מגש ${itemCode}`, qty, gross: qty, dueDate: "2026-12-01" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty, gross: qty }));
  must(await api.saveRoute({ woId, centers }));
  return { woId, jobNo };
}

test("a subcontract line takes the product's last purchase from that supplier in Hashavshevet (not another 'אריזות'); approval saves the price for the product; a line with no price gets it from Hashavshevet on request", async () => {
  const f = await setup();
  try {
    const pid = f.p.plantId;
    const partner = crypto.randomUUID();
    await raw(`insert into partners (id, plant_id, name, role) values ($1, $2, 'ג.ר אריזות והדבקות בע"מ', 'supplier')`, [partner, pid]);
    const packMachines = (await raw(`select count(*)::int as n from machines where plant_id = $1 and center_id = 'pack'`, [pid]))[0] as any;
    if (!packMachines.n) await raw(`insert into machines (id, plant_id, center_id, name) values ($1, $2, 'pack', 'אריזה')`, [`${pid}-packx`, pid]);
    await raw(`update machines set partner_id = $1 where plant_id = $2 and center_id = 'pack'`, [partner, pid]);
    const sub = await import("@/modules/purchasing/server/subcontract.server");
    const lines = async () =>
      (await raw(
        `select o.id as order_id, o.supplier_key, o.internal_note, l.item_key, l.qty, l.price, l.job_no from purchase_orders o join purchase_lines l on l.order_id = o.id
         where o.plant_id = $1 and o.auto = 'subcontract' and o.status = 'draft' order by l.line_no`,
        [pid],
      )) as any[];

    // ג.ר קנינו ממנו את 52247 ב־1.20; לקוח לה — מאוחר יותר וביוקר: לא שלו
    const gr = (o: Partial<PurchaseLine>) => hashLine({ accountKey: "30002", accountName: "ג.ר אריזות - מנסור אמג'ד", itemKey: "52247", itemName: "מגש אירוח מוקם לבן", open: 0, received: 1000, qty: 1000, ...o });
    await f.apply.applyPurchasing(
      pid,
      [gr({ lineId: 500001, number: 14409, date: "2026-10-12", price: 1.2 }), gr({ lineId: 500002, number: 14500, date: "2026-11-01", price: 9, accountKey: "40001", accountName: 'לקוח לה הצפון בע"מ' })],
      { at: new Date().toISOString() },
    );
    const a = await jobOf(pid, ["pack", "ship"], "52247", 1000);
    must(await api.releaseWork([a.woId]));
    let ls = await lines();
    assert.deepEqual(ls.map((l) => [l.supplier_key, l.item_key, Number(l.qty), Number(l.price), l.job_no]), [["30002", "52247", 1000, 1.2, a.jobNo]]);
    assert.match(ls[0].internal_note, /רכש אחרון בחשבשבת: הזמנה 14409/);

    // המשרד מעדכן את המחיר ומאשר → המחיר נשמר למוצר
    asUser(f.owner);
    const orderId = ls[0].order_id as string;
    let o = must(await pu.purchaseOrder(orderId));
    assert.equal(o.auto, "subcontract");
    o = must(await pu.purchaseOrderSave({ id: orderId, head: o.head, lines: o.lines.map((l) => ({ ...l, price: 1.5 })) }));
    must(await pu.purchaseApprove({ id: orderId }));
    const learned = must(await pu.subPrices()).items;
    assert.deepEqual(learned.map((x) => [x.itemKey, x.price, x.supplierKey, x.centerId]), [["52247", 1.5, "30002", "pack"]]);

    // העבודה הבאה של אותו מוצר — המחיר שאושר
    const b = await jobOf(pid, ["pack", "ship"], "52247", 2000);
    must(await api.releaseWork([b.woId]));
    ls = await lines();
    assert.deepEqual(ls.map((l) => [l.item_key, Number(l.qty), Number(l.price)]), [["52247", 2000, 1.5]]);
    assert.match(ls[0].internal_note, /מחיר מאישור קודם \(הזמנה 26\/R/);

    // מוצר שהאינדקס של זיהוי הפריטים מכיר (רכש אחרון מג.ר)
    await raw(`insert into material_items (plant_id, item_key, item_name, last_order) values ($1, '52319', 'מגש LOCK גליס', $2::jsonb)`, [
      pid,
      JSON.stringify({ itemKey: "52319", itemName: "מגש LOCK גליס", alterNum: "", orders: 3, details: "", docId: 1, number: 14431, date: "2026-11-10", due: null, accountKey: "30001", accountName: 'ג.ר. אריזות והדבקות בע"מ', qty: 500, price: 0.95, currency: 'ש"ח' }),
    ]);
    const c = await jobOf(pid, ["pack", "ship"], "52319", 500);
    must(await api.releaseWork([c.woId]));
    const idx = (await lines()).find((l) => l.item_key === "52319");
    assert.equal(Number(idx.price), 0.95);
    assert.equal(idx.supplier_key, "30001");

    // מוצר שלא נקנה אף פעם: הספק ידוע, מחיר 0 לבדיקה; "מחיר מרכש אחרון" שואל את חשבשבת — רק מאותו ספק
    const d = await jobOf(pid, ["pack", "ship"], "52999", 300);
    must(await api.releaseWork([d.woId]));
    const zero = (await lines()).find((l) => l.item_key === "52999");
    assert.equal(Number(zero.price), 0);
    assert.match(zero.internal_note, /אין מחיר קודם — לבדוק/);
    pu.useSubAsk(async (_p, _u, key) => [
      { itemKey: key, itemName: "מגש חדש", alterNum: "", orders: 1, details: "", docId: 9, number: 14600, date: "2026-11-15", due: null, accountKey: "40001", accountName: 'לקוח לה הצפון בע"מ', qty: 1, price: 7, currency: 'ש"ח' },
    ]);
    assert.equal(must(await pu.subRefreshPrices({ id: zero.order_id })).updated, 0, "another supplier's purchase is not a suggestion");
    pu.useSubAsk(async (_p, _u, key) => [
      { itemKey: key, itemName: "מגש חדש", alterNum: "", orders: 1, details: "", docId: 9, number: 14601, date: "2026-11-15", due: null, accountKey: "30002", accountName: "ג.ר אריזות - מנסור אמג'ד", qty: 1, price: 2.2, currency: 'ש"ח' },
    ]);
    const r = must(await pu.subRefreshPrices({ id: zero.order_id }));
    assert.equal(r.updated, 1);
    assert.equal(Number(r.lines.find((l) => l.itemKey === "52999")!.price), 2.2);
    assert.equal(r.lines.find((l) => l.itemKey === "52999")!.lastNumber, 14601);

    // מחיקת מחיר שנלמד
    must(await pu.subForgetItem({ partnerId: partner, centerId: "pack", itemKey: "52247" }));
    assert.equal(must(await pu.subPrices()).items.length, 0);
    void sub;
  } finally {
    pu.useSubAsk(null);
    pu.usePoRates(null);
  }
});
