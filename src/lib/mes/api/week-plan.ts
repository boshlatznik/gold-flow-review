/**
 * ניהול → תכנון שבוע (בעלים 10.11: "לראות ימים קדימה ולתכנן מתוך הממתין למשלוח וגם מתוך פקעות הייצור").
 * שבעה ימים, ולכל משאית בכל יום: תעודות שהונפקו ושובצו, והזמנות ששובצו לפני שיש להן תעודה, בתוספת סטטוס החישוב ושעת סיום.
 * מקורות לשיבוץ: ממתין למשלוח בלי תעודה, ופקעות בייצור עם תאריך אספקה בשבועיים הקרובים. חישוב רק בלחיצה, יום אחרי יום.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction } from "@/lib/db";
import { centerName } from "@/lib/mes/catalog";
import { LOGIX_MODULE } from "@/lib/mes/logix-ops-input";
import { addDaysYmd, israelYmd } from "@/lib/mes/rules/dates";
import { partMethodOf } from "@/lib/mes/rules/delivery-method";
import type { WeekAssignmentConflict } from "@/lib/mes/week-assignment-conflicts.server";
import { stockByOrder } from "./stock";
import type { PromiseInfo, TruckLoad } from "@/lib/mes/logix-ops.server";
import { hasRole } from "@/lib/mes/rules/roles";
import { MesError, obj, requireManager, requireMember, settle, str, type Result } from "./core";
import type { TripInfo } from "@/lib/mes/logix.server";
import type { PlanStop } from "@/lib/mes/rules/route-plan";
import { shipSchemaReady, type ExtShipmentStatus } from "./ext-shipments";
// .server modules load inside the handlers, never at the top (TanStack Start import protection, CTO review on #84)
const deliveryActionsServer = () => import("@/lib/mes/delivery-actions.server");
const weekAssignmentConflictsServer = () => import("@/lib/mes/week-assignment-conflicts.server");
const logixOpsServer = () => import("@/lib/mes/logix-ops.server");
const logixServer = () => import("@/lib/mes/logix.server");

export type WeekTruckDay = {
  deviceId: string;
  notes: number;
  jobs: { orderId: string; part?: number; label: string }[];
  /** ספק חיצוני (P4): משלוחי ספק של המשאית ביום הזה — עצירות בסידור */
  ext: { id: string; partnerName: string; pallets: number; qty: number; status: ExtShipmentStatus }[];
  status: string;
  stale: boolean;
  endAt: string;
  stops: number;
  /** LOGIX (מודול logix_ops): משטחים מול קיבולת המשאית (+ נגרר אם סומן). אזהרה בלבד */
  load?: Pick<TruckLoad, "pallets" | "capacity" | "over" | "withTrailerFits" | "trailer">;
  trip: TripInfo | null;
};
export type WeekDay = { day: string; trucks: WeekTruckDay[] };
export type WeekJob = {
  orderId: string;
  jobNo: string;
  customer: string;
  description: string;
  qty: number;
  due: string;
  source: "waiting" | "production";
  /** איפה הפקע עכשיו, בייצור */
  station: string;
  plannedDay: string;
  plannedDevice: string;
  /** LOGIX: תאריך מבוקש / מובטח והצעה פתוחה (רק כשהמודול דולק) */
  promise?: PromiseInfo;
};
/** יעדים אצל ספק שעוד לא שובצו למשאית — "שבץ למשאית" (ספק × יום × משאית) */
export type WeekExtWaiting = { partnerId: string; partnerName: string; allocations: { id: string; woNo: string; qty: number; scanned: boolean }[] };
export type WeekPlanView = { assignmentConflicts: WeekAssignmentConflict[]; from: string; days: WeekDay[]; devices: { id: string; name: string; carrier: boolean }[]; jobs: WeekJob[]; logix: boolean; extWaiting: WeekExtWaiting[] };

