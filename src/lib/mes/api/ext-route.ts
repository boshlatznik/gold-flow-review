/**
 * ספק חיצוני (בעלים 23.11), שלב P1: עבודה שהשלב הפעיל שלה בשלב מסומן outsource ("ספק חיצוני") לא נכנסת לתור של אף אחד — היא מופיעה ב־/ship
 * בסקשן "לספק חיצוני" ("ממתין לניתוב"), ומנהל הייצור מנתב אותה: כמות לכל יעד (מכונה של ספק או של המפעל), הסכום = הכמות בדיוק.
 *
 * • ensureExtRoutes: כל שלב פעיל בשלב outsource מקבל ניתוב (פעם אחת לשלב). נקרא מכל קורא (היעילות: שאילתה אחת), לא תלוי בנתיב שהביא את הפקע לשם.
 * • routeExtCore: מנהל ייצור / בעלים. נועל את הניתוב, בודק את הסכום (וה־trigger במסד בודק שוב), חותך משטח־בן לכל יעד חוץ מהגדול, כותב אודיט ותנועה.
 *   ניתוב מחדש מותר כל עוד שום יעד לא נסרק; המשטחים־הבנים שנחתכו חוזרים לפקע.
 * • listExtSection: מה שמוצג בסקשן; extStats: המספרים לכרטיס בדף הבית.
 * לא עושה: אין תעודת משלוח ללקוח, אין הזמנת רכש (P3), ולא כותב לחשבשבת. סריקה למשלוח לספק — P2.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction, type Sql } from "@/lib/db";
import { MesError, obj, outsourceCentersOf, extSchemaReady, resetExtSchemaCache, parseAfter, requireManager, requireMember, requireRole, settle, str, type Member, type Result } from "./core";
export { extSchemaReady, resetExtSchemaCache };
import { captureSnap } from "./movements";
import { fmtDateTime } from "@/lib/mes/rules/dates";
import { hasRole } from "@/lib/mes/rules/roles";
import { extPoStates, extSubcontract } from "@/lib/mes/purchase-ext-hook";
import { extJobMachine, extJobOn, extJobSync } from "@/lib/mes/ext-job-hook";
import { SUPPLIER_ISSUES_OWN_NOTES, canReroute, checkSplit, defaultAfter, planSplit, type ExtAfter, type ExtAlloc, type ExtAllocStatus, type ExtRouteStatus } from "@/lib/mes/rules/ext-route";

export type ExtDestination = { machineId: string; name: string; partnerId: string; partnerName: string };
/** הזמנת הרכש של היעד (P3): טיוטה / אושרה / מצב בחשבשבת. null — אין (מודול הרכש כבוי, או היעד במפעל) */
export type ExtPoView = { orderId: string; number: string; status: string; hashState: string };
export type ExtAllocView = { id: string; machineId: string; machineName: string; partnerId: string; partnerName: string; qty: number; status: ExtAllocStatus; after: ExtAfter; palletWoNo: string; returnedQty: number; po: ExtPoView | null; shipmentId: string };
export type ExtRow = {
  routeId: string;
  woId: string;
  woNo: string;
  centerId: string;
  customer: string;
  orderNo: string;
  itemCode: string;
  description: string;
  qty: number;
  status: ExtRouteStatus;
  /** ימים שהפקע מחכה בשלב */
  waitingDays: number;
  allocations: ExtAllocView[];
  /** אפשר לנתב / לנתב מחדש */
  canRoute: boolean;
  /** מה קורה אחרי הספק כברירת מחדל (לפי הצעד הבא בנתיב) */
  defaultAfter: ExtAfter;
  /** הצעד הבא בנתיב ("" = סוף הנתיב) */
  nextCenterId: string;
  destinations: ExtDestination[];
};
export type ExtSection = { rows: ExtRow[]; pending: number; routed: number };

export const EXT_AWAITING = "המשטח עוד בדרך חזרה מהספק — קודם סורקים אותו בקבלה (סריקת משטח במחסן)";
export const EXT_UNROUTED = "העבודה עוד לא נותבה לספק או למפעל — מנהל הייצור מנתב אותה ב־ממתין למשלוח › לספק חיצוני";

/** השלבים של המפעל שמסומנים outsource */
export const outsourceCenters = outsourceCentersOf;

/** השלב הבא אחרי שלב הספק: הצעד הבא בנתיב, ואם אין — הראשון ב־after_route של הפקע. null = סוף הנתיב */
async function nextCenterOf(sql: Sql, plantId: string, woId: string, stepId: string): Promise<string | null> {
  const n = (await sql<{ center_id: string; after_route: string | null }>`
    select (select n.center_id from route_steps n where n.work_order_id = w.id and n.seq > s.seq order by n.seq limit 1) as center_id, w.after_route
    from route_steps s join work_orders w on w.id = s.work_order_id where s.id = ${stepId} and w.id = ${woId} and w.plant_id = ${plantId}
  `)[0];
  return n?.center_id ?? parseAfter(n?.after_route ?? "")[0] ?? null;
}

/**
 * ניתוב לכל שלב פעיל בשלב outsource (פקע משוחררת, ועדיין לא ניתוב לשלב הזה), וסגירה של ניתוב שהשלב שלו כבר לא פעיל.
 * משטח־בן שנחתך מניתוב ושייך ליעד פעיל — לא מקבל ניתוב משלו. woIds: רק הפקעות האלה (אחרי מעבר); בלי: כל המפעל
 */
export async function ensureExtRoutes(sql: Sql, plantId: string, woIds?: string[]): Promise<void> {
  const centers = await outsourceCenters(sql, plantId);
  if (!centers.length) return;
  const only = JSON.stringify(woIds ?? []);
  await sql`
    insert into ext_routes (id, plant_id, wo_id, step_id, center_id, qty)
    select 'ext-' || s.id, w.plant_id, w.id, s.id, s.center_id, (w.qty + w.boxed_here)
    from route_steps s join work_orders w on w.id = s.work_order_id join orders o on o.id = w.order_id
    where w.plant_id = ${plantId} and w.status = 'released' and s.status = 'active' and o.cancelled_at is null
      and s.center_id in (select jsonb_array_elements_text(${JSON.stringify(centers)}::jsonb))
      and (${only} = '[]' or w.id in (select jsonb_array_elements_text(${only}::jsonb)))
      and not exists (select 1 from ext_allocations a where a.pallet_wo_id = w.id and a.status <> 'cancelled')
    -- ניתוב שבוטל (ביטול פקע / ביטול שלב) והפקע חזרה לאותו שלב: חוזר ל"ממתין לניתוב" — לא נשאר בוטל לתמיד
    on conflict (plant_id, step_id) do update set status = 'pending_routing', qty = excluded.qty, routed_by = '', routed_by_name = '', routed_at = null
      where ext_routes.status = 'cancelled'
  `;
  await autoRouteAtSupplier(sql, plantId, woIds);
  await autoRouteToChosen(sql, plantId, woIds);
  // "ישר ללקוח": הספק סרק את המשטח שלו לתעודה שלו (/supplier-sign: «סיימתי, שלח למשרד» → המשרד מנפיק מדפסת הספק) והיא הונפקה — היעד הסתיים.
  // רק תעודה של אותו ספק (deliveries.partner_id / ship_scans.partner_id) ולא מבוטלת. תעודה אחרת על אותו משטח (של המפעל) לא סוגרת יעד
  await sql`
    update ext_allocations a set status = 'done', updated_at = now()
    where a.plant_id = ${plantId} and a.after = 'direct' and a.partner_id <> '' and a.status in ('shipped_to_supplier', 'at_supplier', 'returned')
      and exists (
        select 1 from pallets p
          join delivery_pallets dp on dp.wo_id = p.dest_wo_id
          join deliveries d on d.id = dp.delivery_id and d.status not in ('draft', 'cancelled')
        where p.source_wo_id = a.pallet_wo_id and p.plant_id = a.plant_id
          and coalesce(nullif(d.partner_id, ''), (select sc.partner_id from ship_scans sc where sc.delivery_id = d.id limit 1), '') = a.partner_id
      )
  `;
  await withdrawExtRoutes(sql, plantId);
  // יעד במפעל שהשלב שלו (בפקע / במשטח־הבן שלו) כבר לא פעיל — הסתיים
  await sql`
    update ext_allocations a set status = 'done', updated_at = now()
    from ext_routes r
    where r.id = a.route_id and r.plant_id = ${plantId} and r.status = 'routed' and a.status = 'routed' and a.partner_id = ''
      and not exists (select 1 from route_steps s where s.work_order_id = a.pallet_wo_id and s.center_id = r.center_id and s.status = 'active')
  `;
  // ניתוב שכל יעדיו הסתיימו — נסגר. ניתוב שעוד לא נקבע והפקע כבר לא בשלב (או לא משוחררת) — מבוטל
  await sql`
    update ext_routes r set status = 'done'
    where r.plant_id = ${plantId} and r.status = 'routed'
      and exists (select 1 from ext_allocations a where a.route_id = r.id and a.status <> 'cancelled')
      and not exists (select 1 from ext_allocations a where a.route_id = r.id and a.status not in ('done', 'cancelled'))
  `;
  await sql`
    update ext_routes r set status = 'cancelled'
    where r.plant_id = ${plantId} and r.status = 'pending_routing'
      and (not exists (select 1 from route_steps s where s.id = r.step_id and s.status = 'active')
           or exists (select 1 from work_orders w where w.id = r.wo_id and w.status <> 'released'))
  `;
}

/**
 * עבודה שכבר רצה אצל ספק (ל־CTO 23.11): אם לשלב יש ריצות (runs) והן כולן על מכונות של אותו ספק — אין מה לנתב, היא כבר שם.
 * מקבלת יעד אחד (המכונה של הריצה האחרונה), הכמות המלאה, סטטוס at_supplier, וה־after לפי הנתיב. ריצות במפעל / אצל כמה ספקים — נשארת "ממתין לניתוב".
 * הכל בפקודה אחת לכל ניתוב (יעד + ניתוב + יומן), אז אין מצב חצוי.
 */
