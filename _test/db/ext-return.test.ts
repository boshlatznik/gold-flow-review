// ספק חיצוני, P3 (23.11): חזרה מהספק — המחסנאי סורק את המשטחים שהספק סיים, חלקי ומלא; "ישר ללקוח" לא חוזר.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { ensureExtRoutes, extPoSync, extStats, listExtSectionCore, routeExtCore } from "@/lib/mes/api/ext-route";
import { createPallet } from "@/lib/mes/pallet-api";
import * as mods from "@/modules/api";
import { loadMember, PARTNER_JOB } from "@/lib/mes/api/core";
import { stockByOrder } from "@/lib/mes/api/stock";
import { getSql } from "@/lib/db";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
function fails<T>(r: R<T>, re?: RegExp): string {
  assert.equal(r.ok, false, `expected failure, got ok: ${JSON.stringify((r as { data: unknown }).data)?.slice(0, 160)}`);
  const e = (r as { error: string }).error;
  if (re) assert.match(e, re);
  return e;
}

let seq = 0;
async function member(plantId: string, name: string, role: "operator" | "manager", extra: { roles?: string; machineId?: string; partnerId?: string } = {}) {
  const id = `es-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [id, name, `${id}@t.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles, partner_id) values ($1, $2, $3, $4, $5, $6)`, [id, plantId, name, role, extra.roles ?? "", extra.partnerId ?? ""]);
  if (extra.machineId) await raw(`insert into machine_grants (user_id, machine_id) values ($1, $2)`, [id, extra.machineId]);
  return id;
}

/** שלב outsource עם שלוש מכונות (ספק א׳, ספק ב׳, המפעל), משתמש לכל ספק, עובד מפעל, מנהל ייצור (גם המחסנאי הסורק) */
async function setup() {
  const owner = `es-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים', $2, true)`, [owner, `${owner}@t.test`]);
  asUser(owner);
  const plantId = must(await api.bootstrap({ plantName: "מפעל ספקים" })).plantId;
  const stage = must(await api.createStage({ name: "ספק חיצוני", column: 1 })).id;
  must(await api.updateStage({ id: stage, outsource: true } as never));
  const mk = async (name: string, partner: string) => {
    let pid = "";
    if (partner) {
      pid = `part-${crypto.randomUUID().slice(0, 8)}`;
      await raw(`insert into partners (id, plant_id, name, role) values ($1, $2, $3, 'supplier')`, [pid, plantId, partner]);
    }
    const id = `${plantId}-${name}`;
    await raw(`insert into machines (id, plant_id, center_id, name, partner_id) values ($1, $2, $3, $4, $5)`, [id, plantId, stage, name, pid]);
    return { id, partnerId: pid };
  };
  const a = await mk("אמג'ד", "ג.ר אריזות");
  const b = await mk("ספק טז", "חברת ספק טז");
  const home = await mk("הקמה במפעל", "");
  const supA = await member(plantId, "אמג'ד", "operator", { partnerId: a.partnerId, machineId: a.id });
  const supB = await member(plantId, "משקם", "operator", { partnerId: b.partnerId, machineId: b.id });
  const prod = await member(plantId, "מנהל ייצור", "manager", { roles: "production" });
  const worker = await member(plantId, "עובד מפעל", "operator", { machineId: home.id });
  return { owner, plantId, stage, a, b, home, supA, supB, prod, worker };
}
type S = Awaited<ReturnType<typeof setup>>;

async function routed(s: S, parts: { m: { id: string }; qty: number; after?: "return" | "direct" }[], centers?: string[]) {
  asUser(s.owner);
  const total = parts.reduce((n, p) => n + p.qty, 0);
  const jobNo = String(610000 + Math.floor(Math.random() * 60000) + ++seq);
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: `לקוח ${jobNo}`, itemCode: `IT-${jobNo}`, description: "קופסה", qty: total, gross: total, dueDate: "2026-12-01" }));
  await raw(`update orders set spec = $2 where id = $1`, [orderId, JSON.stringify({ unitPrice: 4.5 })]);
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: total, gross: total }));
  must(await api.saveRoute({ woId, centers: centers ?? [s.stage] }));
  must(await api.releaseWork([woId]));
  const route = ((await raw(`select id from ext_routes where wo_id = $1`, [woId])) as { id: string }[])[0]!;
  await routeExtCore((await loadMember(s.prod))!, { routeId: route.id, allocations: parts.map((p) => ({ machineId: p.m.id, qty: p.qty, after: p.after ?? "return" })) });
  const pallets = (await raw(`select a.pallet_wo_id as id, w.wo_no, a.partner_id, a.qty from ext_allocations a join work_orders w on w.id = a.pallet_wo_id where a.route_id = $1 and a.status <> 'cancelled' order by a.qty desc`, [route.id])) as { id: string; wo_no: string; partner_id: string; qty: number }[];
  return { woId, jobNo, orderId, routeId: route.id, pallets };
}
const palletFor = (r: Awaited<ReturnType<typeof routed>>, partnerId: string) => r.pallets.find((p) => p.partner_id === partnerId)!;
const scan = (code: string) => api.scanPallet({ code, samePlace: false } as never) as Promise<R<api.ScanReply>>;
const queue = async (uid: string, stage: string) => {
  asUser(uid);
  return must(await api.listQueue(stage)).map((r) => r.id);
};


