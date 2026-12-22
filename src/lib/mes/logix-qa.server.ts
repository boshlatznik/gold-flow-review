/** אישור QA: ההגדרה, האישור, ומצב המשטחים לדוח השריון. הכללים: rules/pallet-qa.ts */
import type { Sql } from "@/lib/db";
import { MesError } from "@/lib/mes/api/core";
import { isQaScope, qaOf, type QaPallet, type QaScope } from "@/lib/mes/rules/pallet-qa";

export async function qaScopeOf(sql: Sql, plantId: string): Promise<QaScope | null> {
  const r = (await sql<{ logix_qa: string | null }>`select logix_qa from truck_settings where plant_id = ${plantId}`)[0];
  return isQaScope(r?.logix_qa) ? r.logix_qa : null;
}

/** אישור למשטח (woId של המשטח). לפי ההגדרה: המשטח עצמו, או כל הפקע שלו */
export async function approveQaCore(sql: Sql, actor: { plantId: string; userId: string; displayName: string }, woId: string): Promise<{ scope: QaScope; subject: string }> {
  const scope = await qaScopeOf(sql, actor.plantId);
  if (!scope) throw new MesError("אין QA במפעל (סידור משלוחים ← הגדרות משאית)");
  const wo = (await sql<{ id: string; order_id: string | null }>`select id, order_id from work_orders where id = ${woId} and plant_id = ${actor.plantId}`)[0];
  if (!wo) throw new MesError("משטח לא נמצא");
  const subject = scope === "pallet" ? wo.id : wo.order_id;
  if (!subject) throw new MesError("למשטח אין פקע");
  await sql`
    insert into logix_qa_approvals (plant_id, scope, subject, approved_by, approved_by_name) values (${actor.plantId}, ${scope}, ${subject}, ${actor.userId}, ${actor.displayName})
    on conflict (plant_id, scope, subject) do nothing
  `;
  return { scope, subject };
}

/** מצב QA לכל משטח (woId → ok/pending/none) */
export async function qaStates(sql: Sql, plantId: string, woIds: string[]): Promise<Map<string, "ok" | "pending" | "none">> {
  const scope = await qaScopeOf(sql, plantId);
  const out = new Map<string, "ok" | "pending" | "none">();
  for (const w of woIds) out.set(w, qaOf(scope, false, false));
  if (!scope || !woIds.length) return out;
  const rows = await sql<{ id: string; ok: boolean }>`
    select w.id,
      exists (select 1 from logix_qa_approvals a where a.plant_id = w.plant_id and a.scope = ${scope} and a.subject = case when ${scope} = 'pallet' then w.id else w.order_id end) as ok
    from work_orders w where w.plant_id = ${plantId} and w.id = any(${woIds}::text[])
  `;
  for (const r of rows) out.set(r.id, qaOf(scope, Boolean(r.ok), Boolean(r.ok)));
  return out;
}

/** המשטחים שממתינים למשלוח (שלב ship פעיל), עם מי אישר ומתי. למסך האישור בלבד: לא משנה שום דבר ולא עוצר שום דבר */
export async function qaWaiting(sql: Sql, plantId: string, scope: QaScope): Promise<QaPallet[]> {
  const rows = await sql<{ id: string; wo_no: string; order_id: string; job_no: string; customer: string; qty: number; by: string | null; at: string | null }>`
    select w.id, w.wo_no, w.order_id, o.job_no, o.customer, (w.qty + w.boxed_here) as qty, a.approved_by_name as by, to_char(a.approved_at at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as at
    from work_orders w
    join orders o on o.id = w.order_id
    left join logix_qa_approvals a on a.plant_id = w.plant_id and a.scope = ${scope} and a.subject = case when ${scope} = 'pallet' then w.id else w.order_id end
    where w.plant_id = ${plantId} and w.status = 'released' and (w.qty + w.boxed_here) > 0
      and exists (select 1 from route_steps s where s.work_order_id = w.id and s.center_id = 'ship' and s.status = 'active')
    order by o.job_no, w.wo_no
    limit 500
  `;
  return rows.map((r) => ({ woId: r.id, woNo: r.wo_no, orderId: r.order_id, jobNo: r.job_no, customer: r.customer, qty: Number(r.qty), by: r.by ?? "", at: r.at ?? "" }));
}
