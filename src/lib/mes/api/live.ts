/**
 * זמן אמת וסדר העבודה בתחנות.
 *
 * • liveStations: לכל תחנה: מה רץ על כל מכונה, וכל הפקעות שממתינות בה לפי הסדר. manual = נקבע לפקע מקום ידני.
 * • saveStationOrder: שמירת הסדר אחרי גרירה. reset מחזיר את התחנה לסדר לפי תאריך אספקה.
 *   הסדר הזה הוא מה שהעובדים רואים בתור (listQueue) בכל המכונות של התחנה.
 * • liveBoard: רשימה שטוחה של המכונות ומה רץ עליהן (גרסה קודמת של המסך).
 *
 * לא עושה: לא משנה מצב של פקע — רק קורא ומסדר תור.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { isCenterId } from "@/lib/mes/catalog";
import { MesError, requireManager, requireMember, settle } from "./core";
import { sharesFor } from "./old-stations";
import type { Result } from "./core";
import type { QueueRow } from "./station";

export type LiveCard = {
  machineId: string;
  machineName: string;
  centerId: string;
  phase: string | null;
  woId: string | null;
  woNo: string | null;
  customer: string | null;
  itemCode: string | null;
  goodQty: number;
  operatorName: string | null;
  startedAt: string | null;
};

export const liveBoard = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<LiveCard[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      const sql = await getSql();
      const rows = await sql<{
        machine_id: string;
        machine_name: string;
        center_id: string;
        phase: string | null;
        wo_id: string | null;
        wo_no: string | null;
        customer: string | null;
        item_code: string | null;
        good_qty: number | null;
        operator_name: string | null;
        started_at: string | null;
      }>`
        select m.id as machine_id, m.name as machine_name, m.center_id,
               r.phase, w.id as wo_id, w.wo_no, o.customer,
               coalesce(nullif(w.comb_code, ''), o.item_code) as item_code,
               r.good_qty, mem.display_name as operator_name, r.started_at::text as started_at
        from machines m
        left join runs r on r.machine_id = m.id and r.phase in ('setup', 'run')
        left join work_orders w on w.id = r.work_order_id
        left join orders o on o.id = w.order_id
        left join people_names mem on mem.user_id = r.operator_id
        where m.plant_id = ${member.plantId}
          and m.active = true
          and (
            ${member.role} = 'manager'
            or m.id in (select machine_id from machine_grants where user_id = ${member.userId})
          )
        order by m.center_id, m.name
      `;
      return rows.map((r) => ({
        machineId: r.machine_id,
        machineName: r.machine_name,
        centerId: r.center_id,
        phase: r.phase,
        woId: r.wo_id,
        woNo: r.wo_no,
        customer: r.customer,
        itemCode: r.item_code,
        goodQty: Number(r.good_qty ?? 0),
        operatorName: r.operator_name,
        startedAt: r.started_at,
      }));
    });
  });

/** סדר ידני של פקעות בתחנה. בלי רשימה, הסדר חוזר לתאריך האספקה. */
export const saveStationOrder = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const row = typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
    const centerId = typeof row.centerId === "string" ? row.centerId.trim().slice(0, 40) : "";
    const reset = row.reset === true;
    const woIds = Array.isArray(row.woIds) ? row.woIds.filter((id): id is string => typeof id === "string").map((id) => id.trim()).filter(Boolean).slice(0, 200) : [];
    return { centerId, woIds, reset };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      if (!isCenterId(data.centerId)) throw new MesError("תחנה לא מוכרת");
      const sql = await getSql();
      await sql`
        update route_steps s
        set queue_pos = null
        from work_orders w
        where w.id = s.work_order_id
          and w.plant_id = ${member.plantId}
          and s.center_id = ${data.centerId}
          and s.status = 'active'
      `;
      if (data.reset) return true;
      for (let i = 0; i < data.woIds.length; i++) {
        const woId = data.woIds[i];
        const updated = await sql<{ id: string }>`
          update route_steps s
          set queue_pos = ${i + 1}
          from work_orders w
          where w.id = s.work_order_id
            and w.id = ${woId}
            and w.plant_id = ${member.plantId}
            and s.center_id = ${data.centerId}
            and s.status = 'active'
          returning s.id
        `;
        if (!updated[0]) throw new MesError("פקע לא נמצאת בתחנה");
      }
      return true;
    });
  });

export type LiveStation = {
  centerId: string;
  machines: LiveCard[];
  jobs: QueueRow[];
};

/**
 * זמן אמת לפי תחנה: מה רץ על כל מכונה, וכל הפקעות שממתינות בסדר העבודה.
 * centerId: מסך של תחנה אחת מקבל רק אותה (קודם קיבל את כל התחנות וסינן בדפדפן; ביצועים, בעלים 7.11). ריק — כל התחנות
 */
