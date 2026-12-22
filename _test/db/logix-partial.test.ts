// LOGIX שלב 3 (תוכנית LOGIX, צעד ז; החלטות בעלים 3 ו־8): מסירה חלקית בתחנה, קליטת תעודה שנחתמה ביד, שער חשבשבת.
// אף בדיקה כאן לא כותבת לחשבשבת: pendingHashNotes ו־exportHash רק בונים רשימה/קובץ, ואין סוכן.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser, getSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { handleDriverApp } from "@/lib/mes/driver-app.server";
import { handleLogisticsBot } from "@/lib/mes/logistics-bot.server";
import { hashGateBlock, partialOn, readPartial } from "@/lib/mes/rules/logix-partial";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

async function plant() {
  const uid = `lx-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@x.test`]);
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
async function issuedNote(qty = 100) {
  const jobNo = freshJobNo(610000, 60000);
  const item = `LX-${jobNo}`;
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח LOGIX", itemCode: item, description: `קופסה ${item}`, qty, gross: qty, dueDate: "2026-12-01" } as never));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty, gross: qty } as never));
  must(await api.saveRoute({ woId, centers: ["pack"] } as never));
  must(await api.releaseWork([woId] as never));
  const plantId = ((await raw(`select plant_id from work_orders where id = $1`, [woId]))[0] as any).plant_id as string;
  must(await api.startSetup({ woId, machineId: `${plantId}-pack` } as never));
  must(await api.startRun(woId as never));
  must(await createPallet({ woId, qty, print: false } as never));
  const id = must(await api.createDelivery({ lines: [{ orderId, qty }] } as never)).id;
  must(await api.issueDelivery({ id } as never));
  return { id, orderId, woId, plantId, code: must(await api.getDelivery(id as never)).signCode as string };
}

const call = async (action: string, body: object = {}, token = "") =>
  handleDriverApp(new Request(`http://x/api/driver/${action}`, { method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) }), action);

async function pairedPhone(name: string) {
  const { pairCode } = must(await api.addDriverDevice({ name } as never));
  const { token } = (await (await call("pair", { code: pairCode })).json()) as { token: string };
  const id = must(await api.trucksView()).find((t) => t.name === name)!.id;
  return { token, id };
}

const PNG = "iVBORw0KGgo=";
const JPEG = "/9j/4AAQSkZJRgABAQ==";
const signBody = (query: string, extra: object = {}) => ({ query, signer: "דנה לוי", png: PNG, at: new Date().toISOString(), lat: 32.33, lng: 34.85, accuracy: 12, method: "qr", ...extra });

const stockOf = async (plantId: string, orderId: string) => {
  const { stockByOrder } = await import("@/lib/mes/api/stock");
  return (await stockByOrder(plantId, [orderId], await getSql())).get(orderId)!;
};
const pending = async (plantId: string) => {
  const { pendingHashNotes } = await import("@/lib/mes/hash-sync.server");
  return (await pendingHashNotes(await getSql(), plantId)).map((n) => n.id);
};
const approvedPlan = async (plantId: string, deviceId: string) => {
  const { israelYmd } = await import("@/lib/mes/rules/dates");
  await raw(`insert into truck_day_plans (plant_id, device_id, day, status, stops, approved_at) values ($1, $2, $3::date, 'approved', '[]'::jsonb, now())`, [plantId, deviceId, israelYmd()]);
};
const lineOf = async (id: string) => (await raw(`select id, qty, delivered_qty, delivered_reason, delivered_at from delivery_lines where delivery_id = $1`, [id]))[0] as any;

