/**
 * מסך השאילתא: חיפוש מצטמצם וכרטיס פקע.
 *
 * • searchJobs: חיפוש חופשי + מסננים שנערמים (פקע, סוג קשר, לקוח, הזמנה, מק״ט, תיאור, סטטוס, תחנה, קוד מיכל/משטח, תאריכים, משתמש).
 * • getJobCard: הכל על פקע אחת — זהות וכמויות, "איפה זה עכשיו", קשרים (אב, בנים, אחים), כמות לאורך התחנות,
 *   מאפיינים, שילוט ומדבקות שהודפסו, תעודות משלוח, ותנועות עם תחנה קודמת/נוכחית ושינוי כמות.
 * • setCustomerOrderNo: עדכון מספר הזמנת לקוח, עם תיעוד (ישן → חדש, מי, מתי). ההזמנה משותפת רק לפקעות של אותה הזמנה.
 * • addTraitLater: הוספת מאפיין רטרואקטיבית (מנהל), רק לשדה ריק, ונרשמת כתוספת — לא כאילו הוזן בייצור.
 *
 * לא עושה: לא מבטל תנועות (inquiry.ts) ולא משנה תאריך אספקה (due-date-api.ts).
 */
import { DAY_TO_DAY_SQL } from "@/lib/mes/rules/supply-mode";
import { jobBase } from "@/lib/mes/rules/job-card";
import { legacyDisconnected, legacyTransfer, movedByStation } from "@/lib/mes/rules/legacy-moves";
import { createServerFn } from "@tanstack/react-start";
import { stockByOrder } from "@/lib/mes/api/stock";
import { canApproveOver, canPrintFromQuery } from "@/lib/mes/rules/roles";
import { addTarget } from "./station-add";
import { canonicalJobCode } from "./combo-code";
import { combIdOf, comboMembers } from "@/lib/mes/rules/scan-code";
import { traitsWithParent } from "./inherit-traits";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction, type Sql } from "@/lib/db";
import { CENTERS, centerName, parseSpec } from "@/lib/mes/catalog";
import { docLabel } from "@/lib/mes/rules/delivery-status";
import { applyTraits, seedTraits, type TraitField } from "@/lib/mes/traits";
import { jobPackHost } from "./pack-host";
import { plantTraitFields } from "./trait-fields";
import { bareDot, dotKey } from "@/lib/mes/rules/dies";
import { dieSearchKeys } from "@/lib/mes/rules/die-search";
import { jobDot } from "./dies";
import { MesError, num, obj, requireManager, requireMember, settle, str } from "./core";
import type { Result } from "./core";
import { MOVE_LABEL, undoStuck } from "./inquiry";
import { blocksUndo, chainEnd } from "@/lib/mes/rules/undo";
import { agentScope, assertCustomerInScope } from "./scope";
import { captureSnap, type WoSnap } from "./movements";
import { readWo } from "./workorder";
import { dieReports } from "./qty-now";
import { jobQtyUnit } from "@/lib/mes/rules/job-card";
import type { WoDetail } from "@/lib/mes/catalog";
import { likePattern } from "@/lib/mes/rules/text";
import { dieOutInSheets, legacyRow, moveDetail, qtyUnitAt, summaryUnit, transferUnit, type QtyUnit } from "@/lib/mes/rules/move-row";
import { convertsToUnits, splitStepOf } from "@/lib/mes/rules/rework";
import { stepUnit, unitJobOf, upsOf } from "@/lib/mes/rules/qty-unit";

import { cancelLogOf, type CancelEvent } from "./order-cancel-log";

/* ───────────── חיפוש ───────────── */

export type JobFilters = {
  q: string;
  woNo: string;
  relation: "" | "combo" | "child" | "parent" | "plain";
  customer: string;
  orderNo: string;
  item: string;
  description: string;
  status: string[];
  station: string;
  code: string;
  from: string;
  to: string;
  user: string;
  page: number;
  /** מנהל מכירות בלבד: רק לקוחות שהוא הסוכן שלהם (נקבע בשרת, לא מהמסך) */
  agent?: string;
};

/** פקע או שורה שבוטלו: מי, מתי ולמה (בעלים 8.11, 192289). ריק = לא נרשם; legacy = בוטלה במערכת הישנה, ושם לא נרשם מי ולמה */
export type CancelInfo = { by: string; at: string; reason: string; legacy: boolean };

/** מזהים של פקעות או של שורות הזמנה בלי פקע. הסיבה והזמן על השורה (orders), ומי ביטל ביומן השינויים של ההזמנה (order_changes) */
async function cancelInfoOf(sql: Sql, plantId: string, ids: string[]): Promise<Map<string, CancelInfo>> {
  if (!ids.length) return new Map();
  const rows = await sql<{ id: string; at: string | null; reason: string; by: string | null; legacy_no: string | null }>`
    select x.id, o.cancelled_at::text as at, o.cancel_reason as reason, w.legacy_no,
           coalesce(nullif(o.cancelled_by_name, ''), (select c.changed_by_name from order_changes c
            where c.plant_id = o.plant_id and c.order_code = o.order_code and c.changes like '%בוטלה שורה ' || o.job_no || ' %'
            order by c.revision desc limit 1)) as by
    from jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb) as x(id)
    left join work_orders w on w.id = x.id and w.plant_id = ${plantId}
    join orders o on o.id = coalesce(w.order_id, x.id) and o.plant_id = ${plantId}
  `;
  return new Map(rows.map((r) => [r.id, { by: r.by ?? "", at: r.at ?? "", reason: r.reason ?? "", legacy: !r.at && Boolean(r.legacy_no?.trim()) }]));
}

export type JobRow = {
  /** באיזו יחידה `qty`: כמו בכרטיס הפקע (jobQtyUnit). בשורת הזמנה בלי פקע, ובפקע שלא בגיליונות: יחידות */
  unit?: QtyUnit;
  /** יחידות בגיליון (orders.per_sheet), לשורת "≈ N יח׳" כשהכמות בגיליונות */
  perSheet?: number;
  /** שורת הזמנה בלי פקע: אין לה כרטיס פקע */
  orderOnly?: boolean;
  /** בוטלה: מי ולמה. רק בשורה שבוטלה */
  cancel?: CancelInfo | null;
  id: string;
  woNo: string;
  kind: JobKind;
  status: string;
  /** חלק של איחוד שעוד לא שוחרר: האיחוד, שיושב במסך השחרור. ריק בכל מקרה אחר, וגם בייצוא */
  draftCombo?: string;
  station: string;
  customer: string;
  orderNo: string;
  orderCode: string;
  itemCode: string;
  description: string;
  qty: number;
  dueDate: string;
  /** "ממתין ללא תאריך" (orders.due_waiting): מוצג במקום dueDate */
  dueWaiting: boolean;
  /** תאריך האספקה שנקבע בפתיחה (ננעל). מוצג ליד dueDate כשהתאריך שונה */
  originalDueDate: string;
  createdAt: string;
  createdBy: string;
  linked: string;
  /** פקע ישנה: מספר הפקע במערכת הישנה (ריק בפקע חדשה) */
  legacyNo: string;
  /** "פרטים" של ההזמנה (Black Box, צבע, גרסה) — כמו בכרטיס הפקע; בעלים 25.10: "זה מאוד חשוב" — גם בכרטיס ברשימה */
  lot: string;
  /** המבלט של הפקע (מאפיין השטאנץ / כלי המפרט), כמו שנרשם; ריק כשאין */
  dot?: string;
  /** רשומת המבלט במחסן, כשיש: לקישור לכרטיס (רק למי שמורשה לראות את המחסן) */
  dieId?: string;
};

export type JobKind = "combo" | "combo-child" | "pallet" | "side-b" | "child" | "parent" | "regular";

export const JOB_KIND_LABEL: Record<JobKind, string> = {
  combo: "קומבינציה",
  "combo-child": "בן של קומבינציה",
  pallet: "פקע משטח",
  "side-b": "צד ב",
  child: "פקע בן",
  parent: "פקע אב",
  regular: "רגילה",
};

/** open = הזמנה שממתינה לפתיחה (במסך הפתיחה, עוד אין לה פקע) */
const STATUSES = ["open", "draft", "released", "held", "done", "cancelled"];
const isDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v);

