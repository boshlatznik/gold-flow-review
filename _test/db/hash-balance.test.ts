// יתרה לאספקה (בעלים 2.11.2026: "שיזהה את ההזמנה האחרונה של מקט 166067. ויתן לי יתרה לאספקה (הכמות שיוצרה פחות הכמות שסופקה בתעודות)";
// "צריך להחזיק נתונים בין המערכות (חשבשבת - ישנה - וחדשה)"). המספרים כאן הם הנתונים האמיתיים של 2.11; שמות הלקוחות מומצאים.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { raw, asUser, execSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { applyBatch } from "@/modules/legacy/server/sync.server";
import { balanceReport, howText, jobLine, jobOutput, type BalanceJob, type BalanceJobInput, type GoldNote, type HashBalance, type JobOutput } from "@/lib/mes/rules/hash-balance";
import { shapeHashAnswer, type HashAnswers } from "@/lib/mes/rules/hash-query";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const route = (...steps: [string, string][]) => steps.map(([centerId, status], i) => ({ id: `s${i + 1}`, seq: i + 1, centerId, status }));
const moved = (from: string, to: string, qty: number) => `העברה: ${from} → ${to} · ${qty} יח׳`;
const SHIP = "ממתין למשלוח";
const oldJob = (o: Partial<BalanceJobInput>): BalanceJobInput => ({ status: "released", qty: 0, perSheet: 1, sheetCut: 1, qtyInSheets: false, parts: 0, legacy: true, steps: [], runs: [], moves: [], palletsOut: 0, ...o });
const scrap = (stepId: string, qty: number, old = true) => ({ stepId, good: 0, scrap: qty, old });

/** פקע 190814 כמו שהיא ב־2.11: 18,500 גיליונות × 6, פחת 2,600 גיליונות בשטאנץ ו־8,770 יח׳ בהדבקה */
const JOB_190814 = oldJob({
  qty: 111000,
  perSheet: 6,
  qtyInSheets: true,
  steps: route(["paper", "done"], ["die", "done"], ["glue", "done"], ["ship", "active"]),
  runs: [scrap("s2", 2600), scrap("s3", 8770)],
  moves: [moved("פתיחה", "שטאנץ", 18500), moved("שטאנץ", "הדבקה", 15900), moved("הדבקה", SHIP, 32870), moved("הדבקה", SHIP, 53760)],
});
/** פקע 183352, שהסתיימה: 11,000 גיליונות × 6, פחת 640 גיליונות */
const JOB_183352 = oldJob({
  status: "done",
  qty: 66000,
  perSheet: 6,
  qtyInSheets: true,
  steps: route(["paper", "done"], ["die", "done"], ["glue", "done"], ["ship", "done"]),
  runs: [scrap("s2", 640)],
  moves: [moved("פתיחה", "שטאנץ", 11000), moved("שטאנץ", "הדבקה", 10360), moved("הדבקה", SHIP, 8400), moved("הדבקה", SHIP, 53760)],
});

test("produced: an old job's transfers to shipping, checked against sheets × units per sheet minus the waste (190814: 18,500 − 2,600 = 15,900 sheets × 6 − 8,770 = 86,630)", () => {
  const o = jobOutput(JOB_190814);
  assert.deepEqual([o.produced, o.moved, o.figured, o.how, o.finished, o.inProcess], [86630, 86630, 86630, "agree", true, 0]);
  assert.deepEqual([jobOutput(JOB_183352).produced, jobOutput(JOB_183352).how], [62160, "agree"]);
});

test("produced: a job still at a station counts only what reached shipping, and the rest is in production — not 111,000, the quantity it was opened with", () => {
  const before = jobOutput({
    ...JOB_190814,
    steps: route(["paper", "done"], ["die", "done"], ["glue", "active"], ["ship", "pending"]),
    runs: [scrap("s2", 2600)],
    moves: [moved("פתיחה", "שטאנץ", 18500), moved("שטאנץ", "הדבקה", 15900)],
  });
  assert.deepEqual([before.produced, before.inProcess, before.finished, before.how], [0, 95400, false, "none"]);
  // at two stations at once, as in the old system: part already at shipping
  const part = jobOutput({
    ...JOB_190814,
    steps: route(["paper", "done"], ["die", "done"], ["glue", "active"], ["ship", "active"]),
    runs: [scrap("s2", 2600)],
    moves: [moved("פתיחה", "שטאנץ", 18500), moved("שטאנץ", "הדבקה", 15900), moved("הדבקה", SHIP, 53760)],
  });
  assert.deepEqual([part.produced, part.inProcess, part.how], [53760, 41640, "moved"]);
});

test("produced: units follow the station a transfer left — up to the die it counts sheets (188939: die → shipping 6,600 × 2), after a cut pieces (191911: 3,400 × 7)", () => {
  const dieToShip = jobOutput(oldJob({ status: "done", qty: 13200, perSheet: 2, qtyInSheets: true, steps: route(["print", "done"], ["die", "done"], ["ship", "done"]), moves: [moved("שטאנץ", SHIP, 6600)] }));
  assert.deepEqual([dieToShip.produced, dieToShip.how], [13200, "agree"]);
  const cut = jobOutput(
    oldJob({
      qty: 25200,
      perSheet: 14,
      sheetCut: 2,
      qtyInSheets: true,
      steps: route(["print", "done"], ["cut", "done"], ["die", "done"], ["glue", "active"], ["ship", "active"]),
      runs: [scrap("s4", 800)],
      moves: [moved("חיתוך", "שטאנץ", 3400), moved("שטאנץ", "הדבקה", 3400), moved("הדבקה", SHIP, 23000)],
    }),
  );
  assert.deepEqual([cut.produced, cut.figured, cut.inProcess, cut.how], [23000, 23000, 0, "agree"]);
});

test("produced: transfers can be partial (190202: 480 of 4,340), and can be the real count (191883: 50,000 moved and supplied, 51,350 by the quantity)", () => {
  const child = jobOutput(oldJob({ status: "done", qty: 4340, perSheet: 2, qtyInSheets: true, steps: route(["glue", "done"], ["pack", "done"], ["ship", "done"]), moves: [moved("שטאנץ", "הדבקה", 4340), moved("הדבקה", "אריזה", 480), moved("אריזה", SHIP, 480), moved("הדבקה", "אריזה", 480)] }));
  assert.deepEqual([child.produced, child.moved, child.how], [4340, 480, "figured"], "a combination child counts units: no die on its route");
  const real = jobOutput(oldJob({ status: "done", qty: 51350, steps: route(["die", "done"], ["glue", "done"], ["ship", "done"]), moves: [moved("שטאנץ", "הדבקה", 51350), moved("הדבקה", SHIP, 50000)] }));
  assert.deepEqual([real.produced, real.figured, real.how], [50000, 51350, "moved"]);
  // inside the station is not a move
  assert.equal(jobOutput(oldJob({ status: "done", qty: 100, steps: route(["ship", "done"]), moves: [moved(SHIP, SHIP, 40)] })).moved, 0);
});

