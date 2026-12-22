// תיבת ההזמנות, תיקוני המשרד לפי לקוח / לפי כלל (the owner 1.12): הקיבוץ והסיכום (פונקציה טהורה), התוויות האנושיות, והשאילתה אחת-לכל-המסך.
// כל הנתונים בדויים.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { intakeInbox } from "@/lib/mes/mail/intake-inbox.server";
import { he } from "@/lib/i18n/he";
import { buildInbox, parseSpec, shortWhen, specLabel, valueLabel, type InboxRaw } from "@/lib/mes/rules/intake-inbox";

/** the Hebrew texts, as t() would give them */
const book = he as Record<string, string>;
const tr = (key: string, params?: Record<string, string | number>) => (book[key] ?? key).replace(/\{(\w+)\}/g, (_, k: string) => String(params?.[k] ?? ""));

const NONE = { search: "", field: "", below: null };
const ex = (customer: string, field: string, orderNo: string, at: string, read = "a", saved = "b") => ({ customer, field, outcome: "changed" as const, orderNo, read, saved, at });
const rows = (customer: string, field: string, same: number, changed: number, filled: number, lastAt: string) => [
  ...(same ? [{ customer, field, outcome: "same", n: same, lastAt: "" }] : []),
  ...(changed ? [{ customer, field, outcome: "changed", n: changed, lastAt }] : []),
  ...(filled ? [{ customer, field, outcome: "filled", n: filled, lastAt }] : []),
];
const sample = (): InboxRaw => ({
  days: 30,
  tallies: [
    ...rows("לקוח ג", "unitPrice", 2, 2, 0, "2026-11-20 09:00:00+00"),
    ...rows("לקוח ג", "spec", 0, 1, 0, "2026-11-28 09:00:00+00"),
    ...rows("לקוח א", "unitPrice", 9, 1, 0, "2026-11-25 09:00:00+00"),
    ...rows("נקי בע״מ", "qty", 5, 0, 0, ""),
    ...rows("", "notes", 0, 0, 3, "2026-11-10 09:00:00+00"),
  ],
  orders: [
    { customer: "לקוח ג", orders: 4, clean: 1 },
    { customer: "לקוח א", orders: 5, clean: 4 },
    { customer: "נקי בע״מ", orders: 3, clean: 3 },
  ],
  examples: [
    ex("לקוח ג", "unitPrice", "A1", "2026-11-18 09:00:00+00"),
    ex("לקוח ג", "unitPrice", "A2", "2026-11-20 09:00:00+00"),
    ex("לקוח ג", "spec", "A3", "2026-11-28 09:00:00+00", "lengthMm: 360 · packUnits: 40", "lengthMm: 360 → 362 · die: לא"),
    ex("לקוח א", "unitPrice", "B1", "2026-11-25 09:00:00+00"),
  ],
  learned: [
    { customer: "לקוח ג", itemCode: "GL-00001", customerCode: "X-9", description: "", spec: { lengthMm: "362", widthMm: "278", heightMm: "30", packUnits: "40", varnish: "אין", die: "לא" }, unitPrice: "1.25", count: 2 },
  ],
});

test("by customer: worst first, summary, chips per corrected field, newest field first", () => {
  const r = buildInbox(sample(), NONE);
  assert.deepEqual(r.customers.map((c) => c.customer), ["", "לקוח ג", "לקוח א", "נקי בע״מ"]);
  const d = r.customers[1]!;
  assert.equal(r.customers[0]!.accuracy, 0, "same corrections: the lower share first");
  assert.equal(d.corrections, 3);
  assert.equal(d.accuracy, 40); // 2 of 5 saved values read right
  assert.equal(d.orders, 4);
  assert.equal(d.lastAt, "2026-11-28 09:00:00+00");
  assert.deepEqual(d.fields.map((f) => f.field), ["spec", "unitPrice"], "newest correction first");
  assert.deepEqual(d.fields[1]!.examples.map((e) => e.orderNo), ["A2", "A1"], "examples newest first");
  assert.equal(r.customers[3]!.corrections, 0);
  assert.deepEqual(r.summary, { customers: 4, corrections: 7, orders: 12, accuracy: 70 }); // 16 of 23 saved values read right
});

