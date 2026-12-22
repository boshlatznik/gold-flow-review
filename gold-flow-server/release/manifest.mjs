// The signed release manifest of GOLD FLOW Server (docs/specs/gold-flow-server.md §7). The ONLY trust anchor of an update is the
// Ed25519 release key: the host, the site and the release workflow all check the signature over the exact bytes of manifest.json
// (manifest.sig is base64 of the 64-byte signature). A Blob URL, a site answer or a "latest" field gives no trust by itself.
//
//   { "format": 1, "product": "gold-flow-server", "version": "0.3.0", "urgency": "normal" | "critical", "urgencyReason": "",
//     "minHost": "0.3.0", "keyId": "<16 hex>", "files": [ { "path": "core.mjs", "sha256": "<hex>", "size": 123 }, … ] }
//
// What a manifest carries: the Node core and its modules (app/dist). Since 0.24.0 (the owner 15.12: "למה אי אפשר לבצע עדכונים אוטומטיים")
// it may also name the release's install packages, "packages": [ { "kind": "classic" | "msix" | "cer", "name": "GoldFlowServer-classic.zip",
// "sha256": "<hex>", "size": 123 } ], published next to the manifest. The host's updater (host/src/Update/HostUpdater.cs) installs the
// classic zip only when the signed manifest names it with this hash. No file of Hashavshevet ever enters a release.
import { createHash, createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

export const FORMAT = 1;
export const URGENCIES = ["normal", "critical"];
/** the site's server_releases.urgency_reason check (migration 0324) */
export const URGENCY_REASONS = ["security", "printing-broken", "sync-broken"];
const VERSION_RE = /^\d{1,3}\.\d{1,3}\.\d{1,4}$/;
const SPKI_ED25519 = Buffer.from("302a300506032b6570032100", "hex");

/**
 * No Hashavshevet in a release, ever, but a part that had its own stage with the owner's yes (§7, §10): no file from public/hashavshevet, no
 * hash-*.ps1, nothing named after Hashavshevet / WizSoft / Masofon. Checked on the paths and on the contents.
 * The one exception is the erp-hashavshevet module bundle itself (modules/erp-hashavshevet.mjs), since stage 13, and only while its
 * contents stay inside ERP_PARTS: read-only discovery (stage 13), read-only queries in watch mode (stage 14) and the customer accounts
 * round (0.23.0), whose one write is the host's own statement.
 */
export const FORBIDDEN_PATH = /(^|\/)(hashavshevet|erp-hashavshevet(?!\.mjs$)|hash-[a-z-]*\.ps1|run\.ps1|masofon)/i;
/**
 * The Hashavshevet parts compiled into this version, each with the stage that brought it and the owner's yes on its PR (§10). The erp bundle
 * may hold nothing beyond them: discovery reads names, sizes and dates; the queries build SELECT statements that the host runs (the
 * bundle holds no SQL driver and opens no socket: its SQL goes to the host over IPC, host/src/Erp/ErpSql.cs). It starts no program and
 * writes none of Hashavshevet's interface files. "accounts" (0.23.0, the owner 13.12 path B): a customer account's card goes to the host, which
 * writes it by its own fixed statement (host/src/Erp/ErpAccounts.cs); the bundle still holds no SQL text that writes. A later part
 * (backups, the writer) changes this list in its own stage.
 */
export const ERP_PARTS = ["discovery", "queries", "accounts"];
export const ERP_BUNDLE = "modules/erp-hashavshevet.mjs";
export const ERP_FORBIDDEN_TEXT = [/\bnode:child_process\b|\bchild_process\b/, /\bnode:net\b|\bnode:dgram\b|\bnode:tls\b/, /\btedious\b|\bmssql\b|\bodbc\b/i, /\b(HESHIN|ITEMIN|IMOVEIN)\b/i, /\.prm\b/i];
export const FORBIDDEN_TEXT = [/public\/hashavshevet\//i, /\bhash-sync\.ps1\b/i, /\bhash-query\.ps1\b/i, /\bMasofon2?\b/i, /\bWIZSOFT\b/];
/** only the bundles: no script for Windows to run, no native addon */
export const ALLOWED_FILE = /^(?:core\.mjs|files\.json|modules\/[a-z0-9-]+\.mjs)$/;

/**
 * The trusted public keys: one base64 line each (32 raw bytes). Usually one; two while the key is rotated (KEY.md). "none" or no
 * line: no key, and every release is refused.
 */
export function readPublicKeys(text) {
  const lines = String(text ?? "").split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#") && l !== "none");
  return lines.map((line) => {
    const raw = Buffer.from(line, "base64");
    if (raw.length !== 32) throw new Error("release-key.pub: not a base64 Ed25519 public key of 32 bytes");
    return raw;
  });
}

/** the first trusted key, or null (kept for callers that need one) */
export const readPublicKey = (text) => readPublicKeys(text)[0] ?? null;

/** the public half of a private key, raw */
export const publicOf = (privatePem) => createPublicKey(createPrivateKey(privatePem)).export({ format: "der", type: "spki" }).subarray(12);

export const keyId = (rawPublic) => createHash("sha256").update(rawPublic).digest("hex").slice(0, 16);
const publicKeyObject = (rawPublic) => createPublicKey({ key: Buffer.concat([SPKI_ED25519, rawPublic]), format: "der", type: "spki" });

/** every file of the bundle folder, sorted, with its sha256 and size; refuses anything that is not a bundle or that is Hashavshevet */
export function listFiles(dist) {
  const out = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir).sort()) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else out.push(full);
    }
  };
  walk(dist);
  return out.map((full) => {
    const path = relative(dist, full).split(sep).join("/");
    const bytes = readFileSync(full);
    const problem = checkFile(path, bytes);
    if (problem) throw new Error(problem);
    return { path, sha256: createHash("sha256").update(bytes).digest("hex"), size: bytes.length };
  });
}

