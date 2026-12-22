// מחסן סופרמרקט, שלב ב׳: כללי ההצעה, האות, הקצב וההקצאה (rules/stock-mode.ts). טהור: בלי מסד.
import assert from "node:assert/strict";
import { test } from "node:test";
import { allocateFifo, ageBucket, surplusOf, dismissedRecently, shouldSuggest, stockSignal, suggestionSigns, weeklyRate, withinCarton, type SuggestInput } from "@/lib/mes/rules/stock-mode";

const base: SuggestInput = { issuedNotes: 0, available: 5000, qtyOrdered: 10000, taken: 0, daysPastDue: null, openPallets: 1, palletQty: 5000, hasProgram: false, priorStock: false };

test("suggestion signs: P partially pulled, O old (14 days), B big (20k units or 3 pallets), R repeat, S surplus; nothing without stock", () => {
  assert.deepEqual(suggestionSigns({ ...base, available: 0 }), []);
  assert.deepEqual(suggestionSigns(base), []);
  assert.deepEqual(suggestionSigns({ ...base, issuedNotes: 1, available: 5000 }), ["P"], "5000 left of 10000, one pallet");
  assert.deepEqual(suggestionSigns({ ...base, issuedNotes: 1, available: 1000, qtyOrdered: 10000, palletQty: 900 }), ["P"], "at least the larger of 10% and one pallet");
  assert.deepEqual(suggestionSigns({ ...base, issuedNotes: 1, available: 900, qtyOrdered: 10000, palletQty: 900 }), [], "a pallet but under 10%");
  assert.deepEqual(suggestionSigns({ ...base, issuedNotes: 1, available: 1000, qtyOrdered: 10000, palletQty: 1200 }), [], "10% but under a pallet");
  assert.deepEqual(suggestionSigns({ ...base, daysPastDue: 14 }), []);
  assert.deepEqual(suggestionSigns({ ...base, daysPastDue: 15 }), ["O"]);
  assert.deepEqual(suggestionSigns({ ...base, available: 20000 }), ["B"]);
  assert.deepEqual(suggestionSigns({ ...base, available: 19999 }), []);
  assert.deepEqual(suggestionSigns({ ...base, openPallets: 3 }), ["B"]);
  assert.deepEqual(suggestionSigns({ ...base, hasProgram: true }), ["R"]);
  assert.deepEqual(suggestionSigns({ ...base, priorStock: true }), ["R"]);
  assert.deepEqual(suggestionSigns({ ...base, taken: 10000 }), ["S"]);
});

test("a suggestion needs two signs, or S alone; a dismissed one stays quiet for 30 days", () => {
  assert.equal(shouldSuggest([]), false);
  assert.equal(shouldSuggest(["O"]), false);
  assert.equal(shouldSuggest(["O", "B"]), true);
  assert.equal(shouldSuggest(["S"]), true);
  const now = new Date("2026-12-01T10:00:00Z");
  assert.equal(dismissedRecently("2026-11-10T10:00:00Z", now), true);
  assert.equal(dismissedRecently("2026-10-31T10:00:00Z", now), false);
  assert.equal(dismissedRecently(null, now), false);
});

test("weekly rate: 90 days, at least two pulls, from the first pull in the window", () => {
  const pulls = [{ day: "2026-11-02", qty: 10000 }, { day: "2026-11-09", qty: 10000 }, { day: "2026-11-16", qty: 10000 }, { day: "2026-11-23", qty: 10000 }];
  assert.equal(weeklyRate(pulls, "2026-11-30"), 10000, "40,000 in four weeks");
  assert.equal(weeklyRate(pulls.slice(0, 1), "2026-11-30"), null, "one pull is not enough data");
  assert.equal(weeklyRate([{ day: "2026-01-01", qty: 5 }, { day: "2026-01-02", qty: 5 }], "2026-11-30"), null, "outside the 90 days");
});

