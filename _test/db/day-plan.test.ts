// סידור יום מול המסד (בעלים 4.11, 9.11): מיקום פעם אחת למקום, גבול החודש, אישור, הטלפון, קישור שיתוף והתראה. גוגל מדומה.
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { test } from "node:test";
import { raw, asUser, getSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { handleDriverApp } from "@/lib/mes/driver-app.server";
import { checkSilentTrucks } from "@/lib/mes/truck-alerts.server";
import { addDaysYmd, israelYmd, minuteInIsrael } from "@/lib/mes/rules/dates";
import { weekdayOf } from "@/lib/mes/rules/route-plan";
import { isSilent } from "@/lib/mes/rules/truck-trips";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
import { pinPlanClock } from "./plan-clock.ts";
pinPlanClock();
const DAY = israelYmd();
const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const KEY = JSON.stringify({ client_email: "user56@example.com", project_id: "gold-flow-trucks", private_key: privateKey.export({ type: "pkcs8", format: "pem" }) });

async function plant() {
  const uid = `dp-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל סידור", `${uid}@x.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל סידור" }));
  return ((await raw(`select plant_id from members where user_id = $1`, [uid]))[0] as any).plant_id as string;
}

let seq = 0;
/** מספר פקע לבדיקה: אקראי כמו קודם, אבל לא אחד שהקובץ כבר לקח — שני מספרים אקראיים זהים באותו מפעל נדחו ("מספר הפקע כבר קיים במפעל", CI 25.11).
 *  לא מונה רץ: המערכת עצמה פותחת פקע במספר הבא אחרי הגבוה, ומונה רץ היה נופל עליו */
const usedJobNos = new Set<string>();
function freshJobNo(base: number, range: number): string {
  let no: string;
  do no = String(base + Math.floor(Math.random() * range) + ++seq);
  while (usedJobNos.has(no));
  usedJobNos.add(no);
  return no;
}
async function issuedNote(customer: string, shipAddress: string, shipInfo = "", item = "ITEM-1", qty = 100) {
  const jobNo = freshJobNo(510000, 60000);
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer, itemCode: item, description: "קופסה", qty, dueDate: israelYmd() } as never));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty, gross: qty } as never));
  must(await api.saveRoute({ woId, centers: ["pack"] } as never));
  must(await api.releaseWork([woId] as never));
  const plantId = ((await raw(`select plant_id from work_orders where id = $1`, [woId]))[0] as any).plant_id as string;
  must(await api.startSetup({ woId, machineId: `${plantId}-pack` } as never));
  must(await api.startRun(woId as never));
  must(await createPallet({ woId, qty, print: false } as never));
  const id = must(await api.createDelivery({ lines: [{ orderId, qty }], shipAddress, shipInfo } as never)).id;
  must(await api.issueDelivery({ id } as never));
  return { id, woId, orderId, code: must(await api.getDelivery(id as never)).signCode as string };
}

const call = async (action: string, body: object = {}, token = "") =>
  handleDriverApp(new Request(`http://x/api/driver/${action}`, { method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) }), action);

async function phone(name = "משאית 1") {
  const { pairCode } = must(await api.addDriverDevice({ name } as never));
  const { token } = (await (await call("pair", { code: pairCode })).json()) as { token: string };
  const devices = must(await api.dayPlanView({ day: DAY } as never)).devices;
  return { token, deviceId: devices.find((d) => d.name === name)!.id };
}

/** גוגל מדומה: סדר ההפוך מהבקשה, ושעה קבועה לכל תחנה */
function fakeGoogle() {
  const calls = { geocode: 0, optimize: 0, last: null as any };
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    const reply = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    if (u.includes("oauth2.googleapis.com")) return reply({ access_token: "tok", expires_in: 3600 });
    if (u.includes("geocode.googleapis.com")) {
      calls.geocode++;
      return reply({ results: [{ location: { latitude: 32 + calls.geocode / 100, longitude: 34.8 }, granularity: "ROOFTOP" }] });
    }
    if (u.includes("routeoptimization.googleapis.com")) {
      calls.optimize++;
      calls.last = JSON.parse(String(init?.body));
      const n = calls.last.model.shipments.length as number;
      return reply({ routes: [{ visits: Array.from({ length: n }, (_, i) => ({ shipmentLabel: String(n - 1 - i), startTime: new Date(Date.now() + (i + 1) * 3_600_000).toISOString() })), routePolyline: { points: "_p~iF~ps|U" } }] });
    }
    return real(url as never, init);
  }) as typeof fetch;
  process.env.GOOGLE_ROUTE_KEY_JSON = KEY;
  return { calls, done: () => ((globalThis.fetch = real), delete process.env.GOOGLE_ROUTE_KEY_JSON) };
}

