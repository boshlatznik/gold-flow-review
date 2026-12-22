// Who does each single duty (the owner 16.12.2026: "תוכנת השרת היא גיבוי אמיתי"): the beat to the site (app/src/duty.mjs) and what the
// modules do with the answer. The Lumen read and the site-down monitor run on one server at a time; the other one stands by and takes
// over when the site moves the duty to it. A server whose WhatsApp module is in watch gets its own standby worker from the site.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { beatBody, createDuty, dutyOf, readyOf } from "../app/src/duty.mjs";
import { createLogger } from "../app/src/log.mjs";
import { createSupervisor } from "../app/src/supervisor.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const tmp = (p) => mkdtempSync(join(tmpdir(), `gf-${p}-`));
const KEY = `gfw_${"cd".repeat(24)}`;
const quiet = { info() {}, warn() {} };

test("ready: a running module can do its duty; the monitor only live with a topic; a Lumen module that found no clock cannot", () => {
  assert.deepEqual(readyOf({}), { lumen: false, monitor: false });
  assert.deepEqual(readyOf({ lumen: { state: "standby" }, monitor: { state: "watching", live: true } }), { lumen: true, monitor: true });
  assert.deepEqual(readyOf({ lumen: { state: "no-clock" }, monitor: { state: "watching", live: false } }), { lumen: false, monitor: false }, "a monitor in watch sends nothing: not a holder");
  assert.deepEqual(readyOf({ lumen: { state: "restarting" }, monitor: { state: "waiting-topic", live: true } }), { lumen: false, monitor: false });
  const b = beatBody({ version: "0.28.0", states: { lumen: { state: "live", lastPassAt: "2026-12-16T10:00:00.000Z" }, monitor: { state: "watching", live: true, heldCheckAt: "x" }, whatsapp: { state: "watch" } }, waKeyGiven: false });
  assert.deepEqual(b, { version: "0.28.0", ready: { lumen: true, monitor: true }, did: { lumen: "2026-12-16T10:00:00.000Z" }, wantWaKey: true });
  assert.equal(beatBody({ version: "0.28.0", states: { whatsapp: { state: "watch" } }, waKeyGiven: true }).wantWaKey, false, "asked once per run");
  assert.equal(beatBody({ version: "0.28.0", states: { whatsapp: { state: "connected" } }, waKeyGiven: false }).wantWaKey, false, "a live module has its key");
  const d = dutyOf({ active: ["lumen", "root"], peers: [{ computer: "MAIN", ip: "10.20.30.9", holds: ["monitor", "x"] }, { computer: "B", ip: "evil.example" }], drill: { until: "2026-12-19T19:06:00Z", off: true } }, 0);
  assert.deepEqual(d.active, ["lumen"]);
  assert.deepEqual(d.peers, [{ computer: "MAIN", ip: "10.20.30.9", holds: ["monitor"] }, { computer: "B", ip: "", holds: [] }]);
  assert.deepEqual(d.drill, { until: "2026-12-19T19:06:00Z", off: true });
});

