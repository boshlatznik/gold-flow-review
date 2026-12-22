// חלון התנועות (בעלים 1.11.2026: "30000 גיליונות — גל׳, לא יח׳"; "כל תנועה תופסת הרבה מקום"): טקסט התנועה מתפרק לעמודות,
// והכמות ביחידה הנכונה — גם בתנועות שכבר יובאו מהישנה עם "יח׳".
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { dieOutInSheets, legacyRow, moveDetail, qtyUnitAt, summaryUnit, transferUnit } from "@/lib/mes/rules/move-row";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const route = (...centers: string[]) => centers.map((centerId, i) => ({ centerId, seq: i + 1 }));

test("sheets up to and including the die, units after it — also with one unit on the sheet", () => {
  const full = route("prepress", "print", "foil", "die", "glue", "pack", "ship");
  assert.deepEqual(full.map((s) => qtyUnitAt(s.centerId, full)), ["sheets", "sheets", "sheets", "sheets", "units", "units", "units"]);
  // מעבר שני בשטאנץ: הפיצול במסומן
  const twoPasses = [{ centerId: "die", seq: 1 }, { centerId: "foil", seq: 2 }, { centerId: "die", seq: 3, split: true }, { centerId: "glue", seq: 4 }];
  assert.equal(qtyUnitAt("foil", twoPasses), "sheets");
  assert.equal(qtyUnitAt("glue", twoPasses), "units");
  // בלי שטאנץ: בן של קומבינציה — יחידות; עבודה בלי חיתוך צורה — גיליונות עד החיתוך
  assert.equal(qtyUnitAt("glue", route("glue", "pack")), "units");
  const noDie = route("print", "cut", "pack");
  assert.deepEqual(noDie.map((s) => qtyUnitAt(s.centerId, noDie)), ["sheets", "sheets", "units"]);
  // תחנה שלא בניתוב
  assert.equal(qtyUnitAt("מחסן", full), "units");
  assert.equal(qtyUnitAt("print", route("glue", "die")), "sheets");
});

test("an imported transfer counts in the unit of the station it left (190814: die → glue 15,900 is sheets, glue → shipping units); from opening: the station it reached", () => {
  const full = route("paper", "print", "die", "glue", "ship");
  assert.equal(transferUnit("die", "glue", full, true), "sheets");
  assert.equal(transferUnit("glue", "ship", full, true), "units");
  assert.equal(transferUnit("print", "die", full, true), "sheets");
  assert.equal(transferUnit("פתיחה", "die", full, true), "sheets", "opening isn't a station on the route");
  assert.equal(transferUnit("die", "ship", full, true), "sheets", "straight from the die");
  // a job that doesn't turn into units, or a total too big to be sheets: units after the die
  assert.equal(transferUnit("die", "glue", full, false), "units");
  // a combination child: the die isn't on its route
  assert.equal(transferUnit("die", "glue", route("glue", "pack", "ship"), true), "units");
  assert.equal(dieOutInSheets(15900, 6, 111000), true);
  assert.equal(dieOutInSheets(119400, 4, 120000), false, "119,400 × 4 is far more than the job: this count is units");
  assert.equal(dieOutInSheets(5000, 1, 5000), false, "one on the sheet: nothing to turn");
});

test("an imported move is read into its parts; the unit written in the text is not trusted", () => {
  assert.deepEqual(legacyRow("העברה: קדם דפוס → הדפסה · 30000 יח׳"), { what: "העברה", detail: "", from: "קדם דפוס", to: "הדפסה", qty: 30000 });
  assert.deepEqual(legacyRow("העברה: הדפסה → שטאנץ"), { what: "העברה", detail: "", from: "הדפסה", to: "שטאנץ", qty: null });
  assert.deepEqual(legacyRow("בוטל בישנה: העברה בין תחנות · שטאנץ → הדבקה · 400 יח׳"), { what: "בוטל בישנה", detail: "העברה בין תחנות", from: "שטאנץ", to: "הדבקה", qty: 400 });
  assert.deepEqual(legacyRow("בוטל בישנה: פחת · הדפסה"), { what: "בוטל בישנה", detail: "פחת", from: "הדפסה", to: "", qty: null });
  assert.deepEqual(legacyRow("בוטל בישנה: פחת"), { what: "בוטל בישנה", detail: "פחת", from: "", to: "", qty: null });
  assert.deepEqual(legacyRow("הדפסה: סיבת פער: 12 פסולים"), { what: "סיבת פער", detail: "12 פסולים", from: "הדפסה", to: "", qty: null });
  assert.deepEqual(legacyRow("אישור QA: אישור טלפוני"), { what: "אישור QA", detail: "אישור טלפוני", from: "", to: "", qty: null });
  assert.deepEqual(legacyRow("תחילת ייצור"), { what: "תחילת ייצור", detail: "", from: "", to: "", qty: null });
});

