// The print module (docs/specs/gold-flow-server.md §5, §10; stage 9): takes jobs from /api/print-agent/jobs, as the old print agent
// (public/print-agent/netiv-print-agent.ps1, ADR-007 §1) does, and prints raw to TCP 9100 here and through a Windows driver in the host.
//
//   settings.print = { mode: "watch" | "live", peekMs?: 60000, helloMs?: 300000, driverWaitMs?: 120000 }
//   • watch (the default): the old agent is the real printer. Every minute the module looks at the plant's queue WITHOUT taking a job
//     (jobs { peek: true }) and counts what it would print here (raw 9100, a driver queue the service sees) and why not (the fax, a
//     queue only one user sees, …). It connects to no printer and prints nothing.
//   • live: it takes jobs, but the site gives it only jobs of printers whose owner is this server (a per-printer owner, set on the
//     site; the old agent is then told to skip them), only raw, ql-raster and png-pages, never the fax. A printer with no owner keeps
//     printing from the old agent. Live without an owned printer only watches.
//   • backup (the owner 16.12.2026, on unless settings.print.backup is false): in watch or live, when the site says a printer's own print
//     computer is silent (peek's `backup`), the module takes those jobs too (the site hands it only printers it can print to). The list
//     of printers this server should have installed (hello's `wanted`) goes to <data>\print\wanted.json for the host's SYSTEM task
//     (Printing/PrinterInstaller.cs), which adds the missing ones.
// A job whose result is unknown (the connection broke during the write, the driver did not answer) is reported as such and never sent
// again by itself (ADR-007 §6). The token is the server's own (siteFetch); this module keeps no secret.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { driverPrint, onSiteToken, onStop, reportState, settings, siteFetch } from "../module-runtime.mjs";
import { ERRORS, copiesOf, countJob, emptyCounts, pageDoc, rawBytes, wantedJson, wayOf } from "../print/plan.mjs";
import { sendRaw } from "../print/raw.mjs";
import { sha256 } from "../storage.mjs";

const s = settings();
const mode = s.mode === "live" ? "live" : "watch";
const backupOn = s.backup !== false;
const peekMs = Math.max(15_000, Number(s.peekMs) || 60_000);
const helloMs = Math.max(60_000, Number(s.helloMs) || 300_000);
// how long the host's driver print may take before the job is "unknown" (a big A4 job on a slow driver)
const driverWaitMs = Math.max(1000, Number(s.driverWaitMs) || 120_000);
const dataRoot = process.env.GF_DATA_DIR || join(process.env.ProgramData || ".", "GOLD FLOW Server");
// the page documents for the host's driver print: <data>\cache\print\<sha256>, removed once the host answered
const spool = join(dataRoot, "cache", "print");
// the printers this server should have, for the host's SYSTEM task (written only when it changes)
const wantedFile = join(dataRoot, "print", "wanted.json");
// what that task did: { printers: [{ queue, state: exists | installed | no-driver | failed, why }] }
const installedFile = join(dataRoot, "print", "installed.json");
let installs = { have: 0, missing: [] };
const log = (code, text) => console.log(`${code} ${text}`);
const say = (e) => (e instanceof Error ? e.message : String(e)).slice(0, 160);

let owned = [];
let backup = [];
let counts = emptyCounts();
const seenIds = new Set();
const done = { printed: 0, failed: 0, unknown: 0 };
let lastPeekAt = "";
let lastHello = 0;
let why = "";
let pending = null; // a result the site has not taken yet: sent again before any new job
let stopped = false;
let timer = null;

const state = () => {
  const live = mode === "live" && owned.length > 0;
  const state = why ? "error" : live ? "printing" : backup.length ? "backup" : "watching";
  reportState({ state, mode, owned: owned.length, backup: backup.length, printersHere: installs.have, printersMissing: installs.missing, ...counts, ...done, lastPeekAt, ...(why ? { why } : {}) });
};

async function post(path, body) {
  const res = await siteFetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return res.json();
}

async function hello() {
  const r = await post("/api/print-agent/hello", { mode, counts, ...done });
  owned = Array.isArray(r?.owned) ? r.owned.filter((x) => typeof x === "string").slice(0, 200) : [];
  backup = backupOn && Array.isArray(r?.backup) ? r.backup.filter((x) => typeof x === "string").slice(0, 200) : [];
  writeWanted(r?.wanted);
  installs = readInstalls();
  lastHello = Date.now();
}

/** the host's last install run: how many wanted printers are here, and which are not (with why), for ניהול → שרתים */
function readInstalls() {
  try {
    const list = JSON.parse(readFileSync(installedFile, "utf8"))?.printers;
    if (!Array.isArray(list)) return { have: 0, missing: [] };
    const ok = list.filter((p) => p?.state === "exists" || p?.state === "installed").length;
    const missing = list
      .filter((p) => p?.state === "no-driver" || p?.state === "failed")
      .slice(0, 20)
      .map((p) => `${String(p.queue).slice(0, 60)}: ${String(p.state)}${p.why ? ` (${String(p.why).slice(0, 80)})` : ""}`);
    return { have: ok, missing };
  } catch {
    return { have: 0, missing: [] };
  }
}

