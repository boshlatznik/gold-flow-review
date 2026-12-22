/**
 * מסך סיכון אספקה: לכל פקע פתוחה — ימים שנותרו עד האספקה מול הערכה מההיסטוריה, ומאיפה ההערכה.
 *
 * • loadRisk: הרשימה, הספירות והדיוק. שומר את הערכת היום (delivery_estimates) — זה מנגנון הלמידה.
 * • riskCounts: הספירות לכפתור במסך הבית. lateCountFor: רק האיחורים, לנקודה בתפריט — שאילתה אחת, בלי ההיסטוריה.
 * • sendRiskUpdate: העדכון היומי — מה שנבחר במסך, אחרת רק התקועות; לכל שורה האיחור והסיבה. AI (אם מחובר) רק מנסח פתיח; המספרים מהחישוב.
 * • לכל שורה: איחור (ימי עבודה אחרי האספקה) בנפרד מתקיעה (ימים בתחנה בלי תנועה), וסיבה אחת (causeOf).
 * • setProductKind: קביעת "סוג מוצר" שחסר — רק בלחיצת מנהל, לפי הצעה מאותו מק״ט.
 *
 * מקורות: זמני תחנה = runs (סיום אחרון בכל שלב) ושחרור = תנועת release · שינויי אספקה וסיבות = delivery_slips
 *   · משפחת מוצר = "סוג מוצר" במפרט · עומס = פקעות פעילות באותה תחנה לפני הפקע בתור (queue_pos, ואחריו נדרש).
 *   עצירות מכונה: נרשמת רק "עצירה / שחרור מכונה" בלי סיבה — אין רישום תקלה, ולכן משתמשים רק בחריגת זמן תחנה.
 * לא עושה: לא משנה תאריך (המנהל מאשר בדיאלוג הקיים), לא חוסם שחרור או ייצור.
 */
import { aiFetch, aiKeyPresent } from "@/lib/mes/ai/client";
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { estimateDays } from "@/lib/mes/brief";
import { BriefError, iso, managerPlant, openJobs, plantDay } from "@/lib/mes/brief-api";
import { centerName, heDate, parseSpec } from "@/lib/mes/catalog";
import { isBusinessDay, isoDate } from "@/lib/mes/rules/business-days";
import { accuracy, causeOf, firstPerJob, mailRows, estimateRemaining, familyOf, hiddenReason, lateText, median, riskOf, STALE_DAYS, STUCK_DAYS, type Cause, type DoneJob, type Estimate, type RiskLevel } from "@/lib/mes/rules/delivery-risk";
import { calDays, shiftWorkdays, workdayGap } from "@/lib/mes/rules/gantt";
import { settle as settleWith, type Result } from "@/lib/mes/api/core";
import { captureSnap, writeMovement } from "@/lib/mes/api/movements";

const settle = <T>(fn: () => Promise<T>) => settleWith(fn, "לא הצלחתי לחשב את סיכון האספקה");

/** fromWaiting / toWaiting: השינוי היה מ"ממתין ללא תאריך" או אליו (התאריך שבצד הזה לא נחשב) */
export type SlipRow = { from: string; to: string; fromWaiting: boolean; toWaiting: boolean; reason: string; note: string; by: string; at: string };

export type RiskRow = {
  woId: string;
  woNo: string;
  status: string;
  customer: string;
  description: string;
  itemCode: string;
  family: string;
  stationId: string;
  station: string;
  remaining: string[];
  /** "" כשההזמנה ממתינה ללא תאריך (waiting) */
  due: string;
  /** "ממתין ללא תאריך": אין איחור ואין סיכון — רמה unknown */
  waiting: boolean;
  original: string;
  /** ימי עבודה עד האספקה (שלילי = עבר) */
  daysLeft: number;
  estimate: Estimate;
  level: RiskLevel;
  gap: number | null;
  /** כלל האצבע של מסך ההתראות — מוצג רק כשאין מספיק היסטוריה, ומסומן ככזה */
  rough: number;
  slips: SlipRow[];
  /** הסיבה האחרונה. "אחר" מוצג עם הפירוט ולא נספר כסיבה */
  lastReason: string;
  customerSlips: { count: number; days: number; afterChange: number | null; afterSample: number };
  /** מה חסר בנתונים — השורה נשארת ואומרת את זה */
  missing: string[];
  /** יום פתיחת הפקע */
  opened: string;
  /** נפתחה אחרי תאריך האספקה — האיחור לא נוצר ברצפה */
  openedAfterDue: boolean;
  /** ימי עבודה אחרי האספקה (0 = עוד לא עבר) */
  daysLate: number;
  /** ימי עבודה בתחנה הנוכחית */
  daysInStation: number;
  /** ימי עבודה בלי תנועה ברצפה (התחלה, דיווח כמות, קידום, עצירה) — מהכניסה לתחנה או מהתנועה האחרונה */
  stuckDays: number;
  /** דווחה כמות באחת התחנות */
  reported: boolean;
  /** בתחנת הייצור האחרונה */
  atLastStation: boolean;
  /** הסיבה העיקרית — אחת */
  cause: Cause;
  /** "X ימי עבודה אחרי האספקה", או "פער ±N מול ההערכה" — לא "פער" בלי הערכה */
  lateText: string;
  /** הצעה לסוג מוצר כשחסר: מהזמנה קודמת של אותו מק״ט — רק הצעה, המנהל קובע */
  suggestKind: { kind: string; fromWoNo: string } | null;
};

