// פקע 1003392 (הבעלים 3.12, הזמנה 73/051301 של 4,000): תעודה M00305 (1.12, מונפקת ולא חתומה, קובץ חשבשבת נבנה) נושאת את 1003392/1/1 עם 1,120.
// ממתינים: 1003392/1 עם 940 ו־1003392/1/2 עם 3,200. הכמות של המשטח שבתעודה ירדה ל־0, ובכל זאת המלאי הוריד את ה־1,120 של התעודה שוב:
// אפשר היה רק 3,020, והסריקה של 3,200 סורבה "הכמות של ההזמנה כבר יצאה בתעודה". "תתקן את הדיווח כך שאפשר להוציא תעודה ל־3,200 שבמלאי".
import assert from "node:assert/strict";
import { test } from "node:test";
import { asUser, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet, mergePallets, palletsToMerge } from "@/lib/mes/pallet-api";
import { stockByOrder } from "@/lib/mes/api/stock";
import { israelYmd } from "@/lib/mes/rules/dates";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

/** הזמנה של 4,000; משטח 1003392/1 בממתין למשלוח, ממנו 1/1 (1,120) ו־1/2 (3,200), ונשארו בו 940. 1/1 יוצא בתעודה מסריקה */
async function setup() {
  const uid = `w92-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים', $2, true)`, [uid, `${uid}@x.test`]);
  asUser(uid);
  const { plantId } = must(await api.bootstrap({ plantName: "מפעל 1003392" })) as { plantId: string };
  const { id: orderId } = must(await api.createOrder({ jobNo: "1003392", orderNo: "73/051301", customer: "לקוח", itemCode: "I-92", description: "קופסה", qty: 4000, price: 2, dueDate: israelYmd() } as never));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 5260, gross: 5260 } as never));
  must(await api.saveRoute({ woId, centers: ["pack", "ship"] } as never));
  must(await api.releaseWork([woId] as never));
  must(await api.startSetup({ woId, machineId: `${plantId}-pack` } as never));
  must(await api.startRun(woId as never));
  const first = must(await createPallet({ woId, qty: 5260, print: false } as never)) as { destWoNo: string };
  assert.equal(first.destWoNo, "1003392/1");
  const id = async (no: string) => ((await raw(`select id from work_orders where plant_id = $1 and wo_no = $2`, [plantId, no]))[0] as { id: string }).id;
  const p1 = await id("1003392/1");
  must(await createPallet({ woId: p1, qty: 1120, print: false } as never));
  must(await createPallet({ woId: p1, qty: 3200, print: false } as never));
  must(await api.scanPallet({ code: "1003392/1/1", samePlace: true } as never));
  const scan = (await raw(`select id from ship_scans where plant_id = $1`, [plantId]))[0] as { id: string };
  const note = must(await api.confirmScanDraft({ scanId: scan.id, weights: { "I-92": 5 } } as never)) as { kind: string; deliveryId: string };
  assert.equal(note.kind, "done");
  const qty = async (no: string) => Number(((await raw(`select qty from work_orders where plant_id = $1 and wo_no = $2`, [plantId, no]))[0] as { qty: number }).qty);
  assert.deepEqual([await qty("1003392/1"), await qty("1003392/1/1"), await qty("1003392/1/2")], [940, 1120, 3200]);
  const stock = async () => (await stockByOrder(plantId, [orderId])).get(orderId)!;
  return { plantId, orderId, noteId: note.deliveryId, id, qty, stock };
}

