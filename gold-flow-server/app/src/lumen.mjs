// The Lumen bridge (the owner 15.12.2026; it replaces the Claude task that ran at 20:00 on the former IT person's PC, gone): read the punches from the Lumen clock
// on the plant's network and give the site the last days, every few minutes. Logic only, so the tests run it against a fake clock and a fake
// site; modules/lumen.mjs runs it.
//
// • The clock is read only (zk.mjs: no command that clears, writes or sets anything). Its address is the setting `host`, else the one found
//   before (<data>\lumen\lumen.json), else the first computer on this server's own /24 networks that answers as a ZK clock on port 4370.
// • Only punches of the last DAYS days (by the clock's own date) go to the site, in parts of PART. The site decides what is missing (the same
//   rule as the 20:00 task: nothing within 2 minutes, or within 30 minutes in the same direction, of a punch it already has, deleted and
//   corrected ones included) and, until a manager turns it on, only counts what it would add ("watch"). So sending the same days again is safe.
// • Its state: the clock's address, how many records it holds, how far its clock is from this computer's, and the site's last counts.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { connect as tcpConnect } from "node:net";
import { join } from "node:path";
import { openClock as openZk, ZK_PORT } from "./zk.mjs";

export const DAYS = 7;
export const PART = 1000;
export const LUMEN_FILE = "lumen.json";
const HOST = /^[A-Za-z0-9][A-Za-z0-9.-]{0,62}$/;

const pad = (n) => String(n).padStart(2, "0");
/** a Date as the clock writes times: this computer's local wall time, no zone */
export const localStamp = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
/** seconds between two local stamps (a − b) */
const secondsBetween = (a, b) => Math.round((Date.parse(`${a}Z`) - Date.parse(`${b}Z`)) / 1000);

/** the punches the site should see: the last `days` days by the clock's date (its own time when known, else the newest punch) */
export function recent(punches, clockTime, days = DAYS) {
  punches = punches.filter((p) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(p.at));
  const ref = clockTime || punches.reduce((m, p) => (p.at > m ? p.at : m), "");
  if (!ref) return [];
  const d = new Date(`${ref.slice(0, 10)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - (days - 1));
  const from = d.toISOString().slice(0, 10);
  return punches.filter((p) => p.at.slice(0, 10) >= from).sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
}

/** the addresses of this computer's /24 networks, without this computer's own */
export function subnetHosts(ips) {
  const out = [];
  for (const ip of ips) {
    const base = ip.split(".").slice(0, 3).join(".");
    for (let i = 1; i < 255; i++) {
      const h = `${base}.${i}`;
      if (h !== ip && !out.includes(h)) out.push(h);
    }
  }
  return out;
}

/** is anything listening on the clock's port there (a quick TCP connect) */
export function portOpen(host, { port = ZK_PORT, timeoutMs = 400, connect = tcpConnect } = {}) {
  return new Promise((resolve) => {
    const s = connect({ host, port });
    const done = (v) => {
      clearTimeout(t);
      s.destroy();
      resolve(v);
    };
    const t = setTimeout(() => done(false), timeoutMs);
    s.once("connect", () => done(true));
    s.once("error", () => done(false));
  });
}

/**
 * @param {{ site: (path: string, body: object) => Promise<Response>, dir: string, host?: string, password?: number, ips?: () => string[],
 *           openClock?: typeof openZk, probe?: (host: string) => Promise<boolean>, now?: () => Date, log?: (code: string, msg: string) => void }} o
 */
export function createLumen({ site, dir, host = "", password = 0, ips = () => [], openClock = openZk, probe = portOpen, now = () => new Date(), log = () => {} }) {
  const file = join(dir, LUMEN_FILE);
  let found = "";
  try {
    if (existsSync(file)) {
      const j = JSON.parse(readFileSync(file, "utf8"));
      if (typeof j.host === "string" && HOST.test(j.host)) found = j.host;
    }
  } catch {
    log("LUMEN_FILE_BAD", `${file} could not be read; looking for the clock again`);
  }
  const facts = { host: "", records: 0, clockOffsetS: null, lastPassAt: null, sent: 0, mode: "", added: 0, wouldAdd: 0, unknown: 0, why: "" };

  const save = (h) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(`${file}.tmp`, JSON.stringify({ host: h, foundAt: now().toISOString() }));
    renameSync(`${file}.tmp`, file);
  };

  async function tryClock(h) {
    const c = await openClock({ host: h, password });
    await c.close();
    return true;
  }

  /** the first computer on this server's own networks that answers as a clock */
  async function discover() {
    const hosts = subnetHosts(ips());
    const open = [];
    for (let i = 0; i < hosts.length; i += 32) {
      const part = hosts.slice(i, i + 32);
      const r = await Promise.all(part.map((h) => probe(h)));
      part.forEach((h, j) => r[j] && open.push(h));
    }
    for (const h of open) {
      try {
        if (await tryClock(h)) return h;
      } catch {
        /* the port is open but it is not a clock that answers */
      }
    }
    return "";
  }

  return {
    facts: () => ({ ...facts }),
    async pass() {
      let h = HOST.test(host) ? host : found;
      if (!h) {
        h = await discover();
        if (!h) {
          facts.why = "no Lumen clock found on this server's network (port 4370); set lumen.host in the server's settings";
          throw Object.assign(new Error(facts.why), { code: "no-clock" });
        }
        found = h;
        save(h);
        log("LUMEN_FOUND", `the Lumen clock answers at ${h}`);
      }
      facts.host = h;
      let c;
      try {
        c = await openClock({ host: h, password });
      } catch (e) {
        // a clock found before may have moved (a new address): look for it again next time; a set address stays
        if (!HOST.test(host)) found = "";
        facts.why = `the Lumen clock at ${h} did not answer: ${(e instanceof Error ? e.message : String(e)).slice(0, 80)}`;
        throw new Error(facts.why);
      }
      let punches;
      let clockTime;
      try {
        clockTime = await c.time();
        punches = await c.attendance();
      } finally {
        await c.close();
      }
      facts.records = punches.length;
      facts.clockOffsetS = clockTime ? secondsBetween(clockTime, localStamp(now())) : null;
      if (facts.clockOffsetS !== null && Math.abs(facts.clockOffsetS) > 120) log("LUMEN_CLOCK", `the Lumen clock is ${facts.clockOffsetS} s from this computer`);
      const send = recent(punches, clockTime);
      const total = { mode: "", added: 0, wouldAdd: 0, unknown: 0 };
      for (let i = 0; i < send.length || i === 0; i += PART) {
        const res = await site("/api/server/lumen-punches", { clockTime: clockTime ?? "", punches: send.slice(i, i + PART) });
        const body = await res.json().catch(() => null);
        if (!res.ok || !body?.ok) throw new Error(`the site answered ${res.status}${body?.error ? `: ${String(body.error).slice(0, 80)}` : ""}`);
        total.mode = body.mode;
        total.added += Number(body.added) || 0;
        total.wouldAdd += Number(body.wouldAdd) || 0;
        total.unknown += Number(body.unknown) || 0;
        if (send.length === 0) break;
      }
      Object.assign(facts, total, { sent: send.length, lastPassAt: now().toISOString(), why: "" });
      return { ...total, sent: send.length };
    },
  };
}
