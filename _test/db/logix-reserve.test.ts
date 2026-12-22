/**
 * LOGIX שלב 1, מצב צל: טבלת השריון נכתבת במקביל לישן רק כשהמתג logix.shadow דולק; כבוי = אפס שינוי.
 * דוח ההגירה וההשוואה היומית בקריאה בלבד, מאחורי logix.report.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser, getSql, type Sql } from "@/lib/db";
import { reserveReport } from "@/lib/mes/pallet-reserve-report.server";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { handleDriverApp } from "@/lib/mes/driver-app.server";
import { israelYmd } from "@/lib/mes/rules/dates";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const DAY = israelYmd();

async function plant() {
  const uid = `lx-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל שריון", `${uid}@x.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל שריון" }));
  return ((await raw(`select plant_id from members where user_id = $1`, [uid]))[0] as any).plant_id as string;
}
const turnOn = (plantId: string, id: "logix.shadow" | "logix.report") =>
  raw(`insert into plant_modules (plant_id, module_id, enabled) values ($1, $2, true) on conflict (plant_id, module_id) do update set enabled = true`, [plantId, id]);

const call = async (action: string, body: object = {}) =>
  handleDriverApp(new Request(`http://x/api/driver/${action}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), action);
async function phone(name: string) {
  const { pairCode } = must(await api.addDriverDevice({ name } as never));
  await call("pair", { code: pairCode });
  return must(await api.dayPlanView({ day: DAY } as never)).devices.find((d) => d.name === name)!.id;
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
async function waitingJob(customer: string, pallets: number[]) {
  const jobNo = freshJobNo(620000, 30000);
  const qty = pallets.reduce((a, b) => a + b, 0);
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer, itemCode: "ITEM-LX", description: "קופסה", qty, dueDate: DAY } as never));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty, gross: qty } as never));
  must(await api.saveRoute({ woId, centers: ["pack"] } as never));
  must(await api.releaseWork([woId] as never));
  const plantId = ((await raw(`select plant_id from work_orders where id = $1`, [woId]))[0] as any).plant_id as string;
  must(await api.startSetup({ woId, machineId: `${plantId}-pack` } as never));
  must(await api.startRun(woId as never));
  for (const q of pallets) must(await createPallet({ woId, qty: q, print: false } as never));
  const job = must(await api.dayPlanView({ day: DAY } as never)).jobs.find((x) => x.orderId === orderId)!;
  return { jobNo, orderId, qty, plantId, pallets: job.pallets.map((p) => p.woId) };
}

const claims = async (plantId: string) =>
  (await raw(`select pallet_id, order_id, part, kind, delivery_id, device_id, released_at is null as active from pallet_reservations where plant_id = $1 order by created_at`, [plantId])) as any[];
const active = async (plantId: string) => (await claims(plantId)).filter((c) => c.active);

/** אותה עבודה בשני מפעלים, אחד כבוי ואחד דולק: מה שהמשתמש רואה */
async function flow(shadow: boolean) {
  const plantId = await plant();
  if (shadow) await turnOn(plantId, "logix.shadow");
  const a = await phone("משאית א");
  const b = await phone("משאית ב");
  const j = await waitingJob("לקוח צל", [10, 20, 30]);
  must(await api.assignTrucks({ day: DAY, ids: [`order:${j.orderId}`], deviceId: a } as never));
  const { part } = must(await api.splitJob({ day: DAY, orderId: j.orderId, woIds: [j.pallets[0]!] } as never));
  must(await api.assignTrucks({ day: DAY, ids: [`order:${j.orderId}:${part}`], deviceId: b } as never));
  const planned = (await raw(`select part, wo_ids, device_id is not null as on_truck from truck_planned_jobs where order_id = $1 order by part`, [j.orderId])) as any[];
  const afterSplit = await active(plantId);
  const id = must(await api.createDelivery({ lines: [{ orderId: j.orderId, qty: 10 }], shipAddress: "הרצל 1" } as never)).id;
  must(await api.issueDelivery({ id } as never));
  const view = must(await api.dayPlanView({ day: DAY } as never));
  const seen = {
    planned: planned.map((p) => ({ part: p.part, wo: (p.wo_ids as string[]).length, onTruck: p.on_truck })),
    noteTruck: view.notes.find((n) => n.id === id)?.deviceId === a ? "a" : view.notes.find((n) => n.id === id)?.deviceId === b ? "b" : "",
    left: (await raw(`select part from truck_planned_jobs where order_id = $1 order by part`, [j.orderId])).map((r: any) => r.part),
    notePallets: (await raw(`select count(*)::int as n from delivery_pallets where delivery_id = $1`, [id]))[0] as any,
  };
  return { plantId, j, a, b, id, part, afterSplit, seen };
}

