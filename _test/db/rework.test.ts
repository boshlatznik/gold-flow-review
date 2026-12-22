// מעבר שני באותה תחנה (Rework): ניתוב, מעבר בין תחנות ברצפה, השאילתה וביטול.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { giveDots } from "./die-helper.ts";

// השטאנץ לא מתחיל בלי מבלט במלאי: בבדיקות שלא עוסקות במבלטים לכל הזמנה יש DOT משלה
const startSetup = async (x: { woId: string; machineId: string }) => {
  if (x.machineId.endsWith("bobst")) await giveDots();
  return api.startSetup(x);
};
import { activeCutPlace, canRework, cutEffect, cutMultipliesAt, cutPassOf, cutPassOnClick, cutPlacesOf, passes } from "@/lib/mes/rules/rework";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
function fails<T>(r: R<T>, re?: RegExp): string {
  assert.equal(r.ok, false, "expected failure, got ok");
  const e = (r as { error: string }).error;
  if (re) assert.match(e, re);
  return e;
}

test("rework rule: a station that comes back later is a second pass", () => {
  assert.deepEqual(passes(["print", "die", "print", "glue", "print"]).map((p) => `${p.centerId}:${p.pass}:${p.rework}`), [
    "print:1:false", "die:1:false", "print:2:true", "glue:1:false", "print:3:true",
  ]);
});

test("rework: route with a second pass at printing runs through the floor and shows in the lookup", async () => {
  const uid = `rw-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל מעבר שני" }));
  const jobNo = String(600000 + Math.floor(Math.random() * 9999));
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח", itemCode: `IT-${jobNo}`, description: "מוצר", qty: 1000, gross: 1000, dueDate: "2026-12-01" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 1000, gross: 1000 }));

  // אותה תחנה פעמיים ברצף — מותר (מעבר נוסף מיד אחרי עצמו); ממתין למשלוח פעמיים — נחסם
  must(await api.saveRoute({ woId, centers: ["print", "print", "die"] }));
  const twice = await raw(`select center_id, rework from route_steps where work_order_id = $1 order by seq`, [woId]);
  assert.deepEqual(twice.map((s: any) => `${s.center_id}:${s.rework}`), ["print:false", "print:true", "die:false", "ship:false"]);
  fails(await api.saveRoute({ woId, centers: ["print", "ship", "die", "ship"] }), /פעם אחת/);
  must(await api.saveRoute({ woId, centers: ["print", "die", "print"] }));
  const steps = await raw(`select center_id, rework from route_steps where work_order_id = $1 order by seq`, [woId]);
  assert.deepEqual(steps.map((s: any) => `${s.center_id}:${s.rework}`), ["print:false", "die:false", "print:true", "ship:false"]);

  // ברצפה: הדפסה → שטאנץ → הדפסה (מעבר 2) → ממתין למשלוח
  must(await api.releaseWork([woId]));
  const run = async (machine: string, good: number) => {
    must(await startSetup({ woId, machineId: `${p.plantId}-${machine}` }));
    must(await api.startRun(woId));
    return must(await api.finishStep({ woId, good, scrap: 0 }));
  };
  assert.equal((await run("kba", 1000)).centerId, "die");
  assert.equal((await run("bobst", 1000)).centerId, "print", "back to printing for the second pass");
  const wo = must(await api.getWo(woId));
  assert.equal(wo.steps.find((s) => s.status === "active")?.rework, true);

  // ביטול סיום השטאנץ מחזיר לשטאנץ, וסימון המעבר נשמר
  const mv = must(await api.getInquiry(woId)).movements.find((m) => m.kind === "finish")!;
  must(await api.undoMovement({ id: mv.id, reason: "בדיקה" }));
  const after = await raw(`select center_id, status, rework from route_steps where work_order_id = $1 order by seq`, [woId]);
  assert.deepEqual(after.map((s: any) => `${s.center_id}:${s.status}:${s.rework}`), ["print:done:false", "die:active:false", "print:pending:true", "ship:pending:false"]);
  // ביטול רק מחזיר לתחנה (בעלים 5.11): המכונה לא חוזרת לעבודה, מתחילים אותה שוב
  assert.equal((await run("bobst", 1000)).centerId, "print");
  assert.equal((await run("kba", 980)).centerId, "ship");

  // בשאילתה: הדפסה מופיעה פעמיים, השנייה "מעבר 2", עם הכמות שלה
  const card = must(await api.getJobCard(woId));
  assert.deepEqual(card.stations.map((s) => `${s.centerId}:${s.pass}`), ["print:1", "die:1", "print:2", "ship:1"]);
  assert.equal(card.stations[2]!.good, 980);
  assert.ok(card.movements.some((m) => m.kind === "route" && /הדפסה \(מעבר 2\)/.test(m.summary)));
});

test("rework at the die-cut: the split happens on the pass marked for it (first by default, second when moved)", async () => {
  const uid = `rs-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל פיצול" }));
  const order = async (qty: number) => {
    const jobNo = String(610000 + Math.floor(Math.random() * 9999));
    return must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח", itemCode: `IT-${jobNo}`, description: "מוצר", qty, gross: qty, dueDate: "2026-12-01" })).id;
  };
  const a = await order(1000);
  const b = await order(500);
  const combo = must(await api.mergeOrders({ name: "קומבו", parts: [{ orderId: a, qty: 1000, ups: 2 }, { orderId: b, qty: 500, ups: 1 }] }));
  const detail = must(await api.getWo(combo.id));
  const parts = detail.parts.map((part) => ({ id: part.id, after: ["glue"] }));
  // אין מעבר שלישי בשטאנץ
  fails(await api.saveRoute({ woId: combo.id, centers: ["print", "die", "foil", "die"], parts, splitPass: 3 }), /מעבר 3/);
  must(await api.saveRoute({ woId: combo.id, centers: ["print", "die", "foil", "die"], parts, splitPass: 2 }));
  const steps = await raw(`select center_id, rework, split from route_steps where work_order_id = $1 order by seq`, [combo.id]);
  assert.deepEqual(steps.map((s: any) => `${s.center_id}:${s.rework}:${s.split}`), ["print:false:false", "die:false:false", "foil:false:false", "die:true:true"]);
  must(await api.releaseWork([combo.id]));
  const run = async (machine: string) => {
    must(await startSetup({ woId: combo.id, machineId: `${p.plantId}-${machine}` }));
    must(await api.startRun(combo.id));
    return must(await api.finishStep({ woId: combo.id, good: 500, scrap: 0 }));
  };
  await run("kba");
  // מעבר ראשון בשטאנץ: לא מתפצלים, ממשיכים לפויל
  assert.equal((await run("bobst")).centerId, "foil");
  const kids = async () => (await raw(`select w.status from wo_parts p join work_orders w on w.id = p.child_wo_id where p.parent_wo_id = $1`, [combo.id])).map((r: any) => r.status);
  assert.deepEqual(await kids(), ["held", "held"], "children wait for the split pass");
  await run("foil");
  // מעבר שני בשטאנץ — כאן הפיצול: הקומבינציה נסגרת והבנים יוצאים לרצפה
  await run("bobst");
  assert.equal(((await raw(`select status from work_orders where id = $1`, [combo.id]))[0] as any).status, "done");
  assert.deepEqual(await kids(), ["released", "released"]);
  // מסך הניתוב קורא את הבחירה בחזרה
  const { splitPassOf } = await import("@/lib/mes/rules/rework");
  assert.equal(splitPassOf(must(await api.getWo(combo.id)).steps), 2);
});

