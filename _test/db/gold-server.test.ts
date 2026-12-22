// GOLD FLOW Server, צד האתר (docs/specs/gold-flow-server.md §3, §5a, §7, §9; הבעלים 1.12.2026: "תוכנה אחת עושה הכל").
// הוכחות: בלי GOLD_SERVER_TOKEN_SECRET הכול סגור (503, אין קוד, המסך יודע); קוד חד-פעמי של 8 תווים לרבע שעה, שבמסד רק ה־HMAC שלו;
// חיבור עם מפתח ציבורי ECDSA P-256 בלבד; טוקן רק בחתימת המכשיר על nonce של האתר, ו־nonce לא עובד פעמיים; הגבלת ניסיונות לכל IP ולכל קוד;
// ניתוק סוגר מיד; פקודות רק מהרשימה הסגורה (גם במסד); שרת של ספק קשור לספק שלו ורואה רק את העבודות של המדפסות שלו.
import assert from "node:assert/strict";
import { generateKeyPairSync, sign as cryptoSign, type KeyObject } from "node:crypto";
import { test } from "node:test";
import { raw, asUser, getSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { TOKEN_REFUSALS_LOGGED, codeHash, handleServerApi, recordRelease, releaseKeyId, serverMayTakeJob, serverPrinterIds, tokenMessage, verifyToken } from "@/lib/mes/gold-server.server";
import { RELEASE_PUBLIC_KEYS } from "@/lib/mes/rules/gold-server-release";
import {
  PAIR_TRIES_PER_IP_HOUR,
  checkCommand,
  codeFromBytes,
  modulesFor,
  normalizeServerCode,
  releaseFor,
  rolesFor,
  serverMayCall,
  serverState,
  suggestedModules,
  type ReleaseRow,
} from "@/lib/mes/rules/gold-server";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const SECRET = "k".repeat(48);
const on = () => (process.env.GOLD_SERVER_TOKEN_SECRET = SECRET);
const off = () => delete process.env.GOLD_SERVER_TOKEN_SECRET;

let ipSeq = 0;
const freshIp = () => `10.0.${Math.floor(++ipSeq / 250)}.${ipSeq % 250}`;

const call = async (action: string, o: { body?: unknown; token?: string; ip?: string; method?: string; now?: Date } = {}) => {
  const headers: Record<string, string> = { "content-type": "application/json", "x-forwarded-for": o.ip ?? freshIp() };
  if (o.token) headers.authorization = `Bearer ${o.token}`;
  const res = await handleServerApi(
    new Request(`http://x/api/server/${action}`, { method: o.method ?? "POST", headers, body: (o.method ?? "POST") === "POST" ? JSON.stringify(o.body ?? {}) : undefined }),
    action,
    o.now ?? new Date(),
  );
  return { status: res.status, body: (await res.json()) as any };
};

function deviceKey(): { pub: string; priv: KeyObject } {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  return { pub: publicKey.export({ format: "der", type: "spki" }).toString("base64"), priv: privateKey };
}
const signNonce = (priv: KeyObject, serverId: string, nonce: string) => cryptoSign("sha256", tokenMessage(serverId, nonce), { key: priv, dsaEncoding: "ieee-p1363" }).toString("base64");

async function getToken(serverId: string, priv: KeyObject, now = new Date()): Promise<string> {
  const n = await call("token", { body: { serverId }, now });
  assert.equal(n.status, 200, JSON.stringify(n.body));
  const t = await call("token", { body: { serverId, nonce: n.body.nonce, signature: signNonce(priv, serverId, n.body.nonce) }, now });
  assert.equal(t.status, 200, JSON.stringify(t.body));
  return t.body.token as string;
}

async function setup() {
  on();
  const owner = `gs-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים', $2, true)`, [owner, `${owner}@t.test`]);
  asUser(owner);
  const plantId = must(await api.bootstrap({ plantName: "מפעל שרתים" })).plantId as string;
  const partner = async (name: string) => {
    const id = `part-${crypto.randomUUID().slice(0, 8)}`;
    await raw(`insert into partners (id, plant_id, name, role) values ($1, $2, $3, 'supplier')`, [id, plantId, name]);
    return id;
  };
  return { owner, plantId, a: await partner("ספק א"), b: await partner("ספק ב") };
}

