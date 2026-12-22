/**
 * רצפת מפעל הניסיון (בעלים 24.10, פרוטוקול הבדיקה §4–6: "זה מה שמוכר"): הפקע שאושרה בהזמנה עולה לרצפה האמיתית של
 * GOLD FLOW — אותו מנוע (ניתוב, ריצות, פחת, משטחים = תת־פק״עות, צילומי מצב וביטול, שינוי תאריך) — באנגלית, במפעל
 * הניסיון בלבד. אין מנוע שני.
 *
 * • syncTrialFloor: התחנות והמכונות של הקונה → plant_stages + machines של המפעל (שמות באנגלית), כדי שהמנוע יעבוד עליהם.
 * • putOnFloor: פקע מהזמנה שאושרה: טיוטה → ניתוב (קדם דפוס, נייר, התחנות הדלוקות, מוכן למשלוח) → שחרור → קדם דפוס עובר
 *   מעצמו (הקובץ הוא ההזמנה), נייר מדולג (info-steps) — הפקע ממתינה בתחנה הראשונה שמייצרת כמות.
 * • trialJob: הפקע למסך: נפתח / טוב / פחת / בחלקים / ביתרה, הניתוב, החלקים (משטחים), התנועות ואיזו ניתנת לביטול.
 * • trialStart / trialReport: ריצה אחת בלחיצה (סטאפ + ייצור על מכונה פנויה של התחנה), ודיווח כמות טובה מצטבר עם כלל
 *   ה־10% של התחנה הראשונה (rules/first-station.ts). לחיצה כפולה (expectGood ישן) לא כופלת.
 * • trialPutBack: אחרי "חזרה למסך הפתיחה" (deleteWo) — אותו מספר פקע, בלי כפילות.
 * השאר — המנוע עצמו, שנפתח למפעלי ניסיון (trialAuthMiddleware + assertTrialOpen): reportScrap, createPallet,
 * finishStep, getInquiry / undoMovement, deleteWo, deleteOpenOrders (ביטול השורה עם סיבה), changeDueDate.
 *
 * לא עושה: לא מדפיס, לא שולח מייל, לא נוגע במפעל אחר (כל שאילתה לפי plant_id של הקונה).
 */
import { createServerFn } from "@tanstack/react-start";
import { trialAuthMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction, type Sql } from "@/lib/db";
import { chainEnd } from "@/lib/mes/rules/undo";
import { firstProducingStep, NOT_PRODUCING, overrunCheck } from "@/lib/mes/rules/first-station";
import { readStations, ROUTE_ORDER, STATION_CENTER, trialCenters, trialLocked, type TrialMachine, type TrialStations } from "@/modules/trial_demo/rules/trial";
import { CENTER_EN, trialLangOf, trialText, type TrialText } from "@/modules/trial_demo/rules/trial-text";
import { MesError, num, obj, requireMember, settle, str, type Member, type Result } from "@/lib/mes/api/core";
import { skipInfoSteps } from "@/lib/mes/api/info-steps";
import { analyzeUndo } from "@/lib/mes/api/inquiry";
import { captureSnap, writeMovement } from "@/lib/mes/api/movements";
import { readWo } from "@/lib/mes/api/workorder";

const settleTrial = <T>(fn: () => Promise<T>) => settle(fn, "Something went wrong · משהו השתבש");

/** הקונה: רק משתמש של מפעל ניסיון, עם השפה והנעילה שלו */
async function trialMember(userId: string): Promise<{ member: Member; t: TrialText; locked: boolean; stations: TrialStations }> {
  const member = await requireMember(userId, { trial: true });
  if (!member.trial) throw new MesError("רק למפעל ניסיון");
  const row = (await (await getSql())<{ lang: string; locks_at: string | Date; stations: string }>`select lang, locks_at, stations from trial_plants where plant_id = ${member.plantId}`)[0];
  if (!row) throw new MesError("רק למפעל ניסיון");
  return { member, t: trialText(trialLangOf(row.lang)), locked: trialLocked(row.locks_at), stations: readStations(row.stations) };
}

