// "נא בדיקתך שלא יתאפסו נתונים מהמערכת הישנה לחדשה - אלא אם יש פער או באג שנדרש בדיקה. החל מהיום המערכת החדשה עצמאית" (בעלים 3.11.2026):
// הסוכן ממשיך לפנות, ושום דבר מהישנה לא דורס כאן. נכנסת רק פקע שמנהל ביקש במפורש; "הזמנות נפתחות רק ב GOLD FLOW", אז גם קובץ חדש בתיקייה של הישנה לא נכנס.
import * as legacyApi from "./legacy-api.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { revertToLegacy } from "./legacy-api.ts";
import { previewTrialWipe, runTrialWipe } from "@/lib/mes/api/trial-wipe";
import { applyBatch, handleLegacySync, type LegacyBatch } from "@/modules/legacy/server/sync.server";
import { LEGACY_STANDALONE } from "@/lib/mes/legacy/mapping";
import { diagnoseJob } from "@/lib/mes/legacy/reconcile.server";
import { legacyDisconnected } from "@/lib/mes/rules/legacy-moves";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
function fails<T>(r: R<T>, re: RegExp): void {
  assert.equal(r.ok, false, "expected failure, got ok");
  assert.match((r as { error: string }).error, re);
}

const oldJob = (poid: string, qty: number) => ({
  POUID: `pu-${poid}`,
  POID: poid,
  CatalogID: "BOX1",
  RequestedQty: qty,
  Status: "Created",
  Created: "2026-10-01T10:00:00",
  AvailTime: "2026-10-01T10:00:00",
  UserID: "tom",
  RequestedDate: "2026-12-01T00:00:00",
  CustomerName: "לקוח בדיקה",
});

const oldRow = (poid: string, extra: Record<string, unknown> = {}) => ({
  File: `${poid}.xml`,
  Modified: "2026-11-02T09:00:00",
  POID: poid,
  CatalogID: "BOX1",
  RequestedQty: "700",
  OriginalRequestedQty: "700",
  RequestedDate: "30/11/2026",
  CustomerName: "לקוח בדיקה",
  CustomerOrderNumber: "PO-1",
  POType: "A",
  ...extra,
});

const batch = (runId: string, extra: Partial<LegacyBatch>): LegacyBatch => ({ runId, first: true, last: true, users: [], catalog: [], pos: [], ...extra });

async function setup() {
  const uid = `st-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: `מפעל עצמאי ${uid}` }));
  const { token } = must(await legacyApi.createLegacyToken());
  const tail = Math.floor(Math.random() * 90000) + 10000;
  const no = { job: `2${tail}`, other: `3${tail}`, row: `4${tail}`, deleted: `5${tail}`, fresh: `6${tail}` };
  // הייבוא שכבר היה: שתי פקעות ושתי שורות במסך הפתיחה
  await applyBatch(
    p.plantId,
    "live",
    batch("import", {
      users: [{ UserUID: "u1", UserID: "tom", Description: "the owner" }],
      catalog: [{ CatalogUID: "c1", CatalogID: "BOX1", Description: "קופסה", Created: "2020-01-01T00:00:00" }],
      pos: [oldJob(no.job, 1000), oldJob(no.other, 1000)] as LegacyBatch["pos"],
      pending: [oldRow(no.row), oldRow(no.deleted)],
    }),
  );
  await raw(`update legacy_sync set mode = $2 where plant_id = $1`, [p.plantId, LEGACY_STANDALONE]);
  const job = async (poid: string) => (await raw(`select w.id, w.qty, w.status, w.legacy_sync, o.due_date::text as due from work_orders w join orders o on o.id = w.order_id where w.plant_id = $1 and w.legacy_no = $2`, [p.plantId, poid]))[0] as any;
  const row = async (poid: string) => (await raw(`select qty_for_wo, station_notes, customer from orders where id = $1`, [`lgo-${p.plantId}-${poid}`]))[0] as any;
  const post = async (action: string, body: unknown) =>
    (await (await handleLegacySync(new Request(`http://t/api/legacy-sync/${action}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) }), action)).json()) as any;
  return { plantId: p.plantId, uid, token, no, job, row, post };
}

