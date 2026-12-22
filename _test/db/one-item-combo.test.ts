// יח׳ במבלט בפקע מאוחדת של פריט אחד (COMB/0010: 245448–245452, חמש פעמים PAC16002-D2, חמישה תאריכים).
// יח׳ במבלט לא תלויות במספר השורות: בהעתקה — מהמקור (180924C: 2), בלי העתקה — ריק עד שקובעים.
// גיליונות = כמות כוללת ÷ יח׳ במבלט (5000 ÷ 2 = 2500). כמה סוגים — שיבוץ כמו היום; סטים — שינוי בסט אחד לא שובר את האחרים.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { comboForUnits, oneItem } from "@/lib/mes/rules/release-qty";
import { releaseIssues } from "@/lib/mes/rules/release-issues";
import { unitsOut } from "@/lib/mes/rules/combo-out";
import { planBySlots, setLayoutSheets, addSlots, autoSlot } from "@/lib/mes/rules/slot-plan";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const DATES = ["2026-11-02", "2027-01-02", "2027-04-02", "2027-06-02", "2027-09-02"];

/** מספרי פקע לבדיקה: נקודת התחלה אקראית, ומשם אחד אחרי השני — בלי התנגשות בתוך הקובץ */
let nextJob = 650000 + Math.floor(Math.random() * 50000);

