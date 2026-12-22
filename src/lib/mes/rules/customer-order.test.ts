// מספר הזמנת לקוח בכל מסכי העובדים (הבעלים 6.12): מה מוצג, מה מחפשים, ושכל מסך משתמש ברכיב המשותף
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { customerOrderHay, customerOrderText } from "./customer-order.ts";

const src = (p: string) => readFileSync(new URL(`../../../../${p}`, import.meta.url), "utf8");

test("the row shows the customer order number as on the pallet label, empty hides", () => {
  assert.equal(customerOrderText("73/051158"), "73/051158");
  assert.equal(customerOrderText("  73/051158 "), "73/051158");
  assert.equal(customerOrderText(""), "");
  assert.equal(customerOrderText(null), "");
  assert.equal(customerOrderText(undefined), "");
});

test("search finds the order number as written and without the slash", () => {
  const hay = customerOrderHay("73/051158").toLowerCase();
  assert.ok(hay.includes("73/051158"));
  assert.ok(hay.includes("73051158"));
  assert.equal(customerOrderHay(""), "");
});

test("the header is translated in he / en / th / hi", () => {
  for (const f of ["he", "en", "th", "hi"]) assert.match(src(`src/lib/i18n/${f}.ts`), /"worker\.customerOrder": "[^"]+"/, f);
  assert.match(src("src/lib/i18n/he.ts"), /"worker\.customerOrder": "הזמנת לקוח"/);
});

test("every worker list shows the order number through the shared parts", () => {
  const screens = ["queue.$centerId", "live", "live_.$centerId", "ship-scan", "m.warehouse"];
  for (const s of screens) assert.match(src(`src/routes/_app/${s}.tsx`), /<CustomerOrder /, s);
  assert.match(src("src/routes/_app/station.$woId.tsx"), /customerOrderText\(wo\.orderNo\)/);
  assert.match(src("src/routes/_app/queue.$centerId.tsx"), /customerOrderHay\(row\.orderNo\)/);
  assert.match(src("src/routes/_app/queue.$centerId.tsx"), /<span role="columnheader">\{t\("worker\.customerOrder"\)\}/);
  assert.match(src("src/routes/_app/ship.tsx"), /t\("worker\.customerOrder"\)/);
  assert.match(src("src/lib/mes/api/mobile.ts"), /orderNo: customers\.get\(r\.orderId\)\?\.order_no/);
});
