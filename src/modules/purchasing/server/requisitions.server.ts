/**
 * PURCHASING-V2 (הבעלים 1.12.2026, docs/specs/purchasing-v2.md §5.4–5.5, אושר ע״י ה־CTO): דרישות רכש מהפקע.
 *
 * • החומר: ח״צ / לוח / קרטון דחוס לשלב ההצמדה (rules/board.ts), לפקעות פתוחות ששלב ההצמדה שלהן עוד לא הסתיים. הכמות = הגיליונות
 *   המודפסים נטו + פחת ההצמדה של המפעל (purchase_settings.mount_waste_pct). המלאי = board_moves.
 * • דרישה אחת פתוחה לכל פקע + חומר (אינדקס ייחודי): החוסר האוטומטי, הלחיצה בתחנה והלחיצה בכרטיס הפקע הם אותה שורה.
 *   כמות שאדם קבע לא משתנה בחישוב האוטומטי.
 * • לאן: פריט עם ספק מועדף, מחיר ידוע ומק״ט אמיתי — ישר לטיוטה (auto = 'req') של הספק; אחרת "ממתינה לאישור ייצור" + משימה
 *   למנהל הדפוס ולמנהל הייצור (print_production) ולעובדי התחנה, ובלי תשובה עד השעה שנקבעה (escalate_hour) — עוברת למשרד.
 * • טיוטה אחת לכל ספק; אותו חומר באותה טיוטה = שורה אחת המקושרת לכל הפקעות (purchase_requisition_links), מעוגלת לאריזה ולמינימום.
 *   הזמנה מאושרת לא משתנה כאן לעולם. אישור ← "הוזמן"; ביטול ← הדרישות חוזרות ל"אושרה" בלי טיוטה.
 * • שום דבר לא יוצא לספק ולא נכתב לחשבשבת מכאן: האישור, חשבשבת והמייל — במסך ההזמנה כמו היום. במשימות אין מחיר ואין ספק.
 */
import type { Sql } from "@/lib/db";
import type { Member } from "@/lib/mes/api/core";
import { MesError, parseCenterTraits } from "@/lib/mes/api/core";
import { parseSpec } from "@/lib/mes/catalog";
import { isBusinessDay } from "@/lib/mes/rules/business-days";
import { addDaysYmd, israelYmd, ymdShort } from "@/lib/mes/rules/dates";
import { PRINT_PRODUCTION, addWorkdays } from "@/lib/mes/rules/tasks";
import { sheetsToPull } from "@/lib/mes/rules/tech-sheet";
import { seedTraits } from "@/lib/mes/traits";
import { autoRoute, boardFromKey, boardFromTraits, boardKey, boardName, boardSheets, escalateAt, isTempKey, netNeeds, orderQty, type BoardRead } from "@/modules/purchasing/rules/board";
import { parseSheetSize } from "@/modules/purchasing/rules/paper";
import { logOrder } from "@/modules/purchasing/server/orders.server";

export type Who = { id: string | null; name: string };
export const SYSTEM: Who = { id: null, name: "GOLD FLOW" };
const OPEN_JOB = `w.status in ('draft', 'held', 'released')`;
const NOT_PART = `not exists (select 1 from wo_parts p where p.child_wo_id = w.id) and not exists (select 1 from pallets pl where pl.dest_wo_id = w.id)`;
export const OPEN_STATES = ["proposed", "confirmed", "drafted"] as const;
export type ReqState = "proposed" | "confirmed" | "drafted" | "ordered" | "arrived" | "cancelled" | "not_needed" | "stock";
export type ReqSource = "auto" | "station" | "job" | "reorder" | "manual";

export type ReqSettings = { wastePct: number; escalateHour: number };
export async function reqSettings(sql: Sql, plantId: string): Promise<ReqSettings> {
  const r = (await sql<{ w: number | string | null; h: number | null }>`select mount_waste_pct as w, escalate_hour as h from purchase_settings where plant_id = ${plantId}`)[0];
  const w = Number(r?.w);
  return { wastePct: Number.isFinite(w) && r?.w !== null && r?.w !== undefined ? w : 3, escalateHour: r?.h ?? 10 };
}

export async function saveReqSettings(sql: Sql, member: Member, s: { wastePct: number; escalateHour: number }): Promise<void> {
  if (!(s.wastePct >= 0 && s.wastePct <= 50)) throw new MesError("פחת ההצמדה — בין 0 ל־50 אחוז");
  if (!(Number.isInteger(s.escalateHour) && s.escalateHour >= 6 && s.escalateHour <= 20)) throw new MesError("שעת המעבר למשרד — בין 6 ל־20");
  await sql`
    insert into purchase_settings (plant_id, mount_waste_pct, escalate_hour, updated_at, updated_by_name)
    values (${member.plantId}, ${s.wastePct}, ${s.escalateHour}, now(), ${member.displayName})
    on conflict (plant_id) do update set mount_waste_pct = excluded.mount_waste_pct, escalate_hour = excluded.escalate_hour, updated_at = now(), updated_by_name = excluded.updated_by_name
  `;
}

// ───────────── הצורך: ח״צ להצמדה ─────────────

type JobRow = {
  id: string;
  wo_no: string;
  qty: number | string;
  sheet_ups: number | string | null;
  qty_in_sheets: boolean;
  sheet_cut: number | string | null;
  cut_step_id: string | null;
  per_sheet: number | string;
  due: string | null;
  spec: string;
  center_traits: string | null;
};

export type BoardNeed = { woId: string; woNo: string; due: string | null; read: BoardRead; printed: number; sheets: number; key: string; name: string };

/** הגיליונות המודפסים נטו (בלי פחת הדפוס): sheetsToPull על הכמות בלבד, בלי הברוטו */
function printedNet(r: JobRow): number {
  const sheetCut = Math.max(1, Number(r.sheet_cut) || 1);
  const n = sheetsToPull({
    qty: Number(r.qty) || 0,
    grossQty: 0,
    sheetUps: Number(r.sheet_ups) || 0,
    perSheet: r.cut_step_id ? Number(r.per_sheet) / sheetCut : Number(r.per_sheet),
    qtyInSheets: Boolean(r.qty_in_sheets),
    sheetCut,
    cutStepId: r.cut_step_id,
  });
  return Number.isFinite(n) ? n : 0;
}

/** החומר להצמדה של פקע מהמאפיינים שלה */
export function boardOfJob(specRaw: string, traitsRaw: string | null): BoardRead {
  const spec = parseSpec(specRaw);
  const traits = seedTraits(spec, parseCenterTraits(traitsRaw));
  const p = (traits.paper ?? {}) as Record<string, unknown>;
  const size = parseSheetSize(p.sheetSize) ?? parseSheetSize(p.specialSize) ?? (spec.sheetW && spec.sheetL ? parseSheetSize(`${spec.sheetW}/${spec.sheetL}`) : null);
  return boardFromTraits(traits.mount as Record<string, unknown> | undefined, size);
}

