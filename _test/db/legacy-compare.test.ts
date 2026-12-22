// השוואה מול הישנה בכל התחנות (בעלים 1.11.2026: "תתחיל בהשוואת הפקעות בכל מקום"). מה שהסבב החי מצא:
// פער כמות שקרי: בישנה נשמרים גיליונות עד הריצה הלילית, ובחדשה יחידות אחרי השטאנץ (189980: 7,500 מול 157,500 "גיליונות");
// פקעות שהותאמו מול חשבשבת נראו כמו עריכה רגילה, ו"להחזיר את כולן" היה מבטל את ההתאמה שאושרה; "להחזיר" לא ביקש את הפקע מהישנה, והיא נשארה תקועה עד הלילה.
import * as legacyApi from "./legacy-api.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { screenCompare, stationCompare } from "@/modules/legacy/server/screens.server";
import { applyBatch, type LegacyBatch } from "@/modules/legacy/server/sync.server";
import { backToOldIds, reconciledRefs } from "@/modules/legacy/rules/compare";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

test("station compare: sheets and units are one quantity; a reconciled job says so and isn't offered back; resync asks the old system now", async () => {
  const uid = `lc-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל השוואה" }));
  await legacyApi.legacyOn(); // מודול המערכת הישנה דולק במפעל (src/modules/legacy)
  const station = "הדבקה";
  const centerId = "glue";
  await raw(`insert into plant_stages (plant_id, id, name) values ($1, $2, $3) on conflict (plant_id, id) do update set name = excluded.name`, [p.plantId, centerId, station]);
  /** פקע מהישנה בתחנה; sheets — RequestedQty, qty — הכמות בחדשה */
  const job = async (no: string, sheets: number, qty: number, oldQty: number, synced: boolean) => {
    const order = `lc-o-${no}-${uid}`;
    const wo = `lc-w-${no}-${uid}`;
    await raw(`insert into orders (id, plant_id, job_no, order_no, customer, item_code, description, qty_ordered, qty_for_wo, gross_qty, due_date, created_by, per_sheet) values ($1, $2, $3, '', 'לקוח', 'BOX1', '', $4, $4, $4, '2026-11-01', $5, 21)`, [order, p.plantId, no, sheets, uid]);
    await raw(`insert into work_orders (id, plant_id, wo_no, order_id, qty, gross_qty, status, created_by, legacy_no, legacy_sync, qty_in_sheets) values ($1, $2, $3, $4, $5, $5, 'released', $6, $3, $7, true)`, [wo, p.plantId, no, order, qty, uid, synced]);
    await raw(`insert into route_steps (id, work_order_id, seq, center_id, status) values ($1, $2, 1, $3, 'active')`, [`lc-s-${no}-${uid}`, wo, centerId]);
    await raw(`insert into legacy_screens (plant_id, screen, poid, kind, sheet, item, qty) values ($1, $2, $3, '', '', 'BOX1', $4)`, [p.plantId, `station:${station}`, no, oldQty]);
    return wo;
  };
  // past the die: units here, the old row still holds the sheets until the night
  await job("81001", 7500, 157500, 7500, true);
  // the old screen's own number after the night's run
  await job("81002", 7500, 157500, 157500, true);
  // a real gap stays a gap
  await job("81003", 7500, 157500, 9000, true);
  // a quantity changed here isn't the sheets times the units, even when the old row holds the sheets
  await job("81007", 7500, 8000, 7500, true);
  // edited here, and a real gap: offered back
  await job("81004", 7500, 7500, 9000, false);
  // reconciled with Hashavshevet: the gap was approved
  const reconciled = await job("81005", 50000, 50000, 23000, false);
  await raw(`insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot) values ($1, $2, $3, 'delivered', 'יצא בחשבשבת 45,210 יח׳', $4, '{}')`, [`lc-m-${uid}`, p.plantId, reconciled, uid]);

  const rows = (await stationCompare(p.plantId)).stations.find((s) => s.station === station)!.rows;
  const row = (no: string) => rows.find((r) => r.oldNo === no)!;
  assert.equal(row("81001").match, true, row("81001").why);
  assert.equal(row("81001").newQty, "157,500 יח׳", "past the die it's units, not sheets");
  assert.equal(row("81002").match, true, row("81002").why);
  assert.equal(row("81003").match, false);
  assert.match(row("81003").why, /כמות: בישנה 9,000 · בחדשה 157,500 יח׳/);
  assert.equal(row("81007").match, false);
  assert.match(row("81007").why, /כמות: בישנה 7,500 · בחדשה 8,000 גיליונות/);
  assert.equal(row("81004").match, false);
  assert.match(row("81004").why, /גיליונות · נערכה בחדשה/);
  assert.equal(row("81004").fix?.kind, "resync");
  assert.equal(row("81004").reconciled, undefined);
  assert.equal(row("81005").match, false);
  assert.match(row("81005").why, /הותאמה מול חשבשבת/);
  assert.doesNotMatch(row("81005").why, /נערכה בחדשה/);
  assert.equal(row("81005").fix?.kind, "resync", "a button of its own");
  assert.match(row("81005").fix?.label ?? "", /התעודות מחשבשבת נשארות/);
  assert.ok(backToOldIds(rows).includes(`lc-w-81004-${uid}`));
  assert.ok(!backToOldIds(rows).includes(reconciled), "not in 'back to the old system' for all");
  assert.deepEqual(reconciledRefs(rows).map((r) => r.woId), [reconciled]);
  assert.equal(row("81005").reconciled, true);
  // closed with the full quantity out in Hashavshevet: the same
  const closed = await job("81006", 3000, 3000, 3000, false);
  await raw(`update work_orders set status = 'done' where id = $1`, [closed]);
  await raw(`update route_steps set status = 'done' where work_order_id = $1`, [closed]);
  await raw(`insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot) values ($1, $2, $3, 'shipped', 'יצאה ללקוח בחשבשבת · 83462', $4, '{}')`, [`lc-m2-${uid}`, p.plantId, closed, uid]);
  const closedRow = (await stationCompare(p.plantId)).stations.find((s) => s.station === station)!.rows.find((r) => r.oldNo === "81006")!;
  assert.match(closedRow.why, /בחדשה הסתיימה · הותאמה מול חשבשבת/);
  assert.match(closedRow.fix?.label ?? "", /לפתוח שוב/);
  assert.equal(closedRow.reconciled, true);
  // still reachable one by one, after a look
  const diag = must(await legacyApi.legacyDiagnose({ poids: ["81005"], woId: reconciled, orderId: "" }));
  assert.ok(diag.actions.some((a) => a.kind === "follow_old"));

  // back to the old system: asked from the agent now, not left for the night
  must(await legacyApi.revertToLegacy({ kind: "resync", woId: `lc-w-81004-${uid}` }));
  const asked = await raw<{ poid: string }>(`select poid from legacy_refresh where plant_id = $1`, [p.plantId]);
  assert.deepEqual(asked.map((r) => r.poid), ["81004"]);
});

const job = (no: string, extra: Record<string, unknown>) => ({ POUID: `u-${no}`, POID: no, CatalogID: "9100", RequestedQty: 1000, Status: "InProcess", Created: "2026-10-04T08:00:00", UserID: "dana", RequestedDate: "2026-11-20T00:00:00", CustomerName: "לקוח", Tags: "PO_Type⇒A‖", ...extra }) as never;
const batchOf = (runId: string, pos: unknown[], steps: unknown[] = []): LegacyBatch =>
  ({ runId, first: true, last: true, users: [{ UserID: "dana" }], catalog: [{ CatalogUID: "c1", CatalogID: "9100", Description: "קופסה" }], pos, route: (pos as { POID: string }[]).flatMap((p) => [{ POID: p.POID, StepID: "הדבקה", Sequence: 1 }, { POID: p.POID, StepID: "ממתין למשלוח", Sequence: 2 }]), steps }) as never;

async function plant(name: string) {
  const uid = `lc-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: name }));
  await raw(`insert into legacy_sync (plant_id, token_hash, mode, last_report) values ($1, $2, 'live', '{}') on conflict (plant_id) do nothing`, [p.plantId, `m-${uid}`]);
  const woOf = async (no: string) => (await raw<{ id: string; status: string; legacy_sync: boolean; qty: number; order_id: string }>(`select id, status, legacy_sync, qty, order_id from work_orders where plant_id = $1 and legacy_no = $2`, [p.plantId, no]))[0]!;
  return { plantId: p.plantId, woOf };
}

