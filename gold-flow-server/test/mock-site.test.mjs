// The CI stand-in for the site answers the way the site does: the same code rules (src/lib/mes/rules/gold-server.ts), a P-256 SPKI key,
// one use per code, and the token signature checked over the site's message. If the stand-in drifted, the Windows install test
// would prove nothing about the real site.
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { test } from "node:test";
import { checkPrinterDiscovery, normalizeServerCode } from "../../src/lib/mes/rules/gold-server.ts";
import { normalize, startMockSite } from "./mock-site.mjs";

const post = async (site, path, body) => {
  const r = await fetch(`${site}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json(), date: r.headers.get("date") };
};

test("the stand-in reads a code exactly as the site does", () => {
  for (const c of ["7kq3-9xmp", "OIL0 0000", "7KQ3-9XM", "7KQ3-9XMU", "", "ABCD EFGH"]) assert.equal(normalize(c), normalizeServerCode(c), c);
});

test("pair once with a P-256 key, then a token for a signature over the site's message (P1363, what CNG gives)", async (t) => {
  const m = await startMockSite();
  t.after(() => m.server.close());
  const site = `http://127.0.0.1:${m.port}`;
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const spki = publicKey.export({ format: "der", type: "spki" }).toString("base64");
  assert.equal((await post(site, "/api/server/pair", { code: m.code, publicKey: "AAAA" })).status, 400, "a broken key");
  const p = await post(site, "/api/server/pair", { code: m.code.toLowerCase(), publicKey: spki, computer: "PC", os: "Windows", version: "0.2.0" });
  assert.equal(p.status, 200);
  assert.equal(p.body.kind, "plant");
  assert.ok(p.body.serverId && p.body.plantName);
  assert.equal((await post(site, "/api/server/pair", { code: m.code, publicKey: spki })).status, 400, "used once");
  const n = await post(site, "/api/server/token", { serverId: p.body.serverId });
  assert.ok(n.body.nonce && n.date, "a nonce and a Date header");
  const message = Buffer.from(`gold-flow-server/token\n${p.body.serverId}\n${n.body.nonce}`, "utf8");
  const signature = sign("sha256", message, { key: privateKey, dsaEncoding: "ieee-p1363" }).toString("base64");
  const bad = sign("sha256", Buffer.from("other"), { key: privateKey, dsaEncoding: "ieee-p1363" }).toString("base64");
  const n2 = await post(site, "/api/server/token", { serverId: p.body.serverId });
  assert.equal((await post(site, "/api/server/token", { serverId: p.body.serverId, nonce: n2.body.nonce, signature: bad })).status, 401, "a wrong signature");
  const tok = await post(site, "/api/server/token", { serverId: p.body.serverId, nonce: n.body.nonce, signature });
  assert.equal(tok.status, 200);
  assert.ok(tok.body.token);
  assert.equal((await post(site, "/api/server/token", { serverId: p.body.serverId, nonce: n.body.nonce, signature })).status, 401, "a nonce once");
  // hello only with the token
  const hello = async (token) => {
    const r = await fetch(`${site}/api/server/hello`, { method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify({ version: "0.4.0", roles: ["whatsapp"] }) });
    return { status: r.status, body: await r.json() };
  };
  assert.equal((await hello(null)).status, 401, "no token");
  assert.equal((await hello("gfs_forged")).status, 401, "a token the site did not issue");
  const h = await hello(tok.body.token);
  assert.equal(h.status, 200);
  assert.equal(h.body.latest, null);
  assert.deepEqual(h.body.commands, []);
});

test("listens on 127.0.0.1 only", async (t) => {
  const m = await startMockSite();
  t.after(() => m.server.close());
  assert.equal(m.server.address().address, "127.0.0.1");
});

test("discovery: the token only, a printing role only, the same shape the site accepts", async (t) => {
  const m = await startMockSite();
  t.after(() => m.server.close());
  const site = `http://127.0.0.1:${m.port}`;
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const p = await post(site, "/api/server/pair", { code: m.code, publicKey: publicKey.export({ format: "der", type: "spki" }).toString("base64"), computer: "PC", os: "Windows", version: "0.7.0" });
  const n = await post(site, "/api/server/token", { serverId: p.body.serverId });
  const signature = sign("sha256", Buffer.from(`gold-flow-server/token\n${p.body.serverId}\n${n.body.nonce}`, "utf8"), { key: privateKey, dsaEncoding: "ieee-p1363" }).toString("base64");
  const token = (await post(site, "/api/server/token", { serverId: p.body.serverId, nonce: n.body.nonce, signature })).body.token;
  const call = async (path, body, bearer = token) => {
    const r = await fetch(`${site}${path}`, { method: "POST", headers: { "content-type": "application/json", ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) }, body: JSON.stringify(body) });
    return r.status;
  };
  const body = { kind: "printers", part: "local", at: new Date().toISOString(), networkOn: false, printers: [{ name: "Lexmark Office", ip: "10.20.30.51" }] };
  assert.equal(await call("/api/server/discovery", body, null), 401, "no token");
  await call("/api/server/hello", { version: "0.7.0", modules: ["backup"] });
  assert.equal(await call("/api/server/discovery", body), 403, "no printing role");
  await call("/api/server/hello", { version: "0.7.0", modules: ["print", "printers"] });
  assert.equal(await call("/api/server/discovery", body), 200);
  assert.equal(await call("/api/server/discovery", { ...body, part: "elsewhere" }), 400);
  for (const [input, ok] of [[body, true], [{ ...body, part: "elsewhere" }, false], [{ ...body, kind: "erp" }, false], [{ ...body, printers: "x" }, false]]) assert.equal(!("error" in checkPrinterDiscovery(input)), ok);
});
