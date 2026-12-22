/**
 * גיליון מאוחד ממסך השחרור: איחוד פקעות טיוטה עם תהליך והוראות זהים לפקע קומבינציה אחת.
 *
 * • previewSheet: הכמויות מהשרת + בדיקת "תהליך והוראות זהים" + חישוב הפריסה (sheet-plan.ts).
 * • combineSheet: אותו חישוב בשרת (לא סומכים על הדפדפן), ואז בטרנזקציה אחת: הפקעות המקוריות מוחלפות
 *   בפקע קומבינציה + תת־פקעות לפי המקומות (ממתינות לפיצול אחרי השטאנץ), הפריסה נשמרת, ונרשמת תנועת "גיליון מאוחד"
 *   עם צילום של הפקעות המקוריות — כדי שביטול צעד אחד אחורה יחזיר אותן בדיוק (api/inquiry.ts).
 *
 * פריט זהה (כל הפקעות אותו מק״ט ופרטים, כמה תאריכים): הפקע המאוחדת יושבת על ההזמנה של התאריך המוקדם (כך תאריך האספקה שלה הוא המוקדם),
 * כל תת־פקע שומרת את ההזמנה, הכמות והתאריך שלה, והמקומות של הגיליון נרשמים כמו בכל "פריט אחד" (ups 0 לשורה, sheet_ups למבלט).
 *
 * לא עושה: את החישוב (מקומות, שאריות, החלטות) עושה rules/sheet-plan.ts; כאן רק בדיקה ושמירה.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction } from "@/lib/db";
import { centerName } from "@/lib/mes/catalog";
import { fmtDate } from "@/lib/mes/rules/dates";
import { parseStationNotes } from "@/lib/mes/note-ai";
import { byDue, defaultSheetName, evaluatePlan, jobUnits, SAME_ITEM, type PlanInput, type PlanResult } from "@/lib/mes/rules/sheet-plan";
import { MesError, num, obj, requireRole, requireMember, settle, str } from "./core";
import type { Result } from "./core";
import { freeMergedNo, takeCombCode } from "./numbering";

type Job = { id: string; wo_no: string; order_id: string; qty: number; gross_qty: number; job_type: string; linked: string; status: string; created_by: string; item_code: string; description: string; station_notes: string; lot: string; due: string; per_sheet: number; sheet_ups: number; qty_in_sheets: boolean };

export type SheetSnapshot = {
  kind: "sheet";
  originals: { id: string; wo_no: string; order_id: string; qty: number; gross_qty: number; job_type: string; linked: string; created_by: string; steps: { id: string; seq: number; center_id: string; status: string }[] }[];
};

async function loadJobs(plantId: string, ids: string[]): Promise<{ jobs: Job[]; routes: Map<string, string[]> }> {
  const sql = await getSql();
  const jobs = await sql<Job>`
    select w.id, w.wo_no, w.order_id, w.qty, w.gross_qty, w.job_type, w.linked, w.status, w.created_by, o.item_code, o.description, o.station_notes,
           coalesce(o.lot, '') as lot, coalesce(to_char(coalesce(w.due_date, o.due_date), 'YYYY-MM-DD'), '') as due,
           coalesce(o.per_sheet, 1) as per_sheet, coalesce(w.sheet_ups, 0) as sheet_ups, coalesce(w.qty_in_sheets, false) as qty_in_sheets
    from work_orders w join orders o on o.id = w.order_id
    where w.plant_id = ${plantId} and w.id in (select jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb))
  `;
  const steps = await sql<{ work_order_id: string; center_id: string }>`
    select work_order_id, center_id from route_steps
    where work_order_id in (select jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb)) order by seq
  `;
  const routes = new Map<string, string[]>();
  for (const s of steps) routes.set(s.work_order_id, [...(routes.get(s.work_order_id) ?? []), s.center_id]);
  return { jobs, routes };
}

/** הבדיקה: אותו תהליך (סדר התחנות) ואותן הוראות לתחנות. ריק = זהים */
function sameProcess(jobs: Job[], routes: Map<string, string[]>): string {
  const sig = (j: Job) => JSON.stringify({
    route: routes.get(j.id) ?? [],
    notes: parseStationNotes(j.station_notes).map((n) => `${n.centerId}:${n.text.trim()}`).sort(),
  });
  const first = jobs[0];
  if (!first) return "";
  const odd = jobs.filter((j) => sig(j) !== sig(first));
  if (!odd.length) return "";
  const show = (j: Job) => `${j.wo_no} (${(routes.get(j.id) ?? []).map(centerName).join(" ← ") || "בלי תהליך"})`;
  return `לא ניתן לאחד — התהליך או ההוראות לא זהים: ${show(first)} מול ${odd.map(show).join(", ")}. אפשר להשוות אותם בכפתור "תהליך והוראות זהים"`;
}