export type RiskBoard = {
  today: string;
  counts: Record<RiskLevel, number>;
  accuracy: { days: number | null; sample: number };
  rows: RiskRow[];
  /** לא בסיכון של היום (מוסתרות כברירת מחדל): ממתינות למשלוח, וישנות מהמערכת הישנה */
  hidden: { ship: RiskRow[]; stale: RiskRow[] };
};

type StepRow = { wo_id: string; center_id: string; seq: number; status: string; fin: string | null; queue_pos: number | null };

const ymd = (v: unknown) => iso(v);

/**
 * "סוג מוצר" בלי להעביר את כל המפרט: הערך כמו שהוא כתוב ב־JSON (טקסט או מספר), ו־parseSpec מפרק אותו כרגיל.
 * ביטוי ולא ::jsonb — מפרט שבור היה מפיל את כל השאילתה, ו־parseSpec סולח עליו. מרכאות בתוך טקסט אחר כתובות \" ולא נתפסות.
 */
const SPEC_KIND = String.raw`"productKind"[[:space:]]*:[[:space:]]*("(?:[^"\\]|\\.)*"|-?[0-9][^,}[:space:]]*)`;
const kindOf = (token: string | null) => (token ? parseSpec(`{"productKind":${token}}`).productKind : "");

export async function readHistory(plantId: string): Promise<DoneJob[]> {
  const sql = await getSql();
  // רק עבודות שכל התחנות שלהן הסתיימו: לאחרות אין מדידה אמינה, והן רוב הפקעות (יבוא בלי דיווחים), אז הן לא נקראות בכלל.
  // ולא פקעות מהמערכת הישנה: הן נכנסו באמצע הדרך (ניתוב מהתחנה שבה היו), ו־created_at שלהן הוא יום היבוא — אין להן מדידה של התחנות
  const rows = await sql<{ id: string; customer: string; item_code: string; kind: string | null; center_id: string; seq: number; fin: string; rel: string | null; opened: string | null; first_start: string | null }>`
    with finished as materialized (
      select r.step_id, max(r.finished_at) as fin
      from runs r where r.plant_id = ${plantId} and r.finished_at is not null
      group by r.step_id
    ), started as materialized (
      select r.work_order_id, min(r.started_at) as first_start
      from runs r where r.plant_id = ${plantId}
      group by r.work_order_id
    ), kept as materialized (
      select w.id, w.order_id
      from work_orders w
      join route_steps s on s.work_order_id = w.id and s.center_id <> 'ship'
      left join finished f on f.step_id = s.id
      where w.plant_id = ${plantId} and w.status = 'done' and w.sheet_ups = 0
        and w.created_at > now() - interval '400 days' and coalesce(trim(w.legacy_no), '') = ''
      group by w.id
      having count(*) = count(f.step_id)
    ), jobs as materialized (
      select k.id, o.customer, o.item_code, substring(o.spec from ${SPEC_KIND}) as kind,
             (select (w.created_at at time zone 'Asia/Jerusalem')::date::text from work_orders w where w.id = k.id) as opened,
             (select (min(m.created_at) at time zone 'Asia/Jerusalem')::date::text from movements m
               where m.work_order_id = k.id and m.plant_id = ${plantId} and m.kind = 'release' and m.undone_at is null) as rel
      from kept k join orders o on o.id = k.order_id and o.plant_id = ${plantId}
    )
    select j.id, j.customer, j.item_code, j.kind, s.center_id, s.seq,
           (f.fin at time zone 'Asia/Jerusalem')::date::text as fin, j.rel, j.opened,
           (st.first_start at time zone 'Asia/Jerusalem')::date::text as first_start
    from jobs j
    join route_steps s on s.work_order_id = j.id and s.center_id <> 'ship'
    join finished f on f.step_id = s.id
    left join started st on st.work_order_id = j.id
    order by j.id, s.seq
  `;
  const byWo = new Map<string, typeof rows>();
  for (const r of rows) byWo.set(r.id, [...(byWo.get(r.id) ?? []), r]);
  const jobs: DoneJob[] = [];
  for (const [woId, steps] of byWo) {
    // התחנה הראשונה נמדדת מהשחרור, ובלי תנועת שחרור (רוב הפקעות: פיצול, משטחים) — מפתיחת הפקע. לא מהריצה הראשונה שלה:
    // עובד שלוחץ התחלה וסיום ברגע אחד עשה מכל תחנה "0 ימים", וההערכה למדה ש"נגמר היום" (the owner 13.12.2026, db-read supply-risk-history)
    const head = steps[0]!;
    let from = head.rel || (head.opened && head.opened < head.fin ? head.opened : "") || head.first_start || head.fin;
    const stations = steps.map((s) => {
      const days = Math.max(0, workdayGap(from, s.fin, isBusinessDay));
      from = s.fin;
      return { centerId: s.center_id, days };
    });
    jobs.push({ woId, itemCode: steps[0]!.item_code, family: familyOf(kindOf(steps[0]!.kind)), customer: steps[0]!.customer, doneDay: from, stations });
  }
  return jobs;
}