const openAllDay = () => api.saveTruckSettings({ depot: "32.9, 35.3", startMinute: 0, endMinute: 1439, unloadMinutes: 20, extraNoteMinutes: 5 } as never);

test("saving the customer card keeps the place's id and its map position; a new address clears the position", async () => {
  const plantId = await plant();
  const customerId = crypto.randomUUID();
  await raw(`insert into customers (id, plant_id, name) values ($1, $2, 'לקוח כרטיס')`, [customerId, plantId]);
  const save = (locations: object[]) => api.saveCustomerSites({ customerId, docsAddress: "", docsEmails: "", foreign: false, hsCode: "", currency: "", incoterms: "", docLang: "", paymentTerms: "", locations } as never);
  must(await save([{ address: "הרצל 1", hours: "7:00–14:00" }]));
  const first = must(await api.customerSites({ id: customerId } as never))!.locations[0]!;
  await raw(`update customer_ship_locations set lat = 32, lng = 34.8 where id = $1`, [first.id]);
  must(await save([{ ...first, contactName: "דנה" }, { address: "ויצמן 2" }]));
  let rows = (await raw(`select id, lat, contact_name from customer_ship_locations where customer_id = $1 order by seq`, [customerId])) as any[];
  assert.equal(rows.length, 2);
  assert.equal(rows[0].id, first.id);
  assert.equal(Number(rows[0].lat), 32);
  assert.equal(rows[0].contact_name, "דנה");
  must(await save([{ ...first, address: "הרצל 9" }]));
  rows = (await raw(`select id, lat from customer_ship_locations where customer_id = $1`, [customerId])) as any[];
  assert.equal(rows.length, 1, "the place left off the list is gone");
  assert.equal(rows[0].id, first.id);
  assert.equal(rows[0].lat, null);
});

test("an issued note remembers its place on the card, in any spelling; a typed address has none", async () => {
  const plantId = await plant();
  const customerId = crypto.randomUUID();
  await raw(`insert into customers (id, plant_id, name) values ($1, $2, 'לקוח מקום')`, [customerId, plantId]);
  await raw(`insert into customer_ship_locations (id, plant_id, customer_id, seq, label, address, hours) values ('loc-1', $1, $2, 1, '', 'הרצל 1 אשדוד', '')`, [plantId, customerId]);
  const known = await issuedNote("לקוח מקום", "הרצל  1  אשדוד");
  const typed = await issuedNote("לקוח מקום", "כתובת אחרת");
  const read = async (id: string) => ((await raw(`select ship_location_id from deliveries where id = $1`, [id]))[0] as any).ship_location_id;
  assert.equal(await read(known.id), "loc-1");
  assert.equal(await read(typed.id), null);
});

test("no key yet: the screen says so, and nothing is called", async () => {
  await plant();
  const { deviceId } = await phone();
  must(await openAllDay());
  assert.equal(must(await api.dayPlanView({ day: DAY } as never)).ready, false);
  const res = await api.computeDayPlan({ day: DAY, deviceId } as never);
  assert.ok(!res.ok && res.error.includes("עוד לא מחובר לגוגל"), JSON.stringify(res));
});