export const liveStations = createServerFn({ method: "GET" })
  .validator((input: unknown) => (typeof input === "string" ? input.trim().slice(0, 40) : ""))
  .middleware([authMiddleware])
  .handler(async ({ data: centerId, context }): Promise<Result<LiveStation[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      const sql = await getSql();
      // המכונות והפקעות לא תלויות זו בזו: במקביל
      const [machineRows, jobRows] = await Promise.all([
        sql<{
        machine_id: string;
        machine_name: string;
        center_id: string;
        phase: string | null;
        wo_id: string | null;
        wo_no: string | null;
        customer: string | null;
        item_code: string | null;
        good_qty: number | null;
        operator_name: string | null;
        started_at: string | null;
      }>`
        select m.id as machine_id, m.name as machine_name, m.center_id,
               r.phase, w.id as wo_id, w.wo_no, o.customer,
               coalesce(nullif(w.comb_code, ''), o.item_code) as item_code,
               r.good_qty, mem.display_name as operator_name, r.started_at::text as started_at
        from machines m
        left join runs r on r.machine_id = m.id and r.phase in ('setup', 'run')
        left join work_orders w on w.id = r.work_order_id
        left join orders o on o.id = w.order_id
        left join people_names mem on mem.user_id = r.operator_id
        where m.plant_id = ${member.plantId}
          and m.active = true
          and (${centerId} = '' or m.center_id = ${centerId})
          and (
            ${member.role} = 'manager'
            or m.id in (select machine_id from machine_grants where user_id = ${member.userId})
          )
        order by m.center_id, m.name
      `,
        sql<{
        id: string;
        wo_no: string;
        qty: number;
        customer: string;
        order_no: string;
        item_code: string;
        description: string;
        details: string;
        lot: string | null;
        job_type: string;
        due_date: string;
        due_waiting: boolean;
        center_id: string;
        queue_pos: number | null;
      }>`
        select w.id, w.wo_no, (w.qty + w.boxed_here) as qty, o.customer, o.order_no,
               coalesce(nullif(w.comb_code, ''), o.item_code) as item_code, o.description,
               o.details, o.lot, w.job_type, coalesce(w.due_date, o.due_date) as due_date, (w.due_date is null and o.due_waiting) as due_waiting, s.center_id, s.queue_pos
        from work_orders w
        join orders o on o.id = w.order_id
        join route_steps s on s.work_order_id = w.id
        where w.plant_id = ${member.plantId}
          and w.status = 'released'
          and s.status = 'active'
          and (${centerId} = '' or s.center_id = ${centerId})
          and (
            ${member.role} = 'manager'
            or s.center_id in (
              select center_id from machines
              where plant_id = ${member.plantId}
                and id in (select machine_id from machine_grants where user_id = ${member.userId})
            )
          )
        order by s.center_id, coalesce(s.queue_pos, 1000000), (w.due_date is null and o.due_waiting), coalesce(w.due_date, o.due_date), w.wo_no
      `,
      ]);
      const grouped = new Map<string, LiveStation>();
      for (const row of machineRows) {
        const station = grouped.get(row.center_id) ?? { centerId: row.center_id, machines: [], jobs: [] };
        station.machines.push({
          machineId: row.machine_id,
          machineName: row.machine_name,
          centerId: row.center_id,
          phase: row.phase,
          woId: row.wo_id,
          woNo: row.wo_no,
          customer: row.customer,
          itemCode: row.item_code,
          goodQty: Number(row.good_qty ?? 0),
          operatorName: row.operator_name,
          startedAt: row.started_at,
        });
        grouped.set(row.center_id, station);
      }
      const shares = await sharesFor(sql, member.plantId, [...new Set(jobRows.map((row) => row.id))]);
      for (const row of jobRows) {
        const share = shares.get(row.id)?.find((s) => s.centerId === row.center_id)?.qty;
        if (share === 0) continue;
        const station = grouped.get(row.center_id) ?? { centerId: row.center_id, machines: [], jobs: [] };
        station.jobs.push({
          id: row.id,
          woNo: row.wo_no,
          qty: share ?? Number(row.qty),
          customer: row.customer,
          orderNo: row.order_no,
          itemCode: row.item_code,
          description: row.description,
          details: row.details,
          lot: row.lot ?? "",
          jobType: row.job_type ?? "",
          dueDate: String(row.due_date).slice(0, 10),
          dueWaiting: Boolean(row.due_waiting),
          centerId: row.center_id,
          manual: row.queue_pos != null,
        });
        grouped.set(row.center_id, station);
      }
      return member.stages.map((center) => grouped.get(center.id)).filter((station): station is LiveStation => Boolean(station));
    });
  });