async function autoRouteAtSupplier(sql: Sql, plantId: string, woIds?: string[]): Promise<void> {
  const only = JSON.stringify(woIds ?? []);
  const cand = await sql<{ id: string; wo_id: string; step_id: string; qty: number; machine_id: string; machine_name: string; partner_id: string; partner_name: string | null }>`
    select r.id, r.wo_id, r.step_id, r.qty, lm.id as machine_id, lm.name as machine_name, lm.partner_id, p.name as partner_name
    from ext_routes r
    join lateral (
      select m.id, m.name, m.partner_id from runs ru join machines m on m.id = ru.machine_id
      where ru.step_id = r.step_id order by ru.started_at desc, ru.id desc limit 1
    ) lm on true
    left join partners p on p.id = lm.partner_id and p.plant_id = r.plant_id
    where r.plant_id = ${plantId} and r.status = 'pending_routing' and coalesce(lm.partner_id, '') <> ''
      and (${only} = '[]' or r.wo_id in (select jsonb_array_elements_text(${only}::jsonb)))
      and not exists (select 1 from runs ru join machines m on m.id = ru.machine_id where ru.step_id = r.step_id and coalesce(m.partner_id, '') <> lm.partner_id)
      and not exists (select 1 from ext_allocations a where a.route_id = r.id and a.status <> 'cancelled')
  `;
  for (const c of cand) {
    const after = defaultAfter(await nextCenterOf(sql, plantId, c.wo_id, c.step_id));
    await sql`
      with ins as (
        insert into ext_allocations (id, plant_id, route_id, machine_id, partner_id, qty, after, pallet_wo_id, status)
        values (${"extal-" + c.id}, ${plantId}, ${c.id}, ${c.machine_id}, ${c.partner_id}, ${c.qty}, ${after}, ${c.wo_id}, 'at_supplier')
        on conflict do nothing
        returning id, route_id
      ), upd as (
        update ext_routes r set status = 'routed', routed_by = '', routed_by_name = 'אוטומטי: העבודה כבר אצל הספק', routed_at = now()
        from ins where r.id = ins.route_id and r.status = 'pending_routing' returning r.id
      )
      insert into ext_events (plant_id, route_id, allocation_id, by_id, by_name, action, detail)
      select ${plantId}, ins.route_id, ins.id, '', 'מערכת', 'auto_route',
             ${JSON.stringify({ machine: c.machine_name, partner: c.partner_name ?? "", qty: Number(c.qty), after, defaultAfter: after, overridden: false, reason: "runs already on the supplier's machine" })}::jsonb
      from ins
    `;
  }
}

/**
 * עבודה אצל ספקים (ext_po, הבעלים 9.12.2026): לשלב יש ספק שנבחר — לפקע, או הספק הקבוע של השלב — והוא עם מכונה פעילה בשלב: אין מה לנתב ידנית.
 * יעד אחד לספק הזה בכל הכמות, "נותב" (לא נסרק), וה־after לפי הנתיב. מודול כבוי, או בלי ספק שנבחר — נשאר "ממתין לניתוב" כמו קודם.
 */
async function autoRouteToChosen(sql: Sql, plantId: string, woIds?: string[]): Promise<void> {
  if (!(await extJobOn(sql, plantId))) return;
  const only = JSON.stringify(woIds ?? []);
  const cand = await sql<{ id: string; wo_id: string; step_id: string; center_id: string; qty: number }>`
    select r.id, r.wo_id, r.step_id, r.center_id, r.qty from ext_routes r
    where r.plant_id = ${plantId} and r.status = 'pending_routing'
      and (${only} = '[]' or r.wo_id in (select jsonb_array_elements_text(${only}::jsonb)))
      and not exists (select 1 from ext_allocations a where a.route_id = r.id and a.status <> 'cancelled')
  `;
  for (const c of cand) {
    const m = await extJobMachine(sql, plantId, c.wo_id, c.center_id);
    if (!m) continue;
    const after = defaultAfter(await nextCenterOf(sql, plantId, c.wo_id, c.step_id));
    await sql`
      with ins as (
        insert into ext_allocations (id, plant_id, route_id, machine_id, partner_id, qty, after, pallet_wo_id, status)
        values (${"extal-" + c.id}, ${plantId}, ${c.id}, ${m.machineId}, ${m.partnerId}, ${c.qty}, ${after}, ${c.wo_id}, 'routed')
        on conflict do nothing
        returning id, route_id
      ), upd as (
        update ext_routes r set status = 'routed', routed_by = '', routed_by_name = 'אוטומטי: הספק שנבחר לשלב', routed_at = now()
        from ins where r.id = ins.route_id and r.status = 'pending_routing' returning r.id
      )
      insert into ext_events (plant_id, route_id, allocation_id, by_id, by_name, action, detail)
      select ${plantId}, ins.route_id, ins.id, '', 'מערכת', 'auto_route',
             ${JSON.stringify({ machine: m.machineName, partner: m.partnerName, qty: Number(c.qty), after, defaultAfter: after, overridden: false, reason: "supplier chosen for the stage" })}::jsonb
      from ins
    `;
  }
}

/**
 * ביטול פקע או ביטול שלב (undo) — spec 2.7: ניתוב שנקבע ועוד שום יעד שלו לא נסרק (כולם "routed") והשלב כבר לא פעיל / הפקע בוטלה / ההזמנה בוטלה:
 * הניתוב והיעדים מתבטלים, החתכים חוזרים לפקע, ושורות הטיוטה בהזמנות הרכש יוצאות (הזמנה שאושרה — משימה למשרד). יעד שכבר נסרק (הסחורה אצל הספק) לא נוגעים:
 * היא קיימת פיזית, ומה שקורה איתה נקבע בחזרה / במשרד. הסדר: קודם הניתוב (כשהוא לא "routed" הטריגר לא בודק סכום), ואז היעדים.
 */
async function withdrawExtRoutes(sql: Sql, plantId: string): Promise<void> {
  const dead = await sql<{ id: string; wo_id: string }>`
    select r.id, r.wo_id from ext_routes r
    where r.plant_id = ${plantId} and r.status = 'routed'
      and not exists (select 1 from ext_allocations a where a.route_id = r.id and a.status not in ('routed', 'cancelled'))
      and (
        not exists (select 1 from route_steps s where s.id = r.step_id and s.status in ('active', 'done'))
        or exists (select 1 from work_orders w join orders o on o.id = w.order_id where w.id = r.wo_id and (w.status <> 'released' or o.cancelled_at is not null))
      )
  `;
  for (const r of dead) {
    const links = (
      await sql<{ po_id: string; po_line_id: string; wo_no: string }>`
        select a.po_id, a.po_line_id, w.wo_no from ext_allocations a join work_orders w on w.id = a.pallet_wo_id
        where a.route_id = ${r.id} and a.status = 'routed' and a.po_line_id is not null and a.po_id is not null
      `
    ).map((l) => ({ poId: l.po_id, lineId: l.po_line_id, woNo: l.wo_no }));
    const was = await sql<{ id: string }>`update ext_routes set status = 'cancelled' where id = ${r.id} and status = 'routed' returning id`;
    if (!was[0]) continue;
    await mergeBackCuts(sql, { plantId, userId: "system" }, { id: r.id, wo_id: r.wo_id });
    await sql`update ext_allocations set status = 'cancelled', updated_at = now() where route_id = ${r.id} and status = 'routed'`;
    await sql`insert into ext_events (plant_id, route_id, allocation_id, by_id, by_name, action, detail) values (${plantId}, ${r.id}, null, '', 'מערכת', 'withdrawn', ${JSON.stringify({ reason: "job cancelled or the step was undone" })}::jsonb)`;
    await extPoSync(plantId, r.id, links);
  }
}

async function destinationsOf(sql: Sql, plantId: string, centerId: string): Promise<ExtDestination[]> {
  return (
    await sql<{ id: string; name: string; partner_id: string; partner_name: string | null }>`
      select m.id, m.name, coalesce(m.partner_id, '') as partner_id, p.name as partner_name
      from machines m left join partners p on p.id = m.partner_id and p.plant_id = m.plant_id
      where m.plant_id = ${plantId} and m.center_id = ${centerId} and m.active
      order by (coalesce(m.partner_id, '') = '') desc, m.name
    `
  ).map((m) => ({ machineId: m.id, name: m.name, partnerId: m.partner_id, partnerName: m.partner_name ?? "" }));
}

