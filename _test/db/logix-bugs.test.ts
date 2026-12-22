/** LOGIX שלב 0 (הבעלים 19.11): באגים 1, 2, 5, 6 — תעודה מיום שעבר, שבב לכל משטח, "סמן נמסר" רק לאדם, אותה תעודה בשני ימים */
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { handleLogisticsBot } from "@/lib/mes/logistics-bot.server";
import { botActor } from "@/lib/mes/delivery-actions.server";
import { addDaysYmd, israelYmd } from "@/lib/mes/rules/dates";
import { UNCONFIRMED_NOTES } from "@/lib/mes/rules/unconfirmed-notes";
import { loadingRows } from "@/lib/mes/rules/loading-list";
import type { PlanStop } from "@/lib/mes/rules/route-plan";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const DAY = israelYmd();
const YESTERDAY = addDaysYmd(DAY, -1);
const TOMORROW = addDaysYmd(DAY, 1);

async function plant() {
  const uid = `lx-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהלת סידור", `${uid}@x.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל LOGIX" }));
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
async function issuedNote(customer: string) {
  const jobNo = freshJobNo(610000, 50000);
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer, itemCode: `IT-${jobNo}`, description: `קופסה ${jobNo}`, qty: 100, dueDate: DAY } as never));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 100, gross: 100 } as never));
  must(await api.saveRoute({ woId, centers: ["pack"] } as never));
  must(await api.releaseWork([woId] as never));
  const plantId = ((await raw(`select plant_id from work_orders where id = $1`, [woId]))[0] as any).plant_id as string;
  must(await api.startSetup({ woId, machineId: `${plantId}-pack` } as never));
  must(await api.startRun(woId as never));
  must(await createPallet({ woId, qty: 100, print: false } as never));
  const id = must(await api.createDelivery({ lines: [{ orderId, qty: 100 }], shipAddress: "הרצל 1" } as never)).id;
  must(await api.issueDelivery({ id } as never));
  return { id, jobNo };
}

async function trucks(...names: string[]) {
  for (const name of names) must(await api.addDriverDevice({ name } as never));
  const devices = must(await api.dayPlanView({ day: DAY } as never)).devices;
  return names.map((n) => devices.find((d) => d.name === n)!.id);
}

const bot = async (key: string, action: string, query = "", body?: object) => {
  const res = await handleLogisticsBot(
    new Request(`http://x/api/bot/${action}${query ? `?${query}` : ""}`, { method: body ? "POST" : "GET", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) }),
    action,
  );
  return { status: res.status, body: (await res.json()) as any };
};

const rows = async (deliveryId: string) =>
  (await raw(`select day::text as day, device_id from truck_assignments where delivery_id = $1 order by day`, [deliveryId])) as { day: string; device_id: string }[];

/** הסידור של אתמול אושר ונשלח לנהג, עם התעודה עליו */
async function yesterdayApproved(plantId: string, deviceId: string, deliveryId: string) {
  await raw(`insert into truck_assignments (plant_id, day, delivery_id, device_id) values ($1, $2::date, $3, $4)`, [plantId, YESTERDAY, deliveryId, deviceId]);
  await raw(
    `insert into truck_day_plans (plant_id, device_id, day, status, stops, approved_at, approved_by_name) values ($1, $2, $3::date, 'approved', '[]'::jsonb, now() - interval '20 hours', 'מנהלת')
     on conflict (device_id, day) do update set status = 'approved', approved_at = excluded.approved_at`,
    [plantId, deviceId, YESTERDAY],
  );
}

