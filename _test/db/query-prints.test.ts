// הדפסות מהשאילתא (בעלים 3.11: "שאילתא למנהל ייצור תוכל להדפיס את כל ההדפסות בתנועות - ניתן גם לשחזר שלט משאילתא - צריך גם לאפשר הדפסת מדבקות נוספות - באיזור 'שילוט ומדבקות שהודפסו'").
// בפקע מהישנה אין משטחים רשומים, ולכן שחזור שלט מתחיל ברישום המשטח (163491, 190453 באותו יום).
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { boxTotals, extraBoxLabels, listLabelBatches, logSignReprint, reprintLabel } from "@/lib/mes/box-api";
import { applyBatch } from "@/modules/legacy/server/sync.server";
import { createPallet, listPallets, stockPallet } from "@/lib/mes/pallet-api";
import { signIsCopy } from "@/lib/mes/rules/pallet-sign";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
function refused<T>(r: R<T>, re: RegExp) {
  assert.equal(r.ok, false, "should be refused");
  if (!r.ok) assert.match(r.error, re);
}

const SHIP = "ממתין למשלוח";
const CUSTOMER = "לקוח דוגמה";

async function user(name: string) {
  const uid = `qp-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, name, `${uid}@t.test`]);
  return uid;
}
async function member(plantId: string, name: string, role: "manager" | "operator", roles = "") {
  const uid = await user(name);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles) values ($1, $2, $3, $4, $5)`, [uid, plantId, name, role, roles]);
  return uid;
}

let owner = "";
let plantId = "";
async function setup() {
  if (plantId) {
    asUser(owner);
    return;
  }
  owner = await user("בעלים");
  asUser(owner);
  plantId = (must(await api.bootstrap({ plantName: "מפעל הדפסות מהשאילתא" })) as { plantId: string }).plantId;
  await raw(`insert into legacy_sync (plant_id, token_hash, mode, last_report) values ($1, $2, 'live', '{}') on conflict (plant_id) do nothing`, [plantId, `qp-${plantId}`]);
  await raw(`insert into customers (id, plant_id, name) values ($1, $2, $3) on conflict (plant_id, name) do nothing`, [crypto.randomUUID(), plantId, CUSTOMER]);
}

/** פקע מהישנה שכל התחנות שלה נסגרו, והגיעו למחסן `arrived` יחידות */
async function oldJobAtShip(no: string, arrived: number, shipped = 0) {
  await setup();
  const stations = ["נייר", "שטאנץ", "הדבקה", SHIP];
  const transfers: [string, string, number][] = [
    ["", "שטאנץ", arrived],
    ["שטאנץ", "הדבקה", arrived],
    ["הדבקה", SHIP, arrived],
  ];
  await applyBatch(plantId, "live", {
    runId: `qp-${no}`,
    first: true,
    last: true,
    users: [{ UserID: "dana" }],
    catalog: [{ CatalogUID: `c${no}`, CatalogID: `ITEM${no}`, Description: "פריט דוגמה" }],
    pos: [
      {
        POUID: `p-${no}`,
        POID: no,
        CatalogID: `ITEM${no}`,
        RequestedQty: arrived,
        Status: "InProcess",
        Created: "2026-09-27T11:28:00",
        AvailTime: "2026-12-06T11:55:00",
        UserID: "dana",
        CustomerName: CUSTOMER,
        CustomerOrderNumber: "הזמנה דוגמה",
        Tags: `PO_Type⇒A‖PO_ORIGINAL_QTY⇒${arrived}‖`,
        OpenSteps: `${SHIP}‖`,
      },
    ] as never,
    route: stations.map((StepID, i) => ({ POID: no, StepID, Sequence: i + 1 })),
    steps: stations.map((StepID, i) => ({ POSUID: `${no}-${i}`, POID: no, StepID, Status: StepID === SHIP ? "InProcess" : "Closed", CurrentQty: 0 })),
    scrap: [],
    transfers: transfers.map(([from, to, qty], i) => ({ UID: `${no}-t${i}`, POIDt: no, StepIDo: from, StepIDt: to, TransferredQty: qty, Created: `2026-10-1${i}T10:00:00`, UserID: "dana" })),
  });
  const job = (await raw(`select id, order_id from work_orders where plant_id = $1 and legacy_no = $2`, [plantId, no]))[0] as { id: string; order_id: string };
  if (shipped) must(await api.hashReconcile({ apply: true, rows: [{ job: no, cat: "part", qty: shipped, docs: [{ n: "82074", q: shipped, d: "20261001" }] }] } as never));
  return job;
}
const inWarehouse = async (no: string) => must(await api.listShipCandidates()).find((c) => c.jobNo === no);
const stateOf = async (woId: string) => (await raw(`select qty, gross_qty, boxed_here, status from work_orders where id = $1`, [woId]))[0] as { qty: number; gross_qty: number; boxed_here: number; status: string };

