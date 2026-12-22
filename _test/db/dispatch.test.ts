/** לוח סידור משלוחים (בעלים 17.11): שיבוץ של כמה, סימון "נמסרה", בקשות שינוי מסלול מהנהג, סוג הטלפון, מצב חי */
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { test } from "node:test";
import { raw, asUser, getSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { handleDriverApp } from "@/lib/mes/driver-app.server";
import { israelYmd } from "@/lib/mes/rules/dates";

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


/** שלוש תעודות על משאית אחת, מחושב ומאושר: הבסיס לבדיקות של בקשות */
async function approvedDay() {
  await plant();
  const ph = await phone();
  must(await openAllDay());
  const a = await issuedNote("לקוח א", "הרצל 1");
  const b = await issuedNote("לקוח ב", "ויצמן 2");
  const c = await issuedNote("לקוח ג", "בן גוריון 3");
  const g = fakeGoogle();
  must(await api.assignTrucks({ day: DAY, ids: [a.id, b.id, c.id], deviceId: ph.deviceId } as never));
  must(await api.computeDayPlan({ day: DAY, deviceId: ph.deviceId } as never));
  must(await api.approveDayPlan({ day: DAY, deviceId: ph.deviceId } as never));
  g.done();
  const plan = async () => (await (await call("plan", {}, ph.token)).json()) as any;
  return { ...ph, a, b, c, plan };
}
const sign = (code: string, token: string) => call("sign", { query: code, signer: "דנה", png: "iVBORw0KGgo=", at: new Date().toISOString(), lat: 32.1, lng: 34.8, accuracy: 8, method: "plan" }, token);
const live = async () => must(await api.dispatchLive({ day: DAY } as never));

test("several notes go to a truck in one click, and taking them off clears its plan", async () => {
  await plant();
  const { deviceId } = await phone();
  must(await openAllDay());
  const a = await issuedNote("לקוח א", "הרצל 1");
  const b = await issuedNote("לקוח ב", "ויצמן 2");
  const g = fakeGoogle();
  try {
    assert.equal(must(await api.assignTrucks({ day: DAY, ids: [a.id, b.id], deviceId } as never)).moved, 2);
    let view = must(await api.dayPlanView({ day: DAY } as never));
    assert.deepEqual(view.notes.filter((n) => n.deviceId === deviceId).map((n) => n.id).sort(), [a.id, b.id].sort());
    must(await api.computeDayPlan({ day: DAY, deviceId } as never));
    must(await api.assignTrucks({ day: DAY, ids: [a.id, b.id], deviceId: "" } as never));
    view = must(await api.dayPlanView({ day: DAY } as never));
    assert.ok(view.notes.every((n) => !n.deviceId));
    assert.deepEqual(view.plans[0]!.stops, []);
  } finally {
    g.done();
  }
});

test("a note delivered outside the system is marked with a reason, leaves the waiting list and its plan, and can be undone", async () => {
  const { deviceId, a, b } = await approvedDay();
  const bad = await api.markDelivered({ ids: [a.id], reason: "סתם" } as never);
  assert.ok(!bad.ok);
  const r = must(await api.markDelivered({ ids: [a.id], reason: "יצא במערכת הישנה" } as never));
  assert.equal(r.marked.length, 1);
  const view = must(await api.dayPlanView({ day: DAY } as never));
  assert.ok(!view.notes.some((n) => n.id === a.id), "no longer waiting");
  const stops = view.plans.find((p) => p.deviceId === deviceId)!.stops;
  assert.ok(!stops.some((s) => s.noteIds.includes(a.id)), "left the truck's plan");
  assert.ok(stops.some((s) => s.noteIds.includes(b.id)));
  const doc = (await raw(`select status, pod_method, pod_name from deliveries where id = $1`, [a.id]))[0] as any;
  assert.equal(doc.status, "shipped");
  assert.equal(doc.pod_method, "manual");
  assert.ok(doc.pod_name.includes("יצא במערכת הישנה"));
  must(await api.undoSignature({ id: a.id, reason: "סומן בטעות" } as never));
  assert.equal(((await raw(`select status from deliveries where id = $1`, [a.id]))[0] as any).status, "issued");
});

test("the driver reorders: the phone follows at once, the office gets a task; declining brings the plan's order back, approving keeps the new one", async () => {
  const { deviceId, token, plan } = await approvedDay();
  const first = await plan();
  const keys: string[] = first.stops.map((s: any) => s.key);
  assert.equal(first.phone.kind, "personal");
  assert.equal(first.request, null);
  const wanted = [keys[2], keys[0], keys[1]];
  const res = (await (await call("reorder", { keys: wanted, reason: "פקק בכביש" }, token)).json()) as any;
  assert.ok(res.ok && res.id, JSON.stringify(res));
  let now = await plan();
  assert.deepEqual(now.stops.map((s: any) => s.key), wanted, "the phone follows its own order right away");
  assert.equal(now.request.status, "pending");
  const l = await live();
  assert.equal(l.requests.length, 1);
  assert.equal(l.requests[0]!.kind, "order");
  assert.equal(l.requests[0]!.after.length, 3);
  const task = (await raw(`select status from tasks where id = (select task_id from route_requests where id = $1)`, [res.id]))[0] as any;
  assert.equal(task.status, "todo");
  must(await api.decideRouteRequest({ id: res.id, approve: false } as never));
  now = await plan();
  assert.deepEqual(now.stops.map((s: any) => s.key), keys, "declined: back to the plan");
  assert.equal(now.request.status, "declined");
  assert.equal(((await raw(`select status from tasks where id = (select task_id from route_requests where id = $1)`, [res.id]))[0] as any).status, "done");
  const again = (await (await call("reorder", { keys: wanted, reason: "" }, token)).json()) as any;
  must(await api.decideRouteRequest({ id: again.id, approve: true } as never));
  now = await plan();
  assert.deepEqual(now.stops.map((s: any) => s.key), wanted);
  const view = must(await api.dayPlanView({ day: DAY } as never)).plans.find((p) => p.deviceId === deviceId)!;
  assert.equal(view.status, "approved", "still approved after the office agreed");
  assert.deepEqual(view.stops.filter((s) => !s.blocked && !s.skipped).map((s) => s.key), wanted);
  const decided = await api.decideRouteRequest({ id: again.id, approve: true } as never);
  assert.ok(!decided.ok, "a request is decided once");
});

test("signing at a customer who wasn't next opens a request by itself; skipping a stop moves it to the end and asks too", async () => {
  const { token, plan } = await approvedDay();
  const first = await plan();
  const third = first.stops[2];
  const ok = (await (await sign(third.codes[0], token)).json()) as any;
  assert.ok(ok.ok, JSON.stringify(ok));
  let l = await live();
  const arrived = l.requests.find((r) => r.kind === "arrived")!;
  assert.ok(arrived, "the office sees it without the driver asking");
  assert.equal(arrived.after[0], third.customer);
  let now = await plan();
  assert.equal(now.stops[0].key, third.key, "the phone shows the order it actually drove");
  const next = now.stops[1];
  await call("skip", { reason: "הלקוח ביקש מאוחר יותר", codes: next.codes }, token);
  now = await plan();
  assert.equal(now.stops.at(-1).key, next.key);
  l = await live();
  assert.equal(l.requests.filter((r) => r.status === "pending").length, 1, "the newer request replaces the open one");
  assert.equal(l.requests.find((r) => r.status === "pending")!.kind, "skip");
});

// הבעלים 16.12 (לקוח ח, M00480/26): הנהג חתם, הטלפון עוד הראה את התחנה פתוחה, והוא דילג עליה. במשרד נשארה בקשת דילוג פתוחה על תחנה שנמסרה
test("skipping a stop that is already signed asks nothing; signing a stop closes its open skip request", async () => {
  const { token, plan } = await approvedDay();
  const first = (await plan()).stops[0];
  assert.ok(((await (await sign(first.codes[0], token)).json()) as any).ok);
  const late = (await (await call("skip", { reason: "הלקוח ביקש מאוחר יותר", codes: first.codes }, token)).json()) as any;
  assert.equal(late.signed, true, "the phone hears that the stop is already signed");
  let l = await live();
  assert.equal(l.requests.filter((r) => r.status === "pending").length, 0, "no skip request for a delivered stop");
  const second = (await plan()).stops.find((s: any) => s.key !== first.key && !s.done);
  await call("skip", { reason: "הלקוח ביקש מאוחר יותר", codes: second.codes }, token);
  l = await live();
  assert.equal(l.requests.find((r) => r.status === "pending")?.kind, "skip");
  assert.ok(((await (await sign(second.codes[0], token)).json()) as any).ok);
  const rows = (await raw(`select status, decided_by_name from route_requests where kind = 'skip' and stop_key = $1`, [second.key])) as any[];
  assert.deepEqual(rows.map((r) => [r.status, r.decided_by_name]), [["declined", "נחתם בתחנה"]], "signed: the skip request closes by itself");
});

test("a work phone tracks by itself in work hours; the live board shows where each truck is and what's next", async () => {
  const { deviceId, token, plan } = await approvedDay();
  must(await api.setPhoneKind({ deviceId, kind: "work" } as never));
  const p = await plan();
  assert.deepEqual(p.phone, { kind: "work", autoTrack: true, fromMinute: 420, toMinute: 1140 });
  assert.equal(must(await api.dayPlanView({ day: DAY } as never)).devices[0]!.phoneKind, "work");
  await raw(`insert into truck_points (device_id, plant_id, at, lat, lng, speed) values ($1, (select plant_id from driver_devices where id = $1), now(), 32.05, 34.8, 14)`, [deviceId]);
  let l = (await live()).live.find((x) => x.deviceId === deviceId)!;
  assert.ok(l.live && l.moving);
  assert.equal(l.total, 3);
  assert.equal(l.done, 0);
  assert.equal(l.next!.customer, p.stops[0].customer);
  await sign(p.stops[0].codes[0], token);
  l = (await live()).live.find((x) => x.deviceId === deviceId)!;
  assert.equal(l.done, 1);
  assert.equal(l.next!.customer, p.stops[1].customer);
});

test("the waiting list carries pallets and map places for the board", async () => {
  await plant();
  const a = await issuedNote("לקוח א", "הרצל 1");
  await raw(`update deliveries set ship_lat = 32.1, ship_lng = 34.9 where id = $1`, [a.id]);
  const n = must(await api.dayPlanView({ day: DAY } as never)).notes.find((x) => x.id === a.id)!;
  assert.equal(n.lat, 32.1);
  assert.equal(n.lng, 34.9);
  assert.ok(Array.isArray(n.palletNos));
});

/** פקע עם משטחים בממתין למשלוח, בלי תעודה */
async function waitingJob(customer: string, pallets: number[]) {
  const jobNo = freshJobNo(530000, 60000);
  const qty = pallets.reduce((a, b) => a + b, 0);
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer, itemCode: `IT-${jobNo}`, description: `קופסה ${jobNo}`, qty, gross: qty, dueDate: DAY } as never));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty, gross: qty } as never));
  must(await api.saveRoute({ woId, centers: ["pack"] } as never));
  must(await api.releaseWork([woId] as never));
  const plantId = ((await raw(`select plant_id from work_orders where id = $1`, [woId]))[0] as any).plant_id as string;
  must(await api.startSetup({ woId, machineId: `${plantId}-pack` } as never));
  must(await api.startRun(woId as never));
  for (const q of pallets) must(await createPallet({ woId, qty: q, print: false } as never));
  return { jobNo, orderId, qty, plantId };
}
const board = async () => must(await api.dayPlanView({ day: DAY } as never));