function parsePlan(input: unknown): PlanInput {
  const o = obj(input);
  const types = Array.isArray(o.types)
    ? o.types.map((t) => {
        const r = obj(t);
        const decision = str(r.decision, 10);
        return {
          id: str(r.id, 80),
          label: str(r.label, 80),
          qty: num(r.qty),
          slots: Math.floor(num(r.slots)),
          excluded: r.excluded === true,
          decision: (["extra", "exclude", "leftover", "excess"].includes(decision) ? decision : "") as PlanInput["types"][number]["decision"],
        };
      })
    : [];
  return { slots: Math.floor(num(o.slots)), sheets: Math.floor(num(o.sheets)), empty: Math.floor(num(o.empty)), types: types.filter((t) => t.id).slice(0, 40) };
}

/** כמות הייצור של הפקע ביחידות (כמו "כמות לייצור" בשורת השחרור), לא הגיליונות שבשדה qty */
const unitsOf = (j: Pick<Job, "qty" | "per_sheet" | "sheet_ups" | "qty_in_sheets">) =>
  jobUnits({ qty: Number(j.qty), perSheet: Number(j.sheet_ups) > 0 ? Number(j.sheet_ups) : Number(j.per_sheet), inSheets: Boolean(j.qty_in_sheets) || Number(j.sheet_ups) > 0 });

/** הכמויות האמיתיות מהשרת במקום מה שהגיע מהדפדפן — ביחידות */
function withServerQty(plan: PlanInput, jobs: Job[]): PlanInput {
  return {
    ...plan,
    types: plan.types
      .filter((t) => jobs.some((j) => j.id === t.id))
      .map((t) => {
        const j = jobs.find((x) => x.id === t.id)!;
        return { ...t, qty: unitsOf(j), label: j.wo_no, item: j.item_code, role: j.lot, due: j.due };
      }),
  };
}

export const previewSheet = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ plan: parsePlan(obj(input).plan) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ result: PlanResult; sameProblem: string }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "production", "admin", "prepress");
      const { jobs, routes } = await loadJobs(member.plantId, data.plan.types.map((t) => t.id));
      const plan = withServerQty(data.plan, jobs);
      return { result: evaluatePlan(plan), sameProblem: sameProcess(jobs.filter((j) => plan.types.some((t) => t.id === j.id && !t.excluded)), routes) };
    });
  });