/** הפקעות שעוד צריכות ח״צ: פתוחות, ושלב ההצמדה במסלול שלהן עוד לא הסתיים. woIds — רק אלה */
export async function boardNeeds(sql: Sql, plantId: string, woIds?: string[]): Promise<BoardNeed[]> {
  const { wastePct } = await reqSettings(sql, plantId);
  const params: unknown[] = [plantId];
  let only = "";
  if (woIds) {
    params.push(woIds);
    only = `and w.id = any($2)`;
  }
  const rows = await sql.query<JobRow>(
    `select w.id, w.wo_no, w.qty, w.sheet_ups, w.qty_in_sheets, w.sheet_cut, w.cut_step_id, o.per_sheet,
       coalesce(w.due_date, o.due_date)::text as due, o.spec, o.center_traits
     from work_orders w join orders o on o.id = w.order_id
     where w.plant_id = $1 and ${OPEN_JOB} and ${NOT_PART} ${only}
       and exists (select 1 from route_steps s where s.work_order_id = w.id and s.center_id = 'mount' and s.status in ('pending', 'active'))
     order by w.wo_no limit 2000`,
    params,
  );
  return rows.map((r) => {
    const read = boardOfJob(r.spec, r.center_traits);
    const printed = printedNet(r);
    const sheets = read.spec ? boardSheets(printed, wastePct) : 0;
    return { woId: r.id, woNo: r.wo_no, due: r.due, read, printed, sheets, key: read.spec ? boardKey(read.spec) : "", name: read.spec ? boardName(read.spec) : "" };
  });
}

export async function boardStock(sql: Sql, plantId: string): Promise<Map<string, number>> {
  const rows = await sql<{ board_key: string; sheets: number | string }>`select board_key, sum(sheets) as sheets from board_moves where plant_id = ${plantId} group by board_key`;
  return new Map(rows.map((r) => [r.board_key, Number(r.sheets)]));
}

// ───────────── הפריט והספק של חומר ─────────────

export type ItemChoice = {
  itemKey: string;
  itemName: string;
  unit: string;
  pack: number | null;
  min: number | null;
  supplierKey: string;
  supplierName: string;
  preferred: boolean;
  price: number | null;
  currency: string;
  leadDays: number | null;
  lastNumber: number | null;
  lastDate: string | null;
};

const n = (v: unknown) => (v === null || v === undefined || v === "" ? null : Number(v));

/** המק״ט של החומר (purchase_items.material_key) והספק: המועדף, ואם אין — של הרכש האחרון של אותו מק״ט */
export async function itemFor(sql: Sql, plantId: string, materialKey: string, itemKey = ""): Promise<ItemChoice> {
  const item = (
    await sql<{ item_key: string; name: string; unit: string; pack_qty: string | null; min_qty: string | null }>`
      select item_key, name, unit, pack_qty, min_qty from purchase_items
      where plant_id = ${plantId} and ((${itemKey} <> '' and item_key = ${itemKey}) or (${itemKey} = '' and material_key = ${materialKey}))
      order by temp, updated_at desc limit 1
    `
  )[0];
  const spec = boardFromKey(materialKey);
  const key = item?.item_key ?? itemKey;
  const base = { itemKey: key, itemName: item?.name || (spec ? boardName(spec) : ""), unit: item?.unit || (spec ? "גיליון" : ""), pack: n(item?.pack_qty), min: n(item?.min_qty) };
  const empty = { supplierKey: "", supplierName: "", preferred: false, price: null, currency: 'ש"ח', leadDays: null, lastNumber: null, lastDate: null };
  if (!key) return { ...base, ...empty };
  const si = (
    await sql<{ supplier_key: string; supplier_name: string; preferred: boolean; last_price: string | null; last_currency: string; lead_days: number | null; pack_qty: string | null; min_qty: string | null; last_number: string | null; last_date: string | null }>`
      select supplier_key, supplier_name, preferred, last_price, last_currency, lead_days, pack_qty, min_qty, last_number, last_date::text as last_date
      from purchase_supplier_items where plant_id = ${plantId} and item_key = ${key} and active
      order by preferred desc, last_date desc nulls last limit 1
    `
  )[0];
  if (si) {
    return {
      ...base,
      pack: n(si.pack_qty) ?? base.pack,
      min: n(si.min_qty) ?? base.min,
      supplierKey: si.supplier_key.startsWith("card:") ? "" : si.supplier_key,
      supplierName: si.supplier_name,
      preferred: si.preferred,
      price: n(si.last_price),
      currency: si.last_currency || 'ש"ח',
      leadDays: si.lead_days,
      lastNumber: n(si.last_number),
      lastDate: si.last_date,
    };
  }
  // בלי כרטיס ספק לפריט: הרכש האחרון שנקרא מחשבשבת
  const mi = (await sql<{ last_order: Record<string, unknown> | string }>`select last_order from material_items where plant_id = ${plantId} and item_key = ${key}`)[0];
  const lo = mi ? (typeof mi.last_order === "string" ? (JSON.parse(mi.last_order) as Record<string, unknown>) : mi.last_order) : null;
  if (!lo) return { ...base, ...empty };
  return {
    ...base,
    supplierKey: String(lo.accountKey ?? ""),
    supplierName: String(lo.accountName ?? ""),
    preferred: false,
    price: n(lo.price),
    currency: String(lo.currency ?? 'ש"ח') || 'ש"ח',
    leadDays: null,
    lastNumber: n(lo.number),
    lastDate: (lo.date as string | null) ?? null,
  };
}

// ───────────── הדרישות ─────────────

export type ReqRow = {
  id: string;
  source: ReqSource;
  wo_id: string | null;
  wo_no: string;
  center_id: string;
  material_key: string;
  family: string;
  item_key: string;
  item_name: string;
  qty: number | string;
  unit: string;
  need_by: string | null;
  state: ReqState;
  supplier_key: string;
  supplier_name: string;
  order_id: string | null;
  line_id: string | null;
  note: string;
  reason: string;
  escalate_at: string | null;
  escalated_at: string | null;
  confirmed_by_name: string;
  confirmed_at: string | null;
  created_by_name: string;
  created_at: string;
};
const REQ_COLS = `id, source, wo_id, wo_no, center_id, material_key, family, item_key, item_name, qty, unit, need_by::text as need_by, state, supplier_key, supplier_name,
  order_id, line_id, note, reason, escalate_at::text as escalate_at, escalated_at::text as escalated_at, confirmed_by_name, confirmed_at::text as confirmed_at, created_by_name, created_at::text as created_at`;

export async function loadReq(sql: Sql, plantId: string, id: string): Promise<ReqRow> {
  const r = (await sql.query<ReqRow>(`select ${REQ_COLS} from purchase_requisitions where plant_id = $1 and id = $2`, [plantId, id]))[0];
  if (!r) throw new MesError("הדרישה לא נמצאה");
  return r;
}