/** מודול הרכש דולק, ומחירון לשני הספקים (חשבון בחשבשבת + מחיר) */
async function purchasing(s: S) {
  asUser(s.owner);
  must(await mods.setModule({ id: "purchasing", enabled: true }));
  for (const [m, key, price] of [[s.a, "30001", 0.05], [s.b, "30002", 0.07]] as const) {
    await raw(`insert into purchase_subcontract_prices (id, plant_id, partner_id, center_id, supplier_key, supplier_name, item_key, item_name, basis, price, currency) values ($1, $2, $3, $4, $5, 'ספק', 'SRV-EXT', 'שירות', 'unit', $6, 'ש"ח')`, [crypto.randomUUID(), s.plantId, m.partnerId, s.stage, key, price]);
  }
}
const lines = async (plantId: string) => (await raw(`select o.supplier_key, o.status, o.hash_state, l.qty, l.price, l.job_no from purchase_orders o join purchase_lines l on l.order_id = o.id where o.plant_id = $1 and o.auto = 'subcontract' order by o.supplier_key, l.line_no`, [plantId])) as { supplier_key: string; status: string; hash_state: string; qty: number; price: number; job_no: string }[];

/** הספק מסיים משטח על המכונה שלו: משטח חדש (בן) שיצא מהשלב */
async function supplierFinishes(s: S, allocPallet: string, qty: number) {
  asUser(s.supA);
  const started = await api.getStation({ woId: allocPallet, center: s.stage } as never);
  if (!started.ok) throw new Error(started.error);
  const open = ((await raw(`select count(*)::int as n from runs where work_order_id = $1 and phase in ('setup','run')`, [allocPallet])) as { n: number }[])[0]!.n;
  if (!open) {
    must(await api.startSetup({ woId: allocPallet, machineId: s.a.id }));
    must(await api.startRun(allocPallet));
  }
  const res = must(await createPallet({ woId: allocPallet, qty, print: false } as never));
  return res.destWoNo;
}

test("return: the supplier's finished pallets are scanned back — partial 'N of M', idempotent, and the allocation closes when everything is back; the route closes with its allocations", async () => {
  const s = await setup();
  const r = await routed(s, [{ m: s.a, qty: 600 }, { m: s.home, qty: 100 }]);
  const pa = palletFor(r, s.a.partnerId);
  asUser(s.prod);
  must(await scan(pa.wo_no));
  const p1 = await supplierFinishes(s, pa.id, 400);
  asUser(s.prod);
  const back1 = must(await scan(p1));
  assert.deepEqual([back1.kind, back1.kind === "extReturn" && back1.returned, back1.kind === "extReturn" && back1.of, back1.kind === "extReturn" && back1.done], ["extReturn", 400, 600, false]);
  const alloc = async () => (await raw(`select status, returned_qty from ext_allocations where pallet_wo_id = $1`, [pa.id]))[0] as { status: string; returned_qty: number };
  assert.deepEqual([(await alloc()).status, Number((await alloc()).returned_qty)], ["returned", 400]);
  assert.notEqual(must(await scan(p1)).kind, "extReturn", "a second scan of a received pallet is an ordinary scan (it is not 'already returned' forever)");
  assert.equal(Number((await alloc()).returned_qty), 400, "and it is not counted twice");
  const stats = await extStats(await getSql(), s.plantId);
  assert.deepEqual([stats.atSuppliers, stats.partial], [1, 1], "at a supplier, and partly returned");
  const section = await listExtSectionCore(await getSql(), s.plantId);
  assert.equal(section.rows.find((x) => x.routeId === r.routeId)!.allocations.find((a) => a.partnerId)!.returnedQty, 400);
  const p2 = await supplierFinishes(s, pa.id, 200);
  asUser(s.prod);
  const back2 = must(await scan(p2));
  assert.deepEqual([back2.kind === "extReturn" && back2.returned, back2.kind === "extReturn" && back2.done], [600, true]);
  assert.equal((await alloc()).status, "done");
  // the in-house part finishes in the plant; then the whole route is done
  asUser(s.worker);
  const house = palletFor(r, "");
  must(await api.startSetup({ woId: house.id, machineId: s.home.id }));
  must(await api.startRun(house.id));
  must(await api.finishStep({ woId: house.id } as never));
  await ensureExtRoutes(await getSql(), s.plantId);
  assert.equal(((await raw(`select status from ext_routes where id = $1`, [r.routeId]))[0] as { status: string }).status, "done");
});

