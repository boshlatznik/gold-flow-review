// "קשרים" בכרטיס הפקע (בעלים 15.11, 1003350: "מה זה הבלאגן הזה???? מלא מלל שלא רלוונטי"):
// אותן פקעות הופיעו בשני מקטעים, ועל כל שורה חזרו ה"פרטים" של הפקע עצמה. כל פקע פעם אחת, ורק מה שמבדיל אותה.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as pallet from "@/lib/mes/pallet-api";
import { relationGroups } from "@/lib/mes/rules/job-card";
import { giveDots } from "./die-helper.ts";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const jobNo = () => String(670000 + Math.floor(Math.random() * 29999));
const row = async (woNo: string) => (await raw(`select id, qty, status from work_orders where wo_no = $1 order by created_at desc limit 1`, [woNo]))[0] as any;

type Rel = { id: string; woNo: string; qty: number; kind: string; itemCode: string; lot: string };
const rel = (woNo: string, kind: string, qty: number, itemCode: string, lot: string): Rel => ({ id: `id-${woNo}`, woNo, qty, kind, itemCode, lot });
const shown = (g: ReturnType<typeof relationGroups<Rel>>, key: string) => g.groups.find((x) => x.key === key)!.rows;
const nos = (g: ReturnType<typeof relationGroups<Rel>>, key: string) => shown(g, key).map((r) => r.rel.woNo);

test("the owner's card, 1003350: every job once, the job's own details and item code on no row, and the total of the parts on one line", () => {
  const lot = "מידות: אורך 260 רוחב 60 גובה 108 כמות: 2000 יחידות גרפיקה: 3 צבעים כולל מקט 50627";
  const lotB = "מידות: אורך 260 רוחב 60 גובה 50 כמות: 1000 יחידות גרפיקה: 3 צבעים כולל מקט 50628";
  const sheet = "190397C+1003350+1003351/2";
  const self = rel("1003350", "combo-child", 944, "50627", lot);
  const p2 = rel("1003350/2", "combo-child", 0, "50627", lot);
  const p3 = rel("1003350/3", "pallet", 564, "50627", lot);
  const p4 = rel("1003350/4", "pallet", 564, "50627", lot);
  const p5 = rel("1003350/5", "pallet", 1128, "50627", lot);
  const other = rel("1003351", "combo-child", 3200, "50628", lotB);
  const first = rel("190397C", "combo-child", 1508, "52293C", "");
  const s1 = rel(`${sheet}/1`, "combo", 1600, "52293C", "");
  const s2 = rel(`${sheet}/2`, "combo", 1600, "52293C", "");
  const card = {
    kind: "combo-child",
    parent: rel(sheet, "combo", 0, "52293C", ""),
    copiedFrom: null,
    children: [p2, p3, p4, p5],
    siblings: [other, first, s1, s2],
    ownParts: [self, p3, p4, p5],
    parentPallets: [s1, s2],
  };
  // מה שהמסך הראה: 15 שורות, מתוכן 5 פעמיים והפקע עצמה
  assert.equal(1 + card.children.length + card.siblings.length + card.ownParts.length + card.parentPallets.length, 15);

  const g = relationGroups(card, self);
  const all = g.groups.flatMap((x) => x.rows.map((r) => r.rel.woNo));
  assert.equal(new Set(all).size, all.length, "no job twice");
  assert.equal(g.count, 9);
  assert.ok(!all.includes("1003350"), "the card's own job isn't a row");
  assert.deepEqual(nos(g, "children"), ["1003350/2", "1003350/3", "1003350/4", "1003350/5"]);
  assert.deepEqual(nos(g, "ownParts"), [], "its parts are already listed as its sub-jobs");
  assert.deepEqual(nos(g, "siblings"), ["1003351", "190397C", `${sheet}/1`, `${sheet}/2`]);
  assert.deepEqual(nos(g, "parentPallets"), [], "the sheet's pallets are already listed with the sheet's parts");
  assert.deepEqual([g.partsTotal, g.partsHere], [3200, 944], "the total stays, with what is in the job itself");

  // תת־פקעות של אותה הזמנה: בלי הפרטים ובלי המק״ט של הפקע עצמה. הסוג רק למי שאינו משטח
  assert.deepEqual(shown(g, "children").map((r) => [r.lot, r.item]), [[false, false], [false, false], [false, false], [false, false]]);
  assert.deepEqual(shown(g, "children").map((r) => r.kind), [true, false, false, false]);
  // חלקים אחרים בגיליון: המק״ט של כל אחד, הפרטים רק למי שיש לו, והסוג רק למשטחים של הגיליון
  assert.deepEqual(shown(g, "siblings").map((r) => [r.item, r.lot, r.kind]), [[true, true, false], [true, false, false], [true, false, true], [true, false, true]]);
  // האב: "חלק בפקע המאוחדת" כבר אומר שזו קומבינציה
  assert.deepEqual(shown(g, "parent").map((r) => [r.kind, r.item, r.lot]), [[false, true, false]]);
});