test("the rules: trial only until its day, partial lines are checked against the note, the gate matches the plan's wording", () => {
  assert.equal(partialOn("off", "2099-01-01", "2026-11-22"), false);
  assert.equal(partialOn("trial", null, "2026-11-22"), false);
  assert.equal(partialOn("trial", "2026-11-22", "2026-11-22"), true);
  assert.equal(partialOn("trial", "2026-11-21", "2026-11-22"), false);
  assert.equal(partialOn("on", null, "2026-11-22"), true);
  const lines = [{ id: "a", qty: 100 }, { id: "b", qty: 50 }];
  assert.deepEqual(readPartial([{ lineId: "a", delivered: 60, reason: "פגום" }], lines), { ok: true, lines: [{ lineId: "a", delivered: 60, reason: "פגום" }] });
  assert.deepEqual(readPartial([{ lineId: "a", delivered: 100, reason: "" }], lines), { ok: true, lines: [] }, "the full quantity is not a partial");
  assert.equal(readPartial([{ lineId: "a", delivered: 101, reason: "פגום" }], lines).ok, false);
  assert.equal(readPartial([{ lineId: "a", delivered: 6.5, reason: "פגום" }], lines).ok, false);
  assert.equal(readPartial([{ lineId: "a", delivered: 60, reason: "סתם" }], lines).ok, false, "a reason from the list");
  assert.equal(readPartial([{ lineId: "x", delivered: 1, reason: "פגום" }], lines).ok, false);
  assert.equal(readPartial([{ lineId: "a", delivered: 0, reason: "פגום" }, { lineId: "b", delivered: 0, reason: "פגום" }], lines).ok, false, "nothing delivered = not delivered");
  const n = { kind: "note", status: "issued", podName: "", podMethod: "", hashReleaseAt: null };
  assert.match(hashGateBlock(n)!, /לא נחתמה/);
  assert.equal(hashGateBlock({ ...n, status: "shipped", podName: "חתימה", podMethod: "qr" }), null);
  assert.equal(hashGateBlock({ ...n, status: "shipped", podName: "תעודה חתומה ביד", podMethod: "paper" }), null);
  assert.match(hashGateBlock({ ...n, status: "shipped", podName: "סומנה כנמסרה", podMethod: "manual" })!, /אישור מנהל/);
  assert.match(hashGateBlock({ ...n, status: "shipped", podName: "סומנה כנמסרה", podMethod: "hash" })!, /אישור מנהל/);
  assert.equal(hashGateBlock({ ...n, hashReleaseAt: "2026-11-22" }), null);
  assert.equal(hashGateBlock({ ...n, kind: "charge" }), null, "a charge is not a delivery");
});

test("switch off (the default) = no change: no partial at the phone, the plan has no new field, a signature closes as always, a paper photo is only a photo, Hashavshevet takes the unsigned note", async () => {
  const plantId = await plant();
  const n = await issuedNote(100);
  const { token } = await pairedPhone("משאית כבויה");
  const v = must(await api.logixView());
  assert.equal(v.mode, "off");
  assert.equal(v.hashGate, false);
  assert.equal(v.paperHours, 72, "owner decision 8 (22.11): 72 hours");
  const p = await call("partial", { query: n.code }, token);
  assert.equal(p.status, 409);
  assert.match(((await p.json()) as any).message, /לא פעילה/);
  await approvedPlan(plantId, (must(await api.trucksView()).find((t) => t.name === "משאית כבויה")!).id);
  const plan = (await (await call("plan", {}, token)).json()) as any;
  assert.ok(plan.approvedAt, "an approved plan answers in full");
  assert.equal("logix" in plan, false);
  assert.deepEqual(await pending(plantId), [n.id], "gate off: an issued, unsigned note goes to Hashavshevet as today");
  assert.equal(((await (await call("photo", { query: n.code, kind: "paper", at: new Date().toISOString(), jpeg: JPEG }, token)).json()) as any).ok, true);
  assert.equal(((await raw(`select count(*)::int as n from delivery_paper_proofs where delivery_id = $1`, [n.id]))[0] as any).n, 0);
  const up = await api.uploadPaperProof({ id: n.id, mime: "image/jpeg", data: JPEG } as never);
  assert.equal(up.ok, false, "office paper intake is off too");
  const signed = (await (await call("sign", signBody(n.code), token)).json()) as any;
  assert.equal(signed.ok, true);
  assert.equal((await lineOf(n.id)).delivered_qty, null);
  assert.equal(((await raw(`select count(*)::int as n from stock_fixes where plant_id = $1`, [plantId]))[0] as any).n, 0);
  assert.equal(((await raw(`select count(*)::int as n from work_orders w where w.order_id = $1 and w.status = 'released' and exists (select 1 from route_steps s where s.work_order_id = w.id and s.center_id = 'ship' and s.status = 'active')`, [n.orderId]))[0] as any).n, 0, "the job closes as always");
});

