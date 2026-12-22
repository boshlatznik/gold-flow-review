/**
 * מסלול הפקע בשאילתא (בעלים 16.11.2026, סקיצה 3): מהזמנה, דרך האיחוד והתחנות, עד הענפים (משטחים / תת־פקעות),
 * התעודה של כל ענף והחתימה. קריאה אחת לכרטיס. הכללים והצורה: rules/job-flow.ts; הציור: components/job-flow.tsx.
 *
 * • בן של איחוד: ההזמנות של כל הבנים מתכנסות לאיחוד, התחנות של האיחוד מסומנות "משותף", ואחריהן התחנות של הפקע עצמה.
 * • האיחוד עצמו: הבנים הם החלקים, בלי ענפים משלו.
 * • בן (190183/5): התרשים של הפקע הראשית (190183), והבן מסומן (focus).
 * הרשאה: כמו כרטיס הפקע (requireMember + לקוח בתחום של מנהל מכירות). קריאה בלבד.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, type Sql } from "@/lib/db";
import { motherNo } from "@/lib/mes/rules/pallet-merge";
import { stepUnit } from "@/lib/mes/rules/qty-unit";
import { byWoNo, flowTotals, mergeTarget, type FlowBranch, type FlowCombo, type FlowNote, type FlowStation, type JobFlow } from "@/lib/mes/rules/job-flow";
import { MesError, requireMember, settle, str, type Result } from "./core";
import { assertCustomerInScope } from "./scope";

type WoRow = {
  id: string;
  wo_no: string;
  order_id: string;
  status: string;
  qty: number;
  sheet_ups: number;
  comb_code: string | null;
  created_at: string;
  by: string | null;
  per_sheet: number;
  qty_in_sheets: boolean;
  customer: string;
};

async function woRow(sql: Sql, plantId: string, where: { id?: string; woNo?: string }): Promise<WoRow | null> {
  const rows = await sql<WoRow>`
    select w.id, w.wo_no, w.order_id, w.status, (w.qty + w.boxed_here)::int as qty, w.sheet_ups, w.comb_code, w.created_at::text as created_at,
           (select x.display_name from people_names x where x.user_id = w.created_by and x.plant_id = w.plant_id) as by,
           coalesce(o.per_sheet, 1)::int as per_sheet, coalesce(w.qty_in_sheets, false) as qty_in_sheets, o.customer
    from work_orders w join orders o on o.id = w.order_id
    where w.plant_id = ${plantId} and (${where.id ?? ""} = '' or w.id = ${where.id ?? ""}) and (${where.woNo ?? ""} = '' or w.wo_no = ${where.woNo ?? ""})
    limit 1
  `;
  return rows[0] ?? null;
}

/** התחנות של פקע: מה דווח, באיזו מכונה ומתי נסגרה */
async function stationsOf(sql: Sql, plantId: string, wo: WoRow, shared: boolean, partCount: number): Promise<FlowStation[]> {
  const steps = await sql<{ id: string; seq: number; center_id: string; status: string }>`
    select id, seq, center_id, status from route_steps
    where work_order_id = ${wo.id} and work_order_id in (select id from work_orders where plant_id = ${plantId}) order by seq
  `;
  if (!steps.length) return [];
  // אותה ספירה כמו בכרטיס הפקע (api/lookup.ts getJobCard): משטחים שיצאו בריצה נספרים, ומשטח שסגר את התחנה כותב רק את עצמו
  const runs = await sql<{ step_id: string; good: number; scrap: number; machine: string; done_at: string | null }>`
    select r.step_id, ((case when coalesce(out.closed, false) then 0 else r.good_qty end) + out.qty)::int as good, r.scrap_qty::int as scrap,
           (select mc.name from machines mc where mc.id = r.machine_id) as machine, r.finished_at::text as done_at
    from runs r
    join route_steps st on st.id = r.step_id
    cross join lateral (
      select coalesce(sum(coalesce(p.own_qty, p.qty)), 0)::int as qty, bool_or(r.phase = 'done' and p.created_at >= r.finished_at) as closed
      from pallets p
      where p.source_wo_id = r.work_order_id and p.plant_id = r.plant_id and p.kind = 'split' and p.from_stock = 0 and p.from_center = st.center_id
        and p.created_at >= coalesce(r.started_at, '-infinity'::timestamptz)
        and (r.finished_at is null or p.created_at <= r.finished_at + (case when r.phase = 'done' then interval '30 seconds' else interval '0' end))
    ) out
    where r.work_order_id = ${wo.id} and r.plant_id = ${plantId}
    order by r.started_at
  `;
  const unitSteps = steps.map((s) => ({ centerId: s.center_id, seq: s.seq }));
  return steps.map((s) => {
    const mine = runs.filter((r) => r.step_id === s.id);
    return {
      centerId: s.center_id,
      status: s.status,
      good: mine.reduce((n, r) => n + Number(r.good), 0),
      scrap: mine.reduce((n, r) => n + Number(r.scrap), 0),
      unit: stepUnit({ steps: unitSteps, perSheet: Number(wo.per_sheet) || 1, partCount, sheetUps: Number(wo.sheet_ups) || 0, qtyInSheets: Boolean(wo.qty_in_sheets) }, s.seq),
      machine: [...new Set(mine.map((r) => r.machine))].join(", "),
      doneAt:
        s.status === "done"
          ? (mine
              .map((r) => r.done_at ?? "")
              .sort()
              .at(-1) ?? "")
          : "",
      shared,
    };
  });
}

