// ספק חיצוני, 1003481 (הבעלים 7.12, אחרי #433): "1003481 still can't be scanned. Allow scanning at the plant too, without changing the routing."
// השורות החיות (scripts/db-read/wo-1003481-ext.sql): יעד אחד על הפקע כולה, ג.ר / אמג'ד, "ישר ללקוח", at_supplier, 4,400, חזרו 0.
// 7 משטחים של 480, released, ship:active, השלט הודפס בידי אמג'ד (משתמש של הספק), בלי תעודה / סריקה / יומן של הספק.
// /1–/5 ו־/7 עם המכונה של ג.ר; ל־/6 אין מכונה (ולכן אין ספק) בשורת המשטח.
// הכלל של הבעלים: משטח שנמצא פיזית במפעל ונסרק בידי עובד המפעל, בלי תעודה / סריקה / יומן של הספק — נכנס לטיוטה ומונפק, לכל מי שמורשה לסרוק,
// בלי שלב תיקון ניתוב ובלי מסך אישור. הכמות יורדת מהיעד של הספק פעם אחת, באותה טרנזקציה (reroute_back, "נסרק במפעל — חזר מהספק").
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { extTakeOffSupplier, routeExtCore } from "@/lib/mes/api/ext-route";
import { withTransaction } from "@/lib/db";
import { createPallet } from "@/lib/mes/pallet-api";
import { loadMember } from "@/lib/mes/api/core";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const REASON = "נסרק במפעל — חזר מהספק";

async function member(plantId: string, name: string, role: "operator" | "manager", extra: { roles?: string; machineId?: string; partnerId?: string } = {}) {
  const id = `ep-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [id, name, `${id}@t.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles, partner_id) values ($1, $2, $3, $4, $5, $6)`, [id, plantId, name, role, extra.roles ?? "", extra.partnerId ?? ""]);
  if (extra.machineId) await raw(`insert into machine_grants (user_id, machine_id) values ($1, $2)`, [id, extra.machineId]);
  return id;
}

/** ג.ר (ספק) ומכונת אמג'ד בשלב outsource; אמג'ד = משתמש של ג.ר; מנהל ייצור מנתב; מחסנאי בלי תפקיד מנהל סורק */
async function setup() {
  const owner = `ep-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים', $2, true)`, [owner, `${owner}@t.test`]);
  asUser(owner);
  const plantId = must(await api.bootstrap({ plantName: "אות הזהב" })).plantId;
  const stage = must(await api.createStage({ name: "ספק חיצוני", column: 1 })).id;
  must(await api.updateStage({ id: stage, outsource: true } as never));
  const pid = `part-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into partners (id, plant_id, name, role) values ($1, $2, 'ג.ר', 'supplier')`, [pid, plantId]);
  const amjad = { id: `${plantId}-amjad`, partnerId: pid };
  await raw(`insert into machines (id, plant_id, center_id, name, partner_id) values ($1, $2, $3, 'אמג''ד', $4)`, [amjad.id, plantId, stage, pid]);
  await raw(`insert into machines (id, plant_id, center_id, name, partner_id) values ($1, $2, $3, 'הקמה במפעל', '')`, [`${plantId}-home`, plantId, stage]);
  const sup = await member(plantId, "אמג'ד", "operator", { partnerId: pid, machineId: amjad.id });
  const prod = await member(plantId, "מנהל ייצור", "manager", { roles: "production" });
  const shipM = `${plantId}-shipm`;
  await raw(`insert into machines (id, plant_id, center_id, name, partner_id) values ($1, $2, 'ship', 'מחסן', '')`, [shipM, plantId]);
  const worker = await member(plantId, "מחסנאי", "operator", { machineId: shipM });
  return { owner, plantId, stage, amjad, sup, prod, worker };
}
type S = Awaited<ReturnType<typeof setup>>;

