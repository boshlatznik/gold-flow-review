// מסך השחרור: כל בעיה בשורה — עם הפעולה שפותרת אותה (לא רק הודעה קטנה למעלה).
import assert from "node:assert/strict";
import { test } from "node:test";
import { releaseIssues } from "@/lib/mes/rules/release-issues";

const base = { hasRoute: true, centers: ["print", "die", "glue"], sheetUps: 0, parts: [], qtyOrdered: 3000 };
const kinds = (r: ReturnType<typeof releaseIssues>) => r.map((i) => `${i.kind}:${i.action}:${i.level}`);

test("release row issues: unsaved, no process, cut without a cut station, units per sheet without a die, not divisible, combination mix and gap", () => {
  assert.deepEqual(kinds(releaseIssues(base, { qty: "3000", perSheet: "1", cut: "1" }, false)), [], "a clean row");
  assert.deepEqual(kinds(releaseIssues(base, { qty: "3050", perSheet: "1", cut: "1" }, true)), ["unsaved:save:block"]);
  assert.deepEqual(kinds(releaseIssues({ ...base, hasRoute: false, centers: [] }, { qty: "3000", perSheet: "1" }, false)), ["noRoute:route:block"]);
  assert.deepEqual(kinds(releaseIssues(base, { qty: "1500", perSheet: "2", cut: "2" }, false)), ["cutNoStation:route:block"], "cut 2 but no cut station");
  assert.deepEqual(kinds(releaseIssues({ ...base, centers: ["print", "cut", "glue"] }, { qty: "1500", perSheet: "2", cut: "2" }, false)), ["sheetsNoDie:route:block"], "2 per sheet but no die");
  const nd = releaseIssues(base, { qty: "429", perSheet: "7", cut: "1" }, false);
  assert.deepEqual(kinds(nd), ["notDivisible:qty:info"]);
  assert.match(nd[0]!.text, /3,000 לא מתחלק ב־7 יח׳ במבלט — ייצא עודף 3/);
  // קומבינציה: הרכב שלא תואם (hint), ופער מול ההזמנה
  const combo = { ...base, sheetUps: 3, qtyOrdered: 6000, parts: [{ label: "245135", ordered: 2000, ups: 1 }, { label: "245136", ordered: 2000, ups: 1 }, { label: "245137", ordered: 2000, ups: 1 }] };
  assert.deepEqual(kinds(releaseIssues(combo, { qty: "1000", perSheet: "6", cut: "1" }, false)), [], "6 → 2/2/2, exactly 2,000 each");
  assert.deepEqual(kinds(releaseIssues(combo, { qty: "1000", perSheet: "7", cut: "1", hint: "ההרכב בגיליון הוא 1:1:1 (3 יח'), לכן יח' במבלט צריך להיות כפולה של 3" }, true)), ["unsaved:save:block", "comboMix:qty:block"]);
  const gap = releaseIssues(combo, { qty: "1050", perSheet: "6", cut: "1" }, false);
  assert.deepEqual(kinds(gap), ["comboGap:qty:info"]);
  assert.match(gap[0]!.text, /245135 עודף 100/);
});

test("quantity to produce in units = sheets × units per sheet × cut: 245415 10,400 × 24 = 249,600; 245422 5,000 × 4 = 20,000; 245406 5,550 × 6 = 33,300; a combination counts only filled places", async () => {
  const { releaseUnits } = await import("@/lib/mes/rules/release-qty");
  const line = (qty: number, ordered: number) => ({ qty, qtyOrdered: ordered, sheetUps: 0 });
  assert.equal(releaseUnits(line(10400, 240000), "24", "10400"), 249600);
  assert.equal(releaseUnits(line(5550, 30000), "6", "5550"), 33300);
  assert.equal(releaseUnits(line(19800, 19800), "1", "19800"), 19800, "one per sheet — already units");
  // יח׳ במבלט 20 × חיתוך 2 = 40 מקומות (perSheet נשמר כמקומות): 500 גיליונות → 20,000
  assert.equal(releaseUnits(line(500, 20000), "40", "500"), 20000);
  const combo = { qty: 5000, qtyOrdered: 15000, sheetUps: 4, parts: [{ label: "a", ordered: 5000, ups: 1 }, { label: "b", ordered: 5000, ups: 1 }, { label: "c", ordered: 5000, ups: 2 }] };
  assert.equal(releaseUnits(combo, "4", "5000"), 20000, "245422: 5,000 × 4");
});
