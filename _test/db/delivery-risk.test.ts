// סיכון אספקה: הערכה מההיסטוריה (חציון תחנות לאותו מק״ט/משפחה × תיקון לקוח + עומס), "מעט היסטוריה" בלי מספר, ושמירת ההערכה היומית.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as risk from "@/lib/mes/risk-api";
import { accuracy, causeOf, customerFactor, estimateRemaining, familyOf, firstPerJob, leftAtCurrent, hiddenReason, lateText, mailRows, riskOf, similar, type DoneJob } from "@/lib/mes/rules/delivery-risk";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

/** תאריך ביחס להיום: הלוח מסתיר עבודות ישנות לפי "היום פחות 60 יום", אז תאריך קבוע בבדיקה פג עם הזמן */
const daysFromToday = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

const job = (i: number, over: Partial<DoneJob> = {}): DoneJob => ({
  woId: `h${i}`,
  itemCode: "A",
  family: "קופסה",
  customer: "אחר",
  doneDay: "2026-09-20",
  stations: [{ centerId: "print", days: 2 }, { centerId: "die", days: 3 }],
  ...over,
});

test("estimate: station medians of similar jobs, what is left at the current station, customer and load corrections", () => {
  const history = [1, 2, 3, 4, 5].map((i) => job(i));
  assert.equal(similar(history, "A", "קופסה").basis, "item");
  assert.equal(similar(history, "B", "קופסה").basis, "family", "no 5 of the same item: the family");
  assert.equal(similar(history, "B", "").basis, null);
  assert.equal(familyOf(' קופסה  "מכסה" '), "קופסה מכסה");

  const e = estimateRemaining({ itemCode: "A", family: "קופסה", customer: "לקוח", remaining: ["print", "die"], elapsedAtCurrent: 1, ahead: 2, handsOnHours: 4, history, customerSince: "2026-07-01" });
  assert.equal(e.basis, "item");
  assert.deepEqual(e.stations.map((s) => [s.centerId, s.days]), [["print", 1], ["die", 3]], "1 of 2 days left at printing");
  assert.equal(e.loadDays, 1, "2 ahead × 4 hours / 8");
  assert.equal(e.days, 5);
  assert.deepEqual(riskOf(3, e.days), { level: "risk", gap: 2 });
  assert.deepEqual(riskOf(6, e.days), { level: "ok", gap: -1 });

  // מעט היסטוריה: אין מספר ודאי; עבר הנדרש — באיחור בכל מקרה
  const thin = estimateRemaining({ itemCode: "Z", family: "", customer: "x", remaining: ["print"], elapsedAtCurrent: 0, ahead: 0, handsOnHours: 0, history, customerSince: "2026-07-01" });
  assert.equal(thin.days, null);
  assert.deepEqual(riskOf(4, thin.days), { level: "unknown", gap: null });
  assert.deepEqual(riskOf(-2, thin.days), { level: "late", gap: 2 });
  // תחנה בלי אף מדידה — נאמר מה חסר
  assert.deepEqual(estimateRemaining({ itemCode: "A", family: "קופסה", customer: "x", remaining: ["foil", "die"], elapsedAtCurrent: 0, ahead: 0, handsOnHours: 0, history, customerSince: "2026-07-01" }).missing, ["foil"]);

  // תיקון לקוח: שלוש עבודות שלו לקחו פי 1.5 מהמשפחה
  const slow = [...history, ...[6, 7, 8].map((i) => job(i, { customer: "איטי", stations: [{ centerId: "print", days: 3 }, { centerId: "die", days: 4.5 }] }))];
  assert.equal(customerFactor(slow, "איטי", "2026-07-01").factor, 1.5);
  assert.equal(customerFactor(slow, "איטי", "2026-10-01").factor, 1, "outside 90 days: no correction");

  assert.deepEqual(accuracy([1, -2]), { days: null, sample: 2 });
  assert.deepEqual(accuracy([1, -2, 0, 3, -1]), { days: 1, sample: 5 });
});

