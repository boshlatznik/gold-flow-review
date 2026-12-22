/**
 * DISPATCH-V2 — האפליקציה לפי תפקיד (the owner 1.12): הקריאות של /m. המחסנאי (סריקה למשאית, מתוכנן מול נסרק), והבעלים (היום במבט אחד).
 * הסדרן משתמש בקריאות של לוח הסידור (dayPlanView, dispatchLive, saveStopOrder, assignTrucks), כמו במחשב.
 * the owner 1.12: "המחסנאי סורק את המשטחים על המשאית" — כל משטח של הפקע נספר לכמות שתוכננה (rules/plan-vs-scan.ts).
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction } from "@/lib/db";
import { addDaysYmd, israelYmd } from "@/lib/mes/rules/dates";
import { canScanPallets, hasRole } from "@/lib/mes/rules/roles";
import type { PlanStop } from "@/lib/mes/rules/route-plan";
import { dayRoutesOf, nextWorkingDay, ownerMapOf, tomorrowPlanOf, type DayRouteTruck, type OwnerMap, type StopReadiness, type TomorrowPlan } from "@/lib/mes/rules/owner-map";
import { kmh } from "@/lib/mes/rules/company-device";
import type { WhereInput } from "@/lib/mes/rules/truck-where";
import { MesError, obj, requireMember, requireModule, settle, str, type Member, type Result } from "./core";

export const OWNER_OTIF_CACHE = "owner-otif";
export const OWNER_OTIF_TTL_S = 15 * 60;
// .server modules load inside the handlers, never at the top (TanStack Start import protection)
const dispatchServer = () => import("@/lib/mes/dispatch.server");

const ymd = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : israelYmd());

function requireWarehouse(member: Member) {
  if (!canScanPallets(member, member.machines) && member.role !== "manager") throw new MesError("מסך המחסן — למנהל המחסן או לעובד בתחנת ממתין למשלוח");
}

/** שורה בהעמסה: פקע מתוכננת (כמות), או תעודה שכבר הונפקה (המשטחים שלה) */
export type LoadRow = {
  kind: "plan" | "note";
  orderId: string;
  docNo: string;
  jobNo: string;
  /** מספר הזמנת הלקוח (orders.order_no), "" כשאין */
  orderNo: string;
  customer: string;
  item: string;
  details: string;
  perPallet: number | null;
  unit: "pallets" | "qty";
  planned: number;
  scanned: number;
  scannedPallets: string[];
  /** כמה משטחים של הפקע עוד בממתין למשלוח (כל אחד מהם נספר) */
  shelf: number;
  /** מוכנות החלק (rules/plan-vs-scan.ts partsReadiness), במשטחים: "X מוכנים · Y עדיין בייצור". תעודה: הכול מוכן */
  ready: number;
  inProduction: number;
  /** מקום בסדר ההעמסה: מה שנמסר אחרון עולה ראשון */
  loadIndex: number;
  stopIndex: number;
};
/**
 * where — where the truck is now (the owner 13.12: "בקשתי שלמחסנאי יהיה גם אפשרות לראות איפה הנהג נמצא"): its last GPS point, delivered / total
 * and the next stop, read only (rules/truck-where.ts reads it on the screen). null for an external carrier, which has no phone.
 */
export type WarehouseTruck = { deviceId: string; name: string; carrier: boolean; departAt: string; trip: string; rows: LoadRow[]; planned: number; scanned: number; where: WhereInput | null };
/** map: the same live map as the owner and the dispatcher (liveMapOf), today only (the owner 15.12: "כמובן, זה היה מה שאמור להיות" — a map with the truck's dot) */
export type WarehouseDay = { day: string; trucks: WarehouseTruck[]; map: OwnerMap | null };