export async function listExtSectionCore(sql: Sql, plantId: string): Promise<ExtSection> {
  if (!(await extSchemaReady(sql))) return { rows: [], pending: 0, routed: 0 };
  await ensureExtRoutes(sql, plantId);
  const rows = await sql<{
    id: string; wo_id: string; step_id: string; wo_no: string; center_id: string; qty: number; status: ExtRouteStatus; created_at: string;
    customer: string; order_no: string; item_code: string; description: string;
  }>`
    select r.id, r.wo_id, r.step_id, w.wo_no, r.center_id, r.qty, r.status, r.created_at::text as created_at,
           o.customer, o.order_no, coalesce(nullif(w.comb_code, ''), o.item_code) as item_code, o.description
    from ext_routes r join work_orders w on w.id = r.wo_id join orders o on o.id = w.order_id
    where r.plant_id = ${plantId} and r.status in ('pending_routing', 'routed')
    order by (r.status = 'pending_routing') desc, r.created_at, w.wo_no
  `;
  if (!rows.length) return { rows: [], pending: 0, routed: 0 };
  const ids = JSON.stringify(rows.map((r) => r.id));
  const allocs = await sql<{ id: string; route_id: string; machine_id: string; machine_name: string; partner_id: string; partner_name: string | null; qty: number; status: ExtAllocStatus; after: ExtAfter; pallet_no: string | null; returned_qty: number; po_id: string | null; shipment_id: string | null }>`
    select a.id, a.route_id, a.machine_id, coalesce(m.name, '') as machine_name, a.partner_id, p.name as partner_name, a.qty, a.status, a.after, pw.wo_no as pallet_no, a.returned_qty, a.po_id, a.shipment_id
    from ext_allocations a left join machines m on m.id = a.machine_id left join partners p on p.id = nullif(a.partner_id, '') and p.plant_id = a.plant_id
    left join work_orders pw on pw.id = a.pallet_wo_id
    where a.route_id in (select jsonb_array_elements_text(${ids}::jsonb)) and a.status <> 'cancelled'
    order by a.created_at, a.id
  `;
  // מצב הזמנות הרכש: מהמודול (הוא היחיד שיודע על הטבלאות שלו), ורק כשהוא דולק
  const poIds = [...new Set(allocs.map((a) => a.po_id).filter((x): x is string => Boolean(x)))];
  const pos: Map<string, ExtPoView> = await extPoStates(sql, plantId, poIds);
  const dest = new Map<string, ExtDestination[]>();
  for (const c of new Set(rows.map((r) => r.center_id))) dest.set(c, await destinationsOf(sql, plantId, c));
  const now = Date.now();
  const next = new Map<string, string | null>();
  for (const r of rows) next.set(r.id, await nextCenterOf(sql, plantId, r.wo_id, r.step_id));
  const out: ExtRow[] = rows.map((r) => {
    const mine = allocs.filter((a) => a.route_id === r.id).map((a) => ({ id: a.id, machineId: a.machine_id, machineName: a.machine_name, partnerId: a.partner_id, partnerName: a.partner_name ?? "", qty: Number(a.qty), status: a.status, after: a.after, palletWoNo: a.pallet_no ?? "", returnedQty: Number(a.returned_qty), po: a.po_id ? (pos.get(a.po_id) ?? null) : null, shipmentId: a.shipment_id ?? "" }));
    return {
      routeId: r.id,
      woId: r.wo_id,
      woNo: r.wo_no,
      centerId: r.center_id,
      customer: r.customer,
      orderNo: r.order_no,
      itemCode: r.item_code,
      description: r.description,
      qty: Number(r.qty),
      status: r.status,
      waitingDays: Math.max(0, Math.floor((now - Date.parse(r.created_at)) / 86_400_000)),
      allocations: mine,
      canRoute: r.status === "pending_routing" || canReroute(mine.map((a) => a.status)),
      defaultAfter: defaultAfter(next.get(r.id)),
      nextCenterId: next.get(r.id) ?? "",
      destinations: dest.get(r.center_id) ?? [],
    };
  });
  return { rows: out, pending: out.filter((r) => r.status === "pending_routing").length, routed: out.filter((r) => r.status === "routed").length };
}

/** מי רואה את הסקשן: מנהל ייצור, אדמיניסטרציה (קריאה בלבד) ובעלים */
function seesExt(member: Member): boolean {
  return member.role === "manager" && hasRole(member, "production", "admin");
}

export const listExtSection = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<ExtSection>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      if (!seesExt(member)) throw new MesError("הפעולה הזו לא בתפקיד שלך");
      const section = await listExtSectionCore(await getSql(), member.plantId);
      // אדמיניסטרציה רואה בלבד
      return hasRole(member, "production") ? section : { ...section, rows: section.rows.map((r) => ({ ...r, canRoute: false })) };
    });
  });

/** המספרים לכרטיס בדף הבית של מנהל הייצור: ממתין לניתוב / נותב וממתין לסריקה */
export async function extStats(sql: Sql, plantId: string): Promise<{ enabled: boolean; pending: number; routed: number; atSuppliers: number; partial: number; oldest: { woNo: string; customer: string; qty: number; days: number }[] }> {
  if (!(await outsourceCenters(sql, plantId)).length) return { enabled: false, pending: 0, routed: 0, atSuppliers: 0, partial: 0, oldest: [] };
  await ensureExtRoutes(sql, plantId);
  const c = (await sql<{ pending: number; routed: number }>`
    select count(*) filter (where status = 'pending_routing')::int as pending, count(*) filter (where status = 'routed')::int as routed
    from ext_routes where plant_id = ${plantId} and status in ('pending_routing', 'routed')
  `)[0];
  const at = (await sql<{ at: number; partial: number }>`
    select count(*) filter (where status in ('shipped_to_supplier', 'at_supplier', 'returned'))::int as at, count(*) filter (where status = 'returned' and returned_qty < qty)::int as partial
    from ext_allocations where plant_id = ${plantId} and partner_id <> ''
  `)[0];
  const oldest = await sql<{ wo_no: string; customer: string; qty: number; created_at: string }>`
    select w.wo_no, o.customer, r.qty, r.created_at::text as created_at from ext_routes r join work_orders w on w.id = r.wo_id join orders o on o.id = w.order_id
    where r.plant_id = ${plantId} and r.status = 'pending_routing' order by r.created_at limit 3
  `;
  return { enabled: true, pending: Number(c?.pending ?? 0), routed: Number(c?.routed ?? 0), atSuppliers: Number(at?.at ?? 0), partial: Number(at?.partial ?? 0), oldest: oldest.map((o) => ({ woNo: o.wo_no, customer: o.customer, qty: Number(o.qty), days: Math.max(0, Math.floor((Date.now() - Date.parse(o.created_at)) / 86_400_000)) })) };
}

/* ───────────── ניתוב ───────────── */

/** after: חסר = ברירת המחדל של הנתיב (defaultAfter); ערך מפורש = החלטה של מנהל הייצור לאותו יעד */
export type RouteInput = { routeId: string; allocations: { machineId: string; qty: number; after?: ExtAfter }[] };

async function ev(sql: Sql, member: Member, routeId: string, allocationId: string | null, action: string, detail: Record<string, unknown>) {
  await sql`insert into ext_events (plant_id, route_id, allocation_id, by_id, by_name, action, detail) values (${member.plantId}, ${routeId}, ${allocationId}, ${member.userId}, ${member.displayName}, ${action}, ${JSON.stringify(detail)}::jsonb)`;
}

type Wo = { id: string; wo_no: string; order_id: string; qty: number; boxed_here: number; gross_qty: number; job_type: string; comb_code: string; sheet_cut: number | null; cut_step_id: string | null; after_route: string | null; status: string };

/** מחזיר לפקע את המשטחים־הבנים שנחתכו בניתוב קודם (ניתוב מחדש) */
async function mergeBackCuts(sql: Sql, member: { plantId: string; userId: string }, route: { id: string; wo_id: string }) {
  const kids = await sql<{ id: string; pallet_wo_id: string }>`
    select a.id, a.pallet_wo_id from ext_allocations a where a.route_id = ${route.id} and a.plant_id = ${member.plantId} and a.status <> 'cancelled' and a.pallet_wo_id is not null and a.pallet_wo_id <> ${route.wo_id}
  `;
  for (const k of kids) {
    const child = (await sql<{ qty: number; boxed_here: number; wo_no: string }>`select qty, boxed_here, wo_no from work_orders where id = ${k.pallet_wo_id} and plant_id = ${member.plantId} for update`)[0];
    if (!child) continue;
    await sql`update work_orders set qty = qty + ${Number(child.qty)}, boxed_here = boxed_here + ${Number(child.boxed_here)} where id = ${route.wo_id} and plant_id = ${member.plantId}`;
    await sql`update work_orders set qty = 0, boxed_here = 0, status = 'cancelled' where id = ${k.pallet_wo_id} and plant_id = ${member.plantId}`;
    await sql`update route_steps set status = 'done'
      where work_order_id = ${k.pallet_wo_id} and work_order_id in (select id from work_orders where plant_id = ${member.plantId}) and status in ('active', 'pending')`;
    await sql`delete from pallets where dest_wo_id = ${k.pallet_wo_id} and plant_id = ${member.plantId} and kind = 'split' and source_wo_id = ${route.wo_id} and from_center = to_center`;
    await sql`insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot) values (${crypto.randomUUID()}, ${member.plantId}, ${route.wo_id}, 'ext', ${`ניתוב מחדש: ${child.wo_no} חזר לפקע`}, ${member.userId}, '{}')`;
  }
}

