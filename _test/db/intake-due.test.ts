// תאריך האספקה בקליטת הזמנה (בעלים 18.11.2026): מהמסמך — של השורה, אחרת של ההזמנה; רק בלי תאריך — פתיחה + 20 ימי עבודה.
// קודם notBeforeDue דחה כל תאריך מוקדם מ־20 ימי עבודה, ו־183 מתוך 206 שורות קיבלו "פתיחה + 28" במקום התאריך שבהזמנה.
// ההזמנות האמיתיות ב־_test/fixtures/orders (לא ב־git); קובץ שחסר — מדלגים.
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { quickPull } from "@/lib/mes/order-read.server";
import { addBusinessDays, businessDue, intakeDue, israelToday } from "@/lib/mes/rules/business-days";
import { addDaysYmd, israelYmd } from "@/lib/mes/rules/dates";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const DIR = "_test/fixtures/orders/";

test("intakeDue: the line's date, else the order's, else opening + 20 workdays; a document date is never pushed later", () => {
  const today = israelYmd();
  const soon = addDaysYmd(today, 3);
  assert.ok(soon < businessDue(), "a date inside the 20 workdays");
  assert.equal(intakeDue(soon, "2030-01-01"), soon, "the line's own date wins, even when it is near");
  assert.equal(intakeDue("", soon), soon, "no line date: the order's date");
  assert.equal(intakeDue(undefined, null), businessDue(), "no date at all: opening + 20 workdays");
  assert.equal(intakeDue("2026-02-31", ""), businessDue(), "not a real date counts as no date");
  assert.equal(intakeDue("garbage", "2026-13-01"), businessDue());
  assert.equal(intakeDue("2027-03-02T00:00:00", ""), "2027-03-02", "a timestamp keeps its day");
  const opened = new Date(2026, 10, 1);
  assert.equal(intakeDue("", "", opened), addBusinessDays(opened, 20), "opening day given");
  assert.notEqual(israelToday().getTime(), Number.NaN);
});

// מה שנקרא מהקובץ — בדיוק כמו במסך פתיחת ההזמנה (applyPulled): התאריך של כל שורה נשאר כמו במסמך
const SAMPLES: Record<string, string[]> = {
  "custi-UDO2602177.pdf": ["2026-10-02", "2026-11-02", "2027-01-02", "2027-03-02"],
  "fischer-PO26002411.pdf": ["2026-09-17"],
  "dpl-PO2627002095.pdf": ["2026-09-23"],
  "custr-PO154157.pdf": Array(8).fill("2026-11-15"),
};
for (const [file, want] of Object.entries(SAMPLES)) {
  test(`intake due from the real order ${file}: every line keeps the document's date`, { skip: !fs.existsSync(DIR + file) && "the customer file is not on this computer" }, async () => {
    const q = await quickPull(fs.readFileSync(DIR + file), "application/pdf", file);
    const dues = q.pulled.lines.map((l) => intakeDue(l.due, q.pulled.dueDate));
    assert.deepEqual(dues, want);
    assert.ok(!dues.includes(businessDue()), "none falls back to opening + 20 workdays");
  });
}

test("intake due: a line with no date of its own takes the order's date from the document (custr 0153545, 'required 08/25/2026')", { skip: !fs.existsSync("_test/fixtures/PO_153545.pdf") && "the file is not on this computer" }, async () => {
  const q = await quickPull(fs.readFileSync("_test/fixtures/PO_153545.pdf"), "application/pdf", "PO_153545.pdf");
  assert.equal(q.pulled.dueDate, "2026-08-25");
  for (const line of q.pulled.lines) assert.equal(intakeDue(line.due, q.pulled.dueDate), line.due || "2026-08-25");
});

test("opening the order keeps each line's document date, even inside 20 workdays; a line with no date takes the order's", async () => {
  const uid = `due-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל תאריכי אספקה" }));
  const today = israelYmd();
  const near = addDaysYmd(today, 5);
  const later = addDaysYmd(today, 9);
  const header = addDaysYmd(today, 7);
  const orderNo = `PO-DUE-${crypto.randomUUID().slice(0, 6)}`;
  must(
    await api.createPurchaseOrder({
      customer: "לקוח תאריכים",
      orderNo,
      dueDate: header,
      orderSource: "הזמנת רכש",
      sourceRef: "",
      spec: {},
      registerCustomer: false,
      lines: [
        { itemCode: "D-1", description: "שורה 1", qty: 100, due: near, details: "", unitPrice: "" },
        { itemCode: "D-2", description: "שורה 2", qty: 100, due: later, details: "", unitPrice: "" },
        { itemCode: "D-3", description: "שורה 3", qty: 100, due: "", details: "", unitPrice: "" },
      ],
    } as never),
  );
  const rows = (await raw(`select item_code, due_date::text as due from orders where order_no = $1 order by item_code`, [orderNo])) as { item_code: string; due: string }[];
  assert.deepEqual(
    rows.map((r) => [r.item_code, r.due]),
    [
      ["D-1", near],
      ["D-2", later],
      ["D-3", header],
    ],
  );
});
