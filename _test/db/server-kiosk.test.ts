// GOLD FLOW Server, the entrance clock (role / module kiosk, the owner 13.12.2026): GET /api/server/kiosks gives a plant computer its plant's live
// entrance clocks with their secrets, the punch address and the site's time, so the server draws the QR the site checks. Proofs: only a plant
// computer whose kiosk module is on, only while the plant's attendance module is on, only its own plant's live clocks; the secret is the one
// the site checks the code with; the servers come GOLD SERVER (first ring) first; a supplier is refused; nothing is written.
import assert from "node:assert/strict";
import { generateKeyPairSync, sign as cryptoSign, type KeyObject } from "node:crypto";
import { test } from "node:test";
import { asUser, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { handleServerApi, tokenMessage } from "@/lib/mes/gold-server.server";
import { serverMayCall, ROLE_MODULES, PROFILE_ROLES, suggestedModules } from "@/lib/mes/rules/gold-server";
import { codeMatches, openDeviceSecret } from "@/modules/attendance/server/code.server";
import { loadMember } from "@/lib/mes/api/core";
import { getSql } from "@/lib/db";
import { createDevice, revokeDevice } from "@/modules/attendance/server/attendance.server";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
const must = <T>(r: R<T>): T => {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
};

process.env.GOLD_SERVER_TOKEN_SECRET = "k".repeat(48);
let ipSeq = 0;
const call = async (action: string, o: { body?: unknown; token?: string; method?: string; query?: string } = {}) => {
  const method = o.method ?? "POST";
  const headers: Record<string, string> = { "content-type": "application/json", "x-forwarded-for": `10.8.0.${++ipSeq % 250}` };
  if (o.token) headers.authorization = `Bearer ${o.token}`;
  return handleServerApi(new Request(`http://x/api/server/${action}${o.query ?? ""}`, { method, headers, body: method === "POST" ? JSON.stringify(o.body ?? {}) : undefined }), action, new Date());
};
const json = async (res: Response) => (await res.json()) as any;

async function pairedPlant(modules: string[], computer = "PC") {
  const owner = `gf-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים', $2, true)`, [owner, `${owner}@t.test`]);
  asUser(owner);
  const plantId = must(await api.bootstrap({ plantName: "מפעל נוכחות" })).plantId as string;
  const { code } = must(await api.createServerCode({ profile: "main-server", name: "מחשב", partnerId: "" }));
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const p = await json(await call("pair", { body: { code, publicKey: publicKey.export({ format: "der", type: "spki" }).toString("base64"), computer, os: "Windows", version: "0.13.0" } }));
  assert.equal(p.ok, true, JSON.stringify(p));
  const serverId = p.serverId as string;
  const sign = (priv: KeyObject, nonce: string) => cryptoSign("sha256", tokenMessage(serverId, nonce), { key: priv, dsaEncoding: "ieee-p1363" }).toString("base64");
  const n = await json(await call("token", { body: { serverId } }));
  const t = await json(await call("token", { body: { serverId, nonce: n.nonce, signature: sign(privateKey, n.nonce) } }));
  const token = t.token as string;
  await call("hello", { token, body: { version: "0.14.0", computer, roles: [], modules, status: {} } });
  return { plantId, token, owner, serverId };
}

const attendanceOn = (plantId: string) =>
  raw(`insert into plant_modules (plant_id, module_id, enabled, updated_by_name) values ($1, 'attendance', true, 'בדיקה') on conflict (plant_id, module_id) do update set enabled = true`, [plantId]);

const clock = async (owner: string, name: string): Promise<string> => createDevice(await getSql(), (await loadMember(owner))!, name, "");

test("rules: only a plant computer with the kiosk module; never a supplier; the role brings exactly that module, pre-ticked on GOLD SERVER and MAIN SERVER", () => {
  assert.equal(serverMayCall({ kind: "plant", modules: ["kiosk"] }, "/api/server/kiosks"), true);
  assert.equal(serverMayCall({ kind: "plant", modules: ["adkanit", "backup"] }, "/api/server/kiosks"), false);
  assert.equal(serverMayCall({ kind: "supplier", modules: ["kiosk", "supplier-print"] }, "/api/server/kiosks"), false);
  assert.deepEqual([...ROLE_MODULES.kiosk], ["kiosk"]);
  assert.ok(PROFILE_ROLES["gold-server"].includes("kiosk") && PROFILE_ROLES["main-server"].includes("kiosk"));
  assert.ok(suggestedModules("main-server").includes("kiosk"));
  assert.ok(!suggestedModules("external-supplier").includes("kiosk"));
});