test("the agent's run changes nothing here (owner 3.11): a job that still follows the old system, an open row, items, workers and dies stay; a full run closes nothing; a new file in the old folder adds nothing (\"הזמנות נפתחות רק ב GOLD FLOW\")", async () => {
  const s = await setup();
  const before = await s.job(s.no.job);
  assert.equal(before.legacy_sync, true, "nobody worked on it here");
  const count = async (table: string) => Number(((await raw(`select count(*)::int as n from ${table} where plant_id = $1`, [s.plantId]))[0] as any).n);
  const counts = async () => ({ items: await count("items"), past: await count("past_users"), members: await count("members"), dies: await count("dies"), uses: await count("die_legacy_uses"), orders: await count("orders") });
  const base = await counts();
  const oldOpenScreen = async () => (await raw(`select poid from legacy_screens where plant_id = $1 and screen = 'open' order by poid`, [s.plantId])).map((r: any) => r.poid);
  const openBefore = await oldOpenScreen();
  assert.equal(openBefore.length, 2, "what the import saw");

  await applyBatch(
    s.plantId,
    LEGACY_STANDALONE,
    batch("full", {
      full: true,
      users: [{ UserUID: "u9", UserID: "ghost", Description: "Ghost" }],
      catalog: [{ CatalogUID: "c9", CatalogID: "NEWCODE", Description: "מק״ט חדש", Created: "2026-11-01T00:00:00" }],
      // הפקע השנייה לא נשלחה: בריצה מלאה בכתיבה היא הייתה נסגרת
      pos: [oldJob(s.no.job, 2000)] as LegacyBatch["pos"],
      pending: [oldRow(s.no.row, { RequestedQty: "900", Modified: "2026-11-03T09:00:00" }), oldRow(s.no.deleted), oldRow(s.no.fresh, { RequestedQty: "300" })],
      dies: [{ Dot: "DOT777111", Jobs: 3, FirstUsed: "2020-01-01", LastUsed: "2026-01-01", LastCustomer: "לקוח", Sheets: 100, Strip: "כן", Location: "מדף 1" }],
      dieUses: [{ Dot: "DOT777111", POID: s.no.job, CustomerName: "לקוח", CatalogID: "BOX1", UsedAt: "2026-01-01", Qty: 100 }],
      dieUsesReset: true,
    }),
  );

  const after = await s.job(s.no.job);
  assert.deepEqual([Number(after.qty), after.status, after.legacy_sync], [1000, before.status, true], "the job stays as it is here");
  const other = await s.job(s.no.other);
  assert.notEqual(other.status, "done", "a job the run didn't send isn't closed");
  assert.deepEqual(await counts(), base, "no item, worker, die or order came from the old system");
  assert.equal(Number((await s.row(s.no.row)).qty_for_wo), 700, "a row already here keeps what it has");
  assert.equal(await s.row(s.no.fresh), undefined, "orders open only here: a file in the old folder is not a new row");
  assert.deepEqual(await oldOpenScreen(), openBefore, "the compare's old column stays as it was");
  assert.equal(must(await legacyApi.getLegacySync()).report?.pending, undefined, "the panel doesn't report files that aren't read");

  // מה שנכתב על שורה כאן נשאר, גם כשהקובץ בישנה השתנה
  await raw(`update orders set station_notes = $2, qty_for_wo = 650 where id = $1`, [`lgo-${s.plantId}-${s.no.row}`, JSON.stringify([{ centerId: "print", text: "נכתב כאן" }])]);
  // שורה שנמחקה כאן לא חוזרת
  await raw(`delete from orders where id = $1`, [`lgo-${s.plantId}-${s.no.deleted}`]);
  await applyBatch(s.plantId, LEGACY_STANDALONE, batch("next", { pending: [oldRow(s.no.row, { RequestedQty: "950", Modified: "2026-11-03T10:00:00" }), oldRow(s.no.deleted, { Modified: "2026-11-03T10:00:00" }), oldRow(s.no.fresh)] }));
  const kept = await s.row(s.no.row);
  assert.deepEqual([Number(kept.qty_for_wo), JSON.parse(kept.station_notes)[0].text], [650, "נכתב כאן"]);
  assert.equal(await s.row(s.no.deleted), undefined, "deleted here, and it stays deleted");
  assert.equal(await s.row(s.no.fresh), undefined, "and the same file a minute later still adds nothing");

  // התיקייה התרוקנה: השורות שכבר כאן נשארות
  await applyBatch(s.plantId, LEGACY_STANDALONE, batch("empty", { pending: [] }));
  assert.ok(await s.row(s.no.row), "the rows don't depend on the old folder any more");
  assert.deepEqual(await oldOpenScreen(), openBefore);
  assert.equal(must(await legacyApi.getLegacySync()).mode, LEGACY_STANDALONE);
});

