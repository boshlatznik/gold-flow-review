// GOLD FLOW Server, stage 8 (docs/specs/gold-flow-server.md §4): POST /api/server/discovery, the printers the server found.
// הוכחות: רק טוקן של שרת (בלי טוקן, מנותק, GET — לא); רק שרת עם תפקיד הדפסה (מודול printers), אחרת 403 ונרשם token_refused והסטטוס לא משתנה;
// מה שנשמר נוקה (בלי תווי בקרה, כתובות פרטיות בלבד, עד 100); כל רשימה (מקומית / ברשת) מחליפה רק את עצמה; hello לא מוחק אותה;
// "כבר באתר" נקבע לפי serverPrinterIds: ספק רואה רק את המדפסות של עצמו, שרת מפעל רק של המפעל; והמסך מציג אותן.
import assert from "node:assert/strict";
import { generateKeyPairSync, sign as cryptoSign, type KeyObject } from "node:crypto";
import { test } from "node:test";
import { raw, asUser, getSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { handleServerApi, serverViews, tokenMessage } from "@/lib/mes/gold-server.server";
import { MAX_PRINTERS_PER_PART, checkPrinterDiscovery, isLocalIpv4, printerFindings, serverMayCall } from "@/lib/mes/rules/gold-server";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const SECRET = "d".repeat(48);
let ipSeq = 0;
const call = async (action: string, o: { body?: unknown; token?: string; method?: string } = {}) => {
  const headers: Record<string, string> = { "content-type": "application/json", "x-forwarded-for": `10.7.${Math.floor(++ipSeq / 250)}.${ipSeq % 250}` };
  if (o.token) headers.authorization = `Bearer ${o.token}`;
  const method = o.method ?? "POST";
  const res = await handleServerApi(new Request(`http://x/api/server/${action}`, { method, headers, body: method === "POST" ? JSON.stringify(o.body ?? {}) : undefined }), action, new Date());
  return { status: res.status, body: (await res.json()) as any };
};

async function setup() {
  process.env.GOLD_SERVER_TOKEN_SECRET = SECRET;
  const owner = `sd-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים', $2, true)`, [owner, `${owner}@t.test`]);
  asUser(owner);
  const plantId = must(await api.bootstrap({ plantName: "מפעל גילוי" })).plantId as string;
  const partner = async (name: string) => {
    const id = `part-${crypto.randomUUID().slice(0, 8)}`;
    await raw(`insert into partners (id, plant_id, name, role) values ($1, $2, $3, 'supplier')`, [id, plantId, name]);
    return id;
  };
  return { owner, plantId, a: await partner("ספק א"), b: await partner("ספק ב") };
}

/** a paired server with a token; `modules` is what its first hello reports (the roles page's result) */
async function server(profile: string, modules: string[], partnerId = "") {
  const { code } = must(await api.createServerCode({ profile, name: "מחשב", partnerId }));
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const pair = await call("pair", { body: { code, publicKey: publicKey.export({ format: "der", type: "spki" }).toString("base64"), computer: "PC-1", os: "Windows 11", version: "0.7.0" } });
  assert.equal(pair.status, 200, JSON.stringify(pair.body));
  const serverId = pair.body.serverId as string;
  const n = await call("token", { body: { serverId } });
  const sig = (priv: KeyObject) => cryptoSign("sha256", tokenMessage(serverId, n.body.nonce), { key: priv, dsaEncoding: "ieee-p1363" }).toString("base64");
  const t = await call("token", { body: { serverId, nonce: n.body.nonce, signature: sig(privateKey) } });
  assert.equal(t.status, 200, JSON.stringify(t.body));
  const token = t.body.token as string;
  const h = await call("hello", { token, body: { version: "0.7.0", roles: [], modules, status: { host: "0.7.0", modules: { printers: { state: "running" } }, disk: { freeGb: 50 } } } });
  assert.equal(h.status, 200, JSON.stringify(h.body));
  return { serverId, token };
}

