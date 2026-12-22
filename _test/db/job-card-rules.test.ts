// כרטיס הפקע (בעלים 2.11.2026): החישובים שמאחורי המספרים שבראש הכרטיס. כללים בלבד — בלי מסד.
import assert from "node:assert/strict";
import { test } from "node:test";
import { jobBase, openSplit, dueState, jobQtyUnit, jobYield, lastMoveAt, lastProduced, orderGap, routeProgress, scrapByUnit, stationUnit } from "@/lib/mes/rules/job-card";
import type { StepRow } from "@/lib/mes/catalog";

const steps = (...rows: [string, string?][]): StepRow[] => rows.map(([centerId, status = "pending"], i) => ({ id: `s${i + 1}`, seq: i + 1, centerId, status }));
const unitWo = (over: Partial<Parameters<typeof jobQtyUnit>[0]> = {}) => ({ parts: [], sheetUps: 0, qtyInSheets: true, perSheet: 18, steps: steps(["print", "done"], ["die", "active"], ["glue"]), ...over });
const reported = [{ seq: 2, good: 3300, scrap: 0 }];
const pastDie = steps(["print", "done"], ["die", "done"], ["glue", "active"]);

test("the unit of the job's quantity: sheets until the split at the die, units after it — the stored flag stays on after the die and does not say it alone", () => {
  assert.equal(jobQtyUnit(unitWo(), []), "sheets", "before the die is done");
  assert.equal(jobQtyUnit(unitWo({ steps: pastDie }), reported), "units", "after the split, flag still on");
  assert.equal(jobQtyUnit(unitWo({ steps: steps(["print", "done"], ["die", "done"], ["glue", "done"]) }), []), "sheets", "closed by reconciliation: the die is marked done but the quantity was never converted");
  assert.equal(jobQtyUnit(unitWo({ qtyInSheets: false }), []), "units", "a job kept in units");
  assert.equal(jobQtyUnit(unitWo({ sheetUps: 4, steps: steps(["print", "done"], ["die", "done"]) }), reported), "sheets", "a combination stays in sheets");
  // אותו כלל של שורות התחנות (בעלים 1.11: "30000 גיליונות — גל׳, לא יח׳"), גם כשאחרי חיתוך נשארה יחידה אחת בגיליון
  assert.equal(jobQtyUnit(unitWo({ perSheet: 1, qtyInSheets: false }), []), "sheets", "one on the sheet, before the die");
  assert.equal(jobQtyUnit(unitWo({ perSheet: 1, steps: pastDie }), reported), "units", "one on the sheet after a cut, past the die");
  assert.equal(jobQtyUnit(unitWo({ perSheet: 1, qtyInSheets: false, steps: steps(["print", "active"], ["glue"]) }), []), "sheets", "no die: by the station");
  assert.equal(jobQtyUnit(unitWo({ perSheet: 1, qtyInSheets: false, steps: steps(["print", "done"], ["glue", "active"]) }), []), "units");
  // בעלים 9.11, 180918: בן של גיליון, 2,670 גיליונות × 3 = 8,010 יח׳, והכרטיס אמר "8,010 גל׳ ≈24,030 יח׳"
  assert.equal(jobQtyUnit(unitWo({ perSheet: 3, steps: steps(["glue", "done"], ["ship", "done"]) }), []), "units", "a sheet's child: already units");
  assert.deepEqual(jobYield({ qty: 8010, sheetUps: 0, perSheet: 3 }, "units"), { ups: 3, sheets: 2670, units: 8010 });
  assert.equal(stationUnit(1, "glue", { qtyInSheets: true, steps: steps(["glue"], ["ship"]) }, "child"), "units", "and on its rows");
});

test("a job's number without its pallets", () => {
  assert.equal(jobBase("191506/1/1"), "191506");
  assert.equal(jobBase("191504C"), "191504C");
  assert.equal(jobBase("COMB/0015/2"), "COMB/0015");
});

