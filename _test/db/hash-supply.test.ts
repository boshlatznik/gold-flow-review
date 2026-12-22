// הוזמן מול סופק ללקוח (בעלים 5.11.2026: "כמות שהוזמנה (ללקוח) מול כמות שסופקה ויתרה לאספקה ... יכול להיות מצב שבו יש הזמנות שנפתחו בחשבשבת וחלקן במערכת החדשה - צריך לוודא את הימצאות כל ההזמנות - ותקינותן").
// המספרים הם של הזמנות אמיתיות (22341, 22411, 21724, 21114 מ־5.11); השמות מומצאים.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { balanceReport, type BalanceJob, type BalanceMove, type GoldNote, type HashBalance } from "@/lib/mes/rules/hash-balance";
import { shapeHashAnswer, type HashAnswers, type HashDoc, type HashLine } from "@/lib/mes/rules/hash-query";
import { jpegsToPdf } from "@/lib/mes/jpeg-pdf";
import { sheetPages, supplyDate, supplyReport, SUPPLY_SHEET, type HashSupply, type SupplyJob, type SupplyReportRow } from "@/lib/mes/rules/hash-supply";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const CUSTOMER = "לקוח לדוגמה בע״מ";
const KEY = "11033";

const doc = (id: number, number: number, date: string, po = `PO${number}`): HashDoc => ({ id, type: 6, typeName: "הזמנה", number, date, due: null, accountKey: KEY, accountName: "לקוח לדוגמה", customerPo: po, reference: null, currency: "₪", total: 0, net: 0, agent: 8, cancelled: false, remarks: "" });
const line = (id: number, docId: number, itemKey: string, qty: number, deliver: string | null = "2026-12-02", o: Partial<HashLine> = {}) => ({ id, docId, line: 1, itemKey, itemName: `שם ${itemKey}`, qty, price: 0, total: 0, details: "", alterNum: "", baseId: 0, due: "2026-11-30", closedQty: 0, deliver, ...o });
const move = (id: number, baseId: number, docId: number, itemKey: string, qty: number, o: Partial<BalanceMove> = {}): BalanceMove => ({ id, baseId, docId, itemKey, qty, type: 4, typeName: "ת.משלוח", number: docId, date: "2026-10-12", cancelled: false, customerPo: "", reference: null, accountKey: KEY, accountName: "לקוח לדוגמה", ...o });
const job = (woNo: string, itemCode: string, ordered: number, o: Partial<SupplyJob> = {}): SupplyJob => ({
  woId: `w${woNo}`,
  woNo,
  legacyNo: woNo,
  orderId: `o${woNo}`,
  customer: CUSTOMER,
  itemCode,
  description: `שם ${itemCode}`,
  orderNo: "",
  orderCode: "",
  orderDate: "2026-09-15",
  ordered,
  status: "released",
  stations: [],
  output: { produced: 0, inProcess: 0, finished: false, how: "none", moved: 0, figured: 0 },
  due: "2026-12-02",
  dueWaiting: false,
  ...o,
});
const note = (id: string, docNo: string, orderId: string, qty: number, o: Partial<GoldNote> = {}): GoldNote => ({ id, docNo, label: docNo, orderId, date: "2026-11-03", qty, status: "issued", hashDocId: null, hashDocNo: 0, ...o });
const hash = (o: Partial<HashSupply>): HashSupply => ({ account: { key: KEY, name: CUSTOMER, city: "", agentName: "" }, full: true, capped: false, docs: [], lines: [], children: [], returns: [], loose: [], ...o });
const rowOf = (rows: SupplyReportRow[], id: number) => {
  const r = rows.find((x) => x.lineId === id);
  assert.ok(r, `line ${id}`);
  return r;
};
const codes = (r: SupplyReportRow) => r.flags.map((f) => f.code);

