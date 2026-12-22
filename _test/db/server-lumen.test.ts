// The Lumen bridge on the site (the owner 15.12.2026: GOLD FLOW Server reads the Lumen clock and the site fills in what it is missing, instead of
// the 20:00 task on the former IT person's PC). Proofs: the rule of that task (2 minutes any way, 30 minutes the same way, deleted and corrected punches
// count by their original time too, a double tap is one punch), the clock's number is the card or else the employee number, its wall time
// is Israel time; until a manager turns it on nothing is written ("watch"); on, each missing punch is added once as a manual punch by
// `lumen` with its reason, card and an `add` fix, even when two servers send the same punches; only a plant computer with the lumen
// module, only while attendance is on.
import assert from "node:assert/strict";
import { generateKeyPairSync, sign as cryptoSign } from "node:crypto";
import { test } from "node:test";
import { asUser, getSql, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { handleServerApi, tokenMessage } from "@/lib/mes/gold-server.server";
import { serverMayCall, ROLE_MODULES } from "@/lib/mes/rules/gold-server";
import { israelLocalMs, lumenFill, lumenLine, memberOf, FILL_DAYS, LUMEN_REASON } from "@/modules/attendance/rules/lumen-fill";
import { lumenStatus } from "@/modules/attendance/server/lumen.server";
import { hoursSettings, saveHoursSettings } from "@/modules/attendance/server/hours.server";
import { loadMember } from "@/lib/mes/api/core";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
const must = <T>(r: R<T>): T => {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
};
process.env.GOLD_SERVER_TOKEN_SECRET = "k".repeat(48);
let ipSeq = 0;
const call = async (action: string, o: { body?: unknown; token?: string; method?: string } = {}, now = new Date()) => {
  const method = o.method ?? "POST";
  const headers: Record<string, string> = { "content-type": "application/json", "x-forwarded-for": `10.9.0.${++ipSeq % 250}` };
  if (o.token) headers.authorization = `Bearer ${o.token}`;
  return handleServerApi(new Request(`http://x/api/server/${action}`, { method, headers, body: method === "POST" ? JSON.stringify(o.body ?? {}) : undefined }), action, now);
};
const json = async (res: Response) => (await res.json()) as any;

async function pairOf(owner: string, modules: string[], computer: string) {
  asUser(owner);
  const { code } = must(await api.createServerCode({ profile: "main-server", name: computer, partnerId: "" }));
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const p = await json(await call("pair", { body: { code, publicKey: publicKey.export({ format: "der", type: "spki" }).toString("base64"), computer, os: "Windows", version: "0.26.0" } }));
  assert.equal(p.ok, true, JSON.stringify(p));
  const n = await json(await call("token", { body: { serverId: p.serverId } }));
  const t = await json(await call("token", { body: { serverId: p.serverId, nonce: n.nonce, signature: cryptoSign("sha256", tokenMessage(p.serverId, n.nonce), { key: privateKey, dsaEncoding: "ieee-p1363" }).toString("base64") } }));
  await call("hello", { token: t.token, body: { version: "0.26.0", computer, roles: ["attendance"], modules, status: {} } });
  return t.token as string;
}

async function plant() {
  const owner = `lu-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים', $2, true)`, [owner, `${owner}@t.test`]);
  asUser(owner);
  const plantId = must(await api.bootstrap({ plantName: "מפעל לומן" })).plantId as string;
  await raw(`insert into plant_modules (plant_id, module_id, enabled) values ($1, 'attendance', true) on conflict do nothing`, [plantId]);
  const add = async (label: string, source: "goldflow" | "lumen", card: number) => {
    const id = `lu-${crypto.randomUUID().slice(0, 8)}`;
    await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [id, label, `${id}@t.test`]);
    await raw(`insert into members (user_id, plant_id, display_name, role, roles, punch_source, adkanit_emp_no, adkanit_card_no) values ($1, $2, $3, 'operator', '', $4, $5, $6)`, [
      id, plantId, label, source, card + 30000, card,
    ]);
    return id;
  };
  return { plantId, owner, a: await add("עובד א", "goldflow", 3288), b: await add("עובד ב", "goldflow", 3212), old: await add("בלומן", "lumen", 3001) };
}