const lexmark = { name: "Lexmark Office", driver: "Lexmark Universal v2", port: "IP_10.20.30.51", ip: "10.20.30.51", shared: true };
const fax = { name: "Lexmark Universal Fax", driver: "Lexmark Universal v2", port: "IP_10.20.30.51", ip: "10.20.30.51", seenOnlyBy: "GOLD-SERVER\\pisga" };
const body = (part: "local" | "network", printers: unknown[], extra: Record<string, unknown> = {}) => ({ kind: "printers", part, at: "2026-12-07T08:00:00.000Z", networkOn: part === "network", printers, ...extra });

test("rules: what a server may report is cleaned; the list is bounded; only local addresses; the call rule lets the endpoint through for both kinds", () => {
  assert.deepEqual(checkPrinterDiscovery({ kind: "erp", part: "local", printers: [] }), { error: "kind" });
  assert.deepEqual(checkPrinterDiscovery({ kind: "printers", part: "other", printers: [] }), { error: "part" });
  assert.deepEqual(checkPrinterDiscovery({ kind: "printers", part: "local" }), { error: "printers" });
  assert.deepEqual(checkPrinterDiscovery(null), { error: "kind" });

  assert.equal(isLocalIpv4("10.20.30.5"), true);
  assert.equal(isLocalIpv4("172.16.4.4"), true);
  assert.equal(isLocalIpv4("172.32.4.4"), false);
  assert.equal(isLocalIpv4("192.168.1.1"), true);
  assert.equal(isLocalIpv4("8.8.8.8"), false, "an address on the internet is never kept");
  assert.equal(isLocalIpv4("10.20.30.256"), false);
  assert.equal(isLocalIpv4("not an ip"), false);

  const r = checkPrinterDiscovery(
    body("local", [
      { name: "HP\u0000 Laser\n", ip: "8.8.8.8", openPorts: [9100, 22, 631, 9100], shared: "yes", seenOnlyBy: "u".repeat(300), evil: "<script>" },
      { name: "HP\u0000 Laser\n", ip: "8.8.8.8", openPorts: [9100], seenOnlyBy: "u".repeat(300) },
      { name: "", ip: "" },
      "text",
      null,
      { name: "Net printer", ip: "192.168.1.9", openPorts: [631, 9100], seenOnlyBy: "someone" },
    ]),
  );
  assert.ok(!("error" in r));
  if ("error" in r) return;
  assert.equal(r.printers.length, 2, "the empty, the duplicate and the non-objects are dropped");
  assert.equal(r.printers[0]!.name, "HP  Laser", "control characters out");
  assert.equal(r.printers[0]!.ip, "", "not a local address");
  assert.deepEqual(r.printers[0]!.openPorts, [631, 9100], "only the two printer ports, once each");
  assert.equal(r.printers[0]!.shared, false, "only a real true counts");
  assert.equal(r.printers[0]!.seenOnlyBy.length, 80, "bounded");
  assert.ok(!("evil" in (r.printers[0] as object)), "unknown fields are dropped");
  const net = checkPrinterDiscovery(body("network", [{ name: "Net printer", ip: "192.168.1.9", seenOnlyBy: "someone" }]));
  assert.ok(!("error" in net) && net.printers[0]!.seenOnlyBy === "", "a network finding has no user");
  const big = checkPrinterDiscovery(body("local", Array.from({ length: 500 }, (_, i) => ({ name: `p${i}` }))));
  assert.ok(!("error" in big) && big.printers.length === MAX_PRINTERS_PER_PART, "at most 100 per list");

  assert.equal(serverMayCall({ kind: "plant", modules: ["print", "printers"] }, "/api/server/discovery"), true);
  assert.equal(serverMayCall({ kind: "supplier", modules: ["supplier-print", "printers"] }, "/api/server/discovery"), true);
  assert.equal(serverMayCall({ kind: "supplier", modules: ["printers"] }, "/api/server/discovery-all"), false, "a supplier has its list and no other");
  assert.deepEqual(printerFindings(null).local, []);
  assert.deepEqual(printerFindings({ discovery: { printers: { local: [{ name: "x", ip: "8.8.8.8", known: true }], networkOn: true } } }).local[0], { name: "x", driver: "", port: "", ip: "", model: "", shared: false, seenOnlyBy: "", openPorts: [], known: true });
});