async function releaseOf(sql: Sql, plantId: string, woId: string): Promise<{ at: string; by: string }> {
  const row = (
    await sql<{ at: string; by: string | null }>`
    select m.created_at::text as at, (select x.display_name from people_names x where x.user_id = m.actor_id and x.plant_id = m.plant_id) as by
    from movements m where m.work_order_id = ${woId} and m.plant_id = ${plantId} and m.kind = 'release' and m.undone_at is null
    order by m.created_at limit 1
  `
  )[0];
  return { at: row?.at ?? "", by: row?.by ?? "" };
}

async function orderOf(sql: Sql, orderId: string) {
  const o = (
    await sql<{ id: string; order_code: string | null; order_no: string | null; customer: string; qty: number; at: string; by: string | null }>`
    select o.id, o.order_code, o.order_no, o.customer, o.qty_ordered::int as qty, o.created_at::text as at,
           (select x.display_name from people_names x where x.user_id = o.created_by and x.plant_id = o.plant_id) as by
    from orders o where o.id = ${orderId}
  `
  )[0];
  if (!o) throw new MesError("ההזמנה לא נמצאה");
  return { id: o.id, orderCode: o.order_code ?? "", orderNo: o.order_no ?? "", customer: o.customer, qty: Number(o.qty), at: o.at, by: o.by ?? "" };
}

const activeSql = (alias: string) => `(select s.center_id from route_steps s where s.work_order_id = ${alias}.id and s.status = 'active' limit 1)`;