test("switch off by default: assign, split and issue write nothing to the new tables and behave exactly the same", async () => {
  const off = await flow(false);
  assert.deepEqual(await claims(off.plantId), [], "no reservation rows");
  assert.equal(((await raw(`select count(*)::int as n from duplicate_review where plant_id = $1`, [off.plantId]))[0] as any).n, 0);
  const on = await flow(true);
  assert.deepEqual(on.seen, off.seen, "what users see is the same with the shadow on");
  // ודוח בלי המתג שלו נסגר
  const r = await api.reserveReportView();
  assert.ok(!r.ok && /כבוי/.test(r.error));
});

test("shadow on: one active claim per pallet, split moves it, issuing moves part claims to the note in the same transaction", async () => {
  const { plantId, j, a, b, id, part, afterSplit } = await flow(true);
  // אחרי הפיצול: משטח 1 בחלק 2 על משאית ב, השניים האחרים בחלק 1 על משאית א
  assert.equal(afterSplit.length, 3);
  assert.deepEqual(afterSplit.filter((c) => c.part === part).map((c) => [c.pallet_id, c.device_id]), [[j.pallets[0], b]]);
  assert.deepEqual(afterSplit.filter((c) => c.part === 1).map((c) => c.pallet_id).sort(), [j.pallets[1], j.pallets[2]].sort());
  assert.ok(afterSplit.filter((c) => c.part === 1).every((c) => c.device_id === a));
  // ההנפקה: המשטח של התעודה עבר לתעודה, החלק שלה נמחק בישן ושוחרר בחדש
  const now = await active(plantId);
  const inNote = (await raw(`select wo_id from delivery_pallets where delivery_id = $1`, [id])).map((r: any) => r.wo_id);
  assert.deepEqual(now.filter((c) => c.kind === "note").map((c) => c.pallet_id).sort(), inNote.sort());
  assert.ok(now.filter((c) => c.kind === "note").every((c) => c.delivery_id === id));
  assert.equal(new Set(now.map((c) => c.pallet_id)).size, now.length, "one active claim per pallet");
  const released = (await claims(plantId)).filter((c) => !c.active && inNote.includes(c.pallet_id));
  assert.ok(released.length >= 1, "the part claim was released, not deleted");
  // ההשוואה היומית: הישן והחדש שווים
  await turnOn(plantId, "logix.report");
  const cmp = must(await api.reserveCompareView());
  assert.equal(cmp.diffs.length, 0, JSON.stringify(cmp.diffs));
  assert.equal(cmp.same, cmp.oldCount);
  // ביטול התעודה משחרר את תביעת התעודה
  must(await api.cancelDeliveries({ ids: [id], reason: "בדיקת שריון" } as never));
  assert.ok(!(await active(plantId)).some((c) => c.kind === "note"));
});

test("shadow on: a second claim on a pallet is refused in Hebrew, the old write is rolled back too, and it goes to the review queue", async () => {
  const plantId = await plant();
  await turnOn(plantId, "logix.shadow");
  const a = await phone("משאית א");
  const j = await waitingJob("לקוח כפול", [10, 20]);
  // תביעה פעילה של תעודה אחרת על המשטח (למשל מזמן שהמתג היה כבוי)
  await raw(`insert into pallet_reservations (id, plant_id, pallet_id, order_id, kind, delivery_id) values ('x1', $1, $2, $3, 'note', 'other-note')`, [plantId, j.pallets[0], j.orderId]);
  const r = await api.assignTrucks({ day: DAY, ids: [`order:${j.orderId}`], deviceId: a } as never);
  assert.ok(!r.ok);
  assert.match(r.error, /אי אפשר לשריין/);
  assert.match(r.error, /תור הכפילויות/);
  assert.equal((await raw(`select count(*)::int as n from truck_planned_jobs where order_id = $1`, [j.orderId]))[0]!.n as number, 0, "the assignment was not saved");
  const review = (await raw(`select kind, subject_id, details from duplicate_review where plant_id = $1`, [plantId])) as any[];
  assert.equal(review.length, 1);
  assert.equal(review[0].kind, "pallet");
  assert.equal(review[0].subject_id, j.pallets[0]);
  // ניסיון נוסף לא פותח שורה שנייה
  await api.assignTrucks({ day: DAY, ids: [`order:${j.orderId}`], deviceId: a } as never);
  assert.equal(((await raw(`select count(*)::int as n from duplicate_review where plant_id = $1 and decided_at is null`, [plantId]))[0] as any).n, 1);
  // אדם מחליט; זה לא משנה שיבוץ
  await turnOn(plantId, "logix.report");
  const rep = must(await api.reserveReportView());
  assert.equal(rep.reviews.length, 1);
  must(await api.decideDuplicate({ id: rep.reviews[0]!.id, decision: "התעודה האחרת בוטלה, לשבץ מחדש" } as never));
  assert.equal(must(await api.reserveReportView()).reviews.length, 0);
});

