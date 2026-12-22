/**
 * עבודה אצל ספקים — הזמנת עבודה אחת לכל פקע וספק (הבעלים 9.12.2026). מודול ext_po.
 *
 * הזמנה = הזמנת רכש רגילה (purchase_orders, auto = 'ext-job'), עם המספור, ה־PDF ומסלול המייל של מודול הרכש — בלי שמסכי הרכש צריכים
 * להיות דולקים. ext_job_orders מחזיק את הקשר פקע × ספק → הזמנה, מה שנכתב, מה שאושר והערות "שינוי בהזמנה".
 *
 * • syncJob: לפקע משוחררת — כל שלב "אצל ספק" עם ספק (בחירה לפקע → ניתוב שנקבע → הספק הקבוע של השלב) הוא שורה, לפי סדר הנתיב, בהזמנה
 *   של אותו ספק. טיוטה מתעדכנת לבד; הזמנה שאושרה לא משתנה — נרשמת "שינוי בהזמנה" ומשימה למשרד; שלב שכבר לא אצל הספק — טיוטה מבוטלת.
 * • approveJobOrder: בעלים / אדמיניסטרציה. מספר מהמונה של הרכש, השורות ננעלות. sendJobOrder: מייל מתיבת המפעל (המתג של הבעלים),
 *   ו/או פורטל הספק כשיש לו משתמשים. שום דבר לא נשלח לבד, ושום דבר לא נכתב לחשבשבת.
 */
import type { Sql } from "@/lib/db";
import { MesError, outsourceCentersOf, type Member } from "@/lib/mes/api/core";
import { centerName } from "@/lib/mes/catalog";
import { isBusinessDay } from "@/lib/mes/rules/business-days";
import { fmtDate, israelYmd } from "@/lib/mes/rules/dates";
import { hasRole } from "@/lib/mes/rules/roles";
import { stepUnit, unitJobOf, upsOf } from "@/lib/mes/rules/qty-unit";
import { addWorkdays } from "@/lib/mes/rules/tasks";
import { defaultAfter } from "@/lib/mes/rules/ext-route";
import { headerNote, instructionsOf, lineDetails, linesKey, qtyInUnit, revisionText, UNIT_TEXT, type JobPoLine, type ReturnsTo } from "@/modules/ext_po/rules/job-po";

export const EXT_JOB = "ext-job";
const SYSTEM = { id: null, name: "GOLD FLOW" } as const;

export type Revision = { at: string; text: string; hash: string; by: string };
export type JobOrderStatus = "draft" | "approved" | "cancelled";

type Plan = { partnerId: string; partnerName: string; lines: JobPoLine[]; returnsTo: ReturnsTo };
type WoInfo = {
  id: string;
  woNo: string;
  itemCode: string;
  description: string;
  customer: string;
  dueDate: string;
  status: string;
  sub: boolean;
  cancelled: boolean;
};

async function logOrder(sql: Sql, plantId: string, orderId: string, who: { id: string | null; name: string }, action: string, detail: Record<string, unknown> = {}) {
  const { logOrder: log } = await import("@/modules/purchasing/server/orders.server");
  await log(sql, plantId, orderId, who, action, detail);
}

async function addTask(sql: Sql, plantId: string, id: string, title: string, line: string) {
  try {
    const due = addWorkdays(israelYmd(), 0, isBusinessDay);
    await sql`
      insert into tasks (id, plant_id, title, description, admin_note, status, priority, assignee_role, start_date, due_date, created_by, created_by_name)
      values (${id}, ${plantId}, ${title.slice(0, 200)}, ${line.slice(0, 4000)}, '', 'todo', 'normal', 'admin', ${due}::date, ${due}::date, '', 'GOLD FLOW')
      on conflict (id) do update set title = excluded.title, description = left(tasks.description || E'\n' || ${line}, 4000), status = 'todo'
    `;
  } catch (e) {
    console.error("[ext-po-task]", e instanceof Error ? e.message : e);
  }
}
async function closeTask(sql: Sql, plantId: string, id: string) {
  await sql`update tasks set status = 'done' where id = ${id} and plant_id = ${plantId} and status <> 'done'`;
}

/** ספק תקין במפעל: partners פעיל בתפקיד ספק / שניהם */
async function suppliersOf(sql: Sql, plantId: string): Promise<Map<string, string>> {
  const rows = await sql<{ id: string; name: string }>`select id, name from partners where plant_id = ${plantId} and role in ('supplier', 'both') and active`;
  return new Map(rows.map((r) => [r.id, r.name]));
}

async function woInfo(sql: Sql, plantId: string, woId: string): Promise<WoInfo | null> {
  const r = (
    await sql<{ id: string; wo_no: string; item_code: string; description: string; customer: string; due: string | null; status: string; sub: boolean; cancelled: boolean }>`
      select w.id, w.wo_no, coalesce(o.item_code, '') as item_code, coalesce(o.description, '') as description, coalesce(o.customer, '') as customer,
        coalesce(w.due_date, o.due_date)::text as due, w.status,
        (w.wo_no like '%/%' or exists (select 1 from pallets p where p.dest_wo_id = w.id) or exists (select 1 from wo_parts wp where wp.child_wo_id = w.id)) as sub,
        (o.cancelled_at is not null or w.status = 'cancelled') as cancelled
      from work_orders w left join orders o on o.id = w.order_id
      where w.id = ${woId} and w.plant_id = ${plantId}
    `
  )[0];
  if (!r) return null;
  return { id: r.id, woNo: r.wo_no, itemCode: r.item_code, description: r.description, customer: r.customer, dueDate: r.due ?? "", status: r.status, sub: r.sub, cancelled: r.cancelled };
}