/** משטח־בן שנשאר באותו שלב (הצעדים של האב מועתקים, הפעיל נשאר פעיל) — כמו חיתוך קרטונים בסריקה, אבל בלי לעבור לשלב אחר */
async function cutChild(sql: Sql, member: Member, parent: Wo, centerId: string, take: number): Promise<{ id: string; woNo: string }> {
  const kids = await sql<{ wo_no: string }>`select wo_no from work_orders where plant_id = ${member.plantId} and wo_no like ${`${parent.wo_no}/%`}`;
  const childNo = (no: string) => (no.startsWith(parent.wo_no + "/") ? no.slice(parent.wo_no.length + 1) : "");
  const n = Math.max(0, ...kids.map((k) => (/^[0-9]+$/.test(childNo(k.wo_no)) ? Number(childNo(k.wo_no)) : 0))) + 1;
  const cutNo = `${parent.wo_no}/${n}`;
  const cutId = crypto.randomUUID();
  const fromBoxed = Math.min(Math.max(0, Number(parent.boxed_here)), take);
  await sql`update work_orders set qty = qty - ${take - fromBoxed}, boxed_here = boxed_here - ${fromBoxed} where id = ${parent.id} and plant_id = ${member.plantId}`;
  await sql`
    insert into work_orders (id, plant_id, wo_no, order_id, qty, gross_qty, job_type, linked, status, created_by, sheet_ups, comb_code, qty_in_sheets, sheet_cut, cut_step_id, after_route)
    values (${cutId}, ${member.plantId}, ${cutNo}, ${parent.order_id}, ${take - fromBoxed}, ${take}, ${parent.job_type}, ${parent.wo_no}, 'released', ${member.userId}, 0, ${parent.comb_code}, false, ${parent.sheet_cut}, ${parent.cut_step_id}, ${parent.after_route ?? ""})
  `;
  if (fromBoxed) await sql`update work_orders set boxed_here = ${fromBoxed} where id = ${cutId}`;
  await sql`
    insert into route_steps (id, work_order_id, seq, center_id, status, queue_pos, split, rework, cut_mult)
    select ${"x"} || gen_random_uuid()::text, ${cutId}, seq, center_id, status, null, split, rework, cut_mult from route_steps where work_order_id = ${parent.id}
  `;
  const info = (await sql<{ customer: string; order_no: string; item_code: string; description: string }>`select customer, order_no, item_code, description from orders where id = ${parent.order_id}`)[0];
  await sql`
    insert into pallets (id, plant_id, source_wo_id, dest_wo_id, pallet_no, qty, from_center, to_center, kind, copies, with_logo, operator_name, machine_name, printer_name, customer, order_no, item_code, description, wo_no, dest_wo_no, own_qty)
    values (${crypto.randomUUID()}, ${member.plantId}, ${parent.id}, ${cutId}, ${String(n)}, ${take}, ${centerId}, ${centerId}, 'split', 0, false, ${member.displayName}, '', '', ${info?.customer ?? ""}, ${info?.order_no ?? ""}, ${info?.item_code ?? ""}, ${info?.description ?? ""}, ${parent.wo_no}, ${cutNo}, 0)
  `;
  return { id: cutId, woNo: cutNo };
}

type PoLink = { poId: string; lineId: string; woNo: string };

/**
 * הזמנת הרכש של יעדי הספקים (P3), אחרי שהניתוב נשמר, מחוץ לטרנזקציה, ולא זורק (תקלה ברכש לא עוצרת ניתוב): קודם משחררים שורות של יעדים שבוטלו (ניתוב מחדש),
 * ואז לכל יעד ספק בלי שורה נפתחת שורה בטיוטת הספק (subcontractLineFor). הטיוטה אף פעם לא מאושרת ולא נשלחת לחשבשבת כאן — אדם מאשר ב־/purchasing.
 * מודול הרכש כבוי: כלום, והניתוב עובד.
 */
export async function extPoSync(plantId: string, routeId: string, released: PoLink[]): Promise<void> {
  try {
    const sql = await getSql();
    const sub = await extSubcontract(sql, plantId);
    if (sub) for (const r of released) await sub.releaseSubcontractLine(sql, plantId, { orderId: r.poId, lineId: r.lineId, woNo: r.woNo });
    // עבודה אצל ספקים (ext_po): הזמנה אחת לפקע וספק, עם כל השלבים שלו — במקום שורה לכל יעד בטיוטת הספק
    if (await extJobOn(sql, plantId)) {
      const wo = (await sql<{ wo_id: string }>`select wo_id from ext_routes where id = ${routeId} and plant_id = ${plantId}`)[0];
      if (wo) await extJobSync(plantId, wo.wo_id, sql);
      return;
    }
    if (!sub) return;
    const route = (await sql<{ center_id: string }>`select center_id from ext_routes where id = ${routeId} and plant_id = ${plantId}`)[0];
    if (!route) return;
    const allocs = await sql<{ id: string; partner_id: string; qty: number; pallet_wo_id: string }>`
      select id, partner_id, qty, pallet_wo_id from ext_allocations where route_id = ${routeId} and status <> 'cancelled' and partner_id <> '' and po_line_id is null and pallet_wo_id is not null
    `;
    for (const a of allocs) {
      const step = (await sql<{ id: string }>`select id from route_steps where work_order_id = ${a.pallet_wo_id} and center_id = ${route.center_id} and status = 'active' order by seq limit 1`)[0];
      if (!step) continue;
      const res = await sub.subcontractLineFor(sql, plantId, { woId: a.pallet_wo_id, stepId: step.id, centerId: route.center_id, partnerId: a.partner_id, qty: Number(a.qty) });
      if (res.orderId && res.lineId) await sql`update ext_allocations set po_id = ${res.orderId}, po_line_id = ${res.lineId}, updated_at = now() where id = ${a.id}`;
    }
  } catch (e) {
    console.error("[ext-po]", e instanceof Error ? e.message : e);
  }
}

export async function routeExtCore(member: Member, data: RouteInput): Promise<{ routeId: string; allocations: number; cuts: string[] }> {
  requireRole(member, "production");
  const released: PoLink[] = [];
  const result = await withTransaction(async (sql) => {
    const route = (await sql<{ id: string; wo_id: string; step_id: string; center_id: string; qty: number; status: ExtRouteStatus }>`
      select id, wo_id, step_id, center_id, qty, status from ext_routes where id = ${data.routeId} and plant_id = ${member.plantId} for update
    `)[0];
    if (!route) throw new MesError("הניתוב לא נמצא");
    if (route.status !== "pending_routing" && route.status !== "routed") throw new MesError("הניתוב כבר נסגר");
    const old = await sql<{ id: string; status: ExtAllocStatus }>`select id, status from ext_allocations where route_id = ${route.id} and status <> 'cancelled'`;
    if (route.status === "routed" && !canReroute(old.map((a) => a.status))) throw new MesError("אי אפשר לנתב מחדש: חלק מהכמות כבר נסרק למשלוח לספק");
    const step = (await sql<{ status: string }>`select status from route_steps where id = ${route.step_id}`)[0];
    if (!step || step.status !== "active") throw new MesError("הפקע כבר לא בשלב הזה");
    // ניתוב מחדש: קודם מחזירים את החתכים הקודמים לפקע, ואז הכמות הכוללת היא מה שיש בה
    if (route.status === "routed") {
      const linked = await sql<{ po_id: string; po_line_id: string; wo_no: string | null }>`
        select a.po_id, a.po_line_id, w.wo_no from ext_allocations a left join work_orders w on w.id = a.pallet_wo_id where a.route_id = ${route.id} and a.status <> 'cancelled' and a.po_line_id is not null
      `;
      for (const l of linked) released.push({ poId: l.po_id, lineId: l.po_line_id, woNo: l.wo_no ?? "" });
      await mergeBackCuts(sql, member, route);
      await sql`update ext_allocations set status = 'cancelled', updated_at = now() where route_id = ${route.id} and status <> 'cancelled'`;
    }
    const wo = (await sql<Wo>`
      select id, wo_no, order_id, qty, boxed_here, gross_qty, job_type, comb_code, sheet_cut, cut_step_id, after_route, status from work_orders where id = ${route.wo_id} for update
    `)[0];
    if (!wo || wo.status !== "released") throw new MesError("הפקע לא משוחררת לרצפה");
    const total = Number(wo.qty) + Number(wo.boxed_here);
    const routeDefault = defaultAfter(await nextCenterOf(sql, member.plantId, wo.id, route.step_id));
    // יעד במפעל: אין "אחרי הספק" — תמיד "return" (נשאר אצלנו). יעד של ספק: מה שנבחר, ובלי בחירה — ברירת המחדל של הנתיב
    const allocs: ExtAlloc[] = data.allocations.map((a) => ({ machineId: a.machineId, qty: Math.round(a.qty) === a.qty ? a.qty : NaN, after: a.after === "direct" || a.after === "return" ? a.after : routeDefault }));
    const bad = checkSplit(total, allocs);
    if (bad) {
      const text = { empty: "לא נבחר יעד", int: "הכמות לכל יעד היא מספר שלם וחיובי", dup: "אותו יעד פעמיים", sum: bad.remainder > 0 ? `חסרות ${bad.remainder.toLocaleString("he-IL")} יח׳ בניתוב` : `יש ${(-bad.remainder).toLocaleString("he-IL")} יח׳ יותר מהכמות` }[bad.code];
      throw new MesError(`${text} (הכמות בפקע: ${total.toLocaleString("he-IL")})`);
    }
    const dests = await destinationsOf(sql, member.plantId, route.center_id);
    const destOf = new Map(dests.map((d) => [d.machineId, d]));
    for (const a of allocs) if (!destOf.has(a.machineId)) throw new MesError("יעד לא תקין: המכונה לא פעילה בשלב הזה");
    for (const a of allocs) if (!destOf.get(a.machineId)!.partnerId) a.after = "return";
    const before = await captureSnap(member.plantId, wo.id, sql);
    const plan = planSplit(allocs);
    const cuts: string[] = [];
    const made: string[] = [];
    for (let i = 0; i < allocs.length; i++) {
      const a = allocs[i]!;
      const d = destOf.get(a.machineId)!;
      let palletId = wo.id;
      if (plan.cut.includes(i)) {
        const child = await cutChild(sql, member, wo, route.center_id, a.qty);
        palletId = child.id;
        cuts.push(child.woNo);
      }
      const id = crypto.randomUUID();
      made.push(id);
      await sql`
        insert into ext_allocations (id, plant_id, route_id, machine_id, partner_id, qty, after, pallet_wo_id)
        values (${id}, ${member.plantId}, ${route.id}, ${a.machineId}, ${d.partnerId}, ${a.qty}, ${a.after ?? routeDefault}, ${palletId})
      `;
      await ev(sql, member, route.id, id, route.status === "routed" ? "reroute" : "route", { machine: d.name, partner: d.partnerName, qty: a.qty, after: a.after, defaultAfter: routeDefault, overridden: Boolean(d.partnerId) && a.after !== routeDefault, pallet: palletId === wo.id ? wo.wo_no : cuts.at(-1) });
    }
    await sql`update ext_routes set status = 'routed', qty = ${total}, routed_by = ${member.userId}, routed_by_name = ${member.displayName}, routed_at = now() where id = ${route.id}`;
    const summary = `נותב: ${allocs.map((a) => `${destOf.get(a.machineId)!.partnerName || destOf.get(a.machineId)!.name || "המפעל"} ${a.qty.toLocaleString("he-IL")}${destOf.get(a.machineId)!.partnerId && a.after === "direct" ? " (ישר ללקוח)" : ""}`).join(" · ")}${cuts.length ? ` (נחתכו ${cuts.join(", ")})` : ""}`;
    await sql`insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot) values (${crypto.randomUUID()}, ${member.plantId}, ${wo.id}, 'ext', ${summary.slice(0, 400)}, ${member.userId}, ${JSON.stringify(before)})`;
    return { routeId: route.id, allocations: made.length, cuts };
  });
  await extPoSync(member.plantId, result.routeId, released);
  return result;
}