test("1003392: the pallet on the open note dropped to 0 — its 1,120 is counted once, 4,140 waits, and the 3,200 pallet scans and issues", async () => {
  const s = await setup();
  const before = await s.stock();
  assert.deepEqual([before.taken, before.available, before.limit], [1120, 4140, 4140], "the pallet still holds its 1,120: unchanged");
  // המצב באתר החי: המשטח שבתעודה M00305 בכמות 0 (התעודה פתוחה, לא חתומה; הקובץ לחשבשבת כבר נבנה)
  await raw(`update work_orders set qty = 0 where id = $1`, [await s.id("1003392/1/1")]);
  const now = await s.stock();
  assert.equal(now.taken, 1120, "what went out stays what went out");
  assert.equal(now.available, 940 + 3200, "4,140 waits, not 3,020 (1,120 taken twice)");
  assert.equal(now.limit, 4140);
  const hash = ((await raw(`select hash_doc, status from deliveries where id = $1`, [s.noteId]))[0] as { hash_doc: string; status: string });

  const scanned = (await api.scanPallet({ code: "1003392/1/2", samePlace: true } as never)) as R<{ kind: string }>;
  assert.ok(scanned.ok, `the 3,200 pallet scans: ${scanned.ok ? "" : scanned.error}`);
  const scan = (await raw(`select id from ship_scans where plant_id = $1`, [s.plantId]))[0] as { id: string };
  const second = must(await api.confirmScanDraft({ scanId: scan.id, weights: { "I-92": 5 } } as never)) as { kind: string; deliveryId: string };
  assert.equal(second.kind, "done");
  const line = (await raw(`select qty from delivery_lines where delivery_id = $1`, [second.deliveryId]))[0] as { qty: number };
  assert.equal(Number(line.qty), 3200);
  const after = await s.stock();
  assert.deepEqual([after.taken, after.available], [1120 + 3200, 940], "each note counted once; the 940 stays");
  // התעודה הראשונה וקובץ חשבשבת שלה לא זזו
  assert.deepEqual((await raw(`select hash_doc, status from deliveries where id = $1`, [s.noteId]))[0], hash);
});

test("1003392: no double add-back — a cut from the noted pallet, and a cancelled note keep the plain count", async () => {
  const s = await setup();
  // 1/1 (על התעודה) עבר כולו למשטח־בן 1/1/1 בממתין: הכמות נספרת בבן, ולא מוחזרת פעמיים
  must(await createPallet({ woId: await s.id("1003392/1/1"), qty: 1120, print: false } as never));
  assert.equal(await s.qty("1003392/1/1"), 0);
  assert.equal((await s.stock()).available, 4140);
  // ביטול התעודה: הכמות חוזרת דרך תנועת החזרה, והמשטחים לא נספרים כעל תעודה
  must(await api.cancelDelivery({ id: s.noteId, reason: "בדיקה" } as never));
  const back = await s.stock();
  assert.deepEqual([back.taken, back.available], [0, 5260]);
});

test("1003392: a pallet on an issued note is not merged back (the live cause: 1003392/1/1 'אוחד לתוך 1003392/1' after M00305, so the 1,120 counted again)", async () => {
  const s = await setup();
  const p1 = await s.id("1003392/1");
  const p11 = await s.id("1003392/1/1");
  const listed = must(await palletsToMerge(p1 as never)) as { id: string; blocked: string }[];
  assert.match(listed.find((d) => d.id === p11)?.blocked ?? "", /על תעודת משלוח/, "listed with the reason");
  const r = (await mergePallets({ woId: p1, from: [p11] } as never)) as R<unknown>;
  assert.equal(r.ok, false, "merging the noted pallet into 1003392/1 is refused");
  const into = (await mergePallets({ woId: p11, from: [p1] } as never)) as R<unknown>;
  assert.equal(into.ok, false, "and nothing merges into it");
  assert.match((into as { error: string }).error, /על תעודת משלוח/);
  assert.deepEqual([await s.qty("1003392/1"), await s.qty("1003392/1/1")], [940, 1120], "nothing moved");
  assert.equal((await s.stock()).available, 4140);
  // ביטול התעודה משחרר אותו: אפשר לאחד שוב
  must(await api.cancelDelivery({ id: s.noteId, reason: "בדיקה" } as never));
  must(await mergePallets({ woId: p1, from: [p11] } as never));
  assert.equal(await s.qty("1003392/1"), 2060);
});
