/**
 * לוח סידור משלוחים (בעלים 17.11): בקשות שינוי מסלול מהנהג, תעודה שסופקה בלי חתימה, ומצב חי של כל משאית.
 *
 * בקשה לשינוי סדר: אצל הנהג הסדר החדש חל מיד (plan() מסדר לפי הבקשה הפתוחה), והמשרד מאשר או דוחה.
 * אישור: הסידור עצמו מסודר מחדש ונשאר מאושר. דחייה: הטלפון מקבל שוב את הסדר המקורי, עם הודעה.
 * שלושה סוגים: order (הנהג הזיז תחנה), skip (דילג, התחנה לסוף), arrived (חתם אצל לקוח שלא היה הבא בתור — נפתחת לבד).
 */
import { type Sql } from "@/lib/db";
import { israelYmd } from "@/lib/mes/rules/dates";
import { deliveryMethodOf, partMethodOf } from "@/lib/mes/rules/delivery-method";
import { docLabel } from "@/lib/mes/rules/delivery-status";
import { addressIsDefault, addressOneLine } from "@/lib/mes/rules/delivery-pack";
import { parseSpec } from "@/lib/mes/catalog";
import { departureMinute, estimateOrder, type PlanStop } from "@/lib/mes/rules/route-plan";
import { liveEtas } from "@/lib/mes/rules/live-eta";
import { afterNoteRemoved, departOverride, truckSettings } from "@/lib/mes/truck-plan.server";
import { afterSigned } from "@/lib/mes/api/delivery";

export type RouteRequestKind = "order" | "skip" | "arrived";
export const REQUEST_KIND_LABEL: Record<RouteRequestKind, string> = { order: "שינה את סדר התחנות", skip: "דילג על תחנה", arrived: "הגיע ללקוח לא לפי הסדר" };

export type RouteRequestRow = { id: string; device_id: string; day: string; kind: RouteRequestKind; reason: string; stop_key: string; keys: string[]; before_keys: string[]; status: string; created_at: string; decided_at: string | null; decided_by_name: string };

/** הסדר של key לפי רשימה: מה שברשימה לפי הרשימה, השאר אחריהם בסדר הקודם */
export function orderByKeys<T extends { key: string }>(stops: T[], keys: string[]): T[] {
  const at = new Map(keys.map((k, i) => [k, i]));
  return stops
    .map((s, i) => ({ s, i }))
    .sort((a, b) => (at.get(a.s.key) ?? keys.length + a.i) - (at.get(b.s.key) ?? keys.length + b.i))
    .map((x) => x.s);
}

export async function openRequest(sql: Sql, plantId: string, deviceId: string, day: string): Promise<RouteRequestRow | null> {
  return (
    (await sql<RouteRequestRow>`
      select id, device_id, day::text as day, kind, reason, stop_key, keys, before_keys, status, created_at::text as created_at, decided_at::text as decided_at, decided_by_name
      from route_requests where plant_id = ${plantId} and device_id = ${deviceId} and day = ${day}::date and status = 'pending' order by created_at desc limit 1
    `)[0] ?? null
  );
}

/** הבקשה האחרונה של היום, לטלפון: פתוחה, או שהוחלט עליה (כדי להראות לנהג פעם אחת) */
export async function lastRequest(sql: Sql, plantId: string, deviceId: string, day: string): Promise<RouteRequestRow | null> {
  return (
    (await sql<RouteRequestRow>`
      select id, device_id, day::text as day, kind, reason, stop_key, keys, before_keys, status, created_at::text as created_at, decided_at::text as decided_at, decided_by_name
      from route_requests where plant_id = ${plantId} and device_id = ${deviceId} and day = ${day}::date order by created_at desc limit 1
    `)[0] ?? null
  );
}

/**
 * בקשה חדשה מהטלפון. בקשה פתוחה קודמת של אותה משאית באותו יום מתחלפת (הסדר האחרון של הנהג הוא מה שנבדק),
 * והמשימה שלה עוברת לבקשה החדשה, כדי שלא יצטברו משימות.
 */
export async function createRouteRequest(
  sql: Sql,
  device: { id: string; plant_id: string; name: string },
  input: { kind: RouteRequestKind; reason: string; stopKey: string; keys: string[]; beforeKeys: string[]; customer: string },
): Promise<string> {
  const day = israelYmd();
  const prev = await openRequest(sql, device.plant_id, device.id, day);
  if (prev && JSON.stringify(prev.keys) === JSON.stringify(input.keys)) return prev.id;
  const id = crypto.randomUUID();
  const title = `${device.name}: ${REQUEST_KIND_LABEL[input.kind]}`;
  const detail = `${input.customer ? `${input.customer}. ` : ""}${input.reason ? `סיבה: ${input.reason}. ` : ""}מאשרים או דוחים בסידור משלוחים.`;
  let taskId = prev?.id ? (await sql<{ task_id: string | null }>`select task_id from route_requests where id = ${prev.id} and plant_id = ${device.plant_id}`)[0]?.task_id ?? null : null;
  if (prev) await sql`update route_requests set status = 'replaced', decided_at = now() where id = ${prev.id} and plant_id = ${device.plant_id}`;
  if (taskId) {
    await sql`update tasks set title = ${title}, description = ${detail}, status = 'todo' where id = ${taskId} and plant_id = ${device.plant_id}`;
  } else {
    taskId = crypto.randomUUID();
    await sql`
      insert into tasks (id, plant_id, title, description, status, priority, assignee_role, start_date, due_date)
      values (${taskId}, ${device.plant_id}, ${title}, ${detail}, 'todo', 'high', 'admin', ${day}::date, ${day}::date)
    `;
  }
  // הבסיס להשוואה: מה שהיה לפני הבקשה הראשונה של הרצף
  const before = prev?.before_keys?.length ? prev.before_keys : input.beforeKeys;
  await sql`
    insert into route_requests (id, plant_id, device_id, day, kind, reason, stop_key, keys, before_keys, task_id)
    values (${id}, ${device.plant_id}, ${device.id}, ${day}::date, ${input.kind}, ${input.reason.slice(0, 200)}, ${input.stopKey}, ${JSON.stringify(input.keys)}::jsonb, ${JSON.stringify(before)}::jsonb, ${taskId})
  `;
  return id;
}