async function plant() {
  const uid = `oi-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל פריט אחד" }));
  const tag = String(Math.floor(Math.random() * 99999));
  const order = async (itemCode: string, qty: number, dueDate = "2026-12-01", details = "") => {
    // מונה ולא מספר אקראי לכל הזמנה: בבדיקה עם 15 הזמנות במפעל אחד שני מספרים אקראיים מתוך 100,000 נפלו על אותו מספר, והפתיחה סורבה
    // בצדק ("מספר הפקע כבר קיים במפעל"; CI של #174, 25.11)
    const jobNo = String(nextJob++);
    return must(await api.createOrder({ jobNo, orderNo: "UDO2602265", customer: "לקוח ט", itemCode, description: `${itemCode} - מבלט: DGLW6583`, details, qty, gross: qty, dueDate } as never)).id;
  };
  /** המקור (כמו 180924C): פקע משוחררת עם 2 יח׳ במבלט */
  const source = async (itemCode: string, perSheet: number) => {
    const orderId = await order(itemCode, 2200);
    const { id } = must(await api.advanceOrder({ orderId, qty: 2200, gross: 2200 }));
    must(await api.saveRoute({ woId: id, centers: ["paper", "print", "die", "glue"] }));
    must(await api.saveReleaseLine({ woId: id, qty: Math.ceil(2200 / perSheet), perSheet, cut: 1 }));
    must(await api.releaseWork([id]));
    return id;
  };
  /** חמש הזמנות של אותו מק״ט, 1000 כל אחת, חמישה תאריכים */
  const five = async (itemCode: string) => Promise.all(DATES.map((d) => order(itemCode, 1000, d)));
  const line = async (woId: string) => must(await api.listRelease()).find((l) => l.id === woId)!;
  return { tag, order, source, five, line };
}

test("rule: five rows of the same item are one item — any units per sheet, sheets = total ÷ units (5000 ÷ 2 = 2500), each row keeps its quantity", () => {
  const parts = DATES.map((d) => ({ label: d, ordered: 1000, ups: 1, item: "PAC16002-D2" }));
  assert.equal(oneItem(parts), true);
  assert.equal(oneItem([...parts.slice(0, 2), { label: "x", ordered: 1, ups: 1, item: "OTHER" }]), false);
  const r = comboForUnits(parts, 2, 0);
  assert.ok(r.ok);
  assert.equal(r.sheets, 2500);
  assert.deepEqual(r.produced, [1000, 1000, 1000, 1000, 1000]);
  assert.deepEqual(r.ups, [0, 0, 0, 0, 0], "no places per row");
  // לא מתחלק — העודף על השורה האחרונה
  const odd = comboForUnits(parts, 3, 0);
  assert.ok(odd.ok);
  assert.equal(odd.sheets, 1667);
  assert.equal(odd.produced.reduce((a, b) => a + b, 0), 1667 * 3);
  // שני סוגים — כמו היום: כפולה של ההרכב
  assert.equal(comboForUnits([{ label: "a", ordered: 100, ups: 1, item: "A" }, { label: "b", ordered: 100, ups: 1, item: "B" }], 3, 0).ok, false);
});

test("merge without copy: five rows of PAC16002-D2 do not become 5 per sheet — the field is empty, release is blocked until it is set; set to 2 → 2500 sheets", async () => {
  const p = await plant();
  const item = `PAC16002-D2-${p.tag}`;
  const rows = await p.five(item);
  const combo = must(await api.mergeOrders({ name: "", parts: rows.map((orderId) => ({ orderId, qty: 1000, ups: 1 })) }));
  assert.equal(combo.ups, 0, "not set — not the number of rows");
  const l = await p.line(combo.id);
  assert.equal(l.perSheet, 0, "the field is empty");
  assert.equal(l.unitsOpen, true);
  assert.deepEqual(
    releaseIssues(l, { qty: String(l.qty), perSheet: "", cut: "1" }, false).filter((i) => i.level === "block").map((i) => i.kind),
    ["noUnits", "noRoute"],
  );
  const parts = (await raw(`select ups from wo_parts where parent_wo_id = $1`, [combo.id])) as { ups: number }[];
  assert.deepEqual(parts.map((x) => Number(x.ups)), [0, 0, 0, 0, 0], "no places per row");
  // אין שיבוץ מקומות לפריט אחד — גם לא מהשרת
  const slots = await api.applySlotPlan({ woId: combo.id, slots: 10 });
  assert.equal(slots.ok, false);
  assert.match((slots as { error: string }).error, /אין שיבוץ מקומות/);
  must(await api.saveRoute({ woId: combo.id, centers: ["paper", "print", "die", "glue"] }));
  const refused = await api.releaseWork([combo.id]);
  assert.equal(refused.ok, false);
  assert.match((refused as { error: string }).error, /יח׳ במבלט עוד לא נקבעו/);
  // קובעים 2 בשורת השחרור
  must(await api.saveReleaseLine({ woId: combo.id, qty: 1, perSheet: 2, cut: 1 }));
  const set = await p.line(combo.id);
  assert.deepEqual([set.perSheet, set.qty, set.unitsOpen], [2, 2500, false], "5000 ÷ 2 = 2500 sheets");
  const qtys = (await raw(`select qty from wo_parts where parent_wo_id = $1`, [combo.id])) as { qty: number }[];
  assert.deepEqual(qtys.map((x) => Number(x.qty)), [1000, 1000, 1000, 1000, 1000]);
  must(await api.releaseWork([combo.id]));
});

test("copy from the source (like 180924C, 2 per sheet) into the five-date combination: 2 per sheet and 2500 sheets — when merging, and into an existing combination that was made with 5", async () => {
  const p = await plant();
  const item = `PAC16002-D2-${p.tag}`;
  const src = await p.source(`${item}C`, 2);
  // באיחוד, עם "העתק מפקע"
  const rows = await p.five(item);
  const combo = must(await api.mergeOrders({ name: "", sourceWoId: src, parts: rows.map((orderId) => ({ orderId, qty: 1000, ups: 1 })) }));
  const l = await p.line(combo.id);
  assert.deepEqual([l.perSheet, l.qty, l.unitsOpen], [2, 2500, false]);
  assert.deepEqual([combo.ups, combo.sheets], [2, 2500], "the merge result says 2 per sheet, 2500 sheets");

  // איחוד קיים שנוצר לפני התיקון (5 = חמש שורות, מקום אחד לכל שורה) — העתקה מהמקור מתקנת ל־2
  // מק״ט עד 20 תווים (חשבשבת; ההזמנה בודקת מאז תוכנית C): PAC16002-D2-<עד 5 ספרות>-O
  const old = await p.five(`${item}-O`);
  const made = must(await api.mergeOrders({ name: "", parts: old.map((orderId) => ({ orderId, qty: 1000, ups: 1 })) }));
  await raw(`update wo_parts set ups = 1 where parent_wo_id = $1`, [made.id]);
  await raw(`update work_orders set sheet_ups = 5, qty = 1000, units_open = false where id = $1`, [made.id]);
  assert.equal((await p.line(made.id)).perSheet, 5, "as COMB/0010 looks today");
  must(await api.applySharedProcess({ woIds: [made.id], mode: "job", sourceWoId: src } as never));
  const fixed = await p.line(made.id);
  assert.deepEqual([fixed.perSheet, fixed.qty], [2, 2500], "5000 ÷ 2");

  // נקבע ידנית (3) — העתקה לא דורסת
  must(await api.saveReleaseLine({ woId: made.id, qty: 1, perSheet: 3, cut: 1 }));
  must(await api.applySharedProcess({ woIds: [made.id], mode: "job", sourceWoId: src } as never));
  assert.equal((await p.line(made.id)).perSheet, 3, "what the user set stays");
});

test("same item code, different details (owner 18.11, COMB/0027: 1003321 'חבק' + 1003322 'מגירה', both Dot166270, came out 5,189 / 5,811): two products — places per row at merging, and 2,750 sheets cut in two give 5,500 each; dates and the order source don't split one item", async () => {
  const part = (details: string) => ({ label: details, ordered: 5000, ups: 0, item: "Dot166270", role: details });
  assert.equal(oneItem([part("חבק"), part("מגירה")]), false, "a sleeve and a drawer are two products");
  assert.equal(oneItem([part("אספקה 1.12"), part("אספקה 15.12")]), true, "dates only — one item");
  assert.equal(oneItem([part("הזמנת רכש"), part("")]), true, "the order source is not a product");
  assert.equal(oneItem([part("מגירה"), part(" מגירה ")]), true);
  const p = await plant();
  const sleeve = await p.order(`Dot166270-${p.tag}`, 5000, "2026-11-30", "חבק");
  const drawer = await p.order(`Dot166270-${p.tag}`, 5000, "2026-11-30", "מגירה");
  const combo = must(await api.mergeOrders({ name: "", parts: [{ orderId: sleeve, qty: 5000, ups: 2 }, { orderId: drawer, qty: 5000, ups: 2 }] }));
  assert.equal(combo.ups, 4, "2 + 2 places, not one item with the field left open");
  const ups = (await raw(`select ups from wo_parts where parent_wo_id = $1 order by ups`, [combo.id])) as { ups: number }[];
  assert.deepEqual(ups.map((x) => Number(x.ups)), [2, 2]);
  const sheet = { sheetUps: 4, sheetCut: 2, cutDone: true, parts: [{ childQty: 5000, ups: 2, item: "Dot166270", role: "חבק" }, { childQty: 5600, ups: 2, item: "Dot166270", role: "מגירה" }] };
  assert.deepEqual(unitsOut(sheet, 5500, 5500), [5500, 5500], "2,750 sheets × 2 places each, after the cut");
  assert.deepEqual(unitsOut({ ...sheet, parts: sheet.parts.map((x) => ({ ...x, ups: 0 })) }, 5500, 5500), [5000, 5600], "no places on record: what each row holds, never 11,000 split by the orders");
});

test("as the intake saves them (live 1003321/1003322): 'חבק' and 'מגירה' sit in the line's details (orders.lot), and orders.details is only 'הזמנת רכש' on both — still two products", async () => {
  const p = await plant();
  const sleeve = await p.order(`Dot166270-L${p.tag}`, 5000, "2026-11-30", "חבק");
  const drawer = await p.order(`Dot166270-L${p.tag}`, 5000, "2026-11-30", "מגירה");
  await raw(`update orders set details = 'הזמנת רכש' where id in ($1, $2)`, [sleeve, drawer]);
  const combo = must(await api.mergeOrders({ name: "", parts: [{ orderId: sleeve, qty: 5000, ups: 2 }, { orderId: drawer, qty: 5000, ups: 2 }] }));
  assert.equal(combo.ups, 4, "the line's details tell them apart, not the order's summary");
  const ups = (await raw(`select ups from wo_parts where parent_wo_id = $1 order by ups`, [combo.id])) as { ups: number }[];
  assert.deepEqual(ups.map((x) => Number(x.ups)), [2, 2]);
});

test("different items: as today — places per row from the merge dialog", async () => {
  const p = await plant();
  const a = await p.order(`LID-${p.tag}`, 2000);
  const b = await p.order(`BASE-${p.tag}`, 1000);
  const combo = must(await api.mergeOrders({ name: "", parts: [{ orderId: a, qty: 2000, ups: 2 }, { orderId: b, qty: 1000, ups: 1 }] }));
  const l = await p.line(combo.id);
  assert.deepEqual([l.perSheet, l.qty, l.unitsOpen], [3, 1000, false]);
});

test("sets: a ratio that does not fit one sheet splits into sets; changing the sheets of one set changes only it", () => {
  const jobs = [
    { label: "A", qty: 12000 },
    { label: "B", qty: 11000 },
    { label: "C", qty: 900 },
    { label: "D", qty: 800 },
    { label: "E", qty: 300 },
  ];
  const plan = planBySlots(jobs, 8)!;
  assert.ok(plan.layouts.length > 1, `expected sets, got ${plan.layouts.length}`);
  const before = plan.layouts.map((l) => l.sheets);
  const rowsBefore = plan.rows.map((r) => ({ ...r }));
  const changed = setLayoutSheets(plan, { 2: before[1]! + 100 });
  assert.ok(typeof changed !== "string");
  assert.equal(changed.layouts[1]!.sheets, before[1]! + 100);
  changed.layouts.forEach((l, i) => i !== 1 && assert.equal(l.sheets, before[i], `set ${i + 1} unchanged`));
  changed.rows.forEach((r, i) => {
    if (r.layout !== 2) assert.deepEqual(r, rowsBefore[i], `${r.label} untouched`);
    else assert.equal(r.produced, r.slots * (before[1]! + 100));
  });
  assert.equal(changed.totalSheets, plan.totalSheets + 100);
  // מקום נוסף בסט אחד ואז גיליונות בסט אחר — שניהם נשמרים
  const firstRow = plan.rows.find((r) => r.layout === 1 && plan.layouts[0]!.empty > 0);
  if (firstRow) {
    const more = addSlots(plan, { [firstRow.label]: 1 });
    assert.ok(typeof more !== "string");
    const both = setLayoutSheets(more, { 2: 50 });
    assert.ok(typeof both !== "string");
    assert.equal(both.rows.find((r) => r.label === firstRow.label)!.slots, firstRow.slots + 1);
    assert.equal(both.layouts[1]!.sheets, 50);
  }
  assert.equal(typeof setLayoutSheets(plan, { 1: -3 }), "string");
});

test("243606-like: nine different items copied from an old sheet with 4 places — 4 per sheet (not 9, the number of rows); release is blocked until the jobs are placed in sets; after the slot plan it releases", async () => {
  const p = await plant();
  // המקור: גיליון עם 4 מקומות (כמו 185857C בישנה, יח.לגיליון 4)
  const srcRows = await Promise.all([1, 2, 3, 4].map((i) => p.order(`SET1-${i}-${p.tag}`, 1000)));
  const src = must(await api.mergeOrders({ name: "", parts: srcRows.map((orderId) => ({ orderId, qty: 1000, ups: 1 })) }));
  must(await api.saveRoute({ woId: src.id, centers: ["paper", "print", "die", "glue"] }));
  assert.equal((await p.line(src.id)).perSheet, 4);
  must(await api.releaseWork([src.id]));
  // תשעה סוגים שונים (Geneo), העתקה מהמקור
  const qtys = [4000, 8000, 2000, 8000, 2000, 8000, 4000, 2000, 2000];
  const rows = await Promise.all(qtys.map((q, i) => p.order(`2150${i}-${p.tag}`, q)));
  const combo = must(await api.mergeOrders({ name: "", sourceWoId: src.id, parts: rows.map((orderId, i) => ({ orderId, qty: qtys[i]!, ups: 1 })) }));
  const l = await p.line(combo.id);
  assert.equal(l.perSheet + l.emptySlots, 4, "4 places as in the source — not 9");
  const kinds = releaseIssues(l, { qty: String(l.qty), perSheet: String(l.perSheet), cut: "1" }, false).map((i) => i.kind);
  assert.ok(kinds.includes("needsSets"), kinds.join(","));
  const refused = await api.releaseWork([combo.id]);
  assert.equal(refused.ok, false);
  assert.match((refused as { error: string }).error, /משבצים לסטים/);
  // שיבוץ לפי 4 מקומות: סטים
  const plan = must(await api.applySlotPlan({ woId: combo.id, slots: 4 }));
  assert.ok(plan.plan.layouts.length > 1, "nine jobs on 4 places — more than one set");
  assert.ok(plan.plan.layouts.every((lay) => lay.used <= 4));
});

test("the option picked on the screen is what the server applies: the three sets marked by hand become three runs", async () => {
  const p = await plant();
  const qtys = [4000, 8000, 2000, 8000, 2000, 8000, 4000, 2000, 2000];
  const ids = await Promise.all(qtys.map((q, i) => p.order(`G${i}-${p.tag}`, q)));
  const combo = must(await api.mergeOrders({ name: "", parts: ids.map((orderId, i) => ({ orderId, qty: qtys[i]!, ups: 1 })) }));
  const nos = ((await raw(`select o.id, o.job_no from orders o where o.id = any($1)`, [ids])) as { id: string; job_no: string }[]);
  const no = (i: number) => nos.find((x) => x.id === ids[i])!.job_no;
  const groups = [[no(0), no(5), no(6)], [no(1), no(3)], [no(2), no(4), no(7), no(8)]];
  const res = must(await api.applySlotPlan({ woId: combo.id, slots: 4, groups }));
  assert.equal(res.plan.totalSheets, 10000);
  assert.deepEqual(res.plan.layouts.map((l) => l.sheets), [4000, 4000, 2000]);
  const sets = res.plan.layouts.map((_, li) => res.plan.rows.filter((r) => r.layout === li + 1).map((r) => r.label).sort());
  assert.deepEqual(sets.map((s) => s.join("+")).sort(), groups.map((g) => [...g].sort().join("+")).sort(), "exactly the chosen sets");
  assert.equal(res.combos.length, 3, "three runs");
});

test("COMB/0050 (owner 15.11: \"הפקע צריכה להיות 7000 גיליון נטו. המערכת הכניסה 14000\"): seven items copied from an old sheet with 8 places, one of them double — 56,000 units on 8 places is 7,000 sheets before the plan, not the big job on one place; one sheet comes out exact, so the release row assigns it by itself and it releases at 8 per sheet", async () => {
  const p = await plant();
  // המקור (כמו 171826C): גיליון עם 8 מקומות
  const srcRows = await Promise.all([1, 2, 3, 4, 5, 6, 7, 8].map((i) => p.order(`TEA-SRC${i}-${p.tag}`, 1000)));
  const src = must(await api.mergeOrders({ name: "", parts: srcRows.map((orderId) => ({ orderId, qty: 1000, ups: 1 })) }));
  must(await api.saveRoute({ woId: src.id, centers: ["paper", "print", "die", "glue"] }));
  must(await api.releaseWork([src.id]));
  const qtys = [7000, 7000, 14000, 7000, 7000, 7000, 7000];
  const rows = await Promise.all(qtys.map((q, i) => p.order(`BXYESH00${i}-${p.tag}`, q)));
  const combo = must(await api.mergeOrders({ name: "", sourceWoId: src.id, parts: rows.map((orderId, i) => ({ orderId, qty: qtys[i]!, ups: 1 })) }));
  const l = await p.line(combo.id);
  assert.equal(l.perSheet + l.emptySlots, 8, "8 places as in the source");
  assert.equal(l.qty, 7000, "56,000 on 8 places: 7,000 sheets net — not 14,000");

  // the release row: no real choice — one sheet, 1003335 on two places, nothing over or short
  const auto = autoSlot(l.parts!, l.perSheet + l.emptySlots, l.qty);
  assert.equal(auto.kind, "apply");
  if (auto.kind !== "apply") return;
  assert.equal(auto.plan.totalSheets, 7000);
  assert.equal(auto.plan.layouts.length, 1);
  assert.deepEqual(auto.plan.rows.map((r) => r.slots).sort(), [1, 1, 1, 1, 1, 1, 2]);
  must(await api.applySlotPlan({ woId: combo.id, slots: 8, oneLayout: true, cut: 1, extra: {}, sheets: {}, auto: true } as never));
  const after = await p.line(combo.id);
  assert.equal(after.qty, 7000);
  assert.equal(after.perSheet, 8);
  must(await api.releaseWork([combo.id]));

  // a real choice stays on the screen: 7 jobs where one sheet leaves some over
  const odd = [7000, 7000, 9000, 7000, 7000, 7000, 7000];
  const rows2 = await Promise.all(odd.map((q, i) => p.order(`ODD${i}-${p.tag}`, q)));
  const combo2 = must(await api.mergeOrders({ name: "", sourceWoId: src.id, parts: rows2.map((orderId, i) => ({ orderId, qty: odd[i]!, ups: 1 })) }));
  const l2 = await p.line(combo2.id);
  assert.equal(autoSlot(l2.parts!, l2.perSheet + l2.emptySlots, l2.qty).kind, "panel");
});
