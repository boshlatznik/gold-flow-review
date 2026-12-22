// בדיקות זרימה מול PostgreSQL (PGlite). כל בדיקה פותחת מפעל משלה דרך bootstrap.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser, control } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { giveDots } from "./die-helper.ts";

// השטאנץ לא מתחיל בלי מבלט במלאי: בבדיקות שלא עוסקות במבלטים לכל הזמנה יש DOT משלה
const startSetup = async (x: { woId: string; machineId: string }) => {
  if (x.machineId.endsWith("bobst")) await giveDots();
  return api.startSetup(x);
};
import { fakeGmailOut, resetGmailOut } from "./gmail-out.ts";
import { docDateProblem, docLabel, previousMonth } from "@/lib/mes/rules/delivery-status";
import { flowFromScan } from "@/lib/mes/rules/flow";
import { fixCodes } from "@/lib/mes/code-fix";
import { decide, defaultSheetName, evaluatePlan, jobUnits, startPlan } from "@/lib/mes/rules/sheet-plan";
import { comboForUnits, placesForCut, plannedUnits, releaseUnits } from "@/lib/mes/rules/release-qty";
import * as pallet from "@/lib/mes/pallet-api";
import * as box from "@/lib/mes/box-api";
import * as printer from "@/lib/mes/printer-api";
import * as quote from "@/lib/mes/quote-api";
import * as brief from "@/lib/mes/brief-api";
import * as due from "@/lib/mes/due-date-api";
import { DELAY_REASONS } from "@/lib/mes/brief";
import { emptyQuote, calcQuote, workRoute } from "@/lib/mes/quote";
import { defaultRules } from "@/lib/mes/quote-rules";
import { endAtShip } from "@/lib/mes/catalog";
import { addBusinessDays, businessDue, isBusinessDay, isoDate, israelToday } from "@/lib/mes/rules/business-days";
import { connectHash } from "./die-helper.ts";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
function fails<T>(r: R<T>, re?: RegExp): string {
  assert.equal(r.ok, false, `expected failure, got ok: ${JSON.stringify((r as { data: unknown }).data)?.slice(0, 200)}`);
  const e = (r as { error: string }).error;
  if (re) assert.match(e, re);
  return e;
}

