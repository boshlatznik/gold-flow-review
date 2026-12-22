// POST /api/gold-host/backup (stage 7, docs/specs/gold-flow-server.md §3 "the existing module endpoints", §10): the backup module of a plant
// server reports what it copied. Proof: only the server token of a PLANT server whose modules include `backup` gets in (a supplier's token,
// a server without the module, a revoked server, no token, a forged one: refused); the report is cleaned and bounded; it is recorded as a
// `parity` event and compared with the old copy's report (backup_copies), which it never changes; the count of matching reports in a row is
// kept; a second report within a minute is not recorded twice.
import assert from "node:assert/strict";
import { generateKeyPairSync, sign as cryptoSign, type KeyObject } from "node:crypto";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { BACKUP_EVENT_GAP_S, handleGoldHostBackup, handleServerApi, tokenMessage } from "@/lib/mes/gold-server.server";
import { LOCAL_BACKUP_COPIES } from "@/lib/mes/rules/backup-health";
import { backupParity, cleanBackupReport, serverMayCall } from "@/lib/mes/rules/gold-server";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const SECRET = "k".repeat(48);
let ipSeq = 0;
const freshIp = () => `10.7.${Math.floor(++ipSeq / 250)}.${ipSeq % 250}`;
const server = async (action: string, body: unknown, token?: string, now = new Date()) => {
  const headers: Record<string, string> = { "content-type": "application/json", "x-forwarded-for": freshIp() };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await handleServerApi(new Request(`http://x/api/server/${action}`, { method: "POST", headers, body: JSON.stringify(body) }), action, now);
  return { status: res.status, body: (await res.json()) as any };
};
const backup = async (body: unknown, o: { token?: string; method?: string; now?: Date; ip?: string } = {}) => {
  const headers: Record<string, string> = { "content-type": "application/json", "x-forwarded-for": o.ip ?? freshIp() };
  if (o.token) headers.authorization = `Bearer ${o.token}`;
  const method = o.method ?? "POST";
  const res = await handleGoldHostBackup(new Request("http://x/api/gold-host/backup", { method, headers, body: method === "POST" ? JSON.stringify(body) : undefined }), o.now ?? new Date());
  return { status: res.status, body: (await res.json()) as any };
};

function deviceKey(): { pub: string; priv: KeyObject } {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  return { pub: publicKey.export({ format: "der", type: "spki" }).toString("base64"), priv: privateKey };
}
async function tokenFor(serverId: string, priv: KeyObject): Promise<string> {
  const n = await server("token", { serverId });
  const nonce = n.body.nonce as string;
  const signature = cryptoSign("sha256", tokenMessage(serverId, nonce), { key: priv, dsaEncoding: "ieee-p1363" }).toString("base64");
  const t = await server("token", { serverId, nonce, signature });
  assert.equal(t.status, 200, JSON.stringify(t.body));
  return t.body.token as string;
}

