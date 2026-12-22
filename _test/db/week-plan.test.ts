// תכנון שבוע (בעלים 10.11): שיבוץ מהממתין למשלוח ומפקעות בייצור, חישוב יום עם תחנה בלי תעודה, ומעבר לתעודה בהנפקה.
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { addDaysYmd, israelYmd } from "@/lib/mes/rules/dates";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const TOMORROW = addDaysYmd(israelYmd(), 1);
const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });

async function plant() {
  const uid = `wk-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל שבוע", `${uid}@x.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל שבוע" }));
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
/** פקע: "ship" = הגיעה למשלוח, אחרת עדיין באריזה */
async function job(customer: string, where: "ship" | "production") {
  const jobNo = freshJobNo(720000, 60000);
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer, itemCode: `WK-${jobNo}`, description: "קופסה", qty: 100, dueDate: TOMORROW } as never));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 100, gross: 100 } as never));
  must(await api.saveRoute({ woId, centers: ["pack", "ship"] } as never));
  must(await api.releaseWork([woId] as never));
  if (where === "ship") {
    const plantId = ((await raw(`select plant_id from work_orders where id = $1`, [woId]))[0] as any).plant_id as string;
    must(await api.startSetup({ woId, machineId: `${plantId}-pack` } as never));
    must(await api.startRun(woId as never));
    must(await createPallet({ woId, qty: 100, print: false } as never));
  }
  // ההזמנה נפתחת עם זמן אספקה מינימלי, ולכן התאריך נקבע כאן.
  // שעות קבלה בכל ימות השבוע: "מחר" הוא לפעמים שישי או שבת, ועם א׳–ה׳ לא הייתה תחנה והבדיקה נפלה בכל חמישי ושישי (CI 26.11)
  await raw(`update orders set due_date = $3::date, spec = $2 where id = $1`, [orderId, JSON.stringify({ shipAddress: `רחוב ${jobNo}`, shipToCity: "נתניה", shipHours: "א׳–ש׳ 8:00–14:00" }), TOMORROW]);
  return { orderId, jobNo };
}

const handle = (action: string) => import("@/lib/mes/driver-app.server").then((m) => m.handleDriverApp(new Request(`http://x/api/driver/${action}`, { method: "POST", body: "{}" }), action));

test("weekly duplicate deliveries retain the assignment across the week boundary and stay within the manager's plant", async () => {
  const from = israelYmd();
  const before = addDaysYmd(from, -1);
  async function setup(customer: string) {
    const plantId = await plant();
    must(await api.addDriverDevice({ name: customer } as never));
    const deviceId = must(await api.weekPlanView({ from } as never)).devices[0]!.id;
    const ready = await job(customer, "ship");
    const id = must(await api.createDelivery({ lines: [{ orderId: ready.orderId, qty: 100 }] } as never)).id;
    must(await api.issueDelivery({ id } as never));
    await raw(`insert into truck_assignments (plant_id, day, delivery_id, device_id)
      values ($1, $2::date, $4, $5), ($1, $3::date, $4, $5)`, [plantId, before, from, id, deviceId]);
    return { id, deviceId };
  }
  await setup("מפעל שכן");
  const own = await setup("לקוח שיבוץ כפול");
  const { assignmentConflicts } = must(await api.weekPlanView({ from } as never));
  assert.deepEqual(assignmentConflicts.map((doc) => doc.deliveryId), [own.id]);
  assert.deepEqual(assignmentConflicts[0]!.assignments, [before, from].map((day) => ({ day, deviceId: own.deviceId, truck: "לקוח שיבוץ כפול" })));
  const later = must(await api.weekPlanView({ from: addDaysYmd(from, 1) } as never));
  assert.deepEqual(later.assignmentConflicts, []);
});

