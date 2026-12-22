// The first-run setup's roles page and texts (host/src/roles.json, host/src/strings.json) against the site's rules, and complete in
// Hebrew and English. The site stores the module list; the setup writes it. If the two disagreed, a ticked role would turn on modules
// the site refuses, or a supplier computer could ask for a plant module.
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { PROFILE_ROLES, ROLE_MODULES, SERVER_MODULES, SERVER_ROLES, SUPPLIER_MODULES } from "../../src/lib/mes/rules/gold-server.ts";
import { MODULES, ROLES } from "../app/src/modules.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(root, p));
const json = (p) => JSON.parse(read(p).toString("utf8"));
const roles = json("host/src/roles.json");
const strings = json("host/src/strings.json");
const hebrew = /[א-ת]/;

const csFiles = (dir) =>
  readdirSync(join(root, dir)).flatMap((n) => {
    const p = join(dir, n);
    return statSync(join(root, p)).isDirectory() ? csFiles(p) : p.endsWith(".cs") ? [p] : [];
  });

test("the setup's files are UTF-8 without a BOM", () => {
  for (const f of ["host/src/roles.json", "host/src/strings.json", "installer/AppxManifest.xml"]) assert.notEqual(read(f)[0], 0xef, f);
});

test("the roles are the site's roles, in its order, with the site's modules", () => {
  assert.deepEqual(roles.roles.map((r) => r.id), [...SERVER_ROLES]);
  for (const r of roles.roles) assert.deepEqual(r.modules, [...ROLE_MODULES[r.id]], r.id);
  for (const r of roles.roles) for (const m of r.modules) assert.ok(SERVER_MODULES.includes(m), `${r.id}: ${m} is a site module`);
  assert.deepEqual(roles.supplierModules, [...SUPPLIER_MODULES]);
  assert.deepEqual(roles.profiles, Object.fromEntries(Object.entries(PROFILE_ROLES).map(([k, v]) => [k, [...v]])));
  assert.deepEqual(ROLES, [...SERVER_ROLES], "the core knows the same role ids");
});

test("the kind of each role: only external supplier printing is a supplier's; Hashavshevet is tickable from stage 13, as read-only discovery", () => {
  assert.deepEqual(roles.roles.filter((r) => r.kind === "supplier").map((r) => r.id), ["supplier-print"]);
  assert.deepEqual(roles.roles.filter((r) => !r.available).map((r) => r.id), [], "every role of the site is in this version");
  const erp = roles.roles.find((r) => r.id === "erp");
  assert.equal(erp.kind, "plant", "never on a supplier's computer");
  assert.match(erp.needs.he, /לקריאה בלבד/, "the page says it only reads");
  assert.match(erp.needs.en, /read only/);
  assert.equal(roles.dataCapGb, 100);
  assert.equal(roles.mainFreeGb, 110, "100 GB cap + 10 GB guard");
});

test("every role has a name, one plain line and what it needs, in Hebrew and English", () => {
  for (const r of roles.roles)
    for (const f of ["name", "line", "needs"]) {
      assert.ok(r[f]?.en?.trim(), `${r.id}.${f}.en`);
      assert.ok(r[f]?.he?.trim(), `${r.id}.${f}.he`);
      if (f !== "name") assert.match(r[f].he, hebrew, `${r.id}.${f}.he is Hebrew`);
      if (f === "line") assert.ok(!r[f].he.includes("\n") && r[f].he.length <= 90, `${r.id}: one plain line`);
    }
});