async function plant() {
  process.env.GOLD_SERVER_TOKEN_SECRET = SECRET;
  const owner = `gb-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים', $2, true)`, [owner, `${owner}@t.test`]);
  asUser(owner);
  const plantId = must(await api.bootstrap({ plantName: "מפעל גיבוי" })).plantId as string;
  return { plantId };
}
async function pair(profile: string, partnerId = "") {
  const { code } = must(await api.createServerCode({ profile, name: "GOLD-SERVER", partnerId }));
  const key = deviceKey();
  const r = await server("pair", { code, publicKey: key.pub, computer: "GOLD-SERVER", os: "Windows Server", version: "0.6.0" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return { serverId: r.body.serverId as string, key };
}
/** a server whose modules include backup: the installer ticked the main role, and its hello says so */
async function backupServer() {
  const { serverId, key } = await pair("gold-server");
  const token = await tokenFor(serverId, key.priv);
  const h = await server("hello", { version: "0.6.0", roles: ["main"], modules: ["backup", "monitor"] }, token);
  assert.deepEqual(h.body.modules, ["backup", "monitor"], JSON.stringify(h.body));
  return { serverId, key, token };
}
const day = "2026-12-06";
const sha = (c: string) => c.repeat(64);
const report = (extra: Record<string, unknown> = {}) => ({
  computer: "GOLD-SERVER",
  dir: "D:\\GoldFlowServer\\backup",
  kept: 7,
  latestDay: day,
  totalBytes: 700_000_000,
  freeBytes: 400_000_000_000,
  error: "",
  mode: "watch",
  days: [{ day, sha256: sha("a"), bytes: 100_000_000 }],
  ...extra,
});
const events = async (serverId: string) =>
  (await raw(`select detail from server_events where server_id = $1 and kind = 'parity' order by at`, [serverId])) as { detail: Record<string, any> }[];

/** the old copy's report: what gold-flow-backup.ps1 sends through the print agent (stored in backup_copies) */
async function oldCopy(plantId: string, latestDay: string, reportedAt = new Date()) {
  const agentId = `pa-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into print_agents (id, plant_id, name, token_hash) values ($1, $2, 'GOLD-SERVER', $3)`, [agentId, plantId, `h-${agentId}`]);
  await raw(`insert into backup_copies (agent_id, plant_id, computer, reported_at, dir, kept, latest_day, total_bytes, free_bytes) values ($1, $2, 'GOLD-SERVER', $3, 'D:\\GOLD-FLOW-Backup', 14, $4, 1, 1)`, [agentId, plantId, reportedAt.toISOString(), latestDay]);
  return agentId;
}

test("rules: the report is cleaned and bounded; parity needs the same newest day from a recent old copy and no error or file difference; serverMayCall lets only a plant server with the backup module in", () => {
  const dirty = cleanBackupReport({ computer: `PC\u0000${"x".repeat(500)}`, kept: -5, latestDay: "not a day", totalBytes: "9", mode: "bogus", days: [{ day, sha256: sha("b"), bytes: 5 }, { day: "x", sha256: "y" }, ...Array.from({ length: 40 }, () => ({ day, sha256: sha("c"), bytes: 1 }))], extra: "dropped", compare: { same: 2, different: ["2026-12-01"], onlyNew: 0, onlyOld: 3 } });
  assert.equal(dirty.computer.length, 80);
  assert.ok(!dirty.computer.includes("\u0000"));
  assert.deepEqual({ kept: dirty.kept, latestDay: dirty.latestDay, totalBytes: dirty.totalBytes, mode: dirty.mode }, { kept: 0, latestDay: "", totalBytes: 0, mode: "watch" });
  assert.equal(dirty.days.length, 14, "at most 14 days, only well-formed ones");
  assert.deepEqual(dirty.compare, { same: 2, different: 1, onlyNew: 0, onlyOld: 3 });
  assert.ok(!("extra" in dirty));
  assert.equal(cleanBackupReport({ mode: "live" }).mode, "live");

  const now = new Date("2026-12-07T01:00:00Z");
  const old = { latestDay: day, kept: 14, reportedAt: new Date(now.getTime() - 3600_000).toISOString() };
  const good = cleanBackupReport(report());
  assert.deepEqual(backupParity(good, old, now), { match: true, why: "" });
  assert.equal(backupParity(cleanBackupReport(report({ error: "disk: over the cap" })), old, now).match, false);
  assert.equal(backupParity(cleanBackupReport(report({ latestDay: "" })), old, now).match, false);
  assert.equal(backupParity(good, null, now).match, false, "nothing to compare with");
  assert.equal(backupParity(good, { ...old, latestDay: "2026-12-05" }, now).match, false, "another newest day");
  assert.equal(backupParity(good, { ...old, reportedAt: new Date(now.getTime() - 37 * 3600_000).toISOString() }, now).match, false, "the old copy is silent");
  assert.equal(backupParity(cleanBackupReport(report({ compare: { same: 6, different: ["2026-12-04"], onlyNew: [], onlyOld: [] } })), old, now).match, false, "a file differs");
  assert.equal(backupParity(cleanBackupReport(report({ compare: { same: 7, different: [], onlyNew: [], onlyOld: [] } })), old, now).match, true);

  assert.equal(serverMayCall({ kind: "plant", modules: ["backup"] }, "/api/gold-host/backup"), true);
  assert.equal(serverMayCall({ kind: "plant", modules: ["monitor", "print"] }, "/api/gold-host/backup"), false, "no backup module");
  assert.equal(serverMayCall({ kind: "supplier", modules: ["backup"] }, "/api/gold-host/backup"), false, "never a supplier");
  assert.equal(serverMayCall({ kind: "plant", modules: ["backup"] }, "/api/gold-host/backup/extra"), false);
});

/** changes one character in the middle of the signature: the LAST base64url character can carry only padding bits, so changing it may leave the same bytes (flaky) */
function flipMiddle(token: string): string {
  const i = token.length - 8;
  const c = token[i]!;
  return token.slice(0, i) + (c === "A" ? "B" : "A") + token.slice(i + 1);
}

test("closed without the secret, GET refused, no token and a forged token refused", async () => {
  await plant();
  const { token } = await backupServer();
  delete process.env.GOLD_SERVER_TOKEN_SECRET;
  assert.equal((await backup(report(), { token })).status, 503, "no secret: closed");
  process.env.GOLD_SERVER_TOKEN_SECRET = SECRET;
  assert.equal((await backup(report())).status, 401, "no token");
  assert.equal((await backup(report(), { token: "gfs_forged.token" })).status, 401);
  assert.equal((await backup(report(), { token: flipMiddle(token) })).status, 401, "a changed token");
  assert.equal((await backup(report(), { token, method: "GET" })).status, 405);
  assert.equal((await backup(report(), { token: `${token}x`.replace("gfs_", "nhs_") })).status, 401, "a Hashavshevet key is not a server token");
});

test("a server without the backup module, a supplier's server and a revoked server are refused, and the refusal is audited", async () => {
  const s = await plant();
  // a plant server whose modules do not include backup
  const printOnly = await pair("print-only");
  const t1 = await tokenFor(printOnly.serverId, printOnly.key.priv);
  await server("hello", { roles: ["print"], modules: ["print"] }, t1);
  const denied = await backup(report(), { token: t1 });
  assert.equal(denied.status, 403, "the module is not on this server");
  const refusals = (await raw(`select detail from server_events where server_id = $1 and kind = 'token_refused'`, [printOnly.serverId])) as { detail: any }[];
  assert.ok(refusals.some((r) => r.detail.reason === "endpoint" && r.detail.path === "/api/gold-host/backup"));

  // a supplier's server
  const partnerId = `part-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into partners (id, plant_id, name, role) values ($1, $2, 'ספק', 'supplier')`, [partnerId, s.plantId]);
  const sup = await pair("external-supplier", partnerId);
  const t2 = await tokenFor(sup.serverId, sup.key.priv);
  await server("hello", { roles: ["supplier-print"], modules: ["backup", "supplier-print", "printers"] }, t2);
  assert.equal((await backup(report(), { token: t2 })).status, 403, "a supplier computer never reaches the backup endpoint");

  // revoked
  const b = await backupServer();
  assert.equal((await backup(report(), { token: b.token })).status, 200);
  must(await api.disconnectServer({ serverId: b.serverId }));
  const gone = await backup(report(), { token: b.token });
  assert.equal(gone.status, 401);
  assert.equal(gone.body.revoked, true);
});