test("the week lists what waits for shipping and what is still in production; a job is planned for a day and a truck, and the day counts it", async () => {
  await plant();
  const { pairCode } = must(await api.addDriverDevice({ name: "משאית שבוע" } as never));
  await handle("noop");
  const waiting = await job("לקוח ממתין", "ship");
  const making = await job("לקוח בייצור", "production");
  let view = must(await api.weekPlanView({ from: israelYmd() } as never));
  const deviceId = view.devices[0]!.id;
  const w = view.jobs.find((j) => j.orderId === waiting.orderId)!;
  const p = view.jobs.find((j) => j.orderId === making.orderId)!;
  assert.equal(w.source, "waiting");
  assert.equal(p.source, "production");
  assert.ok(p.station, "the station where the job is now");
  assert.equal(view.days.length, 7);

  must(await api.planJob({ day: TOMORROW, orderId: making.orderId, deviceId } as never));
  view = must(await api.weekPlanView({ from: israelYmd() } as never));
  const tomorrow = view.days.find((d) => d.day === TOMORROW)!.trucks[0]!;
  assert.equal(tomorrow.jobs.length, 1);
  assert.ok(tomorrow.jobs[0]!.label.includes(making.jobNo));
  assert.equal(view.jobs.find((j) => j.orderId === making.orderId)!.plannedDay, TOMORROW);
  const day = must(await api.dayPlanView({ day: TOMORROW } as never));
  assert.equal(day.planned.length, 1);

  const refused = await api.planJob({ day: addDaysYmd(israelYmd(), -1), orderId: making.orderId, deviceId } as never);
  assert.ok(!refused.ok, "no planning into the past");
  must(await api.planJob({ day: TOMORROW, orderId: making.orderId, deviceId: "" } as never));
  assert.equal(must(await api.weekPlanView({ from: israelYmd() } as never)).days.find((d) => d.day === TOMORROW)!.trucks[0]!.jobs.length, 0);
  assert.ok(pairCode);
});

test("computing a day with a planned job makes it a stop from the order's address, and issuing its note moves it to the note on the same day and truck", async () => {
  const plantId = await plant();
  must(await api.addDriverDevice({ name: "משאית חישוב" } as never));
  must(await api.saveTruckSettings({ depot: "32.32, 34.88", startMinute: 0, endMinute: 1439, unloadMinutes: 20, extraNoteMinutes: 5 } as never));
  const deviceId = must(await api.weekPlanView({ from: israelYmd() } as never)).devices[0]!.id;
  const ready = await job("לקוח מוכן", "ship");
  must(await api.planJob({ day: TOMORROW, orderId: ready.orderId, deviceId } as never));

  const real = globalThis.fetch;
  const sent: any[] = [];
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    const reply = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    if (u.includes("oauth2")) return reply({ access_token: "t", expires_in: 3600 });
    if (u.includes("geocode")) return reply({ results: [{ location: { latitude: 32.33, longitude: 34.86 }, granularity: "ROOFTOP" }] });
    sent.push(JSON.parse(String(init?.body)));
    return reply({ routes: [{ visits: [{ shipmentLabel: "0", startTime: `${TOMORROW}T06:00:00Z` }] }] });
  }) as typeof fetch;
  process.env.GOOGLE_ROUTE_KEY_JSON = JSON.stringify({ client_email: "sa@x", project_id: "p", private_key: privateKey.export({ type: "pkcs8", format: "pem" }) });
  try {
    must(await api.computeDayPlan({ day: TOMORROW, deviceId } as never));
  } finally {
    globalThis.fetch = real;
    delete process.env.GOOGLE_ROUTE_KEY_JSON;
  }
  const plan = must(await api.dayPlanView({ day: TOMORROW } as never)).plans[0]!;
  assert.equal(plan.stops.length, 1);
  assert.equal(plan.stops[0]!.docNos[0], `פקע ${ready.jobNo}`);
  assert.ok(plan.stops[0]!.address.includes(`רחוב ${ready.jobNo}`));
  assert.equal(plan.stops[0]!.hours, "א׳–ש׳ 8:00–14:00");
  assert.equal(sent.length, 1);

  const id = must(await api.createDelivery({ lines: [{ orderId: ready.orderId, qty: 100 }] } as never)).id;
  must(await api.issueDelivery({ id } as never));
  const moved = (await raw(`select day::text as day, device_id from truck_assignments where delivery_id = $1`, [id]))[0] as any;
  assert.deepEqual({ ...moved }, { day: TOMORROW, device_id: deviceId });
  assert.equal(((await raw(`select count(*)::int as n from truck_planned_jobs where plant_id = $1`, [plantId]))[0] as any).n, 0);
  assert.equal(must(await api.dayPlanView({ day: TOMORROW } as never)).plans[0]!.stale, true, "the day needs a new computation with the real note");
});

