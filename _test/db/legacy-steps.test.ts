// ניתוב, דיווחים וגיליון מהמערכת הישנה: תחנה לפי שם (פוייל = פויל), סטטוס תחנה, דיווח לכל תחנה עם מכונה ומפעיל,
// מכונה לא מוכרת נעצרת לשאלה, היסטוריה לקריאה בלבד, וגיליון C עם חלקי E.
import * as legacyApi from "./legacy-api.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { applyBatch, type LegacyBatch } from "@/modules/legacy/server/sync.server";
import { buildRoute, buildRuns } from "@/modules/legacy/rules/steps";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const centers: Record<string, string> = { "נייר": "paper", "הדפסה": "print", "פויל": "foil", "שטאנץ": "die", "ממתין למשלוח": "ship" };
const centerOf = (n: string) => centers[n] ?? "";

test("route rules: order by sequence, alias, second pass, where the work is now", () => {
  const route = [
    { POID: "1", StepID: "שטאנץ", Sequence: 3 },
    { POID: "1", StepID: "נייר", Sequence: 1 },
    { POID: "1", StepID: "פוייל", Sequence: 2 },
    { POID: "1", StepID: "פוייל", Sequence: 4, Rework: 1 },
    { POID: "1", StepID: "קבלה מוזרה", Sequence: 5 },
  ];
  const steps = [
    { POSUID: "a", POID: "1", StepID: "נייר", Status: "Closed", CurrentQty: 0 },
    { POSUID: "b", POID: "1", StepID: "פוייל", Status: "Closed", CurrentQty: 0 },
    { POSUID: "c", POID: "1", StepID: "שטאנץ", Status: "InProcess", CurrentQty: 900 },
  ];
  const r = buildRoute("released", route, steps, centerOf);
  assert.deepEqual(r.unknown, ["קבלה מוזרה"], "an unknown station is reported, not dropped silently");
  assert.deepEqual(r.positions.map((p) => `${p.centerId}:${p.status}:${p.rework}`), ["paper:done:false", "foil:done:false", "die:active:false", "foil:pending:true"]);
  assert.ok(buildRoute("done", route, steps, centerOf).positions.every((p) => p.status === "done"));
  assert.ok(buildRoute("draft", route, steps, centerOf).positions.every((p) => p.status === "pending"));

  const runs = buildRuns(r.positions, steps, [
    { POID: "1", StepID: "פוייל", Qty: 500, Created: "2026-05-02T10:00:00", UserID: "dana" },
    { POID: "1", StepID: "פוייל", Qty: 450, Created: "2026-05-02T12:00:00", UserID: "moshe" },
  ], [{ POID: "1", StepID: "פוייל", Qty: 30, Created: "2026-05-02T11:00:00", UserID: "dana" }], [
    { POID: "1", StepID: "פוייל", MachineID: "FOIL1", Created: "2026-05-02T09:00:00" },
  ]);
  assert.deepEqual(runs.map((x) => [x.centerId, x.good, x.scrap, x.machine, x.operator, x.startedAt, x.finishedAt]), [
    ["foil", 950, 30, "FOIL1", "moshe", "2026-05-02T09:00:00", "2026-05-02T12:00:00"],
  ]);
});

