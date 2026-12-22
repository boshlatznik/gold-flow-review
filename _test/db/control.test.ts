// לוח הבקרה: רק מאירועים שנרשמו — "אין רישום" ולא אפס, יעד זמני מול ידני, התראה אחת ביום, וצילום לילי.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as control from "@/lib/mes/control-api";
import { groupKey, readiness, timeline, type StepIn } from "@/lib/mes/rules/control";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
function fails<T>(r: R<T>, re?: RegExp) {
  assert.equal(r.ok, false);
  if (re) assert.match((r as { error: string }).error, re);
}

const H = 3_600_000;
const step = (seq: number, over: Partial<StepIn>): StepIn => ({
  stepId: `s${seq}`, woId: "w", seq, centerId: "print", status: "done", rework: false, relAt: 0, firstStart: null, lastFinish: null, runH: 0, setupH: 0, scrap: 0, good: 0, ...over,
});

test("control rules: entry is the previous exit (first = release), wait before the first run, readiness only from existing fields", () => {
  const t = timeline([
    step(2, { centerId: "die", firstStart: 7 * H, lastFinish: 9 * H }),
    step(1, { centerId: "print", firstStart: 2 * H, lastFinish: 5 * H }),
    step(3, { centerId: "glue", status: "active", firstStart: null }),
  ]);
  const by = Object.fromEntries(t.map((s) => [s.centerId, s]));
  assert.equal(by.print!.entry, 0);
  assert.equal(by.print!.waitH, 2);
  assert.equal(by.print!.dwellH, 5);
  assert.equal(by.die!.entry, 5 * H);
  assert.equal(by.die!.waitH, 2);
  assert.equal(by.die!.dwellH, 4);
  assert.equal(by.glue!.entry, 9 * H);
  assert.equal(by.glue!.exit, null);

  const missing = readiness("draft", {}, ["print", "die"]);
  assert.deepEqual(missing.map((c) => [c.key, c.ok]), [["released", false], ["material", false], ["die", false]]);
  assert.ok(!missing.some((c) => /אישור/.test(c.label)), "no customer-approval field, so no such check");
  const ok = readiness("released", { material: "כרומו", gsm: "300", dieTool: "158148" }, ["print", "die"]);
  assert.ok(ok.every((c) => c.ok));
  assert.equal(readiness("released", { material: "כרומו" }, ["print"]).length, 2, "no die in the route: no die check");
  assert.equal(groupKey("print", { material: "כרומו", gsm: "300", sheetW: "70", sheetL: "100" }), "כרומו · 300 גר׳ · 70×100");
  assert.equal(groupKey("die", { dieTool: "158148" }), "158148");
});

test("control board: 'no record' instead of zero, scrap and going back, manual target, one alert per job a day, nightly snapshot", async () => {
  const uid = `cb-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהלת", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל לוח בקרה" }));
  const make = async () => {
    const jobNo = String(670000 + Math.floor(Math.random() * 99999));
    const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח", itemCode: `IT-${jobNo}`, description: "מוצר", qty: 1000, gross: 1000, dueDate: "2026-12-01" }));
    const { id } = must(await api.advanceOrder({ orderId, qty: 1000, gross: 1000 }));
    must(await api.saveRoute({ woId: id, centers: ["print", "die"] }));
    must(await api.releaseWork([id]));
    return { id, jobNo };
  };

  // לפני כל דיווח: אין פחת רשום — "אין רישום" (null), לא אפס
  let board = must(await control.loadControl("today"));
  assert.equal(board.scrap, null);
  assert.equal(board.scrapSplit.print, null);
  assert.ok(board.flow.some((f) => f.centerId === "print"));

  // עבודה שעברה הדפסה עם פחת, ודיווח שבוטל (חזרה אחורה)
  const a = await make();
  must(await api.startSetup({ woId: a.id, machineId: `${p.plantId}-kba` }));
  must(await api.startRun(a.id));
  must(await api.finishStep({ woId: a.id, good: 950, scrap: 50 }));
  const mv = must(await api.getInquiry(a.id)).movements.find((m) => m.kind === "finish")!;
  must(await api.undoMovement({ id: mv.id, reason: "בדיקה" }));
  // הביטול מחזיר לתחנה, לא למכונה
  must(await api.startSetup({ woId: a.id, machineId: `${p.plantId}-kba` }));
  must(await api.startRun(a.id));
  must(await api.finishStep({ woId: a.id, good: 950, scrap: 50 }));
  board = must(await control.loadControl("today"));
  assert.equal(board.scrap?.[0]?.woNo, a.jobNo);
  assert.equal(board.scrap?.[0]?.value, 50);
  assert.equal(board.scrapSplit.print, 50);
  assert.equal(board.scrapSplit.finishing, null, "no scrap recorded at finishing stations");
  const printLoss = board.loss.find((l) => l.centerId === "print")!;
  assert.ok(printLoss.backCount >= 1, "the undone finish is going back, shown separately");
  const die = board.flow.find((f) => f.centerId === "die")!;
  assert.ok(die.now >= 1);
  assert.ok(die.entered >= 1, "entered the die-cut today");

  // יעד ידני: חריגה מתריעה פעם אחת לפקע ביום
  fails(await control.setStationTarget({ centerId: "die", hours: -1 }), /חיובי/);
  must(await control.setStationTarget({ centerId: "die", hours: 0.0001 }));
  await raw(`update runs set finished_at = finished_at - interval '3 hours' where work_order_id = $1`, [a.id]);
  board = must(await control.loadControl("today"));
  const dieRow = board.flow.find((f) => f.centerId === "die")!;
  assert.equal(dieRow.temporary, false);
  assert.ok(dieRow.over.some((o) => o.woId === a.id));
  must(await control.loadControl("7"));
  const alerts = await raw(`select count(*)::int as n from control_alerts where work_order_id = $1`, [a.id]);
  assert.equal((alerts[0] as any).n, 1, "no duplicate alert for the same job the same day");
  assert.ok(board.alerts.some((x) => x.woId === a.id && x.centerId === "die"));
  // ביטול היעד — חוזר ליעד זמני (חציון 90 יום, ואם אין — אין רישום)
  must(await control.setStationTarget({ centerId: "die", hours: null }));
  assert.equal(must(await control.loadControl("today")).flow.find((f) => f.centerId === "die")!.temporary, true);

  // מוכנות: פקע שממתינה להדפסה, בלי חומר במפרט — צהוב, לא נעלמת
  const b = await make();
  board = must(await control.loadControl("today"));
  const row = board.ready.find((r) => r.centerId === "print")!.rows.find((r) => r.woId === b.id)!;
  assert.equal(row.checks.find((c) => c.key === "released")!.ok, true);
  assert.equal(row.checks.find((c) => c.key === "material")!.ok, false);

  // צילום לילי: שהייה בכל תחנה ומספרי הפס העליון
  await control.nightlySnapshot();
  const daily = await raw(`select center_id from station_daily where plant_id = $1`, [p.plantId]);
  assert.ok(daily.some((d: any) => d.center_id === "print"));
  const floor = await raw(`select waiting from floor_daily where plant_id = $1`, [p.plantId]);
  assert.equal(floor.length, 1);
});
