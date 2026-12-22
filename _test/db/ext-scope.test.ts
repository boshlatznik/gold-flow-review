// ספק חיצוני, P2 (23.11): סינון לפי ספק בשלב outsource — ספק רואה רק מה שנותב אליו (מהניתוב, בעלים 30.11); מנהל הייצור והבעלים רואים הכל; עובד מפעל רק יעדים של המפעל.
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

test("§3 (a)(f): each supplier sees only what was routed to it (scanned or not, owner 30.11): not the other supplier's, not in-house, not unrouted — the live leak is closed", async () => {
  const s = await setup();
  const r = await routed(s, [{ m: s.a, qty: 300 }, { m: s.b, qty: 200 }, { m: s.home, qty: 100 }]);
  const un = await routed(s, [{ m: s.a, qty: 50 }]);
  asUser(s.owner);
  const pending = String(690000 + ++seq);
  const { id: orderId } = must(await api.createOrder({ jobNo: pending, orderNo: `PO-${pending}`, customer: "לקוח", itemCode: "IT-P", description: "קופסה", qty: 70, gross: 70, dueDate: "2026-12-01" }));
  const { id: pendingWo } = must(await api.advanceOrder({ orderId, qty: 70, gross: 70 }));
  must(await api.saveRoute({ woId: pendingWo, centers: [s.stage] }));
  must(await api.releaseWork([pendingWo]));
  assert.deepEqual((await queue(s.supA, s.stage)).sort(), [palletFor(r, s.a.partnerId).id, un.pallets[0]!.id].sort(), "routed to A: visible before the scan (owner 30.11)");
  asUser(s.prod);
  must(await scan(palletFor(r, s.a.partnerId).wo_no));
  must(await scan(palletFor(r, s.b.partnerId).wo_no));
  assert.deepEqual((await queue(s.supA, s.stage)).sort(), [palletFor(r, s.a.partnerId).id, un.pallets[0]!.id].sort(), "A: only its own (scanned 300, unscanned 50) — not B's, not in-house, not the unrouted job");
  assert.deepEqual(await queue(s.supB, s.stage), [palletFor(r, s.b.partnerId).id]);
  assert.ok(un.pallets.length === 1);
  // (d)(e): the production manager and the owner see everything; the in-house operator sees only in-house work
  const everything = (await raw(`select w.id from work_orders w join route_steps st on st.work_order_id = w.id where w.plant_id = $1 and st.center_id = $2 and st.status = 'active' and w.status = 'released' and not exists (select 1 from ext_routes er where er.step_id = st.id and er.status = 'pending_routing')`, [s.plantId, s.stage])) as { id: string }[];
  assert.deepEqual((await queue(s.prod, s.stage)).sort(), everything.map((x) => x.id).sort());
  assert.deepEqual((await queue(s.owner, s.stage)).sort(), everything.map((x) => x.id).sort());
  const worker = await queue(s.worker, s.stage);
  assert.ok(worker.includes(palletFor(r, "").id));
  assert.ok(!worker.includes(palletFor(r, s.a.partnerId).id) && !worker.includes(palletFor(r, s.b.partnerId).id));
});

test("§3 (b)(g): a supplier cannot open, start, report or finish another party's pallet; its own opens, without prices", async () => {
  const s = await setup();
  const r = await routed(s, [{ m: s.a, qty: 300 }, { m: s.b, qty: 200 }, { m: s.home, qty: 100 }]);
  asUser(s.prod);
  must(await scan(palletFor(r, s.a.partnerId).wo_no));
  must(await scan(palletFor(r, s.b.partnerId).wo_no));
  const mine = palletFor(r, s.a.partnerId);
  const others = [palletFor(r, s.b.partnerId), palletFor(r, ""), ...(await routed(s, [{ m: s.b, qty: 40 }])).pallets];
  asUser(s.supA);
  const own = must(await api.getStation({ woId: mine.id, center: s.stage } as never)) as { wo: { spec: Record<string, unknown> } };
  assert.ok(!own.wo.spec.unitPrice, "prices stay hidden");
  for (const o of others) {
    fails(await api.getStation({ woId: o.id, center: s.stage } as never) as R<unknown>, new RegExp(PARTNER_JOB));
    fails(await api.startSetup({ woId: o.id, machineId: s.a.id }), new RegExp(PARTNER_JOB));
    fails(await api.startRun(o.id), new RegExp(PARTNER_JOB));
    fails(await api.finishStep({ woId: o.id } as never), new RegExp(PARTNER_JOB));
    const found = await api.findScannedJob({ code: o.wo_no, centerId: s.stage } as never);
    assert.equal(found.ok ? found.data === null : /לא נמצא/.test(found.error), true);
  }
  // the pallet scan screen: another supplier's pallet leaks nothing
  const scanned = palletFor(r, s.b.partnerId).wo_no;
  const err = fails((await scan(scanned)) as R<unknown>);
  // the message names the job that was scanned (the supplier typed it): its number is random per run and may hold "200" or "300" by chance
  // (620031, CI 25.11), so the quantities are looked for in what is left
  const jobNo = /\d+/.exec(scanned)![0];
  assert.match(err, new RegExp(jobNo), "the message names the scanned job");
  assert.doesNotMatch(err.replaceAll(jobNo, ""), /לקוח|IT-|PO-|200|300/);
});