test("a revised order counts its last document only: earlier ones are not ordered twice, and they don't vanish without a word", () => {
  // 21724: מסמך 90655 נשאר פתוח לנצח על 24,000; 97140 הוא המהדורה שעליה סופק
  const r = supplyReport(
    hash({
      docs: [doc(90655, 21724, "2026-05-17"), doc(97140, 21724, "2026-05-17")],
      lines: [line(170001, 90655, "PAC13003-D8", 24000), line(190387, 97140, "PAC13003-D8", 23280), line(190388, 97140, "PAC13003-D8", 140)],
      children: [move(1, 190387, 500, "PAC13003-D8", 25200)],
    }),
    [],
    [],
  );
  assert.deepEqual(r.rows.map((x) => x.lineId), [190387, 190388]);
  assert.equal(r.rows.reduce((n, x) => n + x.ordered, 0), 23420);
  assert.deepEqual(r.versions, [{ number: 21724, current: 97140, older: [90655] }]);
});

test("the delivery date is the line's ExpireDate: DueDate there is the payment date, and a placeholder is no date", () => {
  assert.equal(supplyDate({ expire: "2026-12-02T00:00:00", due: "2026-11-30T00:00:00" }), "2026-12-02");
  assert.equal(supplyDate({ expire: null, due: "2026-11-30T00:00:00" }), null, "never the payment date");
  assert.equal(supplyDate({ expire: "1990-01-01T00:00:00", due: "2026-11-30T00:00:00" }), null);
  const shaped = shapeHashAnswer(
    { kind: "supply", key: KEY },
    { accounts: { key: KEY, name: CUSTOMER }, scope: { full: 1 }, docs: [{ id: 1, type: 6, number: 22505, date: "2026-10-26T00:00:00", accountKey: KEY }], lines: [{ id: 192752, docId: 1, itemKey: "PAC30001-C2", qty: 2000, expire: "2026-12-02T00:00:00", due: "2026-11-30T00:00:00" }], children: [], returns: [], loose: [] },
    "2026-11-05",
  ) as HashAnswers["supply"];
  assert.equal(shaped.hash!.lines[0]!.deliver, "2026-12-02");
  assert.equal(shaped.hash!.account!.name, CUSTOMER);
  assert.equal(shaped.hash!.full, true);
});

test("a line supplied over its quantity stays over on that line, like the old report: the next line keeps its full balance", () => {
  // 22411: 36 יח׳ מעבר על השורה הראשונה. בדוח הישן שלוש השורות האחרות נשארו 1,000 כל אחת
  const r = supplyReport(
    hash({
      docs: [doc(97660, 22411, "2026-10-04")],
      lines: [line(191336, 97660, "PAC16003-E6", 1000), line(191337, 97660, "PAC16003-E6", 1000), line(191338, 97660, "PAC16003-E6", 1000), line(191339, 97660, "PAC16003-E6", 1000)],
      children: [move(1, 191336, 700, "PAC16003-E6", 1036)],
    }),
    [],
    [],
  );
  const first = rowOf(r.rows, 191336);
  assert.deepEqual([first.supplied, first.balance, first.over], [1036, 0, 36]);
  assert.ok(codes(first).includes("over"));
  assert.deepEqual([191337, 191338, 191339].map((id) => rowOf(r.rows, id).balance), [1000, 1000, 1000]);
});

test("a return comes off, a manual close leaves no balance, and a cancelled note isn't supplied", () => {
  const r = supplyReport(
    hash({
      docs: [doc(1, 100, "2026-01-01")],
      lines: [line(11, 1, "A1", 1000), line(12, 1, "A1", 500, "2026-12-02", { closedQty: 200 })],
      children: [move(21, 11, 70, "A1", 800), move(22, 11, 71, "A1", 100, { cancelled: true }), move(23, 12, 72, "A1", 300)],
      returns: [move(31, 21, 80, "A1", 50, { type: 5 })],
    }),
    [],
    [],
  );
  assert.deepEqual([rowOf(r.rows, 11).supplied, rowOf(r.rows, 11).balance], [750, 250]);
  assert.deepEqual([rowOf(r.rows, 12).supplied, rowOf(r.rows, 12).closed, rowOf(r.rows, 12).balance], [300, 200, 0]);
});

