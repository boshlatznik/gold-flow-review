/**
 * Order route, PR C (approved design "הזמנה אחת, שני יעדים", S02 · S22): the owner searches an order and gets one row per part with its state,
 * where, the report that says so and its time; a truck's GPS is a separate line marked "לא הוכחת מסירה". Read only.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { handleDriverApp } from "@/lib/mes/driver-app.server";
import { israelYmd } from "@/lib/mes/rules/dates";
import { traceLine, traceRow } from "@/lib/mes/rules/order-trace";
import { makeT } from "@/lib/i18n/t";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const DAY = israelYmd();
const HE = makeT("he");
const tr = (key: string, vars?: Record<string, string | number>) => HE.t(key as never, key === "ot.src.report" && vars ? { ...vars, center: HE.center(String(vars.center)) } : vars);
/** an Israel wall-clock time today (December: UTC+2) */
const il = (hhmm: string) => new Date(`${DAY}T${hhmm}:00+02:00`).toISOString();

async function plant() {
  const uid = `os-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "הבעלים", `${uid}@x.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל חיפוש" }));
  await raw(`insert into plant_modules (plant_id, module_id, enabled, updated_by_name) select plant_id, 'new_app', true, 'בדיקה' from members where user_id = $1 on conflict do nothing`, [uid]);
  return { uid, plantId: ((await raw(`select plant_id from members where user_id = $1`, [uid]))[0] as any).plant_id as string };
}
const driver = async (action: string, body: object, token: string) =>
  handleDriverApp(new Request(`http://x/api/driver/${action}`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(body) }), action);
async function truck(name: string) {
  const { pairCode } = must(await api.addDriverDevice({ name } as never));
  await driver("pair", { code: pairCode }, "");
  return must(await api.dayPlanView({ day: DAY } as never)).devices.find((d) => d.name === name)!.id;
}
let seq = 0;
async function job(orderNo: string, item: string, total: number, pallets: number[], center = "pack") {
  const no = String(671000 + Math.floor(Math.random() * 8000) + ++seq);
  const { id: orderId } = must(await api.createOrder({ jobNo: no, orderNo, customer: "לקוח אלף", itemCode: item, description: item, qty: total, dueDate: DAY } as never));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: total, gross: total } as never));
  must(await api.saveRoute({ woId, centers: [center] } as never));
  must(await api.releaseWork([woId] as never));
  const plantId = ((await raw(`select plant_id from work_orders where id = $1`, [woId]))[0] as any).plant_id as string;
  must(await api.startSetup({ woId, machineId: `${plantId}-${center}` } as never));
  must(await api.startRun(woId as never));
  const subs: string[] = [];
  for (const q of pallets) subs.push(must(await createPallet({ woId, qty: q, print: false } as never)).destWoNo);
  return { orderId, woId, jobNo: no, subs };
}

test("Given part A signed at 09:20 and part B reported 2/3 at 14:05 · When the owner searches the order · Then 'נמסר · חתימה בטלפון המחסן · 09:20' and '2 מוכנים · 1 עדיין בייצור · דיווח תחנת הדבקה · 14:05'", async () => {
  await plant();
  const orderNo = `4821-${Math.floor(Math.random() * 1e6)}`;
  const t2 = await truck("משאית 2");
  const a = await job(orderNo, "K-20", 1500, [500, 500, 500]);
  const b = await job(orderNo, "M-8", 1500, [500, 500], "glue");
  // part A: a note of its 3 pallets, signed on the warehouse phone by the customer's driver at 09:20
  for (const s of a.subs) must(await api.scanPallet({ code: s, samePlace: true } as never));
  const scanId = must(await api.getScanDrafts())[0]!.id;
  let done = must(await api.confirmScanDraft({ weights: {}, scanId } as never)) as any;
  if (done.kind === "need") done = must(await api.confirmScanDraft({ weights: Object.fromEntries(done.weights.map((w: { itemCode: string }) => [w.itemCode, 5])), scanId, hsCode: "4819" } as never));
  await raw(`update deliveries set status = 'shipped', delivery_method = 'pickup', pod_method = 'warehouse', pod_name = 'דני לוי', pod_signed_at = $2::timestamptz, shipped_at = $2::timestamptz where id = $1`, [done.deliveryId, il("09:20")]);
  // part B: planned for truck 2, 3 pallets; two reported at gluing, the last at 14:05
  must(await api.assignTrucks({ day: DAY, ids: [`order:${b.orderId}`], deviceId: t2 } as never));
  must(await api.setPlanQty({ orderId: b.orderId, part: 1, pallets: 3 } as never));
  await raw(`update pallets set created_at = $2::timestamptz, operator_name = 'יוסי' where dest_wo_id = (select id from work_orders where wo_no = $1)`, [b.subs[1], il("14:05")]);
  await raw(`update pallets set created_at = $2::timestamptz where dest_wo_id = (select id from work_orders where wo_no = $1)`, [b.subs[0], il("13:00")]);

  const jobs = must(await api.ownerOrderSearch({ q: orderNo } as never));
  assert.equal(jobs.length, 2, "both jobs of the order, in one search");
  const ja = jobs.find((j) => j.orderId === a.orderId)!;
  const jb = jobs.find((j) => j.orderId === b.orderId)!;
  assert.deepEqual(ja.rows.map((r) => traceLine(r, tr)), ["נמסר · חתימה בטלפון המחסן · 09:20"]);
  assert.equal(tr(ja.rows[0]!.where.key, ja.rows[0]!.where.vars), "נמסר באיסוף עצמי");
  assert.equal(ja.rows[0]!.who, "דני לוי");
  assert.deepEqual(jb.rows.map((r) => traceLine(r, tr)), ["2 מוכנים · 1 עדיין בייצור · דיווח תחנת הדבקה · 14:05"]);
  assert.equal(jb.rows[0]!.who, "יוסי");
  assert.ok(jobs.every((j) => j.rows.every((r) => r.gps === null)), "no GPS for a delivered note or a part not on a truck");
  // the job number finds the same job; an unknown number finds nothing
  assert.deepEqual(must(await api.ownerOrderSearch({ q: b.jobNo } as never)).map((j) => j.orderId), [b.orderId]);
  assert.deepEqual(must(await api.ownerOrderSearch({ q: "no-such-order" } as never)), []);
});