export const routeExt = createServerFn({ method: "POST" })
  .validator((input: unknown): RouteInput => {
    const o = obj(input);
    const list = Array.isArray(o.allocations) ? o.allocations : [];
    return {
      routeId: str(o.routeId, 80),
      allocations: list.slice(0, 20).map((a) => {
        const r = obj(a);
        return { machineId: str(r.machineId, 80), qty: Number(r.qty), after: (r.after === "direct" ? "direct" : r.after === "return" ? "return" : undefined) as ExtAfter | undefined };
      }),
    };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ routeId: string; allocations: number; cuts: string[] }>> => {
    return settle(async () => routeExtCore(await requireMember(context.userId), data));
  });

/** לשונית "לספק חיצוני" ב־/ship: האם יש שלב כזה במפעל, וכמה ממתינים */
export const extSummary = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<{ enabled: boolean; pending: number; routed: number }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      if (!seesExt(member)) return { enabled: false, pending: 0, routed: 0 };
      const s = await extStats(await getSql(), member.plantId);
      return { enabled: s.enabled, pending: s.pending, routed: s.routed };
    });
  });

/* ───────────── הסריקה למשלוח לספק (P2) ───────────── */

/** מה הסריקה במחסן עונה על משטח בשלב ספק חיצוני: עבר לספק, או סירוב בקוד קבוע (המסך מתרגם) */
export type ExtScanReply =
  | { kind: "ext"; woNo: string; partnerName: string; already: boolean; /** מצב הזמנת הרכש: "" עד P3 */ poState: "" | "draft" | "approved" }
  | {
      kind: "extRefused";
      code: "unrouted" | "inhouse" | "direct" | "wrongsupplier";
      woNo: string;
      /** "direct": איפה הספק כבר טיפל במשטח (בעלים 26.11) */ where?: ExtHandled["where"];
      ref?: string;
    };

/**
 * משטח שנותב לספק ועומד במחסן: הסריקה מעבירה אותו ל"נשלח לספק" — מכאן הוא בתור של הספק שנבחר ורק שלו. אין טיוטת תעודה ואין תעודת משלוח.
 * בטרנזקציה אחת (נעילת היעד): סטטוס, מי ומתי סרק, יומן, תנועה בפקע ומיקום להצגה. סריקה חוזרת — אותה תשובה, בלי שגיאה.
 * null = המשטח לא בניתוב של ספק חיצוני: הסריקה ממשיכה כרגיל. משתמש של ספק אף פעם לא מוציא משטח לעצמו.
 */
export async function extScanOut(member: Member, wo: { id: string; wo_no: string }): Promise<ExtScanReply | null> {
  if (member.partnerId) return null;
  const sql = await getSql();
  // לפני 0300 (או אם הסכמה חסרה) הענף הזה מדלג — /ship-scan לא נשבר אף פעם
  if (!(await extSchemaReady(sql))) return null;
  const a = (
    await sql<{ id: string; status: ExtAllocStatus; partner_id: string; partner_name: string | null }>`
      select a.id, a.status, a.partner_id, p.name as partner_name from ext_allocations a left join partners p on p.id = nullif(a.partner_id, '') and p.plant_id = a.plant_id
      where a.plant_id = ${member.plantId} and a.pallet_wo_id = ${wo.id} and a.status <> 'cancelled' and a.status <> 'done' order by a.created_at desc limit 1
    `
  )[0];
  if (!a) {
    const pending = await sql<{ x: number }>`select 1 as x from ext_routes where plant_id = ${member.plantId} and wo_id = ${wo.id} and status = 'pending_routing'`;
    return pending.length ? { kind: "extRefused", code: "unrouted", woNo: wo.wo_no } : null;
  }
  if (!a.partner_id) return { kind: "extRefused", code: "inhouse", woNo: wo.wo_no };
  const partnerName = a.partner_name ?? "";
  // רק "נשלח לספק" ו"אצל הספק" נחשבים "כבר נשלח". חזר / התקבל — עבר הלאה, הסריקה ממשיכה כרגיל (משלוח ללקוח וכו')
  if (a.status === "returned" || a.status === "received") return null;
  if (a.status !== "routed") return { kind: "ext", woNo: wo.wo_no, partnerName, already: true, poState: "" };
  return withTransaction(async (tx) => {
    const lock = (await tx<{ id: string; status: ExtAllocStatus; route_id: string }>`select id, status, route_id from ext_allocations where id = ${a.id} for update`)[0];
    if (!lock || lock.status !== "routed") return { kind: "ext" as const, woNo: wo.wo_no, partnerName, already: true, poState: "" as const };
    const snap = await captureSnap(member.plantId, wo.id, tx);
    await tx`update ext_allocations set status = 'shipped_to_supplier', scanned_by_name = ${member.displayName}, scanned_at = now(), updated_at = now() where id = ${a.id}`;
    await tx`update work_orders set fg_location = ${`ספק: ${partnerName}`.slice(0, 80)} where id = ${wo.id} and plant_id = ${member.plantId}`;
    await ev(tx, member, lock.route_id, a.id, "scan_out", { pallet: wo.wo_no, partner: partnerName });
    await tx`insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot) values (${crypto.randomUUID()}, ${member.plantId}, ${wo.id}, 'ext', ${`נשלח לספק ${partnerName} (סריקה במחסן)`}, ${member.userId}, ${JSON.stringify(snap)})`;
    return { kind: "ext" as const, woNo: wo.wo_no, partnerName, already: false, poState: "" as const };
  });
}

/** הספק התחיל לעבוד על משטח שנותב אליו (נסרק במחסן או לא): "אצל הספק", ומכאן הניתוב נעול (נקרא מ־startSetup) */
export async function extArrived(sql: Sql, plantId: string, woId: string, who: { userId: string; displayName: string }): Promise<void> {
  const rows = await sql<{ id: string; route_id: string }>`
    update ext_allocations set status = 'at_supplier', updated_at = now()
    where plant_id = ${plantId} and pallet_wo_id = ${woId} and status in ('routed', 'shipped_to_supplier') and partner_id <> ''
    returning id, route_id
  `;
  for (const r of rows) await sql`insert into ext_events (plant_id, route_id, allocation_id, by_id, by_name, action, detail) values (${plantId}, ${r.route_id}, ${r.id}, ${who.userId}, ${who.displayName}, 'arrive', '{}'::jsonb)`;
}

/* ───────────── חזרה מהספק (P3) ───────────── */

export type ExtReturnReply = { kind: "extReturn"; woNo: string; partnerName: string; qty: number; returned: number; of: number; done: boolean; already: boolean };
/** משטח של יעד "ישר ללקוח" שנסרק אצלנו ולא נרשם אצל הספק: נשאר במפעל (בעלים 26.11). הסריקה ממשיכה כרגיל, וזו ההודעה שמצורפת לה */
export type ExtKept = { woNo: string; partnerName: string; qty: number };

/** איפה הספק כבר טיפל במשטח פלט: בתעודה שלו, בסריקה שלו, ביומן הספק, או שהשלט שלו יצא בידי משתמש של הספק */
export type ExtHandled = { where: "note" | "scan" | "event" | "sign"; ref: string };

/**
 * רישום של הספק על משטח הפלט הזה (בעלים 26.11: "אם נסרק משטח (שעוד לא נסרק במקום אחר) במפעל ע״י עובדי המפעל, אתה מסיק מכך שכמות זו לא נשלחה לספק").
 * לפי המשטח, לא לפי היעד: "arrive" ומשאית לספק (ext_shipments) הם של היעד כולו — הספק קיבל את החלק שלו; בדיוק במקרה של הבעלים רק חלק עבר.
 * null = אין רישום של הספק: המשטח אצלנו.
 */
export async function supplierHandled(sql: Sql, plantId: string, partnerId: string, pallet: { id: string; wo_no: string; operator: string }): Promise<ExtHandled | null> {
  const note = (await sql<{ doc_no: string }>`
    select d.doc_no from delivery_pallets dp join deliveries d on d.id = dp.delivery_id
    where dp.wo_id = ${pallet.id} and d.plant_id = ${plantId} and d.partner_id <> '' and d.status <> 'cancelled' order by d.created_at desc limit 1
  `)[0];
  if (note) return { where: "note", ref: note.doc_no };
  const scan = (await sql<{ user_name: string }>`
    select s.user_name from ship_scan_pallets sp join ship_scans s on s.id = sp.scan_id where sp.wo_id = ${pallet.id} and s.plant_id = ${plantId} and s.partner_id <> '' limit 1
  `)[0];
  if (scan) return { where: "scan", ref: scan.user_name };
  const event = (await sql<{ by_name: string }>`
    select e.by_name from ext_events e join members m on m.user_id = e.by_id and m.plant_id = e.plant_id
    where e.plant_id = ${plantId} and e.detail->>'pallet' = ${pallet.wo_no} and m.partner_id <> '' limit 1
  `)[0];
  if (event) return { where: "event", ref: event.by_name };
  if (pallet.operator) {
    const sign = await sql<{ x: number }>`select 1 as x from members where plant_id = ${plantId} and partner_id = ${partnerId} and display_name = ${pallet.operator} limit 1`;
    if (sign[0]) return { where: "sign", ref: pallet.operator };
  }
  return null;
}

