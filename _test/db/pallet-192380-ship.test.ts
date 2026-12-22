// 192380/1/1..6 (the owner 6.12.2026: "למה אי אפשר לסרוק את המשטח", "למה לא מופיע בממתין למשלוח"): הזמנה 73/051158 של 3,000, פקע מהישנה (192380, 1,074 בתחנה מותאמת),
// תעודה H192380 מ־1.11 עם 966, ו־6 משטחים של 252 בממתין למשלוח.
import assert from "node:assert/strict";
import { test } from "node:test";
import { asUser, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { stockByOrder } from "@/lib/mes/api/stock";
import { israelYmd } from "@/lib/mes/rules/dates";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

async function setup() {
  const uid = `w80-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים', $2, true)`, [uid, `${uid}@x.test`]);
  asUser(uid);
  const { plantId } = must(await api.bootstrap({ plantName: "מפעל 192380" })) as { plantId: string };
  const { id: orderId } = must(await api.createOrder({ jobNo: "192380", orderNo: "73/051158", customer: "לקוח ד", itemCode: "52290", description: "מגש", qty: 3000, price: 2, dueDate: israelYmd() } as never));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 3276, gross: 3276 } as never));
  must(await api.saveRoute({ woId, centers: ["pack", "ship"] } as never));
  must(await api.releaseWork([woId] as never));
  must(await api.startSetup({ woId, machineId: `${plantId}-pack` } as never));
  must(await api.startRun(woId as never));
  const first = must(await createPallet({ woId, qty: 3276, print: false } as never)) as { destWoNo: string };
  assert.equal(first.destWoNo, "192380/1");
  const id = async (no: string) => ((await raw(`select id from work_orders where plant_id = $1 and wo_no = $2`, [plantId, no]))[0] as { id: string }).id;
  const p1 = await id("192380/1");
  for (let i = 0; i < 6; i++) must(await createPallet({ woId: p1, qty: 252, print: false } as never));
  // המצב החי: 192380/1 (1,764) עוד באריזה; הפקע האם מהישנה (1,074) בתחנה מותאמת; תעודה H192380 מ־1.11 עם 966
  await raw(`update route_steps set status = 'active' where work_order_id = $1 and center_id = 'pack'`, [p1]);
  await raw(`update route_steps set status = 'pending' where work_order_id = $1 and center_id = 'ship'`, [p1]);
  await raw(`update work_orders set qty = 1764 where id = $1`, [p1]);
  await raw(`update work_orders set legacy_no = '192380', qty = 1074 where id = $1`, [woId]);
  await raw(`update route_steps set status = 'pending' where work_order_id = $1 and center_id = 'ship'`, [woId]);
  await raw(`update route_steps set status = 'active' where work_order_id = $1 and center_id = 'pack'`, [woId]);
  for (const [from, to, qty] of [["פתיחה", "קדם דפוס", 4000], ["קדם דפוס", "הדפסה", 4000], ["הדפסה", "שטאנץ", 2100], ["הדפסה", "שטאנץ", 2250], ["שטאנץ", "שטאנץ", 2250]] as const) {
    await raw(`insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot) values ($1, $2, $3, 'legacy', $4, 'x', '{}')`, [crypto.randomUUID(), plantId, woId, `העברה: ${from} → ${to} · ${qty}`]);
  }
  const noteId = crypto.randomUUID();
  await raw(`insert into deliveries (id, plant_id, doc_no, customer, status) values ($1, $2, 'H192380', 'לקוח ד', 'shipped')`, [noteId, plantId]);
  const lineId = crypto.randomUUID();
  await raw(`insert into delivery_lines (id, delivery_id, order_id, job_no, item_code, description, qty) values ($1, $2, $3, '192380', '52290', 'מגש', 966)`, [lineId, noteId, orderId]);
  await raw(`insert into delivery_stock_moves (id, plant_id, delivery_id, line_id, order_id, job_no, item_code, qty, kind) values ($1, $2, $3, $4, $5, '192380', '52290', 966, 'issue')`, [crypto.randomUUID(), plantId, noteId, lineId, orderId]);
  // ספק חיצוני: היעד של הפקע האם בשטאנץ (4,350, חזר חלקית 1,260); 192380/1 יצא ממנו
  const routeId = crypto.randomUUID();
  await raw(`insert into ext_routes (id, plant_id, wo_id, step_id, center_id, qty, status) values ($1, $2, $3, $4, 'die', 4350, 'pending_routing')`, [routeId, plantId, woId, crypto.randomUUID()]);
  await raw(`insert into ext_allocations (id, plant_id, route_id, machine_id, partner_id, qty, after, pallet_wo_id, status, returned_qty) values ($1, $2, $3, 'm', 'p-ext', 4350, 'return', $4, 'returned', 1260)`, [crypto.randomUUID(), plantId, routeId, woId]);
  await raw(`update ext_routes set status = 'routed' where id = $1`, [routeId]);
  await raw(`update pallets set from_center = 'die' where dest_wo_id = $1`, [p1]);
  return { plantId, orderId, woId, p1, id };
}

