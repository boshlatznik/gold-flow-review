// The print module (stage 9, docs/specs/gold-flow-server.md §5, §10): how a job would be printed, raw TCP 9100 against a stand-in
// printer on 127.0.0.1, the core ↔ host line for a driver print, and the module itself against a stand-in of the site: watch takes no
// job and contacts no printer; live takes jobs only when the site says it owns a printer, prints, and reports; unknown is never resent.
// No real printer is used anywhere.
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createTcp } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { chooseModules, MODULES } from "../app/src/modules.mjs";
import { printLine } from "../app/src/print/host-line.mjs";
import { ERRORS, SERVER_FORMATS, countJob, emptyCounts, isLocalIpv4, pageDoc, rawBytes, rawTarget, wantedJson, wayOf } from "../app/src/print/plan.mjs";
import { sendOnce, sendRaw } from "../app/src/print/raw.mjs";
import { PRINT_MODULES, createSupervisor } from "../app/src/supervisor.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const tmp = (p) => mkdtempSync(join(tmpdir(), `gf-${p}-`));
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]).toString("base64");
const wait = async (cond, ms = 5000) => {
  for (let i = 0; i < ms / 20 && !cond(); i++) await new Promise((r) => setTimeout(r, 20));
  assert.ok(cond(), "timed out");
};

test("compiled in, under the printing role; the module list and the formats of this version", () => {
  assert.ok(MODULES.includes("print"));
  assert.deepEqual(chooseModules({ roles: ["print"], modules: ["print", "printers", "cache"] }).run.map((m) => m.name), ["print", "cache"], "printers is the host's");
  assert.deepEqual(SERVER_FORMATS, ["raw", "ql-raster", "png-pages"], "never the fax in this version");
  assert.deepEqual(PRINT_MODULES, ["print"]);
});

test("the way of a job: raw to a private address on 9100, a driver queue only when the service sees it, never the fax", () => {
  assert.deepEqual(wayOf({ format: "ql-raster", target: "10.20.30.7" }), { way: "raw", host: "10.20.30.7", port: 9100 });
  assert.deepEqual(wayOf({ format: "raw", target: "192.168.1.20:9101" }), { way: "raw", host: "192.168.1.20", port: 9101 });
  assert.deepEqual(wayOf({ format: "raw", target: "8.8.8.8" }), { skip: "target" }, "never the internet");
  assert.deepEqual(wayOf({ format: "raw", target: "printer.local" }), { skip: "target" }, "a name is not an address");
  assert.deepEqual(wayOf({ format: "raw", target: "10.20.30.7:99999" }), { skip: "target" });
  assert.deepEqual(wayOf({ format: "png-pages", target: "win:Lexmark Office", seen: "service" }), { way: "driver", queue: "Lexmark Office" });
  assert.deepEqual(wayOf({ format: "png-pages", target: "win:Lexmark Universal Fax", seen: "user" }), { skip: "user-only" });
  assert.deepEqual(wayOf({ format: "png-pages", target: "win:Somewhere", seen: "none" }), { skip: "not-seen" });
  assert.deepEqual(wayOf({ format: "png-pages", target: "win:\\\\OTHER\\q", seen: "service" }), { skip: "target" }, "a queue on another computer");
  assert.deepEqual(wayOf({ format: "png-pages", target: "10.20.30.7", seen: "service" }), { skip: "target" });
  assert.deepEqual(wayOf({ format: "fax", target: "win:Lexmark Universal Fax" }), { skip: "fax" });
  assert.deepEqual(wayOf({ format: "fax-probe", target: "10.20.30.51" }), { skip: "fax" });
  assert.deepEqual(wayOf({ format: "pdf", target: "10.20.30.7" }), { skip: "format" });
  assert.equal(isLocalIpv4("172.31.0.1"), true);
  assert.equal(isLocalIpv4("172.32.0.1"), false);
  assert.equal(rawTarget("10.20.30.7:0"), null);

  const c = emptyCounts();
  for (const j of [{ format: "raw", target: "10.20.30.7" }, { format: "png-pages", target: "win:Q", seen: "service" }, { format: "fax", target: "x" }, { format: "png-pages", target: "win:F", seen: "user" }]) countJob(c, wayOf(j));
  assert.deepEqual(c, { seen: 4, wouldRaw: 1, wouldDriver: 1, skipped: { fax: 1, format: 0, target: 0, "user-only": 1, "not-seen": 0 } });
});

