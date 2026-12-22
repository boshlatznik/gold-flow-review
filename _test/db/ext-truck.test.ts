// ספק חיצוני, P4 (23.11): משלוח לספק על המשאית — עצירה בלי תעודת משלוח, ואישור הנהג שהמשטחים אצל הספק.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { routeExtCore } from "@/lib/mes/api/ext-route";
import { extShipmentsFor, planShipmentCore, setPartnerShipCore, setShipmentStatusCore, shipmentNotes } from "@/lib/mes/api/ext-shipments";
import { generateKeyPairSync } from "node:crypto";
import { handleDriverApp } from "@/lib/mes/driver-app.server";
import { israelYmd } from "@/lib/mes/rules/dates";
import { loadMember, PARTNER_JOB } from "@/lib/mes/api/core";
import { stockByOrder } from "@/lib/mes/api/stock";
import { getSql } from "@/lib/db";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
function fails<T>(r: R<T>, re?: RegExp): string {
  assert.equal(r.ok, false, `expected failure, got ok: ${JSON.stringify((r as { data: unknown }).data)?.slice(0, 160)}`);
  const e = (r as { error: string }).error;
  if (re) assert.match(e, re);
  return e;
}

let seq = 0;
async function member(plantId: string, name: string, role: "operator" | "manager", extra: { roles?: string; machineId?: string; partnerId?: string } = {}) {
  const id = `es-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [id, name, `${id}@t.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles, partner_id) values ($1, $2, $3, $4, $5, $6)`, [id, plantId, name, role, extra.roles ?? "", extra.partnerId ?? ""]);
  if (extra.machineId) await raw(`insert into machine_grants (user_id, machine_id) values ($1, $2)`, [id, extra.machineId]);
  return id;
}

/** שלב outsource עם שלוש מכונות (ספק א׳, ספק ב׳, המפעל), משתמש לכל ספק, עובד מפעל, מנהל ייצור (גם המחסנאי הסורק) */
async function setup() {
  const owner = `es-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים', $2, true)`, [owner, `${owner}@t.test`]);
  asUser(owner);
  const plantId = must(await api.bootstrap({ plantName: "מפעל ספקים" })).plantId;
  const stage = must(await api.createStage({ name: "ספק חיצוני", column: 1 })).id;
  must(await api.updateStage({ id: stage, outsource: true } as never));
  const mk = async (name: string, partner: string) => {
    let pid = "";
    if (partner) {
      pid = `part-${crypto.randomUUID().slice(0, 8)}`;
      await raw(`insert into partners (id, plant_id, name, role) values ($1, $2, $3, 'supplier')`, [pid, plantId, partner]);
    }
    const id = `${plantId}-${name}`;
    await raw(`insert into machines (id, plant_id, center_id, name, partner_id) values ($1, $2, $3, $4, $5)`, [id, plantId, stage, name, pid]);
    return { id, partnerId: pid };
  };
  const a = await mk("אמג'ד", "ג.ר אריזות");
  const b = await mk("ספק טז", "חברת ספק טז");
  const home = await mk("הקמה במפעל", "");
  const supA = await member(plantId, "אמג'ד", "operator", { partnerId: a.partnerId, machineId: a.id });
  const supB = await member(plantId, "משקם", "operator", { partnerId: b.partnerId, machineId: b.id });
  const prod = await member(plantId, "מנהל ייצור", "manager", { roles: "production" });
  const worker = await member(plantId, "עובד מפעל", "operator", { machineId: home.id });
  return { owner, plantId, stage, a, b, home, supA, supB, prod, worker };
}
type S = Awaited<ReturnType<typeof setup>>;

