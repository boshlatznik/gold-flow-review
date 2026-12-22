/** מודול המשלוחים + בוט לוגיסטיקה, שלב 1 (בעלים 17.11): מפתח, קריאה, חוסרים, דוח, יומן פעולות משותף לאנשים ולבוט, מגבלת קצב */
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser, getSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { handleLogisticsBot } from "@/lib/mes/logistics-bot.server";
import { handleDriverApp } from "@/lib/mes/driver-app.server";
import { israelInstant, israelYmd } from "@/lib/mes/rules/dates";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const DAY = israelYmd();

async function plant() {
  const uid = `lb-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהלת", `${uid}@x.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל בוט" }));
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
async function issuedNote(customer: string, shipAddress: string) {
  const jobNo = freshJobNo(540000, 50000);
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer, itemCode: `IT-${jobNo}`, description: `קופסה ${jobNo}`, qty: 100, dueDate: DAY } as never));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 100, gross: 100 } as never));
  must(await api.saveRoute({ woId, centers: ["pack"] } as never));
  must(await api.releaseWork([woId] as never));
  const plantId = ((await raw(`select plant_id from work_orders where id = $1`, [woId]))[0] as any).plant_id as string;
  must(await api.startSetup({ woId, machineId: `${plantId}-pack` } as never));
  must(await api.startRun(woId as never));
  must(await createPallet({ woId, qty: 100, print: false } as never));
  const id = must(await api.createDelivery({ lines: [{ orderId, qty: 100 }], shipAddress } as never)).id;
  must(await api.issueDelivery({ id } as never));
  return { id, jobNo, code: must(await api.getDelivery(id as never)).signCode as string };
}

const bot = async (key: string, action: string, query = "", body?: object) => {
  const res = await handleLogisticsBot(
    new Request(`http://x/api/bot/${action}${query ? `?${query}` : ""}`, { method: body ? "POST" : "GET", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) }),
    action,
  );
  return { status: res.status, body: (await res.json()) as any };
};

test("the bot needs a key made in the site; it reads the same day the screen shows, and every request is in the shared log as the bot", async () => {
  await plant();
  assert.equal((await bot("gfl_" + "0".repeat(48), "whoami")).status, 401);
  const { key } = must(await api.createLogisticsBotKey());
  assert.match(key, /^gfl_[0-9a-f]{48}$/);
  const who = await bot(key, "whoami");
  assert.equal(who.status, 200);
  assert.deepEqual(who.body.scopes, ["read", "feedback", "plan", "load", "cards", "notes", "complaints"]);
  assert.ok(!who.body.scopes.includes("deliver"), "never delivered without a signature");
  const n = await issuedNote("לקוח בוט", "הרצל 1");
  const day = await bot(key, "day", `date=${DAY}`);
  assert.equal(day.status, 200);
  const note = day.body.notes.find((x: any) => x.id === n.id);
  assert.equal(note.jobs[0].jobNo, n.jobNo);
  assert.equal(note.pallets, 1);
  // אדם משבץ מהמסך: אותו יומן, עם השם שלו
  const { deviceId } = await (async () => {
    must(await api.addDriverDevice({ name: "משאית 1" } as never));
    return { deviceId: (must(await api.dayPlanView({ day: DAY } as never)).devices[0]!).id };
  })();
  must(await api.assignTrucks({ day: DAY, ids: [n.id], deviceId } as never));
  const log = must(await api.deliveryActionsView({ day: DAY, actor: "all", writesOnly: false } as never));
  assert.ok(log.some((a) => a.actorKind === "bot" && a.actorName === "בוט לוגיסטיקה" && a.action === "day"));
  assert.ok(log.some((a) => a.actorKind === "user" && a.action === "assignTrucks"));
  const writes = must(await api.deliveryActionsView({ day: DAY, actor: "all", writesOnly: true } as never));
  assert.ok(!writes.some((a) => a.action === "day"), "reads are hidden unless asked");
  // אין כתיבה בשלב 1
  assert.equal((await bot(key, "deliver", "", { ids: [n.id] })).status, 404, "no delivered-without-signature for the bot");
  must(await api.revokeLogisticsBotKey());
  assert.equal((await bot(key, "whoami")).status, 401);
});

test("missing data: no card, no hours, unreadable hours, no phone, no agent — the screen and the bot get the same list", async () => {
  const plantId = await plant();
  const { key } = must(await api.createLogisticsBotKey());
  await issuedNote("לקוח בלי כרטיס", "הרצל 1");
  await issuedNote("לקוח יא בדיקה", "מבצע קדש 68, בני ברק");
  const cid = crypto.randomUUID();
  await raw(`insert into customers (id, plant_id, name) values ($1, $2, 'לקוח יא בדיקה')`, [cid, plantId]);
  await raw(`insert into customer_ship_locations (id, plant_id, customer_id, seq, label, address, hours) values ($1, $2, $3, 1, 'בני ברק', 'מבצע קדש 68', 'תמיד בבוקר')`, [crypto.randomUUID(), plantId, cid]);
  const fromBot = (await bot(key, "missing", `date=${DAY}`)).body;
  const fromScreen = must(await api.deliveriesMissingView({ day: DAY } as never));
  assert.equal(fromBot.count, fromScreen.count);
  const fields = (c: string) => fromScreen.gaps.filter((g) => g.customer === c).map((g) => g.field);
  assert.ok(fields("לקוח בלי כרטיס").includes("card"));
  const b = fields("לקוח יא בדיקה");
  assert.ok(b.includes("hours"), "unreadable hours");
  assert.ok(b.includes("contact_phone"));
  assert.ok(b.includes("agent"));
  const card = (await bot(key, "customer", `name=${encodeURIComponent("לקוח יא בדיקה")}`)).body;
  assert.equal(card.places[0].receivingHoursReadable, false);
});

