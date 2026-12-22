// תנועות שדווחו במערכת הישנה (בעלים 1.11.2026): "רשום עוד לא דווחו כמויות אך בתנועות מופיעות תנועות שדווחו במערכת הקודמת - תציג אותם כתנועה",
// "בהתנתקות מהמערכת הישנה ניתן יהיה לבטל תנועות ולחזור אחורה לפי הניתוב".
import * as legacyApi from "./legacy-api.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { stockByOrder } from "@/lib/mes/api/stock";
import { applyBatch, type LegacyBatch } from "@/modules/legacy/server/sync.server";
import { legacyDisconnected, leftOpening, legacyTransfer, legacyUndoTarget, movedByStation, partialTransfer } from "@/lib/mes/rules/legacy-moves";

const INFO = ["paper"];

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

test("reading an old transfer, and where it goes back to", () => {
  assert.deepEqual(legacyTransfer("העברה: הדפסה → פויל · 1000 יח׳"), { from: "הדפסה", to: "פויל", qty: 1000 });
  assert.deepEqual(legacyTransfer("העברה: פתיחה → נייר"), { from: "פתיחה", to: "נייר", qty: 0 });
  assert.equal(legacyTransfer("תחילת ייצור"), null);
  assert.deepEqual([...movedByStation(["העברה: פוייל → שטאנץ · 500 יח׳", "העברה: פוייל → שטאנץ · 40 יח׳", "תחילת ייצור"]).entries()], [["פויל", 540]], "moved in batches: the sum");
  assert.equal(partialTransfer({ from: "הדפסה", to: "שטאנץ", qty: 1 }, [{ from: "הדפסה", to: "שטאנץ", qty: 2 }]), true, "one batch of several");
  assert.equal(partialTransfer({ from: "שטאנץ", to: "שטאנץ", qty: 1 }, []), true, "inside the station");
  assert.equal(partialTransfer({ from: "הדפסה", to: "שטאנץ", qty: 1 }, [{ from: "נייר", to: "הדפסה", qty: 2 }]), false);
  const steps = [{ id: "a", seq: 1, centerId: "print", status: "done" }, { id: "b", seq: 2, centerId: "foil", status: "active" }, { id: "c", seq: 3, centerId: "die", status: "pending" }];
  assert.deepEqual([legacyUndoTarget(steps, INFO)?.current?.id, legacyUndoTarget(steps, INFO)?.back?.id], ["b", "a"]);
  assert.deepEqual(legacyUndoTarget([{ ...steps[0]!, status: "active" }], INFO)?.back, null, "first in the route");
  assert.equal(legacyUndoTarget([], INFO), null, "no route");
  const closed = steps.map((s) => ({ ...s, status: "done" }));
  assert.deepEqual([legacyUndoTarget(closed, INFO)?.current, legacyUndoTarget(closed, INFO)?.back?.id], [null, "c"], "a closed job goes back to the last station");
  const step = (id: string, seq: number, centerId: string, status: string) => ({ id, seq, centerId, status });
  const afterPaper = legacyUndoTarget([step("p", 1, "paper", "done"), step("q", 2, "prepress", "active")], INFO);
  assert.deepEqual([afterPaper?.back, afterPaper?.skipped.map((s) => s.id)], [null, ["p"]], "paper is skipped going back: nothing before it");
  const paperBetween = legacyUndoTarget([step("q", 1, "prepress", "done"), step("p", 2, "paper", "done"), step("r", 3, "print", "active")], INFO);
  assert.deepEqual([paperBetween?.back?.id, paperBetween?.skipped.map((s) => s.id)], ["q", ["p"]], "paper in the middle: the station before it");
  const atTwo = legacyUndoTarget([step("p", 1, "paper", "done"), step("r", 2, "print", "active"), step("d", 3, "die", "active")], INFO);
  assert.deepEqual([atTwo?.current?.id, atTwo?.back?.id], ["d", "r"], "at two stations: from the later one");
  assert.equal(leftOpening({ from: "פתיחה", to: "קדם דפוס", qty: 1 }, ["נייר"]), true);
  assert.equal(leftOpening({ from: "נייר", to: "קדם דפוס", qty: 1 }, ["נייר"]), true);
  assert.equal(leftOpening({ from: "שטאנץ", to: "הדבקה", qty: 1 }, ["נייר"]), false);
  assert.equal(legacyDisconnected("live", true), false);
  assert.equal(legacyDisconnected("dry", true), false);
  assert.equal(legacyDisconnected("off", true), true);
  assert.equal(legacyDisconnected("standalone", true), true);
  assert.equal(legacyDisconnected(null, true), true);
  assert.equal(legacyDisconnected("live", false), true, "a job no longer synced");
});

test("a transfer inside a station is not more quantity (owner 9.11, 180918C: lamination 6,030, then a false shortage at UV)", () => {
  const move = (from: string, to: string, qty: number) => `העברה: ${from} → ${to} · ${qty} יח׳`;
  const job = [move("הדפסה", "למינציה", 2000), move("הדפסה", "למינציה", 700), move("הדפסה", "למינציה", 1330), move("למינציה", "למינציה", 2000), move("למינציה", "UV", 2700), move("למינציה", "UV", 1330)];
  assert.equal(movedByStation(job).get("למינציה"), 4030, "a merge of sub-jobs: what left, once");
  assert.equal(movedByStation([move("הדפסה", "הדפסה", 810), move("הדפסה", "שטאנץ", 810)]).get("הדפסה"), 810, "second pass of the same sheets, no arrival recorded");
  assert.equal(movedByStation([move("הדפסה", "שטאנץ", 5000), move("שטאנץ", "הדבקה", 3000), move("שטאנץ", "שטאנץ", 2000)]).get("שטאנץ"), 5000, "the rest of what arrived still counts");
  assert.equal(movedByStation([move("הדפסה", "שטאנץ", 5000), move("שטאנץ", "הדבקה", 4000), move("שטאנץ", "שטאנץ", 2000)]).get("שטאנץ"), 5000, "only up to what arrived");
  assert.equal(movedByStation([move("הדבקה", "הדבקה", 3800)]).get("הדבקה"), 3800, "nothing else left the station: this is all that was recorded");
  assert.equal(movedByStation([move("אריזה", "ממתין למשלוח", 151650), move("ממתין למשלוח", "ממתין למשלוח", 100000)]).has("ממתין למשלוח"), false, "a partial delivery isn't production");
});