test("produced: a job of the new system — what reached shipping; a pallet that left an old job isn't counted twice", () => {
  const job = (o: Partial<BalanceJobInput>) => jobOutput(oldJob({ legacy: false, ...o }));
  assert.deepEqual([job({ qty: 9000, steps: route(["glue", "done"], ["ship", "active"]) }).produced, job({ qty: 9000, steps: route(["glue", "done"], ["ship", "active"]) }).how], [9000, "flow"]);
  assert.deepEqual([job({ qty: 9000, steps: route(["glue", "active"], ["ship", "pending"]) }).produced, job({ qty: 9000, steps: route(["glue", "active"], ["ship", "pending"]) }).inProcess], [0, 9000]);
  assert.equal(job({ qty: 1000, perSheet: 4, qtyInSheets: true, steps: route(["die", "active"], ["ship", "pending"]) }).inProcess, 4000, "before the die: sheets × units");
  assert.equal(job({ status: "draft", qty: 9000, steps: route(["glue", "pending"], ["ship", "pending"]) }).inProcess, 0, "a draft hasn't started");
  // detached at glue: 10,000 sheets × 6 left the die, a pallet of 10,000 units already left in GOLD FLOW and counts on its own job
  const parent = jobOutput(oldJob({ qty: 50000, perSheet: 6, qtyInSheets: true, palletsOut: 10000, steps: route(["die", "done"], ["glue", "active"], ["ship", "pending"]), moves: [moved("שטאנץ", "הדבקה", 10000)] }));
  assert.deepEqual([parent.produced, parent.figured, parent.inProcess], [0, 50000, 50000]);
  // waste reported here already came off the quantity; waste from the old system did not
  const mixed = jobOutput(oldJob({ status: "done", qty: 9500, steps: route(["glue", "done"], ["ship", "done"]), runs: [scrap("s1", 200), scrap("s1", 500, false)] }));
  assert.equal(mixed.figured, 9300);
});

test("a job number is the order line, with whatever comes after it", () => {
  assert.deepEqual(["190814", "191070Z1", "190392C", "190814/2", "190814D", "1003299"].map(jobLine), [190814, 191070, 190392, 190814, 190814, 1003299]);
  assert.equal(jobLine("GL-1"), null);
});

// ───────────── הדוח ─────────────

const CUSTOMER = "נייר ופתרונות דוגמה";
const DOC = { typeName: "הזמנה", type: 6, due: null, accountKey: "11318", accountName: CUSTOMER, reference: null, total: 0, net: 0, agent: 0, cancelled: 0, remarks: null };
const LINE = { line: 1, itemKey: "Dot166067", itemName: "המבורגר גנרי", price: 0.12, total: 0, baseId: 0, alterNum: "", due: null, supplied: 0, invoiced: 0, closedQty: 0, details: "חום" };
const NOTE = { typeName: "תעודת משלוח", type: 4, itemKey: "Dot166067", cancelled: 0, accountKey: "11318", accountName: CUSTOMER, customerPo: "נטלי מייל 23.9", reference: 22392 };
/** מה שהסוכן בשרת מחזיר ל־Dot166067: הזמנה 22392 בשני מסמכים, הזמנה 21957 לפניה */
const AGENT_ANSWER = {
  items: [{ itemKey: "Dot166067", itemName: "המבורגר גנרי", alterNum: "", orders: 3, lastDate: "2026-09-24T00:00:00" }],
  keys: [{ key: "Dot166067" }],
  docs: [
    { ...DOC, id: 98476, number: 22392, date: "2026-09-24T00:00:00", customerPo: "נטלי מייל 23.9" },
    { ...DOC, id: 97379, number: 22392, date: "2026-09-24T00:00:00", customerPo: "נטלי מייל 23.9" },
    { ...DOC, id: 93344, number: 21957, date: "2026-07-01T00:00:00", customerPo: "מייל 30.6" },
  ],
  lines: [
    { ...LINE, id: 192726, docId: 98476, qty: 95000, supplied: 53760 },
    { ...LINE, id: 190814, docId: 97379, qty: 48700 },
    { ...LINE, id: 183352, docId: 93344, qty: 64000, supplied: 52800 },
  ],
  children: [
    { ...NOTE, id: 192728, baseId: 192726, docId: 98478, qty: 38400, number: 83424, date: "2026-10-26T00:00:00" },
    { ...NOTE, id: 192839, baseId: 192726, docId: 98549, qty: 15360, number: 83439, date: "2026-10-28T00:00:00" },
    { ...NOTE, id: 180001, baseId: 183352, docId: 94334, qty: 8400, number: 82576, date: "2026-07-27T00:00:00", customerPo: "מייל 30.6", reference: 21957 },
    { ...NOTE, id: 180002, baseId: 183352, docId: 94397, qty: 15600, number: 82591, date: "2026-07-28T00:00:00", customerPo: "מייל 30.6", reference: 21957 },
    { ...NOTE, id: 180003, baseId: 183352, docId: 94495, qty: 28800, number: 82621, date: "2026-07-30T00:00:00", customerPo: "מייל 30.6", reference: 21957 },
  ],
  returns: [],
  // התעודה מ־GOLD FLOW נקלטה בלי קישור להזמנה
  loose: [{ ...NOTE, id: 193300, baseId: 0, docId: 98784, type: 10, typeName: "ת.מ. סוכן", qty: 32870, number: 2600009, date: "2026-11-02T00:00:00", reference: null }],
};
const hashOf = (rawAnswer: unknown, key = "DOT166067"): HashBalance => (shapeHashAnswer({ kind: "balance", key, account: "" }, rawAnswer, "2026-11-02") as HashAnswers["balance"]).hash!;
const job = (o: Partial<BalanceJob> & { output: JobOutput }): BalanceJob => ({ woId: `w${o.woNo}`, woNo: "190814", legacyNo: o.woNo ?? "190814", orderId: `o${o.woNo ?? "190814"}`, customer: CUSTOMER, itemCode: "Dot166067", description: "המבורגר גנרי", orderNo: "", orderCode: "", orderDate: "2026-09-27", ordered: 48700, status: "released", stations: ["ship"], ...o });
const JOBS = [job({ woNo: "190814", orderNo: "נטלי מייל 23.9", output: jobOutput(JOB_190814) }), job({ woNo: "183352", orderNo: "מייל 30.6", orderDate: "2026-07-20", status: "done", stations: [], output: jobOutput(JOB_183352) })];
const NOTE_M9: GoldNote = { id: "d9", docNo: "26/M00009", label: "M00009/26", orderId: "o190814", date: "2026-11-02", qty: 32870, status: "issued", hashDocId: 98784, hashDocNo: 2600009 };

test("the report on the real numbers: the last order is 22392, in two documents; produced 86,630 − supplied 86,630 = 0; the note from GOLD FLOW counts once", () => {
  const r = balanceReport(hashOf(AGENT_ANSWER), JOBS, [NOTE_M9]);
  const o = r.last!;
  assert.deepEqual([r.itemKey, r.itemName, o.number, o.date, o.customer], ["Dot166067", "המבורגר גנרי", "22392", "2026-09-24", CUSTOMER]);
  assert.deepEqual([...o.docIds].sort(), [97379, 98476], "one order with two documents");
  assert.deepEqual(o.lines.map((l) => [l.qty, l.jobNo]), [[95000, ""], [48700, "190814"]], "the job on one line, the notes on the other");
  assert.deepEqual([o.produced, o.supplied, o.balance, o.over, o.inProcess], [86630, 86630, 0, 0, 0]);
  assert.deepEqual(o.supply.map((s) => [s.label, s.net, s.source, s.hashNumber]), [["83424", 38400, "hash", null], ["83439", 15360, "hash", null], ["M00009/26", 32870, "both", 2600009]]);
  assert.match(howText(o.jobs[0]!), /שוות/);
  // the order before it, for comparison
  assert.deepEqual(r.earlier.map((e) => [e.number, e.produced, e.supplied, e.balance]), [["21957", 62160, 52800, 9360]]);
});