/** הענפים: כל התת־פקעות של הפקע הראשית, עם שלט המשטח, האיחודים והתעודה של כל אחת */
async function branchesOf(sql: Sql, plantId: string, main: WoRow): Promise<FlowBranch[]> {
  const rows = await sql.query<{
    id: string;
    wo_no: string;
    status: string;
    qty: number;
    station: string | null;
    pallet_id: string | null;
    source_id: string | null;
    pallet_qty: number | null;
    made_at: string | null;
  }>(
    `select w.id, w.wo_no, w.status, (w.qty + w.boxed_here)::int as qty, ${activeSql("w")} as station,
            p.id as pallet_id, p.source_wo_id as source_id, p.qty::int as pallet_qty, p.created_at::text as made_at
     from work_orders w
     left join lateral (select id, source_wo_id, qty, created_at from pallets where dest_wo_id = w.id order by created_at desc limit 1) p on true
     where w.plant_id = $1 and w.wo_no like $2 and w.status <> 'cancelled'`,
    [plantId, `${main.wo_no.replace(/[\\%_]/g, (c) => `\\${c}`)}/%`],
  );
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const [moves, notes] = await Promise.all([
    sql<{ work_order_id: string; summary: string }>`
      select work_order_id, summary from movements where plant_id = ${plantId} and kind = 'merge' and undone_at is null and work_order_id = any(${ids})
    `,
    sql<{ wo_id: string; id: string; doc_no: string; status: string; issued_at: string | null; issued_by: string | null; signed_at: string | null; signer: string | null; method: string | null }>`
      select x.wo_id, d.id, d.doc_no, d.status, d.issued_at::text as issued_at, d.issued_by_name as issued_by, d.pod_signed_at::text as signed_at, d.pod_signer as signer, d.pod_method as method
      from (select delivery_id, wo_id from delivery_pallets union select delivery_id, wo_id from delivery_boxes) x
      join deliveries d on d.id = x.delivery_id
      where x.wo_id = any(${ids}) and d.plant_id = ${plantId} and d.status <> 'cancelled'
      order by d.created_at
    `,
  ]);
  const woNoOf = new Map(rows.map((r) => [r.id, r.wo_no]));
  // מי אוחד לתוך מי: המשטח שנתן נעלם מהענפים (אם התרוקן) ומופיע ב"אוחד מ" של המשטח שקיבל
  const into = new Map<string, { woNo: string; qty: number }[]>();
  const emptiedIntoOther = new Set<string>();
  for (const m of moves) {
    const t = mergeTarget(m.summary);
    if (!t) continue;
    const from = woNoOf.get(m.work_order_id) ?? "";
    into.set(t.into, [...(into.get(t.into) ?? []), { woNo: from, qty: t.qty }]);
    if (/נסגרה/.test(m.summary)) emptiedIntoOther.add(m.work_order_id);
  }
  const noteOf = new Map<string, FlowNote>();
  for (const n of notes) {
    noteOf.set(n.wo_id, {
      id: n.id,
      docNo: n.doc_no,
      status: n.status,
      issuedAt: n.issued_at ?? "",
      issuedBy: n.issued_by ?? "",
      signedAt: n.signed_at ?? "",
      signer: n.signer ?? "",
      method: n.method ?? "",
    });
  }
  // תת־פקע שהתפצלה הלאה (190183/1 → 190183/1/1) בלי כמות משלה ובלי תעודה: הענפים שלה מראים אותה
  const parents = new Set(rows.map((r) => r.wo_no.slice(0, r.wo_no.lastIndexOf("/"))));
  return rows
    .filter((r) => !emptiedIntoOther.has(r.id) || noteOf.has(r.id))
    .filter((r) => !(parents.has(r.wo_no) && Number(r.qty) === 0 && !noteOf.has(r.id)))
    .map((r) => ({
      id: r.id,
      woNo: r.wo_no,
      qty: Number(r.pallet_qty ?? 0) > 0 ? Number(r.pallet_qty) : Number(r.qty),
      status: r.status,
      station: r.station ?? "",
      palletId: r.pallet_id ?? "",
      sourceId: r.source_id ?? "",
      madeAt: r.made_at ?? "",
      mergedFrom: (into.get(r.wo_no) ?? []).sort((a, b) => byWoNo(a.woNo, b.woNo)),
      note: noteOf.get(r.id) ?? null,
    }))
    .sort((a, b) => byWoNo(a.woNo, b.woNo));
}

async function partsOf(sql: Sql, plantId: string, comboId: string, mineId: string) {
  const rows = await sql.query<{
    id: string | null;
    wo_no: string | null;
    ups: number;
    qty: number;
    order_code: string | null;
    customer: string;
    status: string | null;
    station: string | null;
    order_id: string;
  }>(
    `select p.child_wo_id as id, w.wo_no, p.ups, p.qty, o.order_code, o.customer, w.status, ${activeSql("w")} as station, p.order_id
     from wo_parts p join orders o on o.id = p.order_id left join work_orders w on w.id = p.child_wo_id
     where p.parent_wo_id = $1 and p.plant_id = $2`,
    [comboId, plantId],
  );
  return rows
    .map((r) => ({
      id: r.id ?? "",
      woNo: r.wo_no ?? "",
      ups: Number(r.ups),
      qty: Number(r.qty),
      orderCode: r.order_code ?? "",
      customer: r.customer,
      status: r.status ?? "",
      station: r.station ?? "",
      mine: r.id === mineId,
      orderId: r.order_id,
    }))
    .sort((a, b) => Number(b.mine) - Number(a.mine) || byWoNo(a.woNo, b.woNo));
}