test("a gap to check (owner 3.11: \"אלא אם יש פער או באג שנדרש בדיקה\"): a job a manager asks for comes from the old system, alone; the agent gets no reset", async () => {
  const s = await setup();
  await raw(`update legacy_sync set reset_id = 'old-reset', reset_cutoff = '2022-01-01' where plant_id = $1`, [s.plantId]);
  const wo = await s.job(s.no.job);
  must(await legacyApi.legacyReconcile({ kind: "fetch", woId: wo.id, orderId: "", poids: [s.no.job], note: "" }));
  const hello = await s.post("hello", { computer: "T" });
  assert.deepEqual([hello.mode, hello.refresh, hello.reset], [LEGACY_STANDALONE, [s.no.job], null]);

  const res = await s.post("batch", batch("asked", { pos: [oldJob(s.no.job, 2000), oldJob(s.no.other, 2000)] as LegacyBatch["pos"] }));
  assert.equal(res.mode, LEGACY_STANDALONE);
  assert.equal(Number((await s.job(s.no.job)).qty), 2000, "the job that was asked for");
  assert.equal(Number((await s.job(s.no.other)).qty), 1000, "and only it");
  assert.deepEqual((await s.post("hello", { computer: "T" })).refresh, [], "answered");
});

test("the buttons that bring the old system over what's here are closed (owner 3.11): no way back to writing, no wipe, a job with work here doesn't go back, a job on the floor isn't deleted", async () => {
  const s = await setup();
  fails(await legacyApi.setLegacyMode({ mode: "live" }), /עצמאית/);
  fails(await legacyApi.setLegacyMode({ mode: "off" }), /עצמאית/);
  must(await legacyApi.createLegacyToken());
  assert.equal(must(await legacyApi.getLegacySync()).mode, LEGACY_STANDALONE, "a new key doesn't change the state");

  const jobs = ((await raw(`select count(*)::int as n from work_orders where plant_id = $1`, [s.plantId]))[0] as any).n;
  const orders = ((await raw(`select count(*)::int as n from orders where plant_id = $1`, [s.plantId]))[0] as any).n;
  fails(await legacyApi.runLegacyReset({ confirm: Number(jobs) }), /עצמאית/);
  const wipe = must(await previewTrialWipe())[0]!.count;
  fails(await runTrialWipe({ confirm: wipe }), /עצמאית/);
  assert.equal(((await raw(`select count(*)::int as n from orders where plant_id = $1`, [s.plantId]))[0] as any).n, orders, "nothing was deleted");

  // עבודה כאן: לא חוזרת להיות כמו בישנה
  const worked = await s.job(s.no.job);
  await raw(`update work_orders set legacy_sync = false where id = $1`, [worked.id]);
  await raw(`insert into box_labels (id, plant_id, work_order_id, batch_id, box_no, box_count, qty, units_per_box, center_id, code, operator_name) values ($1, $2, $3, 'b', 1, 1, 10, 10, 'glue', $4, 'עובד')`, [`bl-${s.uid}`, s.plantId, worked.id, `BX-${s.uid}`]);
  assert.equal((await diagnoseJob(s.plantId, { woId: worked.id })).actions.some((a) => a.kind === "follow_old"), false, "not offered");
  fails(await legacyApi.legacyReconcile({ kind: "follow_old", woId: worked.id, orderId: "", poids: [], note: "" }), /תוויות מיכל/);
  fails(await revertToLegacy({ kind: "resync", woId: worked.id }), /תוויות מיכל/);
  assert.equal((await s.job(s.no.job)).legacy_sync, false);

  // בלי עבודה כאן, ויש פער לבדוק: אפשר
  const idle = await s.job(s.no.other);
  await raw(`update work_orders set legacy_sync = false where id = $1`, [idle.id]);
  assert.equal((await diagnoseJob(s.plantId, { woId: idle.id })).actions.some((a) => a.kind === "follow_old"), true);
  must(await legacyApi.legacyReconcile({ kind: "follow_old", woId: idle.id, orderId: "", poids: [], note: "" }));
  assert.equal((await s.job(s.no.other)).legacy_sync, true);

  // פקע שנפתחה כאן (הזמנות נפתחות רק כאן): עבודה רגילה, לא שארית. גם טיוטה לא נמחקת ממסך ההשוואה, ביחד עם שורת ההזמנה. במסך השחרור יש לה מחיקה עם אזהרה
  const no = String(700000 + Math.floor(Math.random() * 99999));
  const { id: orderId } = must(await api.createOrder({ jobNo: no, orderNo: `PO-${no}`, customer: "לקוח בדיקה", itemCode: "BOX1", description: "קופסה", qty: 100, gross: 100, dueDate: "2026-12-01" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 100, gross: 100 }));
  assert.equal((await diagnoseJob(s.plantId, { woId })).actions.some((a) => a.kind === "delete_new"), false, "a draft");
  fails(await legacyApi.legacyReconcile({ kind: "delete_new", woId, orderId: "", poids: [], note: "" }), /עצמאית/);
  assert.ok((await raw(`select id from orders where id = $1`, [orderId]))[0], "the order line stays");
  must(await api.saveRoute({ woId, centers: ["glue", "pack"] }));
  must(await api.releaseWork([woId]));
  assert.equal((await diagnoseJob(s.plantId, { woId })).actions.some((a) => a.kind === "delete_new"), false, "on the floor");
  fails(await legacyApi.legacyReconcile({ kind: "delete_new", woId, orderId: "", poids: [], note: "" }), /עצמאית/);
  assert.ok((await raw(`select id from work_orders where id = $1`, [woId]))[0]);

  assert.equal(legacyDisconnected(LEGACY_STANDALONE, true), true, "undoing an old transfer here no longer waits for the old system");
});

