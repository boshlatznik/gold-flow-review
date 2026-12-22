/**
 * לוח בקרה של רצפת הדפוס והאריזה (במקום "גרף ביצועים").
 *
 * מה מזין כל בלוק (רק אירועים שכבר נרשמים):
 *   פס עליון — חישוב סיכון האספקה, תעודות משלוח, תור "ממתין למשלוח"; מול אתמול מהצילום הלילי (floor_daily).
 *   זרימה — שלבים פעילים, כניסה = סיום התחנה הקודמת או שחרור, יציאה = סיום אחרון בשלב.
 *   הפסד זמן — ריצות (הכנה בנפרד מריצה), המתנה לפני ריצה, וחזרה אחורה: תנועות שבוטלו ומעבר שני (Rework).
 *   עבודות חריגות — פחת שנרשם בסיום שלב; הכנה = משחרור עד יציאה מהתחנה הראשונה, מול חציון המשפחה.
 *   מוכנות — שחרור, חומר וסכין מהמפרט. אין שדה אישור לקוח, ולכן אין בדיקה כזו.
 *   אספקה ואנשים — תעודות משלוח מול נדרש, שינויי תאריך וסיבות, ריצות לפי עובד.
 *   משמרת — לא נרשמת במערכת, ולכן אין סינון והשוואת משמרות.
 * לא עושה: OEE, מהירות, מיקרו־עצירות, אנרגיה; לא משנה תור ולא משחרר.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { BriefError, iso, managerPlant, plantDay } from "@/lib/mes/brief-api";
import { parseSpec } from "@/lib/mes/catalog";
import { plantStages } from "@/lib/mes/plant-stages";
import { computeRisk } from "@/lib/mes/risk-api";
import { isoDate } from "@/lib/mes/rules/business-days";
import { familyOf, median } from "@/lib/mes/rules/delivery-risk";
import { dwellNow, FINISHING, groupKey, readiness, READY_STATIONS, timeline, type Check, type StepIn, type StepT } from "@/lib/mes/rules/control";
import { settle as settleWith, type Result } from "@/lib/mes/api/core";

const settle = <T>(fn: () => Promise<T>) => settleWith(fn, "לא הצלחתי לטעון את לוח הבקרה");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export type ControlRange = "today" | "7" | "30";

type Num = number | null;
type Versus = { now: Num; yesterday: Num };

export type FlowRow = {
  centerId: string;
  name: string;
  now: number;
  entered: number;
  exited: number;
  dwell: Num;
  dwell30: Num;
  dwellPrev30: Num;
  target: Num;
  temporary: boolean;
  over: { woId: string; woNo: string; hours: number }[];
};

export type LossRow = { centerId: string; name: string; runH: number; setupH: number; waitH: number; backH: number; backCount: number; steps: number };

export type JobLine = { woId: string; woNo: string; customer: string; value: number; note: string };

export type ReadyRow = { woId: string; woNo: string; customer: string; due: string; checks: Check[]; group: string };

export type ControlBoard = {
  range: ControlRange;
  today: string;
  top: { late: Versus; risk: Versus; shipped: Versus; waiting: Versus };
  alerts: { woId: string; woNo: string; centerId: string; name: string; actual: number; target: number; temporary: boolean }[];
  flow: FlowRow[];
  loss: LossRow[];
  scrap: JobLine[] | null;
  scrapSplit: { print: Num; finishing: Num; byStation: { centerId: string; name: string; scrap: Num }[] };
  setup: JobLine[];
  overrun: { jobs: number; totalH: Num; beforeFirstH: Num };
  ready: { centerId: string; name: string; rows: ReadyRow[]; groups: { key: string; woNos: string[] }[] }[];
  delivery: { lines: number; onTime: Num; byCustomer: { customer: string; lines: number; onTime: number }[]; reasons: { reason: string; count: number }[] };
  people: { operators: { name: string; steps: number; medianH: Num }[]; managers: { name: string; moves: number; medianDays: Num; afterChange: Num }[] };
  learning: { delivery30: Num; deliveryPrev30: Num; samples: number; samplesPrev: number };
};

function sinceOf(range: ControlRange, today: string): number {
  const start = new Date(`${today}T00:00:00+03:00`).getTime();
  return range === "today" ? start : start - (Number(range) - 1) * DAY;
}

const ms = (v: unknown): number | null => (v === null || v === undefined ? null : new Date(String(v)).getTime());

async function readSteps(plantId: string): Promise<(StepT & { woNo: string; woStatus: string; customer: string; spec: string; due: string })[]> {
  const sql = await getSql();
  const rows = await sql<{
    id: string; wo: string; seq: number; center_id: string; status: string; rework: boolean; wo_no: string; wo_status: string; customer: string; spec: string; due: unknown;
    rel_at: unknown; first_start: unknown; last_finish: unknown; run_h: number; setup_h: number; scrap: number; good: number;
  }>`
    select s.id, s.work_order_id as wo, s.seq, s.center_id, s.status, s.rework, w.wo_no, w.status as wo_status, o.customer, o.spec,
           coalesce(w.due_date, o.due_date) as due,
           (select min(m.created_at) from movements m where m.work_order_id = w.id and m.kind = 'release' and m.undone_at is null) as rel_at,
           (select min(r.started_at) from runs r where r.step_id = s.id) as first_start,
           (select max(r.finished_at) from runs r where r.step_id = s.id and r.phase = 'done') as last_finish,
           (select coalesce(sum(extract(epoch from (coalesce(r.finished_at, now()) - coalesce(r.setup_done_at, r.started_at)))), 0) / 3600 from runs r
             where r.step_id = s.id and (r.setup_done_at is not null or r.phase <> 'setup'))::float8 as run_h,
           (select coalesce(sum(extract(epoch from (coalesce(r.setup_done_at, now()) - r.started_at))), 0) / 3600 from runs r
             where r.step_id = s.id and (r.setup_done_at is not null or r.phase = 'setup'))::float8 as setup_h,
           (select coalesce(sum(r.scrap_qty), 0) from runs r where r.step_id = s.id)::int as scrap,
           (select coalesce(sum(r.good_qty), 0) from runs r where r.step_id = s.id)::int as good
    from route_steps s
    join work_orders w on w.id = s.work_order_id
    join orders o on o.id = w.order_id
    where w.plant_id = ${plantId} and w.status in ('released', 'done', 'held')
      and (w.status <> 'done' or w.created_at > now() - interval '200 days')
  `;
  const meta = new Map(rows.map((r) => [r.id, r]));
  const steps: StepIn[] = rows.map((r) => ({
    stepId: r.id,
    woId: r.wo,
    seq: Number(r.seq),
    centerId: r.center_id,
    status: r.status,
    rework: Boolean(r.rework),
    relAt: ms(r.rel_at),
    firstStart: ms(r.first_start),
    lastFinish: ms(r.last_finish),
    runH: Number(r.run_h) || 0,
    setupH: Number(r.setup_h) || 0,
    scrap: Number(r.scrap) || 0,
    good: Number(r.good) || 0,
  }));
  return timeline(steps).map((s) => {
    const m = meta.get(s.stepId)!;
    return { ...s, woNo: m.wo_no, woStatus: m.wo_status, customer: m.customer, spec: m.spec, due: iso(m.due) };
  });
}

/** חזרה אחורה: תנועות שבוטלו — התחנה מהצילום, והזמן מהרישום ועד הביטול */
async function readBacks(plantId: string): Promise<{ centerId: string; at: number; hours: number }[]> {
  const sql = await getSql();
  const rows = await sql<{ created_at: unknown; undone_at: unknown; snapshot: string }>`
    select created_at, undone_at, snapshot from movements
    where plant_id = ${plantId} and undone_at is not null and kind in ('setup', 'start', 'qty', 'finish', 'clear')
      and created_at > now() - interval '200 days'
  `;
  return rows.flatMap((r) => {
    try {
      const snap = JSON.parse(r.snapshot) as { steps?: { centerId: string; status: string }[] };
      const centerId = snap.steps?.find((s) => s.status === "active")?.centerId;
      const from = ms(r.created_at)!;
      const to = ms(r.undone_at)!;
      return centerId ? [{ centerId, at: from, hours: Math.max(0, (to - from) / HOUR) }] : [];
    } catch {
      return [];
    }
  });
}