export function parseJobFilters(input: unknown): JobFilters {
  const o = obj(input);
  const relation = str(o.relation, 10);
  const status = (Array.isArray(o.status) ? o.status.map(String) : str(o.status, 60).split(",")).filter((s) => STATUSES.includes(s));
  return {
    q: str(o.q, 80),
    woNo: str(o.woNo, 60),
    relation: relation === "combo" || relation === "child" || relation === "parent" || relation === "plain" ? relation : "",
    customer: str(o.customer, 120),
    orderNo: str(o.orderNo, 80),
    item: str(o.item, 80),
    description: str(o.description, 120),
    status: [...new Set(status)],
    station: str(o.station, 40),
    code: str(o.code, 60),
    from: isDate(str(o.from, 10)) ? str(o.from, 10) : "",
    to: isDate(str(o.to, 10)) ? str(o.to, 10) : "",
    user: str(o.user, 120),
    page: Math.max(1, Math.floor(num(o.page, 1))),
  };
}

const like = likePattern;

/** סוג הפקע, ב־SQL (לחיפוש ולכרטיס) */
export const KIND_SQL = `
  case
    when w.sheet_ups > 0 then 'combo'
    when exists (select 1 from wo_parts p where p.child_wo_id = w.id) then 'combo-child'
    when exists (select 1 from pallets pl where pl.dest_wo_id = w.id) then 'pallet'
    when w.linked <> '' and w.wo_no like '%D' then 'side-b'
    when w.linked <> '' then 'child'
    when exists (select 1 from work_orders c where c.plant_id = w.plant_id and c.linked = w.wo_no and c.id <> w.id) then 'parent'
    else 'regular'
  end`;

export const JOB_PAGE = 40;

/** התנאי של זרוע המבלט על ההזמנה "o": המפתחות של ההזמנה חותכים את מה שהוקלד (n = פרמטר JSON של המפתחות) */
const dieHit = (n: string) => `o.plant_id = $1 and mes_job_search_keys(o.center_traits, o.spec, o.description, o.details, o.item_code) && array(select jsonb_array_elements_text(${n}::jsonb))`;

export function jobWhere(plantId: string, f: JobFilters): { clause: string; params: unknown[]; dieKeys: string[]; dieClause: (n: string) => string } {
  const params: unknown[] = [plantId];
  const parts = ["w.plant_id = $1"];
  const add = (fn: (n: string) => string, value: unknown) => {
    params.push(value);
    parts.push(fn(`$${params.length}`));
  };
  // מספר מבלט (Dies PR A3): עבודה / הזמנה שאחד ממפתחות המבלט שלה הוא מה שהוקלד (mes_job_search_keys, מיגרציה 0307, עם אינדקס GIN).
  // זרוע נפרדת, לא OR בתוך תנאי הטקסט: OR עם תשעה ilike של "%…%" כופה סריקה מלאה ואינדקס GIN לא היה בשימוש. queryJobs מאחד את הזרועות (UNION)
  const dieKeys = f.q ? dieSearchKeys(f.q) : [];
  const qAt = parts.length;
  if (f.q) {
    params.push(like(f.q));
    const n = `$${params.length}`;
    parts.push(`(w.wo_no ilike ${n} or w.legacy_no ilike ${n} or o.customer ilike ${n} or o.item_code ilike ${n} or w.comb_code ilike ${n}
              or o.order_no ilike ${n} or coalesce(o.order_code, '') ilike ${n} or o.description ilike ${n} or w.linked ilike ${n})`);
  }
  if (f.woNo) add((n) => `(w.wo_no ilike ${n} or w.legacy_no ilike ${n})`, like(f.woNo));
  if (f.relation === "combo") parts.push("w.sheet_ups > 0");
  if (f.relation === "child") parts.push("(w.linked <> '' or exists (select 1 from wo_parts p where p.child_wo_id = w.id))");
  if (f.relation === "parent") parts.push("(w.sheet_ups > 0 or exists (select 1 from work_orders c where c.plant_id = w.plant_id and c.linked = w.wo_no and c.id <> w.id))");
  if (f.relation === "plain") {
    parts.push(`(w.sheet_ups = 0 and w.linked = '' and not exists (select 1 from wo_parts p where p.child_wo_id = w.id)
                 and not exists (select 1 from work_orders c where c.plant_id = w.plant_id and c.linked = w.wo_no and c.id <> w.id))`);
  }
  if (f.customer) add((n) => `o.customer ilike ${n}`, like(f.customer));
  if (f.orderNo) add((n) => `(o.order_no ilike ${n} or coalesce(o.order_code, '') ilike ${n})`, like(f.orderNo));
  if (f.item) add((n) => `(o.item_code ilike ${n} or w.comb_code ilike ${n})`, like(f.item));
  if (f.description) add((n) => `o.description ilike ${n}`, like(f.description));
  if (f.status.length) add((n) => `w.status in (select jsonb_array_elements_text(${n}::jsonb))`, JSON.stringify(f.status));
  if (f.station) add((n) => `exists (select 1 from route_steps s where s.work_order_id = w.id and s.status = 'active' and s.center_id = ${n})`, f.station);
  // מחסן סופרמרקט: "ממתינות למשלוח" (קישור התרשים) לא מציג משטח של הזמנת stock שלא נמשך; אותו תנאי כמו המונה
  if (f.station === "ship") parts.push(DAY_TO_DAY_SQL);
  if (f.code) {
    add(
      (n) => `(exists (select 1 from box_labels b where b.work_order_id = w.id and b.code ilike ${n})
               or exists (select 1 from pallets pl where (pl.source_wo_id = w.id or pl.dest_wo_id = w.id) and pl.pallet_no ilike ${n}))`,
      like(f.code),
    );
  }
  if (f.from) add((n) => `(w.created_at at time zone 'Asia/Jerusalem')::date >= ${n}::date`, f.from);
  if (f.to) add((n) => `(w.created_at at time zone 'Asia/Jerusalem')::date <= ${n}::date`, f.to);
  if (f.user) add((n) => `exists (select 1 from people_names m where m.user_id = w.created_by and m.plant_id = w.plant_id and m.display_name ilike ${n})`, like(f.user));
  if (f.agent) add((n) => `exists (select 1 from customers c where c.plant_id = o.plant_id and c.name = o.customer and c.agent_user_id = ${n})`, f.agent);
  // זרוע המבלט: אותם מסננים בדיוק, והחיפוש החופשי מוחלף במבלט בלבד. n = מספר הפרמטר של מפתחות המבלט (queryJobs מוסיף אותו אחרון, כך שהפרמטרים של clause לא משתנים)
  const dieClause = (n: string) => parts.map((part, i) => (f.q && i === qAt ? `(${dieHit(n)})` : part)).join(" and ");
  return { clause: parts.join(" and "), params, dieKeys, dieClause };
}

type RawJob = {
  is_job?: boolean;
  id: string;
  wo_no: string;
  legacy_no?: string | null;
  kind: string;
  status: string;
  station: string | null;
  customer: string;
  order_no: string;
  order_code: string | null;
  item_code: string;
  description: string;
  qty: number;
  due_date: string;
  due_waiting: boolean;
  original_due_date: string | null;
  created_at: string;
  created_by: string | null;
  linked: string;
  lot: string | null;
  total: number;
};