/**
 * אישור: הסידור מסודר לפי הבקשה ונשאר מאושר (השעות הערכה, כמו בסדר ביד). דחייה: לא נוגעים בסידור, הטלפון חוזר לסדר שלו.
 */
export async function decideRouteRequest(sql: Sql, plantId: string, id: string, approve: boolean, by: string): Promise<{ deviceId: string; day: string } | null> {
  const req = (await sql<RouteRequestRow & { task_id: string | null }>`
    select id, device_id, day::text as day, kind, reason, stop_key, keys, before_keys, status, task_id, created_at::text as created_at, decided_at::text as decided_at, decided_by_name
    from route_requests where id = ${id} and plant_id = ${plantId} for update
  `)[0];
  if (!req || req.status !== "pending") return null;
  if (approve) {
    const plan = (await sql<{ stops: PlanStop[] }>`select stops from truck_day_plans where device_id = ${req.device_id} and day = ${req.day}::date`)[0];
    if (plan && plan.stops.length) {
      const s = await truckSettings(sql, plantId);
      const reordered = orderByKeys(plan.stops, req.keys);
      const stops =
        s.depotLat === null || s.depotLng === null
          ? reordered
          : estimateOrder(reordered, { ...s, depotLat: s.depotLat, depotLng: s.depotLng, startMinute: departureMinute(req.day, s.startMinute, await departOverride(sql, req.device_id, req.day), Date.now()) }, req.day);
      // הסידור נשאר מאושר: הנהג כבר בדרך, והמשרד אישר את השינוי
      await sql`update truck_day_plans set stops = ${JSON.stringify(stops)}::jsonb, polyline = '', manual = true where device_id = ${req.device_id} and day = ${req.day}::date`;
    }
  }
  await sql`update route_requests set status = ${approve ? "approved" : "declined"}, decided_at = now(), decided_by_name = ${by} where id = ${id}`;
  if (req.task_id) await sql`update tasks set status = 'done' where id = ${req.task_id}`;
  return { deviceId: req.device_id, day: req.day };
}

/**
 * אחרי חתימה בטלפון: אם נשארה לפניה תחנה שלא נמסרה, הנהג נסע בסדר אחר — נפתחת בקשה לבד (בעלים 17.11: "אם מחליף מסלול יתקבל בקשה אוטומטית").
 * הסדר המוצע: התחנה שנחתמה לפני התחנה הראשונה שעוד לא נמסרה.
 */
export async function noticeOutOfOrder(sql: Sql, device: { id: string; plant_id: string; name: string }, signedIds: string[]): Promise<boolean> {
  if (!signedIds.length) return false;
  const day = israelYmd();
  const row = (await sql<{ stops: PlanStop[] }>`select stops from truck_day_plans where plant_id = ${device.plant_id} and device_id = ${device.id} and day = ${day}::date and status = 'approved'`)[0];
  if (!row) return false;
  const open = await openRequest(sql, device.plant_id, device.id, day);
  const route = orderByKeys(row.stops.filter((s) => !s.blocked && !s.skipped), open?.keys ?? []);
  const i = route.findIndex((s) => s.noteIds.some((id) => signedIds.includes(id)));
  if (i <= 0) return false;
  const ids = route.flatMap((s) => s.noteIds);
  const shipped = new Set(
    (await sql<{ id: string }>`select id from deliveries where plant_id = ${device.plant_id} and id in (select jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb)) and status = 'shipped'`).map((r) => r.id),
  );
  const done = (s: PlanStop) => s.noteIds.length > 0 && s.noteIds.every((id) => shipped.has(id));
  const j = route.findIndex((s, k) => k < i && !done(s));
  if (j < 0) return false;
  const stop = route[i]!;
  const already = (await sql`select 1 from route_requests where plant_id = ${device.plant_id} and device_id = ${device.id} and day = ${day}::date and kind = 'arrived' and stop_key = ${stop.key}`).length > 0;
  if (already) return false;
  const moved = [...route];
  moved.splice(i, 1);
  moved.splice(j, 0, stop);
  await createRouteRequest(sql, device, {
    kind: "arrived",
    reason: `נמסר ל${stop.customer} לפני ${route[j]!.customer}`,
    stopKey: stop.key,
    keys: moved.map((s) => s.key),
    beforeKeys: route.map((s) => s.key),
    customer: stop.customer,
  });
  return true;
}

export const DELIVERED_REASONS = ["יצא במערכת הישנה", "נמסר בלי חתימה", "הלקוח אסף בעצמו", "סופק לפי חשבשבת", "אחר"] as const;

/**
 * תעודה שסופקה אבל לא נחתמה כאן (בעלים 17.11: "חלק מהתעודות כבר סופקו - נא לסנכרן מול החשבשבת ... או סימון כיצא").
 * כמו חתימה: סטטוס "נשלחה", שורה ביומן, תנועה בפקעות וסגירה (afterSigned) — ואפשר לבטל כמו חתימה (pod_closed_wos).
 * יוצאת גם מכל סידור שהיא בו, והסידור של המשאית מתעדכן.
 */
