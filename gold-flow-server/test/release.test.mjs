// Releases (docs/specs/gold-flow-server.md §7): the signed manifest, what may be in it (never Hashavshevet), what the tooling refuses,
// that the site, the host and the tooling agree on one key and one set of rules, and the workflow's order of checks.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { RELEASE_PUBLIC_KEYS, checkManifestUrl } from "../../src/lib/mes/rules/gold-server-release.ts";
import { approvalProblem } from "../release/approved.mjs";
import { ALLOWED_FILE, ERP_BUNDLE, ERP_PARTS, FORBIDDEN_PATH, PACKAGES, checkFile, checkPackage, listPackages, checkRelease, keyId, listFiles, manifestBytes, readPublicKey, readPublicKeys, signManifest, verifyManifest } from "../release/manifest.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const repo = join(root, "..");
const read = (p) => readFileSync(join(root, p), "utf8");
const keys = () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return { raw: publicKey.export({ format: "der", type: "spki" }).subarray(12), pem: privateKey.export({ format: "pem", type: "pkcs8" }) };
};
const files = [{ path: "core.mjs", sha256: "a".repeat(64), size: 10 }];
// the real bundle, built here (the Linux CI job has no app/dist)
const dist = mkdtempSync(join(tmpdir(), "gf-dist-"));
const built = spawnSync(process.execPath, [join(root, "app", "build.mjs"), dist], { encoding: "utf8" });
if (built.status !== 0) throw new Error(`build failed: ${built.stderr}`);

test("sign and verify the exact bytes; a changed byte or another key fails", () => {
  const k = keys();
  const bytes = manifestBytes({ version: "0.3.0", rawPublic: k.raw, files });
  const sig = signManifest(bytes, k.pem, k.raw);
  assert.equal(verifyManifest(bytes, sig, k.raw).version, "0.3.0");
  const changed = Buffer.from(bytes);
  changed[20] ^= 1;
  assert.throws(() => verifyManifest(changed, sig, k.raw), /does not verify/);
  assert.throws(() => verifyManifest(bytes, sig, keys().raw), /does not verify/);
  assert.throws(() => signManifest(bytes, k.pem, keys().raw), /does not match/, "a private key that is not the published one's");
  assert.notEqual(bytes[0], 0xef, "no BOM");
});

test("urgency: normal, or critical with one of the site's reasons", () => {
  assert.equal(checkRelease({ version: "0.3.0" }), null);
  assert.equal(checkRelease({ version: "0.3.0", urgency: "critical", urgencyReason: "printing-broken" }), null);
  assert.match(checkRelease({ version: "0.3.0", urgency: "critical" }), /needs urgencyReason/);
  assert.match(checkRelease({ version: "0.3.0", urgency: "urgent" }), /not normal or critical/);
  assert.match(checkRelease({ version: "0.3", urgency: "normal" }), /x\.y\.z/);
  const v = JSON.parse(read("version.json"));
  assert.equal(checkRelease(v), null, "version.json carries a valid urgency");
});

test("no Hashavshevet file ever enters a release: by path, by module name, or by content", () => {
  for (const p of ["hashavshevet/hash-sync.ps1", "modules/erp-hashavshevet/writer.mjs", "modules/erp-hashavshevet.ps1", "erp-hashavshevet.mjs/x", "hash-query.ps1", "run.ps1", "public/hashavshevet/x.mjs", "modules/masofon.mjs"])
    assert.ok(checkFile(p, Buffer.from("x")), p);
  assert.match(checkFile("modules/sync.mjs", Buffer.from("spawn('C:/hash/Masofon2.exe')")), /Hashavshevet/);
  assert.match(checkFile("core.mjs", Buffer.from("fetch('/public/hashavshevet/hash-sync.ps1')")), /Hashavshevet/);
  assert.match(checkFile("installer.ps1", Buffer.from("x")), /only the core/, "no script for Windows to run");
  assert.equal(checkFile("modules/heartbeat.mjs", Buffer.from("ok")), null);
  const bundle = listFiles(dist);
  assert.ok(bundle.some((f) => f.path === "core.mjs"), "the real bundle passes");
  const k = keys();
  const bad = Buffer.from(JSON.stringify({ format: 1, product: "gold-flow-server", version: "0.3.0", urgency: "normal", urgencyReason: "", minHost: "0.3.0", keyId: keyId(k.raw), files: [{ path: "modules/masofon.mjs", sha256: "a".repeat(64), size: 1 }] }));
  assert.throws(() => verifyManifest(bad, signManifest(bad, k.pem, k.raw), k.raw), /not allowed/, "even a signed manifest naming one is refused");
});