async function targets(plantId: string): Promise<Map<string, number>> {
  const sql = await getSql();
  const rows = await sql<{ center_id: string; target: number }>`select center_id, target from station_targets where plant_id = ${plantId} and metric = 'dwell_hours'`;
  return new Map(rows.map((r) => [r.center_id, Number(r.target)]));
}

const round1 = (n: number) => Math.round(n * 10) / 10;
const med = (v: number[]): Num => (v.length ? round1(median(v)) : null);

export async function computeControl(plantId: string, range: ControlRange, record: boolean): Promise<ControlBoard> {
  const sql = await getSql();
  const today = plantDay();
  const now = Date.now();
  const since = sinceOf(range, today);
  const stages = (await plantStages(plantId)).filter((s) => s.active);
  const order = ["prepress", "paper", "print", "foil", "uv", "lam", "windows", "die", "cut", "glue", "mount", "pack", "ship"];
  const stations = [...stages].sort((a, b) => (order.indexOf(a.id) + 1 || 99) - (order.indexOf(b.id) + 1 || 99));
  const nameOf = new Map(stages.map((s) => [s.id, s.name]));
  const steps = await readSteps(plantId);
  const backs = await readBacks(plantId);
  const manual = await targets(plantId);

  // ───── זרימה
  const d30 = now - 30 * DAY;
  const d60 = now - 60 * DAY;
  const d90 = now - 90 * DAY;
  const alertsNow: ControlBoard["alerts"] = [];
  const flow: FlowRow[] = stations.map((st) => {
    const at = steps.filter((s) => s.centerId === st.id);
    const active = at.filter((s) => s.status === "active" && s.woStatus === "released");
    const exitedIn = (from: number, to = now) => at.filter((s) => s.exit !== null && s.exit >= from && s.exit < to).map((s) => s.dwellH!).filter((h) => h !== null);
    const median90 = med(exitedIn(d90));
    const target = manual.get(st.id) ?? median90;
    const over = target && target > 0
      ? active
          .map((s) => ({ woId: s.woId, woNo: s.woNo, hours: dwellNow(s, now) ?? 0 }))
          .filter((s) => s.hours > target)
          .sort((a, b) => b.hours - a.hours)
      : [];
    for (const o of over) alertsNow.push({ woId: o.woId, woNo: o.woNo, centerId: st.id, name: st.name, actual: round1(o.hours), target: target ?? 0, temporary: !manual.has(st.id) });
    return {
      centerId: st.id,
      name: st.name,
      now: active.length,
      entered: at.filter((s) => s.entry !== null && s.entry >= since && s.entry <= now).length,
      exited: at.filter((s) => s.exit !== null && s.exit >= since).length,
      dwell: med(exitedIn(since)),
      dwell30: med(exitedIn(d30)),
      dwellPrev30: med(exitedIn(d60, d30)),
      target,
      temporary: !manual.has(st.id),
      over: over.map((o) => ({ ...o, hours: round1(o.hours) })).slice(0, 8),
    };
  });

  // התראה על חריגה: פעם אחת לפקע, לתחנה ולמדד ביום
  if (record && alertsNow.length) {
    for (const a of alertsNow) {
      await sql`
        insert into control_alerts (id, plant_id, work_order_id, alert_day, center_id, metric, actual, target, temporary)
        values (${crypto.randomUUID()}, ${plantId}, ${a.woId}, ${today}, ${a.centerId}, 'dwell_hours', ${a.actual}, ${a.target}, ${a.temporary})
        on conflict (work_order_id, alert_day, center_id, metric) do nothing
      `;
    }
  }
  const todays = await sql<{ work_order_id: string; center_id: string; actual: number; target: number; temporary: boolean; wo_no: string }>`
    select a.work_order_id, a.center_id, a.actual, a.target, a.temporary, w.wo_no
    from control_alerts a join work_orders w on w.id = a.work_order_id
    where a.plant_id = ${plantId} and a.alert_day = ${today} and w.status = 'released'
    order by a.actual - a.target desc
  `;
  const alerts = todays.map((a) => ({ woId: a.work_order_id, woNo: a.wo_no, centerId: a.center_id, name: nameOf.get(a.center_id) ?? a.center_id, actual: Number(a.actual), target: Number(a.target), temporary: a.temporary }));

  // ───── הפסד זמן: שלבים שיצאו בטווח
  const loss: LossRow[] = stations
    .filter((st) => st.id !== "ship")
    .map((st) => {
      const done = steps.filter((s) => s.centerId === st.id && s.exit !== null && s.exit >= since);
      const back = backs.filter((b) => b.centerId === st.id && b.at >= since);
      const rework = done.filter((s) => s.rework);
      return {
        centerId: st.id,
        name: st.name,
        runH: round1(done.filter((s) => !s.rework).reduce((n, s) => n + s.runH, 0)),
        setupH: round1(done.filter((s) => !s.rework).reduce((n, s) => n + s.setupH, 0)),
        waitH: round1(done.reduce((n, s) => n + (s.waitH ?? 0), 0)),
        backH: round1(back.reduce((n, b) => n + b.hours, 0) + rework.reduce((n, s) => n + s.runH + s.setupH, 0)),
        backCount: back.length + rework.length,
        steps: done.length,
      };
    })
    .filter((r) => r.steps > 0 || r.backCount > 0);

  // ───── עבודות חריגות
  const exitedSteps = steps.filter((s) => s.exit !== null && s.exit >= since);
  const scrapByWo = new Map<string, { woNo: string; customer: string; scrap: number; good: number }>();
  for (const s of exitedSteps) {
    if (!s.scrap) continue;
    const cur = scrapByWo.get(s.woId) ?? { woNo: s.woNo, customer: s.customer, scrap: 0, good: 0 };
    cur.scrap += s.scrap;
    cur.good += s.good;
    scrapByWo.set(s.woId, cur);
  }
  const scrap = scrapByWo.size
    ? [...scrapByWo]
        .sort((a, b) => b[1].scrap - a[1].scrap)
        .slice(0, 5)
        .map(([woId, v]) => ({ woId, woNo: v.woNo, customer: v.customer, value: v.scrap, note: `${round1((v.scrap / Math.max(1, v.scrap + v.good)) * 100)}% מהדיווח` }))
    : null;
  const scrapOf = (ids: string[]): Num => {
    const list = exitedSteps.filter((s) => ids.includes(s.centerId));
    return list.some((s) => s.scrap > 0) ? list.reduce((n, s) => n + s.scrap, 0) : null;
  };
  const scrapSplit = {
    print: scrapOf(["print"]),
    finishing: scrapOf(FINISHING),
    byStation: FINISHING.filter((id) => nameOf.has(id)).map((id) => ({ centerId: id, name: nameOf.get(id)!, scrap: scrapOf([id]) })),
  };
  // הכנה: משחרור עד יציאה מהתחנה הראשונה, מול חציון המשפחה (90 יום)
  const firstSteps = new Map<string, StepT & { customer: string; spec: string; woNo: string }>();
  for (const s of steps) {
    const cur = firstSteps.get(s.woId);
    if (!cur || s.seq < cur.seq) firstSteps.set(s.woId, s);
  }
  const prep = [...firstSteps.values()]
    .filter((s) => s.exit !== null && s.relAt !== null)
    .map((s) => ({ s, hours: (s.exit! - s.relAt!) / HOUR, family: familyOf(parseSpec(s.spec).productKind) }));
  const familyPrep = new Map<string, number[]>();
  for (const p of prep.filter((p) => p.s.exit! >= d90)) familyPrep.set(p.family, [...(familyPrep.get(p.family) ?? []), p.hours]);
  const setup = prep
    .filter((p) => p.s.exit! >= since)
    .map((p) => {
      const typical = median(familyPrep.get(p.family) ?? []);
      return { p, typical, excess: Number.isFinite(typical) ? p.hours - typical : 0 };
    })
    .sort((a, b) => b.excess - a.excess || b.p.hours - a.p.hours)
    .slice(0, 5)
    .map(({ p, typical }) => ({
      woId: p.s.woId,
      woNo: p.s.woNo,
      customer: p.s.customer,
      value: round1(p.hours),
      note: Number.isFinite(typical) ? `חציון ${p.family || "בלי משפחה"}: ${round1(typical)} ש׳` : "אין חציון למשפחה",
    }));
  // סטיית מסלול כוללת, ומה מזה נשרף לפני יציאה מהתחנה הראשונה
  const doneWos = new Map<string, StepT[]>();
  for (const s of steps.filter((s) => s.woStatus === "done" && s.centerId !== "ship")) doneWos.set(s.woId, [...(doneWos.get(s.woId) ?? []), s]);
  const totals = [...doneWos.values()]
    .map((list) => {
      const sorted = [...list].sort((a, b) => a.seq - b.seq);
      const first = sorted[0]!;
      const last = sorted.at(-1)!;
      if (first.relAt === null || last.exit === null || first.exit === null) return null;
      return { end: last.exit, total: (last.exit - first.relAt) / HOUR, before: (first.exit - first.relAt) / HOUR, family: familyOf(parseSpec((first as StepT & { spec: string }).spec).productKind) };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);
  const famTotal = new Map<string, number[]>();
  const famBefore = new Map<string, number[]>();
  for (const t of totals.filter((t) => t.end >= d90)) {
    famTotal.set(t.family, [...(famTotal.get(t.family) ?? []), t.total]);
    famBefore.set(t.family, [...(famBefore.get(t.family) ?? []), t.before]);
  }
  const inRange = totals.filter((t) => t.end >= since);
  const overrun = {
    jobs: inRange.length,
    totalH: med(inRange.map((t) => t.total - median(famTotal.get(t.family) ?? [t.total]))),
    beforeFirstH: med(inRange.map((t) => t.before - median(famBefore.get(t.family) ?? [t.before]))),
  };

  // ───── מוכנות למשמרת הבאה
  const openRows = await sql<{ id: string; wo_no: string; status: string; customer: string; spec: string; due: unknown }>`
    select w.id, w.wo_no, w.status, o.customer, o.spec,
           case when w.due_date is null and o.due_waiting then null else coalesce(w.due_date, o.due_date) end as due
    from work_orders w join orders o on o.id = w.order_id
    where w.plant_id = ${plantId} and w.status in ('draft', 'released')
  `;
  const routeSteps = await sql<{ wo: string; center_id: string; status: string; seq: number; runs: number }>`
    select s.work_order_id as wo, s.center_id, s.status, s.seq, (select count(*) from runs r where r.step_id = s.id)::int as runs
    from route_steps s join work_orders w on w.id = s.work_order_id
    where w.plant_id = ${plantId} and w.status in ('draft', 'released')
    order by s.work_order_id, s.seq
  `;
  const routeOf = new Map<string, typeof routeSteps>();
  for (const r of routeSteps) routeOf.set(r.wo, [...(routeOf.get(r.wo) ?? []), r]);
  const ready = READY_STATIONS.filter((id) => nameOf.has(id)).map((centerId) => {
    const rows: ReadyRow[] = openRows
      .filter((w) => {
        const route = routeOf.get(w.id) ?? [];
        const next = w.status === "draft" ? route[0] : route.find((s) => s.status === "active");
        return next?.center_id === centerId && next.runs === 0;
      })
      .map((w) => {
        const spec = parseSpec(w.spec);
        return {
          woId: w.id,
          woNo: w.wo_no,
          customer: w.customer,
          due: iso(w.due),
          checks: readiness(w.status, spec, (routeOf.get(w.id) ?? []).map((s) => s.center_id)),
          group: groupKey(centerId, spec),
        };
      })
      .sort((a, b) => (a.due || "9").localeCompare(b.due || "9"));
    const groups = new Map<string, string[]>();
    for (const r of rows) if (r.group) groups.set(r.group, [...(groups.get(r.group) ?? []), r.woNo]);
    return { centerId, name: nameOf.get(centerId)!, rows: rows.slice(0, 8), groups: [...groups].filter(([, v]) => v.length > 1).map(([key, woNos]) => ({ key, woNos })) };
  });

  // ───── אספקה ל־30 יום
  const from30 = isoDate(new Date(now - 30 * DAY));
  const lines = await sql<{ customer: string; doc_date: unknown; due: unknown; waiting: boolean; order_id: string }>`
    select o.customer, d.doc_date, o.due_date as due, o.due_waiting as waiting, o.id as order_id
    from deliveries d join delivery_lines l on l.delivery_id = d.id join orders o on o.id = l.order_id
    where d.plant_id = ${plantId} and d.status not in ('draft', 'cancelled') and d.doc_date >= ${from30}::date
  `;
  const byCustomer = new Map<string, { lines: number; on: number }>();
  for (const l of lines) {
    const cur = byCustomer.get(l.customer) ?? { lines: 0, on: 0 };
    cur.lines += 1;
    if (l.waiting || iso(l.doc_date) <= iso(l.due)) cur.on += 1;
    byCustomer.set(l.customer, cur);
  }
  const slips = await sql<{ reason: string; note: string; changed_by_name: string; from_date: unknown; to_date: unknown; to_waiting: boolean; order_id: string; created_at: unknown }>`
    select reason, note, changed_by_name, from_date, to_date, to_waiting, order_id, created_at from delivery_slips
    where plant_id = ${plantId} and created_at > now() - interval '30 days'
  `;
  const reasons = new Map<string, number>();
  for (const s of slips) {
    // "אחר" בלי טקסט לא נספר
    if (s.reason === "אחר" && !s.note.trim()) continue;
    const key = s.reason === "אחר" ? `אחר: ${s.note.trim()}` : s.reason;
    reasons.set(key, (reasons.get(key) ?? 0) + 1);
  }
  const onTime = lines.filter((l) => l.waiting || iso(l.doc_date) <= iso(l.due)).length;
  const delivery = {
    lines: lines.length,
    onTime: lines.length ? Math.round((onTime / lines.length) * 100) : null,
    byCustomer: [...byCustomer].map(([customer, v]) => ({ customer, lines: v.lines, onTime: Math.round((v.on / v.lines) * 100) })).sort((a, b) => a.onTime - b.onTime || b.lines - a.lines).slice(0, 6),
    reasons: [...reasons].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count),
  };

  // ───── אנשים (לא דירוג)
  const ops = await sql<{ name: string | null; hours: number }>`
    select p.display_name as name, (extract(epoch from (r.finished_at - r.started_at)) / 3600)::float8 as hours
    from runs r left join people_names p on p.user_id = r.operator_id and p.plant_id = r.plant_id
    where r.plant_id = ${plantId} and r.phase = 'done' and r.finished_at >= ${new Date(since).toISOString()}::timestamptz
  `;
  const opMap = new Map<string, number[]>();
  for (const o of ops) opMap.set(o.name ?? "—", [...(opMap.get(o.name ?? "—") ?? []), Number(o.hours)]);
  const doneOf = new Map<string, string>();
  for (const r of await sql<{ order_id: string; done: string | null }>`
    select w.order_id, (max(r.finished_at) at time zone 'Asia/Jerusalem')::date::text as done
    from work_orders w join runs r on r.work_order_id = w.id where w.plant_id = ${plantId} and w.status = 'done' group by w.order_id
  `) if (r.done) doneOf.set(r.order_id, r.done);
  const mgr = new Map<string, { moves: number; days: number[]; after: number[] }>();
  for (const s of slips.filter((s) => ms(s.created_at)! >= since)) {
    const cur = mgr.get(s.changed_by_name || "—") ?? { moves: 0, days: [], after: [] };
    cur.moves += 1;
    if (!s.to_waiting) {
      cur.days.push((ms(iso(s.to_date))! - ms(iso(s.from_date))!) / DAY);
      const done = doneOf.get(s.order_id);
      if (done) cur.after.push((ms(done)! - ms(iso(s.to_date))!) / DAY);
    }
    mgr.set(s.changed_by_name || "—", cur);
  }
  const people = {
    operators: [...opMap].map(([name, h]) => ({ name, steps: h.length, medianH: med(h) })).sort((a, b) => a.name.localeCompare(b.name, "he")),
    managers: [...mgr].map(([name, v]) => ({ name, moves: v.moves, medianDays: med(v.days), afterChange: med(v.after) })).sort((a, b) => a.name.localeCompare(b.name, "he")),
  };

  // ───── פס עליון ולמידה
  const risk = await computeRisk(plantId, record);
  const shippedDay = async (day: string) =>
    Number((await sql<{ n: number }>`select count(*)::int as n from deliveries where plant_id = ${plantId} and kind = 'note' and status not in ('draft', 'cancelled') and doc_date = ${day}::date`)[0]?.n ?? 0);
  const yesterday = isoDate(new Date(new Date(`${today}T12:00:00`).getTime() - DAY));
  const prev = (await sql<{ late: number; risk: number; shipped: number; waiting: number }>`select late, risk, shipped, waiting from floor_daily where plant_id = ${plantId} and day = ${yesterday}::date`)[0];
  // מחסן סופרמרקט: משטח של הזמנת stock שלא נמשך לא נספר (והקישור בתרשים מסונן באותו תנאי, ב־lookup)
  const offField = await (await import("@/lib/mes/stock-filter.server")).offFieldWoIds(sql, plantId);
  const waiting = steps.filter((s) => s.centerId === "ship" && s.status === "active" && s.woStatus === "released" && !offField.has(s.woId)).length;
  const top = {
    late: { now: risk.counts.late, yesterday: prev ? Number(prev.late) : null },
    risk: { now: risk.counts.risk, yesterday: prev ? Number(prev.risk) : null },
    shipped: { now: await shippedDay(today), yesterday: await shippedDay(yesterday) },
    waiting: { now: waiting, yesterday: prev ? Number(prev.waiting) : null },
  };
  const est = await sql<{ est_day: unknown; est_finish: unknown; done: string | null }>`
    select e.est_day, e.est_finish,
           (select (max(r.finished_at) at time zone 'Asia/Jerusalem')::date::text from runs r where r.work_order_id = e.work_order_id) as done
    from delivery_estimates e join work_orders w on w.id = e.work_order_id
    where e.plant_id = ${plantId} and w.status = 'done' and e.est_day >= ${isoDate(new Date(now - 60 * DAY))}::date
  `;
  const errs = (fromMs: number, toMs: number) =>
    est.filter((e) => e.done && ms(iso(e.est_day))! >= fromMs && ms(iso(e.est_day))! < toMs).map((e) => Math.abs((ms(e.done)! - ms(iso(e.est_finish))!) / DAY));
  const cur = errs(d30, now + DAY);
  const before = errs(d60, d30);
  const learning = { delivery30: cur.length >= 5 ? med(cur) : null, deliveryPrev30: before.length >= 5 ? med(before) : null, samples: cur.length, samplesPrev: before.length };

  return { range, today, top, alerts, flow, loss, scrap, scrapSplit, setup, overrun, ready, delivery, people, learning };
}

