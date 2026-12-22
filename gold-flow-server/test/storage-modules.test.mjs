// Stage 10: the BUNDLED `cache` and `files` modules under the real supervisor, with a stand-in site on 127.0.0.1 (no real site is ever
// reached). Checks what a server really runs: watch by default and nothing downloaded, live downloads and exports, no data folder is an
// error and not a crash, the token never reaches a log, and every line in the logs went through the redaction.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createLogger } from "../app/src/log.mjs";
import { createSupervisor } from "../app/src/supervisor.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = mkdtempSync(join(tmpdir(), "gf-s10-dist-"));
const built = spawnSync(process.execPath, [join(root, "app", "build.mjs"), dist], { encoding: "utf8" });
if (built.status !== 0) throw new Error(built.stderr);
const TOKEN = "gfs_" + "A1b2C3d4".repeat(8) + ".sig";

async function site() {
  const seen = [];
  const server = createServer((req, res) => {
    seen.push({ url: req.url, auth: req.headers.authorization, method: req.method });
    const url = new URL(req.url, "http://x");
    res.setHeader("content-type", "application/json");
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return res.writeHead(401).end("{}");
    if (url.searchParams.get("path")) return res.writeHead(200, { "content-type": "image/png" }).end("PNGDATA");
    if (url.searchParams.get("export")) return res.end(JSON.stringify({ ok: true, items: [{ id: "x1" }], cursor: null, skipped: [] }));
    res.end(JSON.stringify({ ok: true, items: [{ pathname: "plants/p1/pod/a.png", size: 7, uploadedAt: "2026-12-01T00:00:00.000Z" }], cursor: null }));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { seen, url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}

async function run(t, modules, { data, site: st, waitFor }) {
  const logs = mkdtempSync(join(tmpdir(), "gf-s10-logs-"));
  const states = {};
  const sup = createSupervisor({
    modules: modules.map(([name, settings]) => ({ name, file: join(dist, "modules", `${name}.mjs`), settings })),
    log: createLogger({ dir: logs, source: "core" }),
    onState: (n, s) => (states[n] = s),
    baseEnv: { ...process.env, GF_DATA_DIR: data },
  });
  t.after(() => sup.stop());
  sup.start();
  if (st) sup.setToken({ t: "token", token: TOKEN, site: st.url });
  for (let i = 0; i < 300 && !waitFor(states); i++) await new Promise((r) => setTimeout(r, 25));
  // the states while the modules are up (after a stop they all read "stopped")
  const snapshot = JSON.parse(JSON.stringify(states));
  await sup.stop();
  const logged = readdirSync(logs).map((f) => readFileSync(join(logs, f), "utf8")).join("");
  return { states: snapshot, logged };
}

const dataRoot = () => {
  const d = mkdtempSync(join(tmpdir(), "gf-s10-data-"));
  return { d, dir: join(d, "keep") };
};

test("files in watch (the default) counts what the site holds and downloads nothing; the token goes nowhere but the Authorization header", async (t) => {
  const s = await site();
  t.after(s.close);
  const { d, dir } = dataRoot();
  const r = await run(t, [["files", { dataDir: dir }]], { data: d, site: s, waitFor: (st) => st.files?.remoteFiles === 1 });
  assert.equal(r.states.files.state, "watch");
  assert.equal(r.states.files.mode, "watch");
  assert.equal(r.states.files.remoteFiles, 1);
  assert.equal(r.states.files.remoteBytes, 7);
  assert.ok(s.seen.length > 0 && s.seen.every((q) => q.method === "GET" && !/path=|export=/.test(q.url)), JSON.stringify(s.seen));
  assert.ok(!existsSync(join(dir, "exports")) && !existsSync(join(dir, "files", "plants")));
  assert.ok(!r.logged.includes(TOKEN) && !JSON.stringify(r.states).includes(TOKEN) && !r.logged.includes("A1b2C3d4A1b2"));
  assert.match(r.logged, /FILES_PLAN/);
});

test("files in live downloads the file and makes the day's export, then reports files, bytes, last sync and the export day", async (t) => {
  const s = await site();
  t.after(s.close);
  const { d, dir } = dataRoot();
  const r = await run(t, [["files", { dataDir: dir, mode: "live", exportHour: 0 }]], { data: d, site: s, waitFor: (st) => !!st.files?.exportDay });
  assert.equal(r.states.files.state, "running", JSON.stringify(r.states.files));
  assert.equal(r.states.files.files, 1);
  assert.equal(r.states.files.bytes, 7);
  assert.ok(r.states.files.lastSyncAt);
  assert.match(r.states.files.exportDay, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(readFileSync(join(dir, "files", "plants", "p1", "pod", "a.png"), "utf8"), "PNGDATA");
  assert.ok(existsSync(join(dir, "exports", r.states.files.exportDay, "manifest.json")));
  assert.ok(s.seen.every((q) => q.method === "GET"));
  assert.ok(!r.logged.includes(TOKEN));
});

test("without a data folder both modules report an error and stay up (no crash loop)", async (t) => {
  const d = mkdtempSync(join(tmpdir(), "gf-s10-empty-"));
  const r = await run(t, [["files", {}], ["cache", {}]], { data: d, waitFor: (st) => st.files?.state === "error" && st.cache?.state === "error" });
  assert.match(r.states.files.why, /no data folder/);
  assert.match(r.states.cache.why, /no data folder/);
  assert.ok(!/restarting/.test(JSON.stringify(r.states)));
});

test("cache keeps its own share under the data folder and reports items, bytes and its cap; 10 GB on a main server, 1 GB otherwise", async (t) => {
  const { d, dir } = dataRoot();
  mkdirSync(join(d, "config"), { recursive: true });
  writeFileSync(join(d, "config", "core.json"), JSON.stringify({ roles: ["main"], modules: ["cache"], dataDir: dir, dataCapGb: 100 }));
  const r = await run(t, [["cache", {}]], { data: d, waitFor: (st) => st.cache?.state === "running" });
  assert.equal(r.states.cache.capBytes, 10 * 1024 ** 3);
  assert.equal(r.states.cache.files, 0);
  assert.ok(existsSync(join(dir, "cache")));
  const { d: d2, dir: dir2 } = dataRoot();
  mkdirSync(join(d2, "config"), { recursive: true });
  writeFileSync(join(d2, "config", "core.json"), JSON.stringify({ roles: ["print"], modules: ["cache"], dataDir: dir2 }));
  const r2 = await run(t, [["cache", {}]], { data: d2, waitFor: (st) => st.cache?.state === "running" });
  assert.equal(r2.states.cache.capBytes, 1024 ** 3);
});

test("the two modules are compiled in, nothing native, and the bundle holds no PowerShell or icacls", () => {
  for (const name of ["cache", "files"]) {
    const text = readFileSync(join(dist, "modules", `${name}.mjs`), "utf8");
    assert.ok(!/powershell|icacls|\.ps1|child_process/i.test(text), name);
  }
  assert.ok(existsSync(join(dist, "modules", "files.mjs")) && existsSync(join(dist, "modules", "cache.mjs")));
});
