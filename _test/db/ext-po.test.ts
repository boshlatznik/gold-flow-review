// ספק חיצוני, P3 (23.11): יעד אצל ספק פותח שורה בטיוטת הזמנת הרכש שלו (מודול הרכש). הטיוטה אף פעם לא מאושרת ולא נשלחת לחשבשבת על ידי הקוד הזה.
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


/** מודול הרכש דולק, ומחירון לשני הספקים (חשבון בחשבשבת + מחיר) */
async function purchasing(s: S) {
  asUser(s.owner);
  must(await mods.setModule({ id: "purchasing", enabled: true }));
  for (const [m, key, price] of [[s.a, "30001", 0.05], [s.b, "30002", 0.07]] as const) {
    await raw(`insert into purchase_subcontract_prices (id, plant_id, partner_id, center_id, supplier_key, supplier_name, item_key, item_name, basis, price, currency) values ($1, $2, $3, $4, $5, 'ספק', 'SRV-EXT', 'שירות', 'unit', $6, 'ש"ח')`, [crypto.randomUUID(), s.plantId, m.partnerId, s.stage, key, price]);
  }
}
const lines = async (plantId: string) => (await raw(`select o.supplier_key, o.status, o.hash_state, l.qty, l.price, l.job_no from purchase_orders o join purchase_lines l on l.order_id = o.id where o.plant_id = $1 and o.auto = 'subcontract' order by o.supplier_key, l.line_no`, [plantId])) as { supplier_key: string; status: string; hash_state: string; qty: number; price: number; job_no: string }[];

test("routing to suppliers opens a line in each supplier's DRAFT purchase order with the price-list price; in-house opens none; nothing is approved, queued or sent to Hashavshevet — even with hash_auto on", async () => {
  const s = await setup();
  await purchasing(s);
  await raw(`insert into purchase_settings (plant_id, hash_auto) values ($1, true) on conflict (plant_id) do update set hash_auto = true`, [s.plantId]);
  const r = await routed(s, [{ m: s.a, qty: 600 }, { m: s.b, qty: 300 }, { m: s.home, qty: 100 }]);
  const l = await lines(s.plantId);
  assert.deepEqual(l.map((x) => [x.supplier_key, x.status, Number(x.qty), Number(x.price)]), [["30001", "draft", 600, 0.05], ["30002", "draft", 300, 0.07]]);
  assert.ok(l.every((x) => x.hash_state === "" || x.hash_state == null), "no Hashavshevet queue without a human approval");
  const allocs = (await raw(`select partner_id, po_id, po_line_id from ext_allocations where route_id = $1 order by qty desc`, [r.routeId])) as { partner_id: string; po_id: string | null; po_line_id: string | null }[];
  assert.deepEqual(allocs.map((a) => [a.partner_id === "", Boolean(a.po_id), Boolean(a.po_line_id)]), [[false, true, true], [false, true, true], [true, false, false]]);
  // idempotent: the same routing again opens no second line
  await extPoSync(s.plantId, r.routeId, []);
  assert.equal((await lines(s.plantId)).length, 2);
  // the section shows the PO state
  const section = await listExtSectionCore(await getSql(), s.plantId);
  const view = section.rows.find((x) => x.routeId === r.routeId)!;
  const withPo = view.allocations.filter((a) => a.partnerId);
  assert.ok(withPo.every((a) => a.po?.status === "draft"));
  assert.equal(view.allocations.find((a) => !a.partnerId)!.po, null);
  // no purchase order is ever approved by this feature
  assert.equal(((await raw(`select count(*)::int as n from purchase_orders where plant_id = $1 and status <> 'draft'`, [s.plantId]))[0] as { n: number }).n, 0);
  // the module turned off: the section shows no PO (the socket answers empty), the rows stay, and turning it on continues from there
  asUser(s.owner);
  must(await mods.setModule({ id: "purchasing", enabled: false }));
  const off = (await listExtSectionCore(await getSql(), s.plantId)).rows.find((x) => x.routeId === r.routeId)!;
  assert.ok(off.allocations.every((a) => a.po === null));
  assert.equal((await lines(s.plantId)).length, 2);
  must(await mods.setModule({ id: "purchasing", enabled: true }));
  const on = (await listExtSectionCore(await getSql(), s.plantId)).rows.find((x) => x.routeId === r.routeId)!;
  assert.ok(on.allocations.filter((a) => a.partnerId).every((a) => a.po?.status === "draft"));
});

