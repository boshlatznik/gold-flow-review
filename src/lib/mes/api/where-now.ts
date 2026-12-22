/**
 * "איפה הכל עכשיו" בראש השאילתא (הבעלים 7.12, פקע 1003353: האב "הסתיימה", ‎/1 "פוצלה · 1 פתוחות", ו־‎/1/1 בשטאנץ עם 511 גל׳ — נראה רק ב"קשרים").
 *
 * המשפחה היא זו של מסלול הפקע (buildJobFlow, api/job-flow.ts): הראשית, כל התת־פקעות והמשטחים שלה, האיחוד שהיא בו (או החלקים, כשפותחים את האיחוד).
 * מעליה כאן רק מה שהמסלול לא אוסף: הכמות שבכל חבר עכשיו, היחידה בתחנה (stepUnit), מאז מתי ומי אחרון, מה אצל ספק, וכמה נמסר.
 * הכללים: rules/where-now.ts. פותחים כל חבר במשפחה — אותה תשובה. הרשאה: כמו כרטיס הפקע. קריאה בלבד.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, type Sql } from "@/lib/db";
import { stepUnit } from "@/lib/mes/rules/qty-unit";
import type { FlowNote } from "@/lib/mes/rules/job-flow";
import { whereNow, type WhereMember, type WhereNow } from "@/lib/mes/rules/where-now";
import { extSchemaReady, requireMember, settle, str, type Result } from "./core";
import { buildJobFlow } from "./job-flow";
import { assertCustomerInScope } from "./scope";

type Cand = { id: string; woNo: string; qty: number; status: string; station: string; note: FlowNote | null; pallet: boolean };

type Fact = {
  id: string;
  qty: number;
  moved_at: string | null;
  mover: string | null;
  operator: string | null;
  pallet_by: string | null;
  pallet_at: string | null;
  created_at: string;
  per_sheet: number;
  sheet_ups: number;
  qty_in_sheets: boolean;
  parts: number;
};

/** מה שאצל ספק, לכל פקע שנשלחה (ext_allocations.pallet_wo_id). לפני מיגרציה 0300 — כלום */
async function atSupplierOf(sql: Sql, plantId: string, ids: string[]): Promise<Map<string, { partner: string; qty: number; at: string }>> {
  if (!ids.length || !(await extSchemaReady(sql))) return new Map();
  const rows = await sql<{ wo_id: string; partner: string | null; qty: number; at: string }>`
    select a.pallet_wo_id as wo_id, string_agg(distinct pt.name, ', ') as partner, sum(a.qty - a.returned_qty)::int as qty, max(coalesce(a.scanned_at, a.updated_at))::text as at
    from ext_allocations a left join partners pt on pt.id = a.partner_id and pt.plant_id = a.plant_id
    where a.plant_id = ${plantId} and a.pallet_wo_id = any(${ids}) and a.partner_id <> '' and a.status in ('shipped_to_supplier', 'at_supplier', 'returned')
    group by a.pallet_wo_id
  `;
  return new Map(rows.map((r) => [r.wo_id, { partner: r.partner ?? "", qty: Number(r.qty), at: r.at }]));
}