export const loadControl = createServerFn({ method: "GET" })
  .validator((input: unknown): ControlRange => (input === "7" || input === "30" ? input : "today"))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<ControlBoard>> => {
    return settle(async () => computeControl(await managerPlant(context.userId), data, true));
  });

/** יעד ידני לתחנה (שעות שהייה). ריק = חזרה לחציון 90 יום ("יעד זמני") */
export const setStationTarget = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
    const hours = o.hours === "" || o.hours === null || o.hours === undefined ? null : Number(o.hours);
    return { centerId: typeof o.centerId === "string" ? o.centerId.slice(0, 40) : "", hours };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const plantId = await managerPlant(context.userId);
      if (!data.centerId) throw new BriefError("לא נבחרה תחנה");
      const sql = await getSql();
      if (data.hours === null) {
        await sql`delete from station_targets where plant_id = ${plantId} and center_id = ${data.centerId} and metric = 'dwell_hours'`;
        return true;
      }
      if (!Number.isFinite(data.hours) || data.hours <= 0 || data.hours > 2000) throw new BriefError("יעד בשעות: מספר חיובי");
      const by = (await sql<{ n: string }>`select display_name as n from members where user_id = ${context.userId} and plant_id = ${plantId}`)[0]?.n ?? "";
      await sql`
        insert into station_targets (plant_id, center_id, metric, target, set_by, set_by_name)
        values (${plantId}, ${data.centerId}, 'dwell_hours', ${data.hours}, ${context.userId}, ${by})
        on conflict (plant_id, center_id, metric) do update set target = excluded.target, set_by = excluded.set_by, set_by_name = excluded.set_by_name, set_at = now()
      `;
      return true;
    });
  });