test("the endpoint takes the server token only: no token, a bad token, GET and a revoked server are refused", async () => {
  await setup();
  const s = await server("print-only", ["print", "printers", "cache"]);
  assert.equal((await call("discovery", { body: body("local", [lexmark]) })).status, 401, "no token");
  assert.equal((await call("discovery", { token: "gfs_nonsense", body: body("local", [lexmark]) })).status, 401, "a made-up token");
  assert.equal((await call("discovery", { token: s.token, method: "GET" })).status, 405, "not GET");
  assert.equal((await call("discovery", { token: s.token, body: { kind: "printers", part: "local" } })).status, 400, "no list");
  assert.equal((await call("discovery", { token: s.token, body: body("local", [lexmark]) })).status, 200);
  must(await api.disconnectServer({ serverId: s.serverId }));
  const after = await call("discovery", { token: s.token, body: body("local", [lexmark]) });
  assert.equal(after.status, 401, "revoked: refused at once");
  assert.equal(after.body.revoked, true);
});

test("only a printing role: a server without the printers module gets 403, an event, and its status is untouched", async () => {
  await setup();
  const s = await server("main-server", ["backup", "monitor", "cache", "files"]);
  const r = await call("discovery", { token: s.token, body: body("local", [lexmark]) });
  assert.equal(r.status, 403);
  assert.equal(r.body.error, "no printing role");
  const sql = await getSql();
  const ev = await sql<{ detail: { reason: string } }>`select detail from server_events where server_id = ${s.serverId} and kind = 'token_refused' order by at desc limit 1`;
  assert.equal(ev[0]?.detail.reason, "no printing role");
  const st = await sql<{ status: any }>`select status from servers where id = ${s.serverId}`;
  assert.equal(st[0]!.status.discovery, undefined, "nothing was stored");
});

