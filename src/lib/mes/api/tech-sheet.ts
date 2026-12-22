/**
 * הנתונים של הדף הטכני (rules/tech-sheet.ts): הפקע, הצד השני של דו צדדית, בני קומבינציה, הפנטונים במחסן הצבע והמבלט במחסן המבלטים.
 *
 * לא עושה: לא כותב כלום. fillJobDefaults לא רץ כאן: הדפסה לא משנה פקע.
 */
import { createServerFn } from "@tanstack/react-start";
import { trialAuthMiddleware } from "@/lib/auth/middleware";
import { getSql, type Sql } from "@/lib/db";
import { heNum, type WoDetail } from "@/lib/mes/catalog";
import { plantStages } from "@/lib/mes/plant-stages";
import { dueLabel } from "@/lib/mes/rules/due-waiting";
import { dotKey } from "@/lib/mes/rules/dies";
import { buildTechSheet, plannedUnits, sheetsToPull, type TechJob, type TechPartInput, type TechSheet, type TechSide } from "@/lib/mes/rules/tech-sheet";
import { seedTraits, type TraitFieldMap } from "@/lib/mes/traits";
import { withAfterRoute } from "@/lib/mes/traits-api";
import { parseCenterTraits, requireMember, settle, str } from "./core";
import type { Result } from "./core";
import { dieRecordFor, dieStatusLabel } from "./die-fill";
import { JOB_KIND_LABEL, KIND_SQL, type JobKind } from "./lookup";
import { jobPackHost } from "./pack-host";
import { pantonesForJob } from "./pantones";
import { plantTraitFields } from "./trait-fields";
import { nowWo } from "./qty-now";
import { readWo } from "./workorder";

/** חלקי הקומבינציה: מה שנארז בסוף, כל בן עם האריזה שלו (בלי — של האב) */
async function comboParts(sql: Sql, plantId: string, wo: WoDetail): Promise<TechPartInput[]> {
  const rows = await sql<{ item_code: string; qty: number; ups: number; wo_no: string | null; child_qty: number | null; center_traits: string | null }>`
    select p.item_code, p.qty, p.ups, c.wo_no, c.qty as child_qty, o.center_traits
    from wo_parts p
    left join work_orders c on c.id = p.child_wo_id
    join orders o on o.id = p.order_id
    where p.parent_wo_id = ${wo.id} and p.plant_id = ${plantId}
    order by c.wo_no, p.item_code
  `;
  return rows.map((r) => {
    const own = parseCenterTraits(r.center_traits).pack ?? {};
    const pack = own.carton || own.perCarton ? own : (wo.centerTraits.pack ?? {});
    return { no: r.wo_no ?? "", item: r.item_code, qty: Number(r.child_qty ?? r.qty), ups: Number(r.ups), carton: pack.carton ?? "", perCarton: pack.perCarton ?? "" };
  });
}

async function sideOf(sql: Sql, plantId: string, wo: WoDetail, fields: TraitFieldMap, sheets: number, pantonesFrom: string): Promise<TechSide> {
  const traits = seedTraits(wo.spec, wo.centerTraits, fields);
  const rec = await dieRecordFor(sql, plantId, dotKey(traits.die?.dot ?? ""));
  const pantones = await pantonesForJob(plantId, pantonesFrom);
  const parts = wo.sheetUps > 0 ? await comboParts(sql, plantId, wo) : [];
  const size = [wo.spec.sheetW, wo.spec.sheetL].map((x) => (x ?? "").trim()).filter(Boolean).join("/");
  return {
    route: withAfterRoute(wo.steps.map((s) => ({ centerId: s.centerId, seq: s.seq })), wo.afterRoute).map((s) => s.centerId),
    traits,
    sheets,
    units: plannedUnits({ ...wo, parts }),
    die: rec ? { location: rec.location, stripLocation: rec.stripLocation, status: rec.status, statusLabel: dieStatusLabel(rec.status) } : null,
    pantones: pantones.map((p) => ({ label: p.label, balanceKg: p.card ? p.card.balanceKg : null, kgPer1000: p.kgPer1000 })),
    parts,
    specSize: size,
    stationNotes: wo.stationNotes,
    packHost: (await jobPackHost(sql, plantId, wo.id)).center,
  };
}