export const warehouseDayView = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ day: ymd(obj(input).day) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<WarehouseDay>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireModule(member, "new_app");
      requireWarehouse(member);
      const sql = await getSql();
      const ds = await dispatchServer();
      const [devices, plans, notes, scan, loads, live] = await Promise.all([
        (await import("@/lib/mes/route-devices.server")).routeDevices(sql, member.plantId),
        sql<{ device_id: string; stops: PlanStop[]; start_at: string | null; status: string; received_at: string | null }>`
          select device_id, stops, start_at::text as start_at, status, received_at::text as received_at from truck_day_plans where plant_id = ${member.plantId} and day = ${data.day}::date
        `,
        sql<{ id: string; doc_no: string; customer: string; device_id: string }>`
          select d.id, d.doc_no, d.customer, a.device_id from truck_assignments a join deliveries d on d.id = a.delivery_id
          where a.plant_id = ${member.plantId} and a.day = ${data.day}::date and d.status = 'issued'
        `,
        ds.planScanOfDay(sql, member.plantId, data.day),
        sql<{ wo_id: string; wo_no: string; device_id: string }>`
          select l.wo_id, w.wo_no, l.device_id from pallet_loads l join work_orders w on w.id = l.wo_id where l.plant_id = ${member.plantId} and l.day = ${data.day}::date
        `,
        ds.trucksLive(sql, member.plantId, data.day),
      ]);
      const isToday = data.day === israelYmd();
      const [alerts, settings, closed] = isToday
        ? await Promise.all([
            ds.stopAlerts(sql, member.plantId, data.day),
            sql<{ depot_lat: number | null; depot_lng: number | null }>`select depot_lat, depot_lng from truck_settings where plant_id = ${member.plantId}`,
            (await import("@/lib/mes/truck-plan.server")).closedStopIds(sql, member.plantId, plans.flatMap((p) => p.stops)),
          ])
        : [[], [], new Set<string>()];
      const map = isToday
        ? liveMapOf({
            s0: settings[0],
            trucks: devices.filter((d) => d.kind !== "carrier").map((d) => ({ deviceId: d.id, name: d.name, stopped: alerts.find((a) => a.deviceId === d.id)?.minutes ?? null })),
            plans,
            live,
            closed,
          })
        : null;
      const notePallets = notes.length
        ? await sql<{ delivery_id: string; wo_id: string; wo_no: string; order_id: string }>`select delivery_id, wo_id, wo_no, order_id from delivery_pallets where delivery_id = any(${notes.map((n) => n.id)}::text[])`
        : [];
      const orderIds = [...new Set([...scan.map((r) => r.orderId), ...notePallets.map((p) => p.order_id)])];
      const cards = new Map((await ds.orderCards(sql, member.plantId, orderIds)).map((c) => [c.orderId, c]));
      const customers = new Map((orderIds.length ? await sql<{ id: string; customer: string; job_no: string; order_no: string | null }>`select id, customer, job_no, order_no from orders where id = any(${orderIds}::text[])` : []).map((o) => [o.id, o]));
      const loaded = new Set(loads.map((l) => l.wo_id));
      const trucks = devices.map((d): WarehouseTruck => {
        const plan = plans.find((p) => p.device_id === d.id);
        const stops = (plan?.stops ?? []).filter((s) => !s.blocked && !s.skipped);
        const stopOf = (id: string) => stops.findIndex((s) => s.noteIds.includes(id));
        const rows: LoadRow[] = [];
        for (const r of scan.filter((x) => x.deviceId === d.id)) {
          const c = cards.get(r.orderId);
          rows.push({
            kind: "plan", orderId: r.orderId, docNo: "", orderNo: customers.get(r.orderId)?.order_no ?? "", jobNo: c?.jobNo ?? customers.get(r.orderId)?.job_no ?? "", customer: customers.get(r.orderId)?.customer ?? "",
            item: c?.item ?? "", details: c?.details ?? "", perPallet: c?.perPallet ?? null, unit: r.unit, planned: r.planned, scanned: r.scanned, scannedPallets: r.pallets,
            // במדף: מה שעוד מחכה בממתין למשלוח, בלי מה שכבר עלה על המשאית
            shelf: Math.max(0, (c?.waitingPallets ?? 0) - r.scannedPallets), loadIndex: 0, stopIndex: stops.findIndex((s) => s.noteIds.some((id) => id.startsWith(`order:${r.orderId}`))),
            ready: r.ready, inProduction: r.inProduction,
          });
        }
        for (const n of notes.filter((x) => x.device_id === d.id)) {
          const pal = notePallets.filter((p) => p.delivery_id === n.id);
          const byOrder = new Map<string, typeof pal>();
          for (const p of pal) byOrder.set(p.order_id, [...(byOrder.get(p.order_id) ?? []), p]);
          for (const [orderId, list] of byOrder) {
            const c = cards.get(orderId);
            const on = list.filter((p) => loaded.has(p.wo_id)).map((p) => p.wo_no);
            rows.push({
              kind: "note", orderId, docNo: n.doc_no, orderNo: customers.get(orderId)?.order_no ?? "", jobNo: c?.jobNo ?? "", customer: n.customer, item: c?.item ?? "", details: c?.details ?? "", perPallet: c?.perPallet ?? null,
              unit: "pallets", planned: list.length, scanned: on.length, scannedPallets: on, shelf: 0, loadIndex: 0, stopIndex: stopOf(n.id),
              ready: list.length, inProduction: 0,
            });
          }
        }
        // סדר העמסה: התחנה האחרונה עולה ראשונה; בלי תחנה — בסוף
        const order = [...rows].sort((a, b) => (b.stopIndex < 0 ? -1 : b.stopIndex) - (a.stopIndex < 0 ? -1 : a.stopIndex));
        order.forEach((r, i) => (r.loadIndex = i + 1));
        const trip = plan ? (plan.status === "approved" ? (plan.received_at ? "with_driver" : "approved") : "draft") : "none";
        const l = d.kind === "carrier" ? null : live.find((x) => x.deviceId === d.id);
        return {
          deviceId: d.id, name: d.name, carrier: d.kind === "carrier", departAt: plan?.start_at ?? "", trip,
          where: l ? { last: l.last ? { lat: l.last.lat, lng: l.last.lng, at: l.last.at } : null, done: l.done, total: l.total, next: l.next } : null,
          rows: order, planned: rows.reduce((a, r) => a + (r.unit === "pallets" ? r.planned : 0), 0), scanned: rows.reduce((a, r) => a + (r.unit === "pallets" ? r.scanned : 0), 0),
        };
      });
      return { day: data.day, trucks, map };
    });
  });