/** שעות ריצה חציוניות לפקע בכל תחנה (סכום הריצות של השלב) */
async function handsOn(plantId: string): Promise<Map<string, number>> {
  const sql = await getSql();
  const rows = await sql<{ center_id: string; hours: number }>`
    select s.center_id, (sum(extract(epoch from (r.finished_at - r.started_at))) / 3600)::float8 as hours
    from runs r join route_steps s on s.id = r.step_id
    where r.plant_id = ${plantId} and r.finished_at is not null and r.started_at > now() - interval '400 days'
    group by s.id, s.center_id
  `;
  const by = new Map<string, number[]>();
  for (const r of rows) by.set(r.center_id, [...(by.get(r.center_id) ?? []), Number(r.hours)]);
  return new Map([...by].map(([k, v]) => [k, median(v)]));
}

export async function computeRisk(plantId: string, save: boolean): Promise<RiskBoard> {
  const sql = await getSql();
  const today = plantDay();
  const history = await readHistory(plantId);
  const hours = await handsOn(plantId);
  const rough = new Map((await openJobs(plantId)).map((j) => [j.woId, estimateDays(j)]));
  const open = await sql<{ id: string; wo_no: string; status: string; customer: string; item_code: string; description: string; spec: string; due: unknown; waiting: boolean; orig: unknown; comb_code: string | null; sheet_ups: number; rel: string | null; order_id: string; legacy_no: string | null; opened: string | null; last_move: string | null; reported: boolean }>`
    select w.id, w.wo_no, w.status, w.legacy_no, o.customer, o.item_code, o.description, o.spec, coalesce(w.due_date, o.due_date) as due, o.original_due_date as orig,
           (w.due_date is null and o.due_waiting) as waiting,
           w.comb_code, w.sheet_ups, w.order_id,
           (w.created_at at time zone 'Asia/Jerusalem')::date::text as opened,
           (select (min(m.created_at) at time zone 'Asia/Jerusalem')::date::text from movements m
             where m.work_order_id = w.id and m.kind = 'release' and m.undone_at is null) as rel,
           -- תנועה ברצפה: התחלה, דיווח כמות, קידום, עצירה, וריצות (לא הוראות, ניתוב או הדפסה)
           (greatest(
              (select max(m.created_at) from movements m where m.work_order_id = w.id and m.undone_at is null and m.kind in ('start', 'qty', 'finish', 'clear')),
              (select max(greatest(r.started_at, r.setup_done_at, r.finished_at)) from runs r where r.work_order_id = w.id)
            ) at time zone 'Asia/Jerusalem')::date::text as last_move,
           (exists (select 1 from runs r where r.work_order_id = w.id and r.good_qty > 0)
             or exists (select 1 from movements m where m.work_order_id = w.id and m.undone_at is null and m.kind in ('qty', 'finish'))) as reported
    from work_orders w join orders o on o.id = w.order_id
    where w.plant_id = ${plantId} and w.status in ('draft', 'released')
  `;
  // מחסן סופרמרקט: משטח של הזמנת stock שלא נמשך לא נספר ב"ממתינות למשלוח" (rules/supply-mode.ts)
  const offField = await (await import("@/lib/mes/stock-filter.server")).offFieldWoIds(sql, plantId);
  const steps = await sql<StepRow>`
    select s.work_order_id as wo_id, s.center_id, s.seq, s.status, s.queue_pos,
           (select (max(r.finished_at) at time zone 'Asia/Jerusalem')::date::text from runs r where r.step_id = s.id) as fin
    from route_steps s join work_orders w on w.id = s.work_order_id
    where w.plant_id = ${plantId} and w.status in ('draft', 'released')
    order by s.work_order_id, s.seq
  `;
  const stepsOf = new Map<string, StepRow[]>();
  for (const s of steps) stepsOf.set(s.wo_id, [...(stepsOf.get(s.wo_id) ?? []), s]);
  const dueOf = new Map(open.map((w) => [w.id, ymd(w.due)]));
  const slipRows = await sql<{ order_id: string; customer: string; from_date: unknown; to_date: unknown; from_waiting: boolean; to_waiting: boolean; reason: string; note: string; changed_by_name: string; created_at: unknown }>`
    select s.order_id, o.customer, s.from_date, s.to_date, s.from_waiting, s.to_waiting, s.reason, s.note, s.changed_by_name, s.created_at
    from delivery_slips s join orders o on o.id = s.order_id
    where s.plant_id = ${plantId}
    order by s.created_at
  `;
  // אחרי שינוי תאריך: כמה ימים באמת לקח (סיום בפועל מול התאריך החדש), לעבודות שהסתיימו
  const doneOfOrder = new Map<string, string>();
  for (const r of await sql<{ order_id: string; done: string | null }>`
    select w.order_id, (max(r.finished_at) at time zone 'Asia/Jerusalem')::date::text as done
    from work_orders w join runs r on r.work_order_id = w.id
    where w.plant_id = ${plantId} and w.status = 'done' group by w.order_id
  `) if (r.done) doneOfOrder.set(r.order_id, r.done);
  // סוג מוצר מהזמנה קודמת של אותו מק״ט (החדשה ביותר) — הצעה בלבד
  const kindOfItem = new Map<string, { kind: string; fromWoNo: string }>();
  for (const r of await sql<{ item_code: string; spec: string; wo_no: string }>`
    select o.item_code, o.spec, coalesce((select w.wo_no from work_orders w where w.order_id = o.id order by w.created_at desc limit 1), '') as wo_no
    from orders o
    where o.plant_id = ${plantId} and o.item_code <> '' and o.spec like '%productKind%'
    order by o.created_at desc
  `) {
    const kind = parseSpec(r.spec).productKind.trim();
    if (kind && !kindOfItem.has(r.item_code)) kindOfItem.set(r.item_code, { kind, fromWoNo: r.wo_no });
  }
  const since90 = shiftDays(today, -90);
  const legacyOf = new Map(open.map((w) => [w.id, Boolean((w.legacy_no ?? "").trim())]));
  const all: RiskRow[] = open.map((w) => {
    const route = (stepsOf.get(w.id) ?? []).filter((s) => s.center_id !== "ship");
    const all = stepsOf.get(w.id) ?? [];
    const remainingSteps = route.filter((s) => s.status !== "done");
    const active = all.find((s) => s.status === "active");
    // ממתין ללא תאריך: התאריך האחרון שמתחת לא נחשב
    const due = w.waiting ? "" : ymd(w.due);
    const missing: string[] = [];
    if (w.waiting) missing.push("ממתין ללא תאריך — אין תאריך אספקה להשוות אליו");
    else if (!due) missing.push("אין תאריך אספקה");
    if (!all.length) missing.push("עדיין אין ניתוב — אין ממה להעריך");
    // כמה ימים כבר בתחנה הנוכחית: מסיום התחנה הקודמת (או מהשחרור)
    const prevDone = route.filter((s) => s.status === "done").at(-1)?.fin ?? null;
    const entered = active && active.center_id !== "ship" ? prevDone || w.rel || today : today;
    const elapsed = w.status === "released" ? Math.max(0, workdayGap(entered, today, isBusinessDay)) : 0;
    // עומס: פקעות פעילות באותה תחנה לפני הפקע בתור
    let ahead = 0;
    if (active && active.center_id !== "ship") {
      const peers = steps
        .filter((s) => s.status === "active" && s.center_id === active.center_id)
        .sort((a, b) => (a.queue_pos ?? 1e9) - (b.queue_pos ?? 1e9) || (dueOf.get(a.wo_id) ?? "9").localeCompare(dueOf.get(b.wo_id) ?? "9"));
      ahead = Math.max(0, peers.findIndex((s) => s.wo_id === w.id));
    }
    const family = familyOf(parseSpec(w.spec).productKind);
    const suggestKind = family ? null : kindOfItem.get(w.item_code) ?? null;
    if (!family) missing.push("אין \"סוג מוצר\" במפרט — משווים רק לאותו מק״ט");
    const estimate = estimateRemaining({
      itemCode: w.item_code,
      family,
      customer: w.customer,
      remaining: remainingSteps.map((s) => s.center_id),
      elapsedAtCurrent: elapsed,
      ahead,
      handsOnHours: active ? hours.get(active.center_id) ?? 0 : 0,
      history,
      customerSince: since90,
    });
    if (estimate.days === null) missing.push(`מעט היסטוריה: ${estimate.sample} עבודות דומות (צריך 5)`);
    if (estimate.missing.length) missing.push(`אין מדידות לתחנות: ${estimate.missing.map(centerName).join(", ")}`);
    const daysLeft = due ? workdayGap(today, due, isBusinessDay) : 0;
    const { level, gap } = due ? riskOf(daysLeft, estimate.days) : { level: "unknown" as const, gap: null };
    const slips = slipRows
      .filter((s) => s.order_id === w.order_id)
      .map((s) => ({ from: ymd(s.from_date), to: ymd(s.to_date), fromWaiting: Boolean(s.from_waiting), toWaiting: Boolean(s.to_waiting), reason: s.reason, note: s.note, by: s.changed_by_name, at: ymd(s.created_at) }));
    const last = slips.at(-1);
    const custSlips = slipRows.filter((s) => s.customer === w.customer && ymd(s.created_at) >= since90);
    const opened = w.opened ?? "";
    const openedAfterDue = Boolean(due && opened && opened > due);
    const daysLate = due ? Math.max(0, -daysLeft) : 0;
    const station = w.status === "draft" ? "עדיין לא שוחררה" : active ? centerName(active.center_id) : "בלי תחנה פעילה";
    // בלי תנועה: מהכניסה לתחנה, או מהתנועה האחרונה אם מאוחרת יותר
    const since = w.last_move && w.last_move > entered ? w.last_move : entered;
    const stuckDays = w.status === "released" ? Math.max(0, workdayGap(since, today, isBusinessDay)) : 0;
    const lastReason = last ? (last.reason === "אחר" ? `אחר: ${last.note || "בלי פירוט"}` : last.reason) : "";
    const overrun = estimate.stations.find((s) => s.overrun);
    const cause = causeOf({
      status: w.status,
      openedAfterDue,
      reported: Boolean(w.reported),
      stuckDays,
      stuckLimit: STUCK_DAYS,
      station,
      overrunAt: overrun ? centerName(overrun.centerId) : "",
      lastReason,
    });
    const after = slipRows
      .filter((s) => s.customer === w.customer && doneOfOrder.has(s.order_id) && !s.to_waiting)
      .map((s) => workdayGap(ymd(s.to_date), doneOfOrder.get(s.order_id)!, isBusinessDay));
    return {
      woId: w.id,
      woNo: w.wo_no,
      status: w.status,
      customer: w.customer,
      description: w.description,
      itemCode: Number(w.sheet_ups) > 0 && w.comb_code ? w.comb_code : w.item_code,
      family,
      stationId: active?.center_id ?? "",
      station,
      remaining: remainingSteps.map((s) => centerName(s.center_id)),
      due,
      waiting: Boolean(w.waiting),
      original: ymd(w.orig) || ymd(w.due),
      daysLeft,
      estimate,
      level,
      gap,
      rough: rough.get(w.id) ?? 0,
      slips,
      lastReason,
      customerSlips: {
        count: custSlips.length,
        days: custSlips.reduce((n, s) => n + Math.max(0, calDays(ymd(s.from_date), ymd(s.to_date))), 0),
        afterChange: after.length ? Math.round(median(after) * 10) / 10 : null,
        afterSample: after.length,
      },
      missing,
      opened,
      openedAfterDue,
      daysLate,
      daysInStation: elapsed,
      stuckDays,
      reported: Boolean(w.reported),
      atLastStation: w.status === "released" && Boolean(active) && remainingSteps.length === 1 && remainingSteps[0]!.center_id === active!.center_id,
      cause,
      lateText: lateText({ daysLate, gap, hasEstimate: estimate.days !== null }),
      suggestKind,
    };
  });
  all.sort((a, b) => rank(b) - rank(a) || (a.due || "9").localeCompare(b.due || "9"));
  // רק מה שבסיכון של היום: בלי ממתינות למשלוח (הייצור הסתיים) ובלי ישנות מהמערכת הישנה
  const staleBefore = shiftDays(today, -STALE_DAYS);
  const hidden: RiskBoard["hidden"] = { ship: [], stale: [] };
  const rows: RiskRow[] = [];
  for (const r of all) {
    const why = hiddenReason({ stationId: r.stationId, legacy: legacyOf.get(r.woId) ?? false, due: r.due }, staleBefore);
    if (why === "ship" && offField.has(r.woId)) continue;
    if (why) hidden[why].push(r);
    else rows.push(r);
  }
  if (save) {
    for (const r of rows) {
      if (r.estimate.days === null) continue;
      const finish = shiftWorkdays(today, Math.ceil(r.estimate.days), isBusinessDay);
      await sql`
        insert into delivery_estimates (id, plant_id, work_order_id, est_day, est_days, est_finish, due, level, sample)
        values (${crypto.randomUUID()}, ${plantId}, ${r.woId}, ${today}, ${r.estimate.days}, ${finish}, ${r.due || null}, ${r.level}, ${r.estimate.sample})
        on conflict (work_order_id, est_day) do update set est_days = excluded.est_days, est_finish = excluded.est_finish, due = excluded.due, level = excluded.level, sample = excluded.sample
      `;
    }
  }
  // דיוק: הערכות של 30 הימים האחרונים לפקעות שכבר הסתיימו, מול הסיום בפועל
  const done = new Map(history.map((h) => [h.woId, h.doneDay]));
  const past = await sql<{ work_order_id: string; est_day: unknown; est_finish: unknown }>`
    select work_order_id, est_day, est_finish from delivery_estimates where plant_id = ${plantId} and est_day >= ${shiftDays(today, -30)}::date
  `;
  // הערכה אחת לכל פקע (הראשונה בתקופה), כך שהמספר הוא פקעות ולא ימים של אותה פקע
  const errors = firstPerJob(past.filter((p) => done.has(p.work_order_id)).map((p) => ({ woId: p.work_order_id, estDay: ymd(p.est_day), finish: ymd(p.est_finish) })))
    .map((p) => workdayGap(p.finish, done.get(p.woId)!, isBusinessDay));
  const counts: Record<RiskLevel, number> = { late: 0, risk: 0, ok: 0, unknown: 0 };
  for (const r of rows) counts[r.level] += 1;
  return { today, counts, accuracy: accuracy(errors), rows, hidden };
}