export async function techSheetFor(plantId: string, woId: string, by: string): Promise<TechSheet> {
  const sql = await getSql();
  const stages = await plantStages(plantId);
  const fieldMap = await plantTraitFields(sql, plantId);
  const wo = await nowWo(sql, plantId, await readWo(plantId, woId));
  const kind = ((await sql.query<{ kind: string }>(`select ${KIND_SQL} as kind from work_orders w where w.id = $1`, [wo.id]))[0]?.kind ?? "regular") as JobKind;

  // בן של קומבינציה: הגיליונות והפנטונים של הקומבינציה
  const parent = kind === "combo-child"
    ? (await sql<{ id: string }>`
        select pw.id from wo_parts p join work_orders pw on pw.id = p.parent_wo_id
        where p.order_id = ${wo.orderId} and pw.plant_id = ${plantId} and pw.order_id <> ${wo.orderId} and pw.status <> 'cancelled'
          and not exists (select 1 from pallets pl where pl.dest_wo_id = pw.id)
        order by pw.created_at desc limit 1
      `)[0]
    : undefined;
  const parentWo = parent ? await nowWo(sql, plantId, await readWo(plantId, parent.id)) : null;

  const twinNo = wo.woNo.endsWith("D") ? wo.woNo.slice(0, -1) : `${wo.woNo}D`;
  const twinId = (await sql<{ id: string }>`select id from work_orders where plant_id = ${plantId} and wo_no = ${twinNo} and status <> 'cancelled' limit 1`)[0]?.id;
  const twin = twinId ? await nowWo(sql, plantId, await readWo(plantId, twinId)) : null;
  const isB = wo.woNo.endsWith("D");
  const first = twin && isB ? twin : wo;
  const second = twin ? (isB ? wo : twin) : null;

  const sheets = sheetsToPull(parentWo ?? wo);
  const a = await sideOf(sql, plantId, first, fieldMap, first === wo ? sheets : sheetsToPull(first), first === wo && parentWo ? parentWo.id : first.id);
  const b = second ? await sideOf(sql, plantId, second, fieldMap, sheetsToPull(second), second.id) : null;

  const names = Object.fromEntries(stages.map((s) => [s.id, s.name]));
  const ups = wo.sheetUps > 0 ? wo.sheetUps : Math.max(1, wo.cutStepId ? wo.perSheet * wo.sheetCut : wo.perSheet);
  const orderQty = a.parts.length ? a.units : kind === "regular" || kind === "parent" || kind === "side-b" ? wo.qtyOrdered || a.units : plannedUnits({ ...wo, parts: [] });
  const tag = twin
    ? `דו צדדי · צד ${isB ? "A" : "B"}: ${twin.woNo}`
    : parentWo
      ? `חלק מקומבינציה ${parentWo.woNo}`
      : kind === "combo" || kind === "pallet" || kind === "child"
        ? JOB_KIND_LABEL[kind]
        : "";
  const sameSheets = !b || b.sheets === a.sheets;
  const job: TechJob = {
    no: wo.woNo,
    tag,
    name: wo.description,
    who: [wo.customer, wo.itemCode && `מק״ט ${wo.itemCode}`, wo.lot, wo.orderNo && `הזמנה ${wo.orderNo}`],
    keys: [
      { k: "כמות", v: orderQty ? heNum(orderQty) : "" },
      ...(sameSheets ? [{ k: parentWo ? "גיליונות בקומבינציה" : "גיליונות", v: a.sheets ? heNum(a.sheets) : "" }] : [{ k: "גיליונות צד A", v: heNum(a.sheets) }, { k: "גיליונות צד B", v: heNum(b!.sheets) }]),
      { k: wo.sheetUps > 0 ? "מקומות בגיליון" : "יח׳ במבלט", v: ups > 1 ? heNum(ups) : "" },
      { k: "חיתוך", v: wo.sheetCut > 1 ? `×${wo.sheetCut}` : "" },
      { k: "אספקה", v: dueLabel(wo.dueDate, wo.dueWaiting) },
    ],
    names,
    fields: fieldMap,
    a,
    b,
    sideA: "A",
    sideB: "B",
  };
  return buildTechSheet(job, by);
}

export const getTechSheet = createServerFn({ method: "GET" })
  .validator((input: unknown) => str(input, 80))
  .middleware([trialAuthMiddleware])
  .handler(async ({ data: woId, context }): Promise<Result<TechSheet>> => {
    return settle(async () => {
      const member = await requireMember(context.userId, { trial: true });
      return techSheetFor(member.plantId, woId, member.displayName);
    });
  });