test("routing again takes the old draft lines out and opens the new ones; an approved order keeps its line and the office gets a task; no price in the list: a task and no PO; purchasing off: routing works with no PO", async () => {
  const s = await setup();
  await purchasing(s);
  const r = await routed(s, [{ m: s.a, qty: 500 }, { m: s.home, qty: 100 }]);
  assert.equal((await lines(s.plantId)).length, 1);
  asUser(s.owner);
  await routeExtCore((await loadMember(s.prod))!, { routeId: r.routeId, allocations: [{ machineId: s.b.id, qty: 600, after: "return" }] });
  assert.deepEqual((await lines(s.plantId)).map((x) => [x.supplier_key, Number(x.qty)]), [["30002", 600]], "A's draft line is gone, B's opened");
  // an approved order is not touched: a task for the office instead
  const poId = ((await raw(`select id from purchase_orders where plant_id = $1 and supplier_key = '30002'`, [s.plantId]))[0] as { id: string }).id;
  await raw(`update purchase_orders set status = 'approved', number = 26200101 where id = $1`, [poId]);
  await routeExtCore((await loadMember(s.prod))!, { routeId: r.routeId, allocations: [{ machineId: s.a.id, qty: 600, after: "return" }] });
  assert.equal(((await raw(`select count(*)::int as n from purchase_lines where order_id = $1`, [poId]))[0] as { n: number }).n, 1, "the approved order keeps its line");
  assert.equal(((await raw(`select count(*)::int as n from tasks where plant_id = $1 and id like 'purchase-sub-cancel-%'`, [s.plantId]))[0] as { n: number }).n, 1);
  // no price list for B → no PO line, a task, routing still works
  const s2 = await setup();
  asUser(s2.owner);
  must(await mods.setModule({ id: "purchasing", enabled: true }));
  const r2 = await routed(s2, [{ m: s2.a, qty: 100 }]);
  assert.equal((await lines(s2.plantId)).length, 0);
  assert.equal(((await raw(`select count(*)::int as n from tasks where plant_id = $1 and id like 'purchase-sub-missing-%'`, [s2.plantId]))[0] as { n: number }).n, 1);
  assert.equal(((await raw(`select status from ext_routes where id = $1`, [r2.routeId]))[0] as { status: string }).status, "routed");
  // purchasing off: nothing opens, nothing breaks
  const s3 = await setup();
  const r3 = await routed(s3, [{ m: s3.a, qty: 100 }]);
  assert.equal(((await raw(`select count(*)::int as n from purchase_orders where plant_id = $1`, [s3.plantId]))[0] as { n: number }).n, 0);
  assert.equal(((await raw(`select po_id from ext_allocations where route_id = $1`, [r3.routeId]))[0] as { po_id: string | null }).po_id, null);
});

test("re-routing after the first supplier's order was approved: the new supplier gets its OWN draft (not the old order), and the old approved line stays with a task", async () => {
  const s = await setup();
  await purchasing(s);
  // 500 + 100 → everything to B (600) → B's order approved → everything to A (600)
  const r = await routed(s, [{ m: s.a, qty: 500 }, { m: s.b, qty: 100 }]);
  assert.equal((await lines(s.plantId)).length, 2);
  const prod = (await loadMember(s.prod))!;
  await routeExtCore(prod, { routeId: r.routeId, allocations: [{ machineId: s.b.id, qty: 600 }] });
  const bOrder = ((await raw(`select id from purchase_orders where plant_id = $1 and supplier_key = '30002' and status = 'draft'`, [s.plantId]))[0] as { id: string }).id;
  await raw(`update purchase_orders set status = 'approved', number = 26200777 where id = $1`, [bOrder]);
  await routeExtCore(prod, { routeId: r.routeId, allocations: [{ machineId: s.a.id, qty: 600 }] });
  const a = ((await raw(`select po_id, po_line_id, qty from ext_allocations where route_id = $1 and status <> 'cancelled'`, [r.routeId])) as { po_id: string | null; po_line_id: string | null; qty: number }[]);
  assert.equal(a.length, 1);
  assert.ok(a[0]!.po_id, "A's allocation has a purchase order");
  assert.notEqual(a[0]!.po_id, bOrder, "…and it is not B's approved order");
  const all = (await raw(`select o.id, o.supplier_key, o.status, l.qty from purchase_orders o join purchase_lines l on l.order_id = o.id where o.plant_id = $1 order by o.supplier_key`, [s.plantId])) as { id: string; supplier_key: string; status: string; qty: number }[];
  assert.deepEqual(all.map((x) => [x.supplier_key, x.status, Number(x.qty)]), [["30001", "draft", 600], ["30002", "approved", 600]]);
  assert.equal(((await raw(`select count(*)::int as n from tasks where plant_id = $1 and id like 'purchase-sub-cancel-%'`, [s.plantId]))[0] as { n: number }).n, 1, "the office is told about the approved line");
  // routing yet again to B: B's old approved order still has its line; B gets a NEW draft, not a duplicate on the approved order
  await routeExtCore(prod, { routeId: r.routeId, allocations: [{ machineId: s.b.id, qty: 600 }] });
  const b2 = ((await raw(`select po_id from ext_allocations where route_id = $1 and status <> 'cancelled'`, [r.routeId]))[0] as { po_id: string }).po_id;
  assert.notEqual(b2, bOrder);
  assert.equal(((await raw(`select status from purchase_orders where id = $1`, [b2]))[0] as { status: string }).status, "draft");
});