export type ScanOntoTruck =
  | {
      ok: true; woNo: string; jobNo: string; customer: string; planned: number | null; scanned: number | null;
      warning: "" | "over" | "not_planned" | "again" | "note_differs";
      /** decision 6: the pallet that this scan replaced on an unsigned note (same content), or "" */
      swappedFor: string;
      /** again: when the pallet was first scanned onto this truck today (ISO), and the truck's name. Nothing was written again */
      againAt?: string;
      againTruck?: string;
    }
  | { ok: false; reason: "not_found" | "pick" | "not_planned"; jobNo?: string; pallets?: string[]; customer?: string };

/**
 * המחסנאי סורק משטח על משאית (pallet_loads). כל משטח של הפקע נספר לכמות המתוכננת. משטח של הזמנה שלא בסידור של המשאית —
 * שואלים קודם (force), כי זו כנראה טעות משאית. יותר מהמתוכנן — נטען, עם אזהרה. מספר פקע לבד — מחזירים את המשטחים לבחירה.
 */
export const scanOntoTruck = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { day: ymd(o.day), deviceId: str(o.deviceId, 80), code: str(o.code, 300), force: o.force === true };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<ScanOntoTruck>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      return scanOntoTruckCore(member, data);
    });
  });

/** the same scan for the one app's queue (/api/app/action, docs/specs/one-app-bridge.md §5.3) */
export async function scanOntoTruckCore(member: Member, data: { day: string; deviceId: string; code: string; force: boolean }): Promise<ScanOntoTruck> {
  requireModule(member, "new_app");
  requireWarehouse(member);
  const sql = await getSql();
  const { parsePalletCode } = await import("@/lib/mes/rules/ship-scan");
  let code = parsePalletCode(data.code);
  if (!code) return { ok: false as const, reason: "not_found" as const };
  // שלט ישן של משטח שאוחד לתוך אחר (1003459/19/26, 14.12): נטען המשטח שאליו אוחד, לא המשטח הסגור
  if ("woNo" in code) {
    const { mergedPalletOf } = await import("./pallet-merged");
    code = { woNo: (await mergedPalletOf(sql, member.plantId, code.woNo))?.woNo ?? code.woNo };
  }
  if ("jobNo" in code) {
    const waiting = await sql<{ wo_no: string; customer: string }>`
      select w.wo_no, o.customer from work_orders w join orders o on o.id = w.order_id
      where w.plant_id = ${member.plantId} and o.job_no = ${code.jobNo} and w.qty > 0 and coalesce(w.sheet_ups, 0) = 0
        and (select s.center_id from route_steps s where s.work_order_id = w.id and s.status = 'active' order by s.seq limit 1) = 'ship'
      order by w.wo_no
    `;
    return { ok: false as const, reason: "pick" as const, jobNo: code.jobNo, pallets: waiting.map((w) => w.wo_no), customer: waiting[0]?.customer ?? "" };
  }
  const wo = (await sql<{ id: string; order_id: string; job_no: string; customer: string }>`
    select w.id, w.order_id, o.job_no, o.customer from work_orders w join orders o on o.id = w.order_id where w.plant_id = ${member.plantId} and w.wo_no = ${code.woNo}
  `)[0];
  if (!wo) return { ok: false as const, reason: "not_found" as const };
  const ds = await dispatchServer();
  const before = (await ds.planScanOfDay(sql, member.plantId, data.day)).find((r) => r.deviceId === data.deviceId && r.orderId === wo.order_id);
  const onNote = (await sql`
    select 1 from delivery_pallets dp join truck_assignments a on a.delivery_id = dp.delivery_id
    where dp.order_id = ${wo.order_id} and a.device_id = ${data.deviceId} and a.day = ${data.day}::date limit 1
  `).length > 0;
  // סריקה כפולה (תכנון "הזמנה אחת, שני יעדים"): התוצאה המקורית עם השעה שלה. לא נכתב כלום — גם לא שעת ההעמסה
  const first = (await sql<{ at: string; truck: string }>`
    select l.loaded_at::text as at, coalesce(d.name, '') as truck from pallet_loads l left join driver_devices d on d.id = l.device_id
    where l.plant_id = ${member.plantId} and l.day = ${data.day}::date and l.wo_id = ${wo.id} and l.device_id = ${data.deviceId}
  `)[0];
  if (first) {
    return { ok: true as const, woNo: code.woNo, jobNo: wo.job_no, customer: wo.customer, planned: before?.planned ?? null, scanned: before?.scanned ?? null, warning: "again" as const, swappedFor: "", againAt: new Date(first.at).toISOString(), againTruck: first.truck };
  }
  if (!before && !onNote && !data.force) return { ok: false as const, reason: "not_planned" as const, jobNo: wo.job_no, customer: wo.customer };
  // decision 6: an issued, unsigned note on this truck holds other pallets of the WO — same content swaps by itself, else a person decides
  let swap: { kind: "swap"; fromWoNo: string; deliveryId: string } | { kind: "different"; deliveryId: string } | { kind: "none" } = { kind: "none" };
  if (onNote) {
    const { swapOnLoad } = await import("@/lib/mes/note-swap.server");
    const { logUserAction } = await import("@/lib/mes/delivery-actions.server");
    swap = await withTransaction(async (tx) => {
      const r = await swapOnLoad(tx, member.plantId, data.day, data.deviceId, { id: wo.id, wo_no: code.woNo, order_id: wo.order_id }, member.displayName);
      if (r.kind === "swap") {
        await logUserAction(tx, member, "swapOnLoad", { day: data.day, deviceId: data.deviceId, woNo: code.woNo }, [r.deliveryId], { strict: true, before: { woNo: r.fromWoNo }, after: { woNo: code.woNo } });
      }
      return r;
    });
  }
  const { setLoadedCore } = await import("./deliveries-plan");
  await setLoadedCore(member, { day: data.day, deviceId: data.deviceId, pallets: [code.woNo], stopKey: "", loaded: true });
  const after = (await ds.planScanOfDay(sql, member.plantId, data.day)).find((r) => r.deviceId === data.deviceId && r.orderId === wo.order_id);
  const warning = swap.kind === "different" ? ("note_differs" as const) : !after && !onNote ? ("not_planned" as const) : after && after.state === "over" ? ("over" as const) : ("" as const);
  return { ok: true as const, woNo: code.woNo, jobNo: wo.job_no, customer: wo.customer, planned: after?.planned ?? null, scanned: after?.scanned ?? null, warning, swappedFor: swap.kind === "swap" ? swap.fromWoNo : "" };
}

