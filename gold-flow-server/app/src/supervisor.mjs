// The module supervisor (docs/specs/gold-flow-server.md §5): each module runs in its own Node child and is restarted alone, with a
// backoff from 10 s to 5 minutes, as in host 1.2.3. One module failing — crashing at start, throwing, exiting, failing to spawn at
// all — never stops or delays the others: every failure is caught here and turned into a restart of that module only.
// How a module is started is the module's own launcher when it has one (m.spawn), else the default fork: a module that must run under
// another Windows account later (the Hashavshevet connector, the owner 1.12) gets a launcher for that, and the supervision stays the same.
// Settings reach a module through its environment (GF_SETTINGS), never its command line (§9: command lines are visible to every
// user of the machine).
import { fork } from "node:child_process";
import { redact, redactValue } from "./redact.mjs";

/** the modules that may ask the host to print through a Windows driver (stage 9; supplier-print comes with stage 12) */
export const PRINT_MODULES = ["print"];

export const BACKOFF = { firstMs: 10_000, maxMs: 300_000, stableMs: 60_000, stopMs: 10_000 };

/** the next wait: 10 s, 20 s, 40 s, … up to 5 minutes */
export const nextDelay = (ms, b = BACKOFF) => Math.min(Math.max(ms * 2, b.firstMs), b.maxMs);

/** only what a module needs from the environment: not the host's own variables */
const PASS_ENV = ["GF_DATA_DIR", "SystemRoot", "SYSTEMROOT", "windir", "TEMP", "TMP", "PATH", "Path", "PATHEXT", "ProgramData", "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY", "NODE_USE_ENV_PROXY", "TZ", "LANG"];

/** @param {string} file @param {Record<string, string>} env */
function defaultSpawn(file, env) {
  return fork(file, [], { env, stdio: ["ignore", "pipe", "pipe", "ipc"], execArgv: [], windowsHide: true });
}

/**
 * @param {{
 *   modules: { name: string, file: string, settings?: object, spawn?: Function }[],
 *   log: { info: Function, warn: Function, error: Function },
 *   onState?: (name: string, state: object) => void,
 *   onSql?: ((name: string, msg: { id: string, sql: string, params?: object }) => void) | null,
 *   onQr?: (name: string, text: string | null) => void,
 *   onPrint?: (name: string, request: object) => void,
 *   spawn?: (file: string, env: Record<string, string>) => import("node:child_process").ChildProcess,
 *   backoff?: typeof BACKOFF,
 *   timers?: { setTimeout: typeof setTimeout, clearTimeout: typeof clearTimeout },
 *   now?: () => number,
 *   baseEnv?: Record<string, string | undefined>,
 * }} opts
 */
