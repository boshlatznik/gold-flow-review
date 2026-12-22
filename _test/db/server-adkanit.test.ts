// GOLD FLOW Server, the attendance export role (module adkanit, integration 10.12.2026): GET /api/server/attendance-exports gives a plant
// computer the adclock.dat batches its managers made on /hours, read only. Proofs: only a plant computer whose `adkanit` module is on, and
// only while the plant's attendance module is on; only its own plant's batches (another plant's id is "not found"); `since` lists only newer
// batches, oldest first, each with the sha256 of the exact stored bytes; a supplier is refused; and nothing is written.
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign as cryptoSign, type KeyObject } from "node:crypto";
import { test } from "node:test";
import { asUser, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { handleServerApi, tokenMessage } from "@/lib/mes/gold-server.server";
import { serverMayCall } from "@/lib/mes/rules/gold-server";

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

async function pairedPlant(modules: string[]) {
  const owner = `gf-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים', $2, true)`, [owner, `${owner}@t.test`]);
  asUser(owner);
  const plantId = must(await api.bootstrap({ plantName: "מפעל נוכחות" })).plantId as string;
  const { code } = must(await api.createServerCode({ profile: "main-server", name: "מחשב", partnerId: "" }));
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const p = await json(await call("pair", { body: { code, publicKey: publicKey.export({ format: "der", type: "spki" }).toString("base64"), computer: "PC", os: "Windows", version: "0.13.0" } }));
  assert.equal(p.ok, true, JSON.stringify(p));
  const serverId = p.serverId as string;
  const sign = (priv: KeyObject, nonce: string) => cryptoSign("sha256", tokenMessage(serverId, nonce), { key: priv, dsaEncoding: "ieee-p1363" }).toString("base64");
  const n = await json(await call("token", { body: { serverId } }));
  const t = await json(await call("token", { body: { serverId, nonce: n.nonce, signature: sign(privateKey, n.nonce) } }));
  const token = t.token as string;
  await call("hello", { token, body: { version: "0.13.0", roles: [], modules, status: {} } });
  return { plantId, token, owner };
}

const attendanceOn = (plantId: string) =>
  raw(`insert into plant_modules (plant_id, module_id, enabled, updated_by_name) values ($1, 'attendance', true, 'בדיקה') on conflict (plant_id, module_id) do update set enabled = true`, [plantId]);
const FILE = (n: number) => Array.from({ length: n }, (_, i) => `01000100${i}1012202608001`.padEnd(30, " ")).join("\r\n") + "\r\n";
async function batch(plantId: string, owner: string, id: string, at: string, lines: number) {
  await raw(`insert into attendance_exports (id, plant_id, date_from, date_to, again, lines, file, created_by, created_at) values ($1, $2, '2026-12-01', '2026-12-09', false, $3, $4, $5, $6)`, [
    id,
    plantId,
    lines,
    FILE(lines),
    owner,
    at,
  ]);
}
const sha = (s: string) => createHash("sha256").update(Buffer.from(s, "utf8")).digest("hex");

test("rules: only a plant computer with the adkanit module; never a supplier; the role brings exactly that module", () => {
  assert.equal(serverMayCall({ kind: "plant", modules: ["adkanit"] }, "/api/server/attendance-exports"), true);
  assert.equal(serverMayCall({ kind: "plant", modules: ["backup", "files"] }, "/api/server/attendance-exports"), false);
  assert.equal(serverMayCall({ kind: "supplier", modules: ["adkanit", "supplier-print"] }, "/api/server/attendance-exports"), false);
});

test("the batches of its own plant, since a moment, oldest first, with the sha256 of the stored bytes; one file by id; nothing written", async () => {
  const a = await pairedPlant(["adkanit"]);
  const other = await pairedPlant(["adkanit"]);
  await attendanceOn(a.plantId);
  await attendanceOn(other.plantId);
  const idA1 = `ax-${crypto.randomUUID()}`;
  const idA2 = `ax-${crypto.randomUUID()}`;
  const idB = `bx-${crypto.randomUUID()}`;
  await batch(a.plantId, a.owner, idA2, "2026-12-10T09:00:00Z", 2);
  await batch(a.plantId, a.owner, idA1, "2026-12-10T08:00:00Z", 3);
  await batch(other.plantId, other.owner, idB, "2026-12-10T08:30:00Z", 1);
  const before = (await raw<{ n: number }>(`select count(*)::int as n from attendance_exports`))[0]!.n;

  const all = await json(await call("attendance-exports", { token: a.token, method: "GET" }));
  assert.equal(all.ok, true, JSON.stringify(all));
  assert.deepEqual(all.batches.map((b: any) => b.id), [idA1, idA2], "own plant only, oldest first");
  assert.equal(all.batches[0].sha256, sha(FILE(3)));
  assert.equal(all.batches[0].lines, 3);
  assert.equal(all.batches[0].at, "2026-12-10T08:00:00.000Z");

  const newer = await json(await call("attendance-exports", { token: a.token, method: "GET", query: `?since=${encodeURIComponent("2026-12-10T08:00:00.000Z")}` }));
  assert.deepEqual(newer.batches.map((b: any) => b.id), [idA2]);

  const one = await json(await call("attendance-exports", { token: a.token, method: "GET", query: `?id=${idA1}` }));
  assert.equal(one.file, FILE(3), "the same bytes as on /hours");
  assert.equal(one.sha256, sha(FILE(3)));
  const foreign = await call("attendance-exports", { token: a.token, method: "GET", query: `?id=${idB}` });
  assert.equal(foreign.status, 404, "another plant's batch is not found");
  assert.equal((await call("attendance-exports", { token: a.token, method: "GET", query: "?id=../x" })).status, 400);
  assert.equal((await raw<{ n: number }>(`select count(*)::int as n from attendance_exports`))[0]!.n, before, "nothing written");
});

test("refused: the attendance module off, the adkanit module off, no token", async () => {
  const off = await pairedPlant(["adkanit"]);
  assert.equal((await call("attendance-exports", { token: off.token, method: "GET" })).status, 409, "the plant's attendance module is off");
  const noMod = await pairedPlant(["backup"]);
  await attendanceOn(noMod.plantId);
  assert.equal((await call("attendance-exports", { token: noMod.token, method: "GET" })).status, 403, "the server's adkanit module is off");
  assert.equal((await call("attendance-exports", { method: "GET" })).status, 401);
});
