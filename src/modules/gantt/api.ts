/**
 * גאנט הייצור: מה רץ, מה מאחר, ומה יזוז אם מזיזים פקע.
 *
 * • loadGantt: הפסים לפי תחנה נוכחית, ממוינים לפי נדרש. קומבינציה היא פס אחד והבנים מתחתיה; פקע שלא שוחררה בעמודת "ממתינות".
 * • savePlan: הזזת פס (כל הפס = אותו משך; קצה = רק הסיום). נרשם ב־plan_changes ובתנועות הפקע.
 *
 * מקורות (לא מודול תזמון חדש):
 *   נדרש = work_orders.due_date ואם ריק orders.due_date · שחרור = status + תנועת release · תחנה נוכחית = route_steps פעיל
 *   כניסה לתחנה = runs · הרכב גיליון = wo_parts (ups) ו־sheet_ups · התחלה/סיום מתוכננים = plan_start/plan_end, וכשאין — מחושבים.
 * לא עושה: לא נוגע במלאי, במספור, בתעודות משלוח או בתאריך האספקה; לא מזיז פקעות אחרות; לא משחרר (releaseWork הקיים).
 */
import { createServerFn } from "@tanstack/react-start";
import { taskBadges } from "@/lib/mes/api/tasks";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction } from "@/lib/db";
import { estimateDays } from "@/lib/mes/brief";
import { BriefError, iso, jobIsHard, managerPlant, openJobs, plantDay } from "@/lib/mes/brief-api";
import { runGaps, stallLimit, type StallLimit, type StallSamples } from "@/lib/mes/rules/stall";
import { DELAY_REASONS, DUE_REASONS } from "@/lib/mes/brief";
import { heDate } from "@/lib/mes/catalog";
import { plantStages } from "@/lib/mes/plant-stages";
import { isBusinessDay } from "@/lib/mes/rules/business-days";
import { planEditError, planNeedsReason, planState, shiftWorkdays, snapWorkday, windowDays, type GanttRange, type PlanState } from "@/lib/mes/rules/gantt";
import { plantHasModule, settle as settleWith, type Result } from "@/lib/mes/api/core";
import { moduleDef } from "@/modules/registry";

const settle = <T>(fn: () => Promise<T>) => settleWith(fn, "לא הצלחתי לטעון את הגאנט");

export type GanttChild = { woId: string; woNo: string; itemCode: string; description: string; qty: number; ups: number; status: string };

export type GanttBar = {
  woId: string;
  woNo: string;
  status: string;
  customer: string;
  orderNo: string;
  itemCode: string;
  description: string;
  qty: number;
  qtyOrdered: number;
  /** קומבינציה: יחידות במבלט. 0 בפקע רגילה */
  sheetUps: number;
  combCode: string;
  stationId: string;
  stationName: string;
  /** "" כשההזמנה ממתינה ללא תאריך (dueWaiting) — אין סימון "נדרש" ואין איחור */
  due: string;
  dueWaiting: boolean;
  planStart: string;
  planEnd: string;
  /** סיום בפועל, רק כשהוא אחרי המתוכנן */
  actualEnd: string;
  /** אילו מהתאריכים חושבו (אין תכנון שמור) */
  startComputed: boolean;
  endComputed: boolean;
  startLocked: boolean;
  state: PlanState;
  gap: number;
  /** קומבינציה: החלקים על הגיליון */
  children: GanttChild[];
  /** בן של קומבינציה: מספר הקומבינציה */
  parentNo: string;
  parentId: string;
  /** בעבודה בתחנה, ועבר יותר מהסביר בלי משטח חדש (הסף נלמד לכל תחנה ולקושי) */
  stall: { minutes: number; limit: StallLimit } | null;
  /** משימות פתוחות לפקע (מסך המשימות): כמה, ולאילו אחראים */
  tasks?: { open: number; roles: string[] };
};

/** הסף שנלמד לכל תחנה: לעבודה קלה ולקשה */
export type StallRow = { centerId: string; name: string; easy: StallLimit | null; hard: StallLimit | null };

export type GanttBoard = {
  today: string;
  range: GanttRange;
  days: string[];
  stations: { id: string; name: string }[];
  bars: GanttBar[];
  pending: GanttBar[];
  /** ההנחות שבהן חושבו תאריכים חסרים */
  assumptions: string[];
  reasons: string[];
  stallTable: StallRow[];
};