test("a sign for a pallet in the warehouse of an old job: pallet 2 of 16,000, the warehouse doesn't change, and it scans into a note", async () => {
  const job = await oldJobAtShip("190901", 99700, 8000);
  assert.equal((await inWarehouse("190901"))?.qty, 91700);
  const before = await stateOf(job.id);

  const made = must(await stockPallet({ woId: job.id, qty: 16000, palletNo: 2 } as never)) as { palletId: string; destWoNo: string };
  assert.equal(made.destWoNo, "190901/2");

  const row = await inWarehouse("190901");
  assert.deepEqual([row?.qty, row?.pallets, row?.palletQty], [91700, 1, 16000], "the same warehouse, now with one pallet on record");
  assert.deepEqual(await stateOf(job.id), before, "the job's own quantity doesn't move");
  const signs = must(await listPallets(job.id as never)) as { id: string; palletNo: string; qty: number; destWoNo: string; toCenter: string; fromCenterId: string; fromStock?: number; printerName: string; kind: string }[];
  assert.deepEqual(
    signs.map((s) => [s.id, s.palletNo, Number(s.qty), s.destWoNo, s.toCenter, s.fromCenterId, s.fromStock, s.printerName, s.kind]),
    [[made.palletId, "2", 16000, "190901/2", SHIP, "glue", 16000, "", "split"]],
    "as if from the last station",
  );

  // the pallet's own card and screen find the sign too: that's where a search for 190901/2 lands
  const sub = (await raw(`select id from work_orders where plant_id = $1 and wo_no = '190901/2'`, [plantId]))[0] as { id: string };
  assert.deepEqual((must(await listPallets(sub.id as never)) as { id: string }[]).map((s) => s.id), [made.palletId]);
  assert.deepEqual((must(await api.getJobCard(sub.id)) as { pallets: { id: string }[] }).pallets.map((p) => p.id), [made.palletId]);

  must(await api.scanPallet({ code: "190901/2" } as never));
  must(await api.confirmScanDraft({ weights: { ITEM190901: 5 } } as never));
  assert.equal((await inWarehouse("190901"))?.qty, 75700);
});

test("the warehouse follows the pallets when the record holds less: 9,425 on record, two pallets of 5,000 make 10,000 (163491)", async () => {
  const job = await oldJobAtShip("190902", 91750, 82325);
  assert.equal((await inWarehouse("190902"))?.qty, 9425);
  must(await stockPallet({ woId: job.id, qty: 5000 } as never));
  assert.equal((await inWarehouse("190902"))?.qty, 9425);
  must(await stockPallet({ woId: job.id, qty: 5000 } as never));
  const row = await inWarehouse("190902");
  assert.deepEqual([row?.qty, row?.pallets, row?.palletQty], [10000, 2, 10000]);
  // a third pallet beyond the record: the warehouse is the pallets, and its first print is still the original
  must(await stockPallet({ woId: job.id, qty: 5000 } as never));
  assert.equal((await inWarehouse("190902"))?.qty, 15000);
  const third = (must(await listPallets(job.id as never)) as { id: string; palletNo: string; fromStock?: number; ownQty?: number | null; printerName: string }[]).find((s) => s.palletNo === "3")!;
  assert.deepEqual([third.fromStock, third.ownQty, signIsCopy(false, third)], [0, 0, false]);
  must(await logSignReprint({ woId: job.id, palletId: third.id, printer: "מדפסת" } as never));
  assert.equal((await raw(`select id from movements where work_order_id = $1 and kind = 'reprint'`, [job.id])).length, 0, "not on record as a reprint");
  await raw(`update work_orders set status = 'cancelled' where plant_id = $1 and wo_no = '190902/3'`, [plantId]);
  const numbers = (must(await listPallets(job.id as never)) as { palletNo: string }[]).map((s) => s.palletNo).sort();
  assert.deepEqual(numbers, ["1", "2", "3"], "the next free number when none is given");
});