test("'straight to the customer': a warehouse scan of a pallet the supplier recorded is refused with a code and never opens a customer draft; the allocation closes only when the SUPPLIER's own delivery note is issued, not on any other note", async () => {
  const s = await setup();
  const r = await routed(s, [{ m: s.a, qty: 300, after: "direct" }]);
  const pa = palletFor(r, s.a.partnerId);
  asUser(s.prod);
  must(await scan(pa.wo_no));
  const out = await supplierFinishes(s, pa.id, 300);
  // the supplier's log names the pallet (a sign alone no longer refuses: the owner 7.12, 1003481 — ext-plant-scan-1003481.test.ts)
  const routeId = ((await raw(`select route_id, id from ext_allocations where pallet_wo_id = $1`, [pa.id]))[0] as { route_id: string; id: string });
  await raw(`insert into ext_events (plant_id, route_id, allocation_id, by_id, by_name, action, detail) values ($1, $2, $3, $4, 'אמג''ד', 'note', $5::jsonb)`, [s.plantId, routeId.route_id, routeId.id, s.supA, JSON.stringify({ pallet: out })]);
  asUser(s.prod);
  const reply = must(await scan(out));
  assert.deepEqual([reply.kind, reply.kind === "extRefused" && reply.code, reply.kind === "extRefused" && reply.where], ["extRefused", "direct", "event"]);
  assert.equal(((await raw(`select count(*)::int as n from ship_scans where plant_id = $1`, [s.plantId]))[0] as { n: number }).n, 0, "no customer draft from our warehouse");
  const outId = ((await raw(`select id from work_orders where wo_no = $1 and plant_id = $2`, [out, s.plantId]))[0] as { id: string }).id;
  assert.equal(((await raw(`select returned_qty from ext_allocations where pallet_wo_id = $1`, [pa.id]))[0] as { returned_qty: number }).returned_qty, 0);
  const status = async () => ((await raw(`select status from ext_allocations where pallet_wo_id = $1`, [pa.id]))[0] as { status: string }).status;
  // a note that is not the supplier's (the plant's own, or a draft / cancelled one) does not close it
  for (const [no, st, partner] of [["26/M99001", "issued", ""], ["26/M99002", "draft", s.a.partnerId], ["26/M99003", "cancelled", s.a.partnerId]] as const) {
    const id = crypto.randomUUID();
    await raw(`insert into deliveries (id, plant_id, doc_no, customer, status, partner_id) values ($1, $2, $3, 'לקוח', $4, $5)`, [id, s.plantId, no, st, partner]);
    await raw(`insert into delivery_pallets (delivery_id, wo_id, plant_id, wo_no, order_id, qty) values ($1, $2, $3, $4, $5, 300)`, [id, outId, s.plantId, out, r.orderId]);
  }
  await ensureExtRoutes(await getSql(), s.plantId);
  assert.equal(await status(), "at_supplier", "still open (the supplier is working on it)");
  // the supplier's own issued note (the /supplier-sign path: the office issues the draft the supplier sent)
  const note = crypto.randomUUID();
  await raw(`insert into deliveries (id, plant_id, doc_no, customer, status, partner_id) values ($1, $2, '26/M99004', 'לקוח', 'issued', $3)`, [note, s.plantId, s.a.partnerId]);
  await raw(`insert into delivery_pallets (delivery_id, wo_id, plant_id, wo_no, order_id, qty) values ($1, $2, $3, $4, $5, 300)`, [note, outId, s.plantId, out, r.orderId]);
  await ensureExtRoutes(await getSql(), s.plantId);
  assert.equal(await status(), "done");
});