/**
 * הפונקציה האחת שמורידה כמות מיעד של ספק ומחזירה אותה למפעל (בעלים 26.11). קוראים לה: הסריקה במחסן (extReturnScan, משטח שנשאר אצלנו),
 * ותיקון הניתוב מהאתר (PR 2). בטרנזקציה של הקורא: נועלת את היעד (כמו extReturnScan — שתי סריקות נספרות פעם אחת), מורידה את הכמות מהיעד,
 * ורושמת יעד של המפעל באותה כמות (הסכום של הניתוב לא משתנה — ה־trigger במסד בודק), שורה ביומן (ext_events) ותנועה בעברית בכרטיס העבודה: מי, מתי, למה.
 * palletWoId: משטח הפלט שנשאר אצלנו — נקשר ליעד המפעל, ומכאן הוא משטח רגיל (לא "אצל ספק" במלאי, לא בסריקה של הספק). null = אם כבר נספר.
 */
export async function extTakeOffSupplier(
  tx: Sql,
  member: Member,
  t: { allocationId: string; qty: number; palletWoId: string | null; palletWoNo: string; reason: string; action: "kept_in_plant" | "reroute_back"; /** "routed": כמות שעוד צריך לעבוד עליה במפעל (משטח־בן שנחתך). ברירת מחדל "done": משטח פלט מוכן */ status?: "done" | "routed" },
): Promise<{ took: number; partnerName: string; left: number } | null> {
  const a = (
    await tx<{ id: string; route_id: string; qty: number; returned_qty: number; partner_id: string; status: ExtAllocStatus; center_id: string; wo_id: string; partner_name: string | null }>`
      select a.id, a.route_id, a.qty, a.returned_qty, a.partner_id, a.status, r.center_id, r.wo_id,
             (select p.name from partners p where p.id = a.partner_id and p.plant_id = a.plant_id) as partner_name
      from ext_allocations a join ext_routes r on r.id = a.route_id
      where a.id = ${t.allocationId} and a.plant_id = ${member.plantId} for update of a
    `
  )[0];
  if (!a || !a.partner_id || a.status === "cancelled" || a.status === "done") return null;
  if (t.palletWoId) {
    const counted = await tx<{ x: number }>`select 1 as x from ext_allocations where plant_id = ${member.plantId} and pallet_wo_id = ${t.palletWoId} and status <> 'cancelled' limit 1`;
    if (counted[0]) return null;
  }
  const open = Number(a.qty) - Number(a.returned_qty);
  const took = Math.min(Math.floor(t.qty), open);
  if (!(took > 0)) return null;
  const left = Number(a.qty) - took;
  if (left > 0) await tx`update ext_allocations set qty = ${left}, status = ${Number(a.returned_qty) >= left ? "done" : a.status}, updated_at = now() where id = ${a.id}`;
  else await tx`update ext_allocations set status = 'cancelled', updated_at = now() where id = ${a.id}`;
  const home = (await tx<{ id: string }>`select id from machines where plant_id = ${member.plantId} and center_id = ${a.center_id} and coalesce(partner_id, '') = '' and active order by name limit 1`)[0];
  const keptId = crypto.randomUUID();
  await tx`
    insert into ext_allocations (id, plant_id, route_id, machine_id, partner_id, qty, after, pallet_wo_id, status, scanned_by_name, scanned_at)
    values (${keptId}, ${member.plantId}, ${a.route_id}, ${home?.id ?? ""}, '', ${took}, 'return', ${t.palletWoId}, ${t.status ?? "done"}, ${member.displayName}, now())
  `;
  const partnerName = a.partner_name ?? "";
  await ev(tx, member, a.route_id, a.id, t.action, { pallet: t.palletWoNo, qty: took, from: partnerName, left, kept: keptId, reason: t.reason });
  const when = fmtDateTime(new Date());
  const what = t.action === "kept_in_plant" ? `נסרק במפעל בידי ${member.displayName} ב־${when}, ולכן לא נשלח לספק ${partnerName}` : `הוחזר מהספק ${partnerName} למפעל בידי ${member.displayName} ב־${when}`;
  const summary = `${t.palletWoNo ? `משטח ${t.palletWoNo} ` : ""}${what}: ${took.toLocaleString("he-IL")} יח׳ ירדו מהיעד של הספק (נשארו לו ${left.toLocaleString("he-IL")})${t.reason ? ` · ${t.reason}` : ""}`;
  await tx`insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot) values (${crypto.randomUUID()}, ${member.plantId}, ${t.palletWoId ?? a.wo_id}, 'ext', ${summary.slice(0, 400)}, ${member.userId}, '{}')`;
  return { took, partnerName, left };
}

/**
 * משטח שהספק סיים וחזר אלינו: המחסנאי סורק אותו בקבלה (אותו מסך סריקה), והיעד שממנו יצא רושם כמה חזר. כמות חלקית — היעד נשאר פתוח ("חזרו A מתוך B"),
 * וכשהסכום מגיע לכמות — היעד הסתיים (הסריקה היא האישור; אין אישור נפרד). עד הסריקה הזו המשטח "בדרך חזרה": לא בתור של השלב הבא ולא מתחילים בו (extAwaiting).
 * מהסריקה הזו הוא בשלב הבא שלו כרגיל, והסריקה הבאה שלו (למשלוח) היא סריקה רגילה — הקבלה לא חוסמת אותה.
 * null = המשטח לא יצא מיעד של ספק (או כבר התקבל): הסריקה ממשיכה כרגיל. ספק (משתמש של ספק) תמיד ממשיך כרגיל: מה שאינו שלו נדחה שם בהודעה כללית.
 * סירוב עם קוד, ואף פעם לא טיוטת תעודה ללקוח: משטח שיצא ממכונה של ספק אחר; יעד "ישר ללקוח" שהספק כבר טיפל במשטח (where: איפה).
 * יעד "ישר ללקוח" בלי שום רישום של הספק על המשטח (בעלים 26.11): המשטח נשאר במפעל — הכמות יורדת מהיעד של הספק (extTakeOffSupplier)
 * ו־kept חוזר, והסריקה ממשיכה כרגיל לטיוטת תעודה (הספק לא מוציא תעודות — SUPPLIER_ISSUES_OWN_NOTES).
 */
/** המשטח חזר אלינו (הבעלים 7.12): מה הסריקה מורידה מהספק — באותה טרנזקציה שבה המשטח נכנס לטיוטה (extTakeOffSupplier, "reroute_back") */
export type ExtBack = { allocationId: string; qty: number; woNo: string; reason: string };

/** הסיבה ביומן ובתנועה כשמשטח עם שלט של הספק בלבד נסרק במפעל (הבעלים 7.12, 1003481: "Allow scanning at the plant too, without changing the routing") */
export const EXT_BACK_REASON = "נסרק במפעל — חזר מהספק";

