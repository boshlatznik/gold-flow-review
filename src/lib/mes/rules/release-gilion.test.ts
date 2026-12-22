import { test } from "node:test";
import assert from "node:assert/strict";
import { gilionFullText } from "./release-gilion.ts";

test("the full description is shown on the row itself", () => {
  // 14.12: 1003696 in COMB 1003696+1003697 — the row showed only "הזמנת רכש DP-350", the description sat in a closed box
  assert.equal(
    gilionFullText({
      description: "מגש אירוח גמבו LOCK הולי בייג*",
      details: "הזמנת רכש DP-350 350 גרם",
      itemCode: "51693",
    }),
    "מגש אירוח גמבו LOCK הולי בייג*",
  );
});

test("a long description is kept whole, only spaces are tidied", () => {
  const long =
    "מכסה  שקוף PET 0.3 מ״מ\nעם הדפסה דו־צדדית, חלון, הטבעה וחיתוך מיוחד לפי שרטוט 7731 — לקוח מבקש אריזה של 250 בקרטון";
  assert.equal(
    gilionFullText({ description: long, details: "", itemCode: "X1" }),
    long.replace(/\s+/g, " "),
  );
});

test("nothing extra when empty or when it repeats what the row already shows", () => {
  assert.equal(
    gilionFullText({ description: "  ", details: "x", itemCode: "1" }),
    "",
  );
  assert.equal(
    gilionFullText({
      description: "הזמנת רכש DP-350",
      details: "הזמנת רכש  DP-350",
      itemCode: "1",
    }),
    "",
  );
  assert.equal(
    gilionFullText({
      description: "COMB/0093",
      details: "",
      itemCode: "COMB/0093",
    }),
    "",
  );
});