test("stages 13 and 14: the erp-hashavshevet bundle may enter a release, only while it holds nothing beyond read-only discovery and queries", () => {
  assert.deepEqual(ERP_PARTS, ["discovery", "queries", "accounts"], "the parts the owner said yes to, each in its own stage");
  assert.equal(checkFile(ERP_BUNDLE, Buffer.from("import { lstatSync, readdirSync } from 'node:fs';")), null, "discovery: names, sizes, dates");
  for (const [text, what] of [
    ["import { spawn } from 'node:child_process';", "a program started"],
    ["import { execFile } from \"child_process\";", "a program started"],
    ["import net from 'node:net';", "a socket"],
    ["import { Connection } from 'tedious';", "SQL"],
    ["writeFileSync('IMOVEIN.DOC', x)", "an interface file"],
    ["const prm = 'itemin.prm';", "a PRM"],
    ["spawn('Masofon2.exe')", "Hashavshevet's import program"],
  ])
    assert.ok(checkFile(ERP_BUNDLE, Buffer.from(text)), what);
  assert.ok(checkFile("modules/other.mjs", Buffer.from("import net from 'node:net';")) === null, "the rule is the erp bundle's, not every module's");
  const real = listFiles(dist).find((f) => f.path === ERP_BUNDLE);
  assert.ok(real, "the real build has the bundle, and it passes");
});

