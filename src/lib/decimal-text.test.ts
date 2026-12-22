import assert from "node:assert/strict";
import { test } from "node:test";
import { decimalOr, parseDecimalText } from "./decimal-text.ts";

test("typing a decimal price: '0.' gives 0 (the field keeps the text), '0.5' gives 0.5, '.5' too", () => {
  assert.equal(parseDecimalText("0."), 0);
  assert.equal(parseDecimalText("0.5"), 0.5);
  assert.equal(parseDecimalText(".5"), 0.5);
  assert.equal(parseDecimalText("0.125"), 0.125);
  assert.equal(parseDecimalText("12"), 12);
});

test("a comma is a decimal separator; empty is 0; garbage is null / keeps the previous number", () => {
  assert.equal(parseDecimalText("12,5"), 12.5);
  assert.equal(parseDecimalText(" 3,25 "), 3.25);
  assert.equal(parseDecimalText(""), 0);
  assert.equal(parseDecimalText("abc"), null);
  assert.equal(parseDecimalText("1.2.3"), null);
  assert.equal(parseDecimalText("1e3"), null);
  assert.equal(decimalOr("abc", 7.5), 7.5);
  assert.equal(decimalOr("", 7.5), 0);
  assert.equal(decimalOr("0.", 7.5), 0);
  assert.equal(decimalOr("12,5", 1), 12.5);
});
