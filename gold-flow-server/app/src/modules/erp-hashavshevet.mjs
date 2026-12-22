// The Hashavshevet connector (docs/specs/gold-flow-server.md §4, §10). It runs only in the GoldFlowErp service, as the Hashavshevet
// account (modules.mjs ERP_MODULES); the main service never starts it. Two parts in this version, both read only:
//
//   settings["erp-hashavshevet"] = { parts: ["discovery", "queries"], everyHours: 6, interfaceDir, importFile, facts: <ErpProbe>,
//                                    queries: { mode: "watch" } }
//
// • discovery (stage 13): at start and every `everyHours`, names, sizes and dates only (../erp-hashavshevet/discover.mjs), written to
//   discovery.json in this service's own folder, compared with the old scan's hash-scan.json when an administrator copied it there.
// • queries (stage 14), watch mode only: the site hands it a copy of each request it sent the old script hash-query.ps1; it answers
//   each one read only (../erp-hashavshevet/queries.mjs, SQL run by the host: one SELECT, a transaction always rolled back) and sends
//   back a hash and counts, never a row (../erp-hashavshevet/watch.mjs). The old script stays the one that answers. The writer's task
//   is never started from here: the sync trigger is only counted. No other mode exists in this version.
//
// • accounts (the owner 13.12, path B): with the queries part, when the site says customers wait for a Hashavshevet account, the round of
//   ../erp-hashavshevet/accounts-open.mjs: the site decides, the host writes each new account by its own fixed INSERT (ErpAccounts.cs).
//   That is the only write to Hashavshevet here.
// No Hashavshevet program run, no write to Hashavshevet's folders: stages 15–17, each with its own yes from the owner.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { readConfig, writeConfig } from "../config.mjs";
import { compareWithScan, discover, summary } from "../erp-hashavshevet/discover.mjs";
import { createQueriesWatch } from "../erp-hashavshevet/watch.mjs";
import { accountOpen, onSiteToken, onStop, reportState, settings, siteFetch, sqlQuery } from "../module-runtime.mjs";

/* global __GF_VERSION__ */
const version = typeof __GF_VERSION__ === "string" ? __GF_VERSION__ : "0.0.0-dev";
const s = settings();
const parts = Array.isArray(s.parts) ? s.parts.filter((p) => p === "discovery" || p === "queries") : ["discovery"];
const queriesMode = s.queries?.mode === undefined || s.queries?.mode === "watch" ? "watch" : null;
const dir = process.env.GF_DATA_DIR || ".";
const everyMs = Math.min(24, Math.max(1, Number(s.everyHours) || 6)) * 3_600_000;
const keepAlive = setInterval(() => {}, 1 << 30);
let timer = null;
let queriesTimer = null;
let stopping = false;

const state = { state: "starting", parts };
const report = (patch) => {
  Object.assign(state, patch);
  reportState({ ...state });
};

function runDiscovery() {
  try {
    const found = discover(s);
    let parity = { compared: false };
    const scanFile = join(dir, "hash-scan.json");
    if (existsSync(scanFile)) {
      try {
        parity = compareWithScan(found, readConfig(scanFile).config);
      } catch (e) {
        parity = { compared: false, error: e instanceof Error ? e.message : String(e) };
      }
    }
    // the full list stays on this computer, in this service's own folder (its DACL: SYSTEM, Administrators, this account)
    writeConfig(join(dir, "discovery.json"), { ...found, parity });
    report({ state: "running", discovery: summary(found), parity });
  } catch (e) {
    report({ state: "failed", error: e instanceof Error ? e.message : String(e) });
  }
}

// ── queries, watch mode ──
async function call(path, body) {
  const res = await siteFetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`the site answered ${res.status}`);
  return res.json();
}
const watch = createQueriesWatch({
  call,
  q: (sql, params) => sqlQuery(sql, params),
  write: (card) => accountOpen(card),
  version,
  onState: (q) => report({ state: state.state === "starting" ? "running" : state.state, queries: q }),
  log: (code, text) => console.log(`${code} ${text}`),
});
let watching = false;
async function loop() {
  if (stopping) return;
  const wait = await watch.turn().catch((e) => {
    report({ queries: { ...watch.counts, mode: "watch", state: "failed", lastError: e instanceof Error ? e.message : String(e) } });
    return 60_000;
  });
  if (!stopping) queriesTimer = setTimeout(loop, wait);
}

report({ state: "starting" });
if (parts.includes("discovery")) {
  runDiscovery();
  timer = setInterval(runDiscovery, everyMs);
}
if (parts.includes("queries")) {
  if (!queriesMode) report({ queries: { state: "refused", why: `mode ${String(s.queries?.mode)} is not in this version: watch only` } });
  else {
    report({ state: state.state === "starting" ? "running" : state.state, queries: { state: "waiting-token", mode: "watch" } });
    onSiteToken(() => {
      if (watching) return;
      watching = true;
      loop();
    });
  }
}
onStop(() => {
  stopping = true;
  clearInterval(timer);
  clearTimeout(queriesTimer);
  clearInterval(keepAlive);
});