test("payloads: raw is base64; a page document is PNG pages only, bounded; a bad one never reaches a printer", () => {
  assert.deepEqual(rawBytes(Buffer.from("^XA^XZ").toString("base64")).bytes, Buffer.from("^XA^XZ"));
  assert.deepEqual(rawBytes("not base64!"), { error: "payload" });
  assert.deepEqual(rawBytes(""), { error: "payload" });
  const d = pageDoc(JSON.stringify({ title: "תעודה\u0007 7", pages: [PNG, PNG] }));
  assert.equal(d.doc.pages.length, 2);
  assert.equal(d.doc.title, "תעודה  7");
  assert.deepEqual(pageDoc(JSON.stringify({ pages: [Buffer.from("%PDF-1.7").toString("base64")] })), { error: "payload" }, "a PDF is not a page");
  assert.deepEqual(pageDoc(JSON.stringify({ pages: [] })), { error: "payload" });
  assert.deepEqual(pageDoc(JSON.stringify({ pages: Array(61).fill(PNG) })), { error: "payload" });
  assert.deepEqual(pageDoc("{"), { error: "payload" });
});

test("raw 9100: the bytes arrive, one connection per copy; a closed port is 'nothing sent'; a break after connecting is unknown", async () => {
  const got = [];
  const srv = createTcp((sock) => {
    const parts = [];
    sock.on("data", (d) => parts.push(d));
    sock.on("end", () => got.push(Buffer.concat(parts).toString()));
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const port = srv.address().port;
  try {
    assert.deepEqual(await sendRaw({ host: "127.0.0.1", port }, Buffer.from("LABEL"), 2, { settleMs: 5 }), { ok: true });
    await wait(() => got.length === 2);
    assert.deepEqual(got, ["LABEL", "LABEL"]);
  } finally {
    await new Promise((r) => srv.close(r));
  }
  const closed = await sendRaw({ host: "127.0.0.1", port }, Buffer.from("x"), 1, { connectMs: 2000 });
  assert.deepEqual(closed, { ok: false, sent: false, error: "connect" }, "the port is closed now: nothing left");

  // a socket that connects and then breaks during the write: unknown, and a later copy is never tried
  const fake = () => {
    const s = new EventEmitter();
    s.destroy = () => {};
    s.write = () => setImmediate(() => s.emit("error", new Error("reset")));
    s.end = () => {};
    setImmediate(() => s.emit("connect"));
    return s;
  };
  assert.deepEqual(await sendOnce({ host: "10.20.30.7", port: 9100 }, Buffer.from("x"), { dial: fake }), { ok: false, sent: "unknown", error: "unknown" });
  let dials = 0;
  const okThenRefused = () => {
    dials++;
    const s = new EventEmitter();
    s.destroy = () => {};
    if (dials === 1) {
      s.write = (b, cb) => setImmediate(cb);
      s.end = (cb) => setImmediate(cb);
      setImmediate(() => s.emit("connect"));
    } else setImmediate(() => s.emit("error", new Error("refused")));
    return s;
  };
  assert.deepEqual(await sendRaw({ host: "10.20.30.7", port: 9100 }, Buffer.from("x"), 3, { dial: okThenRefused, settleMs: 1 }), { ok: false, sent: "unknown", error: "unknown" }, "copy 1 printed, copy 2 did not connect: the job is unknown");
  assert.equal(dials, 2, "no third copy");
});

test("the host line for a driver print: only a job id, a local queue, a sha256 and 1..20 copies; pages never travel on it", () => {
  const sha = "b".repeat(64);
  assert.deepEqual(JSON.parse(printLine("print", { id: "j-1", queue: "Lexmark Office", sha256: sha, copies: 2, pages: ["x"] })), { t: "print", module: "print", id: "j-1", queue: "Lexmark Office", sha256: sha, copies: 2 });
  assert.equal(printLine("print", { id: "j 1", queue: "Q", sha256: sha, copies: 1 }), null);
  assert.equal(printLine("print", { id: "j", queue: "\\\\PC\\Q", sha256: sha, copies: 1 }), null);
  assert.equal(printLine("print", { id: "j", queue: "Q", sha256: "../x", copies: 1 }), null);
  assert.equal(printLine("print", { id: "j", queue: "Q", sha256: sha, copies: 0 }), null);
  assert.equal(printLine("print", { id: "j", queue: "Q", sha256: sha, copies: 21 }), null);
});

test("the supervisor passes a print request only from the print module, and the host's answer only back to it", async () => {
  const children = {};
  const spawn = (file, env) => {
    const c = new EventEmitter();
    c.connected = true;
    c.sent = [];
    c.send = (m) => c.sent.push(m);
    c.kill = () => {};
    c.pid = 1;
    children[env.GF_MODULE] = c;
    return c;
  };
  const asked = [];
  const sup = createSupervisor({ modules: [{ name: "print", file: "p" }, { name: "monitor", file: "m" }], log: { info() {}, warn() {}, error() {} }, spawn, onPrint: (n, m) => asked.push([n, m.id]) });
  sup.start();
  children.print.emit("message", { t: "print", id: "a" });
  children.monitor.emit("message", { t: "print", id: "b" });
  assert.deepEqual(asked, [["print", "a"]]);
  sup.printResult({ module: "print", id: "a", ok: true, error: "" });
  sup.printResult({ module: "monitor", id: "b", ok: true });
  assert.deepEqual(children.print.sent, [{ t: "print-result", id: "a", ok: true, error: "" }]);
  assert.deepEqual(children.monitor.sent, []);
});

/** a stand-in of the site's /api/print-agent/* for a server token */
async function site(o) {
  const calls = [];
  const srv = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      const b = body ? JSON.parse(body) : {};
      calls.push({ path: req.url, auth: req.headers.authorization, body: b });
      const out = o(req.url, b, calls);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(out));
    });
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${srv.address().port}`, calls, close: () => new Promise((r) => srv.close(r)) };
}

function startModule(settings, data) {
  const states = [];
  const child = fork(join(root, "app", "src", "modules", "print.mjs"), [], { env: { GF_DATA_DIR: data, GF_SETTINGS: JSON.stringify(settings), PATH: process.env.PATH }, stdio: ["ignore", "pipe", "pipe", "ipc"], execArgv: [] });
  const out = [];
  child.stdout.on("data", (d) => out.push(String(d)));
  child.on("message", (m) => m?.t === "state" && states.push(m.state));
  return { child, states, out, stop: () => new Promise((r) => (child.exitCode !== null ? r() : (child.once("exit", r), child.kill("SIGTERM")))) };
}

test("watch (the default): looks at the queue without taking a job, counts what it would print, contacts no printer", async () => {
  let printerHit = false;
  const printer = createTcp(() => (printerHit = true));
  await new Promise((r) => printer.listen(0, "127.0.0.1", r));
  const target = `127.0.0.1:${printer.address().port}`;
  const s = await site((path) => {
    if (path === "/api/print-agent/hello") return { ok: true, owned: ["p1"] };
    if (path === "/api/print-agent/jobs")
      return { jobs: [{ id: "j1", format: "raw", target }, { id: "j2", format: "png-pages", target: "win:Lexmark Office", seen: "service" }, { id: "j3", format: "fax", target: "win:Lexmark Universal Fax" }], wait: 60 };
    return { ok: true };
  });
  const m = startModule({}, tmp("print-watch"));
  try {
    m.child.send({ t: "token", token: "tok-1", site: s.url });
    await wait(() => m.states.some((x) => x.state === "watching" && x.seen === 3));
    const last = m.states.at(-1);
    assert.equal(last.mode, "watch");
    assert.equal(last.wouldRaw, 1);
    assert.equal(last.wouldDriver, 1);
    assert.equal(last.skipped.fax, 1);
    assert.ok(s.calls.every((c) => c.auth === "Bearer tok-1"), "the server's own token");
    const jobs = s.calls.filter((c) => c.path === "/api/print-agent/jobs");
    assert.ok(jobs.length >= 1 && jobs.every((c) => c.body.peek === true), "watch never takes a job, even when the site says it owns a printer");
    assert.equal(s.calls.filter((c) => c.path === "/api/print-agent/result").length, 0);
    assert.equal(printerHit, false, "no printer contacted");
  } finally {
    await m.stop();
    await s.close();
    await new Promise((r) => printer.close(r));
  }
});

test("live: takes a job only for an owned printer, prints raw to 9100 and a driver job through the host, and reports each", async () => {
  const got = [];
  const printer = createTcp((sock) => {
    const parts = [];
    sock.on("data", (d) => parts.push(d));
    sock.on("end", () => got.push(Buffer.concat(parts).toString()));
  });
  await new Promise((r) => printer.listen(0, "127.0.0.1", r));
  const target = `127.0.0.1:${printer.address().port}`;
  const queue = [
    { id: "j-raw", format: "ql-raster", target, payload: Buffer.from("QL").toString("base64"), copies: 1 },
    { id: "j-a4", format: "png-pages", target: "win:Lexmark Office", seen: "service", payload: JSON.stringify({ title: "תעודה", pages: [PNG] }), copies: 2 },
  ];
  const s = await site((path, b) => {
    if (path === "/api/print-agent/hello") return { ok: true, owned: ["p1"] };
    if (path === "/api/print-agent/jobs") return b.peek ? { jobs: [] } : { job: queue.shift() ?? null, wait: 60 };
    return { ok: true };
  });
  const data = tmp("print-live");
  const m = startModule({ mode: "live" }, data);
  let spoolSeen = null;
  m.child.on("message", (msg) => {
    if (msg?.t !== "print") return;
    // the host: the pages are in the spool file named by their sha256, and the answer goes back
    const file = join(data, "cache", "print", msg.sha256);
    spoolSeen = existsSync(file) && JSON.parse(readFileSync(file, "utf8")).pages.length;
    assert.equal(msg.queue, "Lexmark Office");
    assert.equal(msg.copies, 2);
    m.child.send({ t: "print-result", id: msg.id, ok: true, error: "" });
  });
  try {
    m.child.send({ t: "token", token: "tok-2", site: s.url });
    await wait(() => s.calls.filter((c) => c.path === "/api/print-agent/result").length === 2);
    const results = s.calls.filter((c) => c.path === "/api/print-agent/result").map((c) => c.body);
    assert.deepEqual(results, [{ id: "j-raw", ok: true }, { id: "j-a4", ok: true }]);
    await wait(() => got.length === 1);
    assert.deepEqual(got, ["QL"]);
    assert.equal(spoolSeen, 1, "the host read one page from the spool");
    assert.deepEqual(readdirSync(join(data, "cache", "print")), [], "the spool file is removed once the host answered");
    await wait(() => m.states.at(-1)?.printed === 2);
    assert.equal(m.states.at(-1).state, "printing");
  } finally {
    await m.stop();
    await s.close();
    await new Promise((r) => printer.close(r));
  }
});

test("live: a closed printer is 'failed' (worker may print again); the driver not answering is unknown; live without an owned printer only watches", async () => {
  const closed = createTcp();
  await new Promise((r) => closed.listen(0, "127.0.0.1", r));
  const deadTarget = `127.0.0.1:${closed.address().port}`;
  await new Promise((r) => closed.close(r));
  const queue = [
    { id: "j-off", format: "raw", target: deadTarget, payload: Buffer.from("x").toString("base64") },
    { id: "j-slow", format: "png-pages", target: "win:Lexmark Office", seen: "service", payload: JSON.stringify({ pages: [PNG] }) },
  ];
  const s = await site((path, b) => {
    if (path === "/api/print-agent/hello") return { ok: true, owned: ["p1"] };
    if (path === "/api/print-agent/jobs") return b.peek ? { jobs: [] } : { job: queue.shift() ?? null, wait: 60 };
    return { ok: true };
  });
  // the host never answers the driver print here
  const m = startModule({ mode: "live", driverWaitMs: 1000 }, tmp("print-off"));
  try {
    m.child.send({ t: "token", token: "t", site: s.url });
    await wait(() => s.calls.filter((c) => c.path === "/api/print-agent/result").length === 2);
    const results = s.calls.filter((c) => c.path === "/api/print-agent/result").map((c) => c.body);
    assert.deepEqual(results[0], { id: "j-off", ok: false, error: ERRORS.connect });
    assert.deepEqual(results[1], { id: "j-slow", ok: false, error: ERRORS["driver-timeout"], unknown: true });
    await wait(() => m.states.at(-1)?.unknown === 1);
    assert.equal(m.states.at(-1).failed, 1);
  } finally {
    await m.stop();
    await s.close();
  }

  const s2 = await site((path, b) => (path === "/api/print-agent/hello" ? { ok: true, owned: [] } : path === "/api/print-agent/jobs" ? (b.peek ? { jobs: [] } : { job: { id: "never" } }) : { ok: true }));
  const m2 = startModule({ mode: "live" }, tmp("print-none"));
  try {
    m2.child.send({ t: "token", token: "t", site: s2.url });
    await wait(() => m2.states.some((x) => x.state === "watching"));
    assert.ok(s2.calls.filter((c) => c.path === "/api/print-agent/jobs").every((c) => c.body.peek === true), "no owned printer: no job taken");
  } finally {
    await m2.stop();
    await s2.close();
  }
});

// 16.12.2026: GOLD SERVER's print agent was down 07:59–08:13 and MAIN SERVER (watch) printed nothing. Backup: the site's `wanted` list
// becomes <data>\print\wanted.json for the host's SYSTEM task, and in watch the module takes the jobs the site gives it as backup.
test("wanted.json: only plain queue names on private addresses, one per name; no list from an older site leaves the file alone", () => {
  assert.equal(wantedJson(undefined), null);
  const j = JSON.parse(
    wantedJson([
      { queue: "M402n_glue", ip: "10.20.30.40", driver: "HP LaserJet Pro M402-M403n PCL 6" },
      { queue: "m402n_GLUE", ip: "10.20.30.41" },
      { queue: "\\\\other\\share", ip: "10.20.30.42" },
      { queue: "Public", ip: "8.8.8.8" },
      { queue: "Loop", ip: "127.0.0.1" },
      { queue: "OKI_TAMIR", ip: "192.168.1.5", driver: "a\u0007b" },
    ]),
  );
  assert.deepEqual(j.queues, [
    { queue: "M402n_glue", ip: "10.20.30.40", driver: "HP LaserJet Pro M402-M403n PCL 6" },
    { queue: "OKI_TAMIR", ip: "192.168.1.5", driver: "a b" },
  ]);
});

test("backup (watch): writes wanted.json, takes the jobs the site gives as backup, prints them and reports", async () => {
  const got = [];
  const printer = createTcp((sock) => {
    const parts = [];
    sock.on("data", (d) => parts.push(d));
    sock.on("end", () => got.push(Buffer.concat(parts).toString()));
  });
  await new Promise((r) => printer.listen(0, "127.0.0.1", r));
  const target = `127.0.0.1:${printer.address().port}`;
  const queue = [{ id: "j-bk", format: "raw", target, payload: Buffer.from("BK").toString("base64"), copies: 1 }];
  const s = await site((path, b) => {
    if (path === "/api/print-agent/hello") return { ok: true, owned: [], backup: ["p-glue"], wanted: [{ queue: "M402n_glue", ip: "10.20.30.40", driver: "" }] };
    if (path === "/api/print-agent/jobs") return b.peek ? { jobs: [], backup: queue.length } : { job: queue.shift() ?? null, wait: 60 };
    return { ok: true };
  });
  const data = tmp("print-backup");
  const m = startModule({}, data);
  try {
    m.child.send({ t: "token", token: "tok-b", site: s.url });
    await wait(() => s.calls.filter((c) => c.path === "/api/print-agent/result").length === 1);
    assert.deepEqual(s.calls.filter((c) => c.path === "/api/print-agent/result").map((c) => c.body), [{ id: "j-bk", ok: true }]);
    await wait(() => got.length === 1);
    assert.deepEqual(got, ["BK"]);
    assert.deepEqual(JSON.parse(readFileSync(join(data, "print", "wanted.json"), "utf8")).queues, [{ queue: "M402n_glue", ip: "10.20.30.40", driver: "" }]);
    await wait(() => m.states.at(-1)?.state === "backup");
    assert.equal(m.states.at(-1).mode, "watch");
  } finally {
    await m.stop();
    await s.close();
    await new Promise((r) => printer.close(r));
  }
});

test("backup off (settings.print.backup false): watch never takes a job even when the site offers backup", async () => {
  const s = await site((path, b) => {
    if (path === "/api/print-agent/hello") return { ok: true, owned: [], backup: ["p-glue"] };
    if (path === "/api/print-agent/jobs") return b.peek ? { jobs: [], backup: 1 } : { job: null, wait: 60 };
    return { ok: true };
  });
  const m = startModule({ backup: false, peekMs: 15000 }, tmp("print-nobackup"));
  try {
    m.child.send({ t: "token", token: "tok-n", site: s.url });
    await wait(() => m.states.some((x) => x.state === "watching"));
    assert.ok(s.calls.filter((c) => c.path === "/api/print-agent/jobs").every((c) => c.body.peek === true));
  } finally {
    await m.stop();
    await s.close();
  }
});
