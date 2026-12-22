#!/usr/bin/env node
// A stand-in for the site's stage-3 pairing endpoints, on 127.0.0.1 only, for the CI install test (installer/ci-install-test.ps1) and
// test/mock-site.test.mjs. No test ever reaches the real site. It answers as src/lib/mes/gold-server.server.ts does:
//   POST /api/server/pair  { code, publicKey, ... } → { ok, serverId, plantName, kind, profile, suggestedModules }   one code, used once
//   POST /api/server/token { serverId } → { nonce };  { serverId, nonce, signature } → { token, expiresIn }   ECDSA P-256 over SHA-256
//   POST /api/server/hello, event, command-result   with that token only (Bearer); hello answers { latest: null, commands: [], poll: 15 }
//   POST /api/server/discovery { kind: "printers", part: "local" | "network", printers: [...] }   with that token only, and only for a server
//     whose last hello listed the "printers" module (a printing role); otherwise 403 "no printing role", as the site does (stage 8)
// The checks that matter are the site's own: the code read as normalizeServerCode reads it, the public key parsed as an SPKI P-256 key,
// and the signature verified over `gold-flow-server/token\n<serverId>\n<nonce>` (IEEE P1363 or DER).
//   node mock-site.mjs [--port 0] [--out file.json] [--log requests.jsonl] [--kind plant|supplier] [--profile print-only]
import { createPublicKey, randomBytes, randomUUID, verify } from "node:crypto";
import { appendFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export const normalize = (input) => {
  if (typeof input !== "string") return null;
  const raw = input.toUpperCase().replace(/[\s-]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
  return raw.length === 8 && [...raw].every((c) => CROCKFORD.includes(c)) ? raw : null;
};

export function parsePublicKey(input) {
  if (typeof input !== "string" || input.length > 2000) return null;
  try {
    const key = createPublicKey({ key: Buffer.from(input, "base64"), format: "der", type: "spki" });
    return key.asymmetricKeyType === "ec" && key.asymmetricKeyDetails?.namedCurve === "prime256v1" ? key : null;
  } catch {
    return null;
  }
}

export function startMockSite({ port = 0, kind = "plant", profile = kind === "supplier" ? "external-supplier" : "print-only", onRequest = () => {} } = {}) {
  const code = [...randomBytes(8)].map((b) => CROCKFORD[b % 32]).join("");
  const servers = new Map();
  const log = [];
  const server = createServer((req, res) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (c) => {
      body += c;
      if (body.length > 65536) req.destroy();
    });
    req.on("end", () => {
      const send = (status, value) => {
        res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
        res.end(JSON.stringify(value));
      };
      let input = {};
      try {
        input = JSON.parse(body || "{}");
      } catch {
        return send(400, { ok: false, error: "bad json" });
      }
      log.push({ path: req.url, keys: Object.keys(input) });
      const bearer = /^Bearer (.+)$/.exec(String(req.headers.authorization ?? ""))?.[1] ?? null;
      const authed = [...servers.values()].find((s) => s.tokens?.has(bearer));
      onRequest({ path: req.url, input, authed: !!authed });
      if (req.method !== "POST") return send(405, { ok: false, error: "method" });
      if (req.url === "/api/server/pair") {
        const key = parsePublicKey(input.publicKey);
        if (normalize(input.code) !== code || servers.size > 0 || !key) return send(400, { ok: false, error: "invalid or expired code" });
        const serverId = randomUUID();
        servers.set(serverId, { key, nonces: new Set(), computer: input.computer, version: input.version });
        return send(200, {
          ok: true,
          serverId,
          plantName: "אות הזהב (CI)",
          ...(kind === "supplier" ? { supplierName: "ספק בדיקה" } : {}),
          kind,
          profile,
          suggestedModules: kind === "supplier" ? ["supplier-print", "printers", "cache"] : ["print", "printers", "cache"],
        });
      }
      if (req.url === "/api/server/token") {
        const s = servers.get(String(input.serverId ?? ""));
        if (!s) return send(401, { ok: false, error: "unknown server" });
        if (input.nonce === undefined) {
          const nonce = randomBytes(18).toString("base64url");
          s.nonces.add(nonce);
          return send(200, { ok: true, nonce, expiresIn: 120 });
        }
        const nonce = String(input.nonce);
        if (!s.nonces.delete(nonce)) return send(401, { ok: false, error: "refused" });
        const sig = Buffer.from(String(input.signature ?? ""), "base64");
        const message = Buffer.from(`gold-flow-server/token\n${input.serverId}\n${nonce}`, "utf8");
        const ok = verify("sha256", message, { key: s.key, dsaEncoding: sig.length === 64 ? "ieee-p1363" : "der" }, sig);
        if (!ok) return send(401, { ok: false, error: "refused" });
        const tokenValue = `gfs_${randomBytes(24).toString("base64url")}`;
        (s.tokens ??= new Set()).add(tokenValue);
        return send(200, { ok: true, token: tokenValue, expiresIn: 3600 });
      }
      // the endpoints that need the token (the site's own rule: the device key's token, an hour)
      if (["/api/server/hello", "/api/server/event", "/api/server/command-result", "/api/server/discovery"].includes(req.url)) {
        if (!authed) return send(401, { ok: false, error: "token" });
        if (req.url === "/api/server/discovery") {
          if (!(authed.lastHello?.modules ?? []).includes("printers")) return send(403, { ok: false, error: "no printing role" });
          if (input.kind !== "printers" || !["local", "network"].includes(input.part) || !Array.isArray(input.printers)) return send(400, { ok: false, error: "kind" });
          (authed.discovery ??= {})[input.part] = input.printers;
          return send(200, { ok: true, part: input.part, count: input.printers.length });
        }
        if (req.url === "/api/server/hello") {
          authed.hellos = (authed.hellos ?? 0) + 1;
          authed.lastHello = input;
          return send(200, { ok: true, plantName: "אות הזהב (CI)", kind, modules: input.modules ?? [], latest: null, commands: [], poll: 15 });
        }
        return send(200, { ok: true });
      }
      return send(404, { ok: false, error: "not found" });
    });
  });
  return new Promise((resolve) =>
    server.listen(port, "127.0.0.1", () => resolve({ server, port: server.address().port, code: `${code.slice(0, 4)}-${code.slice(4)}`, servers, log })),
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const arg = (name, d) => {
    const i = process.argv.indexOf(`--${name}`);
    return i > 0 ? process.argv[i + 1] : d;
  };
  const logFile = arg("log", null);
  // what the CI install test reads back: one JSON line per request (the path, the body's keys, and a hello's version and roles)
  const onRequest = ({ path, input, authed }) => {
    if (!logFile) return;
    const line = { path, authed, keys: Object.keys(input), ...(path === "/api/server/hello" ? { version: input.version, roles: input.roles, modules: input.modules, status: input.status } : {}) };
    appendFileSync(logFile, `${JSON.stringify(line)}\n`);
  };
  const m = await startMockSite({ port: Number(arg("port", "0")), kind: arg("kind", "plant"), profile: arg("profile", undefined), onRequest });
  const out = arg("out", null);
  const info = JSON.stringify({ port: m.port, code: m.code, site: `http://127.0.0.1:${m.port}` });
  if (out) writeFileSync(out, info);
  console.log(info);
}
