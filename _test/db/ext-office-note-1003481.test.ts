// ספק חיצוני, 1003481 (הבעלים 9.12, 13:05): במשרד, /ship?view=new, "משטחים בתעודה" → 1003481/3 → "הפקת תעודה" נכשל "הכמות גדולה ממה שיש בפקע".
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

const note = (orderId: string, woIds: string[], qty = 0) => api.createDelivery({ lines: [{ orderId, qty, woIds }], shipAddress: "", shipNote: "", docDate: "", lang: "he" } as never) as Promise<R<{ id: string }>>;
const supplierQty = async (allocId: string) => Number(((await raw(`select qty from ext_allocations where id = $1`, [allocId])) as { qty: number }[])[0]!.qty);

async function issue(docId: string) {
  const first = must(await api.issueDelivery(docId as never)) as api.ConfirmReply | true;
  if (first !== true) {
    assert.equal(first.kind, "need", JSON.stringify(first).slice(0, 200));
    const weights = Object.fromEntries((first as Extract<api.ConfirmReply, { kind: "need" }>).weights.map((w) => [w.itemCode, 3]));
    assert.equal(must(await api.issueDelivery({ id: docId, weights } as never)), true);
  }
}

test("1003481 (the owner 9.12): /6 already left on a scanned note; the office ticks /3 and then /4 under 'משטחים בתעודה' — each note is made and issued, 480 comes off ג.ר once per pallet", async () => {
  const s = await setup();
  const j = await job1003481(s);
  // /6 left earlier on a note from the warehouse scan (M00379), as live
  asUser(s.worker);
  const r6 = must((await api.scanPallet({ code: j.pallets[5]!.woNo, samePlace: false } as never)) as R<api.ScanReply>);
  assert.equal(r6.kind, "added");
  asUser(s.owner);
  if (r6.kind === "added") await issue(r6.draft.docId);
  assert.equal(await supplierQty(j.allocId), 3920);
  for (const [i, left] of [[2, 3440], [3, 2960]] as const) {
    const r = await note(j.orderId, [j.pallets[i]!.id]);
    assert.ok(r.ok, `${j.pallets[i]!.woNo}: ${!r.ok ? r.error : ""}`);
    await issue(must(r).id);
    assert.equal(must(await api.getDelivery(must(r).id)).status, "issued");
    assert.equal(await supplierQty(j.allocId), left, "480 off the supplier, once");
  }
  const ev = (await raw(`select count(*)::int as n from ext_events where route_id = $1 and action in ('reroute_back', 'kept_in_plant')`, [j.routeId])) as { n: number }[];
  assert.equal(ev[0]!.n, 3, "one log row per pallet");
});

test("1003481: a pallet the supplier already put on its own scan draft is refused in the office, and nothing moves off the supplier", async () => {
  const s = await setup();
  const j = await job1003481(s);
  asUser(s.sup);
  const r = await api.scanPallet({ code: j.pallets[0]!.woNo, samePlace: false } as never);
  if (!r.ok) return; // the supplier could not scan it: nothing to test here
  asUser(s.owner);
  const before = await supplierQty(j.allocId);
  const got = await note(j.orderId, [j.pallets[0]!.id]);
  assert.equal(got.ok, false);
  assert.equal(await supplierQty(j.allocId), before);
});

test("1003481 (the owner 9.12): with no pallet ticked — a typed 480 on the line — the note is made and issued, and the pallet it ties comes off ג.ר", async () => {
  const s = await setup();
  const j = await job1003481(s);
  asUser(s.owner);
  const r = await note(j.orderId, [], 480);
  assert.ok(r.ok, !r.ok ? r.error : "");
  await issue(must(r).id);
  assert.equal(must(await api.getDelivery(must(r).id)).status, "issued");
  assert.equal(await supplierQty(j.allocId), 3920, "480 off the supplier, once");
  const tied = (await raw(`select wo_id from delivery_pallets where delivery_id = $1`, [must(r).id])) as { wo_id: string }[];
  assert.equal(tied.length, 1);
  const own = (await raw(`select count(*)::int as n from ext_allocations where pallet_wo_id = $1 and partner_id = '' and status = 'done'`, [tied[0]!.wo_id])) as { n: number }[];
  assert.equal(own[0]!.n, 1, "the tied pallet is the one taken off the supplier");
});

