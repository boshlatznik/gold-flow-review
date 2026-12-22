// Stage 13: the Hashavshevet connector's discovery (docs/specs/gold-flow-server.md §4, §10), read only. These tests hold it to that:
// names, sizes and dates only; nothing opened, nothing written outside its own folder; no program, socket or SQL; never in the main
// service. The Windows side (registry, services) is the C# host's and is tested there (host/tests/ErpTests.cs).
import assert from "node:assert/strict";
import { fork, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { compareWithScan, discover, fileFacts, listFolder, summary } from "../app/src/erp-hashavshevet/discover.mjs";
import { chooseModules, ERP_MODULES, MODULES, serviceOf } from "../app/src/modules.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = (p) => readFileSync(join(root, p), "utf8");

/** a Hashavshevet-like tree: Hash7 with the main program and a deep folder, and the interface folder with a file */
function tree() {
  const t = mkdtempSync(join(tmpdir(), "gf-erp-"));
  mkdirSync(join(t, "Hash7", "a", "b", "c"), { recursive: true });
  writeFileSync(join(t, "Hash7", "Has.exe"), Buffer.alloc(1234, 1));
  writeFileSync(join(t, "Hash7", "a", "one.dat"), "secret contents that must never be read");
  writeFileSync(join(t, "Hash7", "a", "b", "too-deep.dat"), "x");
  mkdirSync(join(t, "rep", "goldflow"), { recursive: true });
  writeFileSync(join(t, "import.bat"), "@echo off");
  const old = new Date("2026-11-23T15:30:15Z");
  utimesSync(join(t, "Hash7", "Has.exe"), old, old);
  return t;
}

const snapshot = (dir) => {
  const out = {};
  const walk = (d) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      const st = statSync(p);
      if (st.isDirectory()) walk(p);
      else out[p] = `${st.size}:${st.mtimeMs}:${readFileSync(p).toString("base64")}`;
    }
  };
  walk(dir);
  return out;
};

test("a folder: only relative names, sizes and dates, two levels down, and nothing in it changes", () => {
  const t = tree();
  const before = snapshot(t);
  const r = listFolder(join(t, "Hash7"));
  assert.equal(r.exists, true);
  const paths = r.files.map((f) => f.path).sort();
  assert.deepEqual(paths, ["Has.exe", "a\\one.dat"], "depth 2: the file three levels down is not listed");
  const exe = r.files.find((f) => f.path === "Has.exe");
  assert.deepEqual(exe, { path: "Has.exe", size: 1234, modified: "2026-11-23T15:30:15" });
  assert.ok(!JSON.stringify(r).includes("secret contents"), "a file's contents are never read");
  assert.deepEqual(snapshot(t), before, "nothing was written, touched or removed");
  assert.deepEqual(listFolder(join(t, "nope")), { folder: join(t, "nope"), exists: false, files: [], dirs: 0, truncated: false });
});

test("a folder's limits hold, and a link is listed, never followed", () => {
  const t = tree();
  for (let i = 0; i < 12; i++) writeFileSync(join(t, "rep", `f${i}.txt`), "x");
  const r = listFolder(join(t, "rep"), undefined, { entries: 5, depth: 2 });
  assert.equal(r.files.length, 5);
  assert.equal(r.truncated, true);
  try {
    symlinkSync(join(t, "Hash7"), join(t, "rep", "goldflow", "link"));
  } catch {
    return; // a computer that cannot make links (Windows without the right): nothing to check
  }
  const l = listFolder(join(t, "rep", "goldflow"));
  assert.deepEqual(l.files.map((f) => [f.path, f.link === true]), [["link", true]]);
  assert.ok(!l.files.some((f) => f.path.includes("Has.exe")), "the link's target is not walked");
});