export const combineSheet = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { name: str(o.name, 80), plan: parsePlan(o.plan) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ id: string; code: string; woNo: string }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "production", "admin", "prepress");
      const ids = data.plan.types.map((t) => t.id);
      const { jobs, routes } = await loadJobs(member.plantId, ids);
      if (jobs.length !== ids.length) throw new MesError("אחת הפקעות לא נמצאה. רעננו את המסך");
      const notDraft = jobs.filter((j) => j.status !== "draft");
      if (notDraft.length) throw new MesError(`אפשר לאחד רק פקעות שעוד לא שוחררו: ${notDraft.map((j) => j.wo_no).join(", ")}`);
      const plan = withServerQty(data.plan, jobs);
      const result = evaluatePlan(plan);
      if (!result.ready) throw new MesError(result.blocks[0] ?? "הפריסה לא מוכנה");
      // פריט זהה: התאריך המוקדם ראשון — הפקע המאוחדת יושבת על ההזמנה שלו
      const included = result.sameItem ? byDue(plan.types.filter((t) => !t.excluded)) : plan.types.filter((t) => !t.excluded);
      const inJobs = included.map((t) => jobs.find((j) => j.id === t.id)!);
      const same = sameProcess(inJobs, routes);
      if (same) throw new MesError(same);
      const name = data.name.trim() || defaultSheetName(inJobs.map((j) => j.item_code));
      const route = routes.get(inJobs[0]!.id) ?? [];
      const dieAt = route.indexOf("die");
      const head = dieAt >= 0 ? route.slice(0, dieAt + 1) : [];
      const tail = dieAt >= 0 ? route.slice(dieAt + 1) : [];
      const sql = await getSql();
      const steps = await sql<{ id: string; work_order_id: string; seq: number; center_id: string; status: string }>`
        select id, work_order_id, seq, center_id, status from route_steps
        where work_order_id in (select w.id from work_orders w where w.plant_id = ${member.plantId} and w.id in (select jsonb_array_elements_text(${JSON.stringify(included.map((t) => t.id))}::jsonb)))
      `;
      const snapshot: SheetSnapshot = {
        kind: "sheet",
        originals: inJobs.map((j) => ({
          id: j.id, wo_no: j.wo_no, order_id: j.order_id, qty: Number(j.qty), gross_qty: Number(j.gross_qty), job_type: j.job_type, linked: j.linked, created_by: j.created_by,
          steps: steps.filter((s) => s.work_order_id === j.id).map((s) => ({ id: s.id, seq: Number(s.seq), center_id: s.center_id, status: s.status })),
        })),
      };
      const parentNo = await freeMergedNo(sql, member.plantId, inJobs.map((j) => j.wo_no));
      const parentId = crypto.randomUUID();
      const sheetPlan = {
        slots: result.slots,
        sheets: result.sheets,
        empty: result.empty,
        layout: result.layout.map((cell) => ({ ...cell, label: cell.typeId === SAME_ITEM ? cell.label : cell.typeId ? (jobs.find((j) => j.id === cell.typeId)?.wo_no ?? cell.label) : "ריק" })),
        leftovers: result.rows.filter((r) => !r.excluded && r.leftover > 0).map((r) => ({ woNo: r.label, qty: r.leftover })),
        excess: result.rows.filter((r) => !r.excluded && r.excess > 0).map((r) => ({ woNo: r.label, qty: r.excess })),
        excluded: result.rows.filter((r) => r.excluded).map((r) => r.label),
        // פריט זהה: כל פקע עם הכמות והתאריך שלה; הפקע המאוחדת לפי המוקדם
        ...(result.sameItem
          ? { sameItem: true, item: result.item, due: result.due, dates: inJobs.map((j) => ({ woNo: j.wo_no, qty: unitsOf(j), due: j.due })) }
          : {}),
      };
      let code = "";
      await withTransaction(async (tx) => {
        code = await takeCombCode(tx, member.plantId);
        await tx`
          insert into items (id, plant_id, item_code, description) values (${crypto.randomUUID()}, ${member.plantId}, ${code}, ${name})
          on conflict (plant_id, item_code) do update set description = excluded.description
        `;
        // הפקעות המקוריות מתחלפות בקומבינציה (מספרי הפקע עוברים לתת־הפקעות)
        await tx`delete from work_orders where plant_id = ${member.plantId} and id in (select jsonb_array_elements_text(${JSON.stringify(inJobs.map((j) => j.id))}::jsonb)) and status = 'draft'`;
        await tx`
          insert into work_orders (id, plant_id, wo_no, order_id, qty, gross_qty, job_type, linked, status, created_by, sheet_ups, comb_code, after_route, sheet_plan)
          values (${parentId}, ${member.plantId}, ${parentNo}, ${inJobs[0]!.order_id}, ${result.sheets}, ${result.sheets}, ${"רגיל"}, ${""}, ${"draft"},
                  ${member.userId}, ${result.slots}, ${code}, ${JSON.stringify(tail)}, ${JSON.stringify(sheetPlan)})
        `;
        for (let i = 0; i < head.length; i++) {
          await tx`insert into route_steps (id, work_order_id, seq, center_id, status) values (${crypto.randomUUID()}, ${parentId}, ${i + 1}, ${head[i]}, ${i === 0 ? "active" : "pending"})`;
        }
        for (const t of included) {
          const j = inJobs.find((x) => x.id === t.id)!;
          const row = result.rows.find((r) => r.id === t.id)!;
          const childId = crypto.randomUUID();
          await tx`
            insert into work_orders (id, plant_id, wo_no, order_id, qty, gross_qty, job_type, linked, status, created_by)
            values (${childId}, ${member.plantId}, ${j.wo_no}, ${j.order_id}, ${row.produced}, ${row.produced}, ${j.job_type}, ${parentNo}, ${"held"}, ${member.userId})
          `;
          await tx`
            insert into wo_parts (id, plant_id, parent_wo_id, order_id, child_wo_id, item_code, description, qty, ups, after_route)
            values (${crypto.randomUUID()}, ${member.plantId}, ${parentId}, ${j.order_id}, ${childId}, ${j.item_code}, ${j.description}, ${row.produced}, ${result.sameItem ? 0 : t.slots}, ${JSON.stringify(tail)})
          `;
        }
        const summary = result.sameItem
          ? `גיליון מאוחד ${code}: פריט זהה ${result.item} · ${result.slots} מקומות · ${result.sheets.toLocaleString("he-IL")} גיליונות · ` +
            inJobs.map((j) => `${j.wo_no} ${unitsOf(j).toLocaleString("he-IL")}${j.due ? ` (${fmtDate(j.due)})` : ""}`).join(", ")
          : `גיליון מאוחד ${code}: ${result.slots} מקומות · ${result.sheets.toLocaleString("he-IL")} גיליונות · ` +
          included.map((t) => `${t.label} ×${t.slots}`).join(", ") +
          (result.empty ? ` · ${result.empty} ריקים` : "") +
          (sheetPlan.leftovers.length ? ` · יתרה מחוץ לגיליון: ${sheetPlan.leftovers.map((l) => `${l.woNo} ${l.qty.toLocaleString("he-IL")}`).join(", ")}` : "");
        await tx`
          insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot)
          values (${crypto.randomUUID()}, ${member.plantId}, ${parentId}, 'sheet', ${summary.slice(0, 900)}, ${member.userId}, ${JSON.stringify(snapshot)})
        `;
      });
      return { id: parentId, code, woNo: parentNo };
    });
  });
