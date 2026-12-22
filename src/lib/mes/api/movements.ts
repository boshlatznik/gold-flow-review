/**
 * יומן התנועות של פקע — צילום מצב, רישום ושחזור.
 *
 * • captureSnap: צילום מצב הפקע (סטטוס, שלבים כולל סדר בתור, ריצות) לפני כל פעולה.
 * • writeMovement: רישום תנועה בטבלת movements עם הצילום, כדי שאפשר יהיה לבטל.
 * • applySnap: שחזור הפקע לצילום. משמש את undoMovement (inquiry.ts).
 * • openRunsOf / settleRuns: ביטול רק מחזיר לתחנה, ולא מחזיר עבודה למכונה.
 * כל הפונקציות מקבלות tx כשהן חלק מטרנזקציה: פעולה ותנועה נשמרות יחד או לא בכלל.
 *
 * לא עושה: לא מחליט אילו תנועות מותר לבטל (inquiry.ts) ולא קורא פקע למסך (workorder.ts).
 */
import { getSql, type Sql } from "@/lib/db";
import { dieOnMachine, isDieCenter } from "./dies";
import { skipInfoSteps } from "./info-steps";

type RunSnap = {
  id: string;
  stepId: string;
  machineId: string;
  operatorId: string;
  phase: string;
  goodQty: number;
  scrapQty: number;
  startedAt: string;
  setupDoneAt: string | null;
  finishedAt: string | null;
};

export type WoSnap = {
  status: string;
  qty?: number;
  grossQty?: number;
  /** קיבל תווית מיכל ועוד בתחנה: בצילום ישן אין, ואז לא נוגעים */
  boxedHere?: number;
  /** שלט הפקע שיצא בקידום יתרה: ביטול הקידום מוחק אותו */
  jobSignId?: string;
  /** פיצול פקע מהישנה (old-stations): ירד מהפקע גם מה שעבר שם הלאה מתחנה שנסגרה, בנוסף למה שיצא על המשטח */
  passedOn?: number;
  /** הכפלת החיתוך: undefined = לא נגעו, null = להחזיר ל"עוד לא הוכפלה" */
  cutStepId?: string | null;
  palletChildId?: string;
  /** משטח שאוחד: מאילו תת־פק״עות נלקח ההפרש, ותנועת "איחוד" שנרשמה בכל אחת (ביטול המשטח מחזיר אותן) */
  merged?: { woId: string; woNo: string; take: number; moveId: string }[];
  /** משטחי קומבינציה שאוחדו לפקע הזו: מה חוזר לכל אחד ולבנים שלו בביטול */
  comboMerge?: { woId: string; woNo: string; qty: number; moveId: string; snap: WoSnap; parts: { tPartId: string; tKidId: string; dKidId: string; partQty: number; kidQty: number; kidGross: number; swap?: { dPartId: string; tKid: string; dKid: string; tLinked: string; dLinked: string } }[] }[];
  /** משטח של קומבינציה: החלק של כל בן שעבר איתו (pallet-api: ComboPartMove) */
  comboParts?: { partId: string; childId: string; subId: string | null; share: number; childQty: number; childGross: number; linked: string; released?: boolean; signId?: string; heldAgain?: boolean; partQty?: number }[];
  steps: { id: string; seq: number; centerId: string; status: string; queuePos?: number | null; rework?: boolean; split?: boolean; cutMult?: boolean }[];
  runs: RunSnap[];
};