/** null, or why this file may not be in a release */
export function checkFile(path, bytes) {
  if (FORBIDDEN_PATH.test(path)) return `${path}: a Hashavshevet file may not be in a release`;
  if (!ALLOWED_FILE.test(path)) return `${path}: only the core, its modules and files.json go into a release`;
  const text = bytes.toString("utf8");
  const hit = FORBIDDEN_TEXT.find((re) => re.test(text));
  if (hit) return `${path}: mentions ${hit.source}: no Hashavshevet code in a release`;
  if (path === ERP_BUNDLE) {
    const erp = ERP_FORBIDDEN_TEXT.find((re) => re.test(text));
    if (erp) return `${path}: uses ${erp.source}: beyond the Hashavshevet parts approved for this version (${ERP_PARTS.join(", ")})`;
  }
  return null;
}

/** the install packages a manifest may name, each by its fixed file name next to manifest.json */
export const PACKAGES = { classic: "GoldFlowServer-classic.zip", msix: "GoldFlowServer.msix", cer: "GoldFlowServer.cer" };

/** null, or what is wrong with one "packages" entry */
export function checkPackage(p) {
  if (!p || typeof p !== "object" || !Object.hasOwn(PACKAGES, p.kind)) return `package kind "${p?.kind}" is not ${Object.keys(PACKAGES).join(", ")}`;
  if (p.name !== PACKAGES[p.kind]) return `package ${p.kind} must be named ${PACKAGES[p.kind]}`;
  if (!/^[0-9a-f]{64}$/.test(String(p.sha256)) || !Number.isInteger(p.size) || p.size <= 0) return `package ${p.kind} has no sha256 or size`;
  return null;
}

/** the "packages" entries for the install files found in dir (any of the three), sorted by kind */
export function listPackages(dir) {
  const out = [];
  for (const [kind, name] of Object.entries(PACKAGES)) {
    let st;
    try {
      st = statSync(join(dir, name));
    } catch {
      continue;
    }
    if (!st.isFile()) continue;
    out.push({ kind, name, sha256: createHash("sha256").update(readFileSync(join(dir, name))).digest("hex"), size: st.size });
  }
  return out.sort((a, b) => a.kind.localeCompare(b.kind));
}

/** null, or what is wrong with version.json's release fields */
export function checkRelease({ version, urgency = "normal", urgencyReason = "" }) {
  if (!VERSION_RE.test(String(version))) return `version "${version}" is not x.y.z`;
  if (!URGENCIES.includes(urgency)) return `urgency "${urgency}" is not normal or critical`;
  if (urgency === "critical" && !URGENCY_REASONS.includes(urgencyReason)) return `a critical release needs urgencyReason: ${URGENCY_REASONS.join(", ")}`;
  if (urgency === "normal" && urgencyReason) return "a normal release has no urgencyReason";
  return null;
}

/** the manifest's bytes (what is signed): stable key order, UTF-8 without a BOM, one trailing newline */
export function manifestBytes({ version, urgency = "normal", urgencyReason = "", minHost, rawPublic, files, packages = [] }) {
  const problem = checkRelease({ version, urgency, urgencyReason });
  if (problem) throw new Error(problem);
  if (!files.length) throw new Error("a release with no file");
  for (const p of packages) {
    const bad = checkPackage(p);
    if (bad) throw new Error(bad);
  }
  const m = { format: FORMAT, product: "gold-flow-server", version, urgency, urgencyReason, minHost: minHost ?? version, keyId: keyId(rawPublic), files };
  // only when there are packages: a release without them keeps the exact bytes it had before 0.24.0
  if (packages.length) m.packages = packages.map(({ kind, name, sha256, size }) => ({ kind, name, sha256, size }));
  return Buffer.from(`${JSON.stringify(m, null, 2)}\n`, "utf8");
}

/** the signature, base64. privatePem: the release key, from the environment of server-release.yml only */
export function signManifest(bytes, privatePem, rawPublic) {
  const key = createPrivateKey(privatePem);
  const sig = sign(null, bytes, key);
  if (!verify(null, bytes, publicKeyObject(rawPublic), sig)) throw new Error("the release key does not match release/release-key.pub");
  return sig.toString("base64");
}

/** the parsed manifest when one trusted key's signature holds over these exact bytes and the content is sound, else an Error */
export function verifyManifest(bytes, signatureB64, trusted) {
  const list = Array.isArray(trusted) ? trusted : [trusted];
  const sig = Buffer.from(String(signatureB64 ?? "").trim(), "base64");
  const key = sig.length === 64 ? list.find((k) => verify(null, bytes, publicKeyObject(k), sig)) : undefined;
  if (!key) throw new Error("the manifest signature does not verify");
  const m = JSON.parse(bytes.toString("utf8"));
  if (m.format !== FORMAT || m.product !== "gold-flow-server") throw new Error("not a GOLD FLOW Server manifest");
  if (m.keyId !== keyId(key)) throw new Error("signed for another key id");
  const problem = checkRelease(m);
  if (problem) throw new Error(problem);
  for (const f of m.files ?? []) {
    if (!/^[0-9a-f]{64}$/.test(f.sha256) || !Number.isInteger(f.size) || FORBIDDEN_PATH.test(f.path) || !ALLOWED_FILE.test(f.path)) throw new Error(`file entry ${f.path} is not allowed`);
  }
  if (m.packages !== undefined && !Array.isArray(m.packages)) throw new Error("packages is not a list");
  for (const p of m.packages ?? []) {
    const bad = checkPackage(p);
    if (bad) throw new Error(bad);
  }
  return m;
}
