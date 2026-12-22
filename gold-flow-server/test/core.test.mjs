// The Node core end to end, as the C# host runs it: GF_DATA_DIR, a config with a BOM, state as JSON lines on stdout, and a clean
// exit with every module gone when the host closes stdin (the service stops).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const core = join(dirname(fileURLToPath(import.meta.url)), "..", "app", "src", "core.mjs");
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test("the core reads a BOM config, runs the compiled modules only, reports state, and stops everything when stdin closes", async () => {
  const data = mkdtempSync(join(tmpdir(), "gf-core-"));
  mkdirSync(join(data, "config"));
  writeFileSync(join(data, "config", "core.json"), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(JSON.stringify({ roles: ["main", "root-shell"], modules: ["heartbeat", "run-anything"], settings: { heartbeat: { everyMs: 1000 } } }))]));
  const child = spawn(process.execPath, [core], { env: { ...process.env, GF_DATA_DIR: data }, stdio: ["pipe", "pipe", "inherit"] });
  const states = [];
  let buf = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (c) => {
    buf += c;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      states.push(JSON.parse(buf.slice(0, i)));
      buf = buf.slice(i + 1);
    }
  });
  const exited = new Promise((r) => child.on("exit", (code) => r(code)));
  for (let i = 0; i < 100 && !states.some((s) => s.modules?.heartbeat?.state === "running"); i++) await new Promise((r) => setTimeout(r, 50));
  const last = states.at(-1);
  assert.equal(last.t, "state");
  assert.equal(last.core.version, JSON.parse(readFileSync(join(dirname(core), "..", "..", "version.json"), "utf8")).version);
  assert.deepEqual(Object.keys(last.modules), ["heartbeat"], "a module name that is not compiled in is never run");
  assert.deepEqual(last.core.roles, ["main"], "the known roles, as the config lists them");
  const pid = last.modules.heartbeat.pid;
  assert.ok(alive(pid));
  child.stdin.end();
  assert.equal(await exited, 0);
  await new Promise((r) => setTimeout(r, 100));
  assert.ok(!alive(pid), "the module process is gone with the core");
  const logs = readdirSync(join(data, "logs"));
  assert.equal(logs.length, 1);
  const text = readFileSync(join(data, "logs", logs[0]), "utf8");
  assert.match(text, /CONFIG_BOM/);
  assert.match(text, /MODULE_UNKNOWN {2}run-anything/);
  assert.match(text, /ROLE_UNKNOWN {2}root-shell/);
  assert.match(text, /CORE_STOP {2}the host closed stdin/);
});