/** המפעלים של הריצה הלילית: כולם חוץ ממפעלי ניסיון (api/trial.ts) */
export async function regularPlantIds(): Promise<string[]> {
  const sql = await getSql();
  return (await sql<{ id: string }>`select id from plants p where not exists (select 1 from trial_plants t where t.plant_id = p.id)`).map((p) => p.id);
}

/**
 * צילום לילי לכל מפעל: הערכת האספקה (delivery_estimates), שהייה בכל תחנה, ומספרי הפס העליון.
 * בלי מפעלי ניסיון (api/trial.ts): אין להם רצפה, והם לא מאריכים את הריצה הלילית של המפעל (מגבלת 120 שניות)
 * כל מפעל לחוד (ביקורת 10.12 #5): מפעל שנכשל לא עוצר את הבאים אחריו. מחזיר { plantId: "ok" | הודעת השגיאה }
 */
export async function nightlySnapshot(): Promise<Record<string, string>> {
  const sql = await getSql();
  // pg_stat_statements (מפרט 05A): קודם, לפני החישוב הכבד של כל מפעל, כדי שמגבלת הזמן לא תחתוך אותו. לא זורק
  const { snapshotQueryStats } = await import("@/lib/mes/query-stats.server");
  console.info("[query-stats]", JSON.stringify(await snapshotQueryStats(sql)));
  // GPS points past their 30 days, once a night for every plant (until 13.12: on every upload from every phone). Never stops the night
  try {
    const { pruneTruckPoints } = await import("@/lib/mes/driver-app.server");
    console.info("[truck-points] pruned", await pruneTruckPoints(sql));
  } catch (e) {
    console.error("[truck-points] prune failed:", e instanceof Error ? e.message.slice(0, 200) : String(e));
  }
  const plants = (await regularPlantIds()).map((id) => ({ id }));
  const out: Record<string, string> = {};
  for (const p of plants) {
    try {
      await snapshotPlant(sql, p);
      out[p.id] = "ok";
    } catch (e) {
      out[p.id] = (e instanceof Error ? e.message : String(e)).slice(0, 300) || "error";
      console.error(`[nightly] snapshot of plant ${p.id} failed: ${out[p.id]}`);
    }
  }
  return out;
}