let seq = 0;
async function newPlant() {
  const uid = `u${++seq}-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל בדיקה", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל בדיקה" }));
  const m = (key: string) => `${p.plantId}-${key}`;
  // במפעל רק להדבקה יש ברירת מחדל; בבדיקות גם התחנות שמדפיסות משטחים ומיכלים
  for (const centerId of ["print", "die", "pack"]) must(await printer.setStationPrinter({ centerId, printerId: `${p.plantId}-pr-hp-tamir` }));
  // מדבקות (תווית מיכל) — מדפסת המדבקות של האריזה
  must(await printer.setStationPrinter({ centerId: "pack", printerId: `${p.plantId}-pr-brother-office`, kind: "label" }));
  return { ...p, m };
}
async function woOf(plantId: string, woNo: string) {
  const rows = await raw(`select * from work_orders where plant_id = $1 and wo_no = $2`, [plantId, woNo]);
  return rows[0] as any;
}
async function steps(woId: string) {
  return (await raw(`select center_id, status, queue_pos from route_steps where work_order_id = $1 order by seq`, [woId])) as any[];
}
let jobSeq = 900000;
async function newOrder(o: Record<string, unknown> = {}) {
  const jobNo = String(++jobSeq);
  const { id } = must(
    await api.createOrder({
      jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח בדיקה", itemCode: `IT-${jobNo}`, description: "מוצר בדיקה",
      qty: 10000, gross: 10500, dueDate: "2026-12-01", ...o,
    }),
  );
  return { orderId: id, jobNo };
}
async function newJob(centers: string[], o: Record<string, unknown> = {}) {
  const ord = await newOrder(o);
  const { id } = must(await api.advanceOrder({ orderId: ord.orderId, qty: Number(o.qty ?? 10000), gross: Number(o.gross ?? 10500), jobType: o.jobType }));
  must(await api.saveRoute({ woId: id, centers }));
  must(await api.releaseWork([id]));
  return { woId: id, ...ord };
}
async function moves(woId: string) {
  return must(await api.getInquiry(woId)).movements;
}

// ───────────────────────── בסיס

test("bootstrap seeds a working plant", async () => {
  const p = await newPlant();
  const q = must(await api.listQueue("print"));
  assert.ok(q.some((r) => r.woNo === "241102"));
  const ship = must(await api.listShipCandidates());
  assert.deepEqual(ship.map((r) => r.jobNo).sort(), ["241101", "241107"]);
  must(await api.liveStations());
  must(await api.loadChart());
  must(await api.listOpenOrders());
  assert.equal(p.role, "manager");
});

test("manual order: due floored to 20 workdays; duplicate job no does not burn an order number", async () => {
  await newPlant();
  const ord = await newOrder({ dueDate: "2026-10-02" });
  const row = (await raw(`select due_date from orders where id = $1`, [ord.orderId]))[0] as any;
  assert.ok(row.due_date >= businessDue(), `due ${row.due_date} < ${businessDue()}`);
  assert.ok(isBusinessDay(new Date(`${row.due_date}T00:00:00`)));
  const before = must(await api.peekNumbers());
  fails(await api.createOrder({ jobNo: ord.jobNo, orderNo: "X", customer: "x", itemCode: "x", description: "x", qty: 1, dueDate: "2026-12-01" }), /כבר קיים/);
  const after = must(await api.peekNumbers());
  assert.equal(after.nextOrder, before.nextOrder);
});

test("search treats _ and % literally", async () => {
  await newPlant();
  for (const itemCode of ["BOX_18", "BOX-18Z"]) {
    const o = await newOrder({ itemCode });
    must(await api.advanceOrder({ orderId: o.orderId, qty: 100 }));
  }
  const hits = must(await api.searchWos("BOX_1"));
  assert.deepEqual(hits.map((h) => h.itemCode), ["BOX_18"]);
  assert.equal(must(await api.searchWos("100%")).length, 0);
});

// ───────────────────────── רצפה

test("floor: setup/run/finish, double finish closes once, undo keeps queue_pos", async () => {
  const p = await newPlant();
  const job = await newJob(["print", "die", "pack"]);
  const seeded = await woOf(p.plantId, "241102");
  must(await api.saveStationOrder({ centerId: "print", woIds: [seeded.id, job.woId] }));
  assert.equal((await steps(job.woId))[0].queue_pos, 2);

  must(await startSetup({ woId: job.woId, machineId: p.m("kba") }));
  fails(await startSetup({ woId: seeded.id, machineId: p.m("kba") }), /תפוסים/);
  const setupMove = (await moves(job.woId))[0]!;
  assert.equal(setupMove.kind, "setup");
  fails(await api.undoMovement({ id: setupMove.id, reason: "בדיקה" }), /סטטוס מכונה/);
  must(await api.clearRun(job.woId));

  must(await startSetup({ woId: job.woId, machineId: p.m("kba") }));
  must(await api.startRun(job.woId));
  const [a, b] = await Promise.all([
    api.finishStep({ woId: job.woId, good: 10000, scrap: 50 }),
    api.finishStep({ woId: job.woId, good: 10000, scrap: 50 }),
  ]);
  assert.equal([a, b].filter((r) => r.ok).length, 1, "exactly one finish should win");
  assert.deepEqual((await steps(job.woId)).map((s) => s.status), ["done", "active", "pending", "pending"]);
  assert.equal((await moves(job.woId)).filter((m) => m.kind === "finish").length, 1);

  const fin = (await moves(job.woId))[0]!;
  must(await api.undoMovement({ id: fin.id, reason: "בדיקה" }));
  assert.deepEqual((await steps(job.woId)).map((s) => s.status), ["active", "pending", "pending", "pending"]);
  assert.equal((await steps(job.woId))[0].queue_pos, 2, "queue_pos lost on undo");
  const open = await raw(`select id from runs where work_order_id = $1 and finished_at is null`, [job.woId]);
  assert.equal(open.length, 0, "undo returns to the station, not to the machine");
});

// בעלים 5.11, 192378: "ביטול פעולת האב מיד מוחק את כל הבנים (עם אזהרה) ומחזיר את האב לרשימת הפקעות הפתוחות בתחנה"
test("cancelling a split from the parent deletes the children, and returns the parent to its station, only when nothing real happened on them", async () => {
  const p = await newPlant();
  const job = await newJob(["print", "die", "pack"], { qty: 1000, gross: 1000 });
  must(await startSetup({ woId: job.woId, machineId: p.m("kba") }));
  must(await api.startRun(job.woId));
  const one = must(await pallet.createPallet({ woId: job.woId, qty: 300 }));
  const two = must(await pallet.createPallet({ woId: job.woId, qty: 700 }));
  assert.equal((await woOf(p.plantId, job.jobNo)).status, "done", "all of it left");
  const nos = [one.destWoNo, two.destWoNo];
  const kid = await woOf(p.plantId, two.destWoNo);

  // a real report on a child stops it, by name, and nothing moves
  must(await startSetup({ woId: kid.id, machineId: p.m("bobst") }));
  must(await api.startRun(kid.id));
  must(await api.reportScrap({ woId: kid.id, qty: 5, reason: "הדפסה" }));
  let preview = must(await api.previewCancelSplit(job.woId));
  assert.ok(preview.block.includes(two.destWoNo), preview.block);
  fails(await api.cancelSplit({ woId: job.woId, reason: "בדיקה", children: nos }), new RegExp(two.destWoNo.replace("/", "\\/")));
  assert.equal((await woOf(p.plantId, job.jobNo)).status, "done");
  assert.ok(await woOf(p.plantId, one.destWoNo), "all or nothing");
  must(await api.undoMovement({ id: (await lastOf(kid.id, "scrap")).id, reason: "בדיקה" }));

  // a scanned child stops it too
  const scanId = `sc-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into ship_scans (id, plant_id, user_id) values ($1, $2, 'u')`, [scanId, p.plantId]);
  await raw(`insert into ship_scan_pallets (wo_id, scan_id, plant_id) values ($1, $2, $3)`, [kid.id, scanId, p.plantId]);
  assert.match(must(await api.previewCancelSplit(job.woId)).block, /נסרקה/);
  await raw(`delete from ship_scans where id = $1`, [scanId]);

  // a machine at work doesn't stop it: the window says it stops, and warns
  preview = must(await api.previewCancelSplit(job.woId));
  assert.equal(preview.block, "");
  assert.deepEqual(preview.children.map((c) => c.woNo).sort(), [...nos].sort());
  assert.equal(preview.toStation, "print");
  assert.ok(preview.warnings.some((w) => /נעצרת/.test(w)));
  assert.ok(preview.warnings.some((w) => /שלטים/.test(w)));

  // a reason, and the list the window showed
  fails(await api.cancelSplit({ woId: job.woId, reason: "", children: nos }), /סיבת ביטול/);
  fails(await api.cancelSplit({ woId: job.woId, reason: "בדיקה", children: [one.destWoNo] }), /השתנו/);

  must(await api.cancelSplit({ woId: job.woId, reason: "בדיקה", children: nos }));
  const parent = await woOf(p.plantId, job.jobNo);
  assert.deepEqual([parent.status, Number(parent.qty)], ["released", 1000], "open, with all of it");
  assert.equal((await steps(job.woId))[0].status, "active");
  assert.equal(await woOf(p.plantId, one.destWoNo), undefined);
  assert.equal(await woOf(p.plantId, two.destWoNo), undefined);
  const open = (await raw(`select machine_id from runs where finished_at is null and machine_id in ($1, $2)`, [p.m("kba"), p.m("bobst")])) as unknown[];
  assert.equal(open.length, 0, "no machine is left taken");
  const moves2 = must(await api.getJobCard(job.woId)).movements;
  assert.equal(moves2.filter((m) => m.kind === "undo" && m.summary.startsWith("ביטול פיצול")).length, 2, "each on the record");
  // nothing left to cancel, and it can split again with the same numbers
  assert.match(must(await api.previewCancelSplit(job.woId)).block, /אין לפקע/);
  must(await startSetup({ woId: job.woId, machineId: p.m("kba") }));
  must(await api.startRun(job.woId));
  const again = must(await pallet.createPallet({ woId: job.woId, qty: 100 }));
  assert.equal(again.destWoNo, one.destWoNo);

  // a report on the parent after the split
  must(await api.reportScrap({ woId: job.woId, qty: 3, reason: "הדפסה" }));
  assert.match(must(await api.previewCancelSplit(job.woId)).block, /אחרי הפיצול/);
});

test("a run that closed with nothing reported doesn't lock the station on the route; one going now does", async () => {
  const p = await newPlant();
  const job = await newJob(["print", "die", "pack"]);
  must(await startSetup({ woId: job.woId, machineId: p.m("kba") }));
  assert.equal(must(await api.getWo(job.woId)).activeStarted, true, "at work");
  must(await api.clearRun(job.woId));
  assert.equal(must(await api.getWo(job.woId)).activeStarted, false);
});

// בעלים 5.11, 192378/2: "ביטול פעולה לא צריך להיות תלוי אם מכונה בעבודה. ביטול רק מחזיר לתחנה"
test("undo doesn't depend on a machine: it returns to the station, and machine statuses neither undo nor block", async () => {
  const p = await newPlant();
  const a = await newJob(["print", "die", "pack"]);
  const b = await newJob(["print", "die", "pack"]);
  const openOn = async (id: string) => (await raw(`select machine_id, good_qty from runs where work_order_id = $1 and finished_at is null`, [id])) as { machine_id: string; good_qty: number }[];
  must(await startSetup({ woId: a.woId, machineId: p.m("kba") }));
  must(await api.startRun(a.woId));
  must(await api.finishStep({ woId: a.woId, good: 10000, scrap: 0 }));
  const finish = (await moves(a.woId)).find((m) => m.kind === "finish")!;
  // the machine has moved on to another job
  must(await startSetup({ woId: b.woId, machineId: p.m("kba") }));
  assert.equal(must(await api.previewUndo(finish.id)).block, "");
  must(await api.undoMovement({ id: finish.id, reason: "בדיקה" }));
  assert.deepEqual((await steps(a.woId)).map((s) => s.status).slice(0, 2), ["active", "pending"], "back at the station");
  assert.equal((await openOn(a.woId)).length, 0, "not back on the machine");
  assert.equal((await openOn(b.woId))[0]?.machine_id, p.m("kba"), "the other job keeps working");

  // statuses after a pallet don't stand in its way, and the job keeps the run it has now
  must(await api.clearRun(b.woId));
  must(await startSetup({ woId: a.woId, machineId: p.m("kba") }));
  must(await api.startRun(a.woId));
  const made = must(await pallet.createPallet({ woId: a.woId, qty: 500 }));
  must(await api.clearRun(a.woId));
  must(await startSetup({ woId: a.woId, machineId: p.m("kba") }));
  const now = (await raw(`select id from runs where work_order_id = $1 and finished_at is null`, [a.woId]))[0] as { id: string };
  const mv = (await moves(a.woId)).find((m) => m.kind === "pallet")!;
  assert.equal(must(await api.previewUndo(mv.id)).block, "");
  must(await api.undoMovement({ id: mv.id, reason: "בדיקה" }));
  assert.equal(await woOf(p.plantId, made.destWoNo), undefined);
  const still = (await raw(`select id from runs where work_order_id = $1 and finished_at is null`, [a.woId])) as { id: string }[];
  assert.deepEqual(still.map((r) => r.id), [now.id], "the run going now stays, the old one doesn't come back open");

  // a move on: the job leaves the next station's machine when it goes back, and the window says so
  must(await api.clearRun(a.woId));
  const c = await newJob(["print", "print", "pack"], { qty: 1000, gross: 1000 });
  must(await startSetup({ woId: c.woId, machineId: p.m("kba") }));
  must(await api.startRun(c.woId));
  must(await api.finishStep({ woId: c.woId, good: 1000, scrap: 0 }));
  must(await startSetup({ woId: c.woId, machineId: p.m("kba") }));
  const back = (await moves(c.woId)).find((m) => m.kind === "finish")!;
  assert.ok(must(await api.previewUndo(back.id)).effects.some((e) => /נעצרת/.test(e)));
  must(await api.undoMovement({ id: back.id, reason: "בדיקה" }));
  assert.equal((await openOn(c.woId)).length, 0);

  // the statuses themselves
  const all = [...must(await api.getJobCard(c.woId)).movements, ...must(await api.getJobCard(a.woId)).movements];
  const statuses = all.filter((m) => ["setup", "start", "clear"].includes(m.kind));
  assert.ok(statuses.length >= 3);
  for (const m of statuses) {
    assert.equal(m.canUndo, false, m.kind);
    assert.match(must(await api.previewUndo(m.id)).block, /סטטוס מכונה/);
  }
});

test("machine with an active run cannot be retired or moved", async () => {
  const p = await newPlant();
  const job = await newJob(["print"]);
  must(await startSetup({ woId: job.woId, machineId: p.m("kba") }));
  fails(await api.updateMachine({ id: p.m("kba"), active: false }), /דיווח פעיל/);
  fails(await api.updateMachine({ id: p.m("kba"), centerId: "die" }), /דיווח פעיל/);
  must(await api.updateMachine({ id: p.m("kba"), name: "KBA 2" }));
});

// ───────────────────────── משטחים

test("pallet split: child job, parallel clicks, numbering, print failure, undo, rollback", async () => {
  const p = await newPlant();
  const job = await newJob(["print", "die", "pack"]);
  must(await startSetup({ woId: job.woId, machineId: p.m("kba") }));
  must(await api.startRun(job.woId));
  must(await api.setQty({ woId: job.woId, good: 9000, scrap: 0 }));

  const first = must(await pallet.createPallet({ woId: job.woId, qty: 4000 }));
  assert.equal(first.printError, "");
  assert.equal(first.palletNo, "1");
  assert.equal(first.remain, 6000);
  const child = await woOf(p.plantId, `${job.jobNo}/1`);
  assert.equal(child.qty, 4000);
  assert.deepEqual((await steps(child.id)).map((s) => `${s.center_id}:${s.status}`), ["die:active", "pack:pending", "ship:pending"]);
  const runAfter = (await raw(`select good_qty from runs where work_order_id = $1`, [job.woId]))[0] as any;
  assert.equal(runAfter.good_qty, 5000);

  const both = await Promise.all([
    pallet.createPallet({ woId: job.woId, qty: 1000 }),
    pallet.createPallet({ woId: job.woId, qty: 1000 }),
  ]);
  assert.equal(both.filter((r) => r.ok).length, 1, "parallel split must claim once");
  assert.equal((await woOf(p.plantId, job.jobNo)).qty, 5000, "losing click must not restore the old qty");

  await raw(`delete from pallets where source_wo_id = $1 and pallet_no = '1'`, [job.woId]);
  control.spoolFail = true;
  const failedPrint = await pallet.createPallet({ woId: job.woId, qty: 500 });
  control.spoolFail = false;
  const label = must(failedPrint);
  assert.notEqual(label.printError, "", "print failure should be reported, not thrown");
  assert.equal(label.palletNo, "3", "numbering after delete should be max+1");
  assert.equal((await woOf(p.plantId, job.jobNo)).qty, 4500);

  const last = (await moves(job.woId))[0]!;
  assert.equal(last.kind, "pallet");
  must(await api.undoMovement({ id: last.id, reason: "בדיקה" }));
  assert.equal((await woOf(p.plantId, job.jobNo)).qty, 5000);
  assert.equal(await woOf(p.plantId, label.destWoNo), undefined);

  await raw(`create or replace function _fail() returns trigger language plpgsql as $$ begin raise exception 'injected'; end $$`);
  await raw(`create trigger _fail_pallets before insert on pallets for each row execute function _fail()`);
  try {
    fails(await pallet.createPallet({ woId: job.woId, qty: 700 }));
  } finally {
    await raw(`drop trigger _fail_pallets on pallets`);
  }
  assert.equal((await woOf(p.plantId, job.jobNo)).qty, 5000, "rollback must restore parent qty");
  const kids = await raw(`select wo_no from work_orders where plant_id = $1 and linked = $2`, [p.plantId, job.jobNo]);
  assert.equal(kids.length, 2, `no half-created child; got ${kids.map((k: any) => k.wo_no)}`);
  const run = (await raw(`select good_qty, phase from runs where work_order_id = $1`, [job.woId]))[0] as any;
  assert.equal(run.phase, "run");
});

test("pallet split of the whole qty closes the step; undo is blocked once the child reported, a setup on it doesn't count", async () => {
  const p = await newPlant();
  const job = await newJob(["print", "die"], { qty: 1000, gross: 1000 });
  must(await startSetup({ woId: job.woId, machineId: p.m("kba") }));
  must(await api.startRun(job.woId));
  const all = must(await pallet.createPallet({ woId: job.woId, qty: 1000 }));
  assert.equal(all.remain, 0);
  assert.equal((await woOf(p.plantId, job.jobNo)).status, "done");
  const child = await woOf(p.plantId, all.destWoNo);
  must(await startSetup({ woId: child.id, machineId: p.m("bobst") }));
  const mv = (await moves(job.woId))[0]!;
  must(await api.startRun(child.id));
  must(await api.reportScrap({ woId: child.id, qty: 5, reason: "הדפסה" }));
  fails(await api.undoMovement({ id: mv.id, reason: "בדיקה" }), /כבר התחיל/);
  assert.equal((await woOf(p.plantId, job.jobNo)).status, "done");
  must(await api.undoMovement({ id: (await lastOf(child.id, "scrap")).id, reason: "בדיקה" }));
  assert.ok(must(await api.previewUndo(mv.id)).effects.some((e) => /נעצרת/.test(e)), "the window says the machine stops");
  must(await api.undoMovement({ id: mv.id, reason: "בדיקה" }));
  assert.equal(await woOf(p.plantId, all.destWoNo), undefined);
  assert.equal((await woOf(p.plantId, job.jobNo)).status, "released");
});

// ───────────────────────── תוויות מיכל

test("box labels: split into boxes, parallel claim, reprint, undo, print failure", async () => {
  const p = await newPlant();
  const job = await newJob(["pack"], { qty: 1000, gross: 1000 });
  const batch = must(await box.createBoxLabels({ woId: job.woId, totalQty: 250, unitsPerBox: 100 }));
  assert.deepEqual(batch.boxes.map((b) => b.qty), [100, 100, 50]);
  // ה־QR: קצר — קוד המיכל, פקע, כמות, זמן ההדפסה; בלי היסטוריית התנועות (בעלים, 26.10: "הברקוד מורכב מידי ולא ברור,
  // לא ניתן לסריקה") — ההיסטוריה בשאילתא לפי הקוד
  const qr = batch.boxes[0]!.qr;
  // מאז df50d4e (בעלים 29.10: "שיוביל לתצוגה של מן flow… מה שעבר הקרטון") — כתובת המסלול של המיכל; סריקה בתחנה נכנסת לפקע לפי c
  assert.deepEqual(flowFromScan(qr), { code: job.jobNo, box: batch.boxes[0]!.code }, qr);
  assert.ok(!qr.includes("שחרור") && !qr.includes("תנועות"), `no history in the QR:\n${qr}`);
  console.log(`--- QR (${Buffer.byteLength(qr)} bytes) ---\n${qr}`);
  assert.equal(batch.remain, 750);
  assert.equal(batch.printError, "");

  const both = await Promise.all([
    box.createBoxLabels({ woId: job.woId, totalQty: 400, unitsPerBox: 100 }),
    box.createBoxLabels({ woId: job.woId, totalQty: 400, unitsPerBox: 100 }),
  ]);
  assert.equal(both.filter((r) => r.ok).length, 1);
  assert.equal((await woOf(p.plantId, job.jobNo)).qty, 350);

  must(await box.reprintLabel(job.woId));
  const list = await moves(job.woId);
  assert.equal(list[0]!.kind, "reprint");
  assert.ok(list[0]!.canUndo);
  const boxMove = list.find((m) => m.kind === "box")!;
  assert.ok(boxMove.canUndo, "reprint must not lock the real movement before it");
  must(await api.undoMovement({ id: boxMove.id, reason: "בדיקה" }));
  assert.equal((await woOf(p.plantId, job.jobNo)).qty, 750);
  const left = await raw(`select count(*)::int as n from box_labels where work_order_id = $1`, [job.woId]);
  assert.equal((left[0] as any).n, 3);
  must(await api.undoMovement({ id: list[0]!.id, reason: "בדיקה" }));

  must(await box.traceBox(batch.boxes[0]!.code));

  control.qlFail = true;
  const res = must(await box.createBoxLabels({ woId: job.woId, totalQty: 50, unitsPerBox: 50 }));
  control.qlFail = false;
  assert.notEqual(res.printError, "");
  assert.equal((await woOf(p.plantId, job.jobNo)).qty, 700);
});

// ───────────────────────── משלוח

test("delivery: duplicate lines summed, cancel, issue, POD, shipped closes the job", async () => {
  const p = await newPlant();
  await connectHash(p.plantId);
  const ord = (await raw(`select id from orders where plant_id = $1 and job_no = '241101'`, [p.plantId]))[0] as any;
  fails(await api.createDelivery({ lines: [{ orderId: ord.id, qty: 3000 }, { orderId: ord.id, qty: 3000 }] }), /גדולה/);
  // טיוטה לא מוציאה מהמחסן ולא נרשמת; ביטול שלה בלי סיבה
  const d1 = must(await api.createDelivery({ lines: [{ orderId: ord.id, qty: 5000 }] }));
  let cand = must(await api.listShipCandidates()).find((c) => c.id === ord.id)!;
  assert.equal(cand.qty, 5000, "a draft does not change the warehouse");
  assert.equal(must(await api.getDeliveryDesk(d1.id)).events.length, 0, "a draft is not logged as an action");
  must(await api.cancelDelivery({ id: d1.id, reason: "" }));
  cand = must(await api.listShipCandidates()).find((c) => c.id === ord.id)!;
  assert.equal(cand.qty, 5000);

  const d2 = must(await api.createDelivery({ lines: [{ orderId: ord.id, qty: 5000 }] }));
  must(await api.issueDelivery(d2.id));
  assert.ok(!must(await api.listShipCandidates()).some((c) => c.id === ord.id && c.qty > 0), "issuing takes the stock");
  fails(await api.issueDelivery(d2.id));
  const doc = must(await api.getDelivery(d2.id));
  assert.ok(doc.hashDoc.length > 0);
  fails(await api.confirmShipped(d2.id), /חתומה/);
  must(await api.attachPod({ id: d2.id, name: "pod.pdf", mime: "application/pdf", data: "JVBERi0xLjQK" }));
  fails(await api.cancelDelivery({ id: d2.id, reason: "ניסיון" }), /תעודה חתומה/);
  must(await api.confirmShipped(d2.id));
  fails(await api.cancelDelivery({ id: d2.id, reason: "ניסיון" }), /סומנה כנשלחה/);
  const wo = await woOf(p.plantId, "241101");
  assert.equal(wo.status, "done");
  const mv = (await moves(wo.id))[0]!;
  assert.equal(mv.kind, "shipped");
  assert.equal(mv.canUndo, false);
  fails(await api.undoMovement({ id: mv.id, reason: "בדיקה" }));
  assert.ok(!must(await api.listShipCandidates()).some((c) => c.id === ord.id));
});

// ───────────────────────── מסך התעודות: ביטול, החזרת מלאי, חיפוש

async function issueMoves(deliveryId: string) {
  return (await raw(
    `select id, kind, order_id, job_no, item_code, qty, reverses_id from delivery_stock_moves where delivery_id = $1 order by kind`,
    [deliveryId],
  )) as any[];
}
const candQty = async (orderId: string) => must(await api.listShipCandidates()).find((c) => c.id === orderId)?.qty ?? 0;

test("delivery cancel: reason required, issued note returns stock to the same order and job, stays searchable", async () => {
  const p = await newPlant();
  const ord = (await raw(`select id from orders where plant_id = $1 and job_no = '241101'`, [p.plantId]))[0] as any;
  const before = await candQty(ord.id);
  const d = must(await api.createDelivery({ lines: [{ orderId: ord.id, qty: 1200 }] }));
  must(await api.issueDelivery(d.id));
  assert.equal(await candQty(ord.id), before - 1200);

  fails(await api.cancelDelivery({ id: d.id, reason: "" }), /סיבת ביטול/);
  const preview = must(await api.previewCancel({ ids: [d.id] }));
  assert.equal(preview.blocked.length, 0);
  assert.equal(preview.docs[0]!.returnQty, 1200);
  assert.deepEqual(preview.docs[0]!.returns.map((r) => r.jobNo), ["241101"]);
  assert.equal(preview.docs[0]!.hasHash, true);

  const done = must(await api.cancelDelivery({ id: d.id, reason: "הלקוח ביטל את ההזמנה" }));
  assert.deepEqual(done, { docs: 1, returned: 1200 });
  assert.equal(await candQty(ord.id), before, "stock is available again right away");

  const mv = await issueMoves(d.id);
  const issue = mv.find((m) => m.kind === "issue");
  const ret = mv.find((m) => m.kind === "return");
  assert.equal(ret.reverses_id, issue.id, "return points at the original issue move");
  assert.equal(ret.order_id, ord.id);
  assert.equal(ret.job_no, "241101");
  assert.equal(Number(ret.qty), -1200);

  const doc = must(await api.getDelivery(d.id));
  assert.equal(doc.status, "cancelled");
  assert.equal(doc.cancelReason, "הלקוח ביטל את ההזמנה");
  assert.ok(doc.cancelledBy.length > 0);
  const desk = must(await api.getDeliveryDesk(d.id));
  assert.match(desk.cancelBlock, /כבר בוטלה/);
  assert.ok(desk.events.some((e) => e.action === "cancel" && /1200/.test(e.detail)));
  assert.ok(must(await api.searchDeliveries({ q: doc.docNo })).rows.some((r) => r.id === d.id && r.status === "cancelled"));

  fails(await api.cancelDelivery({ id: d.id, reason: "שוב" }), /כבר בוטלה/);
  assert.equal((await issueMoves(d.id)).length, 2, "no second return");
  assert.equal(await candQty(ord.id), before);
});

test("delivery cancel: parallel clicks return the stock once", async () => {
  const p = await newPlant();
  const ord = (await raw(`select id from orders where plant_id = $1 and job_no = '241107'`, [p.plantId]))[0] as any;
  const before = await candQty(ord.id);
  const d = must(await api.createDelivery({ lines: [{ orderId: ord.id, qty: 500 }] }));
  must(await api.issueDelivery(d.id));
  const both = await Promise.all([
    api.cancelDelivery({ id: d.id, reason: "כפול" }),
    api.cancelDelivery({ id: d.id, reason: "כפול" }),
  ]);
  assert.equal(both.filter((r) => r.ok).length, 1);
  assert.equal(await candQty(ord.id), before);
  assert.equal((await issueMoves(d.id)).filter((m) => m.kind === "return").length, 1);
});

test("delivery draft: no stock, no log, cancel without a reason; issuing checks the warehouse then", async () => {
  const p = await newPlant();
  const ord = (await raw(`select id from orders where plant_id = $1 and job_no = '241107'`, [p.plantId]))[0] as any;
  const before = await candQty(ord.id);
  const a = must(await api.createDelivery({ lines: [{ orderId: ord.id, qty: before }] }));
  const b = must(await api.createDelivery({ lines: [{ orderId: ord.id, qty: before }] }));
  assert.equal(await candQty(ord.id), before, "two drafts, the warehouse is untouched");
  assert.equal((await issueMoves(a.id)).length, 0);
  must(await api.issueDelivery(a.id));
  assert.equal(await candQty(ord.id), 0);
  fails(await api.issueDelivery(b.id), /במחסן/);
  assert.equal(must(await api.getDelivery(b.id)).status, "draft", "a failed issue stays a draft");
  const preview = must(await api.previewCancel({ ids: [b.id] }));
  assert.equal(preview.blocked.length, 0);
  assert.equal(preview.docs[0]!.returnQty, 0);
  must(await api.cancelDeliveries({ ids: [b.id], reason: "" }));
  assert.equal(must(await api.getDeliveryDesk(b.id)).events.filter((e) => e.action === "cancel").length, 0, "cancelling a draft is not logged");
  fails(await api.cancelDeliveries({ ids: [a.id], reason: "" }), /סיבת ביטול/);
});

test("delivery bulk cancel is all-or-nothing and says exactly why", async () => {
  const p = await newPlant();
  const a = (await raw(`select id from orders where plant_id = $1 and job_no = '241101'`, [p.plantId]))[0] as any;
  const b = (await raw(`select id from orders where plant_id = $1 and job_no = '241107'`, [p.plantId]))[0] as any;
  const open = must(await api.createDelivery({ lines: [{ orderId: a.id, qty: 100 }] }));
  const signed = must(await api.createDelivery({ lines: [{ orderId: b.id, qty: 100 }] }));
  must(await api.issueDelivery(signed.id));
  must(await api.attachPod({ id: signed.id, name: "חתום.pdf", mime: "application/pdf", data: "JVBERi0xLjQK" }));
  // בהודעות המספר מוצג כמו במסך: M00002/26
  const signedNo = docLabel(must(await api.getDelivery(signed.id)).docNo);

  const preview = must(await api.previewCancel({ ids: [open.id, signed.id] }));
  assert.equal(preview.docs.length, 1);
  assert.equal(preview.blocked[0]!.docNo, signedNo);
  const err = fails(await api.cancelDeliveries({ ids: [open.id, signed.id], reason: "ניקוי" }), /לא בוטלה אף תעודה/);
  assert.ok(err.includes(signedNo) && err.includes("חתום.pdf"), err);
  assert.equal(must(await api.getDelivery(open.id)).status, "draft", "the valid one was not cancelled either");
  assert.equal((await issueMoves(open.id)).filter((m) => m.kind === "return").length, 0);
});

test("delivery cancel rolls back fully when a step fails", async () => {
  const p = await newPlant();
  const ord = (await raw(`select id from orders where plant_id = $1 and job_no = '241101'`, [p.plantId]))[0] as any;
  const before = await candQty(ord.id);
  const d = must(await api.createDelivery({ lines: [{ orderId: ord.id, qty: 300 }] }));
  must(await api.issueDelivery(d.id));
  await raw(`create or replace function _fail_dev() returns trigger language plpgsql as $$ begin if new.action = 'cancel' then raise exception 'injected'; end if; return new; end $$`);
  await raw(`create trigger _fail_de before insert on delivery_events for each row execute function _fail_dev()`);
  try {
    fails(await api.cancelDelivery({ id: d.id, reason: "בדיקת כישלון" }));
  } finally {
    await raw(`drop trigger _fail_de on delivery_events`);
  }
  assert.equal(must(await api.getDelivery(d.id)).status, "issued");
  assert.equal((await issueMoves(d.id)).filter((m) => m.kind === "return").length, 0);
  assert.equal(await candQty(ord.id), before - 300);
  must(await api.cancelDelivery({ id: d.id, reason: "עכשיו זה עובד" }));
  assert.equal(await candQty(ord.id), before);
});

test("delivery search, signed archive (owner 11.11: 'כל מה שנחתם עובר לארכיון חתומות'): unsigned and signed apart, each counted under the other filters", async () => {
  const p = await newPlant();
  const a = (await raw(`select id from orders where plant_id = $1 and job_no = '241101'`, [p.plantId]))[0] as any;
  const b = (await raw(`select id from orders where plant_id = $1 and job_no = '241107'`, [p.plantId]))[0] as any;
  const open = must(await api.createDelivery({ lines: [{ orderId: a.id, qty: 100 }] }));
  const signed = must(await api.createDelivery({ lines: [{ orderId: b.id, qty: 200 }] }));
  must(await api.issueDelivery(signed.id));
  await raw(`update deliveries set pod_name = 'signed.jpg' where id = $1`, [signed.id]);
  const ids = (r: { rows: { id: string }[] }) => r.rows.map((x) => x.id).sort();

  const unsigned = must(await api.searchDeliveries({ signed: "no" }));
  assert.deepEqual(ids(unsigned), [open.id], "the usual list: only notes with no signed copy");
  assert.deepEqual(unsigned.signedCounts, { no: 1, yes: 1, all: 2 });
  assert.equal(unsigned.counts.issued, 0, "status counts follow the list: the signed issued note isn't counted there");
  assert.equal(unsigned.counts.draft, 1);
  const archive = must(await api.searchDeliveries({ signed: "yes" }));
  assert.deepEqual(ids(archive), [signed.id], "the signed archive");
  assert.equal(archive.counts.issued, 1);
  assert.deepEqual(ids(must(await api.searchDeliveries({}))), [open.id, signed.id].sort(), "no choice: all");
  // חיפוש של תעודה חתומה ברשימה הרגילה: לא בשורות, אבל הספירה אומרת שהיא בארכיון
  const docNo = must(await api.getDelivery(signed.id)).docNo;
  const looked = must(await api.searchDeliveries({ q: docNo, signed: "no" }));
  assert.equal(looked.rows.length, 0);
  assert.deepEqual(looked.signedCounts, { no: 0, yes: 1, all: 1 });

  // בעלים 7.12: "נחתמה" בלי קובץ חתימה (סומן נמסר, או H מחשבשבת) — בארכיון, לא ב"לא חתומות"
  must(await api.issueDelivery(open.id));
  await raw(`update deliveries set status = 'shipped', pod_name = '' where id = $1`, [open.id]);
  const after = must(await api.searchDeliveries({ signed: "no" }));
  assert.deepEqual(ids(after), [], "a shipped note with no signed file is not unsigned");
  assert.deepEqual(after.signedCounts, { no: 0, yes: 2, all: 2 });
  assert.deepEqual(ids(must(await api.searchDeliveries({ signed: "yes" }))), [open.id, signed.id].sort());
});

test("delivery search: number, customer, item, order, status, user, note and export", async () => {
  const p = await newPlant();
  const a = (await raw(`select id from orders where plant_id = $1 and job_no = '241101'`, [p.plantId]))[0] as any;
  const b = (await raw(`select id from orders where plant_id = $1 and job_no = '241107'`, [p.plantId]))[0] as any;
  const d1 = must(await api.createDelivery({ lines: [{ orderId: a.id, qty: 100 }] }));
  const d2 = must(await api.createDelivery({ lines: [{ orderId: b.id, qty: 200 }] }));
  must(await api.cancelDelivery({ id: d2.id, reason: "בדיקה" }));
  const no1 = must(await api.getDelivery(d1.id)).docNo;
  const ids = (r: { rows: { id: string }[] }) => r.rows.map((x) => x.id).sort();

  assert.deepEqual(ids(must(await api.searchDeliveries({ q: no1 }))), [d1.id]);
  assert.deepEqual(ids(must(await api.searchDeliveries({ q: "כרמל" }))), [d1.id]);
  assert.deepEqual(ids(must(await api.searchDeliveries({ q: "BOX-W6" }))), [d2.id]);
  assert.deepEqual(ids(must(await api.searchDeliveries({ item: "box-440" }))), [d1.id]);
  assert.deepEqual(ids(must(await api.searchDeliveries({ order: "241107" }))), [d2.id]);
  assert.deepEqual(ids(must(await api.searchDeliveries({ customer: "יקב הכרם" }))), [d2.id]);
  // d2 בוטלה כטיוטה (לא הונפקה): מאז 16.11 היא "טיוטה מבוטלת", תחת טיוטות ולא תחת מבוטלות (בעלים: "המבוטלת צריכה להיראות בטיוטות בלבד")
  const drafts = must(await api.searchDeliveries({ status: "draft" }));
  assert.deepEqual(ids(drafts), [d1.id, d2.id].sort());
  assert.equal(drafts.counts.draft, 2);
  assert.equal(drafts.counts.cancelled, 0);
  assert.equal(drafts.rows.find((r) => r.id === d2.id)!.cancelledDraft, true);
  assert.equal(must(await api.searchDeliveries({ q: "%" })).rows.length, 0, "% is literal");
  assert.equal(must(await api.searchDeliveries({ user: "מנהל בדיקה" })).total, 2);
  assert.equal(must(await api.searchDeliveries({ minQty: 150 })).total, 1);
  const sorted = must(await api.searchDeliveries({ sort: "customer", dir: "asc" })).rows.map((r) => r.customer);
  assert.equal(sorted.length, 2);

  must(await api.setDeliveryNote({ id: d1.id, note: "להתקשר לפני הגעה" }));
  const desk = must(await api.getDeliveryDesk(d1.id));
  assert.equal(desk.internalNote, "להתקשר לפני הגעה");
  assert.ok(desk.events.some((e) => e.action === "note"));
  assert.equal(desk.lines[0]!.ordered, 5000);
  assert.equal(desk.moves.length, 0, "a draft takes nothing from the warehouse");

  // הייצוא לפי הסינון: תחת "טיוטה" — גם הטיוטה שבוטלה
  const rows = must(await api.exportDeliveries({ status: "draft" }));
  assert.deepEqual(rows.map((r) => [r.itemCode, r.qty]).sort(), [["BOX-440", 100], ["BOX-W6", 200]].sort());
});

test("delivery search finds a number typed as it looks on screen (M00001/26), reprint is marked copy", async () => {
  const p = await newPlant();
  const ord = (await raw(`select id, order_code from orders where plant_id = $1 and job_no = '241101'`, [p.plantId]))[0] as any;
  const d = must(await api.createDelivery({ lines: [{ orderId: ord.id, qty: 50 }] }));
  const doc = must(await api.getDelivery(d.id));
  assert.ok(doc.docNo.includes("/"), doc.docNo);
  const flipped = doc.docNo.split("/").reverse().join("/");
  const ids = (r: { rows: { id: string }[] }) => r.rows.map((x) => x.id);
  assert.deepEqual(ids(must(await api.searchDeliveries({ q: doc.docNo }))), [d.id]);
  assert.deepEqual(ids(must(await api.searchDeliveries({ q: flipped }))), [d.id], `flipped ${flipped}`);
  if (ord.order_code && ord.order_code.includes("/")) {
    const code = ord.order_code.split("/").reverse().join("/");
    assert.ok(ids(must(await api.searchDeliveries({ order: code }))).includes(d.id), `order code ${code}`);
  }

  assert.equal(doc.printed, false, "a new note has not been printed");
  must(await api.logDeliveryPrint({ ids: [d.id] }));
  assert.equal(must(await api.getDelivery(d.id)).printed, true, "after the first print a reprint is a copy");
});

test("delivery numbers: yearly reset by Israel clock, parallel creates never collide, old numbers untouched", async () => {
  const p = await newPlant();
  const year = Number(((await raw(`select extract(year from now() at time zone 'Asia/Jerusalem')::int as y`)) as any[])[0].y);
  const yy = String(year % 100).padStart(2, "0");
  const ord = (await raw(`select id from orders where plant_id = $1 and job_no = '241101'`, [p.plantId]))[0] as any;
  // המונה עוד "בשנה שעברה" עם מספר גבוה: ההפקה הראשונה השנה מתחילה מ־1 עם סיומת השנה
  await raw(`update plant_counters set ship_year = $2, next_ship = 57 where plant_id = $1`, [p.plantId, year - 1]);
  const first = must(await api.createDelivery({ lines: [{ orderId: ord.id, qty: 10 }] }));
  const firstNo = must(await api.getDelivery(first.id)).docNo;
  assert.equal(firstNo, `${yy}/M00001`);

  const many = await Promise.all(Array.from({ length: 5 }, () => api.createDelivery({ lines: [{ orderId: ord.id, qty: 10 }] })));
  const nos = await Promise.all(many.map(async (r) => must(await api.getDelivery(must(r).id)).docNo));
  assert.equal(new Set([firstNo, ...nos]).size, 6, `duplicates: ${nos.join(",")}`);
  assert.ok(nos.every((n) => n.startsWith(`${yy}/M`)));

  // בקשה "מאחרת" עם שנה ישנה לא מחזירה את המונה אחורה
  await raw(`update plant_counters set ship_year = $2 where plant_id = $1`, [p.plantId, year + 1]);
  const late = must(await api.createDelivery({ lines: [{ orderId: ord.id, qty: 10 }] }));
  assert.ok(must(await api.getDelivery(late.id)).docNo.startsWith(`${String((year + 1) % 100).padStart(2, "0")}/M`));
  assert.equal(must(await api.getDelivery(first.id)).docNo, firstNo, "issued numbers are never renumbered");
});

test("delivery document date: today by default, previous month only, logged, locked after issue", async () => {
  const p = await newPlant();
  await connectHash(p.plantId);
  const today = String(((await raw(`select (now() at time zone 'Asia/Jerusalem')::date::text as d`)) as any[])[0].d);
  const prev = previousMonth(today);
  const ord = (await raw(`select id from orders where plant_id = $1 and job_no = '241107'`, [p.plantId]))[0] as any;
  const plain = must(await api.createDelivery({ lines: [{ orderId: ord.id, qty: 10 }] }));
  assert.equal(must(await api.getDelivery(plain.id)).docDate, today);

  const tomorrow = new Date(Date.parse(today + "T12:00:00Z") + 86400000).toISOString().slice(0, 10);
  fails(await api.createDelivery({ lines: [{ orderId: ord.id, qty: 10 }], docDate: tomorrow }), /עתידי/);
  const twoBack = previousMonth(prev.from).to;
  fails(await api.createDelivery({ lines: [{ orderId: ord.id, qty: 10 }], docDate: twoBack }), /עד החודש הקודם/);
  if (!today.endsWith("-01")) {
    const earlierThisMonth = today.slice(0, 8) + "01";
    fails(await api.createDelivery({ lines: [{ orderId: ord.id, qty: 10 }], docDate: earlierThisMonth }), /רק לחודש הקודם/);
  }
  assert.equal(docDateProblem(today, prev.to), "");

  const back = must(await api.createDelivery({ lines: [{ orderId: ord.id, qty: 10 }], docDate: prev.to }));
  const doc = must(await api.getDelivery(back.id));
  assert.equal(doc.docDate, prev.to);
  assert.ok(doc.docDateChangedBy.length > 0);
  const docNo = doc.docNo;

  must(await api.setDeliveryDate({ id: back.id, date: prev.from }));
  const desk = must(await api.getDeliveryDesk(back.id));
  assert.equal(desk.docDate, prev.from);
  const ev = desk.events.find((e) => e.action === "date")!;
  assert.ok(ev.detail.includes(prev.to.split("-").reverse().join("/")) && ev.detail.includes(prev.from.split("-").reverse().join("/")), ev.detail);
  assert.equal(desk.docNo, docNo, "number does not change with the date");
  assert.equal(must(await api.searchDeliveries({ from: prev.from, to: prev.to })).rows.some((r) => r.id === back.id), true);

  must(await api.issueDelivery(back.id));
  const issued = must(await api.getDelivery(back.id));
  assert.ok(issued.hashDoc.includes(prev.from.split("-").reverse().join("/")), "Hashavshevet file carries the document date");
  fails(await api.setDeliveryDate({ id: back.id, date: today }), /חשבשבת/);
  must(await api.cancelDelivery({ id: back.id, reason: "בדיקה" }));
  fails(await api.setDeliveryDate({ id: back.id, date: today }), /מבוטלת/);
});

test("signed note intake in one step: delivered, recorded in movements, job leaves the queue when all shipped", async () => {
  const p = await newPlant();
  const full = (await raw(`select id from orders where plant_id = $1 and job_no = '241101'`, [p.plantId]))[0] as any;
  const part = (await raw(`select id from orders where plant_id = $1 and job_no = '241107'`, [p.plantId]))[0] as any;
  const pod = { name: "חתום.jpg", mime: "image/jpeg", data: "/9j/4AAQSkZJRgABAQ==" };

  const draft = must(await api.createDelivery({ lines: [{ orderId: part.id, qty: 100 }] }));
  fails(await api.receiveSignedNote({ id: draft.id, ...pod }), /קודם מנפיקים/);
  must(await api.cancelDelivery({ id: draft.id, reason: "בדיקה" }));
  fails(await api.receiveSignedNote({ id: draft.id, ...pod }), /מבוטלת/);
  fails(await api.receiveSignedNote({ id: draft.id, name: "x.exe", mime: "application/x-msdownload", data: "AAAA" }), /תמונה .*PDF בלבד/);

  // כל הכמות במחסן: הפקע נסגרת ויוצאת מהתור
  const d1 = must(await api.createDelivery({ lines: [{ orderId: full.id, qty: 5000 }] }));
  must(await api.issueDelivery(d1.id));
  const r1 = must(await api.receiveSignedNote({ id: d1.id, ...pod }));
  assert.deepEqual(r1.closedJobs, ["241101"]);
  const doc1 = must(await api.getDelivery(d1.id));
  assert.equal(doc1.status, "shipped");
  assert.equal(doc1.podName, "חתום.jpg");
  const wo1 = await woOf(p.plantId, "241101");
  assert.equal(wo1.status, "done");
  const kinds1 = (await moves(wo1.id)).map((m: any) => m.kind);
  assert.ok(kinds1.includes("delivered") && kinds1.includes("shipped"), kinds1.join(","));
  assert.ok(!must(await api.listShipCandidates()).some((c) => c.id === full.id));
  fails(await api.receiveSignedNote({ id: d1.id, ...pod }), /כבר נקלטה/);

  // משלוח חלקי: הפקע נשארת עם היתרה, והתנועה מתעדת מה נמסר
  const d2 = must(await api.createDelivery({ lines: [{ orderId: part.id, qty: 1000 }] }));
  must(await api.issueDelivery(d2.id));
  assert.deepEqual(must(await api.receiveSignedNote({ id: d2.id, ...pod })).closedJobs, []);
  const wo2 = await woOf(p.plantId, "241107");
  assert.equal(wo2.status, "released");
  const delivered = (await moves(wo2.id)).find((m: any) => m.kind === "delivered");
  assert.ok(delivered && /1,000/.test(delivered.summary) && delivered.canUndo === false, JSON.stringify(delivered));
  assert.equal(must(await api.listShipCandidates()).find((c) => c.id === part.id)?.qty, 800);
  fails(await api.cancelDelivery({ id: d2.id, reason: "בדיקה" }), /תעודה חתומה|סומנה כנשלחה/);
});

test("partial shipment does not close the job", async () => {
  const p = await newPlant();
  const ord = (await raw(`select id from orders where plant_id = $1 and job_no = '241107'`, [p.plantId]))[0] as any;
  const d = must(await api.createDelivery({ lines: [{ orderId: ord.id, qty: 1000 }] }));
  must(await api.issueDelivery(d.id));
  must(await api.attachPod({ id: d.id, name: "pod", mime: "image/png", data: "iVBORw0KGgo=" }));
  must(await api.confirmShipped(d.id));
  assert.equal((await woOf(p.plantId, "241107")).status, "released");
  const cand = must(await api.listShipCandidates()).find((c) => c.id === ord.id)!;
  assert.equal(cand.qty, 800);
});

// ───────────────────────── הצעות מחיר

function sampleQuote() {
  const q = emptyQuote();
  return { ...q, customer: "לקוח הצעה", itemCode: "Q-1", description: "קופסה", qty: 5000, ups: 4, sheetW: 700, sheetL: 1000, gsm: 300, colors: 4, steps: { ...q.steps, glue: true } };
}

test("quote: validation, convert once under double click, workdays due, route", async () => {
  const p = await newPlant();
  fails(await quote.saveQuote({ ...sampleQuote(), sheetW: 0 }), /מידות/);
  const saved = must(await quote.saveQuote(sampleQuote()));
  const results = await Promise.all([quote.convertQuote(saved.id), quote.convertQuote(saved.id)]);
  assert.equal(results.filter((r) => r.ok).length, 1, "double click must create one order");
  const orders = await raw(`select id, due_date, job_no from orders where quote_id = $1`, [saved.id]);
  assert.equal(orders.length, 1, `orders from quote: ${orders.length}`);
  const order = orders[0] as any;
  assert.equal(order.due_date, businessDue());
  const wo = await woOf(p.plantId, order.job_no);
  const expected = endAtShip(workRoute(calcQuote({ ...emptyQuote(), ...sampleQuote() } as any, defaultRules()).route));
  assert.deepEqual((await steps(wo.id)).map((s) => s.center_id), expected);
  fails(await quote.convertQuote(saved.id), /כבר הפכה/);
});

test("quote list survives one corrupted payload", async () => {
  const p = await newPlant();
  must(await quote.saveQuote(sampleQuote()));
  await raw(`insert into quotes (id, plant_id, quote_no, payload) values ($1, $2, 'BAD', '{not json')`, [crypto.randomUUID(), p.plantId]);
  assert.equal(must(await quote.listQuotes()).length, 2);
});

// ───────────────────────── דחיית אספקה

// תאריך אספקה חדש חייב להיות מהיום והלאה ויום עבודה: תאריך קבוע שעבר מפיל את הבדיקות בלי שום תקלה באתר, אז הוא מחושב מהיום
const newDue = addBusinessDays(israelToday(), 3);
// יום מנוחה (שישי, שבת או חג) קדימה: התאריך נדחה בגלל היום שלו ולא בגלל שעבר
function nextRestDay() {
  const day = israelToday();
  do day.setDate(day.getDate() + 1);
  while (isBusinessDay(day));
  return isoDate(day);
}

test("reschedule: rejects bad dates, writes slip, rollback on failure", async () => {
  const p = await newPlant();
  const wo = await woOf(p.plantId, "241102");
  // תאריך אספקה קבוע בעתיד (תאריך הדוגמה כבר עבר — הבדיקה לא תלויה ביום שבו היא רצה)
  await raw(`update orders set due_date = '2030-01-08' where id = $1`, [wo.order_id]);
  const reason = DELAY_REASONS[0];
  fails(await due.rescheduleDelivery({ woId: wo.id, dueDate: nextRestDay(), reason }), /יום עבודה/);
  fails(await due.rescheduleDelivery({ woId: wo.id, dueDate: "2026-02-30", reason }));
  fails(await due.rescheduleDelivery({ woId: wo.id, dueDate: "2025-01-05", reason }), /מהיום/);
  fails(await due.rescheduleDelivery({ woId: wo.id, dueDate: "2030-01-08", reason }), /כבר תאריך/);

  await raw(`create or replace function _fail_slip() returns trigger language plpgsql as $$ begin if new.kind = 'slip' then raise exception 'injected'; end if; return new; end $$`);
  await raw(`create trigger _fail_mv before insert on movements for each row execute function _fail_slip()`);
  try {
    fails(await due.rescheduleDelivery({ woId: wo.id, dueDate: newDue, reason }));
  } finally {
    await raw(`drop trigger _fail_mv on movements`);
  }
  const o = (await raw(`select due_date from orders where id = $1`, [wo.order_id]))[0] as any;
  assert.equal(o.due_date, "2030-01-08");
  assert.equal((await raw(`select * from delivery_slips where work_order_id = $1`, [wo.id])).length, 0);
});

test("due date change: original kept, open job and queue updated, issued note untouched, alert recalculated, reason required", async () => {
  const p = await newPlant();
  const wo = await woOf(p.plantId, "241101");
  const orderBefore = (await raw(`select due_date, original_due_date from orders where id = $1`, [wo.order_id]))[0] as any;
  assert.equal(orderBefore.original_due_date, orderBefore.due_date, "original locked at opening");
  // חלק מהכמות כבר יצא בתעודה שהופקה
  const d = must(await api.createDelivery({ lines: [{ orderId: wo.order_id, qty: 1000 }] }));
  must(await api.issueDelivery(d.id));
  const doc = must(await api.getDelivery(d.id));

  fails(await due.changeDueDate({ woId: wo.id, dueDate: newDue, reason: "" }), /סיבה/);
  fails(await due.changeDueDate({ woId: wo.id, dueDate: newDue, reason: "אחר" }), /פרטו/);
  fails(await due.changeDueDate({ woId: wo.id, dueDate: "", reason: "בקשת לקוח" }), /תאריך/);
  fails(await due.changeDueDate({ woId: wo.id, dueDate: "2025-01-05", reason: "בקשת לקוח" }), /מהיום/);

  const preview = must(await due.previewDueChange({ woId: wo.id, dueDate: newDue, reason: "בקשת לקוח" }));
  assert.equal(preview.current, orderBefore.due_date);
  assert.ok(preview.openJobs.includes("241101"));
  assert.equal(preview.waitingQty, 4000, "only the remainder in the shipping queue");
  assert.ok(preview.untouched.some((u) => u.includes(docLabel(doc.docNo))), preview.untouched.join(" | "));
  assert.ok(preview.alertAfter.length > 0);

  must(await due.changeDueDate({ woId: wo.id, dueDate: newDue, reason: "בקשת לקוח" }));
  const after = (await raw(`select due_date, original_due_date from orders where id = $1`, [wo.order_id]))[0] as any;
  assert.equal(after.due_date, newDue);
  assert.equal(after.original_due_date, orderBefore.due_date, "original is never overwritten");
  // ניסיון לדרוס את המקור ישירות נחסם בבסיס הנתונים
  await raw(`update orders set original_due_date = '2030-01-01' where id = $1`, [wo.order_id]);
  assert.equal(((await raw(`select original_due_date from orders where id = $1`, [wo.order_id]))[0] as any).original_due_date, orderBefore.due_date);
  // התעודה שהופקה לא השתנתה
  const docAfter = must(await api.getDelivery(d.id));
  assert.equal(docAfter.status, "issued");
  assert.equal(docAfter.docDate, doc.docDate);
  // נרשם בלוג השאילתא, עם מי/מתי/מ־אל
  const slip = (await raw(`select from_date, to_date, reason, changed_by_name from delivery_slips where order_id = $1`, [wo.order_id]))[0] as any;
  assert.equal(slip.from_date, orderBefore.due_date);
  assert.equal(slip.to_date, newDue);
  assert.ok(slip.changed_by_name.length > 0);
  assert.ok(must(await api.getJobCard(wo.id)).movements.some((m) => m.kind === "slip" && /שינוי תאריך אספקה/.test(m.summary)));
  // ההתראה מחושבת מחדש עם התאריך החדש, והמקור נשאר לידה
  const job = must(await brief.dailyBrief()).jobs.find((j) => j.woNo === "241101");
  if (job) {
    assert.equal(job.dueDate, newDue);
    assert.equal(job.originalDueDate, orderBefore.due_date);
  }
  // הזמנה שסופקה במלואה — אין מה לעדכן
  fails(await due.changeDueDate({ woId: wo.id, dueDate: newDue, reason: "בקשת לקוח" }), /כבר תאריך/);
});

async function slipAndUndo() {
  const p = await newPlant();
  const wo = await woOf(p.plantId, "241102");
  const specBefore = ((await raw(`select spec from orders where id = $1`, [wo.order_id]))[0] as any).spec;
  must(await due.rescheduleDelivery({ woId: wo.id, dueDate: newDue, reason: DELAY_REASONS[0] }));
  const mv = (await moves(wo.id))[0]!;
  assert.equal(mv.kind, "slip");
  must(await api.undoMovement({ id: mv.id, reason: "בדיקה" }));
  const o = (await raw(`select due_date, spec from orders where id = $1`, [wo.order_id]))[0] as any;
  assert.equal(o.due_date, "2026-10-06");
  return { o, specBefore };
}

test("undo of a delivery slip removes it from the alerts screen", async () => {
  await slipAndUndo();
  const after = must(await brief.dailyBrief()).jobs.find((j) => j.woNo === "241102");
  assert.equal(after?.slipDate ?? "", "", "undone slip still shown on the alerts screen");
});

test("undo of a delivery slip restores spec.promisedDate", async () => {
  const { o, specBefore } = await slipAndUndo();
  assert.equal(JSON.parse(o.spec).promisedDate, JSON.parse(specBefore).promisedDate, "spec.promisedDate not restored by undo");
});

// ───────────────────────── איחוד / שטאנץ

test("combination job: held parts, split after die, undo blocked when parts started", async () => {
  const p = await newPlant();
  const a = await newOrder({ qty: 1000 });
  const b = await newOrder({ qty: 500 });
  const merged = must(await api.mergeOrders({ name: "קומבו", parts: [{ orderId: a.orderId, qty: 1000, ups: 2 }, { orderId: b.orderId, qty: 500, ups: 1 }] }));
  assert.equal(merged.sheets, 500);
  const childA = await woOf(p.plantId, a.jobNo);
  assert.equal(childA.status, "held");
  fails(await api.saveRoute({ woId: childA.id, centers: ["glue"] }), /ממתינה לפיצול/);

  const detail = must(await api.getWo(merged.id));
  const after = detail.parts.map((part, i) => ({ id: part.id, after: [i === 0 ? "glue" : "pack"] }));
  fails(await api.saveRoute({ woId: merged.id, centers: ["print"], parts: after }), /שטאנץ/);
  must(await api.saveRoute({ woId: merged.id, centers: ["print", "die"], parts: after }));
  must(await api.releaseWork([merged.id]));
  assert.equal((await woOf(p.plantId, a.jobNo)).status, "held");

  for (const machine of ["kba", "bobst"]) {
    must(await startSetup({ woId: merged.id, machineId: p.m(machine) }));
    must(await api.startRun(merged.id));
    must(await api.finishStep({ woId: merged.id, good: 500, scrap: 0 }));
  }
  const kidA = await woOf(p.plantId, a.jobNo);
  assert.equal(kidA.status, "released");
  // ניתוב משלה נגמר בממתין למשלוח (בעלים 11.11)
  assert.deepEqual((await steps(kidA.id)).map((s) => s.center_id), ["glue", "ship"]);
  const parentStatus = async () => ((await raw(`select status from work_orders where id = $1`, [merged.id]))[0] as any).status;
  assert.equal(await parentStatus(), "done");

  must(await startSetup({ woId: kidA.id, machineId: p.m("glue") }));
  const fin = (await moves(merged.id))[0]!;
  fails(await api.undoMovement({ id: fin.id, reason: "בדיקה" }), /כבר עבדו/);
  assert.equal(await parentStatus(), "done", "parent must stay as it was");
  assert.equal((await woOf(p.plantId, a.jobNo)).status, "released");
});

test("shipping is always last (owner 11.11): a child with its own route ends at shipping even when not marked, shipping marked before another station moves to the end, and a child with no own route goes on as before", async () => {
  await newPlant();
  const a = await newOrder({ qty: 1000 });
  const b = await newOrder({ qty: 500 });
  const merged = must(await api.mergeOrders({ name: "קומבו משלוח", parts: [{ orderId: a.orderId, qty: 1000, ups: 2 }, { orderId: b.orderId, qty: 500, ups: 1 }] }));
  const [pa, pb] = must(await api.getWo(merged.id)).parts;
  // ממתין למשלוח סומן לפני ההדבקה במשותף; לבן השני ניתוב משלו בלי ממתין למשלוח
  must(await api.saveRoute({ woId: merged.id, centers: ["print", "die", "ship", "glue"], parts: [{ id: pb!.id, after: ["windows", "glue"] }] }));
  const wo = must(await api.getWo(merged.id));
  assert.deepEqual(wo.afterRoute, ["glue", "ship"], "shipping moved to the end of the shared part");
  const after = (id: string) => wo.parts.find((p) => p.id === id)!.after;
  assert.deepEqual(after(pa!.id), ["glue", "ship"], "no own route: the shared process, as before");
  assert.deepEqual(after(pb!.id), ["windows", "glue", "ship"], "own route: shipping added at the end");
  // ממתין למשלוח באמצע ניתוב משלה: לסוף, פעם אחת
  must(await api.saveRoute({ woId: merged.id, centers: ["print", "die", "glue", "ship"], parts: [{ id: pb!.id, after: ["ship", "windows", "ship", "glue"] }] }));
  assert.deepEqual(must(await api.getWo(merged.id)).parts.find((p) => p.id === pb!.id)!.after, ["windows", "glue", "ship"]);
  // רק ממתין למשלוח: ישר למשלוח אחרי השטאנץ, כמו קודם
  must(await api.saveRoute({ woId: merged.id, centers: ["print", "die", "glue", "ship"], parts: [{ id: pb!.id, after: ["ship"] }] }));
  assert.deepEqual(must(await api.getWo(merged.id)).parts.find((p) => p.id === pb!.id)!.after, ["ship"]);
});

test("combination job: one process for all, children inherit after die, combo closes, history shows in children", async () => {
  const p = await newPlant();
  const a = await newOrder({ qty: 1000 });
  const b = await newOrder({ qty: 500 });
  const c = await newOrder({ qty: 300 });
  const merged = must(await api.mergeOrders({
    name: "קומבו משותף",
    parts: [{ orderId: a.orderId, qty: 1000, ups: 2 }, { orderId: b.orderId, qty: 500, ups: 1 }, { orderId: c.orderId, qty: 300, ups: 1 }],
  }));
  const detail = must(await api.getWo(merged.id));
  // בלי שלבים אחרי השטאנץ ובלי ניתוב לחלקים — אין לאן להמשיך
  fails(await api.saveRoute({ woId: merged.id, centers: ["print", "die"], parts: [] }), /אחרי השטאנץ/);
  // תהליך אחד: עד השטאנץ במאוחדת, אחריו לכל הבנים. חלק אחד עם ניתוב משלו
  const own = detail.parts[2]!;
  must(await api.saveRoute({ woId: merged.id, centers: ["print", "die", "glue", "ship"], parts: [{ id: own.id, after: ["pack", "ship"] }] }));
  assert.deepEqual((await steps(merged.id)).map((st) => st.center_id), ["print", "die"], "combo ends at die");
  const again = must(await api.getWo(merged.id));
  assert.deepEqual(again.afterRoute, ["glue", "ship"]);
  must(await api.releaseWork([merged.id]));

  for (const machine of ["kba", "bobst"]) {
    must(await startSetup({ woId: merged.id, machineId: p.m(machine) }));
    must(await api.startRun(merged.id));
    must(await api.finishStep({ woId: merged.id, good: 500, scrap: 0 }));
  }
  const combo = (await raw(`select status from work_orders where id = $1`, [merged.id]))[0] as any;
  assert.equal(combo.status, "done", "combination closes after die");
  const kidA = await woOf(p.plantId, a.jobNo);
  const kidB = await woOf(p.plantId, b.jobNo);
  const kidC = await woOf(p.plantId, c.jobNo);
  assert.deepEqual((await steps(kidA.id)).map((st) => st.center_id), ["glue", "ship"]);
  assert.deepEqual((await steps(kidB.id)).map((st) => st.center_id), ["glue", "ship"]);
  assert.deepEqual((await steps(kidC.id)).map((st) => st.center_id), ["pack", "ship"], "own route kept");
  const fin = (await moves(merged.id))[0]!;
  assert.match(fin.summary, /הפקע המאוחדת נסגרה/);

  // שאילתא של בן: נפתחה מהמאוחדת, ותנועות המאוחדת מופיעות אצלו
  const inq = must(await api.getInquiry(kidA.id));
  assert.equal(inq.parent?.id, merged.id);
  assert.equal(inq.parent?.combo, true);
  assert.ok(inq.movements.some((m) => m.kind === "split" && !m.canUndo));
  assert.ok(inq.movements.some((m) => m.fromParent && m.kind === "finish"), "combo history shown in child");
  fails(await api.undoMovement({ id: inq.movements.find((m) => m.kind === "split")!.id, reason: "בדיקה" }), /סיום השטאנץ/);
  // שאילתא של המאוחדת: כל הבנים, עם השלב שבו הם עכשיו
  const parentInq = must(await api.getInquiry(merged.id));
  assert.equal(parentInq.children.length, 3);
  assert.ok(parentInq.children.every((ch) => ch.station === "glue" || ch.station === "pack"));
  // המאוחדת (גיליונות) לא נספרת כמוכנה למשלוח של ההזמנה הראשונה
  assert.ok(!must(await api.listShipCandidates()).some((cand) => cand.id === a.orderId));

  // ביטול סיום השטאנץ: המאוחדת חוזרת, הבנים חוזרים להמתנה ורישום הפיצול שלהם מתבטל
  must(await api.undoMovement({ id: fin.id, reason: "בדיקה" }));
  assert.equal((await woOf(p.plantId, a.jobNo)).status, "held");
  assert.deepEqual((await steps(merged.id)).map((st) => st.center_id), ["print", "die"]);
  const after = must(await api.getInquiry(kidA.id)).movements.filter((m) => m.kind === "split");
  assert.ok(after.every((m) => m.undone));
});

test("lookup details (owner 25.10: \"בכרטיס אני לא רואה את הפרטים - המארז הוא BLACK BOX - זה מאוד חשוב\"): a search row carries the order's details (lot) like the job card, and each related job its own order's details", async () => {
  const p = await newPlant();
  const job = await newJob(["print", "die", "pack"], { customer: "לקוח פרטים", qty: 2000, gross: 2000 });
  await raw(`update orders set lot = 'Black Box' where id = $1`, [job.orderId]);
  const row = must(await api.searchJobs({ q: "לקוח פרטים" })).rows.find((r) => r.id === job.woId);
  assert.equal(row?.lot, "Black Box", "the list card has the details");
  // הזמנה שממתינה לפתיחה (בלי פקע) — גם היא
  const open = await newOrder({ customer: "לקוח פרטים", description: "ממתינה" });
  await raw(`update orders set lot = 'Pink' where id = $1`, [open.orderId]);
  assert.equal(must(await api.searchJobs({ q: "לקוח פרטים", status: "open" })).rows.find((r) => r.woNo === open.jobNo)?.lot, "Pink");
  // משטח: פקע הבן מופיעה ב"קשרים" עם הפרטים של ההזמנה שלה
  must(await startSetup({ woId: job.woId, machineId: p.m("kba") }));
  must(await api.startRun(job.woId));
  const { destWoNo } = must(await pallet.createPallet({ woId: job.woId, qty: 500 }));
  const kid = must(await api.getJobCard(job.woId)).children.find((c) => c.woNo === destWoNo);
  assert.ok(kid, `the pallet's job ${destWoNo} is a child`);
  const [{ lot }] = (await raw(`select o.lot from work_orders w join orders o on o.id = w.order_id where w.id = $1`, [kid.id])) as { lot: string | null }[];
  assert.equal(kid.lot, lot ?? "");
  assert.equal(kid.lot, "Black Box", "the pallet's job is of the same order");
});

