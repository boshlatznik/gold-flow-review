/**
 * Who can carry a route (the owner 3.12 via the CTO: "Moti is a dispatcher and warehouse worker. Moti can't be in the route. Right now
 * only one device drives"). A route column, a driver choice and a stop of the owner's / the bot's day are a driving device only:
 * a vehicle or carrier card, or a paired phone that drives itself. A phone is paired by its person's name, and every row of
 * driver_devices was created with kind 'vehicle' (the default), so a dispatcher's or warehouse worker's phone became a truck.
 * Members never drive here (there is no driver role, the drivers use the paired phone, not an account): a device named after a
 * member of the plant (the whole name, or the first name alone) is that person's phone, not a truck. Pure; the rows come from
 * routeDevices (route-devices.server.ts).
 */

const norm = (s: string) =>
  s
    .normalize("NFKC")
    .replace(/["'׳״`]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

/** the names a person's phone would carry: the member's whole name and the first name */
export function personNames(members: { displayName: string }[]): Set<string> {
  const out = new Set<string>();
  for (const m of members) {
    const full = norm(m.displayName);
    if (!full) continue;
    out.add(full);
    const first = full.split(" ")[0]!;
    if (first.length >= 2) out.add(first);
  }
  return out;
}

export function isRouteDevice(d: { name: string; kind: string; active: boolean; revoked: boolean }, people: Set<string>): boolean {
  if (d.revoked || !d.active) return false;
  if (d.kind !== "vehicle" && d.kind !== "carrier") return false;
  return !people.has(norm(d.name));
}