test("a job waiting to ship without a note is on the board by job name and pallets, goes on a truck, becomes a stop, and reminds to issue a note", async () => {
  await plant();
  const { deviceId } = await phone();
  must(await openAllDay());
  const j = await waitingJob("לקוח פקע", [40, 60]);
  let v = await board();
  const job = v.jobs.find((x) => x.orderId === j.orderId)!;
  assert.ok(job, "listed without a note");
  assert.equal(job.pallets.length, 2);
  assert.equal(job.description, `קופסה ${j.jobNo}`);
  must(await api.assignTrucks({ day: DAY, ids: [`order:${j.orderId}`], deviceId } as never));
  v = await board();
  assert.equal(v.planned.find((p) => p.orderId === j.orderId)?.deviceId, deviceId);
  const { raiseJobReminders } = await import("@/lib/mes/dispatch.server");
  const sql = await getSql();
  assert.equal(await raiseJobReminders(sql, j.plantId), 1);
  assert.equal(await raiseJobReminders(sql, j.plantId), 0, "once per job and day");
  const task = (await raw(`select t.title, t.status from tasks t join job_note_reminders r on r.task_id = t.id where r.order_id = $1`, [j.orderId]))[0] as any;
  assert.match(task.title, new RegExp(`להנפיק תעודה: פקע ${j.jobNo}`));
  const g = fakeGoogle();
  try {
    must(await api.computeDayPlan({ day: DAY, deviceId } as never));
    const stop = (await board()).plans[0]!.stops.find((s) => s.noteIds.includes(`order:${j.orderId}`))!;
    assert.equal(stop.pallets, 2);
  } finally {
    g.done();
  }
  // הונפקה תעודה: היא על המשאית, השיבוץ המוקדם יצא, והתזכורת נסגרת
  const id = must(await api.createDelivery({ lines: [{ orderId: j.orderId, qty: j.qty }], shipAddress: "הרצל 1" } as never)).id;
  must(await api.issueDelivery({ id } as never));
  v = await board();
  assert.equal(v.notes.find((n) => n.id === id)?.deviceId, deviceId);
  assert.ok(!v.planned.some((p) => p.orderId === j.orderId));
  assert.ok(!v.jobs.some((x) => x.orderId === j.orderId), "pallets are in the note now");
  const n = v.notes.find((x) => x.id === id)!;
  assert.equal(n.jobs[0]!.jobNo, j.jobNo);
  assert.equal(n.jobs[0]!.pallets, 2);
  await raiseJobReminders(sql, j.plantId);
  assert.equal(((await raw(`select status from tasks where title like $1`, [`%פקע ${j.jobNo}%`]))[0] as any).status, "done");
});

