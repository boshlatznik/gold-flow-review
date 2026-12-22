// גאנט הייצור: מצב הפס, מה נעול, מתי סיבה חובה, ושמירה עם רישום.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as gantt from "@/modules/gantt/api";
import { israelYmd } from "@/lib/mes/rules/dates";
import { isBusinessDay } from "@/lib/mes/rules/business-days";
import { calDays, planEditError, planNeedsReason, planState, pushedBy, shiftWorkdays, snapWorkday, windowDays, workdayGap } from "@/lib/mes/rules/gantt";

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

// א׳–ה׳ בלבד, כדי שהבדיקה לא תלויה בחגים
const sunThu = (d: Date) => d.getDay() !== 5 && d.getDay() !== 6;

test("gantt rules: axis folds weekends, state and gap in days, locks, reason only when due is broken or the move is over a day", () => {
  // ראשון 11.10.2026: שבוע אחורה ושבוע קדימה, בלי שישי ושבת
  const days = windowDays("2026-10-11", "week", sunThu);
  assert.equal(days[0], "2026-10-04");
  assert.equal(days.at(-1), "2026-10-18");
  assert.ok(!days.includes("2026-10-09") && !days.includes("2026-10-10"), "Friday and Saturday folded");
  assert.equal(windowDays("2026-10-11", "month", sunThu).at(-1), "2026-11-10");
  assert.equal(snapWorkday("2026-10-09", sunThu), "2026-10-11");
  assert.equal(shiftWorkdays("2026-10-08", 1, sunThu), "2026-10-11");
  assert.equal(workdayGap("2026-10-08", "2026-10-12", sunThu), 2);
  assert.equal(calDays("2026-10-08", "2026-10-12"), 4);

  const today = "2026-10-11";
  assert.deepEqual(planState({ status: "draft", due: "2026-10-01", planEnd: "", today }), { state: "pending", gap: 0 });
  assert.deepEqual(planState({ status: "released", due: "2026-10-20", planEnd: "2026-10-15", today }), { state: "ok", gap: 0 });
  assert.deepEqual(planState({ status: "released", due: "2026-10-13", planEnd: "2026-10-15", today }), { state: "risk", gap: 2 });
  assert.deepEqual(planState({ status: "released", due: "2026-10-08", planEnd: "2026-10-12", today }), { state: "late", gap: 4 });
  assert.deepEqual(planState({ status: "done", due: "2026-10-08", planEnd: "2026-10-07", actualEnd: "2026-10-08", today }), { state: "ok", gap: 0 });

  const base = { status: "released", startLocked: false, heldChild: false, oldStart: "2026-10-12", oldEnd: "2026-10-14", start: "2026-10-12", end: "2026-10-14", due: "2026-10-20", today };
  assert.match(planEditError({ ...base, start: "2026-10-13", startLocked: true }, sunThu), /נעולה/);
  assert.match(planEditError({ ...base, start: "2026-10-08" }, sunThu), /עבר/);
  assert.match(planEditError({ ...base, oldStart: "2026-10-05", start: "2026-10-12" }, sunThu), /עבר/);
  assert.match(planEditError({ ...base, end: "2026-10-08" }, sunThu), /לפני ההתחלה|עבר/);
  assert.match(planEditError({ ...base, end: "2026-10-16" }, sunThu), /ימי עבודה/, "Friday is not a shift");
  assert.match(planEditError({ ...base, heldChild: true, end: "2026-10-15" }, sunThu), /קומבינציה/);
  assert.match(planEditError({ ...base, status: "draft", end: "2026-10-15" }, sunThu), /שחרור/);
  assert.equal(planEditError({ ...base, end: "2026-10-15" }, sunThu), "");

  assert.equal(planNeedsReason({ ...base, end: "2026-10-15" }, sunThu), false, "one day, due kept");
  assert.equal(planNeedsReason({ ...base, end: "2026-10-18" }, sunThu), true, "more than a day");
  assert.equal(planNeedsReason({ ...base, end: "2026-10-21", due: "2026-10-20", oldEnd: "2026-10-20" }, sunThu), true, "due broken");

  const others = [{ woId: "a", planStart: "2026-10-13" }, { woId: "b", planStart: "2026-10-19" }, { woId: "me", planStart: "2026-10-12" }];
  assert.deepEqual(pushedBy(others, { woId: "me", start: "2026-10-12", end: "2026-10-15" }).map((o) => o.woId), ["a"]);
});

