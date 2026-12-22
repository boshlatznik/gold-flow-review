// "הזמנה חדשה מאותם פרטים" (QA F3): לטופס עוברות רק שורות פעילות — לא צד B ולא שורה שבוטלה; והמסך משתמש בכלל הזה
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { copyableOrderLines } from "./copy-order.ts";

const line = (itemCode: string, cancelled = false) => ({ itemCode, description: `קופסה ${itemCode}`, cancelled });

test("copying an order leaves out the side B line and cancelled lines, and keeps the rest in order", () => {
  const items = [line("BOX10012"), line("BOX10012 - B צד"), line("BOX2", true), line(""), line("AUX-1")];
  assert.deepEqual(
    copyableOrderLines(items).map((i) => i.itemCode),
    ["BOX10012", "", "AUX-1"],
  );
  assert.deepEqual(copyableOrderLines([]), []);
});

test("the order screen's copy uses the rule (not every line of the order)", () => {
  const src = readFileSync(new URL("../../../routes/_app/order.tsx", import.meta.url), "utf8");
  const body = src.slice(src.indexOf("async function copyOrder"), src.indexOf("// Ctrl+S"));
  assert.match(body, /copyableOrderLines\(order\.items\)/);
  assert.doesNotMatch(body, /order\.items\.map/);
});