function writeWanted(list) {
  const text = wantedJson(list);
  if (text === null) return;
  let old = "";
  try {
    old = readFileSync(wantedFile, "utf8");
  } catch {
    // not written yet
  }
  if (old === text) return;
  mkdirSync(join(dataRoot, "print"), { recursive: true });
  writeFileSync(wantedFile, text);
  log("PRINT_WANTED", `${JSON.parse(text).queues.length} printers`);
}

/** returns how many queued jobs the site wants this server to print as backup now */
async function peek() {
  const r = await post("/api/print-agent/jobs", { peek: true });
  const jobs = Array.isArray(r?.jobs) ? r.jobs.slice(0, 50) : [];
  for (const j of jobs) {
    if (!j || typeof j.id !== "string" || seenIds.has(j.id)) continue;
    seenIds.add(j.id);
    // each job is counted once: a long queue is not counted again every minute
    if (seenIds.size > 2000) seenIds.delete(seenIds.values().next().value);
    countJob(counts, wayOf(j));
  }
  lastPeekAt = new Date().toISOString();
  return backupOn ? Math.max(0, Math.floor(Number(r?.backup) || 0)) : 0;
}

/** one job, printed here; returns what the site is told */
async function print(job) {
  const way = wayOf(job);
  if (way.skip) return { ok: false, error: ERRORS[way.skip] ?? ERRORS.format };
  const copies = copiesOf(job.copies);
  if (way.way === "raw") {
    const b = rawBytes(job.payload);
    if (b.error) return { ok: false, error: ERRORS.payload };
    const r = await sendRaw(way, b.bytes, copies);
    if (r.ok) return { ok: true };
    return r.sent === "unknown" ? { ok: false, unknown: true, error: ERRORS.unknown } : { ok: false, error: ERRORS.connect };
  }
  const d = pageDoc(job.payload);
  if (d.error) return { ok: false, error: ERRORS.payload };
  const bytes = Buffer.from(JSON.stringify(d.doc), "utf8");
  const sha = sha256(bytes);
  mkdirSync(spool, { recursive: true });
  const file = join(spool, sha);
  writeFileSync(file, bytes);
  try {
    const r = await driverPrint({ id: job.id, queue: way.queue, sha256: sha, copies }, driverWaitMs);
    if (r.ok) return { ok: true };
    if (r.timeout) return { ok: false, unknown: true, error: ERRORS["driver-timeout"] };
    return { ok: false, error: r.error === "not-seen" ? ERRORS["not-seen"] : `${ERRORS["driver-failed"]}${r.error ? ` (${r.error})` : ""}` };
  } finally {
    rmSync(file, { force: true });
  }
}

async function report(result) {
  await post("/api/print-agent/result", result);
  pending = null;
}

/** one round; returns the wait before the next, in ms */
async function round() {
  if (Date.now() - lastHello >= helloMs) await hello();
  if (pending) await report(pending);
  if (mode !== "live" || owned.length === 0) {
    const waiting = await peek();
    // a printer's own print computer is silent: take its jobs now (the site gives only those and the owned ones)
    if (!waiting) return peekMs;
  }
  const r = await post("/api/print-agent/jobs", {});
  const job = r?.job && typeof r.job === "object" && typeof r.job.id === "string" ? r.job : null;
  if (!job) return Math.min(300, Math.max(2, Number(r?.wait) || 5)) * 1000;
  let out;
  try {
    out = await print(job);
  } catch (e) {
    // a failure of this program, not of the printer: whether bytes left is not known, so it is unknown
    out = { ok: false, unknown: true, error: ERRORS.unknown };
    log("PRINT_ERROR", say(e));
  }
  if (out.ok) done.printed++;
  else if (out.unknown) done.unknown++;
  else done.failed++;
  log(out.ok ? "PRINTED" : out.unknown ? "PRINT_UNKNOWN" : "PRINT_FAILED", `${job.format} job ${job.id}`);
  pending = { id: job.id, ok: out.ok, ...(out.ok ? {} : { error: out.error }), ...(out.unknown ? { unknown: true } : {}) };
  await report(pending);
  return 0; // maybe more in the queue
}

async function loop() {
  if (stopped) return;
  let wait = peekMs;
  try {
    wait = await round();
    why = "";
  } catch (e) {
    why = say(e);
    log("PRINT_SITE", why);
    wait = 30_000;
  }
  state();
  if (!stopped) timer = setTimeout(() => void loop(), wait);
}

reportState({ state: "starting", mode, owned: 0, ...counts, ...done });
let begun = false;
onSiteToken(() => {
  if (begun) return;
  begun = true;
  void loop();
});
onStop(() => {
  stopped = true;
  if (timer) clearTimeout(timer);
});
