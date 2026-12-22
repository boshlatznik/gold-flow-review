// The Node core of GOLD FLOW Server. The C# host starts it (inside the host's Job Object, so it and every module die with the service)
// with GF_DATA_DIR = %ProgramData%\GOLD FLOW Server. It reads config\core.json (BOM or not), runs the chosen modules under the
// supervisor, logs to logs\core-*.log, and writes its state as one JSON line on stdout on every change: the host serves that on the
// status pipe. When the host closes stdin (service stop) the core stops every module and exits.
/* global __GF_VERSION__ */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readConfig } from "./config.mjs";
import { createLogger } from "./log.mjs";
import { chooseModules, ERP_MODULES, serviceOf } from "./modules.mjs";
import { redactValue } from "./redact.mjs";
import { qrLine } from "./qr.mjs";
import { createSupervisor } from "./supervisor.mjs";
import { createDuty } from "./duty.mjs";
import { printLine } from "./print/host-line.mjs";

const here = dirname(fileURLToPath(import.meta.url));

function version() {
  // the bundle carries it (esbuild define); from source, read gold-flow-server/version.json
  if (typeof __GF_VERSION__ === "string") return __GF_VERSION__;
  try {
    return JSON.parse(readFileSync(join(here, "..", "..", "version.json"), "utf8")).version;
  } catch {
    return "0.0.0-dev";
  }
}

const dataDir = process.env.GF_DATA_DIR || join(process.env.ProgramData || here, "GOLD FLOW Server");
const log = createLogger({ dir: join(dataDir, "logs"), source: "core" });
const started = new Date().toISOString();
const state = { core: { version: version(), startedAt: started, pid: process.pid }, modules: {} };
const emit = () => process.stdout.write(`${JSON.stringify({ t: "state", ...redactValue(state) })}\n`);

let config = {};
const configFile = join(dataDir, "config", "core.json");
if (existsSync(configFile)) {
  try {
    const r = readConfig(configFile);
    config = r.config;
    if (r.bom) log.warn("CONFIG_BOM", `${configFile} starts with a BOM: read anyway; it must be written without one`);
  } catch (e) {
    log.error("CONFIG_INVALID", `${e instanceof Error ? e.message : e}; running with the defaults`);
    state.core.configError = e instanceof Error ? e.message : String(e);
  }
}

const service = serviceOf();
const { roles, run, unknown, unknownRoles, elsewhere, problems } = chooseModules(config, service);
for (const p of problems) log.warn("CONFIG_MODULES", p);
for (const name of elsewhere) log.info("MODULE_ELSEWHERE", `${name}: runs in the ${service === "erp" ? "main" : "Hashavshevet (GoldFlowErp)"} service, not here`);
for (const name of unknown) log.warn("MODULE_UNKNOWN", `${name}: not a module of this version; ignored`);
for (const name of unknownRoles) log.warn("ROLE_UNKNOWN", `${name}: not a role of this version; ignored`);
state.core.roles = roles;
state.core.service = service;

const supervisor = createSupervisor({
  modules: run.map((m) => ({ ...m, file: join(here, "modules", `${m.name}.mjs`) })),
  log,
  onState: (name, s) => {
    state.modules[name] = s;
    emit();
  },
  // the code to scan goes to the host on its own line, never through the log or the redacted state
  onQr: (name, text) => {
    process.stdout.write(`${qrLine(name, text)}\n`);
    log.info(text ? "QR_SHOWN" : "QR_CLEARED", text ? `${name}: a code to scan is shown in the status window` : `${name}: the code to scan is gone`);
  },
  // a driver print goes to the host on its own line (Printing/DriverPrint.cs); the pages are in a file of the cache, never on the line
  onPrint: (name, msg) => {
    const line = printLine(name, msg);
    if (line) process.stdout.write(`${line}\n`);
  },
  // a read of Hashavshevet (stage 14): only in the ERP service and only for its module. The host runs it (host/src/Erp/ErpSql.cs: one
  // SELECT, read-only guard, a transaction always rolled back) and answers on stdin. Neither the statement nor the rows are logged here
  onSql: service === "erp" ? (name, msg) => {
    if (!ERP_MODULES.includes(name)) return supervisor.sqlResult({ module: name, id: msg.id, ok: false, error: "not an ERP module" });
    // the one write (a customer account): its card only, the host builds the statement (host/src/Erp/ErpAccounts.cs)
    const write = msg.write === "account-open" ? { write: "account-open", account: msg.account ?? null } : {};
    process.stdout.write(`${JSON.stringify({ t: "sql", module: name, id: msg.id, sql: msg.sql, params: msg.params ?? {}, ...write })}\n`);
  } : null,
});

// who does each single duty (duty.mjs, the owner 16.12): the main service beats the site every 30 s; the ERP service has no single duty
const duty = service === "main"
  ? createDuty({
      dir: join(dataDir, "duty"),
      version: state.core.version,
      states: () => supervisor.states(),
      onDuty: (msg) => {
        supervisor.setDuty(msg);
        state.core.duty = { mode: msg.mode, active: msg.active, siteDownSince: msg.siteDownSince, drill: msg.drill ? msg.drill.until : null };
        emit();
      },
      onSecret: (msg) => supervisor.setSecret(msg),
      log,
    })
  : null;
duty?.load().then((d) => {
  if (d.mode === "site") supervisor.setDuty(d);
});

log.info("CORE_START", `version ${state.core.version}, roles: ${roles.join(", ") || "none"}, modules: ${run.map((m) => m.name).join(", ") || "none"}`);
emit();
supervisor.start();

let stopping = false;
async function stop(why) {
  if (stopping) return;
  stopping = true;
  log.info("CORE_STOP", why);
  duty?.stop();
  await supervisor.stop();
  process.exit(0);
}
// the host writes one JSON line per message on stdin: the site token (to every module) and a module's own secret (to that module
// alone), handed on over IPC and never logged
let stdinBuf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  stdinBuf += chunk;
  let i;
  while ((i = stdinBuf.indexOf("\n")) >= 0) {
    const line = stdinBuf.slice(0, i).trim();
    stdinBuf = stdinBuf.slice(i + 1);
    try {
      const msg = JSON.parse(line);
      if (msg?.t === "token") {
        supervisor.setToken(msg);
        duty?.setToken(msg);
      }
      if (msg?.t === "secret") supervisor.setSecret(msg);
      if (msg?.t === "print-result") supervisor.printResult(msg);
      if (msg?.t === "sql-result" && service === "erp") supervisor.sqlResult(msg);
    } catch {
      // not a message: ignored, and not logged (it could hold a token)
    }
  }
});
process.stdin.on("end", () => stop("the host closed stdin"));
process.stdin.on("error", () => stop("stdin error"));
process.stdin.resume();
process.once("SIGTERM", () => stop("SIGTERM"));
process.once("SIGINT", () => stop("SIGINT"));
// a bug in the core is logged and the process exits: the host restarts it with backoff, and the Job Object takes the modules down
process.on("uncaughtException", (e) => {
  log.error("CORE_CRASH", e?.stack || String(e));
  process.exit(70);
});