/** הגרוע למעלה: באיחור, אחר כך לפי הפער; לא ידוע אחרי הסיכון */
function rank(r: RiskRow): number {
  if (r.level === "late") return 10_000 + (r.gap ?? 0);
  if (r.level === "risk") return 5_000 + (r.gap ?? 0);
  if (r.level === "unknown") return 1_000 - Math.max(0, r.daysLeft);
  return -(r.daysLeft - (r.estimate.days ?? 0));
}

function shiftDays(day: string, n: number): string {
  const d = new Date(`${day}T12:00:00`);
  d.setDate(d.getDate() + n);
  return isoDate(d);
}

/**
 * /brief: the full risk board (a year of history, and an estimate upsert per open job) at most once a minute per plant (audit
 * 2026-12, PR-7: it ran on every open). Its own actions (setProductKind, sendRiskUpdate) clear it, so what they change shows at once
 */
export const RISK_BOARD_CACHE = "risk-board";
export const RISK_BOARD_TTL_S = 60;

export const loadRisk = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<RiskBoard>> => {
    return settle(async () => {
      const plantId = await managerPlant(context.userId);
      const { cachedForPlant } = await import("@/lib/mes/plant-cache.server");
      return cachedForPlant(RISK_BOARD_CACHE, plantId, () => computeRisk(plantId, true), RISK_BOARD_TTL_S);
    });
  });