async function openReqFor(sql: Sql, plantId: string, woId: string, materialKey: string): Promise<ReqRow | null> {
  return (
    (
      await sql.query<ReqRow>(`select ${REQ_COLS} from purchase_requisitions where plant_id = $1 and wo_id = $2 and material_key = $3 and state = any($4)`, [
        plantId,
        woId,
        materialKey,
        [...OPEN_STATES],
      ])
    )[0] ?? null
  );
}

async function setState(sql: Sql, plantId: string, id: string, state: ReqState, extra: { reason?: string } = {}) {
  await sql`update purchase_requisitions set state = ${state}, reason = coalesce(${extra.reason ?? null}, reason), updated_at = now() where plant_id = ${plantId} and id = ${id}`;
}

export type RaiseResult = { raised: number; updated: number; drafted: number; cancelled: number };

/**
 * החוסר בח״צ של הפקעות → דרישות. woIds — רק הפקעות האלה (אחרי שחרור / מעבר שלב); בלי — כל המפעל (הריצה הלילית), ואז גם דרישה
 * אוטומטית של פקע שכבר לא צריכה (בוטלה, הסתיימה, שונו המאפיינים) מתבטלת או יוצאת מהטיוטה.
 */
export async function raiseRequisitions(sql: Sql, plantId: string, woIds?: string[], now = new Date()): Promise<RaiseResult> {
  const out: RaiseResult = { raised: 0, updated: 0, drafted: 0, cancelled: 0 };
  const all = await boardNeeds(sql, plantId);
  const stock = await boardStock(sql, plantId);
  // פקע שכבר יש לה דרישה פתוחה / שהוזמנה — מכוסה ממנה, ולא לוקחת מהמלאי
  // "יש במלאי" / "לא צריך" של אדם — נשאר: לא נפתחת שוב דרישה אוטומטית לאותה פקע וחומר
  const reqs = await sql.query<ReqRow>(
    `select ${REQ_COLS} from purchase_requisitions where plant_id = $1 and wo_id is not null
       and (state = any($2) or (state in ('stock', 'not_needed') and confirmed_by_name <> ''))`,
    [plantId, [...OPEN_STATES, "ordered"]],
  );
  const covered = new Set(reqs.filter((r) => !(OPEN_STATES as readonly string[]).includes(r.state) || r.confirmed_by_name).map((r) => `${r.wo_id}|${r.material_key}`));
  const jobs = all.filter((j) => j.read.spec && j.sheets > 0 && !covered.has(`${j.woId}|${j.key}`));
  const cover = netNeeds(
    jobs.map((j) => ({ woId: j.woId, key: j.key, need: j.sheets, due: j.due })),
    stock,
    [],
  );
  const only = woIds ? new Set(woIds) : null;
  const { escalateHour } = await reqSettings(sql, plantId);
  for (const c of cover) {
    if (only && !only.has(c.woId)) continue;
    const j = jobs.find((x) => x.woId === c.woId)!;
    const existing = reqs.find((r) => r.wo_id === c.woId && r.material_key === c.key && (OPEN_STATES as readonly string[]).includes(r.state));
    if (c.missing <= 0) {
      if (existing && existing.source === "auto" && !existing.confirmed_by_name) {
        await dropReq(sql, plantId, existing, "cancelled", "יש במלאי");
        out.cancelled++;
      }
      continue;
    }
    if (existing) {
      if (Number(existing.qty) !== c.missing && existing.source === "auto" && !existing.confirmed_by_name) {
        await sql`update purchase_requisitions set qty = ${c.missing}, need_by = ${j.due}::date, updated_at = now() where plant_id = ${plantId} and id = ${existing.id}`;
        if (existing.state === "drafted" && existing.line_id) await relinkQty(sql, plantId, existing, c.missing);
        await reqTasks(sql, plantId, await loadReq(sql, plantId, existing.id));
        out.updated++;
      }
      continue;
    }
    const choice = await itemFor(sql, plantId, c.key);
    const route = autoRoute({ preferredSupplier: choice.preferred ? choice.supplierKey : "", price: choice.price, itemKey: choice.itemKey });
    const id = crypto.randomUUID();
    const esc = route === "proposed" ? escalateAt(now, escalateHour, isBusinessDay).toISOString() : null;
    const inserted = await sql<{ id: string }>`
      insert into purchase_requisitions (id, plant_id, source, wo_id, wo_no, center_id, material_key, family, item_key, item_name, spec, qty, unit, need_by, state,
        supplier_key, supplier_name, escalate_at, created_by_name)
      values (${id}, ${plantId}, 'auto', ${c.woId}, ${j.woNo}, 'mount', ${c.key}, 'board', ${choice.itemKey}, ${choice.itemName || j.name}, ${JSON.stringify(j.read.spec)}::jsonb,
        ${c.missing}, ${choice.unit || "גיליון"}, ${j.due}::date, ${route === "draft" ? "confirmed" : "proposed"}, ${choice.supplierKey}, ${choice.supplierName}, ${esc}::timestamptz, ${SYSTEM.name})
      on conflict do nothing
      returning id
    `;
    if (!inserted[0]) continue;
    out.raised++;
    if (route === "draft") {
      await addToDraft(sql, plantId, id, SYSTEM);
      out.drafted++;
    }
    await reqTasks(sql, plantId, await loadReq(sql, plantId, id));
  }
  if (!only) {
    // דרישה אוטומטית שאדם לא נגע בה, של פקע שכבר לא צריכה ח״צ (בוטלה / הסתיימה / שונו המאפיינים)
    const need = new Set(jobs.map((j) => `${j.woId}|${j.key}`));
    for (const r of reqs) {
      if (r.source !== "auto" || r.confirmed_by_name || !(OPEN_STATES as readonly string[]).includes(r.state)) continue;
      if (need.has(`${r.wo_id}|${r.material_key}`)) continue;
      await dropReq(sql, plantId, r, "cancelled", "הפקע כבר לא צריכה");
      out.cancelled++;
    }
  }
  return out;
}

/** דרישה יוצאת (בוטלה / לא צריך / יש במלאי): יוצאת מהטיוטה אם הייתה בה, והמשימות נסגרות */
async function dropReq(sql: Sql, plantId: string, r: ReqRow, state: "cancelled" | "not_needed" | "stock", reason: string) {
  if (r.state === "drafted" && r.line_id) await unlink(sql, plantId, r);
  await sql`update purchase_requisitions set state = ${state}, reason = ${reason}, order_id = null, line_id = null, updated_at = now() where plant_id = ${plantId} and id = ${r.id}`;
  await closeReqTasks(sql, plantId, r.id);
}