test("1003481: a draft made before the fix (pallet tied, still 'at supplier') issues: the issue takes it off the supplier first", async () => {
  const s = await setup();
  const j = await job1003481(s);
  asUser(s.owner);
  const r = must(await note(j.orderId, [j.pallets[2]!.id]));
  // undo what the new createDelivery did, so the draft is as one made before this fix (M00414)
  await raw(`with d as (delete from ext_allocations where pallet_wo_id = $1 and partner_id = '' returning 1) update ext_allocations set qty = 4400, status = 'at_supplier' where id = $2`, [j.pallets[2]!.id, j.allocId]);
  await issue(r.id);
  assert.equal(must(await api.getDelivery(r.id)).status, "issued");
  assert.equal(await supplierQty(j.allocId), 3920);
});

test("1003481 (the owner 9.12, after #488): with /6 gone and no open draft, the order still shows on /ship?view=new with its pallets to tick", async () => {
  const s = await setup();
  const j = await job1003481(s);
  asUser(s.worker);
  const r6 = must((await api.scanPallet({ code: j.pallets[5]!.woNo, samePlace: false } as never)) as R<api.ScanReply>);
  asUser(s.owner);
  if (r6.kind === "added") await issue(r6.draft.docId);
  // M00379 is signed (shipped) live
  if (r6.kind === "added") await raw(`update deliveries set status = 'shipped', shipped_at = now() where id = $1`, [r6.draft.docId]);
  // M00414 was made before #488 and cancelled: nothing of it is left, and no pallet was taken off ג.ר — only /6 is ours
  const rows = must(await api.listShipCandidates(undefined as never));
  const row = rows.find((x) => x.id === j.orderId);
  assert.ok(row, "the order is on the list");
  assert.equal(row.freePallets, 6, "the six pallets still at ship can be ticked");
  assert.ok(row.limit >= 480, `limit ${row.limit}`);
  const pallets = must(await api.orderPallets({ orderIds: [j.orderId] } as never))[j.orderId] ?? [];
  assert.equal(pallets.length, 6);
  // and one of them issues
  const r = await note(j.orderId, [pallets[0]!.woId]);
  assert.ok(r.ok, !r.ok ? r.error : "");
  await issue(must(r).id);
});

/** live shape (CTO 9.12): /6 left on M00379 (signed), and ג.ר was never reduced for it — no in-house allocation on /6 */
async function sixShippedLive(s: S, j: Awaited<ReturnType<typeof job1003481>>) {
  asUser(s.worker);
  const r6 = must((await api.scanPallet({ code: j.pallets[5]!.woNo, samePlace: false } as never)) as R<api.ScanReply>);
  asUser(s.owner);
  assert.equal(r6.kind, "added");
  if (r6.kind !== "added") return;
  await issue(r6.draft.docId);
  await raw(`with d as (delete from ext_allocations where pallet_wo_id = $1 and partner_id = '' returning 1) update ext_allocations set qty = 4400, status = 'at_supplier' where id = $2`, [j.pallets[5]!.id, j.allocId]);
  await raw(`update deliveries set status = 'shipped', shipped_at = now() where id = $1`, [r6.draft.docId]);
}

test("1003481 live shape: stockByOrder counts the pallets standing at the plant — 7 × 480 minus the 480 on M00379 — and none of them is 'at supplier'", async () => {
  const s = await setup();
  const j = await job1003481(s);
  await sixShippedLive(s, j);
  const { stockByOrder } = await import("@/lib/mes/api/stock");
  const st = (await stockByOrder(s.plantId, [j.orderId])).get(j.orderId)!;
  assert.deepEqual([st.ready, st.taken, st.available, st.limit, st.atSupplier], [3360, 480, 2880, 2880, 4400 - 3360]);
  const row = must(await api.listShipCandidates(undefined as never)).find((x) => x.id === j.orderId);
  assert.ok(row, "listed");
  assert.equal(row.qty, 2880);
});

test("1003481 live shape (CTO 9.12): the warehouse scans /3 and then /4 into the same draft, and it issues for 960", async () => {
  const s = await setup();
  const j = await job1003481(s);
  await sixShippedLive(s, j);
  asUser(s.worker);
  let docId = "";
  for (const i of [2, 3]) {
    const r = await api.scanPallet({ code: j.pallets[i]!.woNo, samePlace: false } as never) as R<api.ScanReply>;
    assert.ok(r.ok, `${j.pallets[i]!.woNo}: ${!r.ok ? r.error : ""}`);
    const reply = must(r);
    assert.equal(reply.kind, "added", JSON.stringify(reply).slice(0, 240));
    if (reply.kind === "added") docId = reply.draft.docId;
  }
  asUser(s.owner);
  await issue(docId);
  const total = ((await raw(`select sum(qty)::int as q from delivery_pallets where delivery_id = $1`, [docId])) as { q: number }[])[0]!.q;
  assert.equal(total, 960);
  assert.equal(await supplierQty(j.allocId), 4400 - 960);
});
