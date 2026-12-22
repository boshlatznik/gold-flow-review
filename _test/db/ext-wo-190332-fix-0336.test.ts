// 0336 (הבעלים 6.12, פקע 190332, הזמנה 73/050938 של 3,000): "אין" — שום דבר של 190332 לא אצל ג.ר אריזות והדבקות ולא נשאר כלום.
// הפקע (3,950, ממתינה בשלב הספק החיצוני, יעד routed של 3,950 בלי חזרה) נסגרת ב־0, והניתוב והיעד מתבטלים כמו ב־withdrawExtRoutes.
// H190332 (1,806), תנועות המלאי שלה וחשבשבת לא משתנים. הרצף כאן הוא המצב שנקרא באתר (scripts/db-read/wo-190332-balance.sql).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { asUser, execSql, getSql, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { ensureExtRoutes, extStats, listExtSectionCore, routeExtCore } from "@/lib/mes/api/ext-route";
import { applySnap, type WoSnap } from "@/lib/mes/api/movements";
import { loadMember } from "@/lib/mes/api/core";
import { stockByOrder } from "@/lib/mes/api/stock";
import { fullSnap, usableSnap } from "@/lib/mes/rules/pallet-reopen";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const SQL = readFileSync("migrations/0336_wo_190332_close.sql", "utf8");
const migrate = () => execSql(SQL);
const EXT = "s-2d82637e";
const ROUTE = "1:paper:done > 2:prepress:done > 3:print:done > 4:die:done > 5:s-2d82637e:active > 6:pack:pending > 7:ship:done";