test("shadow on: the same pallet chosen in two parts is never auto-picked", async () => {
  const plantId = await plant();
  await turnOn(plantId, "logix.shadow");
  const a = await phone("משאית א");
  const j = await waitingJob("לקוח שני חלקים", [10, 20, 30]);
  await raw(`insert into truck_planned_jobs (plant_id, day, order_id, device_id, part, wo_ids) values ($1, $2, $3, null, 2, $4), ($1, $2, $3, null, 3, $4)`, [plantId, DAY, j.orderId, JSON.stringify([j.pallets[0]])]);
  const r = await api.assignTrucks({ day: DAY, ids: [`order:${j.orderId}:2`], deviceId: a } as never);
  assert.ok(!r.ok && /אי אפשר לשריין/.test(r.error));
  assert.deepEqual(await active(plantId), []);
  assert.equal(((await raw(`select device_id from truck_planned_jobs where order_id = $1 and part = 2`, [j.orderId]))[0] as any).device_id, null);
});

test("migration report, read only: explicit, implicit, unassigned, intent, duplicates and a note on two days", async () => {
  const plantId = await plant();
  await turnOn(plantId, "logix.report");
  const a = await phone("משאית א");
  const j = await waitingJob("לקוח דוח", [10, 20, 30]);
  must(await api.assignTrucks({ day: DAY, ids: [`order:${j.orderId}`], deviceId: a } as never));
  must(await api.splitJob({ day: DAY, orderId: j.orderId, woIds: [j.pallets[0]!] } as never));
  // פקע שעוד בייצור, בלוח השבוע: כוונה
  const { id: orderId2 } = must(await api.createOrder({ jobNo: String(690000 + ++seq), orderNo: "PO-int", customer: "לקוח כוונה", itemCode: "ITEM-LX", description: "קופסה", qty: 50, dueDate: DAY } as never));
  must(await api.planJob({ day: DAY, orderId: orderId2, deviceId: a } as never));
  // שני חלקים שבחרו אותו משטח
  await raw(`insert into truck_planned_jobs (plant_id, day, order_id, device_id, part, wo_ids) values ($1, $2, $3, null, 3, $4)`, [plantId, DAY, j.orderId, JSON.stringify([j.pallets[0]])]);
  // תעודה ששובצה ביום נוסף
  const n = must(await api.createDelivery({ lines: [{ orderId: j.orderId, qty: 10 }], shipAddress: "הרצל 1" } as never)).id;
  must(await api.issueDelivery({ id: n } as never));
  await raw(`insert into truck_assignments (plant_id, day, delivery_id, device_id) values ($1, $2::date, $3, $4), ($1, $2::date + 1, $3, $4) on conflict do nothing`, [plantId, DAY, n, a]);
  const before = JSON.stringify(await raw(`select * from truck_planned_jobs where plant_id = $1 order by order_id, part`, [plantId]));
  const rep = must(await api.reserveReportView());
  const row = (o: string, p: number) => rep.rows.find((r) => r.orderId === o && r.part === p)!;
  assert.equal(row(orderId2, 1).cls, "intent");
  assert.equal(row(j.orderId, 3).cls, "conflicting");
  assert.ok(rep.duplicates.some((d) => d.woId === j.pallets[0]));
  assert.ok(rep.noteDays.some((x) => x.deliveryId === n && x.assignments.length === 2));
  assert.ok(rep.states.length > 0);
  assert.equal(JSON.stringify(await raw(`select * from truck_planned_jobs where plant_id = $1 order by order_id, part`, [plantId])), before, "the report changed nothing");
  assert.deepEqual(await claims(plantId), [], "shadow off: the report does not write reservations");
});