export async function deliverWithoutSignature(
  sql: Sql,
  member: { plantId: string; userId: string; displayName: string },
  id: string,
  reason: string,
  method: "manual" | "hash",
): Promise<{ docNo: string; closedJobs: string[]; trucks: { deviceId: string; day: string }[] } | null> {
  const rows = await sql<{ id: string; doc_no: string }>`
    update deliveries
    set pod_name = ${`סומנה כנמסרה · ${reason}`}, pod_signer = '', pod_signed_at = now(), pod_method = ${method}, pod_device_id = null, pod_gaps = '[]'::jsonb,
        status = 'shipped', shipped_at = now(), shipped_by_name = ${member.displayName}
    where id = ${id} and plant_id = ${member.plantId} and status = 'issued' and pod_name = ''
    returning id, doc_no
  `;
  const doc = rows[0];
  if (!doc) return null;
  await sql`
    insert into delivery_events (id, plant_id, delivery_id, action, detail, user_name)
    values (${crypto.randomUUID()}, ${member.plantId}, ${id}, 'ship', ${`סומנה כנמסרה בלי חתימה: ${reason}`.slice(0, 500)}, ${member.displayName})
  `;
  const closed = await afterSigned(member.plantId, member.userId, doc, `סומנה כנמסרה: ${reason}`, sql);
  await sql`update deliveries set pod_closed_wos = ${JSON.stringify(closed.ids)}::jsonb where id = ${id}`;
  const trucks = await sql<{ device_id: string; day: string }>`
    delete from truck_assignments where delivery_id = ${id} and day >= ${israelYmd()}::date returning device_id, day::text as day
  `;
  return { docNo: docLabel(doc.doc_no), closedJobs: closed.woNos, trucks: trucks.map((t) => ({ deviceId: t.device_id, day: t.day })) };
}

/** אחרי שתעודות יצאו מסידורים: כל משאית מתעדכנת פעם אחת */
export async function refreshTrucks(sql: Sql, plantId: string, trucks: { deviceId: string; day: string }[]) {
  const seen = new Set<string>();
  for (const t of trucks) {
    const k = `${t.deviceId}|${t.day}`;
    if (seen.has(k)) continue;
    seen.add(k);
    await afterNoteRemoved(sql, plantId, t.deviceId, t.day);
  }
}

export type TruckLive = {
  deviceId: string;
  phoneKind: "personal" | "work" | "vehicle";
  last: { lat: number; lng: number; at: string; speed: number | null } | null;
  /** a company device in the vehicle (rules/company-device.ts): minutes since its last point, always (not only on a route); null for other phones */
  silentMin: number | null;
  /** נקודה ב־10 הדקות האחרונות */
  live: boolean;
  moving: boolean;
  done: number;
  total: number;
  /** the next stop: eta live (rules/live-eta.ts) on today's approved route, planned = the plan's time */
  next: { customer: string; eta: string; planned: string } | null;
  /** דקות איחור מול התחנה הבאה (שלילי = מקדים), null בלי שעה */
  lateMin: number | null;
};

const LIVE_MS = 10 * 60_000;

/** מצב חי לכל משאית ביום: המיקום האחרון, כמה נמסר, התחנה הבאה וכמה מאחרים. קריאה קלה, למסך שמתרענן */
export async function trucksLive(sql: Sql, plantId: string, day: string, nowMs = Date.now(), lastKnownDays = 0): Promise<TruckLive[]> {
  const devices = await (await import("@/lib/mes/route-devices.server")).routeDevices(sql, plantId, { carriers: false });
  if (!devices.length) return [];
  const { COMPANY_LAST_DAYS, phoneKindOf, silentMinutes } = await import("@/lib/mes/rules/company-device");
  // a company device in the vehicle is shown always: its last point however old (bounded), the others as before (18 hours)
  // lastKnownDays > 0 (the owner map, the owner 2.12): every truck's last point however old, up to that many days — not only the last 18 hours
  const company = devices.filter((d) => lastKnownDays > 0 || phoneKindOf(d.phone_kind) === "vehicle").map((d) => d.id);
  // one newest point per device through the primary key (device_id, at): before 13.12 (code review) a "distinct on" over every point of
  // the plant in the window, up to 30 days of GPS on each 30-60 s poll of the owner map, the board and the warehouse phone
  const points = await sql<{ device_id: string; at: string; lat: number; lng: number; speed: number | null }>`
    select d.id as device_id, p.at, p.lat, p.lng, p.speed
    from unnest(${devices.map((d) => d.id)}::text[]) as d(id)
    cross join lateral (
      select t.at::text as at, t.lat, t.lng, t.speed from truck_points t
      where t.device_id = d.id and t.plant_id = ${plantId}
        and t.at > now() - case when d.id = any(${company}::text[]) then make_interval(days => ${Math.max(COMPANY_LAST_DAYS, lastKnownDays)}) else interval '18 hours' end
      order by t.at desc limit 1
    ) p
  `;
  const plans = await sql<{ device_id: string; stops: PlanStop[]; status: string }>`select device_id, stops, status from truck_day_plans where plant_id = ${plantId} and day = ${day}::date`;
  const ids = plans.flatMap((p) => p.stops.flatMap((s) => s.noteIds));
  const shipped = new Set(
    ids.length ? (await sql<{ id: string }>`select id from deliveries where plant_id = ${plantId} and id in (select jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb)) and status = 'shipped'`).map((r) => r.id) : [],
  );
  return devices.map((d) => {
    const p = points.find((x) => x.device_id === d.id);
    const plan = plans.find((x) => x.device_id === d.id);
    const route = (plan?.stops ?? []).filter((s) => !s.blocked && !s.skipped && s.noteIds.length > 0);
    const isDone = (s: PlanStop) => s.noteIds.every((id) => shipped.has(id));
    const next = route.find((s) => !isDone(s)) ?? null;
    const at = p ? Date.parse(p.at) : 0;
    const live = Boolean(p) && nowMs - at < LIVE_MS;
    const running = plan?.status === "approved" && day === israelYmd();
    const lateMin = next?.eta && running ? Math.round((nowMs - Date.parse(next.eta)) / 60_000) : null;
    const nextEta = next && running ? (liveEtas({ stops: route, done: new Set(route.filter(isDone).map((s) => s.key)), at: p ? { lat: Number(p.lat), lng: Number(p.lng) } : null, nowMs }).etas.get(next.key) ?? next.eta) : (next?.eta ?? "");
    return {
      deviceId: d.id,
      phoneKind: phoneKindOf(d.phone_kind),
      last: p ? { lat: Number(p.lat), lng: Number(p.lng), at: p.at, speed: p.speed === null ? null : Number(p.speed) } : null,
      silentMin: silentMinutes(phoneKindOf(d.phone_kind), p?.at, nowMs),
      live,
      moving: live && p?.speed !== null && Number(p?.speed) > 2.5,
      done: route.filter(isDone).length,
      total: route.length,
      next: next ? { customer: next.customer, eta: nextEta, planned: next.eta } : null,
      lateMin,
    };
  });
}

