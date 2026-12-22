// משטחים במחסן בלי שלט, בפקע מהמערכת הישנה (בעלים 3.11, 163491: "תוציא לי שילוט", "כל משטח 5000", "נשארו 2 משטחים").
// המספרים כאן הם של הפקע באתר החי ב־3.11: במחסן 9,425, ועוד עד 143,600 בתחנות.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { raw, asUser, execSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { applyBatch } from "@/modules/legacy/server/sync.server";
import { logSignReprint } from "@/lib/mes/box-api";
import { listPallets } from "@/lib/mes/pallet-api";
import { jobOutput } from "@/lib/mes/rules/hash-balance";
import { signIsCopy } from "@/lib/mes/rules/pallet-sign";
import { summaryUnit } from "@/lib/mes/rules/move-row";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const SHIP = "ממתין למשלוח";
const STATIONS = ["נייר", "קדם דפוס", "הדפסה", "שטאנץ", "הדבקה", SHIP];
const CUSTOMER = "בתי קולנוע דוגמה";
const NOTE = "הזמנת לקוח דוגמה";
const migrate = () => execSql(readFileSync("migrations/0153_stock_pallets_163491.sql", "utf8"));

const TRANSFERS: [string, string, number][] = [
  ["", "קדם דפוס", 60000],
  ["קדם דפוס", "הדפסה", 60000],
  ["הדפסה", "שטאנץ", 61200],
  ["שטאנץ", "שטאנץ", 52950],
  ["שטאנץ", "הדבקה", 48200],
  ["הדבקה", "הדבקה", 16400],
  ["הדבקה", SHIP, 91750],
  [SHIP, SHIP, 95575],
];

async function plant(name: string) {
  const uid = `sp-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים', $2, true)`, [uid, `${uid}@t.test`]);
  asUser(uid);
  const { plantId } = must(await api.bootstrap({ plantName: name })) as { plantId: string };
  await raw(`insert into legacy_sync (plant_id, token_hash, mode, last_report) values ($1, $2, 'live', '{}') on conflict (plant_id) do nothing`, [plantId, `sp-${plantId}`]);
  await raw(`insert into customers (id, plant_id, name) values ($1, $2, $3) on conflict (plant_id, name) do nothing`, [crypto.randomUUID(), plantId, CUSTOMER]);
  return plantId;
}

/** הפקע כמו באתר החי. issued: התעודה של היום, 5,000 */
async function liveJob(plantId: string, { issued = true } = {}) {
  await applyBatch(plantId, "live", {
    runId: `sp-${crypto.randomUUID().slice(0, 8)}`,
    first: true,
    last: true,
    users: [{ UserID: "dana" }],
    catalog: [{ CatalogUID: "c1680", CatalogID: "BOX1680", Description: "אריזת פופקורן גדולה" }],
    pos: [
      {
        POUID: "p-163491",
        POID: "163491",
        CatalogID: "BOX1680",
        RequestedQty: 120000,
        Status: "InProcess",
        Created: "2025-11-25T17:17:00",
        AvailTime: "2026-12-15T11:55:00",
        UserID: "dana",
        CustomerName: CUSTOMER,
        CustomerOrderNumber: NOTE,
        Tags: "PO_Type⇒A‖PO_ITEMS_IN_SHEET⇒2‖PO_ORIGINAL_QTY⇒120000‖",
        OpenSteps: `שטאנץ‖${SHIP}‖`,
      },
    ] as never,
    route: STATIONS.map((StepID, i) => ({ POID: "163491", StepID, Sequence: i + 1 })),
    steps: STATIONS.map((StepID, i) => ({ POSUID: `163491-${i}`, POID: "163491", StepID, Status: StepID === "שטאנץ" || StepID === SHIP ? "InProcess" : "Closed", CurrentQty: 0 })),
    scrap: [{ POID: "163491", StepID: "הדבקה", Qty: 4650, Created: "2026-07-21T10:00:00", UserID: "dana" }],
    transfers: TRANSFERS.map(([from, to, qty], i) => ({ UID: `163491-t${i}`, POIDt: "163491", StepIDo: from, StepIDt: to, TransferredQty: qty, Created: `2026-07-2${i}T10:00:00`, UserID: "dana" })),
  });
  const wo = (await raw(`select id, order_id from work_orders where plant_id = $1 and legacy_no = '163491'`, [plantId]))[0] as { id: string; order_id: string };
  must(await api.hashReconcile({ apply: true, rows: [{ job: "163491", cat: "part", qty: 77325, docs: [{ n: "82074", q: 77325, d: "20260601" }] }] } as never));
  if (issued) {
    const note = must(await api.createDelivery({ lines: [{ orderId: wo.order_id, qty: 5000 }] } as never)) as { id: string };
    must(await api.issueDelivery(note.id));
  }
  return wo;
}