test("renewal signal: 4 pulls of 10,000 in 4 weeks, 30,000 in stock, lead 14 days → green; 15,000 → red; a manual minimum wins; stuck is orange", () => {
  const common = { minQty: 0, rate: 10000, leadDays: 14, ageDays: 20, daysSincePull: 7 };
  assert.deepEqual(stockSignal({ ...common, onHand: 30000 }), { signal: "green", cover: 3 });
  assert.deepEqual(stockSignal({ ...common, onHand: 15000 }), { signal: "red", cover: 1.5 });
  assert.equal(stockSignal({ ...common, onHand: 30000, minQty: 30000 }).signal, "red", "at or below the minimum");
  assert.equal(stockSignal({ ...common, onHand: 30000, minQty: 100 }).signal, "green");
  assert.equal(stockSignal({ ...common, onHand: 30000, ageDays: 181 }).signal, "orange");
  assert.equal(stockSignal({ ...common, onHand: 30000, daysSincePull: 91 }).signal, "orange");
  assert.equal(stockSignal({ ...common, onHand: 30000, daysSincePull: null, ageDays: 20 }).signal, "green", "never pulled, but the stock arrived 20 days ago");
  assert.equal(stockSignal({ ...common, onHand: 30000, daysSincePull: null, ageDays: 91 }).signal, "orange", "never pulled in 90 days since it arrived");
  assert.deepEqual(stockSignal({ minQty: 0, rate: null, leadDays: 14, ageDays: 10, daysSincePull: 5, onHand: 100 }), { signal: "green", cover: null }, "no rate, no minimum: nothing to warn about");
});

test("age buckets", () => {
  assert.deepEqual([0, 30, 31, 90, 91, 180, 181].map(ageBucket), ["0-30", "0-30", "31-90", "31-90", "91-180", "91-180", ">180"]);
});

test("FIFO allocation: oldest pallets first, whole pallets that fit, the remainder is not cut but booked on the order of the next pallet", () => {
  const pallets = [{ woId: "a", orderId: "o1", qty: 12000 }, { woId: "b", orderId: "o1", qty: 12000 }, { woId: "c", orderId: "o2", qty: 12000 }];
  assert.deepEqual(allocateFifo(pallets, 24000), { lines: [{ orderId: "o1", qty: 24000, woIds: ["a", "b"] }], collected: 24000, short: 0 });
  assert.deepEqual(allocateFifo(pallets, 30000), { lines: [{ orderId: "o1", qty: 24000, woIds: ["a", "b"] }, { orderId: "o2", qty: 6000, woIds: [] }], collected: 24000, short: 0 }, "6,000 to be cut from the third pallet");
  assert.deepEqual(allocateFifo(pallets, 5000), { lines: [{ orderId: "o1", qty: 5000, woIds: [] }], collected: 0, short: 0 }, "less than a pallet: all by cartons");
  assert.equal(allocateFifo(pallets.slice(0, 1), 20000).short, 8000, "not enough stock");
  assert.deepEqual(allocateFifo([], 100), { lines: [], collected: 0, short: 100 });
});

test("a delivery differs from the call-off by up to one carton without a question", () => {
  assert.equal(withinCarton(10000, 10000, 24), true);
  assert.equal(withinCarton(10024, 10000, 24), true);
  assert.equal(withinCarton(10025, 10000, 24), false);
  assert.equal(withinCarton(9976, 10000, 24), true);
});

test("surplus = the physical quantity beyond what is left of the order (ordered minus taken); never negative, and the quantity itself is not capped", () => {
  assert.equal(surplusOf({ available: 108_800, qtyOrdered: 100_000, taken: 0 }), 8_800, "190453: 108,800 against 100,000");
  assert.equal(surplusOf({ available: 108_800, qtyOrdered: 100_000, taken: 800 }), 9_600);
  assert.equal(surplusOf({ available: 50_000, qtyOrdered: 100_000, taken: 60_000 }), 10_000, "40,000 are still owed");
  assert.equal(surplusOf({ available: 30_000, qtyOrdered: 100_000, taken: 120_000 }), 30_000, "fully supplied: all of it is surplus");
  assert.equal(surplusOf({ available: 80_000, qtyOrdered: 100_000, taken: 0 }), 0);
  assert.equal(surplusOf({ available: 100_000, qtyOrdered: 100_000, taken: 0 }), 0);
});