// ───────────── פקעות בממתין למשלוח בלי תעודה (בעלים 17.11) ─────────────

import { palletsOfPart, partKey, readPartKey, type JobPart, type WaitingJob, type WaitingJobPallet } from "@/lib/mes/rules/job-parts";
export { palletsOfPart, partKey, readPartKey, type JobPart, type WaitingJob, type WaitingJobPallet };

/** הכתובת של ההזמנה: מה שנכתב בהזמנה, אחרת מהכרטיס */
export function orderAddress(spec: string, cardAddress: string, cardCity: string): string {
  let s: Record<string, string> = {};
  try {
    s = JSON.parse(spec || "{}") as Record<string, string>;
  } catch {
    s = {};
  }
  return [s.shipAddress || cardAddress, s.shipAddress ? s.shipToCity : cardCity].filter((x) => x && String(x).trim()).join(", ");
}

/** משטחים בממתין למשלוח שעוד לא בשום תעודה, טיוטה או סריקה, לפי הזמנה */
/**
 * opts.pickup: also orders and parts that the customer collects (the owner's search, the warehouse pickup). Without it — the truck board's
 * pool and every truck reader — an order that is pickup is left out, unless one of its parts was set to go by truck (0335).
 */
export async function waitingJobs(sql: Sql, plantId: string, opts: { pickup?: boolean } = {}): Promise<WaitingJob[]> {
  // סריקה שהתעודה שלה כבר לא טיוטה (26/M00319) לא מחזיקה משטח מהלוח
  await (await import("@/lib/mes/api/ship-scan-heal")).healClosedScans(sql, plantId);
  const pallets = await sql<{ id: string; wo_no: string; order_id: string }>`
    select w.id, w.wo_no, w.order_id from work_orders w
    where w.plant_id = ${plantId} and w.qty > 0 and coalesce(w.sheet_ups, 0) = 0
      and (select s.center_id from route_steps s where s.work_order_id = w.id and s.status = 'active' order by s.seq limit 1) = 'ship'
      and not exists (select 1 from ship_scan_pallets sp where sp.wo_id = w.id)
      and not exists (select 1 from delivery_pallets dp join deliveries d on d.id = dp.delivery_id where dp.wo_id = w.id and d.status <> 'cancelled')
      -- מחסן סופרמרקט (rules/supply-mode.ts): לא מתאים לשיבוץ, חוץ ממשטח שלוקט למשיכה פתוחה
      and exists (select 1 from orders o where o.id = w.order_id and (o.supply_mode = 'mto' or exists (select 1 from stock_calloff_lines cl join stock_calloffs c on c.id = cl.calloff_id where cl.order_id = o.id and c.status in ('open', 'noted') and w.id = any(array(select jsonb_array_elements_text(cl.wo_ids))))))
    order by w.wo_no
    limit 600
  `;
  if (!pallets.length) return [];
  const orderIds = [...new Set(pallets.map((p) => p.order_id))];
  const [orders, parts] = await Promise.all([
    sql<{ id: string; job_no: string; customer: string; description: string; due: string | null; spec: string; card_address: string; card_city: string; delivery_method: string }>`
      select o.id, o.job_no, o.customer, o.description, o.due_date::text as due, coalesce(o.spec, '') as spec, coalesce(c.address, '') as card_address, coalesce(c.city, '') as card_city, o.delivery_method
      from orders o left join customers c on c.plant_id = o.plant_id and c.name = o.customer
      where o.plant_id = ${plantId} and o.id = any(${orderIds}::text[])
        and (${opts.pickup === true} or o.delivery_method <> 'pickup' or exists (select 1 from truck_planned_jobs x where x.plant_id = o.plant_id and x.order_id = o.id and x.delivery_method = 'delivery'))
        and not exists (select 1 from delivery_lines l join deliveries d on d.id = l.delivery_id where l.order_id = o.id and d.status = 'draft')
    `,
    sql<{ order_id: string; part: number; wo_ids: string[]; device_id: string | null; day: string; ship_location_id: string | null; ship_address: string; loc_address: string | null; plan_pallets: number | null; plan_qty: number | null; delivery_method: string | null }>`
      select p.order_id, p.part, p.wo_ids, p.device_id, p.day::text as day, p.ship_location_id, p.ship_address, l.address as loc_address, p.plan_pallets, p.plan_qty, p.delivery_method
      from truck_planned_jobs p left join customer_ship_locations l on l.id = p.ship_location_id
      where p.plant_id = ${plantId} and p.order_id = any(${orderIds}::text[]) order by p.part
    `,
  ]);
  return orders
    .map((o) => ({
      orderId: o.id,
      jobNo: o.job_no,
      customer: o.customer,
      description: o.description,
      due: o.due ?? "",
      address: orderAddress(o.spec, o.card_address, o.card_city),
      pallets: pallets.filter((p) => p.order_id === o.id).map((p) => ({ woId: p.id, woNo: p.wo_no })),
      parts: parts
        .filter((p) => p.order_id === o.id)
        .map((p) => ({
          part: Number(p.part), woIds: p.wo_ids ?? [], deviceId: p.device_id ?? "", day: p.day, locationId: p.ship_location_id ?? "", address: p.loc_address ?? p.ship_address ?? "",
          planPallets: p.plan_pallets === null ? null : Number(p.plan_pallets), planQty: p.plan_qty === null ? null : Number(p.plan_qty),
          method: partMethodOf(p.delivery_method, o.delivery_method),
        })),
      method: deliveryMethodOf(o.delivery_method),
    }))
    .sort((a, b) => a.customer.localeCompare(b.customer, "he") || a.jobNo.localeCompare(b.jobNo));
}

