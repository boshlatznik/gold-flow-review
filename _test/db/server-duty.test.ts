// A real backup for every local need (the owner 16.12.2026: "תוכנת השרת היא גיבוי אמיתי. תוודא שכך יהיה לכל צרכי האתר"). Proofs: the single
// duties (the Lumen read, the site-down monitor) are held by GOLD SERVER while it beats and pass to MAIN SERVER after 2 silent minutes,
// and back; a drill takes the primary out and judges the backup by what it really did; the weekly drill runs only Saturday from 21:00
// Israel time; the beat refuses a supplier; a server without a WhatsApp key gets one on its own beat (a standby worker, only the hash
// kept); hello never overwrites the drills; the servers page's table says what is missing per role; Hashavshevet silent 5 minutes in
// work hours is an incident; the WhatsApp standby takes over after 2 minutes (meals-relay-standby.test.ts).
import assert from "node:assert/strict";
import { generateKeyPairSync, sign as cryptoSign } from "node:crypto";
import { test } from "node:test";
import { asUser, getSql, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { handleServerApi, tokenMessage } from "@/lib/mes/gold-server.server";
import { drillTick, dutyScreen, monitorTopic, serverWorkerId, startDrill } from "@/lib/mes/gold-server-duty.server";
import { bothVerdict, cleanBeat, drillDue, drillWindow, dutyHolders, dutyTable, rankServers, singleVerdict, TAKEOVER_S, type StoredBeat } from "@/lib/mes/rules/server-duty";
import { watchJobs } from "@/lib/incidents/incidents.server";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
const must = <T>(r: R<T>): T => {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
};
process.env.GOLD_SERVER_TOKEN_SECRET = "d".repeat(48);
let ipSeq = 0;
const call = async (action: string, o: { body?: unknown; token?: string } = {}, now = new Date()) => {
  const headers: Record<string, string> = { "content-type": "application/json", "x-forwarded-for": `10.8.0.${++ipSeq % 250}` };
  if (o.token) headers.authorization = `Bearer ${o.token}`;
  return handleServerApi(new Request(`http://x/api/server/${action}`, { method: "POST", headers, body: JSON.stringify(o.body ?? {}) }), action, now);
};
const json = async (res: Response) => (await res.json()) as any;

async function pairOf(owner: string, o: { computer: string; profile?: string; modules: string[]; partnerId?: string }, now = new Date()) {
  asUser(owner);
  const { code } = must(await api.createServerCode({ profile: o.profile ?? "main-server", name: o.computer, partnerId: o.partnerId ?? "" }));
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const p = await json(await call("pair", { body: { code, publicKey: publicKey.export({ format: "der", type: "spki" }).toString("base64"), computer: o.computer, os: "Windows", version: "0.28.0" } }));
  assert.equal(p.ok, true, JSON.stringify(p));
  // the token at the test's own time (a drill on a Saturday night): the nonce and the token are both checked against it
  const n = await json(await call("token", { body: { serverId: p.serverId } }, now));
  const t = await json(await call("token", { body: { serverId: p.serverId, nonce: n.nonce, signature: cryptoSign("sha256", tokenMessage(p.serverId, n.nonce), { key: privateKey, dsaEncoding: "ieee-p1363" }).toString("base64") } }, now));
  const status = { modules: { kiosk: { state: "listening", ip: o.computer === "GOLD-SERVER" ? "10.20.30.5" : "10.20.30.6" } } };
  await call("hello", { token: t.token, body: { version: "0.28.0", computer: o.computer, roles: ["main", "attendance", "kiosk"], modules: o.modules, status } }, now);
  return { token: t.token as string, id: p.serverId as string };
}

async function plant(name: string) {
  const owner = `du-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים', $2, true)`, [owner, `${owner}@t.test`]);
  asUser(owner);
  const plantId = must(await api.bootstrap({ plantName: name })).plantId as string;
  return { plantId, owner };
}

const MODS = ["backup", "monitor", "cache", "files", "adkanit", "lumen", "kiosk"];
const ready = { lumen: true, monitor: true };

