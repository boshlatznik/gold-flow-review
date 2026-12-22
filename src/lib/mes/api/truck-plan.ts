/**
 * ניהול → סידור יום (בעלים 4.11: "א", המשרד בוחר משאית והמערכת מסדרת). קריאה אחת לגוגל בלחיצה, בלי בדיקות ברקע.
 * מיקום נשלף פעם אחת למקום. גבול 3,000 תחנות בחודש נספר לפני הקריאה, כי התקציב בגוגל רק מתריע.
 */
import { createServerFn, createServerOnlyFn } from "@tanstack/react-start";
import type { DeliveryActor } from "@/lib/mes/delivery-actions.server";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction, type Sql } from "@/lib/db";
import type { PlaceSearch } from "@/lib/mes/rules/place-search";
import { israelYmd } from "@/lib/mes/rules/dates";
import { docLabel } from "@/lib/mes/rules/delivery-status";
import { noteLineDetails, splitShipInfo } from "@/lib/mes/rules/delivery-pack";
import { departureMinute, estimateOrder, MAX_STOPS_MONTH, type PlanStop } from "@/lib/mes/rules/route-plan";
import { MesError, obj, requireManager, requireMember, settle, str, type Result } from "./core";
import type { TripInfo } from "@/lib/mes/logix.server";
import { addressOneLine } from "@/lib/mes/rules/delivery-pack";
// .server modules load inside the handlers, never at the top (TanStack Start import protection, CTO review on #84)
const deliveryActionsServer = () => import("@/lib/mes/delivery-actions.server");
const truckPlanServer = () => import("@/lib/mes/truck-plan.server");
const googleRouteServer = () => import("@/lib/mes/google-route.server");
const logixServer = () => import("@/lib/mes/logix.server");

export type TruckSettings = { depotAddress: string; depotLat: number | null; depotLng: number | null; startMinute: number; endMinute: number; unloadMinutes: number; extraNoteMinutes: number; officePhone: string };
export type DayNote = { id: string; docNo: string; customer: string; address: string; hours: string; deviceId: string; issuedAt: string; lat: number | null; lng: number | null; pallets: number; palletNos: string[]; note: string; jobs: { orderId: string; jobNo: string; description: string; pallets: number; due: string; qty: number; details: string }[]; /** LOGIX 0 באג 1: יצאה ביום שעבר בסידור מאושר ולא נחתמה — "לא ידוע, ממתינה לאישור מסירה" */ unconfirmed: { day: string; truck: string } | null };
export type DayPlan = { deviceId: string; departMinute: number | null; status: string; stale: boolean; manual: boolean; trafficWarning: boolean; stops: PlanStop[]; polyline: string; startAt: string; endAt: string; computedAt: string; approvedAt: string; approvedBy: string; trip: TripInfo };
export type DayPlanView = { nowMinute: number; confirms: import("./stop-confirm").StopConfirmState[]; planned: { orderId: string; part: number; key: string; deviceId: string; label: string; planPallets: number | null; planQty: number | null }[]; planScan: import("@/lib/mes/rules/plan-vs-scan").PlanScanRow[]; tasks: import("@/lib/mes/truck-tasks.server").TaskView[]; checks: import("@/lib/mes/deliveries.server").PlanCheck[]; loadedPallets: string[]; capacities: { id: string; capacity: number; trailer: number }[]; phones: { id: string; name: string }[]; vehiclePhones: { deviceId: string; phoneId: string; usual: string }[]; jobs: import("@/lib/mes/rules/job-parts").WaitingJob[]; cards: import("@/lib/mes/dispatch.server").OrderCard[]; learned: { samples: number; base: number; perPallet: number; factor: number; legs: number }; day: string; devices: { id: string; name: string; phoneKind: "personal" | "work"; carrier: boolean }[]; notes: DayNote[]; shippedIds: string[]; hashCheck: { at: string; checked: number; marked: number; error: string } | null; plans: DayPlan[]; settings: TruckSettings; used: number; limit: number; ready: boolean };

