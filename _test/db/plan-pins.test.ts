/**
 * DISPATCH-V2 (the owner 1.12: "עם אפשרות לסידור של ראשון וכל השאר יסתדר אוטומטית"): נעיצה בראש המסלול.
 * הסדרן בוחר את התחנה הראשונה (או כמה ראשונות); החישוב שומר אותן בסדר שלהן ומסדר את השאר מהאחרונה שבהן. חישוב חוזר שומר את הנעוצות.
 */
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { addDaysYmd, israelYmd } from "@/lib/mes/rules/dates";
import { splitPinned, storedPins, type PlanStop } from "@/lib/mes/rules/route-plan";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const TOMORROW = addDaysYmd(israelYmd(), 1);
const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });

const stop = (key: string, o: Partial<PlanStop> = {}): PlanStop => ({
  key, noteIds: [key], docNos: [], customer: key, address: key, lat: 32, lng: 34.8, hours: "", windows: null, minutes: 20, warnings: [],
  blocked: false, skipped: false, eta: "", margin: null, estimated: false, pallets: 1, learned: false, ...o,
});

test("pins: the stored pins are the pinned run at the head of the route; a pin further down does not count", () => {
  assert.deepEqual(storedPins([stop("a", { pinned: true }), stop("b", { pinned: true }), stop("c"), stop("d", { pinned: true })]), ["a", "b"]);
  assert.deepEqual(storedPins([stop("a"), stop("b", { pinned: true })]), []);
  assert.deepEqual(storedPins([]), []);
});

test("pins: the head keeps the chosen order, a key no longer in the plan or a stop with no place ends the head", () => {
  const all = [stop("a"), stop("b"), stop("c"), stop("d", { lat: null, lng: null, blocked: true })];
  const { head, rest } = splitPinned(all, ["c", "a"]);
  assert.deepEqual(head.map((s) => [s.key, s.pinned]), [["c", true], ["a", true]]);
  assert.deepEqual(rest.map((s) => [s.key, s.pinned]), [["b", false], ["d", false]]);
  assert.deepEqual(splitPinned(all, ["gone", "a"]).head, [], "a key that left the plan ends the head");
  assert.deepEqual(splitPinned(all, ["d"]).head, [], "a stop with no place cannot be pinned");
  assert.deepEqual(splitPinned(all, ["a", "a"]).head.map((s) => s.key), ["a"]);
});

// ───────────── במסד, עם גוגל מדומה ─────────────

async function plant() {
  const uid = `pn-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל נעיצה", `${uid}@x.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל נעיצה" }));
  return ((await raw(`select plant_id from members where user_id = $1`, [uid]))[0] as any).plant_id as string;
}
const used = new Set<string>();
let seq = 0;
function jobNo() {
  let no: string;
  do no = String(570000 + Math.floor(Math.random() * 20000) + ++seq);
  while (used.has(no));
  used.add(no);
  return no;
}
/** תעודה מונפקת ללקוח בכתובת משלו */
async function note(customer: string, street: string) {
  const no = jobNo();
  const { id: orderId } = must(await api.createOrder({ jobNo: no, orderNo: `PO-${no}`, customer, itemCode: "ITEM-PN", description: "קופסה", qty: 10, dueDate: TOMORROW } as never));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 10, gross: 10 } as never));
  must(await api.saveRoute({ woId, centers: ["pack"] } as never));
  must(await api.releaseWork([woId] as never));
  const plantId = ((await raw(`select plant_id from work_orders where id = $1`, [woId]))[0] as any).plant_id as string;
  must(await api.startSetup({ woId, machineId: `${plantId}-pack` } as never));
  must(await api.startRun(woId as never));
  must(await createPallet({ woId, qty: 10, print: false } as never));
  const id = must(await api.createDelivery({ lines: [{ orderId, qty: 10 }], shipAddress: street } as never)).id;
  must(await api.issueDelivery({ id } as never));
  return id;
}

/** גוגל מדומה: כל כתובת במקום אחר, והמסלול מחזיר את התחנות בסדר הפוך מהבקשה. שומר כל בקשת מסלול */
async function withFakeGoogle<T>(fn: (sent: any[]) => Promise<T>): Promise<T> {
  const real = globalThis.fetch;
  const sent: any[] = [];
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
    sent.push(body);
    const ships = body.model.shipments as { label: string }[];
    const start = Date.parse(body.model.globalStartTime);
    return reply({ routes: [{ vehicleStartTime: body.model.globalStartTime, vehicleEndTime: new Date(start + 5 * 3_600_000).toISOString(), visits: [...ships].reverse().map((s, i) => ({ shipmentLabel: s.label, startTime: new Date(start + (i + 1) * 1_800_000).toISOString() })) }] });
  }) as typeof fetch;
  process.env.GOOGLE_ROUTE_KEY_JSON = JSON.stringify({ client_email: "sa@x", project_id: "p", private_key: privateKey.export({ type: "pkcs8", format: "pem" }) });
  try {
    return await fn(sent);
  } finally {
    globalThis.fetch = real;
    delete process.env.GOOGLE_ROUTE_KEY_JSON;
  }
}

