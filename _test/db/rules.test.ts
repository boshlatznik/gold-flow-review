// כללים טהורים שאוחדו למקום אחד (rules/). הבדיקות מוודאות שהתוצאה זהה למה שהקוד הכפול החזיר קודם.
import assert from "node:assert/strict";
import { test } from "node:test";
import { likePattern } from "@/lib/mes/rules/text";
import { israelYmd } from "@/lib/mes/rules/dates";
import { comboForUnits, qtyForPerSheet, releasePreviewQty } from "@/lib/mes/rules/release-qty";

test("likePattern: escapes \\ % _ exactly like the four copies it replaced", () => {
  const old = (v: string) => `%${v.replace(/[\\%_]/g, "\\$&")}%`;
  for (const v of ["", "abc", "50%", "a_b", "c:\\x", "M00001/26", "%_\\"]) {
    assert.equal(likePattern(v), old(v), v);
  }
  assert.equal(likePattern("50%"), "%50\\%%");
});

test("israelYmd: the Israeli calendar day, not the UTC one", () => {
  // 22:30 UTC ביום 3 = 01:30 בישראל ביום 4 (שעון קיץ)
  assert.equal(israelYmd(new Date("2026-08-03T22:30:00Z")), "2026-08-04");
  assert.equal(israelYmd(new Date("2026-01-10T10:00:00Z")), "2026-01-10");
  const old = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem" }).format(d);
  for (const iso of ["2026-03-27T23:59:00Z", "2026-10-24T21:00:00Z", "2026-12-31T22:00:00Z"]) {
    assert.equal(israelYmd(new Date(iso)), old(new Date(iso)), iso);
  }
});

test("release qty: regular job shows what was typed; stepper refills from the ordered qty", () => {
  const line = { qty: 5000, qtyOrdered: 5000, sheetUps: 0, parts: [] };
  assert.equal(releasePreviewQty(line, "1", "6000"), 6000);
  assert.equal(releasePreviewQty(line, "4", ""), 5000);
  assert.equal(qtyForPerSheet(line, "4", "6000"), 1250);
  assert.equal(qtyForPerSheet(line, "3", "6000"), 1667);
});

test("combination: units per sheet follow the sheet composition, sheets cover every type, gaps are reported", () => {
  // על הגיליון 3 מסוג א׳ ו־1 מסוג ב׳
  const parts = [{ label: "א", ordered: 9000, ups: 3 }, { label: "ב", ordered: 2000, ups: 1 }];
  let r = comboForUnits(parts, 4);
  assert.ok(r.ok);
  if (r.ok) {
    assert.deepEqual(r.ups, [3, 1]);
    assert.equal(r.sheets, 3000, "א needs 3,000 sheets, ב only 2,000");
    assert.deepEqual(r.produced, [9000, 3000]);
    assert.deepEqual(r.excess, [0, 1000], "the extra of ב is shown, not hidden");
  }
  // 8 = אותו הרכב כפול (6:2): פחות גיליונות
  r = comboForUnits(parts, 8);
  assert.ok(r.ok && r.sheets === 1500 && r.ups.join() === "6,2");
  // לא כפולה של ההרכב, אפס או שלילי — לא תקין, עם הסבר
  for (const bad of [5, 0, -4]) {
    const x = comboForUnits(parts, bad);
    assert.equal(x.ok, false);
  }
  const x = comboForUnits(parts, 5);
  assert.ok(!x.ok && /3:1/.test(x.error) && /כפולה של 4/.test(x.error));
  // הרכב 6:2 מזוהה כ־3:1
  assert.equal(comboForUnits([{ label: "א", ordered: 1, ups: 6 }, { label: "ב", ordered: 1, ups: 2 }], 1).baseTotal, 4);
  // כמות שהוקלדה גבוהה מהנדרש: נשמרת, והעודף מסומן
  r = comboForUnits(parts, 4, 3500);
  assert.ok(r.ok && r.sheets === 3500 && r.excess[0] === 1500);
  // מה שמוצג ב"כמות לייצור"
  assert.equal(releasePreviewQty({ qty: 1, qtyOrdered: 11000, sheetUps: 4, parts }, "4", "1"), 3000);
});

