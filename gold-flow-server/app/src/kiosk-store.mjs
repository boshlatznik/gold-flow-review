// The entrance clocks of this plant, as the site gives them (GET /api/server/kiosks), and the clock the codes are drawn by. Logic only, so
// the tests run it with a fake site and a temporary folder; modules/kiosk.mjs runs it.
//
// • The list is kept in <data>\kiosk\kiosks.json (the program's data folder, whose rights the host checks at every start: administrators,
//   SYSTEM and the service only), so the entrance keeps its QR through a restart while the plant's internet is down. The secrets never go
//   to a log, the state or the site.
// • The clock: the site's time (the time the site checks the codes by) measured on every pull, offset = site − (sent + received) / 2,
//   taken only when the round trip is under MAX_RTT_MS. The codes are drawn by Date.now() + offset, so this computer's own clock may drift
//   (the XP's 7 s an hour is gone) and the step still matches the site's.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDeviceId, isSecret } from "./kiosk-code.mjs";

export const KIOSK_FILE = "kiosks.json";
export const MAX_RTT_MS = 5000;
export const MAX_DEVICES = 20;
/** an offset larger than this is said in the log and the state (the server's own clock is off; the codes are still right) */
export const WARN_OFFSET_MS = 2000;

const COMPUTER = /^[A-Za-z0-9][A-Za-z0-9.-]{0,62}$/;
const PRIVATE_V4 = /^(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}$/;

/** a private IPv4 address (10/8, 172.16/12, 192.168/16): what the entrance computer can reach without a name lookup */
export const isLanIp = (s) => typeof s === "string" && PRIVATE_V4.test(s) && s.split(".").every((p) => Number(p) <= 255);

/**
 * This computer's private IPv4 addresses (os.networkInterfaces()), for the hello: the site hands them to the plant's other clock servers,
 * so the entrance computer reaches a server by its address. The XP (and the former IT person's PC before it) could not find MAIN SERVER by its name.
 */
export function lanIps(interfaces) {
  const out = [];
  for (const list of Object.values(interfaces ?? {}))
    for (const a of list ?? []) if (a && !a.internal && (a.family === "IPv4" || a.family === 4) && isLanIp(a.address) && !out.includes(a.address)) out.push(a.address);
  return out.slice(0, 4);
}

/** the site's answer, cleaned to exactly the fields the page uses; null when it is not one */
export function cleanKiosks(body) {
  if (!body || body.ok !== true || !Array.isArray(body.devices) || typeof body.url !== "string" || !/^https:\/\/[^\s"'<>]+$/.test(body.url)) return null;
  const devices = body.devices
    .filter((d) => d && isDeviceId(d.id) && isSecret(d.secret))
    .slice(0, MAX_DEVICES)
    .map((d) => ({ id: d.id, name: String(d.name ?? "").slice(0, 60), secret: d.secret }));
  const servers = [];
  for (const s of Array.isArray(body.servers) ? body.servers : [])
    if (s && typeof s.computer === "string" && COMPUTER.test(s.computer) && !servers.some((x) => x.computer === s.computer))
      servers.push({ computer: s.computer, ip: isLanIp(s.ip) ? s.ip : "" });
  return { plant: String(body.plant ?? "").slice(0, 80), url: body.url, devices, servers: servers.slice(0, 5) };
}

/**
 * @param {{ site: (path: string) => Promise<Response>, dir: string, port: number, clock?: () => number, log?: (code: string, msg: string) => void }} o
 */
export function createKioskStore({ site, dir, port, clock = Date.now, log = () => {} }) {
  const file = join(dir, KIOSK_FILE);
  let data = null;
  let offsetMs = 0;
  let syncedAt = null;
  let pulledAt = null;

  try {
    if (existsSync(file)) {
      const j = JSON.parse(readFileSync(file, "utf8"));
      const k = j.kiosks ?? {};
      // kept as names before 0.26 and as { computer, ip } since
      const c = cleanKiosks({ ok: true, ...k, servers: (Array.isArray(k.servers) ? k.servers : []).map((x) => (typeof x === "string" ? { computer: x } : x)) });
      if (c) data = c;
      if (Number.isFinite(j.offsetMs)) offsetMs = j.offsetMs;
      if (typeof j.syncedAt === "string") syncedAt = j.syncedAt;
      if (typeof j.pulledAt === "string") pulledAt = j.pulledAt;
    }
  } catch {
    log("KIOSK_FILE_BAD", `${file} could not be read; waiting for the site`);
  }

  const save = () => {
    mkdirSync(dir, { recursive: true });
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, JSON.stringify({ kiosks: data, offsetMs, syncedAt, pulledAt }));
    renameSync(tmp, file);
  };

  return {
    /**
     * the page's view: the devices, the LAN base URLs of the plant's clock servers in the site's order (by address when the site knows it,
     * else by name), and their addresses alone (the entrance setup's time servers)
     */
    data: () =>
      data ? { ...data, servers: data.servers.map((s) => `http://${s.ip || s.computer}:${port}`), hosts: data.servers.map((s) => s.ip || s.computer) } : null,
    /** the synced clock: the site's time */
    now: () => clock() + offsetMs,
    facts: () => ({ devices: data ? data.devices.length : 0, offsetMs: Math.round(offsetMs), syncedAt, pulledAt, servers: data ? data.servers.length : 0 }),
    async pull() {
      const sent = clock();
      const res = await site("/api/server/kiosks");
      const got = clock();
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(`the site answered ${res.status}${body?.error ? `: ${String(body.error).slice(0, 80)}` : ""}`);
      const c = cleanKiosks(body);
      if (!c) throw new Error("the site's answer is not a list of entrance clocks");
      const changed = JSON.stringify(c) !== JSON.stringify(data);
      data = c;
      pulledAt = new Date(got).toISOString();
      if (Number.isFinite(body.now) && got - sent <= MAX_RTT_MS) {
        offsetMs = body.now - (sent + got) / 2;
        syncedAt = pulledAt;
        if (Math.abs(offsetMs) > WARN_OFFSET_MS) log("KIOSK_CLOCK", `this computer's clock is ${Math.round(offsetMs / 1000)} s from the site's; the codes follow the site's`);
      }
      save();
      return { changed, devices: c.devices.length };
    },
  };
}
