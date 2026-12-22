// כמות פקע מיובאת שכבר עברה את השטאנץ / החיתוך בישנה (בעלים 29.10.2026, צילום 245365 — פקע ישנה 191589: "תקלה בהכפלה -
// מכיוון שהיבוא מהמערכת הישנה - צריך לבדוק האם כל הפקעות לא הוכפלו ביציאה מהשטאנץ - יש גם הכפלה ביציאה מהחיתוך"):
// בישנה RequestedQty בגיליונות; בחדשה הגיליונות הופכים ליחידות בסיום השטאנץ (ובחיתוך — × פ.גיליון). פקע שהשלבים האלה כבר
// נסגרו בה בישנה מגיעה כמו שהייתה יוצאת מהם בחדשה.
import * as legacyApi from "./legacy-api.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { stationCompare } from "@/modules/legacy/server/screens.server";
import { applyBatch, type LegacyBatch } from "@/modules/legacy/server/sync.server";
import { comboChildUnits } from "@/modules/legacy/rules/units";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

test("a part of a sheet can't be more than the sheet (owner 2.11, 192014C: 5,300 sheets, two dates, both 11,876 after a wrong transfer of 6,600): by the sheet, and it stays so after every sync", async () => {
  const base = { sheets: 5300, good: 5276, ups: 1, partsUps: 2, sheetUps: 2, sheetCut: 1 };
  assert.equal(comboChildUnits({ ...base, qty: 11876 }), 5276);
  assert.equal(comboChildUnits({ ...base, qty: 5500 }), null, "an ordinary surplus stays (191163: 10,550 of 10,500)");
  assert.equal(comboChildUnits({ ...base, qty: 11876, good: 100 }), 5300, "a partial report at the die doesn't decide");
  assert.equal(comboChildUnits({ ...base, qty: 11876, sheetCut: 2 }), null, "a cut: not by this count");
  assert.equal(comboChildUnits({ ...base, qty: 11876, partsUps: 1 }), null, "places not assigned: can't tell");

  const uid = `lcq-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל גיליון ישן" }));
  await raw(`insert into legacy_sync (plant_id, token_hash, mode) values ($1, $2, 'dry') on conflict (plant_id) do nothing`, [p.plantId, `x-${uid}`]);
  must(await legacyApi.decideLegacyIssue({ kind: "user", oldValue: "dana", decision: "member", newValue: "" }));
  const po = (POID: string, RequestedQty: number, tags: string, over = {}) => ({ POUID: `u-${POID}`, POID, CatalogID: "BOX77", RequestedQty, Status: "InProcess", Created: "2026-10-20T08:00:00", AvailTime: "2026-10-20T09:00:00", UserID: "dana", CustomerName: "לקוח גיליון", Tags: tags, ...over });
  const route = (POID: string, names: string[]) => names.map((StepID, i) => ({ POID, StepID, Sequence: i + 1 }));
  const steps = (POID: string, names: string[], at: string) => {
    const now = at ? names.indexOf(at) : names.length;
    return names.map((StepID, i) => ({ POSUID: `${POID}-${i}`, POID, StepID, Status: i < now ? "Closed" : i === now ? "InProcess" : "Waiting", CurrentQty: 0 }));
  };
  const sheet = (n: number) => `PO_ITEMS_IN_SHEET⇒${n}‖PO_Type⇒C‖`;
  const E = "PO_Type⇒E‖";
  const COMBO = ["הדפסה", "שטאנץ"];
  const KID = ["הדבקה", "ממתין למשלוח"];
  const kids = ["70014", "70016", "70020", "70021", "70030", "70040"];
  const batch = (runId: string, big = 11876): LegacyBatch => ({
    runId, first: true, last: true, cutoff: "2025-10-04",
    users: [{ UserID: "dana", Description: "דנה" }],
    catalog: [{ CatalogUID: "c1", CatalogID: "BOX77", Description: "מארז" }],
    pos: [
      po("70014C", 5300, sheet(2), { Status: "Completed" }), po("70014", big, E), po("70016", big, E),
      // a real surplus on a closed sheet
      po("70020C", 5000, sheet(2), { Status: "Completed" }), po("70020", 4165, E), po("70021", 5500, E),
      // places on the sheet that aren't assigned: can't tell
      po("70030C", 1000, sheet(4), { Status: "Completed" }), po("70030", 9000, E),
      // still at the die: not final
      po("70040C", 1000, sheet(1)), po("70040", 9000, E),
    ],
    route: [...["70014C", "70020C", "70030C", "70040C"].flatMap((id) => route(id, COMBO)), ...kids.flatMap((id) => route(id, KID))],
    steps: [
      ...["70014C", "70020C", "70030C"].flatMap((id) => steps(id, COMBO, "")),
      ...steps("70040C", COMBO, "שטאנץ"),
      ...kids.flatMap((id) => steps(id, KID, "הדבקה")),
    ],
    produced: [{ POID: "70014C", StepID: "שטאנץ", Qty: 5276, Created: "2026-11-01T14:00:00", UserID: "dana" }, { POID: "70020C", StepID: "שטאנץ", Qty: 4165, Created: "2026-11-01T14:00:00", UserID: "dana" }, { POID: "70016", StepID: "הדבקה", Qty: 6600, Created: "2026-11-01T15:20:00", UserID: "dana" }],
    scrap: [{ POID: "70014C", StepID: "שטאנץ", Qty: 24, Created: "2026-11-01T14:00:00", UserID: "dana" }],
    machineUses: [],
    transfers: [],
    undos: [],
    stepTags: [],
    gilion: [
      { POID: "70014", GilionPOID: "70014C", PoType: "E", MultQty: 1 }, { POID: "70016", GilionPOID: "70014C", PoType: "E", MultQty: 1 }, { POID: "70014C", GilionPOID: "70014C", PoType: "C", MultQty: 2 },
      { POID: "70020", GilionPOID: "70020C", PoType: "E", MultQty: 1 }, { POID: "70021", GilionPOID: "70020C", PoType: "E", MultQty: 1 }, { POID: "70020C", GilionPOID: "70020C", PoType: "C", MultQty: 2 },
      { POID: "70030", GilionPOID: "70030C", PoType: "E", MultQty: 1 }, { POID: "70030C", GilionPOID: "70030C", PoType: "C", MultQty: 4 },
      { POID: "70040", GilionPOID: "70040C", PoType: "E", MultQty: 1 }, { POID: "70040C", GilionPOID: "70040C", PoType: "C", MultQty: 1 },
    ],
  });
  const row = async (no: string) => (await raw<{ id: string; qty: number; gross_qty: number; legacy_sync: boolean; qty_for_wo: number; part: number }>(`select w.id, w.qty, w.gross_qty, w.legacy_sync, o.qty_for_wo, (select p.qty from wo_parts p where p.child_wo_id = w.id limit 1) as part from work_orders w join orders o on o.id = w.order_id where w.plant_id = $1 and w.legacy_no = $2`, [p.plantId, no]))[0]!;
  const qtys = async () => { const out: Record<string, number> = {}; for (const no of kids) out[no] = Number((await row(no)).qty); return out; };
  const wanted = { "70014": 5276, "70016": 5276, "70020": 4165, "70021": 5500, "70030": 9000, "70040": 9000 };

  await applyBatch(p.plantId, "live", batch("q1"));
  assert.deepEqual(await qtys(), wanted);
  // נותקה בלי עבודה כאן (live 2.11, 192014: שינוי תאריך ניתק אותה, והיא לא הופיעה ברשימה) — ברשימה ומתוקנת; נסגרה מזמן — לא ברשימה
  await raw(`update work_orders set qty = 11876, gross_qty = 11876, legacy_sync = false where wo_no = '70016' and plant_id = $1`, [p.plantId]);
  const open = must(await legacyApi.checkLegacyUnits()).combos;
  assert.deepEqual(open.map((c) => [c.woNo, c.qty, c.newQty]), [["70016", 11876, 5276]], "detached, and its only reports came from the old system (live 2.11: 192014 at gluing): listed");
  // דיווח שנעשה כאן: הכמות כבר מה שנשאר אחריו, ולא ברשימה
  const reports = (sql: string) => raw(sql, [p.plantId]);
  const kidRuns = "work_order_id = (select id from work_orders where wo_no = '70016' and plant_id = $1)";
  assert.equal((await raw<{ n: number }>(`select count(*)::int as n from runs where id like 'lgr-%' and ${kidRuns}`, [p.plantId]))[0]!.n, 1, "a report from the old system");
  await reports(`update runs set id = 'here-' || id where id like 'lgr-%' and ${kidRuns}`);
  assert.equal(must(await legacyApi.checkLegacyUnits()).combos.length, 0, "a report made here: not listed");
  await reports(`update runs set id = substr(id, 6) where id like 'here-%' and ${kidRuns}`);
  await raw(`update work_orders set status = 'done' where wo_no = '70016' and plant_id = $1`, [p.plantId]);
  assert.equal(must(await legacyApi.checkLegacyUnits()).combos.length, 0, "a closed job is history");
  await raw(`update work_orders set status = 'released' where wo_no = '70016' and plant_id = $1`, [p.plantId]);
  must(await legacyApi.fixLegacyCombos({ woIds: null }));
  assert.equal(Number((await row("70016")).qty), 5276);
  assert.equal(must(await legacyApi.checkLegacyUnits()).combos.length, 0);
  await raw(`update work_orders set legacy_sync = true where wo_no = '70016' and plant_id = $1`, [p.plantId]);
  const one = await row("70014");
  assert.deepEqual([Number(one.gross_qty), Number(one.qty_for_wo), Number(one.part), one.legacy_sync], [5276, 5276, 5276, true], "everywhere, and it still follows the old system");
  const noted = await raw<{ summary: string }>(`select summary from movements where work_order_id = $1 and id like 'lgq-%'`, [one.id]);
  assert.equal(noted.length, 1);
  assert.match(noted[0]!.summary, /כמות לפי הגיליון: 5,276 יח׳/);
  assert.match(noted[0]!.summary, /בישנה רשום 11,876 יח׳/);

  // every sync writes the old number again: still by the sheet, one note, with the newest old number
  await applyBatch(p.plantId, "live", batch("q2", 12476));
  assert.deepEqual(await qtys(), wanted);
  const again = await raw<{ summary: string }>(`select summary from movements where work_order_id = $1 and id like 'lgq-%'`, [one.id]);
  assert.equal(again.length, 1);
  assert.match(again[0]!.summary, /בישנה רשום 12,476 יח׳/);
  assert.deepEqual(must(await legacyApi.checkLegacyUnits()).combos, [], "nothing left to fix");

  // the old screen keeps its own number: not a gap in the compare
  await raw(`insert into legacy_screens (plant_id, screen, poid, kind, sheet, item, qty) values ($1, 'station:הדבקה', '70014', '', '', 'BOX77', 12476)`, [p.plantId]);
  const compared = (await stationCompare(p.plantId)).stations.find((s) => s.station === "הדבקה")!.rows.find((r) => r.oldNo === "70014")!;
  assert.equal(compared.match, true, compared.why);

  // a job imported before this rule: on the list, one at a time or all
  await raw(`select set_config('nativ.legacy_sync', 'on', false)`);
  await raw(`update work_orders set qty = 11876 where plant_id = $1 and legacy_no in ('70014', '70016')`, [p.plantId]);
  await raw(`select set_config('nativ.legacy_sync', '', false)`);
  const listed = must(await legacyApi.checkLegacyUnits()).combos;
  assert.deepEqual(listed.map((c) => [c.woNo, c.qty, c.newQty]), [["70014", 11876, 5276], ["70016", 11876, 5276]]);
  assert.equal(must(await legacyApi.fixLegacyCombos({ woIds: [listed[0]!.woId] })), 1);
  assert.equal(Number((await row("70014")).qty), 5276);
  assert.equal(Number((await row("70016")).qty), 11876, "only that one");
  assert.equal(must(await legacyApi.fixLegacyCombos({ woIds: null })), 1);
  assert.equal(Number((await row("70016")).qty), 5276);
  assert.equal((await row("70016")).legacy_sync, true);
});

test("imported jobs past the die-cut are in units (owner 29.10, 245365 / old 191589: 3,600 sheets × 6 = 21,600 at gluing); at the die-cut — still sheets; past the cut — × the cut; one unit per sheet — unchanged; a second sync does not multiply again", async () => {
  const uid = `lun-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל יחידות ישן" }));
  await raw(`insert into legacy_sync (plant_id, token_hash, mode) values ($1, 'x', 'dry') on conflict (plant_id) do nothing`, [p.plantId]);
  must(await legacyApi.decideLegacyIssue({ kind: "user", oldValue: "dana", decision: "member", newValue: "" }));
  const po = (POID: string, tags: string, over = {}) => ({ POUID: `u-${POID}`, POID, CatalogID: "BOX1632", RequestedQty: 3600, Status: "InProcess", Created: "2026-10-08T08:00:00", AvailTime: "2026-10-08T09:00:00", UserID: "dana", CustomerName: "דין שיווק", Tags: tags, ...over });
  const route = (POID: string, names: string[]) => names.map((StepID, i) => ({ POID, StepID, Sequence: i + 1 }));
  const steps = (POID: string, names: string[], at: string) => {
    const now = names.indexOf(at);
    return names.map((StepID, i) => ({ POSUID: `${POID}-${i}`, POID, StepID, Status: i < now ? "Closed" : i === now ? "InProcess" : "Waiting", CurrentQty: 0 }));
  };
  const SIX = "PO_ITEMS_IN_SHEET⇒6‖CU_SPLIT_GILION⇒1‖";
  const CUT2 = "PO_ITEMS_IN_SHEET⇒6‖CU_SPLIT_GILION⇒2‖";
  const plan: [string, string, string[], string][] = [
    // like 245365: printed and die-cut in the old system, now at gluing
    ["191589", SIX, ["הדפסה", "שטאנץ", "הדבקה"], "הדבקה"],
    // at the die-cut — the floor multiplies when it finishes
    ["191590", SIX, ["הדפסה", "שטאנץ", "הדבקה"], "שטאנץ"],
    // cut ×2 done, before the die-cut: 7,200 cut sheets
    ["191591", CUT2, ["חיתוך", "הדפסה", "שטאנץ", "הדבקה"], "הדפסה"],
    // cut and die-cut done: 3,600 × 2 × 6 = 43,200 — in the old system יח.לגיליון is per cut piece (its screen: sheets × יח.לגיליון × פ.גיליון, 1.11)
    ["191592", CUT2, ["חיתוך", "הדפסה", "שטאנץ", "הדבקה"], "הדבקה"],
    // one unit per sheet: nothing to multiply
    ["191593", "PO_ITEMS_IN_SHEET⇒1‖CU_SPLIT_GILION⇒1‖", ["הדפסה", "שטאנץ", "הדבקה"], "הדבקה"],
  ];
  const batch = (runId: string): LegacyBatch => ({
    runId,
    first: true,
    last: true,
    cutoff: "2025-10-04",
    users: [{ UserID: "dana", Description: "דנה" }],
    catalog: [{ CatalogUID: "c1", CatalogID: "BOX1632", Description: "מארז 150/150/40" }],
    pos: plan.map(([id, tags]) => po(id, tags)),
    route: plan.flatMap(([id, , names]) => route(id, names)),
    steps: plan.flatMap(([id, , names, at]) => steps(id, names, at)),
    produced: [],
    scrap: [],
    machineUses: [],
    transfers: [],
    undos: [],
    stepTags: [],
    gilion: [],
  });
  const qtyOf = async () => {
    const rows = (await raw(
      `select w.legacy_no, w.qty, w.gross_qty, w.cut_step_id is not null as cut from work_orders w where w.plant_id = $1 and w.legacy_no like '1915%' order by w.legacy_no`,
      [p.plantId],
    )) as { legacy_no: string; qty: number; gross_qty: number; cut: boolean }[];
    return Object.fromEntries(rows.map((r) => [r.legacy_no, `${Number(r.qty)}/${Number(r.gross_qty)}${r.cut ? " cut" : ""}`]));
  };
  await applyBatch(p.plantId, "live", batch("r1"));
  const expected = { "191589": "21600/21600", "191590": "3600/3600", "191591": "7200/7200 cut", "191592": "43200/43200 cut", "191593": "3600/3600" };
  assert.deepEqual(await qtyOf(), expected);
  await applyBatch(p.plantId, "live", batch("r2"));
  assert.deepEqual(await qtyOf(), expected, "a second sync does not multiply again");

  // ── jobs imported before the fix (the state on the site): the check lists them, the fix multiplies them and their pallets
  const { getSql, withTransaction } = await import("@/lib/db");
  const { findUnitFixes, applyUnitFixes } = await import("@/modules/legacy/server/units-fix.server");
  const woOf = async (legacy: string) => (await raw(`select id, wo_no, order_id from work_orders where plant_id = $1 and legacy_no = $2`, [p.plantId, legacy]))[0] as { id: string; wo_no: string; order_id: string };
  const a = await woOf("191589");
  const c = await woOf("191591");
  const d = await woOf("191592");
  assert.deepEqual(await findUnitFixes(await getSql(), p.plantId), [], "right after the (fixed) sync there is nothing to fix");
  // 245365: worked on in GOLD FLOW (detached from the sync), still 3,600, with a pallet of 1,200 sheets taken at gluing
  await raw(`update work_orders set qty = 3600, gross_qty = 3600, legacy_sync = false where id = $1`, [a.id]);
  await raw(`insert into work_orders (id, plant_id, wo_no, order_id, qty, gross_qty, status, created_by) values ($1, $2, $3, $4, 1200, 1200, 'released', $5)`, [crypto.randomUUID(), p.plantId, `${a.wo_no}/1`, a.order_id, uid]);
  await raw(`update work_orders set qty = 3600, gross_qty = 3600, cut_step_id = null, legacy_sync = false where id = $1`, [d.id]);
  // corrected by hand in GOLD FLOW before the fix (live 29.10: 245365 already showed 21,600): never listed — no ×6 again
  const e = await woOf("191593");
  await raw(`update orders set per_sheet = 6 where id = $1`, [e.order_id]);
  await raw(`update work_orders set qty = 21600, gross_qty = 21600, qty_in_sheets = true, legacy_sync = false where id = $1`, [e.id]);
  // still synced (not detached): the fix must not detach it
  await withTransaction(async (tx) => {
    await tx`select set_config('nativ.legacy_sync', 'on', true)`;
    await tx`update work_orders set qty = 3600, gross_qty = 3600, cut_step_id = null where id = ${c.id}`;
  });
  const sql = await getSql();
  const fixes = await findUnitFixes(sql, p.plantId);
  assert.deepEqual(
    fixes.map((f) => `${f.legacyNo}: ${f.qty} → ${f.newQty}${f.pallets.map((x) => ` · ${x.woNo} ${x.qty} → ${x.newQty}`).join("")}`),
    ["191589: 3600 → 21600 · " + `${a.wo_no}/1 1200 → 7200`, "191591: 3600 → 7200", "191592: 3600 → 43200"],
    "at the die-cut (191590) and one per sheet (191593) are not listed",
  );
  assert.match(fixes[0]!.why, /השטאנץ נסגר בישנה/);
  assert.match(fixes[0]!.station, /הדבקה|glue/);
  assert.deepEqual(await applyUnitFixes(p.plantId, uid, null), { jobs: 3, pallets: 1 });
  assert.deepEqual(await qtyOf(), { ...expected, "191593": "21600/21600" }, "fixed like the floor would have; the hand-corrected one untouched");
  const pal = (await raw(`select qty from work_orders where plant_id = $1 and wo_no = $2`, [p.plantId, `${a.wo_no}/1`]))[0] as { qty: number };
  assert.equal(Number(pal.qty), 7200);
  const move = (await raw(`select summary, snapshot from movements where work_order_id = $1 and kind = 'qty'`, [a.id]))[0] as { summary: string; snapshot: string | { qty: number } };
  assert.match(move.summary, /תיקון כמות מהמערכת הישנה \(191589\).*3,600 → 21,600/);
  assert.equal((typeof move.snapshot === "string" ? JSON.parse(move.snapshot) : move.snapshot).qty, 3600, "the old quantity is kept — the fix can be undone");
  const sync = (await raw(`select legacy_sync from work_orders where id = $1`, [c.id]))[0] as { legacy_sync: boolean };
  assert.equal(sync.legacy_sync, true, "a job still synced stays synced");
  assert.deepEqual(await findUnitFixes(sql, p.plantId), [], "nothing left to fix — never twice");

  // the live case 29.10: the first version multiplied a hand-corrected job again (21,600 → 129,600). It is found and returned
  const { findDoubleFixes, revertDoubleFixes } = await import("@/modules/legacy/server/units-fix.server");
  assert.deepEqual(await findDoubleFixes(sql, p.plantId), [], "the right fixes (from 3,600) are not doubles");
  await raw(`update work_orders set qty = 129600, gross_qty = 129600 where id = $1`, [e.id]);
  await raw(
    `insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot) values ($1, $2, $3, 'qty', $4, $5, $6)`,
    [crypto.randomUUID(), p.plantId, e.id, "תיקון כמות מהמערכת הישנה (191593): השטאנץ נסגר בישנה — פיצול ליחידות: גיליונות × 6 יח׳ במבלט · 21,600 → 129,600", uid, JSON.stringify({ status: "released", qty: 21600, grossQty: 21600, steps: [], runs: [] })],
  );
  // …and a pallet of 14,000 was taken from it after the double fix (live 245365/1): the job is 115,600
  await raw(`update work_orders set qty = 115600, gross_qty = 115600 where id = $1`, [e.id]);
  const doubles = await findDoubleFixes(sql, p.plantId);
  assert.deepEqual(doubles.map((x) => `${x.woNo}: ${x.qty} → ${x.backTo}`), [`${e.wo_no}: 115600 → 7600`], "only the 108,000 the double fix added comes off — the pallet stays taken");
  assert.equal(await revertDoubleFixes(p.plantId, uid), 1);
  const back = (await raw(`select qty, gross_qty from work_orders where id = $1`, [e.id]))[0] as { qty: number; gross_qty: number };
  assert.deepEqual([Number(back.qty), Number(back.gross_qty)], [7600, 7600], "21,600 − the 14,000 pallet");
  const marked = (await raw(`select count(*)::int as n from movements where work_order_id = $1 and kind = 'qty' and undone_at is not null`, [e.id]))[0] as { n: number };
  assert.equal(marked.n, 1, "the double fix is marked as undone");
  assert.deepEqual(await findDoubleFixes(sql, p.plantId), [], "and not found again");
  assert.deepEqual(await findUnitFixes(sql, p.plantId), [], "nor offered as a fix again");

  // 1.11 live: 1001107 (0 in the old system) was listed "0 → 0" — a job of 0 has nothing to multiply
  await raw(`update orders set qty_for_wo = 0, gross_qty = 0 where id = $1`, [c.order_id]);
  await withTransaction(async (tx) => {
    await tx`select set_config('nativ.legacy_sync', 'on', true)`;
    await tx`update work_orders set qty = 0, gross_qty = 0, cut_step_id = null where id = ${c.id}`;
  });
  assert.deepEqual(await findUnitFixes(sql, p.plantId), [], "a job of 0 is not listed");
});

