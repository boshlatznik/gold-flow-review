/**
 * DISPATCH-V2 — משימות לנהג (the owner 1.12): תחנה שאינה משלוח, עם הוראות ותוצאה; משימה עתידית (יום / בפעם הבאה אצל לקוח / באזור)
 * שנכנסת לבד למאגר של היום, נגררת כמו כל תחנה, נכנסת לחישוב, ונסגרת מהטלפון של הנהג.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser, getSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { handleDriverApp } from "@/lib/mes/driver-app.server";
import { addDaysYmd, israelYmd } from "@/lib/mes/rules/dates";
import { readTaskInput, readTaskResult, tasksForDay, type PoolTask } from "@/lib/mes/rules/truck-tasks";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const DAY = israelYmd();
const TOMORROW = addDaysYmd(DAY, 1);

// ───────────── הכללים ─────────────

test("task input: a title is required; one 'when' at most; minutes kept in range", () => {
  assert.ok("error" in readTaskInput({}));
  assert.ok("error" in readTaskInput({ title: "x", day: DAY, whenCustomer: "לקוח" }));
  const t = readTaskInput({ title: " להחזיר צ׳ק ", whenCustomer: "מאפיית השקד", minutes: 5000 });
  assert.ok(!("error" in t));
  if (!("error" in t)) assert.deepEqual([t.title, t.customer, t.minutes, t.day], ["להחזיר צ׳ק", "מאפיית השקד", 10, null]);
});

test("which tasks are in a day's pool, and why", () => {
  const base: Omit<PoolTask, "id" | "title"> = { customer: "", address: "", day: null, whenCustomer: "", whenArea: "", assignedDay: null, deviceId: null, status: "open" };
  const tasks: PoolTask[] = [
    { ...base, id: "a", title: "היום", day: DAY },
    { ...base, id: "b", title: "מחר", day: TOMORROW },
    { ...base, id: "c", title: "עבר", day: addDaysYmd(DAY, -2) },
    { ...base, id: "d", title: "אצל לקוח", whenCustomer: "מאפיית השקד" },
    { ...base, id: "e", title: "באזור", whenArea: "חדרה" },
    { ...base, id: "f", title: "מתי שיש מקום" },
    { ...base, id: "g", title: "סגורה", status: "done" },
    { ...base, id: "h", title: "משובצת", day: DAY, assignedDay: DAY, deviceId: "t1" },
    { ...base, id: "i", title: "לקוח אחר", whenCustomer: "יקב הגבעות" },
  ];
  const got = tasksForDay(tasks, DAY, { customers: ["מאפיית  השקד"], addresses: ["הנשיא 2, חדרה"] });
  assert.deepEqual(got.map((g) => [g.task.id, g.reason]), [["c", "late"], ["a", "day"], ["d", "customer"], ["e", "area"], ["f", "any"]]);
});

test("a driver's result: done, or not done with a reason", () => {
  assert.deepEqual(readTaskResult({ result: "done" }), { status: "done", note: "" });
  assert.ok("error" in readTaskResult({ result: "failed" }), "not done needs a reason");
  assert.deepEqual(readTaskResult({ result: "failed", note: "סגור" }), { status: "failed", note: "סגור" });
  assert.ok("error" in readTaskResult({ result: "maybe" }));
});

// ───────────── במסד ─────────────

async function plant() {
  const uid = `tk-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל משימות", `${uid}@x.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל משימות" }));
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
async function noteFor(customer: string, address: string) {
  const no = String(610000 + Math.floor(Math.random() * 9000));
  const { id: orderId } = must(await api.createOrder({ jobNo: no, orderNo: `PO-${no}`, customer, itemCode: "ITEM-TK", description: "קופסה", qty: 10, dueDate: DAY } as never));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 10, gross: 10 } as never));
  must(await api.saveRoute({ woId, centers: ["pack"] } as never));
  must(await api.releaseWork([woId] as never));
  const plantId = ((await raw(`select plant_id from work_orders where id = $1`, [woId]))[0] as any).plant_id as string;
  must(await api.startSetup({ woId, machineId: `${plantId}-pack` } as never));
  must(await api.startRun(woId as never));
  must(await createPallet({ woId, qty: 10, print: false } as never));
  const id = must(await api.createDelivery({ lines: [{ orderId, qty: 10 }], shipAddress: address } as never)).id;
  must(await api.issueDelivery({ id } as never));
  return id;
}

test("a task for today is in the pool, is assigned like any stop, enters the route, and the driver closes it with a photo", async () => {
  const plantId = await plant();
  const { token, deviceId } = await truck("משאית משימות");
  const { id } = must(await api.createTruckTask({ title: "לאסוף דוגמאות", instructions: "לבקש את הארגז מהמחסן", customer: "ספק דוגמאות", address: "התעשייה 3, נתניה", contact: "רונית", phone: "050-0000000", minutes: 15, day: DAY } as never));
  let view = must(await api.dayPlanView({ day: DAY } as never));
  const t = view.tasks.find((x) => x.id === id)!;
  assert.deepEqual([t.reason, t.key, t.deviceId], ["day", `task:${id}`, null]);

  must(await api.assignTrucks({ day: DAY, ids: [`task:${id}`], deviceId } as never));
  view = must(await api.dayPlanView({ day: DAY } as never));
  assert.deepEqual([view.tasks.find((x) => x.id === id)!.reason, view.tasks.find((x) => x.id === id)!.deviceId], ["", deviceId], "assigned: out of the pool, on the truck");
  await raw(`update truck_tasks set lat = 32.33, lng = 34.86 where id = $1`, [id]);
  const { plannedNotes } = await import("@/lib/mes/truck-plan.server");
  const stop = (await plannedNotes(await getSql(), plantId, DAY, deviceId)).find((n) => n.id === `task:${id}`)!;
  assert.deepEqual([stop.docNo, stop.customer, stop.unloadMinutes, stop.contact], ["לאסוף דוגמאות", "ספק דוגמאות", 15, "רונית"]);

  // the driver gets it in the approved plan, with the instructions
  const stops = [{ key: "k0", noteIds: [`task:${id}`], docNos: ["לאסוף דוגמאות"], customer: "ספק דוגמאות", address: "התעשייה 3, נתניה", lat: 32.33, lng: 34.86, eta: `${DAY}T08:00:00Z`, minutes: 15, hours: "", warnings: [], blocked: false, skipped: false, pallets: 0, estimated: true, windows: null, margin: null, learned: false }];
  await raw(`insert into truck_day_plans (plant_id, device_id, day, status, stale, stops, computed_at, approved_at) values ($1, $2, $3::date, 'approved', false, $4::jsonb, now(), now()) on conflict (device_id, day) do update set status = 'approved', stale = false, stops = excluded.stops`, [plantId, deviceId, DAY, JSON.stringify(stops)]);
  const plan = (await (await driver("plan", {}, token)).json()) as any;
  assert.deepEqual(plan.stops[0].tasks.map((x: any) => [x.title, x.instructions, x.status]), [["לאסוף דוגמאות", "לבקש את הארגז מהמחסן", "open"]]);
  assert.equal(plan.stops[0].done, false);

  const refused = await driver("task", { id, result: "failed" }, token);
  assert.equal(refused.status, 400, "not done needs a reason");
  const jpeg = Buffer.from("fake-jpeg").toString("base64");
  const res = (await (await driver("task", { id, result: "done", note: "נאסף", jpeg }, token)).json()) as any;
  assert.deepEqual(res, { ok: true });
  const row = (await raw(`select status, result_note, result_photo <> '' as photo, done_by from truck_tasks where id = $1`, [id]))[0] as any;
  assert.deepEqual(row, { status: "done", result_note: "נאסף", photo: true, done_by: "משאית משימות" });
  assert.equal(((await (await driver("plan", {}, token)).json()) as any).stops[0].done, true);
  // a closed task is not assigned again
  const again = await api.assignTrucks({ day: DAY, ids: [`task:${id}`], deviceId } as never);
  assert.ok(!again.ok && /נסגרה/.test(again.error));
});

test("a future task: 'the next time we are at customer Z' enters the pool on the day Z has a stop; cancelling takes it away", async () => {
  await plant();
  const { deviceId } = await truck("משאית עתידית");
  const { id } = must(await api.createTruckTask({ title: "להחזיר את הצ׳ק", whenCustomer: "יקב הגבעות" } as never));
  assert.ok(!must(await api.dayPlanView({ day: DAY } as never)).tasks.some((x) => x.id === id), "not before the customer is on the plan");
  const note = await noteFor("יקב הגבעות", "דרך היין 7, זכרון יעקב");
  must(await api.assignTrucks({ day: DAY, ids: [note], deviceId } as never));
  const t = must(await api.dayPlanView({ day: DAY } as never)).tasks.find((x) => x.id === id)!;
  assert.equal(t.reason, "customer");
  must(await api.cancelTruckTask({ id } as never));
  assert.ok(!must(await api.dayPlanView({ day: DAY } as never)).tasks.some((x) => x.id === id && x.reason));
  const log = (await raw(`select action from delivery_actions where action in ('createTask', 'cancelTask') order by at`, [])) as any[];
  assert.ok(log.map((l) => l.action).includes("cancelTask"));
});
