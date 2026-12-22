// העברה חלקית מהשטאנץ בקומבינציה (בעלים 4.11: "העברה חלקית קורת בפועל בשוטף. תן אפשרות כזאת כמובן"):
// משטח מהגיליון שבשטאנץ מתחלק לבנים ביחס שלהם, כל בן בתחנה הבאה מיד עם שלט משלו, והגיליון נשאר עם היתרה.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as pallet from "@/lib/mes/pallet-api";
import { jobFlow } from "@/lib/mes/api/flow";
import { techSheetFor } from "@/lib/mes/api/tech-sheet";
import { comboShare } from "@/lib/mes/rules/pallet-merge";
import { unitsLeft, unitsOut } from "@/lib/mes/rules/combo-out";
import { giveDots } from "./die-helper.ts";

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
  const uid = `cdp-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  return must(await api.bootstrap({ plantName: name }));
}
const jobNo = () => String(640000 + Math.floor(Math.random() * 29999));
const row = async (woNo: string) =>
  (await raw(`select id, qty, status, qty_in_sheets, linked from work_orders where wo_no = $1 order by created_at desc limit 1`, [woNo]))[0] as any;
const at = async (woId: string) =>
  ((await raw(`select center_id from route_steps where work_order_id = $1 and status = 'active' order by seq limit 1`, [woId]))[0] as any)?.center_id ?? "";

/** גיליון של 500: בן א׳ 1,000 (2 בגיליון) ובן ב׳ 500 (1 בגיליון), אחרי השטאנץ הדבקה. עומד בשטאנץ, על מכונה */
async function comboAtDie(after: [string[], string[]] = [["glue"], ["glue"]]) {
  const p = await plant("מפעל משטח מהשטאנץ");
  const order = async (qty: number, item: string) => {
    const n = jobNo();
    return { id: must(await api.createOrder({ jobNo: n, orderNo: `PO-${n}`, customer: "לקוח", itemCode: `${item}-${n}`, description: `מוצר ${item}`, qty, gross: qty, dueDate: "2036-12-01" })).id, no: n };
  };
  const a = await order(1000, "A");
  const b = await order(500, "B");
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
/** השלטים לפי מספר הפקע: המספרים אקראיים, והסדר בין הבנים לא מעניין */
const byNo = <T>(rows: T[]) => [...rows].sort((x, y) => String(x).localeCompare(String(y)));
const undoLast = async (woId: string) => {
  const last = must(await api.getInquiry(woId)).movements.find((m) => m.kind === "pallet" && m.canUndo)!;
  assert.ok(last, "there is a pallet to undo");
  return last;
};

test("owner 9.11, 191504C/1: a sheet pallet closed by scrap before the die leaves no shares waiting, and a child's card shows all its parts", async () => {
  const p = await plant("מפעל שאריות בנים");
  const order = async (qty: number, item: string) => {
    const n = jobNo();
    return { id: must(await api.createOrder({ jobNo: n, orderNo: `PO-${n}`, customer: "לקוח", itemCode: `${item}-${n}`, description: `מוצר ${item}`, qty, gross: qty, dueDate: "2036-12-01" })).id, no: n };
  };
  const a = await order(1000, "A");
  const b = await order(500, "B");
  const combo = must(await api.mergeOrders({ name: "קומבו", parts: [{ orderId: a.id, qty: 1000, ups: 2 }, { orderId: b.id, qty: 500, ups: 1 }] }));
  const detail = must(await api.getWo(combo.id));
  must(await api.saveRoute({ woId: combo.id, centers: ["print", "print", "die"], parts: detail.parts.map((part) => ({ id: part.id, after: ["glue"] })) }));
  must(await api.releaseWork([combo.id]));
  const onPrint = async (id: string) => {
    must(await api.startSetup({ woId: id, machineId: `${p.plantId}-kba` }));
    must(await api.startRun(id));
  };
  await onPrint(combo.id);
  // משטח של 300 מ־500 גיליונות לתחנה הבאה, וממנו 250 הלאה ו־50 פחת שסוגר אותו
  const first = must(await pallet.createPallet({ woId: combo.id, qty: 300, print: false }));
  const sheet = await row(first.destWoNo);
  must(await api.clearRun(combo.id));
  await onPrint(sheet.id);
  must(await pallet.createPallet({ woId: sheet.id, qty: 250, print: false }));
  const leftA = await row(`${a.no}/1`);
  assert.ok(Number(leftA.qty) > 0, "a share is left in the child before the scrap");
  assert.equal(leftA.status, "held");
  const closed = must(await api.reportScrap({ woId: sheet.id, qty: 50, reason: "בדיקה" }));
  assert.equal(closed.closed, true);
  for (const no of [`${a.no}/1`, `${b.no}/1`]) assert.deepEqual([Number((await row(no)).qty), (await row(no)).status], [0, "done"], no);
  assert.equal(Number((await row(a.no)).qty), 400, "the child itself keeps what the rest of the sheet carries");
  assert.equal((await row(a.no)).status, "held");

  const card = must(await api.getJobCard((await row(a.no)).id));
  assert.deepEqual(card.ownParts.map((c) => c.woNo).sort(), [a.no, `${a.no}/1/1`].sort(), "its parts with a quantity");
  assert.ok(card.parentPallets.some((c) => c.woNo === `${first.destWoNo}/1`), "the other pallets of the sheet");
  assert.ok(!card.parentPallets.some((c) => c.id === card.parent!.id), "not the parent again");

  // ביטול הפחת מחזיר את השאריות
  const scrap = must(await api.getInquiry(sheet.id)).movements.find((m) => m.kind === "scrap" && m.canUndo)!;
  must(await api.undoMovement({ id: scrap.id, reason: "בדיקה" }));
  assert.deepEqual([Number((await row(`${a.no}/1`)).qty), (await row(`${a.no}/1`)).status], [Number(leftA.qty), "held"]);

  // מיגרציה: מה שכבר נשאר לפני התיקון
  const sql = readFileSync(fileURLToPath(new URL("../../migrations/0176_combo_leftover_shares.sql", import.meta.url)), "utf8");
  await raw(sql);
  assert.equal((await row(`${a.no}/1`)).status, "held", "the sheet is still open: nothing to clean");
  await raw(`update work_orders set status = 'done', qty = 0, boxed_here = 0 where id = $1`, [sheet.id]);
  await raw(sql);
  assert.deepEqual([Number((await row(`${a.no}/1`)).qty), (await row(`${a.no}/1`)).status], [0, "done"]);
  assert.equal(Number((await row(a.no)).qty), 400, "the child itself isn't touched");
  assert.equal((await raw(`select count(*)::int as n from movements where id = $1`, [`lgfix-left-${leftA.id}`]) as any[])[0].n, 1, "the previous state is kept");
});

test("the share rule: by what is left in the child, the same on the screen and in the server", () => {
  assert.equal(comboShare(5000, 2650, 5300), 2500);
  assert.equal(comboShare(15000, 2650, 5300), 7500);
  assert.equal(comboShare(1000, 500, 500), 1000, "all that is left takes all of the child");
  assert.equal(comboShare(1000, 900, 500), 1000, "never more than the child has");
  assert.equal(comboShare(1000, 0, 500), 0);
  assert.equal(comboShare(1000, 10, 0), 0);
});

test("what leaves the die for each child, owner 4.11 ('גיליונות כפול מקומות', 'מאשר כמובן זה בדיוק הכוונה'): what is physically on the pallet, also above the order", () => {
  // 192722C: 5,300 גיליונות, מקום אחד ו־3 מקומות, הזמנות של 5,000 ו־15,000
  const sheet = { sheetUps: 4, sheetCut: 1, cutDone: false, parts: [{ childQty: 5000, ups: 1, item: "A" }, { childQty: 15000, ups: 3, item: "B" }] };
  assert.deepEqual(unitsOut(sheet, 5300, 5300), [5300, 15900], "all the sheets");
  assert.deepEqual(unitsOut(sheet, 2650, 5300), [2650, 7950], "half of them");
  assert.deepEqual(unitsLeft(sheet, 2650, 5300, 2650), [2650, 7950], "what stays is what the rest of the sheets will give");
  // מקומות שלא שויכו: אי אפשר לדעת מהגיליון. לפי היחס, בלי עודף
  const notAssigned = { ...sheet, sheetUps: 9 };
  assert.deepEqual(unitsOut(notAssigned, 2650, 5300), [2500, 7500]);
  assert.deepEqual(unitsLeft(notAssigned, 2650, 5300, 2650), [2500, 7500]);
  // חיתוך רק מכפיל את הגיליונות (בעלים 4.11: "מכפיל בצורה עיוורת את הפקע"): 2,000 גיליונות שלמים הם 4,000 חלקים, והמקומות של הגיליון השלם
  assert.deepEqual(unitsOut({ ...sheet, sheetCut: 2, cutDone: true }, 4000, 4000), [2000, 6000], "after the cut");
  assert.deepEqual(unitsOut({ ...sheet, sheetCut: 2, cutDone: true }, 1000, 4000), [500, 1500], "part of it");
  assert.deepEqual(unitsOut({ ...sheet, sheetCut: 2, cutDone: false }, 2000, 2000), [2000, 6000], "the cut not reached: whole sheets");
  // אותו פריט בכמה תאריכים: גיליונות × יח׳ במבלט, לפי מה שנשאר בכל שורה, ושום יחידה לא הולכת לאיבוד בעיגול
  // בעלים 4.11: "כמה תאריכים זה כמו פקע קומבינציה רגילה - לא שונה": כשיש לשורות מקומות, אותו כלל בדיוק
  assert.deepEqual(unitsOut({ sheetUps: 3, sheetCut: 1, cutDone: false, parts: [{ childQty: 2000, ups: 1, item: "PAC" }, { childQty: 500, ups: 2, item: "PAC" }] }, 1000, 1000), [1000, 2000]);
  const dates = { sheetUps: 2, sheetCut: 1, cutDone: false, parts: [{ childQty: 2000, ups: 1, item: "PAC" }, { childQty: 2000, ups: 1, item: "pac " }, { childQty: 1000, ups: 1, item: "PAC" }] };
  assert.deepEqual(unitsOut(dates, 2600, 2600), [2080, 2080, 1040]);
  assert.equal(unitsOut(dates, 1001, 2600).reduce((a, b) => a + b, 0), 2002);
  assert.deepEqual(unitsOut({ ...dates, sheetUps: 0 }, 1250, 2500), [1000, 1000, 500], "units per sheet not set");
});

test("owner 4.11, on the floor: the surplus reaches the children, by a pallet and by 'קידום יתרה'; scrap lowers them; undo returns what they had", async (t) => {
  await t.test("partial, then the rest", async () => {
    const { a, b, combo, comboNo } = await comboAtDie();
    // 30 גיליונות מעבר למה שצריך
    await raw(`update work_orders set qty = 530, gross_qty = 530 where id = $1`, [combo.id]);
    const out = must(await pallet.createPallet({ woId: combo.id, qty: 130, print: false }));
    assert.deepEqual(byNo(out.signs!.map((s) => [s.woNo, s.qty])), byNo([[`${a.no}/1`, 260], [`${b.no}/1`, 130]]), "130 sheets × 2 and × 1");
    assert.deepEqual([Number((await row(a.no)).qty), Number((await row(b.no)).qty), Number((await row(comboNo)).qty)], [800, 400, 400]);
    must(await api.finishStep({ woId: combo.id }));
    assert.deepEqual([Number((await row(a.no)).qty), Number((await row(b.no)).qty)], [800, 400]);
    assert.equal(260 + 800, 530 * 2, "a got all its places");
    const summary = must(await api.getInquiry(combo.id)).movements.find((m) => m.kind === "finish")!.summary;
    assert.match(summary, /יצאו: /);
  });
  await t.test("all at once by 'קידום יתרה', with scrap; undo returns", async () => {
    const { a, b, combo, comboNo } = await comboAtDie();
    await raw(`update work_orders set qty = 530, gross_qty = 530 where id = $1`, [combo.id]);
    must(await api.reportScrap({ woId: combo.id, qty: 10, reason: "בדיקה" }));
    must(await api.finishStep({ woId: combo.id }));
    assert.deepEqual([Number((await row(a.no)).qty), (await row(a.no)).status, Number((await row(b.no)).qty)], [1040, "released", 520], "520 sheets left after scrap");
    assert.deepEqual(((await raw(`select qty from wo_parts where parent_wo_id = $1 order by ups desc`, [combo.id])) as any[]).map((r) => Number(r.qty)), [1040, 520]);
    const finish = must(await api.getInquiry(combo.id)).movements.find((m) => m.kind === "finish" && m.canUndo)!;
    must(await api.undoMovement({ id: finish.id, reason: "בדיקה" }));
    assert.deepEqual([Number((await row(a.no)).qty), (await row(a.no)).status, Number((await row(b.no)).qty), (await row(b.no)).status], [1000, "held", 500, "held"]);
    assert.deepEqual(((await raw(`select qty from wo_parts where parent_wo_id = $1 order by ups desc`, [combo.id])) as any[]).map((r) => Number(r.qty)), [1000, 500]);
    assert.equal(Number((await row(comboNo)).qty), 520);
  });
  await t.test("all that is left on one pallet; undo returns", async () => {
    const { a, b, combo } = await comboAtDie();
    await raw(`update work_orders set qty = 530, gross_qty = 530 where id = $1`, [combo.id]);
    const out = must(await pallet.createPallet({ woId: combo.id, qty: 530, print: false }));
    assert.deepEqual(byNo(out.signs!.map((s) => [s.woNo, s.qty])), byNo([[a.no, 1060], [b.no, 530]]));
    const move = await undoLast(combo.id);
    must(await api.undoMovement({ id: move.id, reason: "בדיקה" }));
    assert.deepEqual([Number((await row(a.no)).qty), Number((await row(b.no)).qty)], [1000, 500]);
    assert.deepEqual(((await raw(`select qty from wo_parts where parent_wo_id = $1 order by ups desc`, [combo.id])) as any[]).map((r) => Number(r.qty)), [1000, 500]);
  });
  await t.test("a cut only multiplies the sheets: the children come out of the die by the whole sheets", async () => {
    const p = await plant("מפעל חיתוך וקומבינציה");
    const order = async (qty: number) => {
      const n = jobNo();
      return { id: must(await api.createOrder({ jobNo: n, orderNo: `PO-${n}`, customer: "לקוח", itemCode: `IT-${n}`, description: "מוצר", qty, gross: qty, dueDate: "2036-12-01" })).id, no: n };
    };
    const a = await order(1000);
    const b = await order(500);
    const combo = must(await api.mergeOrders({ name: "קומבו", parts: [{ orderId: a.id, qty: 1000, ups: 2 }, { orderId: b.id, qty: 500, ups: 1 }] }));
    const detail = must(await api.getWo(combo.id));
    must(await api.saveRoute({ woId: combo.id, centers: ["cut", "die"], parts: detail.parts.map((part) => ({ id: part.id, after: ["glue"] })) }));
    await raw(`update work_orders set sheet_cut = 2, qty = 500, gross_qty = 500 where id = $1`, [combo.id]);
    must(await api.releaseWork([combo.id]));
    const cutMachine = (await raw(`select id from machines where plant_id = $1 and center_id = 'cut' limit 1`, [p.plantId]))[0] as any;
    must(await api.startSetup({ woId: combo.id, machineId: cutMachine.id }));
    must(await api.startRun(combo.id));
    must(await api.finishStep({ woId: combo.id }));
    assert.equal(Number((await row(detail.woNo)).qty), 1000, "500 sheets × 2, blindly");
    await giveDots();
    must(await api.startSetup({ woId: combo.id, machineId: `${p.plantId}-bobst` }));
    must(await api.startRun(combo.id));
    // 200 חלקים = 100 גיליונות שלמים
    const out = must(await pallet.createPallet({ woId: combo.id, qty: 200, print: false }));
    assert.deepEqual(byNo(out.signs!.map((s) => [s.woNo, s.qty])), byNo([[`${a.no}/1`, 200], [`${b.no}/1`, 100]]));
    must(await api.finishStep({ woId: combo.id }));
    assert.deepEqual([Number((await row(a.no)).qty), Number((await row(b.no)).qty)], [800, 400], "the other 400 whole sheets");
  });
  await t.test("undo of a partial pallet returns the child's and the part's numbers", async () => {
    const { a, b, combo } = await comboAtDie();
    await raw(`update work_orders set qty = 530, gross_qty = 530 where id = $1`, [combo.id]);
    must(await pallet.createPallet({ woId: combo.id, qty: 130, print: false }));
    const move = await undoLast(combo.id);
    must(await api.undoMovement({ id: move.id, reason: "בדיקה" }));
    assert.deepEqual([Number((await row(a.no)).qty), Number((await row(b.no)).qty)], [1000, 500]);
    assert.deepEqual(((await raw(`select qty from wo_parts where parent_wo_id = $1 order by ups desc`, [combo.id])) as any[]).map((r) => Number(r.qty)), [1000, 500]);
  });
});

test("owner 4.11: a partial pallet out of the die of a combination divides among the children, each at the next station at once with its own sign; the sheet stays with the balance", async () => {
  const { a, b, combo, comboNo } = await comboAtDie();

  const out = must(await pallet.createPallet({ woId: combo.id, qty: 200, print: false, withLogo: false, copies: 2 }));
  // הגיליון נשאר בשטאנץ עם היתרה, על המכונה
  const sheet = await row(comboNo);
  assert.deepEqual([Number(sheet.qty), sheet.status, await at(sheet.id)], [300, "released", "die"]);
  assert.equal(out.remain, 300);
  assert.equal(out.qty, 200, "the movement counts sheets");
  assert.equal(((await raw(`select count(*)::int as n from runs where work_order_id = $1 and phase in ('setup', 'run')`, [combo.id]))[0] as any).n, 1, "still on the machine");

  // כל בן: תת־פקע משלו, ביחידות, כבר בהדבקה
  const a1 = await row(`${a.no}/1`);
  const b1 = await row(`${b.no}/1`);
  assert.deepEqual([Number(a1.qty), a1.status, a1.qty_in_sheets, await at(a1.id)], [400, "released", false, "glue"]);
  assert.deepEqual([Number(b1.qty), b1.status, b1.qty_in_sheets, await at(b1.id)], [200, "released", false, "glue"]);
  // מה שנשאר בבנים ממתין לסיום הגיליון
  assert.deepEqual([Number((await row(a.no)).qty), (await row(a.no)).status], [600, "held"]);
  assert.deepEqual([Number((await row(b.no)).qty), (await row(b.no)).status], [300, "held"]);

  // שלט לכל בן: המספר שלו, הכמות שלו, הפריט שלו, הלוגו והעותקים שנבחרו
  assert.deepEqual(byNo(out.signs!.map((s) => [s.woNo, s.qty, s.kind, s.withLogo, s.copies])), byNo([[`${a.no}/1`, 400, "job", false, 2], [`${b.no}/1`, 200, "job", false, 2]]));
  assert.deepEqual(out.signs!.map((s) => s.description).sort(), ["מוצר A", "מוצר B"]);
  assert.ok(out.signs!.every((s) => s.fromCenterId === "die"));

  // השלטים במסך השחזור של הגיליון, בלי שורת הגיליון עצמו; וגם במסך של כל בן. שני הבנים ממשיכים להדבקה יחד, אז המשטח הוא
  // משטח מעורב (הבעלים 13.12, סקיצה 1): גם השלט המעורב שלו ברשימה, בשני המסכים (_test/db/mixed-pallet-sign.test.ts)
  const again = must(await pallet.listPallets(combo.id));
  assert.deepEqual(byNo(again.filter((s) => !s.mixed).map((s) => s.woNo)), byNo([`${a.no}/1`, `${b.no}/1`]));
  assert.deepEqual(again.filter((s) => s.mixed).map((s) => [s.id, s.qty]), [[out.id, 600]]);
  assert.deepEqual(must(await pallet.listPallets(a1.id)).map((s) => [s.qty, Boolean(s.mixed)]).sort(), [[400, false], [600, true]]);
  // ובכרטיס הגיליון: כמות שיצאה נספרת, אבל היא לא "שלט שהודפס"
  const card = must(await api.getJobCard(combo.id));
  assert.equal(card.pallets.length, 0, "no sign of the sheet itself");
  assert.equal(((await raw(`select coalesce(sum(own_qty), 0)::int as n from pallets where source_wo_id = $1 and kind = 'split'`, [combo.id]))[0] as any).n, 200);

  // משטח נוסף: לפי מה שנשאר
  const out2 = must(await pallet.createPallet({ woId: combo.id, qty: 150, print: false }));
  assert.deepEqual(byNo(out2.signs!.map((s) => [s.woNo, s.qty])), byNo([[`${a.no}/2`, 300], [`${b.no}/2`, 150]]));
  assert.deepEqual([Number((await row(a.no)).qty), Number((await row(b.no)).qty), Number((await row(comboNo)).qty)], [300, 150, 150]);

  // "קידום יתרה": הגיליון נסגר, והבנים יוצאים עם מה שנשאר. סך הכל כל בן קיבל את שלו
  must(await api.finishStep({ woId: combo.id }));
  assert.equal((await row(comboNo)).status, "done");
  for (const [no, left] of [[a.no, 300], [b.no, 150]] as const) {
    const r = await row(no);
    assert.deepEqual([Number(r.qty), r.status, await at(r.id)], [left, "released", "glue"]);
  }
  assert.equal(400 + 300 + 300, 1000);
  assert.equal(200 + 150 + 150, 500);
});

test("undo: returns everything while no child worked, and is blocked once one did", async () => {
  const { p, a, b, combo, comboNo } = await comboAtDie();
  must(await pallet.createPallet({ woId: combo.id, qty: 200, print: false }));
  const first = await undoLast(combo.id);
  must(await api.undoMovement({ id: first.id, reason: "בדיקה" }));
  assert.equal(await row(`${a.no}/1`), undefined, "the sub-job is gone");
  assert.equal(await row(`${b.no}/1`), undefined);
  assert.equal(await row(`${comboNo}/1`), undefined);
  assert.deepEqual([Number((await row(comboNo)).qty), Number((await row(a.no)).qty), Number((await row(b.no)).qty)], [500, 1000, 500]);
  assert.equal(((await raw(`select count(*)::int as n from pallets where source_wo_id in ($1, $2, $3)`, [combo.id, (await row(a.no)).id, (await row(b.no)).id]))[0] as any).n, 0, "no sign left");
  assert.equal(await at((await row(comboNo)).id), "die");

  // בן שהתחיל לעבוד בהדבקה: לא מבטלים
  must(await pallet.createPallet({ woId: combo.id, qty: 200, print: false }));
  const sub = await row(`${a.no}/1`);
  const glue = (await raw(`select id from machines where plant_id = $1 and center_id = 'glue' limit 1`, [p.plantId]))[0] as any;
  must(await api.startSetup({ woId: sub.id, machineId: glue.id }));
  const again = must(await api.getInquiry(combo.id)).movements.find((m) => m.kind === "pallet")!;
  fails(await api.undoMovement({ id: again.id, reason: "בדיקה" }), new RegExp(`הבנים כבר עבדו.*${a.no}/1`));
  assert.equal(Number((await row(comboNo)).qty), 300, "nothing moved");
  assert.equal(Number((await row(`${a.no}/1`)).qty), 400);
});

test("a pallet with all that is left closes the sheet and sends the children themselves, with their signs; undo brings it all back", async () => {
  const { a, b, combo, comboNo } = await comboAtDie();
  const out = must(await pallet.createPallet({ woId: combo.id, qty: 500, print: false }));
  assert.equal(out.remain, 0);
  assert.equal((await row(comboNo)).status, "done");
  assert.equal(((await raw(`select count(*)::int as n from runs where work_order_id = $1 and phase in ('setup', 'run')`, [combo.id]))[0] as any).n, 0, "the machine is free");
  for (const [no, qty] of [[a.no, 1000], [b.no, 500]] as const) {
    const r = await row(no);
    assert.deepEqual([Number(r.qty), r.status, await at(r.id)], [qty, "released", "glue"]);
  }
  assert.deepEqual(byNo(out.signs!.map((s) => [s.woNo, s.qty])), byNo([[a.no, 1000], [b.no, 500]]), "the child's own number");
  assert.equal(await row(`${a.no}/1`), undefined, "no sub-job");
  // הבנים נשארים על הגיליון שנסגר: ממנו מעתיקים בהזמנה הבאה
  assert.equal(must(await api.getWo(combo.id)).parts.length, 2);
  // גיליון שיצא מהשטאנץ לא נמחק
  fails(await api.deleteWo(combo.id), /שכבר/);

  const move = await undoLast(combo.id);
  must(await api.undoMovement({ id: move.id, reason: "בדיקה" }));
  const sheet = await row(comboNo);
  assert.deepEqual([Number(sheet.qty), sheet.status, await at(sheet.id)], [500, "released", "die"]);
  for (const [no, qty] of [[a.no, 1000], [b.no, 500]] as const) {
    const r = await row(no);
    assert.deepEqual([Number(r.qty), r.status, await at(r.id)], [qty, "held", ""], `${no} waits for the split again`);
    assert.equal(((await raw(`select count(*)::int as n from pallets where source_wo_id = $1`, [r.id]))[0] as any).n, 0, "its sign is gone");
  }
  // אפשר להעביר שוב
  must(await pallet.createPallet({ woId: combo.id, qty: 100, print: false }));
  assert.equal(Number((await row(`${a.no}/1`)).qty), 200);
});

test("review 4.11: what happens around a pallet out of the die", async (t) => {
  await t.test("a request that lost the race to another tablet doesn't touch the children the other one released", async () => {
    const { a, combo } = await comboAtDie();
    // סיום שלב בטאבלט אחר שחרר את הבנים בדיוק בין הקריאה לתפיסה: התפיסה לא מוצאת שורה
    const child = await row(a.no);
    await raw(`update work_orders set status = 'released' where id = $1`, [child.id]);
    await raw(`insert into route_steps (id, work_order_id, seq, center_id, status) values ($1, $2, 1, 'glue', 'active')`, [crypto.randomUUID(), child.id]);
    await raw(`create or replace function lose_claim() returns trigger as $$ begin if new.status = 'released' and new.id = '${combo.id}' then return null; end if; return new; end $$ language plpgsql`);
    await raw(`create trigger lose_claim before update on work_orders for each row execute function lose_claim()`);
    try {
      fails(await pallet.createPallet({ woId: combo.id, qty: 100, print: false }), /השתנתה בינתיים/);
    } finally {
      await raw(`drop trigger lose_claim on work_orders`);
    }
    assert.deepEqual([(await row(a.no)).status, await at(child.id)], ["released", "glue"], "still at the next station");
  });
  await t.test("a note issued after the pallet stops the undo, also when the pallet wasn't scanned onto it", async () => {
    const { p, a, combo } = await comboAtDie([["ship"], ["ship"]]);
    must(await pallet.createPallet({ woId: combo.id, qty: 100, print: false }));
    const sub = await row(`${a.no}/1`);
    assert.equal(await at(sub.id), "ship");
    // על התעודה לפי ההזמנה, בלי סריקה
    const [{ order_id }] = (await raw(`select order_id from work_orders where id = $1`, [sub.id])) as any[];
    const noteId = crypto.randomUUID();
    await raw(`insert into deliveries (id, plant_id, doc_no, customer, status, created_at) values ($1, $2, $3, 'לקוח', 'issued', now() + interval '1 second')`, [noteId, p.plantId, `T${noteId.slice(0, 6)}`]);
    await raw(`insert into delivery_lines (id, delivery_id, order_id, item_code, description, qty) values ($1, $2, $3, 'I', 'D', 100)`, [crypto.randomUUID(), noteId, order_id]);
    const move = must(await api.getInquiry(combo.id)).movements.find((m) => m.kind === "pallet")!;
    fails(await api.undoMovement({ id: move.id, reason: "בדיקה" }), new RegExp(`הבנים כבר עבדו.*${a.no}/1.*תעודת משלוח`));
    assert.equal(Number((await row(`${a.no}/1`)).qty), 200, "the sub-job stays");
    // תעודה שבוטלה לא חוסמת
    await raw(`update deliveries set status = 'cancelled' where id = $1`, [noteId]);
    must(await api.undoMovement({ id: move.id, reason: "בדיקה" }));
    assert.equal(await row(`${a.no}/1`), undefined);
  });
  await t.test("the copy list shows the sheet, not its pallets out of the die; a child's card lists its sub-jobs; the technical sheet counts the whole sheet", async () => {
    const { p, a, b, combo, comboNo } = await comboAtDie();
    must(await pallet.createPallet({ woId: combo.id, qty: 150, print: false }));
    must(await pallet.createPallet({ woId: combo.id, qty: 50, print: false }));
    const [first] = (await raw(`select o.item_code from orders o join work_orders w on w.order_id = o.id where w.id = $1`, [combo.id])) as any[];
    const n = jobNo();
    const next = must(await api.createOrder({ jobNo: n, orderNo: `PO-${n}`, customer: "לקוח", itemCode: first.item_code, description: "שוב", qty: 100, gross: 100, dueDate: "2036-12-01" }));
    const repeats = must(await api.findRepeats(next.id));
    assert.ok(repeats.some((r) => r.jobNo === comboNo), `the sheet is offered: ${repeats.map((r) => r.jobNo)}`);
    assert.ok(!repeats.some((r) => r.jobNo.startsWith(`${comboNo}/`)), `no pallet of it: ${repeats.map((r) => r.jobNo)}`);
    const card = must(await api.getJobCard((await row(a.no)).id));
    assert.deepEqual(card.children.map((c) => c.woNo).sort(), [`${a.no}/1`, `${a.no}/2`]);
    const tech = await techSheetFor(p.plantId, (await row(b.no)).id, "בדיקה");
    assert.match(tech.keys.find((k) => /גיליונות/.test(k.k))?.v ?? "", /(^|\D)500(\D|$)/, "the sheet's count, not the last pallet's");
  });
  await t.test("a pallet at an earlier die pass keeps its own sign: only what left the die split is hidden", async () => {
    const p = await plant("מפעל שני מעברים");
    const order = async (qty: number) => {
      const n = jobNo();
      return { id: must(await api.createOrder({ jobNo: n, orderNo: `PO-${n}`, customer: "לקוח", itemCode: `IT-${n}`, description: "מוצר", qty, gross: qty, dueDate: "2036-12-01" })).id, no: n };
    };
    const a = await order(1000);
    const b = await order(500);
    const combo = must(await api.mergeOrders({ name: "קומבו", parts: [{ orderId: a.id, qty: 1000, ups: 2 }, { orderId: b.id, qty: 500, ups: 1 }] }));
    const detail = must(await api.getWo(combo.id));
    must(await api.saveRoute({ woId: combo.id, centers: ["die", "die"], splitPass: 2, parts: detail.parts.map((part) => ({ id: part.id, after: ["glue"] })) }));
    must(await api.releaseWork([combo.id]));
    await giveDots();
    must(await api.startSetup({ woId: combo.id, machineId: `${p.plantId}-bobst` }));
    must(await api.startRun(combo.id));
    const out = must(await pallet.createPallet({ woId: combo.id, qty: 100, print: false }));
    assert.equal(out.signs, undefined, "the split is still ahead");
    assert.deepEqual(must(await pallet.listPallets(combo.id)).map((s) => s.destWoNo), [`${detail.woNo}/1`]);
    assert.equal(must(await api.getJobCard(combo.id)).pallets.length, 1);
  });
});

test("each child goes to its own next station; the sign says so", async () => {
  const { a, b, combo } = await comboAtDie([["pack", "ship"], ["glue", "ship"]]);
  const out = must(await pallet.createPallet({ woId: combo.id, qty: 100, print: false }));
  assert.equal(await at((await row(`${a.no}/1`)).id), "pack");
  assert.equal(await at((await row(`${b.no}/1`)).id), "glue");
  const by = new Map(out.signs!.map((s) => [s.woNo, s.toCenter]));
  assert.notEqual(by.get(`${a.no}/1`), by.get(`${b.no}/1`));
});

test("a pallet of the sheet that reached the die divides the same way, and a child with no route is refused before anything moves", async () => {
  const p = await plant("מפעל משטח ממשטח");
  const order = async (qty: number) => {
    const n = jobNo();
    return { id: must(await api.createOrder({ jobNo: n, orderNo: `PO-${n}`, customer: "לקוח", itemCode: `IT-${n}`, description: "מוצר", qty, gross: qty, dueDate: "2036-12-01" })).id, no: n };
  };
  const a = await order(1000);
  const b = await order(500);
  const combo = must(await api.mergeOrders({ name: "קומבו", parts: [{ orderId: a.id, qty: 1000, ups: 2 }, { orderId: b.id, qty: 500, ups: 1 }] }));
  const detail = must(await api.getWo(combo.id));
  must(await api.saveRoute({ woId: combo.id, centers: ["print", "die"], parts: detail.parts.map((part) => ({ id: part.id, after: ["glue"] })) }));
  must(await api.releaseWork([combo.id]));
  must(await api.startSetup({ woId: combo.id, machineId: `${p.plantId}-kba` }));
  must(await api.startRun(combo.id));
  // משטח לפני השטאנץ: 200 גיליונות, הבנים מוחזקים
  must(await pallet.createPallet({ woId: combo.id, qty: 200, print: false }));
  const p1 = await row(`${detail.woNo}/1`);
  await giveDots();
  must(await api.startSetup({ woId: p1.id, machineId: `${p.plantId}-bobst` }));
  must(await api.startRun(p1.id));
  // ממנו, בשטאנץ: 50 גיליונות יוצאים עכשיו
  const out = must(await pallet.createPallet({ woId: p1.id, qty: 50, print: false }));
  assert.deepEqual(byNo(out.signs!.map((s) => [s.woNo, s.qty])), byNo([[`${a.no}/1/1`, 100], [`${b.no}/1/1`, 50]]));
  assert.equal(await at((await row(`${a.no}/1/1`)).id), "glue");
  assert.deepEqual([Number((await row(`${a.no}/1`)).qty), (await row(`${a.no}/1`)).status, Number((await row(`${detail.woNo}/1`)).qty)], [300, "held", 150]);

  // בלי ניתוב אחרי השטאנץ: מסרבים, ושום דבר לא זז
  await raw(`update wo_parts set after_route = '[]' where parent_wo_id = $1`, [p1.id]);
  await raw(`update work_orders set after_route = '' where id = $1`, [p1.id]);
  fails(await pallet.createPallet({ woId: p1.id, qty: 10, print: false }), /אין ניתוב אחרי השטאנץ/);
  assert.equal(Number((await row(`${detail.woNo}/1`)).qty), 150);
});

test("the flow of a sub-job that left the die goes back through the sheet", async () => {
  const { a, combo, comboNo } = await comboAtDie();
  must(await pallet.createPallet({ woId: combo.id, qty: 200, print: false }));
  const view = must(await jobFlow({ code: `${a.no}/1`, box: "" }));
  const text = JSON.stringify(view);
  assert.ok(text.includes(comboNo), "the sheet is on the way");
  assert.match(text, /"kind":"pallet"/, "the hop out of the die");
});

test("the sheet card on the release screen shows each job's details (owner 8.11, 1003346+1003348)", async () => {
  const { a, b, combo } = await comboAtDie();
  await raw(`update orders set lot = 'מכסה', details = 'הזמנת רכש' where id = (select order_id from work_orders where wo_no = $1)`, [a.no]);
  await raw(`update orders set lot = 'תחתית' where id = (select order_id from work_orders where wo_no = $1)`, [b.no]);
  const mates = must(await api.gilionMates(combo.id as never));
  const of = (no: string) => mates.find((m) => m.woNo === no)!;
  assert.deepEqual([of(a.no).lot, of(a.no).details, of(b.no).lot], ["מכסה", "הזמנת רכש", "תחתית"]);
});


/** גיליון של 500 בהדפסה, ושני משטחים של 200 שכבר בשטאנץ. בן א׳ 2 בגיליון, בן ב׳ 1 */
async function twoPalletsAtDie(after: [string[], string[]] = [["glue"], ["glue"]]) {
  const p = await plant("מפעל איחוד קומבינציה");
  const order = async (qty: number, item: string) => {
    const n = jobNo();
    return { id: must(await api.createOrder({ jobNo: n, orderNo: `PO-${n}`, customer: "לקוח", itemCode: `${item}-${n}`, description: `מוצר ${item}`, qty, gross: qty, dueDate: "2026-12-01" })).id };
  };
  const a = await order(1000, "A");
  const b = await order(500, "B");
  const combo = must(await api.mergeOrders({ name: "קומבו", parts: [{ orderId: a.id, qty: 1000, ups: 2 }, { orderId: b.id, qty: 500, ups: 1 }] }));
  const detail = must(await api.getWo(combo.id));
  must(await api.saveRoute({ woId: combo.id, centers: ["print", "die"], parts: detail.parts.map((part, i) => ({ id: part.id, after: after[i]! })) }));
  must(await api.releaseWork([combo.id]));
  must(await api.startSetup({ woId: combo.id, machineId: `${p.plantId}-kba` }));
  must(await api.startRun(combo.id));
  const one = must(await pallet.createPallet({ woId: combo.id, qty: 200, print: false }));
  const two = must(await pallet.createPallet({ woId: combo.id, qty: 200, print: false }));
  await giveDots();
  return { p, comboId: combo.id, t: await row(one.destWoNo), d: await row(two.destWoNo), tNo: one.destWoNo, dNo: two.destWoNo };
}
const kidsOf = async (woId: string) =>
  (await raw(`select p.qty as part, c.id, c.wo_no, c.qty, c.gross_qty, c.status, p.ups from wo_parts p join work_orders c on c.id = p.child_wo_id where p.parent_wo_id = $1 order by p.ups desc`, [woId])) as any[];

test("merging combination pallets before the die (owner 10.11): the children merge with them and the split still happens on leaving the die", async () => {
  const { p, t, d, tNo, dNo } = await twoPalletsAtDie();
  const before = [(await kidsOf(t.id)).map((k) => Number(k.qty)), (await kidsOf(d.id)).map((k) => Number(k.qty))];
  assert.deepEqual(before, [[400, 200], [400, 200]], "each pallet's children, waiting for the split");
  const offered = must(await api.getStation(t.id)).mergeHere;
  assert.ok(offered.some((m) => m.id === d.id && m.woNo === dNo && !m.blocked), JSON.stringify(offered));
  const res = must(await pallet.mergePallets({ woId: t.id, from: [d.id] }));
  assert.deepEqual([res.qty, res.combo], [400, true]);
  assert.equal(Number((await row(tNo)).qty), 400);
  assert.deepEqual([(await row(dNo)).status, Number((await row(dNo)).qty)], ["done", 0]);
  const kids = await kidsOf(t.id);
  assert.deepEqual(kids.map((k) => [Number(k.part), Number(k.qty), Number(k.gross_qty), k.status]), [[800, 800, 800, "held"], [400, 400, 400, "held"]]);
  assert.deepEqual((await kidsOf(d.id)).map((k) => k.status), ["cancelled", "cancelled"], "the closed pallet's children don't wait any more");
  // ביציאה מהשטאנץ: 400 גיליונות × מקומות
  must(await api.startSetup({ woId: t.id, machineId: `${p.plantId}-bobst` }));
  must(await api.startRun(t.id));
  must(await pallet.createPallet({ woId: t.id, qty: 400, print: false }));
  const out = await kidsOf(t.id);
  assert.deepEqual(out.map((k) => Number(k.qty)), [800, 400]);
  assert.deepEqual(await Promise.all(out.map((k) => at(k.id))), ["glue", "glue"], "split on leaving the die, each at its next station");
});

test("undoing a combination merge brings back the pallet and both children's quantities", async () => {
  const { t, d, tNo, dNo } = await twoPalletsAtDie();
  must(await pallet.mergePallets({ woId: t.id, from: [d.id] }));
  const move = (await raw(`select id from movements where work_order_id = $1 and kind = 'combo_merge'`, [t.id]))[0] as any;
  assert.equal(must(await api.previewUndo(move.id)).block, "");
  must(await api.undoMovement({ id: move.id, reason: "בדיקה" }));
  assert.deepEqual([Number((await row(tNo)).qty), (await row(dNo)).status, Number((await row(dNo)).qty)], [200, "released", 200]);
  assert.equal(await at(d.id), "die");
  assert.deepEqual((await kidsOf(t.id)).map((k) => [Number(k.part), Number(k.qty), k.status]), [[400, 400, "held"], [200, 200, "held"]]);
  assert.deepEqual((await kidsOf(d.id)).map((k) => [Number(k.qty), k.status]), [[400, "held"], [200, "held"]]);
  const again = must(await pallet.mergePallets({ woId: t.id, from: [d.id] }));
  assert.equal(again.qty, 400, "and it can be merged again");
});

test("owner 10.11 ('איחוד מאחד רק את הבנים (מאותו הסוג)'): after part of a pallet left the die, what is still at the die merges, child with the same child; what left stays at the next station", async () => {
  const { p, t, d, tNo, dNo } = await twoPalletsAtDie();
  must(await api.startSetup({ woId: t.id, machineId: `${p.plantId}-bobst` }));
  must(await api.startRun(t.id));
  const sent = must(await pallet.createPallet({ woId: t.id, qty: 50, print: false }));
  const left = await kidsOf(t.id);
  assert.deepEqual(left.map((k) => [Number(k.qty), k.status]), [[300, "held"], [150, "held"]], "what is still at the die");
  const out = await kidsOf((await row(sent.destWoNo)).id);
  assert.deepEqual(out.map((k) => [Number(k.qty), k.status]), [[100, "released"], [50, "released"]], "what left: at the next station already");
  const offered = must(await api.getStation(t.id)).mergeHere.find((m) => m.id === d.id)!;
  assert.equal(offered.blocked, "");
  must(await pallet.mergePallets({ woId: t.id, from: [d.id] }));
  assert.equal(Number((await row(tNo)).qty), 350);
  assert.deepEqual([(await row(dNo)).status, Number((await row(dNo)).qty)], ["done", 0]);
  assert.deepEqual((await kidsOf(t.id)).map((k) => [Number(k.part), Number(k.qty), k.status]), [[700, 700, "held"], [350, 350, "held"]]);
  const outAfter = await kidsOf((await row(sent.destWoNo)).id);
  assert.deepEqual(outAfter.map((k) => [k.id, Number(k.qty), k.status]), out.map((k) => [k.id, Number(k.qty), k.status]), "what already left the die doesn't change");
  // היתרה יוצאת: גיליונות × מקומות
  must(await pallet.createPallet({ woId: t.id, qty: 350, print: false }));
  const done = await kidsOf(t.id);
  assert.deepEqual(done.map((k) => Number(k.qty)), [700, 350]);
  assert.deepEqual(await Promise.all(done.map((k) => at(k.id))), ["glue", "glue"]);
});

test("the other way: a pallet that already sent part out of the die merges into one that didn't", async () => {
  const { p, t, d, tNo, dNo } = await twoPalletsAtDie();
  must(await api.startSetup({ woId: t.id, machineId: `${p.plantId}-bobst` }));
  must(await api.startRun(t.id));
  must(await pallet.createPallet({ woId: t.id, qty: 50, print: false }));
  must(await api.clearRun(t.id));
  must(await pallet.mergePallets({ woId: d.id, from: [t.id] }));
  assert.equal(Number((await row(dNo)).qty), 350);
  assert.equal((await row(tNo)).status, "done");
  assert.deepEqual((await kidsOf(d.id)).map((k) => [Number(k.qty), k.status]), [[700, "held"], [350, "held"]]);
});

test("the main pallet merges into a pallet that already sent part out of the die; undo puts everything back", async () => {
  const { p, t, tNo, main, mainNo, roots } = await withMainPallet();
  must(await api.startSetup({ woId: t.id, machineId: `${p.plantId}-bobst` }));
  must(await api.startRun(t.id));
  must(await pallet.createPallet({ woId: t.id, qty: 50, print: false }));
  const subs = await kidsOf(t.id);
  assert.deepEqual(subs.map((k) => Number(k.qty)), [300, 150]);
  must(await pallet.mergePallets({ woId: t.id, from: [main.id] }));
  const kids = await kidsOf(t.id);
  assert.deepEqual(kids.map((k) => [k.id, Number(k.qty), k.status]), roots.map((k, i) => [k.id, [500, 250][i], "held"]), "the main jobs take what is still at the die");
  assert.deepEqual((await kidsOf(main.id)).map((k) => [k.id, k.status]), subs.map((k) => [k.id, "cancelled"]));
  const move = (await raw(`select id from movements where work_order_id = $1 and kind = 'combo_merge' and undone_at is null`, [t.id]))[0] as any;
  assert.equal(must(await api.previewUndo(move.id)).block, "");
  must(await api.undoMovement({ id: move.id, reason: "בדיקה" }));
  assert.deepEqual([Number((await row(tNo)).qty), Number((await row(mainNo)).qty)], [150, 100]);
  assert.deepEqual((await kidsOf(t.id)).map((k) => [k.id, Number(k.qty), k.status]), subs.map((k, i) => [k.id, [300, 150][i], "held"]));
  assert.deepEqual((await kidsOf(main.id)).map((k) => [k.id, Number(k.qty), k.status]), roots.map((k, i) => [k.id, [200, 100][i], "held"]));
  // שוב, ועד הסוף: הפקעות הראשיות יוצאות מהשטאנץ
  must(await pallet.mergePallets({ woId: t.id, from: [main.id] }));
  must(await pallet.createPallet({ woId: t.id, qty: 250, print: false }));
  const out = await kidsOf(t.id);
  assert.deepEqual(out.map((k) => [k.id, Number(k.qty)]), roots.map((k, i) => [k.id, [500, 250][i]]));
  assert.deepEqual(await Promise.all(out.map((k) => at(k.id))), ["glue", "glue"]);
});

test("a bigger pallet than the balance still doesn't take from another combination pallet", async () => {
  const { p, t } = await twoPalletsAtDie();
  must(await api.startSetup({ woId: t.id, machineId: `${p.plantId}-bobst` }));
  must(await api.startRun(t.id));
  assert.deepEqual(must(await pallet.palletMergeOptions({ woId: t.id, qty: 300 })).takes, []);
});

test("after a combination merge the sign is optional: the job sign carries the merged quantity", async () => {
  const { t, d } = await twoPalletsAtDie();
  must(await pallet.mergePallets({ woId: t.id, from: [d.id] }));
  const before = await raw(`select count(*)::int as n from pallets where source_wo_id = $1 and kind = 'job'`, [t.id]) as any[];
  assert.equal(Number(before[0].n), 0, "merging alone prints nothing");
  const made = must(await pallet.signMergedPallet(t.id));
  assert.equal(made.sign.qty, 400);
});

/** שני משטחים בשטאנץ, והמשטח האחרון (100) שלקח את הפקעות הראשיות */
async function withMainPallet() {
  const base = await twoPalletsAtDie();
  const last = must(await pallet.createPallet({ woId: base.comboId, qty: 100, print: false }));
  const main = await row(last.destWoNo);
  const roots = await kidsOf(main.id);
  assert.ok(roots.every((k) => !String(k.wo_no).includes("/")), JSON.stringify(roots.map((k) => k.wo_no)));
  assert.deepEqual(roots.map((k) => Number(k.qty)), [200, 100]);
  return { ...base, main, mainNo: last.destWoNo, roots };
}

test("owner 10.11 ('זה לא משנה לי מי מתאחד למי'): the main pallet merges into any pallet; the main jobs stay and move with the quantity, the other pallet's sub-jobs close", async () => {
  const { p, t, tNo, main, mainNo, roots } = await withMainPallet();
  const subs = await kidsOf(t.id);
  const offered = must(await api.getStation(t.id)).mergeHere.find((m) => m.id === main.id)!;
  assert.equal(offered.blocked, "");
  const res = must(await pallet.mergePallets({ woId: t.id, from: [main.id] }));
  assert.equal(res.qty, 300);
  assert.deepEqual([(await row(mainNo)).status, Number((await row(mainNo)).qty)], ["done", 0]);
  assert.equal(Number((await row(tNo)).qty), 300, "the pallet on the screen stays, with its number");
  const kids = await kidsOf(t.id);
  assert.deepEqual(kids.map((k) => k.id), roots.map((k) => k.id), "the main jobs are now on the pallet that stayed");
  assert.deepEqual(kids.map((k) => [Number(k.part), Number(k.qty), k.status]), [[600, 600, "held"], [300, 300, "held"]]);
  assert.deepEqual((await kidsOf(main.id)).map((k) => [k.id, k.status]), subs.map((k) => [k.id, "cancelled"]), "its own sub-jobs are the ones that close");
  const links = (await raw(`select linked from work_orders where id = any($1)`, [roots.map((k) => k.id)])) as any[];
  assert.deepEqual(links.map((l) => l.linked), [tNo, tNo]);
  // ביציאה מהשטאנץ: הפקעות הראשיות יוצאות עם גיליונות × מקומות
  must(await api.startSetup({ woId: t.id, machineId: `${p.plantId}-bobst` }));
  must(await api.startRun(t.id));
  must(await pallet.createPallet({ woId: t.id, qty: 300, print: false }));
  const out = await kidsOf(t.id);
  assert.deepEqual(out.map((k) => [k.id, Number(k.qty)]), roots.map((k, i) => [k.id, [600, 300][i]]));
  assert.deepEqual(await Promise.all(out.map((k) => at(k.id))), ["glue", "glue"]);
});

test("the main pallet with others in one merge, in any order: everything lands on the main jobs; undo puts each back on its own pallet", async () => {
  const { t, d, tNo, dNo, main, mainNo, roots } = await withMainPallet();
  const subsT = await kidsOf(t.id);
  const subsD = await kidsOf(d.id);
  must(await pallet.mergePallets({ woId: t.id, from: [d.id, main.id] }));
  assert.equal(Number((await row(tNo)).qty), 500);
  const kids = await kidsOf(t.id);
  assert.deepEqual(kids.map((k) => k.id), roots.map((k) => k.id));
  assert.deepEqual(kids.map((k) => [Number(k.part), Number(k.qty), k.status]), [[1000, 1000, "held"], [500, 500, "held"]]);
  assert.deepEqual((await kidsOf(d.id)).map((k) => k.status), ["cancelled", "cancelled"]);
  const move = (await raw(`select id from movements where work_order_id = $1 and kind = 'combo_merge'`, [t.id]))[0] as any;
  assert.equal(must(await api.previewUndo(move.id)).block, "");
  must(await api.undoMovement({ id: move.id, reason: "בדיקה" }));
  assert.deepEqual([tNo, dNo, mainNo].length, 3);
  assert.deepEqual([Number((await row(tNo)).qty), Number((await row(dNo)).qty), Number((await row(mainNo)).qty)], [200, 200, 100]);
  assert.deepEqual((await kidsOf(main.id)).map((k) => [k.id, Number(k.qty), k.status]), roots.map((k, i) => [k.id, [200, 100][i], "held"]));
  assert.deepEqual((await kidsOf(t.id)).map((k) => [k.id, Number(k.qty), k.status]), subsT.map((k, i) => [k.id, [400, 200][i], "held"]));
  assert.deepEqual((await kidsOf(d.id)).map((k) => [k.id, Number(k.qty), k.status]), subsD.map((k, i) => [k.id, [400, 200][i], "held"]));
  const links = (await raw(`select linked from work_orders where id = any($1)`, [roots.map((k) => k.id)])) as any[];
  assert.deepEqual(links.map((l) => l.linked), [mainNo, mainNo]);
});

test("merging into the main pallet still works, and the main jobs take the quantity", async () => {
  const { t, tNo, main, roots } = await withMainPallet();
  const tKids = (await kidsOf(t.id)).map((k) => Number(k.qty));
  must(await pallet.mergePallets({ woId: main.id, from: [t.id] }));
  assert.deepEqual((await kidsOf(main.id)).map((k) => Number(k.qty)), roots.map((k, i) => Number(k.qty) + tKids[i]!));
  assert.equal((await row(tNo)).status, "done");
});

test("owner 14.12 ('לבדוק הכל התחנות האם יש כמויות ב 0'): scrap that empties a combination at the die closes it, nothing phantom goes on, undo returns it", async () => {
  const { a, b, combo, comboNo } = await comboAtDie();
  must(await pallet.createPallet({ woId: combo.id, qty: 480, print: false }));
  const before = [Number((await row(a.no)).qty), Number((await row(b.no)).qty)];
  const res = must(await api.reportScrap({ woId: combo.id, qty: 20, reason: "בדיקה" }));
  assert.equal(res.closed, true, "the station screen goes back to the queue");
  assert.equal((await row(comboNo)).status, "done", "the combination is not left at the die with 0");
  assert.equal(await at(combo.id), "", "no active step left");
  // the main jobs hold the orders: not released with the scrapped sheets' share, not touched
  for (const [i, no] of [a.no, b.no].entries()) {
    assert.deepEqual([(await row(no)).status, Number((await row(no)).qty)], ["held", before[i]], no);
    assert.equal(await at((await row(no)).id), "", `${no} has no station`);
  }
  // undo puts the combination back at the die with the 20
  const scrap = must(await api.getInquiry(combo.id)).movements.find((m) => m.kind === "scrap" && m.canUndo)!;
  must(await api.undoMovement({ id: scrap.id, reason: "בדיקה" }));
  assert.deepEqual([(await row(comboNo)).status, Number((await row(comboNo)).qty), await at(combo.id)], ["released", 20, "die"]);
});

test("migration 0371 (the owner 14.12): a combination left at the die with 0 closes, its leftover sub-job shares close, the main jobs stay; undo returns it", async () => {
  const { a, b, combo, comboNo } = await comboAtDie();
  must(await pallet.createPallet({ woId: combo.id, qty: 480, print: false }));
  // the state live had: the rest scrapped while the code waited for "סיום", machine released
  await raw(`update work_orders set qty = 0 where id = $1`, [combo.id]);
  must(await api.clearRun(combo.id));
  await raw(`update work_orders set wo_no = '191504C/2/1' where id = $1`, [combo.id]);
  // a leftover share in a sub-job, as on the sheet pallets live
  const sub = (await raw(`select w.id, w.wo_no from wo_parts p join work_orders w on w.id = p.child_wo_id where p.parent_wo_id = $1 and w.wo_no = $2`, [combo.id, a.no]))[0] as any;
  await raw(`update work_orders set wo_no = $2 where id = $1`, [sub.id, `${sub.wo_no}/9`]);
  const mainB = [(await row(b.no)).status, Number((await row(b.no)).qty)];
  const sqlText = readFileSync(fileURLToPath(new URL("../../migrations/0371_combos_left_at_die_zero.sql", import.meta.url)), "utf8");
  await raw(sqlText);
  assert.deepEqual([(await row("191504C/2/1")).status, await at(combo.id)], ["done", ""]);
  assert.deepEqual([(await row(`${sub.wo_no}/9`)).status, Number((await row(`${sub.wo_no}/9`)).qty)], ["done", 0], "the leftover share closes");
  assert.deepEqual([(await row(b.no)).status, Number((await row(b.no)).qty)], mainB, "the main job is not touched");
  await raw(sqlText);
  assert.equal(((await raw(`select count(*)::int as n from movements where work_order_id = $1 and id like 'fix-0371-%'`, [combo.id])) as any[])[0].n, 1, "runs once");
  const fix = must(await api.getInquiry(combo.id)).movements.find((m) => m.id === `fix-0371-${combo.id}`)!;
  assert.ok(fix, "the fix is in the job's movements");
  assert.ok(fix.canUndo, "and can be undone");
  must(await api.undoMovement({ id: fix.id, reason: "בדיקה" }));
  assert.deepEqual([(await row("191504C/2/1")).status, await at(combo.id)], ["released", "die"]);
  assert.equal((await row(`${sub.wo_no}/9`)).status, "held");
  void comboNo;
});