export async function queryJobs(plantId: string, f: JobFilters, limit: number, offset: number): Promise<RawJob[]> {
  const sql = await getSql();
  const where = jobWhere(plantId, f);
  const { clause } = where;
  const withDie = where.dieKeys.length > 0;
  const params = withDie ? [...where.params, JSON.stringify(where.dieKeys)] : where.params;
  const dieN = `$${params.length}`;
  const dieClause = withDie ? where.dieClause(dieN) : null;
  const hit = withDie ? dieHit(dieN) : "false";
  // חיפוש מספר מבלט: עבודה סגורה / מבוטלת שנמצאה בגלל המבלט יורדת אחרי הפתוחות (היסטוריה אחרי פתוחות); כל השאר — הסדר הרגיל, בלי שינוי.
  // בחיפוש שלא נמצא בו מבלט (או חיפוש אחר) הביטוי הוא false בכל שורה, והסדר זהה לקודם
  const lead = dieClause ? "j.sink asc, " : "";
  // שתי קבוצות באותם מסננים: פקעות, והזמנות שממתינות לפתיחה (אין להן פקע — ברגע שנפתחת טיוטה, רק שורת הפקע).
  // בהזמנה "w" הוא שורה מדומה מההזמנה: מספר הפקע = job_no, סטטוס open, בלי שלבים / משטחים / מדבקות
  // קודם בוחרים את הדף (סינון, ספירה, מיון, limit), ורק לשורות שלו מחשבים סוג, תחנה ומי פתח: בלי סינון אלה רצו לכל הפקעות של המפעל בכל פתיחה של המסך
  const jobsSel = (where: string) => `
        select w.id, w.plant_id, w.wo_no, w.sheet_ups, w.status, w.created_by,
               o.customer, o.order_no, o.order_code, coalesce(nullif(w.comb_code, ''), o.item_code) as item_code, o.description,
               (w.qty + w.boxed_here) as qty, coalesce(w.due_date, o.due_date)::text as due_date, (w.due_date is null and o.due_waiting) as due_waiting, o.original_due_date::text as original_due_date, w.created_at::text as created_at, w.created_at as created_ts,
               w.linked, w.legacy_no, o.lot, true as is_job, o.center_traits, o.spec, ((w.status in ('done', 'cancelled')) and ${hit}) as sink
        from work_orders w
        join orders o on o.id = w.order_id
        where ${where}
  `;
  const orderSel = (where: string) => `
        select w.id, w.plant_id, w.wo_no, 0 as sheet_ups, w.status, w.created_by,
               o.customer, o.order_no, o.order_code, o.item_code, o.description,
               w.qty, o.due_date::text as due_date, o.due_waiting, o.original_due_date::text as original_due_date, w.created_at::text as created_at, w.created_at as created_ts,
               w.linked, w.legacy_no, o.lot, false as is_job, o.center_traits, o.spec, ((o.cancelled_at is not null) and ${hit}) as sink
        from orders o
        cross join lateral (
          select o.id, o.plant_id, o.job_no as wo_no, ''::text as legacy_no, ''::text as comb_code, ''::text as linked, 0 as sheet_ups,
                 (case when o.cancelled_at is not null then 'cancelled' else 'open' end)::text as status, o.qty_ordered as qty, o.created_at, o.created_by
        ) w
        where ${where}
          -- איחוד שפורק נשאר בוטל על השורה הראשונה שלו, והשורה חוזרת להמתין. בלי זה היא נעלמת מהרשימה
          and not exists (select 1 from work_orders x where x.order_id = o.id and not (x.status = 'cancelled' and x.sheet_ups > 0 and coalesce(x.legacy_no, '') = ''))
          and not exists (select 1 from wo_parts p join work_orders pw on pw.id = p.parent_wo_id where p.order_id = o.id and pw.status = 'draft')
          and not o.aux
  `;
  // בלי מבלט: כמו תמיד (שתי הקבוצות, union all). עם מבלט: גם זרוע המבלט לכל קבוצה, ו־union (לא all) מסיר שורה שנמצאה בשתי הזרועות
  const arms = dieClause
    ? [jobsSel(clause), orderSel(clause), jobsSel(dieClause), orderSel(dieClause)].join("\n        union\n")
    : [jobsSel(clause), orderSel(clause)].join("\n        union all\n");
  return sql.query<RawJob>(
    `
    with page as (
      select j.*, count(*) over () as total from (
        ${arms}
      ) j
      order by ${lead}j.created_ts desc, j.wo_no desc
      limit ${Math.floor(limit)} offset ${Math.floor(offset)}
    )
    select w.id, w.wo_no, case when w.is_job then ${KIND_SQL} else 'regular' end as kind, w.status,
           case when w.is_job then (select s.center_id from route_steps s where s.work_order_id = w.id and s.status = 'active' limit 1) end as station,
           w.customer, w.order_no, w.order_code, w.item_code, w.description, w.qty, w.due_date, w.due_waiting, w.original_due_date, w.created_at, w.created_ts,
           (select m.display_name from people_names m where m.user_id = w.created_by and m.plant_id = w.plant_id) as created_by,
           w.linked, w.legacy_no, w.lot, w.total, w.is_job
    from page w
    order by ${lead.replace("j.", "w.")}w.created_ts desc, w.wo_no desc
    `,
    params,
  );
}

function toJobRow(r: RawJob): JobRow {
  return {
    id: r.id,
    woNo: r.wo_no,
    kind: (r.kind as JobKind) ?? "regular",
    status: r.status,
    station: r.station ?? "",
    customer: r.customer,
    orderNo: r.order_no,
    orderCode: r.order_code ?? "",
    itemCode: r.item_code,
    description: r.description,
    qty: Number(r.qty),
    dueDate: String(r.due_date ?? "").slice(0, 10),
    dueWaiting: Boolean(r.due_waiting),
    originalDueDate: String(r.original_due_date ?? r.due_date ?? "").slice(0, 10),
    createdAt: r.created_at,
    createdBy: r.created_by ?? "",
    linked: r.linked ?? "",
    legacyNo: r.legacy_no ?? "",
    lot: r.lot ?? "",
    orderOnly: r.is_job === false,
  };
}

export const searchJobs = createServerFn({ method: "GET" })
  .validator(parseJobFilters)
  .middleware([authMiddleware])
  .handler(async ({ data: f, context }): Promise<Result<{ rows: JobRow[]; total: number; page: number; pageSize: number }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      // מספר של פקע מאוחדת בכל סדר ("A+B+C+D" מהשלט, גם עם רווחים מקישור) → האיחוד עצמו
      if (comboMembers(f.q).length || combIdOf(f.q)) f = { ...f, q: await canonicalJobCode(await getSql(), member.plantId, f.q) };
      const rows = await queryJobs(member.plantId, { ...f, agent: agentScope(member) }, JOB_PAGE, (f.page - 1) * JOB_PAGE);
      // רק על מה שבעמוד, ורק כשיש חלק שממתין לפיצול
      const held = rows.filter((r) => r.status === "held").map((r) => r.id);
      const combos = held.length
        ? await (await getSql())<{ child_wo_id: string; parent_wo_id: string }>`
            select p.child_wo_id, p.parent_wo_id from wo_parts p join work_orders pw on pw.id = p.parent_wo_id
            where pw.plant_id = ${member.plantId} and p.plant_id = ${member.plantId} and pw.status = 'draft' and p.child_wo_id in (select jsonb_array_elements_text(${JSON.stringify(held)}::jsonb))
          `
        : [];
      const comboOf = new Map(combos.map((c) => [c.child_wo_id, c.parent_wo_id]));
      const cancels = await cancelInfoOf(await getSql(), member.plantId, rows.filter((r) => r.status === "cancelled").map((r) => r.id));
      // המבלט של כל שורה, וקישור לכרטיס במחסן כשיש רשומה (רק על מה שבעמוד)
      const ids = rows.map((r) => r.id);
      const traitRows = ids.length
        ? await (await getSql())<{ id: string; center_traits: string | null; spec: string | null; in_sheets: boolean }>`
            select w.id, o.center_traits, o.spec, (w.qty_in_sheets or w.sheet_ups > 0) as in_sheets from work_orders w join orders o on o.id = w.order_id where w.plant_id = ${member.plantId} and w.id in (select jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb))
            union all
            select o.id, o.center_traits, o.spec, false as in_sheets from orders o where o.plant_id = ${member.plantId} and o.id in (select jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb))
          `
        : [];
      // היחידה של "עכשיו ב…": אותו כלל של כרטיס הפקע. רק לפקעות שהכמות שלהן שמורה בגיליונות (qty_in_sheets / sheet_ups), כל השאר יחידות
      const unitOf = new Map<string, { unit: QtyUnit; perSheet: number }>();
      await Promise.all(
        traitRows
          .filter((t) => t.in_sheets)
          .map(async (t) => {
            try {
              const wo = await readWo(member.plantId, t.id);
              unitOf.set(t.id, { unit: jobQtyUnit(wo, await dieReports(await getSql(), member.plantId, wo)), perSheet: upsOf(unitJobOf(wo)) });
            } catch {
              // פקע שלא נקראת: נשארת ביחידות, כמו לפני
            }
          }),
      );
      const traitsOf = new Map(traitRows.map((t) => [t.id, t]));
      const dots = rows.map((r) => jobDot(traitsOf.get(r.id)?.center_traits ?? null, traitsOf.get(r.id)?.spec ?? null));
      const keys = [...new Set(dots.map((d) => dotKey(d)).filter(Boolean))];
      const dies = keys.length
        ? await (await getSql())<{ id: string; dot_key: string }>`select id, dot_key from dies where plant_id = ${member.plantId} and dot_key in (select jsonb_array_elements_text(${JSON.stringify(keys)}::jsonb))`
        : [];
      const dieOf = new Map(dies.map((d) => [d.dot_key, d.id]));
      return { rows: rows.map((r, i) => ({ ...toJobRow(r), ...(unitOf.get(r.id) ?? {}), draftCombo: comboOf.get(r.id) ?? "", cancel: cancels.get(r.id) ?? null, dot: dots[i] ?? "", dieId: dieOf.get(dotKey(dots[i] ?? "")) ?? "" })), total: Number(rows[0]?.total ?? 0), page: f.page, pageSize: JOB_PAGE };
    });
  });