async function pairWith(profile: string, o: { partnerId?: string; roles?: string[]; name?: string } = {}) {
  const { code } = must(await api.createServerCode({ profile, name: o.name ?? "מחשב", partnerId: o.partnerId ?? "" }));
  const key = deviceKey();
  const r = await call("pair", { body: { code, publicKey: key.pub, computer: "PC-1", os: "Windows 11", version: "0.1.0", roles: o.roles } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return { serverId: r.body.serverId as string, key, body: r.body, code };
}

test("rules: roles and modules follow the kind; Crockford code; the command list is closed; who may call what; which release", () => {
  assert.deepEqual(rolesFor("supplier", ["main", "supplier-print", "erp"]), ["supplier-print"]);
  assert.deepEqual(rolesFor("plant", ["main", "supplier-print", "whatsapp", "bogus"]), ["main", "whatsapp"]);
  assert.deepEqual(modulesFor("supplier", ["backup", "whatsapp", "supplier-print", "printers", "erp-hashavshevet"]), ["printers", "supplier-print"]);
  assert.deepEqual(modulesFor("plant", ["supplier-print", "print"]), ["print"]);
  assert.deepEqual(suggestedModules("external-supplier").sort(), ["cache", "printers", "supplier-print"]);
  assert.ok(!suggestedModules("gold-server").includes("erp-hashavshevet"));

  assert.equal(normalizeServerCode("7kq3-9xmp"), "7KQ39XMP");
  assert.equal(normalizeServerCode("OIL0-0000"), "0110" + "0000");
  assert.equal(normalizeServerCode("7KQ3-9XM"), null);
  assert.equal(normalizeServerCode("7KQ3-9XMU"), null); // U is not Crockford
  assert.equal(codeFromBytes(new Uint8Array(8).fill(255)).length, 8);

  for (const bad of ["run", "exec", "shell", "script", "sql", "add-role", "", 7]) assert.ok("error" in checkCommand("plant", bad, {}), String(bad));
  assert.deepEqual(checkCommand("plant", "selftest", { cmd: "rm -rf /" }), { verb: "selftest", args: {} });
  assert.deepEqual(checkCommand("plant", "pin", { version: "1.2.3", url: "http://evil" }), { verb: "pin", args: { version: "1.2.3" } });
  assert.ok("error" in checkCommand("plant", "pin", { version: "1.2.3; rm" }));
  // "" takes the pin off (the owner's "Unpin" button, 16.12); anything else still has to be a version
  assert.deepEqual(checkCommand("plant", "pin", { version: "" }), { verb: "pin", args: { version: "" } });
  assert.deepEqual(checkCommand("plant", "pin", {}), { verb: "pin", args: { version: "" } });
  assert.ok("error" in checkCommand("plant", "pin", { version: "latest" }));
  assert.ok("error" in checkCommand("supplier", "cutover", { module: "whatsapp", mode: "live" }));
  // stage 11: Hashavshevet moves part by part in its own stages, never by a cutover from the screen
  for (const mode of ["watch", "parity", "live"]) assert.deepEqual(checkCommand("plant", "cutover", { module: "erp-hashavshevet", mode }), { error: "erp-part" }, mode);
  assert.deepEqual(checkCommand("supplier", "cutover", { module: "supplier-print", mode: "parity" }), { verb: "cutover", args: { module: "supplier-print", mode: "parity" } });

  const sup = { kind: "supplier" as const, modules: ["supplier-print", "printers"] };
  for (const p of ["/api/server/hello", "/api/server/release/1.0.0", "/api/print-agent/jobs", "/api/print-agent/result"]) assert.equal(serverMayCall(sup, p), true, p);
  for (const p of ["/api/meals-relay/jobs", "/api/gold-host/backup", "/api/hash-sync/next", "/api/hash-query/x", "/api/server/parity", "/api/files/x"]) assert.equal(serverMayCall(sup, p), false, p);
  const plant = { kind: "plant" as const, modules: ["backup"] };
  assert.equal(serverMayCall(plant, "/api/gold-host/backup"), true);
  assert.equal(serverMayCall(plant, "/api/meals-relay/jobs"), false, "WhatsApp module not on");
  assert.equal(serverMayCall({ kind: "plant", modules: ["whatsapp"] }, "/api/meals-relay/jobs"), true);
  assert.equal(serverMayCall({ kind: "plant", modules: ["erp-hashavshevet"] }, "/api/hash-sync/next"), false, "Hashavshevet only with the nhs_ key");

  const now = new Date("2026-12-01T10:00:00Z");
  const rel = (version: string, urgency: "normal" | "critical", hoursAgo: number, paused = false): ReleaseRow => ({ version, urgency, paused, publishedAt: new Date(now.getTime() - hoursAgo * 3600_000).toISOString(), manifestUrl: `u/${version}`, manifestSha256: "0".repeat(64) });
  const list = [rel("1.0.0", "normal", 48), rel("1.1.0", "normal", 2)];
  assert.equal(releaseFor({ ring: "first", pinnedVersion: "" }, list, now)?.version, "1.1.0");
  assert.equal(releaseFor({ ring: "main", pinnedVersion: "" }, list, now)?.version, "1.0.0", "normal waits 24 h outside GOLD-SERVER");
  assert.equal(releaseFor({ ring: "main", pinnedVersion: "" }, [...list, rel("1.1.1", "critical", 0)], now)?.version, "1.1.1", "critical goes to all at once");
  assert.equal(releaseFor({ ring: "first", pinnedVersion: "" }, [rel("1.0.0", "normal", 48), rel("1.1.0", "normal", 2, true)], now)?.version, "1.0.0", "a paused release is not offered");
  assert.equal(releaseFor({ ring: "main", pinnedVersion: "1.0.0" }, [...list, rel("1.1.1", "critical", 0)], now)?.version, "1.0.0", "pinned ignores latest");
  // with GOLD-SERVER there, a normal release reaches the rest only 24 healthy hours after it applied it there (not after publishing)
  const ago = (h: number) => new Date(now.getTime() - h * 3600_000).toISOString();
  assert.equal(releaseFor({ ring: "main", pinnedVersion: "" }, list, now, { exists: true, appliedAt: {} }), null, "GOLD-SERVER has not taken either: nothing for the rest");
  assert.equal(releaseFor({ ring: "main", pinnedVersion: "" }, list, now, { exists: true, appliedAt: { "1.0.0": ago(30), "1.1.0": ago(23) } })?.version, "1.0.0", "1.1.0 only 23 h on GOLD-SERVER");
  assert.equal(releaseFor({ ring: "main", pinnedVersion: "" }, list, now, { exists: true, appliedAt: { "1.0.0": ago(30), "1.1.0": ago(25) } })?.version, "1.1.0", "25 healthy hours: promoted");
  assert.equal(releaseFor({ ring: "main", pinnedVersion: "" }, [rel("1.1.0", "normal", 48, true)], now, { exists: true, appliedAt: { "1.1.0": ago(30) } }), null, "a release a rollback paused is never promoted");
  assert.equal(releaseFor({ ring: "main", pinnedVersion: "" }, [rel("1.2.0", "critical", 0)], now, { exists: true, appliedAt: {} })?.version, "1.2.0", "critical does not wait for GOLD-SERVER");
  // 15.12 MAIN SERVER: on 0.22.0 (host 0.24.1) it was offered 0.21.x as they came due, downgraded and failed twice. Only a pin goes back.
  const due2 = { exists: true, appliedAt: { "1.0.0": ago(30), "1.1.0": ago(30) } };
  assert.equal(releaseFor({ ring: "main", pinnedVersion: "", running: "1.2.0" }, list, now, due2), null, "never an older release than the one running");
  assert.equal(releaseFor({ ring: "main", pinnedVersion: "", running: "1.0.0", host: "1.1.5" }, list, now, due2), null, "never older than the installed host's own bundle");
  assert.equal(releaseFor({ ring: "main", pinnedVersion: "", running: "1.0.0", host: "1.1.0" }, list, now, due2)?.version, "1.1.0", "the same as the host is fine");
  assert.equal(releaseFor({ ring: "main", pinnedVersion: "", running: "1.0.0", host: "x<script>" }, list, now, due2)?.version, "1.1.0", "a bad host string is ignored");
  assert.equal(releaseFor({ ring: "main", pinnedVersion: "1.0.0", running: "1.2.0" }, list, now, due2)?.version, "1.0.0", "a pin still goes back");
  assert.equal(serverState({ revokedAt: null, lastHelloAt: new Date(now.getTime() - 60_000).toISOString() }, now), "online");
  // hello every 15 minutes (the owner 2.12: "כל דקה דיווח זה מוגזם!"): amber after 20 minutes without one, red after 35, not after 2
  const seen = (min: number) => serverState({ revokedAt: null, lastHelloAt: new Date(now.getTime() - min * 60_000).toISOString() }, now);
  assert.equal(seen(11), "online", "11 minutes is a normal gap now");
  assert.equal(seen(19), "online");
  assert.equal(seen(21), "late", "amber");
  assert.equal(seen(34), "late");
  assert.equal(seen(36), "silent", "red");
});

test("fails closed without GOLD_SERVER_TOKEN_SECRET: every endpoint 503, no code can be made, the screen knows", async () => {
  await setup();
  const paired = await pairWith("print-only");
  const token = await getToken(paired.serverId, paired.key.priv);
  off();
  try {
    for (const action of ["pair", "token", "hello", "command-result", "event"]) assert.equal((await call(action, { body: {}, token })).status, 503, action);
    assert.equal((await call("release/1.0.0", { method: "GET", token })).status, 503);
    const r = await api.createServerCode({ profile: "print-only", name: "x", partnerId: "" });
    assert.equal(r.ok, false);
    assert.match((r as { error: string }).error, /GOLD_SERVER_TOKEN_SECRET/);
    assert.equal(must(await api.getServersScreen()).configured, false);
    process.env.GOLD_SERVER_TOKEN_SECRET = "short";
    assert.equal((await call("hello", { token })).status, 503, "a short secret counts as not set");
  } finally {
    on();
  }
  assert.equal(must(await api.getServersScreen()).configured, true);
});

test("time (13.12): the site's clock in ms for the server's self-test, no token, no database; only with the pairing secret, like every address", async () => {
  on();
  const at = new Date("2026-12-13T18:00:00.123Z");
  for (const method of ["GET", "POST"]) {
    const r = await call("time", { method, now: at });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { ok: true, now: at.getTime() });
  }
  off();
  assert.equal((await call("time", { now: at })).status, 503);
  on();
});

test("pairing: one-time 8-char code, only its HMAC stored; ECDSA P-256 public key only; the answer names the plant", async () => {
  const s = await setup();
  const { code, expiresAt } = must(await api.createServerCode({ profile: "gold-server", name: "GOLD-SERVER", partnerId: "" }));
  assert.match(code, /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
  const minutes = (new Date(expiresAt).getTime() - Date.now()) / 60_000;
  assert.ok(minutes > 14 && minutes <= 15, String(minutes));
  const plain = code.replace("-", "");
  const stored = (await raw(`select code_hash from server_pair_codes where plant_id = $1`, [s.plantId])) as { code_hash: string }[];
  assert.equal(stored.length, 1);
  assert.equal(stored[0]!.code_hash, codeHash(SECRET, plain));
  const dump = JSON.stringify(await raw(`select * from server_pair_codes`));
  assert.ok(!dump.includes(plain) && !dump.includes(code), "the code itself is nowhere in the table");

  // RSA key, garbage: refused, and the code still works after (tries < 5)
  const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 }).publicKey.export({ format: "der", type: "spki" }).toString("base64");
  assert.equal((await call("pair", { body: { code, publicKey: rsa } })).status, 400);
  assert.equal((await call("pair", { body: { code, publicKey: "AAAA" } })).status, 400);

  const key = deviceKey();
  const r = await call("pair", { body: { code: code.toLowerCase(), publicKey: key.pub, computer: "GOLD-SERVER", os: "Windows Server 2019", version: "0.1.0", roles: ["main", "print", "whatsapp", "supplier-print"] } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.plantName, "מפעל שרתים");
  assert.equal(r.body.kind, "plant");
  assert.equal(r.body.profile, "gold-server");
  assert.ok(r.body.suggestedModules.includes("whatsapp"));
  const row = (await raw(`select kind, partner_id, public_key, roles, ring, paired_by from servers where id = $1`, [r.body.serverId]))[0] as any;
  assert.equal(row.kind, "plant");
  assert.equal(row.partner_id, "");
  assert.equal(row.public_key, key.pub);
  assert.deepEqual(row.roles, ["main", "print", "whatsapp"], "a plant computer never gets the supplier role");
  assert.equal(row.ring, "first");
  assert.equal(row.paired_by, s.owner);
  assert.deepEqual(((await raw(`select kind from server_events where server_id = $1`, [r.body.serverId])) as { kind: string }[]).map((e) => e.kind), ["paired"]);

  // once only
  const again = await call("pair", { body: { code, publicKey: deviceKey().pub } });
  assert.equal(again.status, 400);
  assert.equal(again.body.error, "invalid or expired code");
  // unknown code: the same answer (nothing tells which)
  assert.equal((await call("pair", { body: { code: "ZZZZ-ZZZZ", publicKey: deviceKey().pub } })).body.error, "invalid or expired code");
});

test("pairing: an expired code is refused; five bad keys burn a code; 20 tries per IP per hour", async () => {
  await setup();
  const { code } = must(await api.createServerCode({ profile: "print-only", name: "", partnerId: "" }));
  const later = new Date(Date.now() + 16 * 60_000);
  assert.equal((await call("pair", { body: { code, publicKey: deviceKey().pub }, now: later })).status, 400, "16 minutes later");

  const burn = must(await api.createServerCode({ profile: "print-only", name: "", partnerId: "" })).code;
  for (let i = 0; i < 5; i++) assert.equal((await call("pair", { body: { code: burn, publicKey: "bad" } })).status, 400);
  assert.equal((await call("pair", { body: { code: burn, publicKey: deviceKey().pub } })).status, 400, "burnt after 5 tries");

  const ip = "203.0.113.9";
  for (let i = 0; i < PAIR_TRIES_PER_IP_HOUR; i++) assert.equal((await call("pair", { ip, body: { code: "0000-000" + (i % 10), publicKey: "x" } })).status, 400, `try ${i}`);
  const good = must(await api.createServerCode({ profile: "print-only", name: "", partnerId: "" })).code;
  const limited = await call("pair", { ip, body: { code: good, publicKey: deviceKey().pub } });
  assert.equal(limited.status, 429, "even a right code waits once the IP used its 20 tries");
  assert.equal((await call("pair", { body: { code: good, publicKey: deviceKey().pub } })).status, 200, "another IP is not affected");
});

test("token: only the device key's signature over the site's nonce; a nonce works once; hello; revoke closes at once", async () => {
  const s = await setup();
  const { serverId, key } = await pairWith("main-server");
  assert.equal((await call("token", { body: { serverId: "nope" } })).status, 401);
  const n1 = (await call("token", { body: { serverId } })).body.nonce as string;
  const other = deviceKey();
  assert.equal((await call("token", { body: { serverId, nonce: n1, signature: signNonce(other.priv, serverId, n1) } })).status, 401, "another key's signature");
  assert.equal((await call("token", { body: { serverId, nonce: n1 + "x", signature: signNonce(key.priv, serverId, n1 + "x") } })).status, 401, "a nonce the site did not make");
  const t1 = await call("token", { body: { serverId, nonce: n1, signature: signNonce(key.priv, serverId, n1) } });
  assert.equal(t1.status, 200);
  assert.match(t1.body.token, /^gfs_/);
  assert.equal(t1.body.expiresIn, 3600);
  assert.equal((await call("token", { body: { serverId, nonce: n1, signature: signNonce(key.priv, serverId, n1) } })).status, 401, "replayed nonce");
  const stale = new Date(Date.now() + 3 * 60_000);
  const n2 = (await call("token", { body: { serverId } })).body.nonce as string;
  assert.equal((await call("token", { body: { serverId, nonce: n2, signature: signNonce(key.priv, serverId, n2) }, now: stale })).status, 401, "nonce older than 2 minutes");
  const claims = verifyToken(SECRET, t1.body.token, new Date())!;
  assert.deepEqual({ sid: claims.sid, pid: claims.pid, prt: claims.prt, kind: claims.kind }, { sid: serverId, pid: s.plantId, prt: "", kind: "plant" });
  assert.equal(verifyToken("z".repeat(48), t1.body.token, new Date()), null, "another secret");
  assert.equal(verifyToken(SECRET, t1.body.token, new Date(Date.now() + 3601_000)), null, "expired after an hour");
  const forged = t1.body.token.replace(/^gfs_[^.]+/, `gfs_${Buffer.from(JSON.stringify({ ...claims, v: 1, kind: "plant", prt: "", pid: "other" })).toString("base64url")}`);
  assert.equal((await call("hello", { token: forged })).status, 401);

  // a flood of bad signatures is refused every time, and the audit stops growing at the cap
  for (let i = 0; i < TOKEN_REFUSALS_LOGGED + 10; i++) {
    const n = (await call("token", { body: { serverId } })).body.nonce as string;
    assert.equal((await call("token", { body: { serverId, nonce: n, signature: signNonce(other.priv, serverId, n) } })).status, 401);
  }
  const logged = ((await raw(`select count(*)::int as n from server_events where server_id = $1 and kind = 'token_refused'`, [serverId]))[0] as { n: number }).n;
  assert.equal(logged, TOKEN_REFUSALS_LOGGED);

  const token = t1.body.token as string;
  const cmd = must(await api.sendServerCommand({ serverId, verb: "selftest", args: {} }));
  const h = await call("hello", { token, body: { version: "0.1.1", roles: ["main", "print"], modules: ["backup", "print", "supplier-print"], status: { modules: { backup: { state: "watch" } }, disk: { freeGb: 512.34 } } } });
  assert.equal(h.status, 200, JSON.stringify(h.body));
  assert.deepEqual(h.body.modules, ["backup", "print"]);
  assert.equal(h.body.plantName, "מפעל שרתים");
  assert.equal(h.body.profile, "main-server", "0.24.0: the hello carries the site's profile (a server.json saved without one takes it)");
  assert.deepEqual(h.body.commands, [{ id: cmd.id, verb: "selftest", args: {} }]);
  assert.equal((await call("hello", { token })).body.commands.length, 0, "a command goes out once");
  assert.equal((await call("command-result", { token, body: { id: cmd.id, ok: true, result: { lines: 10 } } })).status, 200);
  assert.equal((await call("command-result", { token, body: { id: cmd.id, ok: true } })).status, 404, "already done");
  assert.equal((await call("event", { token, body: { kind: "update_applied", detail: { version: "0.1.1" } } })).status, 200);
  assert.equal((await call("event", { token, body: { kind: "paired" } })).status, 400, "the server cannot write site-only events");

  const screen = must(await api.getServersScreen()).servers.find((x) => x.id === serverId)!;
  assert.equal(screen.version, "0.1.1");
  assert.deepEqual(screen.roles, ["main", "print"]);
  assert.deepEqual(screen.moduleStates, { backup: "watch" });
  assert.equal(screen.diskFreeGb, 512.3);
  assert.ok(screen.lastHelloAt);

  must(await api.disconnectServer({ serverId }));
  const refused = await call("hello", { token });
  assert.equal(refused.status, 401);
  assert.equal(refused.body.revoked, true);
  assert.equal((await call("token", { body: { serverId } })).status, 401, "no new nonce for a revoked server");
  assert.equal((await api.sendServerCommand({ serverId, verb: "selftest", args: {} })).ok, false);
  const kinds = ((await raw(`select kind from server_events where server_id = $1 order by at`, [serverId])) as { kind: string }[]).map((e) => e.kind);
  for (const k of ["paired", "command", "update_applied", "revoked", "token_refused"]) assert.ok(kinds.includes(k), k);
  assert.equal(must(await api.getServersScreen()).servers.find((x) => x.id === serverId)!.revokedAt !== null, true, "the row stays as history");
});

test("commands: only the closed list, also in the database; no arbitrary args reach the server", async () => {
  await setup();
  const { serverId } = await pairWith("print-only");
  for (const verb of ["run", "exec", "download-and-run"]) assert.equal((await api.sendServerCommand({ serverId, verb, args: { cmd: "calc.exe" } })).ok, false, verb);
  await assert.rejects(raw(`insert into server_commands (id, server_id, verb) values ($1, $2, 'exec')`, [crypto.randomUUID(), serverId]), "the check constraint refuses an unknown verb");
  must(await api.sendServerCommand({ serverId, verb: "pin", args: { version: "1.0.0", script: "x" } }));
  const row = (await raw(`select args from server_commands where server_id = $1 and verb = 'pin'`, [serverId]))[0] as { args: unknown };
  assert.deepEqual(row.args, { version: "1.0.0" });
  assert.equal(((await raw(`select pinned_version from servers where id = $1`, [serverId]))[0] as { pinned_version: string }).pinned_version, "1.0.0");
});

test("set-roles: the owner switches a plant server's roles from the site; erp never, ci only on GOLD SERVER with GitHub's token", async () => {
  const tok = "A".repeat(29);
  // the rule: a closed list, rebuilt from on / off / ciToken only
  assert.deepEqual(checkCommand("plant", "set-roles", { on: "ci", off: "print", ciToken: tok, run: "calc" }, "gold-server"), { verb: "set-roles", args: { on: "ci", off: "print", ciToken: tok } });
  assert.deepEqual(checkCommand("plant", "set-roles", { on: "whatsapp, attendance", off: "" }, "main-server"), { verb: "set-roles", args: { on: "whatsapp,attendance", off: "" } });
  assert.deepEqual(checkCommand("plant", "set-roles", { on: "ci", ciToken: tok }, "main-server"), { error: "roles" }, "ci is offered only on GOLD SERVER");
  assert.deepEqual(checkCommand("plant", "set-roles", { on: "erp" }, "main-server"), { error: "roles" }, "Hashavshevet stays in the computer's setup window");
  assert.deepEqual(checkCommand("plant", "set-roles", { on: "supplier-print" }, "gold-server"), { error: "roles" });
  assert.deepEqual(checkCommand("supplier", "set-roles", { on: "print" }, "external-supplier"), { error: "kind" });
  assert.deepEqual(checkCommand("plant", "set-roles", { on: "", off: "" }, "gold-server"), { error: "roles" }, "nothing to change");
  assert.deepEqual(checkCommand("plant", "set-roles", { on: "print", off: "print" }, "gold-server"), { error: "roles" }, "on and off overlap");
  assert.deepEqual(checkCommand("plant", "set-roles", { on: "ci" }, "gold-server"), { error: "ci-token" }, "a new runner needs the token");
  assert.deepEqual(checkCommand("plant", "set-roles", { on: "ci", ciToken: "abc; rm -rf" }, "gold-server"), { error: "ci-token" });
  assert.deepEqual(checkCommand("plant", "set-roles", { on: "print", ciToken: tok }, "gold-server"), { error: "ci-token" }, "no token without ci");

  await setup();
  const { serverId, key } = await pairWith("gold-server");
  const token = await getToken(serverId, key.priv);
  // the owner only (api/servers.ts requireRole owner); the test member is the plant's owner
  const cmd = must(await api.sendServerCommand({ serverId, verb: "set-roles", args: { on: "ci", ciToken: tok } }));
  const second = await api.sendServerCommand({ serverId, verb: "set-roles", args: { off: "print" } });
  assert.equal(second.ok, false, "one role change at a time");
  assert.match((second as { error: string }).error, /ממתין/);
  const view = must(await api.getServersScreen());
  assert.equal(view.owner, true);
  assert.equal(view.servers.find((x) => x.id === serverId)!.rolesPending, true);
  const h = await call("hello", { token });
  assert.deepEqual(h.body.commands, [{ id: cmd.id, verb: "set-roles", args: { on: "ci", off: "", ciToken: tok } }]);
  assert.equal((await call("command-result", { token, body: { id: cmd.id, ok: true, result: { roles: ["main", "ci"] } } })).status, 200);
  const row = (await raw(`select args, status from server_commands where id = $1`, [cmd.id]))[0] as { args: Record<string, string>; status: string };
  assert.deepEqual(row, { args: { on: "ci", off: "" }, status: "done" }, "GitHub's token does not stay in the row");
  // 16.12: the runner never came up and only someone on the computer could read why: install.ps1's last lines ride in the hello
  const setupLines = ["WSL is not on this Windows: turning on the WSL and Virtual Machine Platform features. Restart Windows, then run the setup again"];
  assert.equal((await call("hello", { token, body: { roles: ["main", "ci"], modules: ["ci-runner"], status: { modules: { "ci-runner": { state: "needs-setup", setup: [...setupLines, 7] } } } } })).status, 200);
  const ciRow = must(await api.getServersScreen()).servers.find((x) => x.id === serverId)!;
  assert.equal(ciRow.moduleStates["ci-runner"], "needs-setup");
  assert.deepEqual(ciRow.ciSetup, setupLines, "strings only");
  assert.equal(must(await api.getServersScreen()).servers.find((x) => x.id === serverId)!.rolesPending, false);
  // a revoked server's pending change is cancelled and its token wiped too
  must(await api.sendServerCommand({ serverId, verb: "set-roles", args: { on: "ci", ciToken: tok } }));
  must(await api.disconnectServer({ serverId }));
  const left = (await raw(`select args from server_commands where server_id = $1 and verb = 'set-roles' and status = 'cancelled'`, [serverId])) as { args: Record<string, string> }[];
  assert.equal(left.length, 1);
  assert.equal(left[0].args.ciToken, undefined);
});

test("releases: hello offers by urgency and ring; release/<v> returns its manifest", async () => {
  await setup();
  await raw(`delete from server_releases`);
  const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
  await raw(`insert into server_releases (version, urgency, manifest_url, manifest_sha256, published_at) values ('1.0.0', 'normal', 'm/1.0.0', $1, $2::timestamptz), ('1.1.0', 'normal', 'm/1.1.0', $1, $3::timestamptz)`, ["a".repeat(64), hoursAgo(48), hoursAgo(1)]);
  const first = await pairWith("gold-server");
  const main = await pairWith("main-server");
  assert.equal((await call("hello", { token: await getToken(first.serverId, first.key.priv) })).body.latest.version, "1.1.0");
  const mainToken = await getToken(main.serverId, main.key.priv);
  const quiet = await call("hello", { token: mainToken });
  assert.equal(quiet.body.latest, null, "GOLD-SERVER has applied neither yet: nothing for the rest");
  assert.equal(quiet.body.poll, 900, "the routine hello: every 15 minutes");
  await raw(`insert into server_events (id, server_id, plant_id, at, kind, detail) values (gen_random_uuid()::text, $1, null, $2::timestamptz, 'update_applied', '{"version":"1.0.0"}'::jsonb), (gen_random_uuid()::text, $1, null, $3::timestamptz, 'update_applied', '{"version":"1.1.0"}'::jsonb)`, [first.serverId, hoursAgo(40), hoursAgo(1)]);
  assert.equal((await call("hello", { token: mainToken })).body.latest.version, "1.0.0", "40 healthy hours on GOLD-SERVER: 1.0.0; 1.1.0 only 1 hour");
  await raw(`insert into server_releases (version, urgency, urgency_reason, manifest_url, manifest_sha256) values ('1.1.1', 'critical', 'security', 'm/1.1.1', $1)`, ["b".repeat(64)]);
  assert.equal((await call("hello", { token: mainToken })).body.latest.version, "1.1.1");
  const rel = await call("release/1.1.1", { method: "GET", token: mainToken });
  assert.equal(rel.status, 200);
  assert.deepEqual(rel.body.release, { version: "1.1.1", urgency: "critical", manifestUrl: "m/1.1.1", manifestSha256: "b".repeat(64), paused: false });
  assert.equal((await call("release/9.9.9", { method: "GET", token: mainToken })).status, 404);
  // a rollback reported by any server pauses that release for everyone who has not taken it
  const firstToken = await getToken(first.serverId, first.key.priv);
  assert.equal((await call("event", { token: firstToken, body: { kind: "rollback", detail: { version: "1.1.1", reason: "printing module failed" } } })).status, 200);
  assert.deepEqual(await raw(`select paused from server_releases where version = '1.1.1'`), [{ paused: true }]);
  assert.equal((await call("hello", { token: mainToken })).body.latest.version, "1.0.0", "the paused critical is not offered");
  // 16.12: the server that rolled back applies it healthy later. The pause lifts only once another server runs it healthy too,
  // and never while a second server's rollback stands
  assert.equal((await call("event", { token: firstToken, body: { kind: "update_applied", detail: { version: "1.1.1" } } })).status, 200);
  assert.deepEqual(await raw(`select paused from server_releases where version = '1.1.1'`), [{ paused: true }], "no other server runs it yet");
  assert.equal((await call("event", { token: mainToken, body: { kind: "update_applied", detail: { version: "1.1.1" } } })).status, 200);
  assert.deepEqual(await raw(`select paused from server_releases where version = '1.1.1'`), [{ paused: true }], "MAIN never rolled it back: its apply lifts nothing");
  assert.equal((await call("event", { token: firstToken, body: { kind: "update_applied", detail: { version: "1.1.1" } } })).status, 200);
  assert.deepEqual(await raw(`select paused from server_releases where version = '1.1.1'`), [{ paused: false }], "the one that rolled back runs it healthy, and so does another: the pause lifts");
  assert.equal((await call("event", { token: mainToken, body: { kind: "rollback", detail: { version: "1.1.1", reason: "x" } } })).status, 200);
  assert.equal((await call("event", { token: firstToken, body: { kind: "update_applied", detail: { version: "1.1.1" } } })).status, 200);
  assert.deepEqual(await raw(`select paused from server_releases where version = '1.1.1'`), [{ paused: true }], "two servers rolled it back: it stays paused");
  await raw(`delete from server_releases`);
  await raw(`delete from server_events where kind = 'rollback'`);
  await raw(`delete from server_events where kind = 'update_applied'`);
});

test("releases are recorded only with the release key's signature; until the key is set, none at all", async () => {
  await setup();
  await raw(`delete from server_releases`);
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const pub = publicKey.export({ format: "der", type: "spki" }).subarray(12).toString("base64");
  const manifest = (version: string, extra: Record<string, unknown> = {}) =>
    `${JSON.stringify({ format: 1, product: "gold-flow-server", version, urgency: "normal", urgencyReason: "", minHost: version, keyId: releaseKeyId(pub), files: [{ path: "core.mjs", sha256: "a".repeat(64), size: 1 }], ...extra }, null, 2)}\n`;
  const signed = (text: string) => cryptoSign(null, Buffer.from(text, "utf8"), privateKey).toString("base64");
  const url = (v: string) => `https://abc.public.blob.vercel-storage.com/server-releases/${v}/manifest.json`;
  const record = async (body: Record<string, unknown>, key = pub) => {
    const res = await recordRelease(await getSql(), body, new Date(), [key]);
    return { status: res.status, body: (await res.json()) as any };
  };
  // the endpoint itself: the owner's release key since 10.12.2026 — a manifest signed by any other key is refused
  const live = await call("releases", { body: { manifestUrl: url("2.0.0"), manifest: manifest("2.0.0"), signature: signed(manifest("2.0.0")) } });
  assert.equal(live.status, 401, "signed by a key that is not the release key");
  assert.deepEqual([...RELEASE_PUBLIC_KEYS], ["PaxmP2YGR9GDa2qbjF8CKvovqoarE96eMHuobz95V9Q="]);
  const m = manifest("2.0.0");
  assert.equal((await record({ manifestUrl: url("2.0.0"), manifest: m, signature: signed(m) })).body.created, true);
  assert.deepEqual(await raw(`select version, urgency, manifest_url from server_releases`), [{ version: "2.0.0", urgency: "normal", manifest_url: url("2.0.0") }]);
  assert.equal((await record({ manifestUrl: url("2.0.0"), manifest: m, signature: signed(m) })).body.created, false, "the same manifest again: fine, nothing new");
  const other = manifest("2.0.0", { minHost: "1.9.0" });
  assert.equal((await record({ manifestUrl: url("2.0.0"), manifest: other, signature: signed(other) })).status, 409, "a version is published once");
  const m3 = manifest("2.0.1");
  assert.equal((await record({ manifestUrl: url("2.0.1"), manifest: m3, signature: signed(m3).replace(/^./, (c) => (c === "A" ? "B" : "A")) })).status, 401, "a changed signature");
  assert.equal((await record({ manifestUrl: url("2.0.1"), manifest: m3.replace("normal", "critical"), signature: signed(m3) })).status, 401, "a changed manifest");
  const otherKey = generateKeyPairSync("ed25519").publicKey.export({ format: "der", type: "spki" }).subarray(12).toString("base64");
  assert.equal((await record({ manifestUrl: url("2.0.1"), manifest: m3, signature: signed(m3) }, otherKey)).status, 401, "another key");
  assert.equal((await record({ manifestUrl: "https://evil.example.com/server-releases/2.0.1/manifest.json", manifest: m3, signature: signed(m3) })).status, 400, "not the release store");
  assert.equal((await record({ manifestUrl: url("2.0.2"), manifest: m3, signature: signed(m3) })).status, 400, "the URL of another version");
  const crit = manifest("2.0.3", { urgency: "critical", urgencyReason: "" });
  assert.equal((await record({ manifestUrl: url("2.0.3"), manifest: crit, signature: signed(crit) })).status, 400, "critical without a reason");
  assert.equal((await raw(`select count(*)::int as n from server_releases`))[0].n, 1, "only the one good release");
  // while the key is rotated both keys are trusted (release/KEY.md)
  const m4 = manifest("2.0.4");
  const res4 = await recordRelease(await getSql(), { manifestUrl: url("2.0.4"), manifest: m4, signature: signed(m4) }, new Date(), [otherKey, pub]);
  assert.equal(res4.status, 200, "the second of two trusted keys");
  await raw(`delete from server_releases`);
});

test("external supplier: bound to its supplier account; plant roles dropped; sees only jobs of its own supplier's printers", async () => {
  const s = await setup();
  const r0 = await api.createServerCode({ profile: "external-supplier", name: "x", partnerId: "" });
  assert.equal(r0.ok, false, "a supplier code needs a supplier");
  const sup = await pairWith("external-supplier", { partnerId: s.a, roles: ["main", "erp", "supplier-print"] });
  assert.equal(sup.body.kind, "supplier");
  assert.equal(sup.body.supplierName, "ספק א");
  const row = (await raw(`select kind, partner_id, roles from servers where id = $1`, [sup.serverId]))[0] as any;
  assert.deepEqual([row.kind, row.partner_id, row.roles], ["supplier", s.a, ["supplier-print"]]);
  // a plant code ignores a partner sent with it
  const plant = await pairWith("print-only", { partnerId: s.b });
  assert.equal(((await raw(`select partner_id, kind from servers where id = $1`, [plant.serverId]))[0] as any).partner_id, "");

  const token = await getToken(sup.serverId, sup.key.priv);
  const claims = verifyToken(SECRET, token, new Date())!;
  assert.deepEqual([claims.kind, claims.prt, claims.pid], ["supplier", s.a, s.plantId]);
  const h = await call("hello", { token, body: { roles: ["main", "supplier-print"], modules: ["backup", "whatsapp", "supplier-print", "printers", "cache", "erp-hashavshevet"] } });
  assert.equal(h.status, 200);
  assert.deepEqual(h.body.modules, ["cache", "printers", "supplier-print"]);
  assert.equal(h.body.supplierName, "ספק א");
  assert.equal((await api.sendServerCommand({ serverId: sup.serverId, verb: "cutover", args: { module: "whatsapp", mode: "live" } })).ok, false);

  // printers: A's (active), A's (inactive), B's, the plant's
  const printer = async (partnerId: string, active = true) => {
    const id = crypto.randomUUID();
    await raw(`insert into printers (id, plant_id, name, queue_name, partner_id, active) values ($1, $2, $3, $4, $5, $6)`, [id, s.plantId, `p-${id.slice(0, 4)}`, `q-${id}`, partnerId, active]);
    return id;
  };
  const job = async (printerId: string) => {
    const id = crypto.randomUUID();
    await raw(`insert into print_jobs (id, plant_id, printer_id, center_id) values ($1, $2, $3, 'ship')`, [id, s.plantId, printerId]);
    return id;
  };
  const pa = await printer(s.a);
  const paOff = await printer(s.a, false);
  const pb = await printer(s.b);
  const pp = await printer("");
  const supClaims = { pid: s.plantId, prt: s.a, kind: "supplier" as const };
  const sql = await getSql();
  assert.deepEqual(await serverPrinterIds(sql, supClaims), [pa]);
  assert.equal(await serverMayTakeJob(sql, supClaims, await job(pa)), true);
  assert.equal(await serverMayTakeJob(sql, supClaims, await job(paOff)), false, "an inactive printer of its own");
  assert.equal(await serverMayTakeJob(sql, supClaims, await job(pb)), false, "another supplier's job, even asked for by id");
  assert.equal(await serverMayTakeJob(sql, supClaims, await job(pp)), false, "the plant's job");
  assert.equal(await serverMayTakeJob(sql, { ...supClaims, pid: "another-plant" }, await job(pa)), false, "same supplier id in another plant");
  assert.equal(await serverMayTakeJob(sql, { ...supClaims, prt: "" }, await job(pa)), false, "a supplier token without a supplier");
  const plantClaims = { pid: s.plantId, prt: "", kind: "plant" as const };
  assert.ok((await serverPrinterIds(sql, plantClaims)).includes(pp));
  assert.ok(!(await serverPrinterIds(sql, plantClaims)).includes(pa));
  assert.equal(await serverMayTakeJob(sql, plantClaims, await job(pp)), true);
  assert.equal(await serverMayTakeJob(sql, plantClaims, await job(pa)), false, "the plant computer never prints a supplier's job");
});

test("the servers screen and its actions: admin only", async () => {
  const s = await setup();
  const worker = `gs-w-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'עובד', $2, true)`, [worker, `${worker}@t.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles) values ($1, $2, 'עובד', 'operator', '')`, [worker, s.plantId]);
  asUser(worker);
  assert.equal((await api.getServersScreen()).ok, false);
  assert.equal((await api.createServerCode({ profile: "print-only", name: "", partnerId: "" })).ok, false);
  asUser(s.owner);
  assert.equal((await api.getServersScreen()).ok, true);
});
