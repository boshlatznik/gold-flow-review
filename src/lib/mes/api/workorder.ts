/**
 * פקע (הוראת עבודה): קריאה מלאה, ותמונת מצב לביטול תנועות.
 *
 * • readWo: כל מה שמסך צריך לדעת על פקע: ההזמנה, המפרט, הערות לתחנות, השלבים, חלקי קומבינציה, והאם יש דיווח פעיל.
 *   locked = כבר דווחה עבודה על הפקע, ולכן אסור לשנות לה ניתוב.
 *
 * לא עושה: רישום תנועות וצילומי מצב — אלה ב־movements.ts.
 */
import { createServerFn } from "@tanstack/react-start";
import { traitsWithParent } from "./inherit-traits";
// trialAuthMiddleware: פעולות שנפתחו גם למפעלי ניסיון (בעלים 24.10, רצפת הניסיון) — הבידוד לפי plant_id, הנעילה ב־assertTrialOpen
import { authMiddleware, trialAuthMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { parseSpec, type WoDetail } from "@/lib/mes/catalog";
import { parseStationNotes } from "@/lib/mes/note-ai";
import { noteLineDetails } from "@/lib/mes/rules/delivery-pack";
import { sideBShips, sideOf } from "@/lib/mes/rules/two-sided";
import { MesError, parseAfter, parseCenterTraits, requireMember, settle, str } from "./core";
import type { Result } from "./core";

/** inTx: קריאה בתוך טרנזקציה של הקורא (אחרי נעילה) — בלי זה קוראים בחיבור נפרד */
export async function readWo(plantId: string, woId: string, inTx?: import("@/lib/db").Sql): Promise<WoDetail> {
  const sql = inTx ?? (await getSql());
  const rows = await sql<{
    id: string;
    wo_no: string;
    legacy_no: string | null;
    qty: number;
    gross_qty: number;
    job_type: string;
    linked: string;
    sheet_ups: number;
    after_route: string | null;
    comb_code: string;
    status: string;
    qty_in_sheets: boolean;
    boxed_here: number;
    sheet_cut: number | null;
    cut_step_id: string | null;
    customer: string;
    order_no: string;
    kind: string | null;
    order_id: string;
    item_code: string;
    description: string;
    details: string;
    lot: string | null;
    due_date: string;
    due_waiting: boolean;
    original_due_date: string | null;
    units_per_hour: number;
    qty_ordered: number;
    per_sheet: number;
    spec: string;
    station_notes: string | null;
    center_traits: string | null;
  }>`
    select w.id, w.wo_no, w.legacy_no, w.qty, w.gross_qty, w.job_type, w.linked, w.sheet_ups, w.after_route, w.comb_code, w.status, w.qty_in_sheets, w.boxed_here, w.sheet_cut, w.cut_step_id,
           o.customer, o.order_no, o.kind, o.id as order_id, o.item_code, o.description, o.details, o.lot,
           coalesce(w.due_date, o.due_date) as due_date, (w.due_date is null and o.due_waiting) as due_waiting, o.original_due_date, o.units_per_hour, o.qty_ordered, o.per_sheet, o.spec, o.station_notes, o.center_traits
    from work_orders w
    join orders o on o.id = w.order_id
    where w.id = ${woId} and w.plant_id = ${plantId}
  `;
  const w = rows[0];
  if (!w) throw new MesError("הפקע לא נמצאה");
  // השאילתות שאחרי הפקע לא תלויות זו בזו: במקביל, סבב אחד במקום חמישה (ביצועים, בעלים 7.11 — מסך התחנה)
  // צד A של פקע דו צדדית: האם צד B שלו נבחר להישלח ללקוח (ואז ההצמדה לא מחכה לו). שאילתא רק בפקע דו צדדית שאינה צד B
  const sideA = sideOf({ woNo: w.wo_no, itemCode: w.item_code, description: w.description, jobType: w.job_type }) === "a";
  const [steps, partRows, combRows, runs, lockedRows, twinRows] = await Promise.all([
    sql<{ id: string; seq: number; center_id: string; status: string; rework: boolean; split: boolean; cut_mult: boolean }>`
    select id, seq, center_id, status, rework, split, cut_mult from route_steps
    where work_order_id = ${w.id}
    order by seq
  `,
    sql<{
    id: string;
    item_code: string;
    description: string;
    qty: number;
    ups: number;
    after_route: string;
    child_no: string | null;
    child_qty: number | null;
    lot: string | null;
    details: string | null;
  }>`
    select p.id, p.item_code, p.description, p.qty, p.ups, p.after_route, c.wo_no as child_no, c.qty as child_qty, po.lot, po.details
    from wo_parts p
    left join work_orders c on c.id = p.child_wo_id
    left join orders po on po.id = p.order_id
    where p.parent_wo_id = ${w.id}
    order by p.item_code
  `,
    w.comb_code
      ? sql<{ description: string }>`
          select description from items
          where plant_id = ${plantId} and item_code = ${w.comb_code}
          limit 1
        `
      : Promise.resolve([] as { description: string }[]),
    sql<{
    id: string;
    phase: string;
    machine_id: string;
    machine_name: string;
    good_qty: number;
    scrap_qty: number;
    started_at: string;
    operator_name: string | null;
  }>`
    select r.id, r.phase, r.machine_id, m.name as machine_name, r.good_qty, r.scrap_qty,
           r.started_at::text as started_at, mem.display_name as operator_name
    from runs r
    join machines m on m.id = r.machine_id
    left join people_names mem on mem.user_id = r.operator_id
    where r.work_order_id = ${w.id} and r.phase in ('setup', 'run')
    limit 1
  `,
    sql<{ n: number }>`
    select count(*) as n from runs
    where work_order_id = ${w.id} and phase in ('setup', 'run', 'done')
  `,
    sideA
      ? sql<{ ships: boolean }>`
          select exists (
            select 1 from work_orders t join route_steps s on s.work_order_id = t.id
            where t.plant_id = ${plantId} and t.wo_no = ${`${w.wo_no}D`} and t.status <> 'cancelled' and coalesce(t.legacy_no, '') = '' and s.center_id = 'ship'
          ) as ships
        `
      : Promise.resolve([] as { ships: boolean }[]),
  ]);
  const combName = combRows[0]?.description ?? "";
  // כבר עבדו בתחנה הנוכחית (ריצה פתוחה או דיווח): היא נעולה בשינוי ניתוב
  const activeStep = steps.find((s) => s.status === "active");
  const startedRows = activeStep
    // ריצה שנסגרה בלי דיווח (סטאפ ועצירה) היא לא עבודה בתחנה (בעלים 5.11)
    ? await sql<{ n: number }>`select count(*)::int as n from runs where step_id = ${activeStep.id} and (finished_at is null or good_qty > 0 or scrap_qty > 0)`
    : [];
  const run = runs[0];
  return {
    id: w.id,
    woNo: w.wo_no,
    qty: Number(w.qty),
    grossQty: Number(w.gross_qty),
    jobType: w.job_type,
    linked: w.linked,
    sheetUps: Number(w.sheet_ups ?? 0),
    afterRoute: parseAfter(w.after_route ?? ""),
    combCode: w.comb_code ?? "",
    status: w.status,
    customer: w.customer,
    orderNo: w.order_no,
    stockBuild: w.kind === "stock_build",
    orderId: w.order_id,
    itemCode: w.comb_code || w.item_code,
    description: combName || w.description,
    details: w.details,
    lot: w.lot ?? "",
    dueDate: String(w.due_date).slice(0, 10),
    dueWaiting: Boolean(w.due_waiting),
    originalDueDate: String(w.original_due_date ?? w.due_date).slice(0, 10),
    unitsPerHour: Number(w.units_per_hour),
    qtyOrdered: Number(w.qty_ordered),
    // אחרי החיתוך כל גיליון הוא חלק מהגיליון המקורי: פחות יחידות בו (40 מקומות, חיתוך 2 → 20)
    perSheet: w.cut_step_id ? Number(w.per_sheet) / Math.max(1, Number(w.sheet_cut) || 1) : Number(w.per_sheet),
    qtyInSheets: Boolean(w.qty_in_sheets),
    boxedHere: Number(w.boxed_here) || 0,
    sheetCut: Math.max(1, Number(w.sheet_cut) || 1),
    cutStepId: w.cut_step_id ?? null,
    spec: parseSpec(w.spec),
    centerTraits: parseCenterTraits(await traitsWithParent(sql, w.id, w.center_traits)),
    stationNotes: parseStationNotes(w.station_notes),
    parts: partRows.map((part) => ({
      id: part.id,
      itemCode: part.item_code,
      description: part.description,
      qty: Number(part.qty),
      ups: Number(part.ups),
      after: parseAfter(part.after_route),
      details: noteLineDetails(part.lot),
      childNo: part.child_no ?? "",
      childQty: Number(part.child_qty ?? part.qty),
    })),
    steps: steps.map((s) => ({
      id: s.id,
      seq: Number(s.seq),
      centerId: s.center_id,
      status: s.status,
      rework: Boolean(s.rework),
      split: Boolean(s.split),
      cutMult: Boolean(s.cut_mult),
    })),
    locked: Number(lockedRows[0]?.n ?? 0) > 0,
    sideBShips: sideA ? Boolean(twinRows[0]?.ships) : sideOf({ woNo: w.wo_no, itemCode: w.item_code, description: w.description, jobType: w.job_type }) === "b" && sideBShips(steps.map((s) => s.center_id), Boolean(w.legacy_no)),
    activeStarted: Number(startedRows[0]?.n ?? 0) > 0,
    activeRun: run
      ? {
          id: run.id,
          phase: run.phase,
          machineId: run.machine_id,
          machineName: run.machine_name,
          goodQty: Number(run.good_qty),
          scrapQty: Number(run.scrap_qty),
          startedAt: run.started_at,
          operatorName: run.operator_name ?? "",
        }
      : null,
  };
}

export const getWo = createServerFn({ method: "GET" })
  .validator((input: unknown) => str(input, 80))
  .middleware([trialAuthMiddleware])
  .handler(async ({ data: woId, context }): Promise<Result<WoDetail>> => {
    return settle(async () => {
      const member = await requireMember(context.userId, { trial: true });
      return readWo(member.plantId, woId);
    });
  });