type Row = {
  id: string;
  wo_no: string;
  status: string;
  qty: number;
  sheet_ups: number;
  comb_code: string | null;
  plan_start: unknown;
  plan_end: unknown;
  created_day: string;
  customer: string;
  order_no: string;
  item_code: string;
  description: string;
  qty_ordered: number;
  due: unknown;
  due_waiting: boolean;
  released_day: string | null;
  started_day: string | null;
  finished_day: string | null;
  station_id: string | null;
  last_station: string | null;
  parent_id: string | null;
  parent_no: string | null;
  parent_status: string | null;
  open_run_ms: number | null;
  last_out_ms: number | null;
};

/** סדר תחנות טבעי בזרימה. תחנה שנוספה במפעל — אחרי המובנות, לפי סדר ההגדרה */
const FLOW = ["prepress", "paper", "print", "foil", "uv", "lam", "windows", "die", "cut", "glue", "mount", "pack", "ship"];

async function readRows(plantId: string, from: string): Promise<Row[]> {
  const sql = await getSql();
  return sql<Row>`
    select w.id, w.wo_no, w.status, w.qty, w.sheet_ups, w.comb_code, w.plan_start, w.plan_end,
           (w.created_at at time zone 'Asia/Jerusalem')::date::text as created_day,
           o.customer, o.order_no, o.item_code, o.description, o.qty_ordered,
           -- ממתין ללא תאריך: בלי תאריך נדרש (בסוף הסדר)
           case when w.due_date is null and o.due_waiting then null else coalesce(w.due_date, o.due_date) end as due,
           (w.due_date is null and o.due_waiting) as due_waiting,
           (select (min(m.created_at) at time zone 'Asia/Jerusalem')::date::text from movements m
             where m.work_order_id = w.id and m.kind = 'release' and m.undone_at is null) as released_day,
           (select (min(r.started_at) at time zone 'Asia/Jerusalem')::date::text from runs r where r.work_order_id = w.id) as started_day,
           (select (max(r.finished_at) at time zone 'Asia/Jerusalem')::date::text from runs r where r.work_order_id = w.id) as finished_day,
           (select s.center_id from route_steps s where s.work_order_id = w.id and s.status = 'active' order by s.seq limit 1) as station_id,
           (select s.center_id from route_steps s where s.work_order_id = w.id order by s.seq desc limit 1) as last_station,
           pw.id as parent_id, pw.wo_no as parent_no, pw.status as parent_status,
           -- בעבודה עכשיו: מתי התחילה הריצה הפתוחה, ומתי יצא המשטח האחרון מהתחנה הנוכחית
           (select extract(epoch from min(r.started_at)) * 1000 from runs r where r.work_order_id = w.id and r.phase in ('setup', 'run'))::float8 as open_run_ms,
           (select extract(epoch from max(p.created_at)) * 1000 from pallets p
             where p.source_wo_id = w.id
               and p.from_center = (select s.center_id from route_steps s where s.work_order_id = w.id and s.status = 'active' order by s.seq limit 1))::float8 as last_out_ms
    from work_orders w
    join orders o on o.id = w.order_id
    left join lateral (
      select p.parent_wo_id from wo_parts p where p.child_wo_id = w.id limit 1
    ) part on true
    left join work_orders pw on pw.id = part.parent_wo_id and pw.plant_id = ${plantId}
    where w.plant_id = ${plantId}
      and (
        w.status in ('draft', 'released', 'held')
        or (w.status = 'done' and exists (
          select 1 from runs r where r.work_order_id = w.id and (r.finished_at at time zone 'Asia/Jerusalem')::date >= ${from}::date
        ))
      )
    order by (w.due_date is null and o.due_waiting), coalesce(w.due_date, o.due_date), w.wo_no
  `;
}

async function readChildren(plantId: string, parentIds: string[]): Promise<Map<string, GanttChild[]>> {
  const map = new Map<string, GanttChild[]>();
  if (!parentIds.length) return map;
  const sql = await getSql();
  const rows = await sql<{ parent_wo_id: string; child_wo_id: string | null; wo_no: string | null; item_code: string; description: string; qty: number; ups: number; status: string | null }>`
    select p.parent_wo_id, p.child_wo_id, c.wo_no, p.item_code, p.description, p.qty, p.ups, c.status
    from wo_parts p left join work_orders c on c.id = p.child_wo_id
    join work_orders pw on pw.id = p.parent_wo_id
    where p.plant_id = ${plantId} and pw.status in ('draft', 'released', 'held', 'done') and pw.sheet_ups > 0
    order by p.item_code
  `;
  const wanted = new Set(parentIds);
  for (const r of rows) {
    if (!wanted.has(r.parent_wo_id)) continue;
    const list = map.get(r.parent_wo_id) ?? [];
    list.push({ woId: r.child_wo_id ?? "", woNo: r.wo_no ?? r.item_code, itemCode: r.item_code, description: r.description, qty: Number(r.qty), ups: Number(r.ups), status: r.status ?? "" });
    map.set(r.parent_wo_id, list);
  }
  return map;
}