test("the note from GOLD FLOW before it reaches Hashavshevet counts too, and after it does it isn't counted again — by the document id or by its number", () => {
  const notYet = balanceReport(hashOf({ ...AGENT_ANSWER, loose: [] }), JOBS, [{ ...NOTE_M9, hashDocId: null }]).last!;
  assert.deepEqual([notYet.supplied, notYet.balance, notYet.supply.at(-1)!.source], [86630, 0, "gold"]);
  const byNumber = balanceReport(hashOf(AGENT_ANSWER), JOBS, [{ ...NOTE_M9, hashDocId: null }]).last!;
  assert.deepEqual([byNumber.supplied, byNumber.supply.at(-1)!.source], [86630, "both"]);
  // cancelled or still a draft: nothing left
  assert.equal(balanceReport(hashOf({ ...AGENT_ANSWER, loose: [] }), JOBS, [{ ...NOTE_M9, status: "cancelled" }]).last!.supplied, 53760);
  assert.equal(balanceReport(hashOf({ ...AGENT_ANSWER, loose: [] }), JOBS, [{ ...NOTE_M9, status: "draft" }]).last!.balance, 32870, "this is the balance before the note");
});

test("a return comes off the note it sits on (83264: 18,570 out by mistake and back); a cancelled note doesn't count; imported twice counts once (M00007)", () => {
  const answer = {
    ...AGENT_ANSWER,
    children: [...AGENT_ANSWER.children, { ...NOTE, id: 300, baseId: 192726, docId: 700, qty: 18570, number: 83264, date: "2026-10-11T00:00:00" }, { ...NOTE, id: 301, baseId: 192726, docId: 701, qty: 999, number: 83265, date: "2026-10-12T00:00:00", cancelled: 1 }],
    returns: [{ ...NOTE, id: 400, baseId: 300, docId: 800, type: 5, typeName: "החזרה", qty: 18570, number: 758, date: "2026-10-11T00:00:00", reference: 83264 }],
  };
  const o = balanceReport(hashOf(answer), JOBS, [NOTE_M9]).last!;
  assert.equal(o.supplied, 86630);
  const row = o.supply.find((s) => s.label === "83264")!;
  assert.deepEqual([row.qty, row.returned, row.net], [18570, 18570, 0]);
  assert.ok(!o.supply.some((s) => s.label === "83265"));

  const twice = {
    ...AGENT_ANSWER,
    loose: [
      { ...AGENT_ANSWER.loose[0]!, id: 501, docId: 901, number: 2600007, qty: 14000 },
      { ...AGENT_ANSWER.loose[0]!, id: 502, docId: 902, number: 2600007, qty: 14000 },
    ],
    returns: [{ ...NOTE, id: 503, baseId: 501, docId: 903, type: 74, typeName: "החזרה", qty: 14000, number: 1, date: "2026-11-01T00:00:00", reference: 2600007 }],
  };
  const m7 = balanceReport(hashOf(twice), JOBS, [{ ...NOTE_M9, id: "d7", docNo: "26/M00007", label: "M00007/26", qty: 14000, hashDocId: 901, hashDocNo: 2600007 }]).last!;
  const row7 = m7.supply.find((s) => s.label === "M00007/26")!;
  assert.deepEqual([row7.qty, row7.returned, row7.net, row7.source], [28000, 14000, 14000, "both"]);
  assert.equal(m7.supplied, 53760 + 14000);
});

test("a note with no link: by its reference, by the customer's order, and otherwise the last order before it — and it says so", () => {
  const loose = (o: object) => balanceReport(hashOf({ ...AGENT_ANSWER, loose: [{ ...AGENT_ANSWER.loose[0]!, number: 83500, ...o }] }), JOBS, []);
  assert.equal(loose({ customerPo: "משהו אחר", reference: 21957, date: "2026-10-30T00:00:00" }).earlier[0]!.supply.some((s) => s.label === "83500"), true, "reference wins");
  const byPo = loose({ customerPo: "נטלי מייל 23.9", reference: null }).last!.supply.find((s) => s.label === "83500")!;
  assert.equal(byPo.unlinked, false);
  const unlinked = loose({ customerPo: "בלי קשר", reference: null }).last!.supply.find((s) => s.label === "83500")!;
  assert.equal(unlinked.unlinked, true);
  // another customer's note never joins
  assert.ok(!loose({ customerPo: "בלי קשר", reference: null, accountKey: "99999", accountName: "לקוח אחר" }).last!.supply.some((s) => s.label === "83500"));
  // another item on the same order line isn't this item's supply
  const other = balanceReport(hashOf({ ...AGENT_ANSWER, children: [...AGENT_ANSWER.children, { ...NOTE, id: 600, baseId: 192726, docId: 601, qty: 777, number: 83600, itemKey: "X1968", date: "2026-10-30T00:00:00" }] }), JOBS, []);
  assert.ok(!other.last!.supply.some((s) => s.label === "83600"));
});

test("which job, which order: a line's suffixes and twin documents join it; the same customer's order joins a job with no line; the other side of a two-sided job isn't counted twice", () => {
  const z = job({ woNo: "190814Z1", orderNo: "נטלי מייל 23.9", output: { ...jobOutput(JOB_190814), produced: 1000, figured: 1000, moved: 1000 } });
  assert.equal(balanceReport(hashOf(AGENT_ANSWER), [...JOBS, z], [NOTE_M9]).last!.produced, 87630, "same line");
  const d = job({ woNo: "190814D", orderNo: "נטלי מייל 23.9", output: { ...jobOutput(JOB_190814), produced: 500 } });
  assert.equal(balanceReport(hashOf(AGENT_ANSWER), [...JOBS, d], [NOTE_M9]).last!.produced, 86630, "side B");
  const sameOrder = job({ woNo: "245000", legacyNo: "", orderId: "new", orderNo: "נטלי מייל 23.9", output: { ...jobOutput(JOB_190814), produced: 2000 } });
  assert.equal(balanceReport(hashOf(AGENT_ANSWER), [...JOBS, sameOrder], [NOTE_M9]).last!.produced, 88630, "no line, same customer and customer's order");
  // cancelled jobs are out
  assert.equal(balanceReport(hashOf(AGENT_ANSWER), [...JOBS, { ...z, status: "cancelled" }], [NOTE_M9]).last!.produced, 86630);
});

test("the last order can be one that exists only in GOLD FLOW: opened on the order screen after the last one in Hashavshevet", () => {
  const fresh = job({ woNo: "245010", legacyNo: "", orderId: "o-new", orderCode: "26/00031", orderNo: "PO-777", orderDate: "2026-11-01", ordered: 5000, stations: ["glue"], output: jobOutput(oldJob({ legacy: false, qty: 5000, steps: route(["glue", "active"], ["ship", "pending"]) })) });
  const r = balanceReport(hashOf(AGENT_ANSWER), [...JOBS, fresh], [NOTE_M9, { ...NOTE_M9, id: "d31", docNo: "26/M00031", label: "M00031/26", orderId: "o-new", qty: 800, hashDocId: null, hashDocNo: 2600031 }]);
  assert.deepEqual([r.last!.source, r.last!.number, r.last!.date, r.last!.produced, r.last!.supplied, r.last!.inProcess], ["gold", "26/00031", "2026-11-01", 0, 800, 4200]);
  assert.equal(r.last!.over, 800, "out before it was reported at shipping");
  assert.equal(r.earlier[0]!.number, "22392");
});