test("overrun at the current station is not 'finishes today'; accuracy counts one estimate per job (the owner 13.12: every estimate said 0 days)", () => {
  // in time: the median less what passed
  assert.equal(leftAtCurrent([1, 2, 3], 1), 1);
  // overrun: the median of the jobs that also took longer, less what passed — not 0
  assert.equal(leftAtCurrent([1, 2, 3, 8], 4), 4);
  // longer than any job before: one workday, never 0
  assert.equal(leftAtCurrent([0, 0, 1], 5), 1);
  const history = [1, 2, 3, 4, 5].map((i) => job(i, { stations: [{ centerId: "glue", days: i === 5 ? 6 : 1 }] }));
  const e = estimateRemaining({ itemCode: "A", family: "קופסה", customer: "x", remaining: ["glue"], elapsedAtCurrent: 3, ahead: 0, handsOnHours: 0, history, customerSince: "2026-07-01" });
  assert.equal(e.days, 3, "6-day job is the only one longer than 3: 3 left");
  assert.equal(e.stations[0]!.overrun, true);

  // the first estimate in the window per job, not every daily one
  const rows = [
    { woId: "a", estDay: "2026-11-20" }, { woId: "a", estDay: "2026-11-15" }, { woId: "a", estDay: "2026-11-30" },
    { woId: "b", estDay: "2026-11-22" },
  ];
  assert.deepEqual(firstPerJob(rows).map((r) => [r.woId, r.estDay]).sort(), [["a", "2026-11-15"], ["b", "2026-11-22"]]);
});

test("history: the first station counts from opening when there is no release movement; old-system jobs are not history", async () => {
  const uid = `drh-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל היסטוריה" }));
  const make = async (legacy: string) => {
    const jobNo = String(670000 + Math.floor(Math.random() * 99999));
    const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח", itemCode: "H-1", description: "מוצר", qty: 1000, gross: 1000, dueDate: daysFromToday(60) }));
    const { id } = must(await api.advanceOrder({ orderId, qty: 1000, gross: 1000 }));
    must(await api.saveRoute({ woId: id, centers: ["glue"] }));
    must(await api.releaseWork([id]));
    // no release movement (a split pallet, an imported job): opened 14 days ago, the worker pressed start and finish together 2 days ago
    await raw(`delete from movements where work_order_id = $1 and kind = 'release'`, [id]);
    await raw(`update work_orders set created_at = now() - interval '14 days', legacy_no = $2 where id = $1`, [id, legacy]);
    const steps = await raw(`select id, center_id from route_steps where work_order_id = $1 order by seq`, [id]);
    for (const s of steps as any[]) {
      if (s.center_id === "ship") continue;
      await raw(
        `insert into runs (id, plant_id, work_order_id, step_id, machine_id, operator_id, phase, good_qty, started_at, finished_at)
         values ($1, $2, $3, $4, $5, $6, 'done', 1000, now() - interval '2 days', now() - interval '2 days')`,
        [crypto.randomUUID(), p.plantId, id, s.id, `${p.plantId}-kba`, uid],
      );
    }
    await raw(`update route_steps set status = 'done' where work_order_id = $1`, [id]);
    await raw(`update work_orders set status = 'done' where id = $1`, [id]);
    return id;
  };
  const fresh = await make("");
  const old = await make("190999");
  const history = await risk.readHistory(p.plantId);
  const h = history.find((j) => j.woId === fresh);
  assert.ok(h, "a job of this system is history");
  assert.ok(h.stations[0]!.days >= 5, `measured from opening (14 days ago), not from its instant run: ${h.stations[0]!.days}`);
  assert.ok(!history.some((j) => j.woId === old), "an old-system job is not history");
});

test("risk board: every open job listed, thin history says what is missing, daily estimate saved once a day, 'אחר' shown with its note", async () => {
  const uid = `dr-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל סיכון אספקה" }));
  // תאריך קרוב מ־20 ימי עבודה עולה לתאריך המינימום (notBeforeDue): רחוק מספיק גם סביב חגים
  const dueLater = daysFromToday(60);
  const make = async (item: string, due = dueLater) => {
    const jobNo = String(660000 + Math.floor(Math.random() * 99999));
    const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח", itemCode: item, description: "מוצר", qty: 1000, gross: 1000, dueDate: due }));
    const { id } = must(await api.advanceOrder({ orderId, qty: 1000, gross: 1000 }));
    must(await api.saveRoute({ woId: id, centers: ["print", "die"] }));
    must(await api.releaseWork([id]));
    return { id, orderId, jobNo };
  };
  // היסטוריה: 5 עבודות של אותו מק״ט שהסתיימו
  for (let i = 0; i < 5; i++) {
    const h = await make("ITEM-R");
    await raw(`update movements set created_at = now() - interval '20 days' where work_order_id = $1 and kind = 'release'`, [h.id]);
    const steps = await raw(`select id, center_id from route_steps where work_order_id = $1 order by seq`, [h.id]);
    for (const s of steps as any[]) {
      if (s.center_id === "ship") continue;
      const ago = s.center_id === "print" ? 15 : 10;
      await raw(
        `insert into runs (id, plant_id, work_order_id, step_id, machine_id, operator_id, phase, good_qty, started_at, finished_at)
         values ($1, $2, $3, $4, $5, $6, 'done', 1000, now() - interval '${ago + 1} days', now() - interval '${ago} days')`,
        [crypto.randomUUID(), p.plantId, h.id, s.id, `${p.plantId}-kba`, uid],
      );
    }
    await raw(`update route_steps set status = 'done' where work_order_id = $1`, [h.id]);
    await raw(`update work_orders set status = 'done' where id = $1`, [h.id]);
  }
  const known = await make("ITEM-R");
  const thin = await make("ITEM-NEW");
  await raw(`insert into delivery_slips (id, plant_id, work_order_id, order_id, from_date, to_date, reason, note, changed_by_name) values ($1, $2, $3, $4, $5, $6, 'אחר', 'הלקוח ביקש לחכות לגרפיקה', 'מנהל')`, [crypto.randomUUID(), p.plantId, known.id, known.orderId, daysFromToday(10), dueLater]);

  // מה שנשמר בפתיחה: יום שנופל על שישי או שבת עובר ליום העבודה הבא
  const savedDue = ((await raw(`select due_date from orders where id = $1`, [known.orderId]))[0] as any).due_date;
  const board = must(await risk.loadRisk());
  const a = board.rows.find((r) => r.woId === known.id)!;
  assert.equal(a.estimate.basis, "item");
  assert.equal(a.estimate.sample, 5);
  assert.ok(a.estimate.days !== null && a.estimate.days > 0);
  assert.deepEqual(a.estimate.stations.map((s) => s.centerId), ["print", "die"]);
  assert.equal(a.lastReason, "אחר: הלקוח ביקש לחכות לגרפיקה");
  assert.equal(a.slips.length, 1);
  const b = board.rows.find((r) => r.woId === thin.id)!;
  assert.equal(b.estimate.days, null);
  assert.equal(b.level, "unknown");
  assert.ok(b.missing.some((m) => /מעט היסטוריה/.test(m)), "the row says what is missing");
  assert.ok(b.missing.some((m) => /סוג מוצר/.test(m)));
  assert.equal(board.accuracy.days, null, "no finished estimate yet");

  // ההערכה היומית נשמרת פעם אחת ליום (טעינה נוספת מעדכנת), ורק כשיש מספר
  must(await risk.loadRisk());
  const saved = await raw(`select work_order_id from delivery_estimates where plant_id = $1`, [p.plantId]);
  const ids = saved.map((s: any) => s.work_order_id);
  assert.equal(ids.filter((id: string) => id === known.id).length, 1, "one estimate per job per day");
  assert.ok(!ids.includes(thin.id), "no number, nothing saved");
  const counts = must(await risk.riskCounts());
  assert.equal(counts.late + counts.risk + counts.ok + counts.unknown, board.rows.length);
  // שום תאריך לא השתנה מהמסך
  const due = (await raw(`select due_date from orders where id = $1`, [known.orderId]))[0] as any;
  assert.equal(due.due_date, savedDue);
});

