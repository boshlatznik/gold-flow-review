// The whatsapp module (stage 6): host 1.2.3's code, bundled as it is, started only through the cutover. These run the BUNDLE (what a
// server runs), never connect to WhatsApp, and check: watch by default, the worker key only from the host and only to this module,
// never logged, a bad key refused, the cutover's dry run, and that the bundle is 1.2.3's code and not a copy that could drift.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createLogger } from "../app/src/log.mjs";
import { createSupervisor } from "../app/src/supervisor.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const repo = join(root, "..");
const dist = mkdtempSync(join(tmpdir(), "gf-wa-dist-"));
const built = spawnSync(process.execPath, [join(root, "app", "build.mjs"), dist], { encoding: "utf8" });
if (built.status !== 0) throw new Error(built.stderr);
const KEY = `gfw_${"ab".repeat(24)}`;

const run = async (t, settings, secret) => {
  const data = mkdtempSync(join(tmpdir(), "gf-wa-data-"));
  const logs = mkdtempSync(join(tmpdir(), "gf-wa-logs-"));
  const states = [];
  const sup = createSupervisor({
    modules: [{ name: "whatsapp", file: join(dist, "modules", "whatsapp.mjs"), settings }, { name: "heartbeat", file: join(dist, "modules", "heartbeat.mjs"), settings: { everyMs: 100 } }],
    log: createLogger({ dir: logs, source: "core" }),
    onState: (n, s) => states.push([n, s.state, s.why]),
    baseEnv: { ...process.env, GF_DATA_DIR: data },
  });
  t.after(() => sup.stop());
  sup.start();
  const wa = () => states.filter(([n]) => n === "whatsapp").map(([, s, why]) => (why ? `${s}: ${why}` : s));
  for (let i = 0; i < 150 && !wa().some((s) => s !== "starting"); i++) await new Promise((r) => setTimeout(r, 20));
  if (secret) {
    sup.setSecret({ t: "secret", module: "heartbeat", name: "whatsapp", value: { key: "gfw_wrong-module", site: "http://127.0.0.1:9" } });
    sup.setSecret({ t: "secret", module: "whatsapp", name: "whatsapp", value: secret });
    for (let i = 0; i < 200 && !wa().some((s) => /dry-run|refused|failed/.test(s)); i++) await new Promise((r) => setTimeout(r, 25));
  }
  await sup.stop();
  const logged = readdirSync(logs).map((f) => readFileSync(join(logs, f), "utf8")).join("");
  return { wa: wa(), logged, data };
};

test("watch by default: it reports watch and connects to nothing", async (t) => {
  const r = await run(t, {});
  assert.ok(r.wa.includes("watch"), r.wa.join(", "));
  assert.ok(!r.wa.some((s) => /connecting|waiting-key/.test(s)));
});

test("live waits for its key; the cutover's dry run goes all the way but the WhatsApp connection; the key is never logged", async (t) => {
  const r = await run(t, { mode: "live", connect: false, workerId: "gold-server" }, { key: KEY, site: "http://127.0.0.1:9" });
  assert.ok(r.wa.includes("waiting-key"), r.wa.join(", "));
  assert.ok(r.wa.some((s) => s.startsWith("dry-run")), r.wa.join(", "));
  assert.ok(!r.logged.includes(KEY) && !r.logged.includes("wrong-module"), "no key in the log");
});

test("a key that is not a worker key is refused, never used", async (t) => {
  const r = await run(t, { mode: "live", connect: false }, { key: "nhs_not-a-worker-key", site: "http://127.0.0.1:9" });
  assert.ok(r.wa.some((s) => s.startsWith("refused")), r.wa.join(", "));
});

test("the bundle is host 1.2.3's code (public/gold-host/whatsapp), not a copy; that folder is untouched by this stage", () => {
  const bundle = readFileSync(join(dist, "modules", "whatsapp.mjs"), "utf8");
  for (const marker of ["Store = class", '"GOLD FLOW meals"', "markOnlineOnConnect: false", "STUCK_MS"]) assert.ok(bundle.includes(marker), marker);
  const src = readFileSync(join(root, "app", "src", "modules", "whatsapp.mjs"), "utf8");
  assert.match(src, /import\("\.\.\/\.\.\/\.\.\/\.\.\/public\/gold-host\/whatsapp\/whatsapp\.mjs"\)/);
  assert.match(src, /import\("\.\.\/\.\.\/\.\.\/\.\.\/public\/gold-host\/whatsapp\/worker\.mjs"\)/);
  // the library has readMessages; our code and 1.2.3's never call it, and never go "online" (the phone keeps its notifications)
  for (const f of ["public/gold-host/whatsapp/whatsapp.mjs", "public/gold-host/whatsapp/worker.mjs", "gold-flow-server/app/src/modules/whatsapp.mjs"]) {
    const text = readFileSync(join(repo, f), "utf8");
    assert.ok(!/\.readMessages\(|markOnlineOnConnect: true/.test(text), `${f}: never mark-read, never online`);
  }
  const ls = spawnSync("git", ["diff", "--name-only", "origin/main...HEAD", "--", "public/"], { cwd: repo, encoding: "utf8" });
  if (ls.status === 0) assert.equal(ls.stdout.trim(), "", "public/ is frozen");
});

test("1.2.3's own main never runs inside the bundle (its 'am I the entry file' guard would be true there): turned off, exactly once each", async () => {
  const { MAIN_GUARDS } = await import("../app/build.mjs");
  const bundle = readFileSync(join(dist, "modules", "whatsapp.mjs"), "utf8");
  for (const [file, guard] of Object.entries(MAIN_GUARDS)) {
    const src = readFileSync(join(repo, file), "utf8").replace(/\r\n/g, "\n");
    assert.equal(src.split(guard).length - 1, 1, `${file}: the guard is there once`);
    assert.ok(!bundle.includes(guard), `${file}: the guard is off in the bundle`);
  }
  assert.ok(!/\[meals-relay\] started/.test(spawnSync(process.execPath, ["-e", `import(${JSON.stringify(join(dist, "modules", "whatsapp.mjs"))}); setTimeout(() => process.exit(0), 1500)`], { encoding: "utf8", env: { ...process.env, MEALS_WA_RELAY_TOKEN: KEY, GF_DATA_DIR: mkdtempSync(join(tmpdir(), "gf-wa-")) } }).stdout), "importing the bundle with a key in the environment starts nothing");
});

test("no native addon, the optional peers left out, the two install scripts allowed by name only", async () => {
  const { checkLock, INSTALL_SCRIPT_OK, LEFT_OUT } = await import("../app/build.mjs");
  assert.deepEqual(Object.keys(INSTALL_SCRIPT_OK).sort(), ["@whiskeysockets/baileys", "protobufjs"]);
  assert.deepEqual(checkLock(JSON.parse(readFileSync(join(root, "app", "package-lock.json"), "utf8"))), []);
  assert.match(readFileSync(join(root, "app", ".npmrc"), "utf8"), /^legacy-peer-deps=true$/m, "every npm ci installs without the optional peers, matching the lock file");
  for (const p of LEFT_OUT) assert.ok(!readFileSync(join(root, "app", "package-lock.json"), "utf8").includes(`"node_modules/${p}"`), `${p} not installed`);
  const evil = { lockfileVersion: 3, packages: { "": {}, "node_modules/evil": { resolved: "https://registry.npmjs.org/evil/-/evil-1.0.0.tgz", integrity: "sha512-x", hasInstallScript: true } } };
  assert.match(checkLock(evil).join(), /install script/, "any other install script is still refused");
});
