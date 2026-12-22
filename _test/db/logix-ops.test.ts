// LOGIX שלב 2 (audit/LOGIX-plan-for-GPT.md, צעד ה): תאריך מבוקש / מובטח, תור הצעות, פיד חריגים, קיבולת ליום — מאחורי המודול logix_ops.
// החלטת בעלים 9: הסוכן מבקש, הבוט רושם הצעה, רק אדם מאשר כמובטח. הבוט אף פעם לא מאשר ולא קובע מובטח.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { handleLogisticsBot } from "@/lib/mes/logistics-bot.server";
import { botActor } from "@/lib/mes/delivery-actions.server";
import { decideInput, decideProposalCore, promisedInput, setPromisedCore } from "@/lib/mes/logix-ops.server";
import { addDaysYmd, israelYmd } from "@/lib/mes/rules/dates";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const TODAY = israelYmd();
const TOMORROW = addDaysYmd(TODAY, 1);
const IN_3 = addDaysYmd(TODAY, 3);

async function plant(on: boolean) {
  const uid = `lx-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהלת משלוחים", `${uid}@x.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל LOGIX" }));
  const plantId = ((await raw(`select plant_id from members where user_id = $1`, [uid]))[0] as any).plant_id as string;
  if (on) await raw(`insert into plant_modules (plant_id, module_id, enabled, updated_by_name) values ($1, 'logix_ops', true, 'בדיקה')`, [plantId]);
  return plantId;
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
async function job(customer: string, where: "ship" | "production") {
  const jobNo = freshJobNo(810000, 60000);
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer, itemCode: `LX-${jobNo}`, description: "קופסה", qty: 100, dueDate: TOMORROW } as never));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 100, gross: 100 } as never));
  must(await api.saveRoute({ woId, centers: ["pack", "ship"] } as never));
  must(await api.releaseWork([woId] as never));
  if (where === "ship") {
    const plantId = ((await raw(`select plant_id from work_orders where id = $1`, [woId]))[0] as any).plant_id as string;
    must(await api.startSetup({ woId, machineId: `${plantId}-pack` } as never));
    must(await api.startRun(woId as never));
    must(await createPallet({ woId, qty: 100, print: false } as never));
  }
  await raw(`update orders set due_date = $2::date where id = $1`, [orderId, TOMORROW]);
  return { orderId, jobNo };
}

const bot = async (key: string, action: string, query = "", body?: object) => {
  const res = await handleLogisticsBot(
    new Request(`http://x/api/bot/${action}${query ? `?${query}` : ""}`, { method: body ? "POST" : "GET", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) }),
    action,
  );
  return { status: res.status, body: (await res.json()) as any };
};
const promisedRow = async (orderId: string) => (await raw(`select requested::text as requested, proposed::text as proposed, promised::text as promised, status, source from promised_dates where order_id = $1 and part = 1`, [orderId]))[0] as any;

test("switch off: nothing new shows or answers — no week fields, no panel, no bot endpoints", async () => {
  await plant(false);
  must(await api.addDriverDevice({ name: "משאית" } as never));
  const j = await job("לקוח כבוי", "production");
  const view = must(await api.weekPlanView({ from: TODAY } as never));
  assert.equal(view.logix, false);
  assert.ok(view.jobs.every((x) => x.promise === undefined));
  assert.ok(view.days.every((d) => d.trucks.every((t) => t.load === undefined)));
  assert.equal((await api.logixExceptionsView({ includeAcked: false } as never)).ok, false);
  assert.equal((await api.proposeLogix({ kind: "promise", orderId: j.orderId, date: IN_3 } as never)).ok, false);
  assert.equal((await api.setPromisedDate({ orderId: j.orderId, date: IN_3 } as never)).ok, false);
  const { key } = must(await api.createLogisticsBotKey());
  assert.equal((await api.setLogisticsBotLogixScopes({ on: true } as never)).ok, false, "no scopes while the module is off");
  assert.equal((await bot(key, "propose", "", { job: j.jobNo, date: IN_3 })).status, 403);
  assert.equal((await bot(key, "exceptions")).status, 403);
});

