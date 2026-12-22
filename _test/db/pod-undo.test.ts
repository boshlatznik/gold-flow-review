// POD-UNDO (owner 29.11.2026, note M00263/26: "להחזיר מנמסר, הוצאה תעודה אך לא נמסר עדיין"): a note that was marked delivered with no
// signature (by hand, or by the Hashavshevet check) goes back to "issued" from the note screen, and the Hashavshevet check does not
// mark it again. Nothing here writes to Hashavshevet: the check only reads, and the test feeds it the list of charged documents.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser, getSql, withTransaction } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { hashDocNumber } from "@/lib/mes/hashavshevet";
import { notesForHashCheck, UNSHIP_EVENT } from "@/lib/mes/note-hash-check.server";
import { markChargedNotes } from "@/lib/mes/note-hash-check-apply.server";
import { addDaysYmd, israelYmd } from "@/lib/mes/rules/dates";
import { docLabel } from "@/lib/mes/rules/delivery-status";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const TOMORROW = addDaysYmd(israelYmd(), 1);

async function plant() {
  const uid = `pu-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהלת משלוחים", `${uid}@x.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל החזרה מנמסר" }));
  const plantId = ((await raw(`select plant_id from members where user_id = $1`, [uid]))[0] as any).plant_id as string;
  return { uid, plantId, member: { plantId, userId: uid, displayName: "מנהלת משלוחים" } };
}

const usedJobNos = new Set<string>();
let seq = 0;
function freshJobNo(): string {
  let no: string;
  do no = String(730000 + Math.floor(Math.random() * 20000) + ++seq);
  while (usedJobNos.has(no));
  usedJobNos.add(no);
  return no;
}
/** פקע ארוזה על משטח אחד, ותעודה שהונפקה על כל הכמות (החתימה / הסימון סוגרים את הפקע) */
async function issuedNote(customer: string, qty = 100) {
  const jobNo = freshJobNo();
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer, itemCode: `PU-${jobNo}`, description: "קופסה", qty, gross: qty, dueDate: TOMORROW } as never));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty, gross: qty } as never));
  must(await api.saveRoute({ woId, centers: ["pack"] } as never));
  must(await api.releaseWork([woId] as never));
  const plantId = ((await raw(`select plant_id from work_orders where id = $1`, [woId]))[0] as any).plant_id as string;
  must(await api.startSetup({ woId, machineId: `${plantId}-pack` } as never));
  must(await api.startRun(woId as never));
  must(await createPallet({ woId, qty, print: false } as never));
  const id = must(await api.createDelivery({ lines: [{ orderId, qty }], shipAddress: "הרצל 1" } as never)).id;
  must(await api.issueDelivery({ id } as never));
  const docNo = ((await raw(`select doc_no from deliveries where id = $1`, [id]))[0] as any).doc_no as string;
  return { id, orderId, woId, docNo };
}
const note = async (id: string) =>
  (await raw(`select status, pod_name, pod_method, pod_signed_at is not null as signed, shipped_at is not null as shipped, pod_closed_wos, hash_status, hash_sent_at::text as hash_sent_at, hash_doc_id, hash_batch, hash_error from deliveries where id = $1`, [id]))[0] as any;
const events = async (id: string) => (await raw(`select action, detail, user_name from delivery_events where delivery_id = $1 order by created_at`, [id])) as any[];
const woStatus = async (ids: string[]) => ((await raw(`select status from work_orders where id = any($1::text[]) order by id`, [ids])) as any[]).map((r) => r.status as string);
/** מה שהבדיקה מול חשבשבת עושה אחרי שהסוכן ענה: אלה התעודות שחשבשבת מראה כמחויבות */
const hashCheck = async (p: Awaited<ReturnType<typeof plant>>, charged: { docNo: string }[]) => {
  const notes = await notesForHashCheck(await getSql(), p.plantId);
  return withTransaction((tx) => markChargedNotes(tx, p.member, notes, charged.map((c, i) => ({ id: 900000 + i, number: hashDocNumber(c.docNo) }))));
};

