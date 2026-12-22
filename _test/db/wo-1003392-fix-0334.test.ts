// 0334 (הבעלים 3.12, פקע 1003392, הזמנה 73/051301 של 4,000): 1003392/1/1 (1,120) יצא ב־26/M00305 ואוחד אחריה בטעות לתוך 1003392/1;
// ממנו נחתך 1003392/1/2 (3,200) ונשארו 940 שלא קיימים. המלאי 3,020, והסריקה של 3,200 סורבה. המיגרציה מחזירה את 1/1 כמשטח של התעודה
// וסוגרת את ה־940. הרצף כאן הוא הרצף באתר החי (השאילתא scripts/db-read/wo-1003392-ship.sql).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { asUser, execSql, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet, mergePallets } from "@/lib/mes/pallet-api";
import { stockByOrder } from "@/lib/mes/api/stock";
import { israelYmd } from "@/lib/mes/rules/dates";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const migrate = () => execSql(readFileSync("migrations/0334_wo_1003392_ship_fix.sql", "utf8"));

async function live() {
  const uid = `m334-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים', $2, true)`, [uid, `${uid}@x.test`]);
  asUser(uid);
  const { plantId } = must(await api.bootstrap({ plantName: "מפעל 0334" })) as { plantId: string };
  const { id: orderId } = must(await api.createOrder({ jobNo: "1003392", orderNo: "73/051301", customer: "לקוח", itemCode: "I-334", description: "קופסה", qty: 4000, price: 2, dueDate: israelYmd() } as never));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 4140, gross: 4140 } as never));
  must(await api.saveRoute({ woId, centers: ["pack", "ship"] } as never));
  must(await api.releaseWork([woId] as never));
  must(await api.startSetup({ woId, machineId: `${plantId}-pack` } as never));
  must(await api.startRun(woId as never));
  must(await createPallet({ woId, qty: 4140, print: false } as never));
  const id = async (no: string) => ((await raw(`select id from work_orders where plant_id = $1 and wo_no = $2`, [plantId, no]))[0] as { id: string }).id;
  const p1 = await id("1003392/1");
  must(await createPallet({ woId: p1, qty: 1120, print: false } as never));
  must(await api.scanPallet({ code: "1003392/1/1", samePlace: true } as never));
  const scan = (await raw(`select id from ship_scans where plant_id = $1`, [plantId]))[0] as { id: string };
  const note = must(await api.confirmScanDraft({ scanId: scan.id, weights: { "I-334": 5 } } as never)) as { deliveryId: string };
  await raw(`update deliveries set doc_no = '26/M00305' where id = $1`, [note.deliveryId]);
  // באתר החי: 1/1 אוחד חזרה אחרי ההנפקה (בקוד שאחרי התיקון זה נחסם; כאן נכתב כמו שנכתב אז)
  const p11 = await id("1003392/1/1");
  await raw(`update work_orders set qty = qty + 1120, gross_qty = gross_qty + 1120 where id = $1`, [p1]);
  await raw(`update work_orders set qty = 0, gross_qty = 0, status = 'done' where id = $1`, [p11]);
  await raw(`update route_steps set status = 'done' where work_order_id = $1 and status = 'active'`, [p11]);
  await raw(`insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot) values ($1, $2, $3, 'merge', 'אוחד לתוך 1003392/1 בממתין למשלוח: 1,120 · נסגרה', $4, '{}')`, [crypto.randomUUID(), plantId, p11, uid]);
  must(await createPallet({ woId: p1, qty: 3200, print: false } as never));
  const qty = async (no: string) => {
    const r = (await raw(`select w.qty, w.status, (select string_agg(center_id || ':' || status, ',') from route_steps s where s.work_order_id = w.id) as route from work_orders w where w.plant_id = $1 and w.wo_no = $2`, [plantId, no]))[0] as { qty: number; status: string; route: string };
    return `${Number(r.qty)} ${r.status} ${r.route}`;
  };
  const stock = async () => (await stockByOrder(plantId, [orderId])).get(orderId)!;
  const noteRow = async () => (await raw(`select status, hash_doc, issued_at::text, (select json_agg(json_build_object('q', qty, 'job', job_no) order by job_no) from delivery_lines where delivery_id = d.id) as lines, (select json_agg(json_build_object('wo', wo_no, 'q', qty)) from delivery_pallets where delivery_id = d.id) as pallets, (select sum(qty)::int from delivery_stock_moves where delivery_id = d.id) as moves from deliveries d where d.id = $1`, [note.deliveryId]))[0];
  return { plantId, orderId, p1, p11, qty, stock, noteRow };
}