test("a number already taken is refused, and undo brings the warehouse back", async () => {
  const job = await oldJobAtShip("190903", 20000);
  must(await stockPallet({ woId: job.id, qty: 5000, palletNo: 3 } as never));
  refused(await stockPallet({ woId: job.id, qty: 5000, palletNo: 3 } as never), /משטח 3 כבר קיים/);
  assert.equal((await inWarehouse("190903"))?.qty, 20000);
  const move = (await raw(`select id, summary from movements where work_order_id = $1 and kind = 'pallet'`, [job.id]))[0] as { id: string; summary: string };
  assert.match(move.summary, /משטח 3 · 5000 יחידות אל ממתין למשלוח · 190903\/3/);
  must(await api.undoMovement({ id: move.id, reason: "בדיקה" }));
  assert.deepEqual((must(await listPallets(job.id as never)) as unknown[]), [], "gone with its pallet job");
  assert.equal((await raw(`select id from work_orders where plant_id = $1 and wo_no = '190903/3'`, [plantId])).length, 0);
  assert.equal((await inWarehouse("190903"))?.qty, 20000);
});

test("who and what: a job of this system, a job not at shipping, a worker, and no quantity are refused", async () => {
  const job = await oldJobAtShip("190904", 10000);
  refused(await stockPallet({ woId: job.id, qty: 0 } as never), /כמות/);

  const { id: orderId } = must(await api.createOrder({ jobNo: "290905", orderNo: "PO-290905", customer: CUSTOMER, itemCode: "NEW1", description: "חדש", qty: 1000, gross: 1000, dueDate: "2026-12-01" } as never)) as { id: string };
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 1000, gross: 1000 })) as { id: string };
  must(await api.saveRoute({ woId, centers: ["pack"] }));
  must(await api.releaseWork([woId]));
  refused(await stockPallet({ woId, qty: 100 } as never), /מהמערכת הישנה/);

  await raw(`update route_steps set status = 'pending' where work_order_id = $1 and center_id = 'ship'`, [job.id]);
  refused(await stockPallet({ woId: job.id, qty: 100 } as never), /לא בממתין למשלוח/);
  await raw(`update route_steps set status = 'active' where work_order_id = $1 and center_id = 'ship'`, [job.id]);

  asUser(await member(plantId, "עובד", "operator"));
  refused(await stockPallet({ woId: job.id, qty: 100 } as never), /מנהל ייצור/);
  asUser(await member(plantId, "מכירות", "manager", "sales"));
  refused(await stockPallet({ woId: job.id, qty: 100 } as never), /מנהל ייצור/);
  asUser(await member(plantId, "מנהל ייצור", "manager", "production"));
  must(await stockPallet({ woId: job.id, qty: 100 } as never));
  asUser(owner);
});