const WEEK = 7;
const PRODUCTION_DAYS = 14;
const ymd = (v: unknown) => {
  const s = str(v, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : israelYmd();
};

export const weekPlanView = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ from: ymd(obj(input).from) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<WeekPlanView>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      const sql = await getSql();
      const to = addDaysYmd(data.from, WEEK - 1);
      const [devices, notes, planned, plans, stock, assignmentConflicts] = await Promise.all([
        (await import("@/lib/mes/route-devices.server")).routeDevices(sql, member.plantId),
        sql<{ day: string; device_id: string; n: number }>`
          select a.day::text as day, a.device_id, count(*)::int as n from truck_assignments a join deliveries d on d.id = a.delivery_id
          where a.plant_id = ${member.plantId} and a.day between ${data.from}::date and ${to}::date and d.status = 'issued' and d.pod_name = '' and d.delivery_method <> 'pickup'
          group by a.day, a.device_id
        `,
        sql<{ day: string; device_id: string; order_id: string; part: number; job_no: string; customer: string }>`
          select p.day::text as day, p.device_id, p.order_id, p.part, o.job_no, o.customer from truck_planned_jobs p join orders o on o.id = p.order_id
          where p.plant_id = ${member.plantId} and p.day >= ${israelYmd()}::date and p.device_id is not null and coalesce(p.delivery_method, o.delivery_method) <> 'pickup'
        `,
        sql<{ day: string; device_id: string; status: string; stale: boolean; end_at: string | null; stops: PlanStop[]; received_at: string | null }>`
          select day::text as day, device_id, status, stale, end_at::text as end_at, stops, received_at::text as received_at
          from truck_day_plans where plant_id = ${member.plantId} and day between ${data.from}::date and ${to}::date
        `,
        stockByOrder(member.plantId, null),
        (await weekAssignmentConflictsServer()).weekAssignmentConflicts(sql, member.plantId, data.from, to),
      ]);
      // ספק חיצוני (P4): משלוחי ספק בשבוע, ויעדים שמחכים לשיבוץ. לפני 0303 — ריק
      const extReady = await shipSchemaReady(sql);
      const extShips = extReady
        ? await sql<{ id: string; day: string; device_id: string; status: ExtShipmentStatus; partner_name: string | null; n: number; qty: number }>`
            select s.id, s.day::text as day, s.device_id, s.status, p.name as partner_name,
                   (select count(*)::int from ext_allocations a where a.shipment_id = s.id and a.status <> 'cancelled') as n,
                   (select coalesce(sum(a.qty), 0)::int from ext_allocations a where a.shipment_id = s.id and a.status <> 'cancelled') as qty
            from ext_shipments s left join partners p on p.id = s.partner_id and p.plant_id = s.plant_id
            where s.plant_id = ${member.plantId} and s.day between ${data.from}::date and ${to}::date and s.status <> 'cancelled'
          `
        : [];
      const extWaiting: WeekExtWaiting[] = [];
      if (extReady && hasRole(member, "production")) {
        const rows = await sql<{ id: string; partner_id: string; partner_name: string | null; wo_no: string | null; qty: number; status: string }>`
          select a.id, a.partner_id, p.name as partner_name, w.wo_no, a.qty, a.status
          from ext_allocations a left join partners p on p.id = a.partner_id and p.plant_id = a.plant_id left join work_orders w on w.id = a.pallet_wo_id
          where a.plant_id = ${member.plantId} and a.partner_id <> '' and a.status in ('routed', 'shipped_to_supplier') and a.shipment_id is null
          order by p.name, w.wo_no
        `;
        for (const r of rows) {
          const g = extWaiting.find((x) => x.partnerId === r.partner_id) ?? extWaiting[extWaiting.push({ partnerId: r.partner_id, partnerName: r.partner_name ?? "ספק", allocations: [] }) - 1]!;
          g.allocations.push({ id: r.id, woNo: r.wo_no ?? "", qty: Number(r.qty), scanned: r.status !== "routed" });
        }
      }
      const logix = Boolean(member.modules?.includes(LOGIX_MODULE));
      const loads = logix ? (await (await logixOpsServer()).truckLoads(sql, member.plantId, data.from, to)).loads : [];
      const { tripKey, tripStatesShown } = await logixServer();
      const trips = await tripStatesShown(sql, member.plantId, plans, logix);
      const days: WeekDay[] = Array.from({ length: WEEK }, (_, i) => addDaysYmd(data.from, i)).map((day) => ({
        day,
        trucks: devices.map((d) => {
          const plan = plans.find((p) => p.day === day && p.device_id === d.id);
          return {
            deviceId: d.id,
            notes: Number(notes.find((n) => n.day === day && n.device_id === d.id)?.n ?? 0),
            jobs: planned.filter((p) => p.day === day && p.device_id === d.id).map((p) => ({ orderId: p.order_id, part: p.part, label: `${p.job_no} · ${p.customer}` })),
            ext: extShips.filter((x) => x.day === day && x.device_id === d.id).map((x) => ({ id: x.id, partnerName: x.partner_name ?? "ספק", pallets: Number(x.n), qty: Number(x.qty), status: x.status })),
            status: plan?.status ?? "",
            stale: Boolean(plan?.stale),
            endAt: plan?.end_at ?? "",
            stops: (plan?.stops ?? []).length,
            trip: plan ? trips.get(tripKey(day, d.id)) ?? null : null,
            ...(() => {
              const l = loads.find((x) => x.day === day && x.deviceId === d.id);
              return l ? { load: { pallets: l.pallets, capacity: l.capacity, over: l.over, withTrailerFits: l.withTrailerFits, trailer: l.trailer } } : {};
            })(),
          };
        }),
      }));
      // ממתין למשלוח: מה שאפשר להנפיק ממנו, ועוד אין לו תעודה פתוחה. בייצור: פקעות משוחררות עם תאריך אספקה קרוב
      const waitingIds = [...stock.entries()].filter(([, s]) => s.limit > 0).map(([id]) => id);
      const rows = await sql<{ id: string; job_no: string; customer: string; description: string; qty_ordered: number; due_date: string; waiting: boolean; center: string | null }>`
        select o.id, o.job_no, o.customer, o.description, o.qty_ordered, o.due_date::text as due_date,
               o.id in (select jsonb_array_elements_text(${JSON.stringify(waitingIds)}::jsonb)) as waiting,
               (select s.center_id from work_orders w join route_steps s on s.work_order_id = w.id and s.status = 'active'
                where w.order_id = o.id and w.status = 'released' order by s.seq limit 1) as center
        from orders o
        where o.plant_id = ${member.plantId} and o.delivery_method <> 'pickup'
          and not exists (select 1 from delivery_lines l join deliveries d on d.id = l.delivery_id where l.order_id = o.id and d.status in ('draft', 'issued'))
          -- מחסן סופרמרקט (rules/supply-mode.ts): נכנס לתכנון רק אם יש משטח שלוקט למשיכה פתוחה (לפי משטח, לא לפי כל ההזמנה)
          and (o.supply_mode = 'mto' or exists (select 1 from work_orders w where w.order_id = o.id and (o.supply_mode = 'mto' or exists (select 1 from stock_calloff_lines cl join stock_calloffs c on c.id = cl.calloff_id where cl.order_id = o.id and c.status in ('open', 'noted') and w.id = any(array(select jsonb_array_elements_text(cl.wo_ids)))))))
          and (
            o.id in (select jsonb_array_elements_text(${JSON.stringify(waitingIds)}::jsonb))
            or (o.due_date <= ${addDaysYmd(data.from, PRODUCTION_DAYS)}::date and exists (select 1 from work_orders w where w.order_id = o.id and w.status = 'released'))
          )
        order by o.due_date, o.job_no
        limit 150
      `;
      const plannedOf = new Map(planned.filter((p) => p.part === 1).map((p) => [p.order_id, p]));
      const promises = logix ? await (await logixOpsServer()).promisesFor(sql, member.plantId, rows.map((r) => r.id)) : new Map<string, PromiseInfo>();
      const jobs: WeekJob[] = rows.map((r) => ({
        orderId: r.id,
        jobNo: r.job_no,
        customer: r.customer,
        description: r.description,
        qty: Number(r.qty_ordered),
        due: r.due_date,
        source: r.waiting ? "waiting" : "production",
        station: r.waiting || !r.center ? "" : centerName(r.center),
        plannedDay: plannedOf.get(r.id)?.day ?? "",
        plannedDevice: plannedOf.get(r.id)?.device_id ?? "",
        ...(promises.has(r.id) ? { promise: promises.get(r.id) } : {}),
      }));
      return { from: data.from, days, devices: devices.map((d) => ({ id: d.id, name: d.name, carrier: d.kind === "carrier" })), jobs, assignmentConflicts, logix, extWaiting };
    });
  });

