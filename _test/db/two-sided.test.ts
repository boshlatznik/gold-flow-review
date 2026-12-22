// פק״ע דו־צדדית: צד א׳ = הפק״ע המקורית, צד ב׳ = אותו מספר עם D. מהישנה, תגים, ולא מקור להעתקה/קישור.
import * as legacyApi from "./legacy-api.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { applyBatch, type LegacyBatch } from "@/modules/legacy/server/sync.server";
import { isSideLot, legacySideBase, sideOf } from "@/lib/mes/rules/two-sided";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
function fails<T>(r: R<T>, re?: RegExp): string {
  assert.equal(r.ok, false, "expected failure, got ok");
  const e = (r as { error: string }).error;
  if (re) assert.match(e, re);
  return e;
}

test("two-sided rules: side B by the mark or a D number, side A is the original; a lot that only says the side is not a detail", () => {
  assert.equal(sideOf({ woNo: "245356D", itemCode: "Dot163005 - B צד", jobType: "דו צדדי" }), "b");
  assert.equal(sideOf({ woNo: "245357", itemCode: "Dot163005 - B צד", jobType: "רגיל" }), "b", "the mark alone");
  assert.equal(sideOf({ woNo: "245356", itemCode: "Dot163005", jobType: "דו צדדי" }), "a");
  assert.equal(sideOf({ woNo: "245356", itemCode: "Dot163005", jobType: "רגיל" }), "");
  for (const lot of ["צד B", "צד ב׳", "צד א", " צד A "]) assert.ok(isSideLot(lot), lot);
  for (const lot of ["קאנאפס", "", "צד B ירוק"]) assert.ok(!isSideLot(lot), lot);
  // כמו בישנה: גם מספרים עם אות לפני ה־D
  assert.equal(legacySideBase("191622D"), "191622");
  assert.equal(legacySideBase("82741CD"), "82741C");
  assert.equal(legacySideBase("120101BD"), "120101B");
  assert.equal(legacySideBase("191622"), "");
});

async function plant(name: string) {
  const uid = `ts-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: name }));
  must(await legacyApi.createLegacyToken());
  return p;
}

// כמו בישנה: 191622 (צד א׳) ו־191622D (צד ב׳), "פרטים" = "צד B" בשניהם
const sideA = { POUID: "a1", POID: "191622", CatalogID: "Dot163005", RequestedQty: 1000, Status: "InProcess", Created: "2026-10-01T08:00:00", UserID: "tom", CustomerName: "לקוח לה הצפון בע\"מ", CustomerOrderNumber: "13/019697", LotID: "צד B" };
const sideB = { ...sideA, POUID: "b1", POID: "191622D", CatalogID: "Dot163005 - B צד" };
const batch = (runId: string, pos: object[]): LegacyBatch => ({
  runId,
  first: true,
  last: true,
  users: [{ UserID: "tom", Description: "the owner" }],
  route: [{ POID: "191622", StepID: "שטאנץ", Sequence: 1 }],
  catalog: [
    { CatalogUID: "c1", CatalogID: "Dot163005", Description: "כמיפל אריזת מתנה" },
    { CatalogUID: "c2", CatalogID: "Dot163005 - B צד", Description: "כמיפל אריזת מתנה - B צד" },
  ],
  pos: pos as LegacyBatch["pos"],
});
const byLegacy = async (plantId: string, poid: string) =>
  (await raw(`select w.id, w.wo_no, w.job_type, w.linked, o.job_no, o.item_code, o.lot from work_orders w join orders o on o.id = w.order_id where w.plant_id = $1 and w.legacy_no = $2`, [plantId, poid]))[0] as any;

test("legacy two-sided: side B keeps its old number — side A's number with D — whichever side arrives first (owner 31.10: numbers as in the old system)", async () => {
  const p = await plant("מפעל דו צדדי");
  must(await legacyApi.decideLegacyIssue({ kind: "user", oldValue: "tom", decision: "member" }));
  // צד ב׳ הגיע לבד: כבר במספר שלו בישנה
  await applyBatch(p.plantId, "live", batch("r1", [sideB]));
  const early = await byLegacy(p.plantId, "191622D");
  assert.equal(early?.wo_no, "191622D");
  // צד א׳ מגיע: 191622, וצד ב׳ נשאר — בלי שינוי מספר
  await applyBatch(p.plantId, "live", batch("r2", [sideA, sideB]));
  const a = await byLegacy(p.plantId, "191622");
  const b = await byLegacy(p.plantId, "191622D");
  assert.equal(b.wo_no, `${a.wo_no}D`);
  assert.equal(b.job_no, `${a.wo_no}D`, "the order number too");
  assert.deepEqual([a.job_type, b.job_type], ["דו צדדי", "דו צדדי"]);
  assert.equal(b.linked, a.wo_no, "side B's only link is side A");
  assert.equal(a.wo_no, "191622");
  const moves = must(await api.getInquiry(b.id)).movements;
  assert.ok(!moves.some((m) => m.kind === "order" && m.summary.includes("→")), JSON.stringify(moves));
  // תג הצד במקום "צד B" שב"פרטים"
  assert.equal(sideOf({ woNo: a.wo_no, itemCode: a.item_code, jobType: a.job_type }), "a");
  assert.equal(sideOf({ woNo: b.wo_no, itemCode: b.item_code, jobType: b.job_type }), "b");
  assert.ok(isSideLot(a.lot));
  // סנכרון חוזר לא מבטל את הקישור ולא משנה שוב
  await applyBatch(p.plantId, "live", batch("r3", [sideA, sideB]));
  const again = await byLegacy(p.plantId, "191622D");
  assert.deepEqual([again.wo_no, again.linked], [b.wo_no, a.wo_no]);
  assert.equal(must(await api.getInquiry(b.id)).movements.filter((m) => m.kind === "order").length, 0);

  // צד ב׳ שמגיע אחרי צד א׳: ישר במספר עם D
  const a2 = { ...sideA, POUID: "a2", POID: "191700", CustomerOrderNumber: "13/020000" };
  const b2 = { ...sideB, POUID: "b2", POID: "191700D", CustomerOrderNumber: "13/020000" };
  await applyBatch(p.plantId, "live", batch("r4", [a2]));
  await applyBatch(p.plantId, "live", batch("r5", [a2, b2]));
  assert.equal((await byLegacy(p.plantId, "191700D")).wo_no, `${(await byLegacy(p.plantId, "191700")).wo_no}D`);

  // צד ב׳ לא מופיע ב"העתק מפק״ע" ולא ניתן להעתקה או לקישור
  const found = must(await api.searchCopyJobs("Dot163005")).map((r) => r.jobNo);
  assert.ok(found.includes(a.wo_no), "side A can be copied from");
  assert.ok(!found.includes(b.wo_no), "side B is not offered");
  const no = String(680000 + Math.floor(Math.random() * 9999));
  const { id: orderId } = must(await api.createOrder({ jobNo: no, orderNo: `PO-${no}`, customer: "לקוח", itemCode: "Dot163005", description: "מוצר", qty: 1000, gross: 1000, dueDate: "2026-12-01" }));
  assert.ok(!must(await api.findRepeats(orderId)).some((r) => r.jobNo === b.wo_no));
  fails(await api.advanceOrder({ orderId, qty: 1000, gross: 1000, linked: b.wo_no }), /צד ב׳/);
  fails(await api.advanceOrder({ orderId, qty: 1000, gross: 1000, sourceWoId: b.id }), /צד ב׳/);
  must(await api.advanceOrder({ orderId, qty: 1000, gross: 1000, linked: a.wo_no }));
});