/** הספק של כל שלב "אצל ספק": בחירה לפקע, אחרת ניתוב שנקבע (כמות לכל ספק), אחרת הספק הקבוע של השלב */
async function stepSuppliers(sql: Sql, plantId: string, woId: string, steps: { id: string; centerId: string }[]): Promise<Map<string, Map<string, number | null>>> {
  const [defaults, overrides, routed] = await Promise.all([
    sql<{ center_id: string; partner_id: string }>`select center_id, partner_id from ext_stage_suppliers where plant_id = ${plantId}`,
    sql<{ center_id: string; partner_id: string }>`select center_id, partner_id from ext_job_suppliers where plant_id = ${plantId} and wo_id = ${woId}`,
    sql<{ step_id: string; partner_id: string; qty: number | string }>`
      select r.step_id, a.partner_id, sum(a.qty) as qty from ext_routes r join ext_allocations a on a.route_id = r.id and a.status <> 'cancelled'
      where r.plant_id = ${plantId} and r.wo_id = ${woId} and r.status in ('routed', 'done')
      group by r.step_id, a.partner_id
    `,
  ]);
  const def = new Map(defaults.map((d) => [d.center_id, d.partner_id]));
  const over = new Map(overrides.map((d) => [d.center_id, d.partner_id]));
  const out = new Map<string, Map<string, number | null>>();
  for (const s of steps) {
    const split = routed.filter((r) => r.step_id === s.id);
    const m = new Map<string, number | null>();
    if (split.length) {
      for (const r of split) if (r.partner_id) m.set(r.partner_id, Number(r.qty));
    } else {
      const p = over.has(s.centerId) ? over.get(s.centerId)! : (def.get(s.centerId) ?? "");
      if (p) m.set(p, null);
    }
    out.set(s.id, m);
  }
  return out;
}

/** מה ההזמנות של הפקע צריכות להיות עכשיו (ספק → שורות). בוטלה: אין הזמנות. לא משוחררת (גמורה) / תת־פקע: null — לא נוגעים */
export async function planJob(sql: Sql, plantId: string, woId: string): Promise<{ wo: WoInfo; plans: Plan[] } | null> {
  const info = await woInfo(sql, plantId, woId);
  if (!info || info.sub) return null;
  if (info.cancelled) return { wo: info, plans: [] };
  // release-1209: a WO that finished (or is not released) leaves its supplier orders as they are — an empty plan here asked the office
  // to "cancel with the supplier" for every approved order of every job that reached its end
  if (info.status !== "released") return null;
  const centers = new Set(await outsourceCentersOf(sql, plantId));
  if (!centers.size) return { wo: info, plans: [] };
  const { readWo } = await import("@/lib/mes/api/workorder");
  const { nowWo } = await import("@/lib/mes/api/qty-now");
  const { plantTraitFields } = await import("@/lib/mes/api/trait-fields");
  const wo = await nowWo(sql, plantId, await readWo(plantId, woId, sql));
  const steps = wo.steps.filter((s) => s.status !== "skipped");
  const outs = steps.filter((s) => centers.has(s.centerId));
  if (!outs.length) return { wo: info, plans: [] };
  const [suppliers, partners, fields] = await Promise.all([stepSuppliers(sql, plantId, woId, outs), suppliersOf(sql, plantId), plantTraitFields(sql, plantId)]);
  const job = unitJobOf(wo);
  const ups = upsOf(job);
  const plans = new Map<string, Plan>();
  const size = wo.centerTraits.paper?.sheetSize || wo.centerTraits.paper?.specialSize || "";
  for (const s of outs) {
    const stepNo = steps.indexOf(s) + 1;
    const unit = stepUnit(job, s.seq);
    const { instructions, ref } = instructionsOf(fields[s.centerId] ?? [], wo.centerTraits[s.centerId]);
    const next = steps[steps.indexOf(s) + 1]?.centerId ?? null;
    for (const [partnerId, routedQty] of suppliers.get(s.id) ?? []) {
      if (!partners.has(partnerId)) continue;
      const qty = qtyInUnit(unit, { qty: routedQty ?? Number(wo.qty) + Number(wo.boxedHere ?? 0), qtyInSheets: wo.qtyInSheets }, ups);
      const plan = plans.get(partnerId) ?? { partnerId, partnerName: partners.get(partnerId)!, lines: [], returnsTo: "plant" as ReturnsTo };
      plan.lines.push({ stepNo, centerId: s.centerId, stageName: centerName(s.centerId), qty, unit, instructions, ref });
      // לאן חוזרים: לפי השלב האחרון של הספק בפקע (אחריו משלוח / סוף הנתיב = ישר ללקוח)
      plan.returnsTo = defaultAfter(next) === "direct" ? "customer" : "plant";
      plans.set(partnerId, plan);
    }
  }
  // מה מגיע לספק: הגיליונות / היחידות אחרי השלב שלפני השורה הראשונה, וגודל הגיליון
  for (const p of plans.values()) {
    const first = p.lines[0]!;
    const prev = steps[first.stepNo - 2];
    (p as Plan & { arrives?: string }).arrives = [prev ? `${first.unit === "sheets" ? "גיליונות" : "יחידות"} אחרי ${centerName(prev.centerId)}` : "", first.unit === "sheets" && size ? `גיליון ${size}` : ""].filter(Boolean).join(" · ");
  }
  return { wo: info, plans: [...plans.values()] };
}