// ───────────────────────── LOGIX-2: הדוח אומר אמת (נהג קיבל סידור, חזר, קריאה אחת לנקודות, שחרור תביעה במסירה)

const stateN = async (state: string) => must(await api.reserveReportView()).states.find((s) => s.state === state)?.n ?? 0;
const depot = (plantId: string) =>
  raw(`insert into truck_settings (plant_id, depot_address, depot_lat, depot_lng) values ($1, 'מפעל', 32.9, 35.3) on conflict (plant_id) do update set depot_lat = 32.9, depot_lng = 35.3`, [plantId]);
const stopOf = (noteIds: string[]) => ({ key: "k", noteIds, docNos: [], customer: "", address: "", lat: 32.5, lng: 35, hours: "", windows: null, minutes: 20, warnings: [], blocked: false, skipped: false });
/** סידור מאושר של היום למשאית; received = לפני כמה דקות הטלפון קיבל אותו (null = עוד לא) */
const planFor = (plantId: string, deviceId: string, noteIds: string[], receivedMinutesAgo: number | null) =>
  raw(
    `insert into truck_day_plans (plant_id, device_id, day, status, stops, approved_at, received_at) values ($1, $2, $3::date, 'approved', $4::jsonb, now() - interval '3 hours', now() - make_interval(mins => $5::int))
     on conflict (device_id, day) do update set stops = excluded.stops, status = 'approved', received_at = excluded.received_at`,
    [plantId, deviceId, DAY, JSON.stringify([stopOf(noteIds)]), receivedMinutesAgo],
  );
/** נקודה של המשאית רחוק מהמפעל, לפני כמה דקות */
const pointAway = (plantId: string, deviceId: string, minutesAgo: number) =>
  raw(`insert into truck_points (device_id, plant_id, at, lat, lng) values ($1, $2, now() - make_interval(mins => $3::int), 32.5, 35.0) on conflict do nothing`, [deviceId, plantId, minutesAgo]);
/** תעודה שהונפקה על משאית היום, עם משטחים */
async function noteOnTruck(deviceId: string, customer: string, pallets: number[]) {
  const j = await waitingJob(customer, pallets);
  must(await api.assignTrucks({ day: DAY, ids: [`order:${j.orderId}`], deviceId } as never));
  const id = must(await api.createDelivery({ lines: [{ orderId: j.orderId, qty: j.qty }], shipAddress: "הרצל 1" } as never)).id;
  must(await api.issueDelivery({ id } as never));
  const n = ((await raw(`select count(*)::int as n from delivery_pallets where delivery_id = $1`, [id]))[0] as any).n as number;
  assert.equal(n, pallets.length, "the note took the pallets");
  return { ...j, id };
}

test("on the way: the driver's received plan that lists the note is proof, once the truck left after receiving it", async () => {
  const plantId = await plant();
  await turnOn(plantId, "logix.report");
  await depot(plantId);
  const a = await phone("משאית א");
  const n = await noteOnTruck(a, "לקוח בדרך", [10, 20]);
  // סידור מאושר שהטלפון עוד לא קיבל, והמשאית כבר רחוקה: אין הוכחה למשטח
  await planFor(plantId, a, [n.id], null);
  await pointAway(plantId, a, 5);
  assert.equal(await stateN("on_way"), 0, "an approved plan and GPS alone are not proof");
  assert.equal(await stateN("reserved"), 2);
  // הטלפון קיבל את הסידור אחרי הנקודה הרחוקה: היציאה נספרת רק מאחרי הקבלה
  await planFor(plantId, a, [n.id], 3);
  assert.equal(await stateN("on_way"), 0, "the far point is from before the driver got the plan");
  // ועכשיו נקודה רחוקה אחרי הקבלה
  await pointAway(plantId, a, 1);
  assert.equal(await stateN("on_way"), 2, "received plan with the note + left the depot");
  // התעודה לא ברשימה שהנהג קיבל: לא הוכחה למשטחים שלה
  await planFor(plantId, a, ["other-note"], 3);
  assert.equal(await stateN("on_way"), 0, "the plan the driver holds does not list this note");
});

