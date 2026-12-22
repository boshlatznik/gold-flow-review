#!/usr/bin/env node
// Test releases for the host's tests (host/tests/UpdateTests.cs), signed by release/manifest.mjs with a THROWAWAY test key made here.
// Only its public half is kept (test-key.pub); the private half is never written. This is not the release key: no server trusts it.
//   node test/fixtures/release/make.mjs     (again only when the manifest format changes)
import { createHash, generateKeyPairSync } from "node:crypto";
import { crc32 } from "node:zlib";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { keyId, signManifest } from "../../../release/manifest.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const raw = publicKey.export({ format: "der", type: "spki" }).subarray(12);
const pem = privateKey.export({ format: "pem", type: "pkcs8" });
writeFileSync(join(here, "test-key.pub"), `# THROWAWAY test key of test/fixtures/release (not the release key)\n${raw.toString("base64")}\n`);

const release = (name, version, files, extra = {}) => {
  const dir = join(here, name);
  rmSync(dir, { recursive: true, force: true });
  const list = Object.entries(files).map(([path, text]) => {
    const bytes = Buffer.from(text, "utf8");
    mkdirSync(dirname(join(dir, "files", path)), { recursive: true });
    writeFileSync(join(dir, "files", path), bytes);
    return { path, sha256: createHash("sha256").update(bytes).digest("hex"), size: bytes.length };
  });
  // written by hand (not manifestBytes) so a test can also hold a manifest the tooling itself would refuse
  const m = { format: 1, product: "gold-flow-server", version, urgency: "normal", urgencyReason: "", minHost: "0.1.0", keyId: keyId(raw), files: list, ...extra };
  const bytes = Buffer.from(`${JSON.stringify(m, null, 2)}\n`, "utf8");
  writeFileSync(join(dir, "manifest.json"), bytes);
  writeFileSync(join(dir, "manifest.sig"), `${signManifest(bytes, pem, raw)}\n`);
};
const core = (v) => `// test release ${v}\nprocess.stdout.write(JSON.stringify({ t: "state", core: { version: "${v}" }, modules: {} }) + "\\n");\n`;
release("r1", "0.9.1", { "core.mjs": core("0.9.1"), "files.json": "{}\n", "modules/heartbeat.mjs": "// hb 1\n" });
release("r2", "0.9.2", { "core.mjs": core("0.9.2"), "files.json": "{}\n", "modules/heartbeat.mjs": "// hb 2\n" });
release("r3", "0.9.3", { "core.mjs": core("0.9.3"), "files.json": "{}\n" });
release("new-host", "0.9.4", { "core.mjs": core("0.9.4") }, { minHost: "9.0.0" });
// a Hashavshevet file the release rule refuses even signed (since stage 13 the erp-hashavshevet bundle itself may be in a release)
release("hashavshevet", "0.9.5", { "core.mjs": core("0.9.5"), "modules/masofon.mjs": "// no\n" });
// a classic install package (0.24.0 host auto-update, host/src/Update/HostUpdater.cs): a stored zip, the layout build-classic.ps1 makes
const zip = (entries) => {
  const local = [];
  const central = [];
  let offset = 0;
  for (const [name, text] of Object.entries(entries)) {
    const n = Buffer.from(name, "utf8");
    const d = Buffer.from(text, "utf8");
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt32LE(crc32(d), 14); h.writeUInt32LE(d.length, 18); h.writeUInt32LE(d.length, 22); h.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt32LE(crc32(d), 16); c.writeUInt32LE(d.length, 20); c.writeUInt32LE(d.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(offset, 42);
    local.push(h, n, d);
    central.push(c, n);
    offset += 30 + n.length + d.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(central.length / 2, 8); end.writeUInt16LE(central.length / 2, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, cd, end]);
};
const classic = zip({ "install.ps1": "# test install 0.9.6\n", "GoldFlowServer.exe": "test exe 0.9.6\n", "app/core.mjs": core("0.9.6"), "runtime/node.exe": "node\n" });
const pkg = (bytes) => ({ kind: "classic", name: "GoldFlowServer-classic.zip", sha256: createHash("sha256").update(bytes).digest("hex"), size: bytes.length });
release("with-host", "0.9.6", { "core.mjs": core("0.9.6") }, { packages: [pkg(classic)] });
writeFileSync(join(here, "with-host", "GoldFlowServer-classic.zip"), classic);
console.log("test releases signed with a throwaway key");