/** ייצוא תוצאות החיפוש (עד 5,000) */
export const exportJobs = createServerFn({ method: "GET" })
  .validator(parseJobFilters)
  .middleware([authMiddleware])
  .handler(async ({ data: f, context }): Promise<Result<JobRow[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      return (await queryJobs(member.plantId, { ...f, agent: agentScope(member) }, 5000, 0)).map(toJobRow);
    });
  });

/** משתמשים שפתחו פקעות, לרשימת המסנן */
export const jobFacets = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<{ users: string[]; customers: string[] }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      const sql = await getSql();
      const users = await sql<{ v: string }>`
        select distinct m.display_name as v from work_orders w join people_names m on m.user_id = w.created_by and m.plant_id = w.plant_id
        where w.plant_id = ${member.plantId} order by 1
      `;
      const agent = agentScope(member);
      const customers = await sql<{ v: string }>`
        select distinct o.customer as v from work_orders w join orders o on o.id = w.order_id where w.plant_id = ${member.plantId}
          and (${agent} = '' or exists (select 1 from customers c where c.plant_id = o.plant_id and c.name = o.customer and c.agent_user_id = ${agent}))
        order by 1
      `;
      return { users: users.map((r) => r.v), customers: customers.map((r) => r.v) };
    });
  });

/* ───────────── כרטיס פקע ───────────── */

export type SheetLayout = {
  comboWoNo: string;
  slots: number;
  sheets: number;
  empty: number;
  layout: { slot: number; typeId: string; label: string; qty: number }[];
  leftovers: { woNo: string; qty: number }[];
  excess: { woNo: string; qty: number }[];
};

/** itemCode — המק״ט (משתמש, 18.10.2026: "בשאילתא לא מוצגים המק״טים של הבנים") */
export type JobRel = { id: string; woNo: string; status: string; qty: number; station: string; kind: JobKind; description: string; itemCode: string; lot: string };

export type CardMove = {
  id: string;
  kind: string;
  label: string;
  summary: string;
  actor: string;
  at: string;
  undone: boolean;
  undoneBy: string;
  undoneAt: string;
  /** תחנה לפני התנועה ואחריה */
  stationFrom: string;
  stationTo: string;
  /** שינוי בכמות הטובה שדווחה (אחרי פחות לפני). null = לא ידוע */
  qtyDelta: number | null;
  /** תנועה מהישנה: הפעולה ("העברה"). תנועה של המערכת: מה שנוסף לשם הסוג ("3" במשטח 3) */
  what: string;
  /** מה שהטקסט מוסיף על הפעולה, בלי לחזור עליה */
  detail: string;
  /** כמות שעברה בין תחנות (תנועה מהישנה) */
  qty: number | null;
  /** מה נספר בכמות: גיליונות עד השטאנץ, יחידות אחריו */
  unit: QtyUnit;
  canUndo: boolean;
  /** למה אי אפשר לבטל (ריק כשאפשר, או כשבוטלה) */
  blocked: string;
  fromParent: string;
  /** "הדפס שוב": מנת תוויות או משטח שאפשר להדפיס מהם עותק */
  reprint: { batchId?: string; palletId?: string } | null;
};

/** קידומת למאפיין שיובא מהמערכת הישנה ואין לו שדה בהגדרות התחנה. אחריה — התווית הישנה */
export const LEGACY_TRAIT = "legacy:";

export type JobCard = {
  wo: WoDetail;
  kind: JobKind;
  kindLabel: string;
  createdAt: string;
  createdBy: string;
  /** פקע ישנה: מספר הפקע במערכת הישנה (ריק בפקע חדשה) */
  legacyNo: string;
  releasedAt: string;
  dueDate: string;
  /** "ממתין ללא תאריך" (orders.due_waiting): מוצג במקום dueDate */
  dueWaiting: boolean;
  /** תאריך האספקה שנקבע בפתיחה (ננעל). מוצג ליד dueDate כשהתאריך שונה */
  originalDueDate: string;
  orderCode: string;
  qty: { ordered: number; produced: number; scrap: number; shipped: number; current: number };
  now: { station: string; since: string; operator: string; machine: string; phase: string };
  parent: JobRel | null;
  /** הפקע שממנה הועתקה (העתקה / קומבינציה מפקע קודמת) — לא אב: בלי אחים ובלי התנועות שלה */
  copiedFrom: JobRel | null;
  children: JobRel[];
  siblings: JobRel[];
  /** בן של גיליון שיצא במשטחים: כל החלקים שלו שיש בהם כמות. ריק כשיש רק חלק אחד */
  ownParts: JobRel[];
  /** המשטחים האחרים של הפקע המאוחדת שיש בהם כמות */
  parentPallets: JobRel[];
  stations: { seq: number; centerId: string; status: string; good: number; scrap: number; flag: "" | "short" | "over"; diff: number; pass: number; split: boolean; unit: "sheets" | "units"; fromOld?: boolean; stillSheets?: boolean }[];
  /** העברות שדווחו במערכת הישנה: בבלוק הכמויות, גם כשאין עליהן דיווח כמות בתחנה */
  oldMoves: { from: string; to: string; qty: number; at: string }[];
  pallets: { id: string; palletNo: string; shipNo?: string; qty: number; destWoNo: string; at: string; toCenter: string }[];
  boxBatches: { batchId: string; boxes: number; qty: number; center: string; at: string; extra: boolean }[];
  reprints: number;
  /** מנהל ייצור, אדמיניסטרציה ובעלים: שלט למשטח במחסן ומדבקות נוספות. הדפסה חוזרת פתוחה לכל מי שפותח את הכרטיס, כמו שהייתה */
  canPrint: boolean;
  /** פקע מהישנה בממתין למשלוח, למי שרשאי להדפיס: כמה רשום במחסן, ואפשר לרשום שלט למשטח שעומד שם. אחרת null */
  warehouse: number | null;
  /** מנהל: פקע שהמשטחים הורידו ל־0 ונסגרה בתחנה, ואפשר לפתוח בה עוד כמות (api/station-add). אחרת null */
  addQty: { centerId: string; max: number } | null;
  deliveries: { id: string; docNo: string; status: string; qty: number; docDate: string }[];
  /** פריסת הגיליון המאוחד (בקומבינציה, או של האב בתת־פקע) */
  sheet: SheetLayout | null;
  /** empty: השדה כמו שהוא מוגדר (סוג, רשימה, מחסן) — חלון ההוספה אחרי הייצור מציג אותו כמו ההזנה הרגילה (בעלים 13.12, 1003671D) */
  traits: { centerId: string; filled: { key: string; label: string; value: string }[]; empty: Pick<TraitField, "key" | "label" | "control" | "options" | "store">[] }[];
  movements: CardMove[];
  /** הפקע בוטלה, או שהשורה שלה בוטלה בהזמנה: מי ולמה */
  cancel: CancelInfo | null;
  /** יומן הביטולים של השורה: כל ביטול וכל החזרה, מהישן לחדש (בעלים 18.11, 192289). ריק: לא בוטלה אף פעם */
  cancelLog: CancelEvent[];
};

async function addQtyOf(sql: Sql, plantId: string, woId: string): Promise<JobCard["addQty"]> {
  const res = await addTarget(sql, plantId, woId);
  return res.ok ? { centerId: res.target.centerId, max: res.target.max } : null;
}

function activeOf(steps: { centerId: string; status: string }[]): string {
  return steps.find((s) => s.status === "active")?.centerId ?? "";
}
function goodOf(runs: { goodQty?: number }[]): number {
  return runs.reduce((sum, r) => sum + Number(r.goodQty ?? 0), 0);
}
function asSnap(raw: string): WoSnap | null {
  try {
    const s = JSON.parse(raw) as WoSnap;
    return s && Array.isArray(s.steps) && Array.isArray(s.runs) ? s : null;
  } catch {
    return null;
  }
}

/**
 * "linked" הוא אב ← בן רק בצד ב׳ (מספר + D) ובתת־פקע שהגיעה מהישנה (יש לה מספר מהישנה). פקע חדשה שנפתחה בהעתקה
 * (open.tsx כותב linked = מספר המקור) היא "הועתקה מ", לא בת: the owner 8.12.2026, 1003577 הוצגה כ"חלק בפקע המאוחדת" של
 * קומבינציה ישנה, עם כל חלקיה כאחים. משטחים וחלקי קומבינציה באים מ־pallets / wo_parts. w = הבן המועמד.
 */
const LINK_IS_PARENT = `(w.wo_no like '%D' or coalesce(w.legacy_no, '') <> '')`;

