// טיוטה שבוטלה (the owner 2.12, M00324/26: "טיוטה מבוטלת: אני לא מוצא את המשטח בחזרה בממתין למשלוח. טיוטה מבוטלת היא לא פעולת מלאי ולא פעולה בהנה״ח").
// ביטול טיוטה — מהסריקה, כשהיא מתרוקנת, או מהמשרד — מחזיר כל משטח בדיוק למקום שהיה בו: ממתין למשלוח, על הפקע שלו.
// בלי תנועת מלאי ובלי חשבשבת. ביטול תעודה שהונפקה — כמו היום: הכמות חוזרת למחסן בתנועת 'return'.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser, getSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { waitingJobs } from "@/lib/mes/dispatch.server";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

async function plant() {
  const uid = `dc-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "שחר", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל ביטול טיוטה" }));
  return { ...p, uid };
}

async function secondWorker(plantId: string, name: string) {
  const uid = `dc-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, name, `${uid}@t.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles) values ($1, $2, $3, 'manager', 'admin')`, [uid, plantId, name]);
  return uid;
}

const used = new Set<string>();
function jobNo(): string {
  let no: string;
  do no = String(320000 + Math.floor(Math.random() * 60000));
  while (used.has(no));
  used.add(no);
  return no;
}

/** פקע עם משטח אחד של 4,800 שיצא מהאריזה לממתין למשלוח (כמו M00324/26) */
async function shipJob(item = "BOX1635") {
  const no = jobNo();
  const { id: orderId } = must(await api.createOrder({ jobNo: no, orderNo: `PO-${no}`, customer: "לקוח בדיקה", itemCode: item, description: "מגש 2 שורות", qty: 4800, gross: 4800, dueDate: "2026-12-10" }));
  await raw(`update orders set center_traits = $2 where id = $1`, [orderId, JSON.stringify({ pack: { perCarton: "100" } })]);
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 4800, gross: 4800 }));
  must(await api.saveRoute({ woId, centers: ["pack"] }));
  must(await api.releaseWork([woId]));
  const plantId = ((await raw(`select plant_id from work_orders where id = $1`, [woId]))[0] as { plant_id: string }).plant_id;
  must(await api.startSetup({ woId, machineId: `${plantId}-pack` }));
  must(await api.startRun(woId));
  const sign = must(await createPallet({ woId, qty: 4800, print: false } as never)) as { destWoNo: string };
  const pallet = ((await raw(`select id from work_orders where wo_no = $1 and plant_id = $2`, [sign.destWoNo, plantId]))[0] as { id: string }).id;
  return { orderId, plantId, palletNo: sign.destWoNo, pallet };
}

const scan = (code: string) => api.scanPallet({ code, samePlace: true } as never) as Promise<R<api.ScanReply>>;
const draftOf = async () => must(await api.getScanDrafts())[0] ?? null;

/** המשטח בממתין למשלוח, פנוי, בכל המקומות שמציגים את זה; ושום דבר לא נכתב למלאי או לחשבשבת */
async function backAtShip(j: Awaited<ReturnType<typeof shipJob>>, noteId: string, label: string) {
  const step = (await raw(`select center_id from route_steps where work_order_id = $1 and status = 'active'`, [j.pallet])) as { center_id: string }[];
  assert.deepEqual(step.map((s) => s.center_id), ["ship"], `${label}: still at the ship station, on its WO`);
  assert.equal(((await raw(`select count(*)::int as n from ship_scan_pallets where wo_id = $1`, [j.pallet]))[0] as { n: number }).n, 0, `${label}: no scan holds the pallet`);
  assert.equal(((await raw(`select count(*)::int as n from ship_scan_boxes where wo_id = $1`, [j.pallet]))[0] as { n: number }).n, 0, `${label}: no carton scan holds it`);
  const free = must(await api.orderPallets({ orderIds: [j.orderId] } as never));
  assert.deepEqual((free[j.orderId] ?? []).map((p) => p.woId), [j.pallet], `${label}: free to choose for a note`);
  const row = must(await api.listShipCandidates()).find((c) => c.id === j.orderId);
  assert.ok(row, `${label}: the order is in Waiting to ship`);
  assert.deepEqual([row!.qty, row!.palletsLeft, row!.palletsLeftQty, row!.freePallets], [4800, 1, 4800, 1], `${label}: 4,800 and the pallet waiting`);
  const waiting = (await waitingJobs(await getSql(), j.plantId)).find((w) => w.orderId === j.orderId);
  assert.deepEqual(waiting?.pallets.map((p) => p.woId), [j.pallet], `${label}: on the dispatch board's waiting list`);
  assert.equal(((await raw(`select count(*)::int as n from delivery_stock_moves where order_id = $1`, [j.orderId]))[0] as { n: number }).n, 0, `${label}: no stock movement`);
  const doc = (await raw(`select status, issued_at, coalesce(hash_status, '') as hash_status, hash_sent_at, coalesce(hash_doc, '') as hash_doc from deliveries where id = $1`, [noteId]))[0] as { status: string; issued_at: string | null; hash_status: string; hash_sent_at: string | null; hash_doc: string };
  assert.deepEqual([doc.status, doc.issued_at, doc.hash_status, doc.hash_sent_at, doc.hash_doc], ["cancelled", null, "", null, ""], `${label}: a cancelled draft, never issued, nothing for Hashavshevet`);
  assert.equal(must(await api.getDelivery(noteId)).wasIssued, false, `${label}: the page shows the draft text, not "the quantity went back"`);
}