test("0334: the live state (940 phantom, 1/1 merged back after M00305) → 1/1 is M00305's pallet again, 1003392/1 closed at 0, 3,200 waits and scans; M00305 untouched; once only", async () => {
  const s = await live();
  assert.deepEqual([await s.qty("1003392/1"), await s.qty("1003392/1/1"), await s.qty("1003392/1/2")], ["940 released ship:active", "0 done ship:done", "3200 released ship:active"], "as read on 3.12");
  assert.equal((await s.stock()).available, 3020, "the refusal: 940 + 3,200 − 1,120");
  const before = await s.noteRow();

  await migrate();
  assert.deepEqual([await s.qty("1003392/1"), await s.qty("1003392/1/1"), await s.qty("1003392/1/2")], ["0 done ship:done", "1120 released ship:active", "3200 released ship:active"]);
  const st = await s.stock();
  assert.deepEqual([st.taken, st.available], [1120, 3200], "3,200 waits, the 1,120 counted once");
  assert.deepEqual(await s.noteRow(), before, "M00305: status, accounting file, lines, pallets and stock moves unchanged");
  const p12 = ((await raw(`select id from work_orders where plant_id = $1 and wo_no = '1003392/1/2'`, [s.plantId]))[0] as { id: string }).id;
  const moves = (await raw(`select id, kind from movements where id like 'fix-1003392-%' order by id`)) as { id: string; kind: string }[];
  assert.deepEqual(moves.map((m) => [m.id, m.kind]).sort(), [[`fix-1003392-${s.p1}`, "fix"], [`fix-1003392-${s.p11}`, "fix"], [`fix-1003392-${p12}`, "fix"]].sort());
  const labels = (await raw(`select box_no, box_count, qty, extra, code from box_labels where work_order_id = $1 order by box_no`, [p12])) as { box_no: number; box_count: number; qty: number; extra: boolean; code: string }[];
  assert.deepEqual(labels.map((l) => [l.box_no, l.box_count, Number(l.qty), l.extra]), [[1, 3, 1120, false], [2, 3, 1120, false], [3, 3, 960, false]], "3 cartons: 1,120 + 1,120 + 960");
  assert.ok(labels.every((l) => /^BX[A-HJ-NP-Z2-9]{8}$/.test(l.code)) && new Set(labels.map((l) => l.code)).size === 3, "codes the carton scan reads");

  await migrate();
  assert.equal(Number(((await raw(`select count(*)::int as n from movements where id like 'fix-1003392-%'`))[0] as { n: number }).n), 3, "running again changes nothing");
  assert.equal(Number(((await raw(`select count(*)::int as n from box_labels where work_order_id = $1`, [p12]))[0] as { n: number }).n), 3);
  assert.equal(await s.qty("1003392/1/1"), "1120 released ship:active");

  // והמשטח של 3,200 נסרק ומונפק
  const scanned = (await api.scanPallet({ code: "1003392/1/2", samePlace: true } as never)) as R<{ kind: string }>;
  assert.ok(scanned.ok, scanned.ok ? "" : scanned.error);
  const line = (scanned as unknown as { data: { draft: { lines: { qty: number; cartons: number; split: string }[] } } }).data.draft.lines[0]!;
  assert.deepEqual([line.qty, line.cartons, line.split], [3200, 3, "2*1120 + 1*960"], "the note line: 3 cartons");
  const scan = (await raw(`select id from ship_scans where plant_id = $1`, [s.plantId]))[0] as { id: string };
  must(await api.confirmScanDraft({ scanId: scan.id, weights: { "I-334": 5 } } as never));
  assert.equal((await s.stock()).available, 0);
});

test("0334: any mismatch (another quantity on 1/2, a signed note, the merge undone, labels already on 1/2) → nothing changes", async () => {
  // בלי קלקול: חלה (כדי שהבדיקה תראה שהתנאי הוא שעצר)
  {
    const s = await live();
    await raw(`update orders set job_no = '1003392' where id = $1`, [s.orderId]);
    await raw(`update orders set job_no = 'two-' || id where job_no = '1003392' and id <> $1`, [s.orderId]);
    await migrate();
    assert.equal(await s.qty("1003392/1"), "0 done ship:done", "applies on an exact match");
  }
  for (const spoil of [
    `update work_orders set qty = 3100 where wo_no = '1003392/1/2'`,
    `update deliveries set pod_signed_at = now() where doc_no = '26/M00305'`,
    `update movements set undone_at = now() where kind = 'merge' and summary like 'אוחד לתוך 1003392/1 ב%'`,
    `insert into box_labels (id, plant_id, work_order_id, batch_id, box_no, box_count, qty, units_per_box, center_id, code) select 'pre-' || w.id, w.plant_id, w.id, 'pre', 1, 1, 100, 100, 'ship', 'BXPRE' || substr(md5(w.id), 1, 5) from work_orders w join orders o on o.id = w.order_id where w.wo_no = '1003392/1/2' and o.job_no = '1003392'`,
  ]) {
    // אחת בלבד: הזמנה קודמת של הבדיקה מקבלת מספר אחר
    await raw(`update orders set job_no = 'old-' || id where job_no = '1003392'`);
    const s = await live();
    await raw(spoil);
    await migrate();
    assert.equal(await s.qty("1003392/1"), "940 released ship:active", spoil);
    assert.equal(await s.qty("1003392/1/1"), "0 done ship:done", spoil);
  }
});