test("a person: requested date, a proposal from the agent, approval makes it promised; changing a promise needs a reason; the log keeps before/after", async () => {
  await plant(true);
  must(await api.addDriverDevice({ name: "משאית" } as never));
  const j = await job("לקוח תאריכים", "production");
  must(await api.setRequestedDate({ orderId: j.orderId, date: IN_3 } as never));
  const { id } = must(await api.proposeLogix({ kind: "promise", orderId: j.orderId, date: IN_3, source: "agent" } as never));
  let row = await promisedRow(j.orderId);
  assert.equal(row.requested, IN_3);
  assert.equal(row.proposed, IN_3);
  assert.equal(row.promised, null, "a proposal is not a promise");
  assert.equal(row.status, "proposed");
  let view = must(await api.weekPlanView({ from: TODAY } as never));
  assert.equal(view.logix, true);
  const wj = view.jobs.find((x) => x.orderId === j.orderId)!;
  assert.equal(wj.promise?.proposalId, id);
  assert.equal(wj.promise?.promised, "");
  const props = must(await api.logixProposalsView());
  assert.equal(props.open.length, 1);
  assert.equal(props.open[0]!.jobNo, j.jobNo);
  must(await api.decideLogixProposal({ id, approve: true, reason: "" } as never));
  row = await promisedRow(j.orderId);
  assert.equal(row.promised, IN_3);
  assert.equal(row.status, "promised");
  assert.equal(row.source, "agent");
  assert.equal((await api.decideLogixProposal({ id, approve: true } as never)).ok, false, "decided once");
  // שינוי מובטח: רק עם סיבה
  const later = addDaysYmd(TODAY, 5);
  const noReason = await api.setPromisedDate({ orderId: j.orderId, date: later } as never);
  assert.ok(!noReason.ok && noReason.error.includes("סיבה"));
  must(await api.setPromisedDate({ orderId: j.orderId, date: later, reason: "הלקוח ביקש לדחות" } as never));
  assert.equal((await promisedRow(j.orderId)).promised, later);
  const log = (await raw(`select action, before, after, reason from delivery_actions where action = 'setPromisedDate' order by at desc limit 1`))[0] as any;
  assert.equal(log.before.promised, IN_3);
  assert.equal(log.after.promised, later);
  assert.equal(log.reason, "הלקוח ביקש לדחות");
  view = must(await api.weekPlanView({ from: TODAY } as never));
  assert.equal(view.jobs.find((x) => x.orderId === j.orderId)!.promise?.promised, later);
  // דחייה של הצעה חדשה משאירה את המובטח
  const second = must(await api.proposeLogix({ kind: "promise", orderId: j.orderId, date: IN_3 } as never));
  must(await api.decideLogixProposal({ id: second.id, approve: false, reason: "לא מתאים" } as never));
  row = await promisedRow(j.orderId);
  assert.equal(row.promised, later);
  assert.equal(row.status, "promised");
});