const ymd = (v: unknown) => {
  const s = str(v, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : israelYmd();
};

export const dayPlanView = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ day: ymd(obj(input).day) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<DayPlanView>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      const sql = await getSql();
      const [devices, notes, plans, settings, used] = await Promise.all([
        (await import("@/lib/mes/route-devices.server")).routeDevices(sql, member.plantId),
        sql<{ id: string; doc_no: string; customer: string; ship_address: string; ship_info: string; ship_note: string; issued_at: string; device_id: string | null; ship_lat: number | null; ship_lng: number | null; pallets: number; pallet_nos: string[] | null }>`
          select d.id, d.doc_no, d.customer, d.ship_address, d.ship_info, coalesce(d.ship_note, '') as ship_note, d.issued_at::text as issued_at, a.device_id, d.ship_lat, d.ship_lng,
                 (case when d.pallets > 0 then d.pallets else (select coalesce(sum(l.pallets), 0) from delivery_lines l where l.delivery_id = d.id) end)::int as pallets,
                 (select jsonb_agg(p.wo_no order by p.wo_no) from delivery_pallets p where p.delivery_id = d.id) as pallet_nos
          from deliveries d left join truck_assignments a on a.delivery_id = d.id and a.day = ${data.day}
          where d.plant_id = ${member.plantId} and d.status = 'issued' and d.pod_name = '' and d.delivery_method <> 'pickup' and d.issued_at > now() - interval '60 days'
          order by d.customer, d.issued_at desc limit 250
        `,
        sql<{ device_id: string; depart_minute: number | null; status: string; stale: boolean; manual: boolean; traffic_warning: boolean; stops: PlanStop[]; polyline: string; start_at: string | null; end_at: string | null; computed_at: string | null; approved_at: string | null; approved_by_name: string; received_at: string | null }>`
          select device_id, depart_minute, status, stale, manual, traffic_warning, stops, polyline, start_at::text as start_at, end_at::text as end_at, computed_at::text as computed_at, approved_at::text as approved_at, approved_by_name, received_at::text as received_at
          from truck_day_plans where plant_id = ${member.plantId} and day = ${data.day}
        `,
        (await truckPlanServer()).truckSettings(sql, member.plantId),
        (await truckPlanServer()).usedStops(sql, member.plantId),
      ]);
      await (await import("@/lib/mes/note-pallets.server")).withNotePallets(sql, member.plantId, notes);
      const waiting = await (await import("@/lib/mes/dispatch.server")).waitingJobs(sql, member.plantId);
      // a note or a planned job left on a person's phone (not a route device) shows as waiting for a truck; nothing is written
      const routeIds = new Set(devices.map((d) => d.id));
      return {
        day: data.day,
        nowMinute: departureMinute(data.day, 0, null, Date.now()),
        devices: devices.map((d) => ({ id: d.id, name: d.name, phoneKind: d.phone_kind === "work" ? ("work" as const) : ("personal" as const), carrier: d.kind === "carrier" })),
        shippedIds: await (async () => {
          const ids = plans.flatMap((p) => p.stops.flatMap((s) => s.noteIds)).filter((id) => !/^(order|ext|task):/.test(id));
          const extDone = await (await import("./ext-shipments")).deliveredExtNoteIds(sql, member.plantId, data.day);
          if (!ids.length) return extDone;
          return [...(await sql<{ id: string }>`select id from deliveries where plant_id = ${member.plantId} and status = 'shipped' and id in (select jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb))`).map((r) => r.id), ...extDone];
        })(),
        hashCheck: await (async () => {
          const h = (await sql<{ at: string; checked: number; marked: number; error: string }>`select at::text as at, checked, marked, error from note_hash_checks where plant_id = ${member.plantId}`)[0];
          return h ? { at: h.at, checked: Number(h.checked), marked: Number(h.marked), error: h.error } : null;
        })(),
        notes: await (async () => {
          // מה בכל תעודה: הפקעות, שם העבודה וכמה משטחים מכל אחת (בעלים 17.11: "צריך להראות שם העבודה / מספר משטחים")
          const lines = notes.length
            ? await sql<{ delivery_id: string; order_id: string; job_no: string; description: string; pallets: number; due: string | null; qty: number; details: string | null; lot: string | null }>`
                select l.delivery_id, l.order_id, min(l.job_no) as job_no, min(o.description) as description, min(o.due_date)::text as due,
                       coalesce(sum(l.qty), 0)::int as qty, max(nullif(l.details, '')) as details, min(o.lot) as lot,
                       greatest(coalesce(sum(l.pallets), 0), (select count(*) from delivery_pallets p where p.delivery_id = l.delivery_id and p.order_id = l.order_id))::int as pallets
                from delivery_lines l join orders o on o.id = l.order_id
                where l.delivery_id = any(${notes.map((n) => n.id)}::text[])
                group by l.delivery_id, l.order_id
              `
            : [];
          // LOGIX 0 באג 1: הכלל מהשרת (note-day.server), אותו כלל לבוט, לשיבוץ ולחישוב
          const unknown = await (await import("@/lib/mes/note-day.server")).unconfirmedNotes(sql, member.plantId, notes.map((n) => n.id));
          return { lines, unknown };
        })().then(({ lines, unknown }) => notes.map((n) => ({
          unconfirmed: unknown.has(n.id) ? { day: unknown.get(n.id)!.day, truck: unknown.get(n.id)!.truck } : null,
          jobs: lines.filter((l) => l.delivery_id === n.id).map((l) => ({ orderId: l.order_id, jobNo: l.job_no, description: l.description, pallets: Number(l.pallets), due: l.due ?? "", qty: Number(l.qty), details: l.details ?? noteLineDetails(l.lot) })),
          id: n.id, docNo: docLabel(n.doc_no), customer: n.customer, address: addressOneLine(n.ship_address), hours: splitShipInfo(n.ship_info ?? "").hours, deviceId: n.device_id && routeIds.has(n.device_id) ? n.device_id : "", issuedAt: n.issued_at,
          lat: n.ship_lat === null ? null : Number(n.ship_lat), lng: n.ship_lng === null ? null : Number(n.ship_lng), pallets: Number(n.pallets), palletNos: n.pallet_nos ?? [], note: n.ship_note,
        }))),
        plans: await logixServer().then(({ tripKey, tripStatesShown }) => tripStatesShown(sql, member.plantId, plans.map((p) => ({ ...p, day: data.day })), Boolean(member.modules?.includes("logix_ops"))).then((trips) => plans.map((p) => ({ trip: trips.get(tripKey(data.day, p.device_id))!, deviceId: p.device_id, departMinute: p.depart_minute === null ? null : Number(p.depart_minute), status: p.status, stale: p.stale, manual: p.manual, trafficWarning: p.traffic_warning, stops: p.stops, polyline: p.polyline, startAt: p.start_at ?? "", endAt: p.end_at ?? "", computedAt: p.computed_at ?? "", approvedAt: p.approved_at ?? "", approvedBy: p.approved_by_name })))),
        settings,
        used,
        limit: MAX_STOPS_MONTH,
        ready: (await googleRouteServer()).googleRouteReady(),
        confirms: await (await import("./stop-confirm")).confirmationsOfDay(sql, member.plantId, data.day),
        planned: (await sql<{ order_id: string; part: number; device_id: string; job_no: string; customer: string; plan_pallets: number | null; plan_qty: number | null }>`
          select p.order_id, p.part, p.device_id, o.job_no, o.customer, p.plan_pallets, p.plan_qty from truck_planned_jobs p join orders o on o.id = p.order_id
          where p.plant_id = ${member.plantId} and p.day = ${data.day}::date and p.device_id is not null order by o.job_no, p.part
        `).filter((p) => routeIds.has(p.device_id)).map((p) => ({
          orderId: p.order_id,
          part: Number(p.part),
          key: Number(p.part) === 1 ? `order:${p.order_id}` : `order:${p.order_id}:${p.part}`,
          deviceId: p.device_id,
          label: `פקע ${p.job_no}${Number(p.part) > 1 ? ` (חלק ${p.part})` : ""} · ${p.customer}`,
          planPallets: p.plan_pallets === null ? null : Number(p.plan_pallets),
          planQty: p.plan_qty === null ? null : Number(p.plan_qty),
        })),
        planScan: await (await import("@/lib/mes/dispatch.server")).planScanOfDay(sql, member.plantId, data.day),
        // DISPATCH-V2: משימות לנהג — במאגר של היום (עם הסיבה) ומה שמשובץ ליום
        tasks: await (await import("@/lib/mes/truck-tasks.server")).tasksOfDay(sql, member.plantId, data.day),
        jobs: waiting,
        // DISPATCH-V2: הפריט, הפרטים והכמויות של כל הזמנה בלוח (תעודות, פקעות בממתין ומשובצות)
        cards: await (async () => {
          const ds = await import("@/lib/mes/dispatch.server");
          const fromNotes = notes.length ? (await sql<{ order_id: string }>`select distinct order_id from delivery_lines where delivery_id = any(${notes.map((n) => n.id)}::text[])`).map((r) => r.order_id) : [];
          const fromJobs = waiting.map((j) => j.orderId);
          const fromPlan = (await sql<{ order_id: string }>`select distinct order_id from truck_planned_jobs where plant_id = ${member.plantId} and day = ${data.day}::date`).map((r) => r.order_id);
          return ds.orderCards(sql, member.plantId, [...fromNotes, ...fromJobs, ...fromPlan]);
        })(),
        checks: await (await import("@/lib/mes/deliveries.server")).planChecks(sql, member.plantId, data.day),
        loadedPallets: (await sql<{ wo_no: string }>`select w.wo_no from pallet_loads l join work_orders w on w.id = l.wo_id where l.plant_id = ${member.plantId} and l.day = ${data.day}::date`).map((r) => r.wo_no),
        phones: (await sql<{ id: string; name: string }>`select id, name from driver_devices where plant_id = ${member.plantId} and revoked_at is null and active and token_hash is not null order by name`).map((r) => ({ id: r.id, name: r.name })),
        vehiclePhones: (await sql<{ id: string; phone_id: string | null; default_phone_id: string | null }>`
          select v.id, p.phone_id, v.default_phone_id from driver_devices v left join truck_day_plans p on p.device_id = v.id and p.day = ${data.day}::date
          where v.plant_id = ${member.plantId} and v.revoked_at is null and v.kind in ('vehicle', 'carrier') and v.active
        `).filter((r) => routeIds.has(r.id)).map((r) => ({ deviceId: r.id, phoneId: r.phone_id ?? "", usual: r.default_phone_id ?? "" })),
        capacities: devices.map((r) => ({ id: r.id, capacity: Number(r.capacity_pallets), trailer: Number(r.trailer_pallets) })),
        learned: await (async () => {
          const m = await (await truckPlanServer()).learnedModel(sql, member.plantId, settings);
          return { samples: m.samples, base: m.base, perPallet: m.perPallet, factor: m.factor, legs: m.legs };
        })(),
      };
    });
  });

