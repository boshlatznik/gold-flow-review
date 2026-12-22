// Stage 11: the MAIN SERVER install profile `main-server` (docs/specs/gold-flow-server.md §10 "MAIN SERVER (stage 11)", §12 row 11).
// The profile pre-ticks the main server and printing, and shows the Hashavshevet connector as this computer's but leaves it off until
// its stages go live (the owner 1.12 decision 6: the program does connect to Hashavshevet; the owner 7.12: as the account that runs the Hashavshevet
// tasks today). What these tests hold: nothing the profile turns on reaches Hashavshevet, and nothing in this version offers a write to
// it, ticked or not: no module, no site command, no endpoint, no release file.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  checkCommand,
  ERP_SERVER_MODULES,
  PLANT_PROFILES,
  PROFILE_OFF_ROLES,
  PROFILE_ROLES,
  ROLE_MODULES,
  SERVER_PROFILES,
  SERVER_VERBS,
  serverMayCall,
  suggestedModules,
} from "../../src/lib/mes/rules/gold-server.ts";
import { chooseModules, ERP_MODULES } from "../app/src/modules.mjs";
import { ERP_PARTS } from "../release/manifest.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(root, p), "utf8");
const roles = JSON.parse(read("host/src/roles.json"));

test("main-server pre-ticks every local role GOLD SERVER has (the owner 16.12: a real backup), and turns on only their modules", () => {
  assert.deepEqual([...PROFILE_ROLES["main-server"]], ["main", "print", "whatsapp", "attendance", "kiosk"]);
  assert.deepEqual([...PROFILE_ROLES["main-server"]], [...PROFILE_ROLES["gold-server"]], "the same local roles as GOLD SERVER");
  assert.deepEqual(suggestedModules("main-server"), ["backup", "monitor", "cache", "files", "print", "printers", "whatsapp", "adkanit", "lumen", "kiosk"]);
  assert.deepEqual(roles.profiles["main-server"], ["main", "print", "whatsapp", "attendance", "kiosk"], "the setup's copy");
});