/** ספירות לכפתור במסך הבית: החישוב המלא כבד (היסטוריה של שנה), ומסך הבית נטען הרבה — שמירה ל־3 דקות לכל מפעל */
const countsCache = new Map<string, { at: number; counts: RiskBoard["counts"] }>();
const COUNTS_TTL_MS = 3 * 60 * 1000;
/** ריצה שבדרך: מי שמבקש בזמן הזה מחכה לה, ולא מריץ עוד אחת. ריצה תקועה (לחיבור למסד אין מגבלת זמן) לא מחזיקה את כולם: אחרי אותן 3 דקות מתחילים מחדש */
const countsRunning = new Map<string, { at: number; run: Promise<RiskBoard["counts"]> }>();

/** הספירות של מפעל, עם אותה שמירה ל־3 דקות */
export async function riskCountsFor(plantId: string): Promise<Record<RiskLevel, number>> {
  const hit = countsCache.get(plantId);
  if (hit && Date.now() - hit.at < COUNTS_TTL_MS) return hit.counts;
  const running = countsRunning.get(plantId);
  if (running && Date.now() - running.at < COUNTS_TTL_MS) return running.run;
  const run: Promise<RiskBoard["counts"]> = computeRisk(plantId, false)
    .then(({ counts }) => {
      // בוטלה באמצע (forgetCounts) או שרצה אחריה חדשה: התשובה כבר ישנה
      if (countsRunning.get(plantId)?.run === run) countsCache.set(plantId, { at: Date.now(), counts });
      return counts;
    })
    .finally(() => {
      if (countsRunning.get(plantId)?.run === run) countsRunning.delete(plantId);
    });
  countsRunning.set(plantId, { at: Date.now(), run });
  return run;
}