async function live() {
  // אחת בלבד: הזמנה קודמת של הבדיקה מקבלת מספר אחר
  await raw(`update orders set job_no = 'old-' || id where job_no = '190332'`);
  await raw(`update work_orders set wo_no = 'old-' || id where wo_no = '190332'`);
  await raw(`update purchase_orders set number = null where number = 26200003`);
  const uid = `m336-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'הבעלים', $2, true)`, [uid, `${uid}@x.test`]);
  asUser(uid);
  const { plantId } = must(await api.bootstrap({ plantName: "מפעל 0336" })) as { plantId: string };
  // שלב הספק החיצוני באתר: s-2d82637e
  const stage = must(await api.createStage({ name: "ספק חיצוני", column: 1 })).id;
  must(await api.updateStage({ id: stage, outsource: true } as never));
  await raw(`update plant_stages set id = $1 where plant_id = $2 and id = $3`, [EXT, plantId, stage]);
  const pid = `gr-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into partners (id, plant_id, name, role) values ($1, $2, 'ג.ר אריזות והדבקות', 'supplier')`, [pid, plantId]);
  const machineId = `${plantId}-gr`;
  await raw(`insert into machines (id, plant_id, center_id, name, partner_id) values ($1, $2, $3, 'ג.ר אריזות', $4)`, [machineId, plantId, EXT, pid]);
  const prod = `m336p-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'עובד', $2, true)`, [prod, `${prod}@x.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles) values ($1, $2, 'עובד', 'manager', 'production')`, [prod, plantId]);

  const { id: orderId } = must(await api.createOrder({ jobNo: "190332", orderNo: "73/050938", customer: "לקוח", itemCode: "I-336", description: "קופסה", qty: 3000, price: 1, dueDate: "2026-11-01" } as never));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 3950, gross: 3950 } as never));
  must(await api.saveRoute({ woId, centers: ["paper", "prepress", "print", "die", EXT, "pack", "ship"] } as never));
  must(await api.releaseWork([woId] as never));
  // מהישנה: wo_no 190332, legacy_no 190332, ושלבי המסלול כמו שנקראו (המשלוח done כבר מהישנה)
  await raw(`update work_orders set wo_no = '190332', legacy_no = '190332', legacy_shipped = false, boxed_here = 0 where id = $1`, [woId]);
  await raw(`update route_steps set status = case when seq < 5 or seq = 7 then 'done' when seq = 5 then 'active' else 'pending' end where work_order_id = $1`, [woId]);
  const sql = await getSql();
  await ensureExtRoutes(sql, plantId, [woId]);
  const route = ((await raw(`select id from ext_routes where wo_id = $1`, [woId])) as { id: string }[])[0]!;
  await routeExtCore((await loadMember(prod))!, { routeId: route.id, allocations: [{ machineId, qty: 3950, after: "return" }] });
  await raw(`update ext_allocations set created_at = '2026-11-30 10:47:37.958131+00' where route_id = $1`, [route.id]);
  // pre-check 6.12: the allocation points at PO 26200003 to ג.ר — approved 30.11 10:49, not sent to the supplier, queued for Hashavshevet
  // (hash-queued), 2 lines; ours is line 2: 52290, 3,950 × 0.70, job 190332. 0336 must not touch any of it.
  const po = `po-${crypto.randomUUID().slice(0, 8)}`;
  const poLine = `pl-${po}`;
  const step5 = ((await raw(`select id from route_steps where work_order_id = $1 and seq = 5`, [woId])) as { id: string }[])[0]!.id;
  await raw(`insert into purchase_orders (id, plant_id, number, status, supplier_key, supplier_name, auto, approved_at, hash_queued_at, hash_batch) values ($1, $2, 26200003, 'approved', 'GR', 'ג.ר אריזות והדבקות', 'subcontract', '2026-11-30 10:49:00+00', '2026-11-30 10:49:00+00', 'b1')`, [po, plantId]);
  await raw(`insert into purchase_lines (id, order_id, plant_id, line_no, item_key, item_name, qty, unit, price, job_no) values ($4, $2, $3, 1, '52290', 'הדבקה אחרת', 500, 'יח', 0.7, '190999'), ($1, $2, $3, 2, '52290', 'הדבקה 190332', 3950, 'יח', 0.7, '190332')`, [poLine, po, plantId, `${poLine}-other`]);
  await raw(`insert into purchase_subcontract_jobs (plant_id, wo_id, step_id, order_id, line_id, partner_id, center_id, wo_no) values ($1, $2, $3, $4, $5, $6, $7, '190332')`, [plantId, woId, step5, po, poLine, pid, EXT]);
  await raw(`insert into purchase_order_events (plant_id, order_id, by_name, action) values ($1, $2, 'הבעלים', 'approve'), ($1, $2, 'GOLD FLOW', 'hash-queued')`, [plantId, po]);
  await raw(`update ext_allocations set po_id = $1, po_line_id = $2 where route_id = $3`, [po, poLine, route.id]);
  // H190332: 5 תעודות חשבשבת בישנה = 1,806, נשלחו; תנועות המלאי 1,806
  const doc = `h-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into deliveries (id, plant_id, doc_no, customer, status) values ($1, $2, 'H190332', 'לקוח', 'shipped')`, [doc, plantId]);
  const line = `l-${doc}`;
  await raw(`insert into delivery_lines (id, delivery_id, order_id, item_code, description, qty) values ($1, $2, $3, 'I-336', 'קופסה', 1806)`, [line, doc, orderId]);
  await raw(`insert into delivery_stock_moves (id, plant_id, delivery_id, line_id, order_id, job_no, item_code, qty, kind) values ($1, $2, $3, $4, $5, '190332', 'I-336', 1806, 'issue')`, [`mv-${doc}`, plantId, doc, line, orderId]);

  const wo = async () => (await raw(`select w.qty, w.status, (select string_agg(s.seq || ':' || s.center_id || ':' || s.status, ' > ' order by s.seq) from route_steps s where s.work_order_id = w.id) as route from work_orders w where w.id = $1`, [woId]))[0] as { qty: number; status: string; route: string };
  const ext = async () => (await raw(`select r.status as route, a.status as alloc, a.qty, a.returned_qty from ext_routes r join ext_allocations a on a.route_id = r.id where r.id = $1`, [route.id]))[0] as { route: string; alloc: string; qty: number; returned_qty: number };
  const note = async () => (await raw(`select d.status, d.doc_no, d.hash_doc, (select json_agg(json_build_object('q', l.qty, 'o', l.order_id)) from delivery_lines l where l.delivery_id = d.id) as lines, (select sum(m.qty)::int from delivery_stock_moves m where m.delivery_id = d.id) as moves from deliveries d where d.id = $1`, [doc]))[0];
  // everything of the PO, as rows: the header, its lines, the job links, its log, an office task, the allocation's link
  const poState = async () => ({
    order: (await raw(`select * from purchase_orders where id = $1`, [po]))[0],
    lines: await raw(`select * from purchase_lines where order_id = $1 order by line_no`, [po]),
    subJobs: await raw(`select * from purchase_subcontract_jobs where order_id = $1`, [po]),
    events: ((await raw(`select action, by_name from purchase_order_events where order_id = $1 order by id`, [po])) as { action: string; by_name: string }[]).map((e) => `${e.action}:${e.by_name}`),
    tasks: Number(((await raw(`select count(*)::int as n from tasks where id like 'purchase-sub-%'`))[0] as { n: number }).n),
    link: (await raw(`select po_id, po_line_id from ext_allocations where po_line_id = $1`, [poLine]))[0],
  });
  return { plantId, orderId, woId, routeId: route.id, sql, wo, ext, note, po, poLine, poState };
}

