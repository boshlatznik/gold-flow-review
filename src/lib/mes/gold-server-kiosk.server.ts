/**
 * GOLD FLOW Server, the entrance clock (role / module `kiosk`, the owner 13.12.2026: the attendance QR moves from the XP's GoldFlowKiosk.exe into
 * the server software): GET /api/server/kiosks — the plant's live entrance clocks with their secrets, the punch address and the site's time.
 *
 * • The token already passed serverMayCall (a plant computer with the `kiosk` module); here only its own plant, and only while the plant's
 *   attendance module is on. A supplier computer never reaches this (the same rule twice).
 * • The secret is the one the downloaded kiosk.txt / kiosk.html already carry (code.server.ts): the server draws the code the site checks.
 *   It goes only to a paired plant computer of the same plant, never to a screen or a log.
 * • `now` (ms) is the site's clock: the server draws the steps by it, so its own clock (or the XP's) no longer matters.
 * • `servers`: the plant's computers that run the clock, the first-ring one (GOLD SERVER) first, then by pairing: the start page's order
 *   (GOLD SERVER, then the standby MAIN SERVER), each with the private IPv4 its last hello reported (15.12: the XP could not find
 *   MAIN SERVER by its name, so the start page and the entrance setup use the address when there is one).
 * Nothing is written.
 */
import type { Sql } from "@/lib/db";
import { plantHasModule } from "@/lib/mes/api/core";

export const KIOSK_DEVICES_MAX = 20;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });

/** the site's own address as the server reached it (the same rule as the downloaded kiosk.txt: x-forwarded-host, then host) */
export function siteOrigin(request: Request): string {
  const h = request.headers;
  const host = (h.get("x-forwarded-host") || h.get("host") || "").split(",")[0]!.trim();
  const proto = (h.get("x-forwarded-proto") || "https").split(",")[0]!.trim();
  if (!/^[A-Za-z0-9.-]+(?::\d{1,5})?$/.test(host)) return "https://gold-mes.vercel.app";
  return `${proto === "http" && /^(localhost|127\.0\.0\.1)(:|$)/.test(host) ? "http" : "https"}://${host}`;
}

export type ServerKiosks = {
  ok: true;
  now: number;
  plant: string;
  url: string;
  devices: { id: string; name: string; secret: string }[];
  servers: { computer: string; first: boolean; ip: string }[];
};

const PRIVATE_V4 = /^(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}$/;
/** the kiosk module's reported LAN address, only when it is a private IPv4 (anything else is dropped) */
export const kioskIp = (v: unknown): string => (typeof v === "string" && PRIVATE_V4.test(v) && v.split(".").every((p) => Number(p) <= 255) ? v : "");

export async function handleServerKiosks(sql: Sql, claims: { pid: string; kind: string }, request: Request, now: Date): Promise<Response> {
  if (claims.kind !== "plant" || !claims.pid) return json({ ok: false, error: "forbidden" }, 403);
  if (!(await plantHasModule(claims.pid, "attendance", sql))) return json({ ok: false, error: "attendance module off" }, 409);
  // the module's code is loaded only now that the module is on (a socket: scripts/module-boundary.test.mjs)
  const { openDeviceSecret } = await import("@/modules/attendance/server/code.server");
  return json(await serverKiosks(sql, claims.pid, siteOrigin(request), now, openDeviceSecret));
}

export async function serverKiosks(sql: Sql, plantId: string, origin: string, now: Date, openDeviceSecret: (sealed: string) => string): Promise<ServerKiosks> {
  const [devices, servers, plant] = await Promise.all([
    sql<{ id: string; name: string; secret_sealed: string }>`
      select id, name, secret_sealed from attendance_devices
      where plant_id = ${plantId} and revoked_at is null
      order by created_at, id
      limit ${KIOSK_DEVICES_MAX}
    `,
    sql<{ computer: string; ring: string; ip: string | null }>`
      select computer, ring, status->'modules'->'kiosk'->>'ip' as ip from servers
      where plant_id = ${plantId} and kind = 'plant' and revoked_at is null and computer <> '' and modules ? 'kiosk'
      order by ring = 'first' desc, paired_at, id
    `,
    sql<{ name: string }>`select name from plants where id = ${plantId}`,
  ]);
  const open = devices.flatMap((d) => {
    try {
      return [{ id: d.id, name: d.name, secret: openDeviceSecret(d.secret_sealed) }];
    } catch {
      // a secret sealed under another key cannot be drawn here; the device is left out rather than drawn wrong
      return [];
    }
  });
  return {
    ok: true,
    now: now.getTime(),
    plant: plant[0]?.name ?? "",
    url: `${origin}/punch`,
    devices: open,
    servers: servers.map((s) => ({ computer: s.computer, first: s.ring === "first", ip: kioskIp(s.ip) })),
  };
}

export type KioskServer = { computer: string; first: boolean; state: string; lastHelloAt: string | null; ip: string };

/**
 * ניהול → שעון נוכחות: the plant's computers that run the entrance clock, as their last hello said (status.modules.kiosk.state:
 * "listening" = the page is up), GOLD SERVER (first ring) first. Their LAN links are built on the screen from `computer`.
 */
export async function kioskServers(sql: Sql, plantId: string): Promise<KioskServer[]> {
  const rows = await sql<{ computer: string; ring: string; state: string | null; last_hello_at: string | null; ip: string | null }>`
    select computer, ring, status->'modules'->'kiosk'->>'state' as state, to_json(last_hello_at)#>>'{}' as last_hello_at,
      status->'modules'->'kiosk'->>'ip' as ip from servers
    where plant_id = ${plantId} and kind = 'plant' and revoked_at is null and computer <> '' and modules ? 'kiosk'
    order by ring = 'first' desc, paired_at, id
  `;
  return rows.map((r) => ({ computer: r.computer, first: r.ring === "first", state: r.state ?? "", lastHelloAt: r.last_hello_at ? new Date(r.last_hello_at).toISOString() : null, ip: kioskIp(r.ip) }));
}
