import assert from "node:assert/strict";
import { test } from "node:test";
import { groundTranscription, matchRank, mergeByCategory, readingTrusted } from "./menu-grounding.ts";

const box = (y: number, x = 0.1) => ({ x, y, w: 0.6, h: 0.06 });
const dish = (he: string, written: string, y: number) => ({ he, en: "", th: "", hi: "", written, box: box(y) });
const index = [
  { dish: "טורטיה בקר", variants: [] as string[] },
  { dish: "טורטיה עוף", variants: [] as string[] },
  { dish: "מוקפץ טריאקי", variants: ["מוקפץ אחזוק"] },
  { dish: "קוסקוס", variants: [] as string[] },
];
const read = (items: ReturnType<typeof dish>[], unclear: any[] = []) => ({ categories: [{ key: "mains" as const, items }], unclear });
const names = (g: ReturnType<typeof groundTranscription>) => g.read.categories.flatMap((c) => c.items.map((i) => i.he));

test("the 9.12 bug: one written line 'טורטיה' returned as both tortillas — neither is added, one question is asked", () => {
  const g = groundTranscription(read([dish("טורטיה בקר", "טורטיה", 0.3), dish("טורטיה עוף", "טורטיה", 0.3)]), index);
  assert.deepEqual(names(g), []);
  assert.equal(g.read.unclear.length, 1, "one line, one question");
  assert.equal(g.read.unclear[0]!.written, "טורטיה");
  assert.deepEqual(g.read.unclear[0]!.box, box(0.3));
});

test("two exact readings on overlapping boxes: one line cannot be two dishes, a tie is not decided by us", () => {
  const g = groundTranscription(read([dish("טורטיה בקר", "טורטיה בקר", 0.3), { ...dish("טורטיה עוף", "טורטיה עוף", 0.31) }]), index);
  assert.deepEqual(names(g), []);
  assert.equal(g.read.unclear.length, 1);
});

test("a line written exactly like an index dish is that dish, whatever name the model gave it (the index is for reading, the writing decides)", () => {
  const g = groundTranscription(read([dish("טורטיה עוף", "טורטיה בקר", 0.3), dish("טורטיה בקר", "טורטיה בקר", 0.3)]), index);
  assert.deepEqual([...new Set(names(g))], ["טורטיה בקר"], "never the tortilla that is not written");
  assert.deepEqual(g.read.unclear, []);
});

test("two dishes that are both only a letter off the written line: a tie, nobody decides — the line goes to unclear", () => {
  const g = groundTranscription(read([dish("קוסקוס", "קוסקום", 0.2), dish("קוסקות", "קוסקום", 0.2)]), [...index, { dish: "קוסקות", variants: [] }]);
  assert.deepEqual(names(g), []);
  assert.equal(g.read.unclear.length, 1);
  assert.equal(g.read.unclear[0]!.written, "קוסקום");
});

test("(b) a dish whose written text does not match it goes to unclear — never added because of the index", () => {
  const g = groundTranscription(read([dish("טורטיה עוף", "טורטיה", 0.5)]), index);
  assert.deepEqual(names(g), []);
  assert.equal(g.read.unclear.length, 1);
  assert.equal(g.read.unclear[0]!.written, "טורטיה");
});

test("a dish with no line of its own is dropped and reported, and it does not count as a grounded line", () => {
  const g = groundTranscription(read([dish("קוסקוס", "קוסקוס", 0.1), { he: "קציצות עוף", en: "", th: "", hi: "" } as ReturnType<typeof dish>]), index);
  assert.deepEqual(names(g), ["קוסקוס"]);
  assert.deepEqual(g.dropped.map((d) => [d.he, d.why]), [["קציצות עוף", "no-line"]]);
  assert.deepEqual([g.kept, g.lines], [1, 2]);
});

