/**
 * מסלול הפקע (בעלים 29.10.2026) — מה שה־QR בשלט המשטח (c=<משטח/פקע>) ובתווית המיכל (b=<קוד>) פותח:
 * התחנות שהמשטח / המיכל עבר — מכונה, עובדים, זמני כיוון ועבודה, כמויות — ומשטחים שעבר בהם בין פקע לתת־פקע.
 * הולך אחורה: תת־פקע ← המשטח שפתח אותה ← הפקע שממנה יצא (עד הרגע שיצא) ← … ; חלק של קומבינציה ← הגיליון המשותף.
 * רק למי שמחובר למפעל (העובדים בשמם); סוכן — רק ללקוחות שלו.
 *
 * לא עושה: לא משנה דבר.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { centerName } from "@/lib/mes/catalog";
import { samePalletNo } from "@/lib/mes/rules/pallet-merge";
import { flowSteps, type FlowNode, type FlowRun, type FlowView } from "@/lib/mes/rules/flow";
import { MesError, requireMember, settle, str } from "./core";
import type { Result } from "./core";
import { assertCustomerInScope } from "./scope";
import { canonicalJobCode } from "./combo-code";

type Sql = Awaited<ReturnType<typeof getSql>>;
type WoRow = { id: string; wo_no: string; qty: number; customer: string; item_code: string; description: string; lot: string | null };

/** זמן כ־ISO (עם אזור זמן) — להשוואה ולחישוב משכים בדפדפן */
const iso = (col: string) => `coalesce(to_json(${col})#>>'{}', '')`;

async function segment(sql: Sql, plantId: string, wo: { id: string; wo_no: string }, cutoff: string) {
  const steps = await sql.query<{ id: string; seq: number; center_id: string; status: string }>(
    `select id, seq, center_id, status from route_steps where work_order_id = $1 order by seq`,
    [wo.id],
  );
  const runs = await sql.query<{ step_id: string; machine: string | null; operator: string | null; started_at: string; setup_done_at: string; finished_at: string; good_qty: number; scrap_qty: number; phase: string }>(
    `select r.step_id, (select mc.name from machines mc where mc.id = r.machine_id) as machine,
            (select p.display_name from people_names p where p.user_id = r.operator_id and p.plant_id = r.plant_id) as operator,
            ${iso("r.started_at")} as started_at, ${iso("r.setup_done_at")} as setup_done_at, ${iso("r.finished_at")} as finished_at,
            r.good_qty, r.scrap_qty, r.phase
     from runs r where r.work_order_id = $1 and r.plant_id = $2 order by r.started_at`,
    [wo.id, plantId],
  );
  return flowSteps(
    wo.wo_no,
    steps.map((s) => ({ id: s.id, seq: Number(s.seq), centerId: s.center_id, status: s.status })),
    runs.map((r) => ({
      stepId: r.step_id,
      machine: r.machine ?? "",
      operator: r.operator ?? "",
      startedAt: r.started_at,
      setupDoneAt: r.setup_done_at,
      finishedAt: r.finished_at,
      good: Number(r.good_qty),
      scrap: Number(r.scrap_qty),
      phase: r.phase,
    })) satisfies (FlowRun & { stepId: string })[],
    cutoff,
    centerName,
  ).map((step) => ({ type: "step" as const, step }));
}

