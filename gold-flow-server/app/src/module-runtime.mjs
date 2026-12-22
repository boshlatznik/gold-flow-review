// What every module child has: its settings (from the environment, §9) and a way to report its state to the core. A module reports
// its state at start, not at its first job (lesson 4 of §11: the WhatsApp QR showed only after the first contact with the site).

/** the module's non-secret settings, as the core passed them */
export function settings() {
  try {
    return JSON.parse(process.env.GF_SETTINGS || "{}");
  } catch {
    return {};
  }
}

/** report this module's state to the core (redacted there before it goes anywhere) */
export function reportState(state) {
  if (typeof process.send === "function") process.send({ t: "state", state });
}

/**
 * show a code to scan in the status window (the WhatsApp link), or clear it with null. It goes to the core apart from the state, is
 * drawn on this computer (app/src/qr.mjs), never logged and never sent to the site.
 */
export function reportQr(text) {
  if (typeof process.send === "function") process.send({ t: "qr", qr: typeof text === "string" && text ? text : null });
}

// the site token, from the host through the core (memory only): a module that calls the site uses siteFetch
let site = null;
const tokenListeners = [];
process.on?.("message", (msg) => {
  if (msg && msg.t === "token" && typeof msg.token === "string" && typeof msg.site === "string") {
    site = { token: msg.token, site: msg.site.replace(/\/+$/, "") };
    for (const fn of tokenListeners) fn();
  }
});

/** the paired site's address (https://…), or null before the host has given one: for a module that checks the site itself (the monitor) */
export const siteUrl = () => site?.site ?? null;

/** true once the host has a token for this computer (paired, not disconnected) */
export const hasSiteToken = () => site !== null;

/** call when a token arrives (or is renewed) */
export function onSiteToken(fn) {
  tokenListeners.push(fn);
  if (site) fn();
}

/**
 * fetch a path of the paired site with this computer's token: siteFetch("/api/meals-relay/jobs", { method: "POST", body }). The site
 * decides what the token may call (rules/gold-server.ts serverMayCall). No token yet: throws, and the module reports its state.
 */
export async function siteFetch(path, init = {}) {
  if (!site) throw new Error("no site token yet (not paired, or no connection to the site)");
  if (!String(path).startsWith("/api/")) throw new Error("siteFetch: only the site's /api/ paths");
  const headers = { ...(init.headers ?? {}), authorization: `Bearer ${site.token}` };
  return fetch(`${site.site}${path}`, { ...init, headers, redirect: "error" });
}

// a module's own secret (the WhatsApp worker key), from the host (DPAPI on disk) through the core, to this module only. Memory only
const secrets = new Map();
const secretListeners = [];
process.on?.("message", (msg) => {
  if (msg && msg.t === "secret" && typeof msg.name === "string" && msg.value && typeof msg.value === "object") {
    secrets.set(msg.name, msg.value);
    for (const [name, fn] of secretListeners) if (name === msg.name) fn(msg.value);
  }
});

/** call fn with the secret when it arrives (or at once if it is here) */
export function onSecret(name, fn) {
  secretListeners.push([name, fn]);
  if (secrets.has(name)) fn(secrets.get(name));
}

// who does each single duty now (../duty.mjs, the owner 16.12: GOLD SERVER and MAIN SERVER back each other up): from the core, memory only.
// Before the first answer, and with a site that does not know duties, the mode is "unknown" and a module does its work as before.
let duty = { mode: "unknown", active: [], peers: [], drill: null, siteDownSince: null };
const dutyListeners = [];
process.on?.("message", (msg) => {
  if (msg && msg.t === "duty" && typeof msg.mode === "string") {
    const before = holdsAll();
    duty = { mode: msg.mode, active: Array.isArray(msg.active) ? msg.active : [], peers: Array.isArray(msg.peers) ? msg.peers : [], drill: msg.drill ?? null, siteDownSince: msg.siteDownSince ?? null };
    for (const fn of dutyListeners) fn(duty, before);
  }
});
const holdsAll = () => Object.fromEntries(["lumen", "monitor"].map((d) => [d, holdsDuty(d)]));

/** does this server do the single duty `name` ("lumen" | "monitor") now: always when the site does not know duties */
export function holdsDuty(name) {
  return duty.mode !== "site" || duty.active.includes(name);
}