/** צילום מצב פקע לפני פעולה, כדי שאפשר יהיה לבטל אותה. tx: כשרץ בתוך withTransaction */
export async function captureSnap(plantId: string, woId: string, tx?: Sql): Promise<WoSnap> {
  const sql = tx ?? (await getSql());
  const wo = await sql<{ status: string; boxed_here: number }>`
    select status, boxed_here from work_orders where id = ${woId} and plant_id = ${plantId}
  `;
  const steps = await sql<{ id: string; seq: number; center_id: string; status: string; queue_pos: number | null; rework: boolean; split: boolean; cut_mult: boolean }>`
    select id, seq, center_id, status, queue_pos, rework, split, cut_mult from route_steps where work_order_id = ${woId} order by seq
  `;
  const runs = await sql<{
    id: string;
    step_id: string;
    machine_id: string;
    operator_id: string;
    phase: string;
    good_qty: number;
    scrap_qty: number;
    started_at: string;
    setup_done_at: string | null;
    finished_at: string | null;
  }>`
    select id, step_id, machine_id, operator_id, phase, good_qty, scrap_qty,
           started_at::text as started_at,
           setup_done_at::text as setup_done_at,
           finished_at::text as finished_at
    from runs
    where work_order_id = ${woId} and plant_id = ${plantId}
  `;
  return {
    status: wo[0]?.status ?? "draft",
    boxedHere: Number(wo[0]?.boxed_here) || 0,
    steps: steps.map((s) => ({
      id: s.id,
      seq: Number(s.seq),
      centerId: s.center_id,
      status: s.status,
      queuePos: s.queue_pos == null ? null : Number(s.queue_pos),
      rework: Boolean(s.rework),
      split: Boolean(s.split),
      cutMult: Boolean(s.cut_mult),
    })),
    runs: runs.map((r) => ({
      id: r.id,
      stepId: r.step_id,
      machineId: r.machine_id,
      operatorId: r.operator_id,
      phase: r.phase,
      goodQty: Number(r.good_qty),
      scrapQty: Number(r.scrap_qty),
      startedAt: r.started_at,
      setupDoneAt: r.setup_done_at,
      finishedAt: r.finished_at,
    })),
  };
}

export async function writeMovement(
  plantId: string,
  woId: string,
  actorId: string,
  kind: string,
  summary: string,
  snap: WoSnap,
  tx?: Sql,
): Promise<string> {
  const sql = tx ?? (await getSql());
  const id = crypto.randomUUID();
  await sql`
    insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot)
    values (
      ${id}, ${plantId}, ${woId}, ${kind}, ${summary}, ${actorId}, ${JSON.stringify(snap)}
    )
  `;
  return id;
}

/** שחזור מצב פקע מצילום. tx: כשקוראים מתוך withTransaction, כדי שהשחזור יהיה חלק מהטרנזקציה */
export async function applySnap(plantId: string, woId: string, snap: WoSnap, tx?: Sql) {
  const sql = tx ?? (await getSql());
  await sql`delete from runs where work_order_id = ${woId} and plant_id = ${plantId}`;
  await sql`delete from route_steps where work_order_id = ${woId}`;
  for (const step of snap.steps) {
    await sql`
      insert into route_steps (id, work_order_id, seq, center_id, status, queue_pos, rework, split, cut_mult)
      values (${step.id}, ${woId}, ${step.seq}, ${step.centerId}, ${step.status}, ${step.queuePos ?? null}, ${Boolean(step.rework)}, ${Boolean(step.split)}, ${Boolean(step.cutMult)})
    `;
  }
  for (const run of snap.runs) {
    await sql`
      insert into runs (
        id, plant_id, work_order_id, step_id, machine_id, operator_id, phase,
        good_qty, scrap_qty, started_at, setup_done_at, finished_at
      ) values (
        ${run.id}, ${plantId}, ${woId}, ${run.stepId}, ${run.machineId}, ${run.operatorId}, ${run.phase},
        ${run.goodQty}, ${run.scrapQty}, ${run.startedAt}, ${run.setupDoneAt}, ${run.finishedAt}
      )
    `;
  }
  await sql`
    update work_orders set status = ${snap.status}
    where id = ${woId} and plant_id = ${plantId}
  `;
  if (snap.jobSignId) await sql`delete from pallets where id = ${snap.jobSignId} and plant_id = ${plantId} and kind = 'job'`;
  if (typeof snap.boxedHere === "number") {
    await sql`update work_orders set boxed_here = ${snap.boxedHere} where id = ${woId} and plant_id = ${plantId}`;
  }
  if (snap.cutStepId !== undefined) {
    await sql`update work_orders set cut_step_id = ${snap.cutStepId} where id = ${woId} and plant_id = ${plantId}`;
  }
  if (typeof snap.qty === "number") {
    await sql`
      update work_orders
      set qty = ${snap.qty}, gross_qty = ${typeof snap.grossQty === "number" ? snap.grossQty : snap.qty}
      where id = ${woId} and plant_id = ${plantId}
    `;
  }
  // אחרי שחזור (ביטול צעד אחורה): תחנה אינפורמטיבית (נייר) שחזרה להיות השלב הפעיל — מדלגים עליה, כמו בכל מעבר
  await skipInfoSteps(sql, woId);
}