test("what can't be known says so: an order with no job; supplied more than reported; several items and none exact", () => {
  const noJob = balanceReport(hashOf(AGENT_ANSWER), [], []).last!;
  assert.deepEqual([noJob.produced, noJob.balance, noJob.supplied], [null, null, 86630], "no job in GOLD FLOW: not 0 and not negative; the supply is known, the note with the same customer's order included");
  // notes went out before the old system was told (26.10–2.11 on 190814)
  const lag = jobOutput({ ...JOB_190814, steps: route(["paper", "done"], ["die", "done"], ["glue", "active"], ["ship", "pending"]), runs: [scrap("s2", 2600)], moves: [moved("פתיחה", "שטאנץ", 18500), moved("שטאנץ", "הדבקה", 15900)] });
  const o = balanceReport(hashOf({ ...AGENT_ANSWER, loose: [] }), [job({ woNo: "190814", stations: ["glue"], output: lag })], []).last!;
  assert.deepEqual([o.produced, o.supplied, o.balance, o.over, o.inProcess], [0, 53760, 0, 53760, 41640]);
  const choose = balanceReport(hashOf({ items: [{ itemKey: "BOX1640", itemName: "א", orders: 1 }, { itemKey: "SLV1640", itemName: "ב", orders: 2 }], keys: [], docs: [], lines: [], children: [], returns: [], loose: [] }, "1640"), [], []);
  assert.deepEqual([choose.last, choose.choices.map((c) => c.itemKey)], [null, ["BOX1640", "SLV1640"]]);
  const none = balanceReport(hashOf({ items: [], keys: [], docs: [], lines: [], children: [], returns: [], loose: [] }, "XX1"), [], []);
  assert.deepEqual([none.last, none.choices], [null, []]);
  // a cancelled order isn't the last order
  const cancelled = balanceReport(hashOf({ ...AGENT_ANSWER, docs: [{ ...DOC, id: 99999, number: 30000, date: "2026-10-30T00:00:00", customerPo: "", cancelled: 1 }, ...AGENT_ANSWER.docs] }), JOBS, [NOTE_M9]);
  assert.equal(cancelled.last!.number, "22392");
});

// ───────────── הסוכן בשרת ─────────────

/** הפונקציה כמו שהיא בסקריפט, מורצת ב־PowerShell */
function runPs(body: string): string {
  const lines = readFileSync("public/hashavshevet/hash-query.ps1", "utf8").split(/\r?\n/);
  const part = (name: string) => {
    const at = lines.findIndex((l) => l.startsWith(`function ${name}`));
    if (at < 0) throw new Error(`no function ${name}`);
    if (lines[at]!.trimEnd().endsWith("}")) return lines[at]!;
    return lines.slice(at, lines.indexOf("}", at) + 1).join("\n");
  };
  const fns = ["ItemNorm", "ItemLike", "Pick-ItemKeys"].map(part).join("\n");
  const script = `[Console]::OutputEncoding = [Text.Encoding]::UTF8\n${fns}\n${body}`;
  return execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")], { encoding: "utf8" }).trim();
}

test("the server script picks the item the request meant: DOT or none, any case or punctuation; a part of a code is a choice, unless it's the only one", { skip: process.platform !== "win32" }, () => {
  const out = runPs(`
$items = @(@{ itemKey = "Dot166067"; alterNum = "" }, @{ itemKey = "BOX1640"; alterNum = "" }, @{ itemKey = "BOX1640-A"; alterNum = "" }, @{ itemKey = "SLV1640"; alterNum = "" }, @{ itemKey = "GL-00012"; alterNum = "DOT 177001" })
foreach ($q in "DOT166067", "166067", "dot 166067", "BOX1640", "box 1640", "1640", "177001", "GL-00012") { "$q=" + ((Pick-ItemKeys $q $items) -join ",") }
"one=" + ((Pick-ItemKeys "1640" @(@{ itemKey = "BOX1640"; alterNum = "" })) -join ",")
foreach ($q in "DOT166067", "166067", "BOX1640", "MY135788C") { "like $q=" + (ItemLike $q) }
`);
  assert.deepEqual(out.split(/\r?\n/), [
    "DOT166067=Dot166067",
    "166067=Dot166067",
    "dot 166067=Dot166067",
    "BOX1640=BOX1640",
    "box 1640=BOX1640",
    "1640=",
    "177001=GL-00012",
    "GL-00012=GL-00012",
    "one=BOX1640",
    "like DOT166067=%166067%",
    "like 166067=%166067%",
    "like BOX1640=%box%1640%",
    "like MY135788C=%my%135788%c%",
  ]);
});

test("the server script: a return comes off what was supplied everywhere; the balance query only reads; the agent's version moved", async () => {
  const ps = readFileSync("public/hashavshevet/hash-query.ps1", "utf8");
  assert.match(ps, /isnull\(sup\.q, 0\) - isnull\(ret\.q, 0\) as supplied/);
  assert.match(ps, /r\.DocumentID in \(\$\(\$Groups\.returns\)\) group by n\.BaseMoveID\) ret on ret\.BaseMoveID = m\.ID/);
  const balance = /"balance" \{[\s\S]*?\n {4}"ledger"/.exec(ps)?.[0] ?? "";
  assert.ok(balance.includes("$ScopeDoc"), "an agent sees only his own");
  assert.doesNotMatch(balance, /\b(insert into|update \w+ set|delete from)\b/i);
  const { HASH_QUERY_VERSION } = await import("@/lib/mes/hash-query.server");
  assert.notEqual(HASH_QUERY_VERSION, "1.5.0", "the live agent has 1.5.0: with the same number it would never download this");
});

// ───────────── מהמסך ועד המסד ─────────────

async function plant(name: string) {
  const { handleHashQuery, useHashStore } = await import("@/lib/mes/hash-query.server");
  useHashStore("memory");
  const uid = `hb-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים', $2, true)`, [uid, `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: name }));
  const { token } = must(await api.createHashToken());
  const call = async (action: string, body: unknown) => {
    const res = await handleHashQuery(new Request(`http://t/api/hash-query/${action}`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) }), action);
    return (await res.json()) as { requests: { id: string; agent: number; params: { kind: string; key: string } }[] };
  };
  /** הסוכן בשרת: לוקח את הבקשה ועונה */
  const answer = async (rows: unknown) => {
    for (let i = 0; i < 60; i++) {
      const next = await call("next", { done: [] });
      if (next.requests.length) {
        for (const r of next.requests) await call("answer", { id: r.id, ok: true, data: rows, ms: 5 });
        return next.requests[0]!;
      }
      await new Promise((res) => setTimeout(res, 50));
    }
    throw new Error("no request reached the agent");
  };
  return { plantId: p.plantId, uid, answer };
}

const askBalance = (key: string) => api.hashAsk({ kind: "balance", params: { key } });