test("computing: one place is looked up once, the order comes back, stops are counted, and the 3,000 limit stops the call", async () => {
  const plantId = await plant();
  const { deviceId } = await phone();
  must(await openAllDay());
  const a = await issuedNote("לקוח א", "הרצל 1");
  const b = await issuedNote("לקוח ב", "ויצמן 2", "שעות קבלה בוקר · בתיאום מראש");
  const g = fakeGoogle();
  try {
    must(await api.assignTruck({ day: DAY, deliveryId: a.id, deviceId } as never));
    must(await api.assignTruck({ day: DAY, deliveryId: b.id, deviceId } as never));
    must(await api.computeDayPlan({ day: DAY, deviceId } as never));
    assert.equal(g.calls.geocode, 2);
    assert.equal(g.calls.optimize, 1);
    assert.equal(g.calls.last.considerRoadTraffic, true);
    assert.deepEqual(g.calls.last.model.vehicles[0].startLocation, { latitude: 32.9, longitude: 35.3 });
    let view = must(await api.dayPlanView({ day: DAY } as never));
    assert.equal(view.used, 2);
    const plan = view.plans[0]!;
    assert.equal(plan.status, "draft");
    assert.deepEqual(plan.stops.map((s) => s.customer), ["לקוח ב", "לקוח א"]);
    assert.ok(plan.stops[0]!.warnings.some((w) => w.includes("לא נקראו")));
    assert.ok(plan.stops[0]!.warnings.includes("דורש תיאום מראש"));

    must(await api.computeDayPlan({ day: DAY, deviceId } as never));
    assert.equal(g.calls.geocode, 2, "the second time no address is looked up");
    assert.equal(must(await api.dayPlanView({ day: DAY } as never)).used, 4);

    await raw(`update route_usage set stops = 2999 where plant_id = $1`, [plantId]);
    const before = g.calls.optimize;
    const res = await api.computeDayPlan({ day: DAY, deviceId } as never);
    assert.ok(!res.ok && res.error.includes("הגענו לגבול"), JSON.stringify(res));
    assert.equal(g.calls.optimize, before, "no call to Google over the limit");
    view = must(await api.dayPlanView({ day: DAY } as never));
    assert.equal(view.used, 2999);
  } finally {
    g.done();
  }
});

test("changing a truck after computing needs a new computation before approval; a manual order is marked as an estimate", async () => {
  await plant();
  const { deviceId } = await phone();
  must(await openAllDay());
  const a = await issuedNote("לקוח א", "הרצל 1");
  const b = await issuedNote("לקוח ב", "ויצמן 2");
  const c = await issuedNote("לקוח ג", "בן גוריון 3");
  const g = fakeGoogle();
  try {
    for (const n of [a, b]) must(await api.assignTruck({ day: DAY, deliveryId: n.id, deviceId } as never));
    must(await api.computeDayPlan({ day: DAY, deviceId } as never));
    must(await api.assignTruck({ day: DAY, deliveryId: c.id, deviceId } as never));
    const refused = await api.approveDayPlan({ day: DAY, deviceId } as never);
    assert.ok(!refused.ok && refused.error.includes("מחשבים שוב"), JSON.stringify(refused));
    must(await api.computeDayPlan({ day: DAY, deviceId } as never));
    const keys = must(await api.dayPlanView({ day: DAY } as never)).plans[0]!.stops.map((s) => s.key);
    must(await api.saveStopOrder({ day: DAY, deviceId, keys: [...keys].reverse() } as never));
    const plan = must(await api.dayPlanView({ day: DAY } as never)).plans[0]!;
    assert.deepEqual(plan.stops.map((s) => s.key), [...keys].reverse());
    assert.ok(plan.manual && plan.stops.every((s) => s.estimated));
    assert.equal(plan.polyline, "", "Google's line no longer matches the order");
    must(await api.approveDayPlan({ day: DAY, deviceId } as never));
    assert.equal(must(await api.dayPlanView({ day: DAY } as never)).plans[0]!.status, "approved");
  } finally {
    g.done();
  }
});

test("taking a note off a truck drops it from the plan at once: recomputed, or cut when Google can't; the last one empties the plan", async () => {
  await plant();
  const { deviceId } = await phone();
  must(await openAllDay());
  const a = await issuedNote("לקוח א", "הרצל 1");
  const b = await issuedNote("לקוח ב", "ויצמן 2");
  const c = await issuedNote("לקוח ג", "בן גוריון 3");
  const g = fakeGoogle();
  const customers = async () => must(await api.dayPlanView({ day: DAY } as never)).plans[0]!;
  try {
    for (const n of [a, b, c]) must(await api.assignTruck({ day: DAY, deliveryId: n.id, deviceId } as never));
    must(await api.computeDayPlan({ day: DAY, deviceId } as never));
    must(await api.approveDayPlan({ day: DAY, deviceId } as never));
    const calls = g.calls.optimize;
    must(await api.assignTruck({ day: DAY, deliveryId: a.id, deviceId: "" } as never));
    let plan = await customers();
    assert.equal(g.calls.optimize, calls + 1, "computed again right away");
    assert.deepEqual(plan.stops.map((s) => s.customer).sort(), ["לקוח ב", "לקוח ג"]);
    assert.equal(plan.stale, false);
    assert.equal(plan.status, "draft", "a changed plan is approved again");
  } finally {
    g.done();
  }
  // בלי גוגל: התחנה יורדת, והסידור מסומן לחישוב
  must(await api.assignTruck({ day: DAY, deliveryId: b.id, deviceId: "" } as never));
  let plan = await customers();
  assert.deepEqual(plan.stops.map((s) => s.customer), ["לקוח ג"]);
  assert.equal(plan.stale, true);
  must(await api.assignTruck({ day: DAY, deliveryId: c.id, deviceId: "" } as never));
  plan = await customers();
  assert.deepEqual(plan.stops, []);
  assert.equal(plan.stale, false);
});