/** 1003481: הפקע כולה (4,400) נותבה לג.ר "ישר ללקוח", אמג'ד התחיל (at_supplier) והדפיס 7 שלטים של 480; ל־/6 אין מכונה בשורת המשטח */
async function job1003481(s: S) {
  asUser(s.owner);
  const jobNo = String(1003000 + Math.floor(Math.random() * 900000));
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח ד", itemCode: `IT-${jobNo}`, description: "קופסה", qty: 4400, gross: 4400, dueDate: "2026-12-20" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 4400, gross: 4400 }));
  must(await api.saveRoute({ woId, centers: [s.stage] }));
  must(await api.releaseWork([woId]));
  const route = ((await raw(`select id from ext_routes where wo_id = $1`, [woId])) as { id: string }[])[0]!;
  await routeExtCore((await loadMember(s.prod))!, { routeId: route.id, allocations: [{ machineId: s.amjad.id, qty: 4400, after: "direct" }] });
  const alloc = ((await raw(`select id, pallet_wo_id from ext_allocations where route_id = $1 and status <> 'cancelled'`, [route.id])) as { id: string; pallet_wo_id: string }[])[0]!;
  assert.equal(alloc.pallet_wo_id, woId, "the allocation is on the job itself (no cut)");
  asUser(s.sup);
  must(await api.startSetup({ woId, machineId: s.amjad.id }));
  must(await api.startRun(woId));
  const pallets: { woNo: string; id: string }[] = [];
  for (let i = 0; i < 7; i++) {
    const woNo = must(await createPallet({ woId, qty: 480, print: false } as never)).destWoNo;
    pallets.push({ woNo, id: ((await raw(`select id from work_orders where wo_no = $1`, [woNo])) as { id: string }[])[0]!.id });
  }
  // /6: the pallet row has no machine (so no supplier link) — as in the live query
  await raw(`update pallets set machine_name = '' where dest_wo_id = $1`, [pallets[5]!.id]);
  const a = ((await raw(`select status, after, qty, returned_qty from ext_allocations where id = $1`, [alloc.id])) as { status: string; after: string; qty: number; returned_qty: number }[])[0]!;
  assert.deepEqual([a.status, a.after, Number(a.qty), Number(a.returned_qty)], ["at_supplier", "direct", 4400, 0], "the live allocation");
  for (const p of pallets) {
    const st = ((await raw(`select w.status, (select string_agg(center_id || ':' || status, ',') from route_steps where work_order_id = w.id and status = 'active') as act from work_orders w where w.id = $1`, [p.id])) as { status: string; act: string }[])[0]!;
    assert.deepEqual([st.status, st.act], ["released", "ship:active"], p.woNo);
  }
  return { woId, orderId, routeId: route.id, allocId: alloc.id, pallets };
}

const scan = (code: string) => api.scanPallet({ code, samePlace: false } as never) as Promise<R<api.ScanReply>>;
const supplierQty = async (allocId: string) => ((await raw(`select qty, status from ext_allocations where id = $1`, [allocId])) as { qty: number; status: string }[])[0]!;
const backEvents = async (routeId: string) => (await raw(`select by_id, detail from ext_events where route_id = $1 and action = 'reroute_back' order by id`, [routeId])) as { by_id: string; detail: Record<string, unknown> }[];