export type OwnerDay = {
  day: string;
  trucks: { deviceId: string; name: string; trip: string; done: number; total: number; pallets: number; endAt: string; lateMin: number | null; stopped: number | null }[];
  stops: { done: number; total: number };
  lateNow: number;
  waiting: { notes: number; late: number; oldestDays: number | null };
  problems: { stopped: number; skipped: number; requests: number };
  otif: { week: number | null; lastWeek: number | null };
  /** נמסרו (נחתמו) ועוד לא בחשבשבת: קריאה בלבד, לא נכתב כלום לחשבשבת */
  notInHash: { count: number; oldestDays: number | null };
  /** the live map: trucks now, their stops (done marked), the depot (rules/owner-map.ts) */
  map: OwnerMap;
  /** today's routes per truck: driver, departure, stops in order each delivered / pending (the owner 3.12) — readable without the map */
  today: DayRouteTruck[];
  /** tomorrow's routes per truck (or the next working day), the same plans the dispatcher board holds */
  tomorrow: TomorrowPlan;
};

type LiveRead = Awaited<ReturnType<Awaited<ReturnType<typeof dispatchServer>>["trucksLive"]>>;

/** the one builder of the live map (owner home and dispatcher home, the owner 7.12): depot, trucks with their last point, stops in order, closed ones ticked */
function liveMapOf(i: {
  s0: { depot_lat: number | null; depot_lng: number | null } | undefined;
  trucks: { deviceId: string; name: string; stopped: number | null }[];
  plans: { device_id: string; stops: PlanStop[] }[];
  live: LiveRead;
  closed: Set<string>;
}): OwnerMap {
  const { s0, trucks, plans, live, closed } = i;
  return ownerMapOf({
    depot: s0 && s0.depot_lat !== null && s0.depot_lng !== null ? { lat: Number(s0.depot_lat), lng: Number(s0.depot_lng) } : null,
    trucks: trucks.map((t) => ({ deviceId: t.deviceId, name: t.name, stopped: t.stopped })),
    plans: plans.map((p) => ({ deviceId: p.device_id, stops: p.stops })),
    last: live
      .filter((l) => l.last)
      .map((l) => ({
        deviceId: l.deviceId, lat: l.last!.lat, lng: l.last!.lng, at: l.last!.at, live: l.live,
        company: l.phoneKind === "vehicle" ? { silentMin: l.silentMin, kmh: kmh(l.last!.speed), moving: l.moving } : null,
      })),
    closedIds: closed,
  });
}