test("an old plan left with no notes is cleared by the compute button instead of failing", async () => {
  await plant();
  const { deviceId } = await phone();
  must(await openAllDay());
  const a = await issuedNote("לקוח א", "הרצל 1");
  const g = fakeGoogle();
  try {
    must(await api.assignTruck({ day: DAY, deliveryId: a.id, deviceId } as never));
    must(await api.computeDayPlan({ day: DAY, deviceId } as never));
    // כמו בייצור לפני התיקון: התעודה יצאה והסידור נשאר
    await raw(`delete from truck_assignments where delivery_id = $1`, [a.id]);
    must(await api.computeDayPlan({ day: DAY, deviceId } as never));
    assert.deepEqual(must(await api.dayPlanView({ day: DAY } as never)).plans[0]!.stops, []);
  } finally {
    g.done();
  }
});

test("the phone sees only an approved plan, a signature marks the stop, and recalculating starts from the truck", async () => {
  await plant();
  const { deviceId, token } = await phone();
  must(await openAllDay());
  const a = await issuedNote("לקוח א", "הרצל 1");
  const b = await issuedNote("לקוח ב", "ויצמן 2");
  const g = fakeGoogle();
  try {
    for (const n of [a, b]) must(await api.assignTruck({ day: DAY, deliveryId: n.id, deviceId } as never));
    must(await api.computeDayPlan({ day: DAY, deviceId } as never));
    assert.deepEqual(((await (await call("plan", {}, token)).json()) as any).stops, [], "a draft isn't on the phone");
    must(await api.approveDayPlan({ day: DAY, deviceId } as never));
    const plan = (await (await call("plan", {}, token)).json()) as any;
    assert.equal(plan.stops.length, 2);
    assert.ok(plan.stops[0].lat && plan.stops[0].eta && plan.stops[0].codes[0]);
    assert.equal(plan.stops[0].phone, "", "no phone on the note: empty, not missing");

    await call("sign", { query: b.code, signer: "דנה", png: "iVBORw0KGgo=", at: new Date().toISOString(), lat: 32.1, lng: 34.8, accuracy: 8, method: "qr" }, token);
    const after = (await (await call("plan", {}, token)).json()) as any;
    assert.equal(after.stops.find((s: any) => s.customer === "לקוח ב").done, true);
    assert.equal(((await raw(`select count(*)::int as n from truck_points where device_id = $1`, [deviceId]))[0] as any).n, 1, "a signature is also a point on the route");

    assert.equal((await call("replan", { lat: 32.2, lng: 34.9 }, token)).status, 429, "not twice in three minutes");
    await raw(`update truck_day_plans set computed_at = now() - interval '4 minutes' where device_id = $1`, [deviceId]);
    const fresh = (await (await call("replan", { lat: 32.2, lng: 34.9 }, token)).json()) as any;
    assert.deepEqual(g.calls.last.model.vehicles[0].startLocation, { latitude: 32.2, longitude: 34.9 });
    assert.equal(g.calls.last.model.shipments.length, 1, "only what's left");
    assert.equal(fresh.stops.length, 1, "the signed stop is off the list");
    assert.equal(must(await api.dayPlanView({ day: DAY } as never)).plans[0]!.status, "approved");
  } finally {
    g.done();
  }
});