test("end to end: the old job comes through the sync, the note through GOLD FLOW, the order from Hashavshevet — and the screen gets one report", async () => {
  const { plantId, answer } = await plant("מפעל יתרה לאספקה");
  await raw(`insert into legacy_sync (plant_id, token_hash, mode, last_report) values ($1, $2, 'live', '{}') on conflict (plant_id) do nothing`, [plantId, `hb-${plantId}`]);
  await applyBatch(plantId, "live", {
    runId: "hb1",
    first: true,
    last: true,
    users: [{ UserID: "dana" }],
    catalog: [{ CatalogUID: "c1", CatalogID: "Dot166067", Description: "המבורגר גנרי" }],
    pos: [{ POUID: "p-190814", POID: "190814", CatalogID: "Dot166067", RequestedQty: 18500, Status: "InProcess", Created: "2026-09-27T13:09:00", AvailTime: "2026-09-28T11:55:00", UserID: "dana", CustomerName: CUSTOMER, CustomerOrderNumber: "נטלי מייל 23.9", Tags: "PO_Type⇒A‖PO_ITEMS_IN_SHEET⇒6‖PO_ORIGINAL_QTY⇒48700‖", OpenSteps: `${SHIP}‖` } as never],
    route: [
      { POID: "190814", StepID: "נייר", Sequence: 1 },
      { POID: "190814", StepID: "שטאנץ", Sequence: 2 },
      { POID: "190814", StepID: "הדבקה", Sequence: 3 },
      { POID: "190814", StepID: SHIP, Sequence: 4 },
    ],
    steps: [
      { POSUID: "b1", POID: "190814", StepID: "נייר", Status: "Closed", CurrentQty: 0 },
      { POSUID: "b2", POID: "190814", StepID: "שטאנץ", Status: "Closed", CurrentQty: 0 },
      { POSUID: "b3", POID: "190814", StepID: "הדבקה", Status: "Closed", CurrentQty: 0 },
      { POSUID: "b4", POID: "190814", StepID: SHIP, Status: "InProcess", CurrentQty: 86630 },
    ],
    scrap: [
      { POID: "190814", StepID: "שטאנץ", Qty: 2600, Created: "2026-10-21T10:00:00", UserID: "dana" },
      { POID: "190814", StepID: "הדבקה", Qty: 8770, Created: "2026-11-02T11:00:00", UserID: "dana" },
    ],
    transfers: [
      { UID: "x1", POIDt: "190814", StepIDo: "", StepIDt: "שטאנץ", TransferredQty: 18500, Created: "2026-09-28T11:55:00", UserID: "dana" },
      { UID: "x2", POIDt: "190814", StepIDo: "שטאנץ", StepIDt: "הדבקה", TransferredQty: 15900, Created: "2026-10-21T10:09:00", UserID: "dana" },
      { UID: "x3", POIDt: "190814", StepIDo: "הדבקה", StepIDt: SHIP, TransferredQty: 32870, Created: "2026-11-02T11:45:00", UserID: "dana" },
      { UID: "x4", POIDt: "190814", StepIDo: "הדבקה", StepIDt: SHIP, TransferredQty: 53760, Created: "2026-11-02T11:46:00", UserID: "dana" },
    ],
  });
  const wo = (await raw(`select w.id, w.order_id, w.qty, o.per_sheet, w.status from work_orders w join orders o on o.id = w.order_id where w.plant_id = $1 and w.legacy_no = '190814'`, [plantId]))[0] as { id: string; order_id: string; qty: number; per_sheet: number; status: string };
  assert.deepEqual([Number(wo.qty), Number(wo.per_sheet), wo.status], [111000, 6, "released"], "the import made 18,500 sheets into units");
  const note = async (id: string, docNo: string, status: string, qty: number, hashDocId: number | null) => {
    await raw(`insert into deliveries (id, plant_id, doc_no, customer, status, doc_date, hash_doc_id) values ($1, $2, $3, $4, $5, '2026-11-02', $6)`, [id, plantId, docNo, CUSTOMER, status, hashDocId]);
    await raw(`insert into delivery_lines (id, delivery_id, order_id, item_code, description, qty, order_no, job_no) values ($1, $2, $3, 'Dot166067', '', $4, '', '190814')`, [`l${id}`, id, wo.order_id, qty]);
  };
  await note("hb-m9", "26/M00009", "issued", 32870, 98784);
  // copies and what never went out: not counted
  await note("hb-h", "H190814", "shipped", 53760, null);
  await note("hb-x", "26/M00010", "cancelled", 1000, null);
  await note("hb-d", "26/M00011", "draft", 2000, null);

  const asked = askBalance("DOT166067");
  const req = await answer(AGENT_ANSWER);
  assert.deepEqual([req.params.kind, req.params.key, req.agent], ["balance", "DOT166067", 0]);
  const res = must(await asked);
  assert.equal(res.done, true);
  const report = (res as { done: true; data: HashAnswers["balance"] }).data.report!;
  assert.equal((res as { done: true; data: HashAnswers["balance"] }).data.hash, undefined, "the screen gets the report only");
  const o = report.last!;
  assert.deepEqual([o.number, o.produced, o.supplied, o.balance], ["22392", 86630, 86630, 0]);
  assert.deepEqual(o.jobs.map((j) => [j.woNo, j.stations, j.output.how]), [["190814", ["ship"], "agree"]]);
  assert.deepEqual(o.supply.map((s) => s.label), ["83424", "83439", "M00009/26"]);

  // the job card says the same as the report: not "produced 0"
  const card = must(await api.getJobCard(wo.id));
  assert.equal(card.qty.produced, 86630);
  assert.deepEqual(card.stations.map((s) => [s.centerId, s.good, s.scrap]), [["paper", 0, 0], ["die", 15900, 2600], ["glue", 86630, 8770], ["ship", 0, 0]]);
  assert.deepEqual(card.stations.map((s) => s.flag), ["", "", "", ""], "15,900 sheets × 6 = 86,630 + 8,770: nothing to flag");
  // a transfer counts in the unit of the station it left
  const moveOf = (from: string) => card.movements.find((m) => m.stationFrom === from && m.qty)!;
  assert.deepEqual([moveOf("die").qty, moveOf("die").unit], [15900, "sheets"]);
  assert.deepEqual([moveOf("glue").unit], ["units"]);
  assert.equal(card.movements.find((m) => m.qty === 18500)!.unit, "sheets", "from opening: the station it reached");
});