test("a plant print server: the local list and the network list are kept apart, each replaces only itself, and hello keeps them", async () => {
  const p = await setup();
  const s = await server("print-only", ["print", "printers", "cache"]);
  const sql = await getSql();
  // a printer the site already has for the plant, by its queue name; and one of a supplier's with the same queue name pattern
  await raw(`insert into printers (id, plant_id, name, queue_name, partner_id, active) values ($1, $2, 'מדפסת משרד', 'Lexmark Office', '', true)`, [crypto.randomUUID(), p.plantId]);
  await raw(`insert into printers (id, plant_id, name, queue_name, partner_id, active) values ($1, $2, 'פקס של ספק', 'Lexmark Universal Fax', $3, true)`, [crypto.randomUUID(), p.plantId, p.a]);

  const l = await call("discovery", { token: s.token, body: body("local", [lexmark, fax]) });
  assert.deepEqual([l.status, l.body.count, l.body.part], [200, 2, "local"]);
  let v = (await serverViews(sql, p.plantId)).find((x) => x.id === s.serverId)!;
  assert.deepEqual(v.printers.local.map((f) => [f.name, f.known]), [["Lexmark Office", true], ["Lexmark Universal Fax", false]], "known only against the plant's own printers, not a supplier's (serverPrinterIds)");
  assert.equal(v.printers.local[1]!.seenOnlyBy, "GOLD-SERVER\\pisga", "seen only by user X");
  assert.equal(v.printers.networkOn, false);
  assert.equal(v.printers.localAt, "2026-12-07T08:00:00.000Z");

  const n = await call("discovery", { token: s.token, body: body("network", [{ name: "Brother HL", ip: "10.20.30.77", model: "Brother HL-L2350DW", openPorts: [9100] }], { at: "2026-12-07T08:05:00.000Z" }) });
  assert.equal(n.status, 200);
  v = (await serverViews(sql, p.plantId)).find((x) => x.id === s.serverId)!;
  assert.equal(v.printers.local.length, 2, "the network list did not touch the local one");
  assert.deepEqual(v.printers.network.map((f) => [f.ip, f.model, f.openPorts]), [["10.20.30.77", "Brother HL-L2350DW", [9100]]]);
  assert.equal(v.printers.networkOn, true);

  const again = await call("discovery", { token: s.token, body: body("local", [lexmark], { at: "2026-12-07T09:00:00.000Z" }) });
  assert.equal(again.status, 200);
  v = (await serverViews(sql, p.plantId)).find((x) => x.id === s.serverId)!;
  assert.deepEqual(v.printers.local.map((f) => f.name), ["Lexmark Office"], "a new local list replaces the old one");
  assert.equal(v.printers.network.length, 1, "and still not the network one");

  // the routine hello replaces status, but not what discovery found
  const h = await call("hello", { token: s.token, body: { status: { host: "0.7.0", modules: { printers: { state: "running" } }, disk: { freeGb: 41.5 } } } });
  assert.equal(h.status, 200);
  v = (await serverViews(sql, p.plantId)).find((x) => x.id === s.serverId)!;
  assert.equal(v.diskFreeGb, 41.5, "hello's own fields are the new ones");
  assert.equal(v.printers.local.length, 1);
  assert.equal(v.printers.network.length, 1, "the findings survive hello");
  assert.equal(v.moduleStates.printers, "running", "the host reports the printers module's state");
});

test("a supplier's computer: allowed, and it is 'already on the site' only against its own supplier's printers", async () => {
  const p = await setup();
  const s = await server("external-supplier", ["supplier-print", "printers", "cache"], p.a);
  const q = async (partnerId: string, queue: string) => raw(`insert into printers (id, plant_id, name, queue_name, partner_id, active) values ($1, $2, $3, $4, $5, true)`, [crypto.randomUUID(), p.plantId, queue, queue, partnerId]);
  await q(p.a, "Office A");
  await q(p.b, "Office B");
  await q("", "Plant Printer");
  const r = await call("discovery", { token: s.token, body: body("local", [{ name: "Office A" }, { name: "Office B" }, { name: "Plant Printer" }, { name: "Other" }]) });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const v = (await serverViews(await getSql(), p.plantId)).find((x) => x.id === s.serverId)!;
  assert.deepEqual(v.printers.local.map((f) => [f.name, f.known]), [["Office A", true], ["Office B", false], ["Plant Printer", false], ["Other", false]]);
});

test("the screen: the owner sees the findings; 'search now' is the closed verb rediscover, delivered at the next hello", async () => {
  const p = await setup();
  const s = await server("print-only", ["print", "printers", "cache"]);
  await call("discovery", { token: s.token, body: body("local", [lexmark, fax]) });
  asUser(p.owner);
  const screen = must(await api.getServersScreen());
  const row = screen.servers.find((x) => x.id === s.serverId)!;
  assert.equal(row.printers.local.length, 2);
  assert.equal(row.modules.includes("printers"), true);
  must(await api.sendServerCommand({ serverId: s.serverId, verb: "rediscover", args: {} }));
  const h = await call("hello", { token: s.token, body: {} });
  assert.deepEqual(h.body.commands.map((c: any) => c.verb), ["rediscover"]);
  // a computer outside the printing roles has nothing to show
  const m = await server("main-server", ["backup", "monitor"]);
  asUser(p.owner);
  const mr = must(await api.getServersScreen()).servers.find((x) => x.id === m.serverId)!;
  assert.deepEqual([mr.printers.local.length, mr.printers.network.length, mr.printers.networkOn], [0, 0, false]);
});