test("lookup: stacked filters, job card, one-step undo with reason and counter-movement, order no and late trait logged", async () => {
  const p = await newPlant();
  const job = await newJob(["print", "die", "pack"], { customer: "לקוח חיפוש", qty: 2000, gross: 2000 });
  must(await startSetup({ woId: job.woId, machineId: p.m("kba") }));
  must(await api.startRun(job.woId));
  must(await api.setQty({ woId: job.woId, good: 1500, scrap: 20 }));

  // חיפוש: מסננים שנערמים
  const ids = (r: { rows: { id: string }[] }) => r.rows.map((x) => x.id);
  assert.ok(ids(must(await api.searchJobs({ q: "לקוח חיפוש" }))).includes(job.woId));
  assert.ok(ids(must(await api.searchJobs({ customer: "לקוח חיפוש", station: "print", status: "released" }))).includes(job.woId));
  assert.ok(!ids(must(await api.searchJobs({ customer: "לקוח חיפוש", station: "pack" }))).includes(job.woId));
  assert.ok(ids(must(await api.searchJobs({ woNo: job.jobNo, relation: "plain" }))).includes(job.woId));
  assert.equal(must(await api.searchJobs({ q: "%" })).total, 0, "% is literal");

  // כרטיס
  let card = must(await api.getJobCard(job.woId));
  assert.equal(card.kind, "regular");
  assert.equal(card.now.station, "print");
  assert.equal(card.qty.ordered, 2000);
  assert.equal(card.stations[0]!.centerId, "print");
  const qtyMove = card.movements.find((m) => m.kind === "qty")!;
  assert.equal(qtyMove.qtyDelta, 1500);
  assert.ok(qtyMove.canUndo);
  const setupMove = card.movements.find((m) => m.kind === "setup")!;
  assert.match(setupMove.blocked, /סטטוס מכונה/);

  // ביטול: סיבה חובה, תצוגה מקדימה, תנועת נגד; אחריו — התנועה שלפניו היא הקצה החדש
  const prev = must(await api.previewUndo(qtyMove.id));
  assert.equal(prev.block, "");
  assert.equal(prev.fromQty, 1500);
  assert.equal(prev.toQty, 0);
  fails(await api.undoMovement({ id: qtyMove.id, reason: "" }), /סיבת ביטול/);
  must(await api.undoMovement({ id: qtyMove.id, reason: "דיווח שגוי" }));
  card = must(await api.getJobCard(job.woId));
  const counter = card.movements.find((m) => m.kind === "undo")!;
  assert.match(counter.summary, /דיווח שגוי/);
  assert.equal(card.movements.find((m) => m.id === qtyMove.id)!.undone, true);
  const startMove = card.movements.find((m) => m.kind === "start")!;
  assert.match(startMove.blocked, /סטטוס מכונה/, "a machine status doesn't undo");
  assert.equal(startMove.canUndo, false);
  assert.match(card.movements.find((m) => m.kind === "setup")!.blocked, /סטטוס מכונה/);

  // מספר הזמנת לקוח: מתועד ישן → חדש
  const before = card.wo.orderNo;
  must(await api.setCustomerOrderNo({ woId: job.woId, orderNo: "PO-NEW-1" }));
  card = must(await api.getJobCard(job.woId));
  assert.equal(card.wo.orderNo, "PO-NEW-1");
  assert.ok(card.movements.some((m) => m.kind === "order" && m.summary.includes(before) && m.summary.includes("PO-NEW-1")));

  // מאפיין רטרואקטיבי: רק לשדה ריק, נרשם כתוספת
  const printTraits = card.traits.find((t) => t.centerId === "print");
  if (printTraits && printTraits.empty.length) {
    const field = printTraits.empty[0]!;
    must(await api.addTraitLater({ woId: job.woId, centerId: "print", key: field.key, value: "ערך מאוחר" }));
    fails(await api.addTraitLater({ woId: job.woId, centerId: "print", key: field.key, value: "שוב" }), /כבר יש ערך/);
    card = must(await api.getJobCard(job.woId));
    assert.ok(card.movements.some((m) => m.kind === "trait" && /תוספת רטרואקטיבית/.test(m.summary)));
  }
  fails(await api.addTraitLater({ woId: job.woId, centerId: "glue", key: "x", value: "y" }), /לא קיים|לא עוברת/);
});

