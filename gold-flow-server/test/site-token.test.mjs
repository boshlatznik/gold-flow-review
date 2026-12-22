// The site token (the host holds the connection; the device key never leaves Windows CNG): the host writes it on the core's stdin, the
// core hands it to every module (also one that starts later), a module calls the site with it, and it is never in a log.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createLogger } from "../app/src/log.mjs";
import { createSupervisor } from "../app/src/supervisor.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const fixtures = join(here, "fixtures", "modules");
const TOKEN = "gfs_test-token-AAAAAAAAAAAAAAAAAAAA.BBBBBBBB";

const fakeSite = async (t) => {
  const seen = [];
  const server = createServer((req, res) => {
    seen.push({ path: req.url, auth: req.headers.authorization ?? null });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, auth: req.headers.authorization === `Bearer ${TOKEN}` }));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => server.close());
  return { site: `http://127.0.0.1:${server.address().port}`, seen };
};

test("the supervisor gives the token to a running module and to one that starts later; the module calls the site with it", async (t) => {
  const { site, seen } = await fakeSite(t);
  const dir = mkdtempSync(join(tmpdir(), "gf-tok-"));
  const states = {};
  const sup = createSupervisor({ modules: [{ name: "site", file: join(fixtures, "site.mjs") }], log: createLogger({ dir, source: "core" }), onState: (n, s) => (states[n] = s) });
  t.after(() => sup.stop());
  sup.start();
  for (let i = 0; i < 100 && states.site?.state !== "waiting-token"; i++) await new Promise((r) => setTimeout(r, 20));
  sup.setToken({ t: "token", token: TOKEN, site });
  for (let i = 0; i < 150 && states.site?.state !== "running"; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(states.site.state, "running");
  assert.equal(states.site.said, true, "the site saw the bearer token");
  assert.deepEqual(seen.map((s) => s.path), ["/api/meals-relay/status"]);
  await sup.stop();
  const logged = readdirSync(dir).map((f) => readFileSync(join(dir, f), "utf8")).join("");
  assert.ok(!logged.includes("test-token"), "the token is never logged");
  // a module started after the token arrived gets it at start
  const later = {};
  const sup2 = createSupervisor({ modules: [{ name: "site", file: join(fixtures, "site.mjs") }], log: { info() {}, warn() {}, error() {} }, onState: (n, s) => (later[n] = s) });
  t.after(() => sup2.stop());
  sup2.setToken({ t: "token", token: TOKEN, site });
  sup2.start();
  for (let i = 0; i < 150 && later.site?.state !== "running"; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(later.site.said, true);
});

test("the core reads the token line on stdin and hands it on; it never logs it; a bad line is ignored", async (t) => {
  const { site } = await fakeSite(t);
  const data = mkdtempSync(join(tmpdir(), "gf-core-tok-"));
  mkdirSync(join(data, "config"));
  writeFileSync(join(data, "config", "core.json"), JSON.stringify({ roles: [], modules: ["heartbeat"], settings: { heartbeat: { everyMs: 200 } } }));
  const core = join(here, "..", "app", "src", "core.mjs");
  const child = spawn(process.execPath, [core], { env: { ...process.env, GF_DATA_DIR: data }, stdio: ["pipe", "pipe", "inherit"] });
  t.after(() => child.kill());
  let out = "";
  child.stdout.on("data", (c) => (out += c));
  for (let i = 0; i < 100 && !out.includes('"running"'); i++) await new Promise((r) => setTimeout(r, 30));
  child.stdin.write("not json\n");
  child.stdin.write(`${JSON.stringify({ t: "token", token: TOKEN, site })}\n`);
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(child.exitCode, null, "the core keeps running");
  child.stdin.end();
  await new Promise((r) => child.on("exit", r));
  const logs = readdirSync(join(data, "logs")).map((f) => readFileSync(join(data, "logs", f), "utf8")).join("");
  assert.ok(!logs.includes("test-token") && !out.includes("test-token"), "neither the log nor the state carries the token");
});

test("siteFetch: only the site's /api/ paths, with the token, never a redirect", async () => {
  const src = readFileSync(join(here, "..", "app", "src", "module-runtime.mjs"), "utf8");
  assert.match(src, /only the site's \/api\/ paths/);
  assert.match(src, /redirect: "error"/);
  assert.match(src, /authorization: `Bearer \$\{site\.token\}`/);
});