test("the rule: 2 minutes any way, 30 the same way, deleted and corrected count, a double tap is one; card first, else employee number", () => {
  const members = [
    { userId: "a", cardNo: 3288, empNo: 33288 },
    { userId: "b", cardNo: 3212, empNo: 33212 },
  ];
  assert.equal(memberOf("3288", members)?.userId, "a");
  assert.equal(memberOf("33212", members)?.userId, "b", "the employee number when no card matches");
  assert.equal(memberOf("uid:4", members), null);
  // 15.12.2026 07:00 Israel = 05:00 UTC (winter); 1.7.2026 07:00 Israel = 04:00 UTC (summer)
  assert.equal(israelLocalMs("2026-12-15T07:00:00"), Date.parse("2026-12-15T05:00:00Z"));
  assert.equal(israelLocalMs("2026-07-01T07:00:00"), Date.parse("2026-07-01T04:00:00Z"));
  const now = Date.parse("2026-12-15T18:00:00Z");
  const at = (l: string) => israelLocalMs(l)!;
  const known = [
    { userId: "a", atMs: at("2026-12-15T07:00:00"), dir: "in" as const }, // a's morning in, on the site (QR)
    { userId: "b", atMs: at("2026-12-15T16:00:00"), dir: "out" as const }, // b's out, deleted or corrected: still counts
  ];
  const f = lumenFill(
    [
      { user: "3288", at: "2026-12-15T07:01:30", dir: "in" }, // 90 s from a's in: there
      { user: "3288", at: "2026-12-15T07:25:00", dir: "in" }, // 25 min, same way: there
      { user: "3288", at: "2026-12-15T16:30:00", dir: "out" }, // missing: added
      { user: "3288", at: "2026-12-15T16:30:20", dir: "out" }, // a double tap: one punch
      { user: "3212", at: "2026-12-15T15:45:00", dir: "out" }, // 15 min from the deleted out, same way: there
      { user: "3212", at: "2026-12-15T07:10:00", dir: "in" }, // missing: added
      { user: "9999", at: "2026-12-15T07:10:00", dir: "in" }, // nobody
      { user: "3212", at: "2026-12-15T12:00:00", dir: "" }, // no direction
      { user: "3212", at: "2026-12-01T07:00:00", dir: "in" }, // too old
    ],
    members,
    known,
    now,
  );
  assert.deepEqual(
    f.add.map((x) => [x.userId, new Date(x.atMs).toISOString(), x.dir]),
    [
      ["b", "2026-12-15T05:10:00.000Z", "in"],
      ["a", "2026-12-15T14:30:00.000Z", "out"],
    ],
  );
  assert.deepEqual({ existing: f.existing, unknown: f.unknown, noDirection: f.noDirection, outOfRange: f.outOfRange }, { existing: 4, unknown: 1, noDirection: 1, outOfRange: 1 });
});

test("watch until a manager turns it on; then each missing punch once, by lumen, with its reason, card and fix, even from two servers", async () => {
  const p = await plant();
  const main = await pairOf(p.owner, ["adkanit", "lumen"], "MAIN-SERVER");
  const gold = await pairOf(p.owner, ["adkanit", "lumen"], "GOLD-SERVER");
  const now = new Date("2026-12-15T18:00:00Z");
  const punches = [
    { user: "3288", at: "2026-12-15T07:02:00", dir: "in" },
    { user: "33212", at: "2026-12-15T07:05:00", dir: "in" },
    { user: "3001", at: "2026-12-15T07:06:00", dir: "in" }, // punches in Lumen, not GOLD FLOW: not touched
  ];
  const count = async () => (await raw<{ n: number }>(`select count(*)::int as n from attendance_events where plant_id = $1`, [p.plantId]))[0]!.n;

  assert.equal((await hoursSettings(await getSql(), p.plantId)).lumenLive, false, "off by default");
  const w = await json(await call("lumen-punches", { token: main, body: { punches } }, now));
  assert.deepEqual(
    { ok: w.ok, mode: w.mode, wouldAdd: w.wouldAdd, added: w.added, unknown: w.unknown },
    { ok: true, mode: "watch", wouldAdd: 2, added: 0, unknown: 1 },
  );
  assert.equal(await count(), 0, "watch writes nothing");

  const sql = await getSql();
  const s = await hoursSettings(sql, p.plantId);
  await saveHoursSettings(sql, (await loadMember(p.owner))!, { ...s, lumenLive: true });
  assert.equal((await hoursSettings(sql, p.plantId)).lumenLive, true);
  assert.equal((await hoursSettings(sql, p.plantId)).autoExport, true, "the other settings stay");

  const [r1, r2] = await Promise.all([call("lumen-punches", { token: main, body: { punches } }, now), call("lumen-punches", { token: gold, body: { punches } }, now)].map(async (x) => json(await x)));
  assert.equal(r1.added + r2.added, 2, "two servers, the same punches: added once");
  assert.equal(r1.mode, "live");
  const rows = await raw<{ user_id: string; source: string; created_by: string; reason: string; card_no: number; at: string; fixes: number }>(
    `select e.user_id, e.source, e.created_by, e.reason, e.card_no, to_json(e.at)#>>'{}' as at,
       (select count(*)::int from attendance_fixes f where f.event_id = e.id and f.kind = 'add' and f.by_user = 'lumen') as fixes
     from attendance_events e where e.plant_id = $1 order by e.at`,
    [p.plantId],
  );
  assert.deepEqual(
    rows.map((r) => [r.user_id, r.source, r.created_by, r.reason, Number(r.card_no), new Date(r.at).toISOString(), r.fixes]),
    [
      [p.a, "manual", "lumen", LUMEN_REASON, 3288, "2026-12-15T05:02:00.000Z", 1],
      [p.b, "manual", "lumen", LUMEN_REASON, 3212, "2026-12-15T05:05:00.000Z", 1],
    ],
  );
  const again = await json(await call("lumen-punches", { token: main, body: { punches } }, now));
  assert.equal(again.added, 0, "the next pass adds nothing");
  assert.equal(again.existing, 2);

  // a manager deletes one: the clock never brings it back
  await raw(`update attendance_events set voided_at = now() where plant_id = $1 and user_id = $2`, [p.plantId, p.a]);
  assert.equal((await json(await call("lumen-punches", { token: main, body: { punches } }, now))).added, 0);
});