const centerEn = (id: string) => CENTER_EN[id] ?? id;

/* ───────────── התחנות והמכונות של המפעל — למנוע ───────────── */

/** כל התחנות שמפעל ניסיון יכול להחזיק, בסדר הרצפה (plant_stages); המכונה של כל תחנה שאינה דפוס — התחנה עצמה */
// לא ברמת המודול: ROUTE_ORDER בא מקובץ אחר, ובדפדפן קובץ זה יכול להיטען לפניו (בדיקת "every browser chunk loads as the first one")
const allCenters = () => ["prepress", "paper", ...ROUTE_ORDER.map((id) => STATION_CENTER[id]), "ship"];

/**
 * התחנות (plant_stages, באנגלית, רק הדלוקות פעילות) והמכונות (machines: כרטיס מכונה = מכונת דפוס; לכל תחנה אחרת
 * מכונה אחת בשם התחנה) — כדי שהמנוע (ניתוב, ריצות, משטחים) יעבוד על מפעל הניסיון כמו על מפעל רגיל.
 */
export async function syncTrialFloor(tx: Sql, plantId: string, machines: TrialMachine[], stations: TrialStations): Promise<void> {
  const active = new Set(trialCenters(stations));
  for (const [i, center] of allCenters().entries()) {
    await tx`
      insert into plant_stages (plant_id, id, name, col, position, active, builtin, box_labels)
      values (${plantId}, ${center}, ${centerEn(center)}, ${0}, ${i}, ${active.has(center)}, ${false}, ${false})
      on conflict (plant_id, id) do update set name = excluded.name, position = excluded.position, active = excluded.active
    `;
  }
  for (const [i, m] of machines.entries()) {
    await tx`
      insert into machines (id, plant_id, center_id, name, active) values (${`${plantId}:${m.id}`}, ${plantId}, ${"print"}, ${m.name || `Machine ${i + 1}`}, ${m.on})
      on conflict (id) do update set name = excluded.name, active = excluded.active
    `;
  }
  for (const center of allCenters().filter((c) => c !== "print" && c !== "prepress" && c !== "paper")) {
    await tx`
      insert into machines (id, plant_id, center_id, name, active) values (${`${plantId}:${center}`}, ${plantId}, ${center}, ${centerEn(center)}, ${active.has(center)})
      on conflict (id) do update set name = excluded.name, active = excluded.active
    `;
  }
}

/* ───────────── מהזמנה לרצפה ───────────── */

/**
 * פקע מהזמנה שאושרה, ישר לרצפה: טיוטה עם הניתוב של המפעל → שחרור (תנועה) → קדם דפוס עובר מעצמו (הקובץ הוא ההזמנה; תנועה)
 * → נייר מדולג → ממתינה בתחנה הראשונה שמייצרת כמות. אותו מספר פקע כמו בהזמנה; פקע שכבר ברצפה — נדחה (בלי כפילות).
 */