async function snapshotPlant(sql: Awaited<ReturnType<typeof getSql>>, p: { id: string }): Promise<void> {
  const board = await computeControl(p.id, "today", true);
  const day = board.today;
  for (const f of board.flow) {
    await sql`
      insert into station_daily (plant_id, day, center_id, wip, entered, exited, dwell_median_hours)
      values (${p.id}, ${day}, ${f.centerId}, ${f.now}, ${f.entered}, ${f.exited}, ${f.dwell})
      on conflict (plant_id, day, center_id) do update set wip = excluded.wip, entered = excluded.entered, exited = excluded.exited, dwell_median_hours = excluded.dwell_median_hours
    `;
  }
  await sql`
    insert into floor_daily (plant_id, day, late, risk, shipped, waiting)
    values (${p.id}, ${day}, ${board.top.late.now}, ${board.top.risk.now}, ${board.top.shipped.now ?? 0}, ${board.top.waiting.now ?? 0})
    on conflict (plant_id, day) do update set late = excluded.late, risk = excluded.risk, shipped = excluded.shipped, waiting = excluded.waiting
  `;
  // מחסן סופרמרקט (שלב ב׳): הצעות סיווג בלילה, בלי cron חדש. כותב רק הצעות (שום סיווג לא משתנה בלי לחיצה), ולא מכשיל את הצילום
  try {
    const { suggestStockMode } = await import("@/lib/mes/stock-mode.server");
    console.info("[stock-mode]", JSON.stringify({ plant: p.id, ...(await suggestStockMode(sql, p.id, day)), expiredAutoCalloffs: await (await import("@/lib/mes/stock-calloff.server")).expireAutoCalloffs(sql, p.id) }));
  } catch (e) {
    console.warn("[stock-mode] failed", e instanceof Error ? e.message : String(e));
  }
}
