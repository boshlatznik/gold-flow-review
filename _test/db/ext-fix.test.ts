// ספק חיצוני, EXT-1 PR 2 (בעלים 26.11: "חייב שינוי דרך האתר עצמו"): תיקון ניתוב מהאתר אחרי שהיעד נסרק לספק — מה שהספק עוד לא טיפל בו חוזר למפעל.
// מספרי הפקע אקראיים: לא בודקים ספרות חשופות שמספר פקע יכול להכיל.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser, getSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as mods from "@/modules/api";
import { correctExtRouteCore, extFixInfoCore, extStats, listExtSectionCore, routeExtCore } from "@/lib/mes/api/ext-route";
import { createPallet } from "@/lib/mes/pallet-api";
import { loadMember } from "@/lib/mes/api/core";
import { stockByOrder } from "@/lib/mes/api/stock";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
async function rejects(p: Promise<unknown>, re: RegExp) {
  await assert.rejects(p, (e: unknown) => re.test(e instanceof Error ? e.message : String(e)));
}

let seq = 0;
async function member(plantId: string, name: string, role: "operator" | "manager", extra: { roles?: string; machineId?: string; partnerId?: string } = {}) {
  const id = `ef-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [id, name, `${id}@t.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles, partner_id) values ($1, $2, $3, $4, $5, $6)`, [id, plantId, name, role, extra.roles ?? "", extra.partnerId ?? ""]);
  if (extra.machineId) await raw(`insert into machine_grants (user_id, machine_id) values ($1, $2)`, [id, extra.machineId]);
  return id;
}

async function setup() {
  const owner = `ef-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים', $2, true)`, [owner, `${owner}@t.test`]);
  asUser(owner);
  const plantId = must(await api.bootstrap({ plantName: "מפעל ספקים" })).plantId;
  const stage = must(await api.createStage({ name: "ספק חיצוני", column: 1 })).id;
  must(await api.updateStage({ id: stage, outsource: true } as never));
  const pid = `part-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into partners (id, plant_id, name, role) values ($1, $2, 'ספק טז', 'supplier')`, [pid, plantId]);
  const b = { id: `${plantId}-mashkem`, partnerId: pid };
  await raw(`insert into machines (id, plant_id, center_id, name, partner_id) values ($1, $2, $3, 'ספק טז', $4)`, [b.id, plantId, stage, pid]);
  const home = { id: `${plantId}-home`, partnerId: "" };
  await raw(`insert into machines (id, plant_id, center_id, name, partner_id) values ($1, $2, $3, 'הקמה במפעל', '')`, [home.id, plantId, stage]);
  const supB = await member(plantId, "עובד ספק טז", "operator", { partnerId: pid, machineId: b.id });
  const prod = await member(plantId, "מנהל ייצור", "manager", { roles: "production" });
  const admin = await member(plantId, "אדמיניסטרציה", "manager", { roles: "admin" });
  return { owner, plantId, stage, b, home, supB, prod, admin };
}
type S = Awaited<ReturnType<typeof setup>>;
const scan = (code: string) => api.scanPallet({ code, samePlace: false } as never) as Promise<R<api.ScanReply>>;

async function sent(s: S, total: number, after: "direct" | "return" = "direct") {
  asUser(s.owner);
  const jobNo = String(610000 + Math.floor(Math.random() * 60000) + ++seq);
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח", itemCode: `IT-${jobNo}`, description: "קופסה", qty: total, gross: total, dueDate: "2026-12-01" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: total, gross: total }));
  must(await api.saveRoute({ woId, centers: [s.stage] }));
  must(await api.releaseWork([woId]));
  const route = ((await raw(`select id from ext_routes where wo_id = $1`, [woId])) as { id: string }[])[0]!;
  await routeExtCore((await loadMember(s.prod))!, { routeId: route.id, allocations: [{ machineId: s.b.id, qty: total, after }] });
  const a = ((await raw(`select a.id, a.pallet_wo_id, w.wo_no from ext_allocations a join work_orders w on w.id = a.pallet_wo_id where a.route_id = $1 and a.status <> 'cancelled'`, [route.id])) as { id: string; pallet_wo_id: string; wo_no: string }[])[0]!;
  asUser(s.prod);
  assert.equal(must(await scan(a.wo_no)).kind, "ext");
  return { orderId, routeId: route.id, allocId: a.id, allocWo: a.pallet_wo_id };
}
async function palletOn(s: S, allocWo: string, qty: number, who: string, machineId: string) {
  asUser(who);
  const open = ((await raw(`select count(*)::int as n from runs where work_order_id = $1 and phase in ('setup','run')`, [allocWo])) as { n: number }[])[0]!.n;
  if (!open) {
    must(await api.startSetup({ woId: allocWo, machineId }));
    must(await api.startRun(allocWo));
  }
  const woNo = must(await createPallet({ woId: allocWo, qty, print: false } as never)).destWoNo;
  return { woNo, id: ((await raw(`select id from work_orders where wo_no = $1`, [woNo])) as { id: string }[])[0]!.id };
}
const supplierAlloc = async (routeId: string) => (await raw(`select qty, status from ext_allocations where route_id = $1 and partner_id <> '' and status <> 'cancelled'`, [routeId]))[0] as { qty: number; status: string };