test("the card of an old job: no false over and short from moves inside a station, and a cut after the die still counts sheets", async () => {
  const uid = `lmc-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל העברות בתחנה" }));
  await raw(`insert into legacy_sync (plant_id, token_hash, mode, last_report) values ($1, $2, 'live', '{}') on conflict (plant_id) do nothing`, [p.plantId, `m-${uid}`]);
  const closed = (id: string, step: string) => ({ POSUID: id, POID: "82900", StepID: step, Status: "Closed", CurrentQty: 0 });
  const t = (id: string, from: string, to: string, qty: number, hour: number) => ({ UID: id, POIDt: "82900", StepIDo: from, StepIDt: to, TransferredQty: qty, Created: `2026-10-0${hour}T10:00:00`, UserID: "dana" });
  await applyBatch(p.plantId, "live", {
    runId: "c1",
    first: true,
    last: true,
    users: [{ UserID: "dana" }],
    catalog: [{ CatalogUID: "m2", CatalogID: "729200", Description: "קופסה" }],
    pos: [{ POUID: "p-82900", POID: "82900", CatalogID: "729200", RequestedQty: 810, Status: "InProcess", Created: "2026-10-01T08:00:00", AvailTime: "2026-10-01T09:00:00", StartTime: "2026-10-01T09:30:00", UserID: "dana", Tags: "PO_Type⇒A‖" } as never],
    route: [["הדפסה", 1], ["שטאנץ", 2], ["חיתוך", 3], ["אריזה", 4], ["ממתין למשלוח", 5]].map(([StepID, Sequence]) => ({ POID: "82900", StepID, Sequence }) as never),
    steps: [closed("c1", "הדפסה"), closed("c2", "שטאנץ"), closed("c3", "חיתוך"), closed("c4", "אריזה"), closed("c5", "ממתין למשלוח")] as never,
    transfers: [t("c-a", "הדפסה", "הדפסה", 810, 1), t("c-b", "הדפסה", "שטאנץ", 810, 2), t("c-c", "שטאנץ", "חיתוך", 810, 3), t("c-d", "חיתוך", "אריזה", 810, 4), t("c-e", "אריזה", "ממתין למשלוח", 50000, 5), t("c-f", "ממתין למשלוח", "ממתין למשלוח", 30000, 6)],
  } as LegacyBatch);
  const job = ((await raw(`select id, order_id from work_orders where plant_id = $1 and legacy_no = '82900'`, [p.plantId]))[0] as { id: string; order_id: string });
  await raw(`update orders set per_sheet = 65 where id = $1`, [job.order_id]);
  await raw(`update work_orders set qty_in_sheets = true, sheet_cut = 1, cut_step_id = null where id = $1`, [job.id]);
  const card = must(await api.getJobCard(job.id));
  const row = (c: string) => card.stations.find((s) => s.centerId === c)!;
  assert.deepEqual([row("print").good, row("die").good, row("die").flag], [810, 810, ""], "the second pass isn't 1,620");
  assert.deepEqual([row("cut").good, row("cut").flag, row("cut").stillSheets], [810, "", true], "810 sheets, not 810 units short of 52,650");
  assert.deepEqual([row("pack").good, row("pack").flag, row("pack").diff], [50000, "short", -2650], "against the sheets × 65");
  assert.equal(row("ship").good, 0, "a partial delivery isn't what was made");
  assert.equal(card.qty.produced, 50000);
});

test("migration 0177, 180918C (owner 9.11): the 1,330 sheets at the die, and the units go to the open line; only on an exact match", async () => {
  const uid = `c918-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל 180918C" }));
  await raw(`insert into legacy_sync (plant_id, token_hash, mode, last_report) values ($1, $2, 'standalone', '{}') on conflict (plant_id) do nothing`, [p.plantId, `m-${uid}`]);
  const po = (id: string, Status: string) => ({ POUID: `p-${id}`, POID: id, CatalogID: "729300", RequestedQty: 4030, Status, Created: "2026-08-11T18:20:00", AvailTime: "2026-08-11T18:21:00", StartTime: "2026-08-30T14:42:00", UserID: "dana", Tags: "PO_Type⇒A‖" });
  const t = (id: string, from: string, to: string, qty: number, day: number) => ({ UID: id, POIDt: "180918C", StepIDo: from, StepIDt: to, TransferredQty: qty, Created: `2026-09-0${day}T10:00:00`, UserID: "dana" });
  await applyBatch(p.plantId, "live", {
    runId: "c918",
    first: true,
    last: true,
    users: [{ UserID: "dana" }],
    catalog: [{ CatalogUID: "m3", CatalogID: "729300", Description: "קופסה" }],
    pos: [po("180918C", "InProcess"), po("180919", "InProcess")] as never,
    route: [{ POID: "180918C", StepID: "UV", Sequence: 1 }, { POID: "180918C", StepID: "שטאנץ", Sequence: 2 }, { POID: "180919", StepID: "הדבקה", Sequence: 1 }, { POID: "180919", StepID: "ממתין למשלוח", Sequence: 2 }] as never,
    steps: [{ POSUID: "a1", POID: "180918C", StepID: "UV", Status: "Closed", CurrentQty: 0 }, { POSUID: "a2", POID: "180918C", StepID: "שטאנץ", Status: "Closed", CurrentQty: 0 }, { POSUID: "a3", POID: "180919", StepID: "הדבקה", Status: "InProcess", CurrentQty: 2670 }] as never,
    transfers: [t("c918a", "UV", "שטאנץ", 2700, 1), t("c918b", "UV", "שטאנץ", 1330, 5)],
  } as LegacyBatch);
  const woOf = async (no: string) => (await raw(`select id, order_id, qty, status from work_orders where plant_id = $1 and legacy_no = $2`, [p.plantId, no]) as { id: string; order_id: string; qty: number; status: string }[])[0]!;
  const c = await woOf("180918C");
  const k = await woOf("180919");
  await raw(`update work_orders set status = 'done', qty = 4030, gross_qty = 4030 where id = $1`, [c.id]);
  await raw(`update work_orders set qty = 2670, gross_qty = 2670, status = 'released', boxed_here = 0 where id = $1`, [k.id]);
  await raw(`update route_steps set status = 'done' where work_order_id = $1`, [c.id]);
  await raw(`delete from runs where work_order_id = $1`, [c.id]);
  await raw(`insert into runs (id, plant_id, work_order_id, step_id, machine_id, operator_id, phase, good_qty, scrap_qty) select 'r-c918', $1, $2, s.id, $3, $4, 'done', 2670, 30 from route_steps s where s.work_order_id = $2 and s.center_id = 'die'`, [p.plantId, c.id, `${p.plantId}-bobst`, uid]);
  await raw(`insert into wo_parts (id, plant_id, parent_wo_id, order_id, child_wo_id, item_code, description, qty, ups, after_route) values ('wp-c918', $1, $2, $3, $4, 'I', 'D', 2670, 1, '[]')`, [p.plantId, c.id, k.order_id, k.id]);
  const sql = readFileSync(fileURLToPath(new URL("../../migrations/0177_job_180918c_die_sheets.sql", import.meta.url)), "utf8");
  const dieRow = async () => must(await api.getJobCard(c.id)).stations.find((s) => s.centerId === "die")!;
  assert.deepEqual([(await dieRow()).good, (await dieRow()).scrap, (await dieRow()).flag], [2670, 30, "short"], "before: the shortage the owner saw");

  // הפקע השתנתה מאז הבדיקה: לא נוגעים
  await raw(`update work_orders set qty = 2000 where id = $1`, [k.id]);
  await raw(sql);
  assert.equal((await dieRow()).good, 2670, "no exact match, nothing changes");
  await raw(`update work_orders set qty = 2670 where id = $1`, [k.id]);

  await raw(sql);
  assert.deepEqual([(await dieRow()).good, (await dieRow()).scrap, (await dieRow()).flag], [4000, 30, ""], "4,000 + 30 = what reached the die");
  const kid = await woOf("180919");
  assert.deepEqual([Number(kid.qty), kid.status], [5575, "released"], "still at glue");
  assert.equal(((await raw(`select qty from wo_parts where id = 'wp-c918'`)) as { qty: number }[])[0]!.qty, 5575);
  assert.equal(must(await api.getJobCard(k.id)).stations.find((s) => s.centerId === "glue")?.status, "active");
  assert.equal(((await raw(`select count(*)::int as n from movements where id in ($1, $2)`, [`lgfix-${c.id}`, `lgfix-${k.id}`])) as { n: number }[])[0]!.n, 2, "both changes are recorded");

  await raw(sql);
  assert.equal((await dieRow()).good, 4000, "running it again adds nothing");
  assert.equal(Number((await woOf("180919")).qty), 5575);
});

