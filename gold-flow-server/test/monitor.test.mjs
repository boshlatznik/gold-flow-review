// The monitor module (stage 7): the old script's rules (public/monitor/gold-flow-monitor.ps1) as one pure function, the checks against a
// stand-in of the site, and the module's bundle in watch (sends nothing) and live (sends through ntfy once it has its topic).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createLogger } from "../app/src/log.mjs";
import { FAILURES_TO_ALERT, REPEAT_MINUTES, freshState, message, probeSite, readState, sendAlert, step } from "../app/src/monitor.mjs";
import { createSupervisor } from "../app/src/supervisor.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const tmp = (p) => mkdtempSync(join(tmpdir(), `gf-${p}-`));
const T0 = new Date("2026-12-07T10:00:00Z");
const at = (min) => new Date(T0.getTime() + min * 60_000);
const down = { ok: false, why: "האתר לא עונה" };
const up = { ok: true, why: "" };

test("the old script's rules: two failures in a row alert once, again every 30 minutes, and 'back' says how long it was down", () => {
  assert.equal(FAILURES_TO_ALERT, 2);
  assert.equal(REPEAT_MINUTES, 30);
  let s = freshState();
  let r = step(s, down, true, at(0));
  assert.deepEqual(r.actions, [], "one failure: no alert");
  r = step(r.state, down, true, at(2));
  assert.deepEqual(r.actions.map((a) => a.type), ["down"]);
  assert.equal(r.actions[0].since, at(0).toISOString());
  r = step(r.state, down, true, at(4));
  assert.deepEqual(r.actions, [], "not again at once");
  r = step(r.state, down, true, at(32));
  assert.deepEqual(r.actions.map((a) => a.type), ["repeat"]);
  r = step(r.state, up, true, at(40));
  assert.deepEqual(r.actions.map((a) => [a.type, a.minutes]), [["recovered", 40]]);
  assert.deepEqual(r.state, freshState());
});

test("a blip that never reached an alert says so in the log and sends nothing; no internet in the plant sends nothing and is not counted", () => {
  let r = step(freshState(), down, true, at(0));
  r = step(r.state, up, true, at(2));
  assert.deepEqual(r.actions, []);
  assert.match(r.note, /no alert was needed/);
  const noNet = step(freshState(), down, false, at(0));
  assert.equal(noNet.state.failures, 0);
  assert.match(noNet.note, /no internet/);
  assert.deepEqual(noNet.actions, []);
});

test("a stored state that is missing or damaged is the fresh one", () => {
  assert.deepEqual(readState(null), freshState());
  assert.deepEqual(readState({ failures: -3, downSince: "garbage", alerted: "yes" }), freshState());
  assert.deepEqual(readState({ failures: 3, downSince: at(0).toISOString(), lastAlert: at(2).toISOString(), alerted: true }).failures, 3);
});