test("partial delivery on the trial truck: the driver enters 60 of 100 before signing; the rest is back in stock as an undoable movement, the job stays open, Hashavshevet gets 60; another truck is refused; undoing the signature undoes the return", async () => {
  const plantId = await plant();
  must(await api.setLogixSettings({ mode: "trial", paperHours: 24, hashGate: false } as never));
  const trial = await pairedPhone("משאית ניסיון");
  const other = await pairedPhone("משאית רגילה");
  const { until } = must(await api.setTruckTrial({ deviceId: trial.id, on: true } as never));
  assert.match(until, /^\d{4}-\d{2}-\d{2}$/);
  const n = await issuedNote(100);
  assert.equal((await call("partial", { query: n.code }, other.token)).status, 409, "not on a truck outside the trial");
  await approvedPlan(plantId, trial.id);
  await approvedPlan(plantId, other.id);
  assert.deepEqual(((await (await call("plan", {}, trial.token)).json()) as any).logix, { partial: true });
  assert.equal("logix" in ((await (await call("plan", {}, other.token)).json()) as any), false);
  const view = (await (await call("partial", { query: n.code }, trial.token)).json()) as any;
  assert.equal(view.lines.length, 1);
  assert.equal(view.lines[0].qty, 100);
  const lineId = view.lines[0].lineId as string;
  const bad = await call("partial", { query: n.code, lines: [{ lineId, delivered: 60, reason: "" }] }, trial.token);
  assert.equal(bad.status, 409, "a reason is required");
  const saved = (await (await call("partial", { query: n.code, lines: [{ lineId, delivered: 60, reason: "פגום" }] }, trial.token)).json()) as any;
  assert.equal(saved.lines[0].delivered, 60);
  assert.equal((await stockOf(plantId, n.orderId)).available, 0, "nothing returns before the signature");
  const { hashLinesFor } = await import("@/lib/mes/api/delivery");
  assert.equal((await hashLinesFor(await getSql(), plantId, n.id))[0]!.qty, 100, "before the signature the file is what was issued");
  const signed = (await (await call("sign", signBody(n.code), trial.token)).json()) as any;
  assert.equal(signed.ok, true);
  const line = await lineOf(n.id);
  assert.equal(line.delivered_qty, 60);
  assert.ok(line.delivered_at);
  const fix = (await raw(`select id, qty from stock_fixes where delivery_id = $1`, [n.id])) as any[];
  assert.equal(fix.length, 1);
  assert.equal(fix[0].qty, 40);
  assert.equal((await stockOf(plantId, n.orderId)).available, 40, "the 40 are back in stock for the order");
  const move = (await raw(`select kind from movements where id = $1`, [fix[0].id]))[0] as any;
  assert.equal(move.kind, "stock", "the same undoable stock movement as a stock fix");
  assert.equal(((await raw(`select count(*)::int as n from work_orders w where w.order_id = $1 and w.status = 'released' and exists (select 1 from route_steps s where s.work_order_id = w.id and s.center_id = 'ship' and s.status = 'active')`, [n.orderId]))[0] as any).n, 1, "the job stays open at shipping with the rest");
  assert.equal((await hashLinesFor(await getSql(), plantId, n.id))[0]!.qty, 60, "Hashavshevet gets what was delivered");
  assert.equal(((await raw(`select qty from delivery_lines where delivery_id = $1`, [n.id]))[0] as any).qty, 100, "the printed note keeps what was issued");
  const events = (await raw(`select detail from delivery_events where delivery_id = $1`, [n.id])) as any[];
  assert.ok(events.some((e) => /מסירה חלקית נרשמה בטלפון/.test(e.detail)));
  assert.ok(events.some((e) => /40 יח׳ חזרו למלאי/.test(e.detail)));
  assert.equal((await call("partial", { query: n.code, lines: [] }, trial.token)).status, 409, "after the signature the phone can't change it");
  must(await api.undoSignature({ id: n.id, reason: "נחתם בטעות" } as never));
  assert.ok(((await raw(`select undone_at from stock_fixes where delivery_id = $1`, [n.id]))[0] as any).undone_at);
  assert.ok(((await raw(`select undone_at from movements where id = $1`, [fix[0].id]))[0] as any).undone_at);
  assert.equal((await stockOf(plantId, n.orderId)).available, 0);
  assert.equal((await lineOf(n.id)).delivered_qty, null);
  // הניסיון נגמר: הטלפון חוזר להיות כמו כולם
  must(await api.setTruckTrial({ deviceId: trial.id, on: false } as never));
  assert.equal((await call("partial", { query: n.code }, trial.token)).status, 409);
});