test("the owner 2.12 (M00324/26): scan → the draft empties → cancelled; the pallet is back in Waiting to ship, no stock movement, nothing for Hashavshevet — and another worker can scan it", async () => {
  const p = await plant();
  const j = await shipJob();
  must(await scan(j.palletNo));
  const d = (await draftOf())!;
  must(await api.removeScanPallet({ woId: j.pallet } as never));
  await backAtShip(j, d.docId, "emptied");
  asUser(await secondWorker(p.plantId, "יוסי"));
  assert.equal(must(await scan(j.palletNo)).kind, "added", "free for anyone to scan again");
});

test("the worker cancels the scan draft: the pallet is back where it was, nothing written to stock or Hashavshevet", async () => {
  await plant();
  const j = await shipJob();
  must(await scan(j.palletNo));
  const d = (await draftOf())!;
  must(await api.cancelScanDraft({ scanId: d.id } as never));
  await backAtShip(j, d.docId, "scan cancel");
});

test("the office cancels a scan draft: the scan closes at once (before: it held the pallet until the worker opened his drafts again), the pallet is free to choose, to load and to scan by someone else", async () => {
  const p = await plant();
  const worker = await secondWorker(p.plantId, "שחר");
  const j = await shipJob();
  asUser(worker);
  must(await scan(j.palletNo));
  const d = (await draftOf())!;
  asUser(p.uid);
  must(await api.cancelDelivery({ id: d.docId, reason: "" } as never));
  // בלי שהמחסנאי פותח את הטיוטות שלו
  await backAtShip(j, d.docId, "office cancel");
  assert.equal(must(await scan(j.palletNo)).kind, "added", "the office can scan it right away");
  asUser(worker);
  assert.equal(await draftOf(), null, "the worker's draft is gone");
});

test("the office cancels its own draft with a chosen pallet (LOGIX-PARTIAL): the pallet is free again, nothing written to stock", async () => {
  await plant();
  const j = await shipJob();
  const doc = must(await api.createDelivery({ lines: [{ orderId: j.orderId, qty: 0, woIds: [j.pallet] }], shipAddress: "", shipNote: "", docDate: "", lang: "he" } as never)) as { id: string };
  must(await api.cancelDeliveries({ ids: [doc.id], reason: "" } as never));
  await backAtShip(j, doc.id, "office draft");
});

test("an issued note cancelled stays as today: the quantity goes back by a 'return' movement and the pallet is waiting again", async () => {
  await plant();
  const j = await shipJob();
  must(await scan(j.palletNo));
  const done = must(await api.confirmScanDraft({ weights: { BOX1635: 5 } } as never)) as Extract<api.ConfirmReply, { kind: "done" }>;
  assert.equal(done.kind, "done");
  must(await api.cancelDelivery({ id: done.deliveryId, reason: "יצאה בטעות" } as never));
  const moves = (await raw(`select kind, qty from delivery_stock_moves where order_id = $1 order by kind`, [j.orderId])) as { kind: string; qty: number }[];
  assert.deepEqual(moves.map((m) => [m.kind, Number(m.qty)]), [["issue", 4800], ["return", -4800]]);
  assert.equal(must(await api.getDelivery(done.deliveryId)).wasIssued, true);
  assert.equal(must(await scan(j.palletNo)).kind, "added", "the pallet is waiting again");
});

