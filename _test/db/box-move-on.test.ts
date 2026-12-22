// תווית מיכל ומה שאחריה (בעלים 3.11, 190443): "לאחר הפקת תווית המיכל צריך להשאיר את האפשרות לדווח שילוט משטח",
// "החומר עבר לתחנת האריזה ... רשומה כמות בתחנה 0 - אמור להיות 1920". ודיווח מעל היתרה: "צריך באישור מנהל לדווח יותר (בכל התחנות)".
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as box from "@/lib/mes/box-api";
import * as pallet from "@/lib/mes/pallet-api";
import { jobInstructions } from "@/lib/mes/traits-api";
import { parseScrapSummary } from "@/lib/mes/rules/scrap-log";
import { labelRange, palletPlan, palletStep, shortfall } from "@/lib/mes/rules/pallet-run";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
function fails<T>(r: R<T>, re: RegExp) {
  assert.equal(r.ok, false, "expected a refusal");
  assert.match((r as { error: string }).error, re);
}

let jobSeq = 770000;
async function plant() {
  const uid = `bx-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל תוויות" }));
  return { ...p, uid };
}
async function running(plantId: string, centers: string[], qty = 1000) {
  const jobNo = String(++jobSeq);
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח", itemCode: `IT-${jobNo}`, description: "מוצר", qty, gross: qty, dueDate: "2026-12-01" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty, gross: qty }));
  must(await api.saveRoute({ woId, centers }));
  must(await api.releaseWork([woId]));
  await start(plantId, woId, centers[0]!);
  return { woId, jobNo, orderId };
}
async function start(plantId: string, woId: string, center: string) {
  const machine = (await raw(`select id from machines where plant_id = $1 and center_id = $2 limit 1`, [plantId, center]))[0] as any;
  must(await api.startSetup({ woId, machineId: machine.id }));
  must(await api.startRun(woId));
}
const job = async (woId: string) => (await raw(`select qty, gross_qty, boxed_here, status from work_orders where id = $1`, [woId]))[0] as any;
const active = async (woId: string) => ((await raw(`select center_id from route_steps where work_order_id = $1 and status = 'active' order by seq`, [woId])) as any[]).map((s) => s.center_id);
const labels = (woId: string, totalQty: number, unitsPerBox = 100, more: object = {}) => box.createBoxLabels({ woId, totalQty, unitsPerBox, spool: false, ...more });

test("labelled goods stay at the station: the balance goes down, the station still has them, and advancing takes everything (190443: 0 at packing, should be 1,920)", async () => {
  const p = await plant();
  const { woId, jobNo } = await running(p.plantId, ["glue", "pack", "ship"], 1920);
  assert.equal(must(await labels(woId, 1800)).remain, 120);
  let w = await job(woId);
  assert.deepEqual([w.qty, w.boxed_here], [120, 1800], "the balance to label, and what got a label");
  const view = must(await api.getStation(woId));
  assert.equal(view.wo.qty, 120);
  assert.equal(view.wo.boxedHere, 1800);
  assert.equal(view.arrivedQty, 1920, "what reached the station is still 1,920");
  assert.equal(must(await api.listQueue("glue")).find((r) => r.id === woId)!.qty, 1920, "the queue says what's at the station");

  must(await labels(woId, 120));
  w = await job(woId);
  assert.deepEqual([w.qty, w.boxed_here, w.status], [0, 1920, "released"], "all labelled, the job isn't closed");
  must(await api.finishStep({ woId }));
  w = await job(woId);
  assert.deepEqual([w.qty, w.boxed_here, await active(woId)], [1920, 0, ["pack"]], "packing gets the whole 1,920");
  const moves = must(await api.getInquiry(woId)).movements;
  assert.match(moves.find((m) => m.kind === "finish")!.summary, /כולל 1,920 במיכלים/);

  // באריזה: אפשר שלט על הכל, וכל הכמות מגיעה למשלוח
  await start(p.plantId, woId, "pack");
  must(await api.finishStep({ woId }));
  assert.deepEqual(await active(woId), ["ship"]);
  const ship = must(await api.listShipCandidates()).find((c) => c.jobNo === jobNo)!;
  assert.equal(ship.qty, 1920, "the warehouse has it all");
});

test("after labels the pallet sign is still there: the pallet takes what got a label first, then the balance, and closes the job only when nothing is left", async () => {
  const p = await plant();
  // לא התחנה הראשונה: שם יש 10% חופשי
  const { woId } = await running(p.plantId, ["print", "glue", "pack", "ship"], 1920);
  must(await api.finishStep({ woId }));
  await start(p.plantId, woId, "glue");
  must(await labels(woId, 1800));
  // 900 מהמיכלים: היתרה לא זזה
  const first = must(await pallet.createPallet({ woId, qty: 900, print: false }));
  assert.equal(first.remain, 1020, "1,020 are left at the station");
  let w = await job(woId);
  assert.deepEqual([w.qty, w.boxed_here, w.status], [120, 900, "released"]);
  const sub = await raw(`select qty, wo_no from work_orders where id = (select dest_wo_id from pallets where source_wo_id = $1 order by created_at desc limit 1)`, [woId]);
  assert.equal(Number((sub[0] as any).qty), 900);
  assert.equal(must(await api.getStation(woId)).arrivedQty, 1920, "what left still counts as what arrived");
  // גדול ממה שיש בתחנה: מותר עכשיו גם בתחנה מאוחרת (הבעלים 6.12, 1003460/19), מול מה שהגיע (1,920). מעל 10% — רק באישור העובד
  fails(await pallet.createPallet({ woId, qty: 1300, print: false }), /מעל מה שהגיע לתחנה \(1,920\).*צריך אישור העובד/);
  // 1,000: 900 מהמיכלים ו־100 מהיתרה
  must(await pallet.createPallet({ woId, qty: 1000, print: false }));
  w = await job(woId);
  assert.deepEqual([w.qty, w.boxed_here, w.status], [20, 0, "released"]);
  // ביטול המשטח מחזיר גם את מה שבמיכלים
  const palletMove = must(await api.getInquiry(woId)).movements.find((m) => m.kind === "pallet" && m.canUndo)!;
  must(await api.undoMovement({ id: palletMove.id, reason: "בדיקה" }));
  w = await job(woId);
  assert.deepEqual([w.qty, w.boxed_here], [120, 900]);
  // הכל: הפקע נסגרת בתחנה
  const last = must(await pallet.createPallet({ woId, qty: 1020, print: false }));
  assert.equal(last.remain, 0);
  w = await job(woId);
  assert.deepEqual([w.qty, w.boxed_here, w.status], [0, 0, "done"]);
});

test("scrap can come from goods that already have a label: first the balance, then them; undo returns both", async () => {
  const p = await plant();
  const { woId } = await running(p.plantId, ["print", "glue", "pack"], 1000);
  must(await api.finishStep({ woId }));
  await start(p.plantId, woId, "glue");
  must(await labels(woId, 900));
  assert.deepEqual(must(await api.reportScrap({ woId, qty: 150, reason: "הדבקה" })), { qty: 0, scrap: 150, closed: false });
  let w = await job(woId);
  assert.deepEqual([w.qty, w.boxed_here], [0, 850]);
  assert.match(must(await api.getInquiry(woId)).movements.find((m) => m.kind === "scrap")!.summary, /יתרה 1,000 → 850/);
  fails(await api.reportScrap({ woId, qty: 851, reason: "הדבקה" }), /גדול מיתרת הפקע \(850\)/);
  must(await api.undoMovement({ id: must(await api.getInquiry(woId)).movements.find((m) => m.kind === "scrap")!.id, reason: "בדיקה" }));
  w = await job(woId);
  assert.deepEqual([w.qty, w.boxed_here], [100, 900]);
});

test("'the quantity is finished' with no open report (owner 9.11, 190944/1/1: the worker came back after stopping, and 'yes, scrap' did nothing): it lands on the station's last report and closes the job", async () => {
  const p = await plant();
  const { woId } = await running(p.plantId, ["print", "glue", "pack", "ship"], 4500);
  must(await api.finishStep({ woId }));
  await start(p.plantId, woId, "glue");
  must(await labels(woId, 4440, 300));
  must(await pallet.createPallet({ woId, qty: 4440, print: false }));
  must(await api.clearRun(woId));
  fails(await api.reportScrap({ woId, qty: 60, reason: "אחר" }), /אין דיווח פעיל/);
  fails(await api.reportScrap({ woId, qty: 50, reason: "אחר", closeRest: true }), /להתחיל עבודה/);
  assert.deepEqual(must(await api.reportScrap({ woId, qty: 60, reason: "אחר", closeRest: true })), { qty: 0, scrap: 60, closed: true });
  const w = await job(woId);
  assert.deepEqual([w.qty, w.status, await active(woId)], [0, "done", []]);
  const card = must(await api.getJobCard(woId));
  assert.equal(card.stations.find((s) => s.centerId === "glue")?.scrap, 60, "the scrap shows on the card");
});

test("scrap that empties the station closes the job there, and undo puts it back (191836: 4,440 on a pallet, 60 scrap, stuck at glue with 0)", async () => {
  const p = await plant();
  const { woId } = await running(p.plantId, ["print", "glue", "pack", "ship"], 4500);
  must(await api.finishStep({ woId }));
  await start(p.plantId, woId, "glue");
  must(await labels(woId, 4440, 300));
  must(await pallet.createPallet({ woId, qty: 4440, print: false }));
  let w = await job(woId);
  assert.deepEqual([w.qty, w.boxed_here, w.status], [60, 0, "released"]);
  assert.deepEqual(must(await api.reportScrap({ woId, qty: 60, reason: "אחר" })), { qty: 0, scrap: 60, closed: true });
  w = await job(woId);
  assert.deepEqual([w.qty, w.boxed_here, w.status, await active(woId)], [0, 0, "done", []], "closed at glue, nothing waits there");
  assert.equal(must(await api.listQueue("glue")).some((r) => r.id === woId), false, "gone from the glue queue");
  const open = await raw(`select count(*)::int as n from runs where work_order_id = $1 and phase in ('setup', 'run')`, [woId]);
  assert.equal(Number((open[0] as any).n), 0, "the machine is free");
  const move = must(await api.getInquiry(woId)).movements.find((m) => m.kind === "scrap")!;
  assert.match(move.summary, /הפקע נסגרה בהדבקה: לא נשארה כמות/);
  must(await api.undoMovement({ id: move.id, reason: "בדיקה" }));
  w = await job(woId);
  assert.deepEqual([w.qty, w.status, await active(woId)], [60, "released", ["glue"]], "undo: back at glue with 60");

  // פחת חלקי לא סוגר. הביטול לא החזיר את המכונה לעבודה: מתחילים שוב
  await start(p.plantId, woId, "glue");
  assert.deepEqual(must(await api.reportScrap({ woId, qty: 20, reason: "הדבקה" })), { qty: 40, scrap: 20, closed: false });
  assert.deepEqual(await active(woId), ["glue"]);
});

test("the scrap log: every report with station, cause and who, also from the job a pallet came from; the station flags it (owner 6.11)", async () => {
  const p = await plant();
  const { woId } = await running(p.plantId, ["print", "glue", "pack", "ship"], 1000);
  must(await api.reportScrap({ woId, qty: 30, reason: "הדפסה" }));
  must(await api.finishStep({ woId }));
  await start(p.plantId, woId, "glue");
  must(await api.reportScrap({ woId, qty: 20, reason: "" }));
  must(await pallet.createPallet({ woId, qty: 500, print: false }));
  const child = (await raw(`select dest_wo_id as id from pallets where source_wo_id = $1 and kind <> 'job'`, [woId]))[0] as any;

  const own = must(await jobInstructions(woId)).scraps;
  assert.deepEqual(own.map((s) => [s.qty, s.unit, s.center, s.reason, s.actor]), [[20, "יח׳", "הדבקה", "", "מנהל"], [30, "יח׳", "הדפסה", "הדפסה", "מנהל"]], "newest first, with who reported");
  const fromParent = must(await jobInstructions(child.id)).scraps;
  assert.equal(fromParent.length, 2, "the pallet's job sees the scrap of the job it came from");
  assert.equal(must(await api.getStation(child.id)).scrapReports, 2, "the instructions button is flagged at the next station");

  // ביטול יורד מהיומן
  const scrapMove = must(await api.getInquiry(woId)).movements.find((m) => m.kind === "scrap" && m.canUndo);
  if (scrapMove) {
    must(await api.undoMovement({ id: scrapMove.id, reason: "בדיקה" }));
    assert.equal(must(await jobInstructions(woId)).scraps.length, 1);
  }

  const clean = await running(p.plantId, ["print", "glue"], 100);
  assert.equal(must(await api.getStation(clean.woId)).scrapReports, 0, "no scrap, no flag");
});

test("migration 0169 closes the jobs scrapped to 0 before the fix, only while they stand so; undo puts them back", async () => {
  const p = await plant();
  const stuck = async (woNo: string, keepOpen = false) => {
    const { woId } = await running(p.plantId, ["print", "glue", "pack", "ship"], 4500);
    must(await api.finishStep({ woId }));
    await start(p.plantId, woId, "glue");
    must(await pallet.createPallet({ woId, qty: 4440, print: false }));
    if (!keepOpen) must(await api.clearRun(woId));
    // המצב בחי: 60 פחת לפני התיקון השאירו אותה ברצפה עם 0, והמכונה פתוחה
    await raw(`update work_orders set wo_no = $2, qty = 0 where id = $1`, [woId, woNo]);
    await raw(`insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot) values ($1, $2, $3, 'scrap', 'דיווח פחת: 60 יח׳ בהדבקה · נובע משלב אחר · יתרה 60 → 0', $4, '{}')`, [crypto.randomUUID(), p.plantId, woId, p.uid]);
    return woId;
  };
  const notListed = await stuck("191837");
  const movedOn = await stuck("191838");
  const woId = await stuck("191836", true);
  await raw(`update work_orders set qty = 5 where id = $1`, [movedOn]);
  const file = new URL("../../migrations/0169_scrapped_to_zero_closed.sql", import.meta.url);
  await raw(readFileSync(file, "utf8"));
  await raw(readFileSync(file, "utf8"));
  assert.equal((await job(notListed)).status, "released", "only the jobs checked on live");
  assert.equal((await job(movedOn)).status, "released", "not 0 any more: untouched");
  const w = await job(woId);
  assert.deepEqual([w.status, await active(woId)], ["done", []]);
  const open = await raw(`select count(*)::int as n from runs where work_order_id = $1 and phase in ('setup', 'run')`, [woId]);
  assert.equal(Number((open[0] as any).n), 0, "the machine is free");
  const moves = must(await api.getInquiry(woId)).movements.filter((m) => m.kind === "finish" && /נסגרה בהדבקה/.test(m.summary));
  assert.equal(moves.length, 1, "one movement, also when run twice");
  must(await api.undoMovement({ id: moves[0]!.id, reason: "בדיקה" }));
  assert.deepEqual([(await job(woId)).status, await active(woId)], ["released", ["glue"]]);
});

test("labels by pallet: pallet data saved on the job, each pallet labels its cartons with running numbers, the station knows what left (owner 6.11)", async () => {
  const p = await plant();
  // 300 בקרטון, 8 בקומה, 5 קומות = 12,000 במשטח. 46,500 בתחנה: 3 מלאים ואחרון של 10,500
  const { woId } = await running(p.plantId, ["print", "glue", "pack", "ship"], 46500);
  must(await api.finishStep({ woId }));
  await start(p.plantId, woId, "glue");
  must(await api.savePackData({ woId, values: { perCarton: "300", perLayer: "8", layers: "5", cartonsPerPallet: "40" } }));
  const view = must(await api.getStation(woId));
  const plan = palletPlan(view.pack?.fields)!;
  assert.deepEqual(plan, { perCarton: 300, perLayer: 8, layers: 5, cartons: 40, perPallet: 12000 });
  assert.deepEqual(palletStep(plan, 46500, view.outHere.pallets), { next: 1, total: 4, qty: 12000, last: false, empty: false });

  // לחיצה: מדבקות המשטח (1–40 מתוך 155) ואז המשטח
  const first = must(await labels(woId, 12000, 300, { series: true }));
  assert.deepEqual([first.boxes[0]!.boxNo, first.boxes.at(-1)!.boxNo, first.boxes[0]!.boxCount, first.boxes.length], [1, 40, 155, 40]);
  must(await pallet.createPallet({ woId, qty: 12000, print: false }));
  let v = must(await api.getStation(woId));
  assert.deepEqual(v.outHere, { pallets: 1, qty: 12000, labels: 40 });
  assert.deepEqual(palletStep(plan, v.wo.qty + v.wo.boxedHere, v.outHere.pallets), { next: 2, total: 4, qty: 12000, last: false, empty: false });

  // השני ממשיך את המספור
  const second = must(await labels(woId, 12000, 300, { series: true }));
  assert.deepEqual([second.boxes[0]!.boxNo, second.boxes.at(-1)!.boxNo, second.boxes[0]!.boxCount], [41, 80, 155]);
  must(await pallet.createPallet({ woId, qty: 12000, print: false }));

  // אחרון חלקי: 9,900 מתוך 22,500 שנשארו — 33 קרטונים, ונשארות 12,600
  v = must(await api.getStation(woId));
  const part = must(await labels(woId, 9900, 300, { series: true }));
  assert.deepEqual([part.boxes[0]!.boxNo, part.boxes.length], [81, 33]);
  must(await pallet.createPallet({ woId, qty: 9900, print: false }));
  v = must(await api.getStation(woId));
  assert.deepEqual([v.outHere.pallets, v.wo.qty + v.wo.boxedHere], [3, 12600]);

  // הכמות הסתיימה: היתרה כפחת, הפקע נסגרת בהדבקה
  const short = shortfall({ arrived: v.arrivedQty, packed: v.outHere.qty, left: 12600, ordered: v.wo.qtyOrdered });
  assert.deepEqual(short, { scrap: 12600, belowOrder: 12600, ask: true });
  assert.equal(must(await api.reportScrap({ woId, qty: 12600, reason: "אחר" })).closed, true);
  assert.deepEqual([(await job(woId)).status, await active(woId)], ["done", []]);
});

test("pallet run arithmetic", () => {
  assert.equal(palletPlan({ perCarton: "300", perLayer: "8" }), null, "no layers: the window asks");
  const plan = palletPlan({ perCarton: "250", perLayer: "6", layers: "4" })!;
  assert.equal(plan.perPallet, 6000);
  assert.deepEqual(palletStep(plan, 5000, 2), { next: 3, total: 3, qty: 5000, last: true, empty: false }, "less than a pallet is the last one");
  assert.deepEqual(palletStep(plan, 0, 4), { next: 5, total: 4, qty: 0, last: false, empty: true });
  assert.deepEqual(labelRange(80, 9900, 300), { from: 81, to: 113, cartons: 33 });
  assert.deepEqual(labelRange(0, 1001, 500), { from: 1, to: 3, cartons: 3 }, "a part carton gets its own label");
  assert.deepEqual(shortfall({ arrived: 46500, packed: 45900, left: 600, ordered: 46000 }), { scrap: 600, belowOrder: 100, ask: true });
  assert.deepEqual(shortfall({ arrived: 1000, packed: 1000, left: 0, ordered: 900 }), { scrap: 0, belowOrder: 0, ask: false });
});

test("reading a scrap line", () => {
  assert.deepEqual(parseScrapSummary("דיווח פחת: 60 יח׳ בהדבקה · נובע משלב אחר · יתרה 60 → 0"), { qty: 60, unit: "יח׳", center: "הדבקה", reason: "אחר" });
  assert.deepEqual(parseScrapSummary("דיווח פחת: 1,200 גיליונות בהדפסה · יתרה 5,000 → 3,800"), { qty: 1200, unit: "גיליונות", center: "הדפסה", reason: "" });
  assert.deepEqual(parseScrapSummary("דיווח פחת: 60 יח׳ בהדבקה · יתרה 60 → 0 · הפקע נסגרה בהדבקה: לא נשארה כמות"), { qty: 60, unit: "יח׳", center: "הדבקה", reason: "" });
  assert.equal(parseScrapSummary("סומן לזריקה"), null);
});

test("the job card: what got a label is part of the job, at the station and after it, and isn't above the order (190443: \"1,800 מעל ההזמנה\")", async () => {
  const p = await plant();
  const { woId } = await running(p.plantId, ["glue", "pack", "ship"], 1920);
  must(await labels(woId, 1800));
  let rows = must(await api.searchJobs({ q: String(jobSeq) })).rows.filter((r) => r.id === woId);
  assert.equal(rows[0]!.qty, 1920, "the search lists what's there");
  must(await api.finishStep({ woId }));
  rows = must(await api.searchJobs({ q: String(jobSeq) })).rows.filter((r) => r.id === woId);
  assert.equal(rows[0]!.qty, 1920);
});

test("a job opened with 0 in the old system still moves on when advanced; only what was scrapped closes", async () => {
  const p = await plant();
  const { woId } = await running(p.plantId, ["print", "die"], 800);
  await raw(`select set_config('nativ.legacy_sync', 'on', false)`);
  await raw(`update work_orders set qty = 0, gross_qty = 0 where id = $1`, [woId]);
  await raw(`select set_config('nativ.legacy_sync', '', false)`);
  must(await api.finishStep({ woId }));
  const w = await job(woId);
  assert.equal(w.status, "released");
  assert.deepEqual(await active(woId), ["die"]);
});

test("a pallet of the same job on a machine: a job with labels can't join it, and the list says why before anyone tries", async () => {
  const p = await plant();
  const { woId } = await running(p.plantId, ["print", "glue"], 1000);
  const madeA = must(await pallet.createPallet({ woId, qty: 300, print: false }));
  const madeB = must(await pallet.createPallet({ woId, qty: 200, print: false }));
  const ids = (await raw(`select id, wo_no from work_orders where wo_no in ($1, $2)`, [madeA.destWoNo, madeB.destWoNo])) as any[];
  const a = ids.find((x) => x.wo_no === madeA.destWoNo).id;
  const b = ids.find((x) => x.wo_no === madeB.destWoNo).id;
  await start(p.plantId, b, "glue");
  must(await labels(a, 100));
  const list = must(await pallet.palletsToMerge(a));
  assert.match(list.find((x) => x.id === b)!.blocked, /מיכלים עם תווית/);
});

test("a combination with labels at the cut: a pallet takes its share of each child, and only an empty mother hands them over", async () => {
  const p = await plant();
  const jobNo = String(++jobSeq);
  const a = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח", itemCode: `A-${jobNo}`, description: "א", qty: 2000, gross: 2000, dueDate: "2026-12-01" }));
  const jobNo2 = String(++jobSeq);
  const b = must(await api.createOrder({ jobNo: jobNo2, orderNo: `PO-${jobNo2}`, customer: "לקוח", itemCode: `B-${jobNo2}`, description: "ב", qty: 2000, gross: 2000, dueDate: "2026-12-01" }));
  const sheet = must(await api.mergeOrders({ name: "", parts: [{ orderId: a.id, qty: 2000, ups: 2 }, { orderId: b.id, qty: 2000, ups: 2 }] }));
  const mother = sheet.id;
  must(await api.saveRoute({ woId: mother, centers: ["cut", "die", "pack"] }));
  must(await api.releaseWork([mother]));
  await start(p.plantId, mother, "cut");
  must(await labels(mother, 200));
  // 300 מתוך 1,000: 200 מהמיכלים, 100 מהיתרה. לכל בן 600 מתוך 2,000
  must(await pallet.createPallet({ woId: mother, qty: 300, print: false }));
  const w = await job(mother);
  assert.deepEqual([w.qty, w.boxed_here, w.status], [700, 0, "released"]);
  const parts = (await raw(`select qty from wo_parts where parent_wo_id = $1 order by item_code`, [mother])) as any[];
  assert.deepEqual(parts.map((x) => Number(x.qty)), [1400, 1400]);
});

test("cartons on the note: labels on part of a pallet, the rest by units per carton; more labels than goods say nothing", async () => {
  const { palletParts } = await import("@/lib/mes/rules/ship-scan");
  assert.deepEqual(palletParts(1000, 100, [{ count: 10, units: 100 }]), [{ count: 10, units: 100 }], "labels that add up");
  assert.deepEqual(palletParts(1000, 100, [{ count: 8, units: 100 }]), [{ count: 10, units: 100 }], "800 labelled, 200 not yet");
  assert.deepEqual(palletParts(1000, 100, [{ count: 20, units: 100 }]), [{ count: 10, units: 100 }], "labelled at two stations");
  assert.deepEqual(palletParts(1000, 0, [{ count: 8, units: 100 }]), [], "no units per carton: no exact split");
  assert.deepEqual(palletParts(1000, 300), [{ count: 3, units: 300 }, { count: 1, units: 100 }]);
});

test("undo across the fix: labels and an advance from before 3.11, then migration 0150, then undo both: the quantity is right, not twice", async () => {
  const p = await plant();
  const { woId } = await running(p.plantId, ["glue", "pack"], 1920);
  must(await labels(woId, 1920));
  must(await api.finishStep({ woId }));
  // כמו לפני התיקון: בלי took, בצילום הסיום אין כמות, והכמות נעלמה
  await raw(`update movements set snapshot = (snapshot::jsonb - 'took')::text where work_order_id = $1 and kind = 'box'`, [woId]);
  await raw(`update movements set snapshot = (snapshot::jsonb - 'qty' - 'grossQty' - 'boxedHere')::text where work_order_id = $1 and kind = 'finish'`, [woId]);
  await raw(`update work_orders set qty = 0, boxed_here = 0 where id = $1`, [woId]);
  const script = readFileSync("migrations/0150_boxed_here.sql", "utf8").replace(/^--.*$/gm, "");
  await raw(`select set_config('nativ.legacy_sync', 'on', false)`);
  for (const s of script.split(/;\s*\n/).map((x) => x.trim()).filter(Boolean).filter((x) => !/^set local/.test(x))) await raw(s);
  await raw(`select set_config('nativ.legacy_sync', '', false)`);
  assert.equal((await job(woId)).qty, 1920);
  const moves = async () => must(await api.getInquiry(woId)).movements;
  must(await api.undoMovement({ id: (await moves()).find((m) => m.kind === "finish")!.id, reason: "בדיקה" }));
  must(await api.undoMovement({ id: (await moves()).find((m) => m.kind === "box" && m.canUndo)!.id, reason: "בדיקה" }));
  const w = await job(woId);
  assert.deepEqual([w.qty, w.boxed_here], [1920, 0], "not 3,840");
});

test("undo of old labels on a job the migration didn't raise: all of it goes back to the balance", async () => {
  const p = await plant();
  const closed = await running(p.plantId, ["print", "glue", "pack"], 1000);
  must(await api.finishStep({ woId: closed.woId }));
  await start(p.plantId, closed.woId, "glue");
  must(await labels(closed.woId, 800));
  // כמו לפני התיקון: בלי took, ואחרי ביטול של משטח ישן שסגר אותה: יתרה 200, ושום דבר לא רשום כתווית
  await raw(`update movements set snapshot = (snapshot::jsonb - 'took')::text where work_order_id = $1 and kind = 'box'`, [closed.woId]);
  await raw(`update work_orders set qty = 200, boxed_here = 0 where id = $1`, [closed.woId]);
  must(await api.undoMovement({ id: must(await api.getInquiry(closed.woId)).movements.find((m) => m.kind === "box" && m.canUndo)!.id, reason: "בדיקה" }));
  assert.equal((await job(closed.woId)).qty, 1000, "all of it, or 800 would be lost");
});

test("a balance of 0 with labels left: a pallet of part of them doesn't close the job", async () => {
  const p = await plant();
  const { woId } = await running(p.plantId, ["glue", "pack"], 1000);
  must(await labels(woId, 1000));
  const made = must(await pallet.createPallet({ woId, qty: 400, print: false }));
  assert.equal(made.remain, 600);
  const w = await job(woId);
  assert.deepEqual([w.qty, w.boxed_here, w.status], [0, 600, "released"]);
  assert.deepEqual(await active(woId), ["glue"]);
});

test("undo goes back along the chain: advancing, then the labels", async () => {
  const p = await plant();
  const { woId } = await running(p.plantId, ["glue", "pack"], 1000);
  must(await labels(woId, 800));
  must(await api.finishStep({ woId }));
  assert.equal((await job(woId)).qty, 1000);
  const moves = async () => must(await api.getInquiry(woId)).movements;
  must(await api.undoMovement({ id: (await moves()).find((m) => m.kind === "finish")!.id, reason: "בדיקה" }));
  let w = await job(woId);
  assert.deepEqual([w.qty, w.boxed_here, await active(woId)], [200, 800, ["glue"]]);
  must(await api.undoMovement({ id: (await moves()).find((m) => m.kind === "box" && m.canUndo)!.id, reason: "בדיקה" }));
  w = await job(woId);
  assert.deepEqual([w.qty, w.boxed_here], [1000, 0]);
});

test("first station: up to 10% passes, above it a warning that the worker at the station approves (owner 16.11)", async () => {
  const p = await plant();
  const { woId } = await running(p.plantId, ["print", "die"], 1000);
  fails(await pallet.createPallet({ woId, qty: 1110, print: false }), /צריך אישור העובד בתחנה/);
  const member = (await raw(`select role, roles from members where user_id = $1`, [p.uid]))[0] as any;
  await raw(`update members set role = 'operator', roles = '' where user_id = $1`, [p.uid]);
  must(await pallet.createPallet({ woId, qty: 1110, print: false, overOk: true }));
  await raw(`update members set role = $2, roles = $3 where user_id = $1`, [p.uid, member.role, member.roles]);
  assert.match(must(await api.getInquiry(woId)).movements.find((m) => m.kind === "pallet")!.summary, /\+110 \(11%\) · אושר בתחנה/);
});

test("a worker who rejects at the first station gets up to the opened quantity, as the rule says", async () => {
  const p = await plant();
  const { woId } = await running(p.plantId, ["print", "die"], 1000);
  must(await api.reportScrap({ woId, qty: 300, reason: "הדפסה" }));
  const check = must(await pallet.palletMergeOptions({ woId, qty: 1300 }));
  assert.equal(check.overrun?.capped, 1000);
  const made = must(await pallet.createPallet({ woId, qty: 1300, print: false, overReject: true }));
  assert.equal(made.qty, 1000);
  assert.match(must(await api.getInquiry(woId)).movements.find((m) => m.kind === "pallet")!.summary, /חריגה נדחתה בתחנה: 300 מעל הכמות שנפתחה \(1,000\) נזרקו/);
});

test("(owner 3.11: \"אח\"כ רק תחנה ראשונה קובעת כפי שהכלל הקיים אומר\"): above the balance only on a first-station pallet, and the worker approves; a manager can't push past it anywhere else", async () => {
  const p = await plant();
  const first = await running(p.plantId, ["print", "glue", "pack"], 1000);
  {
    // התחנה הראשונה: עד 10% בלי שאלה, מעל זה העובד מאשר ולא צריך מנהל
    const member = (await raw(`select role, roles from members where user_id = $1`, [p.uid]))[0] as any;
    fails(await pallet.createPallet({ woId: first.woId, qty: 1110, print: false }), /צריך אישור העובד/);
    await raw(`update members set role = 'operator', roles = '' where user_id = $1`, [p.uid]);
    const made = must(await pallet.createPallet({ woId: first.woId, qty: 1110, print: false, overOk: true }));
    assert.equal(made.qty, 1110);
    assert.match(must(await api.getInquiry(first.woId)).movements.find((m) => m.kind === "pallet")!.summary, /\+110 \(11%\) · אושר בתחנה/);
    await raw(`update members set role = $2, roles = $3 where user_id = $1`, [p.uid, member.role, member.roles]);
    // תחנה אחרת (הבעלים 6.12, 1003460/19: הספירה בתחנה היא האמת): אותו כלל מול מה שהגיע לתחנה (1,110) — מעל 10% רק באישור העובד,
    // ואישור מנהל לא מחליף אותו. תווית לא עוברת את היתרה בלי overOk באף תחנה
    const later = await raw(`select dest_wo_id as id from pallets where id = $1`, [made.id]);
    const sub = (later[0] as any).id as string;
    await start(p.plantId, sub, "glue");
    fails(await pallet.createPallet({ woId: sub, qty: 1300, print: false, managerOk: true }), /^הדיווח מעל מה שהגיע לתחנה \(1,110\) ב־190 \(17\.1%\)/);
    fails(await labels(sub, 1200, 100, { managerOk: true }), /^הכמות גדולה מהיתרה בתחנה$/);
    must(await labels(sub, 1110));
    assert.equal((await job(sub)).boxed_here, 1110, "labels within the balance as always");
  }
});

test("everything scrapped: the job closes here at once, nothing goes on with 0", async () => {
  const p = await plant();
  const { woId } = await running(p.plantId, ["print", "die", "ship"], 800);
  // בעלים 6.11: לא מחכים ל"קידום יתרה" — הפחת שמרוקן את התחנה סוגר
  assert.equal(must(await api.reportScrap({ woId, qty: 800, reason: "הדפסה" })).closed, true);
  const w = await job(woId);
  assert.deepEqual([w.qty, w.status, await active(woId)], [0, "done", []]);
  assert.equal(must(await api.listQueue("die")).some((r) => r.id === woId), false, "no row of 0 in the next queue");
  const moves = must(await api.getInquiry(woId)).movements;
  assert.match(moves.find((m) => m.kind === "scrap")!.summary, /הפקע נסגרה בהדפסה: לא נשארה כמות/);
  must(await api.undoMovement({ id: moves.find((m) => m.kind === "scrap")!.id, reason: "בדיקה" }));
  assert.equal((await job(woId)).status, "released");
  assert.deepEqual(await active(woId), ["print"]);
});

test("a pallet with labels doesn't join a merge, and says why", async () => {
  const p = await plant();
  const { woId, jobNo } = await running(p.plantId, ["print", "glue"], 1000);
  const made = must(await pallet.createPallet({ woId, qty: 300, print: false }));
  const made2 = must(await pallet.createPallet({ woId, qty: 200, print: false }));
  const ids = (await raw(`select id, wo_no from work_orders where wo_no in ($1, $2)`, [made.destWoNo, made2.destWoNo])) as any[];
  const a = ids.find((x) => x.wo_no === made.destWoNo).id;
  const b = ids.find((x) => x.wo_no === made2.destWoNo).id;
  await start(p.plantId, a, "glue");
  must(await labels(a, 300));
  must(await api.clearRun(a));
  const list = must(await pallet.palletsToMerge(b));
  assert.match(list.find((x) => x.id === a)!.blocked, /מיכלים עם תווית/, jobNo);
  fails(await pallet.mergePallets({ woId: b, from: [a] }), /כבר לא זמין/);
});

test("migration 0150: labels at the current station stay as labelled goods; labels at a station the job left go back to the job (190443), once", async () => {
  const p = await plant();
  const here = await running(p.plantId, ["glue", "pack"], 1000);
  must(await labels(here.woId, 400));
  must(await api.clearRun(here.woId));
  const left = await running(p.plantId, ["glue", "pack", "ship"], 1920);
  must(await labels(left.woId, 1920));
  must(await api.finishStep({ woId: left.woId }));
  must(await api.clearRun(left.woId).then((r) => (r.ok ? r : { ok: true as const, data: true })));
  // תווית לפני שטאנץ שכבר נסגר: הכמות מאז הוכפלה, ולא מחזירים אחד לאחד
  const beforeDie = await running(p.plantId, ["cut", "die", "pack"], 1000);
  must(await labels(beforeDie.woId, 100));
  await raw(`update route_steps set status = 'done' where work_order_id = $1 and center_id in ('cut', 'die')`, [beforeDie.woId]);
  await raw(`update route_steps set status = 'active' where work_order_id = $1 and center_id = 'pack'`, [beforeDie.woId]);
  await raw(`update work_orders set qty = 3600, boxed_here = 0 where id = $1`, [beforeDie.woId]);
  // המצב לפני התיקון: התווית ירדה מהכמות, והסחורה "נעלמה" ביציאה מהתחנה
  await raw(`update work_orders set boxed_here = 0 where id = $1`, [here.woId]);
  await raw(`update work_orders set qty = 0, boxed_here = 0 where id = $1`, [left.woId]);
  await raw(`delete from movements where id like 'lgb-%'`);
  const script = readFileSync("migrations/0150_boxed_here.sql", "utf8").replace(/^--.*$/gm, "");
  const statements = script.split(/;\s*\n/).map((s) => s.trim()).filter(Boolean).filter((s) => !/^set local/.test(s));
  const run = async () => {
    await raw(`select set_config('nativ.legacy_sync', 'on', false)`);
    for (const s of statements) await raw(s);
    await raw(`select set_config('nativ.legacy_sync', '', false)`);
  };
  await run();
  let w = await job(here.woId);
  assert.deepEqual([w.qty, w.boxed_here], [600, 400], "still at the station");
  w = await job(left.woId);
  assert.deepEqual([w.qty, w.boxed_here, w.gross_qty], [1920, 0, 1920], "packing has the 1,920");
  const note = (await raw(`select summary, kind from movements where id = $1`, [`lgb-${left.woId}`]))[0] as any;
  assert.equal(note.kind, "legacy");
  assert.match(note.summary, /1920 שקיבלו תווית מיכל ממשיכים עם הפקע · יתרה 0 → 1920/);
  assert.equal(((await raw(`select count(*)::int as n from movements where id like 'lgb-%' and work_order_id = $1`, [here.woId]))[0] as any).n, 0);
  assert.equal((await job(beforeDie.woId)).qty, 3600, "left alone");
  // התחנה שהתווית הודפסה בה לא נשארת עם "חוסר"
  const glue = (await raw(`select r.good_qty from runs r join route_steps s on s.id = r.step_id where r.work_order_id = $1 and s.center_id = 'glue' and r.phase = 'done'`, [left.woId]))[0] as any;
  assert.equal(glue.good_qty, 3840, "1,920 from the old finish in this test + the 1,920 that came back");
  // הרשומה בזמן התווית: "שם 2 שע׳" בכרטיס לא מתאפס
  const when = (await raw(`select created_at < now() - interval '0 seconds' as earlier, created_at = (select max(created_at) from box_labels where work_order_id = $1) as same from movements where id = $2`, [left.woId, `lgb-${left.woId}`]))[0] as any;
  assert.equal(when.same, true);
  // הרצה שנייה לא מעלה שוב
  await run();
  assert.equal((await job(left.woId)).qty, 1920, "only once");

  // פקע שחזרה להתעדכן מהישנה אחרי התווית: הכמות נכתבה משם. לא נוגעים, גם כשהיא נערכה כאן אחר כך
  const synced = await running(p.plantId, ["pack", "ship"], 500);
  must(await labels(synced.woId, 100));
  await raw(`select set_config('nativ.legacy_sync', 'on', false)`);
  await raw(`update work_orders set qty = 500, boxed_here = 0, legacy_sync = true, legacy_no = '999', legacy_synced_at = now() + interval '1 minute' where id = $1`, [synced.woId]);
  await raw(`select set_config('nativ.legacy_sync', '', false)`);
  await run();
  assert.deepEqual([(await job(synced.woId)).qty, (await job(synced.woId)).boxed_here], [500, 0]);
  await raw(`select set_config('nativ.legacy_sync', 'on', false)`);
  await raw(`update work_orders set legacy_sync = false where id = $1`, [synced.woId]);
  await raw(`select set_config('nativ.legacy_sync', '', false)`);
  await run();
  assert.deepEqual([(await job(synced.woId)).qty, (await job(synced.woId)).boxed_here], [500, 0], "labels older than the last sync");
});

test("the job card counts every pallet that left a station (owner 9.11, 193308/1: 11,500 + 10,800 showed as 10,800 and 'short 11,500')", async () => {
  const p = await plant();
  const stationsOf = async (id: string) => must(await api.getJobCard(id)).stations;
  const closedByPallet = await running(p.plantId, ["print", "glue", "pack", "ship"], 1000);
  must(await api.finishStep({ woId: closedByPallet.woId }));
  await start(p.plantId, closedByPallet.woId, "glue");
  must(await pallet.createPallet({ woId: closedByPallet.woId, qty: 600, print: false }));
  assert.equal((await stationsOf(closedByPallet.woId))[1]!.good, 600, "still running: what left so far");
  must(await pallet.createPallet({ woId: closedByPallet.woId, qty: 400, print: false }));
  const glue = (await stationsOf(closedByPallet.woId))[1]!;
  assert.deepEqual([glue.good, glue.flag, glue.diff], [1000, "", 0], "all that left, and no shortage");

  const closedByFinish = await running(p.plantId, ["print", "glue", "pack", "ship"], 1000);
  must(await api.finishStep({ woId: closedByFinish.woId }));
  await start(p.plantId, closedByFinish.woId, "glue");
  must(await pallet.createPallet({ woId: closedByFinish.woId, qty: 400, print: false }));
  must(await api.finishStep({ woId: closedByFinish.woId }));
  const finished = (await stationsOf(closedByFinish.woId))[1]!;
  assert.deepEqual([finished.good, finished.flag], [1000, ""], "a pallet, then the balance advanced");
});


/** פקע עם DOT, עד שהיא ברצה בתחנה הראשונה */
async function withDie(plantId: string, centers: string[], dot: string, qty = 1000) {
  const jobNo = String(++jobSeq);
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח", itemCode: `IT-${jobNo}`, description: "מוצר", qty, gross: qty, dueDate: "2026-12-01" }));
  await raw(`update orders set center_traits = $2 where id = $1`, [orderId, JSON.stringify({ die: { dot } })]);
  const { id: woId } = must(await api.advanceOrder({ orderId, qty, gross: qty }));
  must(await api.saveRoute({ woId, centers }));
  must(await api.releaseWork([woId]));
  await start(plantId, woId, centers[0]!);
  return woId;
}

test("a die must have a place (owner 10.11): no end of the die step and no pallet out of it without one, and none from the last station to shipping after a die-cut (a job with no die-cut goes on, owner 18.11); a station before that isn't stopped", async () => {
  const p = await plant();
  const NO_PLACE = /קודם רושמים איפה נשמר המבלט/;
  const atDie = await withDie(p.plantId, ["die", "glue", "ship"], "DOT 551101");
  fails(await api.finishStep({ woId: atDie }), NO_PLACE);
  fails(await pallet.createPallet({ woId: atDie, qty: 100, print: false }), NO_PLACE);
  must(await api.answerDieLocationAtStation({ woId: atDie, place: "מדף 3" }));
  must(await pallet.createPallet({ woId: atDie, qty: 100, print: false }));
  must(await api.finishStep({ woId: atDie }));

  const midway = await withDie(p.plantId, ["glue", "pack", "ship"], "DOT 551102");
  must(await pallet.createPallet({ woId: midway, qty: 100, print: false }));
  must(await api.finishStep({ woId: midway }));

  // בלי שטאנץ במסלול אין מבלט לשמור (בעלים 18.11, 1003445): DOT בפרטים לא עוצר את היציאה למשלוח
  const noCut = await withDie(p.plantId, ["pack", "ship"], "DOT 551104");
  must(await pallet.createPallet({ woId: noCut, qty: 100, print: false }));
  must(await api.finishStep({ woId: noCut }));

  // התחנה האחרונה אחרי שטאנץ שכבר בוצע
  const last = await withDie(p.plantId, ["die", "pack", "ship"], "DOT 551103");
  await raw(`update runs set phase = 'cleared', finished_at = now() where work_order_id = $1 and phase in ('setup', 'run')`, [last]);
  await raw(`update route_steps set status = case center_id when 'die' then 'done' when 'pack' then 'active' else status end where work_order_id = $1`, [last]);
  await start(p.plantId, last, "pack");
  fails(await pallet.createPallet({ woId: last, qty: 100, print: false }), NO_PLACE);
  fails(await api.finishStep({ woId: last }), NO_PLACE);
  await raw(`update dies set location = 'ארון 2' where plant_id = $1 and dot_key = '551103'`, [p.plantId]);
  await raw(`insert into dies (id, plant_id, dot, dot_key, status, location) select $1, $2, 'DOT 551103', '551103', 'stock', 'ארון 2' where not exists (select 1 from dies where plant_id = $2 and dot_key = '551103')`, [crypto.randomUUID(), p.plantId]);
  must(await pallet.createPallet({ woId: last, qty: 100, print: false }));
  must(await api.finishStep({ woId: last }));

  await raw(`update dies set status = 'scrapped', location = '' where plant_id = $1 and dot_key = '551103'`, [p.plantId]);
  assert.equal(must(await api.getDieAsks(last)).location, null, "a scrapped die isn't asked about");
});

test("shipping number (owner 10.11, 184626): pallets of two sub-jobs are 1 and 2 on the shipping sign and in the scan; the pallet and sub-job numbers don't change", async () => {
  const p = await plant();
  const { woId, jobNo } = await running(p.plantId, ["glue", "pack", "ship"], 1000);
  const one = must(await pallet.createPallet({ woId, qty: 400, print: false }));
  const two = must(await pallet.createPallet({ woId, qty: 400, print: false }));
  assert.deepEqual([one.destWoNo, two.destWoNo], [`${jobNo}/1`, `${jobNo}/2`]);
  const idOf = async (no: string) => ((await raw(`select id from work_orders where wo_no = $1`, [no]))[0] as any).id as string;
  const shipNos = async (from: string) => must(await pallet.listPallets(from)).map((x) => [x.palletNo, x.shipNo]).sort((x, y) => Number(x[0]) - Number(y[0]));
  assert.deepEqual(await shipNos(woId), [["1", ""], ["2", ""]], "pallets between stations have no shipping number");
  must(await api.finishStep({ woId }));
  const a = await idOf(`${jobNo}/1`);
  await raw(`update runs set phase = 'cleared', finished_at = now() where work_order_id = $1 and phase in ('setup', 'run')`, [woId]);
  await start(p.plantId, a, "pack");
  const a1 = must(await pallet.createPallet({ woId: a, qty: 400, print: false }));
  await raw(`update runs set phase = 'cleared', finished_at = now() where work_order_id = $1 and phase in ('setup', 'run')`, [a]);
  const b = await idOf(`${jobNo}/2`);
  await start(p.plantId, b, "pack");
  const b1 = must(await pallet.createPallet({ woId: b, qty: 300, print: false }));
  assert.deepEqual([a1.destWoNo, b1.destWoNo], [`${jobNo}/1/1`, `${jobNo}/2/1`], "the job numbers stay");
  const shipped = async (from: string) => (await shipNos(from)).filter((x) => x[1]);
  assert.deepEqual(await shipped(a), [["1", "1"]]);
  assert.deepEqual(await shipped(b), [["1", "2"]], "the second pallet of the job, though the first of its sub-job");
  const b2 = must(await pallet.createPallet({ woId: b, qty: 100, print: false }));
  assert.equal(b2.destWoNo, `${jobNo}/2/2`);
  assert.deepEqual(await shipped(b), [["1", "2"], ["2", "3"]]);
});

test("reporting above at the first station has a ceiling (owner 16.11: 50% max, now 55%): even approved, against what was opened", async () => {
  const p = await plant();
  const first = await running(p.plantId, ["print", "die"], 1000);
  fails(await pallet.createPallet({ woId: first.woId, qty: 1560, print: false, overOk: true }), /יותר מ־55% מעל 1,000/);
  assert.equal(must(await pallet.createPallet({ woId: first.woId, qty: 1550, print: false, overOk: true })).qty, 1550);
});

test("the first station's ceiling is above what was opened, not above what is left (owner 1.12, 1003576: 2,500 to make, 600 at lamination, a 1,900 pallet refused with \"מעל 600: לכל היותר 900\")", async () => {
  const p = await plant();
  // what is at the station went down in a way the pallets don't count: the ceiling stays 55% above the 2,500
  const lam = await running(p.plantId, ["lam", "ship"], 2500);
  await raw(`update work_orders set qty = 600 where id = $1`, [lam.woId]);
  assert.equal(must(await pallet.createPallet({ woId: lam.woId, qty: 1900, print: false, overOk: true })).qty, 1900);
  // the live case: 1,900 out, then another 1,900 (owner 1.12: "אני צריך 1900 לא 1850 - תאפשר 55% מעל במקום 50%")
  const two = await running(p.plantId, ["lam", "ship"], 2500);
  must(await pallet.createPallet({ woId: two.woId, qty: 1900, print: false }));
  // pallets already out count against the same 3,875, and the message says what is left for this pallet
  fails(
    await pallet.createPallet({ woId: two.woId, qty: 2000, print: false, overOk: true }),
    /יותר מ־55% מעל 2,500 שנפתחו: אפשר לכל היותר 3,875 בסך הכול. כבר יצאו 1,900 במשטחים, אז במשטח הזה עד 1,975/,
  );
  assert.equal(must(await pallet.createPallet({ woId: two.woId, qty: 1900, print: false, overOk: true })).qty, 1900);
});