const waiting = async () => must(await api.listShipCandidates()).find((c) => c.jobNo === "163491")!;

// המיגרציה נוגעת במספר פקע אחד, ולכן זו פקע אחת שעוברת את כל השלבים, מבדיקה לבדיקה
let plantId = "";
let wo = { id: "", order_id: "" };
const subs = async () => (await raw(`select wo_no, qty, gross_qty, status, linked, qty_in_sheets from work_orders where plant_id = $1 and wo_no like '163491/%' order by wo_no`, [plantId])) as { wo_no: string; qty: number; gross_qty: number; status: string; linked: string; qty_in_sheets: boolean }[];
const stationsOf = async () => (must(await api.getJobCard(wo.id)) as { stations: { centerId: string; good: number; scrap: number; status: string }[] }).stations.map((s) => [s.centerId, s.good, s.scrap, s.status]);

test("not as checked: before today's note the numbers differ, and nothing is done", async () => {
  plantId = await plant("מפעל 163491");
  wo = await liveJob(plantId, { issued: false });
  assert.equal((await waiting()).qty, 14425, "as it was before today's note");
  await migrate();
  assert.equal((await subs()).length, 0);
  assert.equal((await raw(`select id from pallets where source_wo_id = $1`, [wo.id])).length, 0);
  assert.equal((await waiting()).qty, 14425);
});

test("the job in the test is the job on the live site: 9,425 in the warehouse, up to 143,600 more at the stations", async () => {
  const note = must(await api.createDelivery({ lines: [{ orderId: wo.order_id, qty: 5000 }] } as never)) as { id: string };
  must(await api.issueDelivery(note.id));
  const row = await waiting();
  assert.deepEqual([row.qty, row.limit - row.qty], [9425, 143600]);
});

test("two pallets of 5,000 are recorded: the warehouse holds 10,000 and nothing on the job's own route changes", async () => {
  const before = await stationsOf();
  await migrate();
  const row = await waiting();
  assert.deepEqual([row.qty, row.limit - row.qty, row.pallets, row.palletQty], [10000, 143600, 2, 10000], "the warehouse is the two pallets, and what's still at the stations stays");
  assert.deepEqual(
    (await subs()).map((s) => [s.wo_no, Number(s.qty), Number(s.gross_qty), s.status, s.linked, s.qty_in_sheets]),
    [
      ["163491/1", 5000, 5000, "released", "163491", false],
      ["163491/2", 5000, 5000, "released", "163491", false],
    ],
  );
  const parent = (await raw(`select qty, status from work_orders where id = $1`, [wo.id]))[0] as { qty: number; status: string };
  assert.deepEqual([Number(parent.qty), parent.status], [120000, "released"], "the job's own quantity doesn't change");
  assert.deepEqual(await stationsOf(), before, "הדבקה 108,150 and the rest are history");

  // the signs: as if from the last station, a shipping sign, never printed
  const signs = must(await listPallets(wo.id as never)) as { palletNo: string; qty: number; fromCenterId: string; toCenter: string; kind: string; destWoNo: string; printerName: string }[];
  assert.deepEqual(
    signs.map((s) => [s.palletNo, Number(s.qty), s.fromCenterId, s.toCenter, s.kind, s.destWoNo, s.printerName]).sort(),
    [
      ["1", 5000, "glue", SHIP, "split", "163491/1", ""],
      ["2", 5000, "glue", SHIP, "split", "163491/2", ""],
    ],
  );

  // the date on the sign: when the goods reached the warehouse, not the day of this fix
  const lastIn = (await raw(`select to_char(max(created_at), 'YYYY-MM-DD') as d from movements where work_order_id = $1 and kind = 'legacy' and summary like 'העברה: הדבקה → ממתין למשלוח%'`, [wo.id]))[0] as { d: string };
  const dates = (await raw(`select to_char(created_at, 'YYYY-MM-DD') as d from pallets where source_wo_id = $1`, [wo.id])) as { d: string }[];
  assert.deepEqual(dates.map((x) => x.d), [lastIn.d, lastIn.d]);
  // the movement keeps its unit: the card turns "5000 יח׳" into sheets while the job's first open station is the die
  const moves = (await raw(`select summary from movements where work_order_id = $1 and kind = 'pallet'`, [wo.id])) as { summary: string }[];
  assert.equal(moves.length, 2);
  for (const m of moves) assert.doesNotMatch(summaryUnit(m.summary, "sheets"), /גל׳/);

  // the first print of these two is the original, with no reprint on record; after it, a copy
  const one = signs.find((s) => s.palletNo === "1")!;
  assert.equal(signIsCopy(false, one), false);
  must(await logSignReprint({ woId: wo.id, palletId: "stk-163491-1", printer: "מדפסת הדבקה" } as never));
  const reprints = async () => ((await raw(`select summary from movements where work_order_id = $1 and kind = 'reprint' order by created_at`, [wo.id])) as { summary: string }[]).map((m) => m.summary.split(" · ")[0]);
  assert.deepEqual(await reprints(), []);
  const onePrinted = (must(await listPallets(wo.id as never)) as { palletNo: string; printerName: string; fromStock?: number }[]).find((s) => s.palletNo === "1")!;
  assert.equal(onePrinted.printerName, "מדפסת הדבקה");
  assert.equal(signIsCopy(false, onePrinted), true);
  must(await logSignReprint({ woId: wo.id, palletId: "stk-163491-1", printer: "מדפסת הדבקה" } as never));
  assert.deepEqual(await reprints(), ["הדפסה חוזרת (העתק)"]);
  await raw(`delete from movements where work_order_id = $1 and kind = 'reprint'`, [wo.id]);

  // any other pallet stays as it was: a restored sign is a copy, also one recorded without printing
  assert.equal(signIsCopy(false, { fromStock: 0, printerName: "" }), true);
  assert.equal(signIsCopy(false, { printerName: "מדפסת" }), true);
  assert.equal(signIsCopy(true, { printerName: "מדפסת" }), false, "a new pallet prints as itself");

  // running it again does nothing: it isn't as checked any more
  await migrate();
  assert.equal((await subs()).length, 2);
  assert.equal((await waiting()).qty, 10000);
});