async function routed(s: S, parts: { m: { id: string }; qty: number; after?: "return" | "direct" }[]) {
  asUser(s.owner);
  const total = parts.reduce((n, p) => n + p.qty, 0);
  const jobNo = String(610000 + Math.floor(Math.random() * 60000) + ++seq);
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: `לקוח ${jobNo}`, itemCode: `IT-${jobNo}`, description: "קופסה", qty: total, gross: total, dueDate: "2026-12-01" }));
  await raw(`update orders set spec = $2 where id = $1`, [orderId, JSON.stringify({ unitPrice: 4.5 })]);
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: total, gross: total }));
  must(await api.saveRoute({ woId, centers: [s.stage] }));
  must(await api.releaseWork([woId]));
  const route = ((await raw(`select id from ext_routes where wo_id = $1`, [woId])) as { id: string }[])[0]!;
  await routeExtCore((await loadMember(s.prod))!, { routeId: route.id, allocations: parts.map((p) => ({ machineId: p.m.id, qty: p.qty, after: p.after ?? "return" })) });
  const pallets = (await raw(`select a.pallet_wo_id as id, w.wo_no, a.partner_id, a.qty from ext_allocations a join work_orders w on w.id = a.pallet_wo_id where a.route_id = $1 and a.status <> 'cancelled' order by a.qty desc`, [route.id])) as { id: string; wo_no: string; partner_id: string; qty: number }[];
  return { woId, jobNo, orderId, routeId: route.id, pallets };
}
const palletFor = (r: Awaited<ReturnType<typeof routed>>, partnerId: string) => r.pallets.find((p) => p.partner_id === partnerId)!;
const scan = (code: string) => api.scanPallet({ code, samePlace: false } as never) as Promise<R<api.ScanReply>>;
const queue = async (uid: string, stage: string) => {
  asUser(uid);
  return must(await api.listQueue(stage)).map((r) => r.id);
};


import { pinPlanClock } from "./plan-clock.ts";
pinPlanClock();
const DAY = israelYmd();
const call = async (action: string, body: object = {}, token = "") =>
  handleDriverApp(new Request(`http://x/api/driver/${action}`, { method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) }), action);

async function truck(s: S) {
  asUser(s.owner);
  const { pairCode, id } = must(await api.addDriverDevice({ name: "משאית 1" } as never)) as { pairCode: string; id?: string };
  const res = await call("pair", { code: pairCode });
  const { token } = (await res.json()) as { token: string };
  const deviceId = id ?? ((await raw(`select id from driver_devices where plant_id = $1 order by created_at desc limit 1`, [s.plantId]))[0] as { id: string }).id;
  return { token, deviceId };
}
const alloc = async (palletId: string) => (await raw(`select id, status, shipment_id from ext_allocations where pallet_wo_id = $1`, [palletId]))[0] as { id: string; status: string; shipment_id: string | null };

test("a supplier shipment goes on a truck and a day: one shipment per supplier+day+truck (extended, not duplicated), only that supplier's destinations, production manager only", async () => {
  const s = await setup();
  const r = await routed(s, [{ m: s.a, qty: 500 }, { m: s.b, qty: 200 }, { m: s.home, qty: 100 }]);
  const t = await truck(s);
  const pa = palletFor(r, s.a.partnerId);
  const pb = palletFor(r, s.b.partnerId);
  const prod = (await loadMember(s.prod))!;
  const a1 = await alloc(pa.id);
  const plan = await planShipmentCore(prod, { partnerId: s.a.partnerId, day: DAY, deviceId: t.deviceId, allocationIds: [a1.id] });
  assert.equal(plan.added, 1);
  assert.equal((await alloc(pa.id)).shipment_id, plan.shipmentId);
  // another supplier's destination cannot ride on A's shipment; the same one cannot be planned twice
  await assert.rejects(planShipmentCore(prod, { partnerId: s.a.partnerId, day: DAY, deviceId: t.deviceId, allocationIds: [(await alloc(pb.id)).id] }), /לא שייך לספק/);
  await assert.rejects(planShipmentCore(prod, { partnerId: s.a.partnerId, day: DAY, deviceId: t.deviceId, allocationIds: [a1.id] }), /כבר משובץ/);
  await assert.rejects(planShipmentCore((await loadMember(s.supA))!, { partnerId: s.a.partnerId, day: DAY, deviceId: t.deviceId, allocationIds: [a1.id] }), /בתפקיד|הפעולה/);
  const b1 = await planShipmentCore(prod, { partnerId: s.b.partnerId, day: DAY, deviceId: t.deviceId, allocationIds: [(await alloc(pb.id)).id] });
  assert.notEqual(b1.shipmentId, plan.shipmentId, "a different supplier is a different stop");
  const list = await extShipmentsFor(await getSql(), s.plantId, DAY);
  assert.deepEqual(list.map((x) => [x.partnerName, x.pallets, x.qty, x.status]), [["ג.ר אריזות", 1, 500, "planned"], ["חברת ספק טז", 1, 200, "planned"]]);
});


