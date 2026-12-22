// 190453/2 (הבעלים 15.12.2026): "כתוב שלא בממתין למשלוח למרות שכן". בממתין למשלוח דווח מ־190453/2 משטח של כל ה־16,000 → 190453/2/1
// (שלט חדש), 190453/2 נסגר ריק, והשלט הישן שלו (שאף הודפס שוב) נשאר על הסחורה. סריקה שלו סורבה "לא בממתין למשלוח".
// עכשיו: שלט של משטח שכל הכמות שלו עברה למשטח אחד מוביל למשטח הזה (טיוטת תעודה, תחנה, משאית).
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser, getSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { mergedPalletOf } from "@/lib/mes/api/pallet-merged";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

/** פקע → משטח בממתין למשלוח (כמו 190453/2), וממנו בממתין למשלוח עצמו משטחים נוספים */
async function setup(split: number[]) {
  const uid = `pos-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים', $2, true)`, [uid, `${uid}@x.test`]);
  asUser(uid);
  const { plantId } = must(await api.bootstrap({ plantName: "מפעל 190453" })) as { plantId: string };
  const jobNo = String(700000 + Math.floor(Math.random() * 90000));
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח", itemCode: "85681", description: "קופסה", qty: 16000, gross: 16000, dueDate: "2026-12-20" } as never));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 16000, gross: 16000 } as never));
  must(await api.saveRoute({ woId, centers: ["glue", "ship"] } as never));
  must(await api.releaseWork([woId] as never));
  must(await api.startSetup({ woId, machineId: `${plantId}-glue` } as never));
  must(await api.startRun(woId as never));
  const old = (must(await createPallet({ woId, qty: 16000, print: false } as never)) as { destWoNo: string }).destWoNo;
  const id = async (no: string) => ((await raw(`select id from work_orders where plant_id = $1 and wo_no = $2`, [plantId, no]))[0] as { id: string }).id;
  const oldId = await id(old);
  // בממתין למשלוח: דיווח משטח מתוך המשטח (מה שקרה ב־15.12 16:04)
  const made: string[] = [];
  for (const qty of split) made.push((must(await createPallet({ woId: oldId, qty, print: false } as never)) as { destWoNo: string }).destWoNo);
  return { plantId, old, made, oldId };
}

test("190453/2: the old sign of a pallet passed on whole at shipping scans into the new pallet", async () => {
  const s = await setup([16000]);
  const st = (await raw(`select status, qty from work_orders where id = $1`, [s.oldId]))[0] as { status: string; qty: number };
  assert.deepEqual([st.status, Number(st.qty)], ["done", 0], "the old pallet is closed and empty, like 190453/2");
  const sql = await getSql();
  assert.deepEqual(await mergedPalletOf(sql, s.plantId, s.old), { woNo: s.made[0], from: s.old });
  assert.equal(await mergedPalletOf(sql, s.plantId, s.made[0]!), null, "a live pallet stays itself");
  const r = (await api.scanPallet({ code: s.old, samePlace: true } as never)) as R<{ kind: string }>;
  assert.ok(r.ok, `the old sign scans: ${r.ok ? "" : r.error}`);
  const inDraft = (await raw(`select w.wo_no from ship_scan_pallets sp join work_orders w on w.id = sp.wo_id where sp.plant_id = $1`, [s.plantId])) as { wo_no: string }[];
  assert.deepEqual(inDraft.map((x) => x.wo_no), [s.made[0]], "the new pallet is the one in the draft");
});

test("a pallet split into two at shipping does not guess: the old sign stays refused", async () => {
  const s = await setup([10000, 6000]);
  assert.equal(await mergedPalletOf(await getSql(), s.plantId, s.old), null);
  const r = (await api.scanPallet({ code: s.old, samePlace: true } as never)) as R<unknown>;
  assert.ok(!r.ok && /לא בממתין למשלוח/.test(r.error), r.ok ? "scanned" : r.error);
});