test("a job splits by pallet: each part gets its own truck and place, the stop goes to that place, and merging brings it back", async () => {
  await plant();
  const a = await phone("משאית א");
  const b = await phone("משאית ב");
  must(await openAllDay());
  const j = await waitingJob("לקוח פיצול", [10, 20, 30]);
  const job = (await board()).jobs.find((x) => x.orderId === j.orderId)!;
  const one = job.pallets[0]!.woId;
  const all = await api.splitJob({ day: DAY, orderId: j.orderId, woIds: job.pallets.map((p) => p.woId) } as never);
  assert.ok(!all.ok, "at least one pallet stays");
  const { part } = must(await api.splitJob({ day: DAY, orderId: j.orderId, woIds: [one] } as never));
  assert.equal(part, 2);
  must(await api.setDeliveryPlace({ day: DAY, key: `order:${j.orderId}:2`, locationId: "", address: "מחסן חיצוני, אשדוד" } as never));
  must(await api.assignTrucks({ day: DAY, ids: [`order:${j.orderId}`], deviceId: a.deviceId } as never));
  must(await api.assignTrucks({ day: DAY, ids: [`order:${j.orderId}:2`], deviceId: b.deviceId } as never));
  const g = fakeGoogle();
  try {
    must(await api.computeDayPlan({ day: DAY, deviceId: b.deviceId } as never));
    must(await api.computeDayPlan({ day: DAY, deviceId: a.deviceId } as never));
    const v = await board();
    const sb = v.plans.find((p) => p.deviceId === b.deviceId)!.stops[0]!;
    assert.equal(sb.address, "מחסן חיצוני, אשדוד");
    assert.equal(sb.pallets, 1);
    assert.equal(v.plans.find((p) => p.deviceId === a.deviceId)!.stops[0]!.pallets, 2);
  } finally {
    g.done();
  }
  must(await api.mergeJob({ orderId: j.orderId } as never));
  const v = await board();
  assert.equal(v.planned.filter((p) => p.orderId === j.orderId).length, 1);
  assert.equal(v.jobs.find((x) => x.orderId === j.orderId)!.parts.length, 1);
});