test("old work order comes with its route, station reports, history and combination parts", async () => {
  const uid = `lst-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל ניתוב ישן" }));
  await raw(`insert into legacy_sync (plant_id, token_hash, mode) values ($1, 'x', 'dry') on conflict (plant_id) do nothing`, [p.plantId]);
  const po = (POID: string, Status: string, over = {}) => ({ POUID: `u-${POID}`, POID, CatalogID: "BOX1", RequestedQty: 1000, Status, Created: "2026-05-01T08:00:00", AvailTime: "2026-05-01T09:00:00", UserID: "dana", CustomerName: "לקוח ישן", ...over });
  const batch = (runId: string): LegacyBatch => ({
    runId,
    first: true,
    last: true,
    cutoff: "2025-10-04",
    users: [{ UserID: "dana", Description: "דנה" }],
    catalog: [{ CatalogUID: "c1", CatalogID: "BOX1", Description: "קופסה" }],
    pos: [po("E1", "Completed"), po("E2", "Completed"), po("C9", "InProcess", { Created: "2026-05-01T08:30:00" })],
    route: [
      { POID: "C9", StepID: "הדפסה", Sequence: 1 },
      { POID: "C9", StepID: "פוייל", Sequence: 2 },
      { POID: "C9", StepID: "שטאנץ", Sequence: 3 },
    ],
    steps: [
      { POSUID: "s1", POID: "C9", StepID: "הדפסה", Status: "Closed", CurrentQty: 0, EndTime: "2026-05-02T16:00:00" },
      { POSUID: "s2", POID: "C9", StepID: "פוייל", Status: "InProcess", CurrentQty: 400 },
    ],
    produced: [{ POID: "C9", StepID: "הדפסה", Qty: 1000, Created: "2026-05-02T15:00:00", UserID: "dana" }],
    scrap: [{ POID: "C9", StepID: "הדפסה", Qty: 20, Created: "2026-05-02T15:30:00", UserID: "dana" }],
    machineUses: [{ POID: "C9", StepID: "הדפסה", MachineID: "KBA-OLD", Created: "2026-05-02T10:00:00", UserID: "dana" }],
    transfers: [{ UID: "t1", POIDt: "C9", StepIDo: "הדפסה", StepIDt: "פוייל", TransferredQty: 1000, Created: "2026-05-02T16:00:00", UserID: "dana" }],
    undos: [{ UID: "u1", POID: "C9", TransactionCode: "TR", FromStepID: "פוייל", ToStepID: "שטאנץ", FromQty: 400, UndoCreated: "2026-05-03T08:00:00", UndoUserID: "dana" }],
    stepTags: [{ POID: "C9", StepID: "הדפסה", TagDefId: "Qa_Manager_Approved", Value: "אישור טלפוני" }],
    gilion: [
      { POID: "E1", GilionPOID: "C9", PoType: "E", MultQty: 2 },
      { POID: "E2", GilionPOID: "C9", PoType: "E", MultQty: 1 },
      { POID: "C9", GilionPOID: "C9", PoType: "C", MultQty: 3 },
    ],
  });
  // משתמש: עובד נוכחי
  must(await legacyApi.decideLegacyIssue({ kind: "user", oldValue: "dana", decision: "member", newValue: "" }));
  // יבש: מכונה ישנה שלא קיימת בחדשה לא עוצרת — תיווצר בשמה
  let r = await applyBatch(p.plantId, "dry", batch("r1"));
  assert.equal(r.workOrders.stopped, 0);
  assert.equal(r.cutoff, "2025-10-04", "the cutoff is recorded");
  r = await applyBatch(p.plantId, "live", batch("r3"));
  assert.equal(r.steps?.routes, 1);
  assert.equal(r.steps?.runs, 1);

  const wo = (await raw(`select id, status, sheet_ups from work_orders where plant_id = $1 and legacy_no = 'C9'`, [p.plantId]))[0] as any;
  assert.equal(wo.status, "released");
  const steps = await raw(`select center_id, status from route_steps where work_order_id = $1 order by seq`, [wo.id]);
  assert.deepEqual(steps.map((s: any) => `${s.center_id}:${s.status}`), ["print:done", "foil:active", "die:pending"]);
  const run = (await raw(`select r.good_qty, r.scrap_qty, m.name as machine, m.center_id, r.phase, r.finished_at is not null as done from runs r join machines m on m.id = r.machine_id where r.work_order_id = $1`, [wo.id]))[0] as any;
  assert.deepEqual([run.good_qty, run.scrap_qty, run.machine, run.center_id, run.phase, run.done], [1000, 20, "KBA-OLD", "print", "done", true]);
  const moves = (await raw(`select summary from movements where work_order_id = $1 and kind = 'legacy' order by created_at`, [wo.id])).map((m: any) => m.summary);
  assert.ok(moves.some((m: string) => /העברה: הדפסה → פויל · 1000 יח׳/.test(m)));
  assert.ok(moves.some((m: string) => /בוטל בישנה: העברה בין תחנות · פויל → שטאנץ/.test(m)));
  assert.ok(moves.some((m: string) => /הדפסה: אישור QA: אישור טלפוני/.test(m)));
  // גיליון: C היא קומבינציה, E1 ו־E2 חלקים בה עם יח׳ במבלט
  assert.equal(wo.sheet_ups, 3);
  const parts = await raw(`select w.legacy_no, p.ups from wo_parts p join work_orders w on w.id = p.child_wo_id where p.parent_wo_id = $1 order by w.legacy_no`, [wo.id]);
  assert.deepEqual(parts.map((x: any) => `${x.legacy_no}:${x.ups}`), ["E1:2", "E2:1"]);
  // סנכרון חוזר לא מכפיל
  await applyBatch(p.plantId, "live", batch("r4"));
  assert.equal(((await raw(`select count(*)::int as n from runs where work_order_id = $1`, [wo.id]))[0] as any).n, 1);
  assert.equal(((await raw(`select count(*)::int as n from wo_parts where parent_wo_id = $1`, [wo.id]))[0] as any).n, 2);
  assert.equal(((await raw(`select count(*)::int as n from movements where work_order_id = $1 and summary like 'העברה:%'`, [wo.id]))[0] as any).n, 1);
});

test("a station report by a former worker of the old system (משתמש עבר) comes in with the worker's name — 1.11: the 2022 re-import stopped on it", async () => {
  const uid = `lsp-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל עובד עבר" }));
  await raw(`insert into legacy_sync (plant_id, token_hash, mode) values ($1, $2, 'live') on conflict (plant_id) do nothing`, [p.plantId, uid]);
  // yossi בלי החלטה = משתמש עבר (רק בטבלת משתמשי העבר, בלי חשבון)
  const r = await applyBatch(p.plantId, "live", {
    runId: "p1",
    first: true,
    last: true,
    users: [{ UserID: "yossi", Description: "יוסי" }],
    catalog: [{ CatalogUID: "c1", CatalogID: "BOX7", Description: "קופסה" }],
    pos: [{ POUID: "u-P7", POID: "P7", CatalogID: "BOX7", RequestedQty: 500, Status: "InProcess", Created: "2022-03-01T08:00:00", AvailTime: "2022-03-01T09:00:00", UserID: "yossi", CustomerName: "לקוח ישן" }],
    route: [
      { POID: "P7", StepID: "הדפסה", Sequence: 1 },
      { POID: "P7", StepID: "פוייל", Sequence: 2 },
    ],
    steps: [
      { POSUID: "s1", POID: "P7", StepID: "הדפסה", Status: "Closed", CurrentQty: 0, EndTime: "2022-03-02T16:00:00" },
      { POSUID: "s2", POID: "P7", StepID: "פוייל", Status: "InProcess", CurrentQty: 500 },
    ],
    produced: [{ POID: "P7", StepID: "הדפסה", Qty: 500, Created: "2022-03-02T15:00:00", UserID: "yossi" }],
  });
  assert.equal(r.users.past, 1);
  assert.equal(r.steps?.runs, 1);
  const run = (await raw(
    `select n.display_name, n.active from runs r join work_orders w on w.id = r.work_order_id
     join people_names n on n.user_id = r.operator_id and n.plant_id = r.plant_id where w.plant_id = $1 and w.legacy_no = 'P7'`,
    [p.plantId],
  ))[0] as any;
  assert.deepEqual([run?.display_name, run?.active], ["יוסי", false], "the report shows who worked, a former worker");
});