test("the cancelled-draft text: not 'the quantity went back to the warehouse', in he / en / th / hi; the issued text keeps it", async () => {
  const { he } = await import("@/lib/i18n/he");
  const { en } = await import("@/lib/i18n/en");
  const { th } = await import("@/lib/i18n/th");
  const { hi } = await import("@/lib/i18n/hi");
  assert.doesNotMatch(he["ship.cancelled.draft"], /חזרה למחסן/);
  assert.match(he["ship.cancelled.draft"], /ממתין למשלוח/);
  assert.match(he["ship.cancelled.issued"], /חזרה למחסן/);
  for (const book of [en.ui, th.ui, hi.ui]) for (const k of ["ship.cancelled.title", "ship.cancelled.by", "ship.cancelled.reason", "ship.cancelled.issued", "ship.cancelled.draft"] as const) assert.ok((book as Record<string, string>)[k], k);
  assert.doesNotMatch(en.ui["ship.cancelled.draft"]!, /went back to the warehouse/);
});

test("26/M00319 (CTO db-read 2.12): a scan left behind on a note cancelled before the fix heals on the next read — the pallet is free again, with no migration and no stock movement", async () => {
  const p = await plant();
  const worker = await secondWorker(p.plantId, "מוטי");
  const j = await shipJob();
  asUser(worker);
  must(await scan(j.palletNo));
  const d = (await draftOf())!;
  // the state production has: the note cancelled in the office, the scan still pointing at it and holding the pallet
  await raw(`update deliveries set status = 'cancelled', cancelled_at = now(), cancelled_by_name = 'עובדת המשרד' where id = $1`, [d.docId]);
  assert.equal(((await raw(`select count(*)::int as n from ship_scan_pallets where wo_id = $1`, [j.pallet]))[0] as { n: number }).n, 1, "the orphan hold, as on M00319");
  asUser(p.uid);
  // the office opens Waiting to ship: the orphan scan closes on that read
  must(await api.listShipCandidates());
  await backAtShip(j, d.docId, "healed");
  assert.equal(must(await scan(j.palletNo)).kind, "added", "free to scan");
});

test("the heal leaves a live scan draft alone: its pallet stays in the draft", async () => {
  await plant();
  const j = await shipJob();
  must(await scan(j.palletNo));
  must(await api.listShipCandidates());
  must(await api.orderPallets({ orderIds: [j.orderId] } as never));
  assert.equal((await draftOf())?.pallets.length, 1, "still scanned");
  assert.equal(((await raw(`select count(*)::int as n from ship_scan_pallets where wo_id = $1`, [j.pallet]))[0] as { n: number }).n, 1);
});

test("M00324's order (CTO db-read 2.12): the parent WO held at 186 and a sibling cancelled do not hide the free pallet at ship — on /ship (Waiting to ship) and on the ship station's queue", async () => {
  await plant();
  const j = await shipJob();
  must(await scan(j.palletNo));
  must(await api.removeScanPallet({ woId: j.pallet } as never));
  // the order as production has it: 5,000 ordered, the parent WO held with 186, another sub-WO cancelled with 2,500
  await raw(`update orders set qty_ordered = 5000 where id = $1`, [j.orderId]);
  await raw(`update work_orders set status = 'held', qty = 186 where order_id = $1 and wo_no not like '%/%'`, [j.orderId]);
  const parent = ((await raw(`select id, wo_no, plant_id from work_orders where order_id = $1 and wo_no not like '%/%'`, [j.orderId]))[0] as { id: string; wo_no: string; plant_id: string });
  await raw(
    `insert into work_orders (id, plant_id, wo_no, order_id, qty, gross_qty, job_type, linked, status, created_by, sheet_ups) values ($1, $2, $3, $4, 2500, 2500, 'regular', $5, 'cancelled', '', 0)`,
    [crypto.randomUUID(), parent.plant_id, `${parent.wo_no}/9`, j.orderId, parent.wo_no],
  );
  const row = must(await api.listShipCandidates()).find((c) => c.id === j.orderId);
  assert.deepEqual(row && [row.qty, row.palletsLeft, row.freePallets, row.bucket], [4800, 1, 1, "ready"], "the order is in Waiting to ship with its free pallet");
  const rows = must(await api.listQueue("ship") as R<{ id: string }[]>);
  assert.ok(rows.some((r) => r.id === j.pallet), "the pallet is on the ship station's queue");
});