const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const KEY = JSON.stringify({ client_email: "user56@example.com", project_id: "gold-flow-trucks", private_key: privateKey.export({ type: "pkcs8", format: "pem" }) });
/** גוגל מדומה: סדר הפוך, שעה קבועה לכל תחנה, קווי רוחב שונים לכל איתור */
function fakeGoogle() {
  const calls = { geocode: 0, optimize: 0, last: null as { model: { shipments: unknown[] } } | null, geocoded: [] as string[] };
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    const reply = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    if (u.includes("oauth2.googleapis.com")) return reply({ access_token: "tok", expires_in: 3600 });
    if (u.includes("geocode.googleapis.com")) {
      calls.geocode++;
      calls.geocoded.push(decodeURIComponent(u.split("/address/")[1]!.split("?")[0]!));
      return reply({ results: [{ location: { latitude: 32 + calls.geocode / 100, longitude: 34.8 }, granularity: "ROOFTOP" }] });
    }
    if (u.includes("routeoptimization.googleapis.com")) {
      calls.optimize++;
      calls.last = JSON.parse(String(init?.body));
      const n = calls.last!.model.shipments.length;
      return reply({ routes: [{ vehicleStartTime: new Date(Date.now() + 60_000).toISOString(), vehicleEndTime: new Date(Date.now() + (n + 2) * 3_600_000).toISOString(), visits: Array.from({ length: n }, (_, i) => ({ shipmentLabel: String(n - 1 - i), startTime: new Date(Date.now() + (i + 1) * 3_600_000).toISOString() })), routePolyline: { points: "_p~iF~ps|U" } }] });
    }
    return real(url as never, init);
  }) as typeof fetch;
  process.env.GOOGLE_ROUTE_KEY_JSON = KEY;
  return { calls, done: () => ((globalThis.fetch = real), delete process.env.GOOGLE_ROUTE_KEY_JSON) };
}