test("combination link does not depend on order: sheet first, children in a later batch", async () => {
  const uid = `lso-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל סדר גיליון" }));
  await raw(`insert into legacy_sync (plant_id, token_hash, mode) values ($1, 'y', 'live') on conflict (plant_id) do nothing`, [p.plantId]);
  const po = (POID: string) => ({ POUID: `o-${POID}`, POID, CatalogID: "QW1", RequestedQty: 1000, Status: "InProcess", Created: "2026-04-13T08:00:00", UserID: "dana", CustomerName: "מדבקות" });
  const gilion = [
    { POID: "175385C", GilionPOID: "175385C", PoType: "C", MultQty: 20 },
    { POID: "175385", GilionPOID: "175385C", PoType: "E", MultQty: 4 },
    { POID: "175386", GilionPOID: "175385C", PoType: "E", MultQty: 2 },
  ];
  const base = { first: true, last: true, users: [{ UserID: "dana" }], catalog: [{ CatalogUID: "q", CatalogID: "QW1", Description: "קופסת QWEBT" }] };
  // הגיליון קודם, בלי הבנים
  await applyBatch(p.plantId, "live", { ...base, runId: "o1", pos: [po("175385C")], gilion: gilion.filter((g) => g.PoType === "C" || g.GilionPOID === "175385C") });
  // הבנים באצווה אחרת
  await applyBatch(p.plantId, "live", { ...base, runId: "o2", pos: [po("175385"), po("175386")], gilion });
  const sheet = (await raw(`select id, sheet_ups from work_orders where plant_id = $1 and legacy_no = '175385C'`, [p.plantId]))[0] as any;
  const parts = await raw(`select w.legacy_no, p.ups from wo_parts p join work_orders w on w.id = p.child_wo_id where p.parent_wo_id = $1 order by w.legacy_no`, [sheet.id]);
  assert.deepEqual(parts.map((x: any) => `${x.legacy_no}:${x.ups}`), ["175385:4", "175386:2"]);
  assert.equal(sheet.sheet_ups, 20, "units per sheet from the sheet row");
});

test("open in the old system = work at a station; released without work is closed; unreleased from the last year is a draft", async () => {
  const uid = `lop-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל פתוחות" }));
  await raw(`insert into legacy_sync (plant_id, token_hash, mode) values ($1, $2, 'live') on conflict (plant_id) do nothing`, [p.plantId, `z-${uid}`]);
  const po = (POID: string, Status: string, AtStation: number, Released: string, Created = "2026-05-01T08:00:00") => ({ POUID: `q-${POID}`, POID, CatalogID: "QW1", RequestedQty: 100, Status, Created, UserID: "dana", AtStation, Released });
  await applyBatch(p.plantId, "live", {
    runId: "op", first: true, last: true, cutoff: "2025-10-04",
    users: [{ UserID: "dana" }], catalog: [{ CatalogUID: "q", CatalogID: "QW1", Description: "x" }],
    pos: [po("A1", "InProcess", 1, "true"), po("A2", "InProcess", 0, "true"), po("A3", "Created", 0, "false"), po("A4", "Created", 0, "false", "2024-01-01T08:00:00"), po("A5", "Created", 1, "true")],
  });
  const rows = await raw(`select legacy_no, status from work_orders where plant_id = $1 and legacy_no like 'A%' order by legacy_no`, [p.plantId]);
  assert.deepEqual(rows.map((r: any) => `${r.legacy_no}:${r.status}`), ["A1:released", "A2:done", "A3:draft", "A4:done", "A5:released"]);
  const note = (await raw(`select summary from movements m join work_orders w on w.id = m.work_order_id where w.legacy_no = 'A2' and w.plant_id = $1 and m.id like 'lgx-%'`, [p.plantId]))[0] as any;
  assert.match(note.summary, /נסגרה בייבוא/);
});