test("the first part of a sheet: the sheet and its pallets sit on this job's own order, so they repeat neither its details nor its item code", () => {
  const lot = "מידות: אורך 260 רוחב 60 גובה 108";
  const self = rel("670020", "combo-child", 600, "50627", lot);
  const sheet = rel("670020+670021", "combo", 0, "50627", lot);
  const pal = rel("670020+670021/1", "combo", 400, "50627", lot);
  const other = rel("670021", "combo-child", 300, "50628", "מידות: אורך 260 רוחב 60 גובה 50");
  const g = relationGroups({ kind: "combo-child", parent: sheet, copiedFrom: null, children: [], siblings: [pal, other], ownParts: [], parentPallets: [pal] }, self);
  assert.deepEqual(shown(g, "parent").map((r) => [r.item, r.lot]), [[false, false]]);
  assert.deepEqual(shown(g, "siblings").map((r) => [r.rel.woNo, r.item, r.lot, r.kind]), [["670020+670021/1", false, false, true], ["670021", true, true, false]]);
  assert.equal(g.count, 3);
});

test("a combination's own card: its parts differ in item code and details, so each shows its own, also the first one, whose order the combination sits on", () => {
  const combo = rel("COMB/0031", "combo", 500, "A-1", "Black Box");
  const a = rel("670001", "combo-child", 1000, "A-1", "Black Box");
  const b = rel("670002", "combo-child", 500, "B-1", "White Box");
  const g = relationGroups({ kind: "combo", parent: null, copiedFrom: null, children: [a, b], siblings: [], ownParts: [], parentPallets: [] }, combo);
  assert.deepEqual(shown(g, "children").map((r) => [r.item, r.lot, r.kind]), [[true, true, false], [true, true, false]]);
  assert.deepEqual([g.partsTotal, g.partsHere, g.count], [0, 0, 2]);
  // אותו פריט בכמה תאריכים: אין במה להבדיל, והשורות קצרות
  const same = relationGroups({ kind: "combo", parent: null, copiedFrom: null, children: [a, { ...a, id: "id-x", woNo: "670003" }], siblings: [], ownParts: [], parentPallets: [] }, combo);
  assert.deepEqual(shown(same, "children").map((r) => [r.item, r.lot]), [[false, false], [false, false]]);
});

test("parts that no earlier section listed show under the total, once; the sections go parent, sub-jobs, the rest of the parts, the sheet", () => {
  const lot = "טעם וניל";
  const parent = rel("670010", "combo-child", 300, "A-1", lot);
  const self = rel("670010/2", "pallet", 200, "A-1", lot);
  const sister = rel("670010/3", "pallet", 100, "A-1", lot);
  const deep = rel("670010/3/1", "pallet", 50, "A-1", lot);
  // בכרטיס של משטח אין "כל החלקים" (השרת שולח אותם רק לבן של קומבינציה); כאן הם ניתנים כדי לבדוק את הכלל עצמו
  const g = relationGroups({ kind: "pallet", parent, copiedFrom: null, children: [], siblings: [sister], ownParts: [parent, self, sister, deep], parentPallets: [] }, self);
  assert.deepEqual([nos(g, "parent"), nos(g, "ownParts"), nos(g, "siblings")], [["670010"], ["670010/3", "670010/3/1"], []]);
  assert.deepEqual(shown(g, "parent").map((r) => [r.kind, r.item, r.lot]), [[true, false, false]], "'תת־פקע של' doesn't say what the parent is");
  assert.deepEqual([g.partsTotal, g.partsHere, g.count], [650, 200, 3]);
});