test("more stickers from the query: they print and stay on record, and no quantity moves", async () => {
  const job = await oldJobAtShip("190906", 10000);
  const before = await stateOf(job.id);
  const batch = must(await extraBoxLabels({ woId: job.id, totalQty: 1000, unitsPerBox: 250 } as never)) as { boxes: { code: string; boxNo: number; boxCount: number; qty: number; center: string; woNo: string }[] };
  assert.deepEqual(batch.boxes.map((b) => [b.boxNo, b.boxCount, b.qty, b.woNo]), [
    [1, 4, 250, "190906"],
    [2, 4, 250, "190906"],
    [3, 4, 250, "190906"],
    [4, 4, 250, "190906"],
  ]);
  assert.equal(new Set(batch.boxes.map((b) => b.code)).size, 4, "each has its own code");
  assert.deepEqual(await stateOf(job.id), before, "not a report: the job's quantity and what got a label stay");
  assert.equal(must(await boxTotals(job.id as never)), 0, "not counted as what went into containers");
  assert.equal((await inWarehouse("190906"))?.qty, 10000);

  // on the job card, and printed again like any batch
  const card = must(await api.getJobCard(job.id)) as { boxBatches: { batchId: string; boxes: number; qty: number; extra?: boolean; center: string }[]; reprints: number; movements: { kind: string; what?: string; summary?: string }[] };
  assert.deepEqual(card.boxBatches.map((b) => [b.boxes, b.qty, b.extra, b.center]), [[4, 1000, true, "glue"]], "the last station with stickers, also on a job at shipping");
  assert.equal(card.reprints, 0, "it isn't a reprint marked as a copy");
  const again = must(await reprintLabel({ woId: job.id, spool: false, batchId: card.boxBatches[0]!.batchId } as never)) as { boxes: { code: string }[] };
  assert.deepEqual(again.boxes.map((b) => b.code).sort(), batch.boxes.map((b) => b.code).sort());
  assert.equal((must(await listLabelBatches(job.id as never)) as unknown[]).length, 1);
  const moved = (await raw(`select kind, summary from movements where work_order_id = $1 and summary like 'מדבקות נוספות%'`, [job.id])) as { kind: string; summary: string }[];
  assert.deepEqual(moved.map((m) => m.kind), ["reprint"]);
  assert.match(moved[0]!.summary, /מדבקות נוספות · 4 · 1000 יח׳ · 250 בקופסה/);

  refused(await extraBoxLabels({ woId: job.id, totalQty: 0, unitsPerBox: 250 } as never), /כמות/);
  refused(await extraBoxLabels({ woId: job.id, totalQty: 100000, unitsPerBox: 1 } as never), /יותר מדי/);
  asUser(await member(plantId, "עובד 2", "operator"));
  refused(await extraBoxLabels({ woId: job.id, totalQty: 100, unitsPerBox: 50 } as never), /מנהל ייצור/);
  asUser(owner);
});

test("the card says who may record a pallet and print more stickers: a production manager and the owner, not a worker. Printing again stays open to all, as it was", async () => {
  const job = await oldJobAtShip("190907", 10000);
  must(await stockPallet({ woId: job.id, qty: 1000 } as never));
  const read = async () => must(await api.getJobCard(job.id)) as { canPrint: boolean; warehouse: number | null; movements: { kind: string; reprint: unknown }[] };
  const mine = await read();
  assert.deepEqual([mine.canPrint, mine.warehouse], [true, 10000]);
  assert.ok(mine.movements.find((m) => m.kind === "pallet")?.reprint, "the pallet's movement prints");
  asUser(await member(plantId, "מנהל ייצור 2", "manager", "production"));
  assert.equal((await read()).canPrint, true);
  asUser(await member(plantId, "עובד 3", "operator"));
  const worker = await read();
  assert.deepEqual([worker.canPrint, worker.warehouse], [false, null]);
  assert.ok(worker.movements.find((m) => m.kind === "pallet")?.reprint, "nobody loses printing again");
  asUser(owner);

  // a job of this system has no warehouse number to record pallets from
  const { id: orderId } = must(await api.createOrder({ jobNo: "290908", orderNo: "PO-290908", customer: CUSTOMER, itemCode: "NEW2", description: "חדש", qty: 1000, gross: 1000, dueDate: "2026-12-01" } as never)) as { id: string };
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 1000, gross: 1000 })) as { id: string };
  must(await api.saveRoute({ woId, centers: ["pack"] }));
  must(await api.releaseWork([woId]));
  const fresh = must(await api.getJobCard(woId)) as { canPrint: boolean; warehouse: number | null };
  assert.deepEqual([fresh.canPrint, fresh.warehouse], [true, null]);
});

