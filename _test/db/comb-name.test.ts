// שם לפקע מאוחדת: שם קצר (מק״ט → שם עבודה → מספר פקע), אותו פריט פעם אחת, "מעורב" רק כשיש כמה פריטים שונים.
import assert from "node:assert/strict";
import { test } from "node:test";
import { combName } from "@/lib/mes/rules/comb-name";

test("comb name: COMB/0006 — one item three times (only delivery dates differ) is the item's short name once", () => {
  const row = (jobNo: string) => ({ itemCode: "PAC11002-A1", jobNo, description: "GENERIC PACKAGE,COM MODULE" });
  assert.equal(combName([row("190437"), row("190438"), row("190439")]), "PAC11002-A1");
});

test("comb name: different items say mixed with up to three short names, then a count; no item code falls back to the job number", () => {
  assert.equal(combName([{ itemCode: "880137" }, { itemCode: "880138" }]), "מעורב · 880137 · 880138");
  assert.equal(combName([{ itemCode: "A" }, { itemCode: "—", jobName: "מכסה" }, { itemCode: "", jobNo: "191480" }]), "מעורב · A · מכסה · 191480");
  assert.equal(combName([{ itemCode: "A" }, { itemCode: "B" }, { itemCode: "C" }, { itemCode: "D" }, { itemCode: "a" }]), "מעורב · 4 פריטים");
});

test("COMB/0010: same item PAC16002-D2, die DGLW6583 in the description, five due dates → 'COMB/0010 · DGLW6583 · 5 תאריכים'; the die is never taken from the item code", () => {
  const dates = ["2026-11-02", "2027-01-02", "2027-04-02", "2027-06-02", "2027-09-02"];
  const parts = dates.map((dueDate, i) => ({ itemCode: "PAC16002-D2", jobNo: String(245448 + i), description: "PAC STAGE, V1210\\V1040\\US10,WHITE - מבלט: DGLW6583", dueDate }));
  assert.equal(combName(parts, "COMB/0010"), "COMB/0010 · DGLW6583 · 5 תאריכים");
  // מבלט מהמאפיין קודם לתיאור; "DOT" שלפני המספר לא נכנס
  assert.equal(combName(parts.map((p) => ({ ...p, dot: "DOT159039" })), "COMB/0011"), "COMB/0011 · 159039 · 5 תאריכים");
  // כמה סוגים עם אותו מבלט
  const mixed = [
    { itemCode: "21500119", description: "Dot159039 - Geneo Balance", dueDate: "2026-11-02" },
    { itemCode: "21500191", description: "Dot159039 - Geneo Revive", dueDate: "2026-11-02" },
  ];
  assert.equal(combName(mixed, "COMB/0012"), "COMB/0012 · מעורב · Geneo 159039");
  // בלי מבלט: רק המק״ט ומספר התאריכים, או "מעורב"
  assert.equal(combName([{ itemCode: "X", dueDate: "2026-11-02" }, { itemCode: "X", dueDate: "2026-12-02" }], "COMB/0013"), "COMB/0013 · 2 תאריכים");
  assert.equal(combName([{ itemCode: "X" }, { itemCode: "Y" }], "COMB/0014"), "COMB/0014 · מעורב");
  // מק״ט שנראה כמו מבלט לא נחשב מבלט
  assert.equal(combName([{ itemCode: "DOT68997", dueDate: "2026-11-02" }, { itemCode: "DOT68997", dueDate: "2026-11-09" }], "COMB/0015"), "COMB/0015 · 2 תאריכים");
});