async function plant(name: string) {
  const uid = `jcr-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  return must(await api.bootstrap({ plantName: name }));
}

test("on a real combination whose child left in pallets: what the server sends holds jobs twice, and the card lists each once with nothing dropped", async () => {
  const p = await plant("מפעל קשרים בכרטיס");
  const order = async (qty: number, item: string, lot: string) => {
    const n = jobNo();
    const id = must(await api.createOrder({ jobNo: n, orderNo: `PO-${n}`, customer: "לקוח", itemCode: `${item}-${n}`, description: `מוצר ${item}`, qty, gross: qty, dueDate: "2036-12-01" })).id;
    await raw(`update orders set lot = $2 where id = $1`, [id, lot]);
    return { id, no: n };
  };
  const a = await order(1000, "A", "מידות: אורך 260 רוחב 60 גובה 108");
  const b = await order(500, "B", "מידות: אורך 260 רוחב 60 גובה 50");
  const combo = must(await api.mergeOrders({ name: "קומבו", parts: [{ orderId: a.id, qty: 1000, ups: 2 }, { orderId: b.id, qty: 500, ups: 1 }] }));
  const detail = must(await api.getWo(combo.id));
  must(await api.saveRoute({ woId: combo.id, centers: ["print", "die"], parts: detail.parts.map((part) => ({ id: part.id, after: ["glue"] })) }));
  must(await api.releaseWork([combo.id]));
  must(await api.startSetup({ woId: combo.id, machineId: `${p.plantId}-kba` }));
  must(await api.startRun(combo.id));
  must(await api.finishStep({ woId: combo.id }));
  await giveDots();
  must(await api.startSetup({ woId: combo.id, machineId: `${p.plantId}-bobst` }));
  must(await api.startRun(combo.id));
  // משטח של 200 גיליונות מהשטאנץ: לכל בן תת־פקע בהדבקה. אחריו "קידום יתרה": הבנים עצמם יוצאים עם מה שנשאר
  must(await pallet.createPallet({ woId: combo.id, qty: 200, print: false }));
  must(await api.finishStep({ woId: combo.id }));
  const child = await row(a.no);
  assert.deepEqual([Number(child.qty), child.status], [600, "released"]);
  // הבן בהדבקה מוציא שני משטחים
  const glue = (await raw(`select id from machines where plant_id = $1 and center_id = 'glue' limit 1`, [p.plantId]))[0] as any;
  must(await api.startSetup({ woId: child.id, machineId: glue.id }));
  must(await api.startRun(child.id));
  must(await pallet.createPallet({ woId: child.id, qty: 200, print: false }));
  must(await pallet.createPallet({ woId: child.id, qty: 100, print: false }));

  const card = must(await api.getJobCard(child.id));
  const sent = [...(card.parent ? [card.parent] : []), ...card.children, ...card.siblings, ...card.ownParts, ...card.parentPallets];
  const twice = sent.filter((r, i) => sent.findIndex((x) => x.id === r.id) !== i).map((r) => r.woNo);
  assert.ok(twice.length >= 2, `the lists overlap, as on the owner's screen: ${twice.join(", ")}`);
  assert.ok(card.ownParts.some((r) => r.id === child.id), "and hold the job itself");

  const g = relationGroups(card, { id: card.wo.id, itemCode: card.wo.itemCode, lot: card.wo.lot });
  const rows = g.groups.flatMap((x) => x.rows);
  const ids = rows.map((r) => r.rel.id);
  assert.equal(new Set(ids).size, ids.length, "every job once");
  assert.ok(!ids.includes(child.id), "never the card's own job");
  assert.deepEqual([...ids].sort(), [...new Set(sent.map((r) => r.id))].filter((id) => id !== child.id).sort(), "and nothing the server sent is dropped");
  assert.equal(g.count, ids.length);
  // הסך של כל החלקים: מה שבבן עצמו ועוד מה שיצא ממנו
  assert.equal(g.partsHere, 300);
  assert.equal(g.partsTotal, card.ownParts.reduce((n, r) => n + r.qty, 0));
  assert.equal(g.partsTotal, 1000, "400 on the die pallet, 200 and 100 out of glue, 300 left");
  // תת־הפקעות של הבן הן של אותה הזמנה: בלי הפרטים ובלי המק״ט שלה. האח: עם שלו
  const kids = g.groups.find((x) => x.key === "children")!.rows;
  assert.ok(kids.length >= 3, "the die share and the two pallets");
  assert.ok(kids.every((r) => !r.lot && !r.item), "its own details and item code are on no sub-job row");
  const brother = g.groups.find((x) => x.key === "siblings")!.rows.find((r) => r.rel.woNo === b.no)!;
  assert.deepEqual([brother.item, brother.lot, brother.kind], [true, true, false]);
});