test("an issued note can go to another place: the plan uses it, the note's log says the paper didn't change", async () => {
  await plant();
  await phone();
  const n = await issuedNote("לקוח מקום אחר", "הרצל 1");
  must(await api.setDeliveryPlace({ day: DAY, key: n.id, locationId: "", address: "ויצמן 9, רחובות" } as never));
  const row = (await raw(`select ship_address, ship_lat from deliveries where id = $1`, [n.id]))[0] as any;
  assert.equal(row.ship_address, "ויצמן 9, רחובות");
  assert.equal(row.ship_lat, null);
  const ev = (await raw(`select detail from delivery_events where delivery_id = $1 order by created_at desc limit 1`, [n.id]))[0] as any;
  assert.match(ev.detail, /המודפסת לא השתנתה/);
});

test("an address chosen in the note survives issue (the owner 25.11, P00005/26: 'הכתובת השתנתה!! בחרתי כתובת אחרת!'): the plan's place replaces only a default address, and the log says the plan had another place", async () => {
  await plant();
  await phone();
  must(await openAllDay());
  const planned = "לקוח ל, היוצרים 1, כרמיאל";
  const typed = "CUSTOMER TEXTILE SHAMAL EL-SAEED\nInsustrial Zone New El Menia\nEGYPT";
  const ship = async (customer: string, shipAddress: string) => {
    const j = await waitingJob(customer, [50]);
    // the order was placed ahead on the shipping plan, with the customer's usual place
    must(await api.setDeliveryPlace({ day: DAY, key: `order:${j.orderId}`, locationId: "", address: planned } as never));
    const id = must(await api.createDelivery({ lines: [{ orderId: j.orderId, qty: 50 }], shipAddress } as never)).id;
    must(await api.issueDelivery({ id } as never));
    const row = (await raw(`select coalesce(print_ship_to, ship_address) as printed, ship_address from deliveries where id = $1`, [id]))[0] as { printed: string; ship_address: string };
    const log = (await raw(`select detail from delivery_events where delivery_id = $1 and action = 'note'`, [id])) as { detail: string }[];
    return { address: row.printed, route: row.ship_address, log: log.map((e) => e.detail).join(" | ") };
  };

  // chosen in the note: kept, and the log tells the plan had another place
  const chosen = await ship("לקוח כתובת שנבחרה", typed);
  assert.equal(chosen.address, typed, "the note keeps the address chosen in it, lines and all");
  assert.equal(chosen.route, planned, "the truck goes to the plan's place (the owner 13.12: 'כרמיאל, מסמך מצרים')");
  assert.match(chosen.log, /בסידור המשלוחים היה מקום אחר \(לקוח ל, היוצרים 1, כרמיאל\); נשארה הכתובת שנבחרה בתעודה/);

  // no address of its own: the plan's place goes in, as before
  const empty = await ship("לקוח בלי כתובת", "");
  assert.equal(empty.address, planned);
  assert.match(empty.log, /מקום האספקה לפי סידור המשלוחים: לקוח ל/);
});