test("the name rules (owner 5.11, BOX1635 ×4: 'השם צריך להיות החלק המשותף ... ולפניו המילה מעורב'): mixed, then what all descriptions share, then the die", () => {
  const box = (jobNo: string) => ({ itemCode: "BOX1635", jobNo, description: "מגש 2 שורות - מבלט: AKK160497", dueDate: "2026-12-02" });
  // המקרה של הבעלים: אותו פריט, אותו תיאור, אותו תאריך
  assert.equal(combName([box("1003341"), box("1003342"), box("1003343"), box("1003344")], "COMB/0037"), "COMB/0037 · מעורב · מגש 2 שורות AKK160497");
  // פריטים שונים: המילים המשותפות מתחילת התיאור
  const mixed = (itemCode: string, description: string) => ({ itemCode, description, dueDate: "2026-12-02" });
  assert.equal(combName([mixed("A", "מגש 2 שורות לבן - מבלט: AKK160497"), mixed("B", "מגש 2 שורות שחור - מבלט: AKK160497")], "COMB/0040"), "COMB/0040 · מעורב · מגש 2 שורות AKK160497");
  assert.equal(combName([mixed("A", "PAC STAGE, V1210"), mixed("B", "PAC STAGE, V1040")], "COMB/0041"), "COMB/0041 · מעורב · PAC STAGE");
  // בלי חלק משותף: המבלט, או רק "מעורב". מבלטים שונים: בלי מבלט
  assert.equal(combName([mixed("A", "מכסה - מבלט: AKK160497"), mixed("B", "תחתית - מבלט: AKK160497")], "COMB/0042"), "COMB/0042 · מעורב · AKK160497");
  assert.equal(combName([mixed("A", "מכסה"), mixed("B", "תחתית")], "COMB/0043"), "COMB/0043 · מעורב");
  assert.equal(combName([mixed("A", "מגש לבן - מבלט: AKK160497"), mixed("B", "מגש שחור - מבלט: AKK160469")], "COMB/0044"), "COMB/0044 · מעורב · מגש");
  // מספר לבד הוא לא חלק משותף
  assert.equal(combName([mixed("A", "2 שורות"), mixed("B", "2 טורים")], "COMB/0045"), "COMB/0045 · מעורב");
  // ארוך: עד סוף מילה, עד 40 תווים
  const long = "קופסה גדולה מאוד מאוד מאוד עם חלון ומכסה ועוד מילים רבות";
  assert.equal(combName([mixed("A", long), mixed("B", long)], "COMB/0046"), "COMB/0046 · מעורב · קופסה גדולה מאוד מאוד מאוד עם חלון ומכסה");
  // אותו פריט בלי תיאור: שם הפריט
  assert.equal(combName([{ itemCode: "X", dueDate: "2026-12-02" }, { itemCode: "X", dueDate: "2026-12-02" }], "COMB/0047"), "COMB/0047 · מעורב · X");
  // אותו פריט בכמה תאריכים נשאר כמו שהיה
  assert.equal(combName([box("1"), { ...box("2"), dueDate: "2026-12-09" }], "COMB/0048"), "COMB/0048 · AKK160497 · 2 תאריכים");
  // חלק אחד הוא לא איחוד
  assert.equal(combName([box("1")], "COMB/0049"), "COMB/0049 · AKK160497");
});

test("opening a combination names it with the real combination code: five jobs of PAC16002-D2, die DGLW6583, five dates", async () => {
  const { raw, asUser } = await import("@/lib/db");
  const api = await import("@/lib/mes/api");
  const must = <T,>(r: { ok: true; data: T } | { ok: false; error: string }): T => {
    if (!r.ok) throw new Error(r.error);
    return r.data;
  };
  const uid = `cn-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל שם קומבינציה" }));
  const dates = ["2026-11-02", "2027-01-02", "2027-04-02", "2027-06-02", "2027-09-02"];
  const parts = [];
  for (const dueDate of dates) {
    const jobNo = String(245000 + Math.floor(Math.random() * 99999));
    const { id } = must(await api.createOrder({ jobNo, orderNo: "UDO2602265", customer: "לקוח ט", itemCode: "PAC16002-D2", description: "PAC STAGE, V1210\\V1040\\US10,WHITE - מבלט: DGLW6583", qty: 1000, gross: 1000, dueDate }));
    await raw(`update orders set due_date = $2 where id = $1`, [id, dueDate]);
    parts.push({ orderId: id, qty: 1000, ups: 1 });
  }
  const c = must(await api.mergeOrders({ name: "", parts }));
  const item = (await raw(`select description from items where item_code = $1 and plant_id = (select plant_id from work_orders where id = $2)`, [c.code, c.id]))[0] as { description: string };
  assert.match(c.code, /^COMB\/\d{4}$/, "the combination code stays");
  assert.equal(item.description, `${c.code} · DGLW6583 · 5 תאריכים`);
});