/** הבנים של פקע ($2 = מספרה, $3 = מזהה): חלקי קומבינציה, משטחים / תת־פקעות, ו־linked — חוץ מקומבינציה שהועתקה ממנה */
const KIDS = `(w.id in (select child_wo_id from wo_parts where parent_wo_id = $3) or w.id in (select dest_wo_id from pallets where source_wo_id = $3)
  or w.id in (select sub.child_wo_id from wo_parts mine join pallets pl on pl.source_wo_id = mine.parent_wo_id join wo_parts sub on sub.parent_wo_id = pl.dest_wo_id and sub.order_id = mine.order_id where mine.child_wo_id = $3)
  or ($2 <> '' and w.linked = $2 and w.id <> $3 and w.sheet_ups = 0 and ${LINK_IS_PARENT}))`;

async function relOf(plantId: string, where: string, params: unknown[]): Promise<JobRel[]> {
  const sql = await getSql();
  const rows = await sql.query<{ id: string; wo_no: string; status: string; qty: number; station: string | null; kind: string; description: string; item_code: string | null; lot: string | null }>(
    `select w.id, w.wo_no, w.status, (w.qty + w.boxed_here) as qty, o.description, o.item_code, o.lot, ${KIND_SQL} as kind,
            (select s.center_id from route_steps s where s.work_order_id = w.id and s.status = 'active' limit 1) as station
     from work_orders w join orders o on o.id = w.order_id
     where w.plant_id = $1 and ${where}
     order by w.wo_no`,
    [plantId, ...params],
  );
  return rows.map((r) => ({ id: r.id, woNo: r.wo_no, status: r.status, qty: Number(r.qty), station: r.station ?? "", kind: r.kind as JobKind, description: r.description, itemCode: r.item_code && r.item_code !== "—" ? r.item_code : "", lot: r.lot ?? "" }));
}