async function supplierKeyOf(sql: Sql, plantId: string, partnerId: string): Promise<string> {
  const r = await sql<{ supplier_key: string }>`
    select supplier_key from (
      select supplier_key, updated_at from purchase_subcontract_items where plant_id = ${plantId} and partner_id = ${partnerId} and supplier_key <> ''
      union all select supplier_key, updated_at from purchase_subcontract_prices where plant_id = ${plantId} and partner_id = ${partnerId} and supplier_key <> ''
    ) x order by updated_at desc limit 1
  `;
  return r[0]?.supplier_key ?? "";
}

async function showCustomer(sql: Sql, plantId: string): Promise<boolean> {
  return Boolean((await sql<{ show_customer: boolean }>`select show_customer from ext_po_settings where plant_id = ${plantId}`)[0]?.show_customer);
}

async function writeLines(sql: Sql, plantId: string, orderId: string, lines: JobPoLine[], due: string | null) {
  await sql`delete from purchase_lines where order_id = ${orderId} and plant_id = ${plantId}`;
  for (const [i, l] of lines.entries()) {
    await sql`
      insert into purchase_lines (id, order_id, plant_id, line_no, item_key, item_name, details, qty, unit, price, currency, due_date, job_no)
      values (${crypto.randomUUID()}, ${orderId}, ${plantId}, ${i + 1}, ${`שלב ${l.stepNo}`}, ${l.stageName.slice(0, 100)}, ${lineDetails(l)}, ${l.qty}, ${UNIT_TEXT[l.unit]}, 0, 'ש"ח', ${due}::date, '')
    `;
  }
}

export type SyncAction = { partnerId: string; orderId: string; action: "created" | "updated" | "same" | "revision" | "cancelled" | "cancel-asked" };

/** הסנכרון של פקע אחת: ההזמנות שלה לספקים כמו שהן צריכות להיות עכשיו. לא זורק על פקע שלא קיימת */
export async function syncJob(sql: Sql, plantId: string, woId: string): Promise<SyncAction[]> {
  const planned = await planJob(sql, plantId, woId);
  if (!planned) return [];
  const { wo, plans } = planned;
  const out: SyncAction[] = [];
  const existing = await sql<{ id: string; partner_id: string; order_id: string; status: JobOrderStatus; lines: JobPoLine[]; approved_lines: JobPoLine[] | null; revisions: Revision[]; po_status: string }>`
    select e.id, e.partner_id, e.order_id, e.status, e.lines, e.approved_lines, e.revisions, o.status as po_status
    from ext_job_orders e join purchase_orders o on o.id = e.order_id
    where e.plant_id = ${plantId} and e.wo_id = ${woId} and e.status <> 'cancelled'
  `;
  const due = wo.dueDate || null;
  const cust = (await showCustomer(sql, plantId)) ? wo.customer : "";
  for (const p of plans) {
    const note = headerNote({ woNo: wo.woNo, itemCode: wo.itemCode, description: wo.description, requiredBy: due ? fmtDate(due) : "", returnsTo: p.returnsTo, arrives: (p as Plan & { arrives?: string }).arrives ?? "", customer: cust });
    const cur = existing.find((e) => e.partner_id === p.partnerId);
    if (!cur) {
      const orderId = crypto.randomUUID();
      await sql`
        insert into purchase_orders (id, plant_id, supplier_key, supplier_name, created_by, created_by_name, auto, note, internal_note, due_date)
        values (${orderId}, ${plantId}, ${await supplierKeyOf(sql, plantId, p.partnerId)}, ${p.partnerName}, null, 'GOLD FLOW', ${EXT_JOB}, ${note}, ${`הזמנת עבודה לספק · פקע ${wo.woNo}`}, ${due}::date)
      `;
      await writeLines(sql, plantId, orderId, p.lines, due);
      const id = crypto.randomUUID();
      await sql`insert into ext_job_orders (id, plant_id, wo_id, partner_id, order_id, lines) values (${id}, ${plantId}, ${woId}, ${p.partnerId}, ${orderId}, ${JSON.stringify(p.lines)}::jsonb)`;
      await logOrder(sql, plantId, orderId, SYSTEM, "create", { auto: EXT_JOB, wo: wo.woNo, partner: p.partnerName, lines: p.lines.length });
      await addTask(sql, plantId, `ext-po-${id}`, `הזמנת עבודה לספק לאישור: ${p.partnerName} · פקע ${wo.woNo}`, `${p.lines.map((l) => `שלב ${l.stepNo} ${l.stageName}`).join(" · ")}. מסך הזמנות לספקים: אישור ושליחה.`);
      out.push({ partnerId: p.partnerId, orderId, action: "created" });
      continue;
    }
    if (cur.status === "draft" && cur.po_status === "draft") {
      const noteNow = (await sql<{ note: string }>`select note from purchase_orders where id = ${cur.order_id} and plant_id = ${plantId}`)[0]?.note ?? "";
      if (linesKey(cur.lines) === linesKey(p.lines) && noteNow === note) {
        out.push({ partnerId: p.partnerId, orderId: cur.order_id, action: "same" });
        continue;
      }
      await writeLines(sql, plantId, cur.order_id, p.lines, due);
      await sql`update purchase_orders set note = ${note}, due_date = ${due}::date, updated_at = now() where id = ${cur.order_id} and plant_id = ${plantId}`;
      await sql`update ext_job_orders set lines = ${JSON.stringify(p.lines)}::jsonb, updated_at = now() where id = ${cur.id} and plant_id = ${plantId}`;
      await logOrder(sql, plantId, cur.order_id, SYSTEM, "ext-job-update", { wo: wo.woNo, change: revisionText(cur.lines, p.lines) });
      out.push({ partnerId: p.partnerId, orderId: cur.order_id, action: "updated" });
      continue;
    }
    out.push(await askRevision(sql, plantId, cur, wo, p.lines, revisionText(cur.approved_lines ?? cur.lines, p.lines)));
  }
  // ספק שכבר לא בהזמנות של הפקע: טיוטה — מבוטלת. אושרה — "שינוי בהזמנה": לבטל מול הספק
  for (const cur of existing) {
    if (plans.some((p) => p.partnerId === cur.partner_id)) continue;
    if (cur.status === "draft" && cur.po_status === "draft") {
      await sql`update purchase_orders set status = 'cancelled', updated_at = now() where id = ${cur.order_id} and plant_id = ${plantId} and status = 'draft'`;
      await sql`update ext_job_orders set status = 'cancelled', updated_at = now() where id = ${cur.id} and plant_id = ${plantId}`;
      await logOrder(sql, plantId, cur.order_id, SYSTEM, "cancel", { reason: "השלב כבר לא אצל הספק", wo: wo.woNo });
      await closeTask(sql, plantId, `ext-po-${cur.id}`);
      out.push({ partnerId: cur.partner_id, orderId: cur.order_id, action: "cancelled" });
      continue;
    }
    const r = await askRevision(sql, plantId, cur, wo, [], `השלבים כבר לא אצל הספק — לבטל את ההזמנה מול הספק`);
    out.push({ ...r, action: r.action === "same" ? "same" : "cancel-asked" });
  }
  return out;
}