test("waiting for shipment: no station left, nothing to estimate — on time until the due passes", () => {
  const e = estimateRemaining({ itemCode: "NEW", family: "", customer: "x", remaining: [], elapsedAtCurrent: 0, ahead: 0, handsOnHours: 0, history: [], customerSince: "2026-07-01" });
  assert.equal(e.days, 0);
  assert.deepEqual(riskOf(3, e.days), { level: "ok", gap: -3 });
  assert.equal(riskOf(-1, e.days).level, "late");
});

test("risk page shows today's risk only: waiting for shipment and old imported jobs are counted apart, not mixed in", () => {
  const before = "2026-08-06"; // היום פחות 60 יום
  assert.equal(hiddenReason({ stationId: "ship", legacy: false, due: "2026-11-01" }, before), "ship", "production is done");
  assert.equal(hiddenReason({ stationId: "die", legacy: true, due: "2019-03-01" }, before), "stale", "an old-system job due years ago");
  assert.equal(hiddenReason({ stationId: "die", legacy: true, due: "2026-09-20" }, before), null, "an imported job late by weeks is a real risk");
  assert.equal(hiddenReason({ stationId: "die", legacy: false, due: "2019-03-01" }, before), null, "a job opened here is never hidden");
  assert.equal(hiddenReason({ stationId: "", legacy: false, due: "" }, before), null, "a draft without a date stays visible");
});