export const getJobCard = createServerFn({ method: "GET" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data: woId, context }): Promise<Result<JobCard>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      const sql = await getSql();
      const wo = await readWo(member.plantId, woId);
      await assertCustomerInScope(sql, member, wo.customer);
      const canPrint = canPrintFromQuery(member);
      const h = (
        await sql.query<{ kind: string; created_at: string; legacy_no: string | null; created_by: string | null; due_date: string; due_waiting: boolean; original_due_date: string | null; order_code: string | null; qty_ordered: number; center_traits: string | null; spec: string; cancelled: boolean }>(
          `select ${KIND_SQL} as kind, w.created_at::text as created_at, w.legacy_no,
                  (select m.display_name from people_names m where m.user_id = w.created_by and m.plant_id = w.plant_id) as created_by,
                  coalesce(w.due_date, o.due_date)::text as due_date, (w.due_date is null and o.due_waiting) as due_waiting, o.original_due_date::text as original_due_date, o.order_code, o.qty_ordered, o.center_traits, o.spec, o.cancelled_at is not null as cancelled
           from work_orders w join orders o on o.id = w.order_id where w.id = $1 and w.plant_id = $2`,
          [wo.id, member.plantId],
        )
      )[0];
      if (!h) throw new MesError("הפקע לא נמצאה");
      const kind = (h.kind as JobKind) ?? "regular";

      // ריצות: כמויות לפי שלב, מפעיל אחרון
      // משטחים שיצאו בריצה: דיווח הטוב של הריצה יורד בכל משטח, ומשטח שמרוקן את התחנה כותב רק את עצמו (193308/1: 11,500 + 10,800 נראו "10,800, חוסר 11,500").
      // pallet_closed: המשטח האחרון סגר את התחנה, והוא נרשם אחרי סגירת הריצה (בלי טרנזקציה, לכן חלון של שניות)
      const runs = await sql<{ step_id: string; good_qty: number; scrap_qty: number; phase: string; operator: string | null; machine: string | null; started_at: string | null; finished_at: string | null; pallets_out: number; pallet_closed: boolean | null }>`
        select r.step_id, r.good_qty, r.scrap_qty, r.phase, out.qty as pallets_out, out.closed as pallet_closed,
               (select m.display_name from people_names m where m.user_id = r.operator_id and m.plant_id = r.plant_id) as operator,
               (select mc.name from machines mc where mc.id = r.machine_id) as machine,
               r.started_at::text as started_at, r.finished_at::text as finished_at
        from runs r
        join route_steps st on st.id = r.step_id
        cross join lateral (
          select coalesce(sum(coalesce(p.own_qty, p.qty)), 0)::int as qty, bool_or(r.phase = 'done' and p.created_at >= r.finished_at) as closed
          from pallets p
          where p.source_wo_id = r.work_order_id and p.plant_id = r.plant_id and p.kind = 'split' and p.from_stock = 0 and p.from_center = st.center_id
            and p.created_at >= coalesce(r.started_at, '-infinity'::timestamptz)
            and (r.finished_at is null or p.created_at <= r.finished_at + (case when r.phase = 'done' then interval '30 seconds' else interval '0' end))
        ) out
        where r.work_order_id = ${wo.id} and r.plant_id = ${member.plantId}
        order by coalesce(r.finished_at, r.started_at) desc nulls last
      `;
      const steps = [...wo.steps].sort((a, b) => a.seq - b.seq);
      // מה שדווח בישנה כהעברה בין תחנות, בלי דיווח כמות בתחנה: זו הכמות שיצאה מהתחנה
      const oldRows = await sql<{ summary: string; created_at: string }>`
        select summary, created_at::text as created_at from movements
        where work_order_id = ${wo.id} and plant_id = ${member.plantId} and kind = 'legacy' and undone_at is null and summary like 'העברה:%'
        order by created_at
      `;
      const moved = movedByStation(oldRows.map((r) => r.summary));
      const oldMoves = oldRows.flatMap((r) => {
        const t = legacyTransfer(r.summary);
        return t ? [{ ...t, at: r.created_at }] : [];
      });
      const syncState = (await sql<{ mode: string | null; synced: boolean }>`
        select (select mode from legacy_sync where plant_id = ${member.plantId}) as mode, w.legacy_sync as synced from work_orders w where w.id = ${wo.id}
      `)[0];
      const disconnected = legacyDisconnected(syncState?.mode, Boolean(syncState?.synced));
      let prevGood: number | null = null;
      const passNo = new Map<string, number>();
      const splitId = splitStepOf(steps)?.id;
      // הגיליונות שיצאו מהשטאנץ: בישנה חיתוך שאחרי השטאנץ עדיין נספר בגיליונות (191744: 810 גיליונות × 65, והחיתוך "810 יח׳, חוסר 51,840")
      let sheetsOutOfDie: number | null = null;
      const stations = steps.map((s) => {
        const pass = (passNo.get(s.centerId) ?? 0) + 1;
        passNo.set(s.centerId, pass);
        const mine = runs.filter((r) => r.step_id === s.id);
        const stationOld = centerName(s.centerId);
        // תחנה שדווח בה רק פחת: מה שיצא ממנה הוא עדיין ההעברות (190814: פחת 8,770 בהדבקה, הטוב נשאר 0 והכרטיס אמר "יוצרה 0")
        const reportedGood = mine.reduce((n, r) => n + (r.pallet_closed ? 0 : Number(r.good_qty)) + Number(r.pallets_out), 0);
        const fromOld = reportedGood ? 0 : (moved.get(stationOld) ?? 0);
        if (fromOld) moved.delete(stationOld);
        const good = reportedGood + fromOld;
        const scrap = mine.reduce((n, r) => n + Number(r.scrap_qty), 0);
        const reported = (mine.length > 0 || fromOld > 0) && s.status !== "pending";
        const stillSheets = fromOld > 0 && sheetsOutOfDie !== null && good === sheetsOutOfDie;
        if (reported && s.id !== splitId) sheetsOutOfDie = null;
        const diff = reported && prevGood !== null && !stillSheets ? good + scrap - prevGood : 0;
        const flag: "" | "short" | "over" = !reported || prevGood === null || diff === 0 ? "" : diff < 0 ? "short" : "over";
        // אחרי שלב הפיצול הכמות ביחידות: הבסיס להשוואה הוא הגיליונות × יחידות במבלט
        if (reported && s.id === splitId && convertsToUnits(wo.perSheet, wo.parts.length, wo.qtyInSheets)) sheetsOutOfDie = good;
        if (reported && s.status === "done" && !stillSheets) prevGood = s.id === splitId && convertsToUnits(wo.perSheet, wo.parts.length, wo.qtyInSheets) ? good * wo.perSheet : good;
        // יציאה מהחיתוך: כל גיליון שדווח הוא sheet_cut גיליונות לתחנה הבאה
        if (reported && s.status === "done" && s.id === wo.cutStepId && prevGood != null && !stillSheets) prevGood *= wo.sheetCut;
        return { ...(fromOld ? { fromOld: true } : {}), ...(stillSheets ? { stillSheets: true } : {}), seq: s.seq, centerId: s.centerId, status: s.status, good, scrap, flag, diff, pass, split: s.id === splitId && steps.filter((x) => x.centerId === s.centerId).length > 1, unit: stepUnit(unitJobOf({ ...wo, steps }), s.seq) };
      });
      const doneSteps = stations.filter((s) => s.status === "done" && s.good > 0);
      const produced = doneSteps.length ? doneSteps[doneSteps.length - 1]!.good : 0;
      const scrapTotal = runs.reduce((n, r) => n + Number(r.scrap_qty), 0);

      const shipped = await sql<{ qty: number }>`
        select coalesce(sum(l.qty), 0)::int as qty from delivery_lines l join deliveries d on d.id = l.delivery_id
        where l.order_id = ${wo.orderId} and d.plant_id = ${member.plantId} and d.status = 'shipped'
      `;

      const moveRows = await sql<{ id: string; kind: string; summary: string; created_at: string; undone_at: string | null; snapshot: string; actor: string | null; undone_by: string | null }>`
        select m.id, m.kind, m.summary, m.created_at::text as created_at, m.undone_at::text as undone_at, m.snapshot,
               (select x.display_name from people_names x where x.user_id = m.actor_id and x.plant_id = m.plant_id) as actor,
               (select x.display_name from people_names x where x.user_id = m.undone_by and x.plant_id = m.plant_id) as undone_by
        from movements m where m.work_order_id = ${wo.id} and m.plant_id = ${member.plantId}
        order by m.created_at asc
      `;
      const released = moveRows.find((m) => m.kind === "release" && !m.undone_at);
      const lastLive = [...moveRows].reverse().find((m) => !m.undone_at);
      const activeRun = runs.find((r) => r.phase === "setup" || r.phase === "run");
      const lastRun = runs[0];

      // תחנה לפני/אחרי ושינוי כמות לכל תנועה: לפי צילום המצב של התנועה הבאה בתוקף (או המצב הנוכחי)
      const live = moveRows.filter((m) => !m.undone_at);
      const curGood = runs.reduce((n, r) => n + Number(r.good_qty), 0);
      const curStation = activeOf(steps);
      const nextSnapOf = (idx: number): { station: string; good: number } => {
        for (let j = idx + 1; j < live.length; j++) {
          // תיקון מלאי (stock) לא דווח בתחנה: הצילום שלו לא מודד כמות (בלי ריצות)
          if (live[j]!.kind === "stock") continue;
          const s = asSnap(live[j]!.snapshot);
          if (s) return { station: activeOf(s.steps), good: goodOf(s.runs) };
        }
        return { station: curStation, good: curGood };
      };
      // קצה השרשרת: התנועה הפתוחה האחרונה שחוסמת (תנועת ביטול ותיעוד לא נחשבות — rules/undo)
      const latestOpen = chainEnd(moveRows);
      // אב: חלק בקומבינציה (wo_parts), משטח / תת־פקע (pallets), או "linked" (תת־פקע, צד ב׳, פיצול מהישנה).
      // בקומבינציה linked הוא הפקע שממנה הועתקה (combo.ts) — לא אב (משתמש, 15.10.2026: 243416 הוצגה כ"נפתחה
      // מהפקע המאוחדת", הבנים שלה כ"אחיות" והתנועות שלה בתנועות של 245499+245500-2)
      const linked = (wo.linked ?? "").trim();
      // linked הוא אב רק בצד ב׳ ובתת־פקע מהישנה; פקע חדשה שנפתחה בהעתקה (linked = המקור) מציגה את המקור כ"הועתקה מ" בלבד
      const subOfLinked = Boolean(linked) && kind !== "combo" && (wo.woNo.endsWith("D") || Boolean((h.legacy_no ?? "").trim()));
      const parentRows = await relOf(
        member.plantId,
        `(w.id = (select parent_wo_id from wo_parts where child_wo_id = $2 limit 1) or w.id = (select source_wo_id from pallets where dest_wo_id = $2 limit 1) or ($3 and $4 <> '' and w.wo_no = $4 and w.id <> $2))`,
        [wo.id, subOfLinked, linked],
      );
      const parent = parentRows[0] ?? null;
      const copiedFrom = linked && parent?.woNo !== linked ? ((await relOf(member.plantId, `w.wo_no = $2 and w.id <> $3`, [linked, wo.id]))[0] ?? null) : null;
      const parentCombo = Boolean(parent && parent.kind === "combo");
      const parentMoves = parentCombo
        ? await sql<{ id: string; kind: string; summary: string; created_at: string; undone_at: string | null; actor: string | null; undone_by: string | null }>`
            select m.id, m.kind, m.summary, m.created_at::text as created_at, m.undone_at::text as undone_at,
                   (select x.display_name from people_names x where x.user_id = m.actor_id and x.plant_id = m.plant_id) as actor,
                   (select x.display_name from people_names x where x.user_id = m.undone_by and x.plant_id = m.plant_id) as undone_by
            from movements m where m.work_order_id = ${parent!.id} and m.plant_id = ${member.plantId}
          `
        : [];
      // קומבינציה שיצאה מהשטאנץ: השלטים הם של הבנים (בכרטיסים שלהם). השורה של הגיליון רק סופרת
      const pallets = await sql<{ id: string; pallet_no: string; ship_no: number | null; qty: number; dest_wo_id: string | null; dest: string | null; created_at: string; to_center: string; kids_signed: boolean }>`
        select pl.id, pl.pallet_no, pl.ship_no, pl.qty, pl.dest_wo_id, (select d.wo_no from work_orders d where d.id = pl.dest_wo_id) as dest,
               pl.created_at::text as created_at, pl.to_center,
               (pl.kind = 'split' and pl.from_center = 'die' and not exists (select 1 from route_steps s where s.work_order_id = pl.dest_wo_id) and exists (select 1 from wo_parts wp where wp.parent_wo_id in (pl.dest_wo_id, pl.source_wo_id))) as kids_signed
        from pallets pl where (pl.source_wo_id = ${wo.id} or pl.dest_wo_id = ${wo.id}) and pl.plant_id = ${member.plantId}
        order by pl.created_at
      `;
      const centerByName = (name: string) => (name ? (steps.find((s) => centerName(s.centerId) === name)?.centerId ?? CENTERS.find((c) => c.name === name)?.id ?? name) : "");
      const dieStep = splitStepOf(steps);
      const dieOutTotal = oldMoves.filter((t) => dieStep && centerByName(t.from) === dieStep.centerId && t.to !== t.from).reduce((n, t) => n + t.qty, 0);
      const dieInSheets = convertsToUnits(wo.perSheet, wo.parts.length, wo.qtyInSheets) && dieOutInSheets(dieOutTotal, wo.perSheet, dieStep?.status === "done" ? wo.qty : wo.qty * wo.perSheet);
      // החלקים של שורה בחלון. תנועה מהישנה: מהטקסט, והיחידה — של התחנה שאליה הכמות עברה
      const rowOf = (kind: string, label: string, summary: string, station: string) => {
        if (kind === "legacy") {
          const row = legacyRow(summary);
          const from = centerByName(row.from);
          const to = centerByName(row.to);
          const unit = transferUnit(from, to, steps, dieInSheets);
          return { summary: summaryUnit(summary, unit), what: row.what, detail: row.detail, qty: row.qty, unit, stationFrom: from, stationTo: to };
        }
        const unit = qtyUnitAt(station, steps);
        const text = kind === "pallet" ? summaryUnit(summary, unit) : summary;
        const { extra, detail } = moveDetail(label, text);
        return { summary: text, what: extra, detail, qty: null, unit };
      };
      const movements: CardMove[] = moveRows.map((m) => {
        const liveIdx = live.indexOf(m);
        const snap = asSnap(m.snapshot);
        let stationFrom = "";
        let stationTo = "";
        let qtyDelta: number | null = null;
        if (snap && liveIdx >= 0 && !["box", "slip", "reprint", "order", "trait", "stock"].includes(m.kind)) {
          const after = nextSnapOf(liveIdx);
          stationFrom = activeOf(snap.steps);
          stationTo = after.station;
          qtyDelta = after.good - goodOf(snap.runs);
        } else if (snap) {
          stationFrom = activeOf(snap.steps);
        }
        const isLatest = latestOpen?.id === m.id;
        let blocked = "";
        const oldTransfer = m.kind === "legacy" && !m.undone_at && Boolean(legacyTransfer(m.summary));
        // תיקון מלאי (stock) לא תלוי במצב הפקע: מתבטל בכל רגע, כמו הדפסה חוזרת
        if (!m.undone_at && m.kind !== "reprint" && m.kind !== "stock") {
          if (oldTransfer) {
            // העברה מהישנה: רק אחרי ההתנתקות, ומהקצה. אחריה אסור שתהיה העברה או תנועה שחוסמת
            const newest = [...live].reverse().find((x) => blocksUndo(x.kind) || (x.kind === "legacy" && legacyTransfer(x.summary)));
            blocked = !disconnected
              ? "המערכת הישנה עדיין מחוברת, והסנכרון היה מחזיר את התנועה. אחרי ההתנתקות (ניהול ← מערכת ישנה) אפשר לבטל"
              : newest && newest.id !== m.id
                ? `ביטול רק מהקצה: קודם מבטלים את "${newest.summary || MOVE_LABEL[newest.kind] || newest.kind}"`
                : "";
          } else if (undoStuck(m.kind, m.summary)) blocked = undoStuck(m.kind, m.summary);
          else if (!isLatest) {
            const later = live.filter((x) => x.created_at > m.created_at && blocksUndo(x.kind));
            const end = later[later.length - 1];
            blocked = end
              ? `ביטול רק מהקצה: אחריה נרשמה ${later.length > 1 ? `${later.length} תנועות; האחרונה ` : ""}"${MOVE_LABEL[end.kind] ?? end.kind}"${undoStuck(end.kind, end.summary) ? " — והיא לא מתבטלת" : ". קודם מבטלים אותה"}`
              : "";
          }
        }
        let reprint: CardMove["reprint"] = null;
        if (m.kind === "box" && !m.undone_at) {
          try {
            const body = JSON.parse(m.snapshot) as { batchId?: string };
            if (body.batchId) reprint = { batchId: body.batchId };
          } catch {
            reprint = null;
          }
        }
        if (m.kind === "pallet" && !m.undone_at && snap?.palletChildId) {
          const pal = pallets.find((p) => p.dest_wo_id === snap.palletChildId);
          if (pal && !pal.kids_signed) reprint = { palletId: pal.id };
        }
        return {
          id: m.id,
          kind: m.kind,
          label: MOVE_LABEL[m.kind] ?? m.kind,
          actor: m.actor ?? "",
          at: m.created_at,
          undone: Boolean(m.undone_at),
          undoneBy: m.undone_by ?? "",
          undoneAt: m.undone_at ?? "",
          stationFrom,
          stationTo,
          qtyDelta,
          ...rowOf(m.kind, MOVE_LABEL[m.kind] ?? m.kind, m.summary, stationFrom),
          canUndo: member.role === "manager" && !m.undone_at && !blocked && (isLatest || m.kind === "reprint" || m.kind === "stock" || oldTransfer),
          blocked,
          fromParent: "",
          reprint,
        };
      });
      for (const m of parentMoves) {
        movements.push({
          id: m.id,
          kind: m.kind,
          label: MOVE_LABEL[m.kind] ?? m.kind,
          actor: m.actor ?? "",
          at: m.created_at,
          undone: Boolean(m.undone_at),
          undoneBy: m.undone_by ?? "",
          undoneAt: m.undone_at ?? "",
          stationFrom: "",
          stationTo: "",
          qtyDelta: null,
          ...rowOf(m.kind, MOVE_LABEL[m.kind] ?? m.kind, m.summary, ""),
          canUndo: false,
          blocked: "תנועה של הפקע המאוחדת. ביטול — מהשאילתא שלה",
          fromParent: parent!.woNo,
          reprint: null,
        });
      }
      movements.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));

      const children = await relOf(
        member.plantId,
        `(${KIDS})`,
        [wo.woNo, wo.id],
      );
      const siblings = parent ? await relOf(member.plantId, `(${KIDS}) and w.id <> $4`, [parent.woNo, parent.id, wo.id]) : [];
      // בן של גיליון שיצא במשטחים (בעלים 9.11, 191506): הכמות שלו מפוזרת בין תת־פק״עות, וכל אחת מהן רואה רק את האב שלה
      const familyOf = (no: string) => relOf(member.plantId, `(w.wo_no = $2 or w.wo_no like $3) and w.status <> 'cancelled' and (w.qty + w.boxed_here) > 0`, [jobBase(no), `${jobBase(no)}/%`]);
      const ownParts = kind === "combo-child" ? await familyOf(wo.woNo) : [];
      const parentPallets = parentCombo ? (await familyOf(parent!.woNo)).filter((p) => p.id !== parent!.id) : [];
      const boxes = await sql<{ batch_id: string; n: number; qty: number; center_id: string; at: string; extra: boolean }>`
        select batch_id, count(*)::int as n, sum(qty)::int as qty, min(center_id) as center_id, min(created_at)::text as at, bool_or(extra) as extra
        from box_labels where work_order_id = ${wo.id} and plant_id = ${member.plantId}
        group by batch_id order by min(created_at)
      `;
      const deliveries = await sql<{ id: string; doc_no: string; status: string; qty: number; doc_date: string }>`
        select d.id, d.doc_no, d.status, sum(l.qty)::int as qty, d.doc_date::text as doc_date
        from deliveries d join delivery_lines l on l.delivery_id = d.id
        where l.order_id = ${wo.orderId} and d.plant_id = ${member.plantId}
        group by d.id, d.doc_no, d.status, d.doc_date order by d.doc_date desc, d.doc_no desc
      `;
      let saved: Record<string, Record<string, string>> = {};
      try {
        // בן של קומבינציה: מה שאין לו — מהאב
        const parsed = JSON.parse(await traitsWithParent(sql, woId, h.center_traits)) as unknown;
        if (parsed && typeof parsed === "object") saved = parsed as Record<string, Record<string, string>>;
      } catch {
        saved = {};
      }
      // כמו מסך המאפיינים: ערכים שמולאו בתחנה, ומה שכבר ידוע ממפרט ההזמנה
      const stored = saved;
      const traitMap = await plantTraitFields(sql, member.plantId);
      saved = seedTraits(parseSpec(h.spec), saved, traitMap);
      // פקע בלי תחנת אריזה: מאפייני האריזה מיד אחרי התחנה האחרונה, שם אורזים (rules/pack-host.ts)
      const host = (await jobPackHost(sql, member.plantId, wo.id)).center;
      const hostAt = steps.map((s) => s.centerId).lastIndexOf(host);
      const traitSteps: { centerId: string }[] = !host ? steps : hostAt < 0 ? [...steps, { centerId: "pack" }] : [...steps.slice(0, hostAt + 1), { centerId: "pack" }, ...steps.slice(hostAt + 1)];
      const traits = traitSteps
        .filter((s) => traitMap[s.centerId]?.length || Object.keys(stored[s.centerId] ?? {}).some((key) => key.startsWith(LEGACY_TRAIT)))
        .map((s) => {
          const fields = traitMap[s.centerId] ?? [];
          const values = saved[s.centerId] ?? {};
          // מאפיין מהמערכת הישנה שאין לו שדה בחדשה (מפתח legacy:<תווית>) מוצג עם התווית הישנה, כדי ששום ערך לא ייעלם
          const legacy = Object.entries(stored[s.centerId] ?? {})
            .filter(([key, value]) => key.startsWith(LEGACY_TRAIT) && (value ?? "").trim())
            .map(([key, value]) => ({ key, label: key.slice(LEGACY_TRAIT.length), value }));
          return {
            centerId: s.centerId,
            // שטאנץ: המבלט (בלי "DOT" שנכתב לפניו) ומיקומו בשורה אחת
            filled: [
              ...fields
                .filter((fd) => (values[fd.key] ?? "").trim() && !(s.centerId === "die" && fd.key === "diePlace" && (values.dot ?? "").trim()))
                .map((fd) => ({
                  key: fd.key,
                  label: fd.label,
                  value: s.centerId === "die" && fd.key === "dot" ? [bareDot(values.dot ?? ""), (values.diePlace ?? "").trim()].filter(Boolean).join(" · ") : values[fd.key]!,
                })),
              ...legacy,
            ],
            empty: fields.filter((fd) => !(values[fd.key] ?? "").trim()).map((fd) => ({ key: fd.key, label: fd.label, control: fd.control, options: fd.options, store: fd.store })),
          };
        });

      // פריסת הגיליון: של הפקע עצמה (קומבינציה) או של האב שלה
      const planOwner = kind === "combo" ? wo.id : parent && parent.kind === "combo" ? parent.id : "";
      let sheet: SheetLayout | null = null;
      if (planOwner) {
        const pr = (await sql<{ wo_no: string; sheet_plan: string }>`select wo_no, sheet_plan from work_orders where id = ${planOwner} and plant_id = ${member.plantId}`)[0];
        try {
          const parsed = pr?.sheet_plan ? (JSON.parse(pr.sheet_plan) as Omit<SheetLayout, "comboWoNo">) : null;
          if (parsed && Array.isArray(parsed.layout)) sheet = { comboWoNo: pr!.wo_no, ...parsed, leftovers: parsed.leftovers ?? [], excess: parsed.excess ?? [] };
        } catch {
          sheet = null;
        }
      }
      return {
        wo,
        kind,
        sheet,
        kindLabel: JOB_KIND_LABEL[kind],
        createdAt: h.created_at,
        createdBy: h.created_by ?? "",
        legacyNo: h.legacy_no ?? "",
        releasedAt: released?.created_at ?? "",
        dueDate: String(h.due_date ?? "").slice(0, 10),
        dueWaiting: Boolean(h.due_waiting),
        originalDueDate: String(h.original_due_date ?? h.due_date ?? "").slice(0, 10),
        orderCode: h.order_code ?? "",
        qty: { ordered: Number(h.qty_ordered ?? 0), produced, scrap: scrapTotal, shipped: Number(shipped[0]?.qty ?? 0), current: wo.qty },
        now: {
          // טיוטה במסך השחרור: השלב הראשון שלה פעיל, אבל היא עוד לא בתחנה
          station: wo.status === "draft" ? "" : curStation,
          since: lastLive?.created_at ?? h.created_at,
          operator: (activeRun ?? lastRun)?.operator ?? "",
          machine: (activeRun ?? lastRun)?.machine ?? "",
          phase: activeRun?.phase ?? "",
        },
        parent,
        children,
        siblings,
        ownParts: ownParts.length > 1 ? ownParts : [],
        parentPallets,
        copiedFrom,
        stations,
        oldMoves,
        pallets: pallets.filter((p) => !p.kids_signed).map((p) => ({ id: p.id, palletNo: p.pallet_no, shipNo: p.ship_no ? String(p.ship_no) : "", qty: Number(p.qty), destWoNo: p.dest ?? "", at: p.created_at, toCenter: p.to_center })),
        boxBatches: boxes.map((b) => ({ batchId: b.batch_id, boxes: Number(b.n), qty: Number(b.qty), center: b.center_id, at: b.at , extra: Boolean(b.extra) })),
        reprints: moveRows.filter((m) => m.kind === "reprint" && !m.undone_at && !m.summary.startsWith("מדבקות נוספות")).length,
        canPrint,
        warehouse: canPrint && h.legacy_no?.trim() && h.kind !== "combo" && wo.status === "released" && steps.some((s) => s.centerId === "ship" && s.status === "active") ? ((await stockByOrder(member.plantId, [wo.orderId], sql)).get(wo.orderId)?.available ?? 0) : null,
        addQty: canApproveOver(member) && wo.qty === 0 && !steps.some((s) => s.status === "active") ? await addQtyOf(sql, member.plantId, wo.id) : null,
        deliveries: deliveries.map((d) => ({ id: d.id, docNo: docLabel(d.doc_no), status: d.status, qty: Number(d.qty), docDate: d.doc_date })),
        traits,
        movements,
        cancel: wo.status === "cancelled" || h.cancelled ? ((await cancelInfoOf(sql, member.plantId, [wo.id])).get(wo.id) ?? null) : null,
        cancelLog: (await cancelLogOf(sql, member.plantId, [wo.orderId])).get(wo.orderId) ?? [],
      };
    });
  });