test("refused: no lumen module, attendance off, a bad body", async () => {
  assert.equal(serverMayCall({ kind: "plant", modules: ["lumen"] }, "/api/server/lumen-punches"), true);
  assert.equal(serverMayCall({ kind: "plant", modules: ["adkanit", "kiosk"] }, "/api/server/lumen-punches"), false);
  assert.equal(serverMayCall({ kind: "supplier", modules: ["lumen"] }, "/api/server/lumen-punches"), false);
  assert.deepEqual([...ROLE_MODULES.attendance], ["adkanit", "lumen"], "the attendance role brings it");
  const p = await plant();
  const kioskOnly = await pairOf(p.owner, ["kiosk"], "OTHER");
  assert.equal((await call("lumen-punches", { token: kioskOnly, body: { punches: [] } })).status, 403);
  const main = await pairOf(p.owner, ["lumen"], "MAIN-SERVER");
  assert.equal((await call("lumen-punches", { token: main, body: { punches: "x" } })).status, 400);
  assert.equal((await call("lumen-punches", { token: main, body: { punches: Array(1001).fill({ user: "1", at: "2026-12-15T07:00:00", dir: "in" }) } })).status, 400);
  await raw(`update plant_modules set enabled = false where plant_id = $1 and module_id = 'attendance'`, [p.plantId]);
  assert.equal((await call("lumen-punches", { token: main, body: { punches: [] } })).status, 409);
});

test("the manager sees each server's last Lumen read under the setting: counts, no clock, an error, a silent server; none yet says so", async () => {
  assert.equal(FILL_DAYS, 7, "a week back: a late update or a late switch-on still covers the punches lost since the former IT person's PC stopped (14.12)");
  const now = Date.parse("2026-12-15T18:00:00Z");
  const s = { computer: "MAIN-SERVER", state: "watch", helloAt: "2026-12-15T17:55:00Z", lastPassAt: "2026-12-15T17:50:00Z", mode: "watch", wouldAdd: 12, added: 0, unknown: 3, why: "" };
  assert.deepEqual(lumenLine(s, now), { key: "att.h.lumenWatchLine", at: s.lastPassAt, n: 12, u: 3, why: "" });
  assert.deepEqual(lumenLine({ ...s, state: "live", mode: "live", added: 2 }, now), { key: "att.h.lumenLiveLine", at: s.lastPassAt, n: 2, u: 3, why: "" });
  assert.equal(lumenLine({ ...s, state: "no-clock" }, now).key, "att.h.lumenNoClock");
  assert.deepEqual(lumenLine({ ...s, state: "error", why: "timeout" }, now).why, "timeout");
  assert.equal(lumenLine({ ...s, lastPassAt: "", state: "waiting-token" }, now).key, "att.h.lumenStarting");
  // the backup server while the other reads the clock (the owner 16.12, one reads at a time): "backup", never "started, not finished" forever
  assert.equal(lumenLine({ ...s, lastPassAt: "", state: "standby" }, now).key, "att.h.lumenStandby");
  assert.equal(lumenLine({ ...s, helloAt: "2026-12-15T17:00:00Z" }, now).key, "att.h.lumenSilent", "an hour without hello: silent, whatever it said last");
  assert.equal(lumenLine({ ...s, helloAt: null }, now).key, "att.h.lumenSilent");

  const p = await plant();
  const sql = await getSql();
  assert.deepEqual(await lumenStatus(sql, p.plantId), [], "no server with the module: the screen says none runs it yet");
  await pairOf(p.owner, ["adkanit", "lumen"], "MAIN-SERVER");
  await pairOf(p.owner, ["adkanit"], "OTHER");
  await raw(
    `update servers set last_hello_at = '2026-12-15T17:55:00Z', status = $2::json where plant_id = $1 and computer = 'MAIN-SERVER'`,
    [p.plantId, JSON.stringify({ modules: { lumen: { state: "watch", lastPassAt: "2026-12-15T17:50:00.000Z", mode: "watch", wouldAdd: 12, added: 0, unknown: 3, host: "10.20.30.77" } } })],
  );
  assert.deepEqual(await lumenStatus(sql, p.plantId), [
    { computer: "MAIN-SERVER", state: "watch", helloAt: "2026-12-15T17:55:00.000Z", lastPassAt: "2026-12-15T17:50:00.000Z", mode: "watch", wouldAdd: 12, added: 0, unknown: 3, why: "" },
  ]);
});