export async function putOnFloor(tx: Sql, member: Member, orderId: string, stations: TrialStations, t: TrialText): Promise<{ woId: string; woNo: string; centerId: string }> {
  const order = (await tx<{ id: string; job_no: string; qty_ordered: number; cancelled_at: string | null; aux: boolean }>`
    select id, job_no, qty_ordered, cancelled_at, aux from orders where id = ${orderId} and plant_id = ${member.plantId}
  `)[0];
  if (!order || order.cancelled_at || order.aux) throw new MesError(t.floorNoOrder);
  const existing = (await tx<{ id: string }>`
    select id from work_orders where plant_id = ${member.plantId} and order_id = ${order.id} and wo_no = ${order.job_no} and status <> 'cancelled' limit 1
  `)[0];
  if (existing) throw new MesError(t.floorAlreadyOn(order.job_no));
  const centers = trialCenters(stations);
  const qty = Math.max(1, Math.round(Number(order.qty_ordered)) || 1);
  const woId = crypto.randomUUID();
  await tx`
    insert into work_orders (id, plant_id, wo_no, order_id, qty, gross_qty, job_type, linked, status, created_by)
    values (${woId}, ${member.plantId}, ${order.job_no}, ${order.id}, ${qty}, ${qty}, ${"רגיל"}, ${""}, ${"draft"}, ${member.userId})
  `;
  await tx`update orders set qty_for_wo = ${qty}, gross_qty = ${qty} where id = ${order.id} and plant_id = ${member.plantId}`;
  for (const [i, center] of centers.entries()) {
    await tx`
      insert into route_steps (id, work_order_id, seq, center_id, status, rework, split, cut_mult)
      values (${crypto.randomUUID()}, ${woId}, ${i + 1}, ${center}, ${i === 0 ? "active" : "pending"}, ${false}, ${false}, ${false})
    `;
  }
  // שחרור + קדם דפוס עובר מעצמו (במפעל הניסיון הקובץ הוא ההזמנה) — תנועה אחת של המערכת (צילום אחד, לפני השחרור)
  const snap = await captureSnap(member.plantId, woId, tx);
  await tx`update work_orders set status = 'released' where id = ${woId}`;
  const pre = (await tx<{ id: string; seq: number }>`select id, seq from route_steps where work_order_id = ${woId} and center_id = 'prepress' and status = 'active'`)[0];
  if (pre) {
    await tx`update route_steps set status = 'done' where id = ${pre.id} and work_order_id = ${woId}`;
    const next = (await tx<{ id: string }>`select id from route_steps where work_order_id = ${woId} and status = 'pending' and seq > ${pre.seq} order by seq limit 1`)[0];
    if (next) await tx`update route_steps set status = 'active' where id = ${next.id} and work_order_id = ${woId}`;
    else await tx`update work_orders set status = 'done' where id = ${woId}`;
    await skipInfoSteps(tx, woId);
  }
  const at = (await tx<{ center_id: string }>`select center_id from route_steps where work_order_id = ${woId} and status = 'active' limit 1`)[0]?.center_id ?? "";
  await writeMovement(member.plantId, woId, member.userId, "release", `Released to the floor · ${centers.map(centerEn).join(" → ")} · prepress done by the system (the file is the order)${at ? ` · waiting at ${centerEn(at)}` : ""}`, snap, tx);
  const centerId = (await tx<{ center_id: string }>`select center_id from route_steps where work_order_id = ${woId} and status = 'active' limit 1`)[0]?.center_id ?? "";
  return { woId, woNo: order.job_no, centerId };
}

/** אחרי "חזרה למסך הפתיחה": הפקע חוזרת לרצפה באותו מספר (ההזמנה נשארה) */
export const trialPutBack = createServerFn({ method: "POST" })
  .validator((input: unknown) => str(obj(input).orderId, 80))
  .middleware([trialAuthMiddleware])
  .handler(async ({ data: orderId, context }): Promise<Result<{ woId: string; woNo: string; centerId: string }>> => {
    return settleTrial(async () => {
      const { member, t, locked, stations } = await trialMember(context.userId);
      if (locked) throw new MesError(t.locked);
      return withTransaction((tx) => putOnFloor(tx, member, orderId, stations, t));
    });
  });

/* ───────────── הפקע למסך ───────────── */

export type TrialJobPart = { id: string; woNo: string; qty: number; station: string; status: string };
export type TrialJobMove = { id: string; kind: string; summary: string; at: string; actor: string; undone: boolean; system: boolean };

