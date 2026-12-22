/**
 * DISPATCH-V2 (the owner 1.12, בקשת ה־CTO 2.12): הסדרן בטלפון (/m?as=dispatcher) — הזזה, העברה והוצאה עובדות מקצה לקצה על סידור חי
 * (מאושר והנהג קיבל), כשהמתג logix_blocks דולק: בלי סיבה REASON_NEEDED ושום דבר לא משתנה, עם סיבה אחת — כל השלבים עוברים,
 * והתחנה שהועברה מופיעה במסלול של המשאית שקיבלה (שיבוץ + חישוב, כמו בלוח).
 */
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { handleDriverApp } from "@/lib/mes/driver-app.server";
import { israelYmd } from "@/lib/mes/rules/dates";
import { dispatcherSteps, type DispatcherStep } from "@/lib/mes/rules/mobile-roles";
import { REASON_NEEDED } from "@/lib/mes/rules/logix-trip";
import { pinPlanClock } from "./plan-clock.ts";
// the JavaScript clock at 10:00 Israel time of today: computing a plan refuses with less than an hour of the day left (dayLeftProblem),
// so the live plan below could not be computed from 23:00 Israel time on (CI red 5.12.2026 at 23:41 and 23:53). The asserts are unchanged
pinPlanClock();

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const DAY = israelYmd();
const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });

test("the dispatcher's steps: a move is one order write, a transfer is assign + compute on the receiving truck, a take-off is one assign", () => {
  assert.deepEqual(dispatcherSteps({ kind: "earlier", key: "b" }, ["a", "b", "c"]), [{ call: "order", keys: ["b", "a", "c"] }]);
  assert.deepEqual(dispatcherSteps({ kind: "later", key: "b" }, ["a", "b", "c"]), [{ call: "order", keys: ["a", "c", "b"] }]);
  assert.deepEqual(dispatcherSteps({ kind: "earlier", key: "a" }, ["a", "b"]), [], "already first: nothing to send");
  assert.deepEqual(dispatcherSteps({ kind: "later", key: "zz" }, ["a", "b"]), []);
  assert.deepEqual(dispatcherSteps({ kind: "transfer", ids: ["n1"], to: "t2" }, []), [{ call: "assign", ids: ["n1"], deviceId: "t2" }, { call: "compute", deviceId: "t2" }]);
  assert.deepEqual(dispatcherSteps({ kind: "takeOff", ids: ["n1"] }, []), [{ call: "assign", ids: ["n1"], deviceId: "" }]);
  assert.deepEqual(dispatcherSteps({ kind: "takeOff", ids: [] }, []), []);
});