test("a job a manager asks for, the way the agent really sends it: workers in the first post, the job in the last one with the file list beside it. The job comes in, the file doesn't", async () => {
  const s = await setup();
  must(await legacyApi.legacyReconcile({ kind: "fetch", woId: (await s.job(s.no.job)).id, orderId: "", poids: [s.no.job], note: "" }));
  assert.deepEqual((await s.post("hello", { computer: "T" })).refresh, [s.no.job]);

  await s.post("batch", { runId: "real", first: true, last: false, users: [{ UserUID: "u9", UserID: "ghost", Description: "Ghost" }], catalog: [], pos: [] });
  const last = await s.post("batch", { runId: "real", first: false, last: true, users: [], catalog: [], pos: [oldJob(s.no.job, 2000), oldJob(s.no.other, 2000)], pending: [oldRow(s.no.fresh)] });

  assert.equal(last.report.batches, 2, "the same run");
  assert.equal(Number((await s.job(s.no.job)).qty), 2000, "the job that was asked for");
  assert.equal(Number((await s.job(s.no.other)).qty), 1000, "and only it");
  assert.equal(await s.row(s.no.fresh), undefined, "the file beside it doesn't come in");
  assert.deepEqual((await s.post("hello", { computer: "T" })).refresh, [], "answered");
});