export type TrialJobView = {
  id: string;
  woNo: string;
  status: string;
  customer: string;
  orderNo: string;
  orderId: string;
  itemCode: string;
  description: string;
  dueDate: string;
  originalDueDate: string;
  route: { centerId: string; status: string }[];
  /** התחנה הפעילה ("" — הפקע נגמרה) */
  station: string;
  /** נפתח (הגיע לתחנה) = טוב + פחת + בחלקים + ביתרה */
  opened: number;
  good: number;
  scrap: number;
  out: number;
  left: number;
  /** התחנה הראשונה שמייצרת כמות: עד limit (10% מעל מה שנפתח) בלי שאלה */
  first: boolean;
  limit: number;
  running: boolean;
  machine: string;
  parts: TrialJobPart[];
  parent: { id: string; woNo: string } | null;
  movements: TrialJobMove[];
  /** התנועה שאפשר לבטל עכשיו (האחרונה בלבד); "" — אין */
  undoable: string;
  /** למה האחרונה לא ניתנת לביטול (בשפת הקונה); "" — ניתנת */
  undoBlock: string;
};

/** תנועות שהמערכת רשמה בעצמה (שחרור, קדם דפוס) — לא מציעים לבטל */
const SYSTEM_SUMMARY = /^Released to the floor/;

async function readJob(sql: Sql, member: Member, woId: string, t: TrialText): Promise<TrialJobView> {
  let wo;
  try {
    wo = await readWo(member.plantId, woId);
  } catch {
    throw new MesError(t.floorNotFound);
  }
  const active = wo.steps.find((s) => s.status === "active") ?? null;
  const sums = active
    ? (await sql<{ good: number; scrap: number; out: number }>`
        select
          (select coalesce(sum(r.good_qty), 0) from runs r where r.work_order_id = ${wo.id} and r.plant_id = ${member.plantId} and r.step_id = ${active.id})::int as good,
          (select coalesce(sum(r.scrap_qty), 0) from runs r where r.work_order_id = ${wo.id} and r.plant_id = ${member.plantId} and r.step_id = ${active.id})::int as scrap,
          (select coalesce(sum(coalesce(pl.own_qty, pl.qty)), 0) from pallets pl
            where pl.source_wo_id = ${wo.id} and pl.plant_id = ${member.plantId} and from_center = ${active.centerId} and kind = 'split')::int as out
      `)[0]!
    : { good: 0, scrap: 0, out: 0 };
  const out = Number(sums.out) || 0;
  const scrap = Number(sums.scrap) || 0;
  // טוב שעוד בתחנה: מה שדווח (המנוע כבר מוריד מהריצה מה שיצא על משטח); ביתרה: מה שבתחנה ועוד לא דווח
  const good = Number(sums.good) || 0;
  const opened = active ? wo.qty + out + scrap : 0;
  const left = active ? Math.max(0, wo.qty - good) : 0;
  const fromParent = (await sql<{ n: number }>`
    select ((select count(*) from pallets pl where pl.dest_wo_id = ${wo.id} and pl.plant_id = ${member.plantId}) + (select count(*) from wo_parts p where p.child_wo_id = ${wo.id} and p.plant_id = ${member.plantId}))::int as n
  `)[0];
  const first = Boolean(active && firstProducingStep(wo.steps)?.id === active.id && Number(fromParent?.n) === 0);
  const parts = await sql<{ id: string; wo_no: string; qty: number; status: string; station: string | null }>`
    select w.id, w.wo_no, w.qty, w.status,
           (select s.center_id from route_steps s where s.work_order_id = w.id and s.status = 'active' limit 1) as station
    from work_orders w where w.plant_id = ${member.plantId} and w.linked = ${wo.woNo} and w.id <> ${wo.id} order by w.wo_no
  `;
  const parentRow = wo.linked
    ? (await sql<{ id: string; wo_no: string }>`select id, wo_no from work_orders where plant_id = ${member.plantId} and wo_no = ${wo.linked} and id <> ${wo.id} limit 1`)[0]
    : undefined;
  const moves = await sql<{ id: string; kind: string; summary: string; created_at: string; undone_at: string | null; actor: string | null }>`
    select m.id, m.kind, m.summary, m.created_at::text as created_at, m.undone_at::text as undone_at, p.display_name as actor
    from movements m left join people_names p on p.user_id = m.actor_id and p.plant_id = m.plant_id
    where m.work_order_id = ${wo.id} and m.plant_id = ${member.plantId} order by m.created_at desc
  `;
  const end = chainEnd(moves);
  let undoable = "";
  let undoBlock = "";
  if (end && !SYSTEM_SUMMARY.test(end.summary)) {
    const { preview } = await analyzeUndo(member.plantId, end.id);
    if (preview.block) undoBlock = preview.block.startsWith("חסום: ביטול רק מהקצה") ? t.undoNotLast : preview.block.includes("כבר בוטלה") ? t.undoAlready : t.undoBlocked;
    else undoable = end.id;
  }
  const machine = wo.activeRun?.machineName || (active ? ((await sql<{ name: string }>`select name from machines where plant_id = ${member.plantId} and center_id = ${active.centerId} and active order by name limit 1`)[0]?.name ?? "") : "");
  return {
    id: wo.id,
    woNo: wo.woNo,
    status: wo.status,
    customer: wo.customer,
    orderNo: wo.orderNo,
    orderId: wo.orderId,
    itemCode: wo.itemCode,
    description: wo.description,
    dueDate: wo.dueDate,
    originalDueDate: wo.originalDueDate,
    route: [...wo.steps].sort((a, b) => a.seq - b.seq).map((s) => ({ centerId: s.centerId, status: s.status })),
    station: active?.centerId ?? "",
    opened,
    good,
    scrap,
    out,
    left,
    first,
    limit: first ? Math.floor(opened * 1.1) : 0,
    running: Boolean(wo.activeRun),
    machine,
    parts: parts.map((p) => ({ id: p.id, woNo: p.wo_no, qty: Number(p.qty) || 0, station: p.station ?? "", status: p.status })),
    parent: parentRow ? { id: parentRow.id, woNo: parentRow.wo_no } : null,
    movements: moves.map((m) => ({ id: m.id, kind: m.kind, summary: m.summary, at: m.created_at, actor: m.actor ?? "", undone: Boolean(m.undone_at), system: SYSTEM_SUMMARY.test(m.summary) })),
    undoable,
    undoBlock,
  };
}

