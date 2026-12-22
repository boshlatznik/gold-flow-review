import { test } from "node:test";
import assert from "node:assert/strict";
import { backupAgeHours, cacheCheck, kioskHost, securityCheck, kioskLink, localNeeds, moduleHealth, serverChecks, worstLevel, type CheckedServer, type NeedServer } from "./server-checks.ts";

const now = new Date("2026-12-13T08:00:00Z");
const ago = (min: number) => new Date(now.getTime() - min * 60_000).toISOString();
const healthy: CheckedServer = {
  roles: ["main", "print"],
  modules: ["backup", "monitor", "print"],
  moduleStates: { backup: "running", monitor: "running", print: "running" },
  diskFreeGb: 120,
  version: "0.13.0",
  lastHelloAt: ago(1),
  printersFound: 3,
  security: { signed: true, encrypted: true, permissions: true, firewall: true },
};
const levels = (s: CheckedServer, latest = "0.13.0", hasMain = true) => Object.fromEntries(serverChecks(s, { now, latest, hasMain }).map((c) => [c.id, c.level]));

test("a healthy server: every line green, in a fixed order", () => {
  const checks = serverChecks(healthy, { now, latest: "0.13.0", hasMain: true });
  assert.deepEqual(checks.map((c) => c.id), ["connected", "version", "main", "modules", "disk", "printers", "security"]);
  assert.equal(worstLevel(checks), "ok");
});

test("never said hello: only the connection line, waiting", () => {
  const checks = serverChecks({ ...healthy, lastHelloAt: null }, { now, latest: "0.13.0", hasMain: false });
  assert.deepEqual(checks.map((c) => [c.id, c.level, c.key]), [["connected", "wait", "start.chk.connected.never"]]);
});

test("silence: late after 20 minutes, red after 35", () => {
  assert.equal(levels({ ...healthy, lastHelloAt: ago(25) }).connected, "warn");
  assert.equal(levels({ ...healthy, lastHelloAt: ago(40) }).connected, "bad");
});

test("version: older than the download is a warning, unknown waits, newer is fine", () => {
  assert.equal(levels({ ...healthy, version: "0.9.1" }).version, "warn");
  assert.equal(levels({ ...healthy, version: "" }).version, "wait");
  assert.equal(levels({ ...healthy, version: "0.14.0" }).version, "ok");
  assert.equal(levels({ ...healthy, version: "0.9.1" }, "").version, "ok", "nothing published: nothing to compare");
});

test("modules: a failed one is red and named; needs-setup warns; an unknown state is not called healthy", () => {
  const bad = serverChecks({ ...healthy, moduleStates: { ...healthy.moduleStates, print: "failed" } }, { now, latest: "", hasMain: true }).find((c) => c.id === "modules")!;
  assert.deepEqual([bad.level, bad.vars?.list], ["bad", "print"]);
  assert.equal(levels({ ...healthy, moduleStates: { ...healthy.moduleStates, backup: "needs-setup" } }).modules, "warn");
  assert.equal(levels({ ...healthy, moduleStates: { ...healthy.moduleStates, backup: "something-new" } }).modules, "wait");
  assert.equal(levels({ ...healthy, moduleStates: {} }).modules, "wait", "hello came before the modules reported");
  assert.equal(levels({ ...healthy, modules: [] }).modules, "warn");
  assert.equal(moduleHealth("restarting"), "wait");
  assert.equal(moduleHealth("waiting-key"), "setup");
});

test("disk, main role and printers", () => {
  assert.equal(levels({ ...healthy, diskFreeGb: 5 }).disk, "warn");
  assert.equal(levels({ ...healthy, diskFreeGb: 1.2 }).disk, "bad");
  assert.equal(levels({ ...healthy, diskFreeGb: null }).disk, "wait");
  assert.equal(levels(healthy, "0.13.0", false).main, "warn");
  assert.equal(levels({ ...healthy, printersFound: 0 }).printers, "wait");
  assert.equal(levels({ ...healthy, roles: ["main"] }).printers, undefined, "no print role: no printer line");
});