/** the order keys (order:<id>[:<part>]) whose part the customer collects: the part's own method, else the order's (0335) */
export async function pickupPartKeys(sql: Sql, plantId: string, keys: string[]): Promise<string[]> {
  const parsed = keys.flatMap((key) => {
    const k = readPartKey(key);
    return k ? [{ key, ...k }] : [];
  });
  if (!parsed.length) return [];
  const rows = await sql<{ id: string; delivery_method: string; part: number | null; part_method: string | null }>`
    select o.id, o.delivery_method, p.part, p.delivery_method as part_method from orders o
    left join truck_planned_jobs p on p.plant_id = o.plant_id and p.order_id = o.id
    where o.plant_id = ${plantId} and o.id = any(${[...new Set(parsed.map((k) => k.orderId))]}::text[])
  `;
  return parsed
    .filter((k) => {
      const mine = rows.filter((r) => r.id === k.orderId);
      if (!mine.length) return false;
      const own = mine.find((r) => r.part !== null && Number(r.part) === k.part);
      return partMethodOf(own?.part_method ?? null, mine[0]!.delivery_method) === "pickup";
    })
    .map((k) => k.key);
}

/**
 * כשתעודה מונפקת לפקע ששובצה מראש: התעודה לוקחת את היום והמשאית של החלק שלה (לפי המשטחים שבה), וגם את מקום האספקה שנבחר,
 * אם בתעודה עצמה לא נבחר מקום אחר. החלק נמחק; חלקים אחרים של אותה הזמנה נשארים.
 */
/**
 * האם אדם ראה את כתובת התעודה לפני ההנפקה (P00015/26, 13.12): תעודה שנפתחה בטופס המשרד (אין לה סריקה), טיוטה שנערכה במסך התעודה
 * (draft_edit), או מקום שנבחר בסריקה. רק סריקה שאף אחד לא פתח מקבלת את מקום האספקה מהסידור במקום כתובת ברירת המחדל
 */
export async function addressSeenByPerson(sql: Sql, plantId: string, deliveryId: string): Promise<boolean> {
  const rows = await sql<{ scan: boolean; touched: boolean }>`
    select exists (select 1 from ship_scans where delivery_id = ${deliveryId} and plant_id = ${plantId}) as scan,
           exists (select 1 from delivery_events where delivery_id = ${deliveryId} and plant_id = ${plantId}
                   and (action = 'draft_edit' or (action = 'note' and detail like 'כתובת האספקה נבחרה בסריקה:%'))) as touched
  `;
  const r = rows[0];
  return !r?.scan || Boolean(r?.touched);
}

