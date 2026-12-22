/**
 * DISPATCH-V2 — the owner's live map (the owner 1.12 via the CTO). Where each truck is now, its stops in order (done ones marked), the
 * depot, and the trucks stopped far from a planned stop (stop alert) in red. Pure: the data comes from ownerDayView.
 */
import type { PlanStop } from "./route-plan";
import { doneKeys } from "./live-plan";
import { addDaysYmd, fmtTime, israelInstant, israelYmd, ymdShort } from "./dates";
import { isBusinessDay } from "./business-days";
import { liveEtas } from "./live-eta";

/** a position older than this is drawn and listed as stale (the owner 2.12), not as live */
export const STALE_MIN = 30;

export type OwnerMapTruck = {
  deviceId: string;
  name: string;
  /** the last GPS point, live = in the last 10 minutes */
  at: { lat: number; lng: number; time: string; live: boolean; ageMin: number; stale: boolean } | null;
  stopped: number | null;
  stops: { n: number; lat: number; lng: number; customer: string; done: boolean }[];
  /** a company device in the vehicle (rules/company-device.ts): shown always; minutes since its last point, its speed, moving or not */
  company: { silentMin: number | null; kmh: number | null; moving: boolean } | null;
};
export type OwnerMap = {
  depot: [number, number] | null;
  trucks: OwnerMapTruck[];
  bounds: [[number, number], [number, number]] | null;
  /** every active truck with no point at all: listed under the map as "אין מיקום" */
  noLocation: { deviceId: string; name: string }[];
};

/** how old a position is, as the screen says it: minutes, hours (to a day), then the date and time in the plant's format ("01/12 14:05") */
export function truckAge(at: string, nowMs: number): { unit: "min" | "hour" | "date"; n: number; stamp: string } {
  const min = Math.max(0, Math.floor((nowMs - Date.parse(at)) / 60_000));
  if (min < 60) return { unit: "min", n: min, stamp: "" };
  if (min < 24 * 60) return { unit: "hour", n: Math.floor(min / 60), stamp: "" };
  const when = new Date(at);
  return { unit: "date", n: min, stamp: `${ymdShort(israelYmd(when))} ${fmtTime(when)}`.trim() };
}

export function ownerMapOf(input: {
  depot: { lat: number; lng: number } | null;
  trucks: { deviceId: string; name: string; stopped: number | null }[];
  plans: { deviceId: string; stops: Pick<PlanStop, "key" | "noteIds" | "lat" | "lng" | "customer" | "skipped" | "blocked">[] }[];
  last: { deviceId: string; lat: number; lng: number; at: string; live: boolean; company?: { silentMin: number | null; kmh: number | null; moving: boolean } | null }[];
  closedIds: Set<string>;
  nowMs?: number;
}): OwnerMap {
  const nowMs = input.nowMs ?? Date.now();
  const trucks = input.trucks.map((t): OwnerMapTruck => {
    const stops = (input.plans.find((p) => p.deviceId === t.deviceId)?.stops ?? []).filter((s) => !s.skipped && !s.blocked);
    const done = new Set(doneKeys(stops, input.closedIds));
    const l = input.last.find((x) => x.deviceId === t.deviceId);
    return {
      deviceId: t.deviceId,
      name: t.name,
      at: l ? { lat: l.lat, lng: l.lng, time: l.at, live: l.live, ageMin: Math.max(0, Math.floor((nowMs - Date.parse(l.at)) / 60_000)), stale: nowMs - Date.parse(l.at) > STALE_MIN * 60_000 } : null,
      stopped: t.stopped,
      company: l?.company ?? null,
      stops: stops
        .map((s, k) => ({ n: k + 1, lat: s.lat, lng: s.lng, customer: s.customer, done: done.has(s.key) }))
        .filter((s): s is { n: number; lat: number; lng: number; customer: string; done: boolean } => s.lat !== null && s.lng !== null),
    };
  });
  const pts: [number, number][] = [
    ...(input.depot ? [[input.depot.lng, input.depot.lat] as [number, number]] : []),
    ...trucks.flatMap((t) => [...(t.at ? [[t.at.lng, t.at.lat] as [number, number]] : []), ...t.stops.map((s) => [s.lng, s.lat] as [number, number])]),
  ];
  const bounds: OwnerMap["bounds"] = pts.length
    ? [[Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1]))], [Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))]]
    : null;
  return { depot: input.depot ? [input.depot.lng, input.depot.lat] : null, trucks, bounds, noLocation: trucks.filter((t) => !t.at).map((t) => ({ deviceId: t.deviceId, name: t.name })) };
}

/** the next working day after today (Israeli calendar: no Friday, Saturday or holiday): tomorrow when it works, else the one after it */
export function nextWorkingDay(today: string, isWorkday: (d: Date) => boolean = isBusinessDay): string {
  let day = addDaysYmd(today, 1);
  for (let i = 0; i < 20; i++) {
    const [y, m, d] = day.split("-").map(Number) as [number, number, number];
    if (isWorkday(new Date(y, m - 1, d))) return day;
    day = addDaysYmd(day, 1);
  }
  return addDaysYmd(today, 1);
}