test("an extra sticker with another carton size changes no carton anywhere: the note, the sign and the scan keep the job's packing", async () => {
  await setup();
  const jobNo = String(290000 + Math.floor(Math.random() * 9000));
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: CUSTOMER, itemCode: `EX${jobNo}`, description: "חדש", qty: 5000, gross: 5000, dueDate: "2026-12-01" } as never)) as { id: string };
  await raw(`update orders set center_traits = $2 where id = $1`, [orderId, JSON.stringify({ pack: { perCarton: "500" } })]);
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 5000, gross: 5000 })) as { id: string };
  must(await api.saveRoute({ woId, centers: ["pack"] }));
  must(await api.releaseWork([woId]));
  must(await api.startSetup({ woId, machineId: `${plantId}-pack` }));
  must(await api.startRun(woId));
  const pallet = must(await createPallet({ woId, qty: 5000, print: false } as never)) as { destWoNo: string };
  const perCartonOf = async () => [(await inWarehouse(jobNo))?.perCarton, (must(await listPallets(woId as never)) as { perCarton: number }[])[0]?.perCarton];
  assert.deepEqual(await perCartonOf(), [500, 500]);

  must(await extraBoxLabels({ woId, totalQty: 100, unitsPerBox: 100 } as never));
  const sub = (await raw(`select id from work_orders where plant_id = $1 and wo_no = $2`, [plantId, pallet.destWoNo]))[0] as { id: string };
  must(await extraBoxLabels({ woId: sub.id, totalQty: 100, unitsPerBox: 100 } as never));
  assert.deepEqual(await perCartonOf(), [500, 500], "the replacement sticker is not packing data");

  must(await api.scanPallet({ code: pallet.destWoNo } as never));
  const draft = must(await api.getScanDrafts())[0] as { pallets: { woNo: string; cartons: number; perCarton: number }[] };
  assert.deepEqual(draft.pallets.map((p) => [p.woNo, p.cartons, p.perCarton]), [[pallet.destWoNo, 10, 500]]);
  must(await api.cancelScanDraft({} as never));
});

test("at shipping, a pallet's own job finds the sign of the step before (owner 3.11: \"שחזור שילוט בתחנת ממתין למשלוח מהשלב הקודם\"); it comes out as a copy, and nothing else is listed", async () => {
  await setup();
  const jobNo = String(291000 + Math.floor(Math.random() * 8000));
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: CUSTOMER, itemCode: `SG${jobNo}`, description: "חדש", qty: 1000, gross: 1000, dueDate: "2026-12-01" } as never)) as { id: string };
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 1000, gross: 1000 })) as { id: string };
  must(await api.saveRoute({ woId, centers: ["pack"] }));
  must(await api.releaseWork([woId]));
  must(await api.startSetup({ woId, machineId: `${plantId}-pack` }));
  must(await api.startRun(woId));
  const first = must(await createPallet({ woId, qty: 300, print: false } as never)) as { id: string; destWoNo: string };
  const second = must(await createPallet({ woId, qty: 200, print: false } as never)) as { id: string; destWoNo: string };
  const sub = (await raw(`select id from work_orders where plant_id = $1 and wo_no = $2`, [plantId, first.destWoNo]))[0] as { id: string };
  const atShip = (await raw(`select center_id from route_steps where work_order_id = $1 and status = 'active'`, [sub.id]))[0] as { center_id: string };
  assert.equal(atShip.center_id, "ship");
  const signs = must(await listPallets(sub.id as never)) as { id: string; palletNo: string; qty: number; fromCenterId: string; destWoNo: string; ownQty?: number | null; printerName: string }[];
  assert.deepEqual(signs.map((s) => [s.id, Number(s.qty), s.fromCenterId, s.destWoNo]), [[first.id, 300, "pack", first.destWoNo]], "its own sign, not the second pallet's");
  assert.equal(signIsCopy(false, signs[0]), true);
  // the job it came from still lists all its pallets
  assert.deepEqual((must(await listPallets(woId as never)) as { id: string }[]).map((s) => s.id).sort(), [first.id, second.id].sort());
});

