// בעלים 15.11, 163491/4/1: "המערכת חושבת שהוציאה תעודה למשטח, בפועל לא יצאה" — במסך המשלוחים "במחסן 0" עם 7 משטחים במחסן.
// הפקע הישנה נסגרה בכמות 0 (המשטחים לקחו הכל), והמחסן דילג על פקע בכמות 0: מה שיצא ממנה בתעודות ירד, ומה שיוצר בה לא נספר.
// אותה פקע כמו ב־stock-pallets-163491.test.ts, בקובץ משלה: מזהי ההעברות מהישנה קבועים, ובקובץ אחד הם נכתבים רק פעם אחת.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { applyBatch } from "@/modules/legacy/server/sync.server";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const SHIP = "ממתין למשלוח";
const STATIONS = ["נייר", "קדם דפוס", "הדפסה", "שטאנץ", "הדבקה", SHIP];
const CUSTOMER = "בתי קולנוע דוגמה";
const NOTE = "הזמנת לקוח דוגמה";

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

import { stockByOrder } from "@/lib/mes/api/stock";

test("an old job that ended at quantity 0 (all of it on pallets) still counts what it made: the warehouse doesn't drop to 0 (163491, 15.11)", async () => {
  const plantId = await plant("מפעל 163491 סגורה");
  const job = await liveJob(plantId);
  const avail = async () => (await stockByOrder(plantId, [job.order_id])).get(job.order_id)!.available;
  assert.equal(await avail(), 9425, "the job at shipping, as on 3.11");
  // כמו באתר: הפקע הסתיימה, כל התחנות בוצעו, ונשארה בה כמות 0
  await raw(`update route_steps set status = 'done' where work_order_id = $1`, [job.id]);
  await raw(`update work_orders set qty = 0, gross_qty = 0, status = 'done' where id = $1`, [job.id]);
  assert.equal(await avail(), 9425, "what it made is still what it made");
});