test("paper: the office uploads a photo of the hand-signed note, a manager confirms; POD 'paper' with no digital signature; the bot can neither confirm nor mark delivered; the driver's paper photo waits too; exceptions after N hours", async () => {
  const plantId = await plant();
  must(await api.setLogixSettings({ mode: "on", paperHours: 2, hashGate: false } as never));
  const n = await issuedNote(100);
  const { id: proofId } = must(await api.uploadPaperProof({ id: n.id, mime: "image/jpeg", data: `data:image/jpeg;base64,${JPEG}` } as never));
  let view = must(await api.logixView());
  assert.equal(view.proofs.length, 1);
  assert.equal(must(await api.getDelivery(n.id as never)).status, "issued", "a photo alone doesn't sign");
  // הבוט: אין לו נקודה, וגם קריאה ישירה לפונקציות נדחית
  const { key } = must(await api.createLogisticsBotKey());
  await raw(`update logistics_bot set scopes = $1::jsonb where plant_id = $2`, [JSON.stringify(["read", "feedback", "plan", "load", "notes", "cards", "propose", "admin"]), plantId]);
  for (const action of ["paper-confirm", "paper", "proof", "mark-delivered", "delivered", "markDelivered"]) {
    const res = await handleLogisticsBot(new Request(`http://x/api/bot/${action}`, { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify({ id: proofId, ids: [n.id], approve: true, reason: "נמסר בלי חתימה" }) }), action);
    assert.equal(res.status, 404, action);
  }
  const { botActor } = await import("@/lib/mes/delivery-actions.server");
  const { decidePaperProof, releaseHash } = await import("@/lib/mes/logix-partial.server");
  const sql = await getSql();
  await assert.rejects(() => decidePaperProof(sql, botActor(plantId), { id: proofId, approve: true, note: "" }), /אדם/);
  await assert.rejects(() => releaseHash(sql, botActor(plantId), { id: n.id, reason: "בוט" }), /אדם/);
  const { markDeliveredCore, markDeliveredInput } = await import("@/lib/mes/api/dispatch");
  await assert.rejects(() => markDeliveredCore(botActor(plantId), markDeliveredInput({ ids: [n.id], reason: "נמסר בלי חתימה" })), /אדם/);
  assert.equal(must(await api.getDelivery(n.id as never)).status, "issued");
  // מנהל מאשר
  const r = must(await api.decidePaperProof({ id: proofId, approve: true, note: "" } as never));
  assert.equal(r.approved, true);
  const doc = (await raw(`select status, pod_method, pod_signer, pod_data, pod_signed_at from deliveries where id = $1`, [n.id]))[0] as any;
  assert.equal(doc.status, "shipped");
  assert.equal(doc.pod_method, "paper");
  assert.equal(doc.pod_signer, "", "never a fake digital signature");
  assert.equal(doc.pod_data, "");
  assert.equal(doc.pod_signed_at, null);
  assert.equal(((await raw(`select count(*)::int as n from work_orders w where w.order_id = $1 and w.status = 'released' and exists (select 1 from route_steps s where s.work_order_id = w.id and s.center_id = 'ship' and s.status = 'active')`, [n.orderId]))[0] as any).n, 0);
  assert.equal((await api.decidePaperProof({ id: proofId, approve: true, note: "" } as never)).ok, false, "decided once");
  must(await api.undoSignature({ id: n.id, reason: "הצילום של תעודה אחרת" } as never));
  assert.equal(must(await api.getDelivery(n.id as never)).status, "issued", "a paper POD undoes like a signature");
  // צילום מהנהג: ממתין לאישור
  const phone = await pairedPhone("משאית נייר");
  assert.equal(((await (await call("photo", { query: n.code, kind: "paper", at: new Date().toISOString(), jpeg: JPEG }, phone.token)).json()) as any).ok, true);
  view = must(await api.logixView());
  const driverProof = view.proofs.find((p) => p.kind === "driver");
  assert.ok(driverProof, "the driver's paper photo waits for a manager");
  must(await api.decidePaperProof({ id: driverProof.id, approve: false, note: "לא קריא" } as never));
  assert.equal(must(await api.getDelivery(n.id as never)).status, "issued", "a rejected photo leaves the note open");
  // חריג אחרי N שעות (כאן 2)
  assert.deepEqual(must(await api.logixView()).exceptions, []);
  await raw(`update deliveries set issued_at = now() - interval '3 hours' where id = $1`, [n.id]);
  assert.deepEqual(must(await api.logixView()).exceptions.map((e) => e.deliveryId), [n.id]);
});