test("the daily report: departure from the depot, signature vs ETA, not delivered with its reason — same for the screen and the bot", async () => {
  const plantId = await plant();
  const { key } = must(await api.createLogisticsBotKey());
  const { pairCode } = must(await api.addDriverDevice({ name: "משאית דוח" } as never));
  const pair = (await (await handleDriverApp(new Request("http://x/api/driver/pair", { method: "POST", body: JSON.stringify({ code: pairCode }) }), "pair")).json()) as any;
  const deviceId = must(await api.dayPlanView({ day: DAY } as never)).devices[0]!.id;
  await raw(`insert into truck_settings (plant_id, depot_address, depot_lat, depot_lng) values ($1, 'מפעל', 32.9, 35.3) on conflict (plant_id) do update set depot_lat = 32.9, depot_lng = 35.3`, [plantId]);
  const a = await issuedNote("לקוח א", "הרצל 1");
  const b = await issuedNote("לקוח ב", "ויצמן 2");
  const eta = new Date(Date.now() - 30 * 60_000).toISOString();
  const stop = (k: string, c: string, id: string) => ({ key: k, customer: c, address: "x", lat: 32, lng: 34.8, eta, estimated: false, hours: "", minutes: 20, warnings: [], docNos: [], noteIds: [id], pallets: 1, margin: null, blocked: false, skipped: false });
  // אחרי חצות "לפני שעתיים" הוא אתמול: לא לפני תחילת היום בישראל
  const start = new Date(Math.max(Date.now() - 2 * 3600_000, israelInstant(DAY, 1).getTime())).toISOString();
  await raw(`insert into truck_day_plans (plant_id, device_id, day, status, stops, start_at, approved_at) values ($1, $2, $3::date, 'approved', $4::jsonb, $5::timestamptz, now())`, [plantId, deviceId, DAY, JSON.stringify([stop("a", "לקוח א", a.id), stop("b", "לקוח ב", b.id)]), start]);
  // במפעל, ואחרי 20 דקות כבר רחוק ממנו
  await raw(`insert into truck_points (device_id, plant_id, at, lat, lng) values ($1, $2, $3::timestamptz, 32.9, 35.3), ($1, $2, $4::timestamptz, 32.7, 35.1)`, [deviceId, plantId, start, new Date(Date.parse(start) + 20 * 60_000).toISOString()]);
  const sign = (code: string) => handleDriverApp(new Request("http://x/api/driver/sign", { method: "POST", headers: { authorization: `Bearer ${pair.token}` }, body: JSON.stringify({ query: code, signer: "דנה", png: "iVBORw0KGgo=", at: new Date().toISOString(), method: "plan" }) }), "sign");
  await sign(a.code);
  await handleDriverApp(new Request("http://x/api/driver/missed", { method: "POST", headers: { authorization: `Bearer ${pair.token}` }, body: JSON.stringify({ query: b.code, reason: "המקום סגור", at: new Date().toISOString() }) }), "missed");
  const s = must(await api.deliveriesSummaryView({ day: DAY } as never));
  const t = s.trucks[0]!;
  assert.ok(t.actualDeparture, "left the depot");
  assert.equal(t.departureLateMinutes, 20);
  assert.equal(t.delivered, 1);
  assert.deepEqual(t.notDelivered, [{ customer: "לקוח ב", reason: "המקום סגור" }]);
  assert.equal(t.perStop[0]!.minutesLate, 30);
  const fromBot = (await bot(key, "summary", `date=${DAY}`)).body;
  assert.equal(fromBot.trucks[0].delivered, 1);
  const lv = (await bot(key, "live", `date=${DAY}`)).body;
  assert.equal(lv.trucks[0].stopResults[1].state, "not_delivered");
});

test("reports and improvement reviews go to the site; a full minute of requests is refused; job, orders and Hashavshevet questions answer", async () => {
  const plantId = await plant();
  const { key } = must(await api.createLogisticsBotKey());
  assert.equal((await bot(key, "feedback", "", { kind: "x", text: "a" })).status, 400);
  const f = await bot(key, "feedback", "", { kind: "improvement", text: "צריך שדה מלגזה בכרטיס" });
  assert.equal(f.status, 200);
  assert.equal(must(await api.logisticsBotView()).feedback[0]!.text, "צריך שדה מלגזה בכרטיס");
  const n = await issuedNote("לקוח פקע", "הרצל 1");
  const j = (await bot(key, "job", `no=${n.jobNo}`)).body;
  assert.equal(j.job.jobNo, n.jobNo);
  assert.equal(j.pallets.length, 1);
  const due = ((await raw(`select due_date::text as d from orders where job_no = $1`, [n.jobNo]))[0] as any).d as string;
  const o = (await bot(key, "orders", `from=${due}&to=${due}`)).body;
  assert.ok(o.orders?.some((x: any) => x.jobNo === n.jobNo), JSON.stringify(o).slice(0, 400));
  const h = (await bot(key, "hash/orders", `from=${DAY}&to=${DAY}`)).body;
  assert.ok(h.pending, "asked; the agent answers later");
  for (let i = 0; i < 60; i++) await raw(`insert into delivery_actions (id, plant_id, actor_kind, actor_name, action) values ($1, $2, 'bot', 'בוט לוגיסטיקה', 'x')`, [crypto.randomUUID(), plantId]);
  assert.equal((await bot(key, "whoami")).status, 429);
});