/** אחרי אישור: לא משנים — הערת "שינוי בהזמנה" אחת לכל מצב חדש, ומשימה למשרד */
async function askRevision(
  sql: Sql,
  plantId: string,
  cur: { id: string; partner_id: string; order_id: string; approved_lines: JobPoLine[] | null; lines: JobPoLine[]; revisions: Revision[] },
  wo: WoInfo,
  lines: JobPoLine[],
  text: string,
): Promise<SyncAction> {
  const hash = linesKey(lines);
  const base = cur.approved_lines ?? cur.lines;
  const last = cur.revisions.at(-1);
  if (hash === linesKey(base) ? !last || last.hash === linesKey(base) : last?.hash === hash) return { partnerId: cur.partner_id, orderId: cur.order_id, action: "same" };
  const rev: Revision = { at: new Date().toISOString(), text: hash === linesKey(base) ? "חזר למה שאושר" : text, hash, by: "GOLD FLOW" };
  await sql`update ext_job_orders set revisions = revisions || ${JSON.stringify([rev])}::jsonb, updated_at = now() where id = ${cur.id} and plant_id = ${plantId}`;
  await logOrder(sql, plantId, cur.order_id, SYSTEM, "ext-job-revision", { wo: wo.woNo, text: rev.text });
  await addTask(sql, plantId, `ext-po-rev-${cur.id}`, `שינוי בהזמנה לספק אחרי אישור · פקע ${wo.woNo}`, rev.text);
  return { partnerId: cur.partner_id, orderId: cur.order_id, action: "revision" };
}

/** כמה פקעות. לא זורק: תקלה כאן לא עוצרת עבודה ברצפה */
export async function syncJobs(sql: Sql, plantId: string, woIds: string[]): Promise<void> {
  for (const id of [...new Set(woIds)].filter(Boolean)) {
    try {
      await syncJob(sql, plantId, id);
    } catch (e) {
      console.error("[ext-job-po]", e instanceof Error ? e.message : e);
    }
  }
}

/** הפקעות שצריך לבדוק במסך הרשימה: משוחררות עם שלב "אצל ספק", ופקעות שכבר יש להן הזמנה פתוחה */
export async function syncOpenJobs(sql: Sql, plantId: string): Promise<void> {
  const centers = await outsourceCentersOf(sql, plantId);
  const ids = await sql<{ id: string }>`
    select distinct w.id from work_orders w join route_steps s on s.work_order_id = w.id
    where w.plant_id = ${plantId} and w.status = 'released' and s.center_id in (select jsonb_array_elements_text(${JSON.stringify(centers)}::jsonb))
    union select wo_id as id from ext_job_orders where plant_id = ${plantId} and status <> 'cancelled'
    limit 400
  `;
  await syncJobs(sql, plantId, ids.map((r) => r.id));
}

const canApprove = (m: Member) => hasRole(m, "admin");
export function requireApprover(m: Member) {
  if (!canApprove(m)) throw new MesError("אישור ושליחה לספק — בעלים או אדמיניסטרציה (הרשאת רכש)");
}
export function requireViewer(m: Member) {
  if (hasRole(m, "admin", "production")) return;
  throw new MesError("הזמנות לספקים — בעלים, אדמיניסטרציה או ייצור");
}

async function jobRow(sql: Sql, plantId: string, id: string) {
  const r = (
    await sql<{ id: string; wo_id: string; partner_id: string; order_id: string; status: JobOrderStatus; lines: JobPoLine[]; approved_lines: JobPoLine[] | null; revisions: Revision[]; portal_at: string | null }>`
      select id, wo_id, partner_id, order_id, status, lines, approved_lines, revisions, portal_at::text from ext_job_orders where id = ${id} and plant_id = ${plantId}
    `
  )[0];
  if (!r) throw new MesError("ההזמנה לא נמצאה");
  return r;
}