test("a gap on a line: the note closes marked, the job stays open, the office gets a task; undo clears it", async () => {
  await plant();
  const { token } = await phone();
  const n = await issuedNote("לקוח פער", "הרצל 1");
  const res = (await (await call("sign", { query: n.code, signer: "דנה", png: "iVBORw0KGgo=", at: new Date().toISOString(), lat: 32.1, lng: 34.8, method: "qr", gaps: [{ item: "ITEM-1", sent: 100, received: 80, reason: "פגום" }] }, token)).json()) as any;
  assert.equal(res.ok, true);
  assert.deepEqual(res.closedJobs, []);
  const row = (await raw(`select status, pod_gaps from deliveries where id = $1`, [n.id]))[0] as any;
  assert.equal(row.status, "shipped");
  assert.deepEqual(row.pod_gaps, [{ item: "ITEM-1", sent: 100, received: 80, reason: "פגום" }]);
  assert.ok(((await raw(`select count(*)::int as n from work_orders where order_id = $1 and status = 'released'`, [n.orderId]))[0] as any).n > 0, "the job waiting to ship stays open");
  assert.equal(((await raw(`select count(*)::int as n from tasks where title like 'פער בקבלה%'`))[0] as any).n >= 1, true);
  must(await api.undoSignature({ id: n.id, reason: "טעות" } as never));
  assert.deepEqual(((await raw(`select pod_gaps from deliveries where id = $1`, [n.id]))[0] as any).pod_gaps, []);
});

test("a share link shows the truck's last place and nothing else, and stops working when it expires or is cancelled", async () => {
  await plant();
  const { deviceId, token } = await phone();
  await call("points", { points: [{ at: new Date().toISOString(), lat: 32.1, lng: 34.8 }] }, token);
  const link = must(await api.createTruckShare({ deviceId, hours: 2 } as never)).token;
  const view = must(await api.truckShareView({ token: link } as never))!;
  assert.deepEqual(Object.keys(view).sort(), ["expiresAt", "last", "name"]);
  assert.equal(view.last!.lat, 32.1);
  assert.equal(must(await api.truckShareView({ token: "0".repeat(36) } as never)), null);
  await raw(`update truck_shares set expires_at = now() - interval '1 minute' where device_id = $1`, [deviceId]);
  assert.equal(must(await api.truckShareView({ token: link } as never)), null);
  const second = must(await api.createTruckShare({ deviceId, hours: 8 } as never)).token;
  const row = must(await api.trucksView({} as never)).find((t) => t.id === deviceId)!;
  must(await api.revokeTruckShare({ id: row.shares[0]!.id } as never));
  assert.equal(must(await api.truckShareView({ token: second } as never)), null);
});

test("a silent phone: the working-hours rule", () => {
  const base = { nowMs: 100 * 60_000, lastReportMs: 60 * 60_000, weekday: 1, minuteOfDay: 600, startMinute: 450, endMinute: 1020 };
  assert.equal(isSilent(base), true);
  assert.equal(isSilent({ ...base, lastReportMs: 70 * 60_000 }), false, "30 minutes is fine");
  assert.equal(isSilent({ ...base, weekday: 6 }), false, "no Saturday");
  assert.equal(isSilent({ ...base, minuteOfDay: 470 }), false, "the first 35 minutes of the day");
  assert.equal(isSilent({ ...base, minuteOfDay: 1030 }), false, "after work");
  assert.equal(isSilent({ ...base, weekday: 5, minuteOfDay: 800 }), false, "Friday ends at 13:00");
});

test("a silent phone raises one task a day, and an old app that sends no heartbeat raises none", async (t) => {
  const today = weekdayOf(israelYmd());
  if (today >= 5 || minuteInIsrael() < 35) return t.skip("only on a working day past the first half hour");
  const plantId = await plant();
  const { deviceId, token } = await phone();
  must(await openAllDay());
  const sql = await getSql();
  await raw(`update driver_devices set last_seen = now() - interval '2 hours' where id = $1`, [deviceId]);
  assert.equal(await checkSilentTrucks(sql, plantId, true), 0, "no heartbeat from this app");
  await call("hello", { beat: true }, token);
  await raw(`update driver_devices set last_seen = now() - interval '40 minutes', heartbeat_at = date_trunc('minute', now()) - interval '40 minutes' where id = $1`, [deviceId]);
  if (minuteInIsrael() < 75) return t.skip("the heartbeat would be from before midnight");
  assert.equal(await checkSilentTrucks(sql, plantId, true), 1);
  assert.equal(await checkSilentTrucks(sql, plantId, true), 0, "once a day");
  assert.equal(((await raw(`select count(*)::int as n from tasks where plant_id = $1 and title like '%לא מדווח%'`, [plantId]))[0] as any).n, 1);
});