test("what's at shipping is what counts: a pallet at another station is not in the warehouse, and isn't taken off it", async () => {
  const job = await oldJobAtShip("190910", 6000);
  await raw(`update route_steps set status = 'active' where work_order_id = $1 and center_id = 'glue'`, [job.id]);
  await raw(`insert into work_orders (id, plant_id, wo_no, order_id, qty, gross_qty, linked, status, created_by) values ('st-190910', $1, '190910/1', $2, 3000, 3000, '190910', 'released', 'x')`, [plantId, job.order_id]);
  await raw(`insert into route_steps (id, work_order_id, seq, center_id, status) values ('st-190910-s', 'st-190910', 1, 'glue', 'active')`);
  await raw(`insert into pallets (id, plant_id, source_wo_id, dest_wo_id, pallet_no, qty, from_center, to_center, kind, wo_no, dest_wo_no, own_qty) values ('st-190910-p', $1, $2, 'st-190910', '1', 3000, 'die', 'glue', 'split', '190910', '190910/1', 3000)`, [plantId, job.id]);
  assert.equal((await inWarehouse("190910"))?.qty, 6000);
  must(await stockPallet({ woId: job.id, qty: 6000 } as never));
  assert.equal((await inWarehouse("190910"))?.qty, 6000, "not 9,000");
});

test("after a note from the office the warehouse holds what's left: a sign for it adds nothing, and the older pallet stays refused", async () => {
  const job = await oldJobAtShip("190911", 10000);
  must(await stockPallet({ woId: job.id, qty: 5000 } as never));
  const note = must(await api.createDelivery({ lines: [{ orderId: job.order_id, qty: 7000 }] } as never)) as { id: string };
  must(await api.issueDelivery(note.id));
  assert.equal((await inWarehouse("190911"))?.qty, 3000);
  must(await stockPallet({ woId: job.id, qty: 3000 } as never));
  assert.equal((await inWarehouse("190911"))?.qty, 3000, "not 6,000");
  const stale = await api.scanPallet({ code: "190911/1" } as never);
  assert.equal(stale.ok, false, "5,000 can't come out of 3,000");
  must(await api.scanPallet({ code: "190911/2" } as never));
  must(await api.cancelScanDraft({} as never));
});

test("more went out than was reported: the pallet is what's in the warehouse, and it scans", async () => {
  const job = await oldJobAtShip("190912", 8000, 9000);
  assert.equal((await inWarehouse("190912"))?.qty ?? 0, 0);
  must(await stockPallet({ woId: job.id, qty: 5000 } as never));
  assert.equal((await inWarehouse("190912"))?.qty, 5000, "as the window promises");
  must(await api.scanPallet({ code: "190912/1" } as never));
  must(await api.cancelScanDraft({} as never));
});

test("a pallet number the scanner can't read is refused", async () => {
  const job = await oldJobAtShip("190913", 8000);
  refused(await stockPallet({ woId: job.id, qty: 100, palletNo: 16000 } as never), /עד 4 ספרות/);
  must(await stockPallet({ woId: job.id, qty: 100, palletNo: 9999 } as never));
});

test("everything out in Hashavshevet closes the pallets recorded from the warehouse too", async () => {
  const job = await oldJobAtShip("190914", 8000);
  must(await stockPallet({ woId: job.id, qty: 4000 } as never));
  must(await api.hashReconcile({ apply: true, rows: [{ job: "190914", cat: "full", qty: 8000, docs: [{ n: "83000", q: 8000, d: "20261101" }] }] } as never));
  const sub = (await raw(`select status, legacy_shipped from work_orders where plant_id = $1 and wo_no = '190914/1'`, [plantId]))[0] as { status: string; legacy_shipped: boolean };
  assert.deepEqual([sub.status, sub.legacy_shipped], ["done", true]);
  const open = (await raw(`select s.id from route_steps s join work_orders w on w.id = s.work_order_id where w.plant_id = $1 and w.wo_no = '190914/1' and s.status = 'active'`, [plantId])) as unknown[];
  assert.equal(open.length, 0, "not left in the queue");
});