// ───────────────────────── מייל: Microsoft 365 (Graph מזויף)

type FakeMail = { id: string; subject: string; from: string; body: string; conv?: string; imid?: string };
function fakeGraph() {
  const inbox = new Map<string, FakeMail>();
  const sent: { path: string; body: unknown }[] = [];
  const calls: string[] = [];
  (globalThis as any).__netivGraph = async (path: string, init: { method?: string; body?: unknown } = {}) => {
    calls.push(`${init.method ?? "GET"} ${path}`);
    if (path.includes("/mailFolders/inbox?")) return { id: "inbox", totalItemCount: inbox.size };
    if (path.includes("/messages/delta") || path.startsWith("https://fake/delta")) {
      return {
        value: [...inbox.values()].map((m) => ({
          id: m.id, subject: m.subject, from: { emailAddress: { address: m.from, name: "לקוח" } },
          receivedDateTime: new Date().toISOString(), conversationId: m.conv ?? m.id, internetMessageId: m.imid ?? `<${m.id}@x>`,
          bodyPreview: m.body.slice(0, 100), hasAttachments: false, parentFolderId: "inbox",
        })),
        "@odata.deltaLink": "https://fake/delta?token=1",
      };
    }
    if (path.endsWith("/reply")) {
      sent.push({ path, body: init.body });
      return undefined;
    }
    const msg = path.match(/\/messages\/([^/?]+)\?/);
    if (msg) {
      const m = inbox.get(decodeURIComponent(msg[1]!))!;
      return { id: m.id, subject: m.subject, from: { emailAddress: { address: m.from, name: "לקוח" } }, body: { content: m.body }, hasAttachments: false, conversationId: m.conv ?? m.id, internetMessageId: m.imid ?? `<${m.id}@x>` };
    }
    throw new Error(`unexpected graph call ${path}`);
  };
  return { inbox, sent, calls };
}