test("the bot only proposes: no approve / decide / promise endpoint for any key, and the cores refuse a bot; a person approves", async () => {
  const plantId = await plant(true);
  must(await api.addDriverDevice({ name: "משאית" } as never));
  const j = await job("לקוח בוט", "production");
  const { key } = must(await api.createLogisticsBotKey());
  assert.equal((await bot(key, "propose", "", { job: j.jobNo, date: IN_3 })).status, 403, "no propose scope until the owner gives it");
  const scopes = must(await api.setLogisticsBotLogixScopes({ on: true } as never));
  assert.ok(scopes.includes("propose") && scopes.includes("exceptions"));
  const r = await bot(key, "propose", "", { job: j.jobNo, date: IN_3, text: "הסוכן ביקש ליום הזה" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const pid = r.body.id as string;
  assert.equal((await promisedRow(j.orderId)).promised, null);
  assert.equal((await promisedRow(j.orderId)).source, "bot");
  // כל מפתח, כל scope, שני הערכים: אין נקודה שמחליטה
  await raw(`update logistics_bot set scopes = $2::jsonb where plant_id = $1`, [plantId, JSON.stringify(["read", "feedback", "plan", "load", "cards", "notes", "complaints", "propose", "exceptions"])]);
  for (const action of ["approve", "decide", "promise", "proposals/decide", "proposals/approve", "promised", "set-promised"]) {
    for (const approve of [true, false]) {
      const x = await bot(key, action, "", { id: pid, approve, job: j.jobNo, date: IN_3 });
      assert.equal(x.status, 404, `${action} ${approve}: ${JSON.stringify(x.body)}`);
    }
  }
  assert.equal((await bot(key, "propose", "", { kind: "promise", job: j.jobNo, date: IN_3, approve: true, status: "promised" })).status, 200);
  assert.equal((await promisedRow(j.orderId)).promised, null, "extra fields never promise");
  await assert.rejects(decideProposalCore(botActor(plantId), decideInput({ id: pid, approve: true })), /רק אדם/);
  await assert.rejects(decideProposalCore(botActor(plantId), decideInput({ id: pid, approve: false })), /רק אדם/);
  await assert.rejects(setPromisedCore(botActor(plantId), promisedInput({ orderId: j.orderId, date: IN_3 })), /רק אדם/);
  assert.equal((await promisedRow(j.orderId)).promised, null);
  const open = (await bot(key, "proposals")).body;
  assert.equal(open.proposals.length, 1, "a new proposal on the same subject replaces the open one");
  assert.equal(open.proposals[0].proposedKind, "bot");
  // אדם מאשר
  must(await api.decideLogixProposal({ id: open.proposals[0].id, approve: true } as never));
  assert.equal((await promisedRow(j.orderId)).promised, IN_3);
  const log = (await raw(`select actor_kind, action from delivery_actions where plant_id = $1 and action in ('proposePromise', 'decideProposal') order by at`, [plantId])) as any[];
  assert.ok(log.some((x) => x.actor_kind === "bot" && x.action === "proposePromise"));
  assert.ok(log.filter((x) => x.action === "decideProposal").every((x) => x.actor_kind === "user"), "only a person decided");
  // הסרת ה־scope
  must(await api.setLogisticsBotLogixScopes({ on: false } as never));
  assert.equal((await bot(key, "propose", "", { job: j.jobNo, date: IN_3 })).status, 403);
});

test("exceptions from existing data: promise passed, planned not ready, a note on two days, a truck over capacity; ack hides, fixed resolves; the week shows the load", async () => {
  const plantId = await plant(true);
  must(await api.addDriverDevice({ name: "משאית קטנה" } as never));
  const deviceId = must(await api.weekPlanView({ from: TODAY } as never)).devices[0]!.id;
  must(await api.setTruckCapacity({ deviceId, capacity: 1, trailer: 0 } as never));
  // מובטח שעבר ולא נמסר
  const passed = await job("לקוח מאחר", "production");
  await raw(`insert into promised_dates (plant_id, order_id, part, promised, status, source) values ($1, $2, 1, $3::date, 'promised', 'office')`, [plantId, passed.orderId, addDaysYmd(TODAY, -2)]);
  // משובץ ולא מוכן
  const making = await job("לקוח בייצור", "production");
  must(await api.planJob({ day: TOMORROW, orderId: making.orderId, deviceId } as never));
  // שתי תעודות על משאית של משטח אחד, ואחת מהן גם ביום נוסף
  const ids: string[] = [];
  for (const c of ["לקוח א", "לקוח ב"]) {
    const ready = await job(c, "ship");
    const id = must(await api.createDelivery({ lines: [{ orderId: ready.orderId, qty: 100 }] } as never)).id;
    must(await api.issueDelivery({ id } as never));
    ids.push(id);
  }
  must(await api.assignTrucks({ day: TOMORROW, ids, deviceId } as never));
  await raw(`insert into truck_assignments (plant_id, day, delivery_id, device_id) values ($1, $2::date, $3, $4)`, [plantId, IN_3, ids[0], deviceId]);
  const before = Number(((await raw(`select count(*)::int as n from truck_assignments where plant_id = $1`, [plantId]))[0] as any).n);
  let list = must(await api.logixExceptionsView({ includeAcked: false } as never));
  const kinds = new Set(list.map((e) => e.kind));
  for (const k of ["promise_passed", "planned_not_ready", "note_two_days", "truck_over_capacity"]) assert.ok(kinds.has(k), `${k}: ${JSON.stringify(list.map((e) => e.kind))}`);
  const over = list.find((e) => e.kind === "truck_over_capacity" && (e.details as any).day === TOMORROW)!;
  assert.equal((over.details as any).pallets, 2);
  assert.equal(Number(((await raw(`select count(*)::int as n from truck_assignments where plant_id = $1`, [plantId]))[0] as any).n), before, "read-only pass: nothing else changes");
  // שוב: אותם חריגים, בלי כפילות
  assert.equal(must(await api.logixExceptionsView({ includeAcked: false } as never)).length, list.length);
  // הלוח השבועי: אזהרה בלבד
  const view = must(await api.weekPlanView({ from: TODAY } as never));
  const cell = view.days.find((d) => d.day === TOMORROW)!.trucks[0]!;
  assert.equal(cell.load?.pallets, 2);
  assert.equal(cell.load?.capacity, 1);
  assert.equal(cell.load?.over, true);
  // ראיתי
  must(await api.ackLogixException({ id: over.id } as never));
  list = must(await api.logixExceptionsView({ includeAcked: false } as never));
  assert.ok(!list.some((e) => e.id === over.id));
  assert.ok(must(await api.logixExceptionsView({ includeAcked: true } as never)).some((e) => e.id === over.id && e.ackBy === "מנהלת משלוחים"));
  // תוקן: הפקע כבר לא משובצת -> החריג נסגר
  must(await api.planJob({ day: TOMORROW, orderId: making.orderId, deviceId: "" } as never));
  list = must(await api.logixExceptionsView({ includeAcked: true } as never));
  assert.ok(!list.some((e) => e.kind === "planned_not_ready"));
  // הבוט קורא ומסמן
  const { key } = must(await api.createLogisticsBotKey());
  must(await api.setLogisticsBotLogixScopes({ on: true } as never));
  const b = await bot(key, "exceptions");
  assert.equal(b.status, 200);
  const target = b.body.exceptions.find((e: any) => e.kind === "promise_passed");
  assert.ok(target);
  assert.equal((await bot(key, "exceptions/ack", "", { id: target.id })).status, 200);
  assert.equal((await bot(key, "exceptions/ack", "", { id: target.id })).status, 400, "already acked");
  assert.equal((await bot(key, "exceptions", "", {})).status, 405, "read is GET");
});

test("LOGIX-1: a promise that passed stops being an exception once a note for the order was delivered and signed", async () => {
  const plantId = await plant(true);
  const note = async (customer: string) => {
    const j = await job(customer, "ship");
    const id = must(await api.createDelivery({ lines: [{ orderId: j.orderId, qty: 100 }] } as never)).id;
    must(await api.issueDelivery({ id } as never));
    await raw(`insert into promised_dates (plant_id, order_id, part, promised, status, source) values ($1, $2, 1, $3::date, 'promised', 'office')`, [plantId, j.orderId, addDaysYmd(TODAY, -2)]);
    return { ...j, id };
  };
  const signed = await note("לקוח שקיבל");
  const waiting = await note("לקוח שמחכה");
  const returned = await note("לקוח שהכול חזר");
  const passedFor = async () => new Set(must(await api.logixExceptionsView({ includeAcked: true } as never)).filter((e) => e.kind === "promise_passed").map((e) => (e.details as any).orderId as string));
  assert.deepEqual([...(await passedFor())].sort(), [signed.orderId, waiting.orderId, returned.orderId].sort(), "issued and not delivered: all three are late");
  // חתימה כמו במערכת (dispatch.server / api/delivery): status shipped יחד עם pod_name
  await raw(`update deliveries set status = 'shipped', pod_name = 'ישראל ישראלי', pod_signed_at = now(), shipped_at = now() where id = any($1::text[])`, [[signed.id, returned.id]]);
  // בתעודה השלישית הנהג לא מסר כלום (מסירה חלקית 0 שהוחלה בחתימה): ההזמנה עדיין לא נמסרה
  await raw(`update delivery_lines set delivered_qty = 0, delivered_reason = 'סגור', delivered_at = now() where delivery_id = $1`, [returned.id]);
  const after = await passedFor();
  assert.equal(after.has(signed.orderId), false, "delivered and signed: the exception clears");
  assert.equal(after.has(waiting.orderId), true, "still waiting for delivery");
  assert.equal(after.has(returned.orderId), true, "signed with nothing delivered is not a delivery");
  const row = (await raw(`select resolved_at is not null as resolved from logix_exceptions where plant_id = $1 and kind = 'promise_passed' and details->>'orderId' = $2`, [plantId, signed.orderId]))[0] as any;
  assert.equal(row.resolved, true, "resolved in the feed, not deleted");
});

test("LOGIX-4: a promise per part — today any delivered quantity of the order clears every part (a part has no quantity to compare; documents the gap)", async () => {
  // truck_planned_jobs.part holds pallet ids (wo_ids, empty = everything waiting) and is deleted when a note takes it (takePlannedPart);
  // promised_dates.part is a free number 1..50 not tied to it. Nothing says how many units part N is, so "covered up to and including this part" is not computable.
  const plantId = await plant(true);
  const j = await job("לקוח בחלקים", "ship");
  for (const part of [1, 2]) await raw(`insert into promised_dates (plant_id, order_id, part, promised, status, source) values ($1, $2, $3, $4::date, 'promised', 'office')`, [plantId, j.orderId, part, addDaysYmd(TODAY, -2)]);
  const parts = async () => new Set(must(await api.logixExceptionsView({ includeAcked: true } as never)).filter((e) => e.kind === "promise_passed" && (e.details as any).orderId === j.orderId).map((e) => (e.details as any).part as number));
  assert.deepEqual([...(await parts())].sort(), [1, 2], "nothing delivered: both parts are late");
  const id = must(await api.createDelivery({ lines: [{ orderId: j.orderId, qty: 100 }] } as never)).id;
  must(await api.issueDelivery({ id } as never));
  await raw(`update deliveries set status = 'shipped', pod_name = 'ישראל ישראלי', pod_signed_at = now(), shipped_at = now() where id = $1`, [id]);
  assert.deepEqual([...(await parts())], [], "today: one signed note clears part 1 and part 2 alike. Needed to make it per part: a quantity per part of the order");
});

test("a sales agent who isn't a manager proposes a promised date on screen, but can't approve, promise or write a free note (owner 22.11)", async () => {
  const plantId = await plant(true);
  const j = await job("לקוח סוכן", "production");
  const owner = ((await raw(`select user_id from members where plant_id = $1`, [plantId]))[0] as any).user_id as string;
  const agent = `lx-ag-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'סוכן', $2, true)`, [agent, `${agent}@x.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, sales_agent) values ($1, $2, 'סוכן', 'operator', true)`, [agent, plantId]);
  asUser(agent);
  const { id } = must(await api.proposeLogix({ kind: "promise", orderId: j.orderId, date: IN_3 } as never));
  const row = (await raw(`select proposed_kind, payload->>'source' as source from logix_proposals where id = $1`, [id]))[0] as any;
  assert.equal(row.proposed_kind, "user");
  assert.equal(row.source, "agent", "an agent's proposal is marked agent");
  assert.equal((await promisedRow(j.orderId))?.promised ?? null, null, "a proposal never sets the promise");
  assert.equal((await api.proposeLogix({ kind: "note", subject: "x", text: "y" } as never)).ok, false, "no free note for an agent");
  assert.equal((await api.decideLogixProposal({ id, decision: "approved" } as never)).ok, false, "an agent doesn't approve");
  assert.equal((await api.setPromisedDate({ orderId: j.orderId, date: IN_3 } as never)).ok, false, "an agent doesn't set a promise");
  // an operator who is not an agent: refused
  await raw(`update members set sales_agent = false where user_id = $1`, [agent]);
  assert.equal((await api.proposeLogix({ kind: "promise", orderId: j.orderId, date: IN_3 } as never)).ok, false);
  asUser(owner);
});

test("a sales-only manager (role manager, roles sales) is an agent: proposes only, can't decide, can't set dates, can't list the plant's queue (review 22.11)", async () => {
  const plantId = await plant(true);
  const j = await job("לקוח מנהל־סוכן", "production");
  const owner = ((await raw(`select user_id from members where plant_id = $1`, [plantId]))[0] as any).user_id as string;
  const agent = `lx-sm-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'סוכנת', $2, true)`, [agent, `${agent}@x.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles, sales_agent) values ($1, $2, 'סוכנת', 'manager', 'sales', true)`, [agent, plantId]);
  asUser(agent);
  const { id } = must(await api.proposeLogix({ kind: "promise", orderId: j.orderId, date: IN_3 } as never));
  assert.equal(((await raw(`select payload->>'source' as source from logix_proposals where id = $1`, [id]))[0] as any).source, "agent", "goes the agent way");
  assert.equal((await api.proposeLogix({ kind: "note", subject: "x", text: "y" } as never)).ok, false, "no free note");
  assert.equal((await api.decideLogixProposal({ id, approve: true, reason: "" } as never)).ok, false, "can't approve own proposal");
  assert.equal((await api.setPromisedDate({ orderId: j.orderId, date: IN_3, reason: "" } as never)).ok, false);
  assert.equal((await api.setRequestedDate({ orderId: j.orderId, date: IN_3 } as never)).ok, false);
  assert.equal((await api.logixProposalsView({} as never)).ok, false, "no plant-wide queue");
  assert.equal((await api.logixExceptionsView({} as never)).ok, false, "no plant-wide exceptions");
  assert.equal((await promisedRow(j.orderId))?.promised ?? null, null);
  asUser(owner);
});

test("approving a proposal over an existing promise needs a reason, like a direct change (review 22.11)", async () => {
  const plantId = await plant(true);
  const j = await job("לקוח מובטח", "production");
  must(await api.setPromisedDate({ orderId: j.orderId, date: TOMORROW, reason: "" } as never));
  void plantId;
  const { id } = must(await api.proposeLogix({ kind: "promise", orderId: j.orderId, date: IN_3 } as never));
  const no = await api.decideLogixProposal({ id, approve: true, reason: "" } as never);
  assert.equal(no.ok, false);
  assert.match((no as any).error, /סיבה/);
  assert.equal((await promisedRow(j.orderId)).promised, TOMORROW, "the promise didn't move");
  must(await api.decideLogixProposal({ id, approve: true, reason: "הלקוח ביקש" } as never));
  assert.equal((await promisedRow(j.orderId)).promised, IN_3);
});