export async function extReturnScan(
  member: Member,
  wo: { id: string; wo_no: string; qty: number },
): Promise<ExtReturnReply | { kind: "extKept"; kept: ExtKept } | { kind: "extBack"; back: ExtBack } | Extract<ExtScanReply, { kind: "extRefused" }> | null> {
  if (member.partnerId) return null;
  const sql = await getSql();
  if (!(await extSchemaReady(sql))) return null;
  const a = (
    await sql<{ id: string; route_id: string; qty: number; returned_qty: number; after: ExtAfter; partner_id: string; partner_name: string | null; made: number; operator: string; machine_partner: string | null }>`
      select a.id, a.route_id, a.qty, a.returned_qty, a.after, a.partner_id, p.name as partner_name, pl.qty as made, pl.operator_name as operator,
             (select m.partner_id from machines m where m.plant_id = pl.plant_id and m.name = pl.machine_name and m.center_id = pl.from_center limit 1) as machine_partner
      from pallets pl join ext_allocations a on a.pallet_wo_id = pl.source_wo_id and a.plant_id = pl.plant_id
        join ext_routes r on r.id = a.route_id
        left join partners p on p.id = nullif(a.partner_id, '') and p.plant_id = a.plant_id
      where pl.plant_id = ${member.plantId} and pl.dest_wo_id = ${wo.id} and pl.from_center = r.center_id and a.partner_id <> ''
        and a.status in ('shipped_to_supplier', 'at_supplier', 'returned')
        and not exists (select 1 from ext_allocations x where x.pallet_wo_id = pl.dest_wo_id and x.status <> 'cancelled')
      limit 1
    `
  )[0];
  if (!a) return null;
  // מכונה של ספק אחר — סירוב. מכונה של המפעל (בעלים 26.11, כלל 1): המשטח נעשה אצלנו — נשאר במפעל, כמו "ישר ללקוח" בלי רישום של הספק
  const madeHere = !a.machine_partner;
  if (!madeHere && a.machine_partner !== a.partner_id) return { kind: "extRefused", code: "wrongsupplier", woNo: wo.wo_no };
  const partnerName = a.partner_name ?? "";
  const made = Number(a.made);
  if (a.after === "direct" || madeHere) {
    const handled = await supplierHandled(sql, member.plantId, a.partner_id, { id: wo.id, wo_no: wo.wo_no, operator: a.operator ?? "" });
    // יעד "חוזר אלינו" ומשטח בלי מכונה של ספק שהספק כן טיפל בו: הסירוב של היום (wrongsupplier)
    if (handled && a.after !== "direct") return { kind: "extRefused", code: "wrongsupplier", woNo: wo.wo_no };
    // רק השלט יצא בידי משתמש של הספק — אין לספק תעודה, סריקה או רישום ביומן על המשטח (supplierHandled בודק אותם קודם). הבעלים 7.12, 1003481:
    // המשטח פיזית במפעל ועובד המפעל סורק אותו — נכנס לטיוטה לכל מי שמורשה לסרוק, בלי אישור ובלי תיקון ניתוב. הכמות יורדת מהספק באותה טרנזקציה
    // שבה המשטח נכנס לטיוטה (scanPalletCore), פעם אחת, ונרשמת ביומן. יעד שכבר קטן מכמות המשטח: לוקחים מה שנשאר, לא חוסמים
    if (handled?.where === "sign" && a.after === "direct") return { kind: "extBack", back: { allocationId: a.id, qty: made, woNo: wo.wo_no, reason: EXT_BACK_REASON } };
    if (handled || (SUPPLIER_ISSUES_OWN_NOTES && a.after === "direct")) return { kind: "extRefused", code: "direct", woNo: wo.wo_no, ...(handled ? { where: handled.where, ref: handled.ref } : {}) };
    const took = await withTransaction((tx) => extTakeOffSupplier(tx, member, { allocationId: a.id, qty: made, palletWoId: wo.id, palletWoNo: wo.wo_no, reason: "", action: "kept_in_plant" }));
    // null: סריקה מקבילה כבר רשמה אותו (או שאין מה להוריד) — ממשיכים כרגיל, בלי לספור שוב
    return took ? { kind: "extKept", kept: { woNo: wo.wo_no, partnerName: took.partnerName, qty: took.took } } : null;
  }
  const got = async (q: Sql) => (await q<{ x: number }>`select 1 as x from ext_events where allocation_id = ${a.id} and action = 'return_scan' and detail->>'pallet' = ${wo.wo_no}`).length > 0;
  if (await got(sql)) return null;
  return withTransaction(async (tx) => {
    const lock = (await tx<{ returned_qty: number; qty: number; status: ExtAllocStatus }>`select returned_qty, qty, status from ext_allocations where id = ${a.id} for update`)[0]!;
    if (await got(tx)) return null;
    const returned = Number(lock.returned_qty) + made;
    const done = returned >= Number(lock.qty);
    await tx`update ext_allocations set returned_qty = ${returned}, status = ${done ? "done" : "returned"}, updated_at = now() where id = ${a.id}`;
    await ev(tx, member, a.route_id, a.id, "return_scan", { pallet: wo.wo_no, qty: made, returned, of: Number(lock.qty), done });
    await tx`insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot) values (${crypto.randomUUID()}, ${member.plantId}, ${wo.id}, 'ext', ${`התקבל מהספק ${partnerName}: ${made.toLocaleString("he-IL")} · חזרו ${returned.toLocaleString("he-IL")} מתוך ${Number(lock.qty).toLocaleString("he-IL")}`.slice(0, 400)}, ${member.userId}, '{}')`;
    return { kind: "extReturn" as const, woNo: wo.wo_no, partnerName, qty: made, returned, of: Number(lock.qty), done, already: false };
  });
}

/**
 * משטח שנבחר בטופס התעודה במשרד (/ship?view=new, "משטחים בתעודה"), בתוך הטרנזקציה של יצירת הטיוטה ולפני בדיקת המלאי (הבעלים 9.12, 1003481/3 ו־/4:
 * "הכמות גדולה ממה שיש בפקע"). אותו כלל כמו בסריקה במחסן (extReturnScan): משטח פלט של יעד "ישר ללקוח" (או שנעשה על מכונה של המפעל) שאין עליו
 * תעודה / סריקה / רישום של הספק — הוא אצלנו, והכמות שלו יורדת מהספק כאן, פעם אחת (extTakeOffSupplier). בלי זה הוא נספר "אצל ספק" ב־stockByOrder,
 * לא נכנס ל־ready, והתעודה נחסמה. null = לא משטח כזה (או כבר נספר אצלנו). הספק טיפל במשטח / מכונה של ספק אחר: שגיאה עם הסיבה, כמו בסריקה.
 */
export async function extTakeForNote(tx: Sql, member: Member, wo: { id: string; wo_no: string }): Promise<{ took: number; partnerName: string } | null> {
  if (member.partnerId || !(await extSchemaReady(tx))) return null;
  const a = (
    await tx<{ id: string; after: ExtAfter; partner_id: string; partner_name: string | null; made: number; operator: string; machine_partner: string | null }>`
      select a.id, a.after, a.partner_id, p.name as partner_name, pl.qty as made, pl.operator_name as operator,
             (select m.partner_id from machines m where m.plant_id = pl.plant_id and m.name = pl.machine_name and m.center_id = pl.from_center limit 1) as machine_partner
      from pallets pl join ext_allocations a on a.pallet_wo_id = pl.source_wo_id and a.plant_id = pl.plant_id
        join ext_routes r on r.id = a.route_id
        left join partners p on p.id = nullif(a.partner_id, '') and p.plant_id = a.plant_id
      where pl.plant_id = ${member.plantId} and pl.dest_wo_id = ${wo.id} and pl.from_center = r.center_id and a.partner_id <> ''
        and a.status in ('shipped_to_supplier', 'at_supplier', 'returned')
        and not exists (select 1 from ext_allocations x where x.pallet_wo_id = pl.dest_wo_id and x.status <> 'cancelled')
      limit 1
    `
  )[0];
  if (!a) return null;
  const partnerName = a.partner_name ?? "";
  const madeHere = !a.machine_partner;
  if (!madeHere && a.machine_partner !== a.partner_id) throw new MesError(`משטח ${wo.wo_no} יצא ממכונה של ספק אחר — לבדוק את הניתוב`);
  // יעד "חוזר אלינו" שנעשה אצל הספק: עד סריקת הקבלה הוא בדרך חזרה (extAwaiting). לא משנים כאן
  if (a.after !== "direct" && !madeHere) return null;
  const handled = await supplierHandled(tx, member.plantId, a.partner_id, { id: wo.id, wo_no: wo.wo_no, operator: a.operator ?? "" });
  if (handled && !(handled.where === "sign" && a.after === "direct")) throw new MesError(`משטח ${wo.wo_no} אצל הספק ${partnerName}: הספק כבר טיפל בו (${handled.ref}) — הוא לא יוצא בתעודה שלנו`);
  const took = await extTakeOffSupplier(tx, member, {
    allocationId: a.id,
    qty: Number(a.made),
    palletWoId: wo.id,
    palletWoNo: wo.wo_no,
    reason: handled ? EXT_BACK_REASON : "",
    action: handled ? "reroute_back" : "kept_in_plant",
  });
  return took ? { took: took.took, partnerName: took.partnerName } : null;
}

/** משטח שנשאר במפעל (extTakeOffSupplier): יעד של המפעל קשור אליו. הספק לא סורק אותו ולא עובד עליו */
export async function extKeptPallet(sql: Sql, plantId: string, woId: string): Promise<boolean> {
  if (!(await extSchemaReady(sql))) return false;
  return (await sql<{ x: number }>`select 1 as x from ext_allocations where plant_id = ${plantId} and pallet_wo_id = ${woId} and partner_id = '' and status = 'done' limit 1`).length > 0;
}

/**
 * משטחי פלט של ספק שעוד לא התקבלו בחזרה (יעד "חוזר אלינו", הסחורה אצל הספק או בדרך): "בדרך חזרה". לא בתור של השלב הבא ולא מתחילים בהם, עד סריקת הקבלה.
 * מחזיר רשימה (לא JOIN ב־SQL של התור): לפני 0300 הטבלאות לא קיימות. orderIds: רק של הזמנות אלה (לא חובה)
 */
export async function extAwaiting(sql: Sql, plantId: string): Promise<string[]> {
  if (!(await extSchemaReady(sql))) return [];
  return (
    await sql<{ id: string }>`
      select pl.dest_wo_id as id
      from pallets pl join ext_allocations a on a.pallet_wo_id = pl.source_wo_id and a.plant_id = pl.plant_id
        join ext_routes r on r.id = a.route_id join work_orders dw on dw.id = pl.dest_wo_id
      where pl.plant_id = ${plantId} and pl.from_center = r.center_id and a.partner_id <> '' and a.after = 'return' and a.status in ('shipped_to_supplier', 'at_supplier', 'returned')
        -- משטח־בן שנחתך בניתוב (יש לו יעד משלו) הוא לא פלט של הספק
        and not exists (select 1 from ext_allocations x where x.pallet_wo_id = pl.dest_wo_id and x.status <> 'cancelled')
        and not exists (select 1 from ext_events e where e.allocation_id = a.id and e.action = 'return_scan' and e.detail->>'pallet' = dw.wo_no)
    `
  ).map((r) => r.id);
}

/* ───────────── תיקון ניתוב מהאתר (בעלים 26.11: "חייב שינוי דרך האתר עצמו") ───────────── */

/** למה כמות / משטח קבועים אצל הספק (המסך מתרגם): הספק טיפל במשטח (where), הספק התחיל לעבוד (at_supplier), חזר מהספק (returned) */
export type ExtFixedWhy = ExtHandled["where"] | "at_supplier" | "returned";
export type ExtFixPallet = { woId: string; woNo: string; qty: number; fixed: ExtFixedWhy | ""; ref: string };
export type ExtFixAlloc = { allocationId: string; partnerName: string; qty: number; status: ExtAllocStatus; after: ExtAfter; /** כמות בלי משטח שאפשר להחזיר למפעל */ movableQty: number; qtyFixed: ExtFixedWhy | ""; pallets: ExtFixPallet[] };