test("die-cut split into units: sheets until the split pass, units after it; undo returns to sheets", async () => {
  const uid = `un-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל יחידות" }));
  const jobNo = String(620000 + Math.floor(Math.random() * 9999));
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח", itemCode: `IT-${jobNo}`, description: "מוצר", qty: 4000, gross: 4000, dueDate: "2026-12-01" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 4000, gross: 4000 }));
  must(await api.saveRoute({ woId, centers: ["print", "die", "pack"] }));
  // 4 יחידות במבלט: 1,000 גיליונות לייצור
  must(await api.saveReleaseLine({ woId, qty: 1000, perSheet: 4 }));
  must(await api.releaseWork([woId]));
  const run = async (machine: string, good: number) => {
    must(await startSetup({ woId, machineId: `${p.plantId}-${machine}` }));
    must(await api.startRun(woId));
    return must(await api.finishStep({ woId, good, scrap: 0 }));
  };
  const qty = async () => ((await raw(`select qty from work_orders where id = $1`, [woId]))[0] as any).qty;
  await run("kba", 1000);
  assert.equal(await qty(), 1000, "sheets before the die-cut");
  await run("bobst", 1000);
  assert.equal(await qty(), 4000, "units after the split: 1,000 sheets × 4");
  const card = must(await api.getJobCard(woId));
  assert.deepEqual(card.stations.map((s) => `${s.centerId}:${s.unit}`), ["print:sheets", "die:sheets", "pack:units", "ship:units"]);
  assert.ok(card.movements.some((m) => /פיצול ליחידות: 1,000 גיליונות × 4 = 4,000 יח׳/.test(m.summary)), card.movements.map((m) => m.summary).join(" | "));

  // ביטול סיום השטאנץ מחזיר לגיליונות; סיום חוזר ממיר שוב (לא פעמיים)
  const finish = must(await api.getInquiry(woId)).movements.find((m) => m.kind === "finish" && /פיצול ליחידות/.test(m.summary))!;
  must(await api.undoMovement({ id: finish.id, reason: "בדיקה" }));
  assert.equal(await qty(), 1000);
  await run("bobst", 1000);
  assert.equal(await qty(), 4000);

  // אריזה מדווחת ביחידות: 4,000 מול 1,000 גיליונות × 4 — בלי "עודף" שגוי
  await run("pack", 4000);
  const row = must(await api.getJobCard(woId)).stations.find((s) => s.centerId === "pack")!;
  assert.equal(row.flag, "", JSON.stringify(row));
});

test("die-cut split into units: a work order counted in units (not saved as sheets in release) is not converted", async () => {
  const uid = `uu-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל יחידות 2" }));
  const jobNo = String(630000 + Math.floor(Math.random() * 9999));
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח", itemCode: `IT-${jobNo}`, description: "מוצר", qty: 4000, gross: 4000, dueDate: "2026-12-01" }));
  await raw(`update orders set per_sheet = 4 where id = $1`, [orderId]);
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 4000, gross: 4000 }));
  must(await api.saveRoute({ woId, centers: ["print", "die", "pack"] }));
  must(await api.releaseWork([woId]));
  for (const machine of ["kba", "bobst"]) {
    must(await startSetup({ woId, machineId: `${p.plantId}-${machine}` }));
    must(await api.startRun(woId));
    must(await api.finishStep({ woId, good: 4000, scrap: 0 }));
  }
  assert.equal(((await raw(`select qty from work_orders where id = $1`, [woId]))[0] as any).qty, 4000, "stays 4,000 units, not 16,000");
  assert.ok(must(await api.getJobCard(woId)).stations.every((s) => s.unit === "units"));
});