test("filters: search by customer and by order no, field, accuracy below", () => {
  const raw = sample();
  assert.deepEqual(buildInbox(raw, { ...NONE, search: "דוק" }).customers.map((c) => c.customer), ["לקוח ג"]);
  assert.deepEqual(buildInbox(raw, { ...NONE, search: "b1" }).customers.map((c) => c.customer), ["לקוח א"]);
  const price = buildInbox(raw, { ...NONE, field: "unitPrice" });
  assert.deepEqual(price.customers.map((c) => c.customer), ["לקוח ג", "לקוח א"]);
  assert.equal(price.customers[0]!.corrections, 2, "numbers narrowed to the field");
  assert.ok(price.fields.includes("notes") && price.fields.includes("spec"), "the field list is not narrowed by the filter");
  assert.deepEqual(buildInbox(raw, { ...NONE, below: 50 }).customers.map((c) => c.customer), ["", "לקוח ג"]);
  assert.equal(buildInbox(raw, { ...NONE, below: 95 }).customers.some((c) => c.customer === "נקי בע״מ"), false, "a customer at 100% is not below 95");
});

test("by rule: one card per corrected field, customers under it, and what was learned", () => {
  const r = buildInbox(sample(), NONE);
  assert.deepEqual(r.rules.map((x) => x.field), ["notes", "unitPrice", "spec"]);
  const price = r.rules.find((x) => x.field === "unitPrice")!;
  assert.deepEqual(price.customers.map((c) => c.customer), ["לקוח ג", "לקוח א"]);
  assert.equal(price.customers[0]!.learned.length, 1, "the learned price shows under the price rule");
  assert.equal(r.rules.find((x) => x.field === "notes")!.customers[0]!.learned.length, 0);
  assert.equal(r.rules.find((x) => x.field === "qty"), undefined, "a field with no correction is not a rule card");
});

test("labels: the spec reads as a sentence, never as raw keys", () => {
  const spec = { lengthMm: "362", widthMm: "278", heightMm: "30", packUnits: "40", material: "DP-320", varnish: "אין", die: "לא" };
  assert.equal(specLabel(spec, tr), "362×278×30 מ״מ · 40 יח׳ באריזה · חומר DP-320 · לכה: אין · מבלט: לא");
  // the audit keeps what was read (kept + old values) and what was saved (changed + filled, a change as "old → new") apart
  assert.equal(valueLabel("spec", "lengthMm: 360 · packUnits: 40", tr, "read"), "אורך 360 מ״מ · 40 יח׳ באריזה");
  assert.equal(valueLabel("spec", "lengthMm: 360 → 362 · die: לא", tr, "saved"), "אורך 362 מ״מ · מבלט: לא");
  assert.deepEqual(parseSpec("lengthMm: 1 · bogusKey: 2 · widthMm: 2 · packUn"), { lengthMm: "1", widthMm: "2" }, "unknown keys and a cut half pair are dropped");
  for (const text of [valueLabel("spec", "varnish: אין · die: לא · lengthMm: 362 · widthMm: 278", tr)!, specLabel(spec, tr)]) assert.doesNotMatch(text, /lengthMm|widthMm|packUnits|varnish|die:\s*$|tax:/);
});

test("labels: empty is null (a muted dash), text is tidied, dates are dd.MM.yy HH:mm", () => {
  for (const v of ["", "  ", "—", "(ריק)"]) assert.equal(valueLabel("notes", v, tr), null);
  assert.equal(valueLabel("notes", "  שורה   אחת \n שתיים ", tr), "שורה אחת שתיים");
  assert.equal(valueLabel("spec", "", tr), null);
  assert.equal(shortWhen("01.12.2026 08:05"), "01.12.26 08:05");
  assert.equal(shortWhen("—"), "—");
});