/** הבעלים: היום במבט אחד (the owner 1.12). קריאה בלבד */
export const ownerDayView = createServerFn({ method: "POST" })
  .validator(() => ({}))
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<OwnerDay>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireModule(member, "new_app");
      if (!hasRole(member, "owner")) throw new MesError("המסך הזה לבעלים");
      const sql = await getSql();
      const day = israelYmd();
      const ds = await dispatchServer();
      const [devices, plans, live, alerts, waiting, hash, requests] = await Promise.all([
        (await import("@/lib/mes/route-devices.server")).routeDevices(sql, member.plantId, { carriers: false }),
        sql<{ device_id: string; stops: PlanStop[]; status: string; received_at: string | null; end_at: string | null; start_at: string | null; depart_minute: number | null; driver_name: string }>`
          select device_id, stops, status, received_at::text as received_at, end_at::text as end_at, start_at::text as start_at, depart_minute, driver_name
          from truck_day_plans where plant_id = ${member.plantId} and day = ${day}::date
        `,
        ds.trucksLive(sql, member.plantId, day, Date.now(), 30),
        ds.stopAlerts(sql, member.plantId, day),
        sql<{ n: number; late: number; oldest: string | null }>`
          select count(*)::int as n,
                 count(*) filter (where exists (select 1 from delivery_lines l join orders o on o.id = l.order_id where l.delivery_id = d.id and o.due_date < ${day}::date))::int as late,
                 min(d.issued_at)::text as oldest
          from deliveries d where d.plant_id = ${member.plantId} and d.status = 'issued' and d.pod_name = '' and d.delivery_method <> 'pickup' and d.issued_at > now() - interval '60 days'
            and not exists (select 1 from truck_assignments a where a.delivery_id = d.id and a.day >= ${day}::date)
        `,
        sql<{ n: number; oldest: string | null }>`
          select count(*)::int as n, min(coalesce(pod_signed_at, shipped_at))::text as oldest from deliveries
          where plant_id = ${member.plantId} and status = 'shipped' and hash_doc_id is null and coalesce(hash_status, '') <> 'imported'
            and coalesce(pod_signed_at, shipped_at) > now() - interval '60 days'
        `,
        sql<{ n: number }>`select count(*)::int as n from route_requests where plant_id = ${member.plantId} and day = ${day}::date and status = 'pending'`,
      ]);
      const { otifLines } = await import("@/lib/mes/logix.server");
      const { otifSummary } = await import("@/lib/mes/rules/logix-trip");
      const pctOf = async (from: string, to: string) => {
        const { lines } = await otifLines(sql, member.plantId, from, to, 0);
        return otifSummary(lines.map((l) => ({ ...l, customer: "all" })), "customer")[0]?.pctOtif ?? null;
      };
      // OTIF של שבועיים עובר על כל שורות התעודות; משתנה לאט, ולכן פעם ב־15 דקות למפעל וליום ולא בכל ריענון של המסך
      const { cachedForPlant } = await import("@/lib/mes/plant-cache.server");
      const [week, lastWeek] = await cachedForPlant(`${OWNER_OTIF_CACHE}:${day}`, member.plantId,
        () => Promise.all([pctOf(addDaysYmd(day, -6), day), pctOf(addDaysYmd(day, -13), addDaysYmd(day, -7))]), OWNER_OTIF_TTL_S);
      const days = (iso: string | null) => (iso ? Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 86_400_000)) : null);
      const trucks = devices.map((d) => {
        const p = plans.find((x) => x.device_id === d.id);
        const l = live.find((x) => x.deviceId === d.id);
        const trip = p ? (p.status === "approved" ? (p.received_at ? (l && l.done > 0 ? "out" : "with_driver") : "approved") : "draft") : "none";
        return {
          deviceId: d.id, name: d.name, trip, done: l?.done ?? 0, total: l?.total ?? 0,
          pallets: (p?.stops ?? []).filter((s) => !s.skipped && !s.blocked).reduce((a, s) => a + (s.pallets ?? 0), 0),
          endAt: p?.end_at ?? "", lateMin: l?.lateMin ?? null, stopped: alerts.find((a) => a.deviceId === d.id)?.minutes ?? null,
        };
      });
      const w = waiting[0]!;
      const [settings, closed] = await Promise.all([
        sql<{ depot_lat: number | null; depot_lng: number | null; start_minute: number | null }>`select depot_lat, depot_lng, start_minute from truck_settings where plant_id = ${member.plantId}`,
        (await import("@/lib/mes/truck-plan.server")).closedStopIds(sql, member.plantId, plans.flatMap((p) => p.stops)),
      ]);
      const s0 = settings[0];
      const startMinute = s0?.start_minute === null || s0?.start_minute === undefined ? undefined : Number(s0.start_minute);
      const tomorrowDay = nextWorkingDay(day);
      const assignedOn = (d: string, status: string) => sql<{ device_id: string; customer: string }>`
        select a.device_id, d.customer from truck_assignments a join deliveries d on d.id = a.delivery_id
        where d.plant_id = ${member.plantId} and a.day = ${d}::date and d.status = ${status} order by d.customer
      `;
      const [tPlans, tAssigned, todayAssigned] = await Promise.all([
        sql<{ device_id: string; stops: PlanStop[]; status: string; driver_name: string; start_at: string | null; depart_minute: number | null }>`
          select device_id, stops, status, driver_name, start_at::text as start_at, depart_minute from truck_day_plans where plant_id = ${member.plantId} and day = ${tomorrowDay}::date
        `,
        assignedOn(tomorrowDay, "issued"),
        assignedOn(day, "issued"),
      ]);
      const vehicles = devices.map((d) => ({ deviceId: d.id, name: d.name }));
      const planIn = (p: { device_id: string; stops: PlanStop[]; status: string; driver_name: string; start_at: string | null; depart_minute: number | null; end_at?: string | null }) => ({
        deviceId: p.device_id, driver: p.driver_name ?? "", status: p.status, startAt: p.start_at, departMinute: p.depart_minute === null ? null : Number(p.depart_minute), endAt: p.end_at ?? null, stops: p.stops,
      });
      // מוכנות לכל תחנה של פקע (rules/plan-vs-scan.ts partsReadiness), אותו כלל של הלוח ושל המחסן. הממתינות נקראות פעם אחת לשני הימים
      const jobs = await ds.waitingJobs(sql, member.plantId);
      const [scanToday, scanTomorrow] = await Promise.all([ds.planScanOfDay(sql, member.plantId, day, jobs), ds.planScanOfDay(sql, member.plantId, tomorrowDay, jobs)]);
      const readinessOf = (rows: typeof scanToday): StopReadiness => (deviceId, orderIds) => {
        const mine = rows.filter((r) => r.deviceId === deviceId && orderIds.includes(r.orderId));
        return mine.length ? { ready: mine.reduce((a, r) => a + r.ready, 0), left: mine.reduce((a, r) => a + r.inProduction, 0) } : null;
      };
      const today = dayRoutesOf({ day, devices: vehicles, plans: plans.map(planIn), assigned: todayAssigned.map((a) => ({ deviceId: a.device_id, customer: a.customer })), closedIds: closed, startMinute, readiness: readinessOf(scanToday),
        // the times update with the truck (the owner 16.12): pending stops from its last GPS point and now, the finish moves with them
        live: { nowMs: Date.now(), at: (id) => { const l = live.find((x) => x.deviceId === id)?.last; return l ? { lat: l.lat, lng: l.lng } : null; } } });
      const tomorrow = tomorrowPlanOf({ today: day, devices: vehicles, plans: tPlans.map(planIn), assigned: tAssigned.map((a) => ({ deviceId: a.device_id, customer: a.customer })), startMinute, readiness: readinessOf(scanTomorrow) });
      const map = liveMapOf({ s0, trucks, plans, live, closed });
      return {
        map,
        today,
        tomorrow,
        day,
        trucks: trucks.map((x) => ({ ...x, endAt: today.find((r) => r.deviceId === x.deviceId)?.endAt || x.endAt })),
        stops: { done: trucks.reduce((a, t) => a + t.done, 0), total: trucks.reduce((a, t) => a + t.total, 0) },
        lateNow: trucks.filter((t) => t.lateMin !== null && t.lateMin > 0).length,
        waiting: { notes: Number(w.n), late: Number(w.late), oldestDays: days(w.oldest) },
        problems: { stopped: alerts.length, skipped: plans.flatMap((p) => p.stops).filter((s) => s.skipped).length, requests: Number(requests[0]?.n ?? 0) },
        otif: { week, lastWeek },
        notInHash: { count: Number(hash[0]?.n ?? 0), oldestDays: days(hash[0]?.oldest ?? null) },
      };
    });
  });