async function forgetCounts(plantId: string): Promise<void> {
  countsCache.delete(plantId);
  countsRunning.delete(plantId);
  // the /brief board too: the same change shows there at once (a dynamic import: this file is also loaded by the screen)
  await import("@/lib/mes/plant-cache.server").then((m) => m.forgetForPlant(RISK_BOARD_CACHE, plantId)).catch(() => undefined);
}

/**
 * כמה פקעות באיחור, לנקודה בתפריט הניהול (api/home todayDot), בלי החישוב המלא: באיחור תלוי רק בתאריך (riskOf: daysLeft < 0),
 * אז אין צורך בהיסטוריה. אותם כללים כמו computeRisk — שורה נספרת רק אם היא על הלוח של /brief (בדיקה משווה). בלי שמירה: מדויק בכל קריאה.
 */
export async function lateCountFor(plantId: string): Promise<number> {
  const sql = await getSql();
  const today = plantDay();
  const staleBefore = shiftDays(today, -STALE_DAYS);
  const open = await sql<{ due: unknown; waiting: boolean; legacy_no: string | null; station: string | null }>`
    select coalesce(w.due_date, o.due_date) as due, (w.due_date is null and o.due_waiting) as waiting, w.legacy_no,
           (select s.center_id from route_steps s where s.work_order_id = w.id and s.status = 'active' order by s.seq limit 1) as station
    from work_orders w join orders o on o.id = w.order_id
    where w.plant_id = ${plantId} and w.status in ('draft', 'released')
  `;
  let late = 0;
  for (const w of open) {
    const due = w.waiting ? "" : ymd(w.due);
    if (!due || hiddenReason({ stationId: w.station ?? "", legacy: Boolean((w.legacy_no ?? "").trim()), due }, staleBefore)) continue;
    if (riskOf(workdayGap(today, due, isBusinessDay), null).level === "late") late += 1;
  }
  return late;
}