test("the phone's first pull of the approved plan is what the report reads", async () => {
  const plantId = await plant();
  await turnOn(plantId, "logix.report");
  await depot(plantId);
  const { pairCode } = must(await api.addDriverDevice({ name: "משאית טלפון" } as never));
  const { token } = (await (await call("pair", { code: pairCode })).json()) as { token: string };
  const dev = must(await api.dayPlanView({ day: DAY } as never)).devices.find((d) => d.name === "משאית טלפון")!.id;
  const n = await noteOnTruck(dev, "לקוח טלפון", [10]);
  await planFor(plantId, dev, [n.id], null);
  const res = await handleDriverApp(new Request("http://x/api/driver/plan", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: "{}" }), "plan");
  assert.equal(res.status, 200);
  await raw(`insert into truck_points (device_id, plant_id, at, lat, lng) values ($1, $2, now() + interval '1 second', 32.5, 35.0)`, [dev, plantId]);
  assert.equal(await stateN("on_way"), 1);
});

test("truck points are read once for all trucks, and only the plant's rows", async () => {
  const plantId = await plant();
  await turnOn(plantId, "logix.report");
  await depot(plantId);
  const a = await phone("משאית א");
  const b = await phone("משאית ב");
  const na = await noteOnTruck(a, "לקוח א", [10]);
  const nb = await noteOnTruck(b, "לקוח ב", [10]);
  for (const [d, n] of [[a, na], [b, nb]] as const) {
    await planFor(plantId, d, [n.id], 3);
    await pointAway(plantId, d, 1);
  }
  const real = await getSql();
  const texts: string[] = [];
  const counting = ((strings: TemplateStringsArray, ...values: unknown[]) => {
    texts.push(strings.join("?"));
    return (real as unknown as (s: TemplateStringsArray, ...v: unknown[]) => unknown)(strings, ...values);
  }) as unknown as Sql;
  const rep = await reserveReport(counting, plantId);
  const points = texts.filter((t) => /from truck_points/.test(t));
  assert.equal(points.length, 1, "one query for all the trucks, not one per truck");
  assert.match(points[0]!, /plant_id = \?/, "filtered by plant");
  assert.equal(rep.states.find((s) => s.state === "on_way")?.n, 2, "both trucks left");
  // נקודה של אותו טלפון שרשומה למפעל אחר לא נספרת
  const other = await plant();
  const mine = await plant();
  await turnOn(mine, "logix.report");
  await depot(mine);
  const c = await phone("משאית ג");
  const nc = await noteOnTruck(c, "לקוח ג", [10]);
  await planFor(mine, c, [nc.id], 3);
  await pointAway(other, c, 1);
  assert.equal(await stateN("on_way"), 0, "a point filed under another plant is not this plant's departure");
});

test("LOGIX-4: the points read has a ceiling per truck, and a truck whose first points include one outside the depot still shows as departed", async () => {
  const { POINTS_PER_TRUCK } = await import("@/lib/mes/pallet-reserve-report.server");
  assert.equal(POINTS_PER_TRUCK, 3000);
  const plantId = await plant();
  await turnOn(plantId, "logix.report");
  await depot(plantId);
  const a = await phone("משאית עם הרבה נקודות");
  const b = await phone("משאית שיצאה אחרי התקרה");
  const na = await noteOnTruck(a, "לקוח א", [10]);
  const nb = await noteOnTruck(b, "לקוח ב", [10]);
  for (const [d, n] of [[a, na], [b, nb]] as const) await planFor(plantId, d, [n.id], 600);
  const total = POINTS_PER_TRUCK + 100;
  // נקודה כל שנייה, הישנה ראשונה; כולן במפעל (32.9, 35.3), חוץ מהמסומנת. עד 10:00 של היום בשעון ישראל, לא עד now(): 3,100 שניות
  // לפני now() חצו את חצות בין 00:00 ל־00:52, והדוח (נקודות של היום בלבד) קיבל פחות שורות (CI של #323, 2.12 בלילה).
  // הסוף הוא now(), ולא לפני תחילת היום + שעה: ב־10:00 קבוע הנקודות נשארו לפני קבלת הסידור (planFor: לפני 600 דקות) מ־20:00 בערב
  const fill = (device: string, awayRank: number) =>
    raw(
      `insert into truck_points (device_id, plant_id, at, lat, lng)
       select $1, $2, greatest(now(), ($5::date)::timestamp at time zone 'Asia/Jerusalem' + make_interval(secs => $3::int + 60)) - make_interval(secs => $3::int - g),
              case when g = $4 then 32.5 else 32.9 end, case when g = $4 then 35.0 else 35.3 end
       from generate_series(1, $3::int) g`,
      [device, plantId, total, awayRank, DAY],
    );
  await fill(a, 10); // בין הראשונות: יצאה
  await fill(b, total); // הנקודה החריגה האחרונה, אחרי 3000 הראשונות: מחוץ לתקרה
  const real = await getSql();
  const texts: string[] = [];
  let rows = 0;
  const counting = ((strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = strings.join("?");
    texts.push(text);
    const out = (real as unknown as (s: TemplateStringsArray, ...v: unknown[]) => Promise<unknown[]>)(strings, ...values);
    return /from truck_points/.test(text) ? out.then((r) => ((rows = r.length), r)) : out;
  }) as unknown as Sql;
  const rep = await reserveReport(counting, plantId);
  assert.equal(texts.filter((t) => /from truck_points/.test(t)).length, 1, "still one query, filtered by plant");
  assert.match(texts.find((t) => /from truck_points/.test(t))!, /plant_id = \?/);
  assert.equal(rows, 2 * POINTS_PER_TRUCK, "at most N rows per truck");
  assert.equal(rep.states.find((s) => s.state === "on_way")?.n, 1, "the truck with an outside point among its first N departed; the one whose only outside point is past N is not counted");
});