/* ───────────── עדכון מספר הזמנת לקוח ───────────── */

/**
 * מספר הזמנת הלקוח שייך להזמנה (orders), ולכן משתנה בכל הפקעות של אותה הזמנה — ורק בהן.
 * בנים עם הזמנה אחרת (למשל חלקי קומבינציה) לא משתנים. נרשמת תנועה עם ישן → חדש.
 */
export const setCustomerOrderNo = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { woId: str(o.woId, 80), orderNo: str(o.orderNo, 40) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ jobs: string[] }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      const next = data.orderNo.trim();
      if (!next) throw new MesError("חסר מספר הזמנה");
      const wo = await readWo(member.plantId, data.woId);
      if (wo.orderNo === next) return { jobs: [] };
      const sql = await getSql();
      const jobs = await sql<{ id: string; wo_no: string }>`
        select id, wo_no from work_orders where order_id = ${wo.orderId} and plant_id = ${member.plantId} order by wo_no
      `;
      const snaps = await Promise.all(jobs.map((j) => captureSnap(member.plantId, j.id)));
      await withTransaction(async (tx) => {
        const upd = await tx<{ id: string }>`
          update orders set order_no = ${next} where id = ${wo.orderId} and plant_id = ${member.plantId} and order_no = ${wo.orderNo} returning id
        `;
        if (!upd[0]) throw new MesError("מספר ההזמנה השתנה בינתיים. רעננו ונסו שוב");
        for (let i = 0; i < jobs.length; i++) {
          await tx`
            insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot)
            values (${crypto.randomUUID()}, ${member.plantId}, ${jobs[i]!.id}, 'order',
                    ${`מספר הזמנת לקוח: ${wo.orderNo || "—"} → ${next}${jobs.length > 1 ? ` (לכל פקעות ההזמנה: ${jobs.map((j) => j.wo_no).join(", ")})` : ""}`},
                    ${member.userId}, ${JSON.stringify(snaps[i])})
          `;
        }
      });
      return { jobs: jobs.map((j) => j.wo_no) };
    });
  });