async function markStale(sql: Sql, plantId: string, day: string, deviceIds: string[]) {
  await sql`update truck_day_plans set stale = true, status = case when status = 'approved' and received_at is not null then status else 'draft' end, approved_at = case when status = 'approved' and received_at is not null then approved_at else null end, approved_by_name = case when status = 'approved' and received_at is not null then approved_by_name else '' end where plant_id = ${plantId} and day = ${day} and device_id in (select jsonb_array_elements_text(${JSON.stringify(deviceIds)}::jsonb))`;
}

export const assignTruck = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { day: ymd(o.day), deliveryId: str(o.deliveryId, 80), deviceId: str(o.deviceId, 80), reason: str(o.reason, 200) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      const sql = await getSql();
      const doc = (await sql<{ id: string; delivery_method: string }>`select id, delivery_method from deliveries where id = ${data.deliveryId} and plant_id = ${member.plantId} and status = 'issued'`)[0];
      if (!doc) throw new MesError("התעודה כבר לא ממתינה למשלוח");
      if (data.deviceId && doc.delivery_method === "pickup") throw new MesError("איסוף עצמי — לא משובץ למשאית (הלקוח אוסף במפעל)");
      const before = (await sql<{ device_id: string }>`select device_id from truck_assignments where day = ${data.day} and delivery_id = ${data.deliveryId}`)[0]?.device_id ?? "";
      const nd = await import("@/lib/mes/note-day.server");
      if (data.deviceId) {
        await (await truckPlanServer()).deviceName(sql, member.plantId, data.deviceId);
        await nd.assertAssignable(sql, member, [data.deliveryId]);
      }
      // LOGIX 0 באג 6: אותו כותב כמו הלוח והבוט — התעודה יוצאת מכל יום אחר באותה טרנזקציה.
      // LOGIX שלב 4: בדיקת הסידור שהנהג קיבל בתוך הטרנזקציה (נועלת את שורות הסידור), גם לימים האחרים
      const { otherDays, moves } = await withTransaction(async (tx) => {
        await (await logixServer()).guardLockedChange(tx, member, "assignTruck", [{ day: data.day, deviceId: data.deviceId }, { day: data.day, deviceId: before }], data.reason);
        const moves = before && before !== data.deviceId ? await (await logixServer()).noteMoves(tx, member.plantId, data.day, [data.deliveryId], data.deviceId) : [];
        const r = await nd.placeNoteOnDay(tx, member, data.deliveryId, data.day, data.deviceId, "update", data.reason);
        return { otherDays: r.otherDays, moves };
      });
      await markStale(sql, member.plantId, data.day, [data.deviceId].filter(Boolean));
      // יצאה ממשאית: יורדת מהסידור שלה מיד, והסידור מחושב שוב
      if (before && before !== data.deviceId) await (await truckPlanServer()).afterNoteRemoved(sql, member.plantId, before, data.day);
      for (const o of otherDays) await (await truckPlanServer()).afterNoteRemoved(sql, member.plantId, o.deviceId, o.day);
      await (await logixServer()).notifyAgents(sql, member, moves);
      await (await deliveryActionsServer()).logUserAction(sql, member, "assignTruck", data);
      return true;
    });
  });