/**
 * לחיצה בתחנה / בכרטיס הפקע / "להזמין" במשימה: הדרישה של הפקע + החומר (פותחת אם אין, מאשרת את האוטומטית אם יש), בכמות שאדם קבע,
 * ונכנסת לטיוטה של הספק. הזמנה מאושרת לא משתנה.
 */
export async function pressForJob(sql: Sql, member: Member, o: { woId: string; qty?: number; note?: string; source: "station" | "job" }): Promise<ReqRow> {
  const need = (await boardNeeds(sql, member.plantId, [o.woId]))[0];
  if (!need) throw new MesError("לפקע הזו אין הצמדה פתוחה");
  if (!need.read.spec) throw new MesError(need.read.why === "size" ? "חסרה מידה להצמדה בכרטיס הפקע" : need.read.why === "kind" ? "לא כתוב איזה ח״צ (לבן / חום) בהצמדה" : "בפקע הזו אין הצמדה");
  const qty = o.qty ?? need.sheets;
  if (!(qty > 0 && qty <= 999_999)) throw new MesError("כמות לא תקינה");
  const who = { id: member.userId, name: member.displayName };
  let r = await openReqFor(sql, member.plantId, o.woId, need.key);
  if (r && (r.state === "drafted" || r.state === "confirmed")) {
    if (Number(r.qty) !== qty) {
      await sql`update purchase_requisitions set qty = ${qty}, note = ${o.note ?? r.note}, confirmed_by = ${who.id}, confirmed_by_name = ${who.name}, confirmed_at = now(), updated_at = now() where id = ${r.id} and plant_id = ${member.plantId}`;
      if (r.state === "drafted") await relinkQty(sql, member.plantId, r, qty);
    }
    return loadReq(sql, member.plantId, r.id);
  }
  if (!r) {
    const choice = await itemFor(sql, member.plantId, need.key);
    const id = crypto.randomUUID();
    await sql`
      insert into purchase_requisitions (id, plant_id, source, wo_id, wo_no, center_id, material_key, family, item_key, item_name, spec, qty, unit, need_by, state,
        supplier_key, supplier_name, note, created_by_name)
      values (${id}, ${member.plantId}, ${o.source}, ${o.woId}, ${need.woNo}, 'mount', ${need.key}, 'board', ${choice.itemKey}, ${choice.itemName || need.name}, ${JSON.stringify(need.read.spec)}::jsonb,
        ${qty}, ${choice.unit || "גיליון"}, ${need.due}::date, 'proposed', ${choice.supplierKey}, ${choice.supplierName}, ${o.note ?? ""}, ${who.name})
    `;
    r = await loadReq(sql, member.plantId, id);
  } else {
    await sql`update purchase_requisitions set qty = ${qty}, note = ${o.note ?? r.note}, updated_at = now() where id = ${r.id} and plant_id = ${member.plantId}`;
  }
  return confirmReq(sql, member.plantId, r.id, who);
}

/** "להזמין": דרישה שממתינה לאישור ייצור → אושרה → לטיוטה של הספק. אדם או המעבר למשרד */
export async function confirmReq(sql: Sql, plantId: string, id: string, who: Who, o: { qty?: number; escalated?: boolean } = {}): Promise<ReqRow> {
  const r = await loadReq(sql, plantId, id);
  if (r.state !== "proposed" && r.state !== "confirmed") throw new MesError(r.state === "drafted" ? "הדרישה כבר בטיוטה" : "הדרישה כבר טופלה");
  if (o.qty !== undefined && !(o.qty > 0 && o.qty <= 999_999)) throw new MesError("כמות לא תקינה");
  await sql`
    update purchase_requisitions set state = 'confirmed', qty = ${o.qty ?? Number(r.qty)},
      confirmed_by = ${o.escalated ? null : who.id}, confirmed_by_name = ${o.escalated ? "" : who.name}, confirmed_at = now(),
      escalated_at = ${o.escalated ? new Date().toISOString() : null}::timestamptz, updated_at = now()
    where plant_id = ${plantId} and id = ${id}
  `;
  await addToDraft(sql, plantId, id, who);
  if (o.escalated) await escalateTasks(sql, plantId, await loadReq(sql, plantId, id));
  else await closeReqTasks(sql, plantId, id);
  return loadReq(sql, plantId, id);
}

/** "יש במלאי" / "לא צריך" מהמשימה או מהתחנה */
export async function dismissReq(sql: Sql, member: Member, id: string, why: "stock" | "not_needed", note = ""): Promise<void> {
  const r = await loadReq(sql, member.plantId, id);
  if (!(OPEN_STATES as readonly string[]).includes(r.state)) throw new MesError("הדרישה כבר טופלה");
  await dropReq(sql, member.plantId, r, why, note || (why === "stock" ? `יש במלאי · ${member.displayName}` : `לא צריך · ${member.displayName}`));
  // מה שהאדם אמר נשאר: החישוב האוטומטי לא פותח אותה שוב לאותה פקע
  await sql`update purchase_requisitions set confirmed_by = ${member.userId}, confirmed_by_name = ${member.displayName}, confirmed_at = now() where id = ${id} and plant_id = ${member.plantId}`;
}

// ───────────── הטיוטה לכל ספק ─────────────

/** הטיוטה הפתוחה של הספק (auto = 'req'), או חדשה. ספק לא ידוע = טיוטה "בלי ספק", המשרד בוחר */
async function draftOf(sql: Sql, plantId: string, supplierKey: string, supplierName: string, who: Who): Promise<string> {
  const found = (
    await sql<{ id: string }>`
      select id from purchase_orders where plant_id = ${plantId} and status = 'draft' and auto = 'req'
        and upper(supplier_key) = upper(${supplierKey}) and (${supplierKey} <> '' or lower(supplier_name) = lower(${supplierName}))
      order by created_at limit 1
    `
  )[0];
  if (found) return found.id;
  const id = crypto.randomUUID();
  await sql`
    insert into purchase_orders (id, plant_id, supplier_key, supplier_name, created_by, created_by_name, auto, internal_note)
    values (${id}, ${plantId}, ${supplierKey}, ${supplierName}, ${who.id}, ${who.name}, 'req', 'נפתחה מדרישות רכש של הפקעות')
  `;
  await logOrder(sql, plantId, id, who, "create", { auto: "req", supplier: supplierName || supplierKey });
  return id;
}

type LineDb = { id: string; order_id: string; item_key: string; qty: number | string; status: string };

