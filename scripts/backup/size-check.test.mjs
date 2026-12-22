// The nightly dump did not shrink (audit 10.12 #13): smaller than 70% of the last good backup fails, unless accepted by hand.
import assert from "node:assert/strict";
import { test } from "node:test";
import { MIN_RATIO, sizeVerdict } from "./size-check.mjs";

test("70% of the last good backup or more passes; less fails; no earlier backup passes; an empty dump fails", () => {
  assert.equal(MIN_RATIO, 0.7);
  assert.equal(sizeVerdict(80e6, 100e6).ok, true);
  assert.equal(sizeVerdict(70e6, 100e6).ok, true);
  const small = sizeVerdict(69e6, 100e6);
  assert.equal(small.ok, false);
  assert.match(small.message, /69%/);
  assert.equal(sizeVerdict(50e6, "").ok, true, "the first backup has nothing to compare with");
  assert.equal(sizeVerdict(0, 100e6).ok, false);
  assert.equal(sizeVerdict("", "").ok, false);
});

test("a real drop is accepted once by hand (accept_smaller)", () => {
  const v = sizeVerdict(10e6, 100e6, { accept: true });
  assert.equal(v.ok, true);
  assert.match(v.message, /accepted by hand/);
});