// ───────────── שלב 2 ─────────────

test("phase 2: the bot builds the day like a person — assign, trailer, driver, stop note, compute with a feasibility check, approve; all in the log as the bot", async () => {
  const plantId = await plant();
  const { key } = must(await api.createLogisticsBotKey());
  assert.ok((await bot(key, "whoami")).body.scopes.includes("plan"));
  must(await api.addDriverDevice({ name: "משאית 1" } as never));
  const deviceId = must(await api.dayPlanView({ day: DAY } as never)).devices[0]!.id;
  const truck = (await raw(`select id from driver_devices where id = $1`, [deviceId]))[0] as any;
  must(await api.setTruckCapacity({ deviceId: truck.id, capacity: 1, trailer: 6 } as never));
  await raw(`insert into truck_settings (plant_id, depot_address, depot_lat, depot_lng, start_minute, end_minute) values ($1, 'מפעל', 32.9, 35.3, 0, 1439) on conflict (plant_id) do update set depot_lat = 32.9, depot_lng = 35.3, start_minute = 0, end_minute = 1439`, [plantId]);
  const a = await issuedNote("לקוח א", "הרצל 1");
  const b = await issuedNote("לקוח ב", "ויצמן 2");
  const cid = crypto.randomUUID();
  await raw(`insert into customers (id, plant_id, name) values ($1, $2, 'לקוח ב')`, [cid, plantId]);
  const loc = crypto.randomUUID();
  await raw(`insert into customer_ship_locations (id, plant_id, customer_id, seq, address, unload_equipment) values ($1, $2, $3, 1, 'ויצמן 2', 'pallet_jack')`, [loc, plantId, cid]);
  await raw(`update deliveries set ship_location_id = $1 where id = $2`, [loc, b.id]);
  let r = await bot(key, "assign", "", { date: DAY, ids: [a.id, b.id], truck: deviceId });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((await bot(key, "driver", "", { date: DAY, truck: deviceId, name: "שמואל" })).status, 200);
  // בלי גוגל: סידור ביד, כמו שהמשרד יכול
  const stop = (k: string, c: string, id: string) => ({ key: k, customer: c, address: "x", lat: 32, lng: 34.8, eta: new Date(Date.now() + 3600_000).toISOString(), estimated: true, hours: "", minutes: 20, warnings: [], docNos: [], noteIds: [id], pallets: 1, margin: null, blocked: false, skipped: false });
  await raw(`update truck_day_plans set stops = $1::jsonb, end_at = null where device_id = $2 and day = $3::date`, [JSON.stringify([stop("a", "לקוח א", a.id), stop("b", "לקוח ב", b.id)]), deviceId, DAY]);
  let day = (await bot(key, "day", `date=${DAY}`)).body;
  let p = day.plans[0];
  assert.equal(p.driverName, "שמואל");
  assert.equal(p.feasible, false);
  assert.ok(p.problems.some((x: string) => x.includes("2 משטחים, ובמשאית 1") && x.includes("עם נגרר ייכנס")), JSON.stringify(p.problems));
  assert.equal((await bot(key, "trailer", "", { date: DAY, truck: deviceId, on: true })).status, 200);
  day = (await bot(key, "day", `date=${DAY}`)).body;
  p = day.plans[0];
  assert.ok(p.problems.some((x: string) => x.includes("לקוח ב") && x.includes("עגלה בלבד")), "no trailer at a pallet-jack site");
  assert.equal((await bot(key, "trailer", "", { date: DAY, truck: deviceId, on: false })).status, 200);
  await raw(`update driver_devices set capacity_pallets = 15 where id = $1`, [deviceId]);
  await raw(`update truck_day_plans set stale = false where device_id = $1 and day = $2::date`, [deviceId, DAY]);
  assert.equal((await bot(key, "stop-note", "", { date: DAY, truck: deviceId, key: "a", text: "לפרוק ברמפה האחורית" })).status, 200);
  day = (await bot(key, "day", `date=${DAY}`)).body;
  assert.equal(day.plans[0].feasible, true, JSON.stringify(day.plans[0].problems));
  assert.equal(day.plans[0].stops[0].stopNote, "לפרוק ברמפה האחורית");
  // LOGIX 0ב (הבעלים 19.11): אדם מאשר סידור. לבוט אין פעולת אישור בכלל, באף מפתח
  r = await bot(key, "approve", "", { date: DAY, truck: deviceId });
  assert.equal(r.status, 404, JSON.stringify(r.body));
  assert.equal(must(await api.dayPlanView({ day: DAY } as never)).plans[0]!.status, "draft", "the bot's call changed nothing");
  must(await api.approveDayPlan({ day: DAY, deviceId } as never));
  const screen = must(await api.dayPlanView({ day: DAY } as never));
  assert.equal(screen.plans[0]!.status, "approved");
  assert.equal(screen.plans[0]!.approvedBy, "מנהלת");
  const log = must(await api.deliveryActionsView({ day: DAY, actor: "bot", writesOnly: true } as never));
  for (const action of ["assignTrucks", "setDriverName", "setTrailer", "setStopNote"]) assert.ok(log.some((x) => x.action === action), action);
  assert.ok(!log.some((x) => x.action === "approveDayPlan"), "no approval by the bot in the log");
  // אין לבוט: "נמסרה" בלי חתימה
  assert.equal((await bot(key, "deliver", "", { ids: [a.id] })).status, 404);
});