test("the last order isn't an old job that only looks new (2.11, BOX1436: job 140234 of 2025 came out as the last order, 'dated' the day of the import, ahead of order 22408): a part of an old sheet takes the sheet's date, in the sync and on the jobs already imported; an order row with a later date doesn't move the job", async () => {
  const { plantId, answer } = await plant("מפעל תאריכי גיליון");
  await raw(`insert into legacy_sync (plant_id, token_hash, mode, last_report) values ($1, $2, 'live', '{}') on conflict (plant_id) do nothing`, [plantId, `hd-${plantId}`]);
  const sheet = (POID: string, CatalogID: string, Created: string) => ({ POUID: `h-${POID}`, POID, CatalogID, RequestedQty: 1000, Status: "Completed", Created, UserID: "dana", CustomerName: CUSTOMER });
  await applyBatch(plantId, "live", {
    runId: "hd1",
    first: true,
    last: true,
    users: [{ UserID: "dana" }],
    catalog: [
      { CatalogUID: "c1", CatalogID: "BOX1436", Description: "קופסא" },
      { CatalogUID: "c2", CatalogID: "BOX1436C", Description: "גיליון" },
    ],
    pos: [sheet("140234C", "BOX1436C", "2025-03-10T09:00:00")],
    gilion: [
      { POID: "140234C", GilionPOID: "140234C", PoType: "C", MultQty: 2 },
      { POID: "140234", GilionPOID: "140234C", PoType: "E", MultQty: 2, CatalogID: "BOX1436", RequestedQTY: 10000 },
    ],
  } as never);
  const day = async (table: "work_orders" | "orders", where: string) =>
    ((await raw(`select (created_at at time zone 'Asia/Jerusalem')::date::text as d from ${table} where plant_id = $1 and ${where}`, [plantId]))[0] as { d: string }).d;
  const part = async () => [await day("work_orders", "legacy_no = '140234'"), await day("orders", "job_no = '140234'")];
  assert.deepEqual(await part(), ["2025-03-10", "2025-03-10"], "the sync: the sheet's date");

  // the jobs imported before the fix carry the day of the import, and the migration gives them the sheet's
  const imported = "2026-11-01 05:00:00+00";
  const stamp = async () => {
    await raw(`update work_orders set created_at = $2 where plant_id = $1 and legacy_no = '140234'`, [plantId, imported]);
    await raw(`update orders set created_at = $2 where plant_id = $1 and job_no = '140234'`, [plantId, imported]);
  };
  await stamp();
  assert.deepEqual(await part(), ["2026-11-01", "2026-11-01"]);
  await execSql(readFileSync("migrations/0148_legacy_part_dates.sql", "utf8"));
  assert.deepEqual(await part(), ["2025-03-10", "2025-03-10"], "the migration");

  // the report: Hashavshevet's order of 30.09.2026 is the last, also when the order row was left with a later date
  await raw(`update orders set created_at = $2 where plant_id = $1 and job_no = '140234'`, [plantId, imported]);
  const hashDoc = { ...DOC, id: 98500, number: 22408, date: "2026-09-30T00:00:00", customerPo: "תם ווטסאפ 29.9.26" };
  const asked = askBalance("BOX1436");
  await answer({
    items: [{ itemKey: "BOX1436", itemName: "קופסא", alterNum: "", orders: 1, lastDate: "2026-09-30T00:00:00" }],
    keys: [{ key: "BOX1436" }],
    docs: [hashDoc],
    lines: [{ ...LINE, id: 191161, docId: 98500, itemKey: "BOX1436", qty: 10000 }],
    children: [],
    returns: [],
    loose: [],
  });
  const report = (must(await asked) as { done: true; data: HashAnswers["balance"] }).data.report!;
  assert.equal(report.last?.number, "22408");
  assert.deepEqual(report.earlier.map((o) => [o.number, o.date]), [["140234", "2025-03-10"]]);
});

/** פקע מהמערכת הישנה לסנכרון: מסלול נייר, שטאנץ, הדבקה, משלוח. sheets גיליונות × 6 */
const syncJob = (no: string, open: string[], transfers: { from: string; to: string; qty: number }[], scrap: { step: string; qty: number }[] = [], sheets = 18500) => ({
  pos: [{ POUID: `p-${no}`, POID: no, CatalogID: "Dot166067", RequestedQty: sheets, Status: "InProcess", Created: "2026-09-27T13:09:00", AvailTime: "2026-09-28T11:55:00", UserID: "dana", CustomerName: CUSTOMER, CustomerOrderNumber: "מייל 23.9", Tags: "PO_Type⇒A‖PO_ITEMS_IN_SHEET⇒6‖PO_ORIGINAL_QTY⇒48700‖", OpenSteps: `${open.join("‖")}‖` }],
  route: ["נייר", "שטאנץ", "הדבקה", SHIP].map((StepID, i) => ({ POID: no, StepID, Sequence: i + 1 })),
  steps: ["נייר", "שטאנץ", "הדבקה", SHIP].map((StepID, i) => ({ POSUID: `${no}-${i}`, POID: no, StepID, Status: open.includes(StepID) ? "InProcess" : "Closed", CurrentQty: 0 })),
  scrap: scrap.map((s) => ({ POID: no, StepID: s.step, Qty: s.qty, Created: "2026-10-21T10:00:00", UserID: "dana" })),
  transfers: transfers.map((t, i) => ({ UID: `${no}-t${i}`, POIDt: no, StepIDo: t.from, StepIDt: t.to, TransferredQty: t.qty, Created: `2026-11-02T1${i}:00:00`, UserID: "dana" })),
});

test("the warehouse on the delivery screen (owner 2.11): an old job holds what was made, not what it was opened with; notes from Hashavshevet come off through the reconcile, and a job fully out closes", async () => {
  const { plantId } = await plant("מפעל במחסן פקעות ישנות");
  await raw(`insert into legacy_sync (plant_id, token_hash, mode, last_report) values ($1, $2, 'live', '{}') on conflict (plant_id) do nothing`, [plantId, `hbs-${plantId}`]);
  await raw(`insert into customers (id, plant_id, name) values ($1, $2, $3) on conflict (plant_id, name) do nothing`, [crypto.randomUUID(), plantId, CUSTOMER]);
  const job = syncJob;
  const a = job("190814", [SHIP], [{ from: "", to: "שטאנץ", qty: 18500 }, { from: "שטאנץ", to: "הדבקה", qty: 15900 }, { from: "הדבקה", to: SHIP, qty: 32870 }, { from: "הדבקה", to: SHIP, qty: 53760 }], [{ step: "שטאנץ", qty: 2600 }, { step: "הדבקה", qty: 8770 }]);
  // at glue and at shipping at once: only what reached shipping is in the warehouse
  const b = job("190815", ["הדבקה", SHIP], [{ from: "", to: "שטאנץ", qty: 18500 }, { from: "שטאנץ", to: "הדבקה", qty: 15900 }, { from: "הדבקה", to: SHIP, qty: 10000 }], [{ step: "שטאנץ", qty: 2600 }]);
  await applyBatch(plantId, "live", {
    runId: "hbs1",
    first: true,
    last: true,
    users: [{ UserID: "dana" }],
    catalog: [{ CatalogUID: "c9", CatalogID: "Dot166067", Description: "המבורגר גנרי" }],
    pos: [...a.pos, ...b.pos] as never,
    route: [...a.route, ...b.route],
    steps: [...a.steps, ...b.steps],
    scrap: [...a.scrap, ...b.scrap],
    transfers: [...a.transfers, ...b.transfers],
  });
  const waiting = async (no: string) => must(await api.listShipCandidates()).find((c) => c.jobNo === no);
  const orderOf = async (no: string) => ((await raw(`select w.order_id, w.status from work_orders w where w.plant_id = $1 and w.legacy_no = $2`, [plantId, no]))[0] as { order_id: string; status: string });
  assert.equal((await waiting("190814"))?.qty, 86630, "not 111,000");
  assert.equal((await waiting("190815"))?.qty, 10000, "not all it was opened with");
  // a note can't take more than was made
  const order = (await orderOf("190814")).order_id;
  const tooMuch = await api.createDelivery({ lines: [{ orderId: order, qty: 86631 }] } as never);
  assert.equal(tooMuch.ok, false);
  const note = must(await api.createDelivery({ lines: [{ orderId: order, qty: 32870 }] } as never)) as { id: string };
  must(await api.issueDelivery(note.id));
  assert.equal((await waiting("190814"))?.qty, 53760, "86,630 − 32,870: 78,130 until 2.11");
  // what left through Hashavshevet: the reconcile records it, and the job leaves the list
  const closed = must(await api.hashReconcile({ apply: true, rows: [{ job: "190814", cat: "full", qty: 53760, docs: [{ n: "83424", q: 38400, d: "20261026" }, { n: "83439", q: 15360, d: "20261028" }] }] } as never));
  assert.deepEqual([closed.lines[0]!.action, closed.lines[0]!.after.available], ["close", 0]);
  assert.equal(await waiting("190814"), undefined);
  assert.equal((await orderOf("190814")).status, "done");
  // the next sync doesn't bring it back
  await applyBatch(plantId, "live", { runId: "hbs2", first: true, last: true, pos: a.pos as never, route: a.route, steps: a.steps, scrap: a.scrap, transfers: a.transfers });
  assert.equal((await orderOf("190814")).status, "done");
});

