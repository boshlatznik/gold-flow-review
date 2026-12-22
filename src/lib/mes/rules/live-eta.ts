/**
 * Live arrival times (the owner 16.12: "השעות הצפויות להגיע לכל תחנה לא מתעדכנות בזמן אמת"). The plan's times (truck_day_plans.stops[].eta)
 * are fixed when the route is computed; once the truck runs late they stay at the planned time and the screen shows 09:22 at 11:07.
 * Here, for today's route only: the next stop not yet delivered is reached no earlier than now + the drive from the truck's last GPS
 * point, and never earlier than planned; every later stop keeps its planned gap from the stop before it (unloading + driving as the
 * plan computed), and also never earlier than planned. The finish moves by the delay of the last stop. Pure, used by the server and the phone.
 */
import type { PlanStop } from "./route-plan";
import { roadMs } from "./route-plan";

type Stop = Pick<PlanStop, "key" | "eta" | "lat" | "lng">;

export type LiveEtas = {
  /** live arrival per pending stop key (ISO); a delivered stop or a stop without a planned time is not in it */
  etas: Map<string, string>;
  /** the finish moved by the delay of the last pending stop; "" when the plan has no finish */
  endAt: string;
  /** minutes the last pending stop runs behind its plan (0 = on time) */
  delayMin: number;
};

export function liveEtas(input: { stops: Stop[]; done: Set<string>; at: { lat: number; lng: number } | null; nowMs: number; endAt?: string | null }): LiveEtas {
  const etas = new Map<string, string>();
  let prev: { planned: number; live: number } | null = null;
  let delay = 0;
  for (const s of input.stops) {
    if (input.done.has(s.key)) {
      prev = null;
      continue;
    }
    const planned = s.eta ? Date.parse(s.eta) : NaN;
    if (!Number.isFinite(planned)) continue;
    const earliest = prev
      ? prev.live + Math.max(0, planned - prev.planned)
      : input.nowMs + (input.at && s.lat !== null && s.lng !== null ? roadMs(input.at, { lat: s.lat, lng: s.lng }) : 0);
    const live = Math.max(planned, earliest);
    etas.set(s.key, new Date(live).toISOString());
    delay = live - planned;
    prev = { planned, live };
  }
  const end = input.endAt ? Date.parse(input.endAt) : NaN;
  return { etas, endAt: Number.isFinite(end) ? new Date(end + delay).toISOString() : "", delayMin: Math.round(delay / 60_000) };
}