/** הדרישה לטיוטה: אותו חומר באותה טיוטה = אותה שורה, מקושרת לכל הפקעות */
export async function addToDraft(sql: Sql, plantId: string, id: string, who: Who): Promise<{ orderId: string; lineId: string }> {
  const r = await loadReq(sql, plantId, id);
  if (r.state === "drafted" && r.order_id && r.line_id) return { orderId: r.order_id, lineId: r.line_id };
  const choice = await itemFor(sql, plantId, r.material_key, r.item_key);
  const supplierKey = r.supplier_key || choice.supplierKey;
  const supplierName = r.supplier_name || choice.supplierName;
  const orderId = await draftOf(sql, plantId, supplierKey, supplierName, who);
  // שורה קיימת לאותו חומר (דרך הדרישות שעליה), או לאותו מק״ט
  const same = (
    await sql<LineDb>`
      select l.id, l.order_id, l.item_key, l.qty, o.status from purchase_lines l join purchase_orders o on o.id = l.order_id
      where l.plant_id = ${plantId} and l.order_id = ${orderId} and (
        exists (select 1 from purchase_requisition_links k join purchase_requisitions q on q.id = k.requisition_id
                where k.line_id = l.id and q.material_key = ${r.material_key})
        or (${choice.itemKey} <> '' and upper(l.item_key) = upper(${choice.itemKey})))
      order by l.line_no limit 1
    `
  )[0];
  let lineId = same?.id;
  if (!lineId) {
    lineId = crypto.randomUUID();
    const no = Number((await sql<{ n: number | string }>`select coalesce(max(line_no), 0) + 1 as n from purchase_lines where order_id = ${orderId}`)[0]!.n);
    await sql`
      insert into purchase_lines (id, order_id, plant_id, line_no, item_key, item_name, details, qty, unit, price, currency, due_date, job_no, last_price, last_currency, last_number, last_date)
      values (${lineId}, ${orderId}, ${plantId}, ${no}, ${choice.itemKey}, ${(choice.itemName || r.item_name).slice(0, 100)}, '', ${Number(r.qty)}, ${choice.unit || r.unit || "גיליון"},
        ${choice.price ?? 0}, ${choice.currency || 'ש"ח'}, ${r.need_by}::date, '', ${choice.price}, ${choice.price === null ? null : choice.currency}, ${choice.lastNumber}, ${choice.lastDate}::date)
    `;
  }
  await sql`
    insert into purchase_requisition_links (plant_id, line_id, requisition_id, qty) values (${plantId}, ${lineId}, ${r.id}, ${Number(r.qty)})
    on conflict (line_id, requisition_id) do update set qty = excluded.qty, at = now()
  `;
  await sql`
    update purchase_requisitions set state = 'drafted', order_id = ${orderId}, line_id = ${lineId}, supplier_key = ${supplierKey}, supplier_name = ${supplierName},
      item_key = case when item_key = '' then ${choice.itemKey} else item_key end, updated_at = now()
    where plant_id = ${plantId} and id = ${r.id}
  `;
  await recomputeLine(sql, plantId, lineId, choice);
  await logOrder(sql, plantId, orderId, who, "requisition", { requisition: r.id, job: r.wo_no, qty: Number(r.qty) });
  await draftTask(sql, plantId, orderId);
  return { orderId, lineId };
}

/** שורה מקושרת: הכמות = סכום הדרישות, מעוגל לאריזה ולמינימום; הפרטים = הפקעות; התאריך = הקרוב ביותר. רק בטיוטה */
export async function recomputeLine(sql: Sql, plantId: string, lineId: string, choice?: Pick<ItemChoice, "pack" | "min">): Promise<void> {
  const line = (await sql<LineDb>`select l.id, l.order_id, l.item_key, l.qty, o.status from purchase_lines l join purchase_orders o on o.id = l.order_id where l.id = ${lineId} and l.plant_id = ${plantId}`)[0];
  if (!line || line.status !== "draft") return;
  const links = await sql<{ qty: number | string; wo_no: string; need_by: string | null; material_key: string }>`
    select k.qty, q.wo_no, q.need_by::text as need_by, q.material_key from purchase_requisition_links k join purchase_requisitions q on q.id = k.requisition_id
    where k.plant_id = ${plantId} and k.line_id = ${lineId} order by q.need_by nulls last, q.wo_no
  `;
  if (!links.length) {
    await sql`delete from purchase_lines where id = ${lineId} and plant_id = ${plantId}`;
    await dropEmptyDraft(sql, plantId, line.order_id);
    return;
  }
  const c = choice ?? (await itemFor(sql, plantId, links[0]!.material_key, line.item_key));
  const need = links.reduce((s, k) => s + Number(k.qty), 0);
  const qty = orderQty(need, c.pack, c.min);
  const jobs = [...new Set(links.map((k) => k.wo_no).filter(Boolean))];
  const due = links.map((k) => k.need_by).filter(Boolean).sort()[0] ?? null;
  await sql`
    update purchase_lines set qty = ${qty}, details = ${jobs.length ? `לפקעות: ${jobs.join(", ")}`.slice(0, 250) : ""}, job_no = ${jobs.length === 1 ? jobs[0]!.slice(0, 20) : ""},
      due_date = ${due}::date
    where id = ${lineId} and plant_id = ${plantId}
  `;
  await sql`update purchase_orders set updated_at = now() where id = ${line.order_id} and plant_id = ${plantId}`;
}

async function relinkQty(sql: Sql, plantId: string, r: ReqRow, qty: number) {
  if (!r.line_id) return;
  await sql`update purchase_requisition_links set qty = ${qty}, at = now() where plant_id = ${plantId} and line_id = ${r.line_id} and requisition_id = ${r.id}`;
  await recomputeLine(sql, plantId, r.line_id);
}

async function unlink(sql: Sql, plantId: string, r: ReqRow) {
  if (!r.line_id) return;
  const st = (await sql<{ status: string }>`select o.status from purchase_lines l join purchase_orders o on o.id = l.order_id where l.id = ${r.line_id} and l.plant_id = ${plantId} and o.plant_id = ${plantId}`)[0]?.status;
  // הזמנה מאושרת לא משתנה: הקישור נשאר והמשרד רואה שהפקע השתנתה
  if (st && st !== "draft") return;
  await sql`delete from purchase_requisition_links where plant_id = ${plantId} and line_id = ${r.line_id} and requisition_id = ${r.id}`;
  await recomputeLine(sql, plantId, r.line_id);
}

/** טיוטה של דרישות שהתרוקנה ולא קיבלה מספר — נמחקת (כמו טיוטת נייר) */
async function dropEmptyDraft(sql: Sql, plantId: string, orderId: string) {
  const o = (await sql<{ number: string | null; auto: string; status: string; lines: number }>`
    select o.number, o.auto, o.status, (select count(*)::int from purchase_lines l where l.order_id = o.id and l.plant_id = ${plantId}) as lines from purchase_orders o where o.id = ${orderId} and o.plant_id = ${plantId}
  `)[0];
  if (!o || o.status !== "draft" || o.auto !== "req" || o.number || o.lines > 0) return;
  await logOrder(sql, plantId, orderId, SYSTEM, "delete-draft", { reason: "אין יותר דרישות" });
  await sql`delete from purchase_orders where id = ${orderId} and plant_id = ${plantId}`;
  await closeTask(sql, plantId, draftTaskId(orderId));
}