export const trialJob = createServerFn({ method: "GET" })
  .validator((input: unknown) => str(input, 80))
  .middleware([trialAuthMiddleware])
  .handler(async ({ data: woId, context }): Promise<Result<TrialJobView>> => {
    return settleTrial(async () => {
      const { member, t } = await trialMember(context.userId);
      return readJob(await getSql(), member, woId, t);
    });
  });

/* ───────────── ריצה ודיווח ───────────── */

type ActiveStep = { id: string; centerId: string };

/**
 * ריצה אחת בלחיצה: סטאפ + ייצור על מכונה פנויה של התחנה (למנוע יש ריצה פעילה אחת למכונה). אין מכונה פנויה — עוד מכונה
 * לתחנה (רק במפעל הניסיון). כבר רצה — אותה ריצה.
 */
async function ensureRun(tx: Sql, member: Member, woId: string, active: ActiveStep, t: TrialText, quiet = false): Promise<{ runId: string; machine: string }> {
  const open = (await tx<{ id: string; name: string }>`
    select r.id, m.name from runs r join machines m on m.id = r.machine_id
    where r.work_order_id = ${woId} and r.plant_id = ${member.plantId} and r.step_id = ${active.id} and r.phase in ('setup', 'run') limit 1
  `)[0];
  if (open) return { runId: open.id, machine: open.name };
  if (NOT_PRODUCING.includes(active.centerId)) throw new MesError(t.floorNoRunHere);
  let machine = (await tx<{ id: string; name: string }>`
    select m.id, m.name from machines m
    where m.plant_id = ${member.plantId} and m.center_id = ${active.centerId} and m.active
      and not exists (select 1 from runs r where r.machine_id = m.id and r.phase in ('setup', 'run'))
    order by m.name limit 1
  `)[0];
  if (!machine) {
    const n = Number((await tx<{ n: number }>`select count(*)::int as n from machines where plant_id = ${member.plantId} and center_id = ${active.centerId}`)[0]?.n) + 1;
    machine = { id: `${member.plantId}:${active.centerId}:${n}`, name: `${centerEn(active.centerId)} ${n}` };
    await tx`insert into machines (id, plant_id, center_id, name, active) values (${machine.id}, ${member.plantId}, ${active.centerId}, ${machine.name}, ${true})`;
  }
  const runId = crypto.randomUUID();
  const snap = await captureSnap(member.plantId, woId, tx);
  await tx`
    insert into runs (id, plant_id, work_order_id, step_id, machine_id, operator_id, phase, started_at, setup_done_at)
    values (${runId}, ${member.plantId}, ${woId}, ${active.id}, ${machine.id}, ${member.userId}, ${"run"}, now(), now())
  `;
  // quiet: הריצה נפתחה בתוך דיווח — התנועה של הדיווח מספרת גם על ההתחלה (שתי תנועות באותה טרנזקציה היו מקבלות אותה שעה)
  if (!quiet) await writeMovement(member.plantId, woId, member.userId, "start", `Started on ${machine.name} · ${centerEn(active.centerId)}`, snap, tx);
  return { runId, machine: machine.name };
}