test("1.11 live compare: the old יח.לגיליון is per cut piece — 191745 (11, פ.גיליון 2) at shipping is 101,750 like the old screen (not 50,875); 191744 (1, פ.גיליון 65) is 52,650 (not 810); the job card shows 11 like the old release screen", async () => {
  const uid = `lcp-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל חיתוך ישן" }));
  await raw(`insert into legacy_sync (plant_id, token_hash, mode) values ($1, $2, 'live') on conflict (plant_id) do nothing`, [p.plantId, uid]);
  const names = ["נייר", "חיתוך", "הדפסה", "שטאנץ", "אריזה", "ממתין למשלוח"];
  const po = (POID: string, RequestedQty: number, Tags: string) => ({ POUID: `k-${POID}`, POID, CatalogID: "NIKE1", RequestedQty, Status: "InProcess", Created: "2026-10-11T11:08:00", AvailTime: "2026-10-11T12:00:00", UserID: "dana", CustomerName: "Custr International Corp", Tags });
  const jobs: [string, number, string][] = [
    ["191745", 4625, "PO_ITEMS_IN_SHEET⇒11‖CU_SPLIT_GILION⇒2‖"],
    ["191744", 810, "PO_ITEMS_IN_SHEET⇒1‖CU_SPLIT_GILION⇒65‖"],
  ];
  await applyBatch(p.plantId, "live", {
    runId: "k1",
    first: true,
    last: true,
    users: [{ UserID: "dana", Description: "דנה" }],
    catalog: [{ CatalogUID: "k", CatalogID: "NIKE1", Description: "NIKE CARD" }],
    pos: jobs.map(([id, qty, tags]) => po(id, qty, tags)),
    route: jobs.flatMap(([POID]) => names.map((StepID, i) => ({ POID, StepID, Sequence: i + 1 }))),
    steps: jobs.flatMap(([POID]) => names.map((StepID, i) => ({ POSUID: `${POID}-${i}`, POID, StepID, Status: i < 5 ? "Closed" : "InProcess", CurrentQty: 0 }))),
  });
  const rows = (await raw(`select w.legacy_no, w.qty, w.id from work_orders w where w.plant_id = $1 and w.legacy_no in ('191745', '191744') order by w.legacy_no`, [p.plantId])) as { legacy_no: string; qty: number; id: string }[];
  assert.deepEqual(rows.map((r) => `${r.legacy_no}:${Number(r.qty)}`), ["191744:52650", "191745:101750"], "sheets × יח.לגיליון × פ.גיליון, as the old screen shows");
  const card = must(await api.getWo(rows[1]!.id));
  assert.equal(card.perSheet, 11, "per piece after the cut — the number the old release screen shows");
});