test("phase 2: card fields — the bot fills an empty field, a value that exists becomes a proposal a person approves; equipment shows in missing data", async () => {
  const plantId = await plant();
  const { key } = must(await api.createLogisticsBotKey());
  await issuedNote("לקוח כרטיס", "הרצל 1");
  const cid = crypto.randomUUID();
  await raw(`insert into customers (id, plant_id, name) values ($1, $2, 'לקוח כרטיס')`, [cid, plantId]);
  const loc = crypto.randomUUID();
  await raw(`insert into customer_ship_locations (id, plant_id, customer_id, seq, address, hours) values ($1, $2, $3, 1, 'הרצל 1', 'א-ה 7:00-14:00')`, [loc, plantId, cid]);
  let m = (await bot(key, "missing", `date=${DAY}`)).body;
  assert.ok(m.gaps.some((g: any) => g.field === "unloadEquipment" && g.placeId === loc));
  const r = (await bot(key, "card", "", { placeId: loc, fields: { unloadEquipment: "forklift", hours: "א-ה 6:30-12:00" }, reason: "מהקבוצה" })).body;
  assert.deepEqual(r.updated, ["unloadEquipment"]);
  assert.deepEqual(r.proposed, ["hours"]);
  let row = (await raw(`select unload_equipment, hours from customer_ship_locations where id = $1`, [loc]))[0] as any;
  assert.equal(row.unload_equipment, "forklift");
  assert.equal(row.hours, "א-ה 7:00-14:00", "an existing value waits for a person");
  const props = must(await api.cardProposalsView());
  assert.equal(props.length, 1);
  assert.equal((await bot(key, "card", "", { placeId: loc, fields: { unloadEquipment: "bogus" } })).status, 400);
  must(await api.decideCardProposal({ id: props[0]!.id, approve: true } as never));
  row = (await raw(`select hours from customer_ship_locations where id = $1`, [loc]))[0] as any;
  assert.equal(row.hours, "א-ה 6:30-12:00");
  m = (await bot(key, "missing", `date=${DAY}`)).body;
  assert.ok(!m.gaps.some((g: any) => g.field === "unloadEquipment" && g.placeId === loc));
  assert.equal(m.pendingProposals.length, 0);
});

test("phase 2: loaded per pallet from the warehouse screen or the bot, complaints count in the report, an agent phone is filled once by the bot", async () => {
  const plantId = await plant();
  const { key } = must(await api.createLogisticsBotKey());
  must(await api.addDriverDevice({ name: "משאית 1" } as never));
  const deviceId = must(await api.dayPlanView({ day: DAY } as never)).devices[0]!.id;
  const a = await issuedNote("לקוח א", "הרצל 1");
  must(await api.assignTrucks({ day: DAY, ids: [a.id], deviceId } as never));
  await raw(`insert into truck_day_plans (plant_id, device_id, day, stops) values ($4, $2, $3::date, $1::jsonb) on conflict (device_id, day) do update set stops = excluded.stops`, [JSON.stringify([{ key: "a", customer: "לקוח א", address: "x", lat: 32, lng: 34.8, eta: "", estimated: true, hours: "", minutes: 20, warnings: [], docNos: [], noteIds: [a.id], pallets: 1, margin: null, blocked: false, skipped: false }]), deviceId, DAY, plantId]);
  const pallet = ((await raw(`select w.wo_no from delivery_pallets p join work_orders w on w.id = p.wo_id where p.delivery_id = $1`, [a.id]))[0] as any).wo_no as string;
  assert.equal((await bot(key, "loaded", "", { date: DAY, truck: deviceId, pallets: [pallet] })).body.changed, 1);
  let v = must(await api.dayPlanView({ day: DAY } as never));
  assert.deepEqual(v.loadedPallets, [pallet]);
  assert.deepEqual(v.checks.find((c) => c.deviceId === deviceId)!.loaded, { done: 1, total: 1 });
  must(await api.setLoaded({ day: DAY, deviceId, stopKey: "a", loaded: false } as never));
  v = must(await api.dayPlanView({ day: DAY } as never));
  assert.deepEqual(v.loadedPallets, []);
  assert.equal((await bot(key, "complaint", "", { date: DAY, customer: "לקוח א", text: "הגיע באיחור" })).status, 200);
  must(await api.addComplaint({ day: DAY, customer: "לקוח ב", text: "קרטון פגום" } as never));
  const s = must(await api.deliveriesSummaryView({ day: DAY } as never));
  assert.equal(s.customerComplaints.length, 2);
  // סוכן: הבוט ממלא כשריק, ולא משנה אחר כך
  const uid = `ag-${crypto.randomUUID().slice(0, 6)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'סוכן', $2, true)`, [uid, `${uid}@x.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role) values ($1, $2, 'יוסי סוכן', 'manager')`, [uid, plantId]);
  assert.equal((await bot(key, "agent-phone", "", { agent: "יוסי סוכן", phone: "050-1234567" })).status, 200);
  assert.equal((await bot(key, "agent-phone", "", { agent: "יוסי סוכן", phone: "050-0000000" })).status, 400);
  must(await api.setAgentPhone({ agent: "יוסי סוכן", phone: "052-7654321" } as never));
  assert.equal(((await raw(`select phone from members where user_id = $1`, [uid]))[0] as any).phone, "052-7654321");
  // כרטיס העובד (הבעלים 14.12.2026): הטלפון נשמר לפי העובד — גם כשלשני עובדים אותו שם — והכרטיס מראה את הטלפון ואת מספר הלקוחות שלו
  const twin = `ag-${crypto.randomUUID().slice(0, 6)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'סוכן', $2, true)`, [twin, `${twin}@x.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role) values ($1, $2, 'יוסי סוכן', 'manager')`, [twin, plantId]);
  await raw(`insert into customers (id, plant_id, name, agent_user_id) values ($1, $2, 'לקוח של הסוכן', $3)`, [crypto.randomUUID(), plantId, twin]);
  must(await api.setAgentPhone({ userId: twin, agent: "", phone: "058-0000013" } as never));
  const phones = await raw(`select user_id, phone from members where user_id in ($1, $2)`, [uid, twin]);
  assert.deepEqual(Object.fromEntries(phones.map((r: any) => [r.user_id, r.phone])), { [uid]: "052-7654321", [twin]: "058-0000013" }, "the other one with the same name is untouched");
  const card = must(await api.listPeople()).people.find((x) => x.userId === twin)!;
  assert.equal(card.phone, "058-0000013");
  assert.equal(card.agentCustomers, 1);
  assert.equal(must(await api.listPeople()).people.find((x) => x.userId === uid)!.agentCustomers, 0);
  assert.ok(!(await api.setAgentPhone({ userId: "nobody", agent: "", phone: "050-1" } as never)).ok, "not of this plant");
});

