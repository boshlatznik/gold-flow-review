// Migration 0333 (one-off data, the owner 3.12.2026 via the CTO): revoke Moti's phone paired as a truck and delete its empty draft plan.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";

const SQL = readFileSync(new URL("../../migrations/0333_remove_moti_truck_device.sql", import.meta.url), "utf8");
const ID = "1e16090e-fcf8-4dac-ae00-e33d54a34e53";

async function plant() {
  const uid = `m33-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = (await api.bootstrap({ plantName: `מפעל ${uid}` })) as { ok: true; data: { plantId: string } };
  return p.data.plantId;
}
async function seed(plantId: string, opts: { stops?: string; day?: string; extraPlan?: boolean } = {}) {
  await raw(`delete from driver_devices where id = $1`, [ID]);
  await raw(`insert into driver_devices (id, plant_id, name, created_by, kind, token_hash) values ($1, $2, 'מוטי', 'x', 'vehicle', $3)`, [ID, plantId, `h-${crypto.randomUUID()}`]);
  await raw(`insert into truck_day_plans (plant_id, device_id, day, status, stops) values ($1, $2, $3, 'draft', $4::jsonb)`, [plantId, ID, opts.day ?? "2026-12-03", opts.stops ?? "[]"]);
  if (opts.extraPlan) await raw(`insert into truck_day_plans (plant_id, device_id, day, status) values ($1, $2, '2026-12-04', 'draft')`, [plantId, ID]);
}
const state = async () => {
  const d = (await raw(`select active, revoked_at is not null as revoked, token_hash is null as no_token from driver_devices where id = $1`, [ID]))[0] as any;
  const n = ((await raw(`select count(*)::int as n from truck_day_plans where device_id = $1`, [ID]))[0] as any).n;
  return { ...d, plans: n };
};

test("0333 without the device does nothing", async () => {
  await raw(`delete from driver_devices where id = $1`, [ID]);
  await raw(SQL);
});

test("0333 on the exact state revokes the device and removes the empty draft", async () => {
  await seed(await plant());
  await raw(SQL);
  assert.deepEqual(await state(), { active: false, revoked: true, no_token: true, plans: 0 });
});

for (const [name, opts] of [
  ["a plan with stops", { stops: '[{"id":"s1"}]' }],
  ["a plan on another day", { day: "2026-12-04" }],
  ["a second plan", { extraPlan: true }],
] as const) {
  test(`0333 refuses ${name} and changes nothing`, async () => {
    await seed(await plant(), opts);
    const before = await state();
    await assert.rejects(raw(SQL), /0333/);
    assert.deepEqual(await state(), before);
  });
}