test("a system move does not repeat its own name", () => {
  assert.deepEqual(moveDetail("תחילת ייצור", "תחילת ייצור"), { extra: "", detail: "" });
  assert.deepEqual(moveDetail("דיווח כמות", "דיווח כמות: טוב 500, פסול 20"), { extra: "", detail: "טוב 500, פסול 20" });
  assert.deepEqual(moveDetail("סטאפ", "סטאפ · KBA · הדפסה"), { extra: "", detail: "KBA · הדפסה" });
  assert.deepEqual(moveDetail("משטח", "משטח 3 · דווח 800 גל׳ אל הדבקה · 245/3"), { extra: "3", detail: "דווח 800 גל׳ אל הדבקה · 245/3" });
  assert.deepEqual(moveDetail("שחרור לרצפה", "שחרור לרצפה (צד B)"), { extra: "", detail: "(צד B)" });
  assert.deepEqual(moveDetail("סיום שלב", "קידום מהדפסה אל שטאנץ"), { extra: "", detail: "קידום מהדפסה אל שטאנץ" });
  // בעלים 16.11 (1003320/1): "אמור להראות 20 מדבקות שזה 9000 יח'" — לא "תוויות מיכל 209000 יח׳"
  assert.deepEqual(moveDetail("תוויות מיכל", "תוויות מיכל 20 · 9000 יח׳ · 450 בקופסה · יתרה 15720"), { extra: "", detail: "20 מדבקות · 9,000 יח׳ · 450 בקופסה · יתרה 15720" });
  assert.deepEqual(moveDetail("תוויות מיכל", "תוויות מיכל 3"), { extra: "", detail: "3 מדבקות" });
  // תחילת מילה אחרת היא לא השם
  assert.deepEqual(moveDetail("משטח", "משטחים אוחדו"), { extra: "", detail: "משטחים אוחדו" });
});

test("the text is corrected only on sheets", () => {
  assert.equal(summaryUnit("העברה: קדם דפוס → הדפסה · 30000 יח׳", "sheets"), "העברה: קדם דפוס → הדפסה · 30000 גל׳");
  assert.equal(summaryUnit("משטח 3 · דווח 800 יח׳ אל הדבקה", "sheets"), "משטח 3 · דווח 800 גל׳ אל הדבקה");
  assert.equal(summaryUnit("העברה: שטאנץ → הדבקה · 400 יח׳", "units"), "העברה: שטאנץ → הדבקה · 400 יח׳");
});

test("job card: imported rows already in the database come out in columns with the right unit, and a new pallet at print says sheets", async () => {
  const uid = `mr-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "דנה כהן", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל תנועות" }));
  const jobNo = String(680000 + Math.floor(Math.random() * 9999));
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח", itemCode: "BOX1", description: "מארז", qty: 2000, gross: 2000, dueDate: "2026-12-01" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 2000, gross: 2000 }));
  must(await api.saveRoute({ woId, centers: ["print", "die", "glue"] }));
  const add = (id: string, summary: string, at: string) =>
    raw(`insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot, created_at) values ($1, $2, $3, 'legacy', $4, $5, '{}', $6)`, [`${jobNo}-${id}`, p.plantId, woId, summary, uid, at]);
  await add("a", "העברה: פתיחה → הדפסה · 2000 יח׳", "2026-09-27T10:00:00Z");
  await add("b", "העברה: הדפסה → שטאנץ · 1950 יח׳", "2026-09-28T10:00:00Z");
  await add("c", "העברה: שטאנץ → הדבקה · 7800 יח׳", "2026-09-29T10:00:00Z");
  await add("d", "תחילת ייצור", "2026-09-27T11:00:00Z");

  const rows = must(await api.getJobCard(woId)).movements.filter((m) => m.kind === "legacy");
  const row = (id: string) => rows.find((m) => m.id === `${jobNo}-${id}`)!;
  assert.deepEqual(
    [row("a").what, row("a").stationFrom, row("a").stationTo, row("a").qty, row("a").unit, row("a").summary],
    ["העברה", "פתיחה", "print", 2000, "sheets", "העברה: פתיחה → הדפסה · 2000 גל׳"],
  );
  assert.deepEqual([row("b").stationFrom, row("b").stationTo, row("b").qty, row("b").unit], ["print", "die", 1950, "sheets"]);
  assert.deepEqual([row("c").stationFrom, row("c").stationTo, row("c").qty, row("c").unit], ["die", "glue", 7800, "units"]);
  assert.deepEqual([row("d").what, row("d").detail, row("d").qty, row("d").stationFrom], ["תחילת ייצור", "", null, ""]);
  assert.ok(row("a").blocked && !row("a").canUndo, "an older imported transfer: undo only from the end");

  must(await api.releaseWork([woId]));
  must(await api.startSetup({ woId, machineId: `${p.plantId}-kba` }));
  must(await api.startRun(woId));
  const { createPallet } = await import("@/lib/mes/pallet-api");
  must(await createPallet({ woId, qty: 800, print: false }));
  const stored = (await raw(`select summary from movements where work_order_id = $1 and kind = 'pallet'`, [woId]))[0] as { summary: string };
  assert.match(stored.summary, /^משטח 1 · דווח 800 גל׳ אל /);
  const pallet = must(await api.getJobCard(woId)).movements.find((m) => m.kind === "pallet")!;
  assert.deepEqual([pallet.what, pallet.unit, pallet.stationFrom], ["1", "sheets", "print"]);
  assert.match(pallet.detail, /^דווח 800 גל׳ אל /);
});
