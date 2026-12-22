// פקע שנפתחה כאן משורה של מסך הפתיחה בישנה (בעלים 2.11.2026, 193349: "לאחר קישור לפקע קיימת נעלמו כל ההוראות"):
// העדכון מהישנה לא דורס אותה, ומה שכבר נדרס משוחזר מהפקע המקושרת ומהתנועות.
import * as legacyApi from "./legacy-api.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as mes from "@/lib/mes/api";
import { applyBatch, type LegacyBatch } from "@/modules/legacy/server/sync.server";
import { traitMoveValues } from "@/lib/mes/rules/trait-move";
import { saveTraits } from "@/lib/mes/traits-api";
import * as pallet from "@/lib/mes/pallet-api";
import { giveDots } from "./die-helper.ts";

const api = { ...mes, saveTraits };

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const batch = (runId: string, pending: any[]): LegacyBatch => ({
  runId,
  first: true,
  last: true,
  full: false,
  users: [{ UserUID: "u1", UserID: "tom", Description: "the owner" }],
  catalog: [{ CatalogUID: "c1", CatalogID: "BOX1", Description: "קופסה", Created: "2020-01-01T00:00:00" }],
  pos: [],
  pending,
});

const oldRow = (poid: string, extra: Record<string, unknown> = {}) => ({
  File: `${poid}.xml`,
  Modified: "2026-11-02T09:00:00",
  POID: poid,
  CatalogID: "BOX1",
  RequestedQty: "50000",
  OriginalRequestedQty: "50000",
  RequestedDate: "30/11/2026",
  CustomerName: "לקוח בדיקה",
  CustomerOrderNumber: "ווטסאפ 1.11",
  POType: "A",
  LotID: "שיש 86*68",
  ...extra,
});