test("an old job still at its stations: reports lag, so the screen says what reached shipping, but a late report neither hides the job nor blocks a real note, and the job doesn't close early (190392: 54 of 5,300 reported)", async () => {
  const { plantId } = await plant("מפעל פקעות בתחנות");
  await raw(`insert into legacy_sync (plant_id, token_hash, mode, last_report) values ($1, $2, 'live', '{}') on conflict (plant_id) do nothing`, [plantId, `hbl-${plantId}`]);
  await raw(`insert into customers (id, plant_id, name) values ($1, $2, $3) on conflict (plant_id, name) do nothing`, [crypto.randomUUID(), plantId, CUSTOMER]);
  // 1,000 sheets × 6 = 6,000; 900 sheets left the die = 5,400; only 54 reported into shipping
  const atGlue = syncJob("190392", ["הדבקה", SHIP], [{ from: "", to: "שטאנץ", qty: 1000 }, { from: "שטאנץ", to: "הדבקה", qty: 900 }, { from: "הדבקה", to: SHIP, qty: 54 }], [], 1000);
  // every station closed: 4,700 moved of 5,400 figured stays 4,700, and nothing is "at the stations" any more
  const finished = syncJob("190393", [SHIP], [{ from: "", to: "שטאנץ", qty: 1000 }, { from: "שטאנץ", to: "הדבקה", qty: 900 }, { from: "הדבקה", to: SHIP, qty: 5000 }], [], 1000);
  // a job with nothing reported into shipping yet: listed, and the screen says 0
  const noReport = syncJob("190394", ["הדבקה", SHIP], [{ from: "", to: "שטאנץ", qty: 1000 }, { from: "שטאנץ", to: "הדבקה", qty: 900 }], [], 1000);
  await applyBatch(plantId, "live", {
    runId: "hbl1",
    first: true,
    last: true,
    users: [{ UserID: "dana" }],
    catalog: [{ CatalogUID: "c9", CatalogID: "Dot166067", Description: "המבורגר גנרי" }],
    pos: [...atGlue.pos, ...finished.pos, ...noReport.pos] as never,
    route: [...atGlue.route, ...finished.route, ...noReport.route],
    steps: [...atGlue.steps, ...finished.steps, ...noReport.steps],
    scrap: [],
    transfers: [...atGlue.transfers, ...finished.transfers, ...noReport.transfers],
  });
  const row = async (no: string) => must(await api.listShipCandidates()).find((c) => c.jobNo === no);
  const orderOf = async (no: string) => ((await raw(`select w.order_id, w.status, w.qty from work_orders w where w.plant_id = $1 and w.legacy_no = $2`, [plantId, no]))[0] as { order_id: string; status: string; qty: number });
  const issue = async (no: string, qty: number) => {
    const note = must(await api.createDelivery({ lines: [{ orderId: (await orderOf(no)).order_id, qty }] } as never)) as { id: string };
    must(await api.issueDelivery(note.id));
    return note.id;
  };
  const refused = async (no: string, qty: number) => (await api.createDelivery({ lines: [{ orderId: (await orderOf(no)).order_id, qty }] } as never)).ok === false;
  const both = async (no: string) => {
    const r = await row(no);
    return r ? [r.qty, r.limit] : null;
  };

  assert.deepEqual(await both("190392"), [54, 5400], "54 reached shipping; 5,400 left the die");
  assert.deepEqual(await both("190394"), [0, 5400], "nothing reported yet: the job doesn't vanish");
  assert.deepEqual(await both("190393"), [5000, 5000], "stations closed: 5,000 is all there is, no 'still at the stations'");
  assert.equal(await refused("190393", 5001), true, "a finished job can't give more than it made");

  // the note left before the report came, as in 190814: allowed, and the row stays with the rest
  assert.equal(await refused("190392", 5401), true, "not more than left the die");
  const first = await issue("190392", 700);
  assert.deepEqual(await both("190392"), [0, 4700], "54 − 700 is nothing in the warehouse; 5,400 − 700 can still go");
  const desk = must(await api.getDeliveryDesk(first));
  assert.equal(desk.lines[0]!.availableNow, 4700, "the note's window says what issuing checks");

  // a draft that grew past the limit is stopped when issued, and says both numbers, like the row
  const draft = must(await api.createDelivery({ lines: [{ orderId: (await orderOf("190392")).order_id, qty: 4700 }] } as never)) as { id: string };
  await raw(`update delivery_lines set qty = 4701 where delivery_id = $1`, [draft.id]);
  const stopped = await api.issueDelivery(draft.id);
  assert.equal(stopped.ok, false);
  assert.match((stopped as { error: string }).error, /יש במחסן 0 ועוד עד 4,700 בתחנות יח׳ והתעודה מבקשת 4,701/);
  must(await api.cancelDelivery({ id: draft.id, reason: "" } as never));

  // shipping what was reported doesn't close it: the rest is still at the stations
  await raw(`update deliveries set pod_name = 'חתום.pdf' where id = $1`, [first]);
  must(await api.confirmShipped(first));
  assert.equal((await orderOf("190392")).status, "released");

  // a report that arrives later moves "in the warehouse" and changes nothing about the limit
  const later = syncJob("190392", ["הדבקה", SHIP], [{ from: "", to: "שטאנץ", qty: 1000 }, { from: "שטאנץ", to: "הדבקה", qty: 900 }, { from: "הדבקה", to: SHIP, qty: 54 }, { from: "הדבקה", to: SHIP, qty: 1000 }], [], 1000);
  await applyBatch(plantId, "live", { runId: "hbl2", first: true, last: true, pos: later.pos as never, route: later.route, steps: later.steps, scrap: [], transfers: later.transfers });
  assert.deepEqual(await both("190392"), [354, 4700], "1,054 − 700");

  // Hashavshevet took part of it: what's at the stations covers it, so the job's quantity isn't touched
  const before = Number((await orderOf("190392")).qty);
  const part = must(await api.hashReconcile({ apply: true, rows: [{ job: "190392", cat: "part", qty: 1000, docs: [{ n: "83500", q: 1000, d: "20261027" }] }] } as never));
  assert.equal(part.lines[0]!.raised, false, "a report that lags isn't a shortage");
  assert.equal(Number((await orderOf("190392")).qty), before);
  assert.deepEqual(await both("190392"), [0, 3700]);

  // everything out: the row goes and the job closes
  const last = await issue("190392", 3700);
  await raw(`update deliveries set pod_name = 'חתום.pdf' where id = $1`, [last]);
  must(await api.confirmShipped(last));
  assert.equal(await row("190392"), undefined);
  assert.equal((await orderOf("190392")).status, "done");
});