/** one stop of a day's route as the owner reads it: in the plan's order, delivered (all its notes / tasks closed) or still pending */
/** ready: the readiness of the stop's job parts (rules/plan-vs-scan.ts partsReadiness), null for a stop of notes only */
/** eta: the live arrival on today's running route (rules/live-eta.ts), else the plan's; planned: the plan's time when the live one moved from it */
export type DayRouteStop = { customer: string; address: string; eta: string; planned?: string; status: "delivered" | "pending"; ready?: { ready: number; left: number } | null };
/** the readiness of the job parts of a stop on a truck: summed over the stop's order keys, null when it has none */
export type StopReadiness = (deviceId: string, orderIds: string[]) => { ready: number; left: number } | null;
const orderIdsOf = (noteIds: string[]) => [...new Set(noteIds.map((id) => /^order:([^:]+)/.exec(id)?.[1]).filter((x): x is string => Boolean(x)))];
export type DayRouteTruck = {
  deviceId: string;
  name: string;
  driver: string;
  /** the plan's status (draft / approved), "none" when the truck has no plan that day */
  status: string;
  /** when the truck leaves the depot (ISO): the computed start, else the day's departure minute, else the plant's; "" with no plan */
  departAt: string;
  /** the finish: live on today's running route (moved by the delay), else the plan's; "" when unknown */
  endAt?: string;
  stops: DayRouteStop[];
};

type DayPlanIn = {
  deviceId: string;
  driver: string;
  status: string;
  startAt?: string | null;
  departMinute?: number | null;
  endAt?: string | null;
  stops: (Pick<PlanStop, "key" | "customer" | "address" | "eta" | "skipped" | "blocked" | "noteIds"> & Partial<Pick<PlanStop, "lat" | "lng">>)[];
};

/**
 * The routes of one day per truck, from the same day plans the dispatcher board holds (truck_day_plans): the stops in the plan's
 * order without skipped / blocked ones, each delivered or pending (`closedIds`, the same done rule as live changes). A truck whose
 * plan is not computed yet falls back to the customers of the notes assigned to it that day; no plan and no notes: an empty list.
 * Used for today and for the next working day (the owner 3.12: "אני לא רואה את המסלול").
 */
export function dayRoutesOf(input: {
  day: string;
  devices: { deviceId: string; name: string }[];
  plans: DayPlanIn[];
  assigned: { deviceId: string; customer: string }[];
  closedIds?: Set<string>;
  /** the plant's default departure (truck_settings.start_minute) */
  startMinute?: number;
  readiness?: StopReadiness;
  /** today only: recompute the pending stops' times from the truck's last GPS point and now (approved plans) */
  live?: { nowMs: number; at: (deviceId: string) => { lat: number; lng: number } | null };
}): DayRouteTruck[] {
  const closed = input.closedIds ?? new Set<string>();
  return input.devices.map((d) => {
    const p = input.plans.find((x) => x.deviceId === d.deviceId);
    const route = (p?.stops ?? []).filter((s) => !s.skipped && !s.blocked && s.noteIds.length > 0);
    const done = new Set(doneKeys(route, closed));
    const live = p && input.live && p.status === "approved" && route.length
      ? liveEtas({ stops: route.map((s) => ({ key: s.key, eta: s.eta, lat: s.lat ?? null, lng: s.lng ?? null })), done, at: input.live.at(d.deviceId), nowMs: input.live.nowMs, endAt: p.endAt })
      : null;
    const planned: DayRouteStop[] = route.map((s) => {
      const orders = orderIdsOf(s.noteIds);
      const eta = live?.etas.get(s.key) ?? s.eta;
      return { customer: s.customer, address: s.address, eta, ...(eta !== s.eta ? { planned: s.eta } : {}), status: done.has(s.key) ? "delivered" : "pending", ready: orders.length && input.readiness ? input.readiness(d.deviceId, orders) : null };
    });
    const customers = [...new Set(input.assigned.filter((a) => a.deviceId === d.deviceId).map((a) => a.customer))];
    const minute = p ? (p.departMinute ?? input.startMinute ?? null) : null;
    return {
      deviceId: d.deviceId,
      name: d.name,
      driver: p?.driver ?? "",
      status: p?.status ?? "none",
      departAt: p?.startAt ? new Date(p.startAt).toISOString() : minute !== null ? israelInstant(input.day, minute).toISOString() : "",
      endAt: live?.endAt || (p?.endAt ? new Date(p.endAt).toISOString() : ""),
      stops: planned.length ? planned : customers.map((customer) => ({ customer, address: "", eta: "", status: "pending" as const })),
    };
  });
}

/** every active truck under the map, whatever the map does: live with its age, stale (grey) with its age, or no location */
export function positionRows(map: OwnerMap, nowMs: number): { deviceId: string; name: string; state: "live" | "stale" | "none"; age: ReturnType<typeof truckAge> | null }[] {
  return map.trucks.map((t) => ({ deviceId: t.deviceId, name: t.name, state: t.at ? (t.at.stale ? "stale" : "live") : "none", age: t.at ? truckAge(t.at.time, nowMs) : null }));
}

export type TomorrowPlan = {
  day: string;
  /** false when tomorrow is not a working day and this is the next working day */
  isTomorrow: boolean;
  trucks: DayRouteTruck[];
};

/** Tomorrow's routes per truck (the next working day when tomorrow is not one): dayRoutesOf on that day */
export function tomorrowPlanOf(input: {
  today: string;
  devices: { deviceId: string; name: string }[];
  plans: DayPlanIn[];
  assigned: { deviceId: string; customer: string }[];
  isWorkday?: (d: Date) => boolean;
  startMinute?: number;
  readiness?: StopReadiness;
}): TomorrowPlan {
  const day = nextWorkingDay(input.today, input.isWorkday);
  return { day, isTomorrow: day === addDaysYmd(input.today, 1), trucks: dayRoutesOf({ day, devices: input.devices, plans: input.plans, assigned: input.assigned, startMinute: input.startMinute, readiness: input.readiness }) };
}