const dayDevice = (input: unknown) => {
  const o = obj(input);
  return { day: ymd(o.day), deviceId: str(o.deviceId, 80), reason: str(o.reason, 200) };
};

/** בדיקת הקלט — משותפת למסך ולבוט */
/**
 * pins (DISPATCH-V2, the owner 1.12): התחנות הנעוצות בראש המסלול, בסדר שלהן ("הראשון קבוע, השאר מסתדר לבד").
 * לא נשלח = הנעוצות שבסידור נשמרות; [] = מבטלים נעיצה.
 */
export const computeDayPlanInput = (input: unknown) => {
  const o = obj(input);
  return { ...dayDevice(input), ...(Array.isArray(o.pins) ? { pins: o.pins.map((k) => str(k, 500)).filter(Boolean).slice(0, 40) } : {}) };
};

/** הפעולה עצמה — אותה פעולה מהמסך (computeDayPlan) ומהבוט (/api/bot) */
export const computeDayPlanCore = createServerOnlyFn(async (member: DeliveryActor, data: ReturnType<typeof computeDayPlanInput>): Promise<boolean> => {
  const sql = await getSql();
  const lx = await logixServer();
  // LOGIX-1: סירוב לפני הקריאה לגוגל (בלי נעילה ובלי יומן); הבדיקה הקובעת והכתיבה של הסידור בטרנזקציה אחת, בתוך computePlan
  await lx.refuseLockedChange(sql, member, [data], data.reason);
  await (await truckPlanServer()).computePlan(sql, member.plantId, data.deviceId, data.day, undefined, (tx) => lx.guardLockedChange(tx, member, "computeDayPlan", [data], data.reason), "pins" in data ? data.pins : undefined);
  await (await deliveryActionsServer()).logUserAction(sql, member, "computeDayPlan", data);
  return true;
});