test("phase 3: changes since — issued, delivered, not delivered, a person's change to the plan; the cursor moves on; the screen sees the same", async () => {
  await plant();
  const { key } = must(await api.createLogisticsBotKey());
  const { pairCode } = must(await api.addDriverDevice({ name: "משאית שינויים" } as never));
  const pair = (await (await handleDriverApp(new Request("http://x/api/driver/pair", { method: "POST", body: JSON.stringify({ code: pairCode }) }), "pair")).json()) as any;
  const deviceId = must(await api.dayPlanView({ day: DAY } as never)).devices[0]!.id;
  const start = new Date(Date.now() - 1000).toISOString();
  const a = await issuedNote("לקוח א", "הרצל 1");
  const b = await issuedNote("לקוח ב", "ויצמן 2");
  must(await api.assignTrucks({ day: DAY, ids: [a.id], deviceId } as never));
  await handleDriverApp(new Request("http://x/api/driver/sign", { method: "POST", headers: { authorization: `Bearer ${pair.token}` }, body: JSON.stringify({ query: a.code, signer: "דנה", png: "iVBORw0KGgo=", at: new Date().toISOString(), method: "qr" }) }), "sign");
  await handleDriverApp(new Request("http://x/api/driver/missed", { method: "POST", headers: { authorization: `Bearer ${pair.token}` }, body: JSON.stringify({ query: b.code, reason: "המקום סגור", at: new Date().toISOString() }) }), "missed");
  const r = (await bot(key, "changes", `since=${encodeURIComponent(start)}`)).body;
  assert.ok(r.ok);
  const types = r.events.map((e: any) => e.type);
  assert.ok(types.includes("note.issued"));
  assert.ok(types.includes("stop.delivered"));
  assert.ok(types.includes("stop.not_delivered"));
  assert.ok(types.includes("user.action"), "a person changed the plan");
  assert.ok(types.includes("job.ready"), "pallets reached waiting to ship");
  assert.equal(r.events.find((e: any) => e.type === "stop.not_delivered").detail, "המקום סגור");
  const again = (await bot(key, "changes", `since=${encodeURIComponent(r.next)}`)).body;
  assert.equal(again.events.length, 0, "nothing new after the cursor");
  const screen = must(await api.deliveriesChangesView({ day: DAY } as never));
  assert.ok(screen.events.some((e) => e.type === "stop.delivered"));
});

test("QA 17.11: no money for the bot, an empty customer name is 404, a bad date is 400, an unknown Hashavshevet id is 404, the action log is readable", async () => {
  const plantId = await plant();
  const { key } = must(await api.createLogisticsBotKey());
  await raw(`insert into customers (id, plant_id, name, customer_no) values ($1, $2, 'לקוח בלי מספר', '')`, [crypto.randomUUID(), plantId]);
  assert.equal((await bot(key, "customer", "")).status, 404);
  assert.equal((await bot(key, "customer", "name=")).status, 404);
  assert.equal((await bot(key, "job", "")).status, 404);
  assert.equal((await bot(key, "day", "date=not-a-date")).status, 400);
  assert.equal((await bot(key, "day", "date=17-11-2026")).status, 400);
  assert.equal((await bot(key, "day", `date=${DAY}`)).status, 200);
  assert.equal((await bot(key, "driver", "", { date: "17/11/2026", truck: "x", name: "a" })).status, 400);
  assert.equal((await bot(key, "hash/answer", "id=nope")).status, 404);
  const { stripMoney } = await import("@/lib/mes/logistics-bot.server");
  const clean = stripMoney({ group: "orders", sums: [{ currency: "₪", net: 1, total: 2 }], docs: [{ id: 1, number: 7, net: 10, total: 11.7, accountName: "x", qty: 5, lines: [{ price: 3, lineTotal: 9, qty: 3 }] }] }) as any;
  assert.equal(clean.sums, undefined);
  assert.deepEqual(clean.docs[0], { id: 1, number: 7, accountName: "x", qty: 5, lines: [{ qty: 3 }] });
  await bot(key, "feedback", "", { kind: "daily", text: "בדיקה" });
  const log = (await bot(key, "actions", `date=${DAY}&actor=bot`)).body;
  assert.ok(log.ok);
  assert.ok(log.actions.some((a: any) => a.action === "feedback" && a.actorName === "בוט לוגיסטיקה"));
});

