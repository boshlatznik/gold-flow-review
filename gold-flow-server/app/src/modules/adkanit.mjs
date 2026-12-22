// The adkanit module (integration 10.12.2026; spec §5 and §10 "The replacement table"): the attendance export to Adkanit 2000. The rules
// are in ../adkanit.mjs (watch / parity / live). This file only runs a pass every few minutes with this computer's token and reports.
//
//   settings.adkanit = { mode: "watch" | "parity" | "live", dropDir?, compareDir?, everyMin: 5, dataDir? }
// The folders are set by the person who installs (core.json), never by the site: the site can only see the counts this module reports.
import { join } from "node:path";
import { createAdkanit } from "../adkanit.mjs";
import { onSiteToken, onStop, reportState, settings, siteFetch } from "../module-runtime.mjs";
import { storageRoot } from "../storage.mjs";

const s = settings();
const everyMs = Math.max(1, Number(s.everyMin) || 5) * 60_000;
const root = storageRoot(s);
const dataRoot = root.dir || process.env.GF_DATA_DIR || join(process.env.ProgramData || ".", "GOLD FLOW Server");
const say = (code, msg) => console.log(`${code} ${msg}`);

const a = createAdkanit({
  site: (path) => siteFetch(path, { method: "GET" }),
  dir: join(dataRoot, "adkanit"),
  mode: s.mode,
  dropDir: typeof s.dropDir === "string" ? s.dropDir : "",
  compareDir: typeof s.compareDir === "string" ? s.compareDir : "",
  log: say,
});

// the folders, checked as the service at start and every hour (stage 23): a probe file in Adkanit's folder, never adclock.dat
const PROBE_MS = 60 * 60_000;
let folders = a.probe();
let probedAt = Date.now();
let state = { state: "waiting-token", ...a.facts(), folders };
const report = (extra = {}) => {
  if (Date.now() - probedAt >= PROBE_MS || (folders.drop !== "ok" && folders.drop !== "none")) {
    folders = a.probe();
    probedAt = Date.now();
  }
  state = { ...state, ...a.facts(), folders, ...extra };
  reportState(state);
};
report();

let running = false;
let timer = null;
async function tick() {
  if (running) return;
  running = true;
  try {
    const r = await a.pass();
    report({ state: r.waiting ? "waiting-adkanit" : a.facts().mode, lastPassAt: new Date().toISOString(), why: r.why || undefined });
  } catch (e) {
    report({ state: "error", why: (e instanceof Error ? e.message : String(e)).slice(0, 120) });
  } finally {
    running = false;
  }
}

onSiteToken(() => {
  if (timer) return;
  void tick();
  timer = setInterval(() => void tick(), everyMs);
});
const keepAlive = setInterval(() => {}, 1 << 30);
onStop(() => {
  clearInterval(keepAlive);
  if (timer) clearInterval(timer);
});