/**
 * הדגימות של כל תחנה מחצי השנה האחרונה: בכל ריצה שהסתיימה, הזמן עד המשטח הראשון, בין משטחים, ועד הסיום.
 * מופרד לעבודה קשה וקלה (אותו כלל קושי של מסך ההתראות).
 */
async function stallSamples(plantId: string): Promise<StallSamples> {
  const sql = await getSql();
  const rows = await sql<{ center_id: string; start_ms: number; finish_ms: number; outs: string | null; spec: string; per_sheet: number; quote_payload: string | null }>`
    select s.center_id,
           (extract(epoch from r.started_at) * 1000)::float8 as start_ms,
           (extract(epoch from r.finished_at) * 1000)::float8 as finish_ms,
           (select string_agg(((extract(epoch from p.created_at) * 1000)::bigint)::text, ',') from pallets p
             where p.source_wo_id = r.work_order_id and p.from_center = s.center_id
               and p.created_at >= r.started_at and p.created_at <= r.finished_at) as outs,
           o.spec, o.per_sheet, (select q.payload from quotes q where q.id = o.quote_id) as quote_payload
    from runs r
    join route_steps s on s.id = r.step_id
    join work_orders w on w.id = r.work_order_id
    join orders o on o.id = w.order_id
    where r.plant_id = ${plantId} and r.finished_at is not null and r.started_at > now() - interval '180 days'
  `;
  const samples: StallSamples = new Map();
  for (const r of rows) {
    const outs = (r.outs ?? "").split(",").filter(Boolean).map(Number);
    const gaps = runGaps(Number(r.start_ms), outs, Number(r.finish_ms));
    if (!gaps.length) continue;
    const bucket = samples.get(r.center_id) ?? { hard: [], easy: [] };
    (jobIsHard(r.spec ?? "", r.quote_payload, Number(r.per_sheet) || 0) ? bucket.hard : bucket.easy).push(...gaps);
    samples.set(r.center_id, bucket);
  }
  return samples;
}

/** כל הפסים של המפעל: מחושבים מהנתונים, עם התכנון השמור כשיש */
async function buildBars(
  plantId: string,
  range: GanttRange,
): Promise<{ today: string; days: string[]; bars: GanttBar[]; stationNames: Map<string, string>; stageOrder: string[]; samples: StallSamples }> {
  const today = plantDay();
  const days = windowDays(today, range, isBusinessDay);
  const rows = await readRows(plantId, days[0] ?? today);
  const open = await openJobs(plantId);
  const estimate = new Map(open.map((job) => [job.woId, estimateDays(job)]));
  const hardJob = new Map(open.map((job) => [job.woId, job.hard]));
  const samples = await stallSamples(plantId);
  const now = Date.now();
  const stages = await plantStages(plantId);
  const stationNames = new Map(stages.map((s) => [s.id, s.name]));
  const children = await readChildren(plantId, rows.filter((r) => Number(r.sheet_ups) > 0).map((r) => r.id));
  const todayWork = snapWorkday(today, isBusinessDay);
  const bars = rows.map((r): GanttBar => {
    const storedStart = iso(r.plan_start);
    const storedEnd = iso(r.plan_end);
    const due = iso(r.due);
    const startedDay = r.started_day ?? "";
    // התחלה: מה שתוכנן; אחרת הכניסה הראשונה לתחנה; אחרת יום השחרור; אחרת יום הפתיחה
    const planStart = storedStart || snapWorkday(startedDay || r.released_day || (r.status === "draft" ? todayWork : r.created_day), isBusinessDay);
    let planEnd = storedEnd;
    if (!planEnd) {
      if (r.status === "done") planEnd = snapWorkday(r.finished_day || planStart, isBusinessDay, -1);
      else {
        // סיום: מהיום (או מההתחלה אם היא בעתיד) ועוד ימי העבודה שנשארו לפי מסך ההתראות. יום ההתחלה נספר
        const from = planStart > todayWork ? planStart : todayWork;
        const need = Math.max(1, estimate.get(r.id) ?? 1);
        planEnd = shiftWorkdays(from, need - 1, isBusinessDay);
      }
    }
    if (planEnd < planStart) planEnd = planStart;
    const actual = r.status === "done" && r.finished_day && r.finished_day > planEnd ? r.finished_day : "";
    const planned = planState({ status: r.status, due, planEnd, actualEnd: actual || (r.status === "done" ? r.finished_day ?? "" : ""), today });
    const stationId = r.station_id ?? (r.status === "done" ? r.last_station ?? "" : "");
    // תקועה: בעבודה בתחנה (ריצה פתוחה), ומאז תחילת הריצה או המשטח האחרון עבר יותר מהסף של התחנה
    let stall: GanttBar["stall"] = null;
    if (r.open_run_ms && r.station_id) {
      const since = Math.max(Number(r.open_run_ms), Number(r.last_out_ms) || 0);
      const limit = stallLimit(samples, r.station_id, hardJob.get(r.id) ?? false);
      const minutes = (now - since) / 60_000;
      if (limit && minutes > limit.minutes) stall = { minutes: Math.round(minutes), limit };
    }
    const { state, gap } = stall && planned.state === "ok" ? { state: "risk" as const, gap: 0 } : planned;
    return {
      woId: r.id,
      woNo: r.wo_no,
      status: r.status,
      customer: r.customer,
      orderNo: r.order_no,
      itemCode: Number(r.sheet_ups) > 0 && r.comb_code ? r.comb_code : r.item_code,
      description: r.description,
      qty: Number(r.qty),
      qtyOrdered: Number(r.qty_ordered),
      sheetUps: Number(r.sheet_ups) || 0,
      combCode: r.comb_code ?? "",
      stationId,
      dueWaiting: Boolean(r.due_waiting),
      stationName: stationId ? stationNames.get(stationId) ?? stationId : r.status === "held" ? "ממתינה לפיצול" : "",
      due,
      planStart,
      planEnd,
      actualEnd: actual,
      startComputed: !storedStart,
      endComputed: !storedEnd,
      startLocked: Boolean(startedDay) || r.status === "done",
      state,
      gap,
      children: children.get(r.id) ?? [],
      parentNo: r.parent_no ?? "",
      parentId: r.parent_id ?? "",
      stall,
    };
  });
  const known = new Set(FLOW);
  const stageOrder = [...FLOW, ...stages.map((s) => s.id).filter((id) => !known.has(id))];
  return { today, days, bars, stationNames, stageOrder, samples };
}