test("an address picked on the note that is also the customer's own place survives issue (the owner 13.12, P00015/26: 'במחשב מציג את מה שבחרתי, בפועל מדפיס משהו אחר')", async () => {
  const plantId = await plant();
  await phone();
  must(await openAllDay());
  const planned = "היוצרים 1, כרמיאל";
  const egypt = "INDUSTRIAL ZONE-NEW EL MENIA";
  const customer = "Custr בדיקה";
  const cardId = crypto.randomUUID();
  await raw(`insert into customers (id, plant_id, name, address, city) values ($1, $2, $3, '132 W 36th Street', 'New York')`, [cardId, plantId, customer]);
  // the customer's first delivery place is Egypt: picking it on the note makes the note's address equal a "default"
  await raw(`insert into customer_ship_locations (id, plant_id, customer_id, seq, address) values ($1, $2, $3, 1, $4)`, [crypto.randomUUID(), plantId, cardId, egypt]);
  const j = await waitingJob(customer, [50]);
  must(await api.setDeliveryPlace({ day: DAY, key: `order:${j.orderId}`, locationId: "", address: planned } as never));
  const id = must(await api.createDelivery({ lines: [{ orderId: j.orderId, qty: 50 }], shipAddress: egypt } as never)).id;
  assert.equal(must(await api.getDelivery(id as never)).shipAddress, egypt, "the draft on screen shows Egypt");
  must(await api.issueDelivery({ id } as never));
  const printed = must(await api.getDelivery(id as never));
  assert.equal(printed.shipAddress, egypt, "the issued note prints what the screen showed, not the plan's Karmiel");
  assert.equal(printed.routeAddress, planned, "the truck still goes to Karmiel");
  const log = ((await raw(`select detail from delivery_events where delivery_id = $1 and action = 'note'`, [id])) as { detail: string }[]).map((e) => e.detail).join(" | ");
  assert.match(log, /בסידור המשלוחים היה מקום אחר \(היוצרים 1, כרמיאל\); נשארה הכתובת שנבחרה בתעודה/);
});