test("screens like the old system: every station with an open step is active; nothing open — whatever the old screens say", () => {
  const route = [
    { POID: "1", StepID: "נייר", Sequence: 1 },
    { POID: "1", StepID: "הדפסה", Sequence: 2 },
    { POID: "1", StepID: "פוייל", Sequence: 3 },
    { POID: "1", StepID: "שטאנץ", Sequence: 4 },
    { POID: "1", StepID: "ממתין למשלוח", Sequence: 5 },
  ];
  const steps = [
    { POSUID: "a", POID: "1", StepID: "נייר", Status: "Closed", CurrentQty: 0 },
    { POSUID: "b", POID: "1", StepID: "הדפסה", Status: "InProcess", CurrentQty: 300 },
    { POSUID: "c", POID: "1", StepID: "פוייל", Status: "Closed", CurrentQty: 0 },
    { POSUID: "d", POID: "1", StepID: "ממתין למשלוח", Status: "Available", CurrentQty: 200 },
  ];
  // הפקע מוצגת בישנה גם בהדפסה וגם בממתין למשלוח (חלק מהכמות כבר עבר)
  const r = buildRoute("released", route, steps, centerOf, ["הדפסה", "ממתין למשלוח"]);
  assert.deepEqual(r.positions.map((p) => `${p.centerId}:${p.status}`), ["paper:done", "print:active", "foil:done", "die:pending", "ship:active"]);
  // "פוייל" במסך הישן = פויל בחדשה
  const f = buildRoute("released", route, steps, centerOf, ["פוייל"]);
  assert.deepEqual(f.positions.filter((p) => p.status === "active").map((p) => p.centerId), ["foil"]);
});

test("a job standing in the old system at a station outside its route is at that station here too (192785: opened straight to packing)", () => {
  const stations: Record<string, string> = { "נייר": "paper", "שטאנץ": "die", "הדבקה": "glue", "אריזה": "pack", "ממתין למשלוח": "ship" };
  const of = (n: string) => stations[n] ?? "";
  const route = [
    { POID: "1", StepID: "נייר", Sequence: 1 },
    { POID: "1", StepID: "שטאנץ", Sequence: 2 },
    { POID: "1", StepID: "הדבקה", Sequence: 3 },
    { POID: "1", StepID: "ממתין למשלוח", Sequence: 4 },
  ];
  const steps = [{ POSUID: "a", POID: "1", StepID: "אריזה", Status: "InProcess", CurrentQty: 19500 }];
  assert.deepEqual(buildRoute("released", route, steps, of, ["אריזה"]).positions.map((p) => `${p.centerId}:${p.status}`), ["paper:done", "die:done", "glue:done", "pack:active", "ship:pending"]);
  // next to a station on the route: both, as in the old system
  assert.deepEqual(buildRoute("released", route, steps, of, ["הדבקה", "אריזה"]).positions.filter((p) => p.status === "active").map((p) => p.centerId), ["glue", "pack"]);
  // a station with no match here doesn't invent anything; a job not on the floor doesn't change
  assert.equal(buildRoute("released", route, steps, of, ["אולם חדש"]).positions.length, 4);
  assert.equal(buildRoute("draft", route, steps, of, ["אריזה"]).positions.length, 4);
  assert.equal(buildRoute("done", route, steps, of, ["אריזה"]).positions.length, 4);
});