test("a GOLD FLOW note that reached Hashavshevet with no link counts once, on the line of its job, not on the oldest one", () => {
  // שלוש שורות של אותו פריט, לכל אחת פקע. התעודה על הפקע של השורה השלישית, ובחשבשבת היא בלי קישור
  const jobs = [job("190437", "PAC11002-A1", 2000), job("190438", "PAC11002-A1", 2000), job("190439", "PAC11002-A1", 2000)];
  const r = supplyReport(
    hash({
      docs: [doc(97154, 22341, "2026-09-15")],
      lines: [line(190437, 97154, "PAC11002-A1", 2000), line(190438, 97154, "PAC11002-A1", 2000), line(190439, 97154, "PAC11002-A1", 2000)],
      loose: [move(1, 0, 98800, "PAC11002-A1", 1500, { number: 2600012 })],
    }),
    jobs,
    [note("n1", "26/M00012", "o190439", 1500, { hashDocId: 98800, hashDocNo: 2600012 })],
  );
  assert.deepEqual(r.rows.map((x) => [x.lineId, x.supplied, x.balance]), [[190437, 0, 2000], [190438, 0, 2000], [190439, 1500, 500]]);
  assert.deepEqual(rowOf(r.rows, 190439).notes, ["26/M00012"]);
  assert.deepEqual(codes(rowOf(r.rows, 190439)), []);
});

test("one note over two jobs of one item counts each job's own quantity, on both reports", () => {
  const docs = [doc(1, 100, "2026-09-01")];
  const lines = [line(11, 1, "A1", 1000), line(12, 1, "A1", 1000)];
  const loose = [move(1, 0, 900, "A1", 600, { number: 2600020 }), move(2, 0, 900, "A1", 400, { number: 2600020 })];
  const notes = [note("n1", "26/M00020", "o11", 600, { hashDocId: 900, hashDocNo: 2600020 }), note("n1", "26/M00020", "o12", 400, { hashDocId: 900, hashDocNo: 2600020 })];
  const r = supplyReport(hash({ docs, lines, loose }), [job("11", "A1", 1000), job("12", "A1", 1000)], notes);
  assert.deepEqual(r.rows.map((x) => x.supplied), [600, 400]);
  const balance: HashBalance = { asked: "A1", itemKeys: ["A1"], candidates: [], docs, lines, children: [], returns: [], loose };
  const jobs: BalanceJob[] = [job("11", "A1", 1000), job("12", "A1", 1000)];
  assert.equal(balanceReport(balance, jobs, notes).last!.supplied, 1000, "the note was counted twice: 1,000 + 1,000");
});

test("a note with no link and no job goes to the first line with room, and says it was matched by customer and item", () => {
  const r = supplyReport(
    hash({
      docs: [doc(1, 100, "2026-09-01")],
      lines: [line(11, 1, "A1", 1000, "2026-12-01"), line(12, 1, "A1", 1000, "2026-11-01")],
      loose: [move(1, 0, 900, "A1", 300, { date: "2026-10-01" })],
    }),
    [],
    [],
  );
  assert.deepEqual([rowOf(r.rows, 12).supplied, rowOf(r.rows, 11).supplied], [300, 0], "the nearer delivery date first");
  assert.ok(codes(rowOf(r.rows, 12)).includes("unlinked"));
});

test("an order in GOLD FLOW alone is in the report, once: same customer order as in Hashavshevet means the same order", () => {
  const r = supplyReport(
    hash({ docs: [doc(1, 100, "2026-09-01", "PO-77")], lines: [line(11, 1, "A1", 1000)] }),
    [
      job("1003310", "A1", 1000, { legacyNo: "", orderNo: "PO 77", orderId: "same-po" }),
      job("1003311", "B2", 700, { legacyNo: "", orderNo: "PO-78", orderId: "only-here", orderCode: "GL-1", due: "2026-12-20" }),
    ],
    [note("n1", "26/M00030", "only-here", 200)],
  );
  assert.equal(r.rows.length, 2);
  assert.deepEqual(rowOf(r.rows, 11).jobs.map((j) => j.no), ["1003310"]);
  const gold = r.rows.find((x) => x.source === "gold")!;
  assert.deepEqual([gold.number, gold.itemKey, gold.ordered, gold.supplied, gold.balance, gold.deliver], ["GL-1", "B2", 700, 200, 500, "2026-12-20"]);
  assert.ok(codes(gold).includes("gold-only"));
  assert.ok(codes(gold).includes("gold-note"), "this note isn't in Hashavshevet yet");
});

