// Migration 0335 (order route, the owner 4.12.2026 via the CTO, decisions 1 and 4): a delivery method per planned part (null = the order's)
// and a gate pin on a customer ship location. Additive and idempotent.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";

const SQL = readFileSync(new URL("../../migrations/0335_part_method_gate_pin.sql", import.meta.url), "utf8");

async function plant() {
  const uid = `m35-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = (await api.bootstrap({ plantName: `מפעל ${uid}` })) as { ok: true; data: { plantId: string } };
  return p.data.plantId;
}

async function seed() {
  const plantId = await plant();
  const cust = `c-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into customers (id, plant_id, name) values ($1, $2, 'לקוח אלף')`, [cust, plantId]);
  const order = `o-${crypto.randomUUID().slice(0, 8)}`;
  await raw(
    `insert into orders (id, plant_id, job_no, order_no, customer, item_code, description, qty_ordered, qty_for_wo, gross_qty, due_date, created_by) values ($1, $2, $3, $3, 'לקוח אלף', 'X1', 'פריט', 1, 1, 1, '2026-12-07', 't')`,
    // a job number of its own: 240000 + 0..9998 met another seed in the shared plant (CI 13.12, 241101 already exists)
    [order, plantId, String(240_000_000 + parseInt(crypto.randomUUID().replace(/-/g, "").slice(0, 7), 16))],
  );
  const dev = `d-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into driver_devices (id, plant_id, name, created_by, kind, token_hash) values ($1, $2, 'משאית 2', 'x', 'vehicle', $3)`, [dev, plantId, `h-${dev}`]);
  return { plantId, cust, order, dev };
}

test("0335: a planned part's delivery method is null by default, takes pickup / delivery, refuses anything else", async () => {
  const { plantId, order, dev } = await seed();
  await raw(`insert into truck_planned_jobs (plant_id, day, order_id, device_id) values ($1, '2026-12-07', $2, $3)`, [plantId, order, dev]);
  const row = async () => ((await raw(`select delivery_method from truck_planned_jobs where order_id = $1`, [order]))[0] as any).delivery_method;
  assert.equal(await row(), null, "an existing / new part inherits from the order");
  await raw(`update truck_planned_jobs set delivery_method = 'pickup' where order_id = $1`, [order]);
  assert.equal(await row(), "pickup");
  await raw(`update truck_planned_jobs set delivery_method = 'delivery' where order_id = $1`, [order]);
  assert.equal(await row(), "delivery");
  await assert.rejects(raw(`update truck_planned_jobs set delivery_method = 'truck' where order_id = $1`, [order]), /delivery_method_chk/);
});

test("0335: a ship location has no gate pin by default and keeps one apart from its address point", async () => {
  const { plantId, cust } = await seed();
  const id = `l-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into customer_ship_locations (id, plant_id, customer_id, address, lat, lng) values ($1, $2, $3, 'הרצל 1, רמלה', 31.92, 34.86)`, [id, plantId, cust]);
  const loc = async () => (await raw(`select lat, lng, gate_lat, gate_lng, gate_label from customer_ship_locations where id = $1`, [id]))[0] as any;
  assert.deepEqual(await loc(), { lat: 31.92, lng: 34.86, gate_lat: null, gate_lng: null, gate_label: "" });
  await raw(`update customer_ship_locations set gate_lat = 31.925, gate_lng = 34.865, gate_label = 'שער 3 · רציף' where id = $1`, [id]);
  assert.deepEqual(await loc(), { lat: 31.92, lng: 34.86, gate_lat: 31.925, gate_lng: 34.865, gate_label: "שער 3 · רציף" });
});

test("0335 runs twice without error and keeps the data", async () => {
  const { plantId, order, dev } = await seed();
  await raw(`insert into truck_planned_jobs (plant_id, day, order_id, device_id, delivery_method) values ($1, '2026-12-07', $2, $3, 'pickup')`, [plantId, order, dev]);
  const stmts = SQL.split("\n").filter((l) => !l.startsWith("--")).join("\n").split(/;\s*\n/).map((x) => x.trim()).filter((x) => x && !x.startsWith("set local"));
  assert.equal(stmts.length, 7);
  for (let i = 0; i < 2; i++) for (const st of stmts) await raw(st);
  const r = (await raw(`select delivery_method from truck_planned_jobs where order_id = $1`, [order]))[0] as any;
  assert.equal(r.delivery_method, "pickup");
});
