// Guard for the shared sheets/units rule (the owner 2.12.2026, COMB/0066 at the die showed "70,200 יח׳").
// The unit of a WO quantity at a station is decided in ONE place: src/lib/mes/rules/qty-unit.ts (stepUnit / qtyShown),
// plus the job card's per-job rule (jobQtyUnit / stationUnit in rules/job-card.ts). A screen or server file that picks the
// word "sheets"/"units" from raw flags (qtyInSheets, inSheets, sheetUps…) is a second formula and fails here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(tsx?|mjs)$/.test(name) && !/\.test\.(tsx?|mjs)$/.test(name)) out.push(p);
  }
  return out;
}

const SRC = walk(join(ROOT, "src"));
const UI = SRC.filter((p) => /\/src\/(routes|components|modules\/[^/]+\/ui)\//.test(p));
const rel = (p) => relative(ROOT, p);

// the screen words for a quantity's unit
const UNIT_KEYS = /["'](unit\.sheets|queue\.sheetsShort|lookup\.qtySheets)["']/g;
// a decision on the unit variable from the shared rule: `unit === "sheets" ?`, `r.unit === "sheets" ?`, `u === "sheets" ?`
const FROM_RULE = /(?:\bu|unit)\s*===\s*["']sheets["']\s*\?\s*(?:t\(\s*)?$/;

/** Every place a screen writes the "sheets" word, and whether it is chosen from a rule's unit */
export function unitWordUses(text) {
  const out = [];
  for (const m of text.matchAll(UNIT_KEYS)) {
    const before = text.slice(Math.max(0, m.index - 120), m.index).replace(/\s+/g, " ");
    out.push({ key: m[1], index: m.index, fromRule: FROM_RULE.test(before) });
  }
  return out;
}

/** A unit word chosen straight from a raw flag: `qtyInSheets ? t("unit.sheets")`, `row.sheetUps || row.inSheets ? …` */
const RAW_FLAG = /(qtyInSheets|inSheets|qty_in_sheets|sheetUps|sheet_ups)\b[^;{}]{0,60}\?\s*(?:t\(\s*)?["'](unit\.sheets|queue\.sheetsShort|lookup\.qtySheets|גיליונות|גל׳|גיליון)["']/;

test("guard: the rule itself is caught on a raw-flag decision (the 2.12 queue line)", () => {
  const before = `{row.sheetUps || row.inSheets\n  ? t("queue.sheetsShort")\n  : t("queue.unitsShort")}`;
  assert.equal(unitWordUses(before)[0].fromRule, false);
  assert.match(before, RAW_FLAG);
  const after = `{row.unit === "sheets"\n  ? t("queue.sheetsShort")\n  : t("queue.unitsShort")}`;
  assert.equal(unitWordUses(after)[0].fromRule, true);
  assert.doesNotMatch(after, RAW_FLAG);
});

test("no screen picks the sheets word from anything but a rule's unit", () => {
  const bad = [];
  for (const p of UI) {
    const text = readFileSync(p, "utf8");
    for (const u of unitWordUses(text)) if (!u.fromRule) bad.push(`${rel(p)}: ${u.key} at ${text.slice(0, u.index).split("\n").length}`);
    if (RAW_FLAG.test(text)) bad.push(`${rel(p)}: unit word chosen from a raw flag (${text.match(RAW_FLAG)[0].slice(0, 80)})`);
  }
  assert.deepEqual(bad, [], `quantity unit must come from rules/qty-unit.ts:\n${bad.join("\n")}`);
});

test("reportUnit is gone: the combination answered 'units' there", () => {
  const bad = SRC.filter((p) => /\breportUnit\s*\(/.test(readFileSync(p, "utf8"))).map(rel);
  assert.deepEqual(bad, []);
});

test("the station screen shows every WO quantity with the shared unit", () => {
  const text = readFileSync(join(ROOT, "src/routes/_app/station.$woId.tsx"), "utf8");
  assert.match(text, /const unit = [^\n]*stepUnit\(/, "the station's unit comes from stepUnit");
  // the facts in the station card that hold a WO quantity: never a bare number
  for (const key of ["st.qtyJob", "st.qtyMake", "st.left", "st.scrapped"]) {
    const line = text.split("\n").find((l) => l.includes(`t("${key}")`));
    assert.ok(line, key);
    assert.match(line, /shownQty\(|unitLabel\(/, `${key} shows a quantity without its unit: ${line.trim()}`);
  }
});

test("the queue sends the unit from stepUnit, and the screen reads only it", () => {
  const api = readFileSync(join(ROOT, "src/lib/mes/api/station.ts"), "utf8");
  assert.match(api, /stepUnit\(unitJob\(r, steps\)/);
  const screen = readFileSync(join(ROOT, "src/routes/_app/queue.$centerId.tsx"), "utf8");
  assert.doesNotMatch(screen, /row\.(inSheets|sheetUps)\b/);
});
