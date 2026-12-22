// פריסת הגיליון בכרטיס (הבעלים 2.12.2026, COMB/0089): צבע לכל מק״ט, ומקרא עם כמה מקומות לכל אחד. כללים בלבד.
import assert from "node:assert/strict";
import { test } from "node:test";
import { SHEET_TONES, sheetLegend, toneOfTypes, type LayoutCell } from "@/lib/mes/rules/job-card";

const WOS = [["1003607", "ITM-A", 7], ["1003608", "ITM-B", 7], ["1003609", "ITM-C", 2], ["1003610", "ITM-D", 2]] as const;
// 18 מקומות, המקומות של אותו פקע לא רצופים
const layout: LayoutCell[] = (() => {
  const out: LayoutCell[] = [];
  const left = new Map<string, number>(WOS.map(([no, , n]) => [no, n]));
  let slot = 1;
  while ([...left.values()].some((n) => n > 0)) {
    for (const [no] of WOS) if ((left.get(no) ?? 0) > 0) { left.set(no, (left.get(no) ?? 0) - 1); out.push({ slot: slot++, typeId: `t-${no}`, label: no, qty: 1000 }); }
  }
  return out;
})();
const itemOf = (no: string) => WOS.find(([n]) => n === no)?.[1] ?? "";

test("distinct items get distinct colours, the same item always the same colour", () => {
  const tones = toneOfTypes(layout);
  assert.equal(new Set(tones.values()).size, 4, "four items, four colours");
  assert.ok([...tones.values()].every((i) => i < SHEET_TONES.length));
  // אותו צבע לאותו פקע גם כשהפריסה נקראת שוב (סדר הופעה ראשונה, לא סדר המשבצות הבא)
  assert.deepEqual([...toneOfTypes(layout)], [...tones]);
  const colourOfSlot = (no: string) => new Set(layout.filter((c) => c.label === no).map((c) => tones.get(c.typeId)));
  for (const [no] of WOS) assert.equal(colourOfSlot(no).size, 1, `${no} is one colour on every slot`);
  assert.equal(toneOfTypes([{ slot: 1, typeId: "", label: "", qty: 0 }]).size, 0, "an empty slot has no colour");
});

test("legend counts come from the layout and add up to the places: 7 + 7 + 2 + 2 = 18", () => {
  const rows = sheetLegend(layout, itemOf);
  assert.deepEqual(rows.map((r) => [r.label, r.item, r.count]), [["1003607", "ITM-A", 7], ["1003608", "ITM-B", 7], ["1003609", "ITM-C", 2], ["1003610", "ITM-D", 2]]);
  assert.equal(rows.reduce((n, r) => n + r.count, 0), layout.length);
  assert.equal(layout.length, 18);
  // משבצת ריקה לא נספרת במקרא; מק״ט לא ידוע נשאר ריק
  const withEmpty = [...layout, { slot: 19, typeId: "", label: "", qty: 0 }];
  assert.equal(sheetLegend(withEmpty, () => "").reduce((n, r) => n + r.count, 0), 18);
});

test("the slot planner's palette is the same as the card's", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../../src/components/slot-plan-panel.tsx", import.meta.url), "utf8");
  const m = src.match(/const TONES = (\[[^\]]*\]);/);
  assert.ok(m, "TONES array found");
  assert.deepEqual(JSON.parse(m![1]), SHEET_TONES);
});