test("cutting station: the report leaving the cut is multiplied by the job's cut; units split uses the cut sheet; undo restores", async () => {
  const uid = `ct-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל חיתוך" }));
  const jobNo = String(630000 + Math.floor(Math.random() * 9999));
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח", itemCode: `IT-${jobNo}`, description: "מוצר", qty: 40000, gross: 40000, dueDate: "2026-12-01" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 40000, gross: 40000 }));
  must(await api.saveRoute({ woId, centers: ["cut", "print", "die", "pack"] }));
  // 40 מקומות בגיליון המלא, חיתוך לחצי = 20 יח׳ על כל גיליון מודפס. 1,000 גיליונות מלאים
  must(await api.saveReleaseLine({ woId, qty: 1000, perSheet: 40, cut: 2 }));
  must(await api.releaseWork([woId]));
  const run = async (machine: string, good: number) => {
    must(await startSetup({ woId, machineId: `${p.plantId}-${machine}` }));
    must(await api.startRun(woId));
    return must(await api.finishStep({ woId, good, scrap: 0 }));
  };
  const qty = async () => Number(((await raw(`select qty from work_orders where id = $1`, [woId]))[0] as any).qty);
  const before = must(await api.getWo(woId));
  assert.equal(before.sheetCut, 2);
  assert.equal(before.cutStepId, null);
  await run("cut", 1000);
  assert.equal(await qty(), 2000, "1,000 full sheets cut in two = 2,000 sheets to print");
  const after = must(await api.getWo(woId));
  assert.ok(after.cutStepId);
  assert.equal(after.perSheet, 20, "20 units on each cut sheet");
  // ביטול סיום החיתוך: חוזר ל־1,000 ולהכפלה שעוד לא בוצעה; סיום חוזר מכפיל פעם אחת
  const cutMove = must(await api.getInquiry(woId)).movements.find((m) => m.kind === "finish" && /חיתוך ×2/.test(m.summary))!;
  assert.ok(cutMove, "the movement shows the multiplication");
  must(await api.undoMovement({ id: cutMove.id, reason: "בדיקה" }));
  assert.equal(await qty(), 1000);
  assert.equal(must(await api.getWo(woId)).cutStepId, null);
  await run("cut", 1000);
  assert.equal(await qty(), 2000);
  // הדפסה מדווחת 2,000 גיליונות מול 1,000 בחיתוך — בלי "עודף" שגוי
  await run("kba", 2000);
  const printRow = must(await api.getJobCard(woId)).stations.find((s) => s.centerId === "print")!;
  assert.equal(printRow.flag, "", JSON.stringify(printRow));
  await run("bobst", 2000);
  assert.equal(await qty(), 40000, "units: 2,000 cut sheets × 20");
});

test("paper is informational: a job released at paper moves on to the next station by itself", async () => {
  const uid = `pp-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל נייר" }));
  const jobNo = String(640000 + Math.floor(Math.random() * 9999));
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח", itemCode: `IT-${jobNo}`, description: "מוצר", qty: 1000, gross: 1000, dueDate: "2026-12-01" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 1000, gross: 1000 }));
  must(await api.saveRoute({ woId, centers: ["paper", "prepress", "print"] }));
  const at = async () => (await raw(`select center_id, status from route_steps where work_order_id = $1 order by seq`, [woId])).map((s: any) => `${s.center_id}:${s.status}`);
  assert.deepEqual((await at()).slice(0, 2), ["paper:active", "prepress:pending"], "a draft stays as planned");
  // מה שחלון השחרור אומר: התחנה הראשונה שהפקע תופיע בה — לא הנייר שמדלגים עליו
  const { firstFloorCenter } = await import("@/lib/mes/api/info-steps");
  const line = must(await api.listRelease()).find((r) => r.id === woId)!;
  assert.deepEqual(firstFloorCenter(line.centers), { center: "prepress", skipped: ["paper"] });
  assert.deepEqual(firstFloorCenter(["paper"]), { center: "", skipped: ["paper"] });
  must(await api.releaseWork([woId]));
  assert.deepEqual((await at()).slice(0, 3), ["paper:done", "prepress:active", "print:pending"], "released straight past paper — where the release dialog said");
  // ניתוב מחדש ברצפה שמתחיל בנייר — גם הוא ממשיך הלאה
  const { skipInfoSteps } = await import("@/lib/mes/api/info-steps");
  await raw(`update route_steps set status = 'active' where work_order_id = $1 and center_id = 'paper'`, [woId]);
  await raw(`update route_steps set status = 'pending' where work_order_id = $1 and center_id = 'prepress'`, [woId]);
  const { getSql } = await import("@/lib/db");
  assert.equal(await skipInfoSteps(await getSql(), woId), 1);
  assert.deepEqual((await at()).slice(0, 2), ["paper:done", "prepress:active"]);
  // ביטול צעד אחורה שמחזיר מצב שבו הנייר היה פעיל — הפקע מדלגת עליו שוב, לא נעצרת בנייר
  const { captureSnap, writeMovement } = await import("@/lib/mes/api/movements");
  await raw(`update route_steps set status = 'active' where work_order_id = $1 and center_id = 'paper'`, [woId]);
  await raw(`update route_steps set status = 'pending' where work_order_id = $1 and center_id = 'prepress'`, [woId]);
  const plantId = ((await raw(`select plant_id from work_orders where id = $1`, [woId]))[0] as any).plant_id;
  const snap = await captureSnap(plantId, woId);
  await raw(`update route_steps set status = 'done' where work_order_id = $1 and center_id = 'paper'`, [woId]);
  await raw(`update route_steps set status = 'active' where work_order_id = $1 and center_id = 'prepress'`, [woId]);
  await writeMovement(plantId, woId, uid, "route", "בדיקה", snap);
  const move = must(await api.getInquiry(woId)).movements.find((m) => m.kind === "route" && m.summary === "בדיקה")!;
  must(await api.undoMovement({ id: move.id, reason: "בדיקה" }));
  assert.deepEqual((await at()).slice(0, 2), ["paper:done", "prepress:active"], "after undo the job skips paper again");
});

