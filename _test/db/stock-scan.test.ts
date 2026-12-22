// מחסן סופרמרקט × סריקת משטחים (בעלים 29.11.2026, פקע 190944 משטח 6: "לאפשר למחסנאים לספק"):
// מחסנאי שסורק משטח סופרמרקט בלי משיכה — הסריקה מתקבלת והמשיכה נרשמת בה, באותה טרנזקציה. מספרי פקע אקראיים: לא בודקים ספרות חשופות.
import assert from "node:assert/strict";
import { test } from "node:test";
import { asUser, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { israelYmd } from "@/lib/mes/rules/dates";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

async function plant() {
  const uid = `ss-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מחסנאי ראשי", `${uid}@x.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל סופרמרקט סריקה" }));
  return { owner: uid, plantId: p.plantId };
}
const used = new Set<string>();
let seq = 0;
function jobNo(): string {
  let no: string;
  do no = String(680000 + Math.floor(Math.random() * 15000) + ++seq);
  while (used.has(no));
  used.add(no);
  return no;
}
/** הזמנת סופרמרקט עם משטח לכל כמות, בממתין למשלוח */
async function stockOrder(p: { plantId: string }, pallets: number[]) {
  const no = jobNo();
  const total = pallets.reduce((a, b) => a + b, 0);
  const item = `SS-${no}`;
  const { id: orderId } = must(await api.createOrder({ jobNo: no, orderNo: `PO-${no}`, customer: "לקוח סופרמרקט", itemCode: item, description: "קופסה", qty: total, price: 2, dueDate: israelYmd() } as never));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: total, gross: total } as never));
  must(await api.saveRoute({ woId, centers: ["pack", "ship"] } as never));
  must(await api.releaseWork([woId] as never));
  must(await api.startSetup({ woId, machineId: `${p.plantId}-pack` } as never));
  must(await api.startRun(woId as never));
  const names: string[] = [];
  for (const q of pallets) names.push((must(await createPallet({ woId, qty: q, print: false } as never)) as { destWoNo: string }).destWoNo);
  must(await api.setSupplyMode({ orderId, mode: "stock" } as never));
  const ids = ((await raw(`select id, wo_no from work_orders where plant_id = $1 and wo_no = any($2::text[])`, [p.plantId, names])) as { id: string; wo_no: string }[]).sort((a, b) => names.indexOf(a.wo_no) - names.indexOf(b.wo_no));
  return { orderId, item, names, ids: ids.map((r) => r.id) };
}
const scan = (code: string) => api.scanPallet({ code, samePlace: true } as never) as Promise<R<api.ScanReply>>;
const calloffs = async (plantId: string) =>
  (await raw(`select c.id, c.status, c.source, c.created_by_name, c.qty, (select jsonb_agg(x) from stock_calloff_lines cl, jsonb_array_elements_text(cl.wo_ids) x where cl.calloff_id = c.id) as wos from stock_calloffs c where c.plant_id = $1 order by c.created_at`, [plantId])) as {
    id: string;
    status: string;
    source: string;
    created_by_name: string;
    qty: number;
    wos: string[] | null;
  }[];

test("a stock pallet with no call-off: the warehouse scan is accepted, a call-off holds it (who, from a scan); scanning twice adds nothing; the note issued from the scan marks it 'noted'", async () => {
  const p = await plant();
  const a = await stockOrder(p, [800, 600]);
  const reply = must(await scan(a.names[0]!));
  assert.equal(reply.kind, "added");
  let c = await calloffs(p.plantId);
  assert.deepEqual(c.map((x) => [x.source, x.status, Number(x.qty), x.created_by_name, x.wos]), [["scan", "open", 800, "מחסנאי ראשי", [a.ids[0]]]]);
  const again = (await scan(a.names[0]!)) as R<unknown>;
  assert.equal(again.ok, false);
  assert.match((again as { error: string }).error, /כבר נסרק/);
  assert.equal((await calloffs(p.plantId)).length, 1, "the second scan changes nothing");
  const draft = (await raw(`select id from ship_scans where plant_id = $1`, [p.plantId]))[0] as { id: string };
  const done = must(await api.confirmScanDraft({ scanId: draft.id, weights: { [a.item]: 5 } } as never)) as { kind: string; deliveryId: string };
  assert.equal(done.kind, "done");
  c = await calloffs(p.plantId);
  assert.equal(c[0]!.status, "noted", "issue → noted, as for an office call-off");
  // the stock screen lists it with who and from where
  const view = must(await api.stockView({} as never)) as { calloffs: { id: string; source?: string; createdBy?: string }[] };
  const row = view.calloffs.find((x) => x.id === c[0]!.id)!;
  assert.deepEqual([row.source, row.createdBy], ["scan", "מחסנאי ראשי"]);
});

test("with an office call-off that has room the pallet joins it; removing it from the draft takes only that pallet out; the office call-off and its own pallet stay", async () => {
  const p = await plant();
  const a = await stockOrder(p, [1000, 1000, 400]);
  const office = must(await api.createCalloff({ customer: "לקוח סופרמרקט", itemCode: a.item, qty: 1500, needBy: "", customerRef: "קריאה 5" } as never));
  assert.equal(office.collected, 1000, "FIFO took the first pallet; 500 still to collect");
  const reply = must(await scan(a.names[2]!));
  assert.equal(reply.kind, "added");
  let c = await calloffs(p.plantId);
  assert.equal(c.length, 1, "no second call-off: it joined the office's");
  assert.deepEqual(c[0]!.wos, [a.ids[0], a.ids[2]]);
  must(await api.removeScanPallet({ woId: a.ids[2] } as never));
  c = await calloffs(p.plantId);
  assert.deepEqual([c.length, c[0]!.source, c[0]!.status, c[0]!.wos], [1, "office", "open", [a.ids[0]]], "the office call-off is as the office left it");
});

test("cancelling the draft removes a call-off the scan made; an older whole pallet of the order is a note, not a block", async () => {
  const p = await plant();
  const a = await stockOrder(p, [500, 500]);
  const reply = must(await scan(a.names[1]!));
  assert.equal(reply.kind, "added");
  assert.deepEqual(reply.kind === "added" && reply.older, [a.names[0]], "FIFO: the older pallet is named");
  assert.equal((await calloffs(p.plantId)).length, 1);
  const draft = (await raw(`select id from ship_scans where plant_id = $1`, [p.plantId]))[0] as { id: string };
  must(await api.cancelScanDraft({ scanId: draft.id } as never));
  assert.equal((await calloffs(p.plantId)).length, 0, "the empty call-off the scan made is gone");
  // and the pallet is in the supermarket again: a scan takes it again, once
  assert.equal(must(await scan(a.names[1]!)).kind, "added");
  assert.equal((await calloffs(p.plantId)).length, 1);
});

test("a partner (external supplier) user still cannot scan a supermarket pallet, and nothing is pulled", async () => {
  const p = await plant();
  const a = await stockOrder(p, [300]);
  const pid = `part-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into partners (id, plant_id, name, role) values ($1, $2, 'ספק', 'supplier')`, [pid, p.plantId]);
  const sup = `ss-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'ספק', $2, true)`, [sup, `${sup}@x.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles, partner_id) values ($1, $2, 'ספק', 'operator', '', $3)`, [sup, p.plantId, pid]);
  asUser(sup);
  assert.equal(((await scan(a.names[0]!)) as R<unknown>).ok, false);
  assert.equal((await calloffs(p.plantId)).length, 0);
});