async function activeStepOf(member: Member, woId: string, t: TrialText): Promise<{ wo: Awaited<ReturnType<typeof readWo>>; active: ActiveStep }> {
  let wo;
  try {
    wo = await readWo(member.plantId, woId);
  } catch {
    throw new MesError(t.floorNotFound);
  }
  if (wo.status !== "released") throw new MesError(t.floorNotOn);
  const active = wo.steps.find((s) => s.status === "active");
  if (!active) throw new MesError(t.floorNoStation);
  return { wo, active: { id: active.id, centerId: active.centerId } };
}

/** "Start": ריצה על המכונה (סטאפ + ייצור), כדי שדיווח, פחת, משטח וסיום יעבדו — בלחיצה אחת */
export const trialStart = createServerFn({ method: "POST" })
  .validator((input: unknown) => str(input, 80))
  .middleware([trialAuthMiddleware])
  .handler(async ({ data: woId, context }): Promise<Result<{ machine: string }>> => {
    return settleTrial(async () => {
      const { member, t, locked } = await trialMember(context.userId);
      if (locked) throw new MesError(t.locked);
      const { active } = await activeStepOf(member, woId, t);
      return withTransaction(async (tx) => ({ machine: (await ensureRun(tx, member, woId, active, t)).machine }));
    });
  });

export type TrialReportAnswer = {
  good: number;
  left: number;
  /** הדיווח לא נרשם: המסך הציג מספר ישן (לחיצה כפולה) — המספרים הנוכחיים חוזרים */
  stale?: boolean;
  /** התחנה הראשונה: מעל 10% מעל מה שנפתח — צריך אישור (overOk) או דחייה (overReject: עד מה שנפתח) */
  ask?: { over: number; pct: number; limit: number; capped: number };
};

/**
 * דיווח כמות טובה (מצטבר): בתחנה הראשונה עד 10% מעל מה שנפתח בלי שאלה, מעל — אישור הקונה (הכמות בפקע גדלה בהתאם) או
 * דחייה (נשאר בגובה מה שנפתח); בתחנה אחרת — לא יותר ממה שבתחנה. expectGood: מה שהמסך הציג — אחר (לחיצה כפולה,
 * טאבלט שני) — לא נרשם.
 */
