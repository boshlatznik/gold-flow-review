/**
 * מודול המשלוחים — הליבה (בעלים 17.11: "all of this is part of the deliveries module ... every capability must be fully operable by a human
 * in the site UI too ... the bot API is just another client"). כל קריאה כאן משרתת גם את המסך (/dispatch) וגם את בוט הלוגיסטיקה (/api/bot).
 * day · live · missing · summary · orders · job · customer. כל פונקציה מקבלת מפעל ותאריך, בלי לדעת מי שואל.
 */
import { getSql, type Sql } from "@/lib/db";
import { centerName } from "@/lib/mes/catalog";
import { addDaysYmd, israelInstant, israelYmd } from "@/lib/mes/rules/dates";
import { docLabel } from "@/lib/mes/rules/delivery-status";
import { splitShipInfo } from "@/lib/mes/rules/delivery-pack";
import { readHours } from "@/lib/mes/rules/receiving-hours";
import { distanceKm } from "@/lib/mes/rules/truck-trips";
import type { PlanStop } from "@/lib/mes/rules/route-plan";
import { palletsOfPart, partKey, partsOf } from "@/lib/mes/rules/job-parts";
import { REQUEST_KIND_LABEL, trucksLive, waitingJobs, type RouteRequestKind } from "@/lib/mes/dispatch.server";
import { googleRouteReady } from "@/lib/mes/google-route.server";
import { truckSettings, usedStops } from "@/lib/mes/truck-plan.server";
import { unconfirmedNotes } from "@/lib/mes/note-day.server";
import { UNCONFIRMED_LABEL, UNCONFIRMED_NOTES } from "@/lib/mes/rules/unconfirmed-notes";
import { addressOneLine } from "@/lib/mes/rules/delivery-pack";

export type Plant = { plantId: string };