test("bug 6: a note assigned to a new day leaves its other day in the same action, the other plan goes back to draft, and the move is logged — from the board and from the bot", async () => {
  const plantId = await plant();
  const [t1, t2] = await trucks("משאית 1", "משאית 2");
  const a = await issuedNote("לקוח א");
  const b = await issuedNote("לקוח ב");
  must(await api.assignTrucks({ day: TOMORROW, ids: [a.id], deviceId: t1 } as never));
  await raw(`insert into truck_day_plans (plant_id, device_id, day, status, stops, approved_at) values ($1, $2, $3::date, 'approved', '[{"key":"x","noteIds":[]}]'::jsonb, now())`, [plantId, t1, TOMORROW]);
  must(await api.assignTrucks({ day: DAY, ids: [a.id], deviceId: t2 } as never));
  assert.deepEqual(await rows(a.id), [{ day: DAY, device_id: t2 }], "only one day, today");
  const tomorrowPlan = (await raw(`select status, stale from truck_day_plans where device_id = $1 and day = $2::date`, [t1, TOMORROW]))[0] as any;
  assert.equal(tomorrowPlan.status, "draft");
  const log = (await raw(`select input, ids from delivery_actions where plant_id = $1 and action = 'moveNoteDay'`, [plantId])) as any[];
  assert.equal(log.length, 1);
  assert.deepEqual(log[0].ids, [a.id]);
  assert.equal(log[0].input.from[0].day, TOMORROW);

  // הבוט עובר באותו כותב
  const { key } = must(await api.createLogisticsBotKey());
  must(await api.assignTrucks({ day: DAY, ids: [b.id], deviceId: t1 } as never));
  const r = await bot(key, "assign", "", { date: TOMORROW, ids: [b.id], truck: t2 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(await rows(b.id), [{ day: TOMORROW, device_id: t2 }]);
  const byBot = (await raw(`select actor_kind from delivery_actions where plant_id = $1 and action = 'moveNoteDay' and ids @> $2::jsonb`, [plantId, JSON.stringify([b.id])])) as any[];
  assert.deepEqual(byBot.map((x) => x.actor_kind), ["bot"]);

  // הוצאה מהמשאית ביום אחד לא נוגעת ביום אחר
  must(await api.assignTrucks({ day: DAY, ids: [b.id], deviceId: "" } as never));
  assert.deepEqual(await rows(b.id), [{ day: TOMORROW, device_id: t2 }]);
});

test("bug 6: duplicates that already exist are not cleaned by reading; the week board still reports them; a past day stays as history", async () => {
  const plantId = await plant();
  const [t1] = await trucks("משאית 1");
  const a = await issuedNote("לקוח א");
  await raw(`insert into truck_assignments (plant_id, day, delivery_id, device_id) values ($1, $2::date, $3, $4), ($1, $5::date, $3, $4)`, [plantId, DAY, a.id, t1, TOMORROW]);
  must(await api.dayPlanView({ day: DAY } as never));
  const week = must(await api.weekPlanView({ from: DAY } as never));
  assert.equal(week.assignmentConflicts.length, 1);
  assert.equal((await rows(a.id)).length, 2, "nothing cleaned automatically");
  // שיבוץ מחדש של אדם: היום נשאר, המחר יוצא. יום שעבר נשאר כהיסטוריה
  await raw(`insert into truck_assignments (plant_id, day, delivery_id, device_id) values ($1, $2::date, $3, $4)`, [plantId, YESTERDAY, a.id, t1]);
  must(await api.assignTrucks({ day: DAY, ids: [a.id], deviceId: t1 } as never));
  assert.deepEqual((await rows(a.id)).map((r) => r.day), [YESTERDAY, DAY]);
});

test("bug 1: an unsigned note from yesterday's approved plan is 'unknown, waiting for delivery confirmation' — out of the bot's list to assign, the bot can't assign or return it, a person returns it with a logged action", async () => {
  const plantId = await plant();
  const [t1] = await trucks("משאית 1");
  const a = await issuedNote("לקוח א");
  const fresh = await issuedNote("לקוח ב");
  await yesterdayApproved(plantId, t1, a.id);

  let view = must(await api.dayPlanView({ day: DAY } as never));
  const note = view.notes.find((n) => n.id === a.id)!;
  assert.deepEqual(note.unconfirmed, { day: YESTERDAY, truck: "משאית 1" });
  assert.equal(view.notes.find((n) => n.id === fresh.id)!.unconfirmed, null);

  const { key } = must(await api.createLogisticsBotKey());
  let day = await bot(key, "day", `date=${DAY}`);
  assert.ok(!day.body.notes.some((n: any) => n.id === a.id), "not in the bot's list to assign");
  assert.ok(day.body.notes.some((n: any) => n.id === fresh.id));
  const u = day.body.unconfirmedNotes.find((n: any) => n.id === a.id);
  assert.equal(u.deliveryState, "לא ידוע, ממתינה לאישור מסירה");
  assert.equal(u.lastTrip.date, YESTERDAY);

  // הבוט לא משבץ אותה, ואין לו פעולת "הסחורה כאן"
  const refused = await bot(key, "assign", "", { date: DAY, ids: [a.id], truck: t1 });
  assert.equal(refused.status, 400);
  assert.match(refused.body.error, /לא ידוע/);
  assert.equal((await rows(a.id)).length, 1, "still only yesterday");
  for (const action of ["replan-here", "replanHere", "replan"]) assert.equal((await bot(key, action, "", { ids: [a.id] })).status, 404);
  const { replanHereCore, replanHereInput } = await import("@/lib/mes/api/dispatch");
  await assert.rejects(() => replanHereCore(botActor(plantId), replanHereInput({ ids: [a.id] })), /רק אדם/);

  // אדם: "הסחורה כאן, לשבץ מחדש" — מתועד, ומשם היא רגילה
  assert.equal(must(await api.replanHere({ ids: [a.id] } as never)).replanned.length, 1);
  const logged = (await raw(`select actor_kind, ids, ok from delivery_actions where plant_id = $1 and action = 'replanHere' order by at`, [plantId])) as any[];
  assert.deepEqual(logged.filter((x) => x.ok).map((x) => [x.actor_kind, x.ids]), [["user", [a.id]]], "only the person's action counts; the bot's 404 is logged as failed");
  view = must(await api.dayPlanView({ day: DAY } as never));
  assert.equal(view.notes.find((n) => n.id === a.id)!.unconfirmed, null);
  day = await bot(key, "day", `date=${DAY}`);
  assert.ok(day.body.notes.some((n: any) => n.id === a.id));
  assert.equal((await bot(key, "assign", "", { date: DAY, ids: [a.id], truck: t1 })).status, 200);
  assert.deepEqual((await rows(a.id)).map((r) => r.day), [YESTERDAY, DAY], "yesterday stays as history");
  // nothing to return any more
  assert.ok(!(await api.replanHere({ ids: [a.id] } as never)).ok);
});

test("bug 1: a draft plan from yesterday, a signed note, or a note without a past trip is not 'unknown'; with the block switch on a person must say the goods are here first", async () => {
  const plantId = await plant();
  const [t1] = await trucks("משאית 1");
  const draft = await issuedNote("לקוח א");
  const a = await issuedNote("לקוח ב");
  await raw(`insert into truck_assignments (plant_id, day, delivery_id, device_id) values ($1, $2::date, $3, $4)`, [plantId, YESTERDAY, draft.id, t1]);
  await raw(`insert into truck_day_plans (plant_id, device_id, day, status, stops) values ($1, $2, $3::date, 'draft', '[]'::jsonb)`, [plantId, t1, YESTERDAY]);
  let view = must(await api.dayPlanView({ day: DAY } as never));
  assert.equal(view.notes.find((n) => n.id === draft.id)!.unconfirmed, null, "a plan the driver never got");

  await raw(`update truck_day_plans set status = 'approved', approved_at = now() - interval '20 hours' where device_id = $1 and day = $2::date`, [t1, YESTERDAY]);
  await raw(`insert into truck_assignments (plant_id, day, delivery_id, device_id) values ($1, $2::date, $3, $4)`, [plantId, YESTERDAY, a.id, t1]);
  // מתג כבוי (ברירת המחדל): אדם יכול לשבץ, והתעודה עדיין מסומנת עד "הסחורה כאן"
  assert.equal(UNCONFIRMED_NOTES.block, false);
  must(await api.assignTrucks({ day: DAY, ids: [a.id], deviceId: t1 } as never));
  view = must(await api.dayPlanView({ day: DAY } as never));
  assert.ok(view.notes.find((n) => n.id === a.id)!.unconfirmed);
  UNCONFIRMED_NOTES.block = true;
  try {
    const no = await api.assignTrucks({ day: TOMORROW, ids: [draft.id, a.id], deviceId: t1 } as never);
    assert.ok(!no.ok);
    assert.match((no as { error: string }).error, /הסחורה כאן/);
    must(await api.replanHere({ ids: [a.id, draft.id] } as never));
    must(await api.assignTrucks({ day: TOMORROW, ids: [a.id], deviceId: t1 } as never));
  } finally {
    UNCONFIRMED_NOTES.block = false;
  }
  // נחתמה / סומנה כנמסרה: כבר לא "לא ידוע"
  must(await api.markDelivered({ ids: [a.id], reason: "נמסר בלי חתימה" } as never));
  view = must(await api.dayPlanView({ day: DAY } as never));
  assert.ok(!view.notes.some((n) => n.id === a.id));
});

test("bug 5: delivered without a signature is for people only — no bot action in any scope, and the core refuses the bot", async () => {
  const plantId = await plant();
  const a = await issuedNote("לקוח א");
  const { key } = must(await api.createLogisticsBotKey());
  await raw(`update logistics_bot set scopes = $1::jsonb where plant_id = $2`, [JSON.stringify(["read", "feedback", "plan", "load", "notes", "cards", "complaints", "deliver", "admin"]), plantId]);
  for (const action of ["deliver", "delivered", "mark-delivered", "markDelivered", "delivered-by-hand"]) {
    assert.equal((await bot(key, action, "", { ids: [a.id], reason: "נמסר בלי חתימה" })).status, 404, action);
  }
  const { markDeliveredCore, markDeliveredInput } = await import("@/lib/mes/api/dispatch");
  await assert.rejects(() => markDeliveredCore(botActor(plantId), markDeliveredInput({ ids: [a.id], reason: "נמסר בלי חתימה" })), /רק אדם/);
  assert.equal(((await raw(`select status from deliveries where id = $1`, [a.id]))[0] as any).status, "issued");
  // אדם מהשורה: אותה פעולה
  assert.equal(must(await api.markDelivered({ ids: [a.id], reason: "הלקוח אסף בעצמו" } as never)).marked.length, 1);
});

test("bug 2: the loading list has a chip for every pallet, also for a job without a note, and the header count matches", () => {
  const stop = (key: string, noteIds: string[], pallets?: number) => ({ key, noteIds, pallets, blocked: false, skipped: false, customer: key, address: "", docNos: [] }) as unknown as PlanStop;
  const job = { orderId: "o1", pallets: [{ woId: "w1", woNo: "245353/1" }, { woId: "w2", woNo: "245353/2" }, { woId: "w3", woNo: "245353/3" }], parts: [{ part: 2, woIds: ["w3"], deviceId: "", day: "", locationId: "", address: "" }] };
  const out = loadingRows(
    [stop("n", ["d1"], 2), stop("j", ["order:o1"], 2), stop("j2", ["order:o1:2"], 1), stop("old", ["d2"], 3)],
    [{ id: "d1", pallets: 2, palletNos: ["100/1", "100/2"] }, { id: "d2", pallets: 3, palletNos: [] }],
    [job],
  );
  // סדר ההעמסה הפוך
  assert.deepEqual(out.map((r) => r.stop.key), ["old", "j2", "j", "n"]);
  assert.deepEqual(out.find((r) => r.stop.key === "j")!.pallets, ["245353/1", "245353/2"]);
  assert.deepEqual(out.find((r) => r.stop.key === "j2")!.pallets, ["245353/3"]);
  assert.deepEqual(out.find((r) => r.stop.key === "n")!.pallets, ["100/1", "100/2"]);
  assert.deepEqual(out.find((r) => r.stop.key === "old")!.pallets, [], "an old note without pallet numbers keeps one chip");
  const chips = out.reduce((a, r) => a + (r.pallets.length || 1), 0);
  const numbered = out.filter((r) => r.pallets.length).reduce((a, r) => a + r.count, 0);
  assert.equal(numbered, out.filter((r) => r.pallets.length).reduce((a, r) => a + r.pallets.length, 0), "every counted pallet with a number has its own chip");
  assert.equal(chips, 6);
});
