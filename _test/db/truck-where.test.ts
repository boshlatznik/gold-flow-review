/**
 * "איפה המשאית" (the owner 9.12): the reading of a truck's live state (rules/truck-where.ts), the role gate on dispatchLive, plant scope,
 * and that the position store keeps the last point per device and purges past 30 days (the driver `points` action).
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { truckWhere, STALE_WHERE_MIN, WHERE_ROLES } from "@/lib/mes/rules/truck-where";
import * as api from "@/lib/mes/api";
import { raw, asUser } from "@/lib/db";
import { israelYmd } from "@/lib/mes/rules/dates";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const NOW = Date.parse("2026-12-09T10:00:00Z");
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
const base = { done: 2, total: 5, next: { customer: "לקוח", eta: ago(-20) } };

test("fresh up to 10 minutes, grey after, none without a point", () => {
  assert.equal(truckWhere({ ...base, last: { lat: 32, lng: 34.8, at: ago(3) } }, NOW).kind, "fresh");
  assert.equal(truckWhere({ ...base, last: { lat: 32, lng: 34.8, at: ago(STALE_WHERE_MIN) } }, NOW).kind, "fresh");
  assert.equal(truckWhere({ ...base, last: { lat: 32, lng: 34.8, at: ago(STALE_WHERE_MIN + 1) } }, NOW).kind, "stale");
  assert.equal(truckWhere({ ...base, last: { lat: 32, lng: 34.8, at: ago(300) } }, NOW).kind, "stale");
  assert.equal(truckWhere({ ...base, last: null }, NOW).kind, "none");
});

test("age, next stop and the counts: done and left", () => {
  const w = truckWhere({ ...base, last: { lat: 32, lng: 34.8, at: ago(7) } }, NOW);
  assert.ok(w.kind === "fresh" && w.ageMin === 7 && w.age.unit === "min" && w.age.n === 7);
  assert.equal(w.left, 3);
  assert.equal(w.done, 2);
  assert.equal(w.next?.customer, "לקוח");
  assert.equal(truckWhere({ done: 5, total: 3, next: null, last: null }, NOW).left, 0, "never negative");
});

test("only the dispatch screen's roles see positions (the owner always)", () => {
  assert.deepEqual([...WHERE_ROLES], ["admin", "production"]);
});

test("every where-text exists in he / en / th / hi", () => {
  for (const f of ["he", "en", "th", "hi"]) {
    const src = readFileSync(new URL(`../../src/lib/i18n/${f}.ts`, import.meta.url), "utf8");
    for (const k of ["title", "panel", "updated", "next", "progress", "center"]) assert.match(src, new RegExp(`"dv2\\.where\\.${k}":`), `${f} dv2.where.${k}`);
  }
});

test("the driver app says the location is shared while it records", () => {
  assert.match(readFileSync(new URL("../../public/driver-app/home.html", import.meta.url), "utf8"), /המיקום משותף עם הסדרן בזמן מסלול/);
});

async function plant(name: string) {
  const uid = `tw-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, name, `${uid}@x.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: name }));
  const manager = async (label: string, roles: string[]) => {
    asUser(uid);
    const email = `${label}-${crypto.randomUUID().slice(0, 5)}@t.test`;
    must(await api.createOperator({ name: label, email, password: "12345678", role: "manager", roles: roles as never }));
    return ((await raw(`select id from "user" where email = $1`, [email]))[0] as { id: string }).id;
  };
  return { uid, plantId: p.plantId, manager };
}

test("dispatchLive: owner, admin and production see positions; sales and print do not; a plant never sees another plant's point; last point per device", async () => {
  const a = await plant("מפעל איפה א");
  const b = await plant("מפעל איפה ב");
  const admin = await a.manager("אדמין", ["admin"]);
  const sales = await a.manager("מכירות", ["sales"]);
  const print = await a.manager("הדפסה", ["print"]);
  const dev = `dev-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into driver_devices (id, plant_id, name, kind, active, created_by) values ($1, $2, 'משאית א', 'vehicle', true, 'test')`, [dev, a.plantId]);
  const t0 = Date.now();
  for (const [min, lat] of [[20, 32.0], [5, 32.1]] as const) {
    await raw(`insert into truck_points (device_id, plant_id, at, lat, lng) values ($1, $2, $3, $4, 34.8)`, [dev, a.plantId, new Date(t0 - min * 60_000).toISOString(), lat]);
  }
  const day = israelYmd();
  asUser(a.uid);
  const own = must(await api.dispatchLive({ day } as never));
  const mine = own.live.find((l) => l.deviceId === dev);
  assert.ok(mine?.last, "the owner sees the truck");
  assert.equal(mine.last.lat, 32.1, "the last point per device wins");
  assert.equal(mine.live, true, "5 minutes old is live");
  asUser(admin);
  assert.ok(must(await api.dispatchLive({ day } as never)).live.some((l) => l.deviceId === dev), "admin sees it");
  for (const who of [sales, print]) {
    asUser(who);
    const r = await api.dispatchLive({ day } as never);
    assert.equal(r.ok, false, "a manager outside the dispatch roles gets no position");
  }
  asUser(b.uid);
  const other = must(await api.dispatchLive({ day } as never));
  assert.ok(!other.live.some((l) => l.deviceId === dev), "another plant never sees this plant's truck");
});

test("points older than 30 days are purged once a night (control nightlySnapshot), not on every upload (code review 13.12)", async () => {
  const driver = readFileSync(new URL("../../src/lib/mes/driver-app.server.ts", import.meta.url), "utf8");
  assert.match(driver, /const KEEP_POINTS_DAYS = 30;[\s\S]*export async function pruneTruckPoints[\s\S]*delete from truck_points where at < now\(\) - make_interval\(days => \$\{KEEP_POINTS_DAYS\}\)/);
  assert.doesNotMatch(driver, /delete from truck_points where plant_id/, "the upload itself deletes nothing");
  assert.match(readFileSync(new URL("../../src/lib/mes/control-api.ts", import.meta.url), "utf8"), /pruneTruckPoints\(sql\)/);
});

test("a dispatcher reads positions but cannot manage devices; a plain worker is refused; the other plant's admin sees nothing", async () => {
  const a = await plant("מפעל סדרן א");
  const b = await plant("מפעל סדרן ב");
  const admin = await a.manager("סדרן", ["admin"]);
  const production = await a.manager("ייצור", ["production"]);
  const dev = `dev-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into driver_devices (id, plant_id, name, kind, active, created_by) values ($1, $2, 'משאית', 'vehicle', true, 'test')`, [dev, a.plantId]);
  const day = israelYmd();
  for (const who of [admin, production]) {
    asUser(who);
    assert.equal((await api.dispatchLive({ day } as never)).ok, true, "reads positions");
    assert.equal((await api.trucksView({ day } as never)).ok, true, "reads the trucks view");
    for (const call of [
      () => api.newPairCode({ deviceId: dev } as never),
      () => api.addDriverDevice({ name: "x", kind: "vehicle" } as never),
      () => api.revokeDriverDevice({ id: dev } as never),
      () => api.undoSignature({ id: "x" } as never),
      () => api.createTruckShare({ deviceId: dev } as never),
    ]) assert.equal((await call()).ok, false, "device administration stays with the owner");
  }
  const worker = `w-${crypto.randomUUID().slice(0, 6)}`;
  asUser(a.uid);
  must(await api.createOperator({ name: "עובד", email: `${worker}@t.test`, password: "12345678", role: "operator" } as never));
  asUser(((await raw(`select id from "user" where email = $1`, [`${worker}@t.test`]))[0] as { id: string }).id);
  assert.equal((await api.dispatchLive({ day } as never)).ok, false, "a worker gets no positions");
  assert.equal((await api.trucksView({ day } as never)).ok, false);
  asUser(b.uid);
  const other = must(await api.trucksView({ day } as never)) as unknown as { trucks?: { id: string }[] };
  assert.ok(!JSON.stringify(other).includes(dev), "plant scope");
});