test("weekly assignment changes only the primary part and keeps split pallet and address details", async () => {
  const plantId = await plant();
  must(await api.addDriverDevice({ name: "ראשית" } as never));
  must(await api.addDriverDevice({ name: "פיצול" } as never));
  const [first, second] = must(await api.weekPlanView({ from: israelYmd() } as never)).devices;
  assert.ok(first && second);
  const { orderId } = await job("לקוח פיצול שבוע", "production");
  const secondaryDay = addDaysYmd(TOMORROW, 1);
  await raw(`insert into truck_planned_jobs (plant_id, day, order_id, part, device_id, wo_ids, ship_address)
    values ($1, $2::date, $3, 2, $4, '["wo-B"]', 'secondary'), ($1, $2::date, $3, 1, null, '["wo-A"]', 'primary')`,
    [plantId, secondaryDay, orderId, second.id]);
  const view = async () => must(await api.weekPlanView({ from: israelYmd() } as never));
  const queue = (v: Awaited<ReturnType<typeof view>>) => v.jobs.find((j) => j.orderId === orderId)!;
  assert.equal(queue(await view()).plannedDevice, "");
  must(await api.planJob({ day: TOMORROW, orderId, deviceId: first.id } as never));
  const assigned = queue(await view());
  assert.deepEqual([assigned.plannedDay, assigned.plannedDevice], [TOMORROW, first.id]);
  must(await api.planJob({ day: TOMORROW, orderId, deviceId: "" } as never));
  const after = await view();
  assert.equal(queue(after).plannedDay, "");
  assert.ok(after.days.find((d) => d.day === secondaryDay)?.trucks.find((t) => t.deviceId === second.id)?.jobs.some((j) => j.orderId === orderId && j.part === 2));
  const parts = await raw(`select part, device_id, day::text, wo_ids, ship_address from truck_planned_jobs
    where plant_id = $1 and order_id = $2 order by part`, [plantId, orderId]);
  assert.deepEqual(parts.map((p) => ({ ...p })), [
    { part: 1, device_id: null, day: TOMORROW, wo_ids: ["wo-A"], ship_address: "primary" },
    { part: 2, device_id: second.id, day: secondaryDay, wo_ids: ["wo-B"], ship_address: "secondary" },
  ]);
});

test("failed weekly audit rolls back both route invalidations and all split-part changes", async () => {
  const plantId = await plant();
  must(await api.addDriverDevice({ name: "rollback A" } as never));
  must(await api.addDriverDevice({ name: "rollback B" } as never));
  const [truckA, truckB] = must(await api.weekPlanView({ from: israelYmd() } as never)).devices;
  assert.ok(truckA && truckB);
  const { orderId } = await job("rollback", "production");
  const newDay = addDaysYmd(TOMORROW, 1);
  await raw(`insert into truck_planned_jobs (plant_id, day, order_id, part, device_id, wo_ids, ship_address)
    values ($1, $2::date, $3, 1, $4, '["A"]', 'primary'), ($1, $5::date, $3, 2, $6, '["B"]', 'secondary')`,
    [plantId, TOMORROW, orderId, truckA.id, newDay, truckB.id]);
  await raw(`insert into truck_day_plans (plant_id, device_id, day, status, approved_at, approved_by_name)
    values ($1, $2, $3::date, 'approved', now(), 'office'), ($1, $4, $5::date, 'approved', now(), 'office')`,
    [plantId, truckA.id, TOMORROW, truckB.id, newDay]);
  const snapshot = async () => ({
    parts: await raw(`select * from truck_planned_jobs where plant_id = $1 and order_id = $2 order by part`, [plantId, orderId]),
    plans: await raw(`select * from truck_day_plans where plant_id = $1 order by day, device_id`, [plantId]),
    audits: await raw(`select id from delivery_actions where plant_id = $1 and action = 'planJob' order by id`, [plantId]),
  });
  const before = await snapshot();
  // Inject the failure at the real INSERT, scoped to this fixture's plant.
  const [ddl] = await raw(`select format(
    'alter table delivery_actions add constraint week_plan_fixture_audit check (plant_id <> %L or action <> ''planJob'') not valid',
    $1::text) as statement`, [plantId]);
  await raw(String(ddl!.statement));
  try {
    const result = await api.planJob({ orderId, day: newDay, deviceId: truckB.id } as never);
    assert.equal(result.ok, false);
    assert.deepEqual(await snapshot(), before, "audit, both plans and both parts roll back together");
  } finally {
    await raw("alter table delivery_actions drop constraint week_plan_fixture_audit");
  }
  must(await api.planJob({ orderId, day: newDay, deviceId: truckB.id } as never));
  const after = await snapshot();
  assert.equal(after.parts[0]!.device_id, truckB.id);
  assert.deepEqual(after.parts[1], before.parts[1]);
  assert.ok(after.plans.every((plan) => plan.stale === true && plan.status === "draft"));
  assert.equal(after.audits.length, before.audits.length + 1);
});
