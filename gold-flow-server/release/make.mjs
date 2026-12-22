#!/usr/bin/env node
// Makes a signed release of the Node core (server-release.yml, docs/specs/gold-flow-server.md §7):
//   out/<version>/manifest.json, manifest.sig, files/<path>   and a list of every file's sha256 (the Defender submission, §8)
//   node release/make.mjs <dist> <out> [installer dir]      GF_RELEASE_PRIVATE_KEY: the release key (PEM), only in the server-release environment
// Fails, and makes nothing, when: the public key is not set, the private key is missing or does not match it, version.json's urgency
// is not right, or any file is not a bundle or is Hashavshevet's. With an installer dir, the manifest also names the install packages
// found there (the classic zip, the MSIX and its certificate) by sha256 and size, so the host's updater can install them (0.24.0).
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { listFiles, listPackages, manifestBytes, publicOf, readPublicKeys, signManifest, verifyManifest } from "./manifest.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const [dist, out, installerDir] = process.argv.slice(2);
if (!dist || !out) {
  console.error("usage: node release/make.mjs <dist> <out>");
  process.exit(2);
}
const fail = (msg) => {
  console.error(`release refused: ${msg}`);
  process.exit(1);
};
const trusted = readPublicKeys(readFileSync(join(here, "release-key.pub"), "utf8"));
if (!trusted.length) fail("release/release-key.pub is not set: the owner creates the release key (release/KEY.md). Nothing is published until then.");
const privatePem = process.env.GF_RELEASE_PRIVATE_KEY;
if (!privatePem || !privatePem.includes("PRIVATE KEY")) fail("GF_RELEASE_PRIVATE_KEY is missing: it exists only in the server-release environment, on main.");
let rawPublic;
try {
  rawPublic = publicOf(privatePem);
} catch {
  fail("GF_RELEASE_PRIVATE_KEY is not an Ed25519 private key");
}
if (!trusted.some((k) => k.equals(rawPublic))) fail("GF_RELEASE_PRIVATE_KEY is not the private half of a key in release/release-key.pub");
const v = JSON.parse(readFileSync(join(here, "..", "version.json"), "utf8"));
let files, packages, bytes, sig;
try {
  files = listFiles(dist);
  packages = installerDir ? listPackages(installerDir) : [];
  if (installerDir && !packages.some((p) => p.kind === "classic")) throw new Error(`no GoldFlowServer-classic.zip in ${installerDir}`);
  bytes = manifestBytes({ version: v.version, urgency: v.urgency, urgencyReason: v.urgencyReason, minHost: v.minHost, rawPublic, files, packages });
  sig = signManifest(bytes, privatePem, rawPublic);
  verifyManifest(bytes, sig, trusted);
} catch (e) {
  fail(e instanceof Error ? e.message : String(e));
}
const dir = join(out, v.version);
mkdirSync(join(dir, "files"), { recursive: true });
for (const f of files) {
  mkdirSync(dirname(join(dir, "files", f.path)), { recursive: true });
  copyFileSync(join(dist, f.path), join(dir, "files", f.path));
}
writeFileSync(join(dir, "manifest.json"), bytes);
writeFileSync(join(dir, "manifest.sig"), `${sig}\n`);
console.log(`release ${v.version} (${v.urgency ?? "normal"}${v.urgencyReason ? `, ${v.urgencyReason}` : ""}) signed, ${files.length} files:`);
for (const f of files) console.log(`  ${f.sha256}  ${f.size}  ${f.path}`);
for (const p of packages) console.log(`  ${p.sha256}  ${p.size}  ${p.name} (package)`);