test("the host checks the same rules: allowed files and forbidden paths are the same expressions", () => {
  const cs = read("host/src/Update/Release.cs");
  const src = (re) => re.source.replace(/\\\//g, "/");
  assert.ok(cs.includes(`new Regex(@"${src(ALLOWED_FILE)}")`), "AllowedFile");
  assert.ok(cs.includes(`new Regex(@"${src(FORBIDDEN_PATH)}", RegexOptions.IgnoreCase)`), "ForbiddenPath");
});

test("one release key: the site's constant, the host's embedded file and the tooling's file are the same; the owner's key since 10.12.2026", () => {
  const pub = read("release/release-key.pub");
  assert.deepEqual(readPublicKeys(pub).map((k) => k.toString("base64")), [...RELEASE_PUBLIC_KEYS]);
  // the owner created the pair on his own computer (10.12.2026); only the public half is in the repo
  assert.deepEqual(readPublicKeys(pub).map((k) => k.toString("base64")), ["PaxmP2YGR9GDa2qbjF8CKvovqoarE96eMHuobz95V9Q="]);
  const a = keys(), b = keys();
  assert.equal(readPublicKeys(`# c\n${a.raw.toString("base64")}\n${b.raw.toString("base64")}\n`).length, 2, "two lines while rotating");
  assert.match(read("host/GoldFlowServer.Host.csproj"), /<EmbeddedResource Include="\.\.\\release\\release-key\.pub" LogicalName="release-key\.pub" \/>/);
  assert.ok(!/PRIVATE KEY/.test(pub), "never a private key in the repo");
  assert.match(read("release/KEY.md"), /the owner/);
});

test("the test releases verify with the throwaway test key only; that key is not the release key", () => {
  const test = readPublicKey(read("test/fixtures/release/test-key.pub"));
  for (const r of ["r1", "r2", "r3", "new-host"]) {
    const dir = join(root, "test", "fixtures", "release", r);
    assert.ok(verifyManifest(readFileSync(join(dir, "manifest.json")), readFileSync(join(dir, "manifest.sig"), "utf8"), test), r);
  }
  assert.ok(!RELEASE_PUBLIC_KEYS.includes(test.toString("base64")));
  assert.match(readFileSync(join(root, "test", "fixtures", "release", ".gitattributes"), "utf8"), /^\* -text$/m, "Windows checkouts keep the signed bytes");
});

test("make.mjs refuses while the release key is not set, and without the private key", () => {
  const out = mkdtempSync(join(tmpdir(), "gf-rel-"));
  // a copy of the tooling with the key "none" (as before 10.12.2026): refuses
  const none = mkdtempSync(join(tmpdir(), "gf-none-"));
  mkdirSync(join(none, "release"));
  for (const f of ["make.mjs", "manifest.mjs"]) copyFileSync(join(root, "release", f), join(none, "release", f));
  writeFileSync(join(none, "release", "release-key.pub"), "# not set\nnone\n");
  writeFileSync(join(none, "version.json"), JSON.stringify({ version: "0.3.0", urgency: "normal", urgencyReason: "", minHost: "0.3.0" }));
  let r = spawnSync(process.execPath, [join(none, "release", "make.mjs"), dist, out], { encoding: "utf8", env: { ...process.env, GF_RELEASE_PRIVATE_KEY: "" } });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /release-key\.pub is not set/);
  // the real tooling with the owner's key and no private key: refuses (the private half is only in the GitHub environment)
  r = spawnSync(process.execPath, [join(root, "release", "make.mjs"), dist, out], { encoding: "utf8", env: { ...process.env, GF_RELEASE_PRIVATE_KEY: "" } });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /GF_RELEASE_PRIVATE_KEY is missing/);
  // a copy of the tooling with a key set: no private key still refuses; with it, a signed release is made and verifies
  const k = keys();
  const tmp = mkdtempSync(join(tmpdir(), "gf-tool-"));
  mkdirSync(join(tmp, "release"));
  for (const f of ["make.mjs", "manifest.mjs"]) copyFileSync(join(root, "release", f), join(tmp, "release", f));
  writeFileSync(join(tmp, "release", "release-key.pub"), `${k.raw.toString("base64")}\n`);
  writeFileSync(join(tmp, "version.json"), JSON.stringify({ version: "0.3.0", urgency: "normal", urgencyReason: "", minHost: "0.3.0" }));
  r = spawnSync(process.execPath, [join(tmp, "release", "make.mjs"), dist, out], { encoding: "utf8", env: { ...process.env, GF_RELEASE_PRIVATE_KEY: "" } });
  assert.match(r.stderr, /GF_RELEASE_PRIVATE_KEY is missing/);
  r = spawnSync(process.execPath, [join(tmp, "release", "make.mjs"), dist, out], { encoding: "utf8", env: { ...process.env, GF_RELEASE_PRIVATE_KEY: keys().pem } });
  assert.match(r.stderr, /not the private half of a key/, "a private key whose public half is not published");
  r = spawnSync(process.execPath, [join(tmp, "release", "make.mjs"), dist, out], { encoding: "utf8", env: { ...process.env, GF_RELEASE_PRIVATE_KEY: k.pem } });
  assert.equal(r.status, 0, r.stderr);
  const m = verifyManifest(readFileSync(join(out, "0.3.0", "manifest.json")), readFileSync(join(out, "0.3.0", "manifest.sig"), "utf8"), k.raw);
  assert.ok(m.files.every((f) => existsSync(join(out, "0.3.0", "files", f.path))));
  assert.equal(m.packages, undefined, "no installer dir: no packages, the bytes of before");
  // with the installer dir (server-release.yml since 0.24.0): the packages by hash; a dir without the classic zip is refused
  const inst = mkdtempSync(join(tmpdir(), "gf-inst-"));
  writeFileSync(join(inst, "GoldFlowServer.msix"), "msix");
  const out2 = mkdtempSync(join(tmpdir(), "gf-out2-"));
  r = spawnSync(process.execPath, [join(tmp, "release", "make.mjs"), dist, out2, inst], { encoding: "utf8", env: { ...process.env, GF_RELEASE_PRIVATE_KEY: k.pem } });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /no GoldFlowServer-classic\.zip/);
  writeFileSync(join(inst, "GoldFlowServer-classic.zip"), "zip bytes");
  r = spawnSync(process.execPath, [join(tmp, "release", "make.mjs"), dist, out2, inst], { encoding: "utf8", env: { ...process.env, GF_RELEASE_PRIVATE_KEY: k.pem } });
  assert.equal(r.status, 0, r.stderr);
  const m2 = verifyManifest(readFileSync(join(out2, "0.3.0", "manifest.json")), readFileSync(join(out2, "0.3.0", "manifest.sig"), "utf8"), k.raw);
  assert.deepEqual(m2.packages.map((p) => p.kind), ["classic", "msix"]);
  assert.equal(m2.packages[0].sha256, createHash("sha256").update("zip bytes").digest("hex"));
  assert.equal(m2.packages[0].size, 9);
});

