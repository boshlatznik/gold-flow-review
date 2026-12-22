// 1003459/19/26 (הבעלים 14.12.2026, פיל־טונה, 33,600): המשטח אוחד בממתין למשלוח לתוך 1003459/19/1/1 (6.12) ונסגר, אבל השלט הישן
// נשאר על הסחורה. סריקה שלו סורבה כמשטח סגור. עכשיו: הסריקה (טיוטת תעודה, תחנה, תביעה) הולכת למשטח שאליו אוחד.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser, getSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet, mergePallets } from "@/lib/mes/pallet-api";
import { mergedIntoOf, mergedPalletOf } from "@/lib/mes/api/pallet-merged";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

/** פקע עם שני משטחים בממתין למשלוח, והשני אוחד לתוך הראשון */
async function setup() {
  const uid = `mps-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים', $2, true)`, [uid, `${uid}@x.test`]);
  asUser(uid);
  const { plantId } = must(await api.bootstrap({ plantName: "מפעל 1003459" })) as { plantId: string };
  const jobNo = String(800000 + Math.floor(Math.random() * 90000));
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח לח", itemCode: "066582", description: "רביעייה", qty: 67200, gross: 67200, dueDate: "2026-12-20" } as never));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 67200, gross: 67200 } as never));
  must(await api.saveRoute({ woId, centers: ["pack", "ship"] } as never));
  must(await api.releaseWork([woId] as never));
  must(await api.startSetup({ woId, machineId: `${plantId}-pack` } as never));
  must(await api.startRun(woId as never));
  const a = (must(await createPallet({ woId, qty: 33600, print: false } as never)) as { destWoNo: string }).destWoNo;
  const b = (must(await createPallet({ woId, qty: 33600, print: false } as never)) as { destWoNo: string }).destWoNo;
  const id = async (no: string) => ((await raw(`select id from work_orders where plant_id = $1 and wo_no = $2`, [plantId, no]))[0] as { id: string }).id;
  must(await mergePallets({ woId: await id(a), from: [await id(b)] } as never));
  const st = (await raw(`select status, qty from work_orders where id = $1`, [await id(b)]))[0] as { status: string; qty: number };
  assert.deepEqual([st.status, Number(st.qty)], ["done", 0], "the merged pallet is closed and empty, like 1003459/19/26");
  return { plantId, a, b };
}

test("mergedIntoOf reads the closed pallet's merge movement", () => {
  assert.equal(mergedIntoOf("merge", "אוחד לתוך 1003459/19/1/1 בממתין למשלוח: 33,600 · נסגרה"), "1003459/19/1/1");
  assert.equal(mergedIntoOf("merge", "איחוד משטחים בממתין למשלוח: 33,600 מ־1003459/19/26 · 33,600 → 67,200"), null);
  assert.equal(mergedIntoOf("pallet", "אוחד לתוך X ב"), null);
});

test("1003459/19/26: the old sign of a pallet merged at shipping scans into the pallet it was merged into", async () => {
  const s = await setup();
  const sql = await getSql();
  assert.deepEqual(await mergedPalletOf(sql, s.plantId, s.b), { woNo: s.a, from: s.b });
  assert.equal(await mergedPalletOf(sql, s.plantId, s.a), null, "a live pallet stays itself");
  // the QR on the sign is the flow link
  const r = (await api.scanPallet({ code: `https://gold-mes.vercel.app/f?c=${s.b}`, samePlace: true } as never)) as R<{ kind: string }>;
  assert.ok(r.ok, `the old sign scans: ${r.ok ? "" : r.error}`);
  const inDraft = (await raw(`select w.wo_no from ship_scan_pallets sp join work_orders w on w.id = sp.wo_id where sp.plant_id = $1`, [s.plantId])) as { wo_no: string }[];
  assert.deepEqual(inDraft.map((x) => x.wo_no), [s.a], "the pallet it was merged into is the one in the draft");
  // at a station's queue too: the scan opens the live pallet, not "closed"
  const found = must(await api.findScannedJob({ code: s.b, centerId: "ship" } as never)) as { woNo: string; status: string } | null;
  assert.equal(found?.woNo, s.a);
  assert.equal(found?.status, "released");
});

test("an undone merge does not redirect: the pallet is itself again", async () => {
  const s = await setup();
  const sql = await getSql();
  await raw(`update movements set undone_at = now() where plant_id = $1 and kind = 'merge'`, [s.plantId]);
  await raw(`update work_orders set status = 'released', qty = 33600 where plant_id = $1 and wo_no = $2`, [s.plantId, s.b]);
  assert.equal(await mergedPalletOf(sql, s.plantId, s.b), null);
});
