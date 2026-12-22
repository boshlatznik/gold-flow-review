// הבעלים 2.12.2026: COMB/0066 בשטאנץ (CYLINDER) — "כמות לייצור 70,200" ו"יתרה לייצור 70,200 יח׳". בשטאנץ הכמות בגיליונות.
// מטריצה של סוגי פקעות × תחנות על הכלל המשותף (rules/qty-unit.ts), ופקע קומבינציה אמיתית בשטאנץ: התור, טקסט הפחת ו־/ops.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser, getSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { qtyShown, stepUnit, UNIT_TOLERANCE, type UnitJob } from "@/lib/mes/rules/qty-unit";
import { jobQtyUnit } from "@/lib/mes/rules/job-card";
import { opsItems } from "@/modules/ops_center/server/ops-center.server";
import { giveDots } from "./die-helper.ts";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const route = (centers: string[]) => centers.map((centerId, i) => ({ centerId, seq: i + 1 }));
const FULL = ["paper", "print", "lam", "die", "glue", "pack", "ship"];
const SEQ = (c: string) => FULL.indexOf(c) + 1;

/** סוגי פקעות שתחנה רואה */
const JOBS: Record<string, UnitJob> = {
  // פקע רגילה, 6 בגיליון, שוחררה בגיליונות
  single: { steps: route(FULL), perSheet: 6, partCount: 0, sheetUps: 0, qtyInSheets: true },
  // קומבינציה מעורבת של כמה פקעות (COMB/0066): חלקים עם מקומות, sheet_ups 0
  combMixed: { steps: route(FULL), perSheet: 1, partCount: 4, sheetUps: 0, qtyInSheets: false },
  // קומבינציה של פריט אחד בכמה תאריכים: sheet_ups = מקומות, ups 0 בחלקים
  combOneItem: { steps: route(FULL), perSheet: 1, partCount: 3, sheetUps: 13, qtyInSheets: false },
  // משטח של קומבינציה לפני השטאנץ ("…+1/1/1"): נושא חלקים וגם sheet_ups
  combPallet: { steps: route(FULL), perSheet: 1, partCount: 4, sheetUps: 13, qtyInSheets: false },
  // דו־צדדי: צד א׳ רגיל בגיליונות (צד ב׳ נגמר בהצמדה)
  twoSidedA: { steps: route(["paper", "print", "mount", "die", "glue", "ship"]), perSheet: 4, partCount: 0, sheetUps: 0, qtyInSheets: true },
  // בן של גיליון אחרי השטאנץ: ניתוב שמתחיל אחרי השטאנץ, ביחידות גם עם הסימון
  comboChild: { steps: route(["glue", "pack", "ship"]), perSheet: 6, partCount: 0, sheetUps: 0, qtyInSheets: true },
  // פקע שנפתחה ביחידות, יחידה אחת בגיליון
  plainUnits: { steps: route(FULL), perSheet: 1, partCount: 0, sheetUps: 0, qtyInSheets: false },
};

/** מה אמור להיות מוצג: [print, die, glue, pack] */
const EXPECT: Record<string, [string, string, string, string]> = {
  single: ["sheets", "sheets", "units", "units"],
  combMixed: ["sheets", "sheets", "units", "units"],
  combOneItem: ["sheets", "sheets", "units", "units"],
  combPallet: ["sheets", "sheets", "units", "units"],
  twoSidedA: ["sheets", "sheets", "units", "units"],
  comboChild: ["units", "units", "units", "units"],
  plainUnits: ["units", "units", "units", "units"],
};

test("matrix: job type × station, the unit a station shows (the owner 2.12: at the die always sheets)", () => {
  for (const [name, job] of Object.entries(JOBS)) {
    const seqOf = (c: string) => job.steps.find((s) => s.centerId === c)?.seq ?? (c === "pack" ? 99 : SEQ(c));
    const got = (["print", "die", "glue", "pack"] as const).map((c) => (job.steps.some((s) => s.centerId === c) || c === "pack" ? stepUnit(job, seqOf(c)) : "units"));
    assert.deepEqual(got, EXPECT[name], name);
  }
});