test("install packages in a manifest: fixed names, a sha256 and a size, all under the signature (0.24.0)", () => {
  const k = keys();
  const pkg = { kind: "classic", name: PACKAGES.classic, sha256: "b".repeat(64), size: 5 };
  assert.equal(checkPackage(pkg), null);
  assert.match(checkPackage({ ...pkg, name: "other.zip" }), /must be named/);
  assert.match(checkPackage({ ...pkg, kind: "exe" }), /is not/);
  assert.match(checkPackage({ ...pkg, sha256: "x" }), /no sha256/);
  assert.match(checkPackage({ ...pkg, size: 0 }), /no sha256 or size/);
  assert.throws(() => manifestBytes({ version: "0.3.0", rawPublic: k.raw, files, packages: [{ ...pkg, name: "x.zip" }] }), /must be named/);
  const bytes = manifestBytes({ version: "0.3.0", rawPublic: k.raw, files, packages: [pkg] });
  const m = verifyManifest(bytes, signManifest(bytes, k.pem, k.raw), k.raw);
  assert.deepEqual(m.packages, [pkg]);
  // a signed manifest that names a package wrongly is still refused
  const bad = Buffer.from(bytes.toString("utf8").replace(PACKAGES.classic, "evil.zip"));
  assert.throws(() => verifyManifest(bad, signManifest(bad, k.pem, k.raw), k.raw), /must be named/);
  // no packages: the same bytes as a release made before 0.24.0
  assert.doesNotMatch(manifestBytes({ version: "0.3.0", rawPublic: k.raw, files }).toString(), /packages/);
  const d = mkdtempSync(join(tmpdir(), "gf-pk-"));
  assert.deepEqual(listPackages(d), []);
  writeFileSync(join(d, "GoldFlowServer.cer"), "c");
  assert.deepEqual(listPackages(d).map((p) => [p.kind, p.size]), [["cer", 1]]);
});

test("the merged PR must carry agent-approved and the owner's quoted yes", () => {
  const pr = (labels, body) => [{ number: 9, merged_at: "2026-12-02T00:00:00Z", merge_commit_sha: "abc", labels: labels.map((name) => ({ name })), body }];
  assert.equal(approvalProblem(pr(["agent-approved"], "the owner said:\n> כן, לעדכן"), "abc"), null);
  assert.match(approvalProblem(pr([], "the owner said:\n> כן"), "abc"), /agent-approved/);
  assert.match(approvalProblem(pr(["agent-approved"], "no quote"), "abc"), /quoted yes/);
  assert.match(approvalProblem([], "abc"), /no merged pull request/);
  assert.match(approvalProblem(pr(["agent-approved"], "the owner:\n> yes"), "other"), /no merged pull request/, "the PR of another commit");
});

test("the release store URL: https, the Blob's public host, server-releases/<version>/manifest.json", () => {
  assert.ok(checkManifestUrl("https://abc.public.blob.vercel-storage.com/server-releases/0.3.0/manifest.json", "0.3.0"));
  assert.ok(!checkManifestUrl("http://abc.public.blob.vercel-storage.com/server-releases/0.3.0/manifest.json", "0.3.0"));
  assert.ok(!checkManifestUrl("https://abc.public.blob.vercel-storage.com/server-releases/0.3.1/manifest.json", "0.3.0"));
  assert.ok(!checkManifestUrl("https://gold-mes.vercel.app/server-releases/0.3.0/manifest.json", "0.3.0"));
});

test("the workflow: approval and the key first, then build and tests on Windows; signing only in the server-release environment", () => {
  const wf = readFileSync(join(repo, ".github", "workflows", "server-release.yml"), "utf8");
  const order = ["release/approved.mjs", "readPublicKey", "node build.mjs dist-a", "GoldFlowServer.Host.Tests.exe", "ci-install-test.ps1", "release/make.mjs", "release/publish.mjs"].map((s) => wf.indexOf(s));
  assert.ok(order.every((i, n) => i > 0 && (n === 0 || i > order[n - 1])), `in order: ${order}`);
  assert.match(wf, /branches: \[main\]/);
  assert.match(wf, /environment: server-release/);
  assert.equal((wf.match(/secrets\.GF_RELEASE_PRIVATE_KEY/g) ?? []).length, 1, "the key is read in one step only");
  assert.ok(!/generateKeyPair|genpkey|ssh-keygen|New-SelfSignedCertificate -KeyAlgorithm/i.test(wf), "the release key is never generated in CI");
  assert.ok(!/pull_request/.test(wf), "never from a PR");
});