test("a job cancel or a step undone cancels the routed allocations and takes the draft PO lines out; an approved order keeps its line and the office gets a task; allocations already sent are not touched", async () => {
  const s = await setup();
  await purchasing(s);
  const sql = await getSql();
  // (1) the job is cancelled
  const j = await routed(s, [{ m: s.a, qty: 400 }, { m: s.b, qty: 200 }]);
  assert.equal((await lines(s.plantId)).length, 2);
  await raw(`update orders set cancelled_at = now() where id = $1`, [j.orderId]);
  await listExtSectionCore(sql, s.plantId); // any screen sweeps
  assert.equal(((await raw(`select status from ext_routes where id = $1`, [j.routeId]))[0] as { status: string }).status, "cancelled");
  assert.equal(((await raw(`select count(*)::int as n from ext_allocations where route_id = $1 and status <> 'cancelled'`, [j.routeId]))[0] as { n: number }).n, 0);
  assert.equal((await lines(s.plantId)).length, 0, "the draft lines are gone");
  const total = ((await raw(`select sum(qty)::int as n from work_orders where order_id = $1`, [j.orderId]))[0] as { n: number }).n;
  assert.equal(Number(total), 600, "the quantity went back to the job, nothing invented or lost");
  assert.ok(!(await listExtSectionCore(sql, s.plantId)).rows.some((x) => x.routeId === j.routeId), "and it is not on the screen");

  // (2) the step is undone (the job goes back to the previous step): same; an approved order keeps its line
  const k = await routed(s, [{ m: s.a, qty: 300 }]);
  const order = ((await raw(`select po_id from ext_allocations where route_id = $1`, [k.routeId]))[0] as { po_id: string }).po_id;
  await raw(`update purchase_orders set status = 'approved', number = 26200888 where id = $1`, [order]);
  await raw(`update route_steps set status = 'pending' where work_order_id = $1`, [k.woId]);
  const { afterStepMove } = await import("@/lib/mes/subcontract-hook");
  await afterStepMove(s.plantId, k.woId);
  assert.equal(((await raw(`select status from ext_routes where id = $1`, [k.routeId]))[0] as { status: string }).status, "cancelled");
  assert.equal(((await raw(`select count(*)::int as n from purchase_lines where order_id = $1`, [order]))[0] as { n: number }).n, 1, "the approved order keeps its line");
  assert.equal(((await raw(`select count(*)::int as n from tasks where plant_id = $1 and id like 'purchase-sub-cancel-%'`, [s.plantId]))[0] as { n: number }).n, 1);
  // the job comes back to the stage: it waits for routing again (the cancelled route is revived, not left dead)
  await raw(`update route_steps set status = 'active' where work_order_id = $1`, [k.woId]);
  await ensureExtRoutes(sql, s.plantId);
  assert.equal(((await raw(`select status from ext_routes where id = $1`, [k.routeId]))[0] as { status: string }).status, "pending_routing");

  // (3) goods already at the supplier are not withdrawn when the step is undone
  const m = await routed(s, [{ m: s.a, qty: 150 }]);
  asUser(s.prod);
  must(await scan(palletFor(m, s.a.partnerId).wo_no));
  await raw(`update route_steps set status = 'pending' where work_order_id = $1`, [m.woId]);
  await ensureExtRoutes(sql, s.plantId);
  assert.equal(((await raw(`select status from ext_routes where id = $1`, [m.routeId]))[0] as { status: string }).status, "routed");
  assert.equal(((await raw(`select status from ext_allocations where route_id = $1`, [m.routeId]))[0] as { status: string }).status, "shipped_to_supplier");
});