export const computeDayPlan = createServerFn({ method: "POST" })
  .validator(computeDayPlanInput)
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      return computeDayPlanCore(member, data);
    });
  });

/** שינוי סדר ביד: הקו של גוגל כבר לא מתאים לסדר, והשעות הן הערכה */
/** בדיקת הקלט — משותפת למסך ולבוט */
export const saveStopOrderInput = (input: unknown) => {
    const o = obj(input);
    return { ...dayDevice(input), keys: Array.isArray(o.keys) ? o.keys.map((k) => str(k, 500)).slice(0, 40) : [] };
  };

/** הפעולה עצמה — אותה פעולה מהמסך (saveStopOrder) ומהבוט (/api/bot) */
export const saveStopOrderCore = createServerOnlyFn(async (member: DeliveryActor, data: ReturnType<typeof saveStopOrderInput>): Promise<boolean> => {
  const [lx, tp, da] = await Promise.all([logixServer(), truckPlanServer(), deliveryActionsServer()]);
  // LOGIX-1: הסידור ננעל, נבדק ונכתב בטרנזקציה אחת — שני שינויים באותו רגע לא דורסים זה את זה, והנהג לא "מקבל" באמצע
  return withTransaction(async (tx) => {
    const plan = (await tx<{ stops: PlanStop[]; status: string; received_at: string | null }>`select stops, status, received_at::text as received_at from truck_day_plans where device_id = ${data.deviceId} and day = ${data.day} and plant_id = ${member.plantId} for update`)[0];
    if (!plan) throw new MesError("עוד אין סידור למשאית הזו");
    await lx.guardLockedChange(tx, member, "saveStopOrder", [data], data.reason);
    const byKey = new Map(plan.stops.map((s) => [s.key, s]));
    if (data.keys.length !== plan.stops.length || data.keys.some((k) => !byKey.has(k))) throw new MesError("הרשימה השתנתה. פותחים מחדש ומסדרים שוב.");
    // DISPATCH-V2: סידור חי — תחנה שהסתיימה נעולה במקומה, והסידור נשאר מאושר (הנהג מקבל מיד, "המסלול עודכן")
    const live = (await import("@/lib/mes/rules/live-plan")).isLivePlan(plan);
    if (live) {
      const { doneKeys, liveOrderProblem } = await import("@/lib/mes/rules/live-plan");
      const problem = liveOrderProblem(plan.stops.map((s) => s.key), data.keys, doneKeys(plan.stops, await tp.closedStopIds(tx, member.plantId, plan.stops)));
      if (problem) throw new MesError(problem);
    }
    const s = await tp.truckSettings(tx, member.plantId);
    if (s.depotLat === null || s.depotLng === null) throw new MesError("קודם ממלאים את כתובת המפעל בהגדרות למטה");
    const start = departureMinute(data.day, s.startMinute, await tp.departOverride(tx, data.deviceId, data.day), Date.now());
    const ordered = estimateOrder(data.keys.map((k) => byKey.get(k)!), { ...s, depotLat: s.depotLat, depotLng: s.depotLng, startMinute: start }, data.day);
    await tx`
      update truck_day_plans set stops = ${JSON.stringify(ordered)}::jsonb, polyline = '', manual = true,
        status = case when ${live} then status else 'draft' end, approved_at = case when ${live} then approved_at else null end, approved_by_name = case when ${live} then approved_by_name else '' end
      where device_id = ${data.deviceId} and day = ${data.day} and plant_id = ${member.plantId}
    `;
    await da.logUserAction(tx, member, "saveStopOrder", data);
    return true;
  });
});

