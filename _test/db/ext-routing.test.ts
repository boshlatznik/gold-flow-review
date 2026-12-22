// ספק חיצוני, P1 (23.11): עבודה בשלב outsource לא נכנסת לתור — היא מחכה לניתוב; מנהל הייצור מחלק אותה בין ספקים והמפעל, הסכום = הכמות בדיוק.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { ensureExtRoutes, listExtSectionCore, routeExtCore, EXT_UNROUTED } from "@/lib/mes/api/ext-route";
import { readFileSync } from "node:fs";
import { loadMember } from "@/lib/mes/api/core";
import { getSql } from "@/lib/db";
import { checkSplit, planSplit, canReroute, defaultAfter } from "@/lib/mes/rules/ext-route";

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
async function member(plantId: string, name: string, role: "operator" | "manager", extra: { roles?: string; machineId?: string } = {}) {
  const id = `er-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [id, name, `${id}@t.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles, partner_id) values ($1, $2, $3, $4, $5, '')`, [id, plantId, name, role, extra.roles ?? ""]);
  if (extra.machineId) await raw(`insert into machine_grants (user_id, machine_id) values ($1, $2)`, [id, extra.machineId]);
  return id;
}

/** מפעל, שלב outsource חדש עם שלוש מכונות: ספק א׳, ספק ב׳, והמפעל */
async function setup() {
  const owner = `er-${crypto.randomUUID().slice(0, 8)}`;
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
  const prod = await member(plantId, "מנהל ייצור", "manager", { roles: "production" });
  const adminId = await member(plantId, "אדמין", "manager", { roles: "admin" });
  const worker = await member(plantId, "עובד מפעל", "operator", { machineId: home.id });
  return { owner, plantId, stage, a, b, home, prod, adminId, worker };
}

async function job(stage: string, qty: number) {
  const jobNo = String(600000 + Math.floor(Math.random() * 60000) + ++seq);
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח", itemCode: `IT-${jobNo}`, description: "קופסה", qty, gross: qty, dueDate: "2026-12-01" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty, gross: qty }));
  must(await api.saveRoute({ woId, centers: [stage] }));
  must(await api.releaseWork([woId]));
  return { woId, jobNo };
}

const wos = async (jobNo: string) => (await raw(`select id, wo_no, qty, status from work_orders where wo_no = $1 or wo_no like $1 || '/%' order by wo_no`, [jobNo])) as { id: string; wo_no: string; qty: number; status: string }[];
const routeOf = async (woId: string) => (await raw(`select id, status, qty from ext_routes where wo_id = $1`, [woId]))[0] as { id: string; status: string; qty: number };
const queue = async (uid: string, stage: string) => {
  asUser(uid);
  return must(await api.listQueue(stage)).map((r) => r.id);
};

test("rules: the split must add up exactly, whole positive quantities, one destination per machine; the largest allocation keeps the job and the others are cut", () => {
  assert.equal(checkSplit(1000, [{ machineId: "a", qty: 600 }, { machineId: "b", qty: 300 }, { machineId: "h", qty: 100 }]), null);
  assert.deepEqual(checkSplit(1000, [{ machineId: "a", qty: 600 }, { machineId: "b", qty: 300 }, { machineId: "h", qty: 90 }]), { code: "sum", remainder: 10 });
  assert.deepEqual(checkSplit(1000, [{ machineId: "a", qty: 1100 }]), { code: "sum", remainder: -100 });
  assert.equal(checkSplit(1000, [])?.code, "empty");
  assert.equal(checkSplit(1000, [{ machineId: "a", qty: 0.5 }, { machineId: "b", qty: 999.5 }])?.code, "int");
  assert.equal(checkSplit(1000, [{ machineId: "a", qty: 500 }, { machineId: "a", qty: 500 }])?.code, "dup");
  assert.deepEqual(planSplit([{ machineId: "a", qty: 100 }]), { keep: 0, cut: [] });
  assert.deepEqual(planSplit([{ machineId: "a", qty: 100 }, { machineId: "b", qty: 600 }, { machineId: "h", qty: 300 }]), { keep: 1, cut: [0, 2] });
  assert.equal(canReroute(["routed", "cancelled"]), true);
  assert.equal(canReroute(["routed", "shipped_to_supplier"]), false);
});

test("a job reaching the outsource stage waits for routing: a route row (once), shown in the section, hidden from every queue, and it cannot be started", async () => {
  const s = await setup();
  asUser(s.owner);
  const j = await job(s.stage, 1000);
  // the release hook created it; the sweep creates nothing more
  const sql = await getSql();
  assert.deepEqual([(await routeOf(j.woId)).status, Number((await routeOf(j.woId)).qty)], ["pending_routing", 1000]);
  await ensureExtRoutes(sql, s.plantId);
  await ensureExtRoutes(sql, s.plantId, [j.woId]);
  assert.equal(((await raw(`select count(*)::int as n from ext_routes where wo_id = $1`, [j.woId]))[0] as { n: number }).n, 1);
  const section = await listExtSectionCore(sql, s.plantId);
  assert.deepEqual([section.pending, section.routed, section.rows[0]?.woNo], [1, 0, j.jobNo]);
  assert.equal(section.rows[0]!.destinations.length, 3);
  for (const uid of [s.owner, s.prod, s.worker]) assert.deepEqual(await queue(uid, s.stage), [], "nobody's queue shows unrouted work");
  asUser(s.prod);
  fails(await api.startSetup({ woId: j.woId, machineId: s.home.id }), new RegExp(EXT_UNROUTED.slice(0, 20)));
  // an ordinary stage is untouched: no route rows
  const plain = await job("pack", 500);
  assert.equal((await raw(`select 1 from ext_routes where wo_id = $1`, [plain.woId])).length, 0);
});

test("routing 600 / 300 / 100: allocations saved, pallets cut so the quantities add up exactly, 990 is refused (server and database), only the production manager and owner can route", async () => {
  const s = await setup();
  asUser(s.owner);
  const j = await job(s.stage, 1000);
  const route = await routeOf(j.woId);
  const prod = (await loadMember(s.prod))!;
  const split = [{ machineId: s.a.id, qty: 600, after: "return" as const }, { machineId: s.b.id, qty: 300, after: "direct" as const }, { machineId: s.home.id, qty: 90, after: "return" as const }];
  await assert.rejects(routeExtCore(prod, { routeId: route.id, allocations: split }), /חסרות 10/);
  assert.equal((await routeOf(j.woId)).status, "pending_routing", "nothing changed on a refusal");
  // the database refuses a 'routed' route whose allocations do not add up (the trigger, on top of the server check)
  await assert.rejects(raw(`update ext_routes set status = 'routed' where id = $1`, [route.id]), /allocations sum/);
  // not for admin or a worker
  await assert.rejects(routeExtCore((await loadMember(s.adminId))!, { routeId: route.id, allocations: [{ machineId: s.a.id, qty: 1000, after: "return" }] }), /בתפקיד/);
  split[2]!.qty = 100;
  const res = await routeExtCore(prod, { routeId: route.id, allocations: split });
  assert.equal(res.allocations, 3);
  assert.equal(res.cuts.length, 2);
  const rows = await wos(j.jobNo);
  assert.equal(rows.reduce((n, r) => n + Number(r.qty), 0), 1000, "no quantity invented or lost");
  assert.deepEqual(rows.map((r) => Number(r.qty)).sort((x, y) => x - y), [100, 300, 600]);
  assert.equal((await routeOf(j.woId)).status, "routed");
  const allocs = (await raw(`select partner_id, qty, after, status, pallet_wo_id from ext_allocations where route_id = $1 order by qty`, [route.id])) as { partner_id: string; qty: number; after: string; status: string; pallet_wo_id: string }[];
  assert.deepEqual(allocs.map((a) => [Number(a.qty), a.after, a.status]), [[100, "return", "routed"], [300, "direct", "routed"], [600, "return", "routed"]]);
  assert.equal(new Set(allocs.map((a) => a.pallet_wo_id)).size, 3, "a physical pallet per destination");
  // the audit trail is there and append-only
  const ev = (await raw(`select action from ext_events where route_id = $1`, [route.id])) as { action: string }[];
  assert.equal(ev.filter((e) => e.action === "route").length, 3);
  await assert.rejects(raw(`update ext_events set action = 'x' where route_id = $1`, [route.id]), /append only/);
  // an admin sees the section but cannot route
  asUser(s.adminId);
  const view = must(await api.listExtSection());
  assert.equal(view.rows.every((r) => r.canRoute === false), true);
  asUser(s.worker);
  fails(await api.listExtSection());
});

test("in-house work is visible only to the plant's operators; supplier work is not (it is the supplier's from routing); a single in-house allocation is the whole job with no cut", async () => {
  const s = await setup();
  asUser(s.owner);
  const mixed = await job(s.stage, 500);
  const house = await job(s.stage, 400);
  const prod = (await loadMember(s.prod))!;
  await routeExtCore(prod, { routeId: (await routeOf(mixed.woId)).id, allocations: [{ machineId: s.a.id, qty: 300, after: "return" }, { machineId: s.home.id, qty: 200, after: "return" }] });
  const solo = await routeExtCore(prod, { routeId: (await routeOf(house.woId)).id, allocations: [{ machineId: s.home.id, qty: 400, after: "return" }] });
  assert.deepEqual(solo.cuts, [], "one destination: no split");
  const all = (await wos(mixed.jobNo)).concat(await wos(house.jobNo));
  const supplierPallet = ((await raw(`select pallet_wo_id from ext_allocations where partner_id <> '' limit 1`)) as { pallet_wo_id: string }[])[0]!.pallet_wo_id;
  const worker = await queue(s.worker, s.stage);
  assert.ok(!worker.includes(supplierPallet), "the plant's operator does not see the supplier's pallet");
  assert.ok(worker.includes(house.woId), "but sees the in-house job");
  assert.equal(worker.length, 2, "in-house: the kept 200 of the mixed job and the 400 job");
  const manager = await queue(s.prod, s.stage);
  assert.equal(manager.length, all.length, "the production manager sees everything");
});

test("routing again is allowed until a pallet is scanned: the cut pallets return to the job; after a scan it is locked", async () => {
  const s = await setup();
  asUser(s.owner);
  const j = await job(s.stage, 800);
  const prod = (await loadMember(s.prod))!;
  const id = (await routeOf(j.woId)).id;
  await routeExtCore(prod, { routeId: id, allocations: [{ machineId: s.a.id, qty: 500, after: "return" }, { machineId: s.b.id, qty: 300, after: "return" }] });
  assert.equal((await wos(j.jobNo)).filter((w) => w.status !== "cancelled").length, 2);
  const again = await routeExtCore(prod, { routeId: id, allocations: [{ machineId: s.home.id, qty: 800, after: "return" }] });
  assert.deepEqual(again.cuts, []);
  const live = (await wos(j.jobNo)).filter((w) => w.status !== "cancelled");
  assert.deepEqual(live.map((w) => [w.wo_no, Number(w.qty)]), [[j.jobNo, 800]], "the whole job is back together");
  assert.equal((await raw(`select count(*)::int as n from ext_allocations where route_id = $1 and status <> 'cancelled'`, [id]))[0]!.n, 1);
  // a scanned allocation locks the route
  await raw(`update ext_allocations set status = 'shipped_to_supplier' where route_id = $1 and status <> 'cancelled'`, [id]);
  await assert.rejects(routeExtCore(prod, { routeId: id, allocations: [{ machineId: s.a.id, qty: 800, after: "return" }] }), /כבר נסרק/);
});

test("the production manager's home shows the supplier numbers (waiting, routed, at suppliers, partly returned) only in a plant that has an outsource stage", async () => {
  const s = await setup();
  asUser(s.owner);
  await job(s.stage, 100);
  asUser(s.prod);
  const home = must(await api.roleHome());
  const stats = home.find((h) => h.role === "production")!.stats.filter((x) => x.key?.startsWith("ext.home."));
  assert.deepEqual(stats.map((x) => [x.key, x.value]), [["ext.home.pending", 1], ["ext.home.routed", 0], ["ext.home.at", 0], ["ext.home.partial", 0]]);
  const other = await setup();
  asUser(other.owner);
  await raw(`update plant_stages set outsource = false where plant_id = $1`, [other.plantId]);
  asUser(other.prod);
  assert.equal(must(await api.roleHome()).find((h) => h.role === "production")!.stats.some((x) => x.key), false);
});

async function jobVia(stage: string, qty: number, centers: string[]) {
  const jobNo = String(600000 + Math.floor(Math.random() * 60000) + ++seq);
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח", itemCode: `IT-${jobNo}`, description: "קופסה", qty, gross: qty, dueDate: "2026-12-01" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty, gross: qty }));
  must(await api.saveRoute({ woId, centers }));
  must(await api.releaseWork([woId]));
  return { woId, jobNo };
}

test("after the supplier: the default comes from the route (next step ship / end of route → straight to the customer; more in-house steps → returns to us), the manager can override per allocation, and the choice is stored and logged", async () => {
  assert.equal(defaultAfter(null), "direct");
  assert.equal(defaultAfter("ship"), "direct");
  assert.equal(defaultAfter("glue"), "return");
  const s = await setup();
  asUser(s.owner);
  const last = await job(s.stage, 300); // the supplier step is the last one
  const more = await jobVia(s.stage, 300, [s.stage, "pack"]); // packing in-house after it
  asUser(s.prod);
  const view = must(await api.listExtSection());
  const row = (no: string) => view.rows.find((r) => r.woNo === no)!;
  assert.deepEqual([row(last.jobNo).defaultAfter, row(last.jobNo).nextCenterId === "" || row(last.jobNo).nextCenterId === "ship"], ["direct", true]);
  assert.deepEqual([row(more.jobNo).defaultAfter, row(more.jobNo).nextCenterId], ["return", "pack"]);
  const prod = (await loadMember(s.prod))!;
  // no 'after' given: the server applies the route's default for a supplier destination, and 'return' for the plant itself
  await routeExtCore(prod, { routeId: (await routeOf(last.woId)).id, allocations: [{ machineId: s.a.id, qty: 200 }, { machineId: s.home.id, qty: 100 }] });
  await routeExtCore(prod, { routeId: (await routeOf(more.woId)).id, allocations: [{ machineId: s.a.id, qty: 200 }, { machineId: s.b.id, qty: 100, after: "direct" }] });
  const get = async (woId: string) =>
    (await raw(`select a.partner_id, a.qty, a.after from ext_allocations a join ext_routes r on r.id = a.route_id where r.wo_id = $1 and a.status <> 'cancelled' order by a.qty desc`, [woId])) as { partner_id: string; qty: number; after: string }[];
  assert.deepEqual((await get(last.woId)).map((a) => [Number(a.qty), a.after]), [[200, "direct"], [100, "return"]], "supplier: direct at the end of the route; the plant's own share never 'direct'");
  assert.deepEqual((await get(more.woId)).map((a) => [Number(a.qty), a.after]), [[200, "return"], [100, "direct"]], "default return, with one explicit override");
  // the audit says what was chosen, what the default was and whether it was overridden
  const ev = (await raw(`select detail from ext_events where route_id = $1 and action = 'route' order by id`, [(await routeOf(more.woId)).id])) as { detail: { after: string; defaultAfter: string; overridden: boolean } }[];
  assert.deepEqual(ev.map((e) => [e.detail.after, e.detail.defaultAfter, e.detail.overridden]), [["return", "return", false], ["direct", "return", true]]);
  const mv = (await raw(`select summary from movements where work_order_id = $1 and kind = 'ext'`, [more.woId])) as { summary: string }[];
  assert.ok(mv.some((m) => m.summary.includes("ישר ללקוח")), "the movement summary names a direct shipment");
});

test("work already running at one supplier is routed to it automatically (full quantity, at_supplier) and stays visible to that supplier; mixed or in-house runs wait for routing", async () => {
  const s = await setup();
  asUser(s.owner);
  const mkRun = async (woId: string, machineId: string, phase = "run") => {
    const step = ((await raw(`select id from route_steps where work_order_id = $1 and center_id = $2`, [woId, s.stage])) as { id: string }[])[0]!.id;
    await raw(`insert into runs (id, plant_id, work_order_id, step_id, machine_id, operator_id, phase, good_qty, started_at) values ($1, $2, $3, $4, $5, $6, $7, 0, now())`, [crypto.randomUUID(), s.plantId, woId, step, machineId, s.owner, phase]);
  };
  const sql = await getSql();
  // the supplier's own user, scoped to its machine
  const sup = `er-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'אמג''ד', $2, true)`, [sup, `${sup}@t.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles, partner_id) values ($1, $2, 'אמג''ד', 'operator', '', $3)`, [sup, s.plantId, s.a.partnerId]);
  await raw(`insert into machine_grants (user_id, machine_id) values ($1, $2)`, [sup, s.a.id]);

  // (1) the route exists as 'pending' (release hook) and the job is already running at אמג'ד → the sweep routes it
  const atA = await job(s.stage, 700);
  assert.equal((await routeOf(atA.woId)).status, "pending_routing");
  await mkRun(atA.woId, s.a.id);
  await ensureExtRoutes(sql, s.plantId, [atA.woId]);
  assert.equal((await routeOf(atA.woId)).status, "routed");
  const al = (await raw(`select machine_id, partner_id, qty, status, after, pallet_wo_id from ext_allocations where route_id = $1`, [(await routeOf(atA.woId)).id])) as { machine_id: string; partner_id: string; qty: number; status: string; after: string; pallet_wo_id: string }[];
  assert.deepEqual(al.map((a) => [a.machine_id, a.partner_id, Number(a.qty), a.status, a.after, a.pallet_wo_id]), [[s.a.id, s.a.partnerId, 700, "at_supplier", "direct", atA.woId]]);
  const ev = (await raw(`select action, detail from ext_events where route_id = $1`, [(await routeOf(atA.woId)).id])) as { action: string; detail: { overridden: boolean } }[];
  assert.deepEqual(ev.map((e) => e.action), ["auto_route"]);
  asUser(sup);
  assert.ok((await queue(sup, s.stage)).includes(atA.woId), "the supplier still sees the job it already works on");
  asUser(s.worker);
  assert.ok(!(await queue(s.worker, s.stage)).includes(atA.woId), "and the plant's operator does not");
  // not on the 'waiting for routing' list
  assert.equal((await listExtSectionCore(sql, s.plantId)).rows.find((r) => r.woId === atA.woId)?.status, "routed");
  assert.equal((await listExtSectionCore(sql, s.plantId)).pending, 0);

  asUser(s.owner);
  // (2) the route row did not exist yet (e.g. existing data): created straight as routed, with 'return' when the route continues in-house
  const more = await jobVia(s.stage, 250, [s.stage, "pack"]);
  await raw(`delete from ext_routes where wo_id = $1`, [more.woId]);
  await mkRun(more.woId, s.a.id, "done");
  await ensureExtRoutes(sql, s.plantId, [more.woId]);
  assert.deepEqual(((await raw(`select r.status, a.status as st, a.after, a.qty from ext_routes r join ext_allocations a on a.route_id = r.id where r.wo_id = $1`, [more.woId])) as { status: string; st: string; after: string; qty: number }[]).map((x) => [x.status, x.st, x.after, Number(x.qty)]), [["routed", "at_supplier", "return", 250]]);
  await ensureExtRoutes(sql, s.plantId);
  assert.equal(((await raw(`select count(*)::int as n from ext_allocations where pallet_wo_id = $1`, [more.woId])) as { n: number }[])[0]!.n, 1, "idempotent");

  // (3) runs both at the plant and at the supplier, or at two suppliers: the manager decides
  const mixed = await job(s.stage, 120);
  await mkRun(mixed.woId, s.home.id, "done");
  await mkRun(mixed.woId, s.a.id, "done");
  const two = await job(s.stage, 130);
  await mkRun(two.woId, s.a.id, "done");
  await mkRun(two.woId, s.b.id, "done");
  await ensureExtRoutes(sql, s.plantId);
  assert.equal((await routeOf(mixed.woId)).status, "pending_routing");
  assert.equal((await routeOf(two.woId)).status, "pending_routing");
});

test("the backfill migration routes jobs already at one supplier (at_supplier, route-derived after) and leaves the others waiting", async () => {
  const s = await setup();
  asUser(s.owner);
  const sql = await getSql();
  const mk = async (centers: string[], qty: number, machineId: string | null) => {
    const j = await jobVia(s.stage, qty, centers);
    await raw(`delete from ext_routes where wo_id = $1`, [j.woId]);
    if (machineId) {
      const step = ((await raw(`select id from route_steps where work_order_id = $1 and center_id = $2`, [j.woId, s.stage])) as { id: string }[])[0]!.id;
      await raw(`insert into runs (id, plant_id, work_order_id, step_id, machine_id, operator_id, phase, good_qty, started_at) values ($1, $2, $3, $4, $5, $6, 'done', 0, now())`, [crypto.randomUUID(), s.plantId, j.woId, step, machineId, s.owner]);
    }
    return j;
  };
  const atSupplierLast = await mk([s.stage], 500, s.a.id);
  const atSupplierMore = await mk([s.stage, "pack"], 400, s.b.id);
  const untouched = await mk([s.stage], 300, null);
  const sqlText = readFileSync(new URL("../../migrations/0302_ext_backfill.sql", import.meta.url), "utf8");
  const stmts = sqlText.split("\n").filter((l) => !l.startsWith("--")).join("\n").split(/;\s*\n/).map((x) => x.trim()).filter((x) => x && !x.startsWith("set local"));
  assert.equal(stmts.length, 2);
  for (let i = 0; i < 2; i++) for (const st of stmts) await raw(st); // safe to run twice
  const st = async (woId: string) => (await raw(`select r.status, a.status as st, a.after, a.qty, a.partner_id from ext_routes r left join ext_allocations a on a.route_id = r.id where r.wo_id = $1`, [woId])) as { status: string; st: string | null; after: string | null; qty: number | null; partner_id: string | null }[];
  assert.deepEqual((await st(atSupplierLast.woId)).map((x) => [x.status, x.st, x.after, Number(x.qty), x.partner_id]), [["routed", "at_supplier", "direct", 500, s.a.partnerId]]);
  assert.deepEqual((await st(atSupplierMore.woId)).map((x) => [x.status, x.st, x.after, Number(x.qty), x.partner_id]), [["routed", "at_supplier", "return", 400, s.b.partnerId]]);
  assert.deepEqual((await st(untouched.woId)).map((x) => [x.status, x.st]), [["pending_routing", null]]);
  assert.equal((await raw(`select count(*)::int as n from ext_events where action = 'auto_route' and plant_id = $1`, [s.plantId]))[0]!.n, 2);
  void sql;
});
