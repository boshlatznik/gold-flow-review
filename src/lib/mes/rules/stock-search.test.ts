import assert from "node:assert/strict";
import { test } from "node:test";
import { matchesWords, searchWords } from "./stock-search.ts";

test("search matches the item description, all words, any case", () => {
  const parts = ["לקוח", "BOX1678", "קופסת פופקורן 150 גרם"];
  assert.equal(matchesWords(searchWords("פופקורן"), parts), true);
  assert.equal(matchesWords(searchWords("box1678 פופקורן"), parts), true);
  assert.equal(matchesWords(searchWords("מגש"), parts), false);
  assert.equal(matchesWords(searchWords("  "), parts), true);
  assert.equal(matchesWords(searchWords("פופקורן"), ["לקוח", "BOX1678", undefined]), false);
});