export async function whereNowCore(sql: Sql, plantId: string, woId: string): Promise<{ where: WhereNow; customer: string }> {
  const { flow, customer } = await buildJobFlow(sql, plantId, woId);
  const combo = flow.combo;
  // האיחוד עדיין שלם (בתחנה משותפת, לפני הפיצול): החלקים בתוכו, והוא החלק החי
  const comboStation = !combo ? "" : flow.main.isCombo ? flow.main.station : (flow.stations.find((s) => s.shared && s.status === "active")?.centerId ?? "");
  const cands: Cand[] = [];
  if (combo && !flow.main.isCombo) cands.push({ id: combo.id, woNo: combo.combCode || combo.woNo, qty: combo.sheets, status: comboStation ? "released" : "done", station: comboStation, note: null, pallet: false });
  const main = flow.main;
  cands.push({ id: main.id, woNo: main.isCombo && combo?.combCode ? combo.combCode : main.woNo, qty: main.qty, status: main.status, station: main.station, note: null, pallet: false });
  if (main.isCombo) for (const p of combo?.parts ?? []) if (p.id) cands.push({ id: p.id, woNo: p.woNo, qty: p.qty, status: p.status, station: p.station, note: null, pallet: false });
  for (const b of flow.branches) cands.push({ id: b.id, woNo: b.woNo, qty: b.qty, status: b.status, station: b.station, note: b.note, pallet: true });
  // חלק של איחוד שלם, בלי תחנה משלו: הוא בתוך האיחוד (שמופיע לבד)
  const comboId = combo?.id ?? "";
  const members = cands.filter((c) => !(comboStation && c.id !== comboId && !c.station && !c.note));

  const ids = members.map((m) => m.id);
  const [facts, steps, ext, shipped, emptied] = await Promise.all([
    sql<Fact>`
      select w.id, (w.qty + w.boxed_here)::int as qty, w.created_at::text as created_at,
             (select m.created_at::text from movements m where m.work_order_id = w.id and m.plant_id = w.plant_id and m.undone_at is null order by m.created_at desc limit 1) as moved_at,
             (select x.display_name from movements m join people_names x on x.user_id = m.actor_id and x.plant_id = m.plant_id
              where m.work_order_id = w.id and m.plant_id = w.plant_id and m.undone_at is null order by m.created_at desc limit 1) as mover,
             (select x.display_name from runs r join people_names x on x.user_id = r.operator_id and x.plant_id = r.plant_id
              where r.work_order_id = w.id and r.plant_id = w.plant_id order by (r.phase in ('setup', 'run')) desc, coalesce(r.finished_at, r.started_at) desc nulls last limit 1) as operator,
             (select nullif(p.operator_name, '') from pallets p where p.dest_wo_id = w.id and p.plant_id = w.plant_id order by p.created_at desc limit 1) as pallet_by,
             (select p.created_at::text from pallets p where p.dest_wo_id = w.id and p.plant_id = w.plant_id order by p.created_at desc limit 1) as pallet_at,
             coalesce(o.per_sheet, 1)::int as per_sheet, w.sheet_ups, coalesce(w.qty_in_sheets, false) as qty_in_sheets,
             (select count(*) from wo_parts wp where wp.parent_wo_id = w.id)::int as parts
      from work_orders w join orders o on o.id = w.order_id
      where w.plant_id = ${plantId} and w.id = any(${ids})
    `,
    sql<{ work_order_id: string; seq: number; center_id: string; status: string; split: boolean }>`
      select work_order_id, seq, center_id, status, split from route_steps where work_order_id = any(${ids}) order by seq
    `,
    atSupplierOf(sql, plantId, ids),
    sql<{ qty: number }>`
      select coalesce(sum(l.qty), 0)::int as qty from delivery_lines l join deliveries d on d.id = l.delivery_id
      where d.plant_id = ${plantId} and d.status = 'shipped' and l.order_id = any(${flow.orders.filter((o) => main.isCombo || o.mine).map((o) => o.id)})
    `,
    // תת־פקע שהתפצלה הלאה עד שלא נשאר בה כלום (‎1003353/1): המסלול מראה אותה דרך הענפים שלה; כאן היא רק בשורת "הסתיימו"
    main.isCombo
      ? Promise.resolve([] as { id: string; wo_no: string; status: string }[])
      : sql.query<{ id: string; wo_no: string; status: string }>(
          `select w.id, w.wo_no, w.status from work_orders w
           where w.plant_id = $1 and w.wo_no like $2 and w.status <> 'cancelled' and (w.qty + w.boxed_here) = 0 and not (w.id = any($3))`,
          [plantId, `${main.woNo.replace(/[\\%_]/g, (c) => `\\${c}`)}/%`, ids],
        ),
  ]);
  const factOf = new Map(facts.map((f) => [f.id, f]));
  const latest = (...xs: (string | null | undefined)[]) => xs.filter((x): x is string => Boolean(x)).sort().at(-1) ?? "";
  const rows: WhereMember[] = members.map((c) => {
    const f = factOf.get(c.id);
    const own = steps.filter((s) => s.work_order_id === c.id);
    const active = own.find((s) => s.status === "active");
    const unit = active && f ? stepUnit({ steps: own.map((s) => ({ centerId: s.center_id, seq: s.seq, split: s.split })), perSheet: Number(f.per_sheet) || 1, partCount: Number(f.parts), sheetUps: Number(f.sheet_ups) || 0, qtyInSheets: Boolean(f.qty_in_sheets) }, active.seq) : "units";
    const e = ext.get(c.id);
    return {
      id: c.id,
      woNo: c.woNo,
      // עכשיו: מה שבפקע (משטח בתעודה — הכמות שעליה)
      qty: c.note || !f ? c.qty : Number(f.qty),
      status: c.status,
      station: c.station,
      unit,
      note: c.note,
      ext: e ? { partner: e.partner, qty: e.qty } : null,
      since: (e ? e.at : "") || latest(f?.moved_at, f?.pallet_at) || f?.created_at || "",
      by: f?.operator || f?.pallet_by || f?.mover || "",
    };
  });
  for (const e of emptied) rows.push({ id: e.id, woNo: e.wo_no, qty: 0, status: e.status, station: "", unit: "units", note: null, ext: null, since: "", by: "" });
  return { where: whereNow(rows, { ordered: flow.totals.ordered, produced: flow.totals.produced, shipped: Number(shipped[0]?.qty ?? 0) }), customer };
}

export const jobWhereNow = createServerFn({ method: "GET" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data: woId, context }): Promise<Result<WhereNow>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      const sql = await getSql();
      const { where, customer } = await whereNowCore(sql, member.plantId, woId);
      await assertCustomerInScope(sql, member, customer);
      return where;
    }, "לא הצלחתי לטעון איפה הכל עכשיו");
  });