async function plant() {
  const uid = `dl-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "סדרן", `${uid}@x.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל סדרן" }));
  for (const id of ["new_app", "logix_blocks"]) await raw(`insert into plant_modules (plant_id, module_id, enabled, updated_by_name) select plant_id, $2, true, 'בדיקה' from members where user_id = $1 on conflict do nothing`, [uid, id]);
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
  const no = String(640000 + Math.floor(Math.random() * 9000));
  const { id: orderId } = must(await api.createOrder({ jobNo: no, orderNo: `PO-${no}`, customer, itemCode: "ITEM-DL", description: "קופסה", qty: 10, dueDate: DAY } as never));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 10, gross: 10 } as never));
  must(await api.saveRoute({ woId, centers: ["pack"] } as never));
  must(await api.releaseWork([woId] as never));
  const plantId = ((await raw(`select plant_id from work_orders where id = $1`, [woId]))[0] as any).plant_id as string;
  must(await api.startSetup({ woId, machineId: `${plantId}-pack` } as never));
  must(await api.startRun(woId as never));
  must(await createPallet({ woId, qty: 10, print: false } as never));
  const id = must(await api.createDelivery({ lines: [{ orderId, qty: 10 }], shipAddress: `${customer} 1, חיפה` } as never)).id;
  must(await api.issueDelivery({ id } as never));
  return id;
}
/** גוגל מדומה: כל כתובת במקום אחר, והמסלול מחזיר את התחנות כסדר הבקשה */
async function withFakeGoogle<T>(fn: () => Promise<T>): Promise<T> {
  const real = globalThis.fetch;
  let n = 0;
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    const reply = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    if (u.includes("oauth2")) return reply({ access_token: "t", expires_in: 3600 });
    if (u.includes("geocode")) {
      n += 1;
      return reply({ results: [{ location: { latitude: 32.1 + n * 0.05, longitude: 34.85 }, granularity: "ROOFTOP" }] });
    }
    const body = JSON.parse(String(init?.body));
    const ships = body.model.shipments as { label: string }[];
    const start = Date.parse(body.model.globalStartTime);
    return reply({ routes: [{ vehicleStartTime: body.model.globalStartTime, vehicleEndTime: new Date(start + 5 * 3_600_000).toISOString(), visits: ships.map((s, i) => ({ shipmentLabel: s.label, startTime: new Date(start + (i + 1) * 1_800_000).toISOString() })) }] });
  }) as typeof fetch;
  process.env.GOOGLE_ROUTE_KEY_JSON = JSON.stringify({ client_email: "sa@x", project_id: "p", private_key: privateKey.export({ type: "pkcs8", format: "pem" }) });
  try {
    return await fn();
  } finally {
    globalThis.fetch = real;
    delete process.env.GOOGLE_ROUTE_KEY_JSON;
  }
}
/** מה שהטלפון עושה: כל שלב, ובסידור חי הסיבה שנשאלה פעם אחת נשלחת בכולם */
async function runSteps(steps: DispatcherStep[], deviceId: string, reason: string) {
  const out: R<unknown>[] = [];
  for (const s of steps) {
    const r =
      s.call === "order" ? await api.saveStopOrder({ day: DAY, deviceId, keys: s.keys, reason } as never)
      : s.call === "assign" ? await api.assignTrucks({ day: DAY, ids: s.ids, deviceId: s.deviceId, reason } as never)
      : await api.computeDayPlan({ day: DAY, deviceId: s.deviceId, reason } as never);
    out.push(r as R<unknown>);
    if (!r.ok) break;
  }
  return out;
}
const customersOf = async (token: string) => ((await (await driver("plan", {}, token)).json()) as any).stops.map((s: any) => s.customer) as string[];
/** התחנות של המשאית מהמסד: המפתח (מה ששולחים ל־saveStopOrder), הלקוח ומזהי התעודות */
const route = async (deviceId: string) => ((await raw(`select stops from truck_day_plans where device_id = $1 and day = $2::date`, [deviceId, DAY]))[0] as any).stops as { key: string; customer: string; noteIds: string[] }[];
const keyOf = async (deviceId: string, customer: string) => (await route(deviceId)).find((s) => s.customer === customer)!;
const state = async (deviceId: string) => (await raw(`select status, received_at is not null as received from truck_day_plans where device_id = $1 and day = $2::date`, [deviceId, DAY]))[0] as any;