test("rules: rank, the holder while it beats, the next after 2 silent minutes, a drill leaves the primary out", () => {
  const s = (id: string, profile: string, ring: "first" | "main", pairedAt: string) => ({ id, profile, ring, pairedAt });
  const ranked = rankServers([s("main", "main-server", "main", "2026-12-01T00:00:00Z"), s("gold", "gold-server", "main", "2026-12-10T00:00:00Z"), s("nuc", "print-only", "first", "2026-11-01T00:00:00Z")]);
  assert.deepEqual(ranked.map((x) => x.id), ["gold", "nuc", "main"], "GOLD SERVER's profile first, then the first ring, then the oldest");
  const now = Date.parse("2026-12-16T10:00:00Z");
  const beat = (agoS: number, r = ready): StoredBeat => ({ at: now - agoS * 1000, ready: r, did: {}, version: "0.28.0" });
  const two = rankServers([s("gold", "gold-server", "first", "2026-12-10T00:00:00Z"), s("main", "main-server", "main", "2026-12-01T00:00:00Z")]);
  assert.deepEqual(dutyHolders(two, new Map([["gold", beat(10)], ["main", beat(5)]]), now), { lumen: "gold", monitor: "gold" });
  assert.deepEqual(dutyHolders(two, new Map([["gold", beat(TAKEOVER_S)], ["main", beat(5)]]), now), { lumen: "gold", monitor: "gold" }, "120 s is still fresh");
  assert.deepEqual(dutyHolders(two, new Map([["gold", beat(TAKEOVER_S + 1)], ["main", beat(5)]]), now), { lumen: "main", monitor: "main" }, "silent 2 minutes: MAIN takes");
  assert.deepEqual(dutyHolders(two, new Map([["gold", beat(10, { lumen: false, monitor: true })], ["main", beat(5)]]), now), { lumen: "main", monitor: "gold" }, "not ready = not the holder");
  assert.deepEqual(dutyHolders(two, new Map([["gold", beat(500)], ["main", beat(500)]]), now), { lumen: null, monitor: null });
  const drill = { id: "d", at: now - 60_000, until: now + 60_000, off: "gold", duties: ["lumen" as const], by: "t" };
  assert.deepEqual(dutyHolders(two, new Map([["gold", beat(10)], ["main", beat(5)]]), now, drill), { lumen: "main", monitor: "gold" }, "the drill's duty only");
  const later = new Map([["gold", { ...beat(10), at: now + 110_000 }], ["main", { ...beat(5), at: now + 110_000 }]]);
  assert.deepEqual(dutyHolders(two, later, now + 120_000, drill), { lumen: "gold", monitor: "gold" }, "after the drill");
  assert.deepEqual(cleanBeat({ ready: { lumen: true, x: true, monitor: "yes" }, did: { lumen: "2026-12-16T10:00:00Z", monitor: "never" }, version: "0.28.0; rm", wantWaKey: 1 }), {
    ready: { lumen: true },
    did: { lumen: "2026-12-16T10:00:00.000Z" },
    version: "",
    wantWaKey: false,
  });
});

test("rules: the weekly drill is Saturday 21:00-22:59 Israel time, once a week; the verdicts say what failed", () => {
  // 19.12.2026 is a Saturday; Israel is UTC+2 in winter
  assert.equal(drillWindow(new Date("2026-12-19T18:59:00Z")), false, "20:59");
  assert.equal(drillWindow(new Date("2026-12-19T19:00:00Z")), true, "21:00");
  assert.equal(drillWindow(new Date("2026-12-19T20:59:00Z")), true, "22:59");
  assert.equal(drillWindow(new Date("2026-12-19T21:00:00Z")), false, "23:00");
  assert.equal(drillWindow(new Date("2026-12-17T19:30:00Z")), false, "a Thursday");
  assert.equal(drillDue(new Date("2026-12-19T19:30:00Z"), null), true);
  assert.equal(drillDue(new Date("2026-12-19T19:30:00Z"), Date.parse("2026-12-19T19:06:00Z")), false, "already ran tonight");
  assert.equal(drillDue(new Date("2026-12-19T19:30:00Z"), Date.parse("2026-12-12T19:06:00Z")), true, "last week's");
  const now = Date.parse("2026-12-19T19:10:00Z");
  const drill = { id: "d", at: now - 6 * 60_000, until: now, off: "gold", duties: ["lumen" as const, "monitor" as const], by: "weekly" };
  const ranked = [
    { id: "gold", name: "GOLD" },
    { id: "main", name: "MAIN" },
  ];
  const did = (lumen: string | undefined): StoredBeat => ({ at: now, ready, did: lumen ? { lumen } : {}, version: "" });
  assert.deepEqual(singleVerdict("lumen", drill, ranked, new Map([["main", did(new Date(now - 60_000).toISOString())]])), { duty: "lumen", ok: true, by: "MAIN", why: "" });
  assert.deepEqual(singleVerdict("lumen", drill, ranked, new Map([["main", did(new Date(now - 7 * 60_000).toISOString())]])), { duty: "lumen", ok: false, by: "MAIN", why: "backup-idle" }, "a pass before the drill does not count");
  assert.deepEqual(singleVerdict("lumen", drill, [ranked[0]!], new Map()), { duty: "lumen", ok: false, by: "", why: "no-backup" });
  assert.deepEqual(bothVerdict("time", [{ name: "GOLD", state: "running", healthy: true }, { name: "MAIN", state: null, healthy: false }]), { duty: "time", ok: false, by: "GOLD", why: "one-computer" });
  assert.deepEqual(bothVerdict("kiosk", [{ name: "GOLD", state: "listening", healthy: true }, { name: "MAIN", state: "error", healthy: false }]), { duty: "kiosk", ok: false, by: "MAIN", why: "unhealthy" });
  assert.equal(bothVerdict("kiosk", [{ name: "GOLD", state: "listening", healthy: true }, { name: "MAIN", state: "listening", healthy: true }]).ok, true);
});