test("worstLevel: red beats yellow beats waiting", () => {
  const checks = serverChecks({ ...healthy, diskFreeGb: 5, moduleStates: { ...healthy.moduleStates, print: "error" } }, { now, latest: "", hasMain: true });
  assert.equal(worstLevel(checks), "bad");
  assert.equal(worstLevel([]), "ok");
});

// ── every local need of the plant (the owner 13.12: the wizard's server step holds everything local) ──
const KNOWN = ["backup", "print", "erp-hashavshevet", "whatsapp", "adkanit"];
const gold: NeedServer = { computer: "GOLD-SERVER", lastHelloAt: ago(1), modules: ["backup", "print", "kiosk"], moduleStates: { backup: "running", print: "running", kiosk: "listening" } };
const byId = (servers: NeedServer[], known = KNOWN) => Object.fromEntries(localNeeds(servers, { now, known }).map((n) => [n.id, n]));

test("local needs: one row per need in a fixed order", () => {
  assert.deepEqual(localNeeds([gold], { now, known: KNOWN }).map((n) => n.id), ["print", "erp", "adkanit", "kiosk", "time", "backup", "whatsapp"]);
});

test("local needs: green when a live computer runs it, red when none does, 'coming' when the version doesn't know it", () => {
  const n = byId([gold]);
  assert.equal(n.print.level, "ok");
  assert.deepEqual(n.print.vars, { computer: "GOLD-SERVER" });
  assert.equal(n.erp.level, "bad");
  assert.deepEqual(n.erp.vars, { role: "srv.role.erp" });
  assert.equal(n.kiosk.key, "start.need.coming");
  assert.equal(n.time.key, "start.need.coming");
  // once the module is in the version, the kiosk turns green by itself ("listening" = the page is up)
  assert.equal(byId([gold], [...KNOWN, "kiosk"]).kiosk.level, "ok");
});

test("local needs: the best of main and backup counts; a failed module is red; a silent computer doesn't count", () => {
  const main: NeedServer = { ...gold, moduleStates: { ...gold.moduleStates, print: "failed" } };
  const backup: NeedServer = { computer: "MAIN-SERVER", lastHelloAt: ago(2), modules: ["print"], moduleStates: { print: "running" } };
  assert.deepEqual(byId([main, backup]).print.vars, { computer: "MAIN-SERVER" });
  assert.equal(byId([main]).print.level, "bad");
  assert.equal(byId([{ ...gold, lastHelloAt: ago(90) }]).print.key, "start.need.noServer");
  assert.equal(byId([]).backup.level, "wait");
});

test("entrance link: LAN start page on the kiosk port, host cleaned, empty without a host", () => {
  assert.equal(kioskLink("GOLD-SERVER", "dev 1"), "http://GOLD-SERVER:8788/start/dev%201");
  assert.equal(kioskLink("bad host<script>", "d"), "http://badhostscript:8788/start/d");
  assert.equal(kioskLink("  ", "d"), "");
  assert.equal(kioskHost([gold], now), "GOLD-SERVER");
  assert.equal(kioskHost([{ ...gold, moduleStates: { kiosk: "failed" } }], now), "");
  assert.equal(kioskHost([{ ...gold, modules: ["print"] }], now), "");
});

// ── cache space + last copy (7A), one security line (8D) ──
const GB = 1024 ** 3;
const cache = (o: Partial<{ bytes: number; capBytes: number; lastSyncAt: string | null; error: string }>) => ({ mode: "", files: 0, bytes: 0, capBytes: 0, remoteFiles: 0, remoteBytes: 0, lastSyncAt: null, exportDay: null, error: "", ...o });