test("mail: instruction waits for approval, unambiguous station note written only after approval, status draft not sent, duplicate order blocked, disconnected box not scanned", async () => {
  process.env.MAIL_AI = "off";
  const g = fakeGraph();
  try {
    const p = await newPlant();
    await fakeGmailOut(p.plantId, g.sent as any);
    const box = must(await api.connectMailbox({ userId: p.userId, address: "user95@example.com" }));
    fails(await api.connectMailbox({ userId: p.userId, address: "user102@example.com" }), /gold-letter/);
    const notes = async () => ((await raw(`select station_notes from orders where plant_id = $1 and job_no = '241101'`, [p.plantId]))[0] as any).station_notes as string;
    const before = await notes();

    g.inbox.set("m1", { id: "m1", from: "buyer@customer.test", subject: "פקע 241101", body: "בבקשה לעצור את פקע 241101 בהדפסה עד שנאשר צבע." });
    g.inbox.set("m2", { id: "m2", from: "buyer@customer.test", subject: "שאלה", body: "מה הסטטוס של פקע 241101? מתי יהיה מוכן?" });
    g.inbox.set("m3", { id: "m3", from: "buyer@customer.test", subject: "הזמנת רכש SO-7781", body: "מצורפת הזמנה SO-7781. כמות 5000 מק\"ט BOX-440" });
    g.inbox.set("m4", { id: "m4", from: "user103@example.com", subject: "תלוש משכורת ספטמבר", body: "מצורף תלוש השכר שלך" });
    const scan = must(await api.scanMailboxNow(box.mailboxId));
    assert.ok(scan.proposals >= 3, JSON.stringify(scan));

    let queue = must(await api.listProposals("pending")).items;
    const stop = queue.find((x) => x.kind === "instruction")!;
    assert.ok(stop, JSON.stringify(queue.map((x) => x.kind)));
    assert.equal(stop.match.woNo, "241101");
    assert.equal(stop.match.centerId, "print");
    assert.equal(await notes(), before, "nothing written to the station before approval");

    // מנהל בלי הרשאה לא מאשר
    const email2 = `mgr-${crypto.randomUUID().slice(0, 6)}@t.test`;
    must(await api.createOperator({ name: "מנהל שני", email: email2, password: "12345678", role: "manager", roles: ["owner"] }));
    const second = must(await api.listPeople()).people.find((x) => x.email === email2)!;
    asUser(second.userId);
    fails(await api.approveProposal({ id: stop.id }), /מנהל מורשה/);
    fails(await api.listProposals("pending"), /מנהל מורשה/);
    asUser(p.userId);

    must(await api.approveProposal({ id: stop.id }));
    assert.match(await notes(), /לעצור/);
    fails(await api.approveProposal({ id: stop.id }), /כבר טופלה/);
    const mailMove = must(await api.getJobCard((await woOf(p.plantId, "241101")).id)).movements.find((m) => m.kind === "mail");
    assert.ok(mailMove && !mailMove.canUndo);

    // סטטוס: טיוטה בלבד עד אישור
    const status = queue.find((x) => x.kind === "status")!;
    assert.match(status.payload.draft!.body, /241101/);
    assert.equal(g.sent.length, 0, "nothing sent before approval");
    must(await api.approveProposal({ id: status.id }));
    assert.equal(g.sent.length, 1);

    // הזמנה שמספרה כבר קיים אצל אותו לקוח: לא הזמנה חדשה ולא כפילות חסומה — "כבר נפתחה" עם הפקע (order-update, 18.11),
    // עד שמנהל מחליט שזו בכל זאת הזמנה חדשה
    const blocked = must(await api.listProposals("pending")).items.find((x) => x.kind === "already_open")!;
    assert.match(blocked.summary, /כבר נפתחה: הזמנה SO-7781 .*פקע 241101/);
    fails(await api.releaseDuplicate({ id: blocked.id, reason: "" }), /למה/);
    must(await api.releaseDuplicate({ id: blocked.id, reason: "הזמנה חוזרת חדשה" }));
    const opened = must(await api.approveProposal({ id: blocked.id }));
    assert.match(opened.result, /טיוטת הזמנה/);

    // מייל אישי לא נקרא ולא הוצע
    queue = must(await api.listProposals("pending")).items;
    assert.ok(!queue.some((x) => /תלוש|משכורת/.test(x.mail.subject)));
    const skipped = (await raw(`select skip_reason, subject from mail_messages where graph_id = 'm4' and plant_id = $1`, [p.plantId]))[0] as any;
    assert.equal(skipped.skip_reason, "personal");
    assert.equal(skipped.subject, "", "no content kept for personal mail");

    // אותו מייל לא מעובד פעמיים
    const again = must(await api.scanMailboxNow(box.mailboxId));
    assert.equal(again.proposals, 0);

    // הוראה בלי תחנה: לא נכתבת עד שבוחרים
    g.inbox.set("m5", { id: "m5", from: "buyer@customer.test", subject: "שינוי", body: "צריך לשנות את הכמות בפקע 241107 ל-1500" });
    must(await api.scanMailboxNow(box.mailboxId));
    const vague = must(await api.listProposals("pending")).items.find((x) => x.kind === "instruction" && x.match.woNo === "241107")!;
    assert.match(vague.ambiguity, /תחנה/);
    fails(await api.approveProposal({ id: vague.id }), /חד־משמעית/);
    must(await api.rejectProposal({ id: vague.id, reason: "טופל בטלפון" }));

    // תיבה מנותקת לא נסרקת
    must(await api.disconnectMailbox(box.mailboxId));
    g.inbox.set("m6", { id: "m6", from: "buyer@customer.test", subject: "פקע 241101", body: "לעצור את 241101 בהדפסה" });
    const calls = g.calls.length;
    const off = must(await api.scanMailboxNow(box.mailboxId));
    assert.match(off.skipped, /מנותקת/);
    assert.equal(g.calls.length, calls, "no Graph calls for a disconnected mailbox");
    assert.equal(((await raw(`select count(*)::int as n from mail_messages where graph_id = 'm6'`))[0] as any).n, 0);
    assert.ok(must(await api.mailLog()).some((e) => e.action === "approve"));
  } finally {
    resetGmailOut();
    delete (globalThis as any).__netivGraph;
  }
});

// ───────────────────────── תכנון גיליון מאוחד

test("sheet plan: 4×3000 placed automatically, multiples of the base, double type takes 5 slots, empty slot makes nothing, odd qty stops for a decision, overfull blocked", () => {
  const four = ["a", "b", "c", "d"].map((id) => ({ id, label: id, qty: 3000 }));
  // בלי מקומות — אין הצבה
  assert.match(evaluatePlan({ slots: 0, sheets: 0, empty: 0, types: four.map((t) => ({ ...t, slots: 1 })) }).blocks[0]!, /כמה מקומות/);
  // 4 מקומות: 3,000 גיליונות, מקום לכל סוג
  let r = evaluatePlan(startPlan(4, four));
  assert.ok(r.ready, r.blocks.join(" | "));
  assert.equal(r.sheets, 3000);
  assert.deepEqual(r.rows.map((x) => x.slots), [1, 1, 1, 1]);
  assert.deepEqual(r.rows.map((x) => x.produced), [3000, 3000, 3000, 3000]);
  // 8 ו־12: אותו מנגנון
  r = evaluatePlan(startPlan(8, four));
  assert.ok(r.ready);
  assert.equal(r.sheets, 1500);
  assert.deepEqual(r.rows.map((x) => x.slots), [2, 2, 2, 2]);
  assert.equal(evaluatePlan(startPlan(12, four)).sheets, 1000);
  // סוג כפול: 5 מקומות
  const dbl = [...four.slice(0, 3), { id: "d", label: "d", qty: 6000 }];
  r = evaluatePlan(startPlan(5, dbl));
  assert.ok(r.ready);
  assert.equal(r.occupied, 5);
  assert.equal(r.rows.find((x) => x.id === "d")!.slots, 2);
  assert.equal(r.layout.length, 5);
  // מקום ריק: נספר בתפוסה, לא מייצר
  const three = four.slice(0, 3);
  let plan = startPlan(4, three);
  r = evaluatePlan(plan);
  assert.ok(!r.ready);
  assert.match(r.blocks.join(" "), /לא הוקצו/);
  plan = decide(plan, "", "empty");
  r = evaluatePlan(plan);
  assert.ok(r.ready, r.blocks.join(" | "));
  assert.equal(r.layout.filter((c) => c.label === "ריק").length, 1);
  assert.equal(r.layout.filter((c) => c.label === "ריק")[0]!.qty, 0);
  assert.equal(r.rows.reduce((n, x) => n + x.produced, 0), 9000);
  // לא מתחלק: נעצר לשאלה מסומנת עם היתרה
  const odd = [...four.slice(0, 3), { id: "d", label: "d", qty: 4500 }];
  plan = startPlan(4, odd);
  r = evaluatePlan(plan);
  assert.ok(!r.ready);
  const flagged = r.rows.find((x) => x.needsDecision)!;
  assert.equal(flagged.id, "d");
  assert.equal(flagged.leftover, 1500);
  plan = decide(plan, "d", "leftover");
  r = evaluatePlan(plan);
  assert.ok(r.ready);
  assert.equal(r.rows.find((x) => x.id === "d")!.leftover, 1500, "the remainder stays marked, order qty unchanged");
  // תפוסה מעל הגיליון נחסמת
  plan = decide(startPlan(4, odd), "d", "extra");
  r = evaluatePlan(plan);
  assert.ok(!r.ready);
  assert.match(r.blocks.join(" "), /מעל 4 המקומות/);
});

test("sheet combine: identical process required, opens sub-jobs by slots, layout saved, one-step undo restores the original jobs", async () => {
  const p = await newPlant();
  const orders = await Promise.all([1, 2, 3, 4].map(() => newOrder({ qty: 3000 })));
  const jobs = [];
  for (const o of orders) {
    const { id } = must(await api.advanceOrder({ orderId: o.orderId, qty: 3000, gross: 3000 }));
    must(await api.saveRoute({ woId: id, centers: ["print", "die", "glue"] }));
    jobs.push({ id, jobNo: o.jobNo });
  }
  const types = jobs.map((j) => ({ id: j.id, label: j.jobNo, qty: 3000 }));
  // תהליך לא זהה נחסם
  must(await api.saveRoute({ woId: jobs[3]!.id, centers: ["print", "die", "pack"] }));
  fails(await api.combineSheet({ name: "גיליון", plan: startPlan(4, types) }), /לא זהים/);
  must(await api.saveRoute({ woId: jobs[3]!.id, centers: ["print", "die", "glue"] }));
  // בלי מקומות — לא נפתח
  fails(await api.combineSheet({ name: "גיליון", plan: { ...startPlan(4, types), slots: 0 } }), /כמה מקומות/);

  const made = must(await api.combineSheet({ name: "גיליון בדיקה", plan: startPlan(4, types) }));
  const combo = (await raw(`select sheet_ups, qty, sheet_plan, status from work_orders where id = $1`, [made.id]))[0] as any;
  assert.equal(combo.sheet_ups, 4);
  assert.equal(combo.qty, 3000);
  assert.equal(JSON.parse(combo.sheet_plan).layout.length, 4);
  assert.deepEqual((await steps(made.id)).map((st) => st.center_id), ["print", "die"]);
  for (const j of jobs) {
    const kid = await woOf(p.plantId, j.jobNo);
    assert.equal(kid.status, "held");
    assert.equal(kid.qty, 3000);
  }
  const card = must(await api.getJobCard(made.id));
  assert.equal(card.sheet?.layout.length, 4);

  // ביטול צעד אחורה: הפקעות המקוריות חוזרות
  const mv = card.movements.find((m) => m.kind === "sheet")!;
  must(await api.undoMovement({ id: mv.id, reason: "תכנון מחדש" }));
  for (const j of jobs) {
    const back = await woOf(p.plantId, j.jobNo);
    assert.equal(back.id, j.id);
    assert.equal(back.status, "draft");
    assert.deepEqual((await steps(j.id)).map((st) => st.center_id), ["print", "die", "glue", "ship"]);
  }
  assert.equal((await raw(`select count(*)::int as n from work_orders where id = $1`, [made.id]))[0]!.n, 0);
});

test("sheet plan, same item on several dates (192752–192754, PAC30001-C2 × 1,000 on 2 places): quantities pool, every place prints the item, no job-count limit; mixed items keep the old check", () => {
  const same = [
    { id: "a", label: "192752", qty: 1000, item: "PAC30001-C2", role: "", due: "2026-12-20" },
    { id: "b", label: "192753", qty: 1000, item: "pac30001-c2 ", role: "", due: "2026-12-10" },
    { id: "c", label: "192754", qty: 1000, item: "PAC30001-C2", role: "", due: "2026-12-15" },
  ];
  let r = evaluatePlan(startPlan(2, same));
  assert.ok(r.ready, r.blocks.join(" | "));
  assert.equal(r.sameItem, true);
  assert.equal(r.sheets, 1500);
  assert.equal(r.occupied, 2);
  assert.deepEqual(r.layout.map((c) => c.label), ["PAC30001-C2", "PAC30001-C2"], "the item in every place");
  assert.deepEqual(r.rows.map((x) => [x.label, x.produced, x.excess]), [["192753", 1000, 0], ["192754", 1000, 0], ["192752", 1000, 0]], "each job keeps its qty, earliest date first");
  assert.equal(r.due, "2026-12-10", "the combined job's date is the earliest");
  // the same plan from an old screen (one place a job, no item on the types) is still pooled by the item
  r = evaluatePlan({ slots: 2, sheets: 0, empty: 0, types: same.map((t) => ({ ...t, slots: 1 })) });
  assert.ok(r.ready, r.blocks.join(" | "));
  assert.equal(r.sheets, 1500);
  // not divisible: rounds up to whole sheets, the extra on the latest date
  r = evaluatePlan(startPlan(2, same.map((t) => ({ ...t, qty: 1001 }))));
  assert.equal(r.sheets, 1502);
  assert.deepEqual(r.rows.map((x) => [x.label, x.excess]), [["192753", 0], ["192754", 0], ["192752", 1]]);
  // typed sheets: never fewer than needed; more is allowed and the extra goes on the latest date
  assert.equal(evaluatePlan({ ...startPlan(2, same), sheets: 1400 }).sheets, 1500);
  r = evaluatePlan({ ...startPlan(2, same), sheets: 1600 });
  assert.ok(r.ready);
  assert.deepEqual(r.rows.map((x) => [x.label, x.produced]), [["192753", 1000], ["192754", 1000], ["192752", 1200]]);
  assert.equal(defaultSheetName(same.map((t) => t.item)), "גיליון PAC30001-C2", "one item in two spellings is named once, in the common spelling");
  assert.equal(defaultSheetName(["PAC30001-C2", "PAC30001-C2", "PAC30001-C2"]), "גיליון PAC30001-C2", "the item once");
  // mixed items, or the same code with other details: as before (one place a job, over the sheet = blocked)
  for (const types of [same.map((t, i) => ({ ...t, item: `IT-${i}` })), same.map((t, i) => ({ ...t, role: i ? "מכסה" : "תחתית" }))]) {
    r = evaluatePlan(startPlan(2, types));
    assert.equal(r.sameItem, false);
    assert.ok(!r.ready);
    assert.match(r.blocks.join(" "), /התפוסה 3 מקומות — מעל 2/);
  }
});