test("a returned pallet is received into the next in-house step: it is grey (not in the queue, cannot be started) until the receiving scan, and the receipt does not block its later customer scan", async () => {
  const s = await setup();
  // a packing machine in the plant
  const packId = ((await raw(`select id from machines where plant_id = $1 and center_id = 'pack' limit 1`, [s.plantId])) as { id: string }[])[0]!.id;
  await raw(`insert into machine_grants (user_id, machine_id) values ($1, $2)`, [s.worker, packId]);
  const r = await routed(s, [{ m: s.a, qty: 300 }], [s.stage, "pack"]);
  const pa = palletFor(r, s.a.partnerId);
  asUser(s.prod);
  must(await scan(pa.wo_no));
  const out = await supplierFinishes(s, pa.id, 300);
  const outId = ((await raw(`select id from work_orders where wo_no = $1 and plant_id = $2`, [out, s.plantId]))[0] as { id: string }).id;
  assert.deepEqual(((await raw(`select center_id from route_steps where work_order_id = $1 and status = 'active'`, [outId])) as { center_id: string }[]).map((x) => x.center_id), ["pack"]);
  // on its way back: grey
  assert.ok(!(await queue(s.worker, "pack")).includes(outId), "not in the packing queue before it is received");
  asUser(s.worker);
  fails(await api.startSetup({ woId: outId, machineId: packId }), /בדרך חזרה/);
  // received
  asUser(s.prod);
  const back = must(await scan(out));
  assert.deepEqual([back.kind, back.kind === "extReturn" && back.returned], ["extReturn", 300]);
  assert.ok((await queue(s.worker, "pack")).includes(outId), "now it is at packing");
  asUser(s.worker);
  must(await api.startSetup({ woId: outId, machineId: packId }));
  // a scan of it later is an ordinary scan, not 'already returned'
  asUser(s.prod);
  const again = await scan(out);
  assert.notEqual(again.ok && again.data.kind, "extReturn");
});

test("refusals are codes, never a customer draft: the wrong supplier's machine; and a supplier user scanning another supplier's pallet learns nothing", async () => {
  const s = await setup();
  const r = await routed(s, [{ m: s.a, qty: 200 }, { m: s.b, qty: 100 }]);
  const pa = palletFor(r, s.a.partnerId);
  asUser(s.prod);
  must(await scan(pa.wo_no));
  const out = await supplierFinishes(s, pa.id, 200);
  // the pallet's record says it came off B's machine, but it belongs to A's allocation
  await raw(`update pallets set machine_name = $2 where dest_wo_id = (select id from work_orders where wo_no = $1 and plant_id = $3)`, [out, "ספק טז", s.plantId]);
  asUser(s.prod);
  const reply = must(await scan(out));
  assert.deepEqual([reply.kind, reply.kind === "extRefused" && reply.code], ["extRefused", "wrongsupplier"]);
  assert.equal(((await raw(`select count(*)::int as n from ship_scans where plant_id = $1`, [s.plantId]))[0] as { n: number }).n, 0);
  await raw(`update pallets set machine_name = $2 where dest_wo_id = (select id from work_orders where wo_no = $1 and plant_id = $3)`, [out, "אמג'ד", s.plantId]);
  // supplier B scanning A's pallet: a generic refusal
  asUser(s.supB);
  const e = fails(await scan(out));
  assert.match(e, /לא יצא אצלכם/);
  // the refusal may name the scanned pallet; its job number is random per run and may hold "200", so look for the quantity in what is left
  const outJob = /\d+/.exec(out)![0];
  assert.doesNotMatch(e.replaceAll(outJob, ""), /ג\.ר|לקוח|200/);
});

test("stock: a pallet at a supplier (sent, there, or finished and not yet received / going straight to the customer) is 'אצל ספק' work in progress, not finished stock", async () => {
  const s = await setup();
  const r = await routed(s, [{ m: s.a, qty: 300 }, { m: s.home, qty: 100 }]);
  const pa = palletFor(r, s.a.partnerId);
  const stock = async () => (await stockByOrder(s.plantId, [r.orderId], await getSql())).get(r.orderId)!;
  assert.deepEqual([(await stock()).atSupplier, (await stock()).ready], [0, 0], "routed, still in our warehouse");
  asUser(s.prod);
  must(await scan(pa.wo_no));
  assert.deepEqual([(await stock()).atSupplier, (await stock()).ready, (await stock()).available], [300, 0, 0], "sent: at the supplier");
  const out = await supplierFinishes(s, pa.id, 300);
  assert.deepEqual([(await stock()).atSupplier, (await stock()).ready], [300, 0], "finished at the supplier, not received: still not our stock");
  asUser(s.prod);
  must(await scan(out));
  assert.deepEqual([(await stock()).atSupplier, (await stock()).ready], [0, 300], "received: now finished stock");
  // straight to the customer: our stock only while no supplier note / scan / log is on the pallet (CTO 9.12, 1003481: a pallet standing
  // in our ship queue with only the supplier's sign is counted ours — the scan and the office note take it off the supplier)
  const d = await routed(s, [{ m: s.a, qty: 200, after: "direct" }]);
  const pd = palletFor(d, s.a.partnerId);
  asUser(s.prod);
  must(await scan(pd.wo_no));
  await supplierFinishes(s, pd.id, 200);
  const sd = (await stockByOrder(s.plantId, [d.orderId], await getSql())).get(d.orderId)!;
  assert.deepEqual([sd.atSupplier, sd.ready, sd.available], [0, 200, 200]);
});