test("0336: the live state of 190332 (3,950 routed to ג.ר, nothing there) → closed at 0, route and allocation cancelled with no return, a fix movement with a full snapshot; H190332, its stock and PO 26200003 untouched; once only", async () => {
  const s = await live();
  const w0 = await s.wo();
  assert.deepEqual([Number(w0.qty), w0.status, w0.route], [3950, "released", ROUTE], "as read on 6.12");
  const e0 = await s.ext();
  assert.deepEqual([e0.route, e0.alloc, Number(e0.qty), Number(e0.returned_qty)], ["routed", "routed", 3950, 0]);
  const sec0 = await listExtSectionCore(s.sql, s.plantId);
  assert.ok(JSON.stringify(sec0.rows).includes(s.woId) && sec0.routed === 1, "listed as routed to the supplier");
  const noteBefore = await s.note();
  const poBefore = await s.poState();
  assert.deepEqual(poBefore.events, ["approve:הבעלים", "hash-queued:GOLD FLOW"]);
  const stockBefore = (await stockByOrder(s.plantId, [s.orderId])).get(s.orderId);

  await migrate();
  const w1 = await s.wo();
  assert.deepEqual([Number(w1.qty), w1.status, w1.route], [0, "done", "1:paper:done > 2:prepress:done > 3:print:done > 4:die:done > 5:s-2d82637e:done > 6:pack:done > 7:ship:done"]);
  const e1 = await s.ext();
  assert.deepEqual([e1.route, e1.alloc, Number(e1.qty), Number(e1.returned_qty)], ["cancelled", "cancelled", 3950, 0], "closed with no return expected");
  const evs = (await raw(`select action, by_name from ext_events where route_id = $1 and action = 'withdrawn'`, [s.routeId])) as { action: string; by_name: string }[];
  assert.deepEqual(evs.map((e) => [e.action, e.by_name]), [["withdrawn", "מערכת"]]);
  assert.deepEqual(await s.note(), noteBefore, "H190332: status, lines and stock moves unchanged");
  assert.deepEqual((await stockByOrder(s.plantId, [s.orderId])).get(s.orderId)?.taken, stockBefore?.taken, "taken stays 1,806");
  const sec1 = await listExtSectionCore(s.sql, s.plantId);
  assert.deepEqual([JSON.stringify(sec1.rows).includes(s.woId), sec1.routed], [false, 0], "no longer at the supplier");
  assert.equal((await extStats(s.sql, s.plantId)).routed, 0);
  assert.deepEqual(await s.poState(), poBefore, "PO 26200003 (queued for Hashavshevet): header, both lines, job link and log unchanged, no office task; the cancelled allocation still points at line 2");
  assert.deepEqual(await s.poState().then((p) => p.link), { po_id: s.po, po_line_id: s.poLine });

  const moves = (await raw(`select id, kind, summary, actor_id, snapshot from movements where id like 'fix-190332-%'`)) as { id: string; kind: string; summary: string; actor_id: string; snapshot: string }[];
  assert.equal(moves.length, 1);
  assert.deepEqual([moves[0]!.id, moves[0]!.kind, moves[0]!.summary, moves[0]!.actor_id], [`fix-190332-${s.woId}`, "fix", "תיקון (הבעלים 6.12): אין סחורה אצל ג.ר ולא נשאר כלום; 3,950 → 0, נסגרה", "system"]);
  const snap = usableSnap(moves[0]!.snapshot)!;
  assert.ok(snap && fullSnap(snap), "a full snapshot, the shape applySnap restores");
  assert.deepEqual([snap.status, snap.qty], ["released", 3950]);

  // the app's own sweep does not bring the route back
  await ensureExtRoutes(s.sql, s.plantId);
  assert.deepEqual([(await s.ext()).route, (await s.ext()).alloc], ["cancelled", "cancelled"]);
  assert.equal(Number(((await raw(`select count(*)::int as n from ext_routes where wo_id = $1`, [s.woId]))[0] as { n: number }).n), 1);

  await migrate();
  assert.equal(Number(((await raw(`select count(*)::int as n from movements where id like 'fix-190332-%'`))[0] as { n: number }).n), 1, "running again changes nothing");
  assert.equal(Number(((await raw(`select count(*)::int as n from ext_events where route_id = $1 and action = 'withdrawn'`, [s.routeId]))[0] as { n: number }).n), 1);
  assert.equal((await s.wo()).status, "done");
  assert.deepEqual(await s.poState(), poBefore, "the PO is still untouched");

  // undo the existing way: the snapshot restores the steps as they were
  await applySnap(s.plantId, s.woId, JSON.parse(moves[0]!.snapshot) as WoSnap);
  assert.equal((await s.wo()).route, ROUTE);
});

