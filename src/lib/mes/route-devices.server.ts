/** The one list of devices that carry routes (rules/route-devices.ts): the board, the owner and warehouse homes, live trucks, the bot's day */
import type { Sql } from "@/lib/db";
import { isRouteDevice, personNames } from "@/lib/mes/rules/route-devices";

export type RouteDevice = { id: string; name: string; kind: "vehicle" | "carrier"; phone_kind: string; capacity_pallets: number; trailer_pallets: number; default_phone_id: string | null };

export async function routeDevices(sql: Sql, plantId: string, opts: { carriers?: boolean } = {}): Promise<RouteDevice[]> {
  const [rows, members] = await Promise.all([
    sql<RouteDevice>`
      select id, name, kind, phone_kind, capacity_pallets, trailer_pallets, default_phone_id from driver_devices
      where plant_id = ${plantId} and revoked_at is null and active and kind in ('vehicle', 'carrier') order by created_at
    `,
    sql<{ display_name: string }>`select display_name from members where plant_id = ${plantId}`,
  ]);
  const people = personNames(members.map((m) => ({ displayName: m.display_name })));
  return rows
    .filter((d) => (opts.carriers ?? true) || d.kind === "vehicle")
    .filter((d) => isRouteDevice({ name: d.name, kind: d.kind, active: true, revoked: false }, people))
    .map((d) => ({ ...d, capacity_pallets: Number(d.capacity_pallets), trailer_pallets: Number(d.trailer_pallets) }));
}