test("POD-UNDO: a note the Hashavshevet check marked delivered goes back to issued, its jobs reopen, the pallets are claimed again, and the next check skips it", async () => {
  const p = await plant();
  await raw(`insert into plant_modules (plant_id, module_id, enabled) values ($1, 'logix.shadow', true) on conflict (plant_id, module_id) do update set enabled = true`, [p.plantId]);
  const taken = await issuedNote("לקוח שלא קיבל");
  const other = await issuedNote("לקוח שקיבל");
  // כמו בייצור: התעודה כבר נשלחה לחשבשבת ונקלטה שם. ההחזרה לא נוגעת באף אחת מהעמודות האלה
  await raw(`update deliveries set hash_status = 'imported', hash_sent_at = now() - interval '1 day', hash_batch = 'b-1', hash_doc_id = 4242 where id = $1`, [taken.id]);
  const claimsOf = async (id: string) => (await raw(`select pallet_id from pallet_reservations where plant_id = $1 and delivery_id = $2 and kind = 'note' and released_at is null`, [p.plantId, id])) as any[];
  assert.equal((await claimsOf(taken.id)).length, 1, "issued: the note claims its pallet");

  // הבדיקה מול חשבשבת: התעודה מחויבת שם, ולכן סומנה "נמסרה" (זה מה שקרה ל־M00263/26)
  const first = await hashCheck(p, [{ docNo: taken.docNo }]);
  assert.deepEqual([first.marked, first.skipped], [[docLabel(taken.docNo)], []]);
  let row = await note(taken.id);
  assert.deepEqual([row.status, row.pod_method, row.pod_name], ["shipped", "hash", "סומנה כנמסרה · סופק לפי חשבשבת"]);
  const closed = row.pod_closed_wos as string[];
  assert.equal(closed.length, 1, "the job was closed by the mark");
  assert.deepEqual(await woStatus(closed), ["done"]);
  assert.equal((await claimsOf(taken.id)).length, 0, "delivered: the claim is released");
  const hashBefore = [row.hash_status, row.hash_sent_at, row.hash_doc_id, row.hash_batch, row.hash_error];

  // המסך: למנהל יש כפתור החזרה; מי שאינו מנהל לא פותח את המסך, והשרת מסרב גם לקריאה ישירה
  assert.equal(must(await api.getDelivery(taken.id as never)).podUndo, "hash");
  const was = (await raw(`select role, roles from members where user_id = $1`, [p.uid]))[0] as any;
  await raw(`update members set role = 'operator', roles = '' where user_id = $1`, [p.uid]);
  assert.equal((await api.getDelivery(taken.id as never)).ok, false, "a non-manager does not open the note screen at all");
  const refused = await api.undoSignature({ id: taken.id, reason: "לא נמסרה" } as never);
  assert.ok(!refused.ok && /שמורה למנהל/.test(refused.error), JSON.stringify(refused));
  assert.equal((await note(taken.id)).status, "shipped", "nothing changed");
  await raw(`update members set role = $2, roles = $3 where user_id = $1`, [p.uid, was.role, was.roles]);
  const noReason = await api.undoSignature({ id: taken.id, reason: "" } as never);
  assert.ok(!noReason.ok, "a reason is required");

  // ההחזרה
  assert.deepEqual(must(await api.undoSignature({ id: taken.id, reason: "הוצאה תעודה אך לא נמסר עדיין" } as never)), { reopened: 1 });
  row = await note(taken.id);
  assert.deepEqual([row.status, row.pod_name, row.pod_method, row.signed, row.shipped, row.pod_closed_wos], ["issued", "", "", false, false, []]);
  assert.deepEqual(await woStatus(closed), ["released"], "the job is open again");
  assert.equal((await claimsOf(taken.id)).length, 1, "the pallet is claimed by the note again");
  const ev = (await events(taken.id)).at(-1);
  assert.equal(ev.action, UNSHIP_EVENT);
  assert.match(ev.detail, /^ביטול קבלה: הסימון "נמסרה" בלי חתימה בוטל \(סופק לפי חשבשבת\)/);
  assert.match(ev.detail, /סיבה: הוצאה תעודה אך לא נמסר עדיין/);
  assert.equal(ev.user_name, "מנהלת משלוחים");
  // שום דבר של חשבשבת לא זז: לא נשלחת שוב, לא מתאפסת, ואין בקשה חדשה לסוכן
  assert.deepEqual([row.hash_status, row.hash_sent_at, row.hash_doc_id, row.hash_batch, row.hash_error], hashBefore, "the Hashavshevet columns are untouched");
  assert.equal(must(await api.getDelivery(taken.id as never)).podUndo, "", "issued again: nothing to take back");

  // הבדיקה הבאה מול חשבשבת: שתיהן מחויבות שם. זו שהוחזרה לא מסומנת שוב; האחרת מסומנת כרגיל
  const next = await hashCheck(p, [{ docNo: taken.docNo }, { docNo: other.docNo }]);
  assert.deepEqual([next.marked, next.skipped], [[docLabel(other.docNo)], [docLabel(taken.docNo)]]);
  assert.equal((await note(taken.id)).status, "issued", "still issued after the check");
  assert.equal((await note(other.id)).status, "shipped");
  // וגם שוב ושוב
  assert.deepEqual((await hashCheck(p, [{ docNo: taken.docNo }])).marked, []);

  // מנהל עדיין מסמן אותה ביד, ואז אפשר להחזיר שוב
  assert.deepEqual(must(await api.markDelivered({ ids: [taken.id], reason: "נמסר בלי חתימה" } as never)).marked, [docLabel(taken.docNo)]);
  row = await note(taken.id);
  assert.deepEqual([row.status, row.pod_method], ["shipped", "manual"]);
  assert.equal(must(await api.getDelivery(taken.id as never)).podUndo, "manual");
  must(await api.undoSignature({ id: taken.id, reason: "טעות" } as never));
  assert.equal((await note(taken.id)).status, "issued");
});

