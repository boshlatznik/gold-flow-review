import type { Sql } from "@/lib/db";
import { crossDayAssignmentConflicts } from "./rules/cross-day-assignments.mjs";
import { docLabel } from "@/lib/mes/rules/delivery-status";

export type WeekAssignmentConflict = {
  deliveryId: string;
  document: string;
  customer: string;
  assignments: { day: string; deviceId: string; truck: string }[];
};

export async function weekAssignmentConflicts(sql: Sql, plantId: string, from: string, to: string): Promise<WeekAssignmentConflict[]> {
  // The week selects candidate documents. Read every date for those documents
  // so a Sunday assignment can show its duplicate from the preceding Saturday.
  const rows = await sql<{ deliveryId: string; day: string; deviceId: string; doc_no: string; customer: string; truck: string | null }>`
    select a.delivery_id as "deliveryId", a.day::text as day, a.device_id as "deviceId",
           d.doc_no, d.customer, v.name as truck
    from truck_assignments a
    join deliveries d on d.id = a.delivery_id and d.plant_id = a.plant_id
    left join driver_devices v on v.id = a.device_id and v.plant_id = a.plant_id
    where a.plant_id = ${plantId} and d.status = 'issued' and d.pod_name = ''
      and a.delivery_id in (
        select w.delivery_id from truck_assignments w
        where w.plant_id = ${plantId} and w.day between ${from}::date and ${to}::date
      )
  `;
  const docs = new Map(rows.map((row) => [row.deliveryId, row]));
  const trucks = new Map(rows.map((row) => [row.deviceId, row.truck]));
  return crossDayAssignmentConflicts(rows).map(({ deliveryId, assignments }) => {
    const doc = docs.get(deliveryId)!;
    return {
      deliveryId, document: docLabel(doc.doc_no) || deliveryId, customer: doc.customer,
      assignments: assignments.map(({ day, deviceId }) => ({ day, deviceId, truck: trucks.get(deviceId) || deviceId })),
    };
  });
}