test("combination whose children exist only in the sheet table (no job in the old system yet): held children, hidden from opening; the real job later takes them over", async () => {
  const uid = `lsh-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל בנים בגיליון" }));
  await raw(`insert into legacy_sync (plant_id, token_hash, mode) values ($1, 'h', 'live') on conflict (plant_id) do nothing`, [p.plantId]);
  const po = (POID: string) => ({ POUID: `h-${POID}`, POID, CatalogID: "QW1", RequestedQty: 1000, Status: "InProcess", Created: "2026-09-13T08:00:00", UserID: "dana", CustomerName: "מדבקות", OpenSteps: "הדפסה" });
  const gilion = [
    { POID: "191161C", GilionPOID: "191161C", PoType: "C", MultQty: 6 },
    { POID: "191161", GilionPOID: "191161C", PoType: "E", MultQty: 4, CatalogID: "QW1", RequestedQTY: 4000 },
    { POID: "191162", GilionPOID: "191161C", PoType: "E", MultQty: 2, CatalogID: "QW2", RequestedQTY: 2000 },
  ];
  const base = { first: true, last: true, users: [{ UserID: "dana" }], catalog: [{ CatalogUID: "q", CatalogID: "QW1", Description: "קופסת QWEBT" }] };
  await applyBatch(p.plantId, "live", { ...base, runId: "h1", pos: [po("191161C")], gilion });
  const sheet = (await raw(`select id, sheet_ups from work_orders where plant_id = $1 and legacy_no = '191161C'`, [p.plantId]))[0] as any;
  const parts = async () =>
    (await raw(`select w.legacy_no, w.status, p.ups, p.qty from wo_parts p join work_orders w on w.id = p.child_wo_id where p.parent_wo_id = $1 order by w.legacy_no`, [sheet.id])).map((x: any) => `${x.legacy_no}:${x.status}:${x.ups}:${x.qty}`);
  assert.deepEqual(await parts(), ["191161:held:4:4000", "191162:held:2:2000"]);
  assert.equal(sheet.sheet_ups, 6);
  // לא במסך הפתיחה (בישנה E מוסתרת שם)
  const open = must(await api.listOpenOrders());
  assert.ok(!open.some((o: any) => ["QW2"].includes(o.itemCode) || /19116[12]/.test(String(o.jobNo))), "held children are not on the opening screen");
  // סנכרון חוזר לא מכפיל
  await applyBatch(p.plantId, "live", { ...base, runId: "h2", pos: [po("191161C")], gilion });
  assert.equal(((await raw(`select count(*)::int as n from work_orders where plant_id = $1 and legacy_no in ('191161', '191162')`, [p.plantId]))[0] as any).n, 2);
  // הפיצול בישנה: נוצרה פקע E — ממשיכה את הבן המוחזק, לא פקע נוספת
  await applyBatch(p.plantId, "live", { ...base, runId: "h3", pos: [{ ...po("191161"), RequestedQty: 4100 }], gilion });
  assert.equal(((await raw(`select count(*)::int as n from work_orders where plant_id = $1 and legacy_no = '191161'`, [p.plantId]))[0] as any).n, 1);
  assert.equal(((await raw(`select qty from work_orders where plant_id = $1 and legacy_no = '191161'`, [p.plantId]))[0] as any).qty, 4100);
  assert.equal((await parts()).length, 2);
});

test("178189C: the old query shows יח.לגיליון 6 and פ.גיליון (cut) 1 — the imported combination has 6 places (not 1+1) and cut 1; a cut of 2 comes as 2; a copy into a new 3-job combination starts at 6 → 2/2/2", async () => {
  const uid = `lcs-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל 178189C" }));
  await raw(`insert into legacy_sync (plant_id, token_hash, mode) values ($1, $2, 'live') on conflict (plant_id) do nothing`, [p.plantId, `z-${uid}`]);
  const po = (POID: string, Tags = "") => ({ POUID: `k-${POID}`, POID, CatalogID: "PAC11002-A1C", RequestedQty: 1250, Status: "InProcess", Created: "2026-07-07T12:35:00", UserID: "dana", CustomerName: "לקוח ט", CustomerOrderNumber: "UDO2601038", Tags });
  const base = { first: true, last: true, users: [{ UserID: "dana" }], catalog: [{ CatalogUID: "k", CatalogID: "PAC11002-A1C", Description: "GENERIC PACKAGE,COM MODULE" }] };
  await applyBatch(p.plantId, "live", {
    ...base,
    runId: "k1",
    pos: [po("178189C", "PO_ITEMS_IN_SHEET⇒6‖CU_SPLIT_GILION⇒1‖"), po("178190"), po("178191"), po("178200", "PO_ITEMS_IN_SHEET⇒20‖CU_SPLIT_GILION⇒2‖")],
    route: [
      { POID: "178189C", StepID: "הדפסה", Sequence: 1 },
      { POID: "178189C", StepID: "שטאנץ", Sequence: 2 },
    ],
    steps: [{ POSUID: "k1", POID: "178189C", StepID: "הדפסה", Status: "InProcess", CurrentQty: 1250 }],
    gilion: [
      { POID: "178189C", GilionPOID: "178189C", PoType: "C", MultQty: 1 },
      { POID: "178190", GilionPOID: "178189C", PoType: "E", MultQty: 1 },
      { POID: "178191", GilionPOID: "178189C", PoType: "E", MultQty: 1 },
    ],
  });
  const head = (await raw(`select w.id, w.sheet_ups, w.sheet_cut, w.qty from work_orders w where w.plant_id = $1 and w.legacy_no = '178189C'`, [p.plantId]))[0] as any;
  assert.deepEqual([head.sheet_ups, head.sheet_cut], [6, 1], "יח.לגיליון 6, פ.גיליון 1 — as in the old query");
  assert.equal(head.qty * head.sheet_ups, 7500, "1,250 sheets × 6 = 7,500 — the old balance");
  const parts = await raw(`select w.legacy_no, p.ups from wo_parts p join work_orders w on w.id = p.child_wo_id where p.parent_wo_id = $1 order by w.legacy_no`, [head.id]);
  assert.deepEqual(parts.map((x: any) => `${x.legacy_no}:${x.ups}`), ["178190:1", "178191:1"], "the parts keep their places from the old sheet table");
  // מה שיובא לפני התיקון (1+1 = 2) — המיגרציה מחזירה ל־6
  await raw(`update work_orders set sheet_ups = 2 where id = $1`, [head.id]);
  await raw(`update work_orders set legacy_sync = true where id = $1`, [head.id]);
  const fs = await import("node:fs");
  // כמו בהרצת מיגרציות: קובץ בטרנזקציה אחת
  const { withTransaction } = await import("@/lib/db");
  const statements = fs.readFileSync("migrations/0079_legacy_combo_sheet.sql", "utf8").replace(/^--.*$/gm, "").split(";").map((x) => x.trim()).filter(Boolean);
  await withTransaction(async (tx) => {
    for (const st of statements) await tx.query(st);
  });
  assert.deepEqual(Object.values((await raw(`select sheet_ups, legacy_sync from work_orders where id = $1`, [head.id]))[0] as any), [6, true], "the migration fixes what was imported as 2, and the job stays synced");
  // נותקה מהסנכרון (נצפו לה הוראות) והסתיימה — 0080 מתקנת גם אותה
  await raw(`update work_orders set sheet_ups = 2, status = 'done', legacy_sync = false where id = $1`, [head.id]);
  const st80 = fs.readFileSync("migrations/0080_legacy_combo_sheet_detached.sql", "utf8").replace(/^--.*$/gm, "").split(";").map((x) => x.trim()).filter(Boolean);
  await withTransaction(async (tx) => {
    for (const st of st80) await tx.query(st);
  });
  assert.equal(((await raw(`select sheet_ups from work_orders where id = $1`, [head.id]))[0] as any).sheet_ups, 6, "a detached finished combination is fixed too");
  await raw(`update work_orders set status = 'released' where id = $1`, [head.id]);
  const cut2 = (await raw(`select sheet_cut from work_orders where plant_id = $1 and legacy_no = '178200'`, [p.plantId]))[0] as any;
  assert.equal(cut2.sheet_cut, 2, "פ.גיליון 2 → cut 2");

  // העתקה לקומבינציה חדשה של 3 פקעות (כמו COMB/0009): מתחילה מ־6 — 2/2/2, 1,000 גיליונות
  const orders = [];
  for (const i of [1, 2, 3]) {
    const jobNo = String(650000 + Math.floor(Math.random() * 99999));
    orders.push(must(await api.createOrder({ jobNo, orderNo: "UDO2602050", customer: "לקוח ט", itemCode: `PAC11002-A1-${i}`, description: "PAC", qty: 2000, gross: 2000, dueDate: "2026-11-02" })).id);
  }
  const combo = must(await api.mergeOrders({ name: "COMB", sourceWoId: head.id, parts: orders.map((orderId) => ({ orderId, qty: 2000, ups: 1 })) }));
  const line = must(await api.listRelease()).find((l) => l.id === combo.id)!;
  assert.deepEqual([line.perSheet + line.emptySlots, line.cut, line.qty], [6, 1, 1000]);
  const ups = await raw(`select ups, qty from wo_parts where parent_wo_id = $1 order by item_code`, [combo.id]);
  assert.deepEqual(ups.map((u: any) => [u.ups, u.qty]), [[2, 2000], [2, 2000], [2, 2000]], "sheets × places = exactly 2,000 each");
});

