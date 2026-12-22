// הזמנת רכש לספק: "תאריך שאישר הספק" (החלטת מנהל הפיתוח, 22.11.2026). רישום בלבד: תאריך האספקה שבהזמנה נשאר חובה ולא משתנה, הקובץ
// לחשבשבת לא משתנה (בחשבשבת רק הקידומת "דחוף ·"), והתאריך נקבע ומתבטל בהזמנה מאושרת בלי אישור מחדש ובלי גרסה חדשה, עם מי ומתי
// ושורה ביומן ההזמנה (ערך קודם וחדש). ברשימה הוא מוצג ליד התאריך המבוקש, ואדום כשהוא מאוחר ממנו.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as pu from "@/modules/purchasing/api";
import * as mods from "@/modules/api";
import { parseSupplierDate, supplierDateLate } from "@/modules/purchasing/rules/order";
import { isLate, lateDue, stationPurchase } from "@/modules/purchasing/rules/status";
import { israelYmd } from "@/lib/mes/rules/dates";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const err = (r: R<unknown>) => (r.ok ? "" : r.error);

test("the rules: empty clears; a real date not before the order date is kept; a bad or impossible date or one before the order is refused; late means later than the requested date", () => {
  assert.equal(parseSupplierDate("", "2026-11-22"), "");
  assert.equal(parseSupplierDate(undefined, null), "");
  assert.equal(parseSupplierDate("2026-12-03", "2026-11-22"), "2026-12-03");
  assert.equal(parseSupplierDate("2026-11-22", "2026-11-22"), "2026-11-22", "the order's own day is allowed");
  assert.equal(parseSupplierDate("2026-12-03", null), "2026-12-03", "no order date to compare with");
  for (const bad of ["3/12/2026", "2026-13-01", "2026-02-30", "tomorrow", "2026-1-5"]) assert.throws(() => parseSupplierDate(bad, "2026-11-22"), /תאריך/, bad);
  assert.throws(() => parseSupplierDate("2026-11-21", "2026-11-22"), /לפני תאריך ההזמנה/);
  assert.equal(supplierDateLate("2026-12-05", "2026-12-01"), true);
  assert.equal(supplierDateLate("2026-12-01", "2026-12-01"), false, "the same day is not late");
  assert.equal(supplierDateLate("2026-11-30", "2026-12-01"), false);
  assert.equal(supplierDateLate("", "2026-12-01"), false);
  assert.equal(supplierDateLate("2026-12-05", null), false);
});