/** אישור: מספר מהמונה של הרכש (פעם אחת), תאריך היום, השורות ננעלות */
export async function approveJobOrder(sql: Sql, member: Member, id: string): Promise<{ number: number }> {
  requireApprover(member);
  const e = await jobRow(sql, member.plantId, id);
  if (e.status !== "draft") throw new MesError(e.status === "approved" ? "ההזמנה כבר אושרה" : "ההזמנה בוטלה");
  if (!e.lines.length) throw new MesError("אין שורות בהזמנה");
  const { poNumber } = await import("@/modules/purchasing/rules/order");
  const today = israelYmd();
  const year = Number(today.slice(0, 4));
  const po = (await sql<{ number: number | string | null; status: string }>`select number, status from purchase_orders where id = ${e.order_id} and plant_id = ${member.plantId} for update`)[0];
  if (!po || po.status !== "draft") throw new MesError("ההזמנה השתנתה בינתיים — טענו מחדש");
  let number = po.number === null ? 0 : Number(po.number);
  if (!number) {
    const seq = (await sql<{ last: number | string }>`
      insert into purchase_counters (plant_id, year, last) values (${member.plantId}, ${year}, 1)
      on conflict (plant_id, year) do update set last = purchase_counters.last + 1 returning last
    `)[0]!;
    number = poNumber(year, Number(seq.last));
  }
  await sql`
    update purchase_orders set status = 'approved', number = ${number}, doc_date = ${today}::date, approved_by = ${member.userId}, approved_by_name = ${member.displayName}, approved_at = now(), updated_at = now()
    where id = ${e.order_id} and plant_id = ${member.plantId}
  `;
  await sql`update ext_job_orders set status = 'approved', approved_lines = lines, updated_at = now() where id = ${id} and plant_id = ${member.plantId}`;
  await logOrder(sql, member.plantId, e.order_id, { id: member.userId, name: member.displayName }, "approve", { number, auto: EXT_JOB });
  await closeTask(sql, member.plantId, `ext-po-${id}`);
  return { number };
}

export async function cancelJobOrder(sql: Sql, member: Member, id: string, reason: string): Promise<void> {
  requireApprover(member);
  const e = await jobRow(sql, member.plantId, id);
  if (e.status === "cancelled") return;
  if (!reason.trim()) throw new MesError("צריך סיבה לביטול");
  await sql`update purchase_orders set status = 'cancelled', updated_at = now() where id = ${e.order_id} and plant_id = ${member.plantId}`;
  await sql`update ext_job_orders set status = 'cancelled', updated_at = now() where id = ${id} and plant_id = ${member.plantId}`;
  await logOrder(sql, member.plantId, e.order_id, { id: member.userId, name: member.displayName }, "cancel", { reason });
  await closeTask(sql, member.plantId, `ext-po-${id}`);
  await closeTask(sql, member.plantId, `ext-po-rev-${id}`);
}

/** "קראתי — טופל מול הספק": סוגר את משימת השינוי. ההערות נשארות בהיסטוריה */
export async function ackRevisions(sql: Sql, member: Member, id: string): Promise<void> {
  requireApprover(member);
  const e = await jobRow(sql, member.plantId, id);
  await logOrder(sql, member.plantId, e.order_id, { id: member.userId, name: member.displayName }, "ext-job-revision-ack", { count: e.revisions.length });
  await closeTask(sql, member.plantId, `ext-po-rev-${id}`);
}

export type JobOrderView = {
  id: string;
  orderId: string;
  status: JobOrderStatus;
  number: string;
  docDate: string;
  woId: string;
  woNo: string;
  itemCode: string;
  description: string;
  partnerId: string;
  supplierName: string;
  note: string;
  dueDate: string;
  lines: JobPoLine[];
  revisions: Revision[];
  sentAt: string;
  sentTo: string;
  portalAt: string;
  approvedBy: string;
  supplierUsers: number;
  emails: string;
  mailOn: boolean;
};

export async function jobOrderView(sql: Sql, plantId: string, id: string): Promise<JobOrderView> {
  const e = await jobRow(sql, plantId, id);
  const o = (
    await sql<{ number: number | string | null; doc_date: string | null; supplier_name: string; note: string; due_date: string | null; sent_at: string | null; sent_to: string; approved_by_name: string; wo_no: string; item_code: string; description: string }>`
      select o.number, o.doc_date::text, o.supplier_name, o.note, o.due_date::text, o.sent_at::text, o.sent_to, o.approved_by_name, w.wo_no, coalesce(r.item_code, '') as item_code, coalesce(r.description, '') as description
      from purchase_orders o join work_orders w on w.id = ${e.wo_id} and w.plant_id = ${plantId} left join orders r on r.id = w.order_id and r.plant_id = ${plantId}
      where o.id = ${e.order_id} and o.plant_id = ${plantId}
    `
  )[0]!;
  const { poNumberText } = await import("@/modules/purchasing/rules/order");
  const [users, emails, settings] = await Promise.all([
    sql<{ n: number }>`select count(*)::int as n from members where plant_id = ${plantId} and partner_id = ${e.partner_id}`,
    sql<{ emails: string }>`select emails from purchase_suppliers where plant_id = ${plantId} and supplier_key = ${`partner:${e.partner_id}`}`,
    sql<{ mail_on: boolean }>`select mail_on from ext_po_settings where plant_id = ${plantId}`,
  ]);
  return {
    id: e.id,
    orderId: e.order_id,
    status: e.status,
    number: o.number === null ? "" : poNumberText(Number(o.number)),
    docDate: o.doc_date ?? "",
    woId: e.wo_id,
    woNo: o.wo_no,
    itemCode: o.item_code,
    description: o.description,
    partnerId: e.partner_id,
    supplierName: o.supplier_name,
    note: o.note,
    dueDate: o.due_date ?? "",
    lines: e.status === "approved" ? (e.approved_lines ?? e.lines) : e.lines,
    revisions: e.revisions,
    sentAt: o.sent_at ?? "",
    sentTo: o.sent_to,
    portalAt: e.portal_at ?? "",
    approvedBy: o.approved_by_name,
    supplierUsers: users[0]?.n ?? 0,
    emails: emails[0]?.emails ?? "",
    mailOn: Boolean(settings[0]?.mail_on),
  };
}