export function createSupervisor({ modules, log, onState = () => {}, onQr = () => {}, onPrint = () => {}, onSql = null, spawn = defaultSpawn, backoff = BACKOFF, timers = globalThis, now = Date.now, baseEnv = process.env }) {
  /** @type {Map<string, { name: string, file: string, settings: object, spawn?: Function, child: any, delay: number, timer: any, startedAt: number, restarts: number, state: object, stopping: boolean }>} */
  const units = new Map();
  let stopped = false;
  // the site token (from the host, on the core's stdin): given to every module now and to each one that starts later. Memory only
  let token = null;
  // a module's own secret (memory only), to that module alone, now and whenever it starts again
  const secretOf = new Map();
  const giveSecret = (unit) => {
    const msg = secretOf.get(unit.name);
    if (!msg || !unit.child?.connected) return;
    try {
      unit.child.send(msg);
    } catch {
      // gets it again at its next start
    }
  };
  const giveToken = (unit) => {
    if (!token || !unit.child?.connected) return;
    try {
      unit.child.send(token);
    } catch {
      // the module is going away: it gets the token again when it starts
    }
  };

  // who does each single duty now (duty.mjs): to every module now and to each one that starts later
  let duty = null;
  const giveDuty = (unit) => {
    if (!duty || !unit.child?.connected) return;
    try {
      unit.child.send(duty);
    } catch {
      // gets it again at its next start
    }
  };

  const sendTo = (unit, msg) => {
    if (!unit.child?.connected) return;
    try {
      unit.child.send(msg);
    } catch {
      // the module is going away: its pending read fails with it
    }
  };

  const env = (unit) => {
    const out = {};
    for (const k of PASS_ENV) if (baseEnv[k] !== undefined) out[k] = String(baseEnv[k]);
    out.GF_MODULE = unit.name;
    out.GF_SETTINGS = JSON.stringify(unit.settings ?? {});
    return out;
  };

  const report = (unit, patch) => {
    unit.state = { ...unit.state, ...patch, restarts: unit.restarts, at: new Date(now()).toISOString() };
    try {
      onState(unit.name, unit.state);
    } catch (e) {
      log.error("STATE_LISTENER_FAILED", `${unit.name}: ${e instanceof Error ? e.message : e}`);
    }
  };

  // a code to scan belongs to the running module only: it is cleared when the module ends, whatever the reason
  const qr = (unit, text) => {
    const next = typeof text === "string" && text ? text : null;
    if (next === unit.qr) return;
    unit.qr = next;
    try {
      onQr(unit.name, next);
    } catch (e) {
      log.error("QR_LISTENER_FAILED", `${unit.name}: ${e instanceof Error ? e.message : e}`);
    }
  };

  const schedule = (unit, why) => {
    if (stopped || unit.stopping) return;
    const ranMs = unit.startedAt ? now() - unit.startedAt : 0;
    // a module that ran long enough before failing starts again from the first wait
    if (ranMs >= backoff.stableMs) unit.delay = backoff.firstMs;
    const wait = unit.delay || backoff.firstMs;
    unit.delay = nextDelay(wait, backoff);
    unit.restarts++;
    log.warn("MODULE_RESTART", `${unit.name}: ${why}; restart in ${Math.round(wait / 1000)} s`);
    report(unit, { state: "restarting", error: redact(why), retryInMs: wait });
    unit.timer = timers.setTimeout(() => {
      unit.timer = null;
      start(unit);
    }, wait);
  };

  const lines = (unit, stream, level) => {
    if (!stream) return;
    let buf = "";
    stream.setEncoding?.("utf8");
    stream.on("data", (chunk) => {
      buf += chunk;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).replace(/\r$/, "");
        buf = buf.slice(i + 1);
        if (line) log[level]("MODULE_OUTPUT", `${unit.name}: ${line}`);
      }
    });
  };

  const start = (unit) => {
    if (stopped || unit.stopping) return;
    let child;
    try {
      child = (unit.spawn ?? spawn)(unit.file, env(unit));
    } catch (e) {
      unit.startedAt = 0;
      schedule(unit, `could not start (${e instanceof Error ? e.message : e})`);
      return;
    }
    unit.child = child;
    unit.startedAt = now();
    let ended = false;
    const end = (why) => {
      if (ended) return;
      ended = true;
      unit.child = null;
      qr(unit, null);
      if (unit.stopping || stopped) {
        report(unit, { state: "stopped" });
        return;
      }
      schedule(unit, why);
    };
    child.on("error", (e) => end(`process error (${e?.message ?? e})`));
    child.on("exit", (code, signal) => end(signal ? `exited by signal ${signal}` : `exited with code ${code}`));
    child.on("message", (msg) => {
      if (msg && typeof msg === "object" && msg.t === "state") report(unit, { ...redactValue(msg.state ?? {}), error: undefined });
      if (msg && typeof msg === "object" && msg.t === "qr") qr(unit, msg.qr);
      // a driver print (stage 9): only from a printing module, and only the host acts on it (Printing/DriverPrint.cs checks it again)
      if (msg && typeof msg === "object" && msg.t === "print" && PRINT_MODULES.includes(unit.name)) {
        try {
          onPrint(unit.name, msg);
        } catch (e) {
          log.error("PRINT_LISTENER_FAILED", `${unit.name}: ${e instanceof Error ? e.message : e}`);
        }
      }
      // a read of Hashavshevet (stage 14): only where the core was given onSql (the ERP service), never logged (it names customers)
      if (msg && typeof msg === "object" && msg.t === "sql") {
        if (typeof onSql === "function" && typeof msg.id === "string" && typeof msg.sql === "string") onSql(unit.name, msg);
        else sendTo(unit, { t: "sql-result", id: String(msg.id ?? ""), ok: false, error: "no SQL in this service" });
      }
    });
    lines(unit, child.stdout, "info");
    lines(unit, child.stderr, "warn");
    giveToken(unit);
    giveSecret(unit);
    giveDuty(unit);
    log.info("MODULE_START", `${unit.name}: started (pid ${child.pid ?? "?"})`);
    report(unit, { state: "starting", pid: child.pid, error: undefined, retryInMs: undefined });
  };

  for (const m of modules) {
    if (units.has(m.name)) throw new Error(`module "${m.name}" listed twice`);
    units.set(m.name, { name: m.name, file: m.file, settings: m.settings ?? {}, spawn: m.spawn, child: null, delay: backoff.firstMs, timer: null, startedAt: 0, restarts: 0, state: { state: "idle" }, stopping: false, qr: null });
  }

  return {
    start() {
      // one at a time, each inside its own try: a module that throws while starting is that module's restart, not the others' problem
      for (const unit of units.values()) {
        try {
          start(unit);
        } catch (e) {
          schedule(unit, `start failed (${e instanceof Error ? e.message : e})`);
        }
      }
    },
    /** the site token for the modules that call the site: { t: "token", token, site }. Never logged */
    setToken(msg) {
      if (!msg || typeof msg.token !== "string" || typeof msg.site !== "string") return;
      token = { t: "token", token: msg.token, site: msg.site };
      for (const unit of units.values()) giveToken(unit);
    },
    /** who does each single duty now: { t: "duty", mode, active, peers, drill, siteDownSince } (duty.mjs), to every module */
    setDuty(msg) {
      if (!msg || msg.t !== "duty") return;
      duty = msg;
      for (const unit of units.values()) giveDuty(unit);
    },
    /** a module's own secret: { t: "secret", module, name, value }. Only that module gets it. Never logged */
    setSecret(msg) {
      if (!msg || typeof msg.module !== "string" || typeof msg.name !== "string" || !msg.value || typeof msg.value !== "object") return;
      const unit = units.get(msg.module);
      if (!unit) return;
      secretOf.set(msg.module, { t: "secret", name: msg.name, value: msg.value });
      giveSecret(unit);
    },
    /** the host's answer to a driver print, to the module that asked: { t: "print-result", module, id, ok, error } */
    printResult(msg) {
      if (!msg || typeof msg.module !== "string" || typeof msg.id !== "string") return;
      const unit = units.get(msg.module);
      if (!unit || !PRINT_MODULES.includes(unit.name)) return;
      // sendTo drops it when the module is gone: it reports the job as unknown when it starts again (it never resends)
      sendTo(unit, { t: "print-result", id: msg.id, ok: msg.ok === true, error: typeof msg.error === "string" ? msg.error.slice(0, 200) : "" });
    },
    /** the host's answer to a module's read: { t: "sql-result", module, id, ok, rows | error }. To that module only, never logged */
    sqlResult(msg) {
      if (!msg || typeof msg.module !== "string" || typeof msg.id !== "string") return;
      const unit = units.get(msg.module);
      if (!unit) return;
      sendTo(unit, msg.ok === true ? { t: "sql-result", id: msg.id, ok: true, rows: Array.isArray(msg.rows) ? msg.rows : [] } : { t: "sql-result", id: msg.id, ok: false, error: String(msg.error ?? "error") });
    },
    states() {
      return Object.fromEntries([...units.values()].map((u) => [u.name, u.state]));
    },
    /** stop every module: a polite kill, then a hard one after stopMs. The host's Job Object is the last word if Node itself dies. */
    async stop() {
      stopped = true;
      await Promise.all(
        [...units.values()].map(
          (unit) =>
            new Promise((resolve) => {
              unit.stopping = true;
              if (unit.timer) timers.clearTimeout(unit.timer);
              unit.timer = null;
              const child = unit.child;
              if (!child || child.exitCode !== null || child.signalCode) {
                report(unit, { state: "stopped", retryInMs: undefined });
                return resolve(undefined);
              }
              const hard = timers.setTimeout(() => {
                try {
                  child.kill("SIGKILL");
                } catch {
                  // gone
                }
                resolve(undefined);
              }, backoff.stopMs);
              child.once("exit", () => {
                timers.clearTimeout(hard);
                resolve(undefined);
              });
              try {
                child.kill("SIGTERM");
              } catch {
                resolve(undefined);
              }
            }),
        ),
      );
    },
  };
}
