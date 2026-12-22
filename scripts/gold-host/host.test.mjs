// ה־host ב־GOLD-SERVER (הבעלים 30.11.2026: "תתקין תוכנה ב GOLD SERVER שמסוגלת בתוכנה אחת ליהיות הגיבויים + הוואטסאפ + DATABASE
// לתמונות ומידע נדרש + אם צריך CACHE"): תוכנה אחת, התקנה אחת, משימה אחת, עדכון עצמי אחד; המודולים רצים כל אחד בתהליך משלו.
// docs/specs/gold-server-host.md. בלי רשת ובלי וואטסאפ: תהליכים מדומים.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { MODULES, nextWait, plan, PROFILES, supervise, VERSION } from "../../public/gold-host/host.mjs";

const read = (f) => readFileSync(new URL(`../../${f}`, import.meta.url), "utf8");

function fakeChildren() {
  const started = [];
  const killed = [];
  const start = (name) => {
    const c = new EventEmitter();
    c.name = name;
    c.kill = () => killed.push(name);
    started.push(c);
    return c;
  };
  return { started, killed, start };
}

test("plan: a module runs only when the server's profile lists it and it is configured and on; MAIN SERVER's profile runs nothing yet", () => {
  assert.deepEqual(Object.keys(MODULES), ["whatsapp"]);
  assert.deepEqual(PROFILES["gold-server"], ["whatsapp"]);
  assert.deepEqual(PROFILES["main-server"], [], "no Hashavshevet or print module moves in stage 1");
  assert.deepEqual(plan({ profile: "gold-server", modules: { whatsapp: { token: "t" } } }), ["whatsapp"]);
  assert.deepEqual(plan({ modules: { whatsapp: { token: "t" } } }), ["whatsapp"], "no profile = gold-server (stage 1 installs)");
  assert.deepEqual(plan({ profile: "main-server", modules: { whatsapp: { token: "t" } } }), []);
  assert.deepEqual(plan({ profile: "unknown", modules: { whatsapp: { token: "t" } } }), []);
  assert.deepEqual(plan({ profile: "gold-server", modules: { whatsapp: { enabled: false } } }), []);
  assert.deepEqual(plan({ profile: "gold-server", modules: { nonsense: {} } }), []);
  assert.deepEqual(plan({}), []);
});

test("stage 1 does not touch Hashavshevet or MAIN SERVER: no host file reads or writes their folders, tasks or endpoints", () => {
  const files = ["public/gold-host/host.mjs", "public/gold-host/host-agent.ps1", "public/gold-host/install-gold-host.ps1", "public/gold-host/whatsapp/whatsapp.mjs"];
  for (const f of files) assert.doesNotMatch(read(f), /hash-sync|hash-query|\/hashavshevet\/|ProgramData\\GoldFlow\\|NetivPrintAgent|print-agent\/|GOLD FLOW hash/i, f);
  assert.match(read("public/gold-host/install-gold-host.ps1"), /\[ValidateSet\("gold-server", "main-server"\)\]\[string\]\$Profile = "gold-server"/);
});

test("a module gets only its own settings, through its environment: the token never on a command line", () => {
  const env = MODULES.whatsapp.env({ token: "gfw_x", workerId: "gold-server" }, { site: "https://s", data: "D", logs: "L" });
  assert.equal(env.MEALS_WA_RELAY_TOKEN, "gfw_x");
  assert.equal(env.WORKER_ID, "gold-server");
  assert.equal(env.GOLD_FLOW_URL, "https://s");
  assert.match(env.MEALS_WA_DATA, /whatsapp$/);
  assert.equal(env.MEALS_WA_AGENT, "1");
  assert.doesNotMatch(read("public/gold-host/host.mjs"), /spawn\([^)]*token/i);
});

test("a module that crashes is started again by itself, waiting longer each time; exit 3 stops every module and the host exits 3 for the update", async () => {
  const kids = fakeChildren();
  const waits = [];
  let clock = 0;
  const done = supervise(["whatsapp", "other"], { start: kids.start, sleep: async (ms) => void waits.push(ms), now: () => clock });
  assert.deepEqual(kids.started.map((c) => c.name), ["whatsapp", "other"]);
  clock = 1000;
  kids.started[0].emit("exit", 1);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(kids.started.map((c) => c.name), ["whatsapp", "other", "whatsapp"], "only the crashed module restarts");
  kids.started[2].emit("exit", 1);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(waits, [10_000, 20_000]);
  kids.started[3].emit("exit", 3);
  assert.equal(await done, 3);
  assert.deepEqual(kids.killed, ["other"]);
  assert.equal(nextWait(300_000, 1000), 300_000);
  assert.equal(nextWait(160_000, 11 * 60_000), 20_000);
});