test("back to the old system after a reconcile: the notes from Hashavshevet stay and the job follows the old system again; closed reopens only one by one", async () => {
  const { plantId, woOf } = await plant("מפעל החזרה אחרי התאמה");
  await applyBatch(plantId, "live", batchOf("r1", [job("91911", { OpenSteps: "הדבקה", InRelease: 0, Released: "true" }), job("91912", { OpenSteps: "ממתין למשלוח", InRelease: 0, Released: "true" })]));
  const part = await woOf("91911");
  must(await api.hashReconcile({ apply: true, rows: [{ job: "91911", cat: "part", qty: 400, docs: [{ n: "83500", q: 400, d: "20261027" }] }, { job: "91912", cat: "full", qty: 1000, docs: [{ n: "83501", q: 1000, d: "20261028" }] }] } as never));
  await raw(`update work_orders set legacy_sync = false where id = $1`, [part.id]);
  assert.equal((await woOf("91912")).status, "done");

  const delivered = async (no: string) => Number((await raw<{ q: number }>(`select coalesce(sum(l.qty), 0)::int as q from delivery_lines l join deliveries d on d.id = l.delivery_id where d.plant_id = $1 and d.doc_no like 'H%' and l.job_no = $2`, [plantId, no]))[0]!.q);
  assert.equal(await delivered("91911"), 400);

  // the old system moved on: part of it at shipping too
  must(await legacyApi.legacyReconcile({ kind: "follow_old", woId: part.id, orderId: "", poids: [], note: "" } as never));
  await applyBatch(plantId, "live", batchOf("r2", [job("91911", { OpenSteps: "הדבקה‖ממתין למשלוח‖", InRelease: 0, Released: "true" })]));
  const back = await woOf("91911");
  assert.deepEqual([back.status, back.legacy_sync], ["released", true]);
  assert.equal(await delivered("91911"), 400, "the note from Hashavshevet stays");
  const active = await raw<{ center_id: string }>(`select center_id from route_steps where work_order_id = $1 and status = 'active' order by seq`, [part.id]);
  assert.equal(active.length, 2, "at both stations, as in the old system");
  const moves = await raw<{ summary: string }>(`select summary from movements where work_order_id = $1 and kind = 'delivered'`, [part.id]);
  assert.equal(moves.length, 1, "still in its history");
  const again = must(await api.hashReconcile({ apply: false, rows: [{ job: "91911", cat: "part", qty: 400, docs: [{ n: "83500", q: 400, d: "20261027" }] }] } as never));
  assert.equal(again.lines[0]!.action, "done", "not recorded twice");

  // the closed one stays closed while the old system sends it, until someone asks
  await applyBatch(plantId, "live", batchOf("r3", [job("91912", { OpenSteps: "ממתין למשלוח", InRelease: 0, Released: "true" })]));
  assert.equal((await woOf("91912")).status, "done");
  const closed = await woOf("91912");
  must(await legacyApi.revertToLegacy({ kind: "resync", woId: closed.id }));
  await applyBatch(plantId, "live", batchOf("r4", [job("91912", { OpenSteps: "ממתין למשלוח", InRelease: 0, Released: "true" })]));
  assert.deepEqual([(await woOf("91912")).status, await delivered("91912")], ["released", 1000], "reopened, and the note stays");
});