test("labels: every message key the screen uses exists in he, en, th and hi", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync("src/components/intake-inbox-view.tsx", "utf8") + readFileSync("src/lib/mes/rules/intake-inbox.ts", "utf8");
  const keys = [...new Set([...src.matchAll(/"(inbox\.[A-Za-z.]+)"/g)].map((m) => m[1]!))];
  assert.ok(keys.length > 30);
  for (const lang of ["he", "en", "th", "hi"]) {
    const text = readFileSync(`src/lib/i18n/${lang}.ts`, "utf8");
    for (const k of keys) assert.ok(text.includes(`"${k}":`), `${lang} lacks ${k}`);
  }
});

async function plant() {
  const uid = `ib-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const res = await api.bootstrap({ plantName: "ib" });
  if (!res.ok) throw new Error(res.error);
  return res.data.plantId as string;
}

test("one query set per screen: customer from the order, period window, examples capped and newest first, learned fill", async () => {
  const plantId = await plant();
  const audit = (code: string, no: string, field: string, outcome: string, read: string, saved: string, age: string) =>
    raw(
      `insert into order_field_audit (id, plant_id, order_code, order_no, origin, reader, template, line_no, field, outcome, read_value, saved_value, created_by_name, created_at)
       values ($1, $2, $3, $4, 'mail', 'r', '', 1, $5, $6, $7, $8, 'מ', now() - $9::interval)`,
      [crypto.randomUUID(), plantId, code, no, field, outcome, read, saved, age],
    );
  await audit("C1", "1001", "unitPrice", "same", "1", "1", "1 day");
  for (let i = 0; i < 8; i++) await audit("C1", `1002-${i}`, "unitPrice", "changed", "1", "2", `${i + 2} days`);
  await audit("C1", "1003", "spec", "filled", "", "lengthMm: 362 · widthMm: 278", "3 days");
  await audit("C2", "2001", "notes", "changed", "x", "y", "60 days");
  for (const [id, code, no, name] of [["o-c1", "C1", "1001", "לקוח ג"], ["o-c2", "C2", "2001", "אחר"]])
    await raw(
      `insert into orders (id, plant_id, order_code, order_no, job_no, customer, item_code, description, qty_ordered, qty_for_wo, gross_qty, due_date, created_by) values ($1, $2, $3, $4, $6, $5, 'GL-1', 'x', 1, 1, 1, current_date, 't')`,
      [id, plantId, code, no, name, Number(no)],
    );
  await raw(
    `insert into customer_item_memory (id, plant_id, customer, match_kind, match_key, item_code, seen, hits, contradicted, customer_code, description, last_seen, fill)
     values ($1, $2, 'לקוח ג', 'code', 'x9', 'GL-1', 2, 1, 0, 'X-9', '', now(), $3::jsonb)`,
    [crypto.randomUUID(), plantId, JSON.stringify({ spec: { lengthMm: "362" }, unitPrice: "1.25", count: 2 })],
  );

  const week = await intakeInbox(plantId, { days: 7 });
  assert.equal(week.days, 7);
  assert.ok(week.tallies.every((t) => t.customer === "לקוח ג"), "the 60-day-old correction is outside 7 days");
  const month = await intakeInbox(plantId, { days: 30 });
  assert.equal(month.days, 30);
  const view = buildInbox(month, NONE);
  const d = view.customers[0]!;
  assert.equal(d.customer, "לקוח ג");
  assert.equal(d.corrections, 9);
  assert.equal(d.orders, 1, "orders are counted once, by order code");
  assert.equal(d.clean, 0);
  const price = d.fields.find((f) => f.field === "unitPrice")!;
  assert.equal(price.corrections, 8);
  assert.equal(price.examples.length, 5, "five examples per customer and field");
  assert.deepEqual(price.examples.map((e) => e.orderNo), ["1002-0", "1002-1", "1002-2", "1002-3", "1002-4"], "newest first");
  assert.equal(d.learned.length, 1);
  assert.equal(d.learned[0]!.unitPrice, "1.25");

  const quarter = await intakeInbox(plantId, { days: 90 });
  assert.deepEqual([...new Set(quarter.tallies.map((t) => t.customer))].sort(), ["אחר", "לקוח ג"]);
  assert.equal((await intakeInbox(plantId, { days: 5 })).days, 30, "an unknown period falls back to 30");
});