/**
 * The dispatcher's truck locations (the owner 7.12: "שהסדרן יוכל לראות את המיקום של המשאית"): the same live map the owner home draws (liveMapOf),
 * for whoever opens the dispatch board (admin / production, and the owner). Read only; the owner's other numbers stay owner only.
 */
export const dispatchMapView = createServerFn({ method: "POST" })
  .validator(() => ({}))
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<OwnerMap>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireModule(member, "new_app");
      if (!hasRole(member, "admin", "production")) throw new MesError("המסך הזה לסדרן");
      const sql = await getSql();
      const day = israelYmd();
      const ds = await dispatchServer();
      const [devices, plans, live, alerts, settings] = await Promise.all([
        (await import("@/lib/mes/route-devices.server")).routeDevices(sql, member.plantId, { carriers: false }),
        sql<{ device_id: string; stops: PlanStop[] }>`select device_id, stops from truck_day_plans where plant_id = ${member.plantId} and day = ${day}::date`,
        ds.trucksLive(sql, member.plantId, day, Date.now(), 30),
        ds.stopAlerts(sql, member.plantId, day),
        sql<{ depot_lat: number | null; depot_lng: number | null }>`select depot_lat, depot_lng from truck_settings where plant_id = ${member.plantId}`,
      ]);
      const closed = await (await import("@/lib/mes/truck-plan.server")).closedStopIds(sql, member.plantId, plans.flatMap((p) => p.stops));
      return liveMapOf({ s0: settings[0], trucks: devices.map((d) => ({ deviceId: d.id, name: d.name, stopped: alerts.find((a) => a.deviceId === d.id)?.minutes ?? null })), plans, live, closed });
    });
  });