test("a manager moves back what the supplier did not handle (a quantity and a pallet made in the plant): one function, reason on the event and the job card; the numbers follow", async () => {
  const s = await setup();
  const r = await sent(s, 1000);
  const p1 = await palletOn(s, r.allocWo, 300, s.prod, s.b.id);
  const sql = await getSql();
  const info = (await extFixInfoCore(sql, s.plantId, r.routeId))[0]!;
  assert.deepEqual([info.movableQty, info.qtyFixed, info.pallets.map((p) => [p.woNo, p.fixed])], [700, "", [[p1.woNo, ""]]]);
  const prod = (await loadMember(s.prod))!;
  await rejects(correctExtRouteCore(prod, { routeId: r.routeId, allocationId: r.allocId, qty: 100, palletWoIds: [], reason: " " }), /למה/);
  const done = await correctExtRouteCore(prod, { routeId: r.routeId, allocationId: r.allocId, qty: 200, palletWoIds: [p1.id], reason: "נשאר במחסן" });
  assert.deepEqual([done.moved, done.pallets], [500, [p1.woNo]]);
  assert.ok(done.cut, "the quantity is cut off the supplier's job");
  // the numbers: the supplier's allocation, its job (what its queue shows), the section, home stats, stock
  assert.equal(Number((await supplierAlloc(r.routeId)).qty), 500);
  const left = ((await raw(`select w.qty + w.boxed_here as n from work_orders w where w.id = $1`, [r.allocWo]))[0] as { n: number }).n;
  assert.equal(Number(left), 500, "the supplier's job holds 500 (1000 − 300 made − 200 cut)");
  const section = (await listExtSectionCore(sql, s.plantId)).rows.find((x) => x.routeId === r.routeId)!;
  assert.deepEqual(section.allocations.map((a) => [a.partnerId ? "supplier" : "plant", a.qty, a.status]).sort(), [["plant", 200, "routed"], ["plant", 300, "done"], ["supplier", 500, "shipped_to_supplier"]]);
  assert.equal((await stockByOrder(s.plantId, [r.orderId], sql)).get(r.orderId)!.atSupplier, 500);
  assert.equal((await extStats(sql, s.plantId)).atSuppliers, 1);
  const evs = (await raw(`select detail from ext_events where route_id = $1 and action = 'reroute_back'`, [r.routeId])) as { detail: { reason: string } }[];
  assert.deepEqual(evs.map((e) => e.detail.reason), ["נשאר במחסן", "נשאר במחסן"]);
  const moves = (await raw(`select summary from movements where kind = 'ext' and summary like '%הוחזר מהספק%'`, [])) as { summary: string }[];
  assert.ok(moves.filter((m) => m.summary.includes("נשאר במחסן") && m.summary.includes("מנהל ייצור")).length >= 2);
  // the cut part is in-house work: not in the supplier's queue
  asUser(s.supB);
  const q = must(await api.listQueue(s.stage)).map((x) => x.id);
  assert.ok(q.includes(r.allocWo) && q.length === 1, "the supplier still sees only its own job");
  // the pallet moved back scans as a normal pallet
  asUser(s.prod);
  assert.equal(must(await scan(p1.woNo)).kind, "added");
});