test("the supplier stop is a real stop: in truck_day_plans.stops, in the Google request and route (polyline, start, end), on the day-plan panel; the driver lists it, navigates to it and confirms it with no signature; 'loaded' never changes the allocation, and the refusal says to scan first", async () => {
  const s = await setup();
  const r = await routed(s, [{ m: s.a, qty: 400 }, { m: s.home, qty: 100 }]);
  const t = await truck(s);
  const pa = palletFor(r, s.a.partnerId);
  const prod = (await loadMember(s.prod))!;
  const sh = await planShipmentCore(prod, { partnerId: s.a.partnerId, day: DAY, deviceId: t.deviceId, allocationIds: [(await alloc(pa.id)).id] });
  // not scanned: neither loaded nor delivered, with the clear Hebrew refusal
  await assert.rejects(setShipmentStatusCore(prod, { id: sh.shipmentId, status: "delivered" }), /סרוק יציאה לספק קודם/);
  await assert.rejects(setShipmentStatusCore(prod, { id: sh.shipmentId, status: "loaded" }), /סרוק יציאה לספק קודם/);
  asUser(s.prod);
  must(await scan(pa.wo_no));
  assert.equal((await extShipmentsFor(await getSql(), s.plantId, DAY))[0]!.allScanned, true);
  assert.equal(await setShipmentStatusCore(prod, { id: sh.shipmentId, status: "loaded" }), "loaded");
  assert.equal((await alloc(pa.id)).status, "shipped_to_supplier", "'loaded' is the shipment's state only: the warehouse scan is the one thing that sets shipped_to_supplier");

  const g = fakeGoogle();
  try {
    // the supplier's address is geocoded when it is saved (same geocoder as the customers), and a PO label is on the stop
    asUser(s.prod);
    assert.deepEqual(await setPartnerShipCore(prod, { partnerId: s.a.partnerId, address: "רחוב התעשייה 5", city: "חיפה" }), { located: true });
    assert.deepEqual(g.calls.geocoded, ["רחוב התעשייה 5, חיפה"]);
    const loc = async () => ((await raw(`select lat, lng from partners where id = $1`, [s.a.partnerId]))[0] as { lat: number | null; lng: number | null });
    const first = await loc();
    assert.ok(first.lat !== null && first.lng !== null);
    // the same address again keeps the position (and does not call Google); a new address clears and finds it again
    assert.deepEqual(await setPartnerShipCore(prod, { partnerId: s.a.partnerId, address: "רחוב התעשייה 5", city: "חיפה" }), { located: true });
    assert.equal(g.calls.geocode, 1);
    assert.deepEqual(await loc(), first);
    await setPartnerShipCore(prod, { partnerId: s.a.partnerId, address: "הנמל 1", city: "חיפה" });
    assert.equal(g.calls.geocode, 2);
    assert.notDeepEqual(await loc(), first);
    await raw(`insert into purchase_orders (id, plant_id, supplier_key, supplier_name, status, number) values ('po-ext-1', $1, '30001', 'ג.ר', 'approved', 26200555)`, [s.plantId]);
    await raw(`update ext_shipments set po_id = 'po-ext-1' where id = $1`, [sh.shipmentId]);

    must(await api.saveTruckSettings({ depot: "32.9, 35.3", startMinute: 0, endMinute: 1439, unloadMinutes: 20, extraNoteMinutes: 5 } as never));
    const notes = await shipmentNotes(await getSql(), s.plantId, DAY, t.deviceId);
    assert.deepEqual(notes.map((n) => [n.id, n.customer, n.pallets, n.lat !== null]), [[`ext:${sh.shipmentId}`, "ג.ר אריזות", 1, true]]);
    // מודול הרכש כבוי במפעל = כאילו אין הזמנות רכש (src/lib/mes/purchase-ext-hook.ts): העצירה בלי הזמנה, גם כשהשורה קיימת מפעם
    assert.equal(notes[0]!.docNo, "ספק חיצוני");
    await raw(`insert into plant_modules (plant_id, module_id, enabled, updated_by_name) values ($1, 'purchasing', true, 'בדיקה')`, [s.plantId]);
    assert.equal((await shipmentNotes(await getSql(), s.plantId, DAY, t.deviceId))[0]!.docNo, "ספק חיצוני — הזמנת רכש 26/R00555");
    await raw(`update purchase_orders set number = null, status = 'draft' where id = 'po-ext-1'`);
    assert.equal((await shipmentNotes(await getSql(), s.plantId, DAY, t.deviceId))[0]!.docNo, "ספק חיצוני — הזמנת רכש (טיוטה)");
    await raw(`update purchase_orders set number = 26200555, status = 'approved' where id = 'po-ext-1'`);
    must(await api.computeDayPlan({ day: DAY, deviceId: t.deviceId } as never));
    assert.equal(g.calls.last!.model.shipments.length, 1, "the supplier is a shipment in the Google request");
  } finally {
    g.done();
  }
  const planRow = (await raw(`select stops, polyline, start_at, end_at from truck_day_plans where device_id = $1 and day = $2::date`, [t.deviceId, DAY]))[0] as { stops: { noteIds: string[]; customer: string; docNos: string[]; lat: number | null; eta: string }[]; polyline: string; start_at: string | null; end_at: string | null };
  assert.deepEqual(planRow.stops.map((x) => x.noteIds), [[`ext:${sh.shipmentId}`]]);
  assert.equal(planRow.stops[0]!.customer, "ג.ר אריזות");
  assert.ok(planRow.stops[0]!.lat !== null && planRow.stops[0]!.eta, "located, with an arrival time from the route");
  assert.ok(planRow.polyline && planRow.start_at && planRow.end_at, "polyline, start and end come from the Google route");
  // the day-plan panel shows it (not done yet, and not removable as a customer note)
  const view = must(await api.dayPlanView({ day: DAY } as never));
  assert.equal(view.plans.find((p) => p.deviceId === t.deviceId)!.stops.length, 1);
  assert.ok(!view.shippedIds.includes(`ext:${sh.shipmentId}`));
  must(await api.approveDayPlan({ day: DAY, deviceId: t.deviceId } as never));
  // the driver: the stop is in the plan, with the address and place, and the supplier info
  const plan = (await (await call("plan", {}, t.token)).json()) as { stops: { customer: string; address: string; lat: number | null; done: boolean; ext?: { id: string; status: string; qty: number; pallets: number; allScanned: boolean } }[]; ext?: unknown };
  assert.equal("ext" in plan && plan.ext !== undefined, false, "no sibling array: it is a stop");
  assert.deepEqual(plan.stops.map((x) => [x.customer, x.address, x.lat !== null, x.done, x.ext?.status, x.ext?.qty, x.ext?.allScanned]), [["ג.ר אריזות", "הנמל 1, חיפה", true, false, "loaded", 400, true]]);
  // another truck's driver cannot confirm it; this driver confirms with no signature
  const other = await truck(s);
  assert.equal((await call("ext-stop", { id: plan.stops[0]!.ext!.id }, other.token)).status, 404);
  const done = await call("ext-stop", { id: plan.stops[0]!.ext!.id }, t.token);
  assert.equal(done.status, 200);
  assert.equal((await alloc(pa.id)).status, "at_supplier");
  const after = (await (await call("plan", {}, t.token)).json()) as { stops: { done: boolean }[] };
  assert.equal(after.stops[0]!.done, true);
  assert.ok(must(await api.dayPlanView({ day: DAY } as never)).shippedIds.includes(`ext:${sh.shipmentId}`), "the panel shows it delivered");
  // the other plan has no supplier stop and is exactly as before
  const plain = (await (await call("plan", {}, other.token)).json()) as Record<string, unknown>;
  assert.equal("ext" in plain, false);
});