test("a pallet can be undone from the job's movements, and undoing both puts the warehouse back where it was", async () => {
  must(await api.undoMovement({ id: "stk-163491-2", reason: "בדיקה" }));
  assert.equal((await waiting()).qty, 9425, "pallet 2 is gone, with what it took from the record");
  must(await api.undoMovement({ id: "stk-163491-1", reason: "בדיקה" }));
  assert.equal((await subs()).length, 0, "the pallet jobs are gone");
  assert.equal((await waiting()).qty, 9425);
  const parent = (await raw(`select qty, status from work_orders where id = $1`, [wo.id]))[0] as { qty: number; status: string };
  assert.deepEqual([Number(parent.qty), parent.status], [120000, "released"]);
  const open = (await raw(`select center_id from route_steps where work_order_id = $1 and status = 'active' order by seq`, [wo.id])) as { center_id: string }[];
  assert.deepEqual(open.map((s) => s.center_id), ["die", "ship"], "both open stations stay open");
});

test("the signs scan into a note like any pallet: each takes its 5,000, and the warehouse ends at 0", async () => {
  // once more, on the same job: the movements undone above keep their ids
  await raw(`delete from movements where id like 'stk-163491-%'`);
  await migrate();
  assert.equal((await waiting()).qty, 10000);
  must(await api.scanPallet({ code: "163491/1" } as never));
  const draft = must(await api.getScanDrafts())[0] as { pallets: { woNo: string; qty: number }[] };
  assert.deepEqual(draft.pallets.map((p) => [p.woNo, Number(p.qty)]), [["163491/1", 5000]]);
  must(await api.scanPallet({ code: "163491/2" } as never));
  must(await api.confirmScanDraft({ weights: { BOX1680: 5 } } as never));
  assert.equal((await waiting())?.qty ?? 0, 0, "10,000 out");
});

test("what went onto a pallet from the warehouse is counted once: off the old job, and on the pallet's own job", () => {
  const steps = [
    { id: "s1", seq: 1, centerId: "die", status: "active", split: true },
    { id: "s2", seq: 2, centerId: "glue", status: "done" },
    { id: "s3", seq: 3, centerId: "ship", status: "active" },
  ];
  const job = {
    status: "released",
    qty: 120000,
    perSheet: 2,
    sheetCut: 1,
    qtyInSheets: true,
    parts: 0,
    legacy: true,
    steps,
    runs: [{ stepId: "s2", good: 0, scrap: 4650, old: true }],
    moves: [`העברה: שטאנץ → הדבקה · 48200 יח׳`, `העברה: הדבקה → ${SHIP} · 91750 יח׳`],
    palletsOut: 0,
  };
  const before = jobOutput(job);
  assert.deepEqual([before.produced, before.inProcess], [91750, 143600]);
  const after = jobOutput({ ...job, palletsFromStock: 9425 });
  assert.deepEqual([after.produced, after.inProcess, after.moved, after.figured, after.how], [82325, 143600, before.moved, before.figured, before.how], "only what the job itself still holds goes down");
});