test("a report is recorded as a parity event against the old copy, never changes the old copy, and the count of matches in a row grows", async () => {
  const { plantId } = await plant();
  const { serverId, token } = await backupServer();
  const t0 = new Date();
  // no old copy yet: recorded, no match
  const first = await backup(report(), { token, now: t0 });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.deepEqual({ ok: first.body.ok, recorded: first.body.recorded, match: first.body.match, streak: first.body.streak }, { ok: true, recorded: true, match: false, streak: 0 });
  assert.match(first.body.why, /no old copy/);

  const agentId = await oldCopy(plantId, day, t0);
  const before = JSON.stringify(await raw(`select * from backup_copies where plant_id = $1`, [plantId]));

  const t1 = new Date(t0.getTime() + 2 * 60_000);
  const second = await backup(report(), { token, now: t1 });
  assert.deepEqual({ recorded: second.body.recorded, match: second.body.match, streak: second.body.streak }, { recorded: true, match: true, streak: 1 });
  // within a minute: answered, not recorded again
  const quick = await backup(report(), { token, now: new Date(t1.getTime() + (BACKUP_EVENT_GAP_S - 5) * 1000) });
  assert.deepEqual({ recorded: quick.body.recorded, match: quick.body.match, streak: quick.body.streak }, { recorded: false, match: true, streak: 1 });
  const t2 = new Date(t1.getTime() + 2 * 60_000);
  assert.equal((await backup(report(), { token, now: t2 })).body.streak, 2);
  assert.equal((await backup(report(), { token, now: new Date(t2.getTime() + 2 * 60_000) })).body.streak, 3);
  // a difference breaks the run and the count starts again
  const broken = await backup(report({ compare: { same: 6, different: ["2026-12-04"], onlyNew: [], onlyOld: [] } }), { token, now: new Date(t2.getTime() + 4 * 60_000) });
  assert.deepEqual({ match: broken.body.match, streak: broken.body.streak }, { match: false, streak: 0 });
  assert.equal((await backup(report(), { token, now: new Date(t2.getTime() + 6 * 60_000) })).body.streak, 1);

  const rows = await events(serverId);
  assert.equal(rows.length, 6, "one event per recorded report");
  const d = rows[1]!.detail;
  assert.deepEqual({ part: d.part, mode: d.mode, match: d.match, latestDay: d.latestDay, kept: d.kept, oldLatestDay: d.oldLatestDay, oldKept: d.oldKept }, { part: "backup", mode: "watch", match: true, latestDay: day, kept: 7, oldLatestDay: day, oldKept: 14 });
  assert.ok(!JSON.stringify(rows).includes(sha("a")), "the file hashes are not stored in the audit trail");
  assert.equal(JSON.stringify(await raw(`select * from backup_copies where plant_id = $1`, [plantId])), before, "the old copy's row is untouched: it is still the real one");
  assert.equal(((await raw(`select count(*)::int as n from backup_copies where agent_id = $1`, [agentId]))[0] as { n: number }).n, 1);
  assert.equal(((await raw(`select count(*)::int as n from backup_copies where plant_id = $1`, [plantId]))[0] as { n: number }).n, 1, "no row for the server in backup_copies");
});