test("its own plant's live clocks with the secret the site checks, the punch address, the site's time; servers GOLD SERVER first; nothing written", async () => {
  const main = await pairedPlant(["kiosk"], "MAIN-SERVER");
  await attendanceOn(main.plantId);
  // a second computer of the same plant, paired later but in the first ring: it comes first
  asUser(main.owner);
  const { code } = must(await api.createServerCode({ profile: "gold-server", name: "GOLD", partnerId: "" }));
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const p = await json(await call("pair", { body: { code, publicKey: publicKey.export({ format: "der", type: "spki" }).toString("base64"), computer: "GOLD-SERVER", os: "Windows", version: "0.14.0" } }));
  const n = await json(await call("token", { body: { serverId: p.serverId } }));
  const t = await json(await call("token", { body: { serverId: p.serverId, nonce: n.nonce, signature: cryptoSign("sha256", tokenMessage(p.serverId, n.nonce), { key: privateKey, dsaEncoding: "ieee-p1363" }).toString("base64") } }));
  // 15.12: its hello reports the clock page's LAN address (the XP could not find MAIN SERVER by name); a public one is dropped
  await call("hello", { token: t.token, body: { version: "0.14.0", computer: "GOLD-SERVER", roles: [], modules: ["kiosk"], status: { modules: { kiosk: { state: "listening", ip: "10.20.30.163" } } } } });
  await raw(`update servers set ring = 'first' where id = $1`, [p.serverId]);
  await call("hello", { token: main.token, body: { version: "0.14.0", computer: "MAIN-SERVER", roles: [], modules: ["kiosk"], status: { modules: { kiosk: { state: "listening", ip: "8.8.8.8" } } } } });
  // a computer without the clock is not in the list
  asUser(main.owner);
  const other = await pairedPlant(["kiosk"], "ELSEWHERE");
  await attendanceOn(other.plantId);

  const entrance = await clock(main.owner, "כניסה ראשית");
  const gone = await clock(main.owner, "ישנה");
  await revokeDevice(await getSql(), (await loadMember(main.owner))!, gone);
  const foreign = await clock(other.owner, "של מפעל אחר");
  const before = (await raw<{ n: number }>(`select count(*)::int as n from attendance_devices`))[0]!.n;

  const t0 = Date.now();
  const r = await json(await call("kiosks", { token: main.token, method: "GET" }));
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(Math.abs(r.now - t0) < 5000, "the site's time, in ms");
  assert.equal(r.plant, "מפעל נוכחות");
  assert.equal(r.url, "https://gold-mes.vercel.app/punch", "no host header: the live address");
  assert.deepEqual(r.devices.map((d: any) => d.id), [entrance], "only its own plant's live clocks (not revoked, not another plant's)");
  assert.ok(!r.devices.some((d: any) => d.id === foreign));
  const sealed = (await raw<{ s: string }>(`select secret_sealed as s from attendance_devices where id = $1`, [entrance]))[0]!.s;
  assert.equal(r.devices[0].secret, openDeviceSecret(sealed), "the secret the site checks the code with");
  assert.match(r.devices[0].secret, /^[A-Za-z0-9_-]{43}$/);
  // a code drawn by the server from that secret is accepted by the site
  const { createHmac } = await import("node:crypto");
  const step = Math.floor(r.now / 15000);
  const mac = createHmac("sha256", Buffer.from(r.devices[0].secret, "base64url")).update(String(step), "ascii").digest();
  assert.ok(codeMatches(openDeviceSecret(sealed), step, String(mac.readUInt32BE(0) % 1e8).padStart(8, "0")));
  assert.deepEqual(r.servers, [
    { computer: "GOLD-SERVER", first: true, ip: "10.20.30.163" },
    { computer: "MAIN-SERVER", first: false, ip: "" },
  ]);
  // the admin screen's links use the address too (ניהול → שעון נוכחות)
  const { kioskServers } = await import("@/lib/mes/gold-server-kiosk.server");
  assert.deepEqual((await kioskServers(await getSql(), main.plantId)).map((s) => [s.computer, s.ip, s.state]), [
    ["GOLD-SERVER", "10.20.30.163", "listening"],
    ["MAIN-SERVER", "", "listening"],
  ]);
  assert.equal((await raw<{ n: number }>(`select count(*)::int as n from attendance_devices`))[0]!.n, before, "nothing written");

  const viaHost = await handleServerApi(new Request("http://x/api/server/kiosks", { method: "GET", headers: { authorization: `Bearer ${main.token}`, "x-forwarded-host": "plant.example.com", "x-forwarded-for": "10.8.1.1" } }), "kiosks", new Date());
  assert.equal(((await viaHost.json()) as any).url, "https://plant.example.com/punch", "the address the server reached");
});

test("refused: the attendance module off, the kiosk module off, a supplier, no token", async () => {
  const off = await pairedPlant(["kiosk"]);
  assert.equal((await call("kiosks", { token: off.token, method: "GET" })).status, 409, "the plant's attendance module is off");
  const noMod = await pairedPlant(["adkanit"]);
  await attendanceOn(noMod.plantId);
  assert.equal((await call("kiosks", { token: noMod.token, method: "GET" })).status, 403, "the server's kiosk module is off");
  assert.equal((await call("kiosks", { method: "GET" })).status, 401);
});
