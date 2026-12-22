// The lumen module (the owner 15.12.2026: the Lumen clock's punches into the site, from the server; it replaces the 20:00 task on the former IT person's PC). The
// role "attendance" (נוכחות) brings it. The rules are in ../lumen.mjs; this file runs a pass every `everyMin` minutes with this computer's
// token and reports. It reads the clock only.
//
//   settings.lumen = { host?: "10.0.0.x", password?: 0, everyMin: 10, dataDir? }
// No host: the module finds the clock on this server's own network (port 4370) and keeps the address it found.
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { lanIps } from "../kiosk-store.mjs";
import { createLumen } from "../lumen.mjs";
import { holdsDuty, onDuty, onSiteToken, onStop, reportState, settings, siteFetch } from "../module-runtime.mjs";
import { storageRoot } from "../storage.mjs";

const s = settings();
const everyMs = Math.max(2, Number(s.everyMin) || 10) * 60_000;
const root = storageRoot(s);
const dataRoot = root.dir || process.env.GF_DATA_DIR || join(process.env.ProgramData || ".", "GOLD FLOW Server");
const say = (code, msg) => console.log(`${code} ${msg}`);

const l = createLumen({
  site: (path, body) => siteFetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  dir: join(dataRoot, "lumen"),
  host: typeof s.host === "string" ? s.host : "",
  password: Number.isInteger(s.password) ? s.password : 0,
  ips: () => {
    try {
      return lanIps(networkInterfaces());
    } catch {
      return [];
    }
  },
  log: say,
});

const report = (extra = {}) => reportState({ ...l.facts(), ...extra });
report({ state: "waiting-token" });

let running = false;
let timer = null;
// a plant without a Lumen clock is not an error: the module says so and scans its network again only after NO_CLOCK_MS, not every pass
const NO_CLOCK_MS = 6 * 60 * 60_000;
let noClockUntil = 0;
let noClockWhy = "";
// the owner 16.12: the module runs on GOLD SERVER and on MAIN SERVER, and only the server that holds the duty "lumen" reads the clock (one
// reader; the site's import is idempotent anyway). The other one says "standby" and starts reading by itself when the site moves the
// duty to it (its partner silent for 2 minutes).
async function tick() {
  if (running) return;
  // no clock found here: say so until the next scan (the site then gives the duty to a server that can read)
  if (Date.now() < noClockUntil) {
    report({ state: "no-clock", why: noClockWhy });
    return;
  }
  if (!holdsDuty("lumen")) {
    report({ state: "standby" });
    return;
  }
  running = true;
  try {
    const r = await l.pass();
    report({ state: r.mode === "live" ? "live" : "watch" });
  } catch (e) {
    const noClock = e?.code === "no-clock";
    const why = (e instanceof Error ? e.message : String(e)).slice(0, 120);
    if (noClock) {
      noClockUntil = Date.now() + NO_CLOCK_MS - everyMs / 2;
      noClockWhy = why;
    }
    report({ state: noClock ? "no-clock" : "error", why });
  } finally {
    running = false;
  }
}

onSiteToken(() => {
  if (timer) return;
  void tick();
  timer = setInterval(() => void tick(), everyMs);
});
// the duty came to this server: read at once, not at the next interval
onDuty((_d, before) => {
  if (!before.lumen && holdsDuty("lumen") && timer) void tick();
  else if (before.lumen && !holdsDuty("lumen")) report({ state: "standby" });
});
const keepAlive = setInterval(() => {}, 1 << 30);
onStop(() => {
  clearInterval(keepAlive);
  if (timer) clearInterval(timer);
});