export const saveStopOrder = createServerFn({ method: "POST" })
  .validator(saveStopOrderInput)
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      return saveStopOrderCore(member, data);
    });
  });

/** בדיקת הקלט — משותפת למסך ולבוט */
export const approveDayPlanInput = (input: unknown) => ({ ...dayDevice(input), approve: obj(input).approve !== false });

/** הפעולה עצמה — אותה פעולה מהמסך (approveDayPlan) ומהבוט (/api/bot) */
export const approveDayPlanCore = createServerOnlyFn(async (member: DeliveryActor, data: ReturnType<typeof approveDayPlanInput>): Promise<boolean> => {
  // LOGIX 0ב (הבעלים 19.11): "אדם מאשר". קבוע בקוד, לא מתג: גם קריאה מקוד אחר בשם הבוט נדחית, לאישור ולביטול אישור
  if ((await deliveryActionsServer()).isBot(member)) throw new MesError("רק אדם מאשר סידור. הבוט מציע, והמשרד מאשר במסך");
  const [lx, da] = await Promise.all([logixServer(), deliveryActionsServer()]);
  // LOGIX-1: שורת הסידור ננעלת (FOR UPDATE), והבדיקות, הכתיבה והיומן בטרנזקציה אחת. שני אישורים (או אישור ושינוי) באותו רגע רצים זה אחרי זה:
  // השני רואה את מה שהראשון כתב — סידור לא נשאר "מאושר" אחרי שסומן לחישוב מחדש, וביטול אישור לא מפספס "אצל הנהג"
  return withTransaction(async (tx) => {
    const plan = (await tx<{ stale: boolean }>`select stale from truck_day_plans where device_id = ${data.deviceId} and day = ${data.day} and plant_id = ${member.plantId} for update`)[0];
    if (!plan) throw new MesError("עוד אין סידור למשאית הזו");
    if (data.approve && plan.stale) throw new MesError("התעודות השתנו אחרי החישוב. מחשבים שוב ואז מאשרים.");
    // LOGIX שלב 4: בדיקות לפני אישור. מתג logix_blocks כבוי — אזהרה ביומן; דולק — חסימה. ביטול אישור של סידור שהנהג קיבל — סיבה
    const warnings = data.approve ? await lx.approvalChecks(tx, member.plantId, data.day, data.deviceId) : await lx.guardLockedChange(tx, member, "unapproveDayPlan", [data], data.reason);
    if (data.approve && warnings.length && (await lx.logixSwitch(tx, member.plantId, "logix_blocks"))) throw new MesError(`אי אפשר לאשר: ${warnings.join(" · ")}`);
    // אישור מחדש: "אצל הנהג" מחכה למשיכה הבאה של הטלפון
    await tx`
      update truck_day_plans set status = ${data.approve ? "approved" : "draft"}, approved_at = ${data.approve ? new Date().toISOString() : null}::timestamptz, approved_by_name = ${data.approve ? member.displayName : ""},
        received_at = case when ${data.approve} then null else received_at end
      where device_id = ${data.deviceId} and day = ${data.day} and plant_id = ${member.plantId}
    `;
    await da.logUserAction(tx, member, "approveDayPlan", data.approve && warnings.length ? { ...data, warnings } : data);
    return true;
  });
});