test("an old job's moves show as quantities, and after disconnecting they undo back along the route", async () => {
  const uid = `lmv-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל תנועות ישנות" }));
  await raw(`insert into legacy_sync (plant_id, token_hash, mode, last_report) values ($1, $2, 'live', '{}') on conflict (plant_id) do nothing`, [p.plantId, `m-${uid}`]);
  const batch = (runId: string): LegacyBatch => ({
    runId,
    first: true,
    last: true,
    users: [{ UserID: "dana" }],
    catalog: [{ CatalogUID: "m1", CatalogID: "729100", Description: "קמומיל" }],
    pos: [
      { POUID: "p-81000", POID: "81000", CatalogID: "729100", RequestedQty: 52800, Status: "InProcess", Created: "2026-11-01T08:00:00", AvailTime: "2026-11-01T09:00:00", StartTime: "2026-11-01T09:30:00", UserID: "dana", Tags: "PO_Type⇒A‖" } as never,
      { POUID: "p-81001", POID: "81001", CatalogID: "729100", RequestedQty: 1000, Status: "InProcess", Created: "2026-11-01T08:00:00", AvailTime: "2026-11-01T09:00:00", UserID: "dana", Tags: "PO_Type⇒A‖" } as never,
    ],
    route: [
      { POID: "81000", StepID: "הדפסה", Sequence: 1 },
      { POID: "81000", StepID: "פויל", Sequence: 2 },
      { POID: "81000", StepID: "שטאנץ", Sequence: 3 },
      { POID: "81001", StepID: "הדפסה", Sequence: 1 },
    ],
    steps: [
      { POSUID: "s1", POID: "81000", StepID: "הדפסה", Status: "Closed", CurrentQty: 0 },
      { POSUID: "s2", POID: "81000", StepID: "פויל", Status: "Closed", CurrentQty: 0 },
      { POSUID: "s3", POID: "81000", StepID: "שטאנץ", Status: "InProcess", CurrentQty: 50000 },
      { POSUID: "s4", POID: "81001", StepID: "הדפסה", Status: "InProcess", CurrentQty: 1000 },
    ],
    transfers: [
      { UID: "t1", POIDt: "81000", StepIDo: "הדפסה", StepIDt: "פויל", TransferredQty: 52000, Created: "2026-11-01T10:00:00", UserID: "dana" },
      // in two batches, as the old system really does it
      { UID: "t2a", POIDt: "81000", StepIDo: "פויל", StepIDt: "שטאנץ", TransferredQty: 30000, Created: "2026-11-01T11:00:00", UserID: "dana" },
      { UID: "t2", POIDt: "81000", StepIDo: "פויל", StepIDt: "שטאנץ", TransferredQty: 20000, Created: "2026-11-01T12:00:00", UserID: "dana" },
      { UID: "t3", POIDt: "81001", StepIDo: "", StepIDt: "הדפסה", TransferredQty: 1000, Created: "2026-11-01T09:00:00", UserID: "dana" },
    ],
  });
  await applyBatch(p.plantId, "live", batch("m1"));
  const woOf = async (no: string) => ((await raw(`select id from work_orders where plant_id = $1 and legacy_no = $2`, [p.plantId, no]))[0] as { id: string }).id;
  const job = await woOf("81000");

  // the card shows what the old system reported
  let card = must(await api.getJobCard(job));
  const row = (c: string) => card.stations.find((s) => s.centerId === c);
  assert.deepEqual([row("print")?.good, row("print")?.fromOld], [52000, true]);
  assert.deepEqual([row("foil")?.good, row("foil")?.fromOld], [50000, true]);
  assert.equal(card.qty.produced, 50000, "not 0");
  assert.equal(card.oldMoves.length, 3);
  // only "from opening": no station, so a list instead of "no quantities"
  const first = must(await api.getJobCard(await woOf("81001")));
  assert.ok(!first.stations.some((s) => s.good), "no station to put it on");
  assert.deepEqual(first.oldMoves.map((m) => [m.from, m.to, m.qty]), [["פתיחה", "הדפסה", 1000]]);

  // while the sync is on: blocked, and says why
  const latest = () => card.movements.find((m) => m.kind === "legacy" && !m.undone && m.summary.startsWith("העברה: פויל"))!;
  assert.equal(latest().canUndo, false);
  assert.match(latest().blocked, /עדיין מחוברת/);
  assert.match(must(await api.previewUndo(latest().id)).block, /עדיין מחוברת/);

  // disconnected
  must(await legacyApi.setLegacyMode({ mode: "off" } as never));
  card = must(await api.getJobCard(job));
  assert.equal(latest().canUndo, true);
  const older = card.movements.find((m) => m.summary.startsWith("העברה: הדפסה"))!;
  assert.equal(older.canUndo, false, "only from the end");
  assert.match(older.blocked, /רק מהקצה/);
  assert.match(must(await api.previewUndo(older.id)).block, /רק מהקצה/);
  const other = card.movements.find((m) => m.summary === "תחילת ייצור")!;
  assert.equal(other.canUndo, false, "other history stays read-only");
  assert.match(must(await api.previewUndo(other.id)).block, /רק העברה בין תחנות/);

  // one batch of two: the job stays at the die, only the quantity drops
  assert.match(latest().summary, /20000/);
  let preview = must(await api.previewUndo(latest().id));
  assert.equal(preview.block, "");
  assert.deepEqual([preview.fromStation, preview.toStation, preview.legacyStays], ["die", "die", true]);
  must(await api.undoMovement({ id: latest().id, reason: "מנה בטעות" } as never));
  card = must(await api.getJobCard(job));
  assert.equal(card.stations.find((s) => s.centerId === "die")?.status, "active");
  assert.equal(row("foil")?.good, 30000, "the batch dropped");
  // the last batch: now the job goes back
  assert.match(latest().summary, /30000/);
  preview = must(await api.previewUndo(latest().id));
  assert.deepEqual([preview.fromStation, preview.toStation, preview.legacyStays ?? false], ["die", "foil", false]);
  must(await api.undoMovement({ id: latest().id, reason: "דווח בטעות" } as never));
  card = must(await api.getJobCard(job));
  assert.deepEqual(card.stations.map((s) => [s.centerId, s.status]).filter(([c]) => c !== "ship"), [["print", "done"], ["foil", "active"], ["die", "pending"]]);
  assert.equal(((await raw(`select legacy_sync from work_orders where id = $1`, [job]))[0] as { legacy_sync: boolean }).legacy_sync, false, "the sync doesn't bring it back");
  assert.ok(card.movements.some((m) => m.kind === "undo" && /דווח בטעות/.test(m.summary)));

  // now the one before it, and then the first station has nowhere to go
  const again = card.movements.find((m) => m.summary.startsWith("העברה: הדפסה"))!;
  assert.equal(again.canUndo, true);
  must(await api.undoMovement({ id: again.id, reason: "גם זה בטעות" } as never));
  card = must(await api.getJobCard(job));
  assert.deepEqual(card.stations.filter((s) => s.centerId !== "ship").map((s) => s.status), ["active", "pending", "pending"]);

  // a later sync run leaves this job alone
  must(await legacyApi.setLegacyMode({ mode: "dry" } as never));
  await applyBatch(p.plantId, "live", batch("m2"));
  card = must(await api.getJobCard(job));
  assert.equal(card.stations.find((s) => s.centerId === "print")?.status, "active");
  // the first move of the other job: first in the route
  must(await legacyApi.setLegacyMode({ mode: "off" } as never));
  const lone = must(await api.getJobCard(await woOf("81001"))).movements.find((m) => m.summary.startsWith("העברה:"))!;
  const out = must(await api.previewUndo(lone.id));
  assert.equal(out.block, "");
  assert.deepEqual([out.toStation, out.toStatus], ["", "draft"], "out of opening: back to the release screen, with or without paper on the route");
});

// בעלים 5.11 (192318, 192897C): "תחנה נייר מדולגת לשני הכיוונים - גם בביטול תנועה מתחנת קדם הדפוס אמורה להגיע ישירות למסך השחרור"
test("paper is skipped on the way back too: undoing the move out of opening lands on the release screen, not on paper", async () => {
  const uid = `lmp-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל נייר בדרך חזרה" }));
  await raw(`insert into legacy_sync (plant_id, token_hash, mode, last_report) values ($1, $2, 'live', '{}') on conflict (plant_id) do nothing`, [p.plantId, `p-${uid}`]);
  const po = (poid: string, qty: number, type = "A", open?: string) =>
    ({ POUID: `p-${poid}`, POID: poid, CatalogID: "729100", RequestedQty: qty, Status: "InProcess", Created: "2026-11-01T08:00:00", AvailTime: "2026-11-01T09:00:00", UserID: "dana", Tags: `PO_Type⇒${type}‖`, OpenSteps: open }) as never;
  const route = (poid: string, ...names: string[]) => names.map((StepID, i) => ({ POID: poid, StepID, Sequence: i + 1 }));
  const at = (poid: string, StepID: string, qty: number) => ({ POSUID: `${poid}-${StepID}`, POID: poid, StepID, Status: "InProcess", CurrentQty: qty });
  const move = (UID: string, POIDt: string, StepIDo: string, StepIDt: string, TransferredQty: number, hour = 10) => ({ UID: `${POIDt}-${UID}`, POIDt, StepIDo, StepIDt, TransferredQty, Created: `2026-11-01T${hour}:00:00`, UserID: "dana" });
  await applyBatch(p.plantId, "live", {
    runId: "p1",
    first: true,
    last: true,
    users: [{ UserID: "dana" }],
    catalog: [{ CatalogUID: "m1", CatalogID: "729100", Description: "קמומיל" }],
    pos: [po("82000", 2850), po("82001", 1000), po("82002", 5000, "A", "הדפסה‖שטאנץ"), po("82003", 4500, "C"), po("82004", 600), po("82005", 900)],
    route: [
      ...route("82000", "נייר", "קדם דפוס", "הדפסה"),
      ...route("82001", "קדם דפוס", "נייר", "הדפסה"),
      ...route("82002", "נייר", "הדפסה", "שטאנץ"),
      ...route("82003", "נייר", "קדם דפוס", "שטאנץ"),
      ...route("82004", "נייר", "הדפסה"),
      ...route("82005", "הדפסה", "שטאנץ"),
    ],
    steps: [at("82000", "קדם דפוס", 2850), at("82001", "הדפסה", 1000), at("82002", "הדפסה", 4000), at("82002", "שטאנץ", 1000), at("82003", "קדם דפוס", 4500), at("82004", "הדפסה", 600), at("82005", "הדפסה", 900)],
    transfers: [
      move("t0", "82000", "", "קדם דפוס", 2850),
      move("t1a", "82001", "", "קדם דפוס", 1000),
      move("t1b", "82001", "קדם דפוס", "נייר", 1000, 11),
      move("t1c", "82001", "נייר", "הדפסה", 1000, 12),
      move("t2a", "82002", "", "הדפסה", 5000),
      move("t2b", "82002", "הדפסה", "שטאנץ", 1000, 11),
      move("t3", "82003", "", "קדם דפוס", 4500),
      move("t4a", "82004", "", "נייר", 600),
      move("t4b", "82004", "נייר", "הדפסה", 600, 11),
      move("t5", "82005", "שטאנץ", "הדפסה", 900),
    ],
    gilion: [
      { POID: "82003", GilionPOID: "82003", PoType: "C", CatalogID: "729100", MultQty: 2, RequestedQTY: 4500 },
      { POID: "82013", GilionPOID: "82003", PoType: "E", CatalogID: "729100", MultQty: 1, RequestedQTY: 4500 },
      { POID: "82014", GilionPOID: "82003", PoType: "E", CatalogID: "729100", MultQty: 1, RequestedQTY: 4500 },
    ],
  } as LegacyBatch);
  must(await legacyApi.setLegacyMode({ mode: "off" } as never));
  const woOf = async (no: string) => ((await raw(`select id from work_orders where plant_id = $1 and legacy_no = $2`, [p.plantId, no]))[0] as { id: string }).id;
  const stations = async (id: string) => must(await api.getJobCard(id)).stations.filter((s) => s.centerId !== "ship").map((s) => `${s.centerId}:${s.status}`);
  const statusOf = async (id: string) => ((await raw(`select status from work_orders where id = $1`, [id]))[0] as { status: string }).status;
  const transfer = async (id: string, text: string) => must(await api.getJobCard(id)).movements.find((m) => m.kind === "legacy" && !m.undone && m.summary.startsWith(`העברה: ${text}`))!;
  const onRelease = async (id: string) => must(await api.listRelease()).some((r) => r.id === id);

  // the owner's case: released and moved to prepress in the old system, paper never stopped it
  const job = await woOf("82000");
  assert.deepEqual(await stations(job), ["paper:done", "prepress:active", "print:pending"]);
  const out = await transfer(job, "פתיחה → קדם דפוס");
  assert.equal(out.canUndo, true);
  const preview = must(await api.previewUndo(out.id));
  assert.equal(preview.block, "");
  assert.deepEqual([preview.fromStation, preview.toStation, preview.toStatus], ["prepress", "", "draft"], "not back to paper");
  assert.ok(preview.effects.some((e) => /מסך השחרור/.test(e)), "the window says where it goes");
  must(await api.undoMovement({ id: out.id, reason: "שינוי כמות" } as never));
  assert.equal(await statusOf(job), "draft");
  assert.equal(await onRelease(job), true, "on the release screen");
  assert.ok(!must(await api.listOpenOrders()).some((o) => o.jobNo === "82000"), "and only there");
  assert.deepEqual(await stations(job), ["paper:active", "prepress:pending", "print:pending"], "like a job waiting for release");
  let card = must(await api.getJobCard(job));
  assert.equal(card.now.station, "", "the card doesn't say it stands at paper");
  assert.equal(card.movements.find((m) => m.summary === "שחרור לרצפה")?.undone, true, "the old release isn't in force any more");
  assert.equal(card.movements.find((m) => m.summary.startsWith("העברה: פתיחה"))?.undone, true);
  assert.ok(card.movements.some((m) => m.kind === "undo" && /שינוי כמות/.test(m.summary) && /חזרה למסך השחרור/.test(m.summary)));
  assert.equal(((await raw(`select legacy_sync from work_orders where id = $1`, [job]))[0] as { legacy_sync: boolean }).legacy_sync, false);
  // the quantity can change there, and releasing again skips paper and reaches prepress
  must(await api.saveReleaseLine({ woId: job, qty: 3000, perSheet: 1 }));
  must(await api.releaseWork([job]));
  assert.deepEqual([await statusOf(job), ...(await stations(job))], ["released", "paper:done", "prepress:active", "print:pending"]);
  card = must(await api.getJobCard(job));
  assert.equal(card.wo.qty, 3000);
  assert.equal(card.now.station, "prepress");

  // paper in the middle of the route: back past it to the station before, and paper waits again
  const mid = await woOf("82001");
  assert.deepEqual(await stations(mid), ["prepress:done", "paper:done", "print:active"]);
  const fromPaper = must(await api.previewUndo((await transfer(mid, "נייר → הדפסה")).id));
  assert.deepEqual([fromPaper.toStation, fromPaper.toStatus], ["prepress", "released"]);
  must(await api.undoMovement({ id: (await transfer(mid, "נייר → הדפסה")).id, reason: "בטעות" } as never));
  assert.deepEqual(await stations(mid), ["prepress:active", "paper:pending", "print:pending"]);
  assert.equal(await statusOf(mid), "released");

  // at two stations in the old system: the move into the later one goes back to the first, it doesn't throw the job off the floor
  const both = await woOf("82002");
  assert.deepEqual(await stations(both), ["paper:done", "print:active", "die:active"]);
  const later = await transfer(both, "הדפסה → שטאנץ");
  assert.deepEqual([must(await api.previewUndo(later.id)).toStation, must(await api.previewUndo(later.id)).toStatus], ["print", "released"]);
  must(await api.undoMovement({ id: later.id, reason: "בטעות" } as never));
  assert.deepEqual(await stations(both), ["paper:done", "print:active", "die:pending"]);
  must(await api.undoMovement({ id: (await transfer(both, "פתיחה → הדפסה")).id, reason: "בטעות" } as never));
  assert.equal(await statusOf(both), "draft");

  // a sheet goes back with its parts still held for it
  const sheet = await woOf("82003");
  must(await api.undoMovement({ id: (await transfer(sheet, "פתיחה → קדם דפוס")).id, reason: "שינוי כמות" } as never));
  assert.equal(await statusOf(sheet), "draft");
  assert.equal(must(await api.listRelease()).find((r) => r.id === sheet)?.partCount, 2);
  const kids = (await raw(`select c.status from wo_parts p join work_orders c on c.id = p.child_wo_id where p.parent_wo_id = $1`, [sheet])) as { status: string }[];
  assert.deepEqual(kids.map((k) => k.status), ["held", "held"]);

  // old moves through paper: the move out of paper goes back to release, and the one into paper with it
  const through = await woOf("82004");
  must(await api.undoMovement({ id: (await transfer(through, "נייר → הדפסה")).id, reason: "בטעות" } as never));
  assert.equal(await statusOf(through), "draft");
  assert.equal(must(await api.getJobCard(through)).movements.find((m) => m.summary.startsWith("העברה: פתיחה"))?.undone, true);

  // left a station that isn't on the route: the first station has nowhere to go, as before. Release isn't where it came from
  const offRoute = await transfer(await woOf("82005"), "שטאנץ → הדפסה");
  assert.match(must(await api.previewUndo(offRoute.id)).block, /תחנה הראשונה/);
  assert.equal(await statusOf(await woOf("82005")), "released");
});

