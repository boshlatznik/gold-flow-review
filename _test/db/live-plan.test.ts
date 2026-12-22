/**
 * DISPATCH-V2 (the owner 1.12, דרך ה־CTO): שינוי בזמן אמת בסידור שהנהג כבר קיבל — נשאר מאושר, הנהג רואה "המסלול עודכן", תחנה שהסתיימה נעולה;
 * והתראת עצירה: משאית שעומדת מעל הסף רחוק מתחנה בסידור ומהמפעל — בלוח החי וב־/ops.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser, getSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { handleDriverApp } from "@/lib/mes/driver-app.server";
import { israelYmd } from "@/lib/mes/rules/dates";
import { doneKeys, dropFromLive, isLivePlan, liveOrderProblem } from "@/lib/mes/rules/live-plan";
import { metersBetween, stopAlert, stoppedSince } from "@/lib/mes/rules/stop-alert";
import type { PlanStop } from "@/lib/mes/rules/route-plan";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const DAY = israelYmd();
const NOW = Date.parse("2026-12-01T10:00:00Z");
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
const stop = (key: string, o: Partial<PlanStop> = {}): PlanStop => ({ key, noteIds: [key], docNos: [], customer: key, address: "הרצל 1", lat: 32.1, lng: 34.8, hours: "", windows: null, minutes: 20, warnings: [], blocked: false, skipped: false, eta: "", margin: null, estimated: true, pallets: 1, learned: false, ...o });

// ───────────── הכללים ─────────────

test("live plan rules: approved and received is live; a finished stop keeps its place and never leaves", () => {
  assert.equal(isLivePlan({ status: "approved", received_at: "2026-12-01T06:00:00Z" }), true);
  assert.equal(isLivePlan({ status: "approved", received_at: null }), false);
  assert.equal(isLivePlan({ status: "draft", received_at: "x" }), false);
  const stops = [stop("a"), stop("b"), stop("c")];
  assert.deepEqual(doneKeys(stops, new Set(["a"])), ["a"]);
  assert.equal(liveOrderProblem(["a", "b", "c"], ["a", "c", "b"], ["a"]), null, "the rest may move");
  assert.match(liveOrderProblem(["a", "b", "c"], ["b", "a", "c"], ["a"])!, /כבר סיים/);
  assert.deepEqual(dropFromLive(stops, new Set(["c"]), ["a"]).map((s) => s.key), ["a", "c"], "b left; a is finished and stays");
});

test("stopped: since how long in the same spot; no alert near the depot or a stop, or without a fresh point", () => {
  const far = { lat: 32.5, lng: 35.0 };
  const pts = [0, 5, 10, 20, 30].map((m) => ({ at: ago(m), lat: far.lat + m * 0.00001, lng: far.lng }));
  pts.push({ at: ago(40), lat: 32.4, lng: 35.0 });
  const s = stoppedSince(pts, NOW)!;
  assert.equal(s.minutes, 30);
  assert.ok(metersBetween({ lat: 32.5, lng: 35 }, { lat: 32.4, lng: 35 }) > 10_000);
  assert.ok(stopAlert({ points: pts, nowMs: NOW, thresholdMin: 20, depot: null, stops: [] }));
  assert.equal(stopAlert({ points: pts, nowMs: NOW, thresholdMin: 45, depot: null, stops: [] }), null, "under the threshold");
  assert.equal(stopAlert({ points: pts, nowMs: NOW, thresholdMin: 20, depot: null, stops: [{ lat: 32.5005, lng: 35.0 }] }), null, "unloading at a stop");
  assert.equal(stopAlert({ points: pts, nowMs: NOW, thresholdMin: 20, depot: far, stops: [] }), null, "at the depot");
  assert.equal(stoppedSince(pts.map((p) => ({ ...p, at: new Date(Date.parse(p.at) - 3_600_000).toISOString() })), NOW), null, "no fresh point: phone off, not stopped");
});

// ───────────── במסד ─────────────

async function plant() {
  const uid = `lv-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל חי", `${uid}@x.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל חי" }));
  // the new phone app is behind one switch (module new_app, the owner 2.12): on for these tests
  await raw(`insert into plant_modules (plant_id, module_id, enabled, updated_by_name) select plant_id, 'new_app', true, 'בדיקה' from members where user_id = $1 on conflict do nothing`, [uid]);
  return ((await raw(`select plant_id from members where user_id = $1`, [uid]))[0] as any).plant_id as string;
}
const driver = async (action: string, body: object, token: string) =>
  handleDriverApp(new Request(`http://x/api/driver/${action}`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(body) }), action);
async function truck(name: string) {
  const { pairCode } = must(await api.addDriverDevice({ name } as never));
  const { token } = (await (await driver("pair", { code: pairCode }, "")).json()) as { token: string };
  const deviceId = must(await api.dayPlanView({ day: DAY } as never)).devices.find((d) => d.name === name)!.id;
  return { token, deviceId };
}
async function note(customer: string) {
  const no = String(630000 + Math.floor(Math.random() * 9000));
  const { id: orderId } = must(await api.createOrder({ jobNo: no, orderNo: `PO-${no}`, customer, itemCode: "ITEM-LV", description: "קופסה", qty: 10, dueDate: DAY } as never));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 10, gross: 10 } as never));
  must(await api.saveRoute({ woId, centers: ["pack"] } as never));
  must(await api.releaseWork([woId] as never));
  const plantId = ((await raw(`select plant_id from work_orders where id = $1`, [woId]))[0] as any).plant_id as string;
  must(await api.startSetup({ woId, machineId: `${plantId}-pack` } as never));
  must(await api.startRun(woId as never));
  must(await createPallet({ woId, qty: 10, print: false } as never));
  const id = must(await api.createDelivery({ lines: [{ orderId, qty: 10 }], shipAddress: `${customer} 1` } as never)).id;
  must(await api.issueDelivery({ id } as never));
  return id;
}

test("a live route: reorder and take off stops not reached; it stays approved, the driver sees the new revision, and a finished stop is locked", async () => {
  const plantId = await plant();
  await raw(`insert into truck_settings (plant_id, depot_address, depot_lat, depot_lng) values ($1, 'המפעל', 32.0, 34.8) on conflict (plant_id) do update set depot_lat = 32.0, depot_lng = 34.8`, [plantId]);
  const { token, deviceId } = await truck("משאית חיה");
  const ids = [await note("לקוח א"), await note("לקוח ב"), await note("לקוח ג")];
  must(await api.assignTrucks({ day: DAY, ids, deviceId } as never));
  const stops = ids.map((id, i) => stop(id, { customer: `לקוח ${"אבג"[i]}`, lat: 32.1 + i * 0.05 }));
  await raw(`insert into truck_day_plans (plant_id, device_id, day, status, stale, stops, computed_at, approved_at) values ($1, $2, $3::date, 'approved', false, $4::jsonb, now(), now()) on conflict (device_id, day) do update set status = 'approved', stale = false, stops = excluded.stops, approved_at = now()`, [plantId, deviceId, DAY, JSON.stringify(stops)]);
  let plan = (await (await driver("plan", {}, token)).json()) as any;
  assert.equal(plan.revision, undefined, "no change yet: the answer is as before");
  // the first stop is delivered
  await raw(`update deliveries set status = 'shipped', pod_name = 'בדיקה' where id = $1`, [ids[0]]);

  const moveDone = await api.saveStopOrder({ day: DAY, deviceId, keys: [ids[1], ids[0], ids[2]] } as never);
  assert.ok(!moveDone.ok && /כבר סיים/.test(moveDone.error), "a finished stop keeps its place");
  must(await api.saveStopOrder({ day: DAY, deviceId, keys: [ids[0], ids[2], ids[1]] } as never));
  let row = (await raw(`select status, received_at is not null as received, revision, stops from truck_day_plans where device_id = $1 and day = $2::date`, [deviceId, DAY]))[0] as any;
  assert.deepEqual([row.status, row.received, row.revision >= 1], ["approved", true, true], "still with the driver, a new revision");
  plan = (await (await driver("plan", {}, token)).json()) as any;
  assert.deepEqual(plan.stops.map((s: any) => s.key), [ids[0], ids[2], ids[1]], "the driver has the new order at once");
  assert.ok(plan.revision >= 1);
  // the new phone app switch off (the owner 2.12): the driver app answers as before, with no "המסלול עודכן"
  await raw(`update plant_modules set enabled = false where plant_id = $1 and module_id = 'new_app'`, [plantId]);
  assert.equal(plan.newApp, true, "switch on: the page may use the shared 3/4 signing pad");
  const off = (await (await driver("plan", {}, token)).json()) as any;
  assert.equal(off.revision, undefined, "switch off: no revision for the driver app");
  assert.equal(off.newApp, undefined, "switch off: no newApp flag, so the app's own signing screen as before");
  await raw(`update plant_modules set enabled = true where plant_id = $1 and module_id = 'new_app'`, [plantId]);

  // take a stop off: it leaves the route at once, no recompute, still approved
  const before = row.revision;
  must(await api.assignTrucks({ day: DAY, ids: [ids[2]], deviceId: "" } as never));
  row = (await raw(`select status, revision, stops from truck_day_plans where device_id = $1 and day = $2::date`, [deviceId, DAY]))[0] as any;
  assert.deepEqual([row.status, (row.stops as any[]).map((s) => s.key)], ["approved", [ids[0], ids[1]]]);
  assert.ok(row.revision > before);
});

test("stop alert: a truck stopped over the threshold far from its stops shows in the live board and in /ops", async () => {
  const plantId = await plant();
  await raw(`insert into truck_settings (plant_id, depot_address, depot_lat, depot_lng, stop_alert_minutes) values ($1, 'המפעל', 32.0, 34.8, 15) on conflict (plant_id) do update set depot_lat = 32.0, depot_lng = 34.8, stop_alert_minutes = 15`, [plantId]);
  const { deviceId } = await truck("משאית עומדת");
  const now = Date.now();
  for (const m of [0, 5, 10, 15, 20]) await raw(`insert into truck_points (device_id, plant_id, at, lat, lng) values ($1, $2, $3::timestamptz, 32.6, 35.1)`, [deviceId, plantId, new Date(now - m * 60_000).toISOString()]);
  const live = must(await api.dispatchLive({ day: DAY } as never));
  assert.equal(live.alerts.length, 1);
  assert.equal(live.alerts[0]!.truck, "משאית עומדת");
  assert.ok(live.alerts[0]!.minutes >= 20);
  const { opsCenter } = await import("@/modules/ops_center/server/ops-center.server");
  const ops = await opsCenter(await getSql(), plantId, new Date(), async () => ({ read: false as const, alertsUrl: "a", todoUrl: "t" }), async () => ({ count: 0, rows: [] }));
  const tile = ops.tiles.find((t) => t.id === "shipping")!;
  assert.deepEqual(tile.problems.find((p) => p.key === "truckStopped"), { key: "truckStopped", n: 1, sev: "bad", human: true });
});