test("sheet combine, same item on three dates: one combined job of 1,500 sheets and 3,000 units on the earliest date's order, three jobs keep their qty and date, undo restores", async () => {
  const p = await newPlant();
  const dates = ["2027-03-17", "2027-03-10", "2027-03-15"];
  const jobs: { id: string; jobNo: string; orderId: string; due: string }[] = [];
  for (const due of dates) {
    const o = await newOrder({ qty: 1000, gross: 1000, itemCode: "PAC30001-C2", dueDate: due });
    const { id } = must(await api.advanceOrder({ orderId: o.orderId, qty: 1000, gross: 1000 }));
    must(await api.saveRoute({ woId: id, centers: ["print", "die", "glue"] }));
    jobs.push({ id, jobNo: o.jobNo, orderId: o.orderId, due });
  }
  // what the old screen sent: one place a job — the server still pools by the item
  const plan = startPlan(2, jobs.map((j) => ({ id: j.id, label: j.jobNo, qty: 1000 })));
  const preview = must(await api.previewSheet({ plan }));
  assert.ok(preview.result.ready, preview.result.blocks.join(" | "));
  assert.equal(preview.result.sameItem, true);
  const made = must(await api.combineSheet({ name: "", plan }));
  const combo = (await raw(`select w.sheet_ups, w.qty, w.sheet_plan, w.order_id, i.description from work_orders w left join items i on i.plant_id = w.plant_id and i.item_code = w.comb_code where w.id = $1`, [made.id]))[0] as any;
  assert.equal(combo.sheet_ups, 2);
  assert.equal(combo.qty, 1500);
  assert.equal(combo.description, "גיליון PAC30001-C2", "the item once in the name");
  const earliest = jobs.find((j) => j.due === "2027-03-10")!;
  assert.equal(combo.order_id, earliest.orderId, "the combined job sits on the earliest date");
  const sp = JSON.parse(combo.sheet_plan);
  assert.equal(sp.sameItem, true);
  assert.deepEqual(sp.layout.map((c: { label: string }) => c.label), ["PAC30001-C2", "PAC30001-C2"]);
  assert.deepEqual(sp.dates.map((d: { due: string; qty: number }) => [d.due, d.qty]), [["2027-03-10", 1000], ["2027-03-15", 1000], ["2027-03-17", 1000]]);
  const parts = (await raw(`select p.qty, p.ups, o.due_date::text as due from wo_parts p join orders o on o.id = p.order_id where p.parent_wo_id = $1 order by o.due_date`, [made.id])) as any[];
  assert.deepEqual(parts.map((x) => [x.due, x.qty, x.ups]), [["2027-03-10", 1000, 0], ["2027-03-15", 1000, 0], ["2027-03-17", 1000, 0]], "each date keeps its line and qty; places belong to the sheet");
  assert.equal(parts.reduce((n, x) => n + Number(x.qty), 0), 3000);
  for (const j of jobs) {
    const kid = await woOf(p.plantId, j.jobNo);
    assert.equal(kid.status, "held");
    assert.equal(kid.qty, 1000);
  }
  const mv = must(await api.getJobCard(made.id)).movements.find((m) => m.kind === "sheet")!;
  assert.match(mv.summary, /פריט זהה PAC30001-C2 · 2 מקומות · 1,500 גיליונות/);
  must(await api.undoMovement({ id: mv.id, reason: "תכנון מחדש" }));
  for (const j of jobs) assert.equal((await woOf(p.plantId, j.jobNo)).status, "draft");
});

// 192752+192753+192754 (CTO + the owner 29.11, after #241): jobs of 2 per sheet hold sheets, so pooling their qty as units gave 1,500 sheets for 6,000 units
async function sameItemJobs(units: number, dates: string[]) {
  const out: { id: string; jobNo: string; orderId: string }[] = [];
  for (const due of dates) {
    const o = await newOrder({ qty: units, gross: units, itemCode: "PAC30001-C2", dueDate: due });
    const { id } = must(await api.advanceOrder({ orderId: o.orderId, qty: units, gross: units }));
    must(await api.saveRoute({ woId: id, centers: ["print", "die", "glue"] }));
    // on /release: 2 per sheet → the job's qty is sheets (כ.בפקע), its units = sheets × 2
    must(await api.saveReleaseLine({ woId: id, qty: units / 2, perSheet: 2 }));
    out.push({ id, ...o });
  }
  return out;
}

test("a job's production quantity in units: sheets × per sheet when the qty is in sheets, the qty itself otherwise", () => {
  assert.equal(jobUnits({ qty: 1000, perSheet: 2, inSheets: true }), 2000);
  assert.equal(jobUnits({ qty: 2000, perSheet: 2, inSheets: false }), 2000);
  assert.equal(jobUnits({ qty: 1000, perSheet: 0, inSheets: true }), 1000);
  // the release row's one-item rule counts the production quantity (overage included), never below what was ordered
  const part = (qty: number) => ({ label: "x", ordered: 2000, qty, ups: 0, item: "PAC30001-C2" });
  const over = comboForUnits([part(2100), part(2000), part(2000)], 2);
  assert.ok(over.ok && over.sheets === 3050);
  const low = comboForUnits([part(1000), part(1000), part(1000)], 2);
  assert.ok(low.ok && low.sheets === 3000, "a part saved below the order (the #241 state) still counts the order");
});

test("sheet combine, same item of 2 per sheet: 3 × 2,000 units = 3,000 sheets and 6,000 units, 3 × 1,000 = 1,500; the release row, the saved job and its print agree", async () => {
  await newPlant();
  const dates = ["2027-03-10", "2027-03-15", "2027-03-17"];
  for (const [units, sheets] of [[2000, 3000], [1000, 1500]] as const) {
    const jobs = await sameItemJobs(units, dates);
    // what the release screen sends: each job's units (כמות לייצור), not the sheets in its qty
    const rows = must(await api.listRelease());
    const inRows = rows.filter((r) => jobs.some((j) => j.id === r.id));
    assert.deepEqual(inRows.map((r) => releaseUnits(r, String(r.perSheet), String(r.qty))), [units, units, units]);
    const plan = startPlan(2, inRows.map((r) => ({ id: r.id, label: r.woNo, qty: releaseUnits(r, String(r.perSheet), String(r.qty)), item: r.itemCode })));
    assert.equal(evaluatePlan(plan).sheets, sheets, "the modal");
    // the server does not trust the screen: even sheets sent as units come out right
    const asSheets = startPlan(2, jobs.map((j) => ({ id: j.id, label: j.jobNo, qty: units / 2 })));
    assert.equal(must(await api.previewSheet({ plan: asSheets })).result.sheets, sheets, "the server preview");
    const made = must(await api.combineSheet({ name: "", plan }));
    const combo = (await raw(`select qty, gross_qty, sheet_ups from work_orders where id = $1`, [made.id]))[0] as any;
    assert.deepEqual([combo.qty, combo.gross_qty, combo.sheet_ups], [sheets, sheets, 2], "saved sheets (the print reads qty / gross)");
    const parts = (await raw(`select p.qty from wo_parts p where p.parent_wo_id = $1`, [made.id])) as any[];
    assert.deepEqual(parts.map((x) => Number(x.qty)), [units, units, units]);
    // the release row shows the same, and saving it again keeps it
    const row = must(await api.listRelease()).find((r) => r.id === made.id)!;
    assert.equal(row.qty, sheets);
    assert.equal(releaseUnits(row, String(row.perSheet), String(row.qty)), units * 3);
    must(await api.saveReleaseLine({ woId: made.id, qty: row.qty, perSheet: row.perSheet }));
    assert.equal(((await raw(`select qty from work_orders where id = $1`, [made.id]))[0] as any).qty, sheets);
    assert.equal(must(await api.getJobCard(made.id)).wo.qty, sheets);
  }
});

test("a same-item draft saved with too few sheets (192752+: 1,500 for 6,000 units on 2 per sheet) is corrected when /release opens, once, with a fix movement", async () => {
  await newPlant();
  const jobs = await sameItemJobs(2000, ["2027-03-10", "2027-03-15", "2027-03-17"]);
  const made = must(await api.combineSheet({ name: "", plan: startPlan(2, jobs.map((j) => ({ id: j.id, label: j.jobNo, qty: 2000 }))) }));
  // the state #241 left: sheets and parts counted from the jobs' sheets
  await raw(`update work_orders set qty = 1500, gross_qty = 1500 where id = $1`, [made.id]);
  await raw(`update wo_parts set qty = 1000 where parent_wo_id = $1`, [made.id]);
  await raw(`update work_orders set qty = 1000, gross_qty = 1000 where id in (select child_wo_id from wo_parts where parent_wo_id = $1)`, [made.id]);
  const row = must(await api.listRelease()).find((r) => r.id === made.id)!;
  assert.equal(row.qty, 3000, "the release screen opens on the corrected count");
  assert.deepEqual(((await raw(`select qty from wo_parts where parent_wo_id = $1`, [made.id])) as any[]).map((x) => Number(x.qty)), [2000, 2000, 2000]);
  assert.deepEqual(((await raw(`select qty from work_orders where id in (select child_wo_id from wo_parts where parent_wo_id = $1)`, [made.id])) as any[]).map((x) => Number(x.qty)), [2000, 2000, 2000]);
  const fixes = (await raw(`select summary, actor_id from movements where work_order_id = $1 and kind = 'fix'`, [made.id])) as any[];
  assert.equal(fixes.length, 1);
  assert.match(fixes[0].summary, /1,500 → 3,000 גיליונות · 6,000 יח׳ ÷ 2/);
  assert.equal(fixes[0].actor_id, "system");
  must(await api.listRelease());
  assert.equal(((await raw(`select count(*)::int as n from movements where work_order_id = $1 and kind = 'fix'`, [made.id]))[0] as any).n, 1, "once");
});

// COMB/0084 (CTO + the owner 29.11, PAC27001-C8, 5,000 + 2,500 + 2,500): "יח.בגיליון 1.5", 3,334 sheets. the owner: units per sheet = knife × cut = 3 × 2 = 6 → 1,667
test("units per sheet are always whole: places that don't divide by the cut become knife × cut; places that divide stay; the planned quantities are the one-item base", () => {
  assert.equal(placesForCut(3, 2), 6, "3 places saved with a cut of 2 = a knife of 3 × 2");
  assert.equal(placesForCut(3, 2, 1), 6, "cut 1 → 2 on 3 places: the knife stays 3");
  assert.equal(placesForCut(40, 2, 1), 40, "40 places, cut 2 = 20 in the knife, as before");
  assert.equal(placesForCut(6, 4, 2), 12, "cut 2 → 4 on a knife of 3: 3 × 4");
  assert.equal(placesForCut(6, 3, 2), 6);
  assert.deepEqual([...plannedUnits(JSON.stringify({ sameItem: true, dates: [{ woNo: "1003388", qty: 5000 }] }))], [["1003388", 5000]]);
  assert.equal(plannedUnits("not json").size, 0);
  assert.equal(plannedUnits(JSON.stringify({ layout: [] })).size, 0);
  // the base is the planned quantity, never the part's saved quantity with the rounding surplus in it
  const part = (ordered: number, qty = 0) => ({ label: "x", ordered, qty, ups: 0, item: "PAC27001-C8" });
  const r = comboForUnits([part(5000), part(2500), part(2500)], 6);
  assert.ok(r.ok && r.sheets === 1667 && r.produced.reduce((a, b) => a + b, 0) === 10002);
});

test("COMB/0084: three PAC27001-C8 jobs (5,000 + 2,500 + 2,500) on a knife of 3 with a cut of 2 = 6 per sheet → 1,667 sheets; a fractional knife is refused; the production state is corrected on open without the 798 surplus", async () => {
  await newPlant();
  const dates = ["2027-03-10", "2027-03-15", "2027-03-17"];
  const jobs: { id: string; jobNo: string }[] = [];
  for (const [i, due] of dates.entries()) {
    const units = [5000, 2500, 2500][i]!;
    const o = await newOrder({ qty: units, gross: units, itemCode: "PAC27001-C8", dueDate: due });
    const { id } = must(await api.advanceOrder({ orderId: o.orderId, qty: units, gross: units }));
    must(await api.saveRoute({ woId: id, centers: ["print", "cut", "die", "glue"] }));
    jobs.push({ id, jobNo: o.jobNo });
  }
  const made = must(await api.combineSheet({ name: "", plan: startPlan(3, jobs.map((j) => ({ id: j.id, label: j.jobNo, qty: 1 }))) }));
  assert.equal(((await raw(`select qty from work_orders where id = $1`, [made.id]))[0] as any).qty, 3334, "3 places, no cut: 10,000 / 3");
  // 3 places with a cut of 2 = 1.5 in the knife: refused, with the whole alternative
  fails(await api.saveReleaseLine({ woId: made.id, qty: 3334, perSheet: 3, cut: 2 }), /1\.5 במבלט.*6 מקומות \(3 במבלט × 2\)/);
  // a knife of 3 × cut 2 = 6 per sheet
  must(await api.saveReleaseLine({ woId: made.id, qty: 1, perSheet: 6, cut: 2 }));
  const sheet = async () => (await raw(`select qty, sheet_ups, sheet_cut from work_orders where id = $1`, [made.id]))[0] as any;
  const partQtys = async () => ((await raw(`select p.qty from wo_parts p join orders o on o.id = p.order_id where p.parent_wo_id = $1 order by o.due_date`, [made.id])) as any[]).map((x) => Number(x.qty));
  assert.deepEqual([(await sheet()).qty, (await sheet()).sheet_ups, (await sheet()).sheet_cut], [1667, 6, 2]);
  assert.deepEqual(await partQtys(), [5000, 2500, 2502], "the 2 of rounding on the latest date");
  const row = must(await api.listRelease()).find((r) => r.id === made.id)!;
  assert.deepEqual([row.qty, row.perSheet, row.cut], [1667, 6, 2], "the screen shows 6 / 2 = 3 in the knife, never 1.5");
  assert.equal(releaseUnits(row, String(row.perSheet), String(row.qty)), 10002);
  // a later save that sent more sheets put 798 on one part; the next save at 1,667 does not keep it (#242 counted it again)
  must(await api.saveReleaseLine({ woId: made.id, qty: 1800, perSheet: 6, cut: 2 }));
  assert.equal((await partQtys()).reduce((a, b) => a + b, 0), 10800);
  must(await api.saveReleaseLine({ woId: made.id, qty: 1667, perSheet: 6, cut: 2 }));
  assert.deepEqual([(await sheet()).qty, await partQtys()], [1667, [5000, 2500, 2502]]);
  // the production state (screenshot): 3 places, cut 2, 3,334 sheets — opening /release corrects it, once, with a fix line
  await raw(`update work_orders set qty = 3334, gross_qty = 3334, sheet_ups = 3, sheet_cut = 2 where id = $1`, [made.id]);
  const fixedRow = must(await api.listRelease()).find((r) => r.id === made.id)!;
  assert.deepEqual([fixedRow.qty, fixedRow.perSheet], [1667, 6]);
  const fix = (await raw(`select summary from movements where work_order_id = $1 and kind = 'fix' order by created_at desc limit 1`, [made.id]))[0] as any;
  assert.match(fix.summary, /3,334 → 1,667 גיליונות · 10,002 יח׳ ÷ 6 בגיליון \(3 במבלט × חיתוך 2; היה 3\)/);
  must(await api.listRelease());
  assert.equal(((await raw(`select count(*)::int as n from movements where work_order_id = $1 and kind = 'fix'`, [made.id]))[0] as any).n, 1, "once");
});

// ───────────────────────── דו צדדי

test("double-sided: side B on the floor is not reset when the parent route is saved again", async () => {
  const p = await newPlant();
  const job = await newJob(["print", "mount", "pack"], { jobType: "דו צדדי" });
  const side = await woOf(p.plantId, `${job.jobNo}D`);
  assert.ok(side, "side B created");
  assert.equal(side.status, "released");
  assert.deepEqual((await steps(side.id)).map((s) => s.center_id), ["print", "mount"]);
  must(await startSetup({ woId: side.id, machineId: p.m("kba") }));
  const stepIds = await raw(`select id from route_steps where work_order_id = $1 order by seq`, [side.id]);
  must(await api.saveRoute({ woId: job.woId, centers: ["print", "mount", "glue"] }));
  const now = await raw(`select id from route_steps where work_order_id = $1 order by seq`, [side.id]);
  assert.deepEqual(now, stepIds);
});

// ───────────────────────── שונות

test("release line keeps the waste ratio", async () => {
  const p = await newPlant();
  const o = await newOrder({ qty: 1000, gross: 1100 });
  const { id } = must(await api.advanceOrder({ orderId: o.orderId, qty: 1000, gross: 1100 }));
  must(await api.saveReleaseLine({ woId: id, qty: 2000, perSheet: 2 }));
  assert.equal((await woOf(p.plantId, o.jobNo)).gross_qty, 2200);
});

test("deleteOpenOrders is all-or-nothing", async () => {
  const p = await newPlant();
  const a = await newOrder();
  const floor = (await raw(`select id from orders where plant_id = $1 and job_no = '241101'`, [p.plantId]))[0] as any;
  fails(await api.deleteOpenOrders([a.orderId, floor.id]), /ברצפה/);
  assert.equal((await raw(`select id from orders where id = $1`, [a.orderId])).length, 1);
  must(await api.deleteOpenOrders([a.orderId]));
});

test("purchase order intake rolls back on a mid-way failure and can be retried", async () => {
  await newPlant();
  const body = (desc: string) => ({
    customer: "לקוח רכש", orderNo: "PO-ROLL", dueDate: "2026-12-01",
    lines: [{ itemCode: "A1", description: "שורה 1", qty: 100 }, { itemCode: "A2", description: desc, qty: 100 }],
  });
  await raw(`create or replace function _fail_ord() returns trigger language plpgsql as $$ begin if new.description = 'FAIL' then raise exception 'injected'; end if; return new; end $$`);
  await raw(`create trigger _fail_o before insert on orders for each row execute function _fail_ord()`);
  try {
    fails(await api.createPurchaseOrder(body("FAIL")));
  } finally {
    await raw(`drop trigger _fail_o on orders`);
  }
  assert.equal((await raw(`select id from orders where order_no = 'PO-ROLL'`)).length, 0);
  const ok = must(await api.createPurchaseOrder(body("FAIL")));
  assert.equal(ok.jobNos.length, 2);
});

test("operator creation cleans up after a failure", async () => {
  await newPlant();
  await raw(`create or replace function _fail_mem() returns trigger language plpgsql as $$ begin if new.display_name = 'FAIL' then raise exception 'injected'; end if; return new; end $$`);
  await raw(`create trigger _fail_m before insert on members for each row execute function _fail_mem()`);
  try {
    fails(await api.createOperator({ name: "FAIL", email: "op1@t.test", password: "12345678" }));
  } finally {
    await raw(`drop trigger _fail_m on members`);
  }
  assert.equal((await raw(`select id from "user" where email = 'op1@t.test'`)).length, 0);
  must(await api.createOperator({ name: "FAIL", email: "op1@t.test", password: "12345678" }));
});

test("printers: cleared station default stays cleared; retire and restore", async () => {
  await newPlant();
  let setup = must(await printer.listPrinterSetup());
  assert.ok(setup.defaults.some((d) => d.centerId === "pack"));
  must(await printer.setStationPrinter({ centerId: "pack", printerId: "" }));
  setup = must(await printer.listPrinterSetup());
  assert.ok(!setup.defaults.some((d) => d.centerId === "pack" && d.kind === "sign"), "cleared default came back");
  assert.ok(setup.defaults.some((d) => d.centerId === "pack" && d.kind === "label"), "the label printer is a separate default — clearing signs leaves it");
  const floor = setup.printers.find((x) => x.queueName === "10.20.30.92")!;
  must(await printer.retirePrinter(floor.id));
  assert.ok(!must(await printer.listFloorPrinters()).some((x) => x.id === floor.id));
  must(await printer.restorePrinter(floor.id));
  assert.ok(must(await printer.listFloorPrinters()).some((x) => x.id === floor.id));
});

