// ספק חיצוני, P2 (23.11): הסריקה במחסן מעבירה משטח שנותב לספק אל התחנה שלו — בלי טיוטה ובלי תעודת משלוח, ורק הספק שנבחר רואה אותו.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { routeExtCore } from "@/lib/mes/api/ext-route";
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

async function routed(s: S, parts: { m: { id: string }; qty: number; after?: "return" | "direct" }[]) {
  asUser(s.owner);
  const total = parts.reduce((n, p) => n + p.qty, 0);
  const jobNo = String(610000 + Math.floor(Math.random() * 60000) + ++seq);
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: `לקוח ${jobNo}`, itemCode: `IT-${jobNo}`, description: "קופסה", qty: total, gross: total, dueDate: "2026-12-01" }));
  await raw(`update orders set spec = $2 where id = $1`, [orderId, JSON.stringify({ unitPrice: 4.5 })]);
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: total, gross: total }));
  must(await api.saveRoute({ woId, centers: [s.stage] }));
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

test("the warehouse scan moves a routed pallet to its supplier: status, who and when, no delivery draft and no delivery note; a second scan answers the same; the pallet then sits in that supplier's queue and only there", async () => {
  const s = await setup();
  const r = await routed(s, [{ m: s.a, qty: 600 }, { m: s.b, qty: 300 }, { m: s.home, qty: 100 }]);
  const pa = palletFor(r, s.a.partnerId);
  asUser(s.prod);
  const reply = must(await scan(pa.wo_no));
  assert.deepEqual([reply.kind, reply.kind === "ext" && reply.partnerName, reply.kind === "ext" && reply.already], ["ext", "ג.ר אריזות", false]);
  const alloc = ((await raw(`select status, scanned_by_name, scanned_at from ext_allocations where pallet_wo_id = $1`, [pa.id])) as { status: string; scanned_by_name: string; scanned_at: string | null }[])[0]!;
  assert.deepEqual([alloc.status, alloc.scanned_by_name, Boolean(alloc.scanned_at)], ["shipped_to_supplier", "מנהל ייצור", true]);
  assert.equal(((await raw(`select count(*)::int as n from ship_scans where plant_id = $1`, [s.plantId]))[0] as { n: number }).n, 0, "no delivery draft");
  assert.equal(((await raw(`select count(*)::int as n from deliveries where plant_id = $1`, [s.plantId]))[0] as { n: number }).n, 0, "no delivery note");
  const again = must(await scan(pa.wo_no));
  assert.equal(again.kind === "ext" && again.already, true, "idempotent, no error");
  assert.equal(((await raw(`select count(*)::int as n from ext_events where allocation_id = (select id from ext_allocations where pallet_wo_id = $1) and action = 'scan_out'`, [pa.id]))[0] as { n: number }).n, 1);
  // now it is in A's queue, not in B's, and not in-house
  assert.deepEqual(await queue(s.supA, s.stage), [pa.id]);
  // B sees only its own (routed to it, not scanned yet — owner 30.11), never A's
  assert.deepEqual(await queue(s.supB, s.stage), [palletFor(r, s.b.partnerId).id]);
  assert.ok(!(await queue(s.worker, s.stage)).includes(pa.id));
  // the supplier starts working on it: at_supplier
  asUser(s.supA);
  must(await api.startSetup({ woId: pa.id, machineId: s.a.id }));
  assert.equal(((await raw(`select status from ext_allocations where pallet_wo_id = $1`, [pa.id]))[0] as { status: string }).status, "at_supplier");
});

test("refusals come as codes: not routed yet, and in-house work is not scanned for shipping; a supplier user never scans a pallet out to itself", async () => {
  const s = await setup();
  const r = await routed(s, [{ m: s.a, qty: 500 }, { m: s.home, qty: 200 }]);
  const house = palletFor(r, "");
  const pa = palletFor(r, s.a.partnerId);
  asUser(s.prod);
  const inhouse = must(await scan(house.wo_no));
  assert.deepEqual([inhouse.kind, inhouse.kind === "extRefused" && inhouse.code], ["extRefused", "inhouse"]);
  // a job that arrived and was never routed
  asUser(s.owner);
  const jobNo = String(680000 + ++seq);
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח", itemCode: "IT-U", description: "קופסה", qty: 50, gross: 50, dueDate: "2026-12-01" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 50, gross: 50 }));
  must(await api.saveRoute({ woId, centers: [s.stage] }));
  must(await api.releaseWork([woId]));
  asUser(s.prod);
  const unrouted = must(await scan(jobNo));
  assert.deepEqual([unrouted.kind, unrouted.kind === "extRefused" && unrouted.code], ["extRefused", "unrouted"]);
  // the supplier's own user cannot ship the pallet to itself
  asUser(s.supA);
  fails(await scan(pa.wo_no));
  assert.equal(((await raw(`select status from ext_allocations where pallet_wo_id = $1`, [pa.id]))[0] as { status: string }).status, "routed", "still waiting in our warehouse");
});

test("a pallet that went to a supplier is not plant stock: it is not counted as ready on the order", async () => {
  const s = await setup();
  const r = await routed(s, [{ m: s.a, qty: 400 }, { m: s.home, qty: 100 }]);
  asUser(s.prod);
  must(await scan(palletFor(r, s.a.partnerId).wo_no));
  const stock = (await stockByOrder(s.plantId, [r.orderId], await getSql())).get(r.orderId);
  assert.equal(stock?.ready ?? 0, 0, "waiting at the supplier / in the plant is WIP, not finished stock");
});