test("rules: the servers page's table names what is missing per role", () => {
  const now = Date.parse("2026-12-16T10:00:00Z");
  const base = { computer: "", profile: "", ring: "main" as const, ip: "", online: true, backupFresh: true };
  const gold = { ...base, id: "g", name: "GOLD", profile: "gold-server", pairedAt: "2026-12-10T00:00:00Z", modules: ["kiosk", "lumen", "monitor", "backup", "time"], moduleStates: { kiosk: "listening", time: "running", backup: "ok", lumen: "live" } };
  const main = { ...base, id: "m", name: "MAIN", profile: "main-server", pairedAt: "2026-12-01T00:00:00Z", modules: ["kiosk", "lumen", "monitor", "backup"], moduleStates: { kiosk: "listening", backup: "waiting-token", lumen: "standby" } };
  const beats = new Map<string, StoredBeat>([
    ["g", { at: now, ready, did: {}, version: "" }],
    ["m", { at: now, ready, did: {}, version: "" }],
  ]);
  const rows = dutyTable([gold, main], beats, { lumen: "g", monitor: "g" }, { kiosk: { at: "2026-12-12T19:06:00Z", ok: true, by: "GOLD, MAIN", why: "" } }, { whatsappWorkers: 2, whatsappLive: 1 }, now);
  const row = (d: string) => rows.find((r) => r.duty === d)!;
  assert.equal(row("kiosk").gap, null, "both healthy and drilled 4 days ago");
  assert.equal(row("kiosk").primary?.name, "GOLD");
  assert.equal(row("time").gap, "noBackup", "only GOLD serves the time");
  assert.equal(row("backup").gap, "unhealthy", "MAIN waits for its token");
  assert.equal(row("lumen").gap, "notDrilled");
  assert.equal(row("lumen").acting, "GOLD");
  assert.equal(row("whatsapp").gap, "waScan", "two workers, one linked");
  assert.equal(row("hash").gap, "hashOne");
  assert.equal(row("offline").gap, "none");
});