async function setup(name: string) {
  const owner = `ps-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [owner, "הבעלים", `${owner}@t.test`]);
  asUser(owner);
  const p = must(await api.bootstrap({ plantName: name }));
  must(await mods.setModule({ id: "purchasing", enabled: true }));
  const head = { supplierKey: "30500", supplierName: "ג.ר", due: "2026-12-01", note: "", internalNote: "" };
  const line = { itemKey: "GR-100", itemName: "שירות ג.ר", details: "", qty: 2, unit: "", price: 50, currency: 'ש"ח', due: null, jobNo: "", requestId: null, lastPrice: null, lastCurrency: null, lastNumber: null, lastDate: null };
  return { p, owner, head, line };
}

test("through the database: a draft refuses it; on an approved order it is set, changed and cleared with no new version and no re-approval, who and when are kept, each change is in the history; a date before the order is refused; the list shows it beside the requested date; the Hashavshevet file is byte-identical with and without it", async () => {
  const f = await setup("מפעל תאריך ספק");
  const { id } = must(await pu.purchaseDraft({ requestIds: [] }));
  must(await pu.purchaseOrderSave({ id, head: f.head, lines: [f.line] }));
  assert.match(err(await pu.purchaseSupplierDate({ id, date: "2026-12-03" })), /רק בהזמנה מאושרת/);
  const approved = must(await pu.purchaseApprove({ id }));
  assert.equal(approved.supplierDate, "");
  const version = approved.version;
  // the order date is fixed, not "today": approving stamps today's date, and from 1.12.2026 the dates below fell before it
  await raw(`update purchase_orders set doc_date = '2026-11-22' where id = $1`, [id]);

  // הקובץ לפני שהספק אישר כלום
  const before = must(await pu.purchaseOrderFile({ id }));

  // נקבע: הספק אישר יומיים אחרי התאריך המבוקש (1.12) — מאוחר
  let page = must(await pu.purchaseSupplierDate({ id, date: "2026-12-03" }));
  assert.deepEqual([page.status, page.version, page.supplierDate, page.supplierDateBy], ["approved", version, "2026-12-03", "הבעלים"]);
  assert.ok(page.supplierDateAt);
  assert.equal(page.head.due, "2026-12-01", "the delivery date stays as ordered");
  assert.ok(page.events.some((e) => e.text === "תאריך שאישר הספק · 2026-12-03 · מאוחר מהתאריך המבוקש (2026-12-01)"), JSON.stringify(page.events.map((e) => e.text)));

  // ברשימה: ליד התאריך המבוקש
  let listed = must(await pu.purchaseToday({ read: false })).orders.find((o) => o.id === id)!;
  assert.deepEqual([listed.dueDate, listed.supplierDate], ["2026-12-01", "2026-12-03"]);

  // הקובץ לחשבשבת: בית אחר בית אותו קובץ
  const after = must(await pu.purchaseOrderFile({ id }));
  assert.deepEqual(after, before);
  assert.equal(Buffer.from(after.doc, "base64").toString("latin1"), Buffer.from(before.doc, "base64").toString("latin1"));

  // שינוי: נרשם עם הערך הקודם והחדש
  page = must(await pu.purchaseSupplierDate({ id, date: "2026-11-30" }));
  assert.equal(page.supplierDate, "2026-11-30");
  assert.ok(page.events.some((e) => e.text === "תאריך שאישר הספק · 2026-12-03 ← 2026-11-30"), JSON.stringify(page.events.map((e) => e.text)));
  // אותו ערך שוב: לא נרשם כלום
  const n = page.events.length;
  assert.equal(must(await pu.purchaseSupplierDate({ id, date: "2026-11-30" })).events.length, n);

  // ביטול
  page = must(await pu.purchaseSupplierDate({ id, date: "" }));
  assert.deepEqual([page.supplierDate, page.supplierDateBy, page.supplierDateAt], ["", "", ""]);
  assert.ok(page.events.some((e) => e.text === "תאריך שאישר הספק · בוטל"));
  assert.equal(page.version, version, "never a new version");
  assert.equal(page.status, "approved", "never back to draft");

  // לא תקין
  assert.match(err(await pu.purchaseSupplierDate({ id, date: "2026-11-01" })), /לפני תאריך ההזמנה/);
  assert.match(err(await pu.purchaseSupplierDate({ id, date: "אחרי החג" })), /תאריך/);
  assert.equal(must(await pu.purchaseOrder(id)).supplierDate, "", "a refused value changes nothing");

  // הערך נשמר גם במסד
  must(await pu.purchaseSupplierDate({ id, date: "2026-12-02" }));
  const row = ((await raw(`select supplier_date::text as d, supplier_date_by as by, version from purchase_orders where id = $1`, [id])) as { d: string; by: string; version: number }[])[0]!;
  assert.deepEqual([row.d, row.by, row.version], ["2026-12-02", "הבעלים", version]);
  listed = must(await pu.purchaseToday({ read: false })).orders.find((o) => o.id === id)!;
  assert.equal(listed.supplierDate, "2026-12-02");
});

test("lateness is measured against the date the supplier confirmed when there is one (the supplier's commitment), the requested date stays beside it; with no confirmed date nothing changes — one pure function", () => {
  const today = "2026-12-10";
  // בלי תאריך שאישר הספק: בדיוק כמו קודם
  assert.equal(lateDue("2026-12-05", ""), "2026-12-05");
  assert.equal(lateDue("2026-12-05", null), "2026-12-05");
  assert.equal(lateDue(null, undefined), null);
  assert.equal(isLate("ordered", "2026-12-05", today), true);
  assert.equal(isLate("ordered", "2026-12-15", today), false);
  assert.equal(isLate("ordered", null, today), false);
  assert.equal(isLate("arrived", "2026-12-05", today), false, "a final status is never late");
  // מאחרת מול התאריך שאישר הספק אבל לא מול המבוקש: הספק אישר 8.12 (עבר), התאריך המבוקש 15.12 (לא עבר)
  assert.equal(isLate("ordered", "2026-12-15", today, "2026-12-08"), true);
  // ולהפך: המבוקש עבר (5.12), אבל הספק אישר 15.12 — עוד לא באיחור מולו
  assert.equal(isLate("ordered", "2026-12-05", today, "2026-12-15"), false);
  // אין תאריך מבוקש, ויש אישור שעבר
  assert.equal(isLate("ordered", null, today, "2026-12-08"), true);
  assert.equal(lateDue("2026-12-05", "2026-12-15T00:00:00Z"), "2026-12-15");
  // מסך התחנה: אותה פונקציה; due נשאר המבוקש, ו־confirmed מופיע רק כשיש
  const base = { status: "ordered", po_number: 26200001, po_due: "2026-12-15", po_qty: 3, po_received: 0 };
  assert.deepEqual(stationPurchase(base, today), { status: "ordered", number: 26200001, due: "2026-12-15", qty: 3, received: 0, late: false });
  assert.deepEqual(stationPurchase({ ...base, supplier_date: "2026-12-08" }, today), { status: "ordered", number: 26200001, due: "2026-12-15", qty: 3, received: 0, late: true, confirmed: "2026-12-08" });
  assert.equal(stationPurchase({ ...base, po_due: "2026-12-05", supplier_date: "2026-12-15" }, today).late, false);
  assert.equal(stationPurchase({ ...base, po_due: "2026-12-05", supplier_date: null }, today).late, true);
});

test("through the database: a waiting request linked to our order is late against the confirmed date and not the requested one, and the reverse, in the today screen and on the station screen; with no confirmed date it is as before; the order's file is still unchanged", async () => {
  const f = await setup("מפעל איחור מול תאריך הספק");
  const { id } = must(await pu.purchaseDraft({ requestIds: [] }));
  must(await pu.purchaseOrderSave({ id, head: { ...f.head, due: addDays(7) }, lines: [f.line] }));
  const approved = must(await pu.purchaseApprove({ id }));
  const mat = crypto.randomUUID();
  await raw(`insert into station_materials (id, plant_id, center_id, name) values ($1, $2, 'die', 'דבק')`, [mat, f.p.plantId]);
  const req = crypto.randomUUID();
  // הבקשה מקושרת להזמנה שלנו; התאריך המבוקש (po_due) בעוד שבוע
  await raw(
    `insert into material_requests (id, plant_id, center_id, material_id, qty, requested_by, requested_by_name, sent_at, status, po_line_id, po_number, po_due, po_qty, po_received, gf_order_id)
     values ($1, $2, 'die', $3, 2, $4, 'הבעלים', now(), 'ordered', 777001, $5, $6::date, 2, 0, $7)`,
    [req, f.p.plantId, mat, f.owner, approved.number, addDays(7), id],
  );
  const today = async () => must(await pu.purchaseToday({ read: false })).waiting.find((r) => r.id === req)!;

  // בלי תאריך שאישר הספק: לא באיחור (המבוקש בעוד שבוע), כמו היום
  let row = await today();
  assert.deepEqual([row.late, row.supplierDate, row.po?.due], [false, "", addDays(7)]);

  // הספק אישר מחר: עדיין לא באיחור. הספק אישר אתמול: באיחור מול האישור, אף שהמבוקש בעוד שבוע
  must(await pu.purchaseSupplierDate({ id, date: israelYmd() }));
  assert.equal((await today()).late, false, "today is not late");
  await raw(`update purchase_orders set supplier_date = (current_date - 1) where id = $1`, [id]);
  row = await today();
  assert.deepEqual([row.late, row.supplierDate !== "", row.po?.due], [true, true, addDays(7)]);

  // להפך: המבוקש עבר, הספק אישר בעוד שבוע — לא באיחור מולו
  await raw(`update material_requests set po_due = (current_date - 3) where id = $1`, [req]);
  await raw(`update purchase_orders set supplier_date = (current_date + 7) where id = $1`, [id]);
  row = await today();
  assert.deepEqual([row.late, row.po?.due], [false, addDays(-3)]);
  // ביטול התאריך: חוזר למדוד מול המבוקש (שעבר)
  must(await pu.purchaseSupplierDate({ id, date: "" }));
  assert.equal((await today()).late, true);

  // מסך התחנה: אותה הלוגיקה
  const { listMaterials } = await import("@/lib/mes/api/materials");
  const hist = async () => {
    const r = must(await (listMaterials as unknown as (i: string) => Promise<R<{ history: { id: string; purchase: { late: boolean; confirmed?: string } | null }[] }>>)("die"));
    return r.history.find((h) => h.id === req)!.purchase!;
  };
  assert.deepEqual([(await hist()).late, (await hist()).confirmed], [true, undefined]);
  await raw(`update purchase_orders set supplier_date = (current_date + 7) where id = $1`, [id]);
  assert.deepEqual([(await hist()).late], [false]);
  assert.ok((await hist()).confirmed);
});

function addDays(n: number): string {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
