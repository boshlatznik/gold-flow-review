// audit 2026-12, PR-6: the trucks screen (every 30 s), the live deliveries view and the change feed read the GPS points of all
// trucks at once. The number of queries no longer grows with the number of trucks, and each truck still gets exactly its own rows.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser, control, getSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { dayPointsByDevice, deliveriesChanges, deliveriesLive } from "@/lib/mes/deliveries.server";
import { israelYmd } from "@/lib/mes/rules/dates";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

async function plant() {
  const uid = `n1-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const plantId = must(await api.bootstrap({ plantName: "מפעל משאיות" })).plantId as string;
  await raw(`insert into truck_settings (plant_id, depot_address, depot_lat, depot_lng) values ($1, 'מפעל', 32.9, 35.3) on conflict (plant_id) do update set depot_lat = 32.9, depot_lng = 35.3`, [plantId]);
  return plantId;
}

/** a truck with today's points: at the depot, then away (it left), and one old point 3 days ago */
async function truck(plantId: string, name: string, n: number) {
  must(await api.addDriverDevice({ name } as never));
  const id = ((await raw(`select id from driver_devices where plant_id = $1 and name = $2`, [plantId, name])) as { id: string }[])[0]!.id;
  const today = israelYmd();
  await raw(`insert into truck_points (device_id, plant_id, at, lat, lng) values ($1, $2, now() - interval '3 days', 31, 34)`, [id, plantId]);
  for (let i = 0; i < n; i++) {
    const far = i === 0 ? [32.9, 35.3] : [32.9 - i * 0.05, 35.3 - i * 0.05];
    await raw(`insert into truck_points (device_id, plant_id, at, lat, lng, battery) values ($1, $2, ($3::date)::timestamp at time zone 'Asia/Jerusalem' + make_interval(hours => 7, mins => $4::int), $5, $6, 80)`, [id, plantId, today, i * 5, far[0], far[1]]);
  }
  await raw(`insert into truck_day_plans (plant_id, device_id, day, status, stops) values ($1, $2, $3::date, 'approved', $4::jsonb)`, [plantId, id, today, JSON.stringify([{ key: "x", noteIds: [], docNos: [], customer: "c", address: "a", lat: 32, lng: 35, minutes: 10, warnings: [], blocked: false, skipped: false, eta: null, margin: null, estimated: false, pallets: 1, learned: false }])]);
  return id;
}

async function counted<T>(run: () => Promise<T>): Promise<{ value: T; queries: number }> {
  let queries = 0;
  control.onRows = () => {
    queries += 1;
  };
  try {
    return { value: await run(), queries };
  } finally {
    control.onRows = undefined;
  }
}

test("trucks screen, live view and change feed: the same number of queries for 1 truck and for 4", async () => {
  const one = await plant();
  await truck(one, "משאית א", 3);
  const four = await plant();
  for (const [i, name] of ["משאית 1", "משאית 2", "משאית 3", "משאית 4"].entries()) await truck(four, name, 3 + i);
  const sql = await getSql();
  const today = israelYmd();
  const since = new Date(Date.now() - 86_400_000).toISOString();

  const run = async (plantId: string) => {
    const owner = ((await raw(`select user_id from members where plant_id = $1 and role = 'manager' order by created_at limit 1`, [plantId])) as { user_id: string }[])[0]!.user_id;
    asUser(owner);
    const view = await counted(async () => must(await api.trucksView()));
    const live = await counted(() => deliveriesLive(sql, { plantId }, today));
    const feed = await counted(() => deliveriesChanges(sql, { plantId } as never, since, {}));
    return { view, live, feed };
  };
  const a = await run(one);
  const b = await run(four);
  assert.equal(b.view.value.length, 4);
  assert.equal(b.view.queries, a.view.queries, `trucks screen: ${a.view.queries} queries for 1 truck, ${b.view.queries} for 4`);
  assert.equal(b.live.queries, a.live.queries, `live view: ${a.live.queries} vs ${b.live.queries}`);
  assert.equal(b.feed.queries, a.feed.queries, `change feed: ${a.feed.queries} vs ${b.feed.queries}`);

  // each truck still gets its own rows: 31 days of points (today's plus the old one), its last point, today's route, its plan
  const rows = b.view.value.sort((x, y) => x.name.localeCompare(y.name));
  assert.deepEqual(rows.map((r) => r.route.length), [3, 4, 5, 6], "today's points, per truck");
  assert.ok(rows.every((r) => r.last && r.last.battery === 80), "the last point (with its battery) is the truck's own");
  assert.ok(rows.every((r) => r.plan && r.plan.status === "approved"), "today's plan, per truck");
  const live = b.live.value as unknown as { trucks: { departedAt: string | null }[] };
  assert.equal(live.trucks.length, 4);
  assert.ok(live.trucks.every((t) => Boolean(t.departedAt)), "every truck left the depot today");
  assert.equal(b.feed.value.events.filter((e: { type: string }) => e.type === "truck.departed").length, 4, "one departure each");
});

test("dayPointsByDevice: only that Israel day, oldest first, at most 3000 per truck, nothing for no trucks", async () => {
  const p = await plant();
  const id = await truck(p, "משאית ספירה", 4);
  const sql = await getSql();
  const today = israelYmd();
  // a point at 23:59:30 Israel time yesterday and at 00:00:30 today: only the second is today's
  await raw(`insert into truck_points (device_id, plant_id, at, lat, lng) values ($1, $2, ($3::date)::timestamp at time zone 'Asia/Jerusalem' - interval '30 seconds', 1, 1), ($1, $2, ($3::date)::timestamp at time zone 'Asia/Jerusalem' + interval '30 seconds', 2, 2)`, [id, p, today]);
  const got = (await dayPointsByDevice(sql, [id], today)).get(id)!;
  assert.equal(got.length, 5, "4 of the day plus 00:00:30, not 23:59:30 or 3 days ago");
  assert.deepEqual(got.map((x) => x.at), [...got.map((x) => x.at)].sort((a, b) => Date.parse(a) - Date.parse(b)), "oldest first");
  assert.equal(got[0]!.lat, 2);
  assert.equal((await dayPointsByDevice(sql, [], today)).size, 0);
  await raw(`insert into truck_points (device_id, plant_id, at, lat, lng) select $1, $2, ($3::date)::timestamp at time zone 'Asia/Jerusalem' + make_interval(secs => g + 40000), 3, 3 from generate_series(1, 3100) g`, [id, p, today]);
  assert.equal((await dayPointsByDevice(sql, [id], today)).get(id)!.length, 3000, "capped like the old per-truck read");
});

test("address pick before dispatch: the same number of queries for 1 job and for 6", async () => {
  const p = await plant();
  const sql = await getSql();
  const { addressPickNeeded } = await import("@/lib/mes/api/dispatch");
  const keys = (n: number) => Array.from({ length: n }, (_, i) => `order:none-${i}:${(i % 2) + 1}`);
  const one = await counted(() => addressPickNeeded(sql, p, keys(1)));
  const six = await counted(() => addressPickNeeded(sql, p, keys(6)));
  assert.equal(six.queries, one.queries, `${one.queries} queries for 1 job, ${six.queries} for 6`);
  assert.deepEqual(six.value, [], "unknown orders are left out, as before");
});