test("dispatcher on a live plan (switch on): move, transfer and take-off need a reason, take nothing without it, and reach the receiving driver", async () => {
  const plantId = await plant();
  // the whole day is a work day (as logistics-bot.test): with the default 07:30–17:00 the compute refused from 16:00 Israel ("יום העבודה ביום הזה כבר נגמר"), and the test failed every afternoon
  await raw(`insert into truck_settings (plant_id, depot_address, depot_lat, depot_lng, start_minute, end_minute) values ($1, 'המפעל', 32.0, 34.8, 0, 1439) on conflict (plant_id) do update set depot_lat = 32.0, depot_lng = 34.8, start_minute = 0, end_minute = 1439`, [plantId]);
  const A = await truck("משאית א");
  const B = await truck("משאית ב");
  const ids = { a1: await note("לקוח א1"), a2: await note("לקוח א2"), a3: await note("לקוח א3"), b1: await note("לקוח ב1") };
  must(await api.assignTrucks({ day: DAY, ids: [ids.a1, ids.a2, ids.a3], deviceId: A.deviceId } as never));
  must(await api.assignTrucks({ day: DAY, ids: [ids.b1], deviceId: B.deviceId } as never));
  await withFakeGoogle(async () => {
    must(await api.computeDayPlan({ day: DAY, deviceId: A.deviceId } as never));
    must(await api.computeDayPlan({ day: DAY, deviceId: B.deviceId } as never));
    must(await api.approveDayPlan({ day: DAY, deviceId: A.deviceId, approve: true } as never));
    must(await api.approveDayPlan({ day: DAY, deviceId: B.deviceId, approve: true } as never));
    // both drivers receive the plan: it is live
    assert.deepEqual(await customersOf(A.token), ["לקוח א1", "לקוח א2", "לקוח א3"]);
    assert.deepEqual(await customersOf(B.token), ["לקוח ב1"]);

    // move: without a reason nothing changes; with one it goes through and the driver sees it at once
    const keysA = (await route(A.deviceId)).map((s) => s.key);
    const move = dispatcherSteps({ kind: "later", key: keysA[0]! }, keysA);
    const refused = (await runSteps(move, A.deviceId, ""))[0]!;
    assert.ok(!refused.ok && refused.error === REASON_NEEDED, JSON.stringify(refused));
    assert.deepEqual(await customersOf(A.token), ["לקוח א1", "לקוח א2", "לקוח א3"], "nothing changed without a reason");
    for (const r of await runSteps(move, A.deviceId, "הלקוח ביקש")) must(r);
    assert.deepEqual(await customersOf(A.token), ["לקוח א2", "לקוח א1", "לקוח א3"]);
    assert.deepEqual(await state(A.deviceId), { status: "approved", received: true }, "still live");

    // transfer א2 from A to B: one reason for both steps; B's driver gets the stop, A's route loses it, both stay approved
    const a2 = await keyOf(A.deviceId, "לקוח א2");
    const transfer = dispatcherSteps({ kind: "transfer", ids: a2.noteIds, to: B.deviceId }, []);
    const first = (await runSteps(transfer, A.deviceId, ""))[0]!;
    assert.ok(!first.ok && first.error === REASON_NEEDED, "transfer asks for a reason too");
    assert.deepEqual((await route(B.deviceId)).map((x) => x.customer), ["לקוח ב1"], "still nothing for B");
    must((await runSteps([transfer[0]!], A.deviceId, "העמסה על משאית ב"))[0]!);
    assert.deepEqual((await route(B.deviceId)).map((x) => x.customer), ["לקוח ב1"], "assign alone leaves the stop out of B's stored route (the phone would list it as not computed) until it is computed");
    const done = await runSteps(transfer, A.deviceId, "העמסה על משאית ב");
    assert.equal(done.length, 2, "assign and compute both ran");
    for (const r of done) must(r);
    assert.deepEqual((await route(B.deviceId)).map((x) => x.customer).sort(), ["לקוח א2", "לקוח ב1"], "the stop is in B's computed route");
    assert.deepEqual((await customersOf(B.token)).sort(), ["לקוח א2", "לקוח ב1"], "and the receiving driver has it");
    assert.deepEqual(await customersOf(A.token), ["לקוח א1", "לקוח א3"], "and the first truck lost it");
    for (const d of [A, B]) assert.deepEqual(await state(d.deviceId), { status: "approved", received: true });

    // take-off: a reason, then it leaves the route; the plan stays live
    const a3 = await keyOf(A.deviceId, "לקוח א3");
    const off = dispatcherSteps({ kind: "takeOff", ids: a3.noteIds }, []);
    const no = (await runSteps(off, A.deviceId, ""))[0]!;
    assert.ok(!no.ok && no.error === REASON_NEEDED);
    for (const r of await runSteps(off, A.deviceId, "בוטל")) must(r);
    assert.deepEqual(await customersOf(A.token), ["לקוח א1"]);
    assert.equal((await state(A.deviceId)).status, "approved");
  });
});