test("returned: a person said the goods are here after the note's day passed; a signed note with nothing delivered", async () => {
  const plantId = await plant();
  await turnOn(plantId, "logix.report");
  const a = await phone("משאית א");
  const n = await noteOnTruck(a, "לקוח חזר", [10, 20]);
  // התעודה יצאה אתמול בסידור מאושר ולא נחתמה
  await raw(`update truck_assignments set day = $2::date - 1 where delivery_id = $1`, [n.id, DAY]);
  await raw(`insert into truck_day_plans (plant_id, device_id, day, status, stops, approved_at) values ($1, $2, $3::date - 1, 'approved', $4::jsonb, now() - interval '30 hours')`, [plantId, a, DAY, JSON.stringify([stopOf([n.id])])]);
  assert.equal(await stateN("unknown"), 2);
  assert.equal(await stateN("returned"), 0);
  must(await api.replanHere({ ids: [n.id] } as never));
  assert.equal(await stateN("returned"), 2, "the logged 'goods are here' takes the pallets out of unknown");
  assert.equal(await stateN("unknown"), 0);
  // שובצה מחדש להיום: שוב משוריינת, לא "חזר"
  await raw(`insert into truck_assignments (plant_id, day, delivery_id, device_id) values ($1, $2::date, $3, $4)`, [plantId, DAY, n.id, a]);
  assert.equal(await stateN("returned"), 0);
  assert.equal(await stateN("reserved"), 2);
  // נחתמה, והנהג רשם שלא נמסר כלום (מסירה חלקית שהוחלה): המשטחים חזרו, לא נמסרו
  must(await api.markDelivered({ ids: [n.id], reason: "נמסר בלי חתימה" } as never));
  assert.equal(await stateN("delivered"), 2);
  await raw(`update delivery_lines set delivered_qty = 5, delivered_at = now() where delivery_id = $1`, [n.id]);
  assert.equal(await stateN("delivered"), 2, "part of it was delivered: quantity is per line, not per pallet, so no pallet is called returned");
  await raw(`update delivery_lines set delivered_qty = 0 where delivery_id = $1`, [n.id]);
  assert.equal(await stateN("returned"), 2);
  assert.equal(await stateN("delivered"), 0);
});

const noteClaims = async (plantId: string, id: string) => (await active(plantId)).filter((c) => c.kind === "note" && c.delivery_id === id);