export async function takePlannedPart(sql: Sql, plantId: string, deliveryId: string, by: string): Promise<{ day: string; device_id: string }[]> {
  const orders = (await sql<{ order_id: string }>`select distinct order_id from delivery_lines where delivery_id = ${deliveryId} and delivery_id in (select id from deliveries where plant_id = ${plantId})`).map((r) => r.order_id);
  if (!orders.length) return [];
  const mine = (await sql<{ wo_id: string }>`select wo_id from delivery_pallets where delivery_id = ${deliveryId} and plant_id = ${plantId}`).map((r) => r.wo_id);
  const all = await sql<{ order_id: string; part: number; wo_ids: string[]; device_id: string | null; day: string; ship_location_id: string | null; ship_address: string; method: string }>`
    select p.order_id, p.part, p.wo_ids, p.device_id, p.day::text as day, p.ship_location_id, p.ship_address, coalesce(p.delivery_method, o.delivery_method) as method
    from truck_planned_jobs p join orders o on o.id = p.order_id
    where p.plant_id = ${plantId} and p.order_id = any(${orders}::text[]) order by p.day, p.part
  `;
  // a note takes a part of its own method only (0335): a pickup note never takes a truck part, a delivery note never a pickup part
  const noteMethod = deliveryMethodOf((await sql<{ m: string }>`select delivery_method as m from deliveries where id = ${deliveryId} and plant_id = ${plantId}`)[0]?.m);
  const parts = all.filter((p) => deliveryMethodOf(p.method) === noteMethod);
  if (!parts.length) return [];
  const overlap = (p: { wo_ids: string[] }) => (p.wo_ids ?? []).filter((w) => mine.includes(w)).length;
  const ranked = [...parts].sort((a, b) => overlap(b) - overlap(a) || (a.wo_ids?.length ? 1 : 0) - (b.wo_ids?.length ? 1 : 0) || a.part - b.part);
  const chosen = ranked[0]!;
  const moved: { day: string; device_id: string }[] = [];
  if (chosen.device_id && chosen.day >= israelYmd()) {
    // LOGIX 0 באג 6: אותו כותב כמו הלוח והבוט (placeNoteOnDay), בלי לשנות שיבוץ שכבר קיים ביום הזה
    const { placeNoteOnDay } = await import("@/lib/mes/note-day.server");
    const r = await placeNoteOnDay(sql, { plantId, userId: "", displayName: by }, deliveryId, chosen.day, chosen.device_id, "keep");
    if (r.placed) moved.push({ day: chosen.day, device_id: chosen.device_id });
    for (const o of r.otherDays) moved.push({ day: o.day, device_id: o.deviceId });
  }
  // מקום אספקה מהסידור: רק כשבתעודה לא נבחר מקום משלה (בלי מקום מהכרטיס, או המקום הראשון בכרטיס)
  // וגם רק כשהכתובת בתעודה היא ברירת מחדל (ריקה, מהכרטיס או מההזמנה). כתובת שנבחרה או הוקלדה בתעודה נשארת
  // (בעלים 25.11, P00005/26: "הכתובת השתנתה!! בחרתי כתובת אחרת!") — ונרשם ביומן שבסידור היה מקום אחר
  if (chosen.ship_location_id || chosen.ship_address) {
    const doc = (await sql<{ ship_location_id: string | null; customer: string; ship_address: string; lang: string }>`select ship_location_id, customer, coalesce(ship_address, '') as ship_address, coalesce(lang, '') as lang from deliveries where id = ${deliveryId} and plant_id = ${plantId}`)[0];
    const places = doc
      ? await sql<{ id: string; address: string }>`select l.id, l.address from customer_ship_locations l join customers c on c.id = l.customer_id where c.plant_id = ${plantId} and c.name = ${doc.customer} order by l.seq limit 1`
      : [];
    const first = places[0]?.id ?? null;
    const loc = chosen.ship_location_id ? (await sql<{ address: string }>`select address from customer_ship_locations where id = ${chosen.ship_location_id}`)[0] : undefined;
    const address = loc?.address ?? chosen.ship_address;
    // הבעלים 13.12, P00015/26 (Custr, 1003530): "במחשב מציג את מה שבחרתי, בפועל מדפיס משהו אחר" — ובכרטיס ההחלטה: "כרמיאל, מסמך מצרים".
    // המקום בסידור הוא יעד המשאית (ship_address). הכתובת המודפסת מוחלפת בו רק כשאף אדם לא ראה אותה (סריקה שלא נפתחה), היא ברירת מחדל
    // (ריקה, מהכרטיס או מההזמנה) והתעודה בעברית. אחרת המשאית נוסעת למקום מהסידור, והתעודה מדפיסה את מה שנבחר בה (print_ship_to, 0367).
    // Packing List: ה־Ship To הוא היעד הסופי של הסחורה (מצרים), גם כשהמשאית שלנו פורקת בכרמיאל
    if (doc && address.trim()) {
      const seen = doc.ship_address.trim() !== "" && (await addressSeenByPerson(sql, plantId, deliveryId));
      let replace = false;
      if (!seen && doc.lang !== "en" && (!doc.ship_location_id || doc.ship_location_id === first)) {
        const card = (await sql<{ address: string | null; city: string | null }>`select address, city from customers where plant_id = ${plantId} and name = ${doc.customer} limit 1`)[0];
        const specs = (await sql<{ spec: string | null }>`select spec from orders where plant_id = ${plantId} and id = any(${orders}::text[])`).map((o) => parseSpec(o.spec));
        const defaults = [
          places[0]?.address ?? "",
          card?.address ?? "",
          [card?.address, card?.city].filter(Boolean).join(", "),
          ...specs.flatMap((spec) => [spec.shipAddress ?? "", [spec.shipAddress, spec.shipToCity].filter(Boolean).join(", ")]),
        ];
        replace = addressIsDefault(doc.ship_address, defaults);
      }
      if (replace) {
        await sql`update deliveries set ship_address = ${address}, ship_location_id = ${chosen.ship_location_id}, ship_lat = null, ship_lng = null, ship_geo_quality = '' where id = ${deliveryId}`;
        await sql`
          insert into delivery_events (id, plant_id, delivery_id, action, detail, user_name)
          values (${crypto.randomUUID()}, ${plantId}, ${deliveryId}, 'note', ${`מקום האספקה לפי סידור המשלוחים: ${address}`.slice(0, 500)}, ${by})
        `;
      } else if (!addressIsDefault(doc.ship_address, [address])) {
        await sql`
          update deliveries set print_ship_to = coalesce(print_ship_to, nullif(ship_address, '')), ship_address = ${address}, ship_location_id = ${chosen.ship_location_id},
                                ship_lat = null, ship_lng = null, ship_geo_quality = ''
          where id = ${deliveryId}
        `;
        await sql`
          insert into delivery_events (id, plant_id, delivery_id, action, detail, user_name)
          values (${crypto.randomUUID()}, ${plantId}, ${deliveryId}, 'note', ${`בסידור המשלוחים היה מקום אחר (${addressOneLine(address)}); נשארה הכתובת שנבחרה בתעודה, והמשאית נוסעת למקום מהסידור`.slice(0, 500)}, ${by})
        `;
      }
    }
  }
  // a pickup part stays for what of it still waits (its method must not fall back to the order's): only the note's pallets leave it
  if (noteMethod === "pickup") {
    const left = (chosen.wo_ids ?? []).filter((w) => !mine.includes(w));
    if ((chosen.wo_ids ?? []).length && !left.length) await sql`delete from truck_planned_jobs where plant_id = ${plantId} and order_id = ${chosen.order_id} and part = ${chosen.part}`;
    else if ((chosen.wo_ids ?? []).length) await sql`update truck_planned_jobs set wo_ids = ${JSON.stringify(left)}::jsonb where plant_id = ${plantId} and order_id = ${chosen.order_id} and part = ${chosen.part}`;
    return moved;
  }
  // החלק שנלקח נמחק. בלי פיצול (חלק אחד) — כל השיבוץ של ההזמנה
  const single = parts.filter((p) => p.order_id === chosen.order_id).length === 1;
  if (single) await sql`delete from truck_planned_jobs where plant_id = ${plantId} and order_id = any(${orders}::text[]) and wo_ids = '[]'::jsonb`;
  await sql`delete from truck_planned_jobs where plant_id = ${plantId} and order_id = ${chosen.order_id} and part = ${chosen.part}`;
  return moved;
}