export async function buildJobFlow(sql: Sql, plantId: string, woId: string): Promise<{ flow: JobFlow; customer: string }> {
  const opened = await woRow(sql, plantId, { id: woId });
  if (!opened) throw new MesError("הפקע לא נמצאה");
  // בן (190183/5): התרשים של הפקע הראשית
  const mainNo = motherNo(opened.wo_no);
  const main = mainNo !== opened.wo_no ? ((await woRow(sql, plantId, { woNo: mainNo })) ?? opened) : opened;
  const focus = main.id !== opened.id ? opened.wo_no : "";

  const isCombo = Number(main.sheet_ups) > 0;
  const comboId = isCombo
    ? main.id
    : ((await sql<{ parent_wo_id: string }>`select parent_wo_id from wo_parts where child_wo_id = ${main.id} and plant_id = ${plantId} limit 1`)[0]?.parent_wo_id ?? "");
  const comboWo = comboId ? (comboId === main.id ? main : await woRow(sql, plantId, { id: comboId })) : null;
  const parts = comboWo ? await partsOf(sql, plantId, comboWo.id, isCombo ? "" : main.id) : [];

  const [ownOrder, release, comboRelease, sharedStations, ownStations, branches] = await Promise.all([
    orderOf(sql, main.order_id),
    releaseOf(sql, plantId, main.id),
    comboWo && comboWo.id !== main.id ? releaseOf(sql, plantId, comboWo.id) : Promise.resolve({ at: "", by: "" }),
    comboWo && comboWo.id !== main.id ? stationsOf(sql, plantId, comboWo, true, parts.length) : Promise.resolve([] as FlowStation[]),
    stationsOf(sql, plantId, main, isCombo, isCombo ? parts.length : 0),
    isCombo ? Promise.resolve([] as FlowBranch[]) : branchesOf(sql, plantId, main),
  ]);

  // ההזמנות: בבן של איחוד — של כל הבנים (של הפקע הזו ראשונה); בפקע רגילה — שלה
  const orders = comboWo
    ? await Promise.all([...new Map(parts.map((p) => [p.orderId, p])).values()].map(async (p) => ({ ...(await orderOf(sql, p.orderId)), mine: isCombo ? false : p.mine, ups: p.ups })))
    : [{ ...ownOrder, mine: true, ups: 0 }];
  if (comboWo && !isCombo && !orders.some((o) => o.mine)) orders.unshift({ ...ownOrder, mine: true, ups: 0 });

  const combo: FlowCombo | null = comboWo
    ? {
        id: comboWo.id,
        woNo: comboWo.wo_no,
        combCode: comboWo.comb_code ?? "",
        sheets: Number(comboWo.qty),
        at: comboWo.created_at,
        by: comboWo.by ?? "",
        releasedAt: comboWo.id === main.id ? release.at : comboRelease.at,
        parts: parts.map(({ orderId: _orderId, ...p }) => p),
      }
    : null;
  const stations = [...sharedStations, ...ownStations];
  const splitAt = branches.length
    ? ((await sql<{ from_center: string }>`select from_center from pallets where source_wo_id = ${main.id} and plant_id = ${plantId} order by created_at limit 1`)[0]?.from_center ?? "")
    : "";
  const flow: JobFlow = {
    focus,
    main: {
      id: main.id,
      woNo: main.wo_no,
      qty: Number(main.qty),
      status: main.status,
      station: ownStations.find((s) => s.status === "active")?.centerId ?? "",
      at: main.created_at,
      by: main.by ?? "",
      releasedAt: release.at,
      releasedBy: release.by,
      isCombo,
      splitAt,
    },
    orders,
    combo,
    stations,
    branches,
    totals: flowTotals(isCombo ? orders.reduce((n, o) => n + o.qty, 0) : ownOrder.qty, stations, branches),
  };
  return { flow, customer: main.customer };
}

export const jobFlow = createServerFn({ method: "GET" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data: woId, context }): Promise<Result<JobFlow>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      const sql = await getSql();
      const { flow, customer } = await buildJobFlow(sql, member.plantId, woId);
      await assertCustomerInScope(sql, member, customer);
      return flow;
    }, "לא הצלחתי לטעון את מסלול הפקע");
  });

/** בן (190183/5) → הפקע הראשית (190183), לחיפוש בשאילתא: "כניסה לשאילתא של בן תכניס לפקע הראשית קודם" */
export const mainJobOf = createServerFn({ method: "GET" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data: woId, context }): Promise<Result<{ id: string; woNo: string }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      const sql = await getSql();
      const wo = await woRow(sql, member.plantId, { id: woId });
      if (!wo) throw new MesError("הפקע לא נמצאה");
      const mainNo = motherNo(wo.wo_no);
      const main = mainNo !== wo.wo_no ? await woRow(sql, member.plantId, { woNo: mainNo }) : null;
      await assertCustomerInScope(sql, member, (main ?? wo).customer);
      return main ? { id: main.id, woNo: main.wo_no } : { id: wo.id, woNo: wo.wo_no };
    });
  });