test("cache line only when the server runs the cache module: free space and hours since the last copy", () => {
  const withCache = { ...healthy, modules: [...healthy.modules, "cache"], cache: cache({ bytes: 2 * GB, capBytes: 20 * GB, lastSyncAt: ago(180) }) };
  const c = serverChecks(withCache, { now, latest: "0.13.0", hasMain: true }).find((x) => x.id === "cache");
  assert.deepEqual(c, { id: "cache", level: "ok", key: "start.chk.cache.ok", vars: { free: 18, hours: 3 } });
  assert.equal(serverChecks(healthy, { now, latest: "0.13.0", hasMain: true }).some((x) => x.id === "cache"), false);
});

test("cache: low space or a day without a copy warns, an error is red, no report waits", () => {
  assert.equal(cacheCheck(cache({ bytes: 19.5 * GB, capBytes: 20 * GB, lastSyncAt: ago(5) }), now).key, "start.chk.cache.low");
  assert.equal(cacheCheck(cache({ bytes: 1 * GB, capBytes: 20 * GB, lastSyncAt: ago(25 * 60) }), now).level, "warn");
  assert.equal(cacheCheck(cache({ error: "disk full" }), now).level, "bad");
  assert.equal(cacheCheck(cache({ capBytes: 20 * GB }), now).key, "start.chk.cache.never");
  assert.equal(cacheCheck(null, now).level, "wait");
});

test("security: one line — green when all four are yes, red naming what is not, waiting when unreported", () => {
  assert.equal(securityCheck({ signed: true, encrypted: true, permissions: true, firewall: true }).level, "ok");
  assert.deepEqual(securityCheck({ signed: true, encrypted: false, permissions: true, firewall: false }), { id: "security", level: "bad", key: "start.chk.security.bad", names: ["start.sec.encrypted", "start.sec.firewall"] });
  assert.deepEqual(securityCheck({ signed: true, encrypted: null, permissions: true, firewall: true }).names, ["start.sec.encrypted"]);
  assert.equal(securityCheck(null).key, "start.chk.security.unknown");
});

test("hello's status.security is read as yes / no / unknown; nothing reported = null", async () => {
  const { statusSummary } = await import("./gold-server.ts");
  assert.deepEqual(statusSummary({ security: { signed: true, firewall: false, encrypted: "yes" } }).security, { signed: true, encrypted: null, permissions: null, firewall: false });
  assert.equal(statusSummary({ security: {} }).security, null);
  // server 0.15.0: { bitlocker, drive, at } — on / off decide encryption, encrypting / unknown wait
  assert.deepEqual(statusSummary({ security: { bitlocker: "on", drive: "D:" } }).security, { signed: null, encrypted: true, permissions: null, firewall: null });
  assert.equal(statusSummary({ security: { bitlocker: "off" } }).security!.encrypted, false);
  assert.equal(statusSummary({ security: { bitlocker: "encrypting" } }).security, null);
  assert.equal(statusSummary({}).security, null);
});

test("the installed package's version (status.host) is read, and a package older than /downloads is flagged (GOLD SERVER 14.12: core 0.20.0 on package 0.13.0)", async () => {
  const { statusSummary, hostBehind } = await import("./gold-server.ts");
  assert.equal(statusSummary({ host: "0.13.0" }).hostVersion, "0.13.0");
  assert.equal(statusSummary({ host: "0.13.0<script>" }).hostVersion, "");
  assert.equal(statusSummary({}).hostVersion, "");
  assert.equal(hostBehind("0.13.0", "0.21.0"), true);
  assert.equal(hostBehind("0.9.0", "0.10.0"), true, "numbers, not text");
  assert.equal(hostBehind("0.21.0", "0.21.0"), false);
  assert.equal(hostBehind("0.22.0", "0.21.0"), false);
  assert.equal(hostBehind("", "0.21.0"), false, "not reported = not flagged");
});