test("0336: a database without job 190332 → nothing, no error", async () => {
  await raw(`update orders set job_no = 'old-' || id where job_no = '190332'`);
  await migrate();
});

test("0336: any mismatch (quantity, route, allocation, the PO or its line, the note, stock moves, an open run) → raises and nothing changes", async () => {
  // בלי קלקול: חלה (כדי שהבדיקה תראה שהתנאי הוא שעצר)
  {
    const s = await live();
    await migrate();
    assert.equal((await s.wo()).status, "done", "applies on an exact match");
    await raw(`update work_orders set wo_no = 'old-' || id where wo_no = '190332'`);
    await raw(`update purchase_orders set number = null where number = 26200003`);
  }
  for (const spoil of [
    `update work_orders set qty = 3900 where wo_no = '190332'`,
    `update work_orders set boxed_here = 10 where wo_no = '190332'`,
    `update work_orders set legacy_shipped = true where wo_no = '190332'`,
    `update orders set qty_ordered = 3100 where job_no = '190332'`,
    `update orders set delivery_method = 'pickup' where job_no = '190332'`,
    `update route_steps set status = 'active' where seq = 6 and work_order_id in (select id from work_orders where wo_no = '190332')`,
    `update ext_allocations set returned_qty = 100 where pallet_wo_id in (select id from work_orders where wo_no = '190332')`,
    `update ext_allocations set created_at = created_at + interval '1 second' where pallet_wo_id in (select id from work_orders where wo_no = '190332')`,
    `update ext_allocations set po_id = 'po-x', po_line_id = 'pl-x' where pallet_wo_id in (select id from work_orders where wo_no = '190332')`,
    `update purchase_orders set status = 'draft' where number = 26200003`,
    `update purchase_lines set qty = 3900 where job_no = '190332' and order_id in (select id from purchase_orders where number = 26200003)`,
    `update ext_allocations set po_line_id = null where pallet_wo_id in (select id from work_orders where wo_no = '190332')`,
    `update deliveries set status = 'issued' where doc_no = 'H190332'`,
    `update delivery_stock_moves set qty = 1800 where job_no = '190332'`,
    `insert into runs (id, plant_id, work_order_id, step_id, machine_id, operator_id, phase, good_qty, scrap_qty) select 'open-' || w.id, w.plant_id, w.id, s.id, w.plant_id || '-gr', 'x', 'run', 0, 0 from work_orders w join route_steps s on s.work_order_id = w.id and s.seq = 5 where w.wo_no = '190332'`,
  ]) {
    const s = await live();
    await raw(spoil);
    await assert.rejects(migrate(), /0336/, spoil);
    const w = await s.wo();
    assert.equal(w.status, "released", spoil);
    assert.equal((await s.ext()).route, "routed", spoil);
    assert.equal(Number(((await raw(`select count(*)::int as n from movements where id = $1`, [`fix-190332-${s.woId}`]))[0] as { n: number }).n), 0, spoil);
    assert.equal((await s.poState()).lines.length, 2, spoil);
    // הקלקול נשאר על המפעל הזה; הבא מתחיל מהזמנה חדשה
    await raw(`update work_orders set wo_no = 'old-' || id where wo_no = '190332'`);
    await raw(`update purchase_orders set number = null where number = 26200003`);
  }
});