test("vehicles 18.11: the owner's setup moves Shmuel's draft to the ISUZU, adds the Ducato, hides מוטי; a phone drives its vehicle; another phone for a day; hidden and phone cards are off the board", async () => {
  const plantId = await plant();
  const mk = async (name: string) => must(await api.addDriverDevice({ name } as never)).pairCode;
  const pairOf = async (code: string) => ((await (await handleDriverApp(new Request("http://x/api/driver/pair", { method: "POST", body: JSON.stringify({ code }) }), "pair")).json()) as any).token as string;
  await mk("ISUZU");
  const shmuel = await pairOf(await mk("שמואל"));
  const tom = await pairOf(await mk("the owner"));
  await mk("מוטי");
  const id = async (name: string) => ((await raw(`select id from driver_devices where plant_id = $1 and name = $2`, [plantId, name]))[0] as any)?.id as string;
  const s = await id("שמואל");
  const a = await issuedNote("לקוח מחר", "הרצל 1");
  must(await api.assignTrucks({ day: DAY, ids: [a.id], deviceId: s } as never));
  await raw(`insert into truck_day_plans (plant_id, device_id, day, stops, status, approved_at) values ($4, $2, $3::date, $1::jsonb, 'approved', now()) on conflict (device_id, day) do update set stops = excluded.stops, status = 'approved', approved_at = now()`, [JSON.stringify([{ key: "a", customer: "לקוח מחר", address: "x", lat: 32, lng: 34.8, eta: "", estimated: true, hours: "", minutes: 20, warnings: [], docNos: [], noteIds: [a.id], pallets: 1, margin: null, blocked: false, skipped: false }]), s, DAY, plantId]);
  // ההגדרה של הבעלים — אותו קוד שרץ בייצור
  const fs = await import("node:fs");
  const sqlText = fs.readFileSync("migrations/0236_vehicles.sql", "utf8");
  await raw(sqlText.slice(sqlText.indexOf("do $$")));
  const isuzu = await id("משאית 1 – ISUZU");
  assert.ok(isuzu, "renamed");
  const row = (await raw(`select capacity_pallets, trailer_pallets, default_phone_id, kind from driver_devices where id = $1`, [isuzu]))[0] as any;
  assert.deepEqual([row.capacity_pallets, row.trailer_pallets, row.default_phone_id, row.kind], [15, 6, s, "vehicle"]);
  assert.equal(((await raw(`select kind from driver_devices where id = $1`, [s]))[0] as any).kind, "phone");
  assert.equal(((await raw(`select active from driver_devices where name = 'מוטי' and plant_id = $1`, [plantId]))[0] as any).active, false);
  const ducato = (await raw(`select capacity_pallets, trailer_pallets from driver_devices where name = 'דוקאטו' and plant_id = $1`, [plantId]))[0] as any;
  assert.deepEqual([ducato.capacity_pallets, ducato.trailer_pallets], [6, 0]);
  const board = must(await api.dayPlanView({ day: DAY } as never));
  assert.deepEqual(board.devices.map((d) => d.name).sort(), ["דוקאטו", "משאית 1 – ISUZU"].sort(), "only vehicles on the board");
  assert.equal(board.notes.find((n) => n.id === a.id)?.deviceId, isuzu, "the draft moved with its note");
  assert.equal(board.plans.find((p) => p.deviceId === isuzu)?.stops.length, 1);
  // שמואל פותח את האפליקציה: הסידור של הרכב
  const call = async (token: string) => (await (await handleDriverApp(new Request("http://x/api/driver/plan", { method: "POST", headers: { authorization: `Bearer ${token}` }, body: "{}" }), "plan")).json()) as any;
  assert.equal((await call(shmuel)).stops.length, 1);
  assert.equal((await call(tom)).stops.length, 0);
  // היום הבעלים נוהג במשאית 1
  must(await api.setVehiclePhone({ day: DAY, deviceId: isuzu, phoneId: await id("the owner") } as never));
  assert.equal((await call(tom)).stops.length, 1);
  assert.equal((await call(shmuel)).stops.length, 0, "one phone per vehicle that day");
  // רכב חדש מהמסך, והסתרה
  const { id: v2 } = must(await api.saveVehicle({ name: "משאית 3", plate: "12-345-67", capacity: 10, trailer: 0 } as never));
  assert.ok(must(await api.dayPlanView({ day: DAY } as never)).devices.some((d) => d.id === v2));
  must(await api.setDeviceActive({ id: v2, active: false } as never));
  assert.ok(!must(await api.dayPlanView({ day: DAY } as never)).devices.some((d) => d.id === v2));
});