export const trialReport = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { woId: str(o.woId, 80), good: num(o.good), expectGood: o.expectGood == null ? null : num(o.expectGood), overOk: o.overOk === true, overReject: o.overReject === true };
  })
  .middleware([trialAuthMiddleware])
  .handler(async ({ data, context }): Promise<Result<TrialReportAnswer>> => {
    return settleTrial(async () => {
      const { member, t, locked } = await trialMember(context.userId);
      if (locked) throw new MesError(t.locked);
      const { wo, active } = await activeStepOf(member, data.woId, t);
      if (NOT_PRODUCING.includes(active.centerId)) throw new MesError(t.floorNoRunHere);
      return withTransaction(async (tx) => {
        const sums = (await tx<{ good: number; scrap: number; out: number }>`
          select
            (select coalesce(sum(r.good_qty), 0) from runs r where r.work_order_id = ${wo.id} and r.plant_id = ${member.plantId} and r.step_id = ${active.id})::int as good,
            (select coalesce(sum(r.scrap_qty), 0) from runs r where r.work_order_id = ${wo.id} and r.plant_id = ${member.plantId} and r.step_id = ${active.id})::int as scrap,
            (select coalesce(sum(coalesce(pl.own_qty, pl.qty)), 0) from pallets pl
              where pl.source_wo_id = ${wo.id} and pl.plant_id = ${member.plantId} and from_center = ${active.centerId} and kind = 'split')::int as out
        `)[0]!;
        const out = Number(sums.out) || 0;
        // מה שדווח ועוד בתחנה (המנוע מוריד מהריצה מה שיצא על משטח)
        const goodHere = Number(sums.good) || 0;
        if (data.expectGood != null && data.expectGood !== goodHere) return { good: goodHere, left: Math.max(0, wo.qty - goodHere), stale: true };
        if (data.good <= 0) throw new MesError(t.floorEnterQty);
        const fromParent = (await tx<{ n: number }>`
          select ((select count(*) from pallets pl where pl.dest_wo_id = ${wo.id} and pl.plant_id = ${member.plantId}) + (select count(*) from wo_parts p where p.child_wo_id = ${wo.id} and p.plant_id = ${member.plantId}))::int as n
        `)[0];
        const first = firstProducingStep(wo.steps)?.id === active.id && Number(fromParent?.n) === 0;
        const opened = wo.qty + out + (Number(sums.scrap) || 0);
        let good = data.good;
        let grow = 0;
        if (first) {
          const check = overrunCheck(opened, goodHere + out, good);
          if (check.ask && data.overReject) good = check.capped;
          else if (check.ask && !data.overOk) return { good: goodHere, left: Math.max(0, wo.qty - goodHere), ask: { over: check.over, pct: check.pct, limit: check.limit, capped: check.capped } };
          if (good <= 0) throw new MesError(t.floorNothingLeft);
          // מעל מה שנפתח, באישור: הכמות בפקע גדלה — זה מה שממשיך לתחנה הבאה
          grow = Math.max(0, goodHere + good - wo.qty);
        } else if (goodHere + good > wo.qty) {
          throw new MesError(t.floorMoreThanStation(Math.max(0, wo.qty - goodHere)));
        }
        const { runId, machine } = await ensureRun(tx, member, wo.id, active, t, true);
        const snap = await captureSnap(member.plantId, wo.id, tx);
        snap.qty = wo.qty;
        snap.grossQty = wo.grossQty || wo.qty;
        await tx`update runs set good_qty = good_qty + ${good} where id = ${runId} and plant_id = ${member.plantId}`;
        if (grow > 0) await tx`update work_orders set qty = qty + ${grow}, gross_qty = gross_qty + ${grow} where id = ${wo.id} and plant_id = ${member.plantId}`;
        const total = goodHere + good;
        await writeMovement(
          member.plantId,
          wo.id,
          member.userId,
          "qty",
          `Reported ${good} good · ${total} so far at ${centerEn(active.centerId)}${wo.activeRun ? "" : " · started on"} ${machine}${grow ? ` · ${grow} above the opened quantity, approved` : ""}`,
          snap,
          tx,
        );
        return { good: total, left: Math.max(0, wo.qty + grow - total) };
      });
    });
  });