test("an exact signature fixes a place Google found only roughly, and never moves a good one", async () => {
  const plantId = await plant();
  const { token } = await phone();
  const customerId = crypto.randomUUID();
  await raw(`insert into customers (id, plant_id, name) values ($1, $2, 'לקוח דיוק')`, [customerId, plantId]);
  await raw(`insert into customer_ship_locations (id, plant_id, customer_id, seq, label, address, hours, lat, lng, geo_quality) values ('loc-rough', $1, $2, 1, '', 'רחוב גס 1', '', 32.0, 34.7, 'approx'), ('loc-good', $1, $2, 2, '', 'רחוב טוב 2', '', 32.5, 34.9, '')`, [plantId, customerId]);
  const rough = await issuedNote("לקוח דיוק", "רחוב גס 1");
  const good = await issuedNote("לקוח דיוק", "רחוב טוב 2");
  const loose = await issuedNote("לקוח דיוק", "רחוב גס 1");
  const signAt = (code: string, accuracy: number) => call("sign", { query: code, signer: "דנה", png: "iVBORw0KGgo=", at: new Date(Date.now() - Math.floor(Math.random() * 1e6)).toISOString(), lat: 32.11, lng: 34.81, accuracy, method: "qr" }, token);
  await signAt(loose.code, 300);
  let rows = (await raw(`select id, lat, geo_quality from customer_ship_locations where customer_id = $1 order by seq`, [customerId])) as any[];
  assert.equal(Number(rows[0].lat), 32.0, "a GPS reading of 300 m does not move it");
  await signAt(rough.code, 12);
  await signAt(good.code, 12);
  rows = (await raw(`select id, lat, geo_quality from customer_ship_locations where customer_id = $1 order by seq`, [customerId])) as any[];
  assert.equal(Number(rows[0].lat), 32.11);
  assert.equal(rows[0].geo_quality, "signed");
  assert.equal(Number(rows[1].lat), 32.5, "an exact address stays where Google put it");
});

test("learning: a signed stop from an approved past day is measured once; after five visits unloading follows pallets and the truck's own pace", async () => {
  const plantId = await plant();
  const { deviceId, token } = await phone();
  must(await openAllDay());
  const g = fakeGoogle();
  try {
    const sql = await getSql();
    const yesterday = new Date(Date.now() - 86_400_000);
    const day = israelYmd(yesterday);
    const past = await issuedNote("לקוח עבר", "רחוב עבר 1");
    await call("sign", { query: past.code, signer: "דנה", png: "iVBORw0KGgo=", at: new Date(Date.parse(`${day}T08:30:00Z`)).toISOString(), lat: 32.2, lng: 34.95, accuracy: 8, method: "qr" }, token);
    await raw(`update deliveries set pod_signed_at = $2::timestamptz where id = $1`, [past.id, `${day}T08:30:00Z`]);
    const stop = { key: "לקוח עבר|רחוב עבר 1", noteIds: [past.id], docNos: ["M1"], customer: "לקוח עבר", address: "רחוב עבר 1", lat: 32.2, lng: 34.95, hours: "", windows: null, minutes: 20, warnings: [], blocked: false, skipped: false, eta: `${day}T08:10:00Z`, margin: null, estimated: false, pallets: 2, learned: false };
    await raw(`insert into truck_day_plans (plant_id, device_id, day, status, stops) values ($1, $2, $3::date, 'approved', $4::jsonb)`, [plantId, deviceId, day, JSON.stringify([stop])]);
    for (const [m, lat, lng] of [[0, 32.3, 34.88], [20, 32.2003, 34.9501], [45, 32.3, 34.88]] as const) {
      await raw(`insert into truck_points (device_id, plant_id, at, lat, lng) values ($1, $2, $3::timestamptz, $4, $5) on conflict do nothing`, [deviceId, plantId, new Date(Date.parse(`${day}T08:00:00Z`) + m * 60_000).toISOString(), lat, lng]);
    }
    const today = await issuedNote("לקוח היום", "רחוב היום 2");
    must(await api.assignTruck({ day: DAY, deliveryId: today.id, deviceId } as never));
    must(await api.computeDayPlan({ day: DAY, deviceId } as never));
    const obs = (await raw(`select minutes, pallets from stop_observations where delivery_id = $1`, [past.id]))[0] as any;
    assert.equal(Number(obs.minutes), 25, "arrived 08:20, gone by 08:45");
    let view = must(await api.dayPlanView({ day: DAY } as never));
    assert.equal(view.learned.samples, 1);
    assert.equal(view.plans[0]!.stops[0]!.learned, false, "one visit is not enough");

    for (let i = 0; i < 6; i++) {
      await raw(`insert into stop_observations (delivery_id, plant_id, device_id, day, place, pallets, minutes, leg_planned, leg_actual) values ($1, $2, $3, current_date - 2, $4, $5, $6, 30, 39)`, [
        (await issuedNote(`לקוח ${i}`, `כתובת ${i}`)).id, plantId, deviceId, `מקום ${i}`, i + 1, 10 + 5 * (i + 1),
      ]);
    }
    must(await api.computeDayPlan({ day: DAY, deviceId } as never));
    view = must(await api.dayPlanView({ day: DAY } as never));
    assert.ok(view.learned.samples >= 5 && view.learned.perPallet > 0, JSON.stringify(view.learned));
    assert.equal(view.learned.factor, 1.3);
    assert.equal(view.plans[0]!.stops[0]!.learned, true);
    assert.equal(g.calls.last.model.vehicles[0].travelDurationMultiple, 1.3);
    const before = (await raw(`select count(*)::int as n from stop_observations where plant_id = $1`, [plantId]))[0] as any;
    must(await api.computeDayPlan({ day: DAY, deviceId } as never));
    const after = (await raw(`select count(*)::int as n from stop_observations where plant_id = $1`, [plantId]))[0] as any;
    assert.equal(after.n, before.n, "a past stop is measured once");
    void sql;
  } finally {
    g.done();
  }
});