// טיוטה שיובאה מהישנה: כל השלבים ממתינים (legacy/steps). השחרור סימן אותה ברצפה בלי שלב פעיל, והיא נעלמה מכל התורים
test("a draft imported from the old system reaches its first floor station when released, past paper", async () => {
  const uid = `lmd-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל טיוטה ישנה" }));
  await raw(`insert into legacy_sync (plant_id, token_hash, mode, last_report) values ($1, $2, 'live', '{}') on conflict (plant_id) do nothing`, [p.plantId, `d-${uid}`]);
  await applyBatch(p.plantId, "live", {
    runId: "d1",
    first: true,
    last: true,
    users: [{ UserID: "dana" }],
    catalog: [{ CatalogUID: "m1", CatalogID: "729100", Description: "קמומיל" }],
    pos: [{ POUID: "p-83000", POID: "83000", CatalogID: "729100", RequestedQty: 1000, Status: "Created", Created: "2026-11-01T08:00:00", UserID: "dana", Tags: "PO_Type⇒A‖", InRelease: 1, OpenSteps: "" } as never],
    route: ["נייר", "קדם דפוס", "הדפסה"].map((StepID, i) => ({ POID: "83000", StepID, Sequence: i + 1 })),
    steps: [],
    transfers: [],
  } as LegacyBatch);
  const job = ((await raw(`select id from work_orders where plant_id = $1 and legacy_no = '83000'`, [p.plantId]))[0] as { id: string }).id;
  const stations = async () => must(await api.getJobCard(job)).stations.filter((s) => s.centerId !== "ship").map((s) => `${s.centerId}:${s.status}`);
  assert.deepEqual(await stations(), ["paper:pending", "prepress:pending", "print:pending"], "as the import leaves it");
  must(await api.releaseWork([job]));
  assert.deepEqual(await stations(), ["paper:done", "prepress:active", "print:pending"]);
  // undoing that release brings it back exactly as it was
  const release = must(await api.getJobCard(job)).movements.find((m) => m.kind === "release")!;
  must(await api.undoMovement({ id: release.id, reason: "בטעות" } as never));
  assert.equal(must(await api.listRelease()).some((r) => r.id === job), true);
  assert.deepEqual(await stations(), ["paper:pending", "prepress:pending", "print:pending"]);
});

// בעלים 5.11: "כמות שסופקה 1324 כמות שצריך לספק בנוסף 2530 (סה"כ הזמנה 4000)", "זה בוטל בחשבשבת"
test("migration 0168 takes the returned note off job 192561 and leaves 2,530 to supply, only while it stands as it did", async () => {
  const uid = `lmf-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל החזרה" }));
  await raw(`insert into legacy_sync (plant_id, token_hash, mode, last_report) values ($1, $2, 'live', '{}') on conflict (plant_id) do nothing`, [p.plantId, `f-${uid}`]);
  await applyBatch(p.plantId, "live", {
    runId: "f1",
    first: true,
    last: true,
    users: [{ UserID: "dana" }],
    catalog: [{ CatalogUID: "m1", CatalogID: "52319", Description: "מגש" }],
    pos: [{ POUID: "p-192561", POID: "192561", CatalogID: "52319", RequestedQty: 2500, Status: "InProcess", Created: "2026-10-26T17:00:00", AvailTime: "2026-10-26T17:10:00", UserID: "dana", Tags: "PO_Type⇒A‖" } as never],
    route: ["נייר", "קדם דפוס", "הדפסה", "שטאנץ", "ממתין למשלוח"].map((StepID, i) => ({ POID: "192561", StepID, Sequence: i + 1 })),
    steps: [{ POSUID: "s-192561", POID: "192561", StepID: "הדפסה", Status: "InProcess", CurrentQty: 2500 }],
    transfers: [{ UID: "192561-t1", POIDt: "192561", StepIDo: "קדם דפוס", StepIDt: "הדפסה", TransferredQty: 2500, Created: "2026-11-01T11:58:00", UserID: "dana" }],
  } as LegacyBatch);
  const job = (await raw(`select id, order_id from work_orders where plant_id = $1 and legacy_no = '192561'`, [p.plantId]))[0] as { id: string; order_id: string };
  await raw(`update orders set qty_ordered = 4000, per_sheet = 2 where id = $1`, [job.order_id]);
  await raw(`update work_orders set qty_in_sheets = true where id = $1`, [job.id]);
  must(await legacyApi.setLegacyMode({ mode: "off" } as never));
  // what the reconcile of 1.11 wrote: 5,319 out, with the note that was returned
  const docs = [{ n: "83372", q: 4000, d: "20261021" }, { n: "83383", q: 480, d: "20261022" }, { n: "83386", q: 422, d: "20261022" }, { n: "83407", q: 422, d: "20261025" }];
  must(await api.hashReconcile({ apply: true, rows: [{ job: "192561", cat: "full", qty: 5319, docs }] } as never));
  const stateOf = async () => (await raw(`select status, qty, legacy_shipped from work_orders where id = $1`, [job.id]))[0] as { status: string; qty: number; legacy_shipped: boolean };
  assert.deepEqual([(await stateOf()).status, (await stateOf()).legacy_shipped], ["done", true]);

  const file = fileURLToPath(new URL("../../migrations/0168_job_192561_returned_note.sql", import.meta.url));
  // a job that moved on since isn't touched
  await raw(`update work_orders set qty = 2600 where id = $1`, [job.id]);
  await raw(readFileSync(file, "utf8"));
  assert.equal((await stateOf()).status, "done", "not as checked: left alone");
  await raw(`update work_orders set qty = 2500 where id = $1`, [job.id]);

  await raw(readFileSync(file, "utf8"));
  const stock = (await stockByOrder(p.plantId, [job.order_id])).get(job.order_id)!;
  assert.deepEqual([stock.taken, stock.available, stock.limit], [1324, 2530, 2530]);
  const card = must(await api.getJobCard(job.id));
  assert.equal(card.qty.shipped, 1324);
  assert.equal(card.now.station, "ship");
  assert.equal(card.wo.status, "released");
  assert.ok(card.movements.some((m) => m.kind === "undo" && /83372/.test(m.summary) && /2,530/.test(m.summary)), "written on the job");
  assert.equal(card.movements.find((m) => m.kind === "shipped")?.undone, true);
  const note = (await raw(`select internal_note, hash_status from deliveries where plant_id = $1 and doc_no = 'H192561'`, [p.plantId]))[0] as { internal_note: string; hash_status: string };
  assert.doesNotMatch(note.internal_note, /^יצא בחשבשבת: 83372/);
  assert.equal(note.hash_status, "imported", "never goes to Hashavshevet again");
  // running again changes nothing
  await raw(readFileSync(file, "utf8"));
  assert.equal((await stockByOrder(p.plantId, [job.order_id])).get(job.order_id)!.available, 2530);
});

