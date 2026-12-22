// תעודה שבוטלה לפני שנקלטה בחשבשבת לא משודרת (בעלים 25.11: "אם יצאה תעודת משלוח ב gold flow והיא בוטלה לפני שנקלטה בחשבשבת.
// אל תשדר אותה. כרגע יש תעודה כזאת", ואחר כך "לפתוח" ל־PR של הפער). הפער: שלב הקבצים קרא את התעודות ואחר כך סימן "נשלחה"
// בלי לבדוק סטטוס ובלי נעילה — ביטול שנכנס בין השניים יצא בקובץ. עכשיו: נעילה בקריאה, וסימון רק למה שעדיין הונפק;
// תעודה שהשתנתה — הקובץ לא נשלח בכלל. PGlite הוא חיבור אחד, ולכן הבדיקה מריצה את שני השלבים על תעודה שבוטלה באמת.
import assert from "node:assert/strict";
import { test } from "node:test";
import { asUser, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { handleHashSync, lockStillPending, markNotesSent, pendingHashNotes } from "@/lib/mes/hash-sync.server";
import { israelYmd } from "@/lib/mes/rules/dates";
import { getSql } from "@/lib/db";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

let seq = 0;
/** מספר פקע לבדיקה: אקראי כמו קודם, אבל לא אחד שהקובץ כבר לקח — שני מספרים אקראיים זהים באותו מפעל נדחו ("מספר הפקע כבר קיים במפעל", CI 25.11).
 *  לא מונה רץ: המערכת עצמה פותחת פקע במספר הבא אחרי הגבוה, ומונה רץ היה נופל עליו */
const usedJobNos = new Set<string>();
function freshJobNo(base: number, range: number): string {
  let no: string;
  do no = String(base + Math.floor(Math.random() * range) + ++seq);
  while (usedJobNos.has(no));
  usedJobNos.add(no);
  return no;
}
async function plant() {
  const uid = `hc-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל ביטול מול שליחה" }));
  const { token } = must(await api.createHashToken());
  must(await api.setHashSyncMode({ mode: "live" }));
  const call = async (action: string, body: unknown) => {
    const res = await handleHashSync(new Request(`http://t/api/hash-sync/${action}`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) }), action);
    return (await res.json()) as Record<string, any>;
  };
  return { plantId: p.plantId, call };
}

async function issuedNote(plantId: string) {
  const jobNo = freshJobNo(660000, 20000);
  const customer = "לקוח ביטול";
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer, itemCode: `CX-${jobNo}`, description: "מגש", qty: 100, price: 2.5, dueDate: israelYmd() } as never));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 100, gross: 100 } as never));
  must(await api.saveRoute({ woId, centers: ["pack"] } as never));
  must(await api.releaseWork([woId] as never));
  must(await api.startSetup({ woId, machineId: `${plantId}-pack` } as never));
  must(await api.startRun(woId as never));
  must(await createPallet({ woId, qty: 100, print: false } as never));
  await raw(`insert into customers (id, plant_id, name, customer_no) values ($1, $2, $3, '10434') on conflict (plant_id, name) do update set customer_no = '10434'`, [crypto.randomUUID(), plantId, customer]);
  const id = must(await api.createDelivery({ lines: [{ orderId, qty: 100 }] } as never)).id;
  must(await api.issueDelivery({ id } as never));
  return id;
}

const sentOf = async (id: string) =>
  ((await raw(`select hash_sent_at, hash_status, status from deliveries where id = $1`, [id])) as { hash_sent_at: string | null; hash_status: string; status: string }[])[0]!;

test("a note cancelled after the files step read it is not marked sent, and the step keeps only notes still waiting; an issued one is marked", async () => {
  const { plantId } = await plant();
  const kept = await issuedNote(plantId);
  const cancelled = await issuedNote(plantId);
  const sql = await getSql();
  // the files step read both
  const read = await pendingHashNotes(sql, plantId);
  assert.deepEqual(read.map((n) => n.id).sort(), [kept, cancelled].sort());
  // a cancel lands right then (the real cancel, with its reason and the return to stock)
  must(await api.cancelDeliveries({ ids: [cancelled], reason: "בוטלה לפני הקליטה" } as never));
  assert.equal((await sentOf(cancelled)).status, "cancelled");
  // the lock keeps only what still waits
  assert.deepEqual((await lockStillPending(sql, plantId, read)).map((n) => n.id), [kept]);
  // marking "sent" on both: only the issued one is marked; the cancelled one stays unsent
  const marked = await markNotesSent(sql, plantId, read.map((n) => n.id), "test-batch");
  assert.deepEqual(marked, [kept]);
  assert.equal((await sentOf(cancelled)).hash_sent_at, null, "the cancelled note is never marked sent");
  assert.notEqual((await sentOf(kept)).hash_sent_at, null);
  assert.equal((await sentOf(kept)).hash_status, "sent");
  // marking again does nothing: a note goes once
  assert.deepEqual(await markNotesSent(sql, plantId, [kept], "test-batch-2"), []);
});

test("the files step sends the issued note and never the cancelled one; a cancel after the send is refused", async () => {
  const { plantId, call } = await plant();
  const kept = await issuedNote(plantId);
  const cancelled = await issuedNote(plantId);
  must(await api.cancelDeliveries({ ids: [cancelled], reason: "בוטלה לפני הקליטה" } as never));
  await call("pending", {});
  const files = await call("files", { ids: [kept, cancelled], items: [] });
  assert.ok(!files.error, String(files.error));
  assert.deepEqual((files.notes as { id: string }[]).map((n) => n.id), [kept], "only the issued note is in the file");
  assert.equal((await sentOf(cancelled)).hash_sent_at, null);
  assert.equal((await sentOf(kept)).hash_status, "sent");
  // after the send, the note can't be cancelled here any more
  const late = await api.cancelDeliveries({ ids: [kept], reason: "מאוחר מדי" } as never);
  assert.equal(late.ok, false);
});