export type OpenRun = RunSnap & { centerId: string };

/** מה שעובד עכשיו על הפקע, לפני שחזור */
export async function openRunsOf(plantId: string, woId: string, tx: Sql): Promise<OpenRun[]> {
  const rows = await tx<{ id: string; step_id: string; machine_id: string; operator_id: string; phase: string; good_qty: number; scrap_qty: number; started_at: string; setup_done_at: string | null; center_id: string }>`
    select r.id, r.step_id, r.machine_id, r.operator_id, r.phase, r.good_qty, r.scrap_qty, r.started_at::text as started_at, r.setup_done_at::text as setup_done_at, s.center_id
    from runs r join route_steps s on s.id = r.step_id
    where r.work_order_id = ${woId} and r.plant_id = ${plantId} and r.finished_at is null
  `;
  return rows.map((r) => ({ id: r.id, stepId: r.step_id, machineId: r.machine_id, operatorId: r.operator_id, phase: r.phase, goodQty: Number(r.good_qty), scrapQty: Number(r.scrap_qty), startedAt: r.started_at, setupDoneAt: r.setup_done_at, finishedAt: null, centerId: r.center_id }));
}

/** ריצה פתוחה מהצילום שכבר לא עובדת חוזרת סגורה, עם מה שדווח בה (בעלים 5.11: "ביטול רק מחזיר לתחנה"), ולא תופסת מכונה */
export function settledSnap(snap: WoSnap, openBefore: OpenRun[], at = new Date().toISOString()): WoSnap {
  const live = new Set(openBefore.map((r) => r.id));
  return { ...snap, runs: snap.runs.map((r) => (r.finishedAt || live.has(r.id) ? r : { ...r, phase: "cleared", finishedAt: at })) };
}

/** אחרי שחזור: מה שעבד עד הביטול בתחנה שאליה חזרנו ממשיך לעבוד. עבודה בתחנה אחרת נעצרת, כי הפקע כבר לא שם */
export async function settleRuns(plantId: string, woId: string, snap: WoSnap, openBefore: OpenRun[], tx: Sql) {
  const active = new Set((await tx<{ id: string }>`select id from route_steps where work_order_id in (select w.id from work_orders w where w.id = ${woId} and w.plant_id = ${plantId}) and status = 'active'`).map((s) => s.id));
  for (const run of openBefore) {
    if (snap.status === "released" && active.has(run.stepId)) {
      await tx`
        insert into runs (id, plant_id, work_order_id, step_id, machine_id, operator_id, phase, good_qty, scrap_qty, started_at, setup_done_at, finished_at)
        values (${run.id}, ${plantId}, ${woId}, ${run.stepId}, ${run.machineId}, ${run.operatorId}, ${run.phase}, ${run.goodQty}, ${run.scrapQty}, ${run.startedAt}, ${run.setupDoneAt}, null)
        on conflict (id) do nothing
      `;
    } else if (await isDieCenter(tx, plantId, run.centerId)) {
      await dieOnMachine(tx, plantId, woId, false);
    }
  }
}