test("gantt board: released jobs by station, pending column, combination as one bar, save with reason and log, locked start", async () => {
  const uid = `gt-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהלת משמרת", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל גאנט" }));
  const today = israelYmd();
  const work = snapWorkday(today, isBusinessDay);
  let due = shiftWorkdays(work, 8, isBusinessDay);
  const order = async (qty: number) => {
    const jobNo = String(630000 + Math.floor(Math.random() * 99999));
    return { jobNo, id: must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח", itemCode: `IT-${jobNo}`, description: "מוצר", qty, gross: qty, dueDate: due })).id };
  };

  const a = await order(1000);
  const { id: woA } = must(await api.advanceOrder({ orderId: a.id, qty: 1000, gross: 1000 }));
  must(await api.saveRoute({ woId: woA, centers: ["print", "die"] }));
  must(await api.releaseWork([woA]));
  const pend = await order(500);
  must(await api.advanceOrder({ orderId: pend.id, qty: 500, gross: 500 }));

  let board = must(await gantt.loadGantt("week"));
  const barA = board.bars.find((b) => b.woNo === a.jobNo)!;
  assert.ok(barA, "released job on the board");
  assert.equal(barA.stationId, "print");
  const dueRow = (await raw(`select coalesce(w.due_date, o.due_date)::text as d from work_orders w join orders o on o.id = w.order_id where w.id = $1`, [woA]))[0] as any;
  assert.equal(barA.due, dueRow.d, "due = job date, else order date");
  due = barA.due;
  assert.ok(barA.startComputed && barA.endComputed, "no stored plan: computed");
  assert.equal(barA.startLocked, false);
  assert.ok(board.pending.some((b) => b.woNo === pend.jobNo), "draft in the pending column");
  assert.ok(!board.bars.some((b) => b.woNo === pend.jobNo), "draft not on the time axis");
  assert.ok(board.assumptions.some((x) => /חושב/.test(x)), "the assumption is stated");
  assert.ok(board.stations.some((s) => s.id === "print"));

  // סיום אחרי הנדרש: בלי סיבה — נחסם; עם סיבה — נשמר ונרשם
  const late = shiftWorkdays(due, 2, isBusinessDay);
  fails(await gantt.savePlan({ woId: woA, start: barA.planStart, end: late, reason: "", note: "" }), /סיבת דחייה/);
  const saved = must(await gantt.savePlan({ woId: woA, start: barA.planStart, end: late, reason: "תור עמוס בתחנה", note: "" }));
  assert.equal(saved.planEnd, late);
  assert.equal(saved.endComputed, false);
  assert.equal(saved.state, "risk");
  assert.equal(saved.gap, calDays(due, late));
  const log = (await raw(`select from_end, to_end, reason, changed_by, changed_by_name from plan_changes where work_order_id = $1`, [woA]))[0] as any;
  assert.equal(log.to_end, late);
  assert.equal(log.from_end, null, "the old end was computed, not stored");
  assert.equal(log.reason, "תור עמוס בתחנה");
  assert.equal(log.changed_by, uid);
  assert.ok(must(await api.getInquiry(woA)).movements.some((m) => m.kind === "plan" && /שינוי תכנון/.test(m.summary)));
  // חזרה לנדרש: ההזזה יותר מיום, אז עדיין צריך סיבה
  fails(await gantt.savePlan({ woId: woA, start: saved.planStart, end: due, reason: "", note: "" }), /יותר מיום/);
  must(await gantt.savePlan({ woId: woA, start: saved.planStart, end: due, reason: "תור עמוס בתחנה", note: "" }));

  // נכנסה לתחנה: ההתחלה נעולה, הסיום עוד זז
  must(await api.startSetup({ woId: woA, machineId: `${p.plantId}-kba` }));
  board = must(await gantt.loadGantt("week"));
  const locked = board.bars.find((b) => b.woId === woA)!;
  assert.equal(locked.startLocked, true);
  fails(await gantt.savePlan({ woId: woA, start: shiftWorkdays(locked.planStart, 1, isBusinessDay), end: locked.planEnd, reason: "תור עמוס בתחנה", note: "" }), /נעולה|עבר/);

  // קומבינציה: פס אחד, הבנים מתחתיה ולא כפסים מתחרים; בן שחולק גיליון לא זז לבד
  const c1 = await order(1000);
  const c2 = await order(500);
  const combo = must(await api.mergeOrders({ name: "קומבו", parts: [{ orderId: c1.id, qty: 1000, ups: 2 }, { orderId: c2.id, qty: 500, ups: 1 }] }));
  const parts = must(await api.getWo(combo.id)).parts.map((part) => ({ id: part.id, after: ["glue"] }));
  must(await api.saveRoute({ woId: combo.id, centers: ["print", "die"], parts }));
  must(await api.releaseWork([combo.id]));
  board = must(await gantt.loadGantt("14"));
  const comboBar = board.bars.find((b) => b.woId === combo.id)!;
  assert.ok(comboBar.sheetUps > 0);
  assert.equal(comboBar.children.length, 2);
  assert.ok(!board.bars.some((b) => b.woNo === c1.jobNo), "children are not competing bars");
  const child = comboBar.children[0]!;
  fails(await gantt.savePlan({ woId: child.woId, start: work, end: work, reason: "", note: "" }), /קומבינציה|לא נמצאה/);
  const after = shiftWorkdays(comboBar.planEnd, 1, isBusinessDay);
  must(await gantt.savePlan({ woId: combo.id, start: comboBar.planStart, end: after, reason: after > due ? "תור עמוס בתחנה" : "", note: "" }));
  // השחרור, המספור והמלאי לא נגעו: הקומבינציה עדיין משוחררת, הבנים ממתינים לפיצול
  const kids = await raw(`select w.status from wo_parts p join work_orders w on w.id = p.child_wo_id where p.parent_wo_id = $1`, [combo.id]);
  assert.deepEqual(kids.map((r: any) => r.status), ["held", "held"]);
});

test("stuck at a station: limit learned per station from gaps between pallets, over it the job is at risk", async () => {
  const { runGaps, percentile, stallLimit, MIN_SAMPLES } = await import("@/lib/mes/rules/stall");
  const t0 = Date.parse("2026-10-01T06:00:00Z");
  const min = (m: number) => t0 + m * 60_000;
  // מהתחלה עד משטח ראשון, בין משטחים, ומהאחרון עד הסיום; משטח לפני ההתחלה לא נספר
  assert.deepEqual(runGaps(t0, [min(40), min(10), min(-5)], min(70)), [10, 30, 30]);
  assert.deepEqual(runGaps(t0, [], min(45)), [45]);
  assert.equal(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), 9);
  const samples = new Map([["print", { hard: [100, 120], easy: Array.from({ length: MIN_SAMPLES }, (_, i) => 20 + i) }]]);
  assert.deepEqual(stallLimit(samples, "print", false), { minutes: 27, samples: MIN_SAMPLES, basis: "difficulty" });
  assert.equal(stallLimit(samples, "print", true)?.basis, "station", "too few hard samples: the whole station");
  assert.equal(stallLimit(samples, "die", false), null, "no data: no limit, nothing invented");

  const uid = `st-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל תקועה" }));
  const open = async (centers: string[]) => {
    const jobNo = String(650000 + Math.floor(Math.random() * 99999));
    const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח", itemCode: `IT-${jobNo}`, description: "מוצר", qty: 1000, gross: 1000, dueDate: "2026-12-30" }));
    const { id } = must(await api.advanceOrder({ orderId, qty: 1000, gross: 1000 }));
    must(await api.saveRoute({ woId: id, centers }));
    must(await api.releaseWork([id]));
    return id;
  };
  // היסטוריה: 10 ריצות בהדפסה, משטח כל חצי שעה
  const past = await open(["print", "die"]);
  const step = ((await raw(`select id from route_steps where work_order_id = $1 and center_id = 'print'`, [past]))[0] as any).id;
  for (let i = 0; i < 10; i++) {
    const start = `now() - interval '${30 + i} days'`;
    await raw(
      `insert into runs (id, plant_id, work_order_id, step_id, machine_id, operator_id, phase, good_qty, started_at, finished_at)
       values ($1, $2, $3, $4, $5, $6, 'done', 100, ${start}, ${start} + interval '60 minutes')`,
      [crypto.randomUUID(), p.plantId, past, step, `${p.plantId}-kba`, uid],
    );
    await raw(
      `insert into pallets (id, plant_id, source_wo_id, pallet_no, qty, from_center, to_center, created_at)
       values ($1, $2, $3, $4, 100, 'print', 'die', ${start} + interval '30 minutes')`,
      [crypto.randomUUID(), p.plantId, past, String(i + 1)],
    );
  }
  // עכשיו: פקע אחרת בהדפסה כבר שעתיים בלי משטח
  const now = await open(["print"]);
  must(await api.startSetup({ woId: now, machineId: `${p.plantId}-kba` }));
  await raw(`update runs set started_at = now() - interval '2 hours' where work_order_id = $1`, [now]);
  const board = must(await gantt.loadGantt("week"));
  const row = board.stallTable.find((r) => r.centerId === "print")!;
  assert.deepEqual(row.easy, { minutes: 30, samples: 20, basis: "difficulty" });
  const bar = board.bars.find((b) => b.woId === now)!;
  assert.ok(bar.stall && bar.stall.minutes >= 119 && bar.stall.limit.minutes === 30);
  assert.equal(bar.state, "risk");
  // משטח יצא עכשיו: כבר לא תקועה
  await raw(`insert into pallets (id, plant_id, source_wo_id, pallet_no, qty, from_center, to_center) values ($1, $2, $3, '1', 100, 'print', 'ship')`, [crypto.randomUUID(), p.plantId, now]);
  const after = must(await gantt.loadGantt("week")).bars.find((b) => b.woId === now)!;
  assert.equal(after.stall, null);
});

test("time text: the stall rule takes minutes (minutesText), the control board takes hours (hoursText) — one name per unit", async () => {
  const stall: Record<string, unknown> = await import("@/lib/mes/rules/stall");
  const control: Record<string, unknown> = await import("@/lib/mes/rules/control");
  // ייבוא הפוך לא קיים: מי שמייבא hoursText מ־stall (או minutesText מ־control) נופל בבנייה
  assert.equal("hoursText" in stall, false, "stall has no hoursText");
  assert.equal("minutesText" in control, false, "control has no minutesText");
  const minutesText = stall.minutesText as (m: number) => string;
  const hoursText = control.hoursText as (h: number) => string;
  // גאנט (דקות): 90 דק׳ = 1.5 שעות; לוח בקרה (שעות): 1.5 = 1.5 ש׳ — אותו זמן, לא פי 60
  assert.equal(minutesText(90), "1.5 שעות");
  assert.equal(minutesText(45), "45 דק׳");
  assert.equal(hoursText(1.5), "1.5 ש׳");
  assert.equal(hoursText(0.75), "45 דק׳");
});