test("rule of thumb: one cause per row in order; lateness text says 'after the due' without an estimate, never 'פער'", () => {
  const base = { status: "released", openedAfterDue: false, reported: true, stuckDays: 0, stuckLimit: 3, station: "שטאנץ", overrunAt: "", lastReason: "" };
  assert.equal(causeOf({ ...base, status: "draft" }).kind, "draft");
  assert.deepEqual(causeOf({ ...base, openedAfterDue: true, stuckDays: 9 }), { kind: "opened_late", text: "נפתחה אחרי תאריך האספקה" });
  assert.equal(causeOf({ ...base, reported: false }).text, "אין דיווח בתחנות · עכשיו בשטאנץ");
  assert.equal(causeOf({ ...base, stuckDays: 4 }).text, "תקועה 4 ימי עבודה בשטאנץ בלי תנועה");
  assert.equal(causeOf({ ...base, stuckDays: 1, overrunAt: "הדפסה" }).kind, "overrun");
  assert.equal(causeOf({ ...base, stuckDays: 1 }).kind, "moving");
  assert.equal(lateText({ daysLate: 6, gap: 6, hasEstimate: false }), "6 ימי עבודה אחרי האספקה");
  assert.equal(lateText({ daysLate: 6, gap: 2, hasEstimate: true }), "פער +2 ימי עבודה מול ההערכה");
  assert.equal(lateText({ daysLate: 0, gap: null, hasEstimate: false }), "");
  const rows = [
    { woId: "a", status: "released", stuckDays: 5 },
    { woId: "b", status: "released", stuckDays: 1 },
    { woId: "c", status: "draft", stuckDays: 0 },
  ];
  assert.deepEqual(mailRows(rows).map((r) => r.woId), ["a"], "the daily mail: stuck only");
  assert.deepEqual(mailRows(rows, ["b", "c"]).map((r) => r.woId), ["b", "c"], "or exactly what was chosen on the screen");
});