test("18.11: the driver sees tomorrow (read-only): what is assigned to the truck before any plan, marked as not final; today's screen is unchanged", async () => {
  await plant();
  const { token, deviceId } = await phone("משאית מחר");
  const tomorrowDay = addDaysYmd(DAY, 1);
  const empty = (await (await call("tomorrow", {}, token)).json()) as any;
  assert.equal(empty.day, tomorrowDay);
  assert.deepEqual(empty.stops, []);
  const a = await issuedNote("לקוח מחר", "הרצל 1, חולון");
  must(await api.assignTruck({ day: tomorrowDay, deliveryId: a.id, deviceId } as never));
  const t = (await (await call("tomorrow", {}, token)).json()) as any;
  assert.equal(t.stops.length, 1);
  assert.equal(t.stops[0].customer, "לקוח מחר");
  assert.equal(t.approved, false, "not approved yet");
  assert.equal(((await (await call("plan", {}, token)).json()) as any).stops.length, 0, "today stays empty");
  assert.equal((await call("tomorrow", {}, "bad-token")).status, 401);
});

test("18.11 / 3.12: searching a place by name finds it in Google (Places) once and then from the cache; with Places off it is the 'not enabled' state, never a crash", async () => {
  await plant();
  const g = fakeGoogle();
  const real = globalThis.fetch;
  let placesOff = false;
  let placesCalls = 0;
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    if (String(url).includes("places.googleapis.com")) {
      placesCalls++;
      if (placesOff) return new Response("PERMISSION_DENIED", { status: 403 });
      assert.equal(JSON.parse(String(init?.body)).textQuery, "לקוח כב");
      assert.equal((init?.headers as Record<string, string>)["x-goog-fieldmask"], "places.displayName,places.formattedAddress,places.location");
      return new Response(JSON.stringify({ places: [{ displayName: { text: "לקוח כב" }, formattedAddress: "האומן 5, נתניה", location: { latitude: 32.28, longitude: 34.86 } }] }), { status: 200 });
    }
    return real(url as never, init);
  }) as typeof fetch;
  try {
    const found = must(await api.findPlaces({ text: "לקוח כב" } as never));
    assert.deepEqual(found, { state: "ok", places: [{ name: "לקוח כב", address: "האומן 5, נתניה", lat: 32.28, lng: 34.86 }] });
    // the same query (any spacing): from the 30-day cache, Google is not called again
    assert.deepEqual(must(await api.findPlaces({ text: " מוטי  אריזות " } as never)), found);
    assert.equal(placesCalls, 1);
    placesOff = true;
    assert.deepEqual(must(await api.findPlaces({ text: "אמג'ד ג.ר" } as never)), { state: "disabled", places: [] });
    assert.equal(g.calls.geocode, 0, "no address-lookup fallback per keystroke");
    assert.deepEqual(must(await api.findPlaces({ text: "x" } as never)), { state: "ok", places: [] });
  } finally {
    globalThis.fetch = real;
    g.done();
  }
});