test("0.24.0 host auto-update: status.hostUpdate is read for the servers screen; anything else is dropped", async () => {
  const { statusSummary } = await import("./gold-server.ts");
  assert.deepEqual(statusSummary({ hostUpdate: { state: "installing", target: "0.24.1" } }).hostUpdate, { state: "installing", target: "0.24.1" });
  assert.deepEqual(statusSummary({ hostUpdate: { state: "rolled-back", target: "0.24.1" } }).hostUpdate, { state: "rolled-back", target: "0.24.1" });
  assert.equal(statusSummary({ hostUpdate: { state: "pwned", target: "0.24.1" } }).hostUpdate, null);
  assert.equal(statusSummary({ hostUpdate: { state: "good", target: "<b>" } }).hostUpdate, null);
  assert.equal(statusSummary({}).hostUpdate, null);
});

// ── stage 24 (plan item 9, the owner 13.12): the backup row of step 5 once a computer is the plant's copy ──
test("local needs, backup: a live copy is green only while its newest checked day is under 36 hours; none or old = red; watch = the module's state", async () => {
  const { backupFacts } = await import("./gold-server.ts");
  const at = new Date("2026-12-13T08:00:00Z"); // 10:00 in Israel
  const live = (latestDay: string): NeedServer => ({ ...gold, lastHelloAt: new Date(at.getTime() - 60_000).toISOString(), backup: backupFacts({ mode: "live", kept: 14, latestDay }) });
  const need = (s: NeedServer) => localNeeds([s], { now: at, known: KNOWN }).find((n) => n.id === "backup")!;
  // the label 2026-12-13 = the backup of 12.12 23:30 Israel time: 10.5 hours before 10:00
  assert.equal(backupAgeHours("2026-12-13", at), 10);
  assert.equal(backupAgeHours("", at), null);
  assert.deepEqual(need(live("2026-12-13")), { id: "backup", level: "ok", key: "start.need.backupOk", vars: { computer: "GOLD-SERVER", hours: 10 } });
  const old = need(live("2026-12-11"));
  assert.equal(old.level, "bad");
  assert.equal(old.key, "start.need.backupOld");
  assert.equal(old.vars!.hours, 58);
  assert.equal(need(live("")).key, "start.need.backupNone", "live and no checked copy yet: red");
  // beside the old script (watch): the module's state, as for every need
  const watch = { ...live("2026-12-01"), backup: backupFacts({ mode: "watch", latestDay: "2026-12-01" }) };
  assert.equal(need(watch).key, "start.need.ok");
  // MAIN SERVER fresh, GOLD SERVER old: the fresher copy counts
  const fresh = { ...live("2026-12-13"), computer: "MAIN-SERVER" };
  assert.deepEqual(localNeeds([live("2026-12-10"), fresh], { now: at, known: KNOWN }).find((n) => n.id === "backup")!.vars, { computer: "MAIN-SERVER", hours: 10 });
  // waiting for the GitHub token is a setup to finish, not "fine"
  assert.equal(moduleHealth("waiting-token"), "setup");
});

test("backup facts from hello: bounded, never a path; a missing report is null", async () => {
  const { backupFacts, statusSummary } = await import("./gold-server.ts");
  assert.equal(backupFacts(undefined), null);
  assert.deepEqual(backupFacts({ mode: "live", kept: 14.0, latestDay: "2026-12-13", newestAt: "2026-12-13T00:52:00Z", why: `x\u0000${"y".repeat(300)}`, dir: "D:\\x" }), { mode: "live", kept: 14, latestDay: "2026-12-13", newestAt: "2026-12-13T00:52:00.000Z", why: `x ${"y".repeat(118)}` });
  assert.deepEqual(backupFacts({ mode: "bogus", kept: -3, latestDay: "13.12.2026", newestAt: "no" }), { mode: "watch", kept: 0, latestDay: "", newestAt: null, why: "" });
  assert.equal(statusSummary({ modules: { backup: { state: "ok", mode: "live", latestDay: "2026-12-13" } } }).backup!.latestDay, "2026-12-13");
  assert.equal(statusSummary({}).backup, null);
});
