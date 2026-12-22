// The one app (the owner 2.12; docs/specs/one-app-bridge.md §5.3): POST /api/app/action runs the same cores as the site's screens,
// once per clientId — a replay returns the stored answer and does nothing. Behind new_app.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { handleAppApi } from "@/lib/mes/app-api.server";

function must<T>(r: { ok: true; data: T } | { ok: false; error: string }): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
async function owner(newApp = true) {
  const uid = `aa-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@x.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל פעולות" }));
  if (newApp) await raw(`insert into plant_modules (plant_id, module_id, enabled, updated_by_name) select plant_id, 'new_app', true, 'בדיקה' from members where user_id = $1 on conflict do nothing`, [uid]);
  return uid;
}
const post = (uid: string | null, body: unknown, headers: Record<string, string> = {}) =>
  handleAppApi(new Request("http://x/api/app/action", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) }), "action", { userId: async () => uid });
const read = async (r: Response) => ({ status: r.status, body: JSON.parse(await r.text()) });
const cid = () => crypto.randomUUID();

test("module off: 404, and nothing is stored", async () => {
  const uid = await owner(false);
  const id = cid();
  const r = await read(await post(uid, { clientId: id, action: "ship.pallet", body: { code: "999999/1" } }));
  assert.equal(r.status, 404);
  assert.equal((await raw(`select 1 from app_actions where client_id = $1`, [id])).length, 0);
});

test("signed out: 401; a truck key: user_only (422); a bad clientId or an unknown action: 400 / 404", async () => {
  const uid = await owner();
  assert.equal((await post(null, { clientId: cid(), action: "ship.pallet", body: {} })).status, 401);
  assert.equal((await read(await post(uid, { clientId: cid(), action: "ship.pallet", body: {} }, { authorization: "Bearer ndr_x" }))).body.code, "user_only");
  assert.equal((await post(uid, { clientId: "x", action: "ship.pallet", body: {} })).status, 400);
  assert.equal((await post(uid, { clientId: cid(), action: "nope.never", body: {} })).status, 404);
  assert.equal((await post(uid, "{nope")).status, 400);
});

test("a rule's refusal is 422 with the site's own text, and a replay of the same clientId returns it without running again", async () => {
  const uid = await owner();
  const id = cid();
  const first = await read(await post(uid, { clientId: id, action: "ship.carton", body: { code: "BX-NOT-OURS" } }));
  assert.equal(first.status, 422);
  assert.equal(first.body.ok, false);
  assert.ok(String(first.body.message).length > 0);
  const row = (await raw(`select status, action, actor from app_actions where client_id = $1`, [id]))[0] as { status: number; action: string; actor: string };
  assert.deepEqual(row, { status: 422, action: "ship.carton", actor: uid });
  const again = await read(await post(uid, { clientId: id, action: "ship.carton", body: { code: "BX-NOT-OURS" } }));
  assert.deepEqual(again, first);
  assert.equal((await raw(`select count(*)::int as n from app_actions where client_id = $1`, [id]))[0]!.n, 1);
});

test("truck.load of an unknown pallet is refused not_found, the same as the warehouse screen", async () => {
  const uid = await owner();
  const r = await read(await post(uid, { clientId: cid(), action: "truck.load", body: { deviceId: "none", code: "1234567/9" } }));
  assert.equal(r.status, 422);
  assert.equal(r.body.code, "not_found");
});

test("a request still running answers 429 with Retry-After; a claim left by a dead request is taken again after 2 minutes", async () => {
  const uid = await owner();
  const plant = ((await raw(`select plant_id from members where user_id = $1`, [uid]))[0] as { plant_id: string }).plant_id;
  const id = cid();
  await raw(`insert into app_actions (plant_id, client_id, action, actor) values ($1, $2, 'ship.carton', $3)`, [plant, id, uid]);
  const busy = await post(uid, { clientId: id, action: "ship.carton", body: { code: "BX-NOT-OURS" } });
  assert.equal(busy.status, 429);
  assert.equal(busy.headers.get("retry-after"), "5");
  await raw(`update app_actions set created_at = now() - interval '3 minutes' where client_id = $1`, [id]);
  const r = await post(uid, { clientId: id, action: "ship.carton", body: { code: "BX-NOT-OURS" } });
  assert.equal(r.status, 422);
});

test("the same clientId in another plant is its own action", async () => {
  const a = await owner();
  const id = cid();
  assert.equal((await post(a, { clientId: id, action: "ship.carton", body: { code: "BX-1" } })).status, 422);
  const b = await owner();
  assert.equal((await post(b, { clientId: id, action: "ship.carton", body: { code: "BX-1" } })).status, 422);
  assert.equal((await raw(`select count(*)::int as n from app_actions where client_id = $1`, [id]))[0]!.n, 2);
});

test("truck.load through the app loads a real pallet once; the replay returns the same answer and loads nothing more; an order not on the truck asks (409)", async () => {
  const { handleDriverApp } = await import("@/lib/mes/driver-app.server");
  const { createPallet } = await import("@/lib/mes/pallet-api");
  const { israelYmd } = await import("@/lib/mes/rules/dates");
  const DAY = israelYmd();
  const uid = await owner();
  const truck = async (name: string) => {
    const { pairCode } = must(await api.addDriverDevice({ name } as never));
    await handleDriverApp(new Request("http://x/api/driver/pair", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: pairCode }) }), "pair");
    return must(await api.dayPlanView({ day: DAY } as never)).devices.find((d) => d.name === name)!.id;
  };
  const job = async (customer: string, pallets: number[]) => {
    const no = String(660000 + Math.floor(Math.random() * 9000));
    const qty = pallets.reduce((a, b) => a + b, 0);
    const { id: orderId } = must(await api.createOrder({ jobNo: no, orderNo: `PO-${no}`, customer, itemCode: "ITEM-AP", description: "מגש", qty, dueDate: DAY } as never));
    const { id: woId } = must(await api.advanceOrder({ orderId, qty, gross: qty } as never));
    must(await api.saveRoute({ woId, centers: ["pack"] } as never));
    must(await api.releaseWork([woId] as never));
    const plantId = ((await raw(`select plant_id from work_orders where id = $1`, [woId]))[0] as { plant_id: string }).plant_id;
    must(await api.startSetup({ woId, machineId: `${plantId}-pack` } as never));
    must(await api.startRun(woId as never));
    for (const q of pallets) must(await createPallet({ woId, qty: q, print: false } as never));
    const j = must(await api.dayPlanView({ day: DAY } as never)).jobs.find((x) => x.orderId === orderId)!;
    return { orderId, pallets: j.pallets.map((p) => p.woNo) };
  };
  const t1 = await truck("משאית אפליקציה");
  const j = await job("לקוח אפליקציה", [500, 500]);
  const other = await job("לקוח אחר", [100]);
  must(await api.assignTrucks({ day: DAY, ids: [`order:${j.orderId}`], deviceId: t1 } as never));
  const loads = async (woNo: string) => (await raw(`select count(*)::int as n from pallet_loads where wo_id = (select id from work_orders where wo_no = $1)`, [woNo]))[0]!.n as number;

  const id = cid();
  const first = await read(await post(uid, { clientId: id, action: "truck.load", at: new Date().toISOString(), here: { lat: 32, lng: 34.9 }, body: { day: DAY, deviceId: t1, code: j.pallets[0] } }));
  assert.equal(first.status, 200);
  assert.equal(first.body.result.woNo, j.pallets[0]);
  assert.equal(first.body.result.warning, "");
  assert.equal(await loads(j.pallets[0]!), 1);
  const replay = await read(await post(uid, { clientId: id, action: "truck.load", body: { day: DAY, deviceId: t1, code: j.pallets[0] } }));
  assert.deepEqual(replay, first, "the stored answer, not a second scan (which would say 'again')");
  assert.equal(await loads(j.pallets[0]!), 1);
  const stored = (await raw(`select client_at is not null as at, here->>'lat' as lat from app_actions where client_id = $1`, [id]))[0] as { at: boolean; lat: string };
  assert.deepEqual(stored, { at: true, lat: "32" });

  const ask = await read(await post(uid, { clientId: cid(), action: "truck.load", body: { day: DAY, deviceId: t1, code: other.pallets[0] } }));
  assert.equal(ask.status, 409);
  assert.equal(ask.body.ask.kind, "not_planned");
  assert.equal(await loads(other.pallets[0]!), 0);
});