test("process order by number (like the old system) and by dragging: move a station to the number entered, the rest shift; a station not in the process goes in at that number (last + 1 = at the end); a number too big or inside the locked head is refused; removing takes only that occurrence of a double station", async () => {
  const { moveTo, insertAt, removeAt, positionError } = await import("@/lib/mes/rules/route-order");
  const r = ["paper", "prepress", "print", "die", "glue"];
  assert.deepEqual(moveTo(r, 1, 3), ["paper", "print", "prepress", "die", "glue"], "prepress at 2 → 3, print moves to 2");
  assert.deepEqual(moveTo(r, 1, 4), ["paper", "print", "die", "prepress", "glue"], "at 2 → 4, the rest shift");
  assert.deepEqual(moveTo(r, 4, 1), ["glue", "paper", "prepress", "print", "die"]);
  assert.deepEqual(insertAt(r, "lam", 2), ["paper", "lam", "prepress", "print", "die", "glue"], "not in the process → in at 2");
  assert.deepEqual(insertAt(r, "lam", 6), [...r, "lam"], "last + 1 = at the end");
  assert.match(positionError(r, 7, 0, true), /עד 6/);
  assert.deepEqual(insertAt(r, "lam", 7), r, "too big — nothing changes");
  assert.match(positionError(r, 6, 0, false), /עד 5/);
  assert.match(positionError(r, 0, 0, false), /1 ומעלה/);
  // נעולים בראש (עברו ברצפה)
  assert.match(positionError(r, 2, 2, false), /נעולים/);
  assert.deepEqual(moveTo(r, 0, 4, 2), r, "a locked station does not move");
  assert.deepEqual(moveTo(r, 4, 3, 2), ["paper", "prepress", "glue", "print", "die"]);
  // תחנה כפולה — רק המופע שנבחר
  const twice = ["prepress", "print", "print", "die"];
  assert.deepEqual(removeAt(twice, 2), ["prepress", "print", "die"]);
  assert.deepEqual(removeAt(twice, 0, 1), twice, "a locked one stays");
});

test("final-station sign cartons (user, 14.10): 1,050 at 100 per carton → 11 cartons, total 1,050, last carton 50; full cartons — no remainder; the worker's correction that does not fit the pallet warns and the reported quantity stays; units per carton from free text", async () => {
  const { cartonsFor, cartonsEdited, perCartonOf } = await import("@/lib/mes/rules/carton-count");
  assert.deepEqual(cartonsFor(1050, 100), { perCarton: 100, cartons: 11, last: 50, total: 1050, warning: "" });
  assert.deepEqual(cartonsFor(1000, 100), { perCarton: 100, cartons: 10, last: 0, total: 1000, warning: "" });
  assert.equal(cartonsFor(1000, 0), null, "no units per carton — nothing to compute (asked)");
  assert.deepEqual(cartonsEdited(1050, 100, 11), cartonsFor(1050, 100), "the right count keeps the real total");
  const wrong = cartonsEdited(1050, 100, 12)!;
  assert.equal(wrong.total, 1200);
  assert.match(wrong.warning, /לא תואם לכמות המשטח \(1,050\)/);
  assert.equal(perCartonOf("100 יח׳"), 100);
  assert.equal(perCartonOf(""), 0);
});

test("the cartons on a sign (owner 25.10: \"ל 450 יח עדיף לרשום : 4X100 - 1X50\"): full cartons × units, then the last carton; all full — one part; a single partial carton — just it", async () => {
  const { cartonsFor, cartonsSplit } = await import("@/lib/mes/rules/carton-count");
  assert.equal(cartonsSplit(cartonsFor(450, 100)!), "4×100 - 1×50");
  assert.equal(cartonsSplit(cartonsFor(500, 100)!), "5×100");
  assert.equal(cartonsSplit(cartonsFor(50, 100)!), "1×50");
  assert.equal(cartonsSplit(cartonsFor(65000, 2000)!), "32×2,000 - 1×1,000");
});