test("cancelling a shipment frees the destinations and marks the truck's plan for recompute; the week plan shows the supplier stop and the destinations waiting for 'שבץ למשאית'", async () => {
  const s = await setup();
  const r = await routed(s, [{ m: s.a, qty: 300 }, { m: s.b, qty: 100 }]);
  const t = await truck(s);
  const prod = (await loadMember(s.prod))!;
  asUser(s.prod);
  // waiting for assignment: both suppliers, on the week plan
  let week = must(await api.weekPlanView({ from: DAY } as never));
  assert.deepEqual(week.extWaiting.map((g) => [g.partnerName, g.allocations.length]).sort(), [["ג.ר אריזות", 1], ["חברת ספק טז", 1]]);
  const pa = palletFor(r, s.a.partnerId);
  must(await api.planExtShipment({ partnerId: s.a.partnerId, day: DAY, deviceId: t.deviceId, allocationIds: [(await alloc(pa.id)).id] } as never));
  week = must(await api.weekPlanView({ from: DAY } as never));
  assert.deepEqual(week.extWaiting.map((g) => g.partnerName), ["חברת ספק טז"], "the planned one left the waiting list");
  const cell = week.days[0]!.trucks.find((x) => x.deviceId === t.deviceId)!;
  assert.deepEqual(cell.ext.map((x) => [x.partnerName, x.pallets, x.qty, x.status]), [["ג.ר אריזות", 1, 300, "planned"]], "the supplier stop is on the week cell");
  // the plan of that truck and day is marked for recompute
  await raw(`insert into truck_day_plans (plant_id, device_id, day, status, stale) values ($1, $2, $3::date, 'approved', false) on conflict (device_id, day) do update set status = 'approved', stale = false`, [s.plantId, t.deviceId, DAY]);
  const sh2 = await planShipmentCore(prod, { partnerId: s.b.partnerId, day: DAY, deviceId: t.deviceId, allocationIds: [(await alloc(palletFor(r, s.b.partnerId).id)).id] });
  assert.deepEqual(((await raw(`select status, stale from truck_day_plans where device_id = $1`, [t.deviceId]))[0] as { status: string; stale: boolean }), { status: "draft", stale: true });
  assert.equal(await setShipmentStatusCore(prod, { id: sh2.shipmentId, status: "cancelled" }), "cancelled");
  assert.equal((await alloc(palletFor(r, s.b.partnerId).id)).shipment_id, null);
});