test("POD-UNDO: the truck assignment is not restored (the note returns to the unplanned issued notes), and a legacy 'ביטול קבלה' row also stops the check", async () => {
  const p = await plant();
  must(await api.addDriverDevice({ name: "משאית 1" } as never));
  const deviceId = must(await api.dayPlanView({ day: TOMORROW } as never)).devices[0]!.id;
  const n = await issuedNote("לקוח על משאית");
  must(await api.assignTrucks({ day: TOMORROW, ids: [n.id], deviceId } as never));
  const assigned = async () => ((await raw(`select count(*)::int as n from truck_assignments where delivery_id = $1`, [n.id]))[0] as any).n as number;
  assert.equal(await assigned(), 1);
  // 14.12 (Custr's export notes, charged before the truck left): the Hashavshevet check leaves a note on a truck for today or later alone
  const onTruck = await hashCheck(p, [{ docNo: n.docNo }]);
  assert.deepEqual([onTruck.marked, onTruck.onTruck], [[], [docLabel(n.docNo)]]);
  assert.equal(await assigned(), 1, "charged, but on tomorrow's truck: it stays on the truck");
  // a manager marks it delivered: that takes it off the truck, as before
  assert.deepEqual(must(await api.markDelivered({ ids: [n.id], reason: "נמסר בלי חתימה" } as never)).marked, [docLabel(n.docNo)]);
  assert.equal(await assigned(), 0, "the mark takes the note off the truck, as before");
  must(await api.undoSignature({ id: n.id, reason: "לא יצאה" } as never));
  assert.equal(await assigned(), 0, "the take-back does not put it back on the truck");
  assert.ok(must(await api.dayPlanView({ day: TOMORROW } as never)).notes.some((x) => x.id === n.id && !x.deviceId), "it waits, unassigned, for the office to plan it again");

  // שורה ישנה (לפני POD-UNDO ההחזרה נכתבה כ־note): גם היא עוצרת את הסימון
  const old = await issuedNote("לקוח ישן");
  await raw(`insert into delivery_events (id, plant_id, delivery_id, action, detail, user_name) values ($1, $2, $3, 'note', 'ביטול קבלה: החתימה של דני הוסרה. סיבה: טעות', 'מנהלת')`, [crypto.randomUUID(), p.plantId, old.id]);
  // הערה רגילה ביומן לא עוצרת כלום
  const plain = await issuedNote("לקוח רגיל");
  await raw(`insert into delivery_events (id, plant_id, delivery_id, action, detail, user_name) values ($1, $2, $3, 'note', 'מקום האספקה שונה', 'מנהלת')`, [crypto.randomUUID(), p.plantId, plain.id]);
  const r = await hashCheck(p, [{ docNo: old.docNo }, { docNo: plain.docNo }]);
  assert.deepEqual([r.marked, r.skipped], [[docLabel(plain.docNo)], [docLabel(old.docNo)]]);
});