test("risk board separates late from stuck: opened after the due, no reports, stuck N workdays, moving, last station; product kind only suggested", async () => {
  const uid = `dr2-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל איחור ותקיעה" }));
  const make = async (item: string, due: string) => {
    const jobNo = String(670000 + Math.floor(Math.random() * 99999));
    const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח", itemCode: item, description: "מוצר", qty: 1000, gross: 1000, dueDate: due }));
    const { id } = must(await api.advanceOrder({ orderId, qty: 1000, gross: 1000 }));
    must(await api.saveRoute({ woId: id, centers: ["print", "die"] }));
    must(await api.releaseWork([id]));
    // תאריך שכבר עבר (כמו בפקעות שנפתחות באיחור או שיובאו)
    await raw(`update orders set due_date = $1, original_due_date = $1 where id = $2`, [due, orderId]);
    await raw(`update work_orders set due_date = null where id = $1`, [id]);
    return { id, orderId, jobNo };
  };
  const step = async (woId: string, center: string) => ((await raw(`select id from route_steps where work_order_id = $1 and center_id = $2`, [woId, center]))[0] as any).id as string;
  /** ההדפסה הסתיימה לפני X ימים עם כמות, והפקע עברה לשטאנץ */
  const printedAgo = async (woId: string, ago: number) => {
    await raw(`update work_orders set created_at = now() - interval '60 days' where id = $1`, [woId]);
    await raw(`update movements set created_at = now() - interval '${ago + 5} days' where work_order_id = $1`, [woId]);
    await raw(
      `insert into runs (id, plant_id, work_order_id, step_id, machine_id, operator_id, phase, good_qty, started_at, finished_at)
       values ($1, $2, $3, $4, $5, $6, 'done', 1000, now() - interval '${ago + 1} days', now() - interval '${ago} days')`,
      [crypto.randomUUID(), p.plantId, woId, await step(woId, "print"), `${p.plantId}-kba`, uid],
    );
    await raw(`update route_steps set status = 'done' where work_order_id = $1 and center_id = 'print'`, [woId]);
    await raw(`update route_steps set status = 'active' where work_order_id = $1 and center_id = 'die'`, [woId]);
  };

  // עבר לפני 30 יום: מאוחר, אבל בתוך 60 הימים שהלוח מציג, ואחרי פתיחת הפקעות של printedAgo (לפני 60 יום)
  const pastDue = daysFromToday(-30);
  const openedLate = await make("ITEM-L", pastDue);
  const stuck = await make("ITEM-S", pastDue);
  await printedAgo(stuck.id, 14);
  const moving = await make("ITEM-M", pastDue);
  await printedAgo(moving.id, 14);
  // היום התחילה ריצה בשטאנץ
  await raw(
    `insert into runs (id, plant_id, work_order_id, step_id, machine_id, operator_id, phase, good_qty, started_at)
     values ($1, $2, $3, $4, $5, $6, 'run', 0, now())`,
    [crypto.randomUUID(), p.plantId, moving.id, await step(moving.id, "die"), `${p.plantId}-bobst`, uid],
  );
  const silent = await make("ITEM-Q", daysFromToday(30));
  await raw(`update work_orders set created_at = now() - interval '20 days' where id = $1`, [silent.id]);
  await raw(`update movements set created_at = now() - interval '15 days' where work_order_id = $1`, [silent.id]);
  // הזמנה קודמת של אותו מק״ט עם סוג מוצר
  const older = await make("ITEM-S", daysFromToday(-90));
  await raw(`update orders set spec = $1, created_at = now() - interval '200 days' where id = $2`, [JSON.stringify({ productKind: "קופסה" }), older.orderId]);
  await raw(`update work_orders set status = 'done' where id = $1`, [older.id]);

  const board = must(await risk.loadRisk());
  const row = (id: string) => board.rows.find((r) => r.woId === id)!;

  const l = row(openedLate.id);
  assert.equal(l.openedAfterDue, true, `opened after the due date (${l.opened} / ${l.due})`);
  assert.equal(l.cause.kind, "opened_late");
  assert.ok(l.daysLate > 0);
  assert.equal(l.estimate.days, null);
  assert.equal(l.lateText, `${l.daysLate} ימי עבודה אחרי האספקה`, "no estimate: no 'פער'");

  const s = row(stuck.id);
  assert.equal(s.openedAfterDue, false);
  assert.equal(s.reported, true);
  assert.equal(s.station, "שטאנץ");
  assert.ok(s.stuckDays >= 5, `stuck since printing ended 14 calendar days ago, holidays excluded (${s.stuckDays})`);
  assert.equal(s.cause.text, `תקועה ${s.stuckDays} ימי עבודה בשטאנץ בלי תנועה`);
  assert.equal(s.atLastStation, true, "die is the last production station");
  assert.ok(s.daysLate > 0 && s.daysLate !== s.stuckDays, "lateness and stuck are separate numbers");
  assert.deepEqual(s.suggestKind, { kind: "קופסה", fromWoNo: older.jobNo }, "suggested from the same item code");
  assert.equal(s.family, "", "not applied silently");

  const m = row(moving.id);
  assert.equal(m.stuckDays, 0, "a run started today");
  assert.equal(m.cause.kind, "moving");
  assert.ok(m.daysLate > 0, "still late, but moving");

  const q = row(silent.id);
  assert.equal(q.reported, false);
  assert.equal(q.cause.text, "אין דיווח בתחנות · עכשיו בהדפסה");
  assert.equal(q.daysLate, 0);
  assert.equal(q.lateText, "");

  // המייל: רק תקועות כברירת מחדל
  const daily = mailRows(board.rows).map((r) => r.woId);
  assert.ok(daily.includes(stuck.id) && daily.includes(silent.id));
  assert.ok(!daily.includes(moving.id) && !daily.includes(openedLate.id), "late but moving / opened late — not in the daily mail");
  assert.match(risk.updateLine(l), /ימי עבודה אחרי האספקה · נפתחה אחרי תאריך האספקה$/);
  assert.doesNotMatch(risk.updateLine(l), /פער/);

  // קביעת סוג המוצר — רק בלחיצה, ונרשמת בתנועות
  assert.equal(JSON.parse(((await raw(`select spec from orders where id = $1`, [stuck.orderId]))[0] as any).spec).productKind ?? "", "");
  must(await risk.setProductKind({ woId: stuck.id, kind: "קופסה" }));
  const after = must(await risk.loadRisk()).rows.find((r) => r.woId === stuck.id)!;
  assert.equal(after.family, "קופסה");
  assert.equal(after.suggestKind, null);
  const moves = await raw(`select summary from movements where work_order_id = $1 and kind = 'trait'`, [stuck.id]);
  assert.ok(moves.some((x: any) => x.summary.includes("סוג מוצר נקבע: קופסה")));
});