test("an old copy that is behind, or silent, is not a match; an error from the module is not a match", async () => {
  const { plantId } = await plant();
  const { token } = await backupServer();
  const now = new Date();
  await oldCopy(plantId, "2026-12-05", now);
  const behind = await backup(report(), { token, now });
  assert.equal(behind.body.match, false);
  assert.match(behind.body.why, /newest day 2026-12-06, the old copy has 2026-12-05/);
  await raw(`update backup_copies set latest_day = $2, reported_at = $3 where plant_id = $1`, [plantId, day, new Date(now.getTime() - 40 * 3600_000).toISOString()]);
  assert.match((await backup(report(), { token, now: new Date(now.getTime() + 120_000) })).body.why, /36 hours/);
  await raw(`update backup_copies set reported_at = $2 where plant_id = $1`, [plantId, new Date(now.getTime() + 100_000).toISOString()]);
  const errored = await backup(report({ error: "disk: over the cap" }), { token, now: new Date(now.getTime() + 240_000) });
  assert.deepEqual({ match: errored.body.match, why: errored.body.why }, { match: false, why: "error" });
});

test("hostile input: wrong types, huge strings and a long list are bounded; a body that is not an object is refused; nothing breaks the endpoint", async () => {
  const { plantId } = await plant();
  const { serverId, token } = await backupServer();
  const now = new Date();
  await oldCopy(plantId, day, now);
  const wild = await backup({ computer: "x".repeat(10_000), dir: 7, kept: "many", latestDay: day, totalBytes: -1, freeBytes: Number.NaN, error: "e".repeat(5000), mode: { a: 1 }, days: Array.from({ length: 500 }, () => ({ day, sha256: sha("d"), bytes: 1 })), compare: "yes" }, { token, now });
  assert.equal(wild.status, 200, JSON.stringify(wild.body));
  const d = (await events(serverId))[0]!.detail;
  assert.equal(d.kept, 0);
  assert.equal(d.error.length, 300);
  assert.equal(d.mode, "watch");
  assert.ok(JSON.stringify(d).length < 1500);
  const res = await handleGoldHostBackup(new Request("http://x/api/gold-host/backup", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: "[1,2]" }));
  assert.equal(res.status, 400);
  const bad = await handleGoldHostBackup(new Request("http://x/api/gold-host/backup", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: "{not json" }));
  assert.equal(bad.status, 200, "an unreadable body is an empty report: recorded as no copy, no crash");
});