/** מנהל במפעל שלו, ורק כשמודול הגאנט פעיל במפעל (src/lib/platform/module-registry.ts; דולק כברירת מחדל). כבוי: כל פעולה מסרבת */
async function ganttPlant(userId: string): Promise<string> {
  const plantId = await managerPlant(userId);
  if (!(await plantHasModule(plantId, "gantt"))) throw new BriefError(`מודול ${moduleDef("gantt").name.he} לא פעיל במפעל`);
  return plantId;
}

export const loadGantt = createServerFn({ method: "GET" })
  .validator((input: unknown): GanttRange => (input === "14" || input === "month" ? input : "week"))
  .middleware([authMiddleware])
  .handler(async ({ data: range, context }): Promise<Result<GanttBoard>> => {
    return settle(async () => {
      const plantId = await ganttPlant(context.userId);
      const { today, days, bars, stationNames, stageOrder, samples } = await buildBars(plantId, range);
      // בן שעוד חולק גיליון לא מתחרה על השורה: הוא נפתח מתחת לקומבינציה
      const onBoard = bars.filter((b) => b.status !== "draft" && !(b.status === "held" && b.parentId));
      const pending = bars.filter((b) => b.status === "draft" && !b.parentId);
      const used = new Set(onBoard.map((b) => b.stationId || "none"));
      const stations = stageOrder.filter((id) => used.has(id)).map((id) => ({ id, name: stationNames.get(id) ?? id }));
      if (used.has("none")) stations.push({ id: "none", name: "בלי תחנה פעילה" });
      const computedEnd = onBoard.filter((b) => b.endComputed && b.status !== "done").length;
      const computedStart = onBoard.filter((b) => b.startComputed).length;
      const assumptions = [
        computedEnd
          ? `ל־${computedEnd} פקעות אין סיום מתוכנן שמור. הסיום חושב מהיום (או מההתחלה) ועוד ימי העבודה שנשארו לפי התחנות שנשארו, הקושי וקצב ההדפסה — אותה הערכה של מסך התראות האספקה`
          : "",
        computedStart ? `ל־${computedStart} פקעות אין התחלה מתוכננת שמורה. ההתחלה היא הכניסה הראשונה לתחנה, ואם עוד לא נכנסה — יום השחרור` : "",
        "יום עבודה אחד הוא משמרת אחת: אין במערכת הגדרת משמרות, אז ההצמדה היא ליום עבודה (בלי שישי, שבת וחגים)",
        "\"בסיכון\": סיום מתוכנן אחרי הנדרש, או פקע שבעבודה בתחנה ועבר יותר מהסביר בלי משטח חדש. הסביר נלמד לכל תחנה מהריצות של חצי השנה האחרונה (אחוזון 90, בנפרד לעבודה קשה וקלה) ומשתפר עם הזמן. תחנה בלי מספיק נתונים — בלי סף",
      ].filter(Boolean);
      const stallTable: StallRow[] = stageOrder
        .filter((id) => id !== "ship" && stationNames.has(id))
        .map((id) => ({ centerId: id, name: stationNames.get(id) ?? id, easy: stallLimit(samples, id, false), hard: stallLimit(samples, id, true) }));
      const badges = await taskBadges(await getSql(), plantId, [...onBoard, ...pending].map((b) => b.woId));
      for (const b of [...onBoard, ...pending]) {
        const t = badges.get(b.woId);
        if (t) b.tasks = t;
      }
      return { today, range, days, stations, bars: onBoard, pending, assumptions, reasons: [...DUE_REASONS.filter((r) => r !== "אחר"), ...DELAY_REASONS], stallTable };
    });
  });