test("discovery: the host's Windows facts, every folder they name, the interface folder and the import file", () => {
  const t = tree();
  const facts = {
    installed: true,
    sqlRunning: true,
    registryKeys: ["HKLM\\SOFTWARE\\WOW6432Node\\Wizsoft"],
    registryPaths: [{ name: "InstallDir", path: join(t, "Hash7") }],
    products: [{ name: "חשבשבת", version: "2.0.25.4", publisher: "Wizsoft", location: join(t, "Hash7") }],
    mainExe: { path: join(t, "Hash7", "Has.exe"), size: 1234, modified: "2026-11-23T15:30:15", version: "2.0.25.4" },
    sql: [{ name: "ACME", service: "MSSQL$ACME", state: "Running" }],
    roots: [join(t, "Hash7"), join(t, "missing")],
    errors: [],
  };
  const report = discover({ facts, interfaceDir: join(t, "rep", "goldflow"), importFile: join(t, "import.bat") }, undefined, () => new Date("2026-12-07T10:00:00Z"));
  assert.equal(report.part, "discovery");
  assert.equal(report.folders.length, 2);
  assert.equal(report.interfaceDir.exists, true);
  assert.equal(report.interfaceDir.dir, true);
  assert.equal(report.importFile.size, 9);
  const s = summary(report);
  assert.deepEqual(s, {
    at: "2026-12-07T10:00:00.000Z",
    installed: true,
    products: ["חשבשבת 2.0.25.4"],
    mainExe: { version: "2.0.25.4", modified: "2026-11-23T15:30:15" },
    sql: ["ACME=Running"],
    folders: [join(t, "Hash7")],
    files: 2,
    interfaceDir: true,
    importFile: true,
    errors: 0,
  });
  assert.deepEqual(fileFacts(join(t, "none")), { path: join(t, "none"), exists: false, error: undefined });
  // no facts (the host could not read Windows): an empty, honest report, not a crash
  const empty = discover({});
  assert.equal(empty.installed, false);
  assert.deepEqual(empty.folders, []);
});

test("parity with the old read-only scan: its programs and SQL instances must be found again; a folder only it saw is information", () => {
  const report = {
    folders: [{ folder: "C:\\Hash7", exists: true, files: [] }, { folder: "C:\\hash", exists: true, files: [] }],
    products: [{ name: "חשבשבת", version: "2.0.25.4" }],
    sql: [{ name: "ACME", state: "Running" }],
  };
  const scan = {
    at: "2026-10-29T09:00:00",
    folders: [{ folder: "C:\\Hash7\\" }, { folder: "C:\\Program Files (x86)\\Wizsoft" }],
    installed: [{ name: "חשבשבת", version: "2.0.25.4", publisher: "Wizsoft" }, { name: "Microsoft SQL Server 2014", version: "12.0", publisher: "Microsoft" }],
    sql: [{ server: "localhost\\ACME" }],
  };
  const p = compareWithScan(report, scan);
  assert.equal(p.compared, true);
  assert.equal(p.scanAt, "2026-10-29T09:00:00");
  assert.deepEqual(p.folders, { same: 1, onlyOld: ["c:\\program files (x86)\\wizsoft"], onlyNew: ["c:\\hash"] });
  assert.deepEqual(p.products, { same: 1, onlyOld: [], onlyNew: [] }, "SQL Server's own entry is not a Hashavshevet program");
  assert.deepEqual(p.sql, { same: 1, onlyOld: [], onlyNew: [] });
  assert.equal(p.match, true);
  assert.equal(compareWithScan({ ...report, sql: [] }, scan).match, false, "an instance the old scan saw and this one did not");
  assert.deepEqual(compareWithScan(report, null), { compared: false });
});