export type JobOrderRow = { id: string; status: JobOrderStatus; number: string; woNo: string; supplierName: string; lines: number; revisions: number; dueDate: string; sent: boolean };

export async function listJobOrders(sql: Sql, plantId: string, woId = ""): Promise<JobOrderRow[]> {
  const { poNumberText } = await import("@/modules/purchasing/rules/order");
  const rows = await sql<{ id: string; status: JobOrderStatus; number: number | string | null; wo_no: string; supplier_name: string; lines: JobPoLine[]; revisions: Revision[]; due: string | null; sent: boolean }>`
    select e.id, e.status, o.number, w.wo_no, o.supplier_name, e.lines, e.revisions, o.due_date::text as due, (o.sent_at is not null or e.portal_at is not null) as sent
    from ext_job_orders e join purchase_orders o on o.id = e.order_id join work_orders w on w.id = e.wo_id
    where e.plant_id = ${plantId} and (${woId} = '' or e.wo_id = ${woId})
    order by (e.status = 'cancelled'), e.created_at desc limit 300
  `;
  return rows.map((r) => ({ id: r.id, status: r.status, number: r.number === null ? "" : poNumberText(Number(r.number)), woNo: r.wo_no, supplierName: r.supplier_name, lines: r.lines.length, revisions: r.revisions.length, dueDate: r.due ?? "", sent: r.sent }));
}

/** ה־PDF של ההזמנה המאושרת — ה־PDF של הזמנת הרכש (po-pdf), עם ההוראות בפרטים של כל שורה */
export async function jobOrderPdf(sql: Sql, plantId: string, id: string): Promise<{ pdf: Uint8Array; number: string }> {
  const v = await jobOrderView(sql, plantId, id);
  if (v.status !== "approved" || !v.number) throw new MesError("PDF — רק להזמנה מאושרת");
  const { loadSettings } = await import("@/modules/purchasing/server/send.server");
  const { poPdf } = await import("@/modules/purchasing/server/po-pdf.server");
  const settings = await loadSettings(sql, plantId);
  const signer = (
    await sql<{ display_name: string; signature_image: string }>`
      select m.display_name, m.signature_image from purchase_orders o join members m on m.user_id = o.approved_by and m.plant_id = o.plant_id where o.id = ${v.orderId} and o.plant_id = ${plantId}
    `
  )[0];
  const pdf = await poPdf({
    letterhead: settings.letterhead.split("\n").map((l) => l.trim()).filter(Boolean),
    numberText: v.number,
    docDate: v.docDate,
    supplierName: v.supplierName,
    supplierKey: "",
    lines: v.lines.map((l) => ({ itemKey: `שלב ${l.stepNo}`, itemName: l.stageName, details: lineDetails(l), qty: l.qty, unit: UNIT_TEXT[l.unit], price: 0, currency: 'ש"ח', due: v.dueDate || null })),
    note: v.note,
    confirmText: settings.confirmText,
    signer: { name: signer?.display_name || v.approvedBy, image: signer?.signature_image ?? "" },
  });
  return { pdf, number: v.number };
}