/* ───────────── מאפיין רטרואקטיבי ───────────── */

export const addTraitLater = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { woId: str(o.woId, 80), centerId: str(o.centerId, 40), key: str(o.key, 40), value: str(o.value, 400) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      if (member.role !== "manager") throw new MesError("הוספת מאפיין אחרי הייצור שמורה למנהל");
      const traitMap = await plantTraitFields(await getSql(), member.plantId);
      const field = (traitMap[data.centerId] ?? []).find((fd) => fd.key === data.key);
      if (!field) throw new MesError("המאפיין לא קיים בתחנה הזו");
      const value = data.value.trim();
      if (!value) throw new MesError("חסר ערך למאפיין");
      const wo = await readWo(member.plantId, data.woId);
      const hosted = data.centerId === "pack" && Boolean((await jobPackHost(await getSql(), member.plantId, wo.id)).center);
      if (!hosted && !wo.steps.some((s) => s.centerId === data.centerId)) throw new MesError(`הפקע לא עוברת ב${centerName(data.centerId)}`);
      const sql = await getSql();
      const rows = await sql<{ spec: string; center_traits: string | null }>`select spec, center_traits from orders where id = ${wo.orderId} and plant_id = ${member.plantId}`;
      const order = rows[0];
      if (!order) throw new MesError("ההזמנה לא נמצאה");
      let saved: Record<string, Record<string, string>> = {};
      try {
        const parsed = JSON.parse(order.center_traits || "{}") as unknown;
        if (parsed && typeof parsed === "object") saved = parsed as Record<string, Record<string, string>>;
      } catch {
        saved = {};
      }
      const current = seedTraits(parseSpec(order.spec), saved, traitMap)[data.centerId]?.[data.key] ?? "";
      if (current.trim()) throw new MesError(`ל"${field.label}" כבר יש ערך (${current}). תוספת רטרואקטיבית רק לשדה ריק — לשינוי, עורכים את המאפיינים`);
      saved[data.centerId] = { ...(saved[data.centerId] ?? {}), [data.key]: value };
      const spec = applyTraits(parseSpec(order.spec), data.centerId, saved[data.centerId]!, traitMap);
      const snap = await captureSnap(member.plantId, wo.id);
      await withTransaction(async (tx) => {
        await tx`update orders set spec = ${JSON.stringify(spec)}, center_traits = ${JSON.stringify(saved)} where id = ${wo.orderId} and plant_id = ${member.plantId}`;
        await tx`
          insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot)
          values (${crypto.randomUUID()}, ${member.plantId}, ${wo.id}, 'trait',
                  ${`תוספת רטרואקטיבית (לא הוזן בייצור): ${field.label} = ${value} · ${centerName(data.centerId)}`},
                  ${member.userId}, ${JSON.stringify(snap)})
        `;
      });
      return true;
    });
  });