test("the delivery-note printer (owner 1.11: \"בהפקת תעודה צריכה לצאת הדפסה אוטומטית - למשרד\"): set for 'ממתין למשלוח' only, an A4 printer only; the note screen gets it as the plant's office printer", async () => {
  const p = await newPlant();
  assert.equal(must(await printer.officePrinter()), null, "none until chosen");
  const setup = must(await printer.listPrinterSetup());
  const a4 = setup.printers.find((x) => x.paper === "a4" && x.active)!;
  const label = setup.printers.find((x) => x.paper === "label" && x.active)!;
  fails(await printer.setStationPrinter({ centerId: "print", printerId: a4.id, kind: "note" }), /ממתין למשלוח/);
  fails(await printer.setStationPrinter({ centerId: "ship", printerId: label.id, kind: "note" }), /A4/);
  must(await printer.setStationPrinter({ centerId: "ship", printerId: a4.id, kind: "note" }));
  assert.equal(must(await printer.officePrinter())?.id, a4.id);
  assert.ok(must(await printer.listPrinterSetup()).defaults.some((d) => d.centerId === "ship" && d.kind === "note" && d.printerId === a4.id));
  void p;
});

// ───────────────────────── מנהלים ושלבים

test("people: a manager adds a manager, roles change safely, password reset", async () => {
  const p = await newPlant();
  const email = `mgr-${crypto.randomUUID().slice(0, 6)}@t.test`;
  must(await api.createOperator({ name: "מנהלת שנייה", email, password: "12345678", role: "manager", roles: ["owner"], machineIds: [p.m("kba")] }));
  let people = must(await api.listPeople()).people;
  const second = people.find((x) => x.email === email)!;
  assert.equal(second.role, "manager");
  assert.deepEqual(second.machineIds, [], "managers get no machine grants");

  fails(await api.setMemberRole({ userId: p.userId, role: "operator" }), /את עצמו/);
  must(await api.resetPassword({ userId: second.userId, password: "abcdefgh" }));
  fails(await api.resetPassword({ userId: p.userId, password: "abcdefgh" }), /דרך החשבון/);
  must(await api.renameMember({ userId: second.userId, name: "דנה" }));

  // המנהלת השנייה מורידה את הראשון; עכשיו היא המנהלת היחידה ולא יכולה להוריד את עצמה
  asUser(second.userId);
  must(await api.setMemberRole({ userId: p.userId, role: "operator" }));
  fails(await api.setMemberRole({ userId: second.userId, role: "operator" }), /את עצמו/);
  people = must(await api.listPeople()).people;
  assert.equal(people.find((x) => x.userId === p.userId)!.role, "operator");
  assert.equal(people.find((x) => x.userId === second.userId)!.displayName, "דנה");

  // עובד לא יכול ליצור מנהל
  asUser(p.userId);
  fails(await api.createOperator({ name: "x", email: `x-${email}`, password: "12345678", role: "manager", roles: ["owner"] }), /למנהל/);
  asUser(second.userId);
  must(await api.setMemberRole({ userId: p.userId, role: "manager", roles: ["owner"] }));
  asUser(p.userId);
});

test("stages: add, rename, order, box labels, remove with exact reasons, delete only unused", async () => {
  const p = await newPlant();
  const added = must(await api.createStage({ name: "צביעה", column: 2, boxLabels: false }));
  fails(await api.createStage({ name: "צביעה", column: 0 }), /כבר יש שלב/);
  let profile = must(await api.bootstrap({ plantName: "" }));
  assert.ok(profile.stages.some((st) => st.id === added.id && st.name === "צביעה" && st.column === 2));

  must(await api.updateStage({ id: added.id, name: "צביעה ידנית", boxLabels: true }));
  const setup = must(await api.listStageSetup());
  const col2 = setup.stages.filter((st) => st.column === 2 && st.active).map((st) => st.id);
  // ראשון בעמודה
  must(await api.reorderStages({ order: setup.stages.filter((st) => st.active).map((st) => ({ id: st.id, column: st.column })).sort((a, b) => (a.id === added.id ? -1 : b.id === added.id ? 1 : 0)) }));
  const again = must(await api.listStageSetup()).stages.filter((st) => st.column === 2 && st.active);
  assert.equal(again[0]!.id, added.id);
  assert.equal(again.length, col2.length);
  assert.equal(again[0]!.boxLabels, true);

  // מכונה בשלב חוסמת הסרה, עם שם המכונה
  const machine = must(await api.createMachine({ name: "תא ריסוס", centerId: added.id }));
  fails(await api.setStageActive({ id: added.id, active: false }), /תא ריסוס/);
  must(await api.updateMachine({ id: machine.id, name: "", centerId: "", active: false }));
  must(await api.setStageActive({ id: added.id, active: false }));
  profile = must(await api.bootstrap({ plantName: "" }));
  assert.ok(!profile.stages.some((st) => st.id === added.id), "removed stage leaves the active list");
  assert.ok(profile.stageNames.some((st) => st.id === added.id), "but keeps its name for history");
  fails(await api.createMachine({ name: "עוד", centerId: added.id }), /הוסר/);
  fails(await api.deleteStage(added.id), /מכונות/);
  must(await api.setStageActive({ id: added.id, active: true }));

  // שלב חובה, שלב מובנה, שלב עם פקעות פתוחות
  fails(await api.setStageActive({ id: "ship", active: false }), /שלב חובה/);
  fails(await api.deleteStage("print"), /מובנה/);
  fails(await api.setStageActive({ id: "print", active: false }), /פקעות פתוחות/);

  const spare = must(await api.createStage({ name: "בדיקת איכות", column: 1 }));
  must(await api.deleteStage(spare.id));
  assert.ok(!must(await api.listStageSetup()).stages.some((st) => st.id === spare.id));

  // ברירת מחדל מדפסת לשלב חדש
  must(await printer.setStationPrinter({ centerId: added.id, printerId: `${p.plantId}-pr-hp-tamir` }));
  assert.equal(must(await api.listStageSetup()).stages.find((st) => st.id === added.id)!.printerId, `${p.plantId}-pr-hp-tamir`);
});

test("a new stage without machines can be given to a worker (owner 1.11: \"נוסף שלב דו״צ אך לא נראה באפשרות הוספה לעובד\"): choosing the stage creates one machine with its name — once — and grants it; a stage that is not active is refused", async () => {
  const p = await newPlant();
  const stage = must(await api.createStage({ name: "דבק דו צדדי", column: 1 }));
  const machinesOf = async () => (await raw(`select id, name from machines where plant_id = $1 and center_id = $2`, [p.plantId, stage.id])) as { id: string; name: string }[];
  assert.deepEqual(await machinesOf(), [], "a new stage starts without machines — it can still be deleted while unused");
  const email = `glue2-${crypto.randomUUID().slice(0, 6)}@t.test`;
  must(await api.createOperator({ name: "עובד דבק", email, password: "12345678", machineIds: [`stage:${stage.id}`, p.m("kba")] }));
  const made = await machinesOf();
  assert.deepEqual(made.map((m) => m.name), ["דבק דו צדדי"], "a machine with the stage's name");
  const worker = must(await api.listPeople()).people.find((x) => x.email === email)!;
  assert.deepEqual([...worker.machineIds].sort(), [made[0]!.id, p.m("kba")].sort());
  // שוב דרך השלב — אותה מכונה, לא עוד אחת
  must(await api.setGrants({ userId: worker.userId, machineIds: [`stage:${stage.id}`] }));
  assert.equal((await machinesOf()).length, 1);
  assert.deepEqual(must(await api.listPeople()).people.find((x) => x.userId === worker.userId)!.machineIds, [made[0]!.id]);
  fails(await api.setGrants({ userId: worker.userId, machineIds: ["stage:no-such-stage"] }), /השלב לא פעיל/);
});

test("a worker granted a machine that was later deactivated: the list shows only active machines, and saving the worker's machines works (owner 1.11, דני: \"מכונה לא שייכת למפעל? לא ניתן לשמור\")", async () => {
  const p = await newPlant();
  const email = `dani-${crypto.randomUUID().slice(0, 6)}@t.test`;
  must(await api.createOperator({ name: "דני", email, password: "12345678", machineIds: [p.m("kba")] }));
  const old = must(await api.createMachine({ name: "מכונה ישנה", centerId: "die" }));
  const worker = must(await api.listPeople()).people.find((x) => x.email === email)!;
  await raw(`insert into machine_grants (user_id, machine_id) values ($1, $2)`, [worker.userId, old.id]);
  must(await api.updateMachine({ id: old.id, name: "", centerId: "", active: false }));
  const listed = must(await api.listPeople()).people.find((x) => x.userId === worker.userId)!;
  assert.deepEqual(listed.machineIds, [p.m("kba")], "the deactivated machine is not in the worker's list");
  // מה שהמסך שולח: מה שסומן + מכונה חדשה
  must(await api.setGrants({ userId: worker.userId, machineIds: [...listed.machineIds, p.m("foil")] }));
  assert.deepEqual([...must(await api.listPeople()).people.find((x) => x.userId === worker.userId)!.machineIds].sort(), [p.m("foil"), p.m("kba")].sort());
});

test("a worker who is also a sales agent (owner 1.11, עובד א: \"צריך להוסיף במסך העובדים סימון שהוא סוכן\" · \"הוא סוכן גם בחשבשבת\"): marked, he is in the agent lists and can be a customer's agent; his Hashavshevet number gives him its customers that have no agent, and the Hashavshevet import picks him by number though the names differ", async () => {
  const p = await newPlant();
  const email = `ibrahim-${crypto.randomUUID().slice(0, 6)}@t.test`;
  must(await api.createOperator({ name: "עובד א", email, password: "12345678", machineIds: [p.m("glue")] }));
  const ibrahim = must(await api.listPeople()).people.find((x) => x.email === email)!;
  const agentApi = await import("@/lib/mes/api/agent");
  assert.ok(!must(await api.listAgents()).some((a) => a.userId === ibrahim.userId), "a worker is not an agent until marked");
  // שני כרטיסים של הסוכן 11 בחשבשבת, אחד כבר עם סוכן ב־GOLD FLOW
  const free = crypto.randomUUID();
  const taken = crypto.randomUUID();
  await raw(`insert into customers (id, plant_id, name, hash_agent_no, hash_agent_name) values ($1, $3, 'לקוח של אבראהים', 11, 'מחאמיד אבראהים'), ($2, $3, 'לקוח עם סוכן', 11, 'מחאמיד אבראהים')`, [free, taken, p.plantId]);
  await raw(`update customers set agent_user_id = $1 where id = $2`, [p.userId, taken]);

  assert.deepEqual(must(await api.setMemberAgent({ userId: ibrahim.userId, salesAgent: true, hashAgentNo: 11 })), { customers: 1 });
  const listed = must(await api.listPeople());
  const card = listed.people.find((x) => x.userId === ibrahim.userId)!;
  assert.deepEqual([card.salesAgent, card.hashAgentNo], [true, 11]);
  assert.deepEqual(listed.hashAgents.find((a) => a.no === 11), { no: 11, name: "מחאמיד אבראהים", customers: 2 });
  assert.ok(must(await api.listAgents()).some((a) => a.userId === ibrahim.userId), "in the agents list");
  assert.ok(must(await agentApi.listAgentStaff()).some((a) => a.userId === ibrahim.userId), "in the agent links list");
  const agentOf = async (id: string) => ((await raw(`select agent_user_id from customers where id = $1`, [id]))[0] as { agent_user_id: string | null }).agent_user_id;
  assert.equal(await agentOf(free), ibrahim.userId, "a card of agent 11 without an agent is his");
  assert.equal(await agentOf(taken), p.userId, "an agent already on the card stays");
  must(await api.setCustomerAgent({ customerId: taken, agentUserId: ibrahim.userId }));

  // the Hashavshevet import: agent 11 "מחאמיד אבראהים" → עובד א by the number
  const { agentForHash, salesAgents } = await import("@/lib/mes/api/sales-agents");
  const { getSql } = await import("@/lib/db");
  assert.equal(agentForHash(await salesAgents(await getSql(), p.plantId), 11, "מחאמיד אבראהים"), ibrahim.userId);

  // unmarked — out of the lists again
  must(await api.setMemberAgent({ userId: ibrahim.userId, salesAgent: false, hashAgentNo: 11 }));
  assert.ok(!must(await api.listAgents()).some((a) => a.userId === ibrahim.userId));
});

test("AI item codes: look-alike characters fixed only against a single known code", () => {
  const known = ["ZA-100", "BOX-440", "Z1", "21"];
  const r = fixCodes(
    [{ itemCode: "2A-100" }, { itemCode: "BOX-44O" }, { itemCode: "2l" }, { itemCode: "NEW-9" }, { itemCode: "Z1" }],
    known,
  );
  assert.deepEqual(r.lines.map((l) => l.itemCode), ["ZA-100", "BOX-440", "2l", "NEW-9", "Z1"]);
  assert.deepEqual(r.fixes, [{ from: "2A-100", to: "ZA-100" }, { from: "BOX-44O", to: "BOX-440" }]);
});

test("label printer: network address and Brother QL raster job", () => {
  assert.deepEqual(printer.networkTarget("10.20.30.252"), { host: "10.20.30.252", port: 9100 });
  assert.deepEqual(printer.networkTarget("10.20.30.252:9101"), { host: "10.20.30.252", port: 9101 });
  assert.deepEqual(printer.networkTarget("tcp://ql820.local"), { host: "ql820.local", port: 9100 });
  assert.equal(printer.networkTarget("ZEBRA-PACK"), null);
  const page = new Uint8Array(90 * 3);
  page[0] = 0x80;
  const job = printer.brotherRaster([page, page]);
  const hex = Buffer.from(job).toString("hex");
  assert.ok(hex.startsWith("00".repeat(200) + "1b40"), "init");
  assert.equal((hex.match(/1b696101/g) ?? []).length, 2, "raster mode per page");
  assert.ok(hex.includes("1b697a860a3e0003000000" + "00"), "media: continuous 62mm, 3 lines, first page");
  assert.ok(hex.includes("1b697a860a3e0003000000" + "01"), "media: second page");
  assert.equal(job[job.length - 1], 0x1a, "last page prints with 0x1A");
  assert.ok(hex.includes("0c1b696101"), "pages separated by 0x0C");
  assert.equal((hex.match(/67005a/g) ?? []).length, 6, "every line is g 00 5A + 90 bytes");
});

test("alerts and daily brief load", async () => {
  await newPlant();
  const snap = must(await brief.alertSnapshot());
  assert.ok(snap.late + snap.risk + snap.watch >= 0);
  const d = must(await brief.dailyBrief());
  assert.ok(d.openCount >= 3);
});

test("shared process applies the same route to several drafts", async () => {
  await newPlant();
  const ids: string[] = [];
  for (let i = 0; i < 2; i++) {
    const o = await newOrder();
    ids.push(must(await api.advanceOrder({ orderId: o.orderId, qty: 100 })).id);
  }
  assert.equal(must(await api.applySharedProcess({ woIds: ids, mode: "new", centers: ["print", "glue"] })).count, 2);
  for (const id of ids) assert.deepEqual((await steps(id)).map((s) => s.center_id), ["print", "glue", "ship"]);
});

test("station queue row: step X of Y, the next station, DOT, and who is running it now", async () => {
  const p = await newPlant();
  // DOT רק לפקע עם שטאנץ בניתוב (בעלים 17.11, 1003445)
  const job = await newJob(["print", "foil", "die"]);
  await raw(`update orders set center_traits = $2 where job_no = $1`, [job.jobNo, JSON.stringify({ die: { dot: "Dot777" } })]);
  let row = must(await api.listQueue("print")).find((r) => r.id === job.woId)!;
  assert.deepEqual([row.stepNo, row.steps, row.nextCenter, row.dot, row.phase, row.sheetUps], [1, 3, "foil", "Dot777", "", 0]);
  must(await api.startSetup({ woId: job.woId, machineId: p.m("kba") }));
  row = must(await api.listQueue("print")).find((r) => r.id === job.woId)!;
  assert.equal(row.phase, "setup");
  assert.ok(row.machine, "machine name shown");
  must(await api.startRun(job.woId));
  must(await api.finishStep({ woId: job.woId }));
  const glue = await newJob(["glue"]);
  const last = must(await api.listQueue("glue")).find((r) => r.id === glue.woId)!;
  assert.deepEqual([last.stepNo, last.steps, last.nextCenter], [1, 1, "ship"], "after the last production step: waiting for shipping");
});

test("waiting to ship: 'remaining' is ordered minus what already left on notes, and the pallets that reached the warehouse are counted", async () => {
  const p = await newPlant();
  const job = await newJob(["pack"], { qty: 1000, gross: 1000 });
  must(await api.startSetup({ woId: job.woId, machineId: p.m("pack") }));
  must(await api.startRun(job.woId));
  must(await pallet.createPallet({ woId: job.woId, qty: 400 }));
  must(await pallet.createPallet({ woId: job.woId, qty: 300 }));
  const row = must(await api.listShipCandidates()).find((r) => r.jobNo === job.jobNo)!;
  assert.deepEqual([row.qty, row.remaining, row.pallets, row.palletQty], [700, 1000, 2, 700]);
});