export const riskCounts = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<Record<RiskLevel, number>>> => {
    return settle(async () => riskCountsFor(await managerPlant(context.userId)));
  });

/** שורת עדכון: האיחור והסיבה, בלי ניסוח. בלי הערכה — ימים אחרי האספקה, לא "פער" */
export function updateLine(r: RiskRow): string {
  const late = r.lateText ? ` · ${r.lateText}` : "";
  const why = r.cause.text
    ? ` · ${r.cause.text}`
    : r.estimate.ahead
      ? ` · ${r.estimate.ahead} פקעות לפניה ב${r.station}`
      : "";
  return `${r.level === "late" ? "איחור" : r.level === "risk" ? "סיכון" : "מעקב"} · פקע ${r.woNo} · ${r.customer} · אספקה ${heDate(r.due)}${late}${why}`;
}

async function phrase(lines: string[]): Promise<string> {
  const plain = lines.length ? `${lines.length} עבודות דורשות טיפול היום.` : "אין היום עבודות תקועות או בסיכון.";
  const key = aiKeyPresent();
  if (!key || !lines.length) return plain;
  try {
    const res = await aiFetch(
      {
        model: "grok-4.5",
        temperature: 0,
        max_tokens: 300,
        messages: [
          {
            role: "system",
            content:
              "Write a 2-sentence Hebrew opening for a manager's morning email about delivery risk. " +
              "The list below is final: do not add, remove, re-rank or change any job, number, date or level. Do not repeat the list. Plain text only.",
          },
          { role: "user", content: lines.join("\n") },
        ],
      },
      { signal: AbortSignal.timeout(8000) },
    );
    if (!res.ok) return plain;
    const body = (await res.json()) as { choices?: { message?: { content?: string } }[] };
    const text = body.choices?.[0]?.message?.content?.trim() ?? "";
    return text ? text.slice(0, 600) : plain;
  } catch {
    return plain;
  }
}