test("matrix: the card head (jobQtyUnit) and the station agree for a WO standing at the die", () => {
  for (const name of ["single", "combMixed", "combOneItem", "combPallet"]) {
    const job = JOBS[name]!;
    const die = SEQ("die");
    const steps = job.steps.map((s) => ({ ...s, id: `s${s.seq}`, status: s.seq < die ? "done" : s.seq === die ? "active" : "pending" }));
    const wo = { parts: Array.from({ length: job.partCount }, () => ({})), sheetUps: job.sheetUps, qtyInSheets: job.qtyInSheets, perSheet: job.perSheet, steps } as never;
    assert.equal(jobQtyUnit(wo, []), stepUnit(job, die), name);
  }
});

test("shown quantity: sheets first, units beside (the #286 rule), and none for a mixed combination", () => {
  assert.deepEqual(qtyShown(JOBS.combOneItem!, SEQ("die"), 5400), { unit: "sheets", qty: 5400, approxUnits: 70200 });
  assert.deepEqual(qtyShown(JOBS.single!, SEQ("print"), 1000), { unit: "sheets", qty: 1000, approxUnits: 6000 });
  assert.deepEqual(qtyShown(JOBS.combMixed!, SEQ("die"), 5400), { unit: "sheets", qty: 5400, approxUnits: null });
  assert.deepEqual(qtyShown(JOBS.single!, SEQ("glue"), 6000), { unit: "units", qty: 6000, approxUnits: null });
  // הבעלים 2.12: COMB/0066 בשטאנץ, 5,400 גיליונות × חיתוך 13 = 70,200 חלקים, 13 מקומות על הגיליון = מקום אחד לחלק
  assert.deepEqual(qtyShown({ ...JOBS.combOneItem!, sheetCut: 13, cutDone: true }, SEQ("die"), 70200), { unit: "sheets", qty: 70200, approxUnits: null }, "after the cut: 70,200 sheets, not ≈ 912,600 units");
  assert.deepEqual(qtyShown({ ...JOBS.single!, sheetCut: 2, cutDone: true }, SEQ("die"), 2000), { unit: "sheets", qty: 2000, approxUnits: 6000 }, "6 per sheet, cut 2: 3 per piece");
  assert.deepEqual(qtyShown({ ...JOBS.single!, sheetCut: 2, cutDone: false }, SEQ("print"), 1000), { unit: "sheets", qty: 1000, approxUnits: 6000 }, "before the cut: the whole sheet");
  assert.ok(UNIT_TOLERANCE >= 1.5 && UNIT_TOLERANCE < 2, "a unit mix-up doubles at least; the free over-report and waste stay below it");
});

