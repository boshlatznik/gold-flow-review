import assert from "node:assert/strict";
import { test } from "node:test";
import { missingByCustomer } from "./missing-by-customer.ts";

test("the missing list is one line per customer with the pallets still missing, biggest first (the owner 7.12)", () => {
  const rows = [
    { customer: "CUSTOMER TEXTILE", planned: 8, scanned: 0 },
    { customer: "Custr", planned: 2, scanned: 1 },
    { customer: "CUSTOMER TEXTILE", planned: 4, scanned: 0 },
    { customer: "לקוח יט", planned: 3, scanned: 3 },
    { customer: "לקוח ה", planned: 1, scanned: 3 },
  ];
  assert.deepEqual(missingByCustomer(rows), [{ customer: "CUSTOMER TEXTILE", missing: 12 }, { customer: "Custr", missing: 1 }]);
  assert.deepEqual(missingByCustomer([]), []);
});