test("scrap report at a station: the quantity leaves the job, the run and the movements log; undo brings it back", async () => {
  const uid = `sr-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל פחת" }));
  const jobNo = String(660000 + Math.floor(Math.random() * 9999));
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח", itemCode: `IT-${jobNo}`, description: "מוצר", qty: 30000, gross: 30000, dueDate: "2026-12-01" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 30000, gross: 30000 }));
  must(await api.saveRoute({ woId, centers: ["print", "die"] }));
  must(await api.releaseWork([woId]));
  const qty = async () => Number(((await raw(`select qty from work_orders where id = $1`, [woId]))[0] as any).qty);
  fails(await api.reportScrap({ woId, qty: 500, reason: "נייר" }), /אין דיווח פעיל/);
  must(await startSetup({ woId, machineId: `${p.plantId}-kba` }));
  must(await api.startRun(woId));
  const res = must(await api.reportScrap({ woId, qty: 500, reason: "נייר" }));
  assert.deepEqual(res, { qty: 29500, scrap: 500, closed: false });
  assert.equal(await qty(), 29500, "the scrap leaves the job's remaining quantity");
  must(await api.reportScrap({ woId, qty: 200, reason: "הדפסה" }));
  assert.equal(await qty(), 29300);
  const station = must(await api.getStation(woId));
  assert.equal(station.wo.activeRun?.scrapQty, 700, "the run's scrap adds up");
  assert.equal(station.wo.grossQty, 30000, "the planned quantity stays");
  fails(await api.reportScrap({ woId, qty: 40000, reason: "" }), /גדול מיתרת הפקע/);
  fails(await api.reportScrap({ woId, qty: 0, reason: "" }), /כמות פחת/);
  const moves = must(await api.getInquiry(woId)).movements.filter((m) => m.kind === "scrap");
  assert.equal(moves.length, 2);
  assert.ok(moves.some((m) => /דיווח פחת: 500 .*נובע משלב נייר · יתרה 30,000 → 29,500/.test(m.summary)), JSON.stringify(moves));
  // ביטול הפחת האחרון מחזיר את הכמות
  const last = moves.find((m) => m.canUndo)!;
  must(await api.undoMovement({ id: last.id, reason: "בדיקה" }));
  assert.equal(await qty(), 29500);
  assert.equal(must(await api.getStation(woId)).wo.activeRun?.scrapQty, 500);
});

test("cut pass: the multiplication happens on the cut pass marked for it — the first by default, the second when moved; pallets and sub-jobs follow", async () => {
  const uid = `cp-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל מעבר חיתוך" }));
  const pallet = await import("@/lib/mes/pallet-api");
  const jobNo = String(650000 + Math.floor(Math.random() * 9999));
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח", itemCode: `IT-${jobNo}`, description: "מוצר", qty: 40000, gross: 40000, dueDate: "2026-12-01" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 40000, gross: 40000 }));
  // חיתוך פעמיים ברצף, ההכפלה במעבר השני
  fails(await api.saveRoute({ woId, centers: ["print", "cut", "die", "pack"], cutPass: 2 }), /אין מעבר 2 בחיתוך/);
  must(await api.saveRoute({ woId, centers: ["print", "cut", "cut", "die", "pack"], cutPass: 2 }));
  const marks = await raw(`select center_id, cut_mult from route_steps where work_order_id = $1 order by seq`, [woId]);
  assert.deepEqual(marks.map((s: any) => `${s.center_id}:${s.cut_mult}`), ["print:false", "cut:false", "cut:true", "die:false", "pack:false", "ship:false"]);
  assert.match(must(await api.getInquiry(woId)).movements.find((m) => m.kind === "route")!.summary, /ההכפלה במעבר 2 בחיתוך/);
  must(await api.saveReleaseLine({ woId, qty: 1000, perSheet: 40, cut: 2 }));
  must(await api.releaseWork([woId]));
  const qty = async (id: string) => Number(((await raw(`select qty from work_orders where id = $1`, [id]))[0] as any).qty);
  const run = async (id: string, machine: string) => {
    must(await startSetup({ woId: id, machineId: `${p.plantId}-${machine}` }));
    must(await api.startRun(id));
  };
  await run(woId, "kba");
  must(await api.finishStep({ woId }));
  // מעבר ראשון בחיתוך: משטח לא מוכפל, וסיום לא מכפיל
  await run(woId, "cut");
  const first = must(await pallet.createPallet({ woId, qty: 100, print: false }));
  assert.equal(first.qty, 100, "first cut pass: not multiplied");
  const sub = ((await raw(`select id from work_orders where wo_no = $1`, [`${jobNo}/1`]))[0] as any).id;
  const subMarks = await raw(`select center_id, cut_mult from route_steps where work_order_id = $1 order by seq`, [sub]);
  assert.deepEqual(subMarks.map((s: any) => `${s.center_id}:${s.cut_mult}`).slice(0, 2), ["cut:true", "die:false"], "the sub-job multiplies at its (second) cut");
  must(await api.finishStep({ woId }));
  assert.equal(await qty(woId), 900, "1,000 − 100 on the pallet, no multiplication yet");
  assert.equal(must(await api.getWo(woId)).cutStepId, null);
  // מעבר שני: כאן ההכפלה
  await run(woId, "cut");
  must(await api.finishStep({ woId }));
  assert.equal(await qty(woId), 1800, "second cut pass: × 2");
  assert.ok(must(await api.getWo(woId)).cutStepId);
  await run(sub, "cut");
  must(await api.finishStep({ woId: sub }));
  assert.equal(await qty(sub), 200, "the sub-job multiplied at its cut");
});