test("one version everywhere: version.mjs, the agent script, package.json and the site's GOLD_HOST_VERSION", () => {
  assert.equal(/^\$Version = "([^"]+)"/m.exec(read("public/gold-host/host-agent.ps1"))?.[1], VERSION);
  assert.equal(/GOLD_HOST_VERSION = "([^"]+)"/.exec(read("src/lib/mes/rules/gold-host.ts"))?.[1], VERSION);
  const pkg = JSON.parse(read("public/gold-host/package.json"));
  assert.equal(pkg.version, VERSION);
  // the lockfile pins every package with its integrity, and nothing comes from git (GOLD-SERVER has no git)
  const lock = JSON.parse(read("public/gold-host/package-lock.json"));
  assert.equal(lock.packages[""].dependencies["@whiskeysockets/baileys"], pkg.dependencies["@whiskeysockets/baileys"]);
  for (const [name, p] of Object.entries(lock.packages)) {
    if (!name) continue;
    assert.match(p.resolved ?? "", /^https:\/\/registry\.npmjs\.org\//, name);
    assert.match(p.integrity ?? "", /^sha512-/, name);
  }
});

test("the install on GOLD-SERVER: pinned Node by SHA-256, folder for SYSTEM and administrators only, one task as SYSTEM that never runs twice", () => {
  const install = read("public/gold-host/install-gold-host.ps1");
  const agent = read("public/gold-host/host-agent.ps1");
  assert.match(install, /\$NodeSha256 = "[0-9a-f]{64}"/);
  assert.match(install, /Get-FileHash \$zip -Algorithm SHA256/);
  assert.match(install, /icacls\.exe \$Base \/inheritance:r \/grant:r "\*S-1-5-18:\(OI\)\(CI\)F" "\*S-1-5-32-544:\(OI\)\(CI\)F"/);
  assert.match(install, /-MultipleInstances IgnoreNew/);
  assert.match(install, /New-ScheduledTaskPrincipal -UserId "S-1-5-18"/);
  assert.match(install, /npm\.cmd"\) ci --omit=dev --legacy-peer-deps --ignore-scripts/);
  assert.match(install, /\$TaskName = "GOLD FLOW Host"/);
  assert.match(agent, /Threading\.Mutex\(\$false, "Global\\GoldFlowHost"\)/);
  // every file the installer fetches, the agent updates, and the site serves; every module file is in it
  const files = (src) => /\$Files = @\(([^)]*)\)/.exec(src)?.[1];
  assert.equal(files(install), files(agent));
  const list = files(agent).match(/"[^"]+"/g).map((s) => s.slice(1, -1));
  for (const f of list) assert.ok(existsSync(new URL(`../../public/gold-host/${f}`, import.meta.url)), f);
  for (const m of Object.values(MODULES)) assert.ok(list.includes(m.file), m.file);
  assert.ok(list.includes("whatsapp/worker.mjs"));
  // no token, phone number or session key in the files
  for (const src of [install, agent]) assert.doesNotMatch(src, /gfw_[0-9a-f]{48}|97250\d{7}/);
});

// 1.12.2026: host-agent.ps1 shipped with two BOMs (EF BB BF EF BB BF). Windows PowerShell 5.1 reads the second one as a character
// before "<#", fails to parse the file, and the scheduled task exits 1 before it writes a log line (GOLD-SERVER: LastTaskResult 1, no logs).
test("every PowerShell file the plant computers download starts with at most one BOM and then the script", async () => {
  const { readdirSync, statSync } = await import("node:fs");
  const { join } = await import("node:path");
  const root = new URL("../../public/", import.meta.url).pathname;
  const files = [];
  const walk = (d) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else if (p.endsWith(".ps1")) files.push(p);
    }
  };
  walk(root);
  assert.ok(files.length > 10, "found the public scripts");
  for (const f of files) {
    const b = readFileSync(f);
    const rest = b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf ? b.subarray(3) : b;
    assert.ok(!(rest[0] === 0xef && rest[1] === 0xbb && rest[2] === 0xbf), `${f}: a second BOM`);
    assert.notEqual(rest[0], 0xfe, `${f}: a UTF-16 BOM`);
  }
});

// 1.12.2026 (GOLD-SERVER): "icacls $Base /inheritance:r /grant:r ...(OI)(CI)F ... /T" left every file with an empty DACL, because
// the (OI)(CI) grant fails on a file after its inherited rules were already removed. Rules go on the folder only; children inherit.
test("the installer never removes inheritance recursively: explicit rules on the folder only, children reset to inherit", () => {
  const ps = read("public/gold-host/install-gold-host.ps1");
  const calls = ps.split(/\r?\n/).filter((l) => /icacls\.exe/.test(l) && !/^\s*#/.test(l));
  assert.ok(calls.length >= 1);
  for (const l of calls) assert.ok(!(/\/inheritance:r/.test(l) && /\s\/T(\s|$)/.test(l)), `recursive /inheritance:r: ${l.trim()}`);
  assert.match(ps, /icacls\.exe \(Join-Path \$Base "\*"\) \/reset \/T/);
});

// 1.12.2026 (GOLD-SERVER): config.json written by Windows PowerShell 5.1 "Set-Content -Encoding UTF8" starts with a BOM;
// host.mjs crashed on JSON.parse. The installer now writes it without a BOM, and the host tolerates one.
test("config.json: the installer writes it without a BOM, and the host reads one with a BOM", () => {
  const ps = read("public/gold-host/install-gold-host.ps1");
  assert.ok(!/Set-Content \$configPath/.test(ps), "Set-Content -Encoding UTF8 adds a BOM in PowerShell 5.1");
  assert.match(ps, /UTF8Encoding \$false/);
  assert.match(read("public/gold-host/host.mjs"), /replace\(\/\^\\uFEFF\/, ""\)/);
});