test("a supplier finishes its own job at the outsource stage, then creates and scans the output pallets for its own supplier delivery note (today's ג.ר flow): the outsource rule does not lock it out", async () => {
  const s = await setup();
  const r = await routed(s, [{ m: s.a, qty: 600, after: "direct" }, { m: s.b, qty: 100 }]);
  const pa = palletFor(r, s.a.partnerId);
  asUser(s.prod);
  must(await scan(pa.wo_no));
  asUser(s.supA);
  must(await api.startSetup({ woId: pa.id, machineId: s.a.id }));
  must(await api.startRun(pa.id));
  const { createPallet } = await import("@/lib/mes/pallet-api");
  must(await createPallet({ woId: pa.id, qty: 250, print: false } as never));
  const out = ((await raw(`select w.id, w.wo_no from pallets p join work_orders w on w.id = p.dest_wo_id where p.source_wo_id = $1 and p.machine_name = $2 order by p.created_at`, [pa.id, "אמג'ד"])) as { id: string; wo_no: string }[]);
  assert.ok(out.length >= 1, "an output pallet exists");
  // it has no allocation; the supplier still opens its station, and scans it for its own note
  assert.equal(((await raw(`select count(*)::int as n from ext_allocations where pallet_wo_id = $1`, [out[0]!.id]))[0] as { n: number }).n, 0);
  const { assertPartnerWo } = await import("@/lib/mes/api/core");
  await assert.rejects(assertPartnerWo((await loadMember(s.supB))!, out[0]!.id), new RegExp(PARTNER_JOB), "but B cannot touch it");
  const mine = await scan(out[0]!.wo_no);
  assert.equal(mine.ok, true, mine.ok ? "" : (mine as { error: string }).error);
  assert.notEqual(mine.ok && mine.data.kind, "ext", "a normal supplier scan, not a routing step");
  // finish the step: the rest of its job comes out and is scanned the same way
  must(await api.finishStep({ woId: pa.id } as never));
  const after = ((await raw(`select w.wo_no from pallets p join work_orders w on w.id = p.dest_wo_id where p.machine_name = $1 and p.dest_wo_id <> $2 order by w.wo_no`, ["אמג'ד", pa.id])) as { wo_no: string }[]);
  for (const p of after.filter((x) => x.wo_no !== out[0]!.wo_no)) {
    const res = await scan(p.wo_no);
    assert.equal(res.ok, true, `supplier scans ${p.wo_no}: ${res.ok ? "" : (res as { error: string }).error}`);
  }
  // it never sees B's job
  asUser(s.supA);
  fails(await api.getStation({ woId: palletFor(r, s.b.partnerId).id, center: s.stage } as never) as R<unknown>, new RegExp(PARTNER_JOB));
});

test("work already at the supplier (auto-routed at_supplier) stays visible to it and workable; a returned or received pallet falls through to the normal scan", async () => {
  const s = await setup();
  asUser(s.owner);
  const jobNo = String(690000 + ++seq);
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח", itemCode: "IT-W", description: "קופסה", qty: 400, gross: 400, dueDate: "2026-12-01" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 400, gross: 400 }));
  must(await api.saveRoute({ woId, centers: [s.stage] }));
  must(await api.releaseWork([woId]));
  // before the routing screen existed: the plant's manager started it on the supplier's machine
  const { ensureExtRoutes } = await import("@/lib/mes/api/ext-route");
  await raw(`delete from ext_routes where wo_id = $1`, [woId]);
  const step = ((await raw(`select id from route_steps where work_order_id = $1`, [woId])) as { id: string }[])[0]!.id;
  await raw(`insert into runs (id, plant_id, work_order_id, step_id, machine_id, operator_id, phase, good_qty, started_at) values ($1, $2, $3, $4, $5, $6, 'run', 0, now())`, [crypto.randomUUID(), s.plantId, woId, step, s.a.id, s.owner]);
  await ensureExtRoutes(await getSql(), s.plantId);
  assert.equal(((await raw(`select status from ext_allocations where pallet_wo_id = $1`, [woId]))[0] as { status: string }).status, "at_supplier");
  assert.deepEqual(await queue(s.supA, s.stage), [woId], "visible to the supplier it is at");
  assert.deepEqual(await queue(s.supB, s.stage), []);
  asUser(s.supA);
  must(await api.getStation({ woId, center: s.stage } as never));
  // a warehouse scan of a pallet already at the supplier answers 'already sent' ...
  asUser(s.prod);
  const sent = must(await scan(jobNo));
  assert.equal(sent.kind === "ext" && sent.already, true);
  // ... but once it has come back (returned / received) the normal scan takes over: no 'already sent' answer
  for (const st of ["returned", "received"]) {
    await raw(`update ext_allocations set status = $2 where pallet_wo_id = $1`, [woId, st]);
    const reply = await scan(jobNo);
    assert.notEqual(reply.ok && reply.data.kind, "ext", `${st}: not an ext reply`);
    assert.notEqual(reply.ok && reply.data.kind, "extRefused", `${st}: not refused as ext`);
  }
});