test("what doesn't match is marked on the row: no job, another quantity, another date, another item, a cancelled job, a finished job with a balance", () => {
  const r = supplyReport(
    hash({
      docs: [doc(1, 100, "2026-09-01")],
      lines: [line(11, 1, "A1", 1000), line(12, 1, "A1", 1000), line(13, 1, "A1", 1000, "2026-12-02"), line(14, 1, "C3", 1000), line(15, 1, "A1", 1000), line(16, 1, "A1", 1000), line(17, 1, "A1", 1000)],
      children: [move(1, 17, 90, "A1", 1000)],
    }),
    [
      job("12", "A1", 900),
      job("13", "A1", 1000, { due: "2026-12-20" }),
      job("14", "D4", 1000),
      job("15", "A1", 1000, { status: "cancelled" }),
      job("16", "A1", 1000, { status: "done" }),
      job("17", "A1", 1000, { status: "done" }),
    ],
    [],
  );
  assert.deepEqual(codes(rowOf(r.rows, 11)), ["no-job"]);
  assert.deepEqual(codes(rowOf(r.rows, 12)), ["qty"]);
  assert.deepEqual(codes(rowOf(r.rows, 13)), ["date"]);
  assert.deepEqual(codes(rowOf(r.rows, 14)), ["item"]);
  assert.deepEqual(codes(rowOf(r.rows, 15)), ["job-cancelled"]);
  assert.deepEqual(codes(rowOf(r.rows, 16)), ["job-done"]);
  assert.deepEqual(codes(rowOf(r.rows, 17)), [], "done and supplied: nothing to say");
  assert.equal(r.flags.find((f) => f.code === "no-job")?.count, 1);
  // שורה שנסגרה ואין לה פקע היא היסטוריה: לא מזהירים עליה
  const closed = supplyReport(hash({ docs: [doc(1, 100, "2026-09-01")], lines: [line(11, 1, "A1", 1000)], children: [move(1, 11, 90, "A1", 1000)] }), [], []);
  assert.deepEqual(codes(closed.rows[0]!), []);
});

test("a job on an earlier document of the order lands on the line with the same quantity; an item only there still shows, marked", () => {
  // 21114: הפקעות על המסמך הראשון, ההזמנה התעדכנה אחרי זה
  const r = supplyReport(
    hash({
      docs: [doc(85717, 21114, "2026-01-14"), doc(90087, 21114, "2026-01-14")],
      lines: [line(168186, 85717, "PAC19001-D6", 1500), line(168187, 85717, "PAC19001-D6", 2000), line(168200, 85717, "OLD9", 300), line(177153, 90087, "PAC19001-D6", 1500), line(177157, 90087, "PAC19001-D6", 2000)],
    }),
    [job("168186", "PAC19001-D6", 1500, { status: "done" }), job("168187", "PAC19001-D6", 2000, { status: "done" }), job("168200", "OLD9", 300)],
    [],
  );
  assert.deepEqual(rowOf(r.rows, 177153).jobs.map((j) => j.no), ["168186"]);
  assert.deepEqual(rowOf(r.rows, 177157).jobs.map((j) => j.no), ["168187"]);
  assert.deepEqual(codes(rowOf(r.rows, 177153)), ["job-done"]);
  const old = rowOf(r.rows, 168200);
  assert.ok(codes(old).includes("older-doc"));
  assert.deepEqual(old.jobs.map((j) => j.no), ["168200"]);
  // נראה על 21114 האמיתית: פקע של 2,500 לפני פקע של 1,500. השורה של 1,500 שמורה לפקע באותה כמות, ואין כאן "כמות שונה"
  const split = supplyReport(
    hash({
      docs: [doc(85717, 21114, "2026-01-14"), doc(90087, 21114, "2026-01-14")],
      lines: [line(168190, 85717, "D6", 2500), line(168186, 85717, "D6", 1500), line(177153, 90087, "D6", 1500), line(177159, 90087, "D6", 1400)],
    }),
    [job("168190", "D6", 2500), job("168186", "D6", 1500)],
    [],
  );
  assert.deepEqual(rowOf(split.rows, 177153).jobs.map((j) => j.no), ["168186"]);
  assert.deepEqual(rowOf(split.rows, 177159).jobs.map((j) => j.no), ["168190"]);
  assert.deepEqual(split.rows.flatMap(codes), []);
});