export const approveDayPlan = createServerFn({ method: "POST" })
  .validator(approveDayPlanInput)
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      return approveDayPlanCore(member, data);
    });
  });

/** כתובת שגוגל לא מצא: מדביקים מיקום מהמפה */
/** בדיקת הקלט — משותפת למסך ולבוט */
export const setNotePlaceInput = (input: unknown) => {
    const o = obj(input);
    return { ...dayDevice(input), noteId: str(o.noteId, 80), place: str(o.place, 600) };
  };

/** הפעולה עצמה — אותה פעולה מהמסך (setNotePlace) ומהבוט (/api/bot) */
export const setNotePlaceCore = createServerOnlyFn(async (member: DeliveryActor, data: ReturnType<typeof setNotePlaceInput>): Promise<boolean> => {
  const at = (await truckPlanServer()).readLatLng(data.place);
  if (!at) throw new MesError("מדביקים קישור מוויז או מגוגל מפות, או מיקום כמו 32.0853, 34.7818 (בישראל)");
  const [lx, da] = await Promise.all([logixServer(), deliveryActionsServer()]);
  // LOGIX-1: בדיקת הסידור הנעול והכתיבה בטרנזקציה אחת
  return withTransaction(async (tx) => {
    await lx.guardLockedChange(tx, member, "setNotePlace", [data], data.reason);
    const rows = await tx<{ ship_location_id: string | null }>`
      update deliveries set ship_lat = ${at.lat}, ship_lng = ${at.lng}, ship_geo_quality = '' where id = ${data.noteId} and plant_id = ${member.plantId} returning ship_location_id
    `;
    if (!rows[0]) throw new MesError("התעודה לא נמצאה");
    if (rows[0].ship_location_id) await tx`update customer_ship_locations set lat = ${at.lat}, lng = ${at.lng}, geo_quality = '' where id = ${rows[0].ship_location_id} and plant_id = ${member.plantId}`;
    await markStale(tx, member.plantId, data.day, [data.deviceId]);
    await da.logUserAction(tx, member, "setNotePlace", data);
    return true;
  });
});

export const setNotePlace = createServerFn({ method: "POST" })
  .validator(setNotePlaceInput)
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      return setNotePlaceCore(member, data);
    });
  });

export const saveTruckSettings = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const minute = (v: unknown, fallback: number, max: number) => {
      const n = Math.trunc(Number(v));
      return Number.isFinite(n) && n >= 0 && n <= max ? n : fallback;
    };
    return {
      depot: str(o.depot, 200),
      startMinute: minute(o.startMinute, 450, 1439),
      endMinute: minute(o.endMinute, 1020, 1439),
      unloadMinutes: minute(o.unloadMinutes, 20, 240),
      extraNoteMinutes: minute(o.extraNoteMinutes, 5, 120),
      officePhone: str(o.officePhone, 30).replace(/[^0-9+\-\s]/g, "").trim(),
    };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      if (data.startMinute >= data.endMinute) throw new MesError("שעת הסיום צריכה להיות אחרי שעת היציאה");
      const sql = await getSql();
      const cur = await (await truckPlanServer()).truckSettings(sql, member.plantId);
      let { depotLat, depotLng } = cur;
      const typed = (await truckPlanServer()).readLatLng(data.depot);
      if (typed) ({ lat: depotLat, lng: depotLng } = typed);
      else if (data.depot !== cur.depotAddress || depotLat === null) {
        if (!data.depot) {
          depotLat = depotLng = null;
        } else if ((await googleRouteServer()).googleRouteReady()) {
          if (!(await (await truckPlanServer()).reserve(sql, member.plantId, "geocodes", 1))) throw new MesError("הגענו לגבול איתור הכתובות החודש");
          const found = await (await googleRouteServer()).geocodeAddress(data.depot).catch((await truckPlanServer()).googleProblem);
          if (!found) throw new MesError("גוגל לא מצא את כתובת המפעל. אפשר להדביק מיקום מהמפה, למשל 32.0853, 34.7818");
          ({ lat: depotLat, lng: depotLng } = found);
        } else {
          throw new MesError("החישוב עוד לא מחובר לגוגל. בינתיים מדביקים מיקום מהמפה, למשל 32.0853, 34.7818");
        }
      }
      await sql`
        insert into truck_settings (plant_id, depot_address, depot_lat, depot_lng, start_minute, end_minute, unload_minutes, extra_note_minutes, office_phone)
        values (${member.plantId}, ${data.depot}, ${depotLat}, ${depotLng}, ${data.startMinute}, ${data.endMinute}, ${data.unloadMinutes}, ${data.extraNoteMinutes}, ${data.officePhone})
        on conflict (plant_id) do update set depot_address = excluded.depot_address, depot_lat = excluded.depot_lat, depot_lng = excluded.depot_lng,
          start_minute = excluded.start_minute, end_minute = excluded.end_minute, unload_minutes = excluded.unload_minutes, extra_note_minutes = excluded.extra_note_minutes, office_phone = excluded.office_phone
      `;
      await (await deliveryActionsServer()).logUserAction(sql, member, "saveTruckSettings", data);
      return true;
    });
  });