test("the unit on a station's row is the movement window's rule: up to and including the die sheets, also at one per sheet; after it units; a repeated pass goes by its place; no die: by the station", () => {
  const route = { qtyInSheets: true, steps: steps(["print"], ["die"], ["glue"], ["print"]) };
  assert.equal(stationUnit(1, "print", route, "regular"), "sheets");
  assert.equal(stationUnit(2, "die", route, "regular"), "sheets");
  assert.equal(stationUnit(3, "glue", route, "regular"), "units");
  assert.equal(stationUnit(4, "print", route, "regular"), "units", "a rework pass after the die");
  const noDie = { qtyInSheets: false, steps: steps(["print"], ["glue"]) };
  assert.equal(stationUnit(1, "print", noDie, "regular"), "sheets");
  assert.equal(stationUnit(2, "glue", noDie, "regular"), "units");
  // צד ב׳ בלי שטאנץ: הכמות בגיליונות גם בהצמדה. משטח מהשטאנץ: הכל יחידות, גם בחיתוך ובשטאנץ נוסף
  assert.equal(stationUnit(2, "mount", { qtyInSheets: true, steps: steps(["print"], ["mount"]) }, "regular"), "sheets");
  assert.equal(stationUnit(1, "cut", { qtyInSheets: false, steps: steps(["cut"], ["pack"]) }, "pallet"), "units");
  assert.equal(stationUnit(2, "die", { qtyInSheets: false, steps: steps(["lam"], ["die"]) }, "pallet"), "units");
  assert.equal(stationUnit(1, "foil", { qtyInSheets: false, steps: steps(["foil"], ["glue"]) }, "child"), "units");
});

test("sheets and units of a job: 3,375 × 18 = 60,750; the same total before and after a ×2 cut; units job counts its sheets; a combination has no single unit count", () => {
  assert.deepEqual(jobYield({ qty: 3375, sheetUps: 0, perSheet: 18 }, "sheets"), { ups: 18, sheets: 3375, units: 60750 });
  assert.equal(jobYield({ qty: 6750, sheetUps: 0, perSheet: 9 }, "sheets").units, 60750, "after the cut");
  assert.deepEqual(jobYield({ qty: 60000, sheetUps: 0, perSheet: 18 }, "units"), { ups: 18, sheets: 3334, units: 60000 });
  assert.deepEqual(jobYield({ qty: 500, sheetUps: 4, perSheet: 1 }, "sheets"), { ups: 4, sheets: 500, units: null });
});

test("against the order: only an open regular job with no parent and no children — a pallet or a part is only part of the order; a closed job has no gap", () => {
  const card = { kind: "regular", parent: null, children: [], qty: { ordered: 60000 }, boxBatches: [] as { qty: number }[] };
  assert.equal(orderGap(card, 60750, "released"), 750);
  assert.equal(orderGap(card, 59000, "released"), -1000);
  // 3.11: מה שקיבל תווית נשאר בכמות של הפקע, ולא נספר פעמיים (190443: "1,800 מעל ההזמנה")
  assert.equal(orderGap({ ...card, boxBatches: [{ qty: 50000 }, { qty: 10000 }] }, 60000, "released"), 0, "labels aren't counted on top");
  assert.equal(orderGap(card, 0, "done"), null, "closed");
  assert.equal(orderGap(card, 0, "cancelled"), null);
  assert.equal(orderGap({ ...card, kind: "pallet" }, 60750, "released"), null);
  assert.equal(orderGap({ ...card, kind: "combo" }, 60750, "released"), null);
  assert.equal(orderGap({ ...card, parent: {} }, 60750, "released"), null);
  assert.equal(orderGap({ ...card, children: [{}] }, 60750, "released"), null);
  assert.equal(orderGap({ ...card, qty: { ordered: 0 } }, 60750, "released"), null);
  assert.equal(orderGap(card, null, "released"), null);
});

test("how long at the station: a reprint, a date change, a report or a setup do not reset it; an undone move or a parent's move does not count; nothing yet falls back", () => {
  const m = (kind: string, at: string, extra = {}) => ({ kind, at, undone: false, ...extra });
  const moves = [m("reprint", "t6"), m("due", "t5"), m("qty", "t4"), m("start", "t3"), m("setup", "t2"), m("finish", "t1"), m("release", "t0")];
  assert.equal(lastMoveAt(moves, "x"), "t1");
  assert.equal(lastMoveAt([m("finish", "t3", { undone: true }), m("finish", "t2", { fromParent: "100" }), m("release", "t1")], "x"), "t1");
  assert.equal(lastMoveAt([], "x"), "x");
  assert.equal(lastMoveAt([m("reprint", "t1")], "x"), "x");
});

