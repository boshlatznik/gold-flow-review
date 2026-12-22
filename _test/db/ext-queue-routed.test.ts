// ספק חיצוני (בעלים 30.11, צילומי מסך): "נותב לספק חיצוני אבל לא מופיע אצלו" — /ship › לספק חיצוני הראה "נותב" (ג.ר, ספק טז), והתור של אמג׳ד ריק: הספק ראה רק מה שנסרק במחסן.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { routeExtCore } from "@/lib/mes/api/ext-route";
import { loadMember, PARTNER_JOB } from "@/lib/mes/api/core";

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

test("routed to a supplier = in that supplier's queue right away, before any warehouse scan; only its own: not the other supplier's, not in-house, not unrouted", async () => {
  const s = await setup();
  // like 192380 (ג.ר, חוזר אלינו) and 1003310/1/1 (ספק טז ישר ללקוח + 240 במפעל)
  const gr = await routed(s, [{ m: s.a, qty: 4350, after: "return" }]);
  const mixed = await routed(s, [{ m: s.b, qty: 760, after: "direct" }, { m: s.home, qty: 240 }]);
  asUser(s.owner);
  const pending = String(690000 + ++seq);
  const { id: orderId } = must(await api.createOrder({ jobNo: pending, orderNo: `PO-${pending}`, customer: "לקוח", itemCode: "IT-P", description: "קופסה", qty: 70, gross: 70, dueDate: "2026-12-01" }));
  const { id: pendingWo } = must(await api.advanceOrder({ orderId, qty: 70, gross: 70 }));
  must(await api.saveRoute({ woId: pendingWo, centers: [s.stage] }));
  must(await api.releaseWork([pendingWo]));
  const statuses = (await raw(`select distinct status from ext_allocations where plant_id = $1`, [s.plantId])) as { status: string }[];
  assert.deepEqual(statuses.map((x) => x.status), ["routed"], "nothing was scanned at the warehouse");
  assert.deepEqual(await queue(s.supA, s.stage), [palletFor(gr, s.a.partnerId).id], "אמג׳ד (ג.ר) sees the job routed to ג.ר");
  assert.deepEqual(await queue(s.supB, s.stage), [palletFor(mixed, s.b.partnerId).id], "ספק טז sees only its part");
  const worker = await queue(s.worker, s.stage);
  assert.deepEqual(worker, [palletFor(mixed, "").id], "the plant's worker: only the in-house 240");
  // the supplier opens its job (no prices), not the other supplier's
  asUser(s.supA);
  const own = must(await api.getStation({ woId: palletFor(gr, s.a.partnerId).id, center: s.stage } as never)) as { wo: { spec: Record<string, unknown> } };
  assert.ok(!own.wo.spec.unitPrice);
  fails(await api.getStation({ woId: palletFor(mixed, s.b.partnerId).id, center: s.stage } as never) as R<unknown>, new RegExp(PARTNER_JOB));
});

test("a supplier that starts a routed (unscanned) job makes it 'at the supplier': the route is locked, and a later warehouse scan answers 'already sent'", async () => {
  const s = await setup();
  const gr = await routed(s, [{ m: s.a, qty: 500, after: "return" }]);
  const pa = palletFor(gr, s.a.partnerId);
  asUser(s.supA);
  must(await api.startSetup({ woId: pa.id, machineId: s.a.id }));
  const alloc = ((await raw(`select status from ext_allocations where pallet_wo_id = $1`, [pa.id])) as { status: string }[])[0]!;
  assert.equal(alloc.status, "at_supplier");
  assert.equal(((await raw(`select count(*)::int as n from ext_events where route_id = $1 and action = 'arrive'`, [gr.routeId]))[0] as { n: number }).n, 1);
  await assert.rejects(routeExtCore((await loadMember(s.prod))!, { routeId: gr.routeId, allocations: [{ machineId: s.home.id, qty: 500, after: "return" }] }), /כבר נסרק/);
  asUser(s.prod);
  const sent = must(await scan(pa.wo_no));
  assert.equal(sent.kind === "ext" && sent.already, true);
  assert.deepEqual(await queue(s.supA, s.stage), [pa.id], "still in its queue");
});