/** the whole answer: { mode, active, peers: [{ computer, ip, holds }], drill, siteDownSince } */
export const dutyNow = () => duty;

/** call fn(duty, heldBefore) on every new answer of the site */
export function onDuty(fn) {
  dutyListeners.push(fn);
}

/** stop cleanly when the core asks */
export function onStop(fn) {
  const go = () => Promise.resolve(fn()).finally(() => process.exit(0));
  process.once("SIGTERM", go);
  process.once("SIGINT", go);
  process.once("disconnect", go);
}

// a print through a Windows driver (stage 9): the host does it (System.Drawing.Printing), this module only asks and waits for the answer
const printWaits = new Map();
process.on?.("message", (msg) => {
  if (msg && msg.t === "print-result" && typeof msg.id === "string") {
    const w = printWaits.get(msg.id);
    if (!w) return;
    printWaits.delete(msg.id);
    clearTimeout(w.timer);
    w.resolve({ ok: msg.ok === true, error: typeof msg.error === "string" ? msg.error : "" });
  }
});

/**
 * ask the host to print the page document kept in the cache under `sha256` on the Windows queue `queue`. Resolves { ok, error }, or
 * { ok: false, timeout: true } when the host did not answer in time (then it is unknown whether it printed: never resent by itself).
 */
export function driverPrint({ id, queue, sha256, copies }, timeoutMs = 120_000) {
  return new Promise((resolve) => {
    if (typeof process.send !== "function") return resolve({ ok: false, error: "no host" });
    const timer = setTimeout(() => {
      printWaits.delete(id);
      resolve({ ok: false, timeout: true, error: "timeout" });
    }, timeoutMs);
    printWaits.set(id, { resolve, timer });
    process.send({ t: "print", id, queue, sha256, copies });
  });
}

// a read of Hashavshevet (stage 14, the ERP module only): the statement goes to the host through the core, the host runs it read only
// (host/src/Erp/ErpSql.cs) and the rows come back here. Memory only; the core and the host log neither the statement's values nor rows
const pendingSql = new Map();
let sqlSeq = 0;
process.on?.("message", (msg) => {
  if (!msg || msg.t !== "sql-result" || typeof msg.id !== "string") return;
  const p = pendingSql.get(msg.id);
  if (!p) return;
  pendingSql.delete(msg.id);
  clearTimeout(p.timer);
  if (msg.ok === true) p.resolve(Array.isArray(msg.rows) ? msg.rows : []);
  else p.reject(new Error(String(msg.error ?? "error")));
});

/**
 * A new customer account in Hashavshevet (the ERP module only, the owner 13.12 path B): the card goes to the host, which writes it by its own
 * fixed statement (host/src/Erp/ErpAccounts.cs) and answers { outcome: opened | exists | taken | refused | failed, key, id?, by?, why? }.
 */
export function accountOpen(card, timeoutMs = 60_000) {
  if (typeof process.send !== "function") return Promise.reject(new Error("no host to write (not a module of the core)"));
  const id = `a${++sqlSeq}`;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingSql.delete(id);
      reject(new Error(`no answer from the host in ${Math.round(timeoutMs / 1000)} s`));
    }, timeoutMs);
    pendingSql.set(id, { resolve: (rows) => resolve(rows[0] ?? { outcome: "failed", why: "no answer row" }), reject, timer });
    process.send({ t: "sql", id, sql: "", write: "account-open", account: card });
  });
}

/**
 * One SELECT against Hashavshevet, run by the host: params are { name: number | string } (a number goes as an int, anything else as
 * text, as the old script's Query did). Throws on the host's refusal, an SQL error, or no answer within timeoutMs.
 */
export function sqlQuery(sql, params = {}, timeoutMs = 120_000) {
  if (typeof process.send !== "function") return Promise.reject(new Error("no host to run SQL (not a module of the core)"));
  const id = `q${++sqlSeq}`;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingSql.delete(id);
      reject(new Error(`no answer from the host in ${Math.round(timeoutMs / 1000)} s`));
    }, timeoutMs);
    pendingSql.set(id, { resolve, reject, timer });
    const typed = {};
    for (const [k, v] of Object.entries(params)) typed[k] = typeof v === "number" ? { t: "int", v } : { t: "str", v: v === null || v === undefined ? "" : String(v) };
    process.send({ t: "sql", id, sql, params: typed });
  });
}