test("every text the C# shows exists in Hebrew and English, with the same {n} slots", () => {
  const used = new Set();
  for (const f of csFiles("host/src")) {
    const src = read(f).toString("utf8");
    for (const m of src.matchAll(/T\.S\("([a-zA-Z0-9.]+)"/g)) used.add(m[1]);
    for (const m of src.matchAll(/Add\("(status\.[a-zA-Z0-9.]+)"/g)) used.add(m[1]);
    for (const m of src.matchAll(/"((?:req|data|site|pair|roles|st|fix|erp)\.[a-zA-Z]+(?:\.[a-zA-Z]+)?)"/g)) used.add(m[1]);
  }
  const missing = [...used].filter((k) => !/\.json$/.test(k) && !strings[k]);
  assert.deepEqual(missing, [], "keys used in the C# but not in strings.json");
  for (const [k, v] of Object.entries(strings)) {
    if (k === "comment") continue;
    assert.ok(v.he?.trim() && v.en?.trim(), `${k}: he and en`);
    if (k !== "app.name") assert.match(v.he, hebrew, `${k}: the Hebrew is Hebrew`);
    const slots = (s) => [...s.matchAll(/\{(\d)\}/g)].map((m) => m[1]).sort().join();
    assert.equal(slots(v.he), slots(v.en), `${k}: the same slots`);
  }
});

test("the self-test knows which modules this version has (the core's MODULES)", () => {
  const src = read("host/src/Setup/SelfTest.cs").toString("utf8");
  const listed = /CompiledModules = \{ ([^}]*) \}/.exec(src)?.[1].split(",").map((s) => s.trim().replace(/"/g, ""));
  assert.deepEqual(listed, MODULES);
});

test("the device key's SPKI prefix in the C# is the one Node gives a P-256 key", () => {
  const { publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const spki = publicKey.export({ format: "der", type: "spki" });
  const src = read("host/src/Setup/DeviceKey.cs").toString("utf8");
  const bytes = /SpkiPrefix =\s*\{([^}]*)\}/.exec(src)[1].match(/0x[0-9a-f]{2}/g).map((h) => parseInt(h, 16));
  assert.equal(spki.length, bytes.length + 64);
  assert.deepEqual([...spki.subarray(0, bytes.length)], bytes);
});

test("no icacls, no PowerShell, no tree walk to set ACLs: the DACL is set by SDDL on the root folders only", () => {
  for (const f of csFiles("host/src")) {
    const src = read(f).toString("utf8");
    assert.ok(!/"icacls|icacls\.exe/i.test(src), `${f}: runs icacls`);
    // one exception (the owner 14.12, the vendor-only CI runner role): CiRunner.cs runs its own two scripts, written from inside the exe to its
    // own root (scheduled tasks, LSA, WSL). It sets no ACL of GOLD FLOW Server's and nothing else may start PowerShell
    // and the host updater (0.24.0, the owner 15.12): install.ps1 of a verified package it unpacked under the admin-only updates folder
    if (f.endsWith("HostUpdater.cs")) assert.match(src, /var script = Path\.Combine\(dir, "install\.ps1"\);[\s\S]*"powershell\.exe", "-NoProfile -NonInteractive -ExecutionPolicy Bypass -Command/, "HostUpdater: install.ps1 only");
    else if (f.endsWith("CiRunner.cs")) assert.match(src, /-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "\)\.Append\(Quote\(script\)\)/, "CiRunner: -File only");
    else assert.ok(!/powershell(\.exe)?"/i.test(src), `${f}: starts PowerShell`);
    if (/SetAccessControl\(/.test(src)) assert.match(f, /(RootDacl|AdkanitSetup)\.cs$/, `${f}: sets an ACL outside RootDacl`);
  }
  const dacl = read("host/src/Setup/RootDacl.cs").toString("utf8");
  assert.match(dacl, /"D:PAI\(A;OICI;FA;;;SY\)\(A;OICI;FA;;;BA\)\(A;OICI;" \+ ModifyMask/);
  assert.equal((dacl.match(/SetAccessControl\(/g) ?? []).length, 1, "one call, on the root it is given");
  // stage 23: the one other ACL change, on Adkanit's drop folder only when the setup's tick asks: ONE explicit ACE for LocalService added,
  // or exactly that ACE taken back. The folder's other rules stay; nothing is walked; no SDDL replaces the DACL there.
  const adk = read("host/src/Setup/AdkanitSetup.cs").toString("utf8");
  assert.equal((adk.match(/SetAccessControl\(/g) ?? []).length, 2, "grant and revoke");
  assert.match(adk, /sec\.AddAccessRule\(GrantRule\(\)\);\s*Directory\.SetAccessControl\(dir, sec\);/);
  assert.match(adk, /sec\.RemoveAccessRuleSpecific\(GrantRule\(\)\);\s*Directory\.SetAccessControl\(dir, sec\);/);
  assert.match(adk, /new FileSystemAccessRule\(RootDacl\.LocalService, FileSystemRights\.Modify,/);
  assert.ok(!/GetDirectories|EnumerateDirectories|EnumerateFiles|GetFiles|SetSecurityDescriptorSddlForm|SetAccessRuleProtection/.test(adk), "no tree walk, no DACL replaced");
  const run = read("host/src/Setup/SetupRun.cs").toString("utf8");
  assert.equal((run.match(/RootDacl\.Apply\(/g) ?? []).length, 2, "two roots: %ProgramData%\\GOLD FLOW Server and the data folder");
  const erp = read("host/src/Erp/ErpSetup.cs").toString("utf8");
  assert.equal((erp.match(/RootDacl\.Apply\(/g) ?? []).length, 1, "a third root, the ERP service's own, set once with its account");
});

test("the setup's texts are a product's (QA 14.12): no person's name, no Microsoft Store as the place to install, links not menu paths for the site", () => {
  for (const [k, v] of Object.entries(strings)) {
    if (k === "comment") continue;
    assert.doesNotMatch(v.he, /הבעלים|אות הזהב/, `${k}: names a person or one customer`);
    assert.doesNotMatch(v.en, /\bTom\b|Gold Letter/, `${k}: names a person or one customer`);
  }
  for (const k of ["fix.reinstall", "apply.noService"]) assert.doesNotMatch(strings[k].he + strings[k].en, /Store/, `${k}: never installed from the Store`);
  for (const k of ["wiz.pair.body", "wiz.pair.newCode", "pair.invalid", "site.refused", "site.revoked", "site.noKey", "fix.repair", "fix.reinstall"])
    for (const l of ["he", "en"]) assert.match(strings[k][l], /\{0\}/, `${k}.${l}: the page's link`);
  assert.doesNotMatch(strings["wiz.pair.body"].he, /ניהול ←/, "the pairing page gives the link, not the menu path");
});