const hhmm = (minute: number) => `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;

// ───────────── day ─────────────

type NoteRow = {
  id: string;
  doc_no: string;
  customer: string;
  ship_address: string;
  ship_info: string;
  ship_note: string;
  issued_at: string;
  device_id: string | null;
  ship_lat: number | null;
  ship_lng: number | null;
  ship_location_id: string | null;
  pallets: number;
  weight_kg: number;
  pallet_nos: string[] | null;
};

async function waitingNotes(sql: Sql, plantId: string, day: string): Promise<NoteRow[]> {
  const rows = await sql<NoteRow>`
    select d.id, d.doc_no, d.customer, d.ship_address, d.ship_info, coalesce(d.ship_note, '') as ship_note, d.issued_at::text as issued_at, a.device_id,
           d.ship_lat, d.ship_lng, d.ship_location_id, coalesce(d.weight_kg, 0)::float as weight_kg,
           greatest(coalesce(d.pallets, 0), (select coalesce(sum(l.pallets), 0) from delivery_lines l where l.delivery_id = d.id), (select count(*) from delivery_pallets p where p.delivery_id = d.id))::int as pallets,
           (select jsonb_agg(p.wo_no order by p.wo_no) from delivery_pallets p where p.delivery_id = d.id) as pallet_nos
    from deliveries d left join truck_assignments a on a.delivery_id = d.id and a.day = ${day}::date
    where d.plant_id = ${plantId} and d.status = 'issued' and d.pod_name = '' and d.delivery_method <> 'pickup' and d.issued_at > now() - interval '60 days'
    order by d.customer, d.issued_at
    limit 300
  `;
  // physical pallets (the owner 15.12, M00478; rules/note-pallets.ts): a shared "משטח מספר" is one pallet
  return (await import("@/lib/mes/note-pallets.server")).withNotePallets(sql, plantId, rows);
}

export async function deliveriesDay(sql: Sql, plant: Plant, date: string) {
  const [devices, notes, plans, settings, used, jobs, live, lines, requests] = await Promise.all([
    (await import("@/lib/mes/route-devices.server")).routeDevices(sql, plant.plantId),
    waitingNotes(sql, plant.plantId, date),
    sql<{ device_id: string; status: string; stale: boolean; manual: boolean; depart_minute: number | null; stops: PlanStop[]; start_at: string | null; end_at: string | null; approved_by_name: string; load_expected: number | null; load_counted: number | null }>`
      select device_id, status, stale, manual, depart_minute, stops, start_at::text as start_at, end_at::text as end_at, approved_by_name, load_expected, load_counted
      from truck_day_plans where plant_id = ${plant.plantId} and day = ${date}::date
    `,
    truckSettings(sql, plant.plantId),
    usedStops(sql, plant.plantId),
    waitingJobs(sql, plant.plantId),
    trucksLive(sql, plant.plantId, date),
    sql<{ delivery_id: string; order_id: string; job_no: string; description: string; pallets: number }>`
      select l.delivery_id, l.order_id, min(l.job_no) as job_no, min(o.description) as description,
             greatest(coalesce(sum(l.pallets), 0), (select count(*) from delivery_pallets p where p.delivery_id = l.delivery_id and p.order_id = l.order_id))::int as pallets
      from delivery_lines l join orders o on o.id = l.order_id join deliveries d on d.id = l.delivery_id
      where d.plant_id = ${plant.plantId} and d.status = 'issued' and d.pod_name = '' and d.delivery_method <> 'pickup' and d.issued_at > now() - interval '60 days'
      group by l.delivery_id, l.order_id
    `,
    sql<{ id: string; device_id: string; kind: RouteRequestKind; reason: string; status: string; created_at: string; decided_by_name: string; keys: string[]; before_keys: string[] }>`
      select id, device_id, kind, reason, status, created_at::text as created_at, decided_by_name, keys, before_keys from route_requests
      where plant_id = ${plant.plantId} and day = ${date}::date and status in ('pending', 'approved', 'declined') order by created_at desc
    `,
  ]);
  const planned = await sql<{ order_id: string; part: number; device_id: string }>`
    select order_id, part, device_id from truck_planned_jobs where plant_id = ${plant.plantId} and day = ${date}::date and device_id is not null
  `;
  const shipped = new Set(
    (await sql<{ id: string }>`
      select id from deliveries where plant_id = ${plant.plantId} and status = 'shipped'
        and id in (select jsonb_array_elements_text(${JSON.stringify(plans.flatMap((p) => p.stops.flatMap((s) => s.noteIds)))}::jsonb))
    `).map((r) => r.id),
  );
  const checks = await planChecks(sql, plant.plantId, date);
  const unknown = await unconfirmedNotes(sql, plant.plantId, notes.map((n) => n.id));
  const caps = await sql<{ id: string; capacity_pallets: number; trailer_pallets: number; plate: string; default_phone_id: string | null }>`select id, capacity_pallets, trailer_pallets, plate, default_phone_id from driver_devices where plant_id = ${plant.plantId}`;
  const phones = await sql<{ id: string; name: string }>`select id, name from driver_devices where plant_id = ${plant.plantId} and revoked_at is null and active and token_hash is not null order by name`;
  const dayPhones = await sql<{ device_id: string; phone_id: string | null }>`select device_id, phone_id from truck_day_plans where plant_id = ${plant.plantId} and day = ${date}::date`;
  const customerOf = (deviceId: string, keys: string[]) => {
    const stops = plans.find((p) => p.device_id === deviceId)?.stops ?? [];
    return keys.map((k) => stops.find((s) => s.key === k)?.customer ?? "").filter(Boolean);
  };
  return {
    ok: true,
    date,
    now: new Date().toISOString(),
    settings: {
      depot: { address: settings.depotAddress, lat: settings.depotLat, lng: settings.depotLng },
      workStart: hhmm(settings.startMinute),
      workEnd: hhmm(settings.endMinute),
      unloadMinutes: settings.unloadMinutes,
      extraNoteMinutes: settings.extraNoteMinutes,
    },
    google: { ready: googleRouteReady(), stopsUsedThisMonth: used, stopsLimit: 3000 },
    trucks: devices.map((d) => {
      const c = caps.find((x) => x.id === d.id);
      const today = dayPhones.find((x) => x.device_id === d.id)?.phone_id ?? "";
      return { id: d.id, name: d.name, plate: c?.plate ?? "", phoneKind: d.phone_kind === "work" ? "work" : "personal", capacityPallets: Number(c?.capacity_pallets ?? 15), trailerPallets: Number(c?.trailer_pallets ?? 0), usualPhoneId: c?.default_phone_id ?? "", phoneTodayId: today || (c?.default_phone_id ?? ""), live: live.find((l) => l.deviceId === d.id) ?? null };
    }),
    // LOGIX 0 באג 1: "לא ידוע, ממתינה לאישור מסירה" יוצאת מהרשימה לשיבוץ לקבוצה משלה (unconfirmedNotes), לפי אותו כלל כמו המסך
    ...((all) => (UNCONFIRMED_NOTES.group ? { notes: all.filter((n) => !n.deliveryState), unconfirmedNotes: all.filter((n) => n.deliveryState) } : { notes: all, unconfirmedNotes: all.filter((n) => n.deliveryState) }))(notes.map((n) => ({
      id: n.id,
      deliveryState: unknown.has(n.id) ? UNCONFIRMED_LABEL : "",
      lastTrip: unknown.has(n.id) ? { date: unknown.get(n.id)!.day, truckId: unknown.get(n.id)!.deviceId, truck: unknown.get(n.id)!.truck } : null,
      docNo: docLabel(n.doc_no),
      customer: n.customer,
      address: addressOneLine(n.ship_address),
      placeId: n.ship_location_id,
      mapPlace: n.ship_lat === null ? null : { lat: Number(n.ship_lat), lng: Number(n.ship_lng) },
      receivingHours: splitShipInfo(n.ship_info ?? "").hours,
      driverNote: n.ship_note,
      issuedAt: n.issued_at,
      truckId: n.device_id ?? "",
      pallets: Number(n.pallets),
      palletNos: n.pallet_nos ?? [],
      weightKg: Number(n.weight_kg) || null,
      jobs: lines.filter((l) => l.delivery_id === n.id).map((l) => ({ orderId: l.order_id, jobNo: l.job_no, description: l.description, pallets: Number(l.pallets) })),
    }))),
    phones: phones.map((x) => ({ id: x.id, name: x.name })),
    jobsWithoutNote: jobs.flatMap((j) =>
      partsOf(j)
        .map((part) => ({ part, pallets: palletsOfPart(j, part) }))
        .filter((x) => x.pallets.length > 0)
        .map(({ part, pallets }) => {
          const own = j.parts.find((p) => p.part === part);
          return {
            key: partKey(j.orderId, part),
            orderId: j.orderId,
            jobNo: j.jobNo,
            part,
            customer: j.customer,
            description: j.description,
            address: own?.address || j.address,
            placeChosen: Boolean(own?.address),
            pallets: pallets.map((p) => p.woNo),
            truckId: planned.find((p) => p.order_id === j.orderId && Number(p.part) === part)?.device_id ?? "",
            plannedDay: own?.deviceId ? own.day : "",
          };
        }),
    ),
    plans: plans.map((p) => ({
      truckId: p.device_id,
      status: p.status,
      stale: p.stale,
      manualOrder: p.manual,
      departureOverride: p.depart_minute === null ? null : hhmm(Number(p.depart_minute)),
      startAt: p.start_at ?? "",
      endAt: p.end_at ?? "",
      approvedBy: p.approved_by_name,
      palletCount: { expected: p.load_expected, countedByDriver: p.load_counted },
      ...(() => {
        const c = checks.find((x) => x.deviceId === p.device_id);
        return { feasible: c?.feasible ?? false, problems: c?.problems ?? [], pallets: c?.pallets ?? 0, capacity: c?.capacity ?? 0, trailer: c?.trailer ?? false, driverName: c?.driverName ?? "", loaded: c?.loaded ?? { done: 0, total: 0 } };
      })(),
      stops: p.stops.map((s, i) => ({
        n: i + 1,
        key: s.key,
        customer: s.customer,
        address: s.address,
        mapPlace: s.lat === null ? null : { lat: s.lat, lng: s.lng },
        eta: s.eta,
        etaEstimated: s.estimated,
        receivingHours: s.hours,
        unloadMinutes: s.minutes,
        pallets: s.pallets ?? 0,
        docNos: s.docNos,
        noteIds: s.noteIds,
        warnings: s.warnings,
        stopNote: checks.find((x) => x.deviceId === p.device_id)?.stopNotes[s.key] ?? "",
        offRoute: s.blocked || s.skipped,
        delivered: s.noteIds.length > 0 && s.noteIds.every((id) => shipped.has(id)),
      })),
    })),
    routeRequests: requests.map((r) => ({
      id: r.id,
      truckId: r.device_id,
      kind: r.kind,
      kindLabel: REQUEST_KIND_LABEL[r.kind] ?? r.kind,
      reason: r.reason,
      status: r.status,
      createdAt: r.created_at,
      decidedBy: r.decided_by_name,
      before: customerOf(r.device_id, r.before_keys),
      after: customerOf(r.device_id, r.keys),
    })),
  };
}

// ───────────── live ─────────────

const LEFT_DEPOT_M = 500;

/** יציאה מהמפעל: הנקודה הראשונה ביום שרחוקה מהמפעל יותר מ־500 מ׳, אחרי נקודה קרובה (או בלי נקודה קרובה קודם) */
export function departedAt(points: { at: string; lat: number; lng: number }[], depot: { lat: number; lng: number } | null): string {
  if (!depot) return "";
  for (const p of points) if (distanceKm(depot, p) * 1000 > LEFT_DEPOT_M) return p.at;
  return "";
}

async function stopOutcomes(sql: Sql, plantId: string, date: string, noteIds: string[]) {
  if (!noteIds.length) return { signed: new Map<string, { at: string; signer: string; method: string }>(), missed: new Map<string, string>() };
  const [signed, missed] = await Promise.all([
    sql<{ id: string; at: string; signer: string; method: string }>`
      select id, coalesce(pod_signed_at, shipped_at)::text as at, coalesce(nullif(pod_signer, ''), pod_name) as signer, coalesce(pod_method, '') as method
      from deliveries where plant_id = ${plantId} and status = 'shipped' and id = any(${noteIds}::text[])
    `,
    sql<{ delivery_id: string; detail: string }>`
      select distinct on (delivery_id) delivery_id, detail from delivery_events
      where plant_id = ${plantId} and delivery_id = any(${noteIds}::text[]) and detail like 'לא נמסר:%'
        and (created_at at time zone 'Asia/Jerusalem')::date = ${date}::date
      order by delivery_id, created_at desc
    `,
  ]);
  return {
    signed: new Map(signed.map((s) => [s.id, { at: s.at, signer: s.signer, method: s.method }])),
    missed: new Map(missed.map((m) => [m.delivery_id, m.detail.replace(/^לא נמסר:\s*/, "").replace(/ · (מיקום|בלי מיקום).*$/, "")])),
  };
}

/**
 * The GPS points of several trucks on one Israel-time day, in one read (audit 2026-12, PR-6: it was one read per truck, on screens that
 * refresh). Same rows as before: that day only, oldest first, at most 3000 per truck. The time range lets the (device_id, at) key do
 * the work; the date condition beside it keeps the result exactly the old one.
 */
export async function dayPointsByDevice(sql: Sql, deviceIds: string[], date: string): Promise<Map<string, { at: string; lat: number; lng: number }[]>> {
  const out = new Map<string, { at: string; lat: number; lng: number }[]>();
  if (!deviceIds.length) return out;
  const rows = await sql<{ device_id: string; at: string; lat: number; lng: number }>`
    select device_id, at, lat, lng from (
      select device_id, at::text as at, lat, lng, row_number() over (partition by device_id order by at) as n
      from truck_points
      where device_id = any(${deviceIds}::text[])
        and at >= (${date}::date)::timestamp at time zone 'Asia/Jerusalem' and at < (${date}::date + 1)::timestamp at time zone 'Asia/Jerusalem'
        and (at at time zone 'Asia/Jerusalem')::date = ${date}::date
    ) x where n <= 3000 order by device_id, at
  `;
  for (const r of rows) out.set(r.device_id, [...(out.get(r.device_id) ?? []), { at: r.at, lat: Number(r.lat), lng: Number(r.lng) }]);
  return out;
}

export async function deliveriesLive(sql: Sql, plant: Plant, date: string) {
  const [trucks, settings, plans] = await Promise.all([
    trucksLive(sql, plant.plantId, date),
    truckSettings(sql, plant.plantId),
    sql<{ device_id: string; stops: PlanStop[]; start_at: string | null; status: string }>`select device_id, stops, start_at::text as start_at, status from truck_day_plans where plant_id = ${plant.plantId} and day = ${date}::date`,
  ]);
  const depot = settings.depotLat !== null && settings.depotLng !== null ? { lat: settings.depotLat, lng: settings.depotLng } : null;
  const ids = plans.flatMap((p) => p.stops.flatMap((s) => s.noteIds)).filter((id) => !/^(order|ext|task):/.test(id));
  const out = await stopOutcomes(sql, plant.plantId, date, ids);
  const result = [];
  const pointsOf = await dayPointsByDevice(sql, trucks.map((t) => t.deviceId), date);
  for (const t of trucks) {
    const points = pointsOf.get(t.deviceId) ?? [];
    const plan = plans.find((p) => p.device_id === t.deviceId);
    result.push({
      truckId: t.deviceId,
      departedAt: departedAt(points, depot),
      plannedStart: plan?.start_at ?? "",
      planStatus: plan?.status ?? "",
      last: t.last,
      online: t.live,
      moving: t.moving,
      delivered: t.done,
      stops: t.total,
      next: t.next,
      minutesLate: t.lateMin,
      stopResults: (plan?.stops ?? [])
        .filter((s) => !s.blocked && !s.skipped)
        .map((s) => {
          const notes = s.noteIds.filter((id) => !/^(order|ext|task):/.test(id));
          const signed = notes.map((id) => out.signed.get(id)).filter((x): x is { at: string; signer: string; method: string } => Boolean(x));
          const missed = notes.map((id) => out.missed.get(id)).filter((x): x is string => Boolean(x));
          return {
            key: s.key,
            customer: s.customer,
            eta: s.eta,
            state: notes.length && signed.length === notes.length ? "delivered" : missed.length ? "not_delivered" : signed.length ? "partly" : "open",
            signedAt: signed.map((x) => x.at).sort().at(-1) ?? "",
            signer: signed[0]?.signer ?? "",
            notDeliveredReason: missed[0] ?? "",
          };
        }),
    });
  }
  return { ok: true, date, trucks: result };
}

// ───────────── missing ─────────────

type Gap = { customer: string; about: string; field: string; problem: string; placeId?: string; ask: { who: "agent" | "contact" | "office"; name: string; phone: string; email: string } };

export async function deliveriesMissing(sql: Sql, plant: Plant, date: string) {
  const notes = await waitingNotes(sql, plant.plantId, date);
  const jobs = await waitingJobs(sql, plant.plantId);
  const names = [...new Set([...notes.map((n) => n.customer), ...jobs.map((j) => j.customer)])];
  const cards = names.length
    ? await sql<{ id: string; name: string; agent_user_id: string | null; hash_agent_name: string; agent_name: string | null; agent_phone: string | null; agent_email: string | null }>`
        select c.id, c.name, c.agent_user_id, coalesce(c.hash_agent_name, '') as hash_agent_name, m.display_name as agent_name, m.phone as agent_phone, u.email as agent_email
        from customers c left join members m on m.user_id = c.agent_user_id left join "user" u on u.id = c.agent_user_id
        where c.plant_id = ${plant.plantId} and c.name = any(${names}::text[])
      `
    : [];
  const places = cards.length
    ? await sql<{ id: string; customer_id: string; label: string; address: string; contact_name: string; contact_phone: string; hours: string; needs_coord: boolean; lat: number | null; unload_equipment: string; has_ramp: string }>`
        select id, customer_id, label, address, contact_name, contact_phone, hours, needs_coord, lat, unload_equipment, has_ramp from customer_ship_locations where customer_id = any(${cards.map((c) => c.id)}::text[]) order by seq
      `
    : [];
  const gaps: Gap[] = [];
  const askFor = (customer: string, contact?: { name: string; phone: string }): Gap["ask"] => {
    const c = cards.find((x) => x.name === customer);
    if (c?.agent_user_id) return { who: "agent", name: c.agent_name ?? "", phone: c.agent_phone ?? "", email: c.agent_email ?? "" };
    if (contact && (contact.name || contact.phone)) return { who: "contact", name: contact.name, phone: contact.phone, email: "" };
    return { who: "office", name: "", phone: "", email: "" };
  };
  for (const name of names) {
    const c = cards.find((x) => x.name === name);
    if (!c) {
      gaps.push({ customer: name, about: "כרטיס לקוח", field: "card", problem: "אין כרטיס לקוח ב־GOLD FLOW בשם הזה", ask: askFor(name) });
      continue;
    }
    if (!c.agent_user_id) gaps.push({ customer: name, about: "כרטיס לקוח", field: "agent", problem: c.hash_agent_name ? `הסוכן בחשבשבת "${c.hash_agent_name}" לא מקושר למשתמש` : "אין סוכן מכירות בכרטיס", ask: askFor(name) });
    else if (!c.agent_phone) gaps.push({ customer: name, about: "סוכן", field: "agent_phone", problem: `אין טלפון לסוכן ${c.agent_name ?? ""}`.trim(), ask: { who: "office", name: c.agent_name ?? "", phone: "", email: "" } });
    const own = places.filter((p) => p.customer_id === c.id);
    if (!own.length) gaps.push({ customer: name, about: "כרטיס לקוח", field: "places", problem: "אין מקום אספקה בכרטיס", ask: askFor(name) });
    for (const p of own) {
      const about = p.label || p.address || "מקום אספקה";
      const contact = { name: p.contact_name, phone: p.contact_phone };
      if (!p.hours.trim()) gaps.push({ customer: name, about, field: "hours", problem: "אין שעות קבלה", ask: askFor(name, contact), placeId: p.id });
      else if (!readHours(p.hours).ok) gaps.push({ customer: name, about, field: "hours", problem: `שעות הקבלה לא נקראות: "${p.hours}"`, ask: askFor(name, contact), placeId: p.id });
      if (!p.contact_phone.trim()) gaps.push({ customer: name, about, field: "contact_phone", problem: p.needs_coord ? "דורש תיאום ואין טלפון" : "אין טלפון של איש קשר", ask: askFor(name, contact), placeId: p.id });
      if (p.unload_equipment === "unknown") gaps.push({ customer: name, about, field: "unloadEquipment", problem: "לא ידוע איך פורקים (מלגזה / רמפה / עגלה בלבד)", ask: askFor(name, contact), placeId: p.id } as Gap);
      if (p.has_ramp === "unknown") gaps.push({ customer: name, about, field: "ramp", problem: "לא ידוע אם יש רמפה", ask: askFor(name, contact), placeId: p.id } as Gap);
      if (p.lat === null) gaps.push({ customer: name, about, field: "map_place", problem: "אין מקום במפה (גוגל לא מצא או עוד לא חושב)", ask: { who: "office", name: "", phone: "", email: "" }, placeId: p.id });
    }
  }
  for (const n of notes) {
    if (!Number(n.pallets)) gaps.push({ customer: n.customer, about: `תעודה ${docLabel(n.doc_no)}`, field: "pallets", problem: "אין מספר משטחים בתעודה", ask: { who: "office", name: "", phone: "", email: "" } });
    if (!n.ship_address.trim()) gaps.push({ customer: n.customer, about: `תעודה ${docLabel(n.doc_no)}`, field: "address", problem: "אין כתובת בתעודה", ask: askFor(n.customer) });
  }
  const { listCardProposals } = await import("@/lib/mes/api/deliveries-plan");
  return { ok: true, date, count: gaps.length, gaps, pendingProposals: await listCardProposals(plant.plantId) };
}

// ───────────── summary ─────────────

const ON_TIME_MIN = 15;

export async function deliveriesSummary(sql: Sql, plant: Plant, date: string) {
  const l = await deliveriesLive(sql, plant, date);
  const [plans, requests, planned, noSig, devices] = await Promise.all([
    sql<{ device_id: string; start_at: string | null; depart_minute: number | null; load_expected: number | null; load_counted: number | null }>`
      select device_id, start_at::text as start_at, depart_minute, load_expected, load_counted from truck_day_plans where plant_id = ${plant.plantId} and day = ${date}::date
    `,
    sql<{ device_id: string; status: string; n: number }>`
      select device_id, status, count(*)::int as n from route_requests where plant_id = ${plant.plantId} and day = ${date}::date and status <> 'replaced' group by device_id, status
    `,
    sql<{ device_id: string; n: number }>`
      select device_id, count(*)::int as n from truck_planned_jobs where plant_id = ${plant.plantId} and day = ${date}::date and device_id is not null group by device_id
    `,
    sql<{ n: number }>`
      select count(*)::int as n from deliveries where plant_id = ${plant.plantId} and status = 'shipped' and pod_method in ('manual', 'hash')
        and (shipped_at at time zone 'Asia/Jerusalem')::date = ${date}::date
    `,
    sql<{ id: string; name: string }>`select id, name from driver_devices where plant_id = ${plant.plantId}`,
  ]);
  const gaps = await deliveriesMissing(sql, plant, date);
  const complaints = await sql<{ customer: string; description: string; status: string }>`
    select customer, description, status from tasks where plant_id = ${plant.plantId} and kind = 'complaint' and start_date = ${date}::date order by created_at
  `;
  const trucks = l.trucks.map((t) => {
    const plan = plans.find((p) => p.device_id === t.truckId);
    const results = t.stopResults;
    const timed = results.filter((r) => r.eta && r.signedAt);
    const late = timed.map((r) => Math.round((Date.parse(r.signedAt) - Date.parse(r.eta)) / 60_000));
    const req = (s: string) => requests.filter((r) => r.device_id === t.truckId && r.status === s).reduce((a, r) => a + r.n, 0);
    return {
      truckId: t.truckId,
      truck: devices.find((d) => d.id === t.truckId)?.name ?? "",
      plannedDeparture: plan?.start_at ?? "",
      actualDeparture: t.departedAt,
      departureLateMinutes: plan?.start_at && t.departedAt ? Math.round((Date.parse(t.departedAt) - Date.parse(plan.start_at)) / 60_000) : null,
      stops: results.length,
      delivered: results.filter((r) => r.state === "delivered").length,
      partly: results.filter((r) => r.state === "partly").length,
      notDelivered: results.filter((r) => r.state === "not_delivered").map((r) => ({ customer: r.customer, reason: r.notDeliveredReason })),
      open: results.filter((r) => r.state === "open").length,
      onTime: late.filter((m) => Math.abs(m) <= ON_TIME_MIN).length,
      timedStops: late.length,
      averageLateMinutes: late.length ? Math.round(late.reduce((a, b) => a + b, 0) / late.length) : null,
      perStop: results.map((r) => ({ customer: r.customer, eta: r.eta, signedAt: r.signedAt, minutesLate: r.eta && r.signedAt ? Math.round((Date.parse(r.signedAt) - Date.parse(r.eta)) / 60_000) : null, state: r.state, reason: r.notDeliveredReason })),
      routeRequests: { pending: req("pending"), approved: req("approved"), declined: req("declined") },
      palletCount: { expected: plan?.load_expected ?? null, counted: plan?.load_counted ?? null, mismatch: plan?.load_counted != null && plan.load_expected != null && plan.load_counted !== plan.load_expected },
      plannedJobsWithoutNote: planned.find((p) => p.device_id === t.truckId)?.n ?? 0,
    };
  });
  return {
    ok: true,
    date,
    onTimeRule: `signature within ${ON_TIME_MIN} minutes of the ETA`,
    trucks: trucks.filter((t) => t.stops > 0 || t.actualDeparture),
    notesMarkedDeliveredWithoutSignature: Number(noSig[0]?.n ?? 0),
    missingDataCount: gaps.count,
    customerComplaints: complaints.map((c) => ({ customer: c.customer, text: c.description.split("\n")[0] ?? "", status: c.status })),
  };
}

// ───────────── orders / job / customer ─────────────

export async function deliveriesOrders(sql: Sql, plant: Plant, from: string, to: string) {
  const rows = await sql<{ id: string; job_no: string; order_no: string; customer: string; description: string; qty: number; due: string; center: string | null; waiting: number; notes: string[] | null }>`
    select o.id, o.job_no, o.order_no, o.customer, o.description, o.qty_ordered as qty, o.due_date::text as due,
           (select s.center_id from work_orders w join route_steps s on s.work_order_id = w.id and s.status = 'active' where w.order_id = o.id and w.status = 'released' order by s.seq limit 1) as center,
           (select count(*) from work_orders w where w.order_id = o.id and w.qty > 0 and coalesce(w.sheet_ups, 0) = 0
              and (select s.center_id from route_steps s where s.work_order_id = w.id and s.status = 'active' order by s.seq limit 1) = 'ship'
              and not exists (select 1 from delivery_pallets dp join deliveries d on d.id = dp.delivery_id where dp.wo_id = w.id and d.status <> 'cancelled'))::int as waiting,
           (select jsonb_agg(distinct d.doc_no) from delivery_lines l join deliveries d on d.id = l.delivery_id where l.order_id = o.id and d.status in ('draft', 'issued')) as notes
    from orders o
    where o.plant_id = ${plant.plantId} and o.due_date between ${from}::date and ${to}::date
    order by o.due_date, o.customer, o.job_no
    limit 400
  `;
  return {
    ok: true,
    from,
    to,
    orders: rows.map((r) => ({
      orderId: r.id,
      jobNo: r.job_no,
      orderNo: r.order_no,
      customer: r.customer,
      description: r.description,
      qty: Number(r.qty),
      due: r.due,
      station: r.center ? { id: r.center, name: centerName(r.center) } : null,
      palletsWaitingToShip: Number(r.waiting),
      openNotes: (r.notes ?? []).map(docLabel),
    })),
  };
}

export async function deliveriesJob(sql: Sql, plant: Plant, no: string) {
  const order = (await sql<{ id: string; job_no: string; order_no: string; customer: string; description: string; qty: number; due: string; item_code: string }>`
    select id, job_no, order_no, customer, description, qty_ordered as qty, due_date::text as due, item_code from orders where plant_id = ${plant.plantId} and job_no = ${no} limit 1
  `)[0];
  if (!order) return null;
  const [pallets, notes] = await Promise.all([
    sql<{ wo_no: string; qty: number; center: string | null; note: string | null; status: string }>`
      select w.wo_no, w.qty, w.status,
             (select s.center_id from route_steps s where s.work_order_id = w.id and s.status = 'active' order by s.seq limit 1) as center,
             (select d.doc_no from delivery_pallets dp join deliveries d on d.id = dp.delivery_id where dp.wo_id = w.id and d.status <> 'cancelled' limit 1) as note
      from work_orders w where w.order_id = ${order.id} and coalesce(w.sheet_ups, 0) = 0 and w.wo_no like '%/%' order by w.wo_no
    `,
    sql<{ id: string; doc_no: string; status: string; ship_address: string; qty: number }>`
      select d.id, d.doc_no, d.status, d.ship_address, sum(l.qty)::int as qty from delivery_lines l join deliveries d on d.id = l.delivery_id
      where l.order_id = ${order.id} and d.status <> 'cancelled' group by d.id order by d.doc_no
    `,
  ]);
  return {
    ok: true,
    job: { orderId: order.id, jobNo: order.job_no, orderNo: order.order_no, customer: order.customer, description: order.description, item: order.item_code, qty: Number(order.qty), due: order.due },
    pallets: pallets.map((p) => ({ palletNo: p.wo_no, qty: Number(p.qty), station: p.center ? centerName(p.center) : p.status === "done" ? "סיים" : "", waitingToShip: p.center === "ship" && !p.note, note: p.note ? docLabel(p.note) : "" })),
    notes: notes.map((n) => ({ id: n.id, docNo: docLabel(n.doc_no), status: n.status, address: addressOneLine(n.ship_address), qty: Number(n.qty) })),
  };
}

export async function deliveriesCustomer(sql: Sql, plant: Plant, name: string) {
  const c = (await sql<{ id: string; name: string; customer_no: string | null; address: string; city: string; phone: string; agent_user_id: string | null; hash_agent_name: string; agent_name: string | null; agent_phone: string | null; agent_email: string | null }>`
    select c.id, c.name, c.customer_no, coalesce(c.address, '') as address, coalesce(c.city, '') as city, coalesce(c.phone, '') as phone, c.agent_user_id,
           coalesce(c.hash_agent_name, '') as hash_agent_name, m.display_name as agent_name, m.phone as agent_phone, u.email as agent_email
    from customers c left join members m on m.user_id = c.agent_user_id left join "user" u on u.id = c.agent_user_id
    where c.plant_id = ${plant.plantId} and ${name} <> '' and (c.name = ${name} or (coalesce(c.customer_no, '') <> '' and c.customer_no = ${name})) limit 1
  `)[0];
  if (!c) return null;
  const places = await sql<{ id: string; label: string; address: string; contact_name: string; contact_phone: string; hours: string; needs_coord: boolean; coord_hours: number | null; lat: number | null; lng: number | null }>`
    select id, label, address, contact_name, contact_phone, hours, needs_coord, coord_hours, lat, lng from customer_ship_locations where customer_id = ${c.id} order by seq
  `;
  return {
    ok: true,
    customer: {
      id: c.id,
      name: c.name,
      customerNo: c.customer_no ?? "",
      address: [c.address, c.city].filter(Boolean).join(", "),
      phone: c.phone,
      salesAgent: c.agent_user_id ? { name: c.agent_name ?? "", phone: c.agent_phone ?? "", email: c.agent_email ?? "" } : null,
      hashavshevetAgent: c.hash_agent_name,
    },
    places: places.map((p) => ({
      id: p.id,
      label: p.label,
      address: p.address,
      contact: { name: p.contact_name, phone: p.contact_phone },
      receivingHours: p.hours,
      receivingHoursReadable: p.hours ? readHours(p.hours).ok : false,
      coordinationRequired: p.needs_coord,
      coordinationHoursAhead: p.coord_hours,
      mapPlace: p.lat === null ? null : { lat: p.lat, lng: p.lng },
    })),
  };
}


// ───────────── היתכנות (שלב 2) ─────────────

export type PlanCheck = {
  deviceId: string;
  feasible: boolean;
  problems: string[];
  pallets: number;
  capacity: number;
  trailerPallets: number;
  trailer: boolean;
  driverName: string;
  stopNotes: Record<string, string>;
  loaded: { done: number; total: number };
};

/**
 * האם הסידור של כל משאית ביום אפשרי (בעלים 17.11): חושב ולא השתנה מאז, אין תחנה שלא נכנסה, מסתיים לפני סוף היום,
 * המשטחים נכנסים (15, או 21 עם נגרר), אין נגרר לאתר עם עגלה בלבד או מגבלת רכב, לכל תחנה מקום במפה, ולכל פקע תעודה.
 * אותה בדיקה במסך ולבוט.
 */
export async function planChecks(sql: Sql, plantId: string, day: string): Promise<PlanCheck[]> {
  const [devices, plans, settings, planned] = await Promise.all([
    (await import("@/lib/mes/route-devices.server")).routeDevices(sql, plantId),
    sql<{ device_id: string; stops: PlanStop[]; stale: boolean; end_at: string | null; trailer: boolean; driver_name: string; stop_notes: Record<string, string> }>`
      select device_id, stops, stale, end_at::text as end_at, trailer, driver_name, stop_notes from truck_day_plans where plant_id = ${plantId} and day = ${day}::date
    `,
    truckSettings(sql, plantId),
    sql<{ device_id: string; n: number }>`select device_id, count(*)::int as n from truck_planned_jobs where plant_id = ${plantId} and day = ${day}::date and device_id is not null group by device_id`,
  ]);
  const noteIds = plans.flatMap((p) => p.stops.flatMap((s) => s.noteIds)).filter((id) => !/^(order|ext|task):/.test(id));
  const [places, pallets, loads] = noteIds.length
    ? await Promise.all([
        sql<{ id: string; unload_equipment: string; max_vehicle: string }>`
          select d.id, coalesce(l.unload_equipment, 'unknown') as unload_equipment, coalesce(l.max_vehicle, '') as max_vehicle
          from deliveries d left join customer_ship_locations l on l.id = d.ship_location_id where d.id = any(${noteIds}::text[])
        `,
        sql<{ delivery_id: string; wo_id: string }>`select delivery_id, wo_id from delivery_pallets where delivery_id = any(${noteIds}::text[])`,
        sql<{ wo_id: string }>`select wo_id from pallet_loads where plant_id = ${plantId} and day = ${day}::date`,
      ])
    : [[], [], []];
  const loadedSet = new Set(loads.map((l) => l.wo_id));
  return devices.map((dev) => {
    const plan = plans.find((p) => p.device_id === dev.id);
    const route = (plan?.stops ?? []).filter((s) => !s.blocked && !s.skipped);
    const off = (plan?.stops ?? []).filter((s) => s.blocked || s.skipped);
    const problems: string[] = [];
    const total = route.reduce((a, s) => a + (s.pallets ?? 0), 0);
    const trailer = Boolean(plan?.trailer);
    const capacity = Number(dev.capacity_pallets) + (trailer ? Number(dev.trailer_pallets) : 0);
    if (plan && plan.stops.length) {
      if (plan.stale) problems.push("השתנה מאז החישוב: צריך לחשב שוב");
      for (const s of off) problems.push(`${s.customer} לא נכנס לסידור (הסיבה בתחנה)`);
      if (plan.end_at && settings.endMinute) {
        const end = new Date(plan.end_at);
        const limit = israelInstant(day, settings.endMinute);
        if (end > limit) problems.push(`מסתיים אחרי סוף יום העבודה (${String(Math.floor(settings.endMinute / 60)).padStart(2, "0")}:${String(settings.endMinute % 60).padStart(2, "0")})`);
      }
      if (total > capacity) problems.push(`${total} משטחים, ובמשאית ${capacity}${!trailer && Number(dev.trailer_pallets) && total <= Number(dev.capacity_pallets) + Number(dev.trailer_pallets) ? " (עם נגרר ייכנס)" : ""}`);
      for (const s of route) {
        if (s.lat === null) problems.push(`${s.customer}: אין מקום במפה`);
        if (trailer) {
          const pl = s.noteIds.map((id) => places.find((p) => p.id === id)).filter(Boolean);
          if (pl.some((p) => p!.unload_equipment === "pallet_jack")) problems.push(`${s.customer}: פורקים בעגלה בלבד — בלי נגרר`);
          else if (pl.some((p) => /נגרר|trailer/i.test(p!.max_vehicle))) problems.push(`${s.customer}: מגבלת רכב (${pl.find((p) => p!.max_vehicle)?.max_vehicle})`);
        }
      }
    }
    const jobs = Number(planned.find((p) => p.device_id === dev.id)?.n ?? 0);
    if (jobs) problems.push(`${jobs === 1 ? "פקע אחת" : `${jobs} פקעות`} בלי תעודה: להנפיק לפני היציאה`);
    const mine = pallets.filter((p) => route.some((s) => s.noteIds.includes(p.delivery_id)));
    return {
      deviceId: dev.id,
      feasible: problems.length === 0 && Boolean(plan?.stops.length),
      problems,
      pallets: total,
      capacity,
      trailerPallets: Number(dev.trailer_pallets),
      trailer,
      driverName: plan?.driver_name ?? "",
      stopNotes: plan?.stop_notes ?? {},
      loaded: { done: mine.filter((p) => loadedSet.has(p.wo_id)).length, total: mine.length },
    };
  });
}

// ───────────── מה השתנה (שלב 3) ─────────────

export type DeliveryChange = {
  at: string;
  type: string;
  truckId: string;
  customer: string;
  noteId: string;
  docNo: string;
  detail: string;
};

const CHANGES_LIMIT = 200;

/**
 * מה השתנה מאז (בעלים 17.11, שלב 3: "changes since" — הבוט בודק כל כמה דקות, ואדם רואה את אותה רשימה ביומן הפעולות).
 * נבנה ממה שכבר נרשם: תעודות שהונפקו / בוטלו / נחתמו / לא נמסרו, בקשות מהנהג, אישור סידור, יציאה מהמפעל, משטח שהגיע לממתין למשלוח,
 * ספירת משטחים שלא התאימה, תלונות, ופעולות של אנשים (ושל הבוט) בסידור. since בלעדי; next = הזמן של האחרון שהוחזר.
 */
export async function deliveriesChanges(sql: Sql, plant: Plant, since: string, opts: { withBot?: boolean } = {}): Promise<{ events: DeliveryChange[]; next: string; more: boolean }> {
  const s = Number.isNaN(Date.parse(since)) ? new Date(Date.now() - 60 * 60_000).toISOString() : new Date(Date.parse(since)).toISOString();
  const p = plant.plantId;
  const [issued, shipped, noteEvents, requests, approvals, pallets, tasks, actions, devices] = await Promise.all([
    sql<{ at: string; id: string; doc_no: string; customer: string }>`
      select issued_at::text as at, id, doc_no, customer from deliveries where plant_id = ${p} and issued_at > ${s}::timestamptz order by issued_at limit ${CHANGES_LIMIT}
    `,
    sql<{ at: string; id: string; doc_no: string; customer: string; device: string | null; method: string; signer: string }>`
      select shipped_at::text as at, id, doc_no, customer, pod_device_id as device, coalesce(pod_method, '') as method, coalesce(nullif(pod_signer, ''), pod_name) as signer
      from deliveries where plant_id = ${p} and status = 'shipped' and shipped_at > ${s}::timestamptz order by shipped_at limit ${CHANGES_LIMIT}
    `,
    sql<{ at: string; delivery_id: string; action: string; detail: string; doc_no: string; customer: string; user_name: string }>`
      select e.created_at::text as at, e.delivery_id, e.action, e.detail, d.doc_no, d.customer, e.user_name
      from delivery_events e join deliveries d on d.id = e.delivery_id
      where e.plant_id = ${p} and e.created_at > ${s}::timestamptz and (e.action = 'cancel' or e.detail like 'לא נמסר:%' or e.detail like 'הנהג דילג%' or e.detail like 'מקום האספקה%')
      order by e.created_at limit ${CHANGES_LIMIT}
    `,
    sql<{ at: string; decided: string | null; device_id: string; kind: RouteRequestKind; reason: string; status: string; decided_by_name: string }>`
      select created_at::text as at, decided_at::text as decided, device_id, kind, reason, status, decided_by_name from route_requests
      where plant_id = ${p} and (created_at > ${s}::timestamptz or decided_at > ${s}::timestamptz) and status <> 'replaced' order by created_at limit ${CHANGES_LIMIT}
    `,
    sql<{ at: string; device_id: string; by: string; day: string }>`
      select approved_at::text as at, device_id, approved_by_name as by, day::text as day from truck_day_plans where plant_id = ${p} and approved_at > ${s}::timestamptz order by approved_at limit ${CHANGES_LIMIT}
    `,
    sql<{ at: string; wo_no: string; customer: string; description: string }>`
      select w.created_at::text as at, w.wo_no, o.customer, o.description from work_orders w join orders o on o.id = w.order_id
      where w.plant_id = ${p} and w.created_at > ${s}::timestamptz and w.wo_no like '%/%'
        and (select st.center_id from route_steps st where st.work_order_id = w.id and st.status = 'active' order by st.seq limit 1) = 'ship'
      order by w.created_at limit ${CHANGES_LIMIT}
    `,
    sql<{ at: string; title: string; kind: string; customer: string }>`
      select created_at::text as at, title, coalesce(kind, '') as kind, coalesce(customer, '') as customer from tasks
      where plant_id = ${p} and created_at > ${s}::timestamptz and (kind = 'complaint' or title like 'ספירת משטחים%' or title like 'לא נמסר:%')
      order by created_at limit ${CHANGES_LIMIT}
    `,
    sql<{ at: string; actor_kind: string; actor_name: string; action: string; input: Record<string, unknown> }>`
      select at::text as at, actor_kind, actor_name, action, input from delivery_actions
      where plant_id = ${p} and at > ${s}::timestamptz and method <> 'GET' and ok and action not like 'hash.%' and (${opts.withBot ?? false} or actor_kind <> 'bot')
      order by at limit ${CHANGES_LIMIT}
    `,
    sql<{ id: string; name: string }>`select id, name from driver_devices where plant_id = ${p}`,
  ]);
  const out: DeliveryChange[] = [];
  const add = (e: Partial<DeliveryChange> & { at: string; type: string }) => out.push({ truckId: "", customer: "", noteId: "", docNo: "", detail: "", ...e });
  for (const r of issued) add({ at: r.at, type: "note.issued", noteId: r.id, docNo: docLabel(r.doc_no), customer: r.customer });
  for (const r of shipped)
    add({
      at: r.at,
      type: r.method === "manual" || r.method === "hash" ? "note.marked_delivered" : "stop.delivered",
      truckId: r.device ?? "",
      noteId: r.id,
      docNo: docLabel(r.doc_no),
      customer: r.customer,
      detail: r.signer,
    });
  for (const e of noteEvents) {
    const type = e.action === "cancel" ? "note.cancelled" : e.detail.startsWith("לא נמסר:") ? "stop.not_delivered" : e.detail.startsWith("הנהג דילג") ? "stop.skipped" : "note.place_changed";
    add({ at: e.at, type, noteId: e.delivery_id, docNo: docLabel(e.doc_no), customer: e.customer, detail: e.detail.replace(/^לא נמסר:\s*/, "").replace(/ · (מיקום|בלי מיקום).*$/, "") });
  }
  for (const r of requests) {
    if (Date.parse(r.at) > Date.parse(s)) add({ at: r.at, type: "route.request", truckId: r.device_id, detail: `${REQUEST_KIND_LABEL[r.kind] ?? r.kind}${r.reason ? `: ${r.reason}` : ""}` });
    if (r.decided && Date.parse(r.decided) > Date.parse(s) && (r.status === "approved" || r.status === "declined")) add({ at: r.decided, type: "route.decided", truckId: r.device_id, detail: `${r.status === "approved" ? "אושר" : "נדחה"} ע״י ${r.decided_by_name}` });
  }
  for (const a of approvals) add({ at: a.at, type: "plan.approved", truckId: a.device_id, detail: `${a.day} · ${a.by}` });
  for (const w of pallets) add({ at: w.at, type: "job.ready", customer: w.customer, detail: `משטח ${w.wo_no} · ${w.description}` });
  for (const t of tasks) add({ at: t.at, type: t.kind === "complaint" ? "complaint" : t.title.startsWith("ספירת") ? "count.mismatch" : "task", customer: t.customer, detail: t.title });
  for (const a of actions) add({ at: a.at, type: a.actor_kind === "bot" ? "bot.action" : "user.action", truckId: String(a.input?.deviceId ?? ""), detail: `${a.actor_name}: ${a.action}` });
  // יציאה מהמפעל: לכל משאית עם סידור היום, הנקודה הראשונה רחוק מהמפעל
  const today = israelYmd();
  const settings = await truckSettings(sql, p);
  const depot = settings.depotLat !== null && settings.depotLng !== null ? { lat: settings.depotLat, lng: settings.depotLng } : null;
  if (depot) {
    const withPlan = await sql<{ device_id: string }>`select device_id from truck_day_plans where plant_id = ${p} and day = ${today}::date and jsonb_array_length(stops) > 0`;
    const pointsOf = await dayPointsByDevice(sql, withPlan.map((d) => d.device_id), today);
    for (const d of withPlan) {
      const left = departedAt(pointsOf.get(d.device_id) ?? [], depot);
      if (left && Date.parse(left) > Date.parse(s)) add({ at: left, type: "truck.departed", truckId: d.device_id, detail: devices.find((x) => x.id === d.device_id)?.name ?? "" });
    }
  }
  out.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const events = out.slice(0, CHANGES_LIMIT);
  const more = out.length > CHANGES_LIMIT;
  const next = events.length ? new Date(Date.parse(events[events.length - 1]!.at)).toISOString() : new Date().toISOString();
  return { events, next, more };
}