test("18.11: the bot adds a delivery place to a customer card (by name or customer number), the same address twice is one place, and changing an address is a proposal", async () => {
  const plantId = await plant();
  const { key } = must(await api.createLogisticsBotKey());
  const cid = crypto.randomUUID();
  await raw(`insert into customers (id, plant_id, name, customer_no) values ($1, $2, 'לקוח ב בדיקה', '10194')`, [cid, plantId]);
  await raw(`insert into customer_ship_locations (id, plant_id, customer_id, seq, address) values ($1, $2, $3, 1, 'חולון')`, [crypto.randomUUID(), plantId, cid]);
  const r = await bot(key, "card-place", "", { customer: "10194", address: "החקלאים 112, תלמי יחיאל", label: "א.נ.ר קייטרינג בראנץ'", contact: "דנה", receivingHours: "א-ה 7:00-14:00", reason: "עבודות בראנץ'" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.existed, false);
  const again = await bot(key, "card-place", "", { customer: "לקוח ב בדיקה", address: "  החקלאים 112,  תלמי יחיאל " });
  assert.equal(again.body.placeId, r.body.placeId, "same address, same place");
  assert.equal(again.body.existed, true);
  const card = (await bot(key, "customer", "name=10194")).body;
  assert.equal(card.places.length, 2);
  assert.equal(card.places[1].label, "א.נ.ר קייטרינג בראנץ'");
  const ch = (await bot(key, "card", "", { placeId: r.body.placeId, fields: { address: "החקלאים 114, תלמי יחיאל" }, reason: "טעות במספר" })).body;
  assert.deepEqual(ch.proposed, ["address"]);
  assert.equal(((await raw(`select address from customer_ship_locations where id = $1`, [r.body.placeId]))[0] as any).address, "החקלאים 112, תלמי יחיאל");
  assert.equal((await bot(key, "card-place", "", { customer: "אין כזה", address: "x" })).status, 400);
  const log = must(await api.deliveryActionsView({ day: DAY, actor: "bot", writesOnly: true } as never));
  assert.ok(log.some((a) => a.action === "addCardPlace"));
});

test("LOGIX 0b (the owner 19.11): no bot key, in any scope, approves or unapproves a day plan; the approval itself refuses a bot", async () => {
  const plantId = await plant();
  const { key } = must(await api.createLogisticsBotKey());
  must(await api.addDriverDevice({ name: "משאית 1" } as never));
  const deviceId = must(await api.dayPlanView({ day: DAY } as never)).devices[0]!.id;
  await raw(`insert into truck_day_plans (plant_id, device_id, day, status, stops) values ($1, $2, $3::date, 'draft', '[]'::jsonb)`, [plantId, deviceId, DAY]);
  const all = ["read", "feedback", "plan", "load", "notes", "cards", "propose", "approve", "admin"];
  await raw(`update logistics_bot set scopes = $1::jsonb where plant_id = $2`, [JSON.stringify(all), plantId]);
  for (const approve of [true, false]) {
    const r = await bot(key, "approve", "", { date: DAY, truck: deviceId, approve });
    assert.equal(r.status, 404, JSON.stringify(r.body));
  }
  const { approveDayPlanCore, approveDayPlanInput } = await import("@/lib/mes/api/truck-plan");
  const { botActor } = await import("@/lib/mes/delivery-actions.server");
  await assert.rejects(() => approveDayPlanCore(botActor(plantId), approveDayPlanInput({ day: DAY, deviceId, approve: true })), /אדם/);
  await assert.rejects(() => approveDayPlanCore(botActor(plantId), approveDayPlanInput({ day: DAY, deviceId, approve: false })), /אדם/);
  assert.equal(((await raw(`select status from truck_day_plans where device_id = $1 and day = $2::date`, [deviceId, DAY]))[0] as any).status, "draft");
});

test("LOGIX 0b (the owner 19.11): the bot's decision on a driver's route request is only a recommendation; the approved plan and the request stay as they were until a person decides", async () => {
  const plantId = await plant();
  const { key } = must(await api.createLogisticsBotKey());
  must(await api.addDriverDevice({ name: "משאית 1" } as never));
  const deviceId = must(await api.dayPlanView({ day: DAY } as never)).devices[0]!.id;
  const stop = (k: string) => ({ key: k, customer: `לקוח ${k}`, address: "x", lat: 32, lng: 34.8, eta: "", estimated: true, hours: "", minutes: 20, warnings: [], docNos: [], noteIds: [], pallets: 1, margin: null, blocked: false, skipped: false });
  await raw(`insert into truck_day_plans (plant_id, device_id, day, status, stops, approved_at, approved_by_name) values ($1, $2, $3::date, 'approved', $4::jsonb, now(), 'מנהלת')`, [plantId, deviceId, DAY, JSON.stringify([stop("a"), stop("b")])]);
  const task = crypto.randomUUID();
  await raw(`insert into tasks (id, plant_id, title, description, status, priority, assignee_role, start_date, kind) values ($1, $2, 'בקשת נהג', 'הנהג ביקש', 'todo', 'normal', 'owner', $3::date, 'route_request')`, [task, plantId, DAY]);
  const id = crypto.randomUUID();
  await raw(`insert into route_requests (id, plant_id, device_id, day, kind, keys, before_keys, task_id) values ($1, $2, $3, $4::date, 'order', '["b","a"]'::jsonb, '["a","b"]'::jsonb, $5)`, [id, plantId, deviceId, DAY, task]);
  // Audit rejection must roll back the entire proposal. A taskless request
  // cannot return success or create a proposal audit event.
  await raw(`update route_requests set task_id = null where id = $1`, [id]);
  const noTask = await bot(key, "request-decision", "", { id, approve: true });
  assert.notEqual(noTask.status, 200);
  await raw(`update route_requests set task_id = $1 where id = $2`, [task, id]);
  const countEvents = async () => Number(((await raw(`select count(*)::int as n from delivery_actions where plant_id = $1 and action = 'proposeRouteRequest' and input->>'id' = $2`, [plantId, id]))[0] as { n: number }).n);
  assert.equal(await countEvents(), 0);
  await raw(`alter table delivery_actions add constraint test_reject_propose check (action <> 'proposeRouteRequest') not valid`);
  try {
    assert.notEqual((await bot(key, "request-decision", "", { id, approve: true })).status, 200);
    assert.equal(((await raw(`select description from tasks where id = $1`, [task]))[0] as { description: string }).description, "הנהג ביקש");
  } finally {
    await raw(`alter table delivery_actions drop constraint test_reject_propose`);
  }
  // Two distinct bot identities contend on the same route request.
  // This checks database locking and actor-independent idempotency.
  const { decideRouteRequestCore } = await import("@/lib/mes/api/dispatch");
  const { botActor } = await import("@/lib/mes/delivery-actions.server");
  const actors = ["bot:worker-a", "bot:worker-b"].map((userId) => ({
    ...botActor(plantId), userId,
  }));
  const requests = await Promise.all(actors.map((actor) => decideRouteRequestCore(actor, { id, approve: true })));
  for (const r of requests) assert.deepEqual(r, { proposed: true });
  assert.equal(await countEvents(), 1, "two bot identities must share one recommendation");
  const actorRows = await raw(`select actor_id from delivery_actions where plant_id = $1 and action = 'proposeRouteRequest' and input->>'id' = $2`, [plantId, id]);
  assert.equal(actorRows.length, 1, "one audit record across bot identities");
  assert.ok(actors.some((actor) => actor.userId === (actorRows[0] as { actor_id: string }).actor_id));
  assert.equal((await bot(key, "request-decision", "", { id, approve: true })).status, 200, "a third identity can retry safely");
  assert.equal(await countEvents(), 1);
  const originalDescription = ((await raw(`select description from tasks where id = $1`, [task]))[0] as { description: string }).description;
  // A retry must not report success when the office recommendation was removed.
  await raw(`update tasks set description = 'הנהג ביקש' where id = $1`, [task]);
  const erased = await bot(key, "request-decision", "", { id, approve: true });
  assert.notEqual(erased.status, 200, "deleted recommendation must fail closed");
  assert.equal(await countEvents(), 1, "deleted text must not create another audit event");
  await raw(`update tasks set description = $1 where id = $2`, [originalDescription, task]);
  // Reassigning the request to a different office task also invalidates retries.
  const replacementTask = crypto.randomUUID();
  await raw(`insert into tasks (id, plant_id, title, description, status, priority, assignee_role, start_date, kind) values ($1, $2, 'בקשת נהג חלופית', 'ללא המלצה', 'todo', 'normal', 'owner', $3::date, 'route_request')`, [replacementTask, plantId, DAY]);
  await raw(`update route_requests set task_id = $1 where id = $2`, [replacementTask, id]);
  const moved = await bot(key, "request-decision", "", { id, approve: true });
  assert.notEqual(moved.status, 200, "changed office task must fail closed");
  assert.equal(await countEvents(), 1, "reassigned task must not create another audit event");
  await raw(`update route_requests set task_id = $1 where id = $2`, [task, id]);
  assert.equal((await bot(key, "request-decision", "", { id, approve: true })).status, 200, "restored visible recommendation permits idempotent retry");
  assert.equal(await countEvents(), 1);
  const plan = (await raw(`select status, stops from truck_day_plans where device_id = $1 and day = $2::date`, [deviceId, DAY]))[0] as any;
  assert.equal(plan.status, "approved");
  assert.deepEqual(plan.stops.map((s: any) => s.key), ["a", "b"], "the order did not change");
  const req = (await raw(`select status from route_requests where id = $1`, [id]))[0] as any;
  assert.equal(req.status, "pending", "a person still decides");
  const t = (await raw(`select status, description from tasks where id = $1`, [task]))[0] as any;
  assert.equal(t.status, "todo");
  assert.equal(t.description.split("הבוט ממליץ: לאשר").length - 1, 1);

  // Recreate the exact legacy audit format with the old producer's default ids=[].
  // Even matching task text cannot establish which task originally received the recommendation.
  await raw(`delete from delivery_actions where plant_id = $1 and action = 'proposeRouteRequest' and input->>'id' = $2`, [plantId, id]);
  const { logUserAction } = await import("@/lib/mes/delivery-actions.server");
  await logUserAction(await getSql(), botActor(plantId), "proposeRouteRequest", { id, approve: true });
  await raw(`update tasks set description = $1 where id = $2`, [originalDescription, replacementTask]);
  for (const currentTask of [task, replacementTask]) {
    await raw(`update route_requests set task_id = $1 where id = $2`, [currentTask, id]);
    const legacy = await bot(key, "request-decision", "", { id, approve: true });
    assert.notEqual(legacy.status, 200);
    assert.match(legacy.body.error, /לא ניתן לאמת את משימת המקור/);
    assert.equal(await countEvents(), 1);
    const row = (await raw(`select description from tasks where id = $1`, [currentTask]))[0] as { description: string };
    assert.equal(row.description, originalDescription);
  }
  await raw(`update route_requests set task_id = $1 where id = $2`, [task, id]);
  // אדם מחליט: עכשיו הסדר משתנה
  const [human, competing] = await Promise.all([api.decideRouteRequest({ id, approve: true } as never), bot(key, "request-decision", "", { id, approve: false })]);
  must(human);
  assert.equal(await countEvents(), competing.status === 200 ? 2 : 1);
  const afterDecision = await bot(key, "request-decision", "", { id, approve: false });
  assert.notEqual(afterDecision.status, 200);
  assert.equal(((await raw(`select status from route_requests where id = $1`, [id]))[0] as any).status, "approved");
});