test("the check: ok, a 503 with the database's error, another error code, a site that does not answer, a redirect", async (t) => {
  let mode = "ok";
  const srv = createServer((req, res) => {
    if (mode === "ok") return void res.writeHead(200, { "content-type": "application/json" }).end('{"ok":true}');
    if (mode === "503") return void res.writeHead(503, { "content-type": "application/json" }).end('{"ok":false,"error":"timeout"}');
    if (mode === "500") return void res.writeHead(500).end("x");
    if (mode === "redirect") return void res.writeHead(302, { location: "http://127.0.0.1:9/" }).end();
    res.writeHead(200, { "content-type": "application/json" }).end('{"ok":false,"error":"x"}');
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  t.after(() => srv.close());
  const site = `http://127.0.0.1:${srv.address().port}`;
  assert.deepEqual(await probeSite(site), up);
  mode = "503";
  assert.match((await probeSite(site)).why, /המסד לא עונה \(timeout\)/);
  mode = "500";
  assert.match((await probeSite(site)).why, /שגיאה 500/);
  mode = "redirect";
  assert.equal((await probeSite(site)).ok, false, "a redirect is not followed");
  mode = "false";
  assert.equal((await probeSite(site)).ok, false);
  assert.equal((await probeSite("http://127.0.0.1:9")).why, "האתר לא עונה");
});

test("the phone messages are the old script's, and ntfy gets one JSON post", async () => {
  const m = message({ type: "down", why: "האתר לא עונה", since: at(0).toISOString() }, "https://site.example");
  assert.equal(m.title, "GOLD FLOW לא עונה");
  assert.equal(m.priority, 5);
  assert.equal(message({ type: "recovered", minutes: 7 }, "https://site.example").title, "GOLD FLOW חזר לעבוד");
  const got = [];
  const fake = async (url, init) => (got.push([String(url), JSON.parse(init.body)]), { ok: true });
  await sendAlert("topic-abcdef", m, fake);
  assert.equal(got[0][0], "https://ntfy.sh/");
  assert.equal(got[0][1].topic, "topic-abcdef");
  await assert.rejects(sendAlert("t", m, async () => ({ ok: false, status: 500 })), /500/);
});

const build = () => {
  const dist = tmp("mdist");
  const built = spawnSync(process.execPath, [join(root, "app", "build.mjs"), dist], { encoding: "utf8" });
  assert.equal(built.status, 0, built.stderr);
  return dist;
};

async function runModule(t, dist, settings, { secret, health = '{"ok":false,"error":"x"}', status = 503, wanted }) {
  const data = tmp("mon-data");
  const logs = tmp("mon-logs");
  const srv = createServer((_req, res) => res.writeHead(status, { "content-type": "application/json" }).end(health));
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const states = [];
  const sup = createSupervisor({ modules: [{ name: "monitor", file: join(dist, "modules", "monitor.mjs"), settings }], log: createLogger({ dir: logs, source: "core" }), onState: (_n, s) => states.push(s), baseEnv: { ...process.env, GF_DATA_DIR: data } });
  t.after(() => (sup.stop(), srv.close()));
  sup.start();
  for (let i = 0; i < 100 && !states.some((s) => s.state === "waiting-site" || s.state === "waiting-topic"); i++) await new Promise((r) => setTimeout(r, 25));
  if (secret) sup.setSecret({ t: "secret", module: "monitor", name: "monitor", value: secret });
  sup.setToken({ t: "token", token: "gfs_x.y", site: `http://127.0.0.1:${srv.address().port}`, expiresAt: Date.now() + 3600_000 });
  for (let i = 0; i < 200 && !states.some(wanted); i++) await new Promise((r) => setTimeout(r, 25));
  await sup.stop();
  srv.close();
  const logged = readdirSync(logs).map((f) => readFileSync(join(logs, f), "utf8")).join("");
  return { states, logged, data };
}

test("watch (the default): it checks the site and reports the check, sends nothing, and keeps its state without a BOM", async (t) => {
  const dist = build();
  const r = await runModule(t, dist, {}, { wanted: (s) => s.checks >= 1 });
  const s = r.states.find((x) => x.checks >= 1);
  assert.ok(s, JSON.stringify(r.states.slice(-2)));
  assert.equal(s.mode, "watch");
  assert.equal(s.up, false);
  assert.equal(s.sent, 0);
  assert.equal(readFileSync(join(r.data, "monitor", "state.json"))[0], 0x7b);
  assert.ok(JSON.parse(readFileSync(join(r.data, "monitor", "state.json"), "utf8")).failures >= 0);
});

test("live without its topic reports waiting-topic and never sends; a topic that is not a topic is refused", async (t) => {
  const dist = build();
  const r = await runModule(t, dist, { mode: "live" }, { wanted: (s) => s.state === "waiting-topic" && s.checks >= 1 });
  assert.ok(r.states.some((s) => s.state === "waiting-topic"));
  assert.ok(!r.states.some((s) => s.sent > 0));
  const bad = await runModule(t, dist, { mode: "live" }, { secret: { topic: "no spaces allowed!" }, wanted: (s) => s.state === "refused" });
  assert.ok(bad.states.some((s) => s.state === "refused"));
  assert.ok(!bad.logged.includes("no spaces allowed"));
});

test("a monitor module file is a plain bundle with no PowerShell, and the topic never reaches a log", () => {
  const src = readFileSync(join(root, "app", "src", "modules", "monitor.mjs"), "utf8");
  assert.ok(!/powershell/i.test(src));
  assert.ok(!/console\.\w+\([^)]*topic/.test(src), "the topic is never logged");
  writeFileSync(join(tmp("x"), "x"), "");
});