// ───────────── מה שקורה בהזמנה (שקע מ־orders.server) ─────────────

/** אישור: הדרישות של ההזמנה → "הוזמן", המשימות נסגרות */
export async function afterApprove(sql: Sql, plantId: string, orderId: string): Promise<void> {
  const rows = await sql<{ id: string }>`
    update purchase_requisitions q set state = 'ordered', updated_at = now()
    from purchase_requisition_links k join purchase_lines l on l.id = k.line_id
    where q.plant_id = ${plantId} and k.requisition_id = q.id and l.order_id = ${orderId} and q.state in ('drafted', 'confirmed')
    returning q.id
  `;
  for (const r of rows) await closeReqTasks(sql, plantId, r.id);
  await closeTask(sql, plantId, draftTaskId(orderId));
}

/** ביטול / שמירה שהורידה שורה: דרישה שהשורה שלה כבר לא בהזמנה (או ההזמנה בוטלה) חוזרת ל"אושרה" בלי טיוטה, והמשרד רואה אותה */
export async function afterOrderChange(sql: Sql, plantId: string, orderId: string, cancelled = false): Promise<void> {
  const rows = await sql<{ id: string; line_id: string | null }>`
    select q.id, q.line_id from purchase_requisitions q
    where q.plant_id = ${plantId} and q.order_id = ${orderId} and q.state in ('drafted', 'ordered')
      and (${cancelled} or not exists (select 1 from purchase_lines l where l.id = q.line_id))
  `;
  for (const r of rows) {
    if (r.line_id) await sql`delete from purchase_requisition_links where plant_id = ${plantId} and line_id = ${r.line_id} and requisition_id = ${r.id}`;
    await sql`update purchase_requisitions set state = 'confirmed', order_id = null, line_id = null, reason = ${cancelled ? "ההזמנה בוטלה" : "השורה הוסרה מההזמנה"}, updated_at = now() where id = ${r.id} and plant_id = ${plantId}`;
  }
  if (cancelled) {
    await closeTask(sql, plantId, draftTaskId(orderId));
    return;
  }
  // שמירה אחרי אישור מחזירה את ההזמנה לטיוטה: הדרישות שעדיין עליה חוזרות ל"בטיוטה"
  const st = (await sql<{ status: string }>`select status from purchase_orders where id = ${orderId} and plant_id = ${plantId}`)[0]?.status;
  if (st === "draft") {
    await sql`update purchase_requisitions set state = 'drafted', updated_at = now() where plant_id = ${plantId} and order_id = ${orderId} and state = 'ordered'`;
    await draftTask(sql, plantId, orderId);
  }
}

// ───────────── המעבר למשרד (טיק) ─────────────

/** דרישות שממתינות לייצור ועבר הזמן שלהן → לטיוטה, והמשימה עוברת למשרד. פעם אחת לדרישה */
export async function escalateDue(sql: Sql, plantId: string, now = new Date()): Promise<number> {
  const due = await sql<{ id: string }>`
    select id from purchase_requisitions where plant_id = ${plantId} and state = 'proposed' and escalate_at is not null and escalate_at <= ${now.toISOString()}::timestamptz and escalated_at is null
    order by escalate_at limit 200
  `;
  for (const r of due) await confirmReq(sql, plantId, r.id, { id: null, name: "GOLD FLOW · מעבר למשרד" }, { escalated: true });
  return due.length;
}

// ───────────── משימות (בלי מחיר ובלי ספק) ─────────────

const reqTaskId = (id: string) => `purchase-req-${id}`;
const reqStationTaskId = (id: string) => `purchase-req-st-${id}`;
const draftTaskId = (orderId: string) => `purchase-draft-${orderId}`;
const fmt = (v: number) => v.toLocaleString("en-US", { maximumFractionDigits: 3 });
const dmy = (s: string | null) => (s ? `${ymdShort(s)}` : "");

/** טקסט המשימה: מה, כמה, לאיזו פקע, עד מתי, ומתי יגיע אם מזמינים היום. בלי מחיר ובלי ספק — כל מנהל קורא משימות */
export function reqTaskText(r: Pick<ReqRow, "state" | "item_name" | "qty" | "unit" | "wo_no" | "need_by">, lead: number | null, today: string): { title: string; description: string; high: boolean } {
  const what = `${r.item_name} · ${fmt(Number(r.qty))} ${r.unit || ""}`.trim();
  const drafted = r.state === "drafted" || r.state === "confirmed";
  const title = (drafted ? `חומר לפקע ${r.wo_no} בטיוטת הזמנה · ${what}` : `להזמין חומר לפקע ${r.wo_no} · ${what}`).slice(0, 200);
  const arrive = lead !== null ? addDaysYmd(today, lead) : null;
  const late = Boolean(arrive && r.need_by && arrive > r.need_by);
  const description = [
    `חומר: ${what}`,
    `לפקע: ${r.wo_no}`,
    r.need_by ? `צריך עד: ${dmy(r.need_by)} (ההצמדה)` : "",
    arrive ? (late ? `אם מזמינים היום — יגיע ${dmy(arrive)}, אחרי ${dmy(r.need_by)}` : `אם מזמינים היום — יגיע ${dmy(arrive)}`) : "",
    drafted ? "נכנס לטיוטה; המשרד מאשר ושולח." : "להזמין / לשנות כמות / יש במלאי / לא צריך. בלי תשובה — עובר למשרד.",
  ]
    .filter(Boolean)
    .join("\n");
  return { title, description, high: !drafted || late };
}

async function putTask(sql: Sql, plantId: string, t: { id: string; title: string; description: string; role: string; high: boolean; woId: string | null; center: string }) {
  const due = addWorkdays(israelYmd(), 0, isBusinessDay);
  const added = await sql<{ inserted: boolean }>`
    insert into tasks (id, plant_id, title, description, status, priority, assignee_role, start_date, due_date, work_order_id, center_id, created_by, created_by_name)
    values (${t.id}, ${plantId}, ${t.title}, ${t.description}, 'todo', ${t.high ? "high" : "normal"}, ${t.role}, ${due}::date, ${due}::date, ${t.woId}, ${t.center}, '', 'רכש')
    on conflict (id) do update set title = excluded.title, description = excluded.description, priority = excluded.priority, assignee_role = excluded.assignee_role, updated_at = now()
    returning (xmax = 0) as inserted
  `;
  if (added[0]?.inserted) await sql`insert into task_reminders (id, plant_id, task_id, remind_days_before) values (${crypto.randomUUID()}, ${plantId}, ${t.id}, 0)`;
}