// ── stage 24 (plan item 9, the owner 13.12): the plant's local copy from GOLD FLOW Server, by its hello, once its setup ticked "live" ──
const localCopies = async (plantId: string) =>
  (await raw(`select computer, dir, kept, latest_day, total_bytes::text as total, error from ${LOCAL_BACKUP_COPIES} c where plant_id = $1 order by computer, dir`, [plantId])) as { computer: string; dir: string; kept: number; latest_day: string; total: string; error: string }[];
const helloBackup = (token: string, b: Record<string, unknown>) =>
  server("hello", { version: "0.19.0", roles: ["main"], modules: ["backup", "monitor"], status: { modules: { backup: { state: "ok", ...b } } } }, token);

test("the plant's local copy: the old script's row until a GOLD FLOW Server is live; then the server's own (from hello) and the old row left out", async () => {
  const { plantId } = await plant();
  const { token } = await backupServer();
  const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
  await oldCopy(plantId, daysAgo(5));
  // watch: the old script is still the plant's copy
  await helloBackup(token, { mode: "watch", kept: 14, latestDay: daysAgo(0) });
  assert.deepEqual((await localCopies(plantId)).map((c) => c.dir), ["D:\\GOLD-FLOW-Backup"], "watch: only the old row");
  // live: the server's row, from what it said in hello; the old one (that would only grow old once the old task is off) is out
  await helloBackup(token, { mode: "live", kept: 14, latestDay: daysAgo(3), newestAt: new Date().toISOString(), totalBytes: 1_400_000_000, freeBytes: 4e11, why: "" });
  let rows = await localCopies(plantId);
  assert.equal(rows.length, 1, JSON.stringify(rows));
  assert.deepEqual({ dir: rows[0]!.dir, kept: rows[0]!.kept, day: rows[0]!.latest_day, total: rows[0]!.total, error: rows[0]!.error }, { dir: "GOLD FLOW Server", kept: 14, day: daysAgo(3), total: "1400000000", error: "" });
  // the page (ניהול ← גיבוי) shows the same row and warns about it like the old one
  const page = must(await api.backupStatus());
  assert.deepEqual(page.copies.map((c) => c.computer), ["GOLD-SERVER"]);
  assert.equal(page.copies[0]!.dir, "GOLD FLOW Server");
  // a hostile value is never a number or a day; a missing token is said
  await server("hello", { version: "0.19.0", roles: ["main"], modules: ["backup"], status: { modules: { backup: { state: "waiting-token", mode: "live", kept: "lots", latestDay: "2026-13-99'; drop table servers;--" } } } }, token);
  rows = await localCopies(plantId);
  assert.deepEqual({ kept: rows[0]!.kept, day: rows[0]!.latest_day, error: rows[0]!.error }, { kept: 0, day: "", error: "no GitHub token on the server" });
  // a revoked server is not the plant's copy any more: the old row is back
  await raw(`update servers set revoked_at = now() where plant_id = $1`, [plantId]);
  assert.deepEqual((await localCopies(plantId)).map((c) => c.dir), ["D:\\GOLD-FLOW-Backup"]);
});

test("ops-watch's local backup age (health jobAges) counts the live server's newest day: days old = over 36 hours", async () => {
  const { plantId } = await plant();
  const { token } = await backupServer();
  await helloBackup(token, { mode: "live", kept: 14, latestDay: new Date(Date.now() - 4 * 86_400_000).toISOString().slice(0, 10) });
  const { jobAges } = await import("@/lib/mes/health.server");
  const a = await jobAges();
  assert.ok((a.localBackup ?? 0) > 36 * 60, `the server's copy is days old: ${a.localBackup}`);
  await raw(`update servers set revoked_at = now() where plant_id = $1`, [plantId]);
});
