// שיבוץ פקע מאוחדת לפי מקומות: לפי היחס בין הכמויות, לא שווה בשווה. COMB/0006: 8 פקעות, 30,000 יחידות, 40 מקומות.
import assert from "node:assert/strict";
import { test } from "node:test";
import { addSlots, autoSlot, onlyRealPlan, planBySlots, singleLayout } from "@/lib/mes/rules/slot-plan";

const COMB_0006 = [
  { label: "245141", qty: 10000 },
  { label: "245142", qty: 10000 },
  { label: "245143", qty: 3000 },
  { label: "245144", qty: 2000 },
  { label: "245145", qty: 500 },
  { label: "245146", qty: 3000 },
  { label: "245147", qty: 500 },
  { label: "245148", qty: 1000 },
];

test("COMB/0006: slots by ratio over the fewest sheets — every job gets exactly its quantity, no uniform number", () => {
  const plan = planBySlots(COMB_0006, 40)!;
  assert.ok(plan);
  assert.equal(plan.lowerBound, 750, "30,000 ÷ 40");
  assert.equal(plan.totalSheets, 750, "the fewest possible sheets");
  // מה שיוצא מכל פקע שווה לכמות שלה
  for (const row of plan.rows) assert.equal(row.produced, row.qty, `${row.label}: ${row.slots} slots × ${row.sheets} sheets`);
  assert.equal(plan.excess, 0);
  // לא מספר אחיד לכל השמונה
  assert.ok(new Set(plan.rows.map((r) => r.produced)).size > 1);
  assert.ok(new Set(plan.rows.map((r) => r.slots)).size > 1);
  // היחס לא נכנס בגיליון אחד (20:20:6:6:4:1:1:2 = 60 > 40) — שתי פריסות, כל אחת מלאה
  assert.equal(plan.layouts.length, 2);
  for (const lay of plan.layouts) assert.ok(lay.used <= 40);
  for (const lay of plan.layouts) assert.equal(lay.empty, 0, "full sheets");
  // כל פקע תופסת מקומות לפי הכמות שלה בפריסה שלה (גדולה יותר — יותר מקומות×גיליונות)
  const r = Object.fromEntries(plan.rows.map((x) => [x.label, x]));
  assert.ok(r["245145"]!.slots < r["245143"]!.slots || r["245145"]!.sheets < r["245143"]!.sheets);
});

test("one layout when it fits; remainder shown, never less than ordered; order quantity unchanged", () => {
  const one = singleLayout([10000, 10000, 3000, 3000, 2000, 500, 500, 1000], 40)!;
  assert.equal(one.sheets, 834, "a single layout needs 834 sheets for all eight");
  const plan = planBySlots([{ label: "a", qty: 3000 }, { label: "b", qty: 1000 }], 8)!;
  assert.equal(plan.layouts.length, 1);
  assert.equal(plan.totalSheets, 500);
  assert.deepEqual(plan.rows.map((r) => [r.slots, r.produced, r.excess]), [[6, 3000, 0], [2, 1000, 0]]);
  const odd = planBySlots([{ label: "a", qty: 1000 }, { label: "b", qty: 333 }], 4)!;
  for (const r of odd.rows) assert.ok(r.produced >= r.qty && r.excess === r.produced - r.qty);
  assert.equal(odd.rows[1]!.qty, 333, "the order quantity is not changed");
});

test("addSlots: an empty slot given to a chosen job fills the sheet; never more than the empty slots", () => {
  const one = planBySlots(COMB_0006, 40, 1)!;
  assert.equal(one.layouts[0]!.empty, 1);
  const full = addSlots(one, { "245145": 1 });
  assert.ok(typeof full !== "string");
  assert.equal(full.layouts[0]!.used, 40);
  assert.equal(full.layouts[0]!.empty, 0);
  const r = full.rows.find((x) => x.label === "245145")!;
  const before = one.rows.find((x) => x.label === "245145")!;
  assert.equal(r.slots, before.slots + 1);
  assert.equal(r.produced, r.slots * r.sheets);
  assert.equal(full.excess, one.excess + r.sheets);
  assert.equal(one.layouts[0]!.empty, 1, "the original plan is not changed");
  assert.equal(typeof addSlots(one, { "245145": 2 }), "string");
});

test("addSlots: minus frees a slot (shortage shown as negative excess), never below one slot per job", () => {
  const one = planBySlots(COMB_0006, 40, 1)!;
  const less = addSlots(one, { "245141": -1 });
  assert.ok(typeof less !== "string");
  const r = less.rows.find((x) => x.label === "245141")!;
  assert.equal(r.slots, 11);
  assert.ok(r.excess < 0, "short of the order");
  assert.equal(less.layouts[0]!.empty, 2);
  // מקום שפונה אפשר לתת לפקע אחרת
  const moved = addSlots(one, { "245141": -1, "245145": 2 });
  assert.ok(typeof moved !== "string");
  assert.equal(moved.layouts[0]!.used, 40);
  assert.equal(typeof addSlots(one, { "245145": -1 }), "string", "at least one slot");
});