export const sendRiskUpdate = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((data: { woIds?: string[] } | undefined) => ({
    woIds: Array.isArray(data?.woIds) ? data!.woIds.filter((id) => typeof id === "string").slice(0, 300) : undefined,
  }))
  .handler(async ({ context, data }): Promise<Result<{ to: string; count: number }>> => {
    return settle(async () => {
      const plantId = await managerPlant(context.userId);
      const board = await computeRisk(plantId, true);
      // מה שנבחר במסך (גם מוסתרות אם הוצגו), אחרת רק התקועות
      const pool = data.woIds?.length ? [...board.rows, ...board.hidden.ship, ...board.hidden.stale] : board.rows;
      const lines = mailRows(pool, data.woIds).map(updateLine);
      const summary = await phrase(lines);
      const sql = await getSql();
      const managers = await sql<{ email: string }>`
        select u.email from members m join "user" u on u.id = m.user_id
        where m.plant_id = ${plantId} and m.role = 'manager' and u.email <> ''
      `;
      const to = [...new Set(managers.map((row) => row.email.trim()).filter(Boolean))];
      if (!to.length) throw new BriefError("אין כתובת מייל למנהל");
      const key = process.env.RESEND_API_KEY;
      const from = process.env.MAIL_FROM;
      if (!key || !from) throw new BriefError("אין שרת דואר מחובר. הסקירה נשמרת במערכת, ואפשר להעתיק אותה למייל.");
      const text = `${summary}\n\n${lines.join("\n") || "אין התראות."}`;
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        body: JSON.stringify({ from, to, subject: "GOLD FLOW · סיכון אספקה יומי", text }),
      });
      if (!res.ok) throw new BriefError("שרת הדואר לא קיבל את העדכון");
      await sql`
        insert into daily_briefs (id, plant_id, brief_date, summary, payload, mailed_to)
        values (${crypto.randomUUID()}, ${plantId}, ${plantDay()}, ${summary}, ${JSON.stringify(lines)}, ${to.join(", ")})
      `;
      return { to: to.join(", "), count: lines.length };
    });
  });
/**
 * קביעת "סוג מוצר" להזמנה מהמסך (בדרך כלל לפי ההצעה מאותו מק״ט) — רק בלחיצה של מנהל, לא בשקט.
 * נרשם בתנועות של הפקע.
 */
export const setProductKind = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((data: { woId: string; kind: string }) => ({ woId: String(data?.woId ?? ""), kind: String(data?.kind ?? "").trim().slice(0, 80) }))
  .handler(async ({ context, data }): Promise<Result<{ kind: string }>> => {
    return settle(async () => {
      const plantId = await managerPlant(context.userId);
      if (!data.kind) throw new BriefError("צריך לבחור סוג מוצר");
      const sql = await getSql();
      const [w] = await sql<{ order_id: string; spec: string }>`
        select w.order_id, o.spec from work_orders w join orders o on o.id = w.order_id where w.id = ${data.woId} and w.plant_id = ${plantId}
      `;
      if (!w) throw new BriefError("הפקע לא נמצאה");
      const spec = { ...parseSpec(w.spec), productKind: data.kind };
      await sql`update orders set spec = ${JSON.stringify(spec)} where id = ${w.order_id}`;
      await writeMovement(plantId, data.woId, context.userId, "trait", `סוג מוצר נקבע: ${data.kind} (מסך סיכון אספקה)`, await captureSnap(plantId, data.woId, sql), sql);
      await forgetCounts(plantId);
      return { kind: data.kind };
    });
  });