/** שעת יציאה למשאית ביום מסוים (בעלים 17.11). minute null = לפי ההגדרות. סידור קיים צריך חישוב מחדש ואישור */
/** בדיקת הקלט — משותפת למסך ולבוט */
export const setDepartureInput = (input: unknown) => {
    const o = obj(input);
    const m = o.minute === null || o.minute === "" || o.minute === undefined ? null : Math.round(Number(o.minute));
    return { day: ymd(o.day), deviceId: str(o.deviceId, 80), minute: m !== null && Number.isFinite(m) && m >= 0 && m < 1440 ? m : null, reason: str(o.reason, 200) };
  };

/** הפעולה עצמה — אותה פעולה מהמסך (setDeparture) ומהבוט (/api/bot) */
export const setDepartureCore = createServerOnlyFn(async (member: DeliveryActor, data: ReturnType<typeof setDepartureInput>): Promise<boolean> => {
  const [lx, tp, da] = await Promise.all([logixServer(), truckPlanServer(), deliveryActionsServer()]);
  // LOGIX-1: בדיקת הסידור הנעול והכתיבה בטרנזקציה אחת
  return withTransaction(async (tx) => {
    await tp.deviceName(tx, member.plantId, data.deviceId);
    await lx.guardLockedChange(tx, member, "setDeparture", [data], data.reason);
    await tx`
      insert into truck_day_plans (plant_id, device_id, day, depart_minute) values (${member.plantId}, ${data.deviceId}, ${data.day}::date, ${data.minute})
      on conflict (device_id, day) do update set depart_minute = excluded.depart_minute,
        stale = truck_day_plans.stale or jsonb_array_length(truck_day_plans.stops) > 0,
        status = case when jsonb_array_length(truck_day_plans.stops) > 0 then 'draft' else truck_day_plans.status end,
        approved_at = case when jsonb_array_length(truck_day_plans.stops) > 0 then null else truck_day_plans.approved_at end
        where truck_day_plans.plant_id = excluded.plant_id
    `;
    await da.logUserAction(tx, member, "setDeparture", data);
    return true;
  });
});

export const setDeparture = createServerFn({ method: "POST" })
  .validator(setDepartureInput)
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      return setDepartureCore(member, data);
    });
  });

// ───────────── חיפוש מקום לפי שם בגוגל (בעלים 18.11: "תעשה חיפוש מגוגל שיביא לקוח כב"; הבעלים 3.12: כמו בווייז) ─────────────

/**
 * עד 5 מקומות בישראל לטקסט חופשי, או מצב: "לא הופעל" (אין מפתח / Places לא פתוח בפרויקט) / "עצור" (יותר מדי חיפושים).
 * בוחרים אחד, והוא נשמר דרך setDeliveryPlace / מקומות האספקה של הלקוח / setNotePlace. תוצאות במטמון 30 יום, ורק החטאה נספרת במכסה.
 */
export const findPlaces = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ text: str(obj(input).text, 200).trim() }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<PlaceSearch>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      return (await import("@/lib/mes/place-search.server")).placeSearchFor(member.plantId, context.userId, data.text);
    });
  });