test("main-server shows the Hashavshevet connector as this computer's, off by default; no profile pre-ticks it", () => {
  assert.deepEqual([...PROFILE_OFF_ROLES["main-server"]], ["erp"]);
  assert.deepEqual(roles.profilesOff, Object.fromEntries(Object.entries(PROFILE_OFF_ROLES).map(([k, v]) => [k, [...v]])), "the setup's copy");
  assert.deepEqual(Object.keys(PROFILE_OFF_ROLES).sort(), [...SERVER_PROFILES].sort(), "every profile says what it leaves off");
  for (const p of SERVER_PROFILES) {
    assert.ok(!PROFILE_ROLES[p].includes("erp"), `${p} never pre-ticks Hashavshevet`);
    assert.ok(!suggestedModules(p).some((m) => ERP_SERVER_MODULES.includes(m)), `${p} suggests no ERP module`);
    for (const r of PROFILE_OFF_ROLES[p]) assert.ok(!PROFILE_ROLES[p].includes(r), `${p}: ${r} is either pre-ticked or left off, not both`);
    // the roles page's line under such a role (roles.offByProfile) speaks of Hashavshevet; the CI runner (the owner 14.12) has its own line
    // (roles.offByProfileCi): only those two may be left off this way
    for (const r of PROFILE_OFF_ROLES[p]) assert.ok(r === "erp" || r === "ci", `${p}: only the Hashavshevet role or the CI runner is left off`);
  }
  assert.deepEqual(SERVER_PROFILES.filter((p) => PROFILE_OFF_ROLES[p].includes("erp")), ["main-server"], "Hashavshevet: only MAIN SERVER");
  assert.deepEqual(SERVER_PROFILES.filter((p) => PROFILE_OFF_ROLES[p].includes("ci")), ["gold-server"], "the CI runner: only GOLD SERVER");
  assert.ok(PLANT_PROFILES.includes("main-server"), "a plant computer, never a supplier's");
  const strings = JSON.parse(read("host/src/strings.json"));
  assert.match(strings["roles.offByProfile"].he, /כבוי/);
  assert.match(strings["roles.offByProfile"].en, /off by default/);
  assert.match(read("host/src/Ui/SetupWizard.cs"), /RolePlan\.OffByProfile\(pair\.Profile, role\.Id\)\) f\.Controls\.Add\(Para\(T\.S\(role\.Id == CiRunner\.Role \? "roles\.offByProfileCi" : "roles\.offByProfile"\)/, "the page says so under the role");
});

test("MAIN SERVER as pre-ticked: the main service runs no ERP module and the ERP service has nothing to run", () => {
  const modules = [...new Set(PROFILE_ROLES["main-server"].flatMap((r) => ROLE_MODULES[r]))];
  const cfg = { roles: [...PROFILE_ROLES["main-server"]], modules: ["heartbeat", ...modules] };
  assert.deepEqual(chooseModules(cfg, "main").elsewhere, [], "nothing waits for the ERP service");
  assert.deepEqual(chooseModules(cfg, "erp").run, [], "the ERP service, were it there, would start nothing");
  assert.ok(!modules.some((m) => ERP_MODULES.includes(m)));
});

test("no ERP write is offered on MAIN SERVER, even with the Hashavshevet role ticked", () => {
  // the module's parts in this version: read-only discovery and the read-only queries of stage 14 in watch (the release rule refuses
  // anything more, release.test.mjs). Integration 10.12: stage 11 was written before stage 14, so its list grew by "queries", never a write
  // 0.23.0: "accounts" (the owner 13.12, path B): the one write is a customer account by the host's own fixed statement, asked by the site's
  // watch answer; still no site command and no SQL text from the site
  assert.deepEqual(ERP_PARTS, ["discovery", "queries", "accounts"]);
  for (const part of ["backups", "writer-shadow", "writer-live", "writer"]) assert.ok(!ERP_PARTS.includes(part), part);
  // no site command reaches Hashavshevet: the closed verb list has no write, and the ERP module is never cut over from the screen
  for (const v of SERVER_VERBS) assert.ok(!/write|import|sql|exec|run|masofon|sync/i.test(v), `verb ${v}`);
  for (const mode of ["watch", "parity", "live"])
    assert.deepEqual(checkCommand("plant", "cutover", { module: "erp-hashavshevet", mode }), { error: "erp-part" }, `cutover ${mode}`);
  assert.deepEqual(checkCommand("plant", "cutover", { module: "backup", mode: "live" }), { verb: "cutover", args: { module: "backup", mode: "live" } }, "other modules as before");
  // the server's device token never opens the Hashavshevet endpoints, whatever modules it reports (§2: they keep the nhs_ key only)
  const claims = { kind: "plant", modules: [...suggestedModules("main-server"), "erp-hashavshevet"] };
  for (const path of ["/api/hash-sync/report", "/api/hash-sync/files", "/api/hash-query", "/api/hash-query/answer", "/api/hash-scan", "/api/hash-backup"])
    assert.equal(serverMayCall(claims, path), false, path);
  // the module itself: no program, socket, SQL driver, site call, interface file or PRM (as erp-hashavshevet.test.mjs, for this profile)
  // (integration 10.12: since stage 14 the module talks to the site once, the queries' parity in watch, erp-hashavshevet.test.mjs holds
  // that to one siteFetch; discovery itself still never calls the site)
  const m = read("app/src/modules/erp-hashavshevet.mjs") + read("app/src/erp-hashavshevet/discover.mjs");
  for (const re of [/child_process/, /node:net|node:tls/, /\b(tedious|mssql|odbc)\b/i, /Masofon|IMOVEIN|HESHIN|ITEMIN|\.prm\b/i])
    assert.ok(!re.test(m), re.source);
  assert.ok(!/siteFetch|fetch\(/.test(read("app/src/erp-hashavshevet/discover.mjs")), "discovery never calls the site");
});

test("the setup runs no Hashavshevet task and touches none of its files on MAIN SERVER: the only old task it knows is 1.2.3's", () => {
  const cs = ["host/src/Setup/Cutover.cs", "host/src/Setup/SetupRun.cs", "host/src/Program.cs"].map(read).join("\n");
  assert.deepEqual([...cs.matchAll(/TaskName = "([^"]+)"/g)].map((m) => m[1]), ["GOLD FLOW Host"], "the old-task list");
  assert.ok(!/hash-sync|hash-query|hash-scan|hash-backup|GOLD FLOW hash-/i.test(cs), "no Hashavshevet task name");
  assert.ok(!/hash-sync\.json|nhs_|public\/hashavshevet/i.test(cs), "no Hashavshevet config or key");
});