test("shadow on: a delivered note releases its claim (mark delivered, link signature, driver signature) and undoing the signature brings it back", async () => {
  const plantId = await plant();
  await turnOn(plantId, "logix.shadow");
  await turnOn(plantId, "logix.report");
  const a = await phone("משאית א");
  // "סמן נמסר"
  const m = await noteOnTruck(a, "לקוח סומן", [10, 20]);
  assert.equal((await noteClaims(plantId, m.id)).length, 2);
  must(await api.markDelivered({ ids: [m.id], reason: "נמסר בלי חתימה" } as never));
  assert.deepEqual(await noteClaims(plantId, m.id), [], "delivered: nothing left to reserve");
  const rel = (await raw(`select release_reason from pallet_reservations where delivery_id = $1 and released_at is not null`, [m.id])) as any[];
  assert.equal(rel.length, 2, "released, not deleted");
  assert.ok(rel.every((r) => r.release_reason === "התעודה נמסרה"));
  // ביטול הקבלה מחזיר תביעה פעילה אחת לכל משטח
  must(await api.undoSignature({ id: m.id, reason: "סומן בטעות" } as never));
  const back = await noteClaims(plantId, m.id);
  assert.deepEqual(back.map((c) => c.pallet_id).sort(), [...m.pallets].sort(), "the claim is back");
  let cmp = must(await api.reserveCompareView());
  assert.equal(cmp.diffs.length, 0, JSON.stringify(cmp.diffs));
  // חתימה בקישור
  const l = await noteOnTruck(a, "לקוח קישור", [10]);
  const token = must(await api.createSignLink({ id: l.id, sentTo: "050-1234567" } as never)).token;
  must(await api.signByLink({ token, signer: "דנה לוי", png: "iVBORw0KGgo=" } as never));
  assert.deepEqual(await noteClaims(plantId, l.id), []);
  // חתימה אצל הנהג
  const { pairCode } = must(await api.addDriverDevice({ name: "משאית חותמת" } as never));
  const { token: phoneToken } = (await (await call("pair", { code: pairCode })).json()) as { token: string };
  const d = await noteOnTruck(a, "לקוח נהג", [10]);
  const code = ((await raw(`select sign_code from deliveries where id = $1`, [d.id]))[0] as any).sign_code as string;
  const res = await handleDriverApp(
    new Request("http://x/api/driver/sign", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${phoneToken}` }, body: JSON.stringify({ query: code, signer: "דנה", png: "iVBORw0KGgo=", at: new Date().toISOString(), lat: 32.1, lng: 34.8, accuracy: 8, method: "qr" }) }),
    "sign",
  );
  assert.equal(((await res.json()) as any).ok, true);
  assert.deepEqual(await noteClaims(plantId, d.id), []);
  // התביעה של התעודה שעוד פתוחה לא נגעו בה, וההשוואה עדיין שווה
  assert.equal((await noteClaims(plantId, m.id)).length, 2);
  cmp = must(await api.reserveCompareView());
  assert.equal(cmp.diffs.length, 0, JSON.stringify(cmp.diffs));
  assert.equal((await active(plantId)).filter((c) => c.kind === "note").length, 2, "only the open note still holds pallets");
});

test("shadow off: signing and undoing write nothing to the reservation table, and add one switch read each", async () => {
  const plantId = await plant();
  const a = await phone("משאית א");
  const n = await noteOnTruck(a, "לקוח כבוי", [10]);
  // שורה ישנה מזמן שהמתג היה דולק: מתג כבוי לא נוגע בה
  await raw(`insert into pallet_reservations (id, plant_id, pallet_id, order_id, kind, delivery_id) values ($1, $2, $3, $4, 'note', $5)`, [`old-${n.id}`, plantId, n.pallets[0], n.orderId, n.id]);
  const before = JSON.stringify(await raw(`select * from pallet_reservations where plant_id = $1`, [plantId]));
  must(await api.markDelivered({ ids: [n.id], reason: "נמסר בלי חתימה" } as never));
  must(await api.undoSignature({ id: n.id, reason: "סומן בטעות" } as never));
  assert.equal(JSON.stringify(await raw(`select * from pallet_reservations where plant_id = $1`, [plantId])), before, "nothing was written or released");
  assert.equal(((await raw(`select count(*)::int as n from duplicate_review where plant_id = $1`, [plantId]))[0] as any).n, 0);
  // claimPallets עם מתג כבוי: קריאה אחת (המתג) ותו לא, גם בסוג החדש
  const real = await getSql();
  const texts: string[] = [];
  const counting = ((strings: TemplateStringsArray, ...values: unknown[]) => {
    texts.push(strings.join("?"));
    return (real as unknown as (s: TemplateStringsArray, ...v: unknown[]) => unknown)(strings, ...values);
  }) as unknown as Sql;
  const { claimPallets } = await import("@/lib/mes/pallet-reserve.server");
  assert.deepEqual(await claimPallets(counting, plantId, { kind: "delivered", deliveryIds: [n.id] }, "בדיקה"), { skipped: true });
  assert.equal(texts.length, 1);
  assert.match(texts[0]!, /plant_modules/);
});