test("scrap by unit, the station behind 'produced', and the route's progress with a repeated pass", () => {
  const route = steps(["print", "done"], ["die", "done"], ["glue", "active"], ["pack"]);
  const row = (seq: number, centerId: string, status: string, good = 0, scrap = 0) => ({ seq, centerId, status, good, scrap });
  const stations = [row(1, "print", "done", 3300, 34), row(2, "die", "done", 3280, 20), row(3, "glue", "active", 100, 5), row(4, "pack", "pending")];
  assert.deepEqual(scrapByUnit(stations, { qtyInSheets: true, steps: route }, "regular"), { sheets: 54, units: 5 });
  assert.equal(lastProduced(stations)?.centerId, "die");
  assert.equal(lastProduced([row(1, "print", "active", 50)]), null);
  assert.deepEqual(routeProgress(stations), { done: 2, all: 4, next: "pack" });
  assert.deepEqual(routeProgress([row(1, "print", "done"), row(2, "print", "done")]), { done: 2, all: 2, next: "" });
  assert.deepEqual(routeProgress([row(1, "paper", "pending"), row(2, "print", "pending")]), { done: 0, all: 2, next: "paper" });
});

test("the countdown to delivery: late, today, tomorrow, 2–3 days soon, later; nothing when waiting without a date, finished or cancelled", () => {
  const today = "2026-11-10";
  const of = (due: string) => dueState(due, false, "released", today);
  assert.deepEqual(of("2026-11-08"), { kind: "late", n: 2 });
  assert.deepEqual(of("2026-11-09"), { kind: "late", n: 1 });
  assert.deepEqual(of("2026-11-10"), { kind: "today" });
  assert.deepEqual(of("2026-11-11"), { kind: "tomorrow" });
  assert.deepEqual(of("2026-11-12"), { kind: "soon", n: 2 });
  assert.deepEqual(of("2026-11-13"), { kind: "soon", n: 3 });
  assert.deepEqual(of("2026-11-14"), { kind: "later", n: 4 });
  assert.deepEqual(of("2026-12-02"), { kind: "later", n: 22 }, "across a month");
  assert.deepEqual(dueState("2026-11-08", true, "released", today), { kind: "none" });
  assert.deepEqual(dueState("2026-11-08", false, "done", today), { kind: "none" });
  assert.deepEqual(dueState("2026-11-08", false, "cancelled", today), { kind: "none" });
  assert.deepEqual(dueState("", false, "released", today), { kind: "none" });
});

test("a parent whose quantity all left on pallets is split, not finished", () => {
  const kid = (status: string, kind = "pallet") => ({ kind, status });
  assert.equal(openSplit("done", [kid("released"), kid("released")]), 2);
  assert.equal(openSplit("done", [kid("done"), kid("released")]), 1);
  assert.equal(openSplit("done", [kid("done")]), 0, "all finished: finished");
  assert.equal(openSplit("released", [kid("released")]), 0, "still has quantity: a regular job");
  assert.equal(openSplit("done", [kid("released", "child")]), 0, "only pallets");
});

// הבעלים 2.12.2026, COMB/0089: בשחרור יח׳ במבלט = 6 (18 מקומות ÷ חיתוך 3), וכרטיס הפקע הראה 18. תצוגה בלבד.
test("units on the die shown on the card: places ÷ cut, as the release screen; a plain job and cut 1 are unchanged", async () => {
  const { unitsOnDie } = await import("@/lib/mes/rules/job-card");
  const comb = jobYield({ qty: 1600, sheetUps: 18, perSheet: 1 }, "sheets");
  assert.equal(comb.ups, 18, "the places on the sheet stay 18 (the 1600 × 18 line is untouched)");
  assert.equal(unitsOnDie(comb.ups, 3), 6, "COMB with 18 slots and cut 3 shows 6");
  const plain = jobYield({ qty: 1000, sheetUps: 0, perSheet: 6 }, "sheets");
  assert.equal(unitsOnDie(plain.ups, 1), 6, "plain job, cut 1: as today");
  assert.equal(unitsOnDie(plain.ups, 0), 6, "no cut stored: as today");
  assert.equal(unitsOnDie(1, 1), 1);
  // מסך השחרור מחשב את אותו מספר בעצמו (מוטבע בשדה): אותה תוצאה לכל זוג
  for (const [places, cut] of [[18, 3], [6, 1], [40, 2], [3, 2], [7, 0]]) assert.equal(unitsOnDie(places, cut), Math.max(1, Math.round(places / Math.max(1, cut || 1))), `${places}/${cut}`);
});