test("the beat: what the site answers reaches the modules; the topic and the key go to their module alone; kept on disk; an old site = unknown; the site down keeps the last answer", async () => {
  const dir = tmp("duty");
  let answer = { status: 200, body: { ok: true, active: ["lumen", "monitor"], every: 30, peers: [{ computer: "MAIN", ip: "10.20.30.9", holds: [] }], drill: null, monitor: { topic: "goldflow-abcdef123456" }, whatsapp: { key: KEY, workerId: "gfs-abc123def456" } } };
  const calls = [];
  const fetchFn = async (url, init) => {
    calls.push({ url, auth: init.headers.authorization, body: JSON.parse(init.body) });
    if (answer === "throw") throw new Error("ECONNRESET");
    return new Response(JSON.stringify(answer.body), { status: answer.status });
  };
  const duties = [];
  const secrets = [];
  let now = Date.parse("2026-12-16T10:00:00Z");
  const states = { lumen: { state: "live" }, monitor: { state: "watching", live: true }, whatsapp: { state: "watch" } };
  const d = createDuty({ fetchFn, dir, version: "0.28.0", states: () => states, onDuty: (m) => duties.push(m), onSecret: (m) => secrets.push(m), log: quiet, now: () => now, timers: { setTimeout: () => 0, clearTimeout() {} } });
  assert.equal((await d.load()).mode, "unknown", "nothing kept yet: every module works as before");
  d.setToken({ t: "token", token: "gfs_a.b", site: "https://site.example/" });
  for (let i = 0; i < 50 && duties.length === 0; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(calls[0].url, "https://site.example/api/server/beat");
  assert.equal(calls[0].auth, "Bearer gfs_a.b");
  assert.equal(calls[0].body.wantWaKey, true);
  assert.deepEqual(duties.at(-1).active, ["lumen", "monitor"]);
  assert.equal(duties.at(-1).mode, "site");
  assert.ok(!JSON.stringify(duties).includes("goldflow-abcdef") && !JSON.stringify(duties).includes(KEY), "no secret in what every module gets");
  assert.deepEqual(secrets.map((s) => [s.module, s.name, s.value.issued]), [["monitor", "monitor", "site"], ["whatsapp", "whatsapp", "site"]]);
  assert.equal(secrets[1].value.workerId, "gfs-abc123def456");
  assert.equal(secrets[1].value.site, "https://site.example");
  const kept = JSON.parse(readFileSync(join(dir, "last.json"), "utf8"));
  assert.deepEqual(kept.active, ["lumen", "monitor"]);
  assert.ok(!JSON.stringify(kept).includes(KEY) && !JSON.stringify(kept).includes("goldflow-abcdef"), "no secret on disk");

  // the same answer again: no new message to the modules, no second key request, the same topic not given twice
  answer = { status: 200, body: { ...answer.body, whatsapp: undefined } };
  await d.beat();
  assert.equal(calls.at(-1).body.wantWaKey, false);
  assert.equal(duties.length, 1);
  assert.equal(secrets.length, 2);

  // MAIN took over: this one holds nothing
  answer = { status: 200, body: { ...answer.body, active: [] } };
  await d.beat();
  assert.deepEqual(duties.at(-1).active, []);

  // the site does not answer: the last answer stands, with since when
  answer = "throw";
  now += 60_000;
  await d.beat();
  assert.deepEqual(duties.at(-1).active, []);
  assert.equal(duties.at(-1).siteDownSince, new Date(now).toISOString());
  const n = duties.length;
  now += 60_000;
  await d.beat();
  assert.equal(duties.length, n, "still down: nothing new");

  // a restart while the site is down keeps the kept holder
  const again = createDuty({ fetchFn, dir, version: "0.28.0", states: () => states, onDuty() {}, onSecret() {}, log: quiet, now: () => now });
  const loaded = await again.load();
  assert.equal(loaded.mode, "site");
  assert.deepEqual(loaded.active, []);

  // an older site (the beat is not known): every module works as before
  answer = { status: 404, body: { ok: false, error: "unknown action" } };
  await d.beat();
  assert.equal(duties.at(-1).mode, "unknown");
  d.stop();
});

const build = () => {
  const dist = tmp("ddist");
  const built = spawnSync(process.execPath, [join(root, "app", "build.mjs"), dist], { encoding: "utf8" });
  assert.equal(built.status, 0, built.stderr);
  return dist;
};

test("the modules: Lumen stands by while the other server holds it; the WhatsApp module in watch goes live with the site's own key; the monitor goes live with the site's topic", async (t) => {
  const dist = build();
  const data = tmp("dmod");
  const logs = tmp("dlogs");
  const states = [];
  const sup = createSupervisor({
    modules: [
      { name: "lumen", file: join(dist, "modules", "lumen.mjs"), settings: { host: "127.0.0.1" } },
      { name: "whatsapp", file: join(dist, "modules", "whatsapp.mjs"), settings: { connect: false } },
      { name: "monitor", file: join(dist, "modules", "monitor.mjs"), settings: {} },
    ],
    log: createLogger({ dir: logs, source: "core" }),
    onState: (n, s) => states.push([n, s]),
    baseEnv: { ...process.env, GF_DATA_DIR: data },
  });
  t.after(() => sup.stop());
  sup.setDuty({ t: "duty", mode: "site", active: [], peers: [{ computer: "GOLD", ip: "", holds: ["lumen", "monitor"] }], drill: null, siteDownSince: null });
  sup.start();
  const of = (name) => states.filter(([n]) => n === name).map(([, s]) => s);
  const until = async (fn) => {
    for (let i = 0; i < 200 && !fn(); i++) await new Promise((r) => setTimeout(r, 25));
  };
  await until(() => of("whatsapp").some((s) => s.state === "watch"));
  sup.setToken({ t: "token", token: "gfs_x.y", site: "http://127.0.0.1:9" });
  sup.setSecret({ t: "secret", module: "whatsapp", name: "whatsapp", value: { key: KEY, site: "http://127.0.0.1:9", workerId: "gfs-abc123def456", issued: "site" } });
  sup.setSecret({ t: "secret", module: "monitor", name: "monitor", value: { topic: "goldflow-abcdef123456", issued: "site" } });
  await until(() => of("lumen").some((s) => s.state === "standby") && of("whatsapp").some((s) => s.state === "dry-run") && of("monitor").some((s) => s.live === true));
  assert.ok(of("lumen").some((s) => s.state === "standby"), JSON.stringify(of("lumen")));
  assert.ok(!of("lumen").some((s) => s.state === "error" || s.state === "live"), "a server that stands by never reads the clock");
  const wa = of("whatsapp").find((s) => s.state === "dry-run");
  assert.ok(wa, JSON.stringify(of("whatsapp")));
  assert.equal(wa.worker, "gfs-abc123def456", "its own worker, never GOLD SERVER's");
  const mon = of("monitor").find((s) => s.live === true);
  assert.equal(mon.mode, "live");
  assert.equal(mon.holds, false);
  await sup.stop();
  const logged = readdirSync(logs).map((f) => readFileSync(join(logs, f), "utf8")).join("");
  assert.ok(!logged.includes(KEY) && !logged.includes("goldflow-abcdef"), "neither the key nor the topic is logged");
});

test("a WhatsApp key the host did not seal and the site did not issue does not wake a module in watch", async (t) => {
  const dist = build();
  const states = [];
  const sup = createSupervisor({
    modules: [{ name: "whatsapp", file: join(dist, "modules", "whatsapp.mjs"), settings: { connect: false } }],
    log: createLogger({ dir: tmp("dlogs2"), source: "core" }),
    onState: (_n, s) => states.push(s.state),
    baseEnv: { ...process.env, GF_DATA_DIR: tmp("dmod2") },
  });
  t.after(() => sup.stop());
  sup.start();
  for (let i = 0; i < 150 && !states.includes("watch"); i++) await new Promise((r) => setTimeout(r, 20));
  sup.setSecret({ t: "secret", module: "whatsapp", name: "whatsapp", value: { key: KEY, site: "http://127.0.0.1:9" } });
  await new Promise((r) => setTimeout(r, 400));
  await sup.stop();
  assert.ok(!states.includes("dry-run") && !states.includes("waiting-key"), states.join(", "));
});
