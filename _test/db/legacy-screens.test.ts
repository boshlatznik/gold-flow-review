// מסך מול מסך, שורה מול שורה: מסך פתיחת הפקע ומסך השחרור — בישנה מול החדשה.
// בישנה: קבצים במסך הפתיחה (500, 501, 502, 503), פקעות במסך השחרור (400 רגילה, 410 גיליון C עם 411+412).
// בחדשה: 501 ו־502 אוחדו כאן ל־COMB (נשארים במסך הפתיחה כחברי איחוד, והאיחוד במסך השחרור), 503 נפתחה כאן לשחרור,
// ופקע שנפתחה בחדשה בלבד. ההשוואה מזהה איחוד ודו צדדי, ומסבירה כל פער. קורא בלבד.
import * as legacyApi from "./legacy-api.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { applyBatch, type LegacyBatch } from "@/modules/legacy/server/sync.server";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

test("open and release screens, old vs new row by row: merged here into a COMB (and two-sided) is recognised; opened here, old sheet C with its parts, and new-only rows are explained", async () => {
  const uid = `lsc-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל מסך מול מסך" }));
  must(await legacyApi.createLegacyToken());
  const old = (poid: string, extra: Record<string, unknown>) => ({
    POUID: `u-${poid}`, POID: poid, CatalogID: "BOX1", RequestedQty: 1000, Status: "Created", Created: "2026-09-01T08:00:00", UserID: "tom", RequestedDate: "2026-10-20T00:00:00", CustomerName: "לקוח",
    Tags: "PO_ITEMS_IN_SHEET⇒2‖PO_Type⇒A‖", OpenSteps: "", InRelease: 1, ...extra,
  });
  const file = (poid: string, extra: Record<string, unknown> = {}) => ({ File: `${poid}.xml`, Modified: "2026-10-04T09:00:00", POID: poid, CatalogID: "BOX1", RequestedQty: "1000", CustomerName: "לקוח", POType: "A", ...extra });
  const batch: LegacyBatch = {
    runId: "s1", first: true, last: true, full: true,
    users: [{ UserUID: "u1", UserID: "tom", Description: "the owner" }],
    catalog: [{ CatalogUID: "c1", CatalogID: "BOX1", Description: "קופסה", Created: "2020-01-01T00:00:00" }],
    pos: [
      old("400", {}),
      old("410", { Tags: "PO_ITEMS_IN_SHEET⇒6‖PO_Type⇒C‖" }),
      old("411", { Tags: "PO_ITEMS_IN_SHEET⇒1‖PO_Type⇒E‖" }),
      old("412", { Tags: "PO_ITEMS_IN_SHEET⇒1‖PO_Type⇒E‖" }),
    ],
    gilion: [
      { POID: "410", GilionPOID: "410", PoType: "C", MultQty: 6 },
      { POID: "411", GilionPOID: "410", PoType: "E", MultQty: 3 },
      { POID: "412", GilionPOID: "410", PoType: "E", MultQty: 3 },
    ] as never,
    pending: [file("500"), file("501"), file("502"), file("503")],
  };
  await applyBatch(p.plantId, "live", batch);
  const lgo = (poid: string) => `lgo-${p.plantId}-${poid}`;
  // בחדשה: 501+502 אוחדו לדו צדדי? — איחוד רגיל; 503 נפתחה לשחרור; ועוד פקע שנפתחה רק כאן
  const merged = must(await api.mergeOrders({ name: "", parts: [{ orderId: lgo("501"), qty: 1000, ups: 1 }, { orderId: lgo("502"), qty: 1000, ups: 1 }] }));
  must(await api.advanceOrder({ orderId: lgo("503"), qty: 1000, gross: 1000 }));
  const own = must(await api.createOrder({ jobNo: String(880000 + Math.floor(Math.random() * 9999)), orderNo: "X", customer: "לקוח", itemCode: "BOX9", description: "חדשה", qty: 100, gross: 100, dueDate: "2026-12-01" })).id;
  const ownWo = must(await api.advanceOrder({ orderId: own, qty: 100, gross: 100 }));

  const view = must(await legacyApi.legacyScreenCompare());
  const row = (rows: typeof view.open, oldNo: string) => rows.find((r) => r.oldNo === oldNo);

  // מסך הפתיחה: 500 תואם; 501/502 אוחדו כאן, אז הם במסך השחרור בלבד (בעלים 4.11) ובישנה עוד כאן
  assert.equal(row(view.open, "500")?.match, true);
  assert.equal(row(view.open, "501")?.match, false);
  assert.match(row(view.open, "501")!.why, /בחדשה במסך/);
  assert.equal(view.oldOpen, 4);

  // מסך השחרור: 400 תואם; הגיליון 410 עם 411+412 — מזוהה כקומבינציה ותואם
  assert.equal(row(view.release, "400")?.match, true);
  const sheet = row(view.release, "410")!;
  assert.equal(sheet.match, true, JSON.stringify(sheet));
  assert.match(sheet.oldKind, /גיליון \(411\+412\)/);
  assert.equal(view.oldRelease, 2, "411 and 412 are parts of 410, not rows of their own");
  // האיחוד שנוצר כאן מ־501+502: בישנה הם במסך הפתיחה
  const comb = view.release.find((r) => r.newNo === merged.code)!;
  assert.equal(comb.match, false);
  assert.match(comb.why, /501: בישנה במסך פתיחת פקע/);
  assert.match(comb.combo, new RegExp(`איחוד ${merged.code}`));
  // 503 נפתחה כאן לשחרור — בישנה עוד קובץ במסך הפתיחה
  const opened = view.release.find((r) => r.oldNo === "503")!;
  assert.equal(opened.match, false);
  assert.match(opened.why, /503: בישנה במסך פתיחת פקע/);
  // פקע שנפתחה רק בחדשה
  const ownNo = ((await raw(`select wo_no from work_orders where id = $1`, [ownWo.id]))[0] as { wo_no: string }).wo_no;
  assert.match(view.release.find((r) => r.newNo === ownNo)!.why, /אין לה מקבילה בישנה/);
  // השורות התואמות אחרונות, הפערים קודם
  assert.equal(view.release[0]!.match, false);

  // "להחזיר כמו בישנה": האיחוד מתפרק — 501 ו־502 חוזרים למסך הפתיחה כשורות נפרדות; 503 חוזרת למסך הפתיחה
  assert.equal(comb.fix?.kind, "reopen");
  assert.match(comb.fix!.label, /לפרק/);
  must(await legacyApi.revertToLegacy({ kind: "reopen", woId: comb.fix!.woId }));
  assert.equal(opened.fix?.kind, "reopen");
  must(await legacyApi.revertToLegacy({ kind: "reopen", woId: opened.fix!.woId }));
  assert.equal(view.release.find((r) => r.newNo === ownNo)!.fix, undefined, "a job made only here has no old state to return to");
  // פקע מהישנה שנערכה כאן ויצאה מהשחרור — חוזרת להתעדכן משם
  const w400 = ((await raw("select id from work_orders where plant_id = $1 and legacy_no = '400'", [p.plantId]))[0] as { id: string }).id;
  await raw("update work_orders set legacy_sync = false, status = 'released' where id = $1", [w400]);
  const after = must(await legacyApi.legacyScreenCompare());
  for (const poid of ["501", "502", "503"]) assert.equal(row(after.open, poid)?.match, true, poid);
  assert.ok(!after.release.some((r) => r.newNo === merged.code), "the merge made here is gone");
  assert.ok(!after.release.some((r) => r.oldNo === "503"), "503 is not in release any more");
  const r400 = row(after.release, "400")!;
  assert.equal(r400.match, false);
  assert.deepEqual(r400.fix, { kind: "resync", woId: w400, label: "להחזיר להתעדכן מהישנה" });
  must(await legacyApi.revertToLegacy({ kind: "resync", woId: w400 }));
  assert.equal(((await raw("select legacy_sync from work_orders where id = $1", [w400]))[0] as { legacy_sync: boolean }).legacy_sync, true);
  // רק מנהל; פקע מהישנה לא "חוזרת למסך הפתיחה"
  assert.equal((await legacyApi.revertToLegacy({ kind: "reopen", woId: w400 })).ok, false);
});

test("every station, old vs new row by row: the sync keeps where the old system shows each job; a job edited here (detached) that moved on, a quantity changed here, and a job that was not imported are explained — with 'back to the old system' for the detached ones", async () => {
  const uid = `lst-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל תחנה מול תחנה" }));
  must(await legacyApi.createLegacyToken());
  const po = (poid: string, steps: string) => ({
    POUID: `u-${poid}`, POID: poid, CatalogID: "BOX1", RequestedQty: 1000, Status: "InProcess", Created: "2026-09-01T08:00:00", UserID: "tom", RequestedDate: "2026-10-20T00:00:00", CustomerName: "לקוח",
    Tags: "PO_ITEMS_IN_SHEET⇒1‖PO_Type⇒A‖", OpenSteps: steps, InRelease: 0, Released: "true",
  });
  const route = (poid: string) => [
    { POID: poid, StepID: "הדפסה", Sequence: 1 },
    { POID: poid, StepID: "שטאנץ", Sequence: 2 },
  ];
  await applyBatch(p.plantId, "live", {
    runId: "st1", first: true, last: true, full: true,
    users: [{ UserUID: "u1", UserID: "tom", Description: "the owner" }],
    catalog: [{ CatalogUID: "c1", CatalogID: "BOX1", Description: "קופסה", Created: "2020-01-01T00:00:00" }],
    pos: [po("600", "הדפסה‖"), po("601", "הדפסה‖"), po("602", "הדפסה‖")],
    route: [...route("600"), ...route("601"), ...route("602")],
  });
  const stored = (await raw(`select screen, poid from legacy_screens where plant_id = $1 and screen like 'station:%' order by poid`, [p.plantId])) as { screen: string; poid: string }[];
  assert.deepEqual(stored.map((r) => `${r.poid}@${r.screen}`), ["600@station:הדפסה", "601@station:הדפסה", "602@station:הדפסה"]);

  const wo = async (legacy: string) => ((await raw(`select id, wo_no from work_orders where plant_id = $1 and legacy_no = $2`, [p.plantId, legacy]))[0] as { id: string; wo_no: string });
  // 601 נערכה כאן והתקדמה לשטאנץ; ב־602 שינו כאן את הכמות; ובישנה יש בהדפסה פקע שלא יובאה
  const w601 = await wo("601");
  await raw(`update work_orders set legacy_sync = false where id = $1`, [w601.id]);
  await raw(`update route_steps set status = case when seq = 1 then 'done' else 'active' end where work_order_id = $1`, [w601.id]);
  const w602 = await wo("602");
  await raw(`update work_orders set legacy_sync = false, qty = 2000 where id = $1`, [w602.id]);
  await raw(`insert into legacy_screens (plant_id, screen, poid, qty) values ($1, 'station:הדפסה', '699', 500)`, [p.plantId]);

  const view = must(await legacyApi.legacyScreenCompare());
  const print = view.stations.find((s) => s.station === "הדפסה")!;
  const die = view.stations.find((s) => s.station === "שטאנץ")!;
  assert.equal(print.old, 4);
  assert.equal(print.rows.find((r) => r.oldNo === "600")?.match, true);
  const moved = print.rows.find((r) => r.oldNo === "601")!;
  assert.equal(moved.match, false);
  assert.match(moved.why, /בחדשה בתחנה שטאנץ · נערכה בחדשה — לא מתעדכנת מהישנה/);
  assert.equal(moved.fix?.kind, "resync");
  const qty = print.rows.find((r) => r.oldNo === "602")!;
  assert.equal(qty.match, false);
  assert.match(qty.why, /כמות: בישנה 1,000 · בחדשה 2,000/);
  assert.match(print.rows.find((r) => r.oldNo === "699")!.why, /לא יובאה לחדשה/);
  const there = die.rows.find((r) => r.newNo === w601.wo_no)!;
  assert.match(there.why, /601: בישנה בתחנה הדפסה/);
  assert.equal(view.stations[0]!.station, "הדפסה", "the station with the most gaps first");
});