test("a place set on the board / by the bot on an issued note moves the truck, not the printed Ship To (the owner 13.12, P00015/26: 'כרמיאל, מסמך מצרים')", async () => {
  const plantId = await plant();
  const egypt = "CUSTOMER TEXTILE SHAMAL EL-SAEED\nIndustrial Zone New El Menia\nEGYPT";
  const karmiel = "היוצרים 1, כרמיאל";
  const n = await issuedNote("Custr בוט", karmiel);
  // the office corrects the printed Ship To (the office worker, 12:51)
  must(await api.editShipTo({ id: n.id, address: egypt, contact: "", phone: "", info: "" } as never));
  // the logistics bot sets the truck's place (14:00): allowed, and the printed address stays
  const { botActor } = await import("@/lib/mes/delivery-actions.server");
  const dp = await import("@/lib/mes/api/dispatch");
  await dp.setDeliveryPlaceCore(botActor(plantId), dp.setDeliveryPlaceInput({ day: DAY, key: n.id, locationId: "", address: karmiel, reason: "" }));
  let doc = must(await api.getDelivery(n.id as never));
  assert.equal(doc.shipAddress, egypt, "the Packing List still prints Egypt");
  assert.equal(doc.routeAddress, karmiel, "the truck goes to Karmiel");
  // a person's later place change moves the truck only, too
  must(await api.setDeliveryPlace({ day: DAY, key: n.id, locationId: "", address: "הנגב 5, אשדוד" } as never));
  doc = must(await api.getDelivery(n.id as never));
  assert.equal(doc.shipAddress, egypt);
  assert.equal(doc.routeAddress, "הנגב 5, אשדוד");
  // correcting the printed Ship To now changes only the print
  must(await api.editShipTo({ id: n.id, address: "EL-MENIA, EGYPT", contact: "", phone: "", info: "" } as never));
  doc = must(await api.getDelivery(n.id as never));
  assert.equal(doc.shipAddress, "EL-MENIA, EGYPT");
  assert.equal(doc.routeAddress, "הנגב 5, אשדוד");
  // the Hashavshevet lines carry the printed address
  const { hashLinesFor } = await import("@/lib/mes/api/delivery");
  const lines = await hashLinesFor(await getSql(), plantId, n.id);
  assert.ok(lines.length > 0);
  assert.equal(lines[0]!.address, "EL-MENIA, EGYPT");
});

test("addressIsDefault: empty or one of the defaults, ignoring case, spaces, commas and line breaks", async () => {
  const { addressIsDefault } = await import("@/lib/mes/rules/delivery-pack");
  assert.equal(addressIsDefault("", ["x"]), true);
  assert.equal(addressIsDefault("Herzl 1,\nTel Aviv", ["herzl 1 tel aviv"]), true);
  assert.equal(addressIsDefault("CUSTOMER TEXTILE\nEGYPT", ["לקוח ל, היוצרים 1, כרמיאל", ""]), false);
  assert.equal(addressIsDefault("anything", ["", "  "]), false, "an empty default never matches a real address");
});

// ---- מקום אחר: שדות נפרדים, עיר חובה, איש קשר, מקום חדש נכנס לכתובות המוכרות (הבעלים 30.11) ----
async function card(plantId: string, customer: string) {
  const id = crypto.randomUUID();
  await raw(`insert into customers (id, plant_id, name, address, city) values ($1, $2, $3, 'התעשייה 1', 'חיפה')`, [id, plantId, customer]);
  return id;
}
const places = async (plantId: string, customer: string) =>
  (await raw(`select l.id, l.address, l.contact_name, l.contact_phone from customer_ship_locations l join customers c on c.id = l.customer_id where c.plant_id = $1 and c.name = $2`, [plantId, customer])) as { id: string; address: string; contact_name: string; contact_phone: string }[];