test("a draft from the old system returned to the open screen here: the compare says where it is, and the button brings it back as in the old system", async () => {
  const { plantId, woOf } = await plant("מפעל יצירה מחדש");
  const draft = job("88549A", { OpenSteps: "", InRelease: 1, Tags: "PO_Type⇒A‖" });
  await applyBatch(plantId, "live", batchOf("d1", [draft]));
  const wo = await woOf("88549A");
  assert.equal(wo.status, "draft");
  must(await api.removeDraft({ woId: wo.id, mode: "reopen" }));
  assert.equal((await raw(`select id from work_orders where plant_id = $1 and legacy_no = '88549A'`, [plantId])).length, 0);

  // the sync doesn't bring back what was deleted here, by design
  let report = await applyBatch(plantId, "live", batchOf("d2", [draft]));
  assert.equal(report.workOrders.detached, 1);
  assert.equal((await raw(`select id from work_orders where plant_id = $1 and legacy_no = '88549A'`, [plantId])).length, 0);

  // the compare doesn't call it "opened here"
  let view = await screenCompare(plantId);
  const openRow = view.open.find((r) => r.newNo === "88549A")!;
  assert.match(openRow.why, /88549A: בישנה במסך שחרור/);
  assert.deepEqual([openRow.fix?.kind, openRow.fix?.woId], ["reimport", "88549A"]);
  const releaseRow = view.release.find((r) => r.oldNo === "88549A")!;
  assert.match(releaseRow.why, /בחדשה במסך פתיחת פקע/);
  assert.equal(releaseRow.fix?.kind, "reimport");
  const diag = must(await legacyApi.legacyDiagnose({ poids: ["88549A"], woId: "", orderId: "" }));
  assert.ok(diag.actions.some((a) => a.kind === "reimport"));
  assert.ok(!diag.actions.some((a) => a.kind === "fetch"), "asking for it alone does nothing");

  // the button
  must(await legacyApi.legacyReconcile({ kind: "reimport", woId: "", orderId: "", poids: ["88549A"], note: "" } as never));
  assert.equal((await raw(`select id from orders where plant_id = $1 and job_no = '88549A'`, [plantId])).length, 0, "the leftover row is gone");
  report = await applyBatch(plantId, "live", batchOf("d3", [draft]));
  assert.equal(report.workOrders.new, 1);
  const recreated = await woOf("88549A");
  assert.deepEqual([recreated.status, recreated.legacy_sync], ["draft", true]);
  await raw(`delete from legacy_refresh where plant_id = $1`, [plantId]);
  view = await screenCompare(plantId);
  assert.ok(view.release.find((r) => r.oldNo === "88549A")?.match, "as in the old system");
  assert.ok(!view.open.some((r) => r.newNo === "88549A"));
  // it follows the old system from here, and isn't recreated twice
  await applyBatch(plantId, "live", batchOf("d4", [draft]));
  assert.equal((await woOf("88549A")).id, recreated.id);

  // a row with work on it isn't touched
  await applyBatch(plantId, "live", batchOf("d5", [job("88550", { OpenSteps: "", InRelease: 1 })]));
  const busy = await legacyApi.legacyReconcile({ kind: "reimport", woId: "", orderId: "", poids: ["88550"], note: "" } as never);
  assert.equal(busy.ok, false, "it's already here");
  assert.match((busy as { error: string }).error, /כבר בחדשה/);
});

