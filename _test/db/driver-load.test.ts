// אפליקציית הנהג 2.0 (בעלים 16.11): טעינה מהטלפון כטיוטה לאישור המשרד, התעודה עולה על המשאית, הערות לנהג, וספירת משטחים.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { handleDriverApp } from "@/lib/mes/driver-app.server";
import { israelYmd } from "@/lib/mes/rules/dates";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

async function plant() {
  const uid = `dl-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהלת משלוחים", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל טעינה" }));
  return ((await raw(`select id from plants order by created_at desc limit 1`))[0] as any).id as string;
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
async function shipJob(customer: string, item: string, pallets: number[]) {
  const jobNo = freshJobNo(520000, 60000);
  const qty = pallets.reduce((a, b) => a + b, 0);
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer, itemCode: item, description: `קופסה ${item}`, qty, gross: qty, dueDate: "2026-12-01" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty, gross: qty }));
  must(await api.saveRoute({ woId, centers: ["pack"] }));
  must(await api.releaseWork([woId]));
  const plantId = ((await raw(`select plant_id from work_orders where id = $1`, [woId]))[0] as any).plant_id;
  must(await api.startSetup({ woId, machineId: `${plantId}-pack` }));
  must(await api.startRun(woId));
  const subs: string[] = [];
  for (const q of pallets) subs.push(must(await createPallet({ woId, qty: q, print: false } as never)).destWoNo);
  return { jobNo, orderId, subs };
}

const call = async (action: string, body: object = {}, token = "") =>
  handleDriverApp(new Request(`http://x/api/driver/${action}`, { method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) }), action);
const post = async (action: string, body: object, token: string) => {
  const res = await call(action, body, token);
  return { status: res.status, body: (await res.json()) as any };
};

async function truck(name = "ISUZU") {
  const { pairCode } = must(await api.addDriverDevice({ name } as never));
  const token = ((await (await call("pair", { code: pairCode })).json()) as { token: string }).token;
  const id = ((await raw(`select id from driver_devices where name = $1 order by created_at desc limit 1`, [name]))[0] as any).id as string;
  return { token, id };
}

test("loading from the phone: the waiting list, pallets into a draft, sent to the office (not issued), issued by the office onto this truck, and the stop on the phone carries the driver note", async () => {
  const plantId = await plant();
  const { token, id: deviceId } = await truck();
  const a = await shipJob("לקוח טעינה", "LD-1", [500, 700]);
  const other = await shipJob("לקוח אחר", "LD-2", [300]);

  const waiting = (await post("waiting", {}, token)).body.pallets as { woNo: string; customer: string; qty: number }[];
  for (const wo of [...a.subs, ...other.subs]) assert.ok(waiting.some((p) => p.woNo === wo), `${wo} is waiting`);

  const loaded = (await post("load", { codes: [a.subs[0], a.subs[1], "999999/9"] }, token)).body;
  assert.deepEqual(loaded.added.sort(), [...a.subs].sort());
  assert.equal(loaded.refused.length, 1);
  assert.equal(loaded.drafts.length, 1);
  assert.equal(loaded.drafts[0].pallets, 2);
  assert.equal(loaded.drafts[0].sent, false);
  // נבחר בטעות: חוזר לממתין, ושוב לטיוטה
  assert.equal((await post("unload", { woNo: a.subs[1] }, token)).body.drafts[0].pallets, 1);
  assert.ok((await post("waiting", {}, token)).body.pallets.some((p: { woNo: string }) => p.woNo === a.subs[1]));
  await post("load", { codes: [a.subs[1]] }, token);
  assert.ok(!(await post("waiting", {}, token)).body.pallets.some((p: { woNo: string }) => a.subs.includes(p.woNo)), "loaded pallets leave the waiting list");

  // שליחה למשרד: נעולה, משימה, התעודה עדיין טיוטה
  const sent = (await post("send", {}, token)).body.drafts;
  assert.equal(sent[0].sent, true);
  const doc = (await raw(`select d.id, d.status from ship_scans s join deliveries d on d.id = s.delivery_id where s.device_id = $1`, [deviceId]))[0] as any;
  assert.equal(doc.status, "draft", "nothing is issued from the phone");
  assert.equal(((await raw(`select count(*)::int as n from tasks where plant_id = $1 and title like 'תעודה מהנהג לאישור:%'`, [plantId]))[0] as any).n, 1);
  assert.equal((await post("unload", { woNo: a.subs[0] }, token)).status, 409, "a sent draft is locked");
  await raw(`update deliveries set ship_note = 'פריקה מהשער האחורי' where id = $1`, [doc.id]);

  // המשרד מנפיק: התעודה על המשאית להיום
  const issued = must(await api.issueDelivery({ id: doc.id, weights: { "LD-1": 4 } } as never));
  assert.ok(issued);
  assert.equal(((await raw(`select status from deliveries where id = $1`, [doc.id]))[0] as any).status, "issued");
  const day = israelYmd();
  const assigned = (await raw(`select device_id from truck_assignments where delivery_id = $1 and day = $2::date`, [doc.id, day]))[0] as any;
  assert.equal(assigned.device_id, deviceId);

  // בסידור המאושר של היום (בלי התעודה): היא מופיעה בסוף, בלי שעה, עם ההערה והמשטחים
  await raw(`insert into truck_day_plans (plant_id, device_id, day, status, stops) values ($1, $2, $3::date, 'approved', '[]'::jsonb) on conflict (device_id, day) do update set status = 'approved', stops = '[]'::jsonb`, [plantId, deviceId, day]);
  const plan = (await post("plan", {}, token)).body;
  const stop = plan.stops.find((s: { key: string }) => s.key === doc.id);
  assert.ok(stop, "the issued note is a stop");
  assert.equal(stop.eta, "");
  assert.deepEqual(stop.notes, ["פריקה מהשער האחורי"]);
  assert.equal(stop.docs[0].pallets, 2);
  assert.match(stop.docs[0].code, /^[A-Z0-9]{12}$/, "each note carries its sign code, to open it alone");
  assert.equal(stop.customer, "לקוח טעינה");
});

test("pallet count (owner 16.11: 'הנהג צריך לאשר שספר את מספר המשטחים'): needed until confirmed, a wrong count raises one task, a changed plan needs a new count", async () => {
  const plantId = await plant();
  const { token, id: deviceId } = await truck("משאית ספירה");
  const a = await shipJob("לקוח ספירה", "CNT-1", [100, 100, 100]);
  await post("load", { codes: a.subs }, token);
  await post("send", {}, token);
  const doc = (await raw(`select delivery_id from ship_scans where device_id = $1`, [deviceId]))[0] as any;
  must(await api.issueDelivery({ id: doc.delivery_id, weights: { "CNT-1": 4 } } as never));
  const day = israelYmd();
  const stop = { key: "x", noteIds: [doc.delivery_id], docNos: ["M"], customer: "לקוח ספירה", address: "א", lat: 32.1, lng: 34.8, hours: "", windows: null, minutes: 20, warnings: [], blocked: false, skipped: false, eta: `${day}T08:00:00Z`, margin: null, estimated: false };
  await raw(`insert into truck_day_plans (plant_id, device_id, day, status, stops) values ($1, $2, $3::date, 'approved', $4::jsonb) on conflict (device_id, day) do update set status = 'approved', stops = excluded.stops`, [plantId, deviceId, day, JSON.stringify([stop])]);

  let load = (await post("plan", {}, token)).body.load;
  assert.deepEqual([load.expected, load.needed], [3, true]);
  const wrong = (await post("count", { counted: 2 }, token)).body;
  assert.deepEqual([wrong.expected, wrong.match], [3, false]);
  assert.equal(((await raw(`select count(*)::int as n from tasks where plant_id = $1 and title like 'ספירת משטחים ב%: 2 במקום 3'`, [plantId]))[0] as any).n, 1);
  assert.equal((await post("plan", {}, token)).body.load.needed, false, "a count was given, even a wrong one: the office decides");
  assert.equal((await post("count", { counted: 3 }, token)).body.match, true);
  assert.equal((await post("count", { counted: -1 }, token)).status, 409);

  // תעודה נוספה לסידור אחרי הספירה: צריך לספור שוב
  const b = await shipJob("לקוח ספירה", "CNT-2", [100]);
  await post("load", { codes: b.subs }, token);
  await post("send", {}, token);
  const doc2 = (await raw(`select delivery_id from ship_scans where device_id = $1`, [deviceId]))[0] as any;
  must(await api.issueDelivery({ id: doc2.delivery_id, weights: { "CNT-2": 4 } } as never));
  await raw(`update truck_day_plans set stops = $2::jsonb where device_id = $1`, [deviceId, JSON.stringify([stop, { ...stop, key: "y", noteIds: [doc2.delivery_id] }])]);
  load = (await post("plan", {}, token)).body.load;
  assert.deepEqual([load.expected, load.needed], [4, true]);
});
