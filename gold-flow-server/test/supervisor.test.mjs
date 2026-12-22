// The module supervisor (docs/specs/gold-flow-server.md §5, §12: "If a module fails, the other modules must keep running"): each
// module is its own Node child, restarted alone with a backoff from 10 s to 5 minutes. Real child processes here, short waits.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKOFF, createSupervisor, nextDelay } from "../app/src/supervisor.mjs";

const fixtures = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "modules");
const quiet = () => {
  const lines = [];
  const rec = (level) => (code, msg) => lines.push(`${level} ${code} ${msg}`);
  return { lines, info: rec("info"), warn: rec("warn"), error: rec("error") };
};
const fast = { firstMs: 40, maxMs: 160, stableMs: 10_000, stopMs: 2000 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test("the backoff is the spec's: 10 s, doubling, never over 5 minutes", () => {
  assert.equal(BACKOFF.firstMs, 10_000);
  assert.equal(BACKOFF.maxMs, 300_000);
  const seq = [BACKOFF.firstMs];
  while (seq.length < 8) seq.push(nextDelay(seq.at(-1)));
  assert.deepEqual(seq.map((ms) => ms / 1000), [10, 20, 40, 80, 160, 300, 300, 300]);
});

test("a module that crashes at start and one that throws at load are restarted alone; the healthy one keeps running untouched", async (t) => {
  const log = quiet();
  const states = [];
  const sup = createSupervisor({
    modules: [
      { name: "crash", file: join(fixtures, "crash.mjs") },
      { name: "ok", file: join(fixtures, "ok.mjs"), settings: { everyMs: 50, printer: "Zebra" } },
      { name: "throws", file: join(fixtures, "throws.mjs") },
    ],
    log,
    backoff: fast,
    onState: (name, s) => states.push({ name, ...s }),
    baseEnv: { ...process.env, GF_HOST_ONLY: "host secret" },
  });
  sup.start();
  t.after(() => sup.stop());
  await sleep(1500);
  const now = sup.states();
  assert.equal(now.ok.state, "running", JSON.stringify(now.ok));
  assert.equal(now.ok.restarts, 0, "the healthy module was never restarted");
  const okPid = states.find((s) => s.name === "ok" && s.pid)?.pid;
  assert.ok(okPid && alive(okPid), "the healthy module's process is the first one, still alive");
  for (const bad of ["crash", "throws"]) assert.ok(now[bad].restarts >= 3, `${bad} restarted ${now[bad].restarts} times`);
  // the waits grew: 40, 80, 160, 160 …
  const waits = states.filter((s) => s.name === "crash" && s.retryInMs).map((s) => s.retryInMs);
  assert.deepEqual(waits.slice(0, 4), [40, 80, 160, 160]);
  // the module's output is logged under its name
  assert.ok(log.lines.some((l) => /MODULE_OUTPUT crash: crash: going down/.test(l)), log.lines.join("\n"));
  // settings came through the environment, not the command line, and the host's own variables did not
  const first = states.find((s) => s.name === "ok" && s.settings);
  assert.deepEqual(first.settings, { everyMs: 50, printer: "Zebra" });
  assert.deepEqual(first.argv, []);
  assert.equal(first.hostVar, null);
  await sup.stop();
  await sleep(100);
  assert.ok(!alive(okPid), "stop ends the healthy module too");
  for (const name of ["ok", "crash", "throws"]) assert.equal(sup.states()[name].state, "stopped", name);
});

test("a module that cannot even be spawned is retried alone; the others start", async () => {
  const log = quiet();
  let calls = 0;
  const started = [];
  const spawn = (file) => {
    calls++;
    if (file.endsWith("broken")) throw new Error("EACCES");
    const child = Object.assign(new EventEmitter(), { pid: 4242, exitCode: null, signalCode: null, stdout: null, stderr: null, kill() {} });
    started.push(file);
    return child;
  };
  const sup = createSupervisor({ modules: [{ name: "broken", file: "broken" }, { name: "a", file: "a" }, { name: "b", file: "b" }], log, spawn, backoff: fast });
  sup.start();
  assert.deepEqual(started, ["a", "b"]);
  assert.equal(sup.states().broken.state, "restarting");
  assert.match(sup.states().broken.error, /could not start \(EACCES\)/);
  await sleep(60);
  assert.ok(calls >= 4, "broken was tried again");
  await sup.stop();
});

test("a module that ran long enough before failing starts again from the first wait", () => {
  let t = 0;
  const children = [];
  const spawn = () => {
    const c = Object.assign(new EventEmitter(), { pid: 1, exitCode: null, signalCode: null, stdout: null, stderr: null, kill() {} });
    children.push(c);
    return c;
  };
  const pending = [];
  const timers = { setTimeout: (fn, ms) => (pending.push({ fn, ms }), pending.length), clearTimeout: () => {} };
  const waits = [];
  const sup = createSupervisor({ modules: [{ name: "m", file: "m" }], log: quiet(), spawn, timers, now: () => t, onState: (_n, s) => s.state === "restarting" && waits.push(s.retryInMs) });
  sup.start();
  const failAfter = (ranMs) => {
    t += ranMs;
    children.at(-1).emit("exit", 1, null);
    t += pending.at(-1).ms;
    pending.at(-1).fn(); // the restart fires
  };
  failAfter(1000);
  failAfter(1000);
  failAfter(1000);
  failAfter(BACKOFF.stableMs); // a minute up, then a failure: back to the first wait
  failAfter(1000);
  assert.deepEqual(waits.map((ms) => ms / 1000), [10, 20, 40, 10, 20]);
  assert.equal(children.length, 6);
});

test("a state listener that throws does not take the supervisor down", async () => {
  const log = quiet();
  const sup = createSupervisor({ modules: [{ name: "ok", file: join(fixtures, "ok.mjs") }], log, backoff: fast, onState: () => { throw new Error("listener bug"); } });
  sup.start();
  await sleep(400);
  assert.ok(log.lines.some((l) => /STATE_LISTENER_FAILED ok: listener bug/.test(l)));
  assert.equal(sup.states().ok.restarts, 0);
  await sup.stop();
});

test("a module can bring its own launcher (later: another Windows account); the rest use the default, and supervision is the same", async () => {
  const log = quiet();
  const launched = [];
  const launcher = (file, env) => {
    launched.push({ file, module: env.GF_MODULE });
    throw new Error("account not configured");
  };
  const sup = createSupervisor({ modules: [{ name: "hash", file: "connector.mjs", spawn: launcher }, { name: "ok", file: join(fixtures, "ok.mjs") }], log, backoff: fast });
  sup.start();
  await sleep(400);
  assert.deepEqual(launched[0], { file: "connector.mjs", module: "hash" });
  assert.ok(launched.length >= 2, "its launcher is used again for the restart");
  assert.match(sup.states().hash.error, /account not configured/);
  assert.equal(sup.states().ok.state, "running");
  assert.equal(sup.states().ok.restarts, 0);
  await sup.stop();
});