const fresh = (over: object = {}) => ({ street: "הנגב 5", city: "אשדוד", contact: "דני", phone: "050-1234567", note: "שער אחורי", ...over });

test("other place: the address needs a city, a street, and nothing is saved when it is refused", async () => {
  const plantId = await plant();
  const customer = "לקוח עיר חובה";
  await card(plantId, customer);
  const n = await issuedNote(customer, "הרצל 1");
  const bad = await api.setDeliveryPlace({ day: DAY, key: n.id, locationId: "", address: "", ...fresh({ city: " " }) } as never);
  assert.equal(bad.ok, false);
  assert.match((bad as { error: string }).error, /עיר/);
  const noStreet = await api.setDeliveryPlace({ day: DAY, key: n.id, locationId: "", address: "", ...fresh({ street: "" }) } as never);
  assert.equal(noStreet.ok, false);
  assert.equal((await places(plantId, customer)).length, 0);
  assert.equal(((await raw(`select ship_address from deliveries where id = $1`, [n.id]))[0] as any).ship_address, "הרצל 1");
});

test("other place: contact on the note, a new place saved to the customer once, history logged", async () => {
  const plantId = await plant();
  const customer = "לקוח מקום חדש";
  await card(plantId, customer);
  const n = await issuedNote(customer, "הרצל 1");
  must(await api.setDeliveryPlace({ day: DAY, key: n.id, locationId: "", address: "", ...fresh() } as never));
  const row = (await raw(`select ship_address, ship_contact, ship_phone, ship_info, ship_lat, ship_location_id from deliveries where id = $1`, [n.id]))[0] as any;
  assert.equal(row.ship_address, "הנגב 5, אשדוד");
  assert.equal(row.ship_contact, "דני");
  assert.equal(row.ship_phone, "050-1234567");
  assert.equal(row.ship_info, "שער אחורי");
  assert.equal(row.ship_lat, null, "the map position is recomputed");
  const saved = await places(plantId, customer);
  assert.equal(saved.length, 1);
  assert.equal(saved[0]!.address, "הנגב 5, אשדוד");
  assert.equal(saved[0]!.contact_name, "דני");
  assert.equal(row.ship_location_id, saved[0]!.id);
  // the same street and city again (other spelling/spacing) on another note: still one place
  const m = await issuedNote(customer, "הרצל 2");
  must(await api.setDeliveryPlace({ day: DAY, key: m.id, locationId: "", address: "", ...fresh({ street: "  הנגב   5 ", city: "אשדוד " }) } as never));
  assert.equal((await places(plantId, customer)).length, 1, "deduped");
  const ev = (await raw(`select detail from delivery_events where delivery_id = $1 order by created_at desc limit 1`, [n.id]))[0] as any;
  assert.match(ev.detail, /הנגב 5, אשדוד/);
});

test("other place: a known place is offered and chosen; another tenant's places are not", async () => {
  const plantId = await plant();
  const customer = "לקוח מקום מוכר";
  await card(plantId, customer);
  const n = await issuedNote(customer, "הרצל 1");
  must(await api.setDeliveryPlace({ day: DAY, key: n.id, locationId: "", address: "", ...fresh() } as never));
  const m = await issuedNote(customer, "הרצל 3");
  const offered = must(await api.customerPlaces({ customer } as never));
  assert.equal(offered.length, 1);
  must(await api.setDeliveryPlace({ day: DAY, key: m.id, locationId: offered[0]!.id, address: "" } as never));
  assert.equal(((await raw(`select ship_address from deliveries where id = $1`, [m.id]))[0] as any).ship_address, "הנגב 5, אשדוד");
  // tenant isolation: a second plant with the same customer name sees none, and cannot use the first plant's place
  const other = await plant();
  await card(other, customer);
  const theirs = await issuedNote(customer, "בן יהודה 1");
  assert.equal(must(await api.customerPlaces({ customer } as never)).length, 0);
  const steal = await api.setDeliveryPlace({ day: DAY, key: theirs.id, locationId: offered[0]!.id, address: "" } as never);
  assert.equal(steal.ok, false);
  assert.equal((await places(other, customer)).length, 0);
  assert.notEqual(other, plantId);
});