test("keep as in the new system: the rows settle, can be undone one by one, and 'keep all' covers each reconciled job once", async () => {
  const { plantId, woOf } = await plant("מפעל השארה");
  await applyBatch(plantId, "live", batchOf("k1", [job("92001", { OpenSteps: "ממתין למשלוח", InRelease: 0, Released: "true" })]));
  must(await api.hashReconcile({ apply: true, rows: [{ job: "92001", cat: "full", qty: 1000, docs: [{ n: "83600", q: 1000, d: "20261028" }] }] } as never));
  const wo = await woOf("92001");
  const rowsOf = async () => must(await legacyApi.legacyScreenCompare()).stations.flatMap((s) => s.rows).filter((r) => r.oldNo === "92001");
  assert.equal((await rowsOf())[0]!.match, false);
  const list = reconciledRefs(await rowsOf());
  assert.deepEqual(list, [{ woId: wo.id, poids: ["92001"] }]);
  must(await legacyApi.legacyReconcile({ kind: "keep", woId: list[0]!.woId, orderId: "", poids: list[0]!.poids, note: "הותאמה מול חשבשבת" } as never));
  const kept = (await rowsOf())[0]!;
  assert.deepEqual([kept.match, kept.why, kept.kept, kept.fix], [true, "הושאר כמו בחדשה", true, undefined]);
  assert.deepEqual(reconciledRefs(await rowsOf()), [], "nothing left to keep");
  const diag = must(await legacyApi.legacyDiagnose({ poids: ["92001"], woId: wo.id, orderId: "" }));
  const undo = diag.actions.find((a) => a.kind === "unkeep")!;
  assert.ok(undo, "it can be undone");
  must(await legacyApi.legacyReconcile({ kind: "unkeep", woId: undo.woId ?? "", orderId: undo.orderId ?? "", poids: undo.poids, note: "" } as never));
  assert.equal((await rowsOf())[0]!.match, false, "a gap again");
});