async function plant(name: string) {
  const uid = `qu-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  return must(await api.bootstrap({ plantName: name }));
}
const jobNo = () => String(650000 + Math.floor(Math.random() * 29999));

test("the owner 2.12, COMB at the die: the queue says sheets, scrap is written in sheets, and /ops flags a quantity written in units", async () => {
  const p = await plant("מפעל יחידות בשטאנץ");
  const order = async (qty: number, item: string) => {
    const n = jobNo();
    return { id: must(await api.createOrder({ jobNo: n, orderNo: `PO-${n}`, customer: "לקוח", itemCode: `${item}-${n}`, description: `מוצר ${item}`, qty, gross: qty, dueDate: "2036-12-01" })).id, no: n };
  };
  const a = await order(1000, "A");
  const b = await order(500, "B");
  // גיליון של 500: 2 מקומות לא׳ ומקום אחד לב׳ — קומבינציה מעורבת (sheet_ups 0)
  const combo = must(await api.mergeOrders({ name: "קומבו", parts: [{ orderId: a.id, qty: 1000, ups: 2 }, { orderId: b.id, qty: 500, ups: 1 }] }));
  const detail = must(await api.getWo(combo.id));
  must(await api.saveRoute({ woId: combo.id, centers: ["print", "die"], parts: detail.parts.map((part) => ({ id: part.id, after: ["glue"] })) }));
  must(await api.releaseWork([combo.id]));
  must(await api.startSetup({ woId: combo.id, machineId: `${p.plantId}-kba` }));
  must(await api.startRun(combo.id));
  must(await api.finishStep({ woId: combo.id }));
  await giveDots();

  const queued = must(await api.listQueue("die")).find((r) => r.id === combo.id)!;
  assert.ok(queued, "the combination waits at the die");
  assert.equal(queued.unit, "sheets", "before 2.12 a mixed combination (sheet_ups 0) read 'יח׳' in the die queue");

  must(await api.startSetup({ woId: combo.id, machineId: `${p.plantId}-bobst` }));
  must(await api.startRun(combo.id));
  must(await api.reportScrap({ woId: combo.id, qty: 10, reason: "בדיקה" }));
  const scrap = (await raw(`select summary from movements where work_order_id = $1 and kind = 'scrap' order by created_at desc limit 1`, [combo.id]))[0] as { summary: string };
  assert.match(scrap.summary, /^דיווח פחת: 10 גיליונות בשטאנץ/, "the scrap line counts sheets at the die");

  const sql = await getSql();
  const now = new Date();
  assert.equal((await opsItems(sql, p.plantId, now)).filter((i) => i.kind === "qtyUnit").length, 0, "490 sheets × 3 places against 1,500 planned: fine");
  // 70,200-style: the quantity written in units (sheets × places) on the sheet
  await raw(`update work_orders set qty = qty * 3, gross_qty = gross_qty * 3 where id = $1`, [combo.id]);
  const flagged = (await opsItems(sql, p.plantId, now)).filter((i) => i.kind === "qtyUnit");
  assert.equal(flagged.length, 1, "a quantity × places far above what was planned is an open item");
  assert.equal(flagged[0]!.owner, "production");
  assert.match(flagged[0]!.href, /^\/lookup\?woNo=/);
});

test("the owner's rule 2.12 on a mixed combination: the cut multiplies the sheets blindly and does not split it; at the die it is sheets; the die splits by the places", async () => {
  const p = await plant("מפעל חיתוך ושטאנץ");
  const order = async (qty: number, item: string) => {
    const n = jobNo();
    return { id: must(await api.createOrder({ jobNo: n, orderNo: `PO-${n}`, customer: "לקוח", itemCode: `${item}-${n}`, description: `מוצר ${item}`, qty, gross: qty, dueDate: "2036-12-01" })).id, no: n };
  };
  const a = await order(1000, "A");
  const b = await order(500, "B");
  // גיליון של 500: 2 מקומות לא׳ ומקום אחד לב׳, חיתוך 2 לפני השטאנץ
  const combo = must(await api.mergeOrders({ name: "קומבו", parts: [{ orderId: a.id, qty: 1000, ups: 2 }, { orderId: b.id, qty: 500, ups: 1 }] }));
  const detail = must(await api.getWo(combo.id));
  must(await api.saveRoute({ woId: combo.id, centers: ["print", "cut", "die"], parts: detail.parts.map((part) => ({ id: part.id, after: ["glue"] })) }));
  await raw(`update work_orders set sheet_cut = 2 where id = $1`, [combo.id]);
  must(await api.releaseWork([combo.id]));
  const pass = async (machine: string) => {
    must(await api.startSetup({ woId: combo.id, machineId: `${p.plantId}-${machine}` }));
    must(await api.startRun(combo.id));
    must(await api.finishStep({ woId: combo.id }));
  };
  const machineAt = async (center: string) => ((await raw(`select id from machines where plant_id = $1 and center_id = $2 limit 1`, [p.plantId, center]))[0] as { id: string }).id.replace(`${p.plantId}-`, "");
  await pass("kba");
  const sheets = Number(((await raw(`select qty from work_orders where id = $1`, [combo.id]))[0] as { qty: number }).qty);
  await pass(await machineAt("cut"));
  const after = (await raw(`select qty, gross_qty from work_orders where id = $1`, [combo.id]))[0] as { qty: number; gross_qty: number };
  assert.equal(Number(after.qty), sheets * 2, "(a) the cut multiplies the sheets ×2, blindly");
  const kids = (await raw(`select w.status from wo_parts p join work_orders w on w.id = p.child_wo_id where p.parent_wo_id = $1`, [combo.id])) as { status: string }[];
  assert.ok(kids.length === 2 && kids.every((k) => k.status !== "released"), "(a) the cut does not split the combination");

  const queued = must(await api.listQueue("die")).find((r) => r.id === combo.id)!;
  assert.equal(queued.unit, "sheets", "(c) at the die the cut sheets are sheets");
  const sql = await getSql();
  assert.equal((await opsItems(sql, p.plantId, new Date())).filter((i) => i.kind === "qtyUnit").length, 0, "the cut's ×2 is not a unit mix-up (before: flagged)");

  await giveDots();
  await pass("bobst");
  const out = (await raw(`select w.qty, p.ups from wo_parts p join work_orders w on w.id = p.child_wo_id where p.parent_wo_id = $1 order by p.ups desc`, [combo.id])) as { qty: number; ups: number }[];
  // (b) 1,000 cut sheets of a 500-sheet run on 3 places: each child its places × the whole sheets (the cut divided back)
  assert.deepEqual(out.map((k) => Number(k.qty)), [sheets * 2, sheets], "(b) the die splits: 2 places → sheets × 2, 1 place → sheets");
  const childSteps = (await raw(`select w.id from wo_parts p join work_orders w on w.id = p.child_wo_id where p.parent_wo_id = $1`, [combo.id])) as { id: string }[];
  for (const c of childSteps) {
    const q = must(await api.listQueue("glue")).find((r) => r.id === c.id);
    if (q) assert.equal(q.unit ?? "units", "units", "(c) after the die: units");
  }
});

test("CTO + the owner 2.12, 183414C → COMB/0066: the slot planner opens on the saved places, and a cut after the die is not copied as a sheet cut", async () => {
  const { slotStart } = await import("@/lib/mes/rules/slot-plan");
  const { carriedCut } = await import("@/lib/mes/rules/rework");
  assert.deepEqual(slotStart(3, 13), { units: 3, cut: 1 }, "3 places, cut 13: before 2.12 the planner opened at 1 × 13 = 13 places");
  assert.deepEqual(slotStart(6, 2), { units: 3, cut: 2 });
  assert.deepEqual(slotStart(13, 13), { units: 1, cut: 13 });
  const route = (centers: string[]) => centers.map((centerId, i) => ({ centerId, seq: i + 1 }));
  assert.equal(carriedCut(route(["paper", "print", "lam", "lam", "die", "cut", "pack", "ship"]), 13), 1, "183414C: die, then cut — not a sheet cut");
  assert.equal(carriedCut(route(["print", "cut", "die", "glue"]), 2), 2, "a cut before the die stays");
  assert.equal(carriedCut(route(["print", "cut", "glue"]), 2), 2, "no die: as it is");

  // the copy itself: an old-system sheet with die → cut 13 and 3 places
  await plant("מפעל 183414C");
  const order = async (qty: number, item: string) => {
    const n = jobNo();
    return must(await api.createOrder({ jobNo: n, orderNo: `PO-${n}`, customer: "לקוח", itemCode: `${item}-${n}`, description: `מוצר ${item}`, qty, gross: qty, dueDate: "2036-12-01" })).id;
  };
  const sa = await order(1100, "A");
  const sb = await order(1100, "B");
  const sc = await order(1100, "C");
  const src = must(await api.mergeOrders({ name: "", parts: [{ orderId: sa, qty: 1100, ups: 1 }, { orderId: sb, qty: 1100, ups: 1 }, { orderId: sc, qty: 1100, ups: 1 }] }));
  must(await api.saveRoute({ woId: src.id, centers: ["print", "lam", "die", "cut", "pack"] }));
  must(await api.releaseWork([src.id]));
  await raw(`update work_orders set legacy_no = '183414C', sheet_cut = 13, sheet_ups = 3 where id = $1`, [src.id]);
  const n1 = await order(2000, "D");
  const n2 = await order(1000, "E");
  const copy = must(await api.mergeOrders({ name: "", sourceWoId: src.id, parts: [{ orderId: n1, qty: 2000, ups: 1 }, { orderId: n2, qty: 1000, ups: 1 }] }));
  const head = (await raw(`select sheet_cut from work_orders where id = $1`, [copy.id]))[0] as { sheet_cut: number };
  assert.equal(Number(head.sheet_cut), 1, "before 2.12 the copy wrote cut 13 from a cut that is after the die");
});

test("the owner 2.12, 183414C: a final cut after the die splits the types; a copy of the old sheet carries it, and the floor runs die ×1, then the cut splits", async () => {
  const { finalCutSplit } = await import("@/lib/mes/rules/rework");
  assert.equal(finalCutSplit(["paper", "prepress", "print", "lam", "lam", "die", "cut", "pack", "ship"]), 6, "183414C: the cut after the die, then only pack / ship");
  assert.equal(finalCutSplit(["print", "cut", "die", "glue"]), -1, "a cut before the die: the die splits");
  assert.equal(finalCutSplit(["print", "die", "cut", "glue", "ship"]), -1, "work after the cut: not the last station");
  assert.equal(finalCutSplit(["print", "cut", "glue"]), -1, "no die");

  const p = await plant("מפעל חיתוך אחרון");
  const order = async (qty: number, item: string) => {
    const n = jobNo();
    return must(await api.createOrder({ jobNo: n, orderNo: `PO-${n}`, customer: "לקוח", itemCode: `${item}-${n}`, description: `מוצר ${item}`, qty, gross: qty, dueDate: "2036-12-01" })).id;
  };
  const sa = await order(1100, "A");
  const sb = await order(1100, "B");
  const src = must(await api.mergeOrders({ name: "", parts: [{ orderId: sa, qty: 1100, ups: 1 }, { orderId: sb, qty: 1100, ups: 1 }] }));
  must(await api.saveRoute({ woId: src.id, centers: ["print", "die", "cut", "pack"] }));
  must(await api.releaseWork([src.id]));
  await raw(`update work_orders set legacy_no = '183414C', sheet_cut = 13 where id = $1`, [src.id]);
  // an imported old sheet keeps its whole route in route_steps (183414C: … die, cut, pack, ship)
  await raw(`delete from route_steps where work_order_id = $1`, [src.id]);
  for (const [i, c] of ["print", "die", "cut", "pack"].entries())
    await raw(`insert into route_steps (id, work_order_id, seq, center_id, status) values ($1, $2, $3, $4, 'done')`, [`lg-${src.id}-${i}`, src.id, i + 1, c]);
  const n1 = await order(500, "C");
  const n2 = await order(1000, "D");
  const copy = must(await api.mergeOrders({ name: "", sourceWoId: src.id, parts: [{ orderId: n1, qty: 500, ups: 1 }, { orderId: n2, qty: 1000, ups: 2 }] }));
  const steps = (await raw(`select center_id, split from route_steps where work_order_id = $1 order by seq`, [copy.id])) as { center_id: string; split: boolean }[];
  assert.deepEqual(steps.map((s) => `${s.center_id}${s.split ? ":split" : ""}`), ["print", "die", "cut:split", "pack"], "the final cut is the split point, the die is not");
  assert.equal(Number(((await raw(`select sheet_cut from work_orders where id = $1`, [copy.id]))[0] as { sheet_cut: number }).sheet_cut), 1, "no blind ×13 at that cut");

  // the floor: die ×1 with no split, then the cut splits by the places
  await raw(`update wo_parts set ups = case when qty = 1000 then 2 else 1 end where parent_wo_id = $1`, [copy.id]);
  await raw(`update work_orders set qty = 500, gross_qty = 500, sheet_ups = 3 where id = $1`, [copy.id]);
  must(await api.releaseWork([copy.id]));
  const pass = async (machine: string) => {
    must(await api.startSetup({ woId: copy.id, machineId: `${p.plantId}-${machine}` }));
    must(await api.startRun(copy.id));
    must(await api.finishStep({ woId: copy.id }));
  };
  const machineAt = async (center: string) => ((await raw(`select id from machines where plant_id = $1 and center_id = $2 limit 1`, [p.plantId, center]))[0] as { id: string }).id.replace(`${p.plantId}-`, "");
  await pass("kba");
  await giveDots();
  await pass("bobst");
  assert.equal(Number(((await raw(`select qty from work_orders where id = $1`, [copy.id]))[0] as { qty: number }).qty), 500, "the die: ×1");
  const held = (await raw(`select w.status from wo_parts p join work_orders w on w.id = p.child_wo_id where p.parent_wo_id = $1`, [copy.id])) as { status: string }[];
  assert.ok(held.every((k) => k.status !== "released"), "the die does not split");
  await pass(await machineAt("cut"));
  const kids = (await raw(`select w.qty, w.status, p.ups from wo_parts p join work_orders w on w.id = p.child_wo_id where p.parent_wo_id = $1 order by p.ups`, [copy.id])) as { qty: number; status: string; ups: number }[];
  assert.deepEqual(kids.map((k) => Number(k.qty)), [500, 1000], "the final cut: sheets × places");
  assert.ok(kids.every((k) => k.status === "released"));
});