test("168469C (Custf 203811): פ.גיליון 69 comes as cut 69 (not capped at 50) and a copy from the combination carries it; old E jobs — also one whose sheet is not here (172177) — are not offered for copy and cannot be copied", async () => {
  const uid = `lce-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל 168469C" }));
  await raw(`insert into legacy_sync (plant_id, token_hash, mode) values ($1, $2, 'live') on conflict (plant_id) do nothing`, [p.plantId, `e-${uid}`]);
  const po = (POID: string, CatalogID: string, Tags: string) => ({ POUID: `e-${POID}`, POID, CatalogID, RequestedQty: 21800, Status: "InProcess", Created: "2026-01-21T17:14:00", UserID: "dana", CustomerName: "תה לקוח ו (ישראל) בע\"מ", CustomerOrderNumber: "4500043084", Tags });
  await applyBatch(p.plantId, "live", {
    first: true,
    last: true,
    runId: "e1",
    users: [{ UserID: "dana" }],
    catalog: [{ CatalogUID: "e1", CatalogID: "203811", Description: "חוצץ קופ 100/1.5" }, { CatalogUID: "e2", CatalogID: "203811C", Description: "חוצץ קופ 100/1.5" }],
    pos: [po("168469C", "203811C", "PO_ITEMS_IN_SHEET⇒1‖CU_SPLIT_GILION⇒69‖PO_Type⇒C‖"), po("168469", "203811", "PO_Type⇒E‖"), po("172177", "203811", "PO_Type⇒E‖")],
    route: [
      { POID: "168469C", StepID: "נייר", Sequence: 1 },
      { POID: "168469C", StepID: "שטאנץ", Sequence: 2 },
      { POID: "172177", StepID: "שטאנץ", Sequence: 1 },
    ],
    steps: [
      { POSUID: "e1", POID: "168469C", StepID: "נייר", Status: "InProcess", CurrentQty: 21800 },
      { POSUID: "e2", POID: "172177", StepID: "שטאנץ", Status: "InProcess", CurrentQty: 21800 },
    ],
    gilion: [
      { POID: "168469C", GilionPOID: "168469C", PoType: "C", MultQty: 1 },
      { POID: "168469", GilionPOID: "168469C", PoType: "E", MultQty: 1 },
    ],
  });
  const wo = async (legacy: string) => (await raw(`select id, sheet_cut from work_orders where plant_id = $1 and legacy_no = $2`, [p.plantId, legacy]))[0] as any;
  const combo = await wo("168469C");
  assert.equal(combo.sheet_cut, 69, "פ.גיליון 69 → cut 69");
  const lonePart = await wo("172177");
  assert.ok(lonePart, "the E job whose sheet is not in the new system is imported on its own");
  // הזמנה חדשה לאותו מוצר
  const jobNo = String(700000 + Math.floor(Math.random() * 99999));
  const fresh = must(await api.createOrder({ jobNo, orderNo: "4500047465", customer: "תה לקוח ו (ישראל) בע\"מ", itemCode: "203811", description: "חוצץ קופ 100/1.5", qty: 1000000, gross: 1000000, dueDate: "2026-11-27" })).id;
  const offered = must(await api.suggestCopyJobs(fresh)).hits.map((h) => h.woId);
  assert.ok(!offered.includes(lonePart.id), "an old E job is not offered");
  assert.ok(!offered.includes((await wo("168469")).id), "nor a linked E part");
  assert.ok(offered.includes(combo.id), "the combination is offered");
  assert.ok(!must(await api.searchCopyJobs("203811")).some((h) => h.woId === lonePart.id), "not in the free search either");
  const refused = await api.advanceOrder({ orderId: fresh, qty: 1000000, gross: 1000000, sourceWoId: lonePart.id });
  assert.ok(!refused.ok && /סוג E/.test(refused.error), "copying from an E job is refused");
  const { id } = must(await api.advanceOrder({ orderId: fresh, qty: 1000000, gross: 1000000, sourceWoId: combo.id }));
  assert.equal(((await raw(`select sheet_cut from work_orders where id = $1`, [id]))[0] as any).sheet_cut, 69, "the copy carries the cut (פ.גיליון)");
});

test("old prepress jobs (owner 1.11: 'אפשר למחוק את פקעות קדם הייצור'): the import doesn't bring a closed one, the owner deletes those already here after seeing how many, and one that's still open or has work stays", async () => {
  const uid = `lpd-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל מחיקת קדם ייצור" }));
  await raw(`insert into legacy_sync (plant_id, token_hash, mode) values ($1, $2, 'live') on conflict (plant_id) do nothing`, [p.plantId, `d-${uid}`]);
  const po = (POID: string, Tags: string, Status = "Completed") => ({ POUID: `d-${POID}`, POID, CatalogID: "729002", RequestedQty: 1, Status, Created: "2026-03-09T12:57:00", UserID: "dana", CustomerName: "לקוח", Tags });
  const prepressTags = "PO_Type⇒A‖PO_PRE_PRESS⇒true‖";
  const route = (POID: string, StepID: string) => ({ POID, StepID, Sequence: 1 });
  const base = { first: true, last: true, users: [{ UserID: "dana" }], catalog: [{ CatalogUID: "d1", CatalogID: "729002", Description: "פריט" }], steps: [], gilion: [], produced: [{ POID: "172601", StepID: "שטאנץ", Qty: 5, Created: "2026-03-10T10:00:00", UserID: "dana", Reason: "" }] };
  // new: a closed prepress job isn't imported; a regular one and a prepress job with reported work are
  await applyBatch(p.plantId, "live", { ...base, runId: "d1", pos: [po("1003300", prepressTags), po("172600", "PO_Type⇒A‖"), po("172601", prepressTags)], route: [route("1003300", "קדם דפוס"), route("172600", "שטאנץ"), route("172601", "שטאנץ")] });
  const jobs = async () => ((await raw(`select legacy_no from work_orders where plant_id = $1 and coalesce(legacy_no, '') <> '' order by legacy_no`, [p.plantId])) as { legacy_no: string }[]).map((r) => r.legacy_no);
  assert.deepEqual(await jobs(), ["172600", "172601"]);

  // already here from the import before this rule
  const old = async (no: string, status: string) => {
    const orderId = crypto.randomUUID();
    const woId = crypto.randomUUID();
    await raw(`insert into orders (id, plant_id, job_no, order_no, customer, item_code, description, qty_ordered, qty_for_wo, gross_qty, due_date, created_by, spec) values ($1, $2, $3, '', 'לקוח', '729002', 'פריט', 1, 1, 1, '2026-03-09', $4, '{}')`, [orderId, p.plantId, no, uid]);
    await raw(`insert into work_orders (id, plant_id, wo_no, order_id, qty, gross_qty, status, created_by, legacy_no) values ($1, $2, $3, $4, 1, 1, $5, $6, $3)`, [woId, p.plantId, no, orderId, status, uid]);
    await raw(`insert into route_steps (id, work_order_id, center_id, seq, status) values ($1, $2, 'prepress', 1, $3)`, [crypto.randomUUID(), woId, status === "done" ? "done" : "active"]);
    return { orderId, woId };
  };
  const a = await old("1003256", "done");
  const b = await old("1003255", "done");
  await old("1003254", "released");
  // the prepress series, with a full route that never ran
  const c = await old("1002918", "done");
  await raw(`insert into route_steps (id, work_order_id, center_id, seq, status) values ($1, $2, 'die', 2, 'done')`, [crypto.randomUUID(), c.woId]);
  assert.deepEqual(must(await legacyApi.previewLegacyPrepress()), { deletable: 3, sample: ["1002918", "1003255", "1003256"], open: 1, withWork: 0 });
  assert.ok(!must(await api.searchCopyJobs("1002918")).some((h) => h.woId === c.woId), "the series isn't offered for copy");

  // only the owner, only with the right number
  const sales = `lpd-s-${crypto.randomUUID().slice(0, 6)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'מוכר', $2, true)`, [sales, `${sales}@t.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles) values ($1, $2, 'מוכר', 'manager', 'sales')`, [sales, p.plantId]);
  asUser(sales);
  assert.equal((await legacyApi.deleteLegacyPrepress({ confirm: 3 })).ok, false);
  assert.equal((await legacyApi.previewLegacyPrepress()).ok, false);
  asUser(uid);
  const wrong = await legacyApi.deleteLegacyPrepress({ confirm: 5 });
  assert.ok(!wrong.ok && /3/.test(wrong.error));
  assert.equal((await jobs()).length, 6, "nothing deleted");

  assert.deepEqual(must(await legacyApi.deleteLegacyPrepress({ confirm: 3 })), { deletable: 0, sample: [], open: 1, withWork: 0 });
  assert.deepEqual(await jobs(), ["1003254", "172600", "172601"]);
  assert.equal(((await raw(`select count(*)::int as n from orders where id = any($1)`, [[a.orderId, b.orderId]])) as { n: number }[])[0]!.n, 0, "their orders don't return to the open screen");
  // and a later sync doesn't bring them back
  await applyBatch(p.plantId, "live", { ...base, runId: "d2", pos: [po("1003256", prepressTags)], route: [route("1003256", "קדם דפוס")] });
  assert.ok(!(await jobs()).includes("1003256"));
});