test("an agent who isn't on the customer's card gets no orders from GOLD FLOW alone", () => {
  const r = supplyReport(hash({ full: false, docs: [doc(1, 100, "2026-09-01")], lines: [line(11, 1, "A1", 1000)] }), [job("11", "A1", 1000), job("1003311", "B2", 700, { legacyNo: "", orderId: "only-here" })], []);
  assert.deepEqual(r.rows.map((x) => x.lineId), [11]);
});

test("printed sideways (owner 5.11: \"שיודפס לרוחב ... נראה צפוף כרגע\"): the columns fill a landscape A4, and no page takes more rows than it can hold", () => {
  const room = 297 - 16;
  assert.equal(SUPPLY_SHEET.head.length, SUPPLY_SHEET.widths.length);
  assert.equal(SUPPLY_SHEET.widths.reduce((n, w) => n + w, 0), room);
  const heights = Array.from({ length: 90 }, (_, i) => (i % 3 ? 26 : 60));
  const pages = sheetPages(heights, 500, 600, 30);
  assert.deepEqual(pages.flat(), heights.map((_, i) => i), "every row once, in order");
  pages.forEach((p, i) => assert.ok(p.reduce((n, r) => n + heights[r]!, 0) <= (i ? 600 : 500), `page ${i + 1} fits`));
  // שורת הסיכום לא נכנסת בדף האחרון: דף משלה, ולא שורה שנחתכת
  assert.deepEqual(sheetPages([26, 26], 52, 600, 30), [[0, 1], []]);
  // שורה גבוהה מהדף לא תוקעת את החלוקה
  assert.deepEqual(sheetPages([60, 26], 10, 10, 0), [[0], [1]]);
  assert.deepEqual(sheetPages([], 500, 600, 30), [[]]);
});

test("the PDF has a landscape page when asked; everything else stays portrait", () => {
  // כותרת JPEG מינימלית: גובה 1240, רוחב 1754 (A4 לרוחב ב־150dpi)
  const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x04, 0xd8, 0x06, 0xda, 0x03, 0x01, 0x11, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
  const text = (b: Uint8Array) => new TextDecoder("latin1").decode(b);
  const wide = text(jpegsToPdf([jpeg], { landscape: true }));
  assert.match(wide, /MediaBox \[0 0 841\.89 595\.28\]/);
  assert.match(wide, /q 841\.89 0 0 595\.\d+ 0\.00 0\.\d+ cm/, "the picture fills the page's width");
  assert.match(text(jpegsToPdf([jpeg])), /MediaBox \[0 0 595\.28 841\.89\]/);
});