export type OwnerOrderJob = { orderId: string; jobNo: string; orderNo: string; customer: string; item: string; qty: number; rows: import("@/lib/mes/rules/order-trace").TraceRow[] };

/**
 * The owner searches an order (approved design "הזמנה אחת, שני יעדים", S02 · S22): by the customer's order number, the job number or a note number.
 * One row per part: state, where, the report that says so, who and when; GPS apart, "לא הוכחת מסירה". Read only (order-trace.server.ts).
 */
export const ownerOrderSearch = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ q: str(obj(input).q, 40) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<OwnerOrderJob[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireModule(member, "new_app");
      if (!hasRole(member, "owner")) throw new MesError("המסך הזה לבעלים");
      if (!data.q) return [];
      const sql = await getSql();
      const [{ orderTrace }, { traceRow }] = await Promise.all([import("@/lib/mes/order-trace.server"), import("@/lib/mes/rules/order-trace")]);
      const now = new Date();
      return (await orderTrace(sql, member.plantId, data.q)).map(({ parts, ...job }) => ({ ...job, rows: parts.map((p) => traceRow(p, now)) }));
    });
  });

/** the warehouse pickup, step 1: what of the scanned order the customer may take now, and what not (pickup-flow.server.ts) */
export const pickupPick = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ code: str(obj(input).code, 80) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<import("@/lib/mes/pickup-flow.server").PickupPick>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireModule(member, "new_app");
      requireWarehouse(member);
      (await import("./ship-scan")).requireScanner(member);
      return (await import("@/lib/mes/pickup-flow.server")).pickupPick(await getSql(), member, data.code);
    });
  });

/** the warehouse pickup, step 2: issue one pickup note of the marked pallets for the named receiver; then the receiver signs (signNotesTogether) */
export const pickupIssue = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const weights: Record<string, number> = {};
    for (const [k, v] of Object.entries(obj(o.weights))) if (Number(v) > 0) weights[str(k, 80)] = Number(v);
    return { code: str(o.code, 80), woNos: Array.isArray(o.woNos) ? o.woNos.slice(0, 200).map((x) => str(x, 80)) : [], receiver: str(o.receiver, 60), weights, hsCode: str(o.hsCode, 20) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<import("@/lib/mes/pickup-flow.server").PickupIssued>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireModule(member, "new_app");
      requireWarehouse(member);
      (await import("./ship-scan")).requireScanner(member);
      if (member.partnerId) throw new MesError("איסוף עצמי — במחסן שלנו");
      return (await import("@/lib/mes/pickup-flow.server")).pickupIssue(await getSql(), member, data);
    });
  });