test("read only by construction: discovery and the module use no program, socket or SQL driver, and write nothing outside their folder", () => {
  const d = src("app/src/erp-hashavshevet/discover.mjs");
  const imports = [...d.matchAll(/^import .* from "([^"]+)";$/gm)].map((m) => m[0]);
  assert.deepEqual(imports, ['import { lstatSync, readdirSync } from "node:fs";', 'import { join } from "node:path";'], "only reads of the file system");
  const code = d.replace(/^\s*\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
  assert.ok(!/\b(writeFile|appendFile|open|openSync|readFile|readFileSync|createReadStream|createWriteStream|rm|rmSync|unlink|rename|mkdir|copyFile|chmod|utimes|truncate)\b/.test(code), "no fs call but names and dates");
  const m = src("app/src/modules/erp-hashavshevet.mjs");
  for (const re of [/child_process/, /node:net|node:dgram|node:tls/, /\b(tedious|mssql|odbc)\b/i, /Masofon|hash-sync|IMOVEIN|HESHIN|ITEMIN|\.prm\b/i])
    assert.ok(!re.test(m) && !re.test(d), `neither file uses ${re.source}`);
  assert.ok(!/siteFetch|fetch\(/.test(d), "discovery never calls the site");
  // stage 14: the module calls the site only for the queries' parity, and SQL only through the host (sqlQuery), never a driver
  assert.deepEqual([...m.matchAll(/siteFetch\(([^,)]+)/g)].map((x) => x[1]), ["path"], "one siteFetch, in call()");
  assert.match(src("app/src/erp-hashavshevet/watch.mjs"), /export const WATCH_PATH = "\/api\/server\/hash-query\/watch";/, "to the parity endpoint only");
  assert.match(m, /writeConfig\(join\(dir, "discovery\.json"\)/, "it writes one file, in its own folder (GF_DATA_DIR)");
  assert.equal((m.match(/writeConfig\(/g) ?? []).length, 1);
});

test("the ERP module runs only in the GoldFlowErp service, and that service runs nothing else", () => {
  assert.ok(MODULES.includes("erp-hashavshevet"));
  assert.deepEqual(ERP_MODULES, ["erp-hashavshevet"]);
  const cfg = { roles: ["main", "erp"], modules: ["heartbeat", "erp-hashavshevet", "whatsapp"], settings: { "erp-hashavshevet": { parts: ["discovery"] } } };
  const main = chooseModules(cfg, "main");
  assert.deepEqual(main.run.map((r) => r.name), ["heartbeat", "whatsapp"]);
  assert.deepEqual(main.elsewhere, ["erp-hashavshevet"]);
  const erp = chooseModules(cfg, "erp");
  assert.deepEqual(erp.run, [{ name: "erp-hashavshevet", settings: { parts: ["discovery"] } }]);
  assert.deepEqual(erp.elsewhere, ["heartbeat", "whatsapp"]);
  assert.deepEqual(chooseModules(cfg).run.map((r) => r.name), ["heartbeat", "whatsapp"], "no service named: the main one");
  assert.equal(serviceOf({ GF_SERVICE: "erp" }), "erp");
  for (const v of [undefined, "", "main", "ERP", "erp "]) assert.equal(serviceOf({ GF_SERVICE: v }), "main", String(v));
});

test("the built module: reports its discovery at start, writes discovery.json in its own folder only, compares with the old scan", async () => {
  // the real bundle, built here (the Linux CI job has no app/dist)
  const dist = mkdtempSync(join(tmpdir(), "gf-erp-dist-"));
  const built = spawnSync(process.execPath, [join(root, "app", "build.mjs"), dist], { encoding: "utf8" });
  assert.equal(built.status, 0, built.stderr);
  const bundle = join(dist, "modules", "erp-hashavshevet.mjs");
  const t = tree();
  const data = mkdtempSync(join(tmpdir(), "gf-erp-data-"));
  writeFileSync(join(data, "hash-scan.json"), `\uFEFF${JSON.stringify({ at: "2026-10-29T09:00:00", folders: [{ folder: join(t, "Hash7") }], installed: [], sql: [] })}`);
  const before = snapshot(t);
  const settings = { parts: ["discovery"], everyHours: 6, interfaceDir: join(t, "rep", "goldflow"), importFile: join(t, "import.bat"), facts: { installed: true, sqlRunning: false, roots: [join(t, "Hash7")], products: [], sql: [] } };
  const child = fork(bundle, [], { env: { GF_DATA_DIR: data, GF_SETTINGS: JSON.stringify(settings), PATH: process.env.PATH }, stdio: ["ignore", "pipe", "pipe", "ipc"], execArgv: [] });
  const state = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("no state in 10 s")), 10000);
    child.on("message", (m) => {
      if (m?.t === "state" && m.state?.state === "running") {
        clearTimeout(timer);
        resolve(m.state);
      }
    });
    child.on("exit", (code) => reject(new Error(`exited ${code}`)));
  });
  child.kill();
  assert.deepEqual(state.parts, ["discovery"]);
  assert.equal(state.discovery.installed, true);
  assert.equal(state.discovery.files, 2);
  assert.equal(state.discovery.interfaceDir, true);
  assert.equal(state.parity.compared, true);
  assert.deepEqual(state.parity.folders, { same: 1, onlyOld: [], onlyNew: [] });
  assert.deepEqual(readdirSync(data).sort(), ["discovery.json", "hash-scan.json"], "one file written, in its own folder");
  const written = readFileSync(join(data, "discovery.json"));
  assert.notEqual(written[0], 0xef, "without a BOM");
  assert.equal(JSON.parse(written.toString("utf8")).folders[0].files.length, 2);
  assert.deepEqual(snapshot(t), before, "Hashavshevet's folders are as they were");
});
