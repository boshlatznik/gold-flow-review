// איסוף עצמי — תיקוני הסקירה של ה־CTO על #100: אפליקציית הנהג (waiting / load / אישור טיוטה / placeNoteOnDay), הוצאה מהתכנון רק מהיום ואילך,
// וחתימה על תעודת איסוף. (הבדיקות של המסלול הראשי: self-pickup.test.ts)
import assert from "node:assert/strict";
import { test } from "node:test";
import { asUser, getSql, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { handleDriverApp } from "@/lib/mes/driver-app.server";
import { createPallet } from "@/lib/mes/pallet-api";
import { israelYmd } from "@/lib/mes/rules/dates";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
function fails(r: R<unknown>, pattern: RegExp) {
  assert.equal(r.ok, false, "expected a refusal");
  if (!r.ok) assert.match(r.error, pattern);
}

const DAY = israelYmd();

async function plant(name: string) {
  const uid = `sr-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  return must(await api.bootstrap({ plantName: name })).plantId as string;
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
async function readyJob(customer: string, spec: Record<string, string> = {}, qty = 100) {
  const jobNo = freshJobNo(530000, 50000);
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer, itemCode: "ITEM-1", description: "קופסה", qty, dueDate: DAY, spec } as never));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty, gross: qty } as never));
  must(await api.saveRoute({ woId, centers: ["pack"] } as never));
  must(await api.releaseWork([woId] as never));
  const plantId = ((await raw(`select plant_id from work_orders where id = $1`, [woId]))[0] as { plant_id: string }).plant_id;
  must(await api.startSetup({ woId, machineId: `${plantId}-pack` } as never));
  must(await api.startRun(woId as never));
  must(await createPallet({ woId, qty, print: false } as never));
  return { orderId, woId, qty };
}
async function issued(job: { orderId: string; qty: number }) {
  const id = must(await api.createDelivery({ lines: [{ orderId: job.orderId, qty: job.qty }], shipAddress: "הרצל 1" } as never)).id;
  must(await api.issueDelivery({ id } as never));
  return id;
}
/** מספר המשטח (הפקע של המשטח, "פקע/1") של הפקע הזה — מה שנסרק ומה שהנהג רואה */
const woNoOf = async (woId: string) =>
  ((await raw(`select d.wo_no from pallets p join work_orders d on d.id = p.dest_wo_id where p.source_wo_id = $1 order by p.created_at limit 1`, [woId]))[0] as { wo_no: string }).wo_no;

const call = async (action: string, body: object = {}, token = "") =>
  handleDriverApp(new Request(`http://x/api/driver/${action}`, { method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) }), action);
async function truck(name = "משאית 1") {
  const { pairCode } = must(await api.addDriverDevice({ name } as never));
  const paired = (await (await call("pair", { code: pairCode })).json()) as { token?: string };
  assert.ok(paired.token, JSON.stringify(paired));
  const { token } = paired as { token: string };
  const devices = must(await api.dayPlanView({ day: DAY } as never)).devices;
  return { token, deviceId: devices.find((d) => d.name === name)!.id };
}

test("driver app: a pickup pallet is not offered in 'waiting' and is refused on 'load'; a normal pallet is still offered and loads", async () => {
  await plant("מפעל נהג איסוף");
  const { token } = await truck();
  const pick = await readyJob("לקוח איסוף", { deliveryMethod: "pickup" });
  const normal = await readyJob("לקוח משלוח");
  const pickNo = await woNoOf(pick.woId);
  const normalNo = await woNoOf(normal.woId);

  const reply = (await (await call("waiting", {}, token)).json()) as { pallets?: { woNo: string }[] };
  assert.ok(Array.isArray(reply.pallets), JSON.stringify(reply));
  const waiting = reply.pallets.map((p) => p.woNo);
  assert.equal(waiting.includes(normalNo), true, "a normal pallet is offered");
  assert.equal(waiting.includes(pickNo), false, "a pickup pallet is not");

  const refused = (await (await call("load", { codes: [pickNo] }, token)).json()) as { added: string[]; refused: { code: string; why: string }[] };
  assert.deepEqual(refused.added, []);
  assert.match(refused.refused[0]?.why ?? "", /איסוף עצמי/);
  const loaded = (await (await call("load", { codes: [normalNo] }, token)).json()) as { added: string[] };
  assert.deepEqual(loaded.added, [normalNo]);
});

test("a truck draft holding a pickup pallet cannot be confirmed as a note, and placeNoteOnDay refuses a pickup note (taking it off a truck is allowed)", async () => {
  const plantId = await plant("מפעל טיוטה");
  const { deviceId } = await truck();
  const pick = await readyJob("לקוח איסוף", { deliveryMethod: "pickup" });
  // המשרד סורק (מותר), ואז הטיוטה מסומנת כטיוטת משאית — למשל טיוטה שנפתחה לפני שההזמנה הפכה לאיסוף
  const scanned = must(await api.scanPallet({ code: await woNoOf(pick.woId), samePlace: true } as never));
  assert.equal(scanned.kind, "added", "the office may scan a pickup pallet");
  const scan = (await raw(`select id from ship_scans where plant_id = $1`, [plantId]))[0] as { id: string };
  await raw(`update ship_scans set device_id = $2 where id = $1`, [scan.id, deviceId]);
  fails(await api.confirmScanDraft({ scanId: scan.id, weights: {}, hsCode: "" } as never), /איסוף עצמי/);
  assert.equal(((await raw(`select count(*)::int as n from deliveries where plant_id = $1 and status = 'issued'`, [plantId]))[0] as { n: number }).n, 0, "nothing was issued");

  // placeNoteOnDay: אותו שומר לכל דרך שמניחה תעודה על משאית
  const note = await issued(await readyJob("לקוח איסוף 2", { deliveryMethod: "pickup" }));
  const normalNote = await issued(await readyJob("לקוח משלוח 2"));
  const { placeNoteOnDay } = await import("@/lib/mes/note-day.server");
  const sql = await getSql();
  const actor = { plantId, userId: "u", displayName: "מנהל" } as never;
  await assert.rejects(() => placeNoteOnDay(sql, actor, note, DAY, deviceId, "update"), /איסוף עצמי/);
  assert.equal((await placeNoteOnDay(sql, actor, normalNote, DAY, deviceId, "update")).placed, true, "a normal note is placed as before");
  assert.equal((await placeNoteOnDay(sql, actor, note, DAY, "", "update")).placed, false, "taking a pickup note off a truck is allowed");
});

test("setDeliveryMethod removes planned truck jobs only from today and later: a past day's plan stays", async () => {
  const plantId = await plant("מפעל תכנון עבר");
  const { deviceId } = await truck();
  const job = await readyJob("לקוח תכנון");
  const yesterday = new Date(Date.now() - 86_400_000 * 1.5).toISOString().slice(0, 10);
  await raw(`insert into truck_planned_jobs (plant_id, day, order_id, device_id, part) values ($1, $2::date, $3, $4, 1)`, [plantId, yesterday, job.orderId, deviceId]);
  await raw(`insert into truck_planned_jobs (plant_id, day, order_id, device_id, part) values ($1, $2::date, $3, $4, 2)`, [plantId, DAY, job.orderId, deviceId]);
  const r = must(await api.setDeliveryMethod({ orderId: job.orderId, method: "pickup" } as never));
  assert.equal(r.method, "pickup");
  const left = (await raw(`select day::text as day, part from truck_planned_jobs where plant_id = $1 and order_id = $2 order by part`, [plantId, job.orderId])) as { day: string; part: number }[];
  assert.deepEqual(left.map((x) => [x.day, Number(x.part)]), [[yesterday, 1]], "the past day's planned job stays; today's is gone");
});

test("a pickup note is signed and closed like any note (issue → sign); the closing path is unchanged", async () => {
  await plant("מפעל חתימה");
  const id = await issued(await readyJob("לקוח איסוף חתימה", { deliveryMethod: "pickup" }));
  assert.equal(must(await api.getDelivery(id as never)).deliveryMethod, "pickup");
  must(await api.signNotesTogether({ ids: [id], signer: "דנה כהן", png: "iVBORw0KGgo=" } as never));
  const row = (await raw(`select status, pod_signer, delivery_method from deliveries where id = $1`, [id])) as { status: string; pod_signer: string; delivery_method: string }[];
  assert.equal(row[0]!.status, "shipped", "signed = shipped, as for every note");
  assert.equal(row[0]!.pod_signer, "דנה כהן");
  assert.equal(row[0]!.delivery_method, "pickup", "and it stays a pickup note");
});