test("what the supplier already handled is fixed, with the reason: the quantity once it started, and its own pallet", async () => {
  const s = await setup();
  const r = await sent(s, 600);
  const p2 = await palletOn(s, r.allocWo, 200, s.supB, s.b.id);
  const info = (await extFixInfoCore(await getSql(), s.plantId, r.routeId))[0]!;
  assert.deepEqual([info.qtyFixed, info.movableQty, info.pallets.map((p) => p.fixed)], ["at_supplier", 0, ["sign"]]);
  const prod = (await loadMember(s.prod))!;
  await rejects(correctExtRouteCore(prod, { routeId: r.routeId, allocationId: r.allocId, qty: 50, palletWoIds: [], reason: "טעות" }), /התחיל לעבוד/);
  await rejects(correctExtRouteCore(prod, { routeId: r.routeId, allocationId: r.allocId, qty: 0, palletWoIds: [p2.id], reason: "טעות" }), /כבר טופל/);
  assert.equal(Number((await supplierAlloc(r.routeId)).qty), 600);
});

test("who: production manager and admin may; a supplier's user and the bot may not", async () => {
  const s = await setup();
  const r = await sent(s, 400);
  const input = { routeId: r.routeId, allocationId: r.allocId, qty: 10, palletWoIds: [], reason: "בדיקה" };
  asUser(s.supB);
  const res = (await api.correctExtRoute(input as never)) as R<unknown>;
  assert.equal(res.ok, false);
  const bot = { ...(await loadMember(s.prod))!, userId: `bot:${s.plantId}`, displayName: "בוט לוגיסטיקה" };
  await rejects(correctExtRouteCore(bot, input), /רק מנהל/);
  asUser(s.admin);
  assert.equal(must((await api.correctExtRoute(input as never)) as R<{ moved: number }>).moved, 10);
});

test("an approved purchase order is not changed: the office gets a task; a draft line follows the new quantity", async () => {
  const s = await setup();
  asUser(s.owner);
  must(await mods.setModule({ id: "purchasing", enabled: true }));
  await raw(`insert into purchase_subcontract_prices (id, plant_id, partner_id, center_id, supplier_key, supplier_name, item_key, item_name, basis, price, currency) values ($1, $2, $3, $4, '30002', 'ספק', 'SRV-EXT', 'שירות', 'unit', 0.07, 'ש"ח')`, [crypto.randomUUID(), s.plantId, s.b.partnerId, s.stage]);
  const lines = async () => (await raw(`select l.qty, o.status from purchase_orders o join purchase_lines l on l.order_id = o.id where o.plant_id = $1 and o.auto = 'subcontract'`, [s.plantId])) as { qty: number; status: string }[];
  const r = await sent(s, 800);
  assert.deepEqual((await lines()).map((l) => Number(l.qty)), [800]);
  const prod = (await loadMember(s.prod))!;
  await correctExtRouteCore(prod, { routeId: r.routeId, allocationId: r.allocId, qty: 100, palletWoIds: [], reason: "חלק נשאר" });
  assert.deepEqual((await lines()).map((l) => Number(l.qty)), [700], "the draft follows");
  await raw(`update purchase_orders set status = 'approved', number = 26200555 where plant_id = $1 and auto = 'subcontract'`, [s.plantId]);
  await correctExtRouteCore(prod, { routeId: r.routeId, allocationId: r.allocId, qty: 100, palletWoIds: [], reason: "עוד חלק" });
  assert.deepEqual((await lines()).map((l) => Number(l.qty)), [700], "the approved order keeps the old quantity");
  assert.equal(((await raw(`select count(*)::int as n from tasks where plant_id = $1 and id like 'purchase-sub-qty-%'`, [s.plantId]))[0] as { n: number }).n, 1);
});

test("rule 1 on 'wrongsupplier': a pallet made on a plant machine at the supplier's stage, scanned in the plant, stays in the plant ('return' allocation too)", async () => {
  const s = await setup();
  const r = await sent(s, 500, "return");
  const p = await palletOn(s, r.allocWo, 150, s.prod, s.home.id);
  asUser(s.prod);
  const reply = must(await scan(p.woNo));
  assert.equal(reply.kind, "added");
  assert.equal(reply.kind === "added" && reply.kept?.qty, 150);
  assert.equal(Number((await supplierAlloc(r.routeId)).qty), 350);
});
