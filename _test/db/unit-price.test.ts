// מחיר ליחידה (בעלים 1.11.2026): "אין סוף למספרים אחרי הנקודה - התצוגה בלבד היא 3 ספרות מעוגל. בכל מטבע"; מחיר כללי + כמות —
// "המערכת תחלק אוטומטית למחיר יחידה אין סופי - ותציג רק 3 ספרות אחרי הנקודה".
import assert from "node:assert/strict";
import { test } from "node:test";
import { heUnitPrice, unitFromTotal, unitPriceShown } from "@/lib/mes/catalog";
import { purchaseOrderInput } from "@/lib/mes/api/orders";

test("the display rounds to 3 decimals; the value doesn't change", () => {
  assert.equal(unitPriceShown("0.26"), "0.260");
  assert.equal(unitPriceShown("0.0872"), "0.087");
  assert.equal(unitPriceShown(0.1265), "0.127");
  assert.equal(unitPriceShown("1.5"), "1.500");
  assert.equal(unitPriceShown("2"), "2.000");
  assert.equal(unitPriceShown("61249"), "61,249.000");
  assert.equal(unitPriceShown("0,5"), "0.500", "a comma typed as a decimal point");
  assert.equal(unitPriceShown(""), "");
  assert.equal(unitPriceShown("abc"), "abc", "not a number: shown as typed, so the mistake is visible");
  assert.equal(heUnitPrice(0.1265, "USD"), "$0.127", "with the order's currency");
  assert.match(heUnitPrice(0.26), /0\.260/);
});

test("a total and a quantity make an endless unit price, whichever came first", () => {
  assert.equal(unitFromTotal("100", "3"), String(100 / 3));
  assert.equal(unitPriceShown(unitFromTotal("100", "3")), "33.333");
  assert.equal(unitFromTotal("5233", "50000"), "0.10466");
  assert.equal(unitFromTotal("100,5", "2"), "50.25");
  assert.equal(unitFromTotal("100", ""), "", "no quantity yet");
  assert.equal(unitFromTotal("100", "0"), "");
  assert.equal(unitFromTotal("", "3"), "");
  assert.equal(unitFromTotal("abc", "3"), "");
  assert.equal(unitFromTotal("-5", "3"), "");
});

test("saving an order keeps the whole unit price, local and foreign", () => {
  const price = (unitPrice: string, spec: Record<string, string> = {}) => purchaseOrderInput({ spec, lines: [{ itemCode: "X", qty: 3, unitPrice }] }).lines[0]!.unitPrice;
  const third = String(100 / 3);
  assert.equal(price(third), third, "local");
  assert.equal(price(third, { foreign: "כן" }), third, "foreign");
  assert.equal(price("0.1265"), "0.1265", "not rounded to 0.127");
  assert.equal(price("2"), "2");
  assert.equal(price("0,5"), "0.5");
  assert.equal(price("abc"), "");
  assert.equal(price("-1"), "");
  assert.equal(price(""), "");
});
