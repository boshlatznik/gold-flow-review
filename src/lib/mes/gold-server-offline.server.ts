/**
 * GOLD FLOW Server, שלב 18 (offline 7a): GET /api/server/offline — תמונה לקריאה בלבד של מה שהמפעל עובד עליו (rules/gold-server-offline.ts).
 * הטוקן כבר עבר את serverMayCall (מחשב של המפעל, מודול offline דולק): כאן רק התחום של המפעל שלו. ארבע קריאות עם אינדקס, אין כתיבה.
 */
import type { Sql } from "@/lib/db";
import { israelYmd } from "@/lib/mes/rules/dates";
import { OFFLINE_JOBS_MAX, OFFLINE_NOTES_MAX, buildOfflineSnapshot, type JobRow, type NoteLineRow, type NoteRow, type StepRow } from "@/lib/mes/rules/gold-server-offline";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });

export async function handleServerOffline(sql: Sql, claims: { pid: string; kind: string }, now = new Date()): Promise<Response> {
  // ספק לא מגיע לכאן (serverMayCall), וגם לא כאן: אותו כלל פעמיים
  if (claims.kind !== "plant" || !claims.pid) return json({ ok: false, error: "forbidden" }, 403);
  return json(await offlineSnapshot(sql, claims.pid, now));
}

export async function offlineSnapshot(sql: Sql, plantId: string, now = new Date()) {
  const day = israelYmd(now);
  const plant = await sql<{ name: string }>`select name from plants where id = ${plantId}`;
  const stages = await sql<{ id: string; name: string }>`select id, name from plant_stages where plant_id = ${plantId} and active order by col, position, id`;
  const jobs = await sql<JobRow>`
    select w.id, w.wo_no, o.job_no, o.order_no, o.customer, o.item_code, o.description, o.details, w.qty, o.due_date::text as due_date, w.job_type, w.status
    from work_orders w join orders o on o.id = w.order_id
    where w.plant_id = ${plantId} and w.status in ('released', 'held')
    order by o.due_date, w.wo_no
    limit ${OFFLINE_JOBS_MAX + 1}`;
  const ids = jobs.slice(0, OFFLINE_JOBS_MAX).map((j) => j.id);
  const steps = ids.length ? await sql<StepRow>`select work_order_id, seq, center_id, status from route_steps where work_order_id = any(${ids}::text[])` : [];
  const notes = await sql<NoteRow>`
    select d.id, d.doc_no, d.customer, d.ship_address, d.delivery_method, d.status
    from deliveries d
    where d.plant_id = ${plantId} and d.status not in ('draft', 'cancelled')
      and d.doc_date = ${day}::date
    order by d.doc_no
    limit ${OFFLINE_NOTES_MAX + 1}`;
  const noteIds = notes.slice(0, OFFLINE_NOTES_MAX).map((n) => n.id);
  const lines = noteIds.length ? await sql<NoteLineRow>`select delivery_id, job_no, order_no, item_code, description, qty from delivery_lines where delivery_id = any(${noteIds}::text[]) order by delivery_id, id` : [];
  return buildOfflineSnapshot({ at: now, day, plant: plant[0]?.name ?? "", stages, jobs, steps, notes, lines });
}
