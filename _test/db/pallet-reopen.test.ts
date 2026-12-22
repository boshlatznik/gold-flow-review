// החזרת משטח שנסגר בתיקון ידני לממתין למשלוח + ההגנות סביבה (CTO 23.11: 1003424/15 ו־/16, הזמנה 26/00070, התיקון fix-ship-q-2211):
// 1) פעולת אדמין: רק בעלים / אדמיניסטרציה, סיבה חובה, לא כשהמשטח בתעודה, אידמפוטנטית, שורת ביקורת. 2) הסריקה אומרת "נסגר ידנית".
// 3) סגירת יתרה לא סוגרת משטח שנוצר אחרי התעודה האחרונה. 4) מוכן / זמין סופרים משטח legacy_shipped שיצא בתעודה בשני הצדדים. 5) דוח קריאה בלבד.
import assert from "node:assert/strict";
import { test } from "node:test";
import { asUser, raw, withTransaction } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { captureSnap } from "@/lib/mes/api/movements";
import { stockByOrder } from "@/lib/mes/api/stock";
import { closeShippedJobs } from "@/lib/mes/api/delivery";
import { strandedOf } from "@/lib/mes/api/hash-reconcile";
import { fixClosedReportCore, reopenPalletCore } from "@/lib/mes/api/pallet-reopen";
import { requireMember } from "@/lib/mes/api/core";
import { closedByFix, closureProof, FIX_TAG, fullSnap, lateRemainders, reopenPlan, reportRow, usableSnap } from "@/lib/mes/rules/pallet-reopen";
import { getSql } from "@/lib/db";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const TAG = "fix-ship-q-2211";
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