test("pin the first stop: it stays first, the rest is optimized from it, and a later recompute keeps the pin", async () => {
  await plant();
  must(await api.addDriverDevice({ name: "משאית נעיצה" } as never));
  must(await api.saveTruckSettings({ depot: "32.0, 34.8", startMinute: 0, endMinute: 1439, unloadMinutes: 20, extraNoteMinutes: 5 } as never));
  const deviceId = must(await api.dayPlanView({ day: TOMORROW } as never)).devices[0]!.id;
  const ids = [await note("לקוח א", "רחוב א 1"), await note("לקוח ב", "רחוב ב 2"), await note("לקוח ג", "רחוב ג 3")];
  must(await api.assignTrucks({ day: TOMORROW, ids, deviceId } as never));

  await withFakeGoogle(async (sent) => {
    must(await api.computeDayPlan({ day: TOMORROW, deviceId } as never));
    let plan = must(await api.dayPlanView({ day: TOMORROW } as never)).plans[0]!;
    assert.equal(plan.stops.length, 3);
    assert.ok(plan.stops.every((s) => !s.pinned), "no pins until someone pins");
    // the dispatcher pins the customer the route put last
    const chosen = plan.stops[2]!;
    must(await api.computeDayPlan({ day: TOMORROW, deviceId, pins: [chosen.key] } as never));
    plan = must(await api.dayPlanView({ day: TOMORROW } as never)).plans[0]!;
    assert.deepEqual([plan.stops[0]!.key, plan.stops[0]!.pinned], [chosen.key, true], "the pinned stop is first");
    assert.ok(plan.stops.slice(1).every((s) => !s.pinned));
    const req = sent.at(-1);
    assert.equal(req.model.shipments.length, 2, "only the rest goes to Google");
    assert.deepEqual(req.model.vehicles[0].startLocation, { latitude: chosen.lat, longitude: chosen.lng }, "the rest starts from the pinned stop");
    assert.ok(Date.parse(req.model.globalStartTime) >= Date.parse(plan.stops[0]!.eta) + chosen.minutes * 60_000, "and after leaving it");
    assert.ok(Date.parse(plan.stops[1]!.eta) > Date.parse(plan.stops[0]!.eta));

    // a recompute with no pins sent (the bot, or after an assign) keeps the pin
    must(await api.computeDayPlan({ day: TOMORROW, deviceId } as never));
    plan = must(await api.dayPlanView({ day: TOMORROW } as never)).plans[0]!;
    assert.deepEqual([plan.stops[0]!.key, plan.stops[0]!.pinned], [chosen.key, true]);
    // [] clears it
    must(await api.computeDayPlan({ day: TOMORROW, deviceId, pins: [] } as never));
    plan = must(await api.dayPlanView({ day: TOMORROW } as never)).plans[0]!;
    assert.ok(plan.stops.every((s) => !s.pinned));
    assert.equal(sent.at(-1).model.shipments.length, 3);
  });
});

test("pin every stop: no call to Google, the order is the chosen one with estimated times", async () => {
  await plant();
  must(await api.addDriverDevice({ name: "משאית כולן" } as never));
  must(await api.saveTruckSettings({ depot: "32.0, 34.8", startMinute: 0, endMinute: 1439, unloadMinutes: 20, extraNoteMinutes: 5 } as never));
  const deviceId = must(await api.dayPlanView({ day: TOMORROW } as never)).devices[0]!.id;
  const ids = [await note("לקוח ד", "רחוב ד 4"), await note("לקוח ה", "רחוב ה 5")];
  must(await api.assignTrucks({ day: TOMORROW, ids, deviceId } as never));
  await withFakeGoogle(async (sent) => {
    must(await api.computeDayPlan({ day: TOMORROW, deviceId } as never));
    const first = must(await api.dayPlanView({ day: TOMORROW } as never)).plans[0]!.stops.map((s) => s.key);
    const before = sent.length;
    const wanted = [first[1]!, first[0]!];
    must(await api.computeDayPlan({ day: TOMORROW, deviceId, pins: wanted } as never));
    const plan = must(await api.dayPlanView({ day: TOMORROW } as never)).plans[0]!;
    assert.equal(sent.length, before, "nothing left for Google");
    assert.deepEqual(plan.stops.map((s) => s.key), wanted);
    assert.ok(plan.stops.every((s) => s.pinned && s.estimated));
    assert.ok(plan.endAt, "the day still has an end");
  });
});