test("192380 as in production (3,000 ordered, 966 shipped, legacy parent, supplier route): the six 252 pallets list in ממתין למשלוח with 1,512 waiting and 192380/1/5 scans from its barcode, its QR text and its link", async () => {
  const s = await setup();
  const stock = (await stockByOrder(s.plantId, [s.orderId])).get(s.orderId)!;
  assert.deepEqual([stock.ready, stock.taken, stock.available, stock.limit], [2478, 966, 1512, 1512], "the 966 of H192380 are the legacy parent's, not the new pallets': 6 x 252 all wait");
  const list = must(await api.listShipCandidates()) as { id: string; qty: number; limit: number; pallets: number }[];
  const row = list.find((r) => r.id === s.orderId);
  assert.ok(row, "the order is in the list");
  assert.deepEqual([row.qty, row.limit], [1512, 1512]);
  const { signQrText } = await import("@/lib/mes/rules/pallet-sign");
  const qr = signQrText({ woNo: "192380/1", palletNo: "5", qty: 252, customer: "", itemCode: "52290", orderNo: "", description: "", lot: "", dest: "192380/1/5", from: "", date: "06.12.2026" });
  const { parsePalletCode } = await import("@/lib/mes/rules/ship-scan");
  for (const code of [qr, "https://gold-mes.vercel.app/f?c=192380%2F1%2F5"]) assert.deepEqual(parsePalletCode(code), { woNo: "192380/1/5" });
  const r = (await api.scanPallet({ code: qr, samePlace: true } as never)) as R<{ kind: string; woNo: string }>;
  assert.ok(r.ok, `the QR text scans: ${r.ok ? "" : r.error}`);
  if (r.ok) assert.deepEqual([r.data.kind, r.data.woNo], ["added", "192380/1/5"]);
  // the owner 6.12: משטחים 3–6 לא נסרקים אחרי שתיים בטיוטה — כולם נסרקים
  for (const n of [1, 2, 3, 4, 6]) {
    const x = (await api.scanPallet({ code: `192380/1/${n}`, samePlace: true } as never)) as R<{ kind: string }>;
    assert.ok(x.ok, `192380/1/${n}: ${x.ok ? "" : x.error}`);
  }
  // וההזמנה לא עוברת: משטח שביעי לא קיים; המלאי הכולל לא מאפשר יותר ממה שהוא
  const stock2 = (await stockByOrder(s.plantId, [s.orderId])).get(s.orderId)!;
  assert.equal(stock2.limit, 1512);
  // the owner 6.12 09:40: the six on the draft, issuing refused "יש במחסן 546 יח׳ והתעודה מבקשת 1,512" — the draft's own pallets counted as already shipped
  const draft = (await raw(`select id from deliveries where plant_id = $1 and status = 'draft'`, [s.plantId])) as { id: string }[];
  assert.equal(draft.length, 1, "one draft with the six pallets");
  const issued = (await api.issueDelivery(draft[0]!.id as never)) as R<unknown>;
  assert.ok(issued.ok, `the draft of 1,512 issues: ${issued.ok ? "" : issued.error}`);
  const after = (await stockByOrder(s.plantId, [s.orderId])).get(s.orderId)!;
  assert.deepEqual([after.taken, after.available], [2478, 0], "after issuing: 966 + 1,512 out, nothing left waiting");
});
