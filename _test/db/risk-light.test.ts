// הנקודה על «היום» וטעינת דף בלי לקרוא את כל ההיסטוריה וכל ההזמנות (בעלים 4.11, "בצע הכל חוץ מ 4"): אותם מספרים, פחות קריאות מהמסד.
import assert from "node:assert/strict";
import { test } from "node:test";
import { asUser, control, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { demoSpec, parseSpec } from "@/lib/mes/catalog";
import { plantDay } from "@/lib/mes/brief-api";
import * as risk from "@/lib/mes/risk-api";
import { isBusinessDay, isoDate } from "@/lib/mes/rules/business-days";
import { customerFactor, estimateRemaining, familyOf, type DoneJob } from "@/lib/mes/rules/delivery-risk";
import { workdayGap } from "@/lib/mes/rules/gantt";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

type Plant = { uid: string; plantId: string };

async function newPlant(name: string): Promise<Plant> {
  const uid = `rl-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: name }));
  return { uid, plantId: p.plantId };
}

/** יום ביחס ליום של המפעל: הכללים תלויים בהיום, אז תאריך קבוע בבדיקה פג עם הזמן */
function day(n: number): string {
  const d = new Date(`${plantDay()}T12:00:00`);
  d.setDate(d.getDate() + n);
  return isoDate(d);
}

let nextNo = 700000;

/** פקע ישירות במסד: כך אפשר לתת לה כל מצב, גם כזה שאי אפשר להגיע אליו מהמסכים בקלות */
async function job(
  p: Plant,
  o: { due?: string; woDue?: string; waiting?: boolean; status?: string; legacy?: string; steps?: [string, string][]; sheetUps?: number; createdDaysAgo?: number; customer?: string; item?: string; spec?: string; no?: string } = {},
) {
  const no = o.no ?? String(nextNo++);
  const orderId = crypto.randomUUID();
  const woId = crypto.randomUUID();
  await raw(
    `insert into orders (id, plant_id, job_no, order_no, customer, item_code, description, qty_ordered, qty_for_wo, gross_qty, due_date, due_waiting, created_by, spec)
     values ($1, $2, $3, $4, $5, $6, 'מוצר', 100, 100, 100, $7, $8, $9, $10)`,
    [orderId, p.plantId, no, `PO-${no}`, o.customer ?? "לקוח", o.item ?? "ITEM", o.due ?? day(30), o.waiting ?? false, p.uid, o.spec ?? "{}"],
  );
  await raw(
    `insert into work_orders (id, plant_id, wo_no, order_id, qty, gross_qty, status, created_by, sheet_ups, legacy_no, due_date, created_at)
     values ($1, $2, $3, $4, 100, 100, $5, $6, $7, $8, $9, now() - ($10 || ' days')::interval)`,
    [woId, p.plantId, no, orderId, o.status ?? "released", p.uid, o.sheetUps ?? 0, o.legacy ?? "", o.woDue ?? null, String(o.createdDaysAgo ?? 1)],
  );
  const stepIds: string[] = [];
  const steps = o.steps ?? [["print", "active"], ["die", "pending"], ["ship", "pending"]];
  for (let i = 0; i < steps.length; i++) {
    const id = crypto.randomUUID();
    stepIds.push(id);
    await raw(`insert into route_steps (id, work_order_id, seq, center_id, status) values ($1, $2, $3, $4, $5)`, [id, woId, i + 1, steps[i]![0], steps[i]![1]]);
  }
  return { woId, orderId, no, stepIds };
}

/** דיווח שהסתיים: לפני X ימים (ברירת מחדל), או בזמן מדויק */
async function finished(p: Plant, woId: string, stepId: string, daysAgo = 10, at?: string) {
  await raw(
    `insert into runs (id, plant_id, work_order_id, step_id, machine_id, operator_id, phase, good_qty, started_at, finished_at)
     values ($1, $2, $3, $4, $5, $6, 'done', 100,
             coalesce($7::timestamptz, now() - ($8 || ' days')::interval) - interval '2 hours',
             coalesce($7::timestamptz, now() - ($8 || ' days')::interval))`,
    [crypto.randomUUID(), p.plantId, woId, stepId, `${p.plantId}-kba`, p.uid, at ?? null, String(daysAgo)],
  );
}

/** מונים של המסד, אותם מונים שנמדדו באתר: כמה פעמים טבלה נסרקה או נבדקה באינדקס */
async function scans(): Promise<Map<string, number>> {
  await raw(`select pg_stat_force_next_flush()`);
  const rows = await raw(`select relname, (coalesce(seq_scan, 0) + coalesce(idx_scan, 0))::float8 as n from pg_stat_user_tables`);
  return new Map((rows as { relname: string; n: number }[]).map((r) => [r.relname, Number(r.n)]));
}
const grew = (a: Map<string, number>, b: Map<string, number>, table: string) => (b.get(table) ?? 0) - (a.get(table) ?? 0);

/** מה שהמסד באמת החזיר בזמן הפעולה */
async function seeing<T>(fn: () => Promise<T>) {
  const seen: { text: string; rows: Record<string, unknown>[] }[] = [];
  control.onRows = (text: string, rows: Record<string, unknown>[]) => seen.push({ text, rows });
  try {
    return { value: await fn(), seen };
  } finally {
    control.onRows = undefined;
  }
}
const historyReads = (seen: { text: string }[]) => seen.filter((q) => q.text.includes("first_start")).length;

test("the dot's late is the late of /brief, on the same jobs and every rule of the date: waiting, ship, old imported, draft, held", async () => {
  const p = await newPlant("מפעל נקודה");
  const late: Record<string, string> = {};
  const notLate: Record<string, string> = {};
  // נספרות באיחור
  late.plain = (await job(p, { due: day(-30) })).woId;
  late.draft = (await job(p, { due: day(-30), status: "draft", steps: [] })).woId;
  late.woDate = (await job(p, { due: day(30), woDue: day(-30) })).woId;
  late.waitingButJobHasDate = (await job(p, { due: day(30), woDue: day(-30), waiting: true })).woId;
  late.importedRecent = (await job(p, { due: day(-30), legacy: "L-1" })).woId;
  late.importedAtTheLine = (await job(p, { due: day(-60), legacy: "L-2" })).woId;
  late.blankLegacyIsNotImported = (await job(p, { due: day(-200), legacy: "   " })).woId;
  late.openedHereYearsAgo = (await job(p, { due: day(-400) })).woId;
  late.twoActiveFirstIsNotShip = (await job(p, { due: day(-30), steps: [["die", "active"], ["ship", "active"]] })).woId;
  late.noActiveStep = (await job(p, { due: day(-30), steps: [["print", "done"], ["die", "pending"]] })).woId;
  // לא נספרות
  notLate.future = (await job(p, { due: day(30) })).woId;
  notLate.today = (await job(p, { due: day(0) })).woId;
  notLate.jobDateLater = (await job(p, { due: day(-30), woDue: day(30) })).woId;
  notLate.waiting = (await job(p, { due: day(-30), waiting: true })).woId;
  notLate.atShip = (await job(p, { due: day(-30), steps: [["print", "done"], ["ship", "active"]] })).woId;
  notLate.twoActiveFirstIsShip = (await job(p, { due: day(-30), steps: [["ship", "active"], ["die", "active"]] })).woId;
  notLate.importedStale = (await job(p, { due: day(-61), legacy: "L-3" })).woId;
  notLate.held = (await job(p, { due: day(-30), status: "held" })).woId;
  notLate.done = (await job(p, { due: day(-30), status: "done" })).woId;
  notLate.cancelled = (await job(p, { due: day(-30), status: "cancelled" })).woId;
  // סביב סוף שבוע וחג: התשובה תלויה ביום שבו הבדיקה רצה, אבל שני החישובים חייבים להסכים
  for (let n = -1; n >= -9; n--) await job(p, { due: day(n) });

  const dot = must(await api.todayDot());
  const board = must(await risk.loadRisk());
  const lateIds = board.rows.filter((r) => r.level === "late").map((r) => r.woId);
  for (const [why, id] of Object.entries(late)) assert.ok(lateIds.includes(id), `late on /brief: ${why}`);
  for (const [why, id] of Object.entries(notLate)) assert.ok(!lateIds.includes(id), `not late on /brief: ${why}`);
  assert.ok(lateIds.length >= Object.keys(late).length);
  assert.equal(dot.late, board.counts.late, "the dot and /brief say the same number");
  assert.equal(dot.late, lateIds.length);
});

test("the dot is exact on every call: a job that became late counts at once, not three minutes later", async () => {
  const p = await newPlant("מפעל נקודה מדויקת");
  const start = must(await api.todayDot()).late;
  const j = await job(p, { due: day(-30) });
  assert.equal(must(await api.todayDot()).late, start + 1, "counted on the next call");
  await raw(`update work_orders set due_date = $1 where id = $2`, [day(30), j.woId]);
  assert.equal(must(await api.todayDot()).late, start, "a new date takes it off at once");
});

test("the dot reads no history: no runs, no movements, no date changes, however many jobs finished", async () => {
  const p = await newPlant("מפעל נקודה בלי היסטוריה");
  for (let i = 0; i < 5; i++) {
    const j = await job(p, { status: "done", steps: [["print", "done"], ["die", "done"]] });
    for (const s of j.stepIds) await finished(p, j.woId, s);
  }
  const before = await scans();
  must(await api.todayDot());
  const after = await scans();
  for (const table of ["runs", "movements", "delivery_slips", "delivery_estimates"]) assert.equal(grew(before, after, table), 0, `${table} not read`);
});

test("a page load reads no orders: an existing member gets the profile, and a job with a demo number keeps its own empty spec", async () => {
  const p = await newPlant("מפעל טעינה");
  // מספר של הזמנת הדגמה: פעם טעינת דף כתבה עליה את מפרט ההדגמה
  await raw(`update orders set spec = '{}' where plant_id = $1 and job_no = '241103'`, [p.plantId]);
  const before = await scans();
  const again = must(await api.bootstrap({ plantName: "לא משנה" }));
  const after = await scans();
  assert.equal(again.plantId, p.plantId);
  assert.equal(((await raw(`select spec from orders where plant_id = $1 and job_no = '241103'`, [p.plantId]))[0] as { spec: string }).spec, "{}", "nothing written over the spec");
  assert.equal(grew(before, after, "orders"), 0, "orders not read at all");
});

test("a new plant still gets its demo specs when it opens", async () => {
  const p = await newPlant("מפעל הדגמה");
  const rows = (await raw(`select job_no, spec from orders where plant_id = $1 order by job_no`, [p.plantId])) as { job_no: string; spec: string }[];
  assert.equal(rows.length, 8);
  for (const r of rows) {
    assert.ok(demoSpec(r.job_no), `${r.job_no} has a demo spec`);
    assert.deepEqual(parseSpec(r.spec), parseSpec(JSON.stringify(demoSpec(r.job_no))), `${r.job_no} opened with it`);
  }
});

/** היסטוריה שסופרת כמה פעמים עברו עליה מתחילתה (customerFactor עובר עליה בלולאה) */
function counted(jobs: DoneJob[]) {
  const list = [...jobs] as DoneJob[] & { walks: number };
  list.walks = 0;
  const walk = list[Symbol.iterator].bind(list);
  list[Symbol.iterator] = () => {
    list.walks += 1;
    return walk();
  };
  return list;
}

test("one customer factor per customer per run: the history is walked once for all of a customer's jobs, and the answers stay the same", () => {
  const done = (i: number, customer: string, days: number): DoneJob => ({ woId: `h${i}`, itemCode: "A", family: "קופסה", customer, doneDay: "2026-09-20", stations: [{ centerId: "print", days }, { centerId: "die", days }] });
  const jobs = [1, 2, 3, 4, 5].map((i) => done(i, "אחר", 2)).concat([6, 7, 8].map((i) => done(i, "איטי", 3)));
  const since = "2026-07-01";
  const input = (customer: string, itemCode: string, history: DoneJob[]) => ({ itemCode, family: "קופסה", customer, remaining: ["print", "die"], elapsedAtCurrent: 0, ahead: 0, handsOnHours: 0, history, customerSince: since });

  const run = counted(jobs);
  const first = estimateRemaining(input("איטי", "A", run));
  const second = estimateRemaining(input("איטי", "B", run));
  assert.equal(run.walks, 1, "two jobs of one customer: one walk");
  estimateRemaining(input("אחר", "A", run));
  assert.equal(run.walks, 2, "another customer: its own");

  const plain = customerFactor(jobs, "איטי", since);
  assert.ok(plain.factor > 1, "the fixture has a real correction");
  for (const e of [first, second]) {
    assert.equal(e.customerFactor, plain.factor);
    assert.equal(e.customerSample, plain.sample);
  }
  const other = estimateRemaining({ ...input("איטי", "A", run), customerSince: "2026-10-01" });
  assert.equal(other.customerFactor, 1, "another period in the same run is a different question");
  const nextRun = counted(jobs);
  estimateRemaining(input("איטי", "A", nextRun));
  assert.equal(nextRun.walks, 1, "the next run computes again");
});

test("concurrent misses of the /floor counts share one run; a failed or stuck run holds nobody, and a product kind set meanwhile isn't overwritten", async () => {
  const p = await newPlant("מפעל ריצה אחת");
  const both = await seeing(() => Promise.all([risk.riskCountsFor(p.plantId), risk.riskCountsFor(p.plantId)]));
  assert.equal(historyReads(both.seen), 1, "two callers, one read of the history");
  assert.deepEqual(both.value[0], both.value[1]);
  const cached = await seeing(() => risk.riskCountsFor(p.plantId));
  assert.equal(historyReads(cached.seen), 0, "the three minutes stay");
  assert.deepEqual(cached.value, both.value[0]);

  // ריצה שנכשלה לא נשמרת: הבאה רצה מחדש
  const q = await newPlant("מפעל ריצה שנכשלה");
  await raw(`alter table delivery_estimates rename to delivery_estimates_away`);
  try {
    const failed = await Promise.allSettled([risk.riskCountsFor(q.plantId), risk.riskCountsFor(q.plantId)]);
    assert.deepEqual(failed.map((x) => x.status), ["rejected", "rejected"]);
  } finally {
    await raw(`alter table delivery_estimates_away rename to delivery_estimates`);
  }
  const retry = await seeing(() => risk.riskCountsFor(q.plantId));
  assert.equal(historyReads(retry.seen), 1, "not stuck on the failure");

  // סוג מוצר שנקבע בזמן ריצה: התשובה שרצה לפניו לא נשמרת ולא מצטרפים אליה
  const s = await newPlant("מפעל סוג מוצר באמצע ריצה");
  const j = await job(s, { due: day(30) });
  const running = risk.riskCountsFor(s.plantId);
  must(await risk.setProductKind({ woId: j.woId, kind: "קופסה" }));
  await running;
  const fresh = await seeing(() => risk.riskCountsFor(s.plantId));
  assert.equal(historyReads(fresh.seen), 1, "a new run after the change");

  // ריצה תקועה לא מחזיקה את כולם: אחרי 3 דקות לא מצטרפים אליה יותר (לחיבור למסד באתר אין מגבלת זמן)
  const t = await newPlant("מפעל ריצה תקועה");
  const now = Date.now;
  const late = await seeing(async () => {
    const stuck = risk.riskCountsFor(t.plantId);
    Date.now = () => now() + 4 * 60_000;
    try {
      return await Promise.all([stuck, risk.riskCountsFor(t.plantId)]);
    } finally {
      Date.now = now;
    }
  });
  assert.equal(historyReads(late.seen), 2, "the later caller starts its own run");
});

test("the history read sends only jobs whose every step finished, with the product kind instead of the whole spec", async () => {
  const p = await newPlant("מפעל היסטוריה קלה");
  const kept = await job(p, { status: "done", spec: JSON.stringify({ productKind: "קופסה", internalNote: "א".repeat(500) }), steps: [["print", "done"], ["die", "done"], ["ship", "done"]] });
  for (const s of kept.stepIds.slice(0, 2)) await finished(p, kept.woId, s);
  // עבודות שנזרקות בלאו הכי: חסר סיום בתחנה, או שאין דיווח בכלל (רוב היבוא מהמערכת הישנה)
  for (let i = 0; i < 30; i++) {
    const j = await job(p, { status: "done", steps: [["print", "done"], ["die", "done"]] });
    if (i % 2) await finished(p, j.woId, j.stepIds[0]!);
  }
  const before = await scans();
  const { seen } = await seeing(() => risk.computeRisk(p.plantId, false));
  const after = await scans();
  const read = seen.filter((q) => q.text.includes("first_start"));
  assert.equal(read.length, 1);
  const rows = read[0]!.rows;
  assert.equal(rows.length, 2, "the two production steps of the one job that finished");
  for (const r of rows) {
    assert.equal(r.id, kept.woId);
    assert.ok(r.fin, "every row has its finish");
    assert.equal(r.spec, undefined, "the spec stays in the database");
  }
  assert.ok(grew(before, after, "movements") < 40, `movements looked up for what is kept, not for 60 steps thrown away (${grew(before, after, "movements")})`);
});

/** הקריאה הישנה כלשונה, עם הסינון שאחריה: הבסיס להשוואה */
const OLD_HISTORY = `
    select w.id, o.customer, o.item_code, o.spec, s.center_id, s.seq,
           (select (max(r.finished_at) at time zone 'Asia/Jerusalem')::date::text from runs r where r.step_id = s.id) as fin,
           (select (min(m.created_at) at time zone 'Asia/Jerusalem')::date::text from movements m
             where m.work_order_id = w.id and m.kind = 'release' and m.undone_at is null) as rel,
           (select (min(r.started_at) at time zone 'Asia/Jerusalem')::date::text from runs r where r.work_order_id = w.id) as first_start
    from work_orders w
    join orders o on o.id = w.order_id
    join route_steps s on s.work_order_id = w.id
    where w.plant_id = $1 and w.status = 'done' and w.sheet_ups = 0 and s.center_id <> 'ship'
      and w.created_at > now() - interval '400 days'
    order by w.id, s.seq
`;
async function oldHistory(plantId: string): Promise<DoneJob[]> {
  const rows = (await raw(OLD_HISTORY, [plantId])) as { id: string; customer: string; item_code: string; spec: string; center_id: string; seq: number; fin: string | null; rel: string | null; first_start: string | null }[];
  const byWo = new Map<string, typeof rows>();
  for (const r of rows) byWo.set(r.id, [...(byWo.get(r.id) ?? []), r]);
  const jobs: DoneJob[] = [];
  for (const [woId, steps] of byWo) {
    if (steps.some((s) => !s.fin)) continue;
    let from = steps[0]!.rel || steps[0]!.first_start || steps[0]!.fin!;
    const stations = steps.map((s) => {
      const days = Math.max(0, workdayGap(from, s.fin!, isBusinessDay));
      from = s.fin!;
      return { centerId: s.center_id, days };
    });
    jobs.push({ woId, itemCode: steps[0]!.item_code, family: familyOf(parseSpec(steps[0]!.spec).productKind), customer: steps[0]!.customer, doneDay: from, stations });
  }
  return jobs;
}

test("the history keeps the same jobs with the same numbers as the old read, on every kind of spec and every way to drop a job", async () => {
  const p = await newPlant("מפעל השוואת היסטוריה");
  const specs = [
    JSON.stringify({ productKind: "קופסה" }),
    JSON.stringify({ productKind: ' קופסה  "מכסה" ' }),
    JSON.stringify({ productKind: "שקית \\ נייר\nחום\t" }),
    JSON.stringify({ productKind: 'קופסה "א' }),
    JSON.stringify({ productKind: "a\u0000b" }),
    JSON.stringify({ productKind: 12 }),
    JSON.stringify({ productKind: 1.5e3 }),
    JSON.stringify({ productKind: -4 }),
    JSON.stringify({ productKind: "" }),
    JSON.stringify({ productKind: null }),
    JSON.stringify({ productKind: true }),
    JSON.stringify({ productKind: ["קופסה"] }),
    JSON.stringify({ productKind: { name: "קופסה" } }),
    JSON.stringify({ material: "נייר", gsm: "300" }),
    JSON.stringify({ internalNote: 'כתוב שם "productKind":"מלכודת"' }),
    JSON.stringify({ productKind: "תווית", internalNote: '"productKind":"מלכודת"' }),
    JSON.stringify({ internalNote: 'x"productKind":"מלכודת"', productKind: "מארז" }),
    JSON.stringify({ docTitle: "productKind", material: "x" }),
    `{ "productKind" : "מרווחים" , "x" : 1 }`,
    JSON.stringify({ productKind: "א".repeat(900) }),
    "",
    "   ",
    "{}",
    "לא JSON",
  ];
  let spread = 0;
  for (const spec of specs) {
    spread += 1;
    const j = await job(p, { status: "done", spec, customer: `לקוח ${spread % 3}`, item: `ITEM-${spread % 4}`, steps: [["print", "done"], ["die", "done"], ["ship", "done"]] });
    await finished(p, j.woId, j.stepIds[0]!, 12 + spread);
    await finished(p, j.woId, j.stepIds[1]!, 3 + spread);
    await raw(`insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot, created_at) values ($1, $2, $3, 'release', 'שחרור', $4, '{}', now() - interval '40 days')`, [crypto.randomUUID(), p.plantId, j.woId, p.uid]);
  }
  // בלי תנועת שחרור: מהריצה הראשונה. שחרור שבוטל לא נחשב
  const noRelease = await job(p, { status: "done", steps: [["print", "done"], ["die", "done"]] });
  await finished(p, noRelease.woId, noRelease.stepIds[0]!, 9);
  await finished(p, noRelease.woId, noRelease.stepIds[1]!, 8);
  const undone = await job(p, { status: "done", steps: [["print", "done"]] });
  await finished(p, undone.woId, undone.stepIds[0]!, 7);
  await raw(`insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot, created_at, undone_at) values ($1, $2, $3, 'release', 'שחרור', $4, '{}', now() - interval '30 days', now())`, [crypto.randomUUID(), p.plantId, undone.woId, p.uid]);
  // כמה ריצות באותו שלב: הסיום האחרון, וריצה פתוחה לא מבטלת אותו
  const severalRuns = await job(p, { status: "done", steps: [["print", "done"], ["die", "done"]] });
  await finished(p, severalRuns.woId, severalRuns.stepIds[0]!, 20);
  await finished(p, severalRuns.woId, severalRuns.stepIds[0]!, 15);
  await finished(p, severalRuns.woId, severalRuns.stepIds[1]!, 14);
  await raw(
    `insert into runs (id, plant_id, work_order_id, step_id, machine_id, operator_id, phase, good_qty, started_at) values ($1, $2, $3, $4, $5, $6, 'run', 0, now() - interval '25 days')`,
    [crypto.randomUUID(), p.plantId, severalRuns.woId, severalRuns.stepIds[1], `${p.plantId}-bobst`, p.uid],
  );
  // סיום אחרי חצות בישראל ועוד לפניו ב־UTC: היום של המפעל
  const aroundMidnight = await job(p, { status: "done", steps: [["print", "done"]] });
  await finished(p, aroundMidnight.woId, aroundMidnight.stepIds[0]!, 0, `${day(-5)} 22:30:00+00`);
  // מה שלא נכנס
  const dropped: Record<string, string> = {};
  const partial = await job(p, { status: "done", steps: [["print", "done"], ["die", "done"]] });
  await finished(p, partial.woId, partial.stepIds[0]!);
  dropped.oneStepWithoutFinish = partial.woId;
  dropped.noRuns = (await job(p, { status: "done" })).woId;
  dropped.onlyShip = (await job(p, { status: "done", steps: [["ship", "done"]] })).woId;
  dropped.noSteps = (await job(p, { status: "done", steps: [] })).woId;
  const openRunOnly = await job(p, { status: "done", steps: [["print", "done"]] });
  await raw(`insert into runs (id, plant_id, work_order_id, step_id, machine_id, operator_id, phase, good_qty, started_at) values ($1, $2, $3, $4, $5, $6, 'run', 0, now() - interval '5 days')`, [crypto.randomUUID(), p.plantId, openRunOnly.woId, openRunOnly.stepIds[0], `${p.plantId}-hd`, p.uid]);
  dropped.onlyOpenRun = openRunOnly.woId;
  for (const [why, o] of Object.entries({ tooOld: { createdDaysAgo: 401 }, combination: { sheetUps: 2 }, stillOpen: { status: "released" } })) {
    const j = await job(p, { status: "done", steps: [["print", "done"]], ...o });
    await finished(p, j.woId, j.stepIds[0]!);
    dropped[why] = j.woId;
  }
  // שיט לא נדרש לסיום: פקע שנכנסת גם כשהשלב שלה פתוח
  const shipOpen = await job(p, { status: "done", steps: [["print", "done"], ["ship", "active"]] });
  await finished(p, shipOpen.woId, shipOpen.stepIds[0]!);
  // מפעל אחר לא נכנס
  const q = await newPlant("מפעל אחר");
  const foreign = await job(q, { status: "done", steps: [["print", "done"]] });
  await finished(q, foreign.woId, foreign.stepIds[0]!);
  asUser(p.uid);

  const before = await oldHistory(p.plantId);
  const after = await risk.readHistory(p.plantId);
  assert.ok(before.length >= specs.length + 5, `the fixture keeps jobs (${before.length})`);
  assert.deepEqual(after, before);
  const ids = after.map((j) => j.woId);
  for (const [why, id] of Object.entries(dropped)) assert.ok(!ids.includes(id), `dropped: ${why}`);
  assert.ok(ids.includes(shipOpen.woId), "the ship step doesn't count");
  assert.ok(!ids.includes(foreign.woId), "another plant's job stays out");

  // ומה שנבנה על ההיסטוריה: לכל שורה אותו תיקון לקוח כמו על ההיסטוריה הישנה, פקע אחר פקע
  for (let i = 0; i < 4; i++) await job(p, { due: day(10), customer: `לקוח ${i % 3}`, item: `ITEM-${i % 4}` });
  const board = await risk.computeRisk(p.plantId, false);
  const since = day(-90);
  assert.ok(board.rows.length >= 4);
  for (const row of board.rows) {
    const fresh = customerFactor(before, row.customer, since);
    assert.equal(row.estimate.customerFactor, fresh.factor, `${row.woNo} factor`);
    assert.equal(row.estimate.customerSample, fresh.sample, `${row.woNo} sample`);
  }
});