test("the beat: GOLD holds the single duties, MAIN takes them after 2 silent minutes and gives them back; peers, topic; a supplier is refused", async () => {
  const p = await plant("מפעל תורנות");
  const main = await pairOf(p.owner, { computer: "MAIN-SERVER", modules: MODS });
  const gold = await pairOf(p.owner, { computer: "GOLD-SERVER", profile: "gold-server", modules: MODS });
  const t0 = new Date();
  const at = (s: number) => new Date(t0.getTime() + s * 1000);
  const beat = async (who: { token: string }, s: number, body: Record<string, unknown> = { ready }) => json(await call("beat", { token: who.token, body: { version: "0.28.0", ...body } }, at(s)));
  const g = await beat(gold, 0);
  assert.equal(g.ok, true, JSON.stringify(g));
  assert.deepEqual(g.active, ["lumen", "monitor"]);
  assert.equal(g.every, 30);
  assert.deepEqual(g.peers, [{ computer: "MAIN-SERVER", ip: "10.20.30.6", holds: [] }]);
  assert.equal(g.monitor.topic, monitorTopic(p.plantId));
  assert.match(g.monitor.topic, /^goldflow-[0-9a-f]{24}$/);
  assert.deepEqual((await beat(main, 10)).active, [], "MAIN waits while GOLD beats");
  assert.deepEqual((await beat(main, 120)).active, [], "GOLD's beat is 120 s old: still GOLD's");
  const took = await beat(main, 121);
  assert.deepEqual(took.active, ["lumen", "monitor"], "GOLD silent more than 2 minutes: MAIN takes");
  assert.deepEqual(took.peers, [{ computer: "GOLD-SERVER", ip: "10.20.30.5", holds: [] }]);
  assert.deepEqual((await beat(gold, 150)).active, ["lumen", "monitor"], "GOLD is back: it holds again");
  assert.deepEqual((await beat(main, 160)).active, []);
  // a server not ready for a duty (no Lumen clock found) leaves it to the other
  assert.deepEqual((await beat(gold, 170, { ready: { lumen: false, monitor: true } })).active, ["monitor"]);
  assert.deepEqual((await beat(main, 175)).active, ["lumen"]);
  // the topic set on the site wins over the derived one
  process.env.GOLD_MONITOR_NTFY_TOPIC = "old-monitor-topic";
  try {
    assert.equal((await beat(gold, 180)).monitor.topic, "old-monitor-topic");
  } finally {
    delete process.env.GOLD_MONITOR_NTFY_TOPIC;
  }
  // a supplier's server never beats
  await raw(`insert into partners (id, plant_id, name, role) values ($1, $2, 'ספק', 'supplier')`, [`pa-${p.plantId}`, p.plantId]);
  const sup = await pairOf(p.owner, { computer: "SUPPLIER-PC", profile: "external-supplier", modules: ["supplier-print", "printers", "cache"], partnerId: `pa-${p.plantId}` }, at(190));
  assert.equal((await call("beat", { token: sup.token, body: { ready } }, at(200))).status, 403);
});

test("a server without a WhatsApp key gets one on its own beat: a standby worker of its own, only the hash kept, the key answered once", async () => {
  // the shared relay (no plant column, 0319) is the home plant's: another plant's server never gets a worker
  const other = await plant("מפעל שני בלי וואטסאפ");
  const stranger = await pairOf(other.owner, { computer: "MAIN-SERVER", modules: [...MODS, "whatsapp"] });
  const p = await plant("מפעל מפתח וואטסאפ");
  await raw(`update plants set created_at = (select min(created_at) from plants) - interval '1 second' where id = $1`, [p.plantId]);
  const main = await pairOf(p.owner, { computer: "MAIN-SERVER", modules: [...MODS, "whatsapp"] });
  const plain = await pairOf(p.owner, { computer: "OTHER-PC", modules: MODS });
  const now = new Date();
  assert.equal((await json(await call("beat", { token: stranger.token, body: { ready, wantWaKey: true } }, now))).whatsapp, undefined, "not the home plant");
  const r = await json(await call("beat", { token: main.token, body: { ready, wantWaKey: true } }, now));
  assert.match(r.whatsapp.key, /^gfw_[0-9a-f]{48}$/);
  assert.equal(r.whatsapp.workerId, serverWorkerId(main.id));
  const row = (await raw<{ role: string; token_hash: string }>(`select role, token_hash from meal_relay_workers where worker_id = $1`, [r.whatsapp.workerId]))[0]!;
  assert.equal(row.role, "standby");
  assert.notEqual(row.token_hash, r.whatsapp.key);
  assert.equal(row.token_hash.length, 64);
  // the key works on the relay as that worker
  process.env.MEALS_WA_RELAY_TOKEN = "t".repeat(40);
  const { handleMealsRelay } = await import("@/modules/meals/server/relay.server");
  const jobs = await handleMealsRelay(new Request("http://x/api/meals-relay/jobs?max=1&wa=connected", { headers: { authorization: `Bearer ${r.whatsapp.key}` } }), "jobs", now);
  assert.equal(jobs.status, 200);
  // a second ask replaces the key; a beat without the ask, or a server without the WhatsApp role, gets none
  const again = await json(await call("beat", { token: main.token, body: { ready, wantWaKey: true } }, now));
  assert.notEqual(again.whatsapp.key, r.whatsapp.key);
  assert.equal((await handleMealsRelay(new Request("http://x/api/meals-relay/jobs?max=1", { headers: { authorization: `Bearer ${r.whatsapp.key}` } }), "jobs", now)).status, 401, "the old key stops");
  assert.equal((await json(await call("beat", { token: main.token, body: { ready } }, now))).whatsapp, undefined);
  assert.equal((await json(await call("beat", { token: plain.token, body: { ready, wantWaKey: true } }, now))).whatsapp, undefined);
});