test("station printers: two defaults per station — labels and signs; glue prints labels to its label printer and signs to its sign printer with no manual choice; no default stops; 'since when' is a SETUP at that time, not in prepress", async () => {
  const p = await newPlant();
  const { asksSinceWhen } = await import("@/lib/mes/rules/station-print");
  // הדבקה: מדבקות למדפסת המדבקות, שילוט למדפסת ההדבקה
  must(await printer.setStationPrinter({ centerId: "glue", printerId: `${p.plantId}-pr-brother-levana`, kind: "label" }));
  must(await printer.setStationPrinter({ centerId: "glue", printerId: `${p.plantId}-pr-hp-glue`, kind: "sign" }));
  const setup = must(await printer.listPrinterSetup());
  assert.deepEqual(
    setup.defaults.filter((d) => d.centerId === "glue").map((d) => `${d.kind}:${d.printerId.replace(`${p.plantId}-pr-`, "")}`).sort(),
    ["label:brother-levana", "sign:hp-glue"],
  );
  // קדם־דפוס: אין מדבקות לבחור
  fails(await printer.setStationPrinter({ centerId: "prepress", printerId: `${p.plantId}-pr-brother-office`, kind: "label" }), /אין מדבקות/);

  const job = await newJob(["glue", "pack"], { qty: 1000, gross: 1000 });
  let view = must(await api.getStation(job.woId));
  assert.deepEqual([view.labelPrinter?.name, view.printer?.name], ["מדפסת מדבקות לבנה", "מדפסת הדבקה"]);
  // "ממתי בעבודה": בלי SETUP — נשאלים בהדבקה, לא בקדם־דפוס
  assert.equal(asksSinceWhen("glue", false), true);
  assert.equal(asksSinceWhen("glue", true), false);
  assert.equal(asksSinceWhen("prepress", false), false);
  // התשובה = SETUP בשעה הזו. מנהל בוחר מי עבד: "ללא"
  const since = new Date(Date.now() - 40 * 60_000).toISOString();
  must(await api.startSetup({ woId: job.woId, machineId: p.m("glue"), since, operatorId: "none" }));
  const run = (await raw(`select started_at, phase from runs where work_order_id = $1`, [job.woId]))[0] as any;
  assert.equal(run.phase, "setup");
  assert.ok(Math.abs(new Date(run.started_at).getTime() - new Date(since).getTime()) < 2000, "started at 'since when'");
  const mv = (await moves(job.woId)).find((m) => m.kind === "setup")!;
  assert.match(mv.summary, /דווח בהדפסה: בעבודה מ־/);
  assert.match(mv.summary, /ללא עובד/);
  // הדפסה בלי לבחור: מדבקות → מדפסת המדבקות; שלט משטח → מדפסת השילוט
  must(await box.createBoxLabels({ woId: job.woId, totalQty: 200, unitsPerBox: 100 }));
  must(await pallet.createPallet({ woId: job.woId, qty: 300 }));
  const jobs = (await raw(`select p.name from print_jobs j join printers p on p.id = j.printer_id where j.plant_id = $1 order by j.created_at`, [p.plantId])) as any[];
  assert.deepEqual(jobs.map((j) => j.name), ["מדפסת מדבקות לבנה", "מדפסת הדבקה"]);
  // בלי ברירת מחדל — נעצר, עם הפניה לניהול
  must(await printer.setStationPrinter({ centerId: "glue", printerId: "", kind: "sign" }));
  fails(await pallet.createPallet({ woId: job.woId, qty: 100 }), /אין מדפסת שילוט ברירת מחדל לתחנה/);
  view = must(await api.getStation(job.woId));
  assert.equal(view.printer, null);
  // "ממתי בעבודה" בקדם־דפוס — לא רלוונטי
  const pre = await newJob(["prepress", "print"], { qty: 100, gross: 100 });
  fails(await api.startSetup({ woId: pre.woId, machineId: p.m("prepress"), since }), /אין SETUP/);
});

test("job search finds an order still on the open screen (ממתינה לפתיחה); after moving to release — the job row only, no duplicate", async () => {
  const uid = `js-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל חיפוש פתיחה" }));
  const jobNo = String(245000 + Math.floor(Math.random() * 999));
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: "1855", customer: "לקוח י", itemCode: "PK-DLLGBOX", description: "קופסה", qty: 500, gross: 500, dueDate: "2026-12-01" }));
  const before = must(await api.searchJobs({ q: jobNo })).rows.filter((r) => r.woNo === jobNo);
  assert.equal(before.length, 1, "found while waiting to open");
  assert.equal(before[0]!.status, "open");
  assert.equal(before[0]!.qty, 500);
  assert.equal(must(await api.searchJobs({ q: "PK-DLLGBOX", status: ["open"] })).rows.some((r) => r.woNo === jobNo), true, "status filter");
  assert.equal(must(await api.searchJobs({ q: jobNo, status: ["released"] })).rows.length, 0);
  must(await api.advanceOrder({ orderId, qty: 500, gross: 500 }));
  const after = must(await api.searchJobs({ q: jobNo })).rows.filter((r) => r.woNo === jobNo);
  assert.deepEqual(after.map((r) => r.status), ["draft"], "one row, the job");
});

// ───────────────────────── ביטול מהקצה (שרשרת אחורה)

/** התנועה הפתוחה האחרונה מסוג מסוים */
const lastOf = async (woId: string, kind: string) => (await moves(woId)).find((m) => m.kind === kind && !m.undone)!;

test("undo from the end: after one undo the movement before it can be undone too — back to the release screen, then delete returns the order to the open screen", async () => {
  const p = await newPlant();
  const job = await newJob(["print", "die"], { qty: 500, gross: 500 });
  must(await startSetup({ woId: job.woId, machineId: p.m("kba") }));
  must(await api.startRun(job.woId));
  must(await api.reportScrap({ woId: job.woId, qty: 10, reason: "הדפסה" }));
  must(await pallet.createPallet({ woId: job.woId, qty: 20 }));
  for (const kind of ["pallet", "scrap", "release"]) {
    const m = await lastOf(job.woId, kind);
    assert.ok(m, `no open ${kind}`);
    assert.equal(m.canUndo, true, `${kind} can be undone (an undo record does not block)`);
    must(await api.undoMovement({ id: m.id, reason: "בדיקת QA" }));
  }
  const wo = await woOf(p.plantId, job.jobNo);
  assert.equal(wo.status, "draft");
  assert.equal(Number(wo.qty), 500, "quantity back, no scrap");
  assert.equal(await woOf(p.plantId, `${job.jobNo}/1`), undefined, "no pallet child");
  assert.equal(((await raw(`select count(*)::int as n from runs where work_order_id = $1`, [job.woId]))[0] as any).n, 0, "no run");
  must(await api.deleteWo(job.woId));
  assert.ok(must(await api.listOpenOrders()).some((r) => r.id === job.orderId), "back on the open screen");
});

test("undo in the middle of a chain is blocked: the pallet's child already moved — named, with its station and last movement; undoing the child first, then the pallet, returns the quantity", async () => {
  const p = await newPlant();
  const job = await newJob(["print", "die", "pack"], { qty: 500, gross: 500 });
  must(await startSetup({ woId: job.woId, machineId: p.m("kba") }));
  must(await api.startRun(job.woId));
  const out = must(await pallet.createPallet({ woId: job.woId, qty: 20 }));
  assert.equal(out.remain, 480);
  const child = await woOf(p.plantId, out.destWoNo);
  must(await startSetup({ woId: child.id, machineId: p.m("bobst") }));
  must(await api.startRun(child.id));
  must(await pallet.createPallet({ woId: child.id, qty: 20 }));
  const parentPallet = await lastOf(job.woId, "pallet");
  const blocked = must(await api.previewUndo(parentPallet.id)).block;
  assert.ok(blocked.includes(out.destWoNo), "names the child");
  assert.match(blocked, /שטאנץ/, "its station");
  assert.match(blocked, /משטח/, "its last movement");
  fails(await api.undoMovement({ id: parentPallet.id, reason: "בדיקה" }));
  // מהקצה: בבן — המשטח, הייצור, הסטאפ; ואז המשטח באב
  must(await api.undoMovement({ id: (await lastOf(child.id, "pallet")).id, reason: "בדיקה" }));
  const preview = must(await api.previewUndo(parentPallet.id));
  assert.equal(preview.block, "");
  assert.ok(preview.effects.some((e) => /יוצא: 20/.test(e)) && preview.effects.some((e) => /חוזר: 20/.test(e)), JSON.stringify(preview.effects));
  must(await api.undoMovement({ id: parentPallet.id, reason: "בדיקה" }));
  assert.equal(Number((await woOf(p.plantId, job.jobNo)).qty), 500, "no loss");
  assert.equal(await woOf(p.plantId, out.destWoNo), undefined);
});

test("a documentation movement (trait) after a scrap does not block undoing the scrap", async () => {
  const p = await newPlant();
  const job = await newJob(["print", "die"]);
  must(await startSetup({ woId: job.woId, machineId: p.m("kba") }));
  must(await api.startRun(job.woId));
  must(await api.reportScrap({ woId: job.woId, qty: 5, reason: "הדפסה" }));
  const scrap = await lastOf(job.woId, "scrap");
  await raw(`insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot) select $1, plant_id, work_order_id, 'trait', 'מאפיין: גלופה', actor_id, '{}' from movements where id = $2`, [crypto.randomUUID(), scrap.id]);
  assert.equal((await lastOf(job.woId, "scrap")).canUndo, true);
  must(await api.undoMovement({ id: scrap.id, reason: "בדיקה" }));
});

test("deleting a draft job returns the order to the open screen as it came in: ordered units, no per-sheet, no waste", async () => {
  await newPlant();
  const o = await newOrder({ qty: 500, gross: 500 });
  const { id: woId } = must(await api.advanceOrder({ orderId: o.orderId, qty: 500, gross: 500 }));
  must(await api.saveReleaseLine({ woId, qty: 125, perSheet: 4, cut: 2 }));
  must(await api.deleteWo(woId));
  const row = must(await api.listOpenOrders()).find((r) => r.id === o.orderId)!;
  assert.ok(row, "back on the open screen");
  assert.deepEqual([row.qtyForWo, row.perSheet, row.grossQty], [500, 1, 500]);
});

test("Hashavshevet IMOVEIN (user, 14.10): document type is 2 characters (not 3) and the fields after it move with it in PRM and DOC; אסמכתא 2 is each line's own customer order number (PO-12345 → 12345, none or text → 0); the customer order in full goes to 'הזמנת לקוח:' (owner 29.10: 'סוכנת ב מייל 6.10' arrived as 610); an issued note's file carries both", async () => {
  const { buildHashMove, hashOrderRef } = await import("@/lib/mes/hashavshevet");
  assert.equal(hashOrderRef("PO-12345"), 12345);
  assert.equal(hashOrderRef(""), 0);
  assert.equal(hashOrderRef(null), 0);
  // owner 29.10 (M00007, דין שיווק): "סוכנת ב מייל 6.10" arrived as אסמכתא 2 = 610 — text is not an order number
  assert.equal(hashOrderRef("סוכנת ב מייל 6.10"), 0);
  const { hashDieKey } = await import("@/lib/mes/hashavshevet");
  // owner 30.10 (item key "could be both"): the item code is the key, the die is the alternate key — written like the former IT person's keys
  assert.deepEqual(
    ["מארז 150/150/40 - Dot160789", "מבלט: PAC STAGE, V1210 - DGLW6583", "שקית בלי מבלט"].map(hashDieKey),
    ["Dot160789", "DGLW6583", ""],
  );
  const base = { customerKey: "C1", customerName: "לקוח", address: "", city: "", phone: "", email: "", contact: "", docNo: 7, date: "", details: "", itemName: "פריט", altKey: "Dot160789", qty: 10, price: 1, jobNo: "1" };
  const { doc, prm } = buildHashMove(
    [
      { ...base, orderRef: hashOrderRef("PO-12345"), customerOrder: "PO-12345", itemCode: "A", lineNo: 1 },
      { ...base, orderRef: hashOrderRef(""), customerOrder: "", itemCode: "B", lineNo: 2 },
      { ...base, orderRef: hashOrderRef("סוכנת ב מייל 6.10"), customerOrder: "סוכנת ב מייל 6.10", itemCode: "C", lineNo: 3 },
    ],
    "2026-10-14",
  );
  const field = (row: number) => prm.split("\r\n")[row - 1]!.split(" ").map(Number) as [number, number];
  // PRM: from–to positions (Hashavshevet, 29.10: "16 9" stopped the import as overlapping fields)
  assert.deepEqual(field(4), [25, 26], "document type: positions 25–26 (2 characters)");
  assert.deepEqual(field(5), [27, 76], "the next field starts right after it");
  const [refFrom, refTo] = field(8);
  const rows = doc.split("\r\n").filter(Boolean);
  const cut = (line: string, from: number, to: number) => line.slice(from - 1, to);
  // the interface's code table (H-ERP stockfromtext.pdf): 21 = תעודת משלוח סוכן, GOLD FLOW's number stays (owner 2.11); 4 is חשבונית ריכוז (29.10: 4 was a mistake, Hashavshevet refused it)
  assert.equal(cut(rows[0]!, 25, 26), "21");
  assert.equal(cut(rows[0]!, refFrom, refTo).trim(), "12345", "line 1 — its own order");
  assert.equal(cut(rows[1]!, refFrom, refTo).trim(), "0", "line 2 — no order number");
  assert.equal(cut(rows[2]!, refFrom, refTo).trim(), "0", "line 3 — a text reference is not a number");
  // the customer's order in full goes to "הערה נוספת 1 כותרת" (PRM line 45) = Stock.ExtraText1, captioned "הזמנת לקוח:" at the plant
  const [poFrom, poTo] = field(45);
  assert.equal(poTo - poFrom + 1, 50, "50 characters");
  assert.deepEqual(
    rows.map((r) => cut(r, poFrom, poTo).trim()),
    ["PO-12345", "", "סוכנת ב מייל 6.10"],
  );
  // מפתח חליפי (PRM line 31, 20 characters) = the die
  const [altFrom, altTo] = field(31);
  assert.deepEqual([altTo - altFrom + 1, cut(rows[0]!, altFrom, altTo).trim()], [20, "Dot160789"]);
  assert.equal(Number(prm.split("\r\n")[0]), rows[0]!.length, "the record length matches the fields");

  // תעודה שהונפקה: אסמכתא 2 מהזמנת הלקוח של השורה
  const p = await newPlant();
  const ord = (await raw(`select id, order_no from orders where plant_id = $1 and job_no = '241101'`, [p.plantId]))[0] as any;
  const d = must(await api.createDelivery({ lines: [{ orderId: ord.id, qty: 100 }] }));
  must(await api.issueDelivery(d.id));
  const saved = (await raw(`select hash_doc, hash_prm from deliveries where id = $1`, [d.id]))[0] as any;
  const [from, to] = (saved.hash_prm as string).split("\r\n")[7]!.split(" ").map(Number) as [number, number];
  assert.equal(cut((saved.hash_doc as string).split("\r\n")[0]!, from, to).trim(), String(hashOrderRef(ord.order_no)));
  const [po1, po2] = (saved.hash_prm as string).split("\r\n")[44]!.split(" ").map(Number) as [number, number];
  assert.equal(cut((saved.hash_doc as string).split("\r\n")[0]!, po1, po2).trim(), String(ord.order_no).slice(0, 50), "the issued note carries its customer order in full");
});

test("customer ship locations (user, 14.10): up to 9 places with contact, phone, receiving hours, coordination (hours before) and 'with the customer's document', plus a docs address; the delivery note takes the chosen place — address, contact, phone and the driver line — into the note and the Hashavshevet file", async () => {
  const p = await newPlant();
  const ord = (await raw(`select id, customer from orders where plant_id = $1 and job_no = '241101'`, [p.plantId]))[0] as any;
  let card = (await raw(`select id from customers where plant_id = $1 and name = $2`, [p.plantId, ord.customer]))[0] as any;
  if (!card) {
    await raw(`insert into customers (id, plant_id, name, address, city, contact, phone) values ($1, $2, $3, 'הרצל 1', 'נתניה', 'דנה', '09-1111111')`, [crypto.randomUUID(), p.plantId, ord.customer]);
    card = (await raw(`select id from customers where plant_id = $1 and name = $2`, [p.plantId, ord.customer]))[0] as any;
  }
  const place = (n: number) => ({ label: `מחסן ${n}`, address: `רחוב ${n}, אשדוד`, contactName: `איש ${n}`, contactPhone: `050-00000${n}`, hours: "7:00–14:00", needsCoord: false, coordHours: 0, customerDoc: false });
  fails(await api.saveCustomerSites({ customerId: card.id, docsAddress: "", locations: Array.from({ length: 10 }, (_, i) => place(i + 1)) }), /עד 9/);
  fails(await api.saveCustomerSites({ customerId: card.id, docsAddress: "", locations: [{ ...place(1), needsCoord: true, coordHours: 0 }] }), /כמה שעות לפני/);
  must(await api.saveCustomerSites({ customerId: card.id, docsAddress: "ת.ד. 55 נתניה", locations: [place(1), { ...place(2), needsCoord: true, coordHours: 24, customerDoc: true }, { ...place(3), address: "" }] }));
  const sites = must(await api.customerSites({ id: card.id, name: "" }))!;
  assert.equal(sites.docsAddress, "ת.ד. 55 נתניה");
  assert.deepEqual(sites.locations.map((l) => l.label), ["מחסן 1", "מחסן 2"], "an empty row is not kept");
  const info = api.shipInfoText(sites.locations[1]!);
  assert.equal(info, "שעות קבלה 7:00–14:00 · תיאום 24 שעות לפני · עם תעודה של הלקוח");
  must(await api.saveCustomerSites({ customerId: card.id, docsAddress: "", locations: Array.from({ length: 9 }, (_, i) => place(i + 1)) }));
  assert.equal(must(await api.customerSites({ id: card.id, name: "" }))!.locations.length, 9, "nine is the limit");
  // תעודה: המקום שנבחר נכנס לתעודה ולקובץ חשבשבת
  const d = must(await api.createDelivery({ lines: [{ orderId: ord.id, qty: 100 }], shipAddress: "רחוב 2, אשדוד", shipContact: "איש 2", shipPhone: "050-000002", shipInfo: info }));
  const doc = must(await api.getDelivery(d.id));
  assert.deepEqual([doc.shipAddress, doc.contact, doc.phone, doc.shipInfo], ["רחוב 2, אשדוד", "איש 2", "050-000002", info]);
  must(await api.issueDelivery(d.id));
  const hash = ((await raw(`select hash_doc from deliveries where id = $1`, [d.id]))[0] as any).hash_doc as string;
  assert.ok(hash.includes("רחוב 2, אשדוד") && hash.includes("איש 2") && hash.includes("050-000002"), "the Hashavshevet file takes the chosen place");
});

test("a refused release-line save changes nothing (QA F6): 3 places with a cut of 2 (1.5 in the knife) and quantity 0 are refused, and the saved cut stays as it was; a good save still writes the cut", async () => {
  await newPlant();
  const ord = await newOrder({ qty: 3000, gross: 3000 });
  const { id: woId } = must(await api.advanceOrder({ orderId: ord.orderId, qty: 3000, gross: 3000 }));
  must(await api.saveRoute({ woId, centers: ["print", "cut", "die", "glue"] }));
  const cut = async () => Number(((await raw(`select sheet_cut from work_orders where id = $1`, [woId]))[0] as any).sheet_cut) || 1;
  must(await api.saveReleaseLine({ woId, qty: 1000, perSheet: 3, cut: 1 }));
  assert.equal(await cut(), 1);
  fails(await api.saveReleaseLine({ woId, qty: 1000, perSheet: 3, cut: 2 }), /1\.5 במבלט/);
  assert.equal(await cut(), 1, "the refused cut was not stored");
  fails(await api.saveReleaseLine({ woId, qty: 0, perSheet: 3, cut: 3 }), /גדולה מאפס/);
  assert.equal(await cut(), 1, "quantity 0: nothing stored");
  must(await api.saveReleaseLine({ woId, qty: 500, perSheet: 6, cut: 2 }));
  assert.equal(await cut(), 2, "a good save writes the cut with the quantities");
  assert.equal(Number(((await raw(`select qty from work_orders where id = $1`, [woId]))[0] as any).qty), 500);
});