test("addSlots: the click order does not matter — +1, +1, −1 on a 39/40 sheet gives 40 used", () => {
  const one = planBySlots(COMB_0006, 40, 1)!;
  const r = addSlots(one, { "245141": 1, "245142": 1, "245148": -1 });
  assert.ok(typeof r !== "string", String(r));
  assert.equal(r.layouts[0]!.used, 40);
  assert.equal(r.layouts[0]!.empty, 0);
  assert.equal(r.rows.find((x) => x.label === "245141")!.slots, 13);
  assert.equal(r.rows.find((x) => x.label === "245148")!.slots, 1);
});

test("5335 (nine Geneo jobs, 4 places): every way to split into sets is tried — the split marked by hand (4,000+8,000+4,000 · 8,000+8,000 · 2,000×4) is among the options, 10,000 sheets, no excess, the minimum", async () => {
  const { planOptions, planFromGroups, planGroups } = await import("@/lib/mes/rules/slot-plan");
  const jobs = [["245439", 4000], ["245440", 8000], ["245441", 2000], ["245442", 8000], ["245443", 2000], ["245444", 8000], ["245445", 4000], ["245446", 2000], ["245447", 2000]] as const;
  const parts = jobs.map(([label, qty]) => ({ label, qty }));
  const options = planOptions(parts, 4);
  assert.ok(options.length > 1, "more than one option to choose from");
  assert.equal(options[0]!.totalSheets, 10000);
  assert.equal(options[0]!.excess, 0);
  assert.equal(options[0]!.totalSheets, options[0]!.lowerBound, "the theoretical minimum");
  const sets = (o: (typeof options)[number]) => planGroups(o).map((g) => [...g].sort().join("+")).sort().join(" | ");
  const marked = ["245439+245444+245445", "245440+245442", "245441+245443+245446+245447"].sort().join(" | ");
  assert.ok(options.some((o) => sets(o) === marked), options.map(sets).join("\n"));
  // אותה חלוקה מהמסך — אותה תוכנית בשרת
  const chosen = options.find((o) => sets(o) === marked)!;
  const again = planFromGroups(parts, 4, planGroups(chosen))!;
  assert.deepEqual(again.rows, chosen.rows);
  assert.equal(planFromGroups(parts, 4, [["245439", "245440", "245441", "245442", "245443"]]), null, "five jobs do not fit 4 places / not all jobs");
});

test("30 jobs on 4 and on 8 places: options in well under a second, the best reaches the theoretical minimum when it exists; a fewer-sets option is offered", async () => {
  const { planOptions } = await import("@/lib/mes/rules/slot-plan");
  const sizes = [2000, 4000, 8000, 1000, 3000, 6000];
  const parts = Array.from({ length: 30 }, (_, i) => ({ label: `J${i}`, qty: sizes[(i * 7) % 6]! }));
  for (const slots of [4, 8]) {
    const t0 = performance.now();
    const options = planOptions(parts, slots);
    assert.ok(performance.now() - t0 < 1500, "fast enough for the screen");
    assert.ok(options.length >= 2);
    for (const o of options) {
      assert.ok(o.layouts.every((l) => l.used <= slots));
      assert.ok(o.rows.every((r) => r.produced >= r.qty), "never less than ordered");
    }
    assert.ok(options[0]!.totalSheets <= options[0]!.lowerBound * 1.05, `${options[0]!.totalSheets} vs ${options[0]!.lowerBound}`);
    assert.ok(Math.min(...options.map((o) => o.layouts.length)) < options[0]!.layouts.length || options[0]!.layouts.length === Math.ceil(30 / slots));
  }
});

test("two items with no real choice (owner 4.11, COMB/0028: 'אין צורך כשיש רק שני פריטים ואין אופציות אמיתיות לסטים - צריך לשבץ אוטומטית - ללא מסך השיבוץ')", () => {
  const two = (a: number, b: number) => [{ label: "193087", qty: a }, { label: "193088", qty: b }];
  // התמונה: 2,000 גיליונות בסט אחד מול 2,000 בשני סטים זו לא בחירה
  const same = onlyRealPlan(two(4000, 4000), 4)!;
  assert.deepEqual(same.rows.map((r) => r.slots), [2, 2]);
  assert.equal(same.totalSheets, 2000);
  assert.equal(same.layouts.length, 1);
  // יחס שנכנס בדיוק
  assert.deepEqual(onlyRealPlan(two(6000, 2000), 4)!.rows.map((r) => r.slots), [3, 1]);
  // סטים חוסכים גיליונות: יש מה לבחור, המסך נשאר
  assert.equal(onlyRealPlan(two(4000, 1000), 4), null, "1,250 in two sets against 1,334 in one");
  assert.equal(onlyRealPlan(two(1000, 1000), 5), null, "an empty place: 400 in two sets against 500");
  assert.equal(onlyRealPlan(two(1000, 1000), 3), null);
  // שלושה ומעלה (בעלים 15.11, COMB/0050): לבד רק כשגיליון אחד יוצא בדיוק — 3 × 4,000 על 6 מקומות: 2 לכל אחד, 2,000 גיליונות
  const three = onlyRealPlan([...two(4000, 4000), { label: "193089", qty: 4000 }], 6);
  assert.equal(three?.totalSheets, 2000, "three items, one exact sheet: assigned by itself");
  assert.deepEqual(three?.rows.map((r) => r.slots), [2, 2, 2]);
  assert.equal(onlyRealPlan([...two(4000, 4000), { label: "193089", qty: 3000 }], 6), null, "three items with something over: the screen");
  assert.equal(onlyRealPlan(two(4000, 4000), 1), null, "doesn't fit");
});

