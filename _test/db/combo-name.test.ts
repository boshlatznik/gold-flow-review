// שם של פקע מאוחדת (בעלים 2.11.2026, COMB/0026: "שיניתי שם אך השם לא נקלט"): שם שהוקלד נשאר, גם אחרי שיבוץ מקומות וכשחלק יוצא מהאיחוד.
// שם אוטומטי ממשיך להתעדכן, ואפשר לשנות שם גם אחרי האיחוד, במסך השחרור.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

async function plant() {
  const uid = `cn-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  return must(await api.bootstrap({ plantName: "מפעל שם" }));
}
const order = async (itemCode: string, qty = 2000, dueDate = "2026-12-01") => {
  const jobNo = String(800000 + Math.floor(Math.random() * 99999));
  return { id: must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח שם", itemCode, description: `קופסה ${itemCode}`, qty, gross: qty, dueDate })).id, jobNo };
};
const shownOnRelease = async (woId: string) => must(await api.listRelease()).find((row) => row.id === woId)?.description;

test("a typed combination name stays (owner 2.11, COMB/0026): after the slot plan and when a part leaves; an automatic name keeps following the parts", async () => {
  await plant();
  const [a, b, c] = [await order("TOP-1"), await order("BOTTOM-1"), await order("SIDE-1")];
  const typed = must(await api.mergeOrders({ name: "קופסה לבנה מכסה ותחתית", parts: [a, b, c].map((p) => ({ orderId: p!.id, qty: 2000, ups: 1 })) }));
  assert.equal(typed.name, "קופסה לבנה מכסה ותחתית");
  assert.equal(await shownOnRelease(typed.id), "קופסה לבנה מכסה ותחתית");

  // "שובץ לפי מקומות" (המצב במסך של הבעלים)
  must(await api.applySlotPlan({ woId: typed.id, slots: 6, oneLayout: true }));
  assert.equal(await shownOnRelease(typed.id), "קופסה לבנה מכסה ותחתית", "the slot plan keeps the typed name");

  // חלק יוצא מהאיחוד
  const left = must(await api.leaveCombo(c!.id));
  assert.equal(left.name, "קופסה לבנה מכסה ותחתית", "a part leaving keeps the typed name");
  assert.equal(await shownOnRelease(typed.id), "קופסה לבנה מכסה ותחתית");

  // שם אוטומטי: ממשיך להתעדכן לפי החלקים
  const [d, e, f] = [await order("PAC-1"), await order("PAC-2"), await order("PAC-3")];
  const auto = must(await api.mergeOrders({ name: "", parts: [d, e, f].map((p) => ({ orderId: p!.id, qty: 2000, ups: 1 })) }));
  assert.match(auto.name, /מעורב/);
  must(await api.applySlotPlan({ woId: auto.id, slots: 6, oneLayout: true }));
  assert.equal(await shownOnRelease(auto.id), auto.name, "still the automatic name");
  // תאריך קרוב מ־20 ימי עבודה עולה לתאריך המינימום (notBeforeDue): תאריכים רחוקים, שיישארו שלושה גם בעוד שנה
  const [g, h, i] = [await order("SAME-1", 2000, "2036-12-01"), await order("SAME-1", 2000, "2036-12-02"), await order("SAME-1", 2000, "2036-12-03")];
  const dates = must(await api.mergeOrders({ name: "", parts: [g, h, i].map((p) => ({ orderId: p!.id, qty: 2000, ups: 1 })) }));
  assert.match(dates.name, /3 תאריכים/);
  const shorter = must(await api.leaveCombo(i!.id));
  assert.match(shorter.name, /2 תאריכים/, "an automatic name follows the parts");
});

test("renaming a combination on the release screen (owner 2.11): the name is saved, logged and stays; empty goes back to the automatic name; two-sided side B follows", async () => {
  await plant();
  const [a, b] = [await order("REN-1"), await order("REN-2")];
  const merged = must(await api.mergeOrders({ name: "", parts: [a, b].map((p) => ({ orderId: p!.id, qty: 2000, ups: 1 })) }));
  const auto = merged.name;
  must(await api.renameCombo({ woId: merged.id, name: "שם חדש למארז" }));
  assert.equal(await shownOnRelease(merged.id), "שם חדש למארז");
  const moves = (await raw(`select summary from movements where work_order_id = $1 and kind = 'combo'`, [merged.id])) as { summary: string }[];
  assert.ok(moves.some((m) => m.summary.includes("שם חדש למארז")), "in the movements");
  must(await api.applySlotPlan({ woId: merged.id, slots: 4, oneLayout: true }));
  assert.equal(await shownOnRelease(merged.id), "שם חדש למארז", "stays after the slot plan");
  must(await api.renameCombo({ woId: merged.id, name: "" }));
  assert.equal(await shownOnRelease(merged.id), auto, "empty: back to the automatic name");

  const [c, d] = [await order("TWO-1"), await order("TWO-2")];
  const two = must(await api.mergeOrders({ name: "", twoSided: true, parts: [c, d].map((p) => ({ orderId: p!.id, qty: 2000, ups: 1 })) }));
  must(await api.renameCombo({ woId: two.id, name: "מארז דו צדדי" }));
  const side = (await raw(`select o.description from work_orders w join orders o on o.id = w.order_id where w.wo_no = $1`, [two.sides!.b]))[0] as { description: string };
  assert.match(side.description, /^מארז דו צדדי/);
  assert.equal((await api.renameCombo({ woId: a!.id, name: "לא איחוד" })).ok, false, "only a combination");
});

test("release set tables show each job's own description and details (the owner 15.12: \"צריך לראות פרטים של הפקע בעמודות מסודרות\")", async () => {
  await plant();
  const [a, b] = [await order("DESC-1"), await order("DESC-2")];
  await raw(`update orders set lot = 'מכסה · לכה' where id = $1`, [a.id]);
  const merged = must(await api.mergeOrders({ name: "", parts: [a, b].map((p) => ({ orderId: p!.id, qty: 2000, ups: 1 })) }));
  const row = must(await api.listRelease()).find((r) => r.id === merged.id)!;
  const byItem = new Map((row.parts ?? []).map((p) => [p.item, p]));
  assert.equal(byItem.get("DESC-1")?.description, "קופסה DESC-1", "the line's own description, not the combination's name");
  assert.equal(byItem.get("DESC-2")?.description, "קופסה DESC-2");
  assert.equal(byItem.get("DESC-1")?.details, "מכסה · לכה", "details = the line's own lot");
  assert.equal(byItem.get("DESC-2")?.details ?? "", "");
});