// WO 1003517/1, note M00290/26 (the owner 7.12.2026): the Hashavshevet check marked the note delivered (07:20, no signature), the job's closing
// movement said "תעודה חתומה נקלטה", and 36 minutes later a manager's "החזרה ל״הונפקה״" (reason "לא נמסר") put the job back at ship.
// (1) the closing movement says how the note was taken in, not "signed"; (2) the "reopen" movement's own undo does not pretend to restore:
// its snapshot is the job after the reopen and the note is not touched, so it is refused and points to the note; (3) the note is restored there.
test("POD-UNDO 1003517: an unsigned mark is not written as a signed note, the receipt undo is refused from the job's movements, and the note restores it", async () => {
  const p = await plant();
  const n = await issuedNote("ביג - בג שיווק", 750);
  assert.deepEqual((await hashCheck(p, [{ docNo: n.docNo }])).marked, [docLabel(n.docNo)]);
  const [wo] = (await note(n.id)).pod_closed_wos as string[];
  assert.ok(wo, "the mark closed the job waiting at ship");
  const moves = async () =>
    (await raw(`select id, kind, summary, actor_id, undone_at is not null as undone from movements where work_order_id = $1 order by created_at, id`, [wo])) as any[];
  const shipped = (await moves()).filter((m) => m.kind === "shipped");
  assert.equal(shipped.length, 1);
  assert.doesNotMatch(shipped[0].summary, /תעודה חתומה נקלטה/, "no signed note was taken in");
  assert.equal(shipped[0].summary, "נשלחה ללקוח · סומנה כנמסרה: סופק לפי חשבשבת");

  // the reopen is written only by a manager's click, with the manager as actor and the typed reason
  must(await api.undoSignature({ id: n.id, reason: "לא נמסר" } as never));
  const reopen = (await moves()).find((m) => m.kind === "reopen");
  assert.ok(reopen, "the reopen movement");
  assert.equal(reopen.actor_id, p.uid);
  assert.equal(reopen.summary, `ביטול קבלה · ${docLabel(n.docNo)} · לא נמסר`);
  assert.deepEqual(await woStatus([wo]), ["released"]);

  // the ביטול on that row: refused, with where to restore it; nothing changes
  const preview = must(await api.previewUndo(reopen.id as never));
  assert.match(preview.block, /ביטול קבלה לא מתבטל מכאן/);
  const undone = await api.undoMovement({ id: reopen.id, reason: "נמסר ונחתם" } as never);
  assert.ok(!undone.ok && /פותחים את התעודה/.test(undone.error), JSON.stringify(undone));
  assert.equal((await moves()).find((m) => m.id === reopen.id).undone, false);
  assert.equal((await note(n.id)).status, "issued");

  // the restore: on the note, mark it delivered again (the Hashavshevet check skips it now); the job leaves ship
  assert.deepEqual((await hashCheck(p, [{ docNo: n.docNo }])).marked, [], "the check does not mark it again by itself");
  assert.deepEqual(must(await api.markDelivered({ ids: [n.id], reason: "סופק לפי חשבשבת" } as never)).marked, [docLabel(n.docNo)]);
  assert.equal((await note(n.id)).status, "shipped");
  assert.deepEqual(await woStatus([wo]), ["done"]);
});

test("POD-UNDO P00010/26 (the owner 16.12): the admin manager takes a note back to issued; a manager without owner/admin sees no button and gets an answer that says what to do", async () => {
  const p = await plant();
  const n = await issuedNote("Custr לבדיקה");
  await hashCheck(p, [{ docNo: n.docNo }]);
  assert.equal((await note(n.id)).pod_method, "hash");
  const was = (await raw(`select role, roles from members where user_id = $1`, [p.uid]))[0] as any;

  // מנהל ייצור בלבד: השרת מסרב בהודעה שאומרת למי פונים ומה עושים (לא "מכשירי הנהגים")
  await raw(`update members set role = 'manager', roles = 'production' where user_id = $1`, [p.uid]);
  // (מנהל ייצור לא פותח את מסך התעודה בכלל; השרת עדיין צריך לסרב לקריאה ישירה, ובהודעה ברורה)
  const refused = await api.undoSignature({ id: n.id, reason: "לא נמסרה" } as never);
  assert.ok(!refused.ok, "refused");
  assert.doesNotMatch(refused.error, /מכשירי הנהגים/, "not the driver-devices message");
  assert.match(refused.error, /מנהל אדמיניסטרטיבי/);
  assert.match(refused.error, /מה עושים/);
  assert.equal((await note(n.id)).status, "shipped", "nothing changed");

  // מנהל אדמיניסטרטיבי (משלוחים), לא בעלים: רואה את הכפתור ומחזיר
  await raw(`update members set role = 'manager', roles = 'admin' where user_id = $1`, [p.uid]);
  const asAdmin = must(await api.getDelivery(n.id as never));
  assert.deepEqual([asAdmin.podUndo, asAdmin.canUndo], ["hash", true]);
  const noReason = await api.undoSignature({ id: n.id, reason: "" } as never);
  assert.ok(!noReason.ok && /כותבים למה/.test(noReason.error), JSON.stringify(noReason));
  assert.deepEqual(must(await api.undoSignature({ id: n.id, reason: "לא נמסרה עדיין" } as never)), { reopened: 1 });
  assert.equal((await note(n.id)).status, "issued");
  // והבדיקה הבאה מול חשבשבת לא מסמנת אותה שוב
  assert.deepEqual((await hashCheck(p, [{ docNo: n.docNo }])).marked, []);
  assert.equal((await note(n.id)).status, "issued");
  await raw(`update members set role = $2, roles = $3 where user_id = $1`, [p.uid, was.role, was.roles]);
});