export type PlanSaveInput = { woId: string; start: string; end: string; reason: string; note: string };

export const savePlan = createServerFn({ method: "POST" })
  .validator((input: unknown): PlanSaveInput => {
    const o = typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
    const s = (v: unknown, n: number) => (typeof v === "string" ? v.trim().slice(0, n) : "");
    return { woId: s(o.woId, 80), start: s(o.start, 10), end: s(o.end, 10), reason: s(o.reason, 80), note: s(o.note, 240) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<GanttBar>> => {
    return settle(async () => {
      const plantId = await ganttPlant(context.userId);
      const { today, bars } = await buildBars(plantId, "month");
      const bar = bars.find((b) => b.woId === data.woId);
      if (!bar) throw new BriefError("הפקע לא נמצאה בגאנט");
      const edit = {
        status: bar.status,
        startLocked: bar.startLocked,
        heldChild: bar.status === "held" && Boolean(bar.parentId),
        oldStart: bar.planStart,
        oldEnd: bar.planEnd,
        start: data.start,
        end: data.end,
        due: bar.due,
        today,
      };
      const problem = planEditError(edit, isBusinessDay);
      if (problem) throw new BriefError(problem);
      const known = [...DUE_REASONS, ...DELAY_REASONS] as readonly string[];
      if (planNeedsReason(edit, isBusinessDay)) {
        if (!data.reason || !known.includes(data.reason)) {
          throw new BriefError(edit.end > edit.due ? "הסיום עובר את הנדרש ללקוח: בחרו סיבת דחייה" : "הזזה של יותר מיום: בחרו סיבה");
        }
        if (data.reason === "אחר" && data.note.length < 2) throw new BriefError("פרטו את הסיבה");
      }
      const sql = await getSql();
      const by = (await sql<{ n: string }>`select display_name as n from members where user_id = ${context.userId} and plant_id = ${plantId}`)[0]?.n ?? "";
      const reasonText = data.reason ? ` · ${data.note ? `${data.reason} · ${data.note}` : data.reason}` : "";
      const text =
        `שינוי תכנון: ${heDate(edit.oldStart)}–${heDate(edit.oldEnd)} → ${heDate(data.start)}–${heDate(data.end)}` +
        (bar.due && data.end > bar.due ? ` · אחרי הנדרש (${heDate(bar.due)})` : "") +
        reasonText;
      await withTransaction(async (tx) => {
        await tx`update work_orders set plan_start = ${data.start}, plan_end = ${data.end} where id = ${bar.woId} and plant_id = ${plantId}`;
        await tx`
          insert into plan_changes (id, plant_id, work_order_id, from_start, from_end, to_start, to_end, reason, note, changed_by, changed_by_name)
          values (${crypto.randomUUID()}, ${plantId}, ${bar.woId}, ${bar.startComputed ? null : bar.planStart}, ${bar.endComputed ? null : bar.planEnd},
                  ${data.start}, ${data.end}, ${data.reason}, ${data.note}, ${context.userId}, ${by})
        `;
        await tx`
          insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot)
          values (${crypto.randomUUID()}, ${plantId}, ${bar.woId}, 'plan', ${text}, ${context.userId},
                  ${JSON.stringify({ fromStart: edit.oldStart, fromEnd: edit.oldEnd, toStart: data.start, toEnd: data.end, reason: data.reason })})
        `;
      });
      const next = (await buildBars(plantId, "month")).bars.find((b) => b.woId === bar.woId);
      return next ?? bar;
    });
  });