test("the sanity gate: 9.12 — a menu built from the index and old menus (stored: no written lines) is blocked; a faithful reading passes", () => {
  const stored = ["בקר סצואן", "דג חריימי", "טורטיה בקר", "טורטיה עוף", "כבד בצל", "כרוב ממולא", "מוקפץ טריאקי", "מוקפץ צ'ילי מתוק", "מושט מרוקאי", "פרגית בצל", "קציצות בקר", "קציצות עוף"];
  const bad = groundTranscription(read(stored.map((he) => ({ he, en: "", th: "", hi: "" }) as ReturnType<typeof dish>)), index);
  assert.equal(bad.kept, 0);
  assert.equal(readingTrusted(bad), false, "menu ≠ photo: blocked");
  const photo = ["עוף בגריל", "פרגיות", "חזה עוף", "שניצל", "קבב", "גולש", "מעורב", "מפרום", "מוקפץ צ'ילי מתוק", "מושט מרוקאי"];
  const good = groundTranscription(read(photo.map((he, i) => dish(he, he, 0.05 + i * 0.08))), index);
  assert.equal(good.kept, 10);
  assert.equal(readingTrusted(good), true);
  // lines the model could not read count against it: 4 of 10 grounded is not a menu
  const half = groundTranscription(read(photo.slice(0, 4).map((he, i) => dish(he, he, 0.05 + i * 0.08)), photo.slice(4).map((w, i) => ({ category: "mains", before: "", after: "", written: w, box: box(0.5 + i * 0.07) }))), index);
  assert.equal(readingTrusted(half), false);
});

test("several photos in one morning: a category the later photo has replaces it, one it lacks stays, and none is invented", () => {
  const cat = (name: string, items: string[]) => ({ name, items });
  const first = [cat("עיקריות", ["א", "ב"]), cat("תוספות", ["ג"]), cat("סלטים", ["ד"])];
  const second = [cat("עיקריות", ["ה"]), cat("סלטים", ["ד2"])];
  const order = ["עיקריות", "תוספות", "סלטים"];
  assert.deepEqual(mergeByCategory(first, second, new Set(["עיקריות"]), order), [cat("עיקריות", ["ה"]), cat("תוספות", ["ג"]), cat("סלטים", ["ד"])], "the salads photo did not have salads: they stay");
  assert.deepEqual(mergeByCategory([], second, new Set(["עיקריות"]), order), [cat("עיקריות", ["ה"]), cat("סלטים", ["ד2"])], "nothing before: the fixed salads come from the new menu");
  assert.deepEqual(mergeByCategory(first, second, new Set(["עיקריות", "סלטים"]), order).map((c) => c.items), [["ה"], ["ג"], ["ד2"]]);
});

test("exact, a known variant and a close misreading all ground the dish", () => {
  const g = groundTranscription(read([dish("קוסקוס", "קוסקוס", 0.1), dish("מוקפץ טריאקי", "מוקפץ אחזוק", 0.2), dish("טורטיה בקר", "טורטיה בקד", 0.3), dish("שניצל", "שניצל", 0.4)]), index);
  assert.deepEqual(names(g), ["קוסקוס", "מוקפץ טריאקי", "טורטיה בקר", "שניצל"], "a new dish is grounded by its writing, not by the index");
  assert.deepEqual(g.read.unclear, []);
});

test("(c) an item with no written text or no box is not added; with a box it is asked about, without it it is dropped", () => {
  const noBox = { he: "קוסקוס", en: "", th: "", hi: "", written: "קוסקוס" } as ReturnType<typeof dish>;
  const g = groundTranscription(read([{ ...dish("שניצל", "", 0.5) }, noBox]), index);
  assert.deepEqual(names(g), ["קוסקוס"], "written matches: grounded even without a box");
  assert.equal(g.read.unclear.length, 1, "no writing but a box: ask");
  const h = groundTranscription(read([{ he: "שניצל", en: "", th: "", hi: "", written: "" } as ReturnType<typeof dish>]), index);
  assert.deepEqual(h.dropped.map((d) => [d.he, d.why]), [["שניצל", "no-line"]]);
});

test("several unclear lines stay separate, the model's own unclear lines are kept", () => {
  const own = { category: "sides", before: "", after: "", written: "???", box: box(0.8) };
  const g = groundTranscription(read([dish("טורטיה בקר", "טורטיה", 0.2), dish("טורטיה עוף", "טורטיה", 0.2), dish("קוסקוס", "קוסק", 0.5)], [own]), index);
  assert.equal(g.read.unclear.length, 3);
  assert.equal(g.read.unclear[0], own);
});

test("matchRank: one letter in a long line, never a different qualifier", () => {
  assert.equal(matchRank("טורטיה בקר", "טורטיה בקר", []), 0);
  assert.equal(matchRank("טורטיה עוף", "טורטיה בקר", []), null);
  assert.equal(matchRank("טורטיה", "טורטיה בקר", []), null);
  assert.equal(matchRank("", "טורטיה בקר", []), null);
  assert.equal(matchRank("אורז", "אורז", []), 0);
  assert.equal(matchRank("אורס", "אורז", []), 1);
});