/** כל הדרך עד הפקע (ועד הרגע, כשנתון): מהפקע הראשונה בשרשרת ועד זו */
async function walk(sql: Sql, plantId: string, start: { id: string; wo_no: string }, cutoff: string): Promise<FlowNode[]> {
  const out: FlowNode[][] = [];
  let cur = start;
  let until = cutoff;
  for (let depth = 0; depth < 12; depth++) {
    out.unshift(await segment(sql, plantId, cur, until));
    const pal = (
      await sql.query<{ source_wo_id: string; wo_no: string; pallet_no: string; qty: number; from_center: string; to_center: string; operator_name: string; machine_name: string; at: string }>(
        `select pl.source_wo_id, s.wo_no, pl.pallet_no, pl.qty, pl.from_center, pl.to_center, pl.operator_name, pl.machine_name, ${iso("pl.created_at")} as at
         from pallets pl join work_orders s on s.id = pl.source_wo_id
         where pl.dest_wo_id = $1 and pl.plant_id = $2 order by pl.created_at limit 1`,
        [cur.id, plantId],
      )
    )[0];
    if (pal) {
      out.unshift([
        {
          type: "hop",
          hop: { kind: "pallet", palletNo: pal.pallet_no, fromWoNo: pal.wo_no, toWoNo: cur.wo_no, qty: Number(pal.qty), from: centerName(pal.from_center), to: centerName(pal.to_center), by: pal.operator_name, machine: pal.machine_name, at: pal.at },
        },
      ]);
      cur = { id: pal.source_wo_id, wo_no: pal.wo_no };
      until = pal.at;
      continue;
    }
    // חלק של קומבינציה: הגיליון המשותף עד שהחלק התחיל לבד. הדיווח הראשון של החלק יכול להיות רשום אחורה ("ממתי בעבודה"),
    // גם לפני שהגיליון סיים: אז חותכים איפה שהגיליון סיים, אחרת התחנות שלו נעלמות מהמסלול
    const combo = (
      await sql.query<{ id: string; wo_no: string; first_run: string }>(
        `select w.id, w.wo_no, coalesce((select ${iso("case when min(r.started_at) is not null then greatest(min(r.started_at), (select max(sr.finished_at) from runs sr where sr.work_order_id = w.id)) end")} from runs r where r.work_order_id = $1), '') as first_run
         from wo_parts p join work_orders w on w.id = p.parent_wo_id
         where p.child_wo_id = $1 and w.plant_id = $2 limit 1`,
        [cur.id, plantId],
      )
    )[0];
    if (!combo) break;
    out.unshift([
      { type: "hop", hop: { kind: "combo", palletNo: "", fromWoNo: combo.wo_no, toWoNo: cur.wo_no, qty: 0, from: "", to: "", by: "", machine: "", at: combo.first_run } },
    ]);
    cur = { id: combo.id, wo_no: combo.wo_no };
    until = combo.first_run || until;
  }
  return out.flat();
}

export const jobFlow = createServerFn({ method: "GET" })
  .validator((input: unknown) => {
    const o = (input ?? {}) as { code?: unknown; box?: unknown };
    return { code: str(o.code ?? "", 80).trim().toUpperCase(), box: str(o.box ?? "", 40).trim().toUpperCase() };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<FlowView>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      const sql = await getSql();
      const pick = `select w.id, w.wo_no, w.qty, o.customer, coalesce(nullif(w.comb_code, ''), o.item_code) as item_code, o.description, o.lot
                    from work_orders w join orders o on o.id = w.order_id`;
      if (data.box) {
        const box = (
          await sql.query<WoRow & { box_no: number; box_count: number; box_qty: number; closed_at: string }>(
            `${pick.replace("select ", "select b.box_no, b.box_count, b.qty as box_qty, " + iso("b.created_at") + " as closed_at, ")}
             join box_labels b on b.work_order_id = w.id where b.code = $1 and b.plant_id = $2`,
            [data.box, member.plantId],
          )
        )[0];
        if (!box) throw new MesError("המיכל לא נמצא");
        await assertCustomerInScope(sql, member, box.customer);
        return {
          kind: "box",
          code: data.box,
          woNo: box.wo_no,
          palletNo: "",
          customer: box.customer,
          itemCode: box.item_code && box.item_code !== "—" ? box.item_code : "",
          description: box.description,
          lot: box.lot ?? "",
          qty: Number(box.box_qty),
          boxNo: Number(box.box_no),
          boxCount: Number(box.box_count),
          closedAt: box.closed_at,
          nodes: await walk(sql, member.plantId, box, box.closed_at),
        };
      }
      if (!data.code) throw new MesError("חסר מספר פקע או משטח");
      // שלט של פקע מאוחדת: המספר בכל סדר (גם עם רווחים במקום + מקישור ישן) → האיחוד
      const canon = await canonicalJobCode(sql, member.plantId, data.code);
      const wo = (
        await sql.query<WoRow>(`${pick} where w.plant_id = $1 and replace(upper(w.wo_no), '/מ', '/') = $2 limit 1`, [member.plantId, samePalletNo(canon)])
      )[0];
      if (!wo) throw new MesError(`פקע ${data.code} לא נמצאה`);
      await assertCustomerInScope(sql, member, wo.customer);
      const sub = wo.wo_no.match(/\/מ?(\d+)$/);
      return {
        kind: sub ? "pallet" : "job",
        code: data.code,
        woNo: wo.wo_no,
        palletNo: sub ? sub[1]! : "",
        customer: wo.customer,
        itemCode: wo.item_code && wo.item_code !== "—" ? wo.item_code : "",
        description: wo.description,
        lot: wo.lot ?? "",
        qty: Number(wo.qty),
        boxNo: 0,
        boxCount: 0,
        closedAt: "",
        nodes: await walk(sql, member.plantId, wo, ""),
      };
    });
  });