test("1003481 (the owner 7.12): a warehouse worker scans all 7 pallets — /6 with no partner on its pallet row included — straight into one draft, no confirm; 480 comes off ג.ר per pallet, logged once each; the note issues for 3,360", async () => {
  const s = await setup();
  const j = await job1003481(s);
  asUser(s.worker);
  let docId = "";
  for (const p of j.pallets) {
    const r = await scan(p.woNo);
    assert.ok(r.ok, `${p.woNo}: ${!r.ok ? r.error : ""}`);
    const reply = must(r);
    assert.equal(reply.kind, "added", `${p.woNo} joins the draft, got ${JSON.stringify(reply).slice(0, 240)}`);
    if (reply.kind !== "added") return;
    assert.deepEqual(reply.backed, { woNo: p.woNo, partnerName: "ג.ר", qty: 480 }, p.woNo);
    docId = reply.draft.docId;
  }
  const inDraft = ((await raw(`select count(*)::int as n from ship_scan_pallets x join ship_scans s on s.id = x.scan_id where s.delivery_id = $1`, [docId])) as { n: number }[])[0]!.n;
  assert.equal(inDraft, 7, "all 7 on the one draft");
  const a = await supplierQty(j.allocId);
  assert.equal(Number(a.qty), 4400 - 3360, "ג.ר keeps 1,040");
  const plant = (await raw(`select sum(qty)::int as q, count(*)::int as n from ext_allocations where route_id = $1 and partner_id = '' and status = 'done'`, [j.routeId])) as { q: number; n: number }[];
  assert.deepEqual([plant[0]!.q, plant[0]!.n], [3360, 7], "the route still sums to 4,400");
  const ev = await backEvents(j.routeId);
  assert.equal(ev.length, 7, "one log row per pallet");
  assert.ok(ev.every((e) => e.by_id === s.worker && e.detail.reason === REASON && Number(e.detail.qty) === 480));
  // a second scan does not move the quantity again
  assert.equal((await scan(j.pallets[5]!.woNo)).ok, false);
  assert.equal((await backEvents(j.routeId)).length, 7);
  // the note issues for 3,360
  asUser(s.owner);
  const first = must(await api.issueDelivery(docId as never)) as api.ConfirmReply | true;
  if (first !== true) {
    assert.equal(first.kind, "need", JSON.stringify(first).slice(0, 200));
    const weights = Object.fromEntries((first as Extract<api.ConfirmReply, { kind: "need" }>).weights.map((w) => [w.itemCode, 3]));
    assert.equal(must(await api.issueDelivery({ id: docId, weights } as never)), true);
  }
  const note = must(await api.getDelivery(docId));
  assert.equal(note.status, "issued");
  const total = ((await raw(`select sum(qty)::int as q from delivery_pallets where delivery_id = $1`, [docId])) as { q: number }[])[0]!.q;
  assert.equal(total, 3360);
});

test("1003481/6 alone: the pallet with no machine on its row scans for the owner without a confirm and moves 480 once", async () => {
  const s = await setup();
  const j = await job1003481(s);
  asUser(s.owner);
  const reply = must(await scan(j.pallets[5]!.woNo));
  assert.equal(reply.kind, "added", JSON.stringify(reply).slice(0, 240));
  if (reply.kind !== "added") return;
  assert.deepEqual(reply.backed, { woNo: j.pallets[5]!.woNo, partnerName: "ג.ר", qty: 480 });
  assert.equal(Number((await supplierQty(j.allocId)).qty), 3920);
});

test("1003481: the supplier's allocation is already below the pallet's qty — the scan still goes in and takes only what is left; then nothing is left and the next pallet still scans", async () => {
  const s = await setup();
  const j = await job1003481(s);
  const m = (await loadMember(s.prod))!;
  // ג.ר keeps only 300 (a cut quantity moved back earlier)
  await withTransaction((tx) => extTakeOffSupplier(tx, m, { allocationId: j.allocId, qty: 4100, palletWoId: null, palletWoNo: "", reason: "test", action: "reroute_back", status: "routed" }));
  assert.equal(Number((await supplierQty(j.allocId)).qty), 300);
  asUser(s.worker);
  const r1 = must(await scan(j.pallets[0]!.woNo));
  assert.equal(r1.kind, "added", JSON.stringify(r1).slice(0, 240));
  if (r1.kind === "added") assert.equal(r1.backed?.qty, 300, "takes what is left");
  assert.equal((await supplierQty(j.allocId)).status, "cancelled", "nothing is left at ג.ר");
  const r2 = must(await scan(j.pallets[1]!.woNo));
  assert.equal(r2.kind, "added", JSON.stringify(r2).slice(0, 240));
});
