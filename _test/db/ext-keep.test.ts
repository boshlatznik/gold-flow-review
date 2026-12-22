// ספק חיצוני, EXT-1 (בעלים 26.11, 1003310/1/1/1): משטח של יעד "ישר ללקוח" שנשאר במפעל.
// "נשארה כמות חלקית במפעל, לא הכל עבר לספק החיצוני. אם נסרק משטח (שעוד לא נסרק במקום אחר) במפעל ע״י עובדי המפעל, אתה מסיק מכך שכמות זו לא נשלחה לספק החיצוני, תאפשר להוציא שלטים."
// מספרי הפקע אקראיים: לא בודקים ספרות חשופות שמספר פקע יכול להכיל.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { EXT_BACK_REASON, extReturnScan, routeExtCore } from "@/lib/mes/api/ext-route";
import { SUPPLIER_ISSUES_OWN_NOTES } from "@/lib/mes/rules/ext-route";
import { NOT_YOURS } from "@/lib/mes/api/ship-scan";
import { createPallet } from "@/lib/mes/pallet-api";
import { loadMember } from "@/lib/mes/api/core";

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
  const id = `ek-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [id, name, `${id}@t.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles, partner_id) values ($1, $2, $3, $4, $5, $6)`, [id, plantId, name, role, extra.roles ?? "", extra.partnerId ?? ""]);
  if (extra.machineId) await raw(`insert into machine_grants (user_id, machine_id) values ($1, $2)`, [id, extra.machineId]);
  return id;
}

/** שלב outsource: ספק טז (ספק) ומכונה במפעל; משתמש של ספק טז, מנהל ייצור (סורק במחסן) */
async function setup() {
  const owner = `ek-${crypto.randomUUID().slice(0, 8)}`;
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
  return { owner, plantId, stage, b, home, supB, prod };
}
type S = Awaited<ReturnType<typeof setup>>;

/** פקע שכולה נותבה לספק טז "ישר ללקוח", והמחסן סרק אותה לספק (נשלח לספק) */
async function sentDirect(s: S, total: number) {
  asUser(s.owner);
  const jobNo = String(610000 + Math.floor(Math.random() * 60000) + ++seq);
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח ד", itemCode: `IT-${jobNo}`, description: "קופסה", qty: total, gross: total, dueDate: "2026-12-01" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: total, gross: total }));
  must(await api.saveRoute({ woId, centers: [s.stage] }));
  must(await api.releaseWork([woId]));
  const route = ((await raw(`select id from ext_routes where wo_id = $1`, [woId])) as { id: string }[])[0]!;
  await routeExtCore((await loadMember(s.prod))!, { routeId: route.id, allocations: [{ machineId: s.b.id, qty: total, after: "direct" }] });
  const alloc = ((await raw(`select a.id, a.pallet_wo_id, w.wo_no from ext_allocations a join work_orders w on w.id = a.pallet_wo_id where a.route_id = $1 and a.status <> 'cancelled'`, [route.id])) as { id: string; pallet_wo_id: string; wo_no: string }[])[0]!;
  asUser(s.prod);
  const out = must(await scan(alloc.wo_no));
  assert.equal(out.kind, "ext", "sent to the supplier");
  return { woId, orderId, routeId: route.id, allocId: alloc.id, allocWo: alloc.pallet_wo_id };
}

/** משטח פלט מהשלב של הספק, על המכונה של ספק טז: who = מי שדיווח והדפיס את השלט */
async function palletOn(s: S, allocWo: string, qty: number, who: string) {
  asUser(who);
  const open = ((await raw(`select count(*)::int as n from runs where work_order_id = $1 and phase in ('setup','run')`, [allocWo])) as { n: number }[])[0]!.n;
  if (!open) {
    must(await api.startSetup({ woId: allocWo, machineId: s.b.id }));
    must(await api.startRun(allocWo));
  }
  const woNo = must(await createPallet({ woId: allocWo, qty, print: false } as never)).destWoNo;
  const id = ((await raw(`select id from work_orders where wo_no = $1`, [woNo])) as { id: string }[])[0]!.id;
  return { woNo, id };
}

const scan = (code: string) => api.scanPallet({ code, samePlace: false } as never) as Promise<R<api.ScanReply>>;
const allocs = async (routeId: string) =>
  (await raw(`select partner_id, qty, status, pallet_wo_id from ext_allocations where route_id = $1 and status <> 'cancelled' order by partner_id desc`, [routeId])) as { partner_id: string; qty: number; status: string; pallet_wo_id: string | null }[];
const kept = async (routeId: string) => (await raw(`select detail from ext_events where route_id = $1 and action = 'kept_in_plant'`, [routeId])) as { detail: Record<string, unknown> }[];

test("rule 2 is one constant: the supplier does not issue its own delivery notes (owner 26.11, 'כרגע')", () => {
  assert.equal(SUPPLIER_ISSUES_OWN_NOTES, false);
});

test("owner's case (1003310/1/1/1): a plant user scans a 'straight to the customer' pallet the supplier never touched — accepted into a note draft; the supplier's allocation drops by its quantity, one event, one Hebrew movement; the note issues", async () => {
  const s = await setup();
  const r = await sentDirect(s, 1000);
  // the pallet was made in the plant (its sign came out on the supplier's machine, reported by a plant user)
  const p = await palletOn(s, r.allocWo, 240, s.prod);
  asUser(s.prod);
  const reply = must(await scan(p.woNo));
  assert.equal(reply.kind, "added", `accepted as a normal pallet, got ${JSON.stringify(reply).slice(0, 200)}`);
  if (reply.kind !== "added") return;
  assert.deepEqual(reply.kept, { woNo: p.woNo, partnerName: "ספק טז", qty: 240 }, "the screen is told it was taken as staying in the plant");
  assert.ok(reply.draft.pallets.some((x) => x.woId === p.id && !x.problem), "on the draft, with nothing holding it");
  const a = await allocs(r.routeId);
  assert.deepEqual(a.map((x) => [x.partner_id === s.b.partnerId ? "supplier" : "plant", Number(x.qty), x.status]), [["supplier", 760, "shipped_to_supplier"], ["plant", 240, "done"]], "the supplier counts 760; the plant 240; the route still sums to 1000");
  assert.equal(a.find((x) => !x.partner_id)!.pallet_wo_id, p.id);
  const ev = await kept(r.routeId);
  assert.equal(ev.length, 1);
  assert.deepEqual([ev[0]!.detail.pallet, ev[0]!.detail.qty, ev[0]!.detail.from], [p.woNo, 240, "ספק טז"]);
  const moves = (await raw(`select summary, actor_id from movements where work_order_id = $1 and kind = 'ext'`, [p.id])) as { summary: string; actor_id: string }[];
  assert.equal(moves.length, 1);
  assert.match(moves[0]!.summary, /נסרק במפעל בידי מנהל ייצור ב־.+ולכן לא נשלח לספק ספק טז/);
  assert.equal(moves[0]!.actor_id, s.prod);
  // the draft issues as a normal note (from the office, like any scan draft)
  asUser(s.owner);
  const first = must(await api.issueDelivery(reply.draft.docId as never)) as api.ConfirmReply | true;
  if (first !== true) {
    assert.equal(first.kind, "need");
    const weights = Object.fromEntries((first as Extract<api.ConfirmReply, { kind: "need" }>).weights.map((w) => [w.itemCode, 3]));
    assert.equal(must(await api.issueDelivery({ id: reply.draft.docId, weights } as never)), true);
  }
  assert.equal(must(await api.getDelivery(reply.draft.docId)).status, "issued");
});

test("a supplier-side record on the pallet keeps the refusal, and the message says where: the supplier's scan; a sign alone no longer refuses (the owner 7.12, 1003481)", async () => {
  const s = await setup();
  const r = await sentDirect(s, 600);
  // (1) made in the plant, but the supplier's user already scanned it into its draft
  const p = await palletOn(s, r.allocWo, 200, s.prod);
  asUser(s.supB);
  must(await scan(p.woNo));
  asUser(s.prod);
  const reply = must(await scan(p.woNo));
  assert.deepEqual([reply.kind, reply.kind === "extRefused" && reply.code, reply.kind === "extRefused" && reply.where, reply.kind === "extRefused" && reply.ref], ["extRefused", "direct", "scan", "עובד ספק טז"]);
  assert.equal((await kept(r.routeId)).length, 0, "nothing was taken off the supplier");
  assert.equal(Number((await allocs(r.routeId))[0]!.qty), 600);
  // (2) the supplier's user reported it on its machine (only the sign is the supplier's): the plant scan takes it, as "came back" (reroute_back)
  const s2 = await setup();
  const r3 = await sentDirect(s2, 600);
  const q = await palletOn(s2, r3.allocWo, 150, s2.supB);
  asUser(s2.prod);
  const r2 = must(await scan(q.woNo));
  assert.deepEqual([r2.kind, r2.kind === "added" && r2.backed?.qty], ["added", 150]);
  assert.equal(Number((await allocs(r3.routeId))[0]!.qty), 450);
});

test("two scans count once: a second scan, and two at the same moment, take the quantity off the supplier one time", async () => {
  const s = await setup();
  const r = await sentDirect(s, 900);
  const p = await palletOn(s, r.allocWo, 300, s.prod);
  const m = (await loadMember(s.prod))!;
  const both = await Promise.all([extReturnScan(m, { id: p.id, wo_no: p.woNo, qty: 300 }), extReturnScan(m, { id: p.id, wo_no: p.woNo, qty: 300 })]);
  assert.equal(both.filter((x) => x?.kind === "extKept").length, 1, "one of them keeps it");
  asUser(s.prod);
  must(await scan(p.woNo));
  fails(await scan(p.woNo), /כבר נסרק/);
  assert.equal((await kept(r.routeId)).length, 1);
  assert.deepEqual((await allocs(r.routeId)).map((x) => Number(x.qty)), [600, 300]);
});

test("after it is kept, the supplier's user cannot scan the pallet or work on it as theirs", async () => {
  const s = await setup();
  const r = await sentDirect(s, 500);
  const p = await palletOn(s, r.allocWo, 120, s.prod);
  asUser(s.prod);
  assert.equal(must(await scan(p.woNo)).kind, "added");
  must(await api.removeScanPallet({ woId: p.id } as never));
  asUser(s.supB);
  fails(await scan(p.woNo), new RegExp(NOT_YOURS));
  fails((await api.getStation({ woId: p.id, center: s.stage } as never)) as R<unknown>);
  fails(await api.startSetup({ woId: p.id, machineId: s.b.id }));
});

/* ───── הבעלים 7.12, 1003481/6 (480 יח׳, לקוח ד): השלט הודפס בידי משתמש של הספק, אבל המשטח חזר אלינו — לספק אין תעודה, סריקה או רישום ביומן עליו ───── */

const rerouted = async (routeId: string) => (await raw(`select by_id, by_name, detail from ext_events where route_id = $1 and action = 'reroute_back'`, [routeId])) as { by_id: string; by_name: string; detail: Record<string, unknown> }[];

/** מחסנאי: עובד בתחנת "ממתין למשלוח", בלי תפקיד מנהל */
async function warehouseWorker(s: S) {
  const m = `${s.plantId}-shipm`;
  await raw(`insert into machines (id, plant_id, center_id, name, partner_id) values ($1, $2, 'ship', 'מחסן', '')`, [m, s.plantId]);
  return member(s.plantId, "מחסנאי", "operator", { machineId: m });
}

test("the owner 7.12 (1003481/6): a 'straight to the customer' pallet whose sign the supplier's user printed, with no supplier note/scan/event — the owner's scan takes it into the draft with no confirm, the supplier's allocation drops once, the log says who and why; the note issues", async () => {
  const s = await setup();
  const r = await sentDirect(s, 1000);
  const p = await palletOn(s, r.allocWo, 480, s.supB);
  asUser(s.owner);
  const reply = must(await scan(p.woNo));
  assert.equal(reply.kind, "added", `added to the draft, got ${JSON.stringify(reply).slice(0, 200)}`);
  if (reply.kind !== "added") return;
  assert.deepEqual(reply.backed, { woNo: p.woNo, partnerName: "ספק טז", qty: 480 });
  assert.ok(reply.draft.pallets.some((x) => x.woId === p.id && !x.problem), "on the draft, nothing holding it");
  const a = await allocs(r.routeId);
  assert.deepEqual(a.map((x) => [x.partner_id ? "supplier" : "plant", Number(x.qty)]), [["supplier", 520], ["plant", 480]], "the route still sums to 1000");
  assert.equal(a.find((x) => !x.partner_id)!.pallet_wo_id, p.id);
  const ev = await rerouted(r.routeId);
  assert.equal(ev.length, 1);
  assert.deepEqual([ev[0]!.by_id, ev[0]!.detail.pallet, ev[0]!.detail.qty, ev[0]!.detail.reason], [s.owner, p.woNo, 480, EXT_BACK_REASON]);
  const moves = (await raw(`select summary from movements where work_order_id = $1 and kind = 'ext'`, [p.id])) as { summary: string }[];
  assert.equal(moves.length, 1);
  assert.match(moves[0]!.summary, new RegExp(`הוחזר מהספק ספק טז למפעל בידי .+${EXT_BACK_REASON}`));
  // a second scan does not move the quantity again
  fails(await scan(p.woNo), /כבר נסרק/);
  assert.equal((await rerouted(r.routeId)).length, 1);
  const issued = must(await api.issueDelivery(reply.draft.docId as never)) as api.ConfirmReply | true;
  if (issued !== true) {
    assert.equal(issued.kind, "need");
    const weights = Object.fromEntries((issued as Extract<api.ConfirmReply, { kind: "need" }>).weights.map((w) => [w.itemCode, 3]));
    assert.equal(must(await api.issueDelivery({ id: reply.draft.docId, weights } as never)), true);
  }
  assert.equal(must(await api.getDelivery(reply.draft.docId)).status, "issued");
});

test("the owner 7.12 (1003481): a warehouse worker without a manager role scans it too — no confirm, the quantity comes off the supplier", async () => {
  const s = await setup();
  const r = await sentDirect(s, 600);
  const p = await palletOn(s, r.allocWo, 200, s.supB);
  const w = await warehouseWorker(s);
  asUser(w);
  const reply = must(await scan(p.woNo));
  assert.equal(reply.kind, "added", JSON.stringify(reply).slice(0, 200));
  assert.deepEqual((await allocs(r.routeId)).map((x) => Number(x.qty)), [400, 200]);
  const ev = await rerouted(r.routeId);
  assert.deepEqual([ev.length, ev[0]!.by_id, ev[0]!.detail.reason], [1, w, EXT_BACK_REASON]);
});

test("the owner 7.12: a supplier note, a supplier scan or a supplier event on the pallet still refuses", async () => {
  const s = await setup();
  const r = await sentDirect(s, 900);
  // note: on a supplier's note (first: the supplier's own scan check counts its other drafts)
  const c = await palletOn(s, r.allocWo, 100, s.supB);
  asUser(s.supB);
  const draft = must(await scan(c.woNo));
  assert.equal(draft.kind, "added");
  const docId = draft.kind === "added" ? draft.draft.docId : "";
  await raw(`delete from ship_scan_pallets where wo_id = $1`, [c.id]);
  await raw(`update deliveries set partner_id = $2 where id = $1`, [docId, s.b.partnerId]);
  await raw(`insert into delivery_pallets (delivery_id, wo_id, plant_id) values ($1, $2, $3) on conflict do nothing`, [docId, c.id, s.plantId]);
  // scan: the supplier's user scanned it into its draft
  const a = await palletOn(s, r.allocWo, 100, s.supB);
  asUser(s.supB);
  must(await scan(a.woNo));
  // event: the supplier's log names the pallet
  const b = await palletOn(s, r.allocWo, 100, s.supB);
  const supName = ((await raw(`select display_name from members where user_id = $1`, [s.supB])) as { display_name: string }[])[0]!.display_name;
  await raw(`insert into ext_events (plant_id, route_id, allocation_id, by_id, by_name, action, detail) values ($1, $2, $3, $4, $5, 'arrive', $6::jsonb)`, [s.plantId, r.routeId, r.allocId, s.supB, supName, JSON.stringify({ pallet: b.woNo })]);
  asUser(s.owner);
  for (const [p, where] of [[a, "scan"], [b, "event"], [c, "note"]] as const) {
    const reply = must(await scan(p.woNo));
    assert.deepEqual([reply.kind, reply.kind === "extRefused" && reply.where], ["extRefused", where], p.woNo);
  }
  assert.equal((await rerouted(r.routeId)).length, 0);
  assert.equal(Number((await allocs(r.routeId))[0]!.qty), 900);
});