// פקע 190453 (בעלים 3.11: "משטח 2 16000 יח'"): אותו מנגנון, משטח אחד, ובמחסן אותו מספר
test("job 190453: pallet 2 of 16,000 is recorded out of what the warehouse holds, and the warehouse still says 91,700", async () => {
  const stations = ["נייר", "קדם דפוס", "הדפסה", "חיתוך", "שטאנץ", "הדבקה", SHIP];
  const transfers: [string, string, number][] = [
    ["", "קדם דפוס", 4200],
    ["קדם דפוס", "הדפסה", 4200],
    ["הדפסה", "חיתוך", 4200],
    ["חיתוך", "חיתוך", 2100],
    ["חיתוך", "שטאנץ", 4200],
    ["שטאנץ", "הדבקה", 8400],
    ["הדבקה", "הדבקה", 81600],
    ["הדבקה", SHIP, 99700],
    [SHIP, SHIP, 67700],
  ];
  await applyBatch(plantId, "live", {
    runId: "sp-190453",
    first: true,
    last: true,
    users: [{ UserID: "dana" }],
    catalog: [{ CatalogUID: "c85681", CatalogID: "85681", Description: "חבק דוגמה" }],
    pos: [
      {
        POUID: "p-190453",
        POID: "190453",
        CatalogID: "85681",
        RequestedQty: 4200,
        Status: "InProcess",
        Created: "2026-09-27T11:28:00",
        AvailTime: "2026-10-06T11:55:00",
        UserID: "dana",
        CustomerName: CUSTOMER,
        CustomerOrderNumber: NOTE,
        Tags: "PO_Type⇒A‖PO_ITEMS_IN_SHEET⇒12‖PO_ORIGINAL_QTY⇒100000‖",
        OpenSteps: `${SHIP}‖`,
      },
    ] as never,
    route: stations.map((StepID, i) => ({ POID: "190453", StepID, Sequence: i + 1 })),
    steps: stations.map((StepID, i) => ({ POSUID: `190453-${i}`, POID: "190453", StepID, Status: StepID === SHIP ? "InProcess" : "Closed", CurrentQty: 0 })),
    scrap: [{ POID: "190453", StepID: "הדבקה", Qty: 1100, Created: "2026-10-15T10:00:00", UserID: "dana" }],
    transfers: transfers.map(([from, to, qty], i) => ({ UID: `190453-t${i}`, POIDt: "190453", StepIDo: from, StepIDt: to, TransferredQty: qty, Created: `2026-10-1${i}T10:00:00`, UserID: "dana" })),
  });
  const job = (await raw(`select id, order_id from work_orders where plant_id = $1 and legacy_no = '190453'`, [plantId]))[0] as { id: string; order_id: string };
  must(await api.hashReconcile({ apply: true, rows: [{ job: "190453", cat: "part", qty: 8000, docs: [{ n: "83469", q: 8000, d: "20261101" }] }] } as never));
  const row190453 = async () => must(await api.listShipCandidates()).find((c) => c.jobNo === "190453")!;
  assert.equal((await row190453()).qty, 91700, "as on the live site");

  await execSql(readFileSync("migrations/0155_stock_pallet_190453.sql", "utf8"));

  const row = await row190453();
  assert.deepEqual([row.qty, row.pallets, row.palletQty], [91700, 1, 16000], "the warehouse is unchanged, and one pallet is on record");
  const sign = (must(await listPallets(job.id as never)) as { palletNo: string; qty: number; destWoNo: string; toCenter: string; fromStock?: number; printerName: string }[])[0]!;
  assert.deepEqual([sign.palletNo, Number(sign.qty), sign.destWoNo, sign.toCenter, sign.fromStock, sign.printerName], ["2", 16000, "190453/2", SHIP, 16000, ""]);
  assert.equal(signIsCopy(false, sign), false, "the first print is the original");

  // it scans into a note, and the warehouse goes down by it
  must(await api.scanPallet({ code: "190453/2" } as never));
  must(await api.confirmScanDraft({ weights: { 85681: 5 } } as never));
  assert.equal((await row190453()).qty, 75700);

  // another job's fix did not touch job 163491's numbers
  assert.equal(((await raw(`select count(*)::int as n from pallets where wo_no = '163491'`))[0] as { n: number }).n, 2);
});