/** "אישור ושליחה לספק" — אחרי אישור בלבד, אף פעם לא לבד. מייל (מתג הבעלים + כתובת) ו/או פורטל הספק (כשיש לו משתמשים) */
export async function sendJobOrder(sql: Sql, member: Member, id: string, x: { emails: string; portal: boolean }): Promise<{ to: string[]; portal: boolean }> {
  requireApprover(member);
  const v = await jobOrderView(sql, member.plantId, id);
  if (v.status !== "approved") throw new MesError("שליחה — רק אחרי אישור");
  const { parseEmails } = await import("@/modules/purchasing/rules/send");
  const { ok, bad } = parseEmails(x.emails);
  if (bad.length) throw new MesError(`כתובת לא תקינה: ${bad.join(", ")}`);
  const portal = x.portal && v.supplierUsers > 0;
  if (!ok.length && !portal) throw new MesError(v.supplierUsers ? "בחרו מייל או פורטל הספק" : "אין כתובת מייל לספק");
  if (ok.length && !v.mailOn) throw new MesError("שליחה במייל כבויה במפעל (הבעלים מדליק בהגדרות ההזמנות לספקים)");
  const who = { id: member.userId, name: member.displayName };
  let delivered: string[] = [];
  if (ok.length) {
    const { sendPlantMail } = await import("@/lib/mes/mail/send.server");
    const { loadSettings } = await import("@/modules/purchasing/server/send.server");
    const { mailSubject, orderMailText } = await import("@/modules/purchasing/rules/order");
    const settings = await loadSettings(sql, member.plantId);
    const company = settings.letterhead.split("\n")[0]?.trim() || member.plantName;
    const { pdf } = await jobOrderPdf(sql, member.plantId, id);
    const text = orderMailText({ no: v.number, company, confirmText: settings.confirmText, urgency: "regular", sender: member.displayName });
    try {
      const { rejected } = await sendPlantMail(member.plantId, {
        to: ok,
        subject: mailSubject(v.number, company, "regular"),
        text,
        fromName: member.displayName,
        attachments: [{ filename: `PO-${v.number.replace("/", "-")}.pdf`, content: Buffer.from(pdf), contentType: "application/pdf" }],
      });
      delivered = ok.filter((a) => !rejected.includes(a));
    } catch (error) {
      const why = (error instanceof Error ? error.message : String(error)).slice(0, 300);
      const { SEND_FAILED } = await import("@/modules/purchasing/rules/send");
      await logOrder(sql, member.plantId, v.orderId, who, SEND_FAILED, { via: "mail", to: ok, why });
      throw new MesError(`השליחה לספק נכשלה: ${why}`);
    }
    if (!delivered.length) throw new MesError("השרת סירב לכל הכתובות");
    await sql`update purchase_orders set sent_at = now(), sent_via = 'mail', sent_to = ${delivered.join(", ")}, sent_by_name = ${member.displayName} where id = ${v.orderId} and plant_id = ${member.plantId}`;
    await sql`
      insert into purchase_suppliers (plant_id, supplier_key, emails) values (${member.plantId}, ${`partner:${v.partnerId}`}, ${ok.join(", ")})
      on conflict (plant_id, supplier_key) do update set emails = excluded.emails, updated_at = now()
    `;
  }
  if (portal) await sql`update ext_job_orders set portal_at = coalesce(portal_at, now()), updated_at = now() where id = ${id} and plant_id = ${member.plantId}`;
  await logOrder(sql, member.plantId, v.orderId, who, "sent", { via: [delivered.length ? "mail" : "", portal ? "portal" : ""].filter(Boolean).join("+"), to: delivered });
  return { to: delivered, portal };
}

/** פורטל הספק: ההזמנות שנשלחו לספק של המשתמש (רק שלו) */
export async function supplierJobOrders(sql: Sql, member: Member): Promise<JobOrderView[]> {
  if (!member.partnerId) return [];
  const ids = await sql<{ id: string }>`select id from ext_job_orders where plant_id = ${member.plantId} and partner_id = ${member.partnerId} and status = 'approved' and portal_at is not null order by portal_at desc limit 50`;
  const out: JobOrderView[] = [];
  for (const r of ids) {
    const v = await jobOrderView(sql, member.plantId, r.id);
    out.push({ ...v, emails: "", sentTo: "" });
  }
  return out;
}

export type JobSupplierRow = { centerId: string; stageName: string; stepNo: number; partnerId: string; source: "job" | "stage" | "routed" | "none" };

/** בכרטיס הפקע / בשחרור: לכל שלב "אצל ספק" — הספק שנבחר ומאיפה */
export async function jobSupplierRows(sql: Sql, plantId: string, woId: string): Promise<{ rows: JobSupplierRow[]; suppliers: { id: string; name: string }[] }> {
  const centers = new Set(await outsourceCentersOf(sql, plantId));
  const steps = await sql<{ id: string; center_id: string; seq: number; status: string }>`select id, center_id, seq, status from route_steps where work_order_id = ${woId} and work_order_id in (select id from work_orders where plant_id = ${plantId}) and status <> 'skipped' order by seq`;
  const [defaults, overrides, routed, partners] = await Promise.all([
    sql<{ center_id: string; partner_id: string }>`select center_id, partner_id from ext_stage_suppliers where plant_id = ${plantId}`,
    sql<{ center_id: string; partner_id: string }>`select center_id, partner_id from ext_job_suppliers where plant_id = ${plantId} and wo_id = ${woId}`,
    sql<{ step_id: string; partner_id: string }>`select r.step_id, a.partner_id from ext_routes r join ext_allocations a on a.route_id = r.id and a.status <> 'cancelled' where r.plant_id = ${plantId} and r.wo_id = ${woId} and r.status in ('routed', 'done')`,
    suppliersOf(sql, plantId),
  ]);
  const rows: JobSupplierRow[] = [];
  for (const [i, s] of steps.entries()) {
    if (!centers.has(s.center_id)) continue;
    const r = routed.find((x) => x.step_id === s.id && x.partner_id);
    const o = overrides.find((x) => x.center_id === s.center_id);
    const d = defaults.find((x) => x.center_id === s.center_id);
    const [partnerId, source] = r ? [r.partner_id, "routed" as const] : o ? [o.partner_id, "job" as const] : d ? [d.partner_id, "stage" as const] : ["", "none" as const];
    rows.push({ centerId: s.center_id, stageName: centerName(s.center_id), stepNo: i + 1, partnerId, source });
  }
  return { rows, suppliers: [...partners].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name, "he")) };
}

async function validPartner(sql: Sql, plantId: string, partnerId: string) {
  if (partnerId && !(await suppliersOf(sql, plantId)).has(partnerId)) throw new MesError("הספק לא נמצא במפעל");
}

const canChoose = (m: Member) => hasRole(m, "admin", "production");

