/**
 * "איפה המשאית" (the owner 9.12, from the dispatcher app): one pure reading of a truck's live state for the board's lane card and the
 * where-panel. The data is TruckLive (dispatch.server.ts); nothing here reads or writes. A position older than STALE_WHERE_MIN
 * is shown grey, never hidden: the dispatcher still sees where the truck was last, and how long ago.
 */
import { truckAge } from "@/lib/mes/rules/owner-map";

export const STALE_WHERE_MIN = 10;

export type WhereInput = {
  last: { lat: number; lng: number; at: string } | null;
  done: number;
  total: number;
  next: { customer: string; eta: string } | null;
};

export type TruckWhere =
  | { kind: "none"; done: number; left: number; total: number; next: WhereInput["next"] }
  | { kind: "fresh" | "stale"; age: ReturnType<typeof truckAge>; ageMin: number; at: { lat: number; lng: number }; done: number; left: number; total: number; next: WhereInput["next"] };

export function truckWhere(input: WhereInput, nowMs: number): TruckWhere {
  const left = Math.max(0, input.total - input.done);
  const base = { done: input.done, left, total: input.total, next: input.next };
  if (!input.last) return { kind: "none", ...base };
  const ageMin = Math.max(0, Math.floor((nowMs - Date.parse(input.last.at)) / 60_000));
  return { kind: ageMin > STALE_WHERE_MIN ? "stale" : "fresh", age: truckAge(input.last.at, nowMs), ageMin, at: { lat: input.last.lat, lng: input.last.lng }, ...base };
}

/**
 * the roles that may see where a truck is on /dispatch (the owner always). The warehouse home (/m/warehouse) shows it too, per truck, to whoever
 * opens that screen (the owner 13.12: "בקשתי שלמחסנאי יהיה גם אפשרות לראות איפה הנהג נמצא"; warehouseDayView.where)
 */
export const WHERE_ROLES = ["admin", "production"] as const;