/** המשימות של דרישה: מנהל הדפוס + מנהל הייצור (אחת לשניהם), ועובדי התחנה */
export async function reqTasks(sql: Sql, plantId: string, r: ReqRow): Promise<void> {
  if (!(OPEN_STATES as readonly string[]).includes(r.state)) return;
  try {
    const lead = r.item_key ? ((await itemFor(sql, plantId, r.material_key, r.item_key)).leadDays ?? null) : null;
    const text = reqTaskText(r, lead, israelYmd());
    const woId = r.wo_id && (await sql<{ id: string }>`select id from work_orders where id = ${r.wo_id} and plant_id = ${plantId}`)[0] ? r.wo_id : null;
    await putTask(sql, plantId, { id: reqTaskId(r.id), ...text, role: PRINT_PRODUCTION, woId, center: r.center_id });
    if (r.center_id) await putTask(sql, plantId, { id: reqStationTaskId(r.id), ...text, role: `center:${r.center_id}`, woId, center: r.center_id });
  } catch (e) {
    console.error("[purchase-req-task]", e instanceof Error ? e.message : e);
  }
}

async function closeTask(sql: Sql, plantId: string, id: string) {
  await sql`update tasks set status = 'done', done_at = now(), updated_at = now() where plant_id = ${plantId} and id = ${id} and status <> 'done'`;
}

export async function closeReqTasks(sql: Sql, plantId: string, id: string): Promise<void> {
  await closeTask(sql, plantId, reqTaskId(id));
  await closeTask(sql, plantId, reqStationTaskId(id));
}

/** בלי תשובה מהייצור: המשימה עוברת למשרד, ושל התחנה נסגרת */
async function escalateTasks(sql: Sql, plantId: string, r: ReqRow) {
  await sql`
    update tasks set assignee_role = 'admin', title = left(${`לא אושר בייצור · `} || title, 200), updated_at = now()
    where plant_id = ${plantId} and id = ${reqTaskId(r.id)} and status <> 'done' and assignee_role <> 'admin'
  `;
  await closeTask(sql, plantId, reqStationTaskId(r.id));
}

/** משימה אחת למשרד לכל טיוטת דרישות שממתינה: כמה שורות */
async function draftTask(sql: Sql, plantId: string, orderId: string) {
  try {
    const o = (await sql<{ supplier_name: string; supplier_key: string; lines: number }>`
      select o.supplier_name, o.supplier_key, (select count(*)::int from purchase_lines l where l.order_id = o.id and l.plant_id = ${plantId}) as lines from purchase_orders o where o.id = ${orderId} and o.plant_id = ${plantId} and o.status = 'draft'
    `)[0];
    if (!o) return;
    const who = o.supplier_name || o.supplier_key || "בלי ספק";
    await putTask(sql, plantId, {
      id: draftTaskId(orderId),
      title: `טיוטת הזמנה מדרישות ממתינה לאישור · ${who} · ${o.lines} שורות`.slice(0, 200),
      description: `נפתחה מדרישות רכש של הפקעות. מסך: רכש ← טיוטות לאישור.`,
      role: "admin",
      high: false,
      woId: null,
      center: "",
    });
  } catch (e) {
    console.error("[purchase-draft-task]", e instanceof Error ? e.message : e);
  }
}

// ───────────── מה שהמסכים רואים ─────────────

export type ReqView = {
  id: string;
  source: ReqSource;
  state: ReqState;
  woId: string | null;
  woNo: string;
  centerId: string;
  materialKey: string;
  itemKey: string;
  itemName: string;
  qty: number;
  unit: string;
  needBy: string | null;
  supplierName: string;
  orderId: string | null;
  note: string;
  reason: string;
  by: string;
  confirmedBy: string;
  escalated: boolean;
  createdAt: string;
  temp: boolean;
};

const viewOf = (r: ReqRow, prices: boolean): ReqView => ({
  id: r.id,
  source: r.source,
  state: r.state,
  woId: r.wo_id,
  woNo: r.wo_no,
  centerId: r.center_id,
  materialKey: r.material_key,
  itemKey: r.item_key,
  itemName: r.item_name,
  qty: Number(r.qty),
  unit: r.unit,
  needBy: r.need_by,
  // הספק — רק למי שרואה מחירים (בעלים ואדמיניסטרציה)
  supplierName: prices ? r.supplier_name : "",
  orderId: r.order_id,
  note: r.note,
  reason: r.reason,
  by: r.created_by_name,
  confirmedBy: r.confirmed_by_name,
  escalated: Boolean(r.escalated_at),
  createdAt: r.created_at,
  temp: isTempKey(r.item_key),
});

export async function listReqs(sql: Sql, plantId: string, prices: boolean, opts: { open?: boolean; woId?: string } = {}): Promise<ReqView[]> {
  const params: unknown[] = [plantId];
  let where = "plant_id = $1";
  if (opts.open) {
    params.push([...OPEN_STATES]);
    where += ` and state = any($${params.length})`;
  } else where += ` and (state = any(array['proposed','confirmed','drafted','ordered']) or updated_at > now() - interval '14 days')`;
  if (opts.woId) {
    params.push(opts.woId);
    where += ` and wo_id = $${params.length}`;
  }
  const rows = await sql.query<ReqRow>(`select ${REQ_COLS} from purchase_requisitions where ${where} order by need_by nulls last, created_at limit 500`, params);
  return rows.map((r) => viewOf(r, prices));
}

/** החומרים של פקע (כרטיס "חומרים לפקע" בתחנה ובכרטיס הפקע): ח״צ להצמדה — צריך, במלאי, הדרישה ומצבה. בלי מחיר ובלי ספק */
export type JobBoard = { state: "none" | "nodata" | "stock" | "short" | ReqState; why: string; name: string; key: string; need: number; inStock: number; req: ReqView | null };
export async function jobBoard(sql: Sql, plantId: string, woId: string): Promise<JobBoard> {
  const need = (await boardNeeds(sql, plantId, [woId]))[0];
  if (!need) return { state: "none", why: "", name: "", key: "", need: 0, inStock: 0, req: null };
  if (!need.read.spec) return { state: need.read.why === "none" ? "none" : "nodata", why: need.read.why, name: "", key: "", need: 0, inStock: 0, req: null };
  const inStock = Math.max(0, (await boardStock(sql, plantId)).get(need.key) ?? 0);
  const rows = await sql.query<ReqRow>(`select ${REQ_COLS} from purchase_requisitions where plant_id = $1 and wo_id = $2 and material_key = $3 order by created_at desc limit 1`, [plantId, woId, need.key]);
  const req = rows[0] ? viewOf(rows[0], false) : null;
  const live = req && !["cancelled"].includes(req.state) ? req : null;
  const state = live ? live.state : inStock >= need.sheets ? "stock" : "short";
  return { state, why: "", name: need.name, key: need.key, need: need.sheets, inStock, req: live };
}

// ───────────── מלאי ח״צ ─────────────