test("the compare with its old column frozen (review 3.11): a row opened here shows its job, nothing promises what can't arrive, and a row doesn't leave because of the old folder", async () => {
  const s = await setup();
  const rowId = `lgo-${s.plantId}-${s.no.row}`;
  const kinds = (d: { actions: { kind: string }[] }) => d.actions.map((a) => a.kind);

  // שורה מהרשימה הקפואה שנפתחה כאן: הפקע באותו מספר, בלי מספר ישן. הבדיקה מראה אותה, ולא "לא נמצאה"
  const { id: woId } = must(await api.advanceOrder({ orderId: rowId, qty: 700, gross: 700 }));
  const opened = await diagnoseJob(s.plantId, { poids: [s.no.row] });
  assert.match(opened.now?.status ?? "", /בשחרור/, "it was found");
  assert.equal(kinds(opened).includes("fetch"), false, "the old system never opened it, and nothing would come");
  assert.equal(kinds(opened).includes("delete_new"), false);
  assert.match(opened.actions.find((a) => a.kind === "reopen")!.effect, /הטיוטה יורדת, והשורה חוזרת למסך הפתיחה/);
  must(await legacyApi.legacyReconcile({ kind: "reopen", woId, orderId: "", poids: [s.no.row], note: "" }));
  assert.ok(must(await api.listOpenOrders()).some((r) => r.id === rowId), "back on the open screen");

  // בוטלה: יורדת גם מהעמודה של החדשה, והבדיקה אומרת שבוטלה
  must(await api.deleteOpenOrders({ ids: [rowId], reason: "בדיקה" }));
  const view = must(await legacyApi.legacyScreenCompare());
  assert.equal(view.open.find((r) => r.oldNo === s.no.row)?.match, false, "a cancelled row isn't 'matching'");
  const cancelled = await diagnoseJob(s.plantId, { poids: [s.no.row] });
  assert.equal(cancelled.now?.status, "השורה בוטלה: בדיקה");
  assert.deepEqual(cancelled.now?.where, [], "it isn't on the open screen");
  assert.deepEqual(kinds(cancelled), ["keep"]);

  // מספר שרק קובץ הזמנה מכיר, והשורה שלו נמחקה כאן: אין מה לבקש
  await raw(`delete from orders where id = $1`, [`lgo-${s.plantId}-${s.no.deleted}`]);
  assert.deepEqual(kinds(await diagnoseJob(s.plantId, { poids: [s.no.deleted] })), ["keep"]);

  // שורה שלא ברשימה של הישנה: לא יורדת לפי התיקייה. אפשר לבקש, ואם אין פקע בישנה היא נשארת
  await raw(`insert into orders (id, plant_id, job_no, order_no, customer, item_code, description, qty_ordered, qty_for_wo, gross_qty, due_date, created_by, spec) values ($1, $2, $3, 'PO-9', 'לקוח בדיקה', 'BOX1', 'קופסה', 100, 100, 100, '2026-12-01', $4, '{}')`, [`lgo-${s.plantId}-${s.no.fresh}`, s.plantId, s.no.fresh, s.uid]);
  const freshId = `lgo-${s.plantId}-${s.no.fresh}`;
  const free = await diagnoseJob(s.plantId, { poids: [s.no.fresh], orderId: freshId });
  assert.deepEqual(kinds(free), ["fetch", "keep"]);
  fails(await legacyApi.legacyReconcile({ kind: "drop_open", woId: "", orderId: freshId, poids: [s.no.fresh], note: "" }), /עצמאית/);
  assert.ok((await raw(`select id from orders where id = $1`, [freshId]))[0], "the row stays");
});