test("per job, old vs new: the check shows where it is in each system, what happened to it here and what can be done; 'back to the old system' asks the agent for it now (hello → refresh), the next batch rolls it back to its old station, and the request is cleared; a job opened only here can be deleted; a gap can be kept as in the new system", async () => {
  const { handleLegacySync } = await import("@/modules/legacy/server/sync.server");
  const uid = `lrc-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל יישור" }));
  const { token } = must(await legacyApi.createLegacyToken());
  await raw(`update legacy_sync set mode = 'live' where plant_id = $1`, [p.plantId]);
  const call = async (action: string, body: unknown) =>
    (await (await handleLegacySync(new Request(`http://t/api/legacy-sync/${action}`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) }), action)).json()) as Record<string, unknown>;
  const po = { POUID: "u-701", POID: "701", CatalogID: "BOX1", RequestedQty: 1000, Status: "InProcess", Created: "2026-09-01T08:00:00", UserID: "tom", RequestedDate: "2026-10-20T00:00:00", CustomerName: "לקוח", Tags: "PO_ITEMS_IN_SHEET⇒1‖PO_Type⇒A‖", OpenSteps: "הדפסה‖", InRelease: 0, Released: "true" };
  const batch = (runId: string) => ({
    runId, first: true, last: true,
    users: [{ UserUID: "u1", UserID: "tom", Description: "the owner" }],
    catalog: [{ CatalogUID: "c1", CatalogID: "BOX1", Description: "קופסה", Created: "2020-01-01T00:00:00" }],
    pos: [po],
    route: [{ POID: "701", StepID: "הדפסה", Sequence: 1 }, { POID: "701", StepID: "שטאנץ", Sequence: 2 }],
  });
  await call("batch", batch("r1"));
  const w = (await raw(`select id, wo_no from work_orders where plant_id = $1 and legacy_no = '701'`, [p.plantId]))[0] as { id: string; wo_no: string };
  // כאן: נערכה, התקדמה לשטאנץ ופוצל ממנה משטח
  await raw(`update work_orders set legacy_sync = false where id = $1`, [w.id]);
  await raw(`update route_steps set status = case when seq = 1 then 'done' else 'active' end where work_order_id = $1`, [w.id]);

  const d = must(await legacyApi.legacyDiagnose({ poids: ["701"], woId: "", orderId: "" }));
  assert.deepEqual(d.old[0]?.where, ["תחנה הדפסה"]);
  assert.match(d.now!.where.join(","), /שטאנץ/);
  assert.equal(d.now!.synced, false);
  const follow = d.actions.find((a) => a.kind === "follow_old")!;
  assert.ok(follow, JSON.stringify(d.actions));
  must(await legacyApi.legacyReconcile({ kind: "follow_old", woId: follow.woId!, orderId: "", poids: follow.poids, note: "" }));
  assert.deepEqual((await call("hello", {})).refresh, ["701"], "the agent is asked for it now");
  await call("batch", batch("r2"));
  const steps = (await raw(`select seq, status from route_steps where work_order_id = $1 order by seq`, [w.id])) as { seq: number; status: string }[];
  assert.deepEqual(steps.map((s) => s.status), ["active", "pending"], "rolled back to the old station");
  assert.deepEqual((await call("hello", {})).refresh, [], "the request is cleared once it arrived");

  // נפתחה רק כאן — אפשר למחוק
  const own = must(await api.createOrder({ jobNo: String(870000 + Math.floor(Math.random() * 9999)), orderNo: "X", customer: "לקוח", itemCode: "BOX9", description: "ניסוי", qty: 100, gross: 100, dueDate: "2026-12-01" })).id;
  const ownWo = must(await api.advanceOrder({ orderId: own, qty: 100, gross: 100 }));
  const dn = must(await legacyApi.legacyDiagnose({ poids: [], woId: ownWo.id, orderId: "" }));
  assert.ok(dn.actions.some((a) => a.kind === "delete_new"));
  must(await legacyApi.legacyReconcile({ kind: "delete_new", woId: ownWo.id, orderId: "", poids: [], note: "" }));
  assert.equal(((await raw(`select count(*)::int as n from work_orders where id = $1`, [ownWo.id]))[0] as { n: number }).n, 0);

  // להשאיר כמו בחדשה: לא פער יותר
  await raw(`insert into legacy_screens (plant_id, screen, poid, qty) values ($1, 'station:הדפסה', '799', 10)`, [p.plantId]);
  must(await legacyApi.legacyReconcile({ kind: "keep", woId: "", orderId: "", poids: ["799"], note: "ניסוי" }));
  const kept = must(await legacyApi.legacyScreenCompare()).stations.find((s) => s.station === "הדפסה")!.rows.find((r) => r.oldNo === "799")!;
  assert.equal(kept.match, true);
  assert.equal(kept.why, "הושאר כמו בחדשה");
});