/** שלב ההצמדה של הפקע הסתיים → הגיליונות שלה יוצאים ממלאי הח״צ, פעם אחת לפקע, לא מתחת לאפס, ורק לח״צ שיש לו תנועות כאן; הדרישה שהוזמנה → "הגיע" */
export async function issueBoardForJobs(sql: Sql, plantId: string, woIds: string[]): Promise<number> {
  if (!woIds.length) return 0;
  const { wastePct } = await reqSettings(sql, plantId);
  const rows = await sql.query<JobRow & { id: string }>(
    `select w.id, w.wo_no, w.qty, w.sheet_ups, w.qty_in_sheets, w.sheet_cut, w.cut_step_id, o.per_sheet,
       coalesce(w.due_date, o.due_date)::text as due, o.spec, o.center_traits
     from work_orders w join orders o on o.id = w.order_id
     where w.plant_id = $1 and w.id = any($2::text[]) and w.status <> 'cancelled' and ${NOT_PART}
       and exists (select 1 from route_steps s where s.work_order_id = w.id and s.center_id = 'mount' and s.status = 'done')
       and not exists (select 1 from route_steps s where s.work_order_id = w.id and s.center_id = 'mount' and s.status in ('pending', 'active'))
       and not exists (select 1 from board_moves m where m.plant_id = w.plant_id and m.wo_id = w.id and m.kind = 'issue')`,
    [plantId, woIds],
  );
  let out = 0;
  for (const r of rows) {
    const read = boardOfJob(r.spec, r.center_traits);
    if (!read.spec) continue;
    const key = boardKey(read.spec);
    const sheets = boardSheets(printedNet(r), wastePct);
    const have = (await boardStock(sql, plantId)).get(key);
    if (have !== undefined && have > 0 && sheets > 0) {
      await sql`
        insert into board_moves (id, plant_id, kind, board_key, name, sheets, wo_id, note, by_name)
        values (${crypto.randomUUID()}, ${plantId}, 'issue', ${key}, ${boardName(read.spec)}, ${-Math.min(have, sheets)}, ${r.id}, ${`פקע ${r.wo_no}`}, ${SYSTEM.name})
        on conflict do nothing
      `;
      out++;
    }
    // ההצמדה הסתיימה: מה שהוזמן לפקע הגיע (או שהעבודה נעשתה בלעדיו); דרישה שעוד לא הוזמנה — כבר לא צריך
    const reqs = await sql<{ id: string; state: string; line_id: string | null }>`
      select id, state, line_id from purchase_requisitions where plant_id = ${plantId} and wo_id = ${r.id} and material_key = ${key} and state in ('proposed', 'confirmed', 'drafted', 'ordered')
    `;
    for (const q of reqs) {
      if (q.state === "ordered") {
        await setState(sql, plantId, q.id, "arrived", { reason: "ההצמדה הסתיימה" });
        await closeReqTasks(sql, plantId, q.id);
      } else await dropReq(sql, plantId, await loadReq(sql, plantId, q.id), "not_needed", "ההצמדה הסתיימה");
    }
  }
  return out;
}

/** קליטת ח״צ / ספירה (המסך בקבלה בסריקה, PR נפרד). count = ההפרש מהמלאי שבמערכת */
export async function boardMove(sql: Sql, plantId: string, m: { kind: "receipt" | "count"; key: string; sheets: number; receiptId?: string; note?: string; by: Who }): Promise<void> {
  const spec = boardFromKey(m.key);
  if (!spec) throw new MesError("ח״צ לא מוכר");
  if (!(m.sheets >= 0 && m.sheets <= 9_999_999)) throw new MesError("כמות לא תקינה");
  const have = (await boardStock(sql, plantId)).get(m.key) ?? 0;
  const delta = m.kind === "count" ? m.sheets - have : m.sheets;
  if (m.kind === "receipt" && !(delta > 0)) throw new MesError("כמות לא תקינה");
  if (delta === 0) return;
  await sql`
    insert into board_moves (id, plant_id, kind, board_key, name, sheets, receipt_id, note, by_id, by_name)
    values (${crypto.randomUUID()}, ${plantId}, ${m.kind}, ${m.key}, ${boardName(spec)}, ${delta}, ${m.receiptId ?? null}, ${m.note ?? ""}, ${m.by.id}, ${m.by.name})
  `;
}

/** כל המפעלים שהמודול דולק בהם: המעבר למשרד (כל טיק), והחישוב המלא של החוסרים (בלילה) */
export async function reqTickPlant(sql: Sql, plantId: string, full: boolean, now = new Date()): Promise<{ escalated: number; raise?: RaiseResult }> {
  const escalated = await escalateDue(sql, plantId, now);
  if (!full) return { escalated };
  return { escalated, raise: await raiseRequisitions(sql, plantId, undefined, now) };
}

// ───────────── "טיוטות לאישור" ─────────────

export type ReqDraft = {
  orderId: string;
  supplierKey: string;
  supplierName: string;
  createdAt: string;
  lines: { lineId: string; itemKey: string; itemName: string; qty: number; unit: string; price: number | null; due: string | null; jobs: string[]; temp: boolean }[];
  total: number | null;
  stop: string[];
  warn: string[];
};

/** הטיוטות שנפתחו מדרישות (auto = 'req'), עם הפקעות של כל שורה והבדיקות של מסך ההזמנה. מחיר — רק למי שרואה מחירים */
export async function reqDrafts(sql: Sql, plantId: string, prices: boolean): Promise<ReqDraft[]> {
  const { loadOrder, checkFor } = await import("@/modules/purchasing/server/orders.server");
  const ids = await sql<{ id: string; created_at: string }>`
    select id, created_at::text as created_at from purchase_orders where plant_id = ${plantId} and status = 'draft' and auto = 'req' order by created_at limit 60
  `;
  const links = await sql<{ line_id: string; wo_no: string }>`
    select k.line_id, q.wo_no from purchase_requisition_links k join purchase_requisitions q on q.id = k.requisition_id where k.plant_id = ${plantId} order by q.need_by nulls last
  `;
  const out: ReqDraft[] = [];
  for (const r of ids) {
    const o = await loadOrder(sql, plantId, r.id);
    const check = await checkFor(sql, plantId, o);
    out.push({
      orderId: r.id,
      supplierKey: o.head.supplierKey,
      supplierName: o.head.supplierName,
      createdAt: r.created_at,
      lines: o.lines.map((l) => ({
        lineId: l.id,
        itemKey: l.itemKey,
        itemName: l.itemName,
        qty: l.qty,
        unit: l.unit,
        price: prices ? l.price : null,
        due: l.due,
        jobs: [...new Set(links.filter((k) => k.line_id === l.id).map((k) => k.wo_no))],
        temp: isTempKey(l.itemKey),
      })),
      total: prices ? Math.round(o.lines.reduce((s, l) => s + l.qty * l.price, 0) * 100) / 100 : null,
      stop: check.stop,
      warn: check.warn,
    });
  }
  return out;
}