test("a drill: the primary leaves its duties, MAIN's work is the proof, the verdicts stay on the rows through hello, a failure is an incident", async () => {
  const p = await plant("מפעל תרגיל");
  const t0 = new Date("2026-12-19T19:00:00Z"); // Saturday 21:00 Israel time
  const main = await pairOf(p.owner, { computer: "MAIN-SERVER", modules: MODS }, t0);
  const gold = await pairOf(p.owner, { computer: "GOLD-SERVER", profile: "gold-server", modules: MODS }, t0);
  const sql = await getSql();
  const at = (s: number) => new Date(t0.getTime() + s * 1000);
  const beat = async (who: { token: string }, s: number, body: Record<string, unknown> = { ready }) => json(await call("beat", { token: who.token, body: { version: "0.28.0", ...body } }, at(s)));
  await beat(gold, 0);
  await beat(main, 0);
  // the weekly tick starts it (Saturday from 21:00) and the primary loses its duties at once
  const mine = (lines: string[]) => lines.filter((l) => l.startsWith(`drill:${p.plantId}:`));
  const started = mine(await drillTick(async () => sql, at(5)));
  assert.deepEqual(started, [`drill:${p.plantId}:started`]);
  assert.deepEqual((await beat(gold, 10)).active, [], "GOLD is out for the drill");
  assert.equal((await beat(gold, 10)).drill.off, true);
  assert.deepEqual((await beat(main, 15)).active, ["lumen", "monitor"]);
  // MAIN reads the clock while it holds the duty; the monitor did nothing
  await beat(main, 45, { ready, did: { lumen: at(40).toISOString() } });
  assert.deepEqual(mine(await drillTick(async () => sql, at(60))), [], "not over yet");
  const judged = mine(await drillTick(async () => sql, at(6 * 60 + 5)));
  assert.deepEqual(judged, [`drill:${p.plantId}:failed`]);
  assert.deepEqual((await beat(gold, 6 * 60 + 10)).active, ["lumen", "monitor"], "GOLD holds again");
  const screen = await dutyScreen(sql, p.plantId, at(6 * 60 + 20));
  const row = (d: string) => screen.rows.find((r) => r.duty === d)!;
  assert.deepEqual([row("lumen").drill?.ok, row("lumen").drill?.by], [true, "MAIN-SERVER"]);
  assert.deepEqual([row("monitor").drill?.ok, row("monitor").drill?.why], [false, "backup-idle"]);
  assert.equal(row("kiosk").drill?.ok, true, "both serve the clock page");
  assert.equal(row("whatsapp").drill?.why, "no-backup");
  const inc = await raw<{ status: string; message: string }>(`select status, message from incidents where key = $1`, [`drill:${p.plantId}`]);
  assert.equal(inc.length, 1);
  assert.match(inc[0]!.message, /ניטור האתר/);
  // hello from the server never overwrites the site's drill results
  await call("hello", { token: main.token, body: { version: "0.28.0", computer: "MAIN-SERVER", roles: ["main"], modules: MODS, status: { modules: {}, drills: { lumen: { at: "2020-01-01T00:00:00Z", ok: false } } } } });
  const after = await dutyScreen(sql, p.plantId, at(6 * 60 + 30));
  assert.equal(after.rows.find((r) => r.duty === "lumen")!.drill?.ok, true);
  // the same night does not start a second drill; one computer cannot drill
  assert.deepEqual(mine(await drillTick(async () => sql, at(30 * 60))), []);
  const solo = await plant("מפעל יחיד");
  await pairOf(solo.owner, { computer: "ONLY", modules: MODS }, t0);
  await assert.rejects(startDrill(sql, solo.plantId, "t", at(0)), /one-computer/);
  // outside the window the tick does not even open the database
  let opened = false;
  assert.deepEqual(await drillTick(async () => ((opened = true), sql), new Date("2026-12-21T09:00:00Z")), []);
  assert.equal(opened, false);
});