test("the agent's query only reads, in the agent's scope, and its version moved", async () => {
  const ps = readFileSync("public/hashavshevet/hash-query.ps1", "utf8");
  const block = /"supply" \{[\s\S]*?\n {4}"balance"/.exec(ps)?.[0] ?? "";
  assert.ok(block.includes("$ScopeAcc"), "an agent sees only his own");
  assert.ok(block.includes("m.ExpireDate as expire"));
  assert.ok(block.includes("@full = 1 or s.Agent = @agent"));
  assert.doesNotMatch(block, /\b(insert into|update \w+ set|delete from)\b/i);
  const { HASH_QUERY_VERSION } = await import("@/lib/mes/hash-query.server");
  assert.notEqual(HASH_QUERY_VERSION, "1.10.0", "the live agent has 1.10.0: with the same number it would never download this");
});

test("end to end: the job from GOLD FLOW, the note from GOLD FLOW and the order from Hashavshevet come together, and the screen gets the report only", async () => {
  const { handleHashQuery, useHashStore } = await import("@/lib/mes/hash-query.server");
  useHashStore("memory");
  const uid = `hs-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים', $2, true)`, [uid, `${uid}@t.test`]);
  asUser(uid);
  const { plantId } = must(await api.bootstrap({ plantName: "מפעל הוזמן מול סופק" }));
  const { token } = must(await api.createHashToken());
  const call = async (action: string, body: unknown) => {
    const res = await handleHashQuery(new Request(`http://t/api/hash-query/${action}`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) }), action);
    return (await res.json()) as { requests: { id: string; agent: number; params: { kind: string; key: string } }[] };
  };
  const addJob = async (no: string, legacy: string, customer: string, item: string, qtyOrdered: number) => {
    await raw(
      `insert into orders (id, plant_id, job_no, order_no, customer, item_code, description, qty_ordered, qty_for_wo, gross_qty, due_date, created_by) values ($1, $2, $3, $4, $5, $6, $7, $8, $8, $8, '2026-12-20', $9)`,
      [`o-${no}`, plantId, no, `PO-${no}`, customer, item, `שם ${item}`, qtyOrdered, uid],
    );
    await raw(`insert into work_orders (id, plant_id, wo_no, order_id, qty, gross_qty, status, created_by, legacy_no) values ($1, $2, $3, $4, $5, $5, 'released', $6, $7)`, [`w-${no}`, plantId, no, `o-${no}`, qtyOrdered, uid, legacy]);
  };
  await addJob("190440", "190440", "שם אחר במערכת הישנה", "PAC19001-D6", 3000);
  await addJob("1003400", "", CUSTOMER, "NEW-1", 700);
  await addJob("1003401", "", "לקוח אחר", "NEW-2", 900);
  await raw(`insert into deliveries (id, plant_id, doc_no, customer, status, doc_date, hash_doc_id) values ('hs-m', $1, '26/M00040', $2, 'issued', '2026-11-03', null)`, [plantId, CUSTOMER]);
  await raw(`insert into delivery_lines (id, delivery_id, order_id, item_code, description, qty, order_no, job_no) values ('hs-ml', 'hs-m', 'o-1003400', 'NEW-1', '', 200, '', '1003400')`);

  const asked = api.hashAsk({ kind: "supply", params: { key: KEY } });
  let req: { id: string; agent: number; params: { kind: string; key: string } } | undefined;
  for (let i = 0; i < 60 && !req; i++) {
    req = (await call("next", { done: [] })).requests[0];
    if (!req) await new Promise((r) => setTimeout(r, 50));
  }
  assert.deepEqual([req!.params.kind, req!.params.key, req!.agent], ["supply", KEY, 0]);
  await call("answer", {
    id: req!.id,
    ok: true,
    ms: 5,
    data: {
      accounts: { key: KEY, name: CUSTOMER, city: "נתב״ג", agentName: "" },
      scope: { full: 1 },
      docs: [{ id: 97154, type: 6, typeName: "הזמנה", number: 22341, date: "2026-09-15T00:00:00", accountKey: KEY, accountName: CUSTOMER, customerPo: "UDO2602050" }],
      lines: [
        { id: 190440, docId: 97154, itemKey: "PAC19001-D6", itemName: "PACK", qty: 3000, expire: "2026-12-02T00:00:00", due: "2026-10-31T00:00:00" },
        { id: 190441, docId: 97154, itemKey: "PAC19001-D6", itemName: "PACK", qty: 3000, expire: "2026-12-02T00:00:00", due: "2026-10-31T00:00:00" },
      ],
      children: [{ id: 5, baseId: 190440, docId: 700, itemKey: "PAC19001-D6", qty: 3360, type: 4, typeName: "ת.משלוח", number: 83284, date: "2026-10-12T00:00:00", accountKey: KEY, accountName: CUSTOMER }],
      returns: [],
      loose: [],
    },
  });
  const res = must(await asked);
  assert.equal(res.done, true);
  const data = (res as { done: true; data: HashAnswers["supply"] }).data;
  assert.equal(data.hash, undefined, "the screen gets the report only");
  const rows = data.report!.rows;
  assert.deepEqual(rows.map((r) => [r.source, r.itemKey, r.ordered, r.supplied, r.balance, r.jobs.map((j) => j.no).join()]), [
    ["both", "PAC19001-D6", 3000, 3360, 0, "190440"],
    ["hash", "PAC19001-D6", 3000, 0, 3000, ""],
    ["gold", "NEW-1", 700, 200, 500, "1003400"],
  ]);
  assert.equal(rows.some((r) => r.itemKey === "NEW-2"), false, "another customer's order isn't here");
  assert.equal(plantId.length > 0, true);
});