/** בחירה לפקע: partnerId '' = במפעל; null = חזרה לספק הקבוע של השלב */
export async function setJobSupplier(sql: Sql, member: Member, woId: string, centerId: string, partnerId: string | null): Promise<void> {
  if (!canChoose(member)) throw new MesError("בחירת ספק לפקע — מנהל ייצור, אדמיניסטרציה או בעלים");
  const w = (await sql<{ id: string }>`select id from work_orders where id = ${woId} and plant_id = ${member.plantId}`)[0];
  if (!w) throw new MesError("הפקע לא נמצאה");
  if (!(await outsourceCentersOf(sql, member.plantId)).includes(centerId)) throw new MesError("השלב לא מסומן \"אצל ספק\"");
  if (partnerId === null) await sql`delete from ext_job_suppliers where plant_id = ${member.plantId} and wo_id = ${woId} and center_id = ${centerId}`;
  else {
    await validPartner(sql, member.plantId, partnerId);
    await sql`
      insert into ext_job_suppliers (plant_id, wo_id, center_id, partner_id, updated_by_name) values (${member.plantId}, ${woId}, ${centerId}, ${partnerId}, ${member.displayName})
      on conflict (plant_id, wo_id, center_id) do update set partner_id = excluded.partner_id, updated_by_name = excluded.updated_by_name, updated_at = now()
    `;
  }
  await syncJob(sql, member.plantId, woId);
}

export type StageSupplierRow = { centerId: string; name: string; partnerId: string };

export async function stageSupplierRows(sql: Sql, plantId: string): Promise<{ rows: StageSupplierRow[]; suppliers: { id: string; name: string }[]; showCustomer: boolean; mailOn: boolean }> {
  const centers = await outsourceCentersOf(sql, plantId);
  const [defaults, partners, settings] = await Promise.all([
    sql<{ center_id: string; partner_id: string }>`select center_id, partner_id from ext_stage_suppliers where plant_id = ${plantId}`,
    suppliersOf(sql, plantId),
    sql<{ show_customer: boolean; mail_on: boolean }>`select show_customer, mail_on from ext_po_settings where plant_id = ${plantId}`,
  ]);
  return {
    rows: centers.map((c) => ({ centerId: c, name: centerName(c), partnerId: defaults.find((d) => d.center_id === c)?.partner_id ?? "" })),
    suppliers: [...partners].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name, "he")),
    showCustomer: Boolean(settings[0]?.show_customer),
    mailOn: Boolean(settings[0]?.mail_on),
  };
}

/** הספק הקבוע של שלב (אשף ההקמה, ניהול): מנהל ייצור / אדמיניסטרציה / בעלים. '' = בלי ספק קבוע */
export async function setStageSupplier(sql: Sql, member: Member, centerId: string, partnerId: string): Promise<void> {
  if (!canChoose(member)) throw new MesError("ספק קבוע לשלב — מנהל ייצור, אדמיניסטרציה או בעלים");
  if (!(await outsourceCentersOf(sql, member.plantId)).includes(centerId)) throw new MesError("השלב לא מסומן \"אצל ספק\"");
  if (!partnerId) await sql`delete from ext_stage_suppliers where plant_id = ${member.plantId} and center_id = ${centerId}`;
  else {
    await validPartner(sql, member.plantId, partnerId);
    await sql`
      insert into ext_stage_suppliers (plant_id, center_id, partner_id, updated_by_name) values (${member.plantId}, ${centerId}, ${partnerId}, ${member.displayName})
      on conflict (plant_id, center_id) do update set partner_id = excluded.partner_id, updated_by_name = excluded.updated_by_name, updated_at = now()
    `;
  }
}

/** הגדרות המפעל — הבעלים: שם הלקוח בהזמנה, ומתג המייל לספקים */
export async function saveExtSettings(sql: Sql, member: Member, s: { showCustomer: boolean; mailOn: boolean }): Promise<void> {
  if (!hasRole(member, "owner")) throw new MesError("הגדרות ההזמנות לספקים — בעלים בלבד");
  await sql`
    insert into ext_po_settings (plant_id, show_customer, mail_on) values (${member.plantId}, ${s.showCustomer}, ${s.mailOn})
    on conflict (plant_id) do update set show_customer = excluded.show_customer, mail_on = excluded.mail_on, updated_at = now()
  `;
}

/** auto-route של ensureExtRoutes: הספק שנבחר לשלב (פקע → קבוע), אם יש לו מכונה פעילה בשלב */
export async function chosenMachine(sql: Sql, plantId: string, woId: string, centerId: string): Promise<{ machineId: string; machineName: string; partnerId: string; partnerName: string } | null> {
  const over = (await sql<{ partner_id: string }>`select partner_id from ext_job_suppliers where plant_id = ${plantId} and wo_id = ${woId} and center_id = ${centerId}`)[0];
  const partnerId = over ? over.partner_id : ((await sql<{ partner_id: string }>`select partner_id from ext_stage_suppliers where plant_id = ${plantId} and center_id = ${centerId}`)[0]?.partner_id ?? "");
  if (!partnerId) return null;
  const m = (
    await sql<{ id: string; name: string; partner_name: string }>`
      select m.id, m.name, p.name as partner_name from machines m join partners p on p.id = m.partner_id and p.plant_id = m.plant_id
      where m.plant_id = ${plantId} and m.center_id = ${centerId} and m.active and m.partner_id = ${partnerId} order by m.name limit 1
    `
  )[0];
  return m ? { machineId: m.id, machineName: m.name, partnerId, partnerName: m.partner_name } : null;
}
