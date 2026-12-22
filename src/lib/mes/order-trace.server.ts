/**
 * The owner's order search, read model (approved design "הזמנה אחת, שני יעדים", the owner 4.12 via the CTO). Read only, from the tables that already
 * hold every fact: deliveries (+ pod_*), delivery_pallets + pallet_loads (load scans), truck_planned_jobs (+ readiness, the shared rule in
 * planScan / partsReadiness), pallets (the station that reported the last pallet, who, when), truck_points through trucksLive (GPS, shown apart).
 * The rows themselves are built by rules/order-trace.ts.
 */
import type { Sql } from "@/lib/db";
import { israelYmd } from "@/lib/mes/rules/dates";
import { docLabel } from "@/lib/mes/rules/delivery-status";
import { partsReadiness } from "@/lib/mes/rules/plan-vs-scan";
import type { Gps, LoadScan, Report, TracePart } from "@/lib/mes/rules/order-trace";

export type OrderTraceJob = { orderId: string; jobNo: string; orderNo: string; customer: string; item: string; qty: number; parts: TracePart[] };

const MAX_JOBS = 20;
const iso = (v: string | null | undefined) => (v ? new Date(v).toISOString() : "");

export async function orderTrace(sql: Sql, plantId: string, query: string): Promise<OrderTraceJob[]> {
  const q = query.trim();
  if (!q) return [];
  // the customer's order number, the job number, or a note number (with or without the year prefix)
  const orders = await sql<{ id: string; job_no: string; order_no: string; customer: string; description: string; qty: number }>`
    select o.id, o.job_no, coalesce(o.order_no, '') as order_no, o.customer, coalesce(o.description, '') as description, coalesce(o.qty_ordered, 0)::int as qty
    from orders o
    where o.plant_id = ${plantId}
      and (o.job_no = ${q} or lower(coalesce(o.order_no, '')) = lower(${q})
        or o.id in (select l.order_id from delivery_lines l join deliveries d on d.id = l.delivery_id
                    where d.plant_id = ${plantId} and d.status <> 'cancelled' and (d.doc_no = ${q} or d.doc_no like ${`%/${q}`})))
    order by o.created_at desc
    limit ${MAX_JOBS}
  `;
  if (!orders.length) return [];
  const ids = orders.map((o) => o.id);
  const today = israelYmd();
  const ds = await import("@/lib/mes/dispatch.server");
  const [notes, notePallets, plans, partLoads, reports, cards, jobs, live] = await Promise.all([
    sql<{ id: string; order_id: string; doc_no: string; status: string; delivery_method: string; issued_by_name: string; issued_at: string | null; created_at: string; pod_method: string; pod_name: string; signed_at: string | null; truck: string | null; day: string | null; device_id: string | null }>`
      select distinct on (d.id, l.order_id) d.id, l.order_id, d.doc_no, d.status, d.delivery_method, coalesce(d.issued_by_name, '') as issued_by_name, d.issued_at::text as issued_at,
             d.created_at::text as created_at, coalesce(d.pod_method, '') as pod_method, coalesce(d.pod_name, '') as pod_name,
             coalesce(d.pod_signed_at, d.shipped_at)::text as signed_at, dv.name as truck, a.day::text as day, a.device_id
      from delivery_lines l join deliveries d on d.id = l.delivery_id
      left join lateral (select x.device_id, x.day from truck_assignments x where x.delivery_id = d.id order by x.day desc limit 1) a on true
      left join driver_devices dv on dv.id = a.device_id
      where d.plant_id = ${plantId} and l.order_id = any(${ids}::text[]) and d.status <> 'cancelled'
      order by d.id, l.order_id
    `,
    sql<{ delivery_id: string; order_id: string; n: number; loaded: number; by: string | null; at: string | null }>`
      select dp.delivery_id, dp.order_id, count(*)::int as n, count(pl.wo_id)::int as loaded, max(pl.loaded_by) as by, max(pl.loaded_at)::text as at
      from delivery_pallets dp left join pallet_loads pl on pl.wo_id = dp.wo_id and pl.plant_id = ${plantId}
      where dp.order_id = any(${ids}::text[]) group by dp.delivery_id, dp.order_id
    `,
    sql<{ order_id: string; part: number; day: string; device_id: string | null; truck: string | null; wo_ids: string[]; plan_pallets: number | null; plan_qty: number | null; method: string }>`
      select p.order_id, p.part, p.day::text as day, p.device_id, dv.name as truck, p.wo_ids, p.plan_pallets, p.plan_qty, coalesce(p.delivery_method, o.delivery_method) as method
      from truck_planned_jobs p left join driver_devices dv on dv.id = p.device_id join orders o on o.id = p.order_id
      where p.plant_id = ${plantId} and p.order_id = any(${ids}::text[]) order by p.order_id, p.part
    `,
    sql<{ order_id: string; day: string; device_id: string; n: number; by: string; at: string }>`
      select w.order_id, l.day::text as day, l.device_id, count(*)::int as n, max(l.loaded_by) as by, max(l.loaded_at)::text as at
      from pallet_loads l join work_orders w on w.id = l.wo_id
      where l.plant_id = ${plantId} and w.order_id = any(${ids}::text[]) and l.device_id is not null
        and not exists (select 1 from delivery_pallets dp join deliveries d on d.id = dp.delivery_id where dp.wo_id = l.wo_id and d.status <> 'cancelled')
      group by w.order_id, l.day, l.device_id
    `,
    sql<{ order_id: string; center: string; by: string; at: string }>`
      select distinct on (w.order_id) w.order_id, p.from_center as center, p.operator_name as by, p.created_at::text as at
      from pallets p join work_orders w on w.id = p.source_wo_id
      where p.plant_id = ${plantId} and w.order_id = any(${ids}::text[])
      order by w.order_id, p.created_at desc
    `,
    ds.orderCards(sql, plantId, ids),
    ds.waitingJobs(sql, plantId, { pickup: true }),
    ds.trucksLive(sql, plantId, today, Date.now(), 1),
  ]);
  const names = new Map([...notes.filter((n) => n.device_id).map((n) => [n.device_id!, n.truck ?? ""] as const), ...plans.filter((p) => p.device_id).map((p) => [p.device_id!, p.truck ?? ""] as const)]);
  /** GPS only for a truck that has this order today: where the truck is now, apart from the delivery's own proof */
  const gpsOf = (deviceId: string | null, day: string | null): Gps | null => {
    if (!deviceId || day !== today) return null;
    const last = live.find((l) => l.deviceId === deviceId)?.last;
    return last ? { truck: names.get(deviceId) ?? "", at: iso(last.at), lat: last.lat, lng: last.lng } : null;
  };
  return orders.map((o) => {
    const report = reports.find((r) => r.order_id === o.id);
    const lastReport: Report | null = report ? { center: report.center, by: report.by ?? "", at: iso(report.at) } : null;
    const myPlans = plans.filter((p) => p.order_id === o.id);
    const waiting = (jobs.find((j) => j.orderId === o.id)?.pallets ?? []).map((p) => p.woId);
    const readiness = partsReadiness(
      myPlans.map((p) => ({ part: Number(p.part), day: p.day, woIds: Array.isArray(p.wo_ids) ? p.wo_ids : [], planPallets: p.plan_pallets === null ? null : Number(p.plan_pallets), planQty: p.plan_qty === null ? null : Number(p.plan_qty) })),
      waiting,
      cards.find((c) => c.orderId === o.id)?.perPallet ?? undefined,
    );
    const parts: TracePart[] = [];
    for (const n of notes.filter((x) => x.order_id === o.id)) {
      const pal = notePallets.find((x) => x.delivery_id === n.id && x.order_id === o.id);
      const load: LoadScan | null = pal && pal.loaded > 0 ? { count: Number(pal.loaded), by: pal.by ?? "", at: iso(pal.at) } : null;
      parts.push({
        kind: "note", docNo: docLabel(n.doc_no), status: n.status === "shipped" ? "shipped" : n.status === "issued" ? "issued" : "draft", method: n.delivery_method === "pickup" ? "pickup" : "delivery",
        truck: n.truck ?? "", day: n.day ?? "", pallets: Number(pal?.n ?? 0), load, issuedBy: n.issued_by_name, issuedAt: iso(n.issued_at), createdAt: iso(n.created_at),
        podMethod: n.pod_method, podName: n.pod_name, signedAt: iso(n.signed_at), gps: n.status === "issued" ? gpsOf(n.device_id, n.day) : null,
      });
    }
    for (const p of myPlans) {
      const l = partLoads.find((x) => x.order_id === o.id && x.day === p.day && x.device_id === p.device_id);
      const r = readiness.get(Number(p.part)) ?? { planned: 0, ready: 0, inProduction: 0 };
      parts.push({
        kind: "plan", part: Number(p.part), truck: p.truck ?? "", day: p.day, method: p.method === "pickup" ? "pickup" : "delivery", ready: r, planned: r.planned,
        load: l ? { count: Number(l.n), by: l.by ?? "", at: iso(l.at) } : null, report: lastReport, gps: l ? gpsOf(p.device_id, p.day) : null,
      });
    }
    // no planned part: what waits at shipping (outside any note), or nothing yet (still in production) when no note took the whole job
    if (!myPlans.length && (waiting.length > 0 || !parts.some((x) => x.kind === "note"))) parts.push({ kind: "rest", waiting: waiting.length, report: lastReport });
    return { orderId: o.id, jobNo: o.job_no, orderNo: o.order_no, customer: o.customer, item: o.description, qty: Number(o.qty), parts };
  });
}