test("a shipment with no pallets left (allocations cancelled by a re-route) cannot be loaded or delivered, is not a stop, and a delivered shipment answers the same when repeated; a mixed state is refused", async () => {
  const s = await setup();
  const r = await routed(s, [{ m: s.a, qty: 300 }, { m: s.home, qty: 100 }]);
  const t = await truck(s);
  const prod = (await loadMember(s.prod))!;
  const pa = palletFor(r, s.a.partnerId);
  const sh = await planShipmentCore(prod, { partnerId: s.a.partnerId, day: DAY, deviceId: t.deviceId, allocationIds: [(await alloc(pa.id)).id] });
  // the routing changes before anything was scanned: the supplier's destination is cancelled, the shipment is left with nothing
  await routeExtCore(prod, { routeId: r.routeId, allocations: [{ machineId: s.home.id, qty: 400 }] });
  assert.equal(((await raw(`select count(*)::int as n from ext_allocations where shipment_id = $1 and status <> 'cancelled'`, [sh.shipmentId]))[0] as { n: number }).n, 0);
  await assert.rejects(setShipmentStatusCore(prod, { id: sh.shipmentId, status: "delivered" }), /אין משטחים במשלוח/);
  await assert.rejects(setShipmentStatusCore(prod, { id: sh.shipmentId, status: "loaded" }), /אין משטחים במשלוח/);
  assert.equal(((await raw(`select status from ext_shipments where id = $1`, [sh.shipmentId]))[0] as { status: string }).status, "planned", "nothing was marked");
  assert.deepEqual(await shipmentNotes(await getSql(), s.plantId, DAY, t.deviceId), [], "an empty shipment is not a stop");
  // the driver cannot confirm it either
  const res = await call("ext-stop", { id: sh.shipmentId }, t.token);
  assert.equal(res.status, 409);
  // an empty shipment can still be cancelled
  assert.equal(await setShipmentStatusCore(prod, { id: sh.shipmentId, status: "cancelled" }), "cancelled");

  // delivered is idempotent; planned → delivered without 'loaded' is allowed (loaded is the office's marker only)
  const r2 = await routed(s, [{ m: s.a, qty: 50 }]);
  const p2 = palletFor(r2, s.a.partnerId);
  const sh2 = await planShipmentCore(prod, { partnerId: s.a.partnerId, day: DAY, deviceId: t.deviceId, allocationIds: [(await alloc(p2.id)).id] });
  asUser(s.prod);
  must(await scan(p2.wo_no));
  assert.equal(await setShipmentStatusCore(prod, { id: sh2.shipmentId, status: "delivered" }), "delivered");
  assert.equal(await setShipmentStatusCore(prod, { id: sh2.shipmentId, status: "delivered" }), "delivered");
  assert.equal((await alloc(p2.id)).status, "at_supplier");
  assert.equal(((await raw(`select count(*)::int as n from ext_events where allocation_id = $1 and action = 'arrive'`, [(await alloc(p2.id)).id]))[0] as { n: number }).n, 1, "arrived once");
  // a pallet that is no longer at the supplier (returned) in a shipment that was never delivered: refused
  const r3 = await routed(s, [{ m: s.a, qty: 70 }]);
  const p3 = palletFor(r3, s.a.partnerId);
  const sh3 = await planShipmentCore(prod, { partnerId: s.a.partnerId, day: DAY, deviceId: (await truck(s)).deviceId, allocationIds: [(await alloc(p3.id)).id] });
  asUser(s.prod);
  must(await scan(p3.wo_no));
  await raw(`update ext_allocations set status = 'returned' where pallet_wo_id = $1`, [p3.id]);
  await assert.rejects(setShipmentStatusCore(prod, { id: sh3.shipmentId, status: "delivered" }), /כבר לא אצל הספק/);
});