test("Hashavshevet gate (owner decision 3): with the switch on only a signed note or a manager's approval goes; the report lists the rest, read only; marked delivered by hand still needs approval; off again = as before", async () => {
  const plantId = await plant();
  const a = await issuedNote(100);
  const b = await issuedNote(100);
  const c = await issuedNote(100);
  assert.deepEqual((await pending(plantId)).sort(), [a.id, b.id, c.id].sort(), "gate off: all three");
  assert.deepEqual(must(await api.logixView()).gate.map((g) => g.id).sort(), [a.id, b.id, c.id].sort(), "the report shows what the gate would stop, before turning it on");
  must(await api.setLogixSettings({ mode: "off", paperHours: 24, hashGate: true } as never));
  assert.deepEqual(await pending(plantId), [], "gate on: no unsigned note goes");
  const phone = await pairedPhone("משאית שער");
  assert.equal(((await (await call("sign", signBody(a.code), phone.token)).json()) as any).ok, true);
  must(await api.markDelivered({ ids: [b.id], reason: "נמסר בלי חתימה" } as never));
  assert.deepEqual(await pending(plantId), [a.id], "signed goes; marked by hand does not");
  const report = must(await api.logixView()).gate;
  assert.deepEqual(report.map((g) => g.id).sort(), [b.id, c.id].sort());
  assert.match(report.find((g) => g.id === b.id)!.why, /אישור מנהל/);
  assert.equal((await api.releaseHashWithoutSignature({ id: c.id, reason: "" } as never)).ok, false, "a reason is required");
  must(await api.releaseHashWithoutSignature({ id: c.id, reason: "הלקוח אישר בטלפון" } as never));
  assert.deepEqual((await pending(plantId)).sort(), [a.id, c.id].sort());
  assert.equal(must(await api.getDelivery(c.id as never)).status, "issued", "the approval is not a delivery");
  // הייצוא הידני: אותו שער, עם הסיבה
  const file = await api.exportHash({ ids: [b.id] } as never);
  assert.equal(file.ok, false);
  assert.match((file as { error: string }).error, /אישור מנהל/);
  assert.equal(((await raw(`select hash_sent_at from deliveries where id = $1`, [b.id]))[0] as any).hash_sent_at, null);
  must(await api.setLogixSettings({ mode: "off", paperHours: 24, hashGate: false } as never));
  assert.deepEqual((await pending(plantId)).sort(), [a.id, b.id, c.id].sort(), "off again: as before");
});

test("a bad mode is refused", async () => {
  await plant();
  assert.equal((await api.setLogixSettings({ mode: "nope" } as never)).ok, false);
  assert.equal(must(await api.logixView()).mode, "off");
});

test("review 22.11: the partial's stock return can't be undone alone from the job's history; cancelling after Hashavshevet opens a fix-it task", async () => {
  const plantId = await plant();
  must(await api.setLogixSettings({ mode: "trial", paperHours: 24, hashGate: false } as never));
  const trial = await pairedPhone("משאית ניסיון");
  must(await api.setTruckTrial({ deviceId: trial.id, on: true } as never));
  const n = await issuedNote(100);
  await approvedPlan(plantId, trial.id);
  await call("plan", {}, trial.token);
  const view = (await (await call("partial", { query: n.code }, trial.token)).json()) as any;
  await call("partial", { query: n.code, lines: [{ lineId: view.lines[0].lineId, delivered: 60, reason: "פגום" }] }, trial.token);
  assert.equal(((await (await call("sign", signBody(n.code), trial.token)).json()) as any).ok, true);
  const fix = ((await raw(`select id from stock_fixes where delivery_id = $1`, [n.id]))[0] as any).id as string;
  const u = await api.undoMovement({ id: fix, reason: "בדיקה" } as never);
  assert.equal(u.ok, false, "refused: it would leave 40 counted nowhere");
  assert.match((u as any).error, /ביטול הקבלה/);
  assert.equal(((await raw(`select undone_at from stock_fixes where id = $1`, [fix]))[0] as any).undone_at, null);
  assert.equal((await lineOf(n.id)).delivered_qty, 60);
  // כבר בחשבשבת עם 60: ביטול הקבלה מחזיר ל־100 ופותח משימה לתקן שם
  await raw(`update deliveries set hash_sent_at = now() where id = $1`, [n.id]);
  must(await api.undoSignature({ id: n.id, reason: "נחתם בטעות" } as never));
  assert.equal((await lineOf(n.id)).delivered_qty, null);
  const tasks = (await raw(`select title from tasks where plant_id = $1 and title like 'ביטול מסירה חלקית אחרי חשבשבת%'`, [plantId])) as any[];
  assert.equal(tasks.length, 1);
});