test("what the release row does with two items: assigns, leaves it, or asks; a split someone set isn't overwritten", () => {
  const parts = (a: number, b: number, upsA: number, upsB: number) => [{ label: "A", ordered: a, ups: upsA }, { label: "B", ordered: b, ups: upsB }];
  const apply = (r: ReturnType<typeof autoSlot>) => (r.kind === "apply" ? r : assert.fail(`expected apply, got ${r.kind}`));
  assert.equal(apply(autoSlot(parts(4000, 4000, 2, 2), 4)).keepsSplit, true, "already on the row: its sheet count stays");
  assert.deepEqual(apply(autoSlot(parts(4000, 4000, 0, 0), 4)).plan.rows.map((r) => r.slots), [2, 2], "copied places, none set yet");
  const ratio = apply(autoSlot(parts(6000, 2000, 2, 2), 4));
  assert.deepEqual(ratio.plan.rows.map((r) => r.slots), [3, 1], "an even default gives way to the ratio");
  assert.equal(ratio.keepsSplit, false);
  // ברירת המחדל של איחוד: מקום לכל שורה בשני מקומות — לא ידוע כמה יש על הגיליון, אז גם לא נועל שיבוץ
  assert.equal(autoSlot(parts(4000, 4000, 1, 1), 2).kind, "nothing");
  assert.equal(apply(autoSlot(parts(4000, 4000, 1, 1), 4)).keepsSplit, false, "2 empty places on a known sheet");
  // חלוקה לא שווה שהועתקה ממקור: לא נדרסת בשקט
  assert.equal(autoSlot(parts(4000, 4000, 3, 1), 4).kind, "panel");
  assert.equal(apply(autoSlot(parts(6000, 2000, 3, 1), 4)).keepsSplit, true);
  assert.equal(autoSlot(parts(4000, 1000, 2, 2), 4).kind, "panel", "sets save sheets");
  // שווה עם יותר גיליונות ממה שהיא צריכה: הוקלד בשורה, לא ברירת מחדל
  assert.equal(autoSlot(parts(6000, 2000, 2, 2), 4, 3500).kind, "panel");
  assert.equal(apply(autoSlot(parts(6000, 2000, 2, 2), 4, 3000)).plan.totalSheets, 2000, "what the even split needs anyway");
  assert.equal(apply(autoSlot(parts(4000, 4000, 2, 2), 4, 2500)).keepsSplit, true, "same places: the typed count goes with it");
});

test("COMB/0066 (owner 25.11: \"המערכת לא הציעה לי אפשרות של שני סטים\"): ten jobs on 13 places — the six fewest-sheet options were all 3 sets; the best 2-set split is offered too, and the first option is still the fewest sheets", async () => {
  const { planOptions } = await import("@/lib/mes/rules/slot-plan");
  const jobs = [["1003555", 20500], ["1003553", 5000], ["1003554", 11000], ["1003548", 30000], ["1003549", 3500], ["1003552", 1000], ["1003550", 4500], ["1003551", 2800], ["1003547", 6500], ["1003556", 8500]] as const;
  const parts = jobs.map(([label, qty]) => ({ label, qty }));
  const options = planOptions(parts, 13);
  assert.ok(options.length <= 6, "still a short list");
  const fewest = Math.min(...options.map((o) => o.totalSheets));
  assert.equal(options[0]!.totalSheets, fewest, "fewest sheets first");
  const two = options.filter((o) => o.layouts.length === 2);
  assert.equal(two.length >= 1, true, options.map((o) => `${o.layouts.length} sets · ${o.totalSheets}`).join("\n"));
  // the best 2-set split there is: the fewest sheets among every 2-set option
  const all = planOptions(parts, 13, { limit: 100000 }).filter((o) => o.layouts.length === 2);
  assert.equal(two[0]!.totalSheets, Math.min(...all.map((o) => o.totalSheets)), "the 2-set option offered is the best one");
  // the list stays in sheet order
  assert.deepEqual(options.map((o) => o.totalSheets), [...options.map((o) => o.totalSheets)].sort((a, b) => a - b));
  // one place for the pick of the release row: still the fewest sheets
  const { planBySlots } = await import("@/lib/mes/rules/slot-plan");
  assert.equal(planBySlots(parts, 13)!.totalSheets, fewest);
});