test("copy from a job (owner 1.11: 'פקע E לא מעתיקים ממנה'): an old prepress job — tag A, qty 1, prepress only, closed on import — and an E row in the sheet table whose tag says otherwise are not offered and cannot be copied; a regular old job still is", async () => {
  const uid = `lcp-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל קדם ייצור" }));
  await raw(`insert into legacy_sync (plant_id, token_hash, mode) values ($1, $2, 'live') on conflict (plant_id) do nothing`, [p.plantId, `p-${uid}`]);
  const po = (POID: string, Tags: string, RequestedQty: number) => ({ POUID: `p-${POID}`, POID, CatalogID: "729001", RequestedQty, Status: "Completed", Created: "2026-03-09T12:57:00", UserID: "dana", CustomerName: "לקוח תה", Tags });
  await applyBatch(p.plantId, "live", {
    first: true,
    last: true,
    runId: "p1",
    users: [{ UserID: "dana" }],
    catalog: [{ CatalogUID: "p1", CatalogID: "729001", Description: "קמומיל - Dot145980" }],
    pos: [
      po("172593", "PO_Type⇒A‖", 4460),
      po("172594", "PO_TYPE⇒E‖", 4460),
      po("172595", "PO_Type⇒A‖", 4460),
    ],
    route: [
      { POID: "172593", StepID: "נייר", Sequence: 1 },
      { POID: "172593", StepID: "שטאנץ", Sequence: 2 },
      { POID: "172594", StepID: "שטאנץ", Sequence: 1 },
      { POID: "172595", StepID: "שטאנץ", Sequence: 1 },
    ],
    steps: [],
    // E in the sheet table; its sheet isn't in the new system
    gilion: [{ POID: "172595", GilionPOID: "900000C", PoType: "E", MultQty: 1 }],
  });
  const wo = async (legacy: string) => (await raw(`select id from work_orders where plant_id = $1 and legacy_no = $2`, [p.plantId, legacy]))[0] as { id: string };
  // already here from the import before the prepress rule: tag A, qty 1, prepress only
  const oldOrder = crypto.randomUUID();
  const oldWo = crypto.randomUUID();
  await raw(`insert into orders (id, plant_id, job_no, order_no, customer, item_code, description, qty_ordered, qty_for_wo, gross_qty, due_date, created_by, spec) values ($1, $2, '1003256', '', 'לקוח תה', '729001', 'קמומיל - Dot145980', 1, 1, 1, '2026-03-09', $3, $4)`, [oldOrder, p.plantId, uid, JSON.stringify({ internalNote: "מהמערכת הישנה · עדיפות: Standard · סוג פקע: A" })]);
  await raw(`insert into work_orders (id, plant_id, wo_no, order_id, qty, gross_qty, status, created_by, legacy_no) values ($1, $2, '1003256', $3, 1, 1, 'done', $4, '1003256')`, [oldWo, p.plantId, oldOrder, uid]);
  await raw(`insert into route_steps (id, work_order_id, center_id, seq, status) values ($1, $2, 'prepress', 1, 'done')`, [crypto.randomUUID(), oldWo]);
  const prepress = await wo("1003256");
  const regular = await wo("172593");
  const upperTag = await wo("172594");
  const sheetRow = await wo("172595");
  assert.ok(prepress && regular && upperTag && sheetRow);
  const jobNo = String(700000 + Math.floor(Math.random() * 99999));
  const fresh = must(await api.createOrder({ jobNo, orderNo: "PO1", customer: "לקוח תה", itemCode: "729001", description: "קמומיל - Dot145980", qty: 4000, gross: 4000, dueDate: "2026-11-22" }));
  const offered = must(await api.suggestCopyJobs(typeof fresh === "string" ? fresh : (fresh as { id: string }).id));
  const ids = offered.hits.map((h) => h.woId);
  assert.ok(ids.includes(regular.id), "a regular old job is offered");
  for (const [name, w] of [["prepress only", prepress], ["PO_TYPE E", upperTag], ["E in the sheet table", sheetRow]] as const) {
    assert.ok(!ids.includes(w.id), `${name}: not suggested`);
    assert.ok(!must(await api.searchCopyJobs("729001")).some((h) => h.woId === w.id), `${name}: not in the free search`);
  }
  const orderId = typeof fresh === "string" ? fresh : (fresh as { id: string }).id;
  const refused = await api.advanceOrder({ orderId, qty: 4000, gross: 4000, sourceWoId: prepress.id });
  assert.ok(!refused.ok && /קדם ייצור/.test(refused.error), "copying from it is refused");
  const repeats = must(await api.findRepeats(orderId)).map((h) => h.woId);
  assert.ok(repeats.includes(regular.id) && !repeats.includes(prepress.id), "the repeat suggestion follows the same rule");
  // the check over everything imported
  const audit = must(await legacyApi.legacyCopyAudit());
  assert.match(audit[0]!, /4 פקעות מיובאות · 1 מוצעות להעתקה/);
  assert.ok(audit.some((l) => /סוג A: 2 .* קדם ייצור 1 .* מוצעות 1/.test(l)), audit.join("\n"));
  assert.ok(audit.some((l) => /סוג E: 2 /.test(l)), audit.join("\n"));
  assert.ok(audit.some((l) => /לא נמצא משהו חריג/.test(l)), audit.join("\n"));
  // a job with qty 1 and a full route is offered: it shows up as something to look at
  await raw(`update work_orders set qty = 1 where id = $1`, [regular.id]);
  assert.ok(must(await legacyApi.legacyCopyAudit()).some((l) => l.startsWith("!! מוצעת להעתקה עם כמות 1") && l.includes("172593")));
});