const CUT_ROUTE = ["print", "cut", "die", "cut", "pack"];

async function cutJob(plantName: string, base: number, centers: string[], cutPass: number) {
  const uid = `cm-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName }));
  const jobNo = String(base + Math.floor(Math.random() * 9999));
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח", itemCode: `IT-${jobNo}`, description: "מוצר", qty: 40000, gross: 40000, dueDate: "2026-12-01" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 40000, gross: 40000 }));
  must(await api.saveRoute({ woId, centers, cutPass }));
  must(await api.saveReleaseLine({ woId, qty: 1000, perSheet: 40, cut: 2 }));
  must(await api.releaseWork([woId]));
  const qty = async () => Number(((await raw(`select qty from work_orders where id = $1`, [woId]))[0] as any).qty);
  const marks = async () => (await raw(`select cut_mult from route_steps where work_order_id = $1 and center_id = 'cut' order by seq`, [woId])).map((s: any) => Boolean(s.cut_mult));
  const start = async (machine: string) => {
    must(await startSetup({ woId, machineId: `${p.plantId}-${machine}` }));
    must(await api.startRun(woId));
  };
  const pass = async (machine: string, good?: number) => {
    await start(machine);
    must(await api.finishStep({ woId, ...(good == null ? {} : { good, scrap: 0 }) }));
  };
  return { woId, qty, marks, start, pass };
}

test("cut mark after the die split (owner 2.11, job 193307): whole sheets up to the die, no second multiplication at the later cut, and the same units in the end", async () => {
  const late = await cutJob("מפעל הכפלה מאוחרת", 660000, CUT_ROUTE, 2);
  assert.deepEqual(await late.marks(), [false, true], "the mark sits on the cut after the split");
  assert.equal(cutPassOf(must(await api.getWo(late.woId)).steps), 2, "the screen reads it back");
  await late.pass("kba");
  await late.pass("cut", 1000);
  assert.equal(await late.qty(), 1000, "the first cut does not multiply");
  assert.equal(must(await api.getWo(late.woId)).cutStepId, null);
  await late.pass("bobst", 1000);
  assert.equal(await late.qty(), 40000, "1,000 whole sheets × 40 places");
  await late.pass("cut", 40000);
  assert.equal(await late.qty(), 40000, "the later cut does not multiply twice");
  const stations = must(await api.getJobCard(late.woId)).stations;
  assert.deepEqual(stations.filter((s) => s.status === "done" && s.good > 0).map((s) => s.flag), ["", "", "", ""], JSON.stringify(stations));

  const early = await cutJob("מפעל הכפלה מוקדמת", 670000, CUT_ROUTE, 1);
  await early.pass("kba");
  await early.pass("cut", 1000);
  assert.equal(await early.qty(), 2000, "the first cut multiplies");
  await early.pass("bobst", 2000);
  assert.equal(await early.qty(), 40000, "2,000 cut sheets × 20: the same units as the later mark");
  await early.pass("cut", 40000);
  assert.equal(await early.qty(), 40000);
});

test("cut mark on the floor: it moves only while nothing recorded contradicts it", async () => {
  // עוד לפני החיתוך: מותר להזיז לשני הכיוונים, גם כשכבר עובדים בתחנה שלפניו
  const a = await cutJob("מפעל הכפלה ברצפה", 680000, CUT_ROUTE, 1);
  must(await api.saveRoute({ woId: a.woId, centers: CUT_ROUTE, cutPass: 2 }));
  assert.deepEqual(await a.marks(), [false, true]);
  await a.start("kba");
  must(await api.saveRoute({ woId: a.woId, centers: CUT_ROUTE, cutPass: 1 }));
  assert.deepEqual(await a.marks(), [false, false], "back on the first cut, the default");
  must(await api.finishStep({ woId: a.woId }));
  // עובדים בחיתוך המסומן: אולי כבר יצא ממנו משטח מוכפל
  await a.start("cut");
  fails(await api.saveRoute({ woId: a.woId, centers: CUT_ROUTE, cutPass: 2 }), /כבר עבדו בחיתוך של שלב 2/);
  assert.deepEqual(await a.marks(), [false, false], "refused: nothing changed");
  must(await api.finishStep({ woId: a.woId, good: 1000, scrap: 0 }));
  assert.equal(await a.qty(), 2000);
  // הכמות כבר הוכפלה: אסור להזיז, ושמירת ניתוב בלי שינוי בסימון עובדת
  fails(await api.saveRoute({ woId: a.woId, centers: CUT_ROUTE, cutPass: 2 }), /כבר הוכפלה/);
  assert.equal(await a.qty(), 2000);
  must(await api.saveRoute({ woId: a.woId, centers: CUT_ROUTE, cutPass: 1 }));

  // הסימון על החיתוך השני, והחיתוך הראשון כבר עבר בלי הכפלה: אי אפשר להחזיר אליו
  const b = await cutJob("מפעל הכפלה אחרי מעבר", 690000, CUT_ROUTE, 2);
  await b.pass("kba");
  await b.pass("cut", 1000);
  fails(await api.saveRoute({ woId: b.woId, centers: CUT_ROUTE, cutPass: 1 }), /מעבר 1 בחיתוך \(שלב 2\) כבר עבר/);
  assert.deepEqual(await b.marks(), [false, true]);
  assert.equal(await b.qty(), 1000);
  must(await api.saveRoute({ woId: b.woId, centers: CUT_ROUTE, cutPass: 2 }));
  // השטאנץ כבר הפך ליחידות: אין מה להזיז גם בין מעברים שעוד לא עברו
  const c = await cutJob("מפעל הכפלה אחרי שטאנץ", 700000, ["print", "cut", "die", "cut", "cut", "pack"], 2);
  await c.pass("kba");
  await c.pass("cut", 1000);
  await c.pass("bobst", 1000);
  assert.equal(await c.qty(), 40000);
  fails(await api.saveRoute({ woId: c.woId, centers: ["print", "cut", "die", "cut", "cut", "pack"], cutPass: 3 }), /כבר הפך את הכמות ליחידות/);
});

test("copying a job keeps where the cut multiplies and where the die splits (owner 2.11): a repeat of a job marked on the later cut stays there; into a combination only up to the split", async () => {
  const order = async (qty: number) => {
    const jobNo = String(720000 + Math.floor(Math.random() * 9999));
    return must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח", itemCode: `IT-${jobNo}`, description: "מוצר", qty, gross: qty, dueDate: "2026-12-01" })).id;
  };
  const marksOf = async (woId: string, column: "cut_mult" | "split", center: string) =>
    (await raw(`select ${column} as mark from route_steps where work_order_id = $1 and center_id = $2 order by seq`, [woId, center])).map((s: any) => Boolean(s.mark));
  const repeat = async (sourceWoId: string) => must(await api.advanceOrder({ orderId: await order(40000), qty: 40000, gross: 40000, sourceWoId })).id;

  const late = await cutJob("מפעל העתקת הכפלה", 710000, CUT_ROUTE, 2);
  const copied = await repeat(late.woId);
  assert.deepEqual(await marksOf(copied, "cut_mult", "cut"), [false, true], "the repeat keeps the later cut");
  assert.equal(cutPassOf(must(await api.getWo(copied)).steps), 2, "and the route screen shows it");

  const early = await cutJob("מפעל העתקת הכפלה ראשונה", 730000, CUT_ROUTE, 1);
  assert.deepEqual(await marksOf(await repeat(early.woId), "cut_mult", "cut"), [false, false], "the first cut stays the default");

  // הפיצול במעבר השני בשטאנץ: אחרת החיתוך שביניהם היה נספר אחרי הפיצול
  const twice = ["print", "die", "cut", "cut", "die", "pack"];
  const split = await cutJob("מפעל העתקת פיצול", 740000, twice, 2);
  must(await api.saveRoute({ woId: split.woId, centers: twice, cutPass: 2, splitPass: 2 }));
  const splitCopy = await repeat(split.woId);
  assert.deepEqual(await marksOf(splitCopy, "split", "die"), [false, true], "the split stays on the second pass");
  assert.deepEqual(await marksOf(splitCopy, "cut_mult", "cut"), [false, true]);

  // לקומבינציה: הסימון עובר כל עוד הוא לפני הפיצול. אחריו הבנים כבר ביחידות
  const parts = async () => [{ orderId: await order(1000), qty: 1000, ups: 2 }, { orderId: await order(500), qty: 500, ups: 1 }];
  const before = await cutJob("מפעל הכפלה לפני פיצול", 750000, ["print", "cut", "cut", "die", "pack"], 2);
  const comboBefore = must(await api.mergeOrders({ name: "לפני", sourceWoId: before.woId, parts: await parts() }));
  assert.deepEqual(await marksOf(comboBefore.id, "cut_mult", "cut"), [false, true], "into a combination, before the split");
  await raw(`update work_orders set status = 'released' where id = $1`, [comboBefore.id]);
  const comboCopy = must(await api.mergeOrders({ name: "העתק", sourceWoId: comboBefore.id, parts: await parts() }));
  assert.deepEqual(await marksOf(comboCopy.id, "cut_mult", "cut"), [false, true], "a combination copied from a combination keeps it");
  const after = await cutJob("מפעל הכפלה אחרי פיצול", 760000, CUT_ROUTE, 2);
  const comboAfter = must(await api.mergeOrders({ name: "אחרי", sourceWoId: after.woId, parts: await parts() }));
  assert.deepEqual(await marksOf(comboAfter.id, "cut_mult", "cut"), [false], "a mark after the split stays out of the combination");
});

test("cut mark rules: which passes can be picked, what a click does, what the worker is told", () => {
  const places = (fixed = 0, frozen = false, combo = false) => cutPlacesOf(["print", "cut", "die", "cut", "pack"], 2, { combo, fixed, frozen });
  assert.deepEqual(places().map((p) => [p.i, p.pass, p.after, p.open]), [[1, 1, false, true], [3, 2, true, true]], "a regular job can pick the cut after the split");
  assert.equal(activeCutPlace(places(), 2, false)?.i, 3, "and the screen shows it marked");
  assert.deepEqual(places(0, false, true).map((p) => p.open), [true, false], "a combination closes at the die: only before the split");
  assert.equal(activeCutPlace(places(0, false, true), 2, true)?.i, 1);
  assert.deepEqual(places(2).map((p) => p.open), [false, true], "a pass that went by cannot be picked");
  assert.deepEqual(places(0, true).map((p) => p.open), [false, false]);
  // הבעלים: לחיצה על המסומן מחליפה
  assert.equal(cutPassOnClick(places(), 1, 1), 2, "click on the marked pass moves it to the other one");
  assert.equal(cutPassOnClick(places(), 2, 2), 1, "and back");
  assert.equal(cutPassOnClick(places(), 1, 2), 2, "click on the other pass picks it");
  assert.equal(cutPassOnClick(places(0, true), 1, 1), 1, "frozen: stays");
  assert.equal(cutPassOnClick(places(0, false, true), 1, 1), 1, "combination: nowhere to go");
  assert.equal(cutPassOnClick(places(2), 2, 1), 2, "a pass that went by is not picked");
  // מסך התחנה אומר "×2" רק בחיתוך שבאמת מכפיל
  const steps = [{ id: "a", centerId: "cut", seq: 2 }, { id: "b", centerId: "die", seq: 3 }, { id: "c", centerId: "cut", seq: 4, cutMult: true }];
  assert.equal(cutMultipliesAt(steps, "a", 2, null, true), false, "not at the first cut when the mark is on the second");
  assert.equal(cutMultipliesAt(steps, "c", 2, null, true), true);
  assert.equal(cutMultipliesAt(steps, "c", 2, "x", true), false, "already multiplied");
  assert.equal(cutMultipliesAt(steps, "c", 2, null, false), false, "already in units");
  const effect = { qty: 2778, perSheet: 10, sheetCut: 2, qtyInSheets: true };
  assert.match(cutEffect({ ...effect, step: 5, after: false }), /2,778 גיליונות הופכים ל־5,556.*27,780 יח׳/);
  assert.match(cutEffect({ ...effect, step: 8, after: true }), /2,778 גיליונות שלמים.*27,780 יח׳.*לא מכפיל שוב/);
  assert.equal(cutEffect({ ...effect, qtyInSheets: false, step: 5, after: false }), "");
  assert.equal(cutEffect({ ...effect, sheetCut: 1, step: 5, after: false }), "");
});

test("paper has no rework pass: no '+' on the paper tile (rule), and the server refuses a route with paper twice", async () => {
  assert.equal(canRework("paper"), false);
  assert.equal(canRework("ship"), false);
  assert.equal(canRework("print"), true);
  const uid = `rw-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל נייר בלי מעבר" }));
  const jobNo = String(600000 + Math.floor(Math.random() * 9999));
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח", itemCode: `IT-${jobNo}`, description: "מוצר", qty: 1000, gross: 1000, dueDate: "2026-12-01" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 1000, gross: 1000 }));
  fails(await api.saveRoute({ woId, centers: ["paper", "die", "paper"] }), /לנייר אין מעבר נוסף/);
  fails(await api.saveRoute({ woId, centers: ["paper", "paper", "die"] }), /לנייר אין מעבר נוסף/);
  must(await api.saveRoute({ woId, centers: ["paper", "die", "glue"] }));
});