/**
 * תזכורת ("ויתזכר"): פקע ששובצה למשאית להיום או למחר ועוד אין לה תעודה — משימה אחת לכל חלק וליום.
 * שיבוץ שיצא (הונפקה תעודה, בוטל או עבר יום) סוגר את המשימה שלו. נקרא מהפעמון, כמו בקשות חיבור.
 */
export async function raiseJobReminders(sql: Sql, plantId: string): Promise<number> {
  if ((await sql`select 1 from trial_plants where plant_id = ${plantId}`)[0]) return 0;
  const today = israelYmd();
  const rows = await sql<{ order_id: string; part: number; day: string; job_no: string; customer: string; truck: string }>`
    select p.order_id, p.part, p.day::text as day, o.job_no, o.customer, d.name as truck
    from truck_planned_jobs p join orders o on o.id = p.order_id join driver_devices d on d.id = p.device_id
    where p.plant_id = ${plantId} and p.device_id is not null and p.day between ${today}::date and ${today}::date + 1
      and not exists (select 1 from job_note_reminders r where r.plant_id = p.plant_id and r.order_id = p.order_id and r.part = p.part and r.day = p.day)
  `;
  for (const r of rows) {
    const task = crypto.randomUUID();
    const when = r.day === today ? "להיום" : "למחר";
    await sql`
      insert into tasks (id, plant_id, title, description, status, priority, assignee_role, start_date, due_date)
      values (${task}, ${plantId}, ${`להנפיק תעודה: פקע ${r.job_no} · ${r.customer}`}, ${`משובצת ${when} ל${r.truck}, ועוד אין לה תעודה. בלי תעודה הנהג לא יכול להחתים.`}, 'todo', 'high', 'admin', ${today}::date, ${r.day}::date)
    `;
    await sql`insert into job_note_reminders (plant_id, order_id, part, day, task_id) values (${plantId}, ${r.order_id}, ${r.part}, ${r.day}::date, ${task}) on conflict do nothing`;
  }
  const gone = await sql<{ task_id: string }>`
    delete from job_note_reminders r where r.plant_id = ${plantId}
      and not exists (select 1 from truck_planned_jobs p where p.plant_id = r.plant_id and p.order_id = r.order_id and p.part = r.part and p.day = r.day and p.device_id is not null)
    returning task_id
  `;
  if (gone.length) await sql`update tasks set status = 'done' where id = any(${gone.map((g) => g.task_id)}::text[]) and status <> 'done'`;
  return rows.length;
}

/**
 * DISPATCH-V2: מתוכנן מול נסרק ליום (rules/plan-vs-scan.ts). המתוכנן = חלקים משובצים למשאית ביום; הנסרק = pallet_loads של אותו יום
 * ומשאית, לפי ההזמנה של המשטח — כל משטח של הפקע נספר, יהיה המספר שלו אשר יהיה. קריאה בלבד.
 */
export async function planScanOfDay(sql: Sql, plantId: string, day: string, waiting?: WaitingJob[]): Promise<import("@/lib/mes/rules/plan-vs-scan").PlanScanRow[]> {
  const { planVsScan, partsReadiness } = await import("@/lib/mes/rules/plan-vs-scan");
  const parts = await sql<{ order_id: string; part: number; device_id: string; wo_ids: string[]; plan_pallets: number | null; plan_qty: number | null }>`
    select order_id, part, device_id, wo_ids, plan_pallets, plan_qty from truck_planned_jobs
    where plant_id = ${plantId} and day = ${day}::date and device_id is not null
  `;
  if (!parts.length) return [];
  const jobs = waiting ?? (await waitingJobs(sql, plantId));
  // המוכנות (rules/plan-vs-scan.ts partsReadiness): כל חלקי ההזמנה, בכל יום, מתחלקים במשטחים שבממתין
  const orderIds = [...new Set(parts.map((p) => p.order_id))];
  const allParts = await sql<{ order_id: string; part: number; day: string; wo_ids: string[]; plan_pallets: number | null; plan_qty: number | null }>`
    select order_id, part, day::text as day, wo_ids, plan_pallets, plan_qty from truck_planned_jobs where plant_id = ${plantId} and order_id = any(${orderIds}::text[])
  `;
  const cards = new Map((await orderCards(sql, plantId, orderIds)).map((c) => [c.orderId, c]));
  const readiness = new Map(
    orderIds.map((id) => [
      id,
      partsReadiness(
        allParts.filter((p) => p.order_id === id).map((p) => ({ part: Number(p.part), day: p.day, woIds: Array.isArray(p.wo_ids) ? p.wo_ids : [], planPallets: p.plan_pallets === null ? null : Number(p.plan_pallets), planQty: p.plan_qty === null ? null : Number(p.plan_qty) })),
        (jobs.find((j) => j.orderId === id)?.pallets ?? []).map((x) => x.woId),
        cards.get(id)?.perPallet ?? undefined,
      ),
    ]),
  );
  const loads = await sql<{ wo_id: string; wo_no: string; order_id: string; device_id: string; qty: number }>`
    select l.wo_id, w.wo_no, w.order_id, l.device_id, coalesce(w.qty, 0)::int as qty
    from pallet_loads l join work_orders w on w.id = l.wo_id
    where l.plant_id = ${plantId} and l.day = ${day}::date and l.device_id is not null and w.order_id = any(${[...new Set(parts.map((p) => p.order_id))]}::text[])
  `;
  return planVsScan(
    parts.map((p) => {
      const job = jobs.find((j) => j.orderId === p.order_id);
      return {
        orderId: p.order_id,
        part: Number(p.part),
        deviceId: p.device_id,
        woIds: Array.isArray(p.wo_ids) ? p.wo_ids : [],
        waiting: job ? palletsOfPart(job, Number(p.part)).length : 0,
        planPallets: p.plan_pallets === null ? null : Number(p.plan_pallets),
        planQty: p.plan_qty === null ? null : Number(p.plan_qty),
        ready: readiness.get(p.order_id)?.get(Number(p.part)),
      };
    }),
    loads.map((l) => ({ woId: l.wo_id, woNo: l.wo_no, orderId: l.order_id, deviceId: l.device_id, qty: Number(l.qty) })),
  );
}