test("the compare doesn't bring back or hide what's real (review 3.11): the running job comes before a cancelled copy, which can't return; a released combination shows itself; a waiting row isn't deleted by 'create again'", async () => {
  const s = await setup();
  const rowId = `lgo-${s.plantId}-${s.no.row}`;
  const otherId = `lgo-${s.plantId}-${s.no.deleted}`;

  // שורה שנפתחה כאן, ועותק מבוטל שנשאר עם המספר הישן (193252 ו־1003314, מיגרציה 0146)
  const { id: real } = must(await api.advanceOrder({ orderId: rowId, qty: 700, gross: 700 }));
  const copy = crypto.randomUUID();
  await raw(`insert into work_orders (id, plant_id, wo_no, order_id, qty, gross_qty, job_type, linked, status, created_by, legacy_no, legacy_sync) values ($1, $2, $3, $4, 700, 700, 'רגיל', '', 'cancelled', $5, $6, false)`, [copy, s.plantId, `9${s.no.row}`, rowId, s.uid, s.no.row]);
  const found = await diagnoseJob(s.plantId, { poids: [s.no.row] });
  assert.match(found.now?.status ?? "", /בשחרור/, "the job that runs, not the copy");
  assert.equal(found.actions.some((a) => a.kind === "follow_old"), false);
  const onCopy = await diagnoseJob(s.plantId, { woId: copy });
  assert.equal(onCopy.actions.some((a) => a.kind === "follow_old"), false, "a copy cancelled here isn't offered back");
  fails(await legacyApi.legacyReconcile({ kind: "follow_old", woId: copy, orderId: "", poids: [], note: "" }), /בוטלה כאן/);
  fails(await revertToLegacy({ kind: "resync", woId: copy }), /בוטלה כאן/);
  assert.equal(((await raw(`select status from work_orders where id = $1`, [copy]))[0] as any).status, "cancelled");
  await raw(`delete from work_orders where id = any($1)`, [[copy, real]]);

  // שורות שאוחדו כאן ויצאו לרצפה: הבדיקה מראה את האיחוד, לא ילד שמחכה לפיצול
  const merged = must(await api.mergeOrders({ name: "", parts: [{ orderId: rowId, qty: 700, ups: 1 }, { orderId: otherId, qty: 700, ups: 1 }] }));
  await raw(`update work_orders set status = 'released' where id = $1`, [merged.id]);
  for (const poid of [s.no.row, s.no.deleted]) {
    const part = await diagnoseJob(s.plantId, { poids: [poid] });
    assert.equal(part.now?.woNo, merged.code, poid);
    assert.match(part.now?.combo ?? "", /איחוד/);
  }
  await raw(`update work_orders set status = 'draft' where id = $1`, [merged.id]);
  must(await api.dissolveCombo(merged.id));

  // "ליצור מחדש": שורה שממתינה לא נמחקת לפני שמשהו הגיע. שורה שבוטלה — כן
  const no = `7${s.no.row}`;
  await raw(`insert into orders (id, plant_id, job_no, order_no, customer, item_code, description, qty_ordered, qty_for_wo, gross_qty, due_date, created_by, spec) values ($1, $2, $3, 'PO-7', 'לקוח בדיקה', 'BOX1', 'קופסה', 100, 100, 100, '2026-12-01', $4, '{}')`, [`row-${no}`, s.plantId, no, s.uid]);
  fails(await legacyApi.legacyReconcile({ kind: "reimport", woId: "", orderId: "", poids: [no], note: "" }), /עצמאית/);
  assert.ok((await raw(`select id from orders where id = $1`, [`row-${no}`]))[0], "the row stays");
  await raw(`update orders set cancelled_at = now() where id = $1`, [`row-${no}`]);
  must(await legacyApi.legacyReconcile({ kind: "reimport", woId: "", orderId: "", poids: [no], note: "" }));
  assert.equal((await raw(`select id from orders where id = $1`, [`row-${no}`]))[0], undefined);

  // בקשה שלא נענתה תוך יום לא נשארת דרוכה. אתמול פחות שעה עוד כן
  assert.deepEqual((await s.post("hello", { computer: "T" })).refresh, [no], "asked just now");
  await raw(`update legacy_refresh set requested_at = now() - interval '25 hours' where plant_id = $1 and poid = $2`, [s.plantId, no]);
  assert.deepEqual((await s.post("hello", { computer: "T" })).refresh, [], "expired");
  assert.equal(((await raw(`select count(*)::int as n from legacy_refresh where plant_id = $1`, [s.plantId]))[0] as any).n, 0);

  // שורה בארכיון לא "במסך הפתיחה"
  await raw(`update orders set archived_at = now() where id = $1`, [rowId]);
  const archived = await diagnoseJob(s.plantId, { poids: [s.no.row] });
  assert.equal(archived.now?.status, "השורה בארכיון");
  assert.deepEqual(archived.now?.where, []);
});

test("while the sync is still on, nothing changed: a live batch keeps writing as before", async () => {
  const s = await setup();
  await raw(`update legacy_sync set mode = 'live' where plant_id = $1`, [s.plantId]);
  await applyBatch(s.plantId, "live", batch("live", { pos: [oldJob(s.no.job, 2000)] as LegacyBatch["pos"], pending: [oldRow(s.no.row, { RequestedQty: "900" })] }));
  assert.equal(Number((await s.job(s.no.job)).qty), 2000);
  assert.equal(Number((await s.row(s.no.row)).qty_for_wo), 900);
});