async function setup() {
  const uid = `lk-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל קישור" }));
  must(await legacyApi.createLegacyToken());
  // הפקע שמקשרים אליה: מאפיינים, הערה לתחנה ו־18 יח׳ במבלט
  const no = String(183000 + Math.floor(Math.random() * 999));
  const { id: srcOrder } = must(await api.createOrder({ jobNo: no, orderNo: `PO-${no}`, customer: "לקוח בדיקה", itemCode: "BOX1", description: "קופסה", qty: 3100, gross: 3100, dueDate: "2026-07-01" }));
  await raw(`update orders set center_traits = $2, station_notes = $3, spec = $4, per_sheet = 18 where id = $1`, [
    srcOrder,
    JSON.stringify({ paper: { material: "גב אפור", gsm: "350", note: "לחתוך מנייר רטוב" }, print: { varnish: "מבריק" } }),
    JSON.stringify([{ centerId: "print", text: "לכה על הכל" }]),
    JSON.stringify({ material: "גב אפור", gsm: "350", varnish: "מבריק" }),
  ]);
  const { id: srcWo } = must(await api.advanceOrder({ orderId: srcOrder, qty: 3100, gross: 3100 }));
  must(await api.saveRoute({ woId: srcWo, centers: ["paper", "print", "die"] }));
  await raw(`update work_orders set status = 'done' where id = $1`, [srcWo]);
  return { plantId: p.plantId, srcNo: no, srcWo };
}

/** שורה ממסך הפתיחה בישנה נפתחת כאן, מקושרת לפקע קודמת, ועוברת לרצפה */
async function openHere(s: { plantId: string; srcNo: string; srcWo: string }, poid: string) {
  await applyBatch(s.plantId, "live", batch(`first-${poid}`, [oldRow(poid)]));
  const row = must(await api.listOpenOrders()).find((o) => o.jobNo === poid)!;
  assert.ok(row, "the old system's row is on the open screen");
  const { id: woId } = must(await api.advanceOrder({ orderId: row.id, qty: 50000, gross: 50000, linked: s.srcNo, sourceWoId: s.srcWo }));
  return { woId, orderId: row.id };
}

const stateOf = async (orderId: string, woId: string) => {
  const o = (await raw(`select center_traits, station_notes, spec, per_sheet, qty_for_wo, gross_qty from orders where id = $1`, [orderId]))[0] as any;
  const w = (await raw(`select qty, gross_qty, qty_in_sheets, status, linked from work_orders where id = $1`, [woId]))[0] as any;
  return {
    // בלי שדות ריקים: השמירה במסך רושמת את כל השדות של התחנה, והשחזור רק את מה שיש בהם ערך
    traits: Object.fromEntries(
      Object.entries(JSON.parse(o.center_traits || "{}") as Record<string, Record<string, string>>)
        .map(([center, row]) => [center, Object.fromEntries(Object.entries(row).filter(([, v]) => String(v ?? "").trim()))] as const)
        .filter(([, row]) => Object.keys(row).length > 0),
    ) as Record<string, Record<string, string>>,
    notes: JSON.parse(o.station_notes || "[]"),
    material: JSON.parse(o.spec || "{}").material,
    perSheet: Number(o.per_sheet),
    orderQty: Number(o.qty_for_wo),
    orderGross: Number(o.gross_qty),
    qty: Number(w.qty),
    inSheets: Boolean(w.qty_in_sheets),
    status: w.status,
    linked: w.linked,
  };
};

test("an old-system row opened here keeps what was set here (owner 2.11, 193349): the next update from the old system doesn't touch its attributes, station notes, spec, units per sheet or quantities; a row with no job yet still updates", async () => {
  const s = await setup();
  const { woId, orderId } = await openHere(s, "193349");
  must(await api.saveRoute({ woId, centers: ["paper", "print", "die"] }));
  must(await api.saveTraits({ woId, centerId: "paper", values: { material: "גב אפור", gsm: "350", note: "68/86" } }));
  must(await api.releaseWork([woId]));
  const before = await stateOf(orderId, woId);
  assert.equal(before.traits.paper.note, "68/86", "copied from the linked job, then changed here");
  assert.equal(before.traits.print.varnish, "מבריק");
  assert.equal(before.perSheet, 18);
  assert.equal(before.qty, 2778, "in sheets");
  assert.equal(before.inSheets, true);

  // עוד שורה ממתינה בישנה, בלי פקע: היא כן מתעדכנת
  await applyBatch(s.plantId, "live", batch("second", [oldRow("193349", { Modified: "2026-11-02T18:00:00" }), oldRow("193400", { RequestedQty: "700" })]));
  await applyBatch(s.plantId, "live", batch("third", [oldRow("193349", { Modified: "2026-11-02T18:05:00" }), oldRow("193400", { RequestedQty: "900" })]));

  assert.deepEqual(await stateOf(orderId, woId), before, "the update from the old system leaves it as it was");
  const waiting = must(await api.listOpenOrders()).find((o) => o.jobNo === "193400")!;
  assert.equal(waiting.qtyForWo, 900, "no job yet: the old system's row still updates");
  assert.equal(must(await api.listOpenOrders()).some((o) => o.jobNo === "193349"), false, "and it stays off the open screen");
});

test("a job the old update already overwrote is listed and restored (owner 2.11): attributes and notes from the linked job, the changes made here replayed from its movements, units per sheet and quantities; once, and with a note in its movements", async () => {
  const s = await setup();
  const a = await openHere(s, "193351");
  must(await api.saveRoute({ woId: a.woId, centers: ["paper", "print", "die"] }));
  must(await api.saveTraits({ woId: a.woId, centerId: "paper", values: { material: "גב אפור", gsm: "350", note: "68/86" } }));
  must(await api.saveTraits({ woId: a.woId, centerId: "print", values: { varnish: "" } }));
  must(await api.releaseWork([a.woId]));
  const good = await stateOf(a.orderId, a.woId);

  // נפתחה כאן בלי קישור: מה שהוזן ידנית חוזר מהתנועות
  await applyBatch(s.plantId, "live", batch("own", [oldRow("193352")]));
  const own = must(await api.listOpenOrders()).find((o) => o.jobNo === "193352")!;
  const { id: ownWo } = must(await api.advanceOrder({ orderId: own.id, qty: 900, gross: 900 }));
  must(await api.saveRoute({ woId: ownWo, centers: ["paper", "print"] }));
  must(await api.saveTraits({ woId: ownWo, centerId: "paper", values: { material: "בריסטול" } }));

  // כמו שהעדכון הישן דרס: בלי מאפיינים, יח׳ במבלט 1, הכמויות של הישנה
  const wipe = (id: string) => raw(`update orders set center_traits = '{}', station_notes = '[]', spec = '{"internalNote":"ממסך פתיחת הפקע בישנה"}', per_sheet = 1, qty_for_wo = 50000, gross_qty = 50000 where id = $1`, [id]);
  await wipe(a.orderId);
  await wipe(own.id);
  // ערך שהתווסף כאן בלי תנועה (ברירת מחדל של מבלט) נשאר אחרי השחזור
  await raw(`update orders set center_traits = $2 where id = $1`, [a.orderId, JSON.stringify({ die: { knife: "80/59" } })]);
  // סימון "בגיליונות" שנפל כי השחרור קרה אחרי שנדרס
  await raw(`update work_orders set qty_in_sheets = false where id = $1`, [a.woId]);

  const list = must(await legacyApi.checkLegacyUnits()).opens;
  const fix = list.find((f) => f.woNo === "193351")!;
  assert.ok(fix, "listed");
  // filled 2: מידה סכין מוצגת גם בנייר וגם בשטאנץ (ערך אחד, בעלים 16.11)
  assert.deepEqual([fix.source, fix.filled, fix.perSheet, fix.newPerSheet, fix.edits], [s.srcNo, 2, 1, 18, 2]);
  assert.ok(fix.newFilled >= 3, "attributes come back");
  const ownFix = list.find((f) => f.woNo === "193352")!;
  assert.deepEqual([ownFix.source, ownFix.newPerSheet, ownFix.edits], ["", 1, 1], "no linked job: only what is in its movements");

  assert.equal(must(await legacyApi.fixLegacyOpens({ woIds: [fix.woId] })), 1);
  assert.deepEqual(await stateOf(a.orderId, a.woId), { ...good, traits: { ...good.traits, die: { knife: "80/59" } } }, "back as it was before the overwrite, and what was added here stays");
  assert.equal(good.traits.paper!.note, "68/86");
  assert.equal(good.traits.print, undefined, "the varnish was emptied here, and stays empty");
  const moves = (await raw(`select summary from movements where work_order_id = $1 and id like 'lgr-%'`, [a.woId])) as any[];
  assert.equal(moves.length, 1);
  assert.match(moves[0].summary, new RegExp(`שוחזרו המאפיינים מפקע ${s.srcNo}`));
  assert.match(moves[0].summary, /יח׳ במבלט 1 → 18/);

  // לא חוזרת לרשימה, וגם לא נדרסת שוב בעדכון מהישנה
  assert.equal(must(await legacyApi.checkLegacyUnits()).opens.some((f) => f.woNo === "193351"), false);
  await applyBatch(s.plantId, "live", batch("after", [oldRow("193351", { Modified: "2026-11-02T20:00:00" }), oldRow("193352", { Modified: "2026-11-02T20:00:00" })]));
  assert.equal((await stateOf(a.orderId, a.woId)).perSheet, 18);

  // נפתחה אחרי הריצה האחרונה, עם יותר ערכים מהמקור (live 2.11, 192025: 22 → 19): לא נדרסה, ולא ברשימה
  const fresh = await openHere(s, "193353");
  await raw(`update orders set center_traits = $2 where id = $1`, [fresh.orderId, JSON.stringify({ paper: { material: "גב אפור", gsm: "350", note: "לחתוך מנייר רטוב", grain: "לאורך" }, print: { varnish: "מבריק" } })]);
  assert.equal(must(await legacyApi.checkLegacyUnits()).opens.some((f) => f.woNo === "193353"), false, "not overwritten: nothing to bring back");
  assert.equal(must(await legacyApi.fixLegacyOpens({ woIds: null })), 1, "the rest");
  assert.equal(JSON.parse(((await raw(`select center_traits from orders where id = $1`, [own.id]))[0] as any).center_traits).paper.material, "בריסטול");
  assert.equal(must(await legacyApi.checkLegacyUnits()).opens.length, 0);
});

test("a row opened here and later opened in the old system too stays one job (owner 2.11, 193252 and 1003314): no second job, what was done here stays, it doesn't follow the old system, a deleted copy isn't made again, and a row nobody opened here is imported as always", async () => {
  const s = await setup();
  must(await legacyApi.decideLegacyIssue({ kind: "user", oldValue: "tom", decision: "member", newValue: "" }));
  const STEPS = ["הדפסה", "שטאנץ"];
  const jobs = (runId: string, poids: string[]): LegacyBatch => ({
    ...batch(runId, []),
    pos: poids.map((POID) => ({ POUID: `u-${POID}`, POID, CatalogID: "BOX1", RequestedQty: 6733, Status: "InProcess", Created: "2026-11-02T16:00:00", AvailTime: "2026-11-02T16:01:00", UserID: "tom", CustomerName: "לקוח בדיקה", Tags: "" })),
    route: poids.flatMap((POID) => STEPS.map((StepID, i) => ({ POID, StepID, Sequence: i + 1 }))),
    steps: poids.flatMap((POID) => STEPS.map((StepID, i) => ({ POSUID: `${POID}-${i}`, POID, StepID, Status: i === 0 ? "InProcess" : "Waiting", CurrentQty: 0 }))),
  });
  const count = async () => (await raw<{ n: number }>(`select count(*)::int as n from work_orders where plant_id = $1`, [s.plantId]))[0]!.n;
  const mappedTo = async (poid: string) => (await raw<{ new_id: string }>(`select new_id from legacy_map where plant_id = $1 and source_table = 'tbl_PO' and old_id = $2`, [s.plantId, `u-${poid}`]))[0]?.new_id;
  const notes = async (woId: string) => (await raw<{ summary: string }>(`select summary from movements where work_order_id = $1 and id like 'lgl-%'`, [woId])).map((m) => m.summary);

  const a = await openHere(s, "193252");
  must(await api.saveRoute({ woId: a.woId, centers: ["paper", "print", "die"] }));
  must(await api.releaseWork([a.woId]));
  const before = await stateOf(a.orderId, a.woId);
  const total = await count();

  await applyBatch(s.plantId, "live", jobs("opened-there", ["193252"]));
  assert.equal(await count(), total, "no second job");
  assert.deepEqual(await stateOf(a.orderId, a.woId), before, "what was done here stays");
  assert.equal(await mappedTo("193252"), a.woId, "the next update finds it");
  assert.deepEqual(await notes(a.woId), ["נפתחה גם בישנה (פקע 193252). לא נוצרה פקע נוספת, והפקע הזו לא מתעדכנת משם"]);
  const job = (await raw<{ legacy_no: string; legacy_sync: boolean }>(`select legacy_no, legacy_sync from work_orders where id = $1`, [a.woId]))[0]!;
  assert.deepEqual([job.legacy_no, job.legacy_sync], ["", false], "still a job of this system, for quantities and stock");

  await applyBatch(s.plantId, "live", jobs("again", ["193252"]));
  assert.equal(await count(), total);
  assert.deepEqual(await stateOf(a.orderId, a.woId), before);
  assert.equal((await notes(a.woId)).length, 1, "one note");

  // העותק שנוצר לפני התיקון נמחק כאן: לא חוזר, והשורה מקושרת לפקע שנשארה
  const b = await openHere(s, "193253");
  await raw(`insert into legacy_map (plant_id, source_table, old_id, new_table, new_id) values ($1, 'tbl_PO', 'u-193253', 'work_orders', 'deleted-copy')`, [s.plantId]);
  const withB = await count();
  await applyBatch(s.plantId, "live", jobs("copy-deleted", ["193253"]));
  assert.equal(await count(), withB, "the copy isn't made again");
  assert.equal(await mappedTo("193253"), b.woId);

  // שורות שאוחדו כאן: השורה שנפתחה גם בישנה היא חלק מהאיחוד
  await applyBatch(s.plantId, "live", batch("rows", [oldRow("193254"), oldRow("193255")]));
  const rows = must(await api.listOpenOrders()).filter((o) => o.jobNo === "193254" || o.jobNo === "193255");
  assert.equal(rows.length, 2);
  const merged = must(await api.mergeOrders({ name: "", parts: rows.map((row) => ({ orderId: row.id, qty: 50000, ups: 1 })) }));
  const withMerged = await count();
  await applyBatch(s.plantId, "live", jobs("merged-there", ["193254"]));
  assert.equal(await count(), withMerged, "no job beside the combination");
  const parent = (await raw<{ id: string }>(`select id from work_orders where plant_id = $1 and comb_code = $2`, [s.plantId, merged.code]))[0]!;
  assert.equal(await mappedTo("193254"), parent.id);

  // בוטלה כאן: אין מה להשאיר, הפקע מהישנה נכנסת
  const c = await openHere(s, "193256");
  await raw(`update work_orders set status = 'cancelled' where id = $1`, [c.woId]);
  await applyBatch(s.plantId, "live", jobs("cancelled-here", ["193256"]));
  assert.equal((await raw(`select id from work_orders where plant_id = $1 and legacy_no = '193256'`, [s.plantId])).length, 1);

  // שורה שלא נפתחה כאן: נכנסת כמו תמיד, במספר שלה
  await applyBatch(s.plantId, "live", jobs("only-there", ["193400"]));
  const imported = (await raw<{ wo_no: string; legacy_sync: boolean }>(`select wo_no, legacy_sync from work_orders where plant_id = $1 and legacy_no = '193400'`, [s.plantId]))[0]!;
  assert.deepEqual([imported.wo_no, imported.legacy_sync], ["193400", true]);
});

test("pallets opened while the job was overwritten (owner 2.11, 193307/1): after the restore they are listed and go back to sheets, so the cut and the die make the right units; a pallet past the cut stays out, and the fix is once, with a note in its movements", async () => {
  const s = await setup();
  const a = await openHere(s, "193360");
  must(await api.saveRoute({ woId: a.woId, centers: ["print", "cut", "die", "pack"] }));
  must(await api.saveReleaseLine({ woId: a.woId, qty: 2778, perSheet: 18, cut: 2 }));
  // כמו ב־193307: נדרסה, שוחררה ביחידות, והמשטחים נפתחו כך
  await raw(`update orders set center_traits = '{}', station_notes = '[]', per_sheet = 1 where id = $1`, [a.orderId]);
  await raw(`update work_orders set qty_in_sheets = false where id = $1`, [a.woId]);
  must(await api.releaseWork([a.woId]));
  const run = async (woId: string, machine: string) => {
    if (machine === "bobst") await giveDots();
    must(await api.startSetup({ woId, machineId: `${s.plantId}-${machine}` }));
    must(await api.startRun(woId));
  };
  await run(a.woId, "kba");
  must(await pallet.createPallet({ woId: a.woId, qty: 2000, print: false }));
  must(await pallet.createPallet({ woId: a.woId, qty: 500, print: false }));
  const idOf = async (woNo: string) => ((await raw(`select id from work_orders where wo_no = $1`, [woNo]))[0] as any).id as string;
  const firstId = await idOf("193360/1");
  const secondId = await idOf("193360/2");
  const flag = async (woId: string) => Boolean(((await raw(`select qty_in_sheets from work_orders where id = $1`, [woId]))[0] as any).qty_in_sheets);
  const qty = async (woId: string) => Number(((await raw(`select qty from work_orders where id = $1`, [woId]))[0] as any).qty);
  assert.equal(await flag(firstId), false, "opened in units");
  assert.equal(must(await legacyApi.checkLegacyUnits()).openPallets.length, 0, "not before the job is restored");
  // המשטח השני כבר עבר חיתוך ביחידות: סימון עכשיו היה מכפיל בשטאנץ בלי החיתוך
  await run(secondId, "cut");
  must(await api.finishStep({ woId: secondId, good: 500, scrap: 0 }));

  assert.equal(must(await legacyApi.fixLegacyOpens({ woIds: [a.woId] })), 1);
  const list = must(await legacyApi.checkLegacyUnits()).openPallets;
  assert.deepEqual(list.map((p) => [p.woId, p.woNo, p.jobNo, p.qty, p.perSheet]), [[firstId, "193360/1", "193360", 2000, 18]], "only the pallet before the cut");

  assert.equal(must(await legacyApi.fixLegacyOpenPallets({ woIds: list.map((p) => p.woId) })), 1);
  assert.equal(await flag(firstId), true);
  assert.equal(await flag(secondId), false, "the other is untouched");
  assert.equal(await qty(firstId), 2000, "the quantity itself doesn't change");
  const moves = (await raw(`select summary from movements where work_order_id = $1 and id like 'lgp-%'`, [firstId])) as any[];
  assert.equal(moves.length, 1);
  assert.match(moves[0].summary, /2,000 גיליונות/);
  assert.equal(must(await legacyApi.checkLegacyUnits()).openPallets.length, 0, "once");

  await run(firstId, "cut");
  must(await api.finishStep({ woId: firstId, good: 2000, scrap: 0 }));
  assert.equal(await qty(firstId), 4000, "the cut multiplies");
  await run(firstId, "bobst");
  must(await api.finishStep({ woId: firstId, good: 4000, scrap: 0 }));
  assert.equal(await qty(firstId), 36000, "2,000 sheets × 18");
});

test("the five copies on the floor (owner 2.11-3.11: 'אתה', 'כן', 'חדשה'): a copy and its pallet are cancelled and leave the floor, its record and movements stay, the job opened here isn't touched; only the exact pair with that job alive; twice is the same; the next update from the old system leaves it", async () => {
  const s = await setup();
  must(await legacyApi.decideLegacyIssue({ kind: "user", oldValue: "tom", decision: "member", newValue: "" }));
  const keeper = await openHere(s, "193252");
  must(await api.saveRoute({ woId: keeper.woId, centers: ["paper", "print", "die"] }));
  must(await api.releaseWork([keeper.woId]));
  const before = await stateOf(keeper.orderId, keeper.woId);
  // כמו שהעדכון מהישנה יצר אותם
  const copy = async (no: string, poid: string) => {
    const { id: orderId } = must(await api.createOrder({ jobNo: no, orderNo: `PO-${no}`, customer: "לקוח בדיקה", itemCode: "BOX1", description: "קופסה", qty: 6733, gross: 6733, dueDate: "2026-12-01" }));
    const { id: woId } = must(await api.advanceOrder({ orderId, qty: 6733, gross: 6733 }));
    must(await api.saveRoute({ woId, centers: ["print", "die"] }));
    must(await api.releaseWork([woId]));
    await raw(`update work_orders set legacy_no = $2, legacy_sync = true where id = $1`, [woId, poid]);
    return { orderId, woId };
  };
  const dup = await copy("1003314", "193252");
  const noKeeper = await copy("1003312", "193250");
  const other = await copy("1003399", "193999");
  // משטח שנפתח מהעותק, ודיווח פתוח על המכונה (1003316/1, עובד ג)
  const palletId = crypto.randomUUID();
  await raw(`insert into work_orders (id, plant_id, wo_no, order_id, qty, gross_qty, status, created_by) values ($1, $2, '1003314/1', $3, 2850, 2850, 'released', 'dev-user')`, [palletId, s.plantId, dup.orderId]);
  const step = ((await raw(`select id from route_steps where work_order_id = $1 and status = 'active' limit 1`, [dup.woId]))[0] as any).id;
  await raw(`insert into runs (id, plant_id, work_order_id, step_id, machine_id, operator_id, phase, good_qty, scrap_qty, started_at) values ('run-copy', $1, $2, $3, $4, 'dev-user', 'run', 0, 0, now())`, [s.plantId, dup.woId, step, `${s.plantId}-print`]).catch(async () => {
    await raw(`alter table runs drop constraint if exists runs_machine_id_fkey`);
    await raw(`insert into runs (id, plant_id, work_order_id, step_id, machine_id, operator_id, phase, good_qty, scrap_qty, started_at) values ('run-copy', $1, $2, $3, 'no-machine', 'dev-user', 'run', 0, 0, now())`, [s.plantId, dup.woId, step]);
  });
  const moved = await raw(`select id from movements where work_order_id = $1`, [dup.woId]);
  // עותק עם פקע שנפתחה כאן ודיווח אחרי ההחלטה: מישהו עבד עליו, ולא מתבטל
  await openHere(s, "193253");
  const worked = await copy("1003315", "193253");
  // מה שהיה לפני ההחלטה (חצות, 3.11 בשעון ישראל)
  await raw(`update movements set created_at = timestamptz '2026-11-02 18:00:00+00' where work_order_id = $1`, [dup.woId]);

  const script = readFileSync("migrations/0146_cancel_copies_2_11.sql", "utf8").replace(/^--.*$/gm, "");
  const migrate = async () => {
    for (const statement of script.split(/;\s*\n/).map((x) => x.trim()).filter(Boolean)) await raw(statement);
  };
  await migrate();

  const job = async (id: string) => (await raw(`select status, legacy_sync, legacy_no from work_orders where id = $1`, [id]))[0] as any;
  assert.deepEqual(await job(dup.woId), { status: "cancelled", legacy_sync: false, legacy_no: "193252" }, "off the floor, the record stays");
  assert.equal((await job(palletId)).status, "cancelled", "and the pallet opened from it");
  assert.deepEqual(((await raw(`select phase from runs where id = 'run-copy'`)) as any[]).map((r) => r.phase), ["cleared"], "no machine stays taken");
  assert.match(((await raw(`select cancel_reason from orders where id = $1`, [dup.orderId]))[0] as any).cancel_reason, /עותק של פקע 193252/);
  assert.equal((await raw(`select id from movements where work_order_id = $1`, [dup.woId])).length, moved.length + 1, "its movements stay, with one note");
  assert.equal((await raw(`select ref from legacy_keep where plant_id = $1 and ref = '193252'`, [s.plantId])).length, 1, "the compare doesn't show it as a gap");
  assert.deepEqual(await stateOf(keeper.orderId, keeper.woId), before, "the job opened here isn't touched");
  assert.equal((await job(noKeeper.woId)).status, "released", "no job opened here: stays");
  assert.equal((await job(other.woId)).status, "released", "not on the list: stays");
  assert.equal((await job(worked.woId)).status, "released", "a movement after the decision: stays, to be checked by hand");
  assert.equal(must(await api.listOpenOrders()).some((o) => o.id === dup.orderId), false, "and it doesn't go back to the open screen");

  await migrate();
  assert.equal((await raw(`select id from movements where work_order_id = $1`, [dup.woId])).length, moved.length + 1, "twice is the same");

  // העדכון הבא מהישנה לא מחזיר אותו
  await raw(`insert into legacy_map (plant_id, source_table, old_id, new_table, new_id) values ($1, 'tbl_PO', 'u-193252', 'work_orders', $2)`, [s.plantId, dup.woId]);
  const count = async () => (await raw<{ n: number }>(`select count(*)::int as n from work_orders where plant_id = $1`, [s.plantId]))[0]!.n;
  const total = await count();
  await applyBatch(s.plantId, "live", {
    ...batch("after-copy", []),
    pos: [{ POUID: "u-193252", POID: "193252", CatalogID: "BOX1", RequestedQty: 6733, Status: "InProcess", Created: "2026-11-02T16:00:00", AvailTime: "2026-11-02T16:01:00", UserID: "tom", CustomerName: "לקוח בדיקה", Tags: "" }],
    route: [{ POID: "193252", StepID: "הדפסה", Sequence: 1 }],
    steps: [{ POSUID: "193252-0", POID: "193252", StepID: "הדפסה", Status: "InProcess", CurrentQty: 0 }],
  } as never);
  assert.equal(await count(), total);
  assert.equal((await job(dup.woId)).status, "cancelled");
  assert.deepEqual(await stateOf(keeper.orderId, keeper.woId), before);
});

test("reading an attribute change back from its movement: from ← to, an emptied field, a value with the separator, a retroactive addition; another station's text is not read", () => {
  const map = {
    paper: [
      { key: "special", label: "מידה מיוחדת" },
      { key: "knife", label: "מידה סכין" },
      { key: "note", label: "הערות מיוחדות" },
    ],
    print: [{ key: "varnish", label: "לכה" }, { key: "face", label: "צבעי חזית" }],
  } as never;
  assert.deepEqual(traitMoveValues("הוראות נייר: מידה מיוחדת: מידת מינימום 80/59 לחתוך מנייר רטוב ← 68/86 · מידה סכין: — ← מידת מינימום 80/59 לחתוך מנייר רטוב", map), {
    centerId: "paper",
    values: { special: "68/86", knife: "מידת מינימום 80/59 לחתוך מנייר רטוב" },
  });
  assert.deepEqual(traitMoveValues("הוראות הדפסה: צבעי חזית: — ← שחור + לכה סופט · לכה: סמי מט ← —", map), { centerId: "print", values: { face: "שחור + לכה סופט", varnish: "" } });
  assert.deepEqual(traitMoveValues("הוראות נייר: הערות מיוחדות: — ← לחתוך · בזהירות · מידה סכין: — ← 80", map), { centerId: "paper", values: { note: "לחתוך · בזהירות", knife: "80" } });
  assert.deepEqual(traitMoveValues("תוספת רטרואקטיבית (לא הוזן בייצור): לכה = מבריק · הדפסה", map), { centerId: "print", values: { varnish: "מבריק" } });
  assert.equal(traitMoveValues("סיום שלב קדם דפוס", map), null);
});