test("Hashavshevet's computer silent 5 minutes in work hours is an incident (its jobs wait in the queue)", async () => {
  const sql = await getSql();
  const work = new Date("2026-12-16T08:00:00Z"); // Wednesday 10:00 Israel time
  await raw(`delete from incidents where key = 'job:hashQuery'`);
  await watchJobs(sql, work, { hashQuery: 4 });
  assert.equal((await raw(`select 1 from incidents where key = 'job:hashQuery' and status = 'open'`)).length, 0, "4 minutes: not yet");
  await watchJobs(sql, work, { hashQuery: 6 });
  assert.equal((await raw(`select 1 from incidents where key = 'job:hashQuery' and status = 'open'`)).length, 1, "6 minutes: an alert");
});

test("a full backup from the site: the plan lists the roles and ticks each server lacks; set-roles carries the ticks (closed list); the owner's button queues it; the topic is the owner's only", async () => {
  const { checkCommand } = await import("@/lib/mes/rules/gold-server");
  const { fullBackupPlans } = await import("@/lib/mes/rules/server-duty");
  const plans = fullBackupPlans([
    { id: "g", name: "GOLD", profile: "gold-server", roles: ["main", "print", "whatsapp", "kiosk"], modules: ["time", "offline"], backupMode: "live" },
    { id: "m", name: "MAIN", profile: "main-server", roles: ["main", "print", "erp", "kiosk"], modules: [], backupMode: "watch" },
    { id: "p", name: "NUC", profile: "print-only", roles: ["print"], modules: [], backupMode: null },
    { id: "x", name: "FULL", profile: "main-server", roles: ["main", "print", "whatsapp", "attendance", "kiosk"], modules: ["time", "offline"], backupMode: "live" },
  ]);
  assert.deepEqual(plans, [
    { serverId: "g", name: "GOLD", on: ["attendance"], tickOn: [] },
    { serverId: "m", name: "MAIN", on: ["whatsapp", "attendance"], tickOn: ["time", "offline-copy", "backup"] },
  ]);
  assert.deepEqual(checkCommand("plant", "set-roles", { on: "attendance", off: "", tickOn: "time,offline-copy" }, "main-server"), { verb: "set-roles", args: { on: "attendance", off: "", tickOn: "time,offline-copy" } });
  assert.deepEqual(checkCommand("plant", "set-roles", { on: "", off: "", tickOn: "backup" }, "main-server"), { verb: "set-roles", args: { on: "", off: "", tickOn: "backup" } }, "ticks alone");
  assert.deepEqual(checkCommand("plant", "set-roles", { on: "", off: "", tickOn: "firewall-off" }, "main-server"), { error: "ticks" });
  assert.deepEqual(checkCommand("plant", "set-roles", { on: "", off: "", tickOn: "time", tickOff: "time" }, "main-server"), { error: "ticks" });
  assert.deepEqual(checkCommand("plant", "set-roles", { on: "", off: "" }, "main-server"), { error: "roles" });

  const { plantId, owner } = await plant("מפעל גיבוי מלא");
  const main = await pairOf(owner, { computer: "MAIN-SERVER", modules: MODS });
  asUser(owner);
  const screen = must(await api.getServerDuty());
  const mine = screen.full.find((p) => p.serverId === main.id);
  assert.ok(mine, JSON.stringify(screen.full));
  assert.deepEqual(mine.on, ["print", "whatsapp"], "hello said main, attendance, kiosk");
  assert.ok(mine.tickOn.includes("time") && mine.tickOn.includes("offline-copy"));
  assert.equal(screen.topic, monitorTopic(plantId), "the owner sees the topic");
  must(await api.completeFullBackup({ serverId: main.id }));
  const cmd = (await getSql())<{ verb: string; args: Record<string, string> }>`select verb, args from server_commands where server_id = ${main.id}`;
  const row = (await cmd)[0]!;
  assert.equal(row.verb, "set-roles");
  assert.equal(row.args.on, "print,whatsapp");
  assert.match(row.args.tickOn ?? "", /time/);
  const again = await api.completeFullBackup({ serverId: main.id });
  assert.equal(again.ok, false, "one role change at a time");

  // an admin who is not the owner sees the table, never the topic nor the button's plans
  const admin = `du-a-${crypto.randomUUID().slice(0, 6)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'מנהל', $2, true)`, [admin, `${admin}@t.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles) values ($1, $2, 'מנהל', 'manager', 'admin')`, [admin, plantId]);
  asUser(admin);
  const seen = must(await api.getServerDuty());
  assert.equal(seen.topic, null);
  assert.deepEqual(seen.full, []);
  assert.equal((await api.completeFullBackup({ serverId: main.id })).ok, false, "the owner only");
  assert.equal((await api.startServerDrill()).ok, false, "the owner only");
});