test("the reconcile on a real old job (188788: 23,000 on record, 45,210 out of 50,000): the job stays waiting with what's really left, and the quantity reaches the order and no further", async () => {
  const { plantId } = await plant("מפעל מחסן חסר ישנה");
  await raw(`insert into legacy_sync (plant_id, token_hash, mode, last_report) values ($1, $2, 'live', '{}') on conflict (plant_id) do nothing`, [plantId, `hbr-${plantId}`]);
  await raw(`insert into customers (id, plant_id, name) values ($1, $2, $3) on conflict (plant_id, name) do nothing`, [crypto.randomUUID(), plantId, CUSTOMER]);
  const job = syncJob("188788", [SHIP], [{ from: "", to: "שטאנץ", qty: 4000 }, { from: "שטאנץ", to: "הדבקה", qty: 3900 }, { from: "הדבקה", to: SHIP, qty: 23000 }], [], 4000);
  await applyBatch(plantId, "live", { runId: "hbr1", first: true, last: true, users: [{ UserID: "dana" }], catalog: [{ CatalogUID: "c9", CatalogID: "Dot166067", Description: "המבורגר גנרי" }], pos: job.pos as never, route: job.route, steps: job.steps, scrap: [], transfers: job.transfers });
  const wo = (await raw(`select w.id, w.order_id, w.qty from work_orders w where w.plant_id = $1 and w.legacy_no = '188788'`, [plantId]))[0] as { id: string; order_id: string; qty: number };
  assert.equal(Number(wo.qty), 24000);
  await raw(`update orders set qty_ordered = 50000 where id = $1`, [wo.order_id]);
  const res = must(await api.hashReconcile({ apply: true, rows: [{ job: "188788", cat: "part", qty: 45210, docs: [{ n: "83207", q: 45210, d: "20261006" }] }] } as never));
  assert.equal(res.lines[0]!.raised, true);
  assert.deepEqual(res.lines[0]!.after, { available: 4790, remaining: 4790 });
  const after = (await raw(`select qty from work_orders where id = $1`, [wo.id]))[0] as { qty: number };
  assert.equal(Number(after.qty), 50000, "24,000 + (50,000 − 24,000): not on top of what was reported");
  const row = must(await api.listShipCandidates()).find((c) => c.jobNo === "188788")!;
  assert.deepEqual([row.qty, row.limit, row.remaining], [4790, 4790, 4790]);
});

test("a transfer undone in the old system is gone there, and goes here too; a batch that doesn't bring transfers touches nothing", async () => {
  const { plantId } = await plant("מפעל העברה שבוטלה");
  await raw(`insert into legacy_sync (plant_id, token_hash, mode, last_report) values ($1, $2, 'live', '{}') on conflict (plant_id) do nothing`, [plantId, `hbu-${plantId}`]);
  const batch = (runId: string, transfers?: object[]) => ({
    runId,
    first: true,
    last: true,
    users: [{ UserID: "dana" }],
    catalog: [{ CatalogUID: "c2", CatalogID: "Dot1", Description: "x" }],
    pos: [{ POUID: "p-55001", POID: "55001", CatalogID: "Dot1", RequestedQty: 1000, Status: "InProcess", Created: "2026-10-01T08:00:00", UserID: "dana", Tags: "PO_Type⇒A‖" } as never],
    route: [{ POID: "55001", StepID: "הדבקה", Sequence: 1 }, { POID: "55001", StepID: SHIP, Sequence: 2 }],
    steps: [{ POSUID: "u1", POID: "55001", StepID: "הדבקה", Status: "InProcess", CurrentQty: 500 }],
    ...(transfers ? { transfers } : {}),
  });
  const two = [
    { UID: "u-a", POIDt: "55001", StepIDo: "הדבקה", StepIDt: SHIP, TransferredQty: 300, Created: "2026-10-02T08:00:00", UserID: "dana" },
    { UID: "u-b", POIDt: "55001", StepIDo: "הדבקה", StepIDt: SHIP, TransferredQty: 200, Created: "2026-10-03T08:00:00", UserID: "dana" },
  ];
  const left = async () => ((await raw(`select m.id from movements m join work_orders w on w.id = m.work_order_id where w.plant_id = $1 and m.id like 'lgt-%' order by m.id`, [plantId])) as { id: string }[]).map((m) => m.id);
  await applyBatch(plantId, "live", batch("u1", two) as never);
  assert.deepEqual(await left(), ["lgt-u-a", "lgt-u-b"]);
  await applyBatch(plantId, "live", batch("u2") as never);
  assert.deepEqual(await left(), ["lgt-u-a", "lgt-u-b"], "no transfers in the batch: we don't know what was deleted");
  await applyBatch(plantId, "live", batch("u3", [two[0]!]) as never);
  assert.deepEqual(await left(), ["lgt-u-a"]);
});

test("a sales agent: only what his customers ordered; a job of another customer isn't shown, and a code not in Hashavshevet can still be a job in GOLD FLOW", async () => {
  const { plantId, uid, answer } = await plant("מפעל סוכן יתרה");
  const add = async (no: string, customer: string, item: string) => {
    const orderId = crypto.randomUUID();
    await raw(`insert into orders (id, plant_id, job_no, order_no, customer, item_code, description, qty_ordered, qty_for_wo, gross_qty, due_date, created_by, spec) values ($1, $2, $3, 'PO', $4, $5, '', 1000, 1000, 1000, '2026-12-01', $6, '{}')`, [orderId, plantId, no, customer, item, uid]);
    const id = crypto.randomUUID();
    await raw(`insert into work_orders (id, plant_id, wo_no, order_id, qty, gross_qty, status, created_by) values ($1, $2, $3, $4, 1000, 1000, 'released', $5)`, [id, plantId, no, orderId, uid]);
    await raw(`insert into route_steps (id, work_order_id, seq, center_id, status) values ($1, $2, 1, 'ship', 'active')`, [`st-${id}`, id]);
  };
  await raw(`insert into customers (id, plant_id, name, hash_agent_no) values ($1, $2, 'שלי בעמ', 8), ($3, $2, 'של אחר בעמ', 9)`, [crypto.randomUUID(), plantId, crypto.randomUUID()]);
  await add("245100", "שלי בעמ", "GL-00077");
  await add("245101", "של אחר בעמ", "GL-00077");
  const empty = { items: [], keys: [], docs: [], lines: [], children: [], returns: [], loose: [] };

  // the owner sees both, the later one is the last
  let asked = askBalance("GL-00077");
  await answer(empty);
  let r = (must(await asked) as { done: true; data: HashAnswers["balance"] }).data.report!;
  assert.deepEqual([r.last?.source, [r.last?.number, ...r.earlier.map((e) => e.number)].sort()], ["gold", ["245100", "245101"]]);

  const agentUid = `hb-a-${crypto.randomUUID().slice(0, 6)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'סוכן', $2, true)`, [agentUid, `${agentUid}@t.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles, hash_agent_no) values ($1, $2, 'סוכן', 'manager', 'sales', 8)`, [agentUid, plantId]);
  asUser(agentUid);
  asked = askBalance("GL-00077");
  const seen = await answer(empty);
  assert.equal(seen.agent, 8, "the scope goes into the query on the server");
  r = (must(await asked) as { done: true; data: HashAnswers["balance"] }).data.report!;
  assert.deepEqual([r.last?.number, r.last?.customer, r.earlier.length], ["245100", "שלי בעמ", 0]);
  assert.equal(r.last?.produced, 1000);
});