/** שיבוץ הזמנה ליום ולמשאית לפני שיש לה תעודה. בלי משאית: השיבוץ נמחק */
export const planJob = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { day: ymd(o.day), orderId: str(o.orderId, 80), deviceId: str(o.deviceId, 80), reason: str(o.reason, 200) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      if (data.day < israelYmd()) throw new MesError("אי אפשר לשבץ ליום שעבר");
      // LOGIX שלב 1: שריון בצל (מתג logix.shadow, כבוי). פקע שעוד בייצור נשארת כוונה — אין לה משטחים לשריין
      const reserve = await import("@/lib/mes/pallet-reserve.server");
      return reserve.withReserveReview(() => withTransaction(async (sql) => {
        const order = (await sql<{ id: string; delivery_method: string }>`select id, delivery_method from orders where id = ${data.orderId} and plant_id = ${member.plantId} for update`)[0];
        if (!order) throw new MesError("ההזמנה לא נמצאה");
        // part 1's own method (0335), else the order's
        const own = (await sql<{ m: string | null }>`select delivery_method as m from truck_planned_jobs where plant_id = ${member.plantId} and order_id = ${data.orderId} and part = 1`)[0]?.m ?? null;
        if (data.deviceId && partMethodOf(own, order.delivery_method) === "pickup") throw new MesError("איסוף עצמי — לא משובץ למשאית (הלקוח אוסף במפעל)");
        const before = (await sql<{ day: string; device_id: string | null; has_details: boolean }>`select day::text as day, device_id,
          (wo_ids <> '[]'::jsonb or coalesce(ship_location_id, '') <> '' or ship_address <> '') as has_details from truck_planned_jobs where plant_id = ${member.plantId} and order_id = ${data.orderId} and part = 1 for update`)[0];
        // LOGIX שלבים 4–5: סידור שהנהג קיבל (סיבה / חסימה), והודעה לסוכן אחרי השינוי
        await (await logixServer()).guardLockedChange(sql, member, "planJob", [{ day: before?.day ?? data.day, deviceId: before?.device_id }, { day: data.day, deviceId: data.deviceId }], data.reason);
        if (data.deviceId) {
          const device = (await sql`select id from driver_devices where id = ${data.deviceId} and plant_id = ${member.plantId} and revoked_at is null`)[0];
          if (!device) throw new MesError("המשאית לא נמצאה");
          await sql`
            insert into truck_planned_jobs (plant_id, day, order_id, device_id) values (${member.plantId}, ${data.day}::date, ${data.orderId}, ${data.deviceId})
            on conflict (plant_id, order_id, part) do update set day = excluded.day, device_id = excluded.device_id
          `;
        } else if (before?.has_details) {
          await sql`update truck_planned_jobs set device_id = null where plant_id = ${member.plantId} and order_id = ${data.orderId} and part = 1`;
        } else if (before) {
          await sql`delete from truck_planned_jobs where plant_id = ${member.plantId} and order_id = ${data.orderId} and part = 1`;
        }
        // הסידור של היום שהשתנה צריך חישוב חדש
        const touched = [before?.device_id ? { day: before.day, device_id: before.device_id } : null, data.deviceId ? { day: data.day, device_id: data.deviceId } : null].filter((x): x is { day: string; device_id: string } => Boolean(x));
        for (const t of touched) {
          await sql`update truck_day_plans set stale = true, status = case when status = 'approved' and received_at is not null then status else 'draft' end, approved_at = case when status = 'approved' and received_at is not null then approved_at else null end, approved_by_name = case when status = 'approved' and received_at is not null then approved_by_name else '' end where plant_id = ${member.plantId} and day = ${t.day}::date and device_id = ${t.device_id}`;
        }
        await (await logixServer()).notifyAgents(sql, member, [{ orderId: data.orderId, before: before?.device_id ? { day: before.day, deviceId: before.device_id } : null, after: data.deviceId ? { day: data.day, deviceId: data.deviceId } : null }]);
        await reserve.claimPallets(sql, member.plantId, { kind: "part", orderId: data.orderId }, member.displayName);
        await (await deliveryActionsServer()).logUserAction(sql, member, "planJob", data, [], { strict: true });
        return true;
      }));
    });
  });