async function plant(role: "owner" | "admin" | "production" = "owner") {
  const uid = `pr-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "הבעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל משטחים" }));
  const other = async (r: "admin" | "production") => {
    const u = `pr-${crypto.randomUUID().slice(0, 8)}`;
    await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [u, r, `${u}@t.test`]);
    await raw(`insert into members (user_id, plant_id, display_name, role, roles) values ($1, $2, $3, 'manager', $4)`, [u, p.plantId, r === "admin" ? "אדמין" : "מנהל ייצור", r]);
    return u;
  };
  void role;
  return { uid, plantId: p.plantId, other };
}

/** פקע עם כמה משטחים בממתין למשלוח: מחזיר את הפקע, ההזמנה והמשטחים לפי הסדר */
async function palletsAtShip(qtys: number[]) {
  const jobNo = freshJobNo(880000, 9000);
  const total = qtys.reduce((a, b) => a + b, 0);
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `26/0${jobNo}`, customer: "לקוח א", itemCode: "INF-1", description: "מגש", qty: total, gross: total, dueDate: "2026-12-01" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: total, gross: total }));
  must(await api.saveRoute({ woId, centers: ["pack"] }));
  must(await api.releaseWork([woId]));
  const plantId = ((await raw(`select plant_id from work_orders where id = $1`, [woId]))[0] as { plant_id: string }).plant_id;
  const machine = (await raw(`select id from machines where plant_id = $1 and center_id = 'pack' limit 1`, [plantId]))[0] as { id: string };
  must(await api.startSetup({ woId, machineId: machine.id }));
  must(await api.startRun(woId));
  const pallets: { id: string; no: string; qty: number }[] = [];
  for (const qty of qtys) {
    const no = must(await createPallet({ woId, qty, print: false } as never)).destWoNo;
    const id = ((await raw(`select id from work_orders where wo_no = $1 and plant_id = $2`, [no, plantId]))[0] as { id: string }).id;
    pallets.push({ id, no, qty });
  }
  return { woId, orderId, plantId, jobNo, pallets };
}

/** מה שעשה תיקון ה־SQL החד־פעמי: סגור + נשלח (legacy_shipped), בתנועת fix. withSnap: צילום מצב מלא (בלעדיו '{}' כמו בתיקוני SQL) */
async function fixClose(plantId: string, woId: string, withSnap: boolean) {
  const snap = withSnap ? JSON.stringify(await captureSnap(plantId, woId)) : "{}";
  await raw(`update route_steps set status = 'done' where work_order_id = $1 and status in ('active', 'pending')`, [woId]);
  await raw(`update work_orders set status = 'done', legacy_shipped = true where id = $1`, [woId]);
  await raw(`insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot) values ($1, $2, $3, 'fix', $4, 'system', $5)`, [`${TAG}-${woId}`, plantId, woId, "תיקון: נסגר ונשלח (legacy_shipped)", snap]);
}

/** תעודה פעילה שבה המשטחים יצאו: שורה, תנועת מלאי, ושורה לכל משטח */
async function noteWith(plantId: string, orderId: string, jobNo: string, onPallets: { id: string; no: string; qty: number }[], opts: { status?: string; issuedAgo?: string; qty?: number } = {}) {
  const id = crypto.randomUUID();
  const qty = opts.qty ?? onPallets.reduce((a, p) => a + p.qty, 0);
  const lineId = crypto.randomUUID();
  await raw(`insert into deliveries (id, plant_id, doc_no, customer, status, issued_at) values ($1, $2, $3, 'לקוח א', $4, now() - $5::interval)`, [id, plantId, `26/M${String(90000 + ++seq)}`, opts.status ?? "issued", opts.issuedAgo ?? "0 minutes"]);
  await raw(`insert into delivery_lines (id, delivery_id, order_id, item_code, description, qty, order_no, job_no, details) values ($1, $2, $3, 'INF-1', 'מגש', $4, '', $5, '')`, [lineId, id, orderId, qty, jobNo]);
  await raw(`insert into delivery_stock_moves (id, plant_id, delivery_id, line_id, order_id, job_no, item_code, qty, kind, created_by_name) values ($1, $2, $3, $4, $5, $6, 'INF-1', $7, 'issue', 'test')`, [`mv-${lineId}`, plantId, id, lineId, orderId, jobNo, qty]);
  for (const p of onPallets) await raw(`insert into delivery_pallets (delivery_id, wo_id, plant_id, wo_no, order_id, qty) values ($1, $2, $3, $4, $5, $6)`, [id, p.id, plantId, p.no, orderId, p.qty]);
  return id;
}

const wo = async (id: string) => (await raw(`select status, legacy_shipped from work_orders where id = $1`, [id]))[0] as { status: string; legacy_shipped: boolean };
const activeCenters = async (id: string) => ((await raw(`select center_id from route_steps where work_order_id = $1 and status = 'active'`, [id])) as { center_id: string }[]).map((r) => r.center_id).join();
const audit = async (plantId: string) => (await raw(`select actor_id, actor_name, action, reason, before, after, input, at from delivery_actions where plant_id = $1 and action = 'pallet.reopen' order by at`, [plantId])) as { actor_id: string; actor_name: string; reason: string; before: Record<string, unknown>; after: Record<string, unknown>; input: { restoredFrom: string } }[];

test("rules: a pallet counts as fix-closed only when its last state-changing movement is a fix; no usable snapshot → the route decides", () => {
  const mv = (id: string, kind: string, at: string, snapshot = "{}", undone = false) => ({ id, kind, summary: kind, at, snapshot, undone });
  const done = { status: "done", legacyShipped: true };
  const tagged = (at = "2026-11-22") => mv(`${FIX_TAG}-w1`, "fix", at);
  assert.equal(closedByFix([mv("a", "pallet", "2026-11-01"), tagged()], done)?.id, `${FIX_TAG}-w1`, "the intended fix, identified by its tag");
  // negative: an unrelated fix (no tag, no pre-close snapshot) after the pallet closed — never eligible
  assert.equal(closedByFix([mv("a", "pallet", "2026-11-01"), mv("fix-qty-1", "fix", "2026-11-22")], done), null, "an unrelated quantity/status correction");
  // negative: a real shipment on record (even with no delivery_pallets link — legacy notes), then a later fix
  assert.equal(closedByFix([mv("s", "shipped", "2026-11-10"), tagged("2026-11-22")], done), null, "post-shipment fix");
  assert.equal(closedByFix([mv("s", "delivered", "2026-11-10"), mv("f2", "fix", "2026-11-22", JSON.stringify({ status: "released", steps: [{ id: "s", status: "active" }] }))], done), null, "even a fix that carries a pre-close snapshot");
  assert.equal(closedByFix([mv("s", "shipped", "2026-11-10", "{}", true), tagged()], done)?.id, `${FIX_TAG}-w1`, "an undone shipment does not count");
  // negative: the tagged movement's snapshot is already closed — it came after the closure and did not cause it
  assert.equal(closedByFix([mv(`${FIX_TAG}-w2`, "fix", "2026-11-22", JSON.stringify({ status: "done", steps: [{ id: "s", status: "done" }] }))], done), null);
  // positive proof without the tag: a snapshot that IS the state before the close
  const pre = JSON.stringify({ status: "released", steps: [{ id: "s", status: "active" }] });
  assert.equal(closureProof(mv("other", "fix", "x", pre)), "snapshot");
  assert.equal(closureProof(mv("other", "fix", "x", "{}")), null);
  assert.equal(closureProof(mv(`${FIX_TAG}-1`, "fix", "x", "{}")), "tag");
  assert.equal(closedByFix([tagged(), mv("c", "shipped", "2026-11-23")], done), null, "a later real shipment");
  assert.equal(closedByFix([tagged(), mv("r", "reprint", "2026-11-23")], done)?.id, `${FIX_TAG}-w1`, "a reprint changes nothing");
  assert.equal(closedByFix([{ ...tagged(), undone: true }], done), null, "an undone fix");
  assert.equal(closedByFix([tagged()], { status: "released", legacyShipped: false }), null, "not closed");
  assert.equal(usableSnap("{}"), null);
  assert.equal(usableSnap("nope"), null);
  assert.equal(usableSnap(JSON.stringify({ status: "released", steps: [{ id: "x" }] })), null, "a step without a status");
  // the real 22.11 shape: status + legacyShipped + steps with only id / centerId / status (no seq, no runs)
  const lean = JSON.stringify({ status: "released", legacyShipped: true, steps: [{ id: "s1", centerId: "pack", status: "done" }, { id: "s2", centerId: "ship", status: "active" }] });
  const parsed = usableSnap(lean)!;
  assert.deepEqual([parsed.status, parsed.legacyShipped, parsed.steps.length], ["released", true, 2]);
  assert.equal(fullSnap(parsed), false, "restored by step id, not rebuilt");
  assert.equal(reopenPlan(mv("b", "fix", "x", lean), [{ id: "s1", seq: 1, center_id: "pack", status: "done" }, { id: "s2", seq: 2, center_id: "ship", status: "done" }]).from, "snapshot");
  const steps = [{ id: "s1", seq: 1, center_id: "pack", status: "done" }, { id: "s2", seq: 2, center_id: "ship", status: "done" }];
  assert.deepEqual(reopenPlan(mv("b", "fix", "x"), steps), { from: "derived", activate: "s2", addShipSeq: null });
  assert.deepEqual(reopenPlan(mv("b", "fix", "x"), [steps[0]!]), { from: "derived", activate: null, addShipSeq: 2 });
  const snap = JSON.stringify({ status: "released", steps: [{ id: "s2", seq: 2, centerId: "ship", status: "active" }], runs: [] });
  assert.equal(reopenPlan(mv("b", "fix", "x", snap), steps).from, "snapshot");
  assert.equal(reopenPlan(mv("b", "fix", "x", JSON.stringify({ status: "done", steps: [{ id: "s2", seq: 2, centerId: "ship", status: "done" }], runs: [] })), steps).from, "derived", "a snapshot that is already closed is not 'before'");
});

test("rules: remainder close skips pallets made after the last note; with no note everything closes as before; the report row is numbers and a code", () => {
  const p = (woNo: string, createdAt: string) => ({ woId: woNo, woNo, createdAt });
  const r = lateRemainders([p("a", "2026-11-10T08:00:00Z"), p("b", "2026-11-12T08:00:00Z")], "2026-11-11T00:00:00Z");
  assert.deepEqual([r.close.map((x) => x.woNo), r.skipped.map((x) => x.woNo)], [["a"], ["b"]]);
  assert.deepEqual(lateRemainders([p("a", "2026-11-12T08:00:00Z")], null).skipped, []);
  // fail closed: an unreadable "last note" date or pallet date closes nothing and says why — never the destructive default
  const bad = lateRemainders([p("a", "2026-11-10T08:00:00Z")], "garbage");
  assert.deepEqual([bad.close.length, bad.skipped.length, bad.problem], [0, 1, "last-note-date"]);
  assert.equal(lateRemainders([], "garbage").problem, undefined, "nothing to close, nothing to report");
  const badPallet = lateRemainders([p("a", "garbage"), p("b", "2026-11-10T08:00:00Z")], "2026-11-11T00:00:00Z");
  assert.deepEqual([badPallet.close.map((x) => x.woNo), badPallet.skipped.map((x) => x.woNo), badPallet.problem], [["b"], ["a"], "pallet-date"]);
  const row = reportRow({ orderNo: "26/00070", orderCode: "", pallets: 2, ready: 1800, issued: 12250 });
  assert.deepEqual([row.available, row.hidden, row.suggest], [0, 10450, "stock-fix"]);
  assert.equal("suggestion" in row, false, "numbers and a code only: the screen words it (t())");
  assert.equal(reportRow({ orderNo: "x", orderCode: "", pallets: 1, ready: 5, issued: 5 }).suggest, "none");
});

test("reopen: owner/admin only, a reason is required, the pallet returns to waiting to ship, legacy_shipped is cleared, it scans again, and an audit row says who / why / before / after", async () => {
  const { uid, plantId, other } = await plant();
  const j = await palletsAtShip([5000, 5000, 1800]);
  const target = j.pallets[0]!;
  await fixClose(j.plantId, target.id, false);
  assert.deepEqual(await wo(target.id), { status: "done", legacy_shipped: true });
  const owner = await requireMember(uid);
  // the scan says why, instead of "not waiting to ship"
  const got = must((await api.scanPallet({ code: target.no, samePlace: false } as never)) as R<api.ScanReply>);
  assert.equal(got.kind, "fixclosed");
  assert.equal(got.kind === "fixclosed" && got.canReopen, true);
  assert.match(got.kind === "fixclosed" ? got.closedAt : "", /^\d{2}\/\d{2}\/\d{4}$/);
  // a production manager can't, in the server
  const prodId = await other("production");
  await assert.rejects(reopenPalletCore(await requireMember(prodId), { woId: target.id, reason: "טעות" }), /בתפקיד/);
  asUser(uid);
  await assert.rejects(reopenPalletCore(owner, { woId: target.id, reason: "  " }), /סיבה/);
  assert.deepEqual(await wo(target.id), { status: "done", legacy_shipped: true }, "nothing changed on a refusal");
  const res = await reopenPalletCore(owner, { woId: target.id, reason: "הוצא בטעות בתיקון 22.11, לא יצא בתעודה" });
  assert.deepEqual([res.changed, res.restoredFrom], [true, "derived"]);
  assert.deepEqual(await wo(target.id), { status: "released", legacy_shipped: false });
  assert.equal(await activeCenters(target.id), "ship");
  const rows = await audit(plantId);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.actor_id, uid);
  assert.match(rows[0]!.reason, /לא יצא בתעודה/);
  assert.equal((rows[0]!.before as { status: string }).status, "done");
  assert.equal((rows[0]!.after as { status: string; legacyShipped: boolean }).legacyShipped, false);
  // idempotent: the second call changes nothing and writes no second row
  const again = await reopenPalletCore(owner, { woId: target.id, reason: "שוב" });
  assert.deepEqual([again.changed, again.restoredFrom], [false, "already"]);
  assert.equal((await audit(plantId)).length, 1);
  // and it is scannable like any waiting pallet
  assert.equal(must((await api.scanPallet({ code: target.no, samePlace: false } as never)) as R<api.ScanReply>).kind, "added");
});

test("reopen from a real snapshot restores the state before the close; a closed pallet that is not fix-closed is refused", async () => {
  const { uid } = await plant();
  const j = await palletsAtShip([4000, 1000]);
  const [a, b] = j.pallets as [(typeof j.pallets)[0], (typeof j.pallets)[0]];
  await fixClose(j.plantId, a.id, true);
  const owner = await requireMember(uid);
  const res = await reopenPalletCore(owner, { woId: a.id, reason: "בדיקה מצילום" });
  assert.equal(res.restoredFrom, "snapshot");
  assert.equal(await activeCenters(a.id), "ship");
  // a pallet that is released (never closed) is "already"; a pallet closed by anything but a fix is refused
  await raw(`update route_steps set status = 'done' where work_order_id = $1`, [b.id]);
  await raw(`update work_orders set status = 'done' where id = $1`, [b.id]);
  await assert.rejects(reopenPalletCore(owner, { woId: b.id, reason: "ניסיון" }), /אין תנועת תיקון מזוהה/);
});

test("reopen is refused while the pallet is on a note or in a scan draft, and allowed when that note was cancelled", async () => {
  const { uid } = await plant();
  const j = await palletsAtShip([3000, 3000]);
  const [a, b] = j.pallets as [(typeof j.pallets)[0], (typeof j.pallets)[0]];
  await fixClose(j.plantId, a.id, false);
  await fixClose(j.plantId, b.id, false);
  const owner = await requireMember(uid);
  const note = await noteWith(j.plantId, j.orderId, j.jobNo, [a]);
  await assert.rejects(reopenPalletCore(owner, { woId: a.id, reason: "ניסיון" }), /מופיע בתעודה/);
  assert.deepEqual(await wo(a.id), { status: "done", legacy_shipped: true });
  await raw(`update deliveries set status = 'cancelled' where id = $1`, [note]);
  assert.equal((await reopenPalletCore(owner, { woId: a.id, reason: "התעודה בוטלה" })).changed, true);
  // a draft in the scan holds the other
  const scanId = crypto.randomUUID();
  await raw(`insert into ship_scans (id, plant_id, user_id, user_name, customer, place_key, place_label, lang, order_key) values ($1, $2, $3, 'x', 'לקוח א', 'k', 'k', 'he', $4)`, [scanId, j.plantId, uid, `k-${scanId}`]);
  await raw(`insert into ship_scan_pallets (wo_id, scan_id, plant_id) values ($1, $2, $3)`, [b.id, scanId, j.plantId]);
  await assert.rejects(reopenPalletCore(owner, { woId: b.id, reason: "ניסיון" }), /טיוטת סריקה/);
});

test("no netting change: a legacy_shipped pallet stays out of ready, and a matching stock fix (the single correction) gives available 1,800 for the 26/00070 shape — no double count", async () => {
  await plant();
  const j = await palletsAtShip([5000, 5000, 1800]);
  const [p1, p2, p3] = j.pallets as [(typeof j.pallets)[0], (typeof j.pallets)[0], (typeof j.pallets)[0]];
  const sql = await getSql();
  const stock = async () => (await stockByOrder(j.plantId, [j.orderId], sql)).get(j.orderId)!;
  // 12,250 left on notes; the two big pallets were marked shipped by the 22.11 fix (one of them also tied to a note)
  await noteWith(j.plantId, j.orderId, j.jobNo, [p1], { qty: 12250 });
  await fixClose(j.plantId, p1.id, false);
  await fixClose(j.plantId, p2.id, false);
  const before = await stock();
  assert.deepEqual([before.ready, before.taken, before.available], [1800, 12250, 0], "legacy_shipped pallets are not counted in ready, even the one on a note");
  // the stock fix of 12,250 (sf-1003424-12250 on production) is what corrects it
  await raw(`insert into stock_fixes (id, plant_id, order_id, qty, reason, by_name) values ('sf-test-12250', $1, $2, 12250, 'תיקון מלאי', 'הבעלים')`, [j.plantId, j.orderId]);
  const after = await stock();
  assert.deepEqual([after.ready, after.taken, after.available, after.limit], [14050, 12250, 1800, 1800], "ready 14,050, issued 12,250, available 1,800 — exactly once");
  assert.equal(p3.qty, 1800);
});

test("guard: closing the remainder never closes a pallet made after the order's last note, and lists it as skipped", async () => {
  await plant();
  const j = await palletsAtShip([2000, 500]);
  const [early, late] = j.pallets as [(typeof j.pallets)[0], (typeof j.pallets)[0]];
  // the note (shipped, 2 hours ago) carries the early pallet; the late one was made after it
  const note = await noteWith(j.plantId, j.orderId, j.jobNo, [early], { status: "shipped", issuedAgo: "2 hours" });
  await raw(`update pallets set created_at = now() - interval '3 hours' where dest_wo_id = $1`, [early.id]);
  const skipped = await withTransaction((sql) => closeShippedJobs(j.plantId, "u", note, sql));
  assert.deepEqual(skipped.map((p) => p.woNo), [late.no]);
  assert.equal((await wo(early.id)).status, "done", "the pallet that left closes");
  assert.equal((await wo(late.id)).status, "released", "the later pallet stays waiting");
  assert.equal(await activeCenters(late.id), "ship");
  // the same guard in the Hashavshevet reconcile's close: stock pallets made after the last note are skipped
  const k = await palletsAtShip([700, 300]);
  const [old, fresh] = k.pallets as [(typeof k.pallets)[0], (typeof k.pallets)[0]];
  await raw(`update pallets set own_qty = 0, created_at = now() - interval '5 days' where dest_wo_id = $1`, [old.id]);
  await raw(`update pallets set own_qty = 0 where dest_wo_id = $1`, [fresh.id]);
  await noteWith(k.plantId, k.orderId, k.jobNo, [], { status: "shipped", issuedAgo: "1 day", qty: 100 });
  const sql = await getSql();
  const motherId = k.woId;
  const split = await strandedOf(sql, motherId, k.orderId);
  assert.deepEqual(split.skipped.map((p) => p.woNo), [fresh.no]);
  assert.deepEqual(split.close.map((p) => p.woNo), [old.no]);
  // no note at all for the order: nothing is skipped, as before
  const m = await palletsAtShip([400]);
  await raw(`update pallets set own_qty = 0 where dest_wo_id = $1`, [m.pallets[0]!.id]);
  assert.deepEqual((await strandedOf(sql, m.woId, m.orderId)).skipped, []);
});

test("a pallet that sits whole on a delivered note closes with it, even while another pallet of the order still waits (the owner 13.12, reconcile with Hashavshevet: 106 pallets stayed open)", async () => {
  await plant();
  const j = await palletsAtShip([2000, 500, 800]);
  const [onNote, waiting, partly] = j.pallets as [(typeof j.pallets)[0], (typeof j.pallets)[0], (typeof j.pallets)[0]];
  await raw(`update pallets set created_at = now() - interval '1 hour' where dest_wo_id in ($1, $2, $3)`, [onNote.id, waiting.id, partly.id]);
  // the delivered note carries the first pallet whole and only 300 of the third; the second has no note yet
  const note = await noteWith(j.plantId, j.orderId, j.jobNo, [onNote, { ...partly, qty: 300 }], { status: "shipped" });
  const skipped = await withTransaction((sql) => closeShippedJobs(j.plantId, "u", note, sql));
  assert.deepEqual(skipped, []);
  assert.equal((await wo(onNote.id)).status, "done", "the pallet that left closes");
  assert.equal(await activeCenters(onNote.id), "");
  const moves = (await raw(`select summary from movements where work_order_id = $1 and kind = 'shipped'`, [onNote.id])) as { summary: string }[];
  assert.equal(moves.length, 1);
  assert.match(moves[0]!.summary, /נשלחה ללקוח/);
  assert.equal((await wo(waiting.id)).status, "released", "the pallet with no note keeps waiting");
  assert.equal(await activeCenters(waiting.id), "ship");
  assert.equal((await wo(partly.id)).status, "released", "a pallet only partly on the note keeps waiting");
  assert.equal(await activeCenters(partly.id), "ship");
});

test("a note delivered in part closes none of its pallets before the whole order is out: which pallet's goods came back is not known", async () => {
  await plant();
  const j = await palletsAtShip([2000, 500]);
  const [onNote, waiting] = j.pallets as [(typeof j.pallets)[0], (typeof j.pallets)[0]];
  await raw(`update pallets set created_at = now() - interval '1 hour' where dest_wo_id in ($1, $2)`, [onNote.id, waiting.id]);
  const note = await noteWith(j.plantId, j.orderId, j.jobNo, [onNote], { status: "shipped" });
  await raw(`update delivery_lines set delivered_at = now(), delivered_qty = 1500 where delivery_id = $1`, [note]);
  await withTransaction((sql) => closeShippedJobs(j.plantId, "u", note, sql));
  assert.equal((await wo(onNote.id)).status, "released");
  assert.equal(await activeCenters(onNote.id), "ship");
  assert.equal((await wo(waiting.id)).status, "released");
});

test("report: orders the fix touched whose ready does not match what was issued are listed (read only; numbers and a code); once a stock fix covers it the order has no row", async () => {
  const { uid } = await plant();
  const j = await palletsAtShip([5000, 5000, 1800]);
  const [p1, p2] = j.pallets as [(typeof j.pallets)[0], (typeof j.pallets)[0]];
  // 12,000 went out on older office notes that never tied pallets (before 16.11); the two big pallets were then marked shipped by the fix
  await noteWith(j.plantId, j.orderId, j.jobNo, [], { qty: 12000 });
  await fixClose(j.plantId, p1.id, false);
  await fixClose(j.plantId, p2.id, false);
  const sql = await getSql();
  const rows = await fixClosedReportCore(sql, j.plantId, TAG);
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0]!.pallets, rows[0]!.ready, rows[0]!.issued, rows[0]!.available, rows[0]!.hidden, rows[0]!.suggest], [2, 1800, 12000, 0, 10200, "stock-fix"]);
  assert.deepEqual(rows[0]!.palletNos.sort(), [p1.no, p2.no].sort());
  assert.deepEqual(await fixClosedReportCore(sql, j.plantId, "other-fix"), []);
  assert.deepEqual(await wo(p1.id), { status: "done", legacy_shipped: true }, "the report changes nothing");
  // the stock fix that covers it (as on production for 26/00070) takes the order off the report: the amount follows the real, un-netted stock
  await raw(`insert into stock_fixes (id, plant_id, order_id, qty, reason, by_name) values ('sf-test-rep', $1, $2, 12000, 'תיקון מלאי', 'הבעלים')`, [j.plantId, j.orderId]);
  assert.deepEqual(await fixClosedReportCore(sql, j.plantId, TAG), []);
  // and so does reopening the pallets (without the fix)
  await raw(`update stock_fixes set undone_at = now() where id = 'sf-test-rep'`);
  assert.equal((await fixClosedReportCore(sql, j.plantId, TAG)).length, 1);
  const owner = await requireMember(uid);
  await reopenPalletCore(owner, { woId: p1.id, reason: "החזרה" });
  await reopenPalletCore(owner, { woId: p2.id, reason: "החזרה" });
  assert.deepEqual(await fixClosedReportCore(sql, j.plantId, TAG), []);
});

test("reopen from the real 22.11 snapshot shape restores step statuses by id and legacy_shipped FROM the snapshot (a pallet that was legacy_shipped before stays so); a second call is a no-op; a plain closed pallet is refused with the usual scan text", async () => {
  const { uid } = await plant();
  const j = await palletsAtShip([2500, 700]);
  const [a, b] = j.pallets as [(typeof j.pallets)[0], (typeof j.pallets)[0]];
  const stepsOf = async (id: string) => (await raw(`select id, center_id, status from route_steps where work_order_id = $1 order by seq`, [id])) as { id: string; center_id: string; status: string }[];
  const owner = await requireMember(uid);
  // a: the snapshot says legacyShipped true (the pallet was marked before the fix, like 167405); b: it was not
  for (const [p, legacy] of [[a, true], [b, false]] as const) {
    const before = await stepsOf(p.id);
    const snapshot = JSON.stringify({ status: "released", legacyShipped: legacy, steps: before.map((s) => ({ id: s.id, centerId: s.center_id, status: s.status })) });
    await raw(`update route_steps set status = 'done' where work_order_id = $1`, [p.id]);
    await raw(`update work_orders set status = 'done', legacy_shipped = true where id = $1`, [p.id]);
    await raw(`insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot) values ($1, $2, $3, 'fix', 'תיקון 22.11', 'system', $4)`, [`${TAG}-${p.id}`, j.plantId, p.id, snapshot]);
    const res = await reopenPalletCore(owner, { woId: p.id, reason: "מהצילום האמיתי" });
    assert.equal(res.restoredFrom, "snapshot");
    assert.deepEqual(await wo(p.id), { status: "released", legacy_shipped: legacy });
    assert.deepEqual((await stepsOf(p.id)).map((s) => s.status), before.map((s) => s.status), "each step back to its own status, by id");
    assert.equal(await activeCenters(p.id), "ship");
    assert.equal((await reopenPalletCore(owner, { woId: p.id, reason: "שוב" })).changed, false, "a second call: nothing, also with legacy_shipped true");
  }
  // a pallet closed in some other way is not offered: the scan keeps its old text
  await raw(`update route_steps set status = 'done' where work_order_id = $1`, [b.id]);
  await raw(`update work_orders set status = 'done' where id = $1`, [b.id]);
  await raw(`insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot) values ('x-ship-b', $1, $2, 'shipped', 'נשלחה', 'u', '{}')`, [j.plantId, b.id]);
  const r = (await api.scanPallet({ code: b.no, samePlace: false } as never)) as R<api.ScanReply>;
  assert.equal(r.ok, false);
  assert.match(r.ok ? "" : r.error, /לא בממתין למשלוח/);
});

test("reopen refuses a pallet with a historic shipment on record (no delivery_pallets link) followed by an unrelated fix, an unrelated fix with no tag or snapshot, and a fix that was not the closure", async () => {
  const { uid } = await plant();
  const j = await palletsAtShip([900, 800, 700]);
  const [a, b, c] = j.pallets as [(typeof j.pallets)[0], (typeof j.pallets)[0], (typeof j.pallets)[0]];
  const owner = await requireMember(uid);
  const close = async (p: { id: string }) => {
    await raw(`update route_steps set status = 'done' where work_order_id = $1`, [p.id]);
    await raw(`update work_orders set status = 'done', legacy_shipped = true where id = $1`, [p.id]);
  };
  // a: shipped on a legacy note (movement 'shipped', no delivery_pallets row), then an unrelated tagged-looking-but-late fix
  await close(a);
  await raw(`insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot, created_at) values ('ship-a', $1, $2, 'shipped', 'נשלחה', 'u', '{}', now() - interval '3 days')`, [j.plantId, a.id]);
  await raw(`insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot) values ($1, $2, $3, 'fix', 'תיקון כמות', 'system', '{}')`, [`${TAG}-${a.id}`, j.plantId, a.id]);
  await assert.rejects(reopenPalletCore(owner, { woId: a.id, reason: "ניסיון" }), /אין תנועת תיקון מזוהה/);
  // b: an unrelated fix with no tag and no snapshot
  await close(b);
  await raw(`insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot) values ('qty-fix-b', $1, $2, 'fix', 'תיקון כמות', 'system', '{}')`, [j.plantId, b.id]);
  await assert.rejects(reopenPalletCore(owner, { woId: b.id, reason: "ניסיון" }), /אין תנועת תיקון מזוהה/);
  assert.deepEqual(await wo(b.id), { status: "done", legacy_shipped: true });
  // the scan does not offer it either
  const r = (await api.scanPallet({ code: b.no, samePlace: false } as never)) as R<api.ScanReply>;
  assert.equal(r.ok, false);
  // c: the tagged movement exists but its snapshot is already "done" — it came after the closure
  await close(c);
  await raw(`insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot) values ($1, $2, $3, 'fix', 'x', 'system', $4)`, [`${TAG}-${c.id}`, j.plantId, c.id, JSON.stringify({ status: "done", steps: [{ id: "s", status: "done" }] })]);
  await assert.rejects(reopenPalletCore(owner, { woId: c.id, reason: "ניסיון" }), /אין תנועת תיקון מזוהה/);
});

test("a pallet restored with legacy_shipped = true (like 167405) scans into a draft note: it is not refused with 'the order's quantity has already left on a note'", async () => {
  const { uid } = await plant();
  const j = await palletsAtShip([2500, 700]);
  const [a] = j.pallets as [(typeof j.pallets)[0]];
  const owner = await requireMember(uid);
  const steps = (await raw(`select id, center_id, status from route_steps where work_order_id = $1 order by seq`, [a.id])) as { id: string; center_id: string; status: string }[];
  // the real 22.11 shape: the snapshot says the pallet was already legacy_shipped before the fix closed it
  const snapshot = JSON.stringify({ status: "released", legacyShipped: true, steps: steps.map((s) => ({ id: s.id, centerId: s.center_id, status: s.status })) });
  await raw(`update route_steps set status = 'done' where work_order_id = $1`, [a.id]);
  await raw(`update work_orders set status = 'done', legacy_shipped = true where id = $1`, [a.id]);
  await raw(`insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot) values ($1, $2, $3, 'fix', 'תיקון 22.11', 'system', $4)`, [`${TAG}-${a.id}`, j.plantId, a.id, snapshot]);
  const res = await reopenPalletCore(owner, { woId: a.id, reason: "כמו 167405" });
  assert.equal(res.restoredFrom, "snapshot");
  assert.deepEqual(await wo(a.id), { status: "released", legacy_shipped: true }, "restored from the snapshot: still legacy_shipped");
  const scanned = (await api.scanPallet({ code: a.no, samePlace: false } as never)) as R<api.ScanReply>;
  assert.equal(scanned.ok, true, scanned.ok ? "" : scanned.error);
  assert.equal(scanned.ok && scanned.data.kind, "added");
});
