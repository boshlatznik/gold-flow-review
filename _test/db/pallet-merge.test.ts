// משטח חדש: עובר מיד לתחנה הבאה, איחוד משטחים בתחנה, ומה שהתת־פק״ע יורשת (חיתוך, גיליונות, קומבינציה).
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { giveDots } from "./die-helper.ts";

// השטאנץ לא מתחיל בלי מבלט במלאי: בבדיקות שלא עוסקות במבלטים לכל הזמנה יש DOT משלה
const startSetup = async (x: { woId: string; machineId: string }) => {
  if (x.machineId.endsWith("bobst")) await giveDots();
  return api.startSetup(x);
};
import * as pallet from "@/lib/mes/pallet-api";
import { askMergeSteps, comboMergeBlock, isMainKid, motherNo, pairComboParts, planMerge, type ComboMergeSide } from "@/lib/mes/rules/pallet-merge";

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

async function plant(name: string) {
  const uid = `pm-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  return must(await api.bootstrap({ plantName: name }));
}
const jobNo = () => String(670000 + Math.floor(Math.random() * 29999));
const row = async (woNo: string) =>
  (await raw(`select id, qty, status, qty_in_sheets, sheet_cut, cut_step_id, linked from work_orders where wo_no = $1 order by created_at desc limit 1`, [woNo]))[0] as any;
const at = async (woId: string) =>
  ((await raw(`select center_id from route_steps where work_order_id = $1 and status = 'active' order by seq limit 1`, [woId]))[0] as any)?.center_id ?? "";

test("merge rule: take from the next sub-jobs in order until the gap is covered", () => {
  assert.equal(motherNo("245355/מ1/מ2"), "245355");
  assert.equal(motherNo("245355/1/2"), "245355", "the numbering since 13.10.2026 — no מ");
  assert.equal(motherNo("245355"), "245355");
  const donors = [
    { id: "b", woNo: "J/מ2", qty: 100 },
    { id: "c", woNo: "J/מ3", qty: 400 },
    { id: "d", woNo: "J/מ4", qty: 50 },
  ];
  assert.deepEqual(planMerge(200, donors), { takes: [{ ...donors[0]!, take: 100 }, { ...donors[1]!, take: 100 }], short: 0 });
  assert.deepEqual(planMerge(80, donors).takes.map((t) => t.take), [80]);
  assert.equal(planMerge(900, donors).short, 350);
});

test("a new pallet moves straight on to the next station; a bigger pallet takes the gap from the second sub-job, then the third, as one pallet; undo returns it", async () => {
  const p = await plant("מפעל איחוד");
  const no = jobNo();
  const { id: orderId } = must(await api.createOrder({ jobNo: no, orderNo: `PO-${no}`, customer: "לקוח", itemCode: `IT-${no}`, description: "מוצר", qty: 1000, gross: 1000, dueDate: "2026-12-01" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 1000, gross: 1000 }));
  must(await api.saveRoute({ woId, centers: ["print", "die", "pack"] }));
  must(await api.releaseWork([woId]));
  must(await startSetup({ woId, machineId: `${p.plantId}-kba` }));
  must(await api.startRun(woId));
  // שלושה משטחים מההדפסה: כל אחד תת־פק״ע שמחכה לעבודה בשטאנץ, בלי כמות שנשארת תלויה בהדפסה
  for (const qty of [300, 100, 400]) must(await pallet.createPallet({ woId, qty, print: false }));
  const [m1, m2, m3] = await Promise.all([1, 2, 3].map((i) => row(`${no}/${i}`)));
  assert.deepEqual([m1.qty, m2.qty, m3.qty].map(Number), [300, 100, 400]);
  for (const m of [m1, m2, m3]) {
    assert.equal(m.status, "released");
    assert.equal(await at(m.id), "die", "ready for work at the next station right away");
  }
  assert.equal(Number((await row(no)).qty), 200);

  // בשטאנץ, על מ1 (300): משטח של 500. ההפרש 200 — 100 מ־מ2 ואז 100 מ־מ3
  must(await startSetup({ woId: m1.id, machineId: `${p.plantId}-bobst` }));
  must(await api.startRun(m1.id));
  // without the merge: 200 over the 300 that arrived is past the 55% ceiling of a later-station over-report (the owner 6.12) — refused
  fails(await pallet.createPallet({ woId: m1.id, qty: 500, print: false }), /55% מעל 300/);
  const options = must(await pallet.palletMergeOptions({ woId: m1.id, qty: 500 }));
  assert.equal(options.own, 300);
  assert.deepEqual(options.takes.map((t) => [t.woNo, t.take]), [[`${no}/2`, 100], [`${no}/3`, 100]]);
  assert.equal(options.short, 0);
  // אישור רק של השנייה: עוד חסר 100 — דיווח מעל מה שהגיע (300 + 100 מהאיחוד), 25%: בלי אישור העובד לא נוצר משטח (הבעלים 6.12)
  fails(await pallet.createPallet({ woId: m1.id, qty: 500, print: false, merge: [m2.id] }), /מעל מה שהגיע לתחנה \(400\) ב־100 \(25%\).*צריך אישור העובד/);
  const made = must(await pallet.createPallet({ woId: m1.id, qty: 500, print: false, merge: [m2.id, m3.id] }));
  assert.equal(made.palletNo, "1", "one pallet number on the whole quantity");
  assert.equal(made.qty, 500);
  assert.equal(made.remain, 0);
  const out = await row(`${no}/1/1`);
  assert.equal(Number(out.qty), 500);
  assert.equal(await at(out.id), "pack");
  assert.equal(Number((await raw(`select count(*)::int as n from pallets where source_wo_id in ($1, $2, $3)`, [m1.id, m2.id, m3.id]))[0]!.n), 1);
  // מ1 ומ2 נסגרו, מ3 נשארה עם 300 בשטאנץ — המספור שלהן לא השתנה
  assert.equal((await row(`${no}/1`)).status, "done");
  assert.deepEqual([(await row(`${no}/2`)).status, Number((await row(`${no}/2`)).qty)], ["done", 0]);
  assert.deepEqual([(await row(`${no}/3`)).status, Number((await row(`${no}/3`)).qty)], ["released", 300]);
  const mergeMoves = must(await api.getInquiry(m3.id)).movements.filter((m) => m.kind === "merge");
  assert.equal(mergeMoves.length, 1);
  assert.match(mergeMoves[0]!.summary, /נלקחו 100/);
  assert.ok(!mergeMoves[0]!.canUndo, "undone from the pallet, not here");

  // ביטול המשטח: הכול חוזר — מ1 300 בשטאנץ, מ2 100, מ3 400
  const move = must(await api.getInquiry(m1.id)).movements.find((m) => m.kind === "pallet")!;
  assert.match(move.summary, /איחוד: 100 מ־\d+\/2, 100 מ־\d+\/3/);
  must(await api.undoMovement({ id: move.id, reason: "בדיקה" }));
  assert.deepEqual(
    await Promise.all([1, 2, 3].map(async (i) => { const r = await row(`${no}/${i}`); return `${r.status}:${Number(r.qty)}`; })),
    ["released:300", "released:100", "released:400"],
  );
  assert.equal(await row(`${no}/1/1`), undefined);
  // דחייה: המשטח נשאר בגודל של מה שנקלט
  must(await pallet.createPallet({ woId: m1.id, qty: 300, print: false }));
  assert.equal(Number((await row(`${no}/1/1`)).qty), 300);
});

test("cut: a pallet before the cut keeps the cut for its sub-job; a pallet out of the cut is multiplied; units after the die", async () => {
  const p = await plant("מפעל חיתוך משטחים");
  const no = jobNo();
  const { id: orderId } = must(await api.createOrder({ jobNo: no, orderNo: `PO-${no}`, customer: "לקוח", itemCode: `IT-${no}`, description: "מוצר", qty: 40000, gross: 40000, dueDate: "2026-12-01" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 40000, gross: 40000 }));
  must(await api.saveRoute({ woId, centers: ["print", "cut", "die", "pack"] }));
  // 1,000 גיליונות מלאים, 40 מקומות, חיתוך לחצי
  must(await api.saveReleaseLine({ woId, qty: 1000, perSheet: 40, cut: 2 }));
  must(await api.releaseWork([woId]));
  const run = async (id: string, machine: string) => {
    must(await startSetup({ woId: id, machineId: `${p.plantId}-${machine}` }));
    must(await api.startRun(id));
  };
  await run(woId, "kba");
  must(await pallet.createPallet({ woId, qty: 200, print: false }));
  const c1 = await row(`${no}/1`);
  assert.deepEqual([Number(c1.qty), c1.qty_in_sheets, Number(c1.sheet_cut), c1.cut_step_id], [200, true, 2, null], "the sub-job is still in sheets and still to be cut");
  assert.equal(await at(c1.id), "cut");
  must(await api.finishStep({ woId }));
  // בחיתוך: משטח של 300 גיליונות מלאים יוצא כ־600 גיליונות חתוכים
  await run(woId, "cut");
  const out = must(await pallet.createPallet({ woId, qty: 300, print: false }));
  assert.equal(out.qty, 600, "the pallet out of the cut is multiplied by the cut");
  const c2 = await row(`${no}/2`);
  assert.equal(Number(c2.qty), 600);
  assert.ok(c2.cut_step_id, "already multiplied — not again");
  assert.equal(Number((await row(no)).qty), 500, "the job loses only the 300 full sheets");
  const pm = must(await api.getInquiry(woId)).movements.find((m) => m.kind === "pallet" && /חיתוך ×2/.test(m.summary));
  assert.ok(pm, "the movement shows the multiplication");
  must(await api.finishStep({ woId }));
  assert.equal(Number((await row(no)).qty), 1000, "the rest of the job: 500 × 2");
  // התת־פק״ע הראשונה עוברת בחיתוך שלה ומוכפלת שם
  await run(c1.id, "cut");
  must(await api.finishStep({ woId: c1.id }));
  assert.equal(Number((await row(`${no}/1`)).qty), 400);
  // השנייה בשטאנץ: גיליונות חתוכים × 20 = יחידות
  await run(c2.id, "bobst");
  assert.equal(must(await api.getWo(c2.id)).perSheet, 20);
  must(await api.finishStep({ woId: c2.id }));
  assert.equal(Number((await row(`${no}/2`)).qty), 12000);
});

test("combination: every pallet before the die carries its share of each unit, and each splits out of the die into its own sub-job", async () => {
  const p = await plant("מפעל קומבינציה משטחים");
  const order = async (qty: number) => {
    const n = jobNo();
    return { id: must(await api.createOrder({ jobNo: n, orderNo: `PO-${n}`, customer: "לקוח", itemCode: `IT-${n}`, description: "מוצר", qty, gross: qty, dueDate: "2026-12-01" })).id, no: n };
  };
  const a = await order(1000);
  const b = await order(500);
  const combo = must(await api.mergeOrders({ name: "קומבו", parts: [{ orderId: a.id, qty: 1000, ups: 2 }, { orderId: b.id, qty: 500, ups: 1 }] }));
  const detail = must(await api.getWo(combo.id));
  must(await api.saveRoute({ woId: combo.id, centers: ["print", "die"], parts: detail.parts.map((part) => ({ id: part.id, after: ["glue"] })) }));
  must(await api.releaseWork([combo.id]));
  const comboNo = detail.woNo;
  const run = async (id: string, machine: string) => {
    must(await startSetup({ woId: id, machineId: `${p.plantId}-${machine}` }));
    must(await api.startRun(id));
  };
  await run(combo.id, "kba");
  // משטח 1: 200 מתוך 500 גיליונות → לכל בן חלק יחסי בתת־פק״ע משלו, מוחזק עד היציאה מהשטאנץ
  must(await pallet.createPallet({ woId: combo.id, qty: 200, print: false }));
  const p1 = await row(`${comboNo}/1`);
  assert.equal(must(await api.getWo(p1.id)).parts.length, 2, "the pallet is a combination too");
  const a1 = await row(`${a.no}/1`);
  const b1 = await row(`${b.no}/1`);
  assert.deepEqual([Number(a1.qty), a1.status, Number(b1.qty), b1.status], [400, "held", 200, "held"]);
  assert.deepEqual([Number((await row(a.no)).qty), Number((await row(b.no)).qty)], [600, 300]);
  // משטח נוסף ובוטל: הבנים חוזרים לכמות שלהם
  must(await pallet.createPallet({ woId: combo.id, qty: 100, print: false }));
  assert.deepEqual([Number((await row(a.no)).qty), Number((await row(b.no)).qty)], [400, 200], "a third of what is left in each");
  const last = must(await api.getInquiry(combo.id)).movements.find((m) => m.kind === "pallet" && m.canUndo)!;
  must(await api.undoMovement({ id: last.id, reason: "בדיקה" }));
  assert.deepEqual([Number((await row(a.no)).qty), Number((await row(b.no)).qty)], [600, 300]);
  assert.equal(await row(`${a.no}/2`), undefined);
  // המשטח האחרון לוקח את כל היתרה: הבנים עצמם עוברים איתו
  must(await pallet.createPallet({ woId: combo.id, qty: 300, print: false }));
  assert.equal((await row(comboNo)).status, "done");
  const p2 = await row(`${comboNo}/2`);
  assert.equal((await row(a.no)).linked, `${comboNo}/2`);
  // משטח 1 יוצא מהשטאנץ: התת־פק״עות של הבנים יוצאות לרצפה בניתוב שלהן
  await run(p1.id, "bobst");
  must(await api.finishStep({ woId: p1.id }));
  for (const [r, qty] of [[await row(`${a.no}/1`), 400], [await row(`${b.no}/1`), 200]] as const) {
    assert.deepEqual([r.status, Number(r.qty), await at(r.id)], ["released", qty, "glue"]);
  }
  assert.deepEqual([(await row(a.no)).status, (await row(b.no)).status], ["held", "held"], "the rest waits for its own pallet");
  await run(p2.id, "bobst");
  must(await api.finishStep({ woId: p2.id }));
  for (const [r, qty] of [[await row(a.no), 600], [await row(b.no), 300]] as const) {
    assert.deepEqual([r.status, Number(r.qty), await at(r.id)], ["released", qty, "glue"]);
  }
});

test("first station: up to 10% over the opened quantity passes, above it stops for the worker's approval (owner 3.11); paper and prepress make no pallet", async () => {
  const p = await plant("מפעל תחנה ראשונה");
  const job = async () => {
    const no = jobNo();
    const { id: orderId } = must(await api.createOrder({ jobNo: no, orderNo: `PO-${no}`, customer: "לקוח", itemCode: `IT-${no}`, description: "מוצר", qty: 1000, gross: 1000, dueDate: "2026-12-01" }));
    const { id: woId } = must(await api.advanceOrder({ orderId, qty: 1000, gross: 1000 }));
    must(await api.saveRoute({ woId, centers: ["paper", "prepress", "print", "die"] }));
    must(await api.releaseWork([woId]));
    return { no, woId };
  };
  // נייר מדולג, קדם־דפוס לא יוצר משטח; התחנה הראשונה היא ההדפסה
  const a = await job();
  assert.equal(await at(a.woId), "prepress");
  const atPrepress = await pallet.createPallet({ woId: a.woId, qty: 100, print: false });
  fails(atPrepress, /לא יוצרת משטח/);
  await raw(`update route_steps set status = 'done' where work_order_id = $1 and center_id = 'prepress'`, [a.woId]);
  await raw(`delete from runs where work_order_id = $1`, [a.woId]);
  await raw(`update route_steps set status = 'active' where work_order_id = $1 and center_id = 'print'`, [a.woId]);
  must(await startSetup({ woId: a.woId, machineId: `${p.plantId}-kba` }));
  must(await api.startRun(a.woId));
  // 9% מעל — בלי שאלה
  const nine = must(await pallet.palletMergeOptions({ woId: a.woId, qty: 1090 }));
  assert.deepEqual([nine.overrun?.opened, nine.overrun?.ask, nine.takes.length], [1000, false, 0], "not a merge — the opened quantity is the ceiling");
  const madeA = must(await pallet.createPallet({ woId: a.woId, qty: 1090, print: false }));
  assert.deepEqual([madeA.qty, madeA.remain], [1090, 0]);
  assert.equal(Number((await row(`${a.no}/1`)).qty), 1090);
  assert.equal(await at((await row(`${a.no}/1`)).id), "die", "straight on to the next station");

  // 11% מעל — נעצר עד אישור מנהל (בעלים 3.11, קודם העובד); דחייה = הכמות שנפתחה
  const b = await job();
  await raw(`update route_steps set status = 'done' where work_order_id = $1 and center_id = 'prepress'`, [b.woId]);
  await raw(`update route_steps set status = 'active' where work_order_id = $1 and center_id = 'print'`, [b.woId]);
  must(await startSetup({ woId: b.woId, machineId: `${p.plantId}-kba` }));
  must(await api.startRun(b.woId));
  const eleven = must(await pallet.palletMergeOptions({ woId: b.woId, qty: 1110 }));
  assert.deepEqual([eleven.overrun?.ask, eleven.overrun?.pct, eleven.overrun?.capped], [true, 11, 1000]);
  fails(await pallet.createPallet({ woId: b.woId, qty: 1110, print: false }), /צריך אישור העובד/);
  assert.equal(Number((await row(b.no)).qty), 1000, "nothing moved without approval");
  const madeB = must(await pallet.createPallet({ woId: b.woId, qty: 1110, print: false, overOk: true }));
  assert.equal(madeB.qty, 1110);
  const note = must(await api.getInquiry(b.woId)).movements.find((m) => m.kind === "pallet")!;
  assert.match(note.summary, /מעל הכמות שנפתחה \(1,000\): \+110 \(11%\) · אושר בתחנה/);

  // מצטבר: 600 ואז 500 = 1,100 בדיוק 10% — בלי שאלה; פחת נספר בכמות שנפתחה
  const c = await job();
  await raw(`update route_steps set status = 'done' where work_order_id = $1 and center_id = 'prepress'`, [c.woId]);
  await raw(`update route_steps set status = 'active' where work_order_id = $1 and center_id = 'print'`, [c.woId]);
  must(await startSetup({ woId: c.woId, machineId: `${p.plantId}-kba` }));
  must(await api.startRun(c.woId));
  must(await api.reportScrap({ woId: c.woId, qty: 100, reason: "הדפסה" }));
  must(await pallet.createPallet({ woId: c.woId, qty: 600, print: false }));
  const second = must(await pallet.palletMergeOptions({ woId: c.woId, qty: 500 }));
  assert.deepEqual([second.overrun?.opened, second.overrun?.before, second.overrun?.ask], [1000, 600, false]);
  must(await pallet.createPallet({ woId: c.woId, qty: 500, print: false }));
  fails(await pallet.createPallet({ woId: c.woId, qty: 10, print: false }), /משוחררת|גדולה/);
});

test("first station: rejecting an 11% overrun still makes a pallet at the opened quantity and moves it on; only the excess is dropped", async () => {
  const p = await plant("מפעל דחיית חריגה");
  const no = jobNo();
  const { id: orderId } = must(await api.createOrder({ jobNo: no, orderNo: `PO-${no}`, customer: "לקוח", itemCode: `IT-${no}`, description: "מוצר", qty: 1000, gross: 1000, dueDate: "2026-12-01" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 1000, gross: 1000 }));
  must(await api.saveRoute({ woId, centers: ["print", "die"] }));
  must(await api.releaseWork([woId]));
  must(await startSetup({ woId, machineId: `${p.plantId}-kba` }));
  must(await api.startRun(woId));
  const made = must(await pallet.createPallet({ woId, qty: 1110, print: false, overReject: true }));
  assert.deepEqual([made.qty, made.remain], [1000, 0], "a pallet of the opened quantity, not a failure");
  const sub = await row(`${no}/1`);
  assert.deepEqual([Number(sub.qty), sub.status, await at(sub.id)], [1000, "released", "die"]);
  assert.equal((await row(no)).status, "done");
  const move = must(await api.getInquiry(woId)).movements.find((m) => m.kind === "pallet")!;
  assert.match(move.summary, /חריגה נדחתה בתחנה: 110 מעל הכמות שנפתחה \(1,000\) נזרקו/);
});

test("merge questions: one per sub-job in order; the third is asked only after the second is approved; a no stops there; one pallet number", async () => {
  const takes = [
    { id: "m2", woNo: "J/מ2", qty: 100, take: 100 },
    { id: "m3", woNo: "J/מ3", qty: 400, take: 100 },
  ];
  // אישור השנייה ואז השלישית: שתי שאלות, לפי הסדר, כל אחת אחרי התשובה הקודמת
  const log: string[] = [];
  const both = await askMergeSteps(300, 500, takes, 0, async (q) => {
    log.push(`ask ${q.take.woNo} need ${q.need}`);
    await new Promise((r) => setTimeout(r, 5));
    log.push(`yes ${q.take.woNo}`);
    return true;
  });
  assert.deepEqual(log, ["ask J/מ2 need 200", "yes J/מ2", "ask J/מ3 need 100", "yes J/מ3"]);
  assert.deepEqual([both.qty, both.merge], [500, ["m2", "m3"]]);
  // לא על השנייה: אין שאלה על השלישית, המשטח בגודל מה שנקלט
  const asked: string[] = [];
  const none = await askMergeSteps(300, 500, takes, 0, async (q) => (asked.push(q.take.woNo), false));
  assert.deepEqual([asked, none.qty, none.merge], [["J/מ2"], 300, []]);
  // כן על השנייה, לא על השלישית: המשטח ממה שכבר אושר
  const half = await askMergeSteps(300, 500, takes, 0, async (q) => q.take.woNo === "J/מ2");
  assert.deepEqual([half.qty, half.merge], [400, ["m2"]]);

  // ובשרת: המשטח שנוצר מהאישור החלקי — מספר אחד, השלישית לא נגעה
  const p = await plant("מפעל שאלות איחוד");
  const no = jobNo();
  const { id: orderId } = must(await api.createOrder({ jobNo: no, orderNo: `PO-${no}`, customer: "לקוח", itemCode: `IT-${no}`, description: "מוצר", qty: 1000, gross: 1000, dueDate: "2026-12-01" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 1000, gross: 1000 }));
  must(await api.saveRoute({ woId, centers: ["print", "die", "pack"] }));
  must(await api.releaseWork([woId]));
  must(await startSetup({ woId, machineId: `${p.plantId}-kba` }));
  must(await api.startRun(woId));
  for (const qty of [300, 100, 400]) must(await pallet.createPallet({ woId, qty, print: false }));
  const [m1, m2, m3] = await Promise.all([1, 2, 3].map((i) => row(`${no}/${i}`)));
  must(await startSetup({ woId: m1.id, machineId: `${p.plantId}-bobst` }));
  must(await api.startRun(m1.id));
  const opt = must(await pallet.palletMergeOptions({ woId: m1.id, qty: 500 }));
  const plan = await askMergeSteps(opt.own, 500, opt.takes, opt.short, async (q) => q.take.id === m2.id);
  const made = must(await pallet.createPallet({ woId: m1.id, qty: plan.qty, print: false, merge: plan.merge }));
  assert.deepEqual([made.palletNo, made.qty], ["1", 400]);
  assert.equal(Number((await raw(`select count(*)::int as n from pallets where source_wo_id in ($1, $2, $3)`, [m1.id, m2.id, m3.id]))[0]!.n), 1);
  assert.deepEqual([(await row(`${no}/2`)).status, Number((await row(`${no}/3`)).qty)], ["done", 400], "nothing taken from the third");
});

test("after a pallet the job's quantity to produce stays (30,000), only the remainder drops (29,700)", async () => {
  const p = await plant("מפעל כמות לייצור");
  const no = jobNo();
  const { id: orderId } = must(await api.createOrder({ jobNo: no, orderNo: `PO-${no}`, customer: "לקוח", itemCode: `IT-${no}`, description: "מוצר", qty: 30000, gross: 30000, dueDate: "2026-12-01" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 30000, gross: 30000 }));
  must(await api.saveRoute({ woId, centers: ["print", "die"] }));
  must(await api.releaseWork([woId]));
  must(await startSetup({ woId, machineId: `${p.plantId}-kba` }));
  must(await api.startRun(woId));
  must(await pallet.createPallet({ woId, qty: 300, print: false }));
  const view = must(await api.getStation(woId));
  assert.deepEqual([view.wo.qty, view.wo.grossQty, view.arrivedQty], [29700, 30000, 30000]);
  // משטח ישן שכבר הוריד את הכמות לייצור: המסך מציג את מה שהגיע לתחנה
  await raw(`update work_orders set gross_qty = 29700 where id = $1`, [woId]);
  assert.equal(must(await api.getStation(woId)).arrivedQty, 30000);
});

test("the combination merge rule (owner 10.11), every case: same kind of child merges, even after part left the die or when the other pallet holds the main jobs; anything else says why", () => {
  const part = (orderId: string, kidNo: string, extra: Partial<ComboMergeSide["parts"][number]> = {}) => ({ id: `p-${kidNo}`, orderId, ups: orderId === "A" ? 2 : 1, after: "glue", qty: 100, kidId: `k-${kidNo}`, kidNo, kidLinked: "", kidStatus: "held", kidQty: 100, kidGross: 100, ...extra });
  const side = (n: string, extra: Partial<ComboMergeSide> = {}, parts = [part("A", `100/${n}`), part("B", `200/${n}`)]): ComboMergeSide => ({ route: "die>glue", leftDie: false, boxed: 0, sheetUps: 3, sheetCut: 1, inSheets: true, cutDone: false, parts, ...extra });
  const t = side("1");
  assert.equal(comboMergeBlock(t, side("2")), "", "two pallets of the same sheet");
  assert.equal(comboMergeBlock(side("1", { leftDie: true }), side("2")), "", "part of the target already left the die");
  assert.equal(comboMergeBlock(t, side("2", { leftDie: true })), "", "part of the other one already left the die");
  const main = side("3", {}, [part("A", "100"), part("B", "200")]);
  assert.equal(comboMergeBlock(t, main), "", "the other pallet holds the main jobs");
  assert.equal(comboMergeBlock(main, t), "", "and the other way");
  assert.deepEqual(pairComboParts(t, main).map(({ t: a, d: b }) => [a.kidNo, b.kidNo, isMainKid(b)]), [["100/1", "100", true], ["200/1", "200", true]], "child with the child of the same kind");
  assert.match(comboMergeBlock(main, main), /שני המשטחים מחזיקים פקעות ראשיות/);
  assert.match(comboMergeBlock(t, side("2", {}, [part("A", "100/2"), part("C", "300/2")])), /בנים אחרים על הגיליון/, "another kind of child");
  assert.match(comboMergeBlock(t, side("2", {}, [part("A", "100/2")])), /בנים אחרים על הגיליון/, "fewer children");
  assert.match(comboMergeBlock(t, side("2", {}, [part("A", "100/2", { ups: 3 }), part("B", "200/2")])), /בנים אחרים על הגיליון/, "another place count on the sheet");
  assert.match(comboMergeBlock(t, side("2", {}, [part("A", "100/2"), part("B", "200/2", { kidStatus: "released" })])), /הבנים כבר יצאו לעבודה/);
  assert.match(comboMergeBlock(t, side("2", { route: "die>pack" })), /ניתוב אחר/);
  assert.match(comboMergeBlock(t, side("2", { inSheets: false })), /גיליונות מול יחידות/);
  assert.match(comboMergeBlock(t, side("2", { cutDone: true })), /לפני החיתוך מול אחרי/);
  assert.match(comboMergeBlock(t, side("2", { sheetUps: 4 })), /גיליון אחר/);
  assert.match(comboMergeBlock(t, side("2", { boxed: 5 })), /מיכלים עם תווית/);
  assert.equal(isMainKid({ kidNo: "" }), false, "no child is not a main job");
});