/**
 * DISPATCH-V2: התראות עצירה ליום (rules/stop-alert.ts). לכל רכב: הנקודות של השעתיים האחרונות (חסום ל־600), הסף של המפעל,
 * המפעל והתחנות שבסידור. קריאה בלבד. בלי נקודות טריות — אין התראה.
 */
export type StopAlertRow = { deviceId: string; truck: string; minutes: number; lat: number; lng: number; since: string };
export async function stopAlerts(sql: Sql, plantId: string, day: string, nowMs = Date.now()): Promise<StopAlertRow[]> {
  if (day !== israelYmd(new Date(nowMs))) return [];
  const { stopAlert } = await import("@/lib/mes/rules/stop-alert");
  const [devices, settings, plans, points] = await Promise.all([
    (await import("@/lib/mes/route-devices.server")).routeDevices(sql, plantId, { carriers: false }),
    sql<{ depot_lat: number | null; depot_lng: number | null; stop_alert_minutes: number | null }>`select depot_lat, depot_lng, stop_alert_minutes from truck_settings where plant_id = ${plantId}`,
    sql<{ device_id: string; stops: PlanStop[] }>`select device_id, stops from truck_day_plans where plant_id = ${plantId} and day = ${day}::date`,
    sql<{ device_id: string; at: string; lat: number; lng: number }>`
      select device_id, at, lat, lng from (
        select device_id, at::text as at, lat, lng, row_number() over (partition by device_id order by at desc) as n
        from truck_points where plant_id = ${plantId} and at > ${new Date(nowMs - 2 * 3_600_000).toISOString()}::timestamptz
      ) x where n <= 600
    `,
  ]);
  const s = settings[0];
  const depot = s && s.depot_lat !== null && s.depot_lng !== null ? { lat: Number(s.depot_lat), lng: Number(s.depot_lng) } : null;
  const threshold = Number(s?.stop_alert_minutes ?? 20) || 20;
  const out: StopAlertRow[] = [];
  for (const d of devices) {
    const stops = (plans.find((p) => p.device_id === d.id)?.stops ?? []).filter((x) => x.lat !== null && x.lng !== null).map((x) => ({ lat: Number(x.lat), lng: Number(x.lng) }));
    // a company device sends all day: its stop alert is for a route only (the owner 2.12), never for a truck parked with no stops today
    if (d.phone_kind === "vehicle" && !stops.length) continue;
    const a = stopAlert({ points: points.filter((p) => p.device_id === d.id).map((p) => ({ at: p.at, lat: Number(p.lat), lng: Number(p.lng) })), nowMs, thresholdMin: threshold, depot, stops });
    if (a) out.push({ deviceId: d.id, truck: d.name, minutes: a.minutes, lat: a.at.lat, lng: a.at.lng, since: new Date(a.sinceMs).toISOString() });
  }
  return out;
}

/**
 * DISPATCH-V2 (the owner 1.12, דרך ה־CTO): "מהכרטיס לבד יודעים בדיוק מה יוצא". לכל הזמנה בלוח: שם הפריט, הפרטים של השורה
 * (noteLineDetails(lot), אף פעם לא orders.details — SKILL "A line's details"), הכמות בהזמנה, וכמה משטחים / יחידות מחכים בממתין למשלוח
 * עם התכולה הממוצעת של משטח. קריאה בלבד.
 */
export type OrderCard = { orderId: string; jobNo: string; item: string; details: string; orderQty: number; waitingPallets: number; waitingQty: number; perPallet: number | null };
export async function orderCards(sql: Sql, plantId: string, orderIds: string[]): Promise<OrderCard[]> {
  const ids = [...new Set(orderIds.filter(Boolean))];
  if (!ids.length) return [];
  const { noteLineDetails } = await import("@/lib/mes/rules/delivery-pack");
  const rows = await sql<{ id: string; job_no: string; description: string; lot: string | null; qty: number; n: number; units: number; per: number | null }>`
    select o.id, o.job_no, coalesce(o.description, '') as description, o.lot, coalesce(o.qty_ordered, 0)::int as qty,
           coalesce(w.n, 0)::int as n, coalesce(w.units, 0)::int as units, w.per::float as per
    from orders o
    left join lateral (
      select count(*) as n, sum(x.qty) as units, avg(x.qty) as per from work_orders x
      where x.order_id = o.id and x.qty > 0 and coalesce(x.sheet_ups, 0) = 0
        and (select s.center_id from route_steps s where s.work_order_id = x.id and s.status = 'active' order by s.seq limit 1) = 'ship'
        and not exists (select 1 from delivery_pallets dp join deliveries d on d.id = dp.delivery_id where dp.wo_id = x.id and d.status <> 'cancelled')
    ) w on true
    where o.plant_id = ${plantId} and o.id = any(${ids}::text[])
  `;
  return rows.map((r) => ({
    orderId: r.id,
    jobNo: r.job_no,
    item: r.description,
    details: noteLineDetails(r.lot),
    orderQty: Number(r.qty),
    waitingPallets: Number(r.n),
    waitingQty: Number(r.units),
    perPallet: r.per === null ? null : Math.round(Number(r.per)),
  }));
}