/**
 * מה אפשר להחזיר מכל יעד של ספק בניתוב: משטחי פלט שאין עליהם רישום של הספק (אותה בדיקה כמו בסריקה, supplierHandled), וכמות שעוד לא נעשתה
 * כל עוד הספק לא התחיל לעבוד (נשלח לספק, בלי "אצל הספק"). יעד שעוד לא נסרק לספק (routed) — בניתוב מחדש הרגיל (routeExtCore), לא כאן.
 */
export async function extFixInfoCore(sql: Sql, plantId: string, routeId: string): Promise<ExtFixAlloc[]> {
  if (!(await extSchemaReady(sql))) return [];
  const allocs = await sql<{ id: string; qty: number; returned_qty: number; status: ExtAllocStatus; after: ExtAfter; partner_id: string; partner_name: string | null; pallet_wo_id: string | null; center_id: string; left_here: number | null }>`
    select a.id, a.qty, a.returned_qty, a.status, a.after, a.partner_id, p.name as partner_name, a.pallet_wo_id, r.center_id,
           (select w.qty + w.boxed_here from work_orders w where w.id = a.pallet_wo_id) as left_here
    from ext_allocations a join ext_routes r on r.id = a.route_id left join partners p on p.id = a.partner_id and p.plant_id = a.plant_id
    where a.route_id = ${routeId} and a.plant_id = ${plantId} and a.partner_id <> '' and a.status in ('shipped_to_supplier', 'at_supplier', 'returned')
    order by a.created_at, a.id
  `;
  const out: ExtFixAlloc[] = [];
  for (const a of allocs) {
    const rows = a.pallet_wo_id
      ? await sql<{ id: string; wo_no: string; qty: number; operator: string; returned: boolean }>`
          select dw.id, dw.wo_no, pl.qty, pl.operator_name as operator,
                 exists (select 1 from ext_events e where e.allocation_id = ${a.id} and e.action = 'return_scan' and e.detail->>'pallet' = dw.wo_no) as returned
          from pallets pl join work_orders dw on dw.id = pl.dest_wo_id
          where pl.plant_id = ${plantId} and pl.source_wo_id = ${a.pallet_wo_id} and pl.from_center = ${a.center_id} and dw.status <> 'cancelled'
            and not exists (select 1 from ext_allocations x where x.pallet_wo_id = pl.dest_wo_id and x.status <> 'cancelled')
          order by pl.created_at
        `
      : [];
    const pallets: ExtFixPallet[] = [];
    for (const r of rows) {
      const h = r.returned ? { where: "returned" as const, ref: "" } : await supplierHandled(sql, plantId, a.partner_id, { id: r.id, wo_no: r.wo_no, operator: r.operator ?? "" });
      pallets.push({ woId: r.id, woNo: r.wo_no, qty: Number(r.qty), fixed: h?.where ?? "", ref: h?.ref ?? "" });
    }
    const open = Math.max(0, Math.min(Number(a.left_here ?? 0), Number(a.qty) - Number(a.returned_qty) - pallets.reduce((n, p) => n + p.qty, 0)));
    const qtyFixed: ExtFixedWhy | "" = a.status === "shipped_to_supplier" ? "" : a.status === "at_supplier" ? "at_supplier" : "returned";
    out.push({ allocationId: a.id, partnerName: a.partner_name ?? "", qty: Number(a.qty), status: a.status, after: a.after, movableQty: qtyFixed ? 0 : open, qtyFixed, pallets });
  }
  return out;
}

export type ExtFixInput = { routeId: string; allocationId: string; qty: number; palletWoIds: string[]; reason: string };

/** מי מתקן ניתוב: מנהל ייצור, אדמיניסטרציה, בעלים. לא משתמש של ספק ולא בוט */
function requireExtFixer(member: Member) {
  if (member.partnerId || member.userId.startsWith("bot:")) throw new MesError("רק מנהל במפעל מתקן ניתוב");
  requireRole(member, "production", "admin");
}

/**
 * מחזיר למפעל מה שהספק עוד לא טיפל בו: משטחי פלט שנבחרו (כל אחד — extTakeOffSupplier, כמו בסריקה), וכמות בלי משטח (משטח־בן נחתך מהפקע של היעד,
 * נשאר בשלב אצלנו כיעד של המפעל). סיבה חובה: ביומן ובכרטיס העבודה. מה שהספק כבר טיפל בו — סירוב עם הסיבה. הזמנת רכש שאושרה לא משתנה: משימה למשרד.
 */
export async function correctExtRouteCore(member: Member, data: ExtFixInput): Promise<{ moved: number; pallets: string[]; cut: string }> {
  requireExtFixer(member);
  const reason = data.reason.trim();
  if (reason.length < 2) throw new MesError("כתבו למה משנים את הניתוב");
  const qty = Number.isInteger(data.qty) && data.qty > 0 ? data.qty : 0;
  if (!qty && !data.palletWoIds.length) throw new MesError("בחרו כמות או משטחים להחזרה למפעל");
  const sql = await getSql();
  const result = await withTransaction(async (tx) => {
    const lock = (await tx<{ id: string; route_id: string; po_id: string | null; po_line_id: string | null; qty: number }>`
      select id, route_id, po_id, po_line_id, qty from ext_allocations where id = ${data.allocationId} and route_id = ${data.routeId} and plant_id = ${member.plantId} for update
    `)[0];
    if (!lock) throw new MesError("היעד לא נמצא בניתוב");
    const info = (await extFixInfoCore(tx, member.plantId, data.routeId)).find((a) => a.allocationId === lock.id);
    if (!info) throw new MesError("היעד הזה כבר לא אצל ספק — תיקון בניתוב מחדש הרגיל");
    let moved = 0;
    const pallets: string[] = [];
    for (const id of [...new Set(data.palletWoIds)]) {
      const p = info.pallets.find((x) => x.woId === id);
      if (!p) throw new MesError("המשטח לא שייך ליעד הזה (או שכבר הוחזר)");
      if (p.fixed) throw new MesError(`${p.woNo} כבר טופל אצל הספק — לא מחזירים אותו`);
      const took = await extTakeOffSupplier(tx, member, { allocationId: lock.id, qty: p.qty, palletWoId: p.woId, palletWoNo: p.woNo, reason, action: "reroute_back" });
      if (took) {
        moved += took.took;
        pallets.push(p.woNo);
      }
    }
    let cut = "";
    if (qty) {
      if (info.qtyFixed) throw new MesError(info.qtyFixed === "at_supplier" ? "הספק כבר התחיל לעבוד על הכמות — מחזירים רק משטחים שלא טופלו אצלו" : "הכמות כבר חזרה מהספק");
      if (qty > info.movableQty) throw new MesError(`אפשר להחזיר עד ${info.movableQty.toLocaleString("he-IL")} יח׳ מהיעד הזה`);
      const route = (await tx<{ center_id: string }>`select center_id from ext_routes where id = ${lock.route_id}`)[0]!;
      const src = (await tx<{ pallet_wo_id: string }>`select pallet_wo_id from ext_allocations where id = ${lock.id}`)[0]!;
      const wo = (await tx<Wo>`select id, wo_no, order_id, qty, boxed_here, gross_qty, job_type, comb_code, sheet_cut, cut_step_id, after_route, status from work_orders where id = ${src.pallet_wo_id} for update`)[0];
      if (!wo || wo.status !== "released") throw new MesError("הפקע של היעד לא משוחררת לרצפה");
      const child = await cutChild(tx, member, wo, route.center_id, qty);
      const took = await extTakeOffSupplier(tx, member, { allocationId: lock.id, qty, palletWoId: child.id, palletWoNo: child.woNo, reason, action: "reroute_back", status: "routed" });
      if (!took || took.took !== qty) throw new MesError("הכמות השתנתה בינתיים. רעננו ונסו שוב");
      moved += qty;
      cut = child.woNo;
    }
    const after = (await tx<{ qty: number; status: string }>`select qty, status from ext_allocations where id = ${lock.id}`)[0]!;
    return { moved, pallets, cut, po: lock.po_id && lock.po_line_id ? { orderId: lock.po_id, lineId: lock.po_line_id, oldQty: Number(lock.qty), newQty: after.status === "cancelled" ? 0 : Number(after.qty) } : null };
  });
  // הזמנת הרכש (המודול, אם דולק): טיוטה — השורה מתעדכנת; אושרה — לא נוגעים, משימה למשרד. מחוץ לטרנזקציה, ולא זורק
  if (result.po && result.moved) {
    try {
      const sub = await extSubcontract(sql, member.plantId);
      if (sub && (await sub.subcontractQtyChanged(sql, member.plantId, { ...result.po, woNo: result.cut || result.pallets.join(", "), reason })) === "released") {
        await sql`update ext_allocations set po_id = null, po_line_id = null, updated_at = now() where id = ${data.allocationId}`;
        await extPoSync(member.plantId, data.routeId, []);
      }
    } catch (e) {
      console.error("[ext-po-fix]", e instanceof Error ? e.message : e);
    }
  }
  return { moved: result.moved, pallets: result.pallets, cut: result.cut };
}

export const extFixInfo = createServerFn({ method: "GET" })
  .validator((input: unknown) => ({ routeId: str(obj(input).routeId, 80) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<ExtFixAlloc[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireExtFixer(member);
      return extFixInfoCore(await getSql(), member.plantId, data.routeId);
    });
  });

export const correctExtRoute = createServerFn({ method: "POST" })
  .validator((input: unknown): ExtFixInput => {
    const o = obj(input);
    return {
      routeId: str(o.routeId, 80),
      allocationId: str(o.allocationId, 80),
      qty: Number(o.qty) || 0,
      palletWoIds: (Array.isArray(o.palletWoIds) ? o.palletWoIds : []).slice(0, 100).map((x) => str(x, 80)).filter(Boolean),
      reason: str(o.reason, 300),
    };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ moved: number; pallets: string[]; cut: string }>> => {
    return settle(async () => correctExtRouteCore(await requireMember(context.userId), data));
  });