// ההחזרה של השתיים שנתקעו בנייר לפני התיקון: רק אם הן עדיין במצב הזה, ואחרת המיגרציה לא נוגעת
test("migration 0164 returns the two stuck jobs to the release screen, only while they stand as they did", async () => {
  const uid = `lmm-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל שתי פקעות" }));
  await raw(`insert into legacy_sync (plant_id, token_hash, mode, last_report) values ($1, $2, 'live', '{}') on conflict (plant_id) do nothing`, [p.plantId, `q-${uid}`]);
  const po = (poid: string) =>
    ({ POUID: `p-${poid}`, POID: poid, CatalogID: "729100", RequestedQty: 2850, Status: "InProcess", Created: "2026-10-20T08:00:00", AvailTime: "2026-10-20T09:00:00", UserID: "dana", Tags: "PO_Type⇒A‖" }) as never;
  await applyBatch(p.plantId, "live", {
    runId: "q1",
    first: true,
    last: true,
    users: [{ UserID: "dana" }],
    catalog: [{ CatalogUID: "m1", CatalogID: "729100", Description: "קמומיל" }],
    pos: [po("192318"), po("192897C")],
    route: ["192318", "192897C"].flatMap((POID) => ["נייר", "קדם דפוס", "הדפסה"].map((StepID, i) => ({ POID, StepID, Sequence: i + 1 }))),
    steps: ["192318", "192897C"].map((POID) => ({ POSUID: `s-${POID}`, POID, StepID: "קדם דפוס", Status: "InProcess", CurrentQty: 2850 })),
    transfers: ["192318", "192897C"].map((POIDt) => ({ UID: `t-${POIDt}`, POIDt, StepIDo: "", StepIDt: "קדם דפוס", TransferredQty: 2850, Created: "2026-10-20T10:00:00", UserID: "dana" })),
  } as LegacyBatch);
  const woOf = async (no: string) => ((await raw(`select id from work_orders where plant_id = $1 and legacy_no = $2`, [p.plantId, no]))[0] as { id: string }).id;
  const [stuck, moved] = [await woOf("192318"), await woOf("192897C")];
  // what the bug left: the transfer undone, the job on the floor with paper active
  for (const id of [stuck, moved]) {
    await raw(`update route_steps set status = case when center_id = 'paper' then 'active' else 'pending' end where work_order_id = $1`, [id]);
    await raw(`update work_orders set legacy_sync = false where id = $1`, [id]);
    await raw(`update movements set undone_at = now(), undone_by = $2 where work_order_id = $1 and summary like 'העברה:%'`, [id, uid]);
    await raw(`insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot) values ($1, $2, $3, 'undo', 'ביטול: העברה · חזרה לנייר', $4, '{}')`, [crypto.randomUUID(), p.plantId, id, uid]);
  }
  // the old system had closed a later step of this one, with nothing done here: still comes back, waiting
  await raw(`update route_steps set status = 'done' where work_order_id = $1 and center_id = 'print'`, [stuck]);
  // someone worked on this one after the undo: it isn't touched
  await raw(`update route_steps set status = case when center_id = 'prepress' then 'active' when center_id = 'paper' then 'done' else 'pending' end where work_order_id = $1`, [moved]);
  const file = fileURLToPath(new URL("../../migrations/0164_paper_jobs_back_to_release.sql", import.meta.url));
  await raw(readFileSync(file, "utf8"));
  const statusOf = async (id: string) => ((await raw(`select status from work_orders where id = $1`, [id]))[0] as { status: string }).status;
  assert.equal(await statusOf(stuck), "draft");
  assert.equal(await statusOf(moved), "released", "not in the state it was asked about");
  assert.equal(must(await api.listRelease()).some((r) => r.id === stuck), true);
  const card = must(await api.getJobCard(stuck));
  assert.deepEqual(card.stations.filter((s) => s.centerId !== "ship").map((s) => `${s.centerId}:${s.status}`), ["paper:active", "prepress:pending", "print:pending"]);
  assert.ok(card.movements.some((m) => m.kind === "undo" && /מסך השחרור/.test(m.summary)), "the move is written");
  assert.equal(card.movements.find((m) => m.summary === "שחרור לרצפה")?.undone, true);
  // running again adds nothing, and it releases like any other job
  const moves = must(await api.getJobCard(stuck)).movements.length;
  await raw(readFileSync(file, "utf8"));
  assert.equal(must(await api.getJobCard(stuck)).movements.length, moves);
  must(await api.releaseWork([stuck]));
  assert.deepEqual(must(await api.getJobCard(stuck)).stations.filter((s) => s.centerId !== "ship").map((s) => `${s.centerId}:${s.status}`), ["paper:done", "prepress:active", "print:pending"]);
});

// פקע 191911 (בעלים 15.11): ההתאמה מ־1.11 רשמה 4,850 שיצאו בלי תעודה בחשבשבת, והמחסן הראה 18,150 במקום 23,000
test("migration 0191 cancels H191911 (4,850 recorded with no Hashavshevet note) and puts 23,000 back in stock, only while it stands as it did", async () => {
  const uid = `lmn-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל בלי תעודה" }));
  await raw(`insert into legacy_sync (plant_id, token_hash, mode, last_report) values ($1, $2, 'live', '{}') on conflict (plant_id) do nothing`, [p.plantId, `n-${uid}`]);
  await applyBatch(p.plantId, "live", {
    runId: "n1",
    first: true,
    last: true,
    users: [{ UserID: "dana" }],
    catalog: [{ CatalogUID: "m1", CatalogID: "5301002065H", Description: "חבק רול און" }],
    pos: [{ POUID: "p-191911", POID: "191911", CatalogID: "5301002065H", RequestedQty: 23000, Status: "InProcess", Created: "2026-10-15T18:00:00", AvailTime: "2026-10-15T18:05:00", UserID: "dana", Tags: "PO_Type⇒A‖" } as never],
    route: ["נייר", "הדבקה", "ממתין למשלוח"].map((StepID, i) => ({ POID: "191911", StepID, Sequence: i + 1 })),
    steps: [{ POSUID: "s-191911", POID: "191911", StepID: "ממתין למשלוח", Status: "InProcess", CurrentQty: 23000 }],
    transfers: [{ UID: "191911-t1", POIDt: "191911", StepIDo: "הדבקה", StepIDt: "ממתין למשלוח", TransferredQty: 23000, Created: "2026-11-01T16:30:00", UserID: "dana" }],
  } as LegacyBatch);
  const job = (await raw(`select w.id, w.order_id, o.customer from work_orders w join orders o on o.id = w.order_id where w.plant_id = $1 and w.legacy_no = '191911'`, [p.plantId]))[0] as { id: string; order_id: string; customer: string };
  await raw(`update orders set qty_ordered = 20000 where id = $1`, [job.order_id]);
  must(await legacyApi.setLegacyMode({ mode: "off" } as never));
  // what the reconcile of 1.11 wrote then (it no longer writes a row without a note)
  await raw(
    `insert into deliveries (id, plant_id, doc_no, customer, status, created_by, created_by_name, doc_date, issued_at, shipped_at, internal_note, hash_status, hash_imported_at)
     values ('d-191911', $1, 'H191911', $2, 'shipped', $3, 'תם', '2026-11-01', now(), now(), 'יצא בחשבשבת: על שורה אחרת של אותה הזמנה', 'imported', now())`,
    [p.plantId, job.customer, uid],
  );
  await raw(`insert into delivery_lines (id, delivery_id, order_id, item_code, description, qty, order_no, job_no) values ('l-191911', 'd-191911', $1, '5301002065H', 'חבק', 4850, 'PO26000586', '191911')`, [job.order_id]);
  await raw(`insert into delivery_stock_moves (id, plant_id, delivery_id, line_id, order_id, job_no, item_code, qty, kind, created_by_name) values ('mv-l-191911', $1, 'd-191911', 'l-191911', $2, '191911', '5301002065H', 4850, 'issue', 'תם')`, [p.plantId, job.order_id]);
  await raw(`insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot) values ('m-del-191911', $1, $2, 'delivered', 'יצא בחשבשבת 4,850 יח׳ · על שורה אחרת של אותה הזמנה', $3, '{}')`, [p.plantId, job.id, uid]);
  const avail = async () => (await stockByOrder(p.plantId, [job.order_id])).get(job.order_id)!.available;
  assert.equal(await avail(), 18150, "the screen the owner saw");

  const file = fileURLToPath(new URL("../../migrations/0191_job_191911_no_note.sql", import.meta.url));
  await raw(`update delivery_lines set qty = 4851 where id = 'l-191911'`);
  await raw(readFileSync(file, "utf8"));
  assert.equal(((await raw(`select status from deliveries where id = 'd-191911'`))[0] as { status: string }).status, "shipped", "not as checked: left alone");
  await raw(`update delivery_lines set qty = 4850 where id = 'l-191911'`);

  await raw(readFileSync(file, "utf8"));
  assert.equal(await avail(), 23000);
  const doc = (await raw(`select status, hash_status, cancelled_by_name from deliveries where id = 'd-191911'`))[0] as { status: string; hash_status: string; cancelled_by_name: string };
  assert.deepEqual([doc.status, doc.hash_status, doc.cancelled_by_name], ["cancelled", "imported", "מערכת"]);
  const card = must(await api.getJobCard(job.id));
  assert.equal(card.qty.shipped, 0);
  assert.equal(card.movements.find((m) => m.kind === "delivered")?.undone, true);
  assert.ok(card.movements.some((m) => m.kind === "undo" && /23,000/.test(m.summary)), "written on the job");
  // running again changes nothing
  await raw(readFileSync(file, "utf8"));
  assert.equal(await avail(), 23000);
  assert.equal(((await raw(`select count(*)::int as n from delivery_stock_moves where delivery_id = 'd-191911'`))[0] as { n: number }).n, 2);
});