test("a part loaded on today's truck: 'on the truck · n/m scanned · load scan', and the truck's GPS on a line of its own, 'לא הוכחת מסירה'", async () => {
  const p = await plant();
  const t2 = await truck("משאית 2");
  const c = await job(`OR-${Math.floor(Math.random() * 1e6)}`, "M-9", 1500, [500, 500, 500]);
  must(await api.assignTrucks({ day: DAY, ids: [`order:${c.orderId}`], deviceId: t2 } as never));
  must(await api.setPlanQty({ orderId: c.orderId, part: 1, pallets: 3 } as never));
  for (const s of c.subs) must(await api.scanOntoTruck({ day: DAY, deviceId: t2, code: s } as never));
  await raw(`insert into truck_points (device_id, plant_id, at, lat, lng) values ($1, $2, now() - interval '3 minutes', 31.93, 34.87)`, [t2, p.plantId]);
  const row = must(await api.ownerOrderSearch({ q: c.jobNo } as never))[0]!.rows[0]!;
  assert.equal(tr(row.state.key, row.state.vars), "על המשאית");
  assert.equal(tr(row.where.key, row.where.vars), "משאית 2 · 3/3 נסרקו");
  assert.match(traceLine(row, tr), /^על המשאית · סריקת העמסה · (\d{2}\.\d{2} )?\d{2}:\d{2}$/, 'a time, with the date when it is not today (a run across midnight)');
  assert.ok(row.gps, "GPS shown");
  assert.match(tr(row.gps!.key, row.gps!.vars), /^משאית 2: GPS · (\d{2}\.\d{2} )?\d{2}:\d{2} · לא הוכחת מסירה$/);
  assert.doesNotMatch(traceLine(row, tr), /GPS/, "GPS is never the row's own proof");
});

test("rows (pure): still in production with no report, waiting at shipping, an issued note on a truck, a draft; English words exist", () => {
  const now = new Date(`${DAY}T12:00:00+02:00`);
  const prod = traceRow({ kind: "rest", waiting: 0, report: null }, now);
  assert.equal(traceLine(prod, tr), "בייצור");
  assert.equal(tr(prod.where.key, prod.where.vars), "עדיין בייצור");
  const shelf = traceRow({ kind: "rest", waiting: 2, report: { center: "pack", by: "רון", at: il("08:40") } }, now);
  assert.equal(traceLine(shelf, tr), "2 מוכנים · דיווח תחנת אריזה · 08:40");
  const issued = traceRow({ kind: "note", docNo: "M00412/26", status: "issued", method: "delivery", truck: "משאית 1", day: DAY, pallets: 2, load: null, issuedBy: "רון", issuedAt: il("09:14"), createdAt: il("09:00"), podMethod: "", podName: "", signedAt: "", gps: null }, now);
  assert.equal(traceLine(issued, tr), "הונפקה · הפקת התעודה · 09:14");
  const draft = traceRow({ kind: "note", docNo: "M1", status: "draft", method: "pickup", truck: "", day: "", pallets: 1, load: null, issuedBy: "", issuedAt: "", createdAt: il("09:00"), podMethod: "", podName: "", signedAt: "", gps: null }, now);
  assert.equal(tr(draft.where.key, draft.where.vars), "איסוף עצמי במפעל");
  for (const lang of ["en", "th", "hi"] as const) for (const k of ["ot.gps", "ot.src.warehouse", "ot.src.report", "ot.where.loaded", "ot.title"] as const) assert.notEqual(makeT(lang).t(k), k, `${lang} has ${k}`);
});
