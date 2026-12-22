// משטח מעורב ביציאה מהשטאנץ (הבעלים 13.12: "ביציאה מהשטאנץ יוצא שילוט לפי מספר הסוגים על המשטח, צריך לבצע תכנון לשילוט מעורב").
// הבעלים בחר סקיצה 1 (שלט אחד לכל הסוגים שעל המשטח, עם טבלה ודף המשך) וסקיצה 5 (סריקת השלט בתחנה הבאה מציגה את הסוגים לבחירה).
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser, getSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as pallet from "@/lib/mes/pallet-api";
import { mixedGroup, mixedHide, mixedPages } from "@/lib/mes/rules/mixed-pallet";
import { combIdOf, signScanCode } from "@/lib/mes/rules/scan-code";
import { giveDots } from "./die-helper.ts";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const jobNo = () => String(670000 + Math.floor(Math.random() * 29999));

/** גיליון של 500: בן א׳ 1,000 (2 בגיליון) ובן ב׳ 500 (1 בגיליון). עומד בשטאנץ, על מכונה */
async function comboAtDie(after: [string[], string[]], lots: [string, string] = ["", ""]) {
  const uid = `mps-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל משטח מעורב" }));
  const order = async (qty: number, item: string, lot: string) => {
    const n = jobNo();
    const id = must(await api.createOrder({ jobNo: n, orderNo: `PO-${n}`, customer: "לקוח", itemCode: `${item}-${n}`, description: `מוצר ${item}`, qty, gross: qty, dueDate: "2036-12-01" })).id;
    if (lot) await raw(`update orders set lot = $2 where id = $1`, [id, lot]);
    return { id, no: n };
  };
  const a = await order(1000, "A", lots[0]);
  const b = await order(500, "B", lots[1]);
  const combo = must(await api.mergeOrders({ name: "קומבו", parts: [{ orderId: a.id, qty: 1000, ups: 2 }, { orderId: b.id, qty: 500, ups: 1 }] }));
  const detail = must(await api.getWo(combo.id));
  must(await api.saveRoute({ woId: combo.id, centers: ["print", "die"], parts: detail.parts.map((part, i) => ({ id: part.id, after: after[i]! })) }));
  must(await api.releaseWork([combo.id]));
  must(await api.startSetup({ woId: combo.id, machineId: `${p.plantId}-kba` }));
  must(await api.startRun(combo.id));
  must(await api.finishStep({ woId: combo.id }));
  await giveDots();
  must(await api.startSetup({ woId: combo.id, machineId: `${p.plantId}-bobst` }));
  must(await api.startRun(combo.id));
  return { p, a, b, combo, comboNo: detail.woNo };
}

test("the rules: who shares the mixed sign, pages of rows, the logo follows every order on the pallet, the scan code keeps every pallet number", () => {
  // אותה תחנה — שלט אחד; בן לתחנה אחרת יורד מהמשטח ומקבל שלט משלו; פחות משניים — אין משטח מעורב
  assert.deepEqual(mixedGroup([{ id: "a", toCenter: "הדבקה", qty: 10 }, { id: "b", toCenter: "הדבקה", qty: 5 }]), ["a", "b"]);
  assert.deepEqual(mixedGroup([{ id: "a", toCenter: "הדבקה", qty: 10 }, { id: "b", toCenter: "אריזה", qty: 5 }]), []);
  assert.deepEqual(mixedGroup([{ id: "a", toCenter: "הדבקה", qty: 10 }, { id: "b", toCenter: "אריזה", qty: 5 }, { id: "c", toCenter: "אריזה", qty: 5 }]), ["b", "c"]);
  assert.deepEqual(mixedGroup([{ id: "a", toCenter: "הדבקה", qty: 10 }, { id: "b", toCenter: "הדבקה", qty: 0 }]), [], "a child with nothing on the pallet isn't on it");
  // 6 בדף הראשון, 14 בכל דף המשך (הבעלים: "אם יהיה יותר סוגים מהמקום בדף צריך להעביר חלק מהמידע לדף השני")
  const rows = Array.from({ length: 23 }, (_, i) => i + 1);
  assert.deepEqual(mixedPages(rows).map((p) => p.length), [6, 14, 3]);
  assert.deepEqual(mixedPages(rows.slice(0, 6)).map((p) => p.length), [6]);
  assert.deepEqual(mixedPages(rows.slice(0, 8))[1], [7, 8]);
  // לוגו ושורת החברה: יורדים אם אחת ההזמנות מורידה אותם; שאר השדות לכל שורה בנפרד
  assert.deepEqual(mixedHide([[], ["logo", "itemCode"]]), ["logo"]);
  assert.deepEqual(mixedHide([["company"], []]), ["company"]);
  assert.deepEqual(mixedHide([["orderNo"], ["lot"]]), []);
  // הקוד של השלט המעורב: כל מספרי המשטח (משטח 2 שיצא מהשטאנץ ממשטח 1 של האיחוד), ונסרק חזרה כמו שהוא
  const joined = "1003477+1003480+1003570";
  assert.equal(signScanCode(`${joined}/1/2`, "COMB/0071", true), "COMB/0071/1/2");
  assert.equal(signScanCode(`${joined}/1/2`, "COMB/0071"), "COMB/0071/2", "a regular sign is as before");
  assert.equal(signScanCode(`${joined}/3`, "COMB/0071", true), "COMB/0071/3");
  assert.deepEqual(combIdOf("COMB/0071/1/2"), { comb: "COMB/0071", pallet: "1/2" });
  assert.deepEqual(combIdOf("COMB/0071/2"), { comb: "COMB/0071", pallet: "2" }, "old signs read the same");
});

test("the owner 13.12, sketch 1: a pallet out of the die whose kinds go on together prints one mixed sign; restore and the child's card find it; undo removes it", async () => {
  const { p, a, b, combo, comboNo } = await comboAtDie([["glue"], ["glue"]], ["4 צבעים + לכה", "פנטון 286"]);
  const out = must(await pallet.createPallet({ woId: combo.id, qty: 200, print: false }));
  // השלטים של הבנים נשארים (שחזור לסוג בודד), ומסומנים במשטח
  assert.equal(out.signs?.length, 2);
  assert.ok(out.signs!.every((s) => s.groupId === out.id), "each child's sign sits on the pallet");
  const mixed = out.mixedSign!;
  assert.ok(mixed, "one mixed sign for the pallet");
  assert.equal(mixed.kind, "mixed");
  assert.equal(mixed.id, out.id, "the mixed sign is the physical pallet itself");
  assert.equal(mixed.destWoNo, `${comboNo}/1`);
  assert.equal(mixed.qty, 600, "200 sheets × 2 + 200 × 1");
  assert.deepEqual(
    mixed.mixed!.map((r) => [r.woNo, r.qty, r.lot, r.orderNo]).sort(),
    [
      [`${a.no}/1`, 400, "4 צבעים + לכה", `PO-${a.no}`],
      [`${b.no}/1`, 200, "פנטון 286", `PO-${b.no}`],
    ].sort(),
    "a row per kind: sub-job, quantity, details, order (no customer)",
  );
  assert.equal(mixed.customer, "", "no customer on the mixed sign");
  const grouped = (await raw(`select count(*)::int as n from pallets where group_id = $1`, [out.id])) as { n: number }[];
  assert.equal(grouped[0]!.n, 2);

  // שחזור שלט: בכרטיס הגיליון ובכרטיס של כל בן — גם השלט המעורב
  const sql = await getSql();
  const onSheet = await pallet.palletLabelsOf(sql, p.plantId, combo.id);
  assert.ok(onSheet.some((l) => l.id === out.id && l.mixed?.length === 2), "the sheet's restore list has the mixed sign");
  const kidSub = ((await raw(`select id from work_orders where wo_no = $1`, [`${a.no}/1`])) as { id: string }[])[0]!.id;
  const onKid = await pallet.palletLabelsOf(sql, p.plantId, kidSub);
  assert.ok(onKid.some((l) => l.id === out.id && l.mixed?.length === 2), "the child's card has the mixed sign it sits on");
  assert.ok(onKid.some((l) => l.kind === "job" && l.woNo === `${a.no}/1`), "and its own sign");

  // ביטול המשטח: הכל חוזר, גם השלט המעורב
  const last = must(await api.getInquiry(combo.id)).movements.find((m) => m.kind === "pallet" && m.canUndo)!;
  must(await api.undoMovement({ id: last.id, reason: "בדיקה" }));
  assert.equal(((await raw(`select count(*)::int as n from pallets where group_id = $1 or id = $1`, [out.id])) as { n: number }[])[0]!.n, 0);
});

test("the owner 13.12, sketch 5: scanning the mixed sign at the next station lists the kinds waiting there; one kind opens; elsewhere says where", async () => {
  const { combo, comboNo } = await comboAtDie([["glue"], ["glue"]]);
  const out = must(await pallet.createPallet({ woId: combo.id, qty: 200, print: false }));
  const mixed = out.mixedSign!;
  const code = signScanCode(mixed.destWoNo, mixed.combCode, true);
  const atGlue = must(await api.findScannedJob({ code, centerId: "glue" }))!;
  assert.deepEqual(atGlue.mixed!.map((k) => k.woNo).sort(), out.signs!.map((s) => s.woNo).sort(), "both kinds to pick from");
  assert.ok(atGlue.mixed!.every((k) => k.centerId === "glue" && k.qty > 0 && k.itemCode));
  // the joined number scans the same
  const byNumber = must(await api.findScannedJob({ code: `${comboNo}/1`, centerId: "glue" }))!;
  assert.equal(byNumber.mixed?.length, 2);
  // one kind already moved on: the other opens straight away
  const first = atGlue.mixed![0]!;
  await raw(`update route_steps set center_id = 'pack' where work_order_id = $1 and status = 'active'`, [first.woId]);
  const one = must(await api.findScannedJob({ code, centerId: "glue" }))!;
  assert.equal(one.mixed, undefined);
  assert.equal(one.woId, atGlue.mixed![1]!.woId);
  // scanned at a station where none of them waits: where they are
  const away = must(await api.findScannedJob({ code, centerId: "die" }))!;
  assert.ok(away.woId && away.centerId && away.centerId !== "die");
});

test("kinds going to different stations leave the pallet: each keeps its own sign, as before", async () => {
  const { combo } = await comboAtDie([["glue"], ["pack"]]);
  const out = must(await pallet.createPallet({ woId: combo.id, qty: 200, print: false }));
  assert.equal(out.mixedSign, undefined);
  assert.equal(out.signs?.length, 2);
  assert.ok(out.signs!.every((s) => !s.groupId));
});
