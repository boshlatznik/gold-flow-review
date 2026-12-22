// מה שנכנס להזמנה כך שיעבור לחשבשבת (CTO 24.11.2026, תוכנית C). הגבולות מ־rules/hash-limits — אותו מקור של הקובץ והבדיקה לפני השליחה.
// hard: המסך צובע והשרת דוחה באותה הודעה (rules/order-hash, order-missing); רק טקסט חדש או שהשתנה — לעולם לא בדיעבד. soft: הערה, השמירה עוברת.
// מ־25.11 (CTO, rules/order-hash-checks): שורה בלי מק״ט, תיאור מעל 100 ומחיר שלא נכנס לשורה 24 — הבדיקות של פתיחת ההזמנה (orderHashRefusal,
// והחלון בשמירה), לא של C: לכל בעיה הודעה אחת. C נשאר עם מה שהן לא רואות: מק״ט ארוך או בתווים שאין בקובץ, מספר הזמנת לקוח מעל 50.
// בטיוטת התעודה: מה ייעצר, מה יתוקן בשליחה, ואיזה חשבון / כרטיס פריט ייפתחו בחשבשבת (readDelivery → hashPreview).
import assert from "node:assert/strict";
import { test } from "node:test";
import { asUser, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as quotes from "@/lib/mes/quote-api";
import { emptyQuote, type QuoteInput } from "@/lib/mes/quote";
import { createPallet } from "@/lib/mes/pallet-api";
import { israelYmd } from "@/lib/mes/rules/dates";
import { HESHIN, IMOVEIN, fileLength } from "@/lib/mes/rules/hash-limits";
import { customerHashNotes, detailsHashNote, firstHard, lineHashIssues, orderNoFromRef, orderNoIssue, splitAtLimit } from "@/lib/mes/rules/order-hash";
import { orderMissing } from "@/lib/mes/rules/order-missing";
import { blockReasons, orderLineHashChecks } from "@/lib/mes/rules/order-hash-checks";
import { itemCodeProblem, itemNameProblem } from "@/lib/mes/rules/items";
import { connectHash } from "./die-helper.ts";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
function fails<T>(r: R<T>, pattern: RegExp) {
  assert.equal(r.ok, false, `expected a refusal matching ${pattern}`);
  if (!r.ok) assert.match(r.error, pattern);
}

const LONG_DESC = `${"מארז קרטון גלי עם הדפסה ".repeat(4)}ופויל זהב`; // 105
const LONG_CODE = "BOX-1635-A-WHITE-2026X"; // 22

test("rules: a line's details over 20 characters (Hashavshevet line \"פרטים\", row 71) is flagged at order opening as a note that shows what is kept; 20 or less, or untouched, says nothing (the owner 14.12)", () => {
  const note = detailsHashNote("אלמוכתר\nAKK153278 מכסה");
  assert.ok(note, "22 characters are over the field");
  assert.equal(note.field, "details");
  assert.equal(note.hard, false, "a note: the job, the note and the stations keep the full text");
  assert.match(note.text, /^פרטים: בחשבשבת עד 20 תווים \(עכשיו 22\) — יישמר: אלמוכתר AKK153278$/);
  assert.equal(detailsHashNote("AKK153278 סאריא"), null);
  assert.equal(detailsHashNote("12345678901234567890"), null, "exactly 20 fits");
  const line = { itemCode: "BOX10012", description: "גליונות", unitPrice: "1", qty: 2500 };
  const issues = lineHashIssues({ ...line, details: "אלמוכתר / AKK153278 מכסה" }, { label: "שורה 1" });
  assert.deepEqual(issues.map((i) => [i.field, i.hard]), [["details", false]]);
  assert.match(issues[0]!.text, /^שורה 1: פרטים: בחשבשבת עד 20 תווים/);
  assert.equal(firstHard(issues), "", "never blocks the save");
  assert.deepEqual(lineHashIssues({ ...line, details: "אלמוכתר / AKK153278 מכסה" }, { changed: { details: false } }), [], "an old line whose details were not touched is not checked");
  assert.deepEqual(lineHashIssues(line), [], "no details given: not checked");
  assert.equal(IMOVEIN.lineDetails.len, 20);
});

test("rules: what can't go to Hashavshevet is hard (a code too long or with characters the file can't hold; a missing code, a description over 100 and a price over the field are the 25.11 order checks'); the rest is a note", () => {
  assert.ok(fileLength(LONG_DESC) > IMOVEIN.itemName.len);
  const issues = (line: Partial<{ itemCode: string; description: string; unitPrice: string; qty: number }>, foreign = false) =>
    lineHashIssues({ itemCode: "A100", description: "קופסה", unitPrice: "2.5", qty: 100, ...line }, { foreign, label: "שורה 1" });
  assert.deepEqual(issues({}), []);
  assert.match(firstHard(issues({ itemCode: LONG_CODE })), /^שורה 1: מק״ט עד 20 תווים בחשבשבת \(עכשיו 22\)/);
  assert.match(firstHard(issues({ itemCode: "BOX😀1" })), /במק״ט יש תווים שאין בחשבשבת: 😀/);
  // no code (also the stored "—"), a description over 100, a price over row 24: one message, the order checks' of 25.11 — not this one
  const checks = (line: Partial<{ itemCode: string; description: string; unitPrice: string }>, foreign = false) =>
    blockReasons(orderLineHashChecks({ itemCode: "A100", description: "קופסה", unitPrice: "2.5", ...line }, foreign)).join("; ");
  for (const [line, why] of [
    [{ itemCode: "" }, /חסר מק״ט/],
    [{ itemCode: "—" }, /חסר מק״ט/],
    [{ description: LONG_DESC }, /תיאור ארוך מ־100 תווים \(105\)/],
    [{ unitPrice: "1000000" }, /המחיר 1000000 גדול משדה המחיר בחשבשבת/],
  ] as const) {
    assert.equal(firstHard(issues(line)), "", JSON.stringify(line));
    assert.match(checks(line), why);
  }
  assert.equal(checks({ unitPrice: "12.123456789" }, true), "", "an export note goes at 0 (main 25.11): its price is not checked");
  assert.equal(checks({ unitPrice: "0.0875" }), "", "row 24 holds 0.0875 whole since 25.11: no longer rounded to 3 digits");
  // soft: a note, the save goes through
  const soft = [...issues({ description: "קופסה ™ 😀" }), ...issues({ unitPrice: "0.0875", qty: 1000 }), ...issues({ qty: 1_500_000 })];
  assert.ok(soft.length === 2 && soft.every((i) => !i.hard), JSON.stringify(soft));
  assert.match(soft.map((i) => i.text).join(" | "), /😀 לא עובר לחשבשבת/);
  assert.doesNotMatch(soft.map((i) => i.text).join(" | "), /™/, "™ is in Windows-1255");
  assert.match(soft.map((i) => i.text).join(" | "), /תפוצל ל־2 שורות/);
  // an existing line: only what changed is checked — never retroactive
  const was = { itemCode: LONG_CODE, description: LONG_DESC, unitPrice: "1000000", qty: 100 };
  assert.deepEqual(lineHashIssues(was, { changed: { itemCode: false, description: false, unitPrice: false } }), []);
  assert.match(firstHard(lineHashIssues(was, { changed: { itemCode: true } })), /מק״ט עד 20/);
  // the customer order number (row 45) and the customer's own fields
  assert.equal(orderNoIssue("x".repeat(50)), null);
  assert.match(orderNoIssue("x".repeat(51))!.text, /מספר הזמנת הלקוח עד 50 תווים בחשבשבת \(עכשיו 51\)/);
  const notes = customerHashNotes({ name: "ש".repeat(60), city: "קריית שמונה והסביבה הקרובה", phone: "03-1234567" });
  assert.deepEqual(notes.map((n) => [n.field, n.hard]), [["customer", false], ["city", false]]);
  assert.equal(HESHIN.city.len, 20);
});

test("rules: the word cut keeps the text as typed; the default order number from an instruction is at most 50 at a word", () => {
  const { keep, rest } = splitAtLimit(LONG_DESC, IMOVEIN.itemName.len);
  assert.ok(fileLength(keep) <= 100 && keep.length > 80, keep);
  assert.equal(`${keep} ${rest}`, LONG_DESC, "nothing lost, nothing changed");
  assert.doesNotMatch(keep, /\s$/);
  assert.deepEqual(splitAtLimit("קצר", 100), { keep: "קצר", rest: "" });
  assert.deepEqual(splitAtLimit("ABCDEFGHIJ", 4), { keep: "ABCD", rest: "EFGHIJ" }, "one long word: cut by character");
  assert.equal(splitAtLimit("שָׁלוֹם", 5).rest, "", "niqqud is not counted, as in the file");
  const ref = "דנה מהרכש ביקשה במייל מיום שלישי 5000 קופסאות לבנות במידה 20×30 עם הדפסה בצבע אחד ומשלוח עד סוף החודש";
  const no = orderNoFromRef(ref);
  assert.ok(fileLength(no) <= 50 && ref.startsWith(no) && ref[no.length] === " ", no);
  assert.equal(orderNoFromRef("  הוראה\nקצרה  "), "הוראה קצרה");
});

test("rules: an item code typed by hand is at most 20 characters in Windows-1255 (was 40); a description at most 100", () => {
  assert.equal(itemCodeProblem("A".repeat(20)), "");
  assert.match(itemCodeProblem("A".repeat(21)), /מק״ט עד 20 תווים/);
  assert.match(itemCodeProblem("BOX😀"), /תווים שאין בחשבשבת/);
  assert.equal(itemCodeProblem("—"), "חסר מק״ט");
  assert.equal(itemNameProblem("א".repeat(100)), "");
  assert.match(itemNameProblem("א".repeat(101)), /תיאור עד 100 תווים \(חשבשבת; עכשיו 101\)/);
});

test("the order form paints the same field and shows the same first message the server gives", () => {
  const head = { customer: "לקוח", orderNo: "PO-1", orderSource: "הזמנת רכש", sourceRef: "", dueDate: "2027-01-10", foreign: false };
  const line = { key: "1", itemCode: "A100", description: "קופסה", qty: "100", unitPrice: "2.5" };
  assert.equal(orderMissing(head, [line]).first, "");
  const longCode = orderMissing(head, [line, { ...line, key: "2", itemCode: LONG_CODE }]);
  assert.deepEqual(longCode.lines, { "2": ["itemCode"] });
  assert.match(longCode.first, /^שורה 2: מק״ט עד 20/);
  // no code, a description over 100, a price over the field: the Hashavshevet window at save asks about them and offers the fix (25.11), not the form
  const window = orderMissing(head, [line, { ...line, key: "2", itemCode: "" }, { ...line, key: "3", description: LONG_DESC, unitPrice: "1000000" }]);
  assert.deepEqual([window.lines, window.first], [{}, ""]);
  const badNo = orderMissing({ ...head, orderNo: "x".repeat(51) }, [line]);
  assert.deepEqual(badNo.head, ["orderNo"]);
  assert.match(badNo.first, /מספר הזמנת הלקוח עד 50/);
  // an instruction used as the number is cut, never refused
  assert.equal(orderMissing({ ...head, orderNo: "", orderSource: "הוראה במייל", sourceRef: "א ".repeat(80) }, [line]).first, "");
  // a line with no quantity is not checked (it is not sent), as on the server
  assert.equal(orderMissing(head, [line, { ...line, key: "3", itemCode: LONG_CODE, qty: "" }]).first, "");
});

// ───────── השרת: אותן הודעות, בכל מסלול ─────────

const CUSTOMER = "לקוח גבולות בע״מ";
let seq = 0;

async function plant() {
  const uid = `oh-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל גבולות" }));
  return { uid, plantId: p.plantId };
}

type Line = { itemCode: string; description?: string; qty: number; unitPrice?: string };
const orderInput = (lines: Line[], extra: Record<string, unknown> = {}) => ({
  customer: CUSTOMER,
  orderNo: `PH-${++seq}-${crypto.randomUUID().slice(0, 6)}`,
  dueDate: "2027-01-10",
  orderSource: "הזמנת רכש",
  sourceRef: "",
  spec: {},
  lines: lines.map((l) => ({ due: "", details: "", unitPrice: "2", description: `תיאור ${l.itemCode}`, ...l })),
  ...extra,
});

test("opening an order: the server refuses what can't go to Hashavshevet — C's checks with the screen's message, the 25.11 order checks with theirs — and soft fields still save", async () => {
  await plant();
  const screen = (input: ReturnType<typeof orderInput>) =>
    orderMissing({ customer: input.customer, orderNo: input.orderNo, orderSource: input.orderSource, sourceRef: input.sourceRef, dueDate: input.dueDate, foreign: false }, input.lines.map((l, i) => ({ key: String(i), ...l }))).first;
  for (const bad of [orderInput([{ itemCode: LONG_CODE, qty: 10 }]), orderInput([{ itemCode: "A4", qty: 10 }], { orderNo: "PO-".padEnd(60, "7") })]) {
    const message = screen(bad);
    assert.ok(message, JSON.stringify(bad.lines));
    const res = await api.createPurchaseOrder(bad as never);
    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.error, message, "the same text on the screen and from the server");
  }
  // the 25.11 order checks (CTO, order-hash-checks): the server refuses with their text; on the screen the window at save asks, not the form
  for (const [bad, why] of [
    [orderInput([{ itemCode: "A1", qty: 10 }, { itemCode: "", description: "קופסה בלי מק״ט", qty: 10 }]), /^ההזמנה לא נשמרה — לא תעבור לחשבשבת כמו שהיא\. שורה 2: חסר מק״ט/],
    [orderInput([{ itemCode: "A2", description: LONG_DESC, qty: 10 }]), /שורה 1 \(A2\): תיאור ארוך מ־100 תווים \(105\)/],
    [orderInput([{ itemCode: "A3", qty: 10, unitPrice: "1000000" }]), /שורה 1 \(A3\): המחיר 1000000 גדול משדה המחיר בחשבשבת/],
  ] as const) {
    assert.equal(screen(bad), "", JSON.stringify(bad.lines));
    fails(await api.createPurchaseOrder(bad as never), why);
  }
  // soft: a long customer name, contact and city — saved in full (the driver, the map and the mail need them)
  const longName = `${CUSTOMER} — סניף הצפון והגליל המערבי`;
  const ok = orderInput([{ itemCode: "A5", qty: 10, description: "קופסה ™" }], { customer: longName, contact: "א".repeat(60), city: "קריית שמונה והסביבה הקרובה" });
  const made = must(await api.createPurchaseOrder(ok as never));
  assert.ok(made.orderCode);
  const card = ((await raw(`select name, city from customers where name = $1`, [longName])) as { name: string; city: string }[])[0]!;
  assert.equal(card.city, "קריית שמונה והסביבה הקרובה");
  // an instruction with no number: the number is the instruction's start, at most 50 at a word
  const instruction = "דנה מהרכש ביקשה במייל מיום שלישי 5000 קופסאות לבנות במידה 20×30 עם הדפסה בצבע אחד";
  const fromMail = must(await api.createPurchaseOrder(orderInput([{ itemCode: "A6", qty: 10 }], { orderNo: "", orderSource: "הוראה במייל", sourceRef: instruction }) as never));
  const no = ((await raw(`select order_no from orders where order_code = $1 limit 1`, [fromMail.orderCode])) as { order_no: string }[])[0]!.order_no;
  assert.equal(no, orderNoFromRef(instruction));
  assert.ok(fileLength(no) <= 50 && instruction.startsWith(no));
});

test("the one-line manual order refuses the same way", async () => {
  await plant();
  const base = { jobNo: String(800000 + Math.floor(Math.random() * 90000)), orderNo: "PO-M1", customer: CUSTOMER, itemCode: "M1", description: "ידני", qty: 100, dueDate: "2027-02-01" };
  fails(await api.createOrder({ ...base, itemCode: LONG_CODE } as never), /מק״ט עד 20 תווים בחשבשבת/);
  fails(await api.createOrder({ ...base, description: LONG_DESC } as never), /תיאור ארוך מ־100 תווים \(105\)/);
  fails(await api.createOrder({ ...base, spec: { unitPrice: "1000000" } } as never), /המחיר 1000000 גדול משדה המחיר בחשבשבת/);
  must(await api.createOrder(base as never));
});

async function opened(lines: Line[]) {
  const input = orderInput(lines);
  const made = must(await api.createPurchaseOrder(input as never));
  const rows = (await raw(`select id, job_no, item_code, description, spec from orders where order_no = $1 order by job_no`, [input.orderNo])) as { id: string; job_no: string; item_code: string; description: string; spec: string }[];
  return { orderCode: made.orderCode, orderNo: input.orderNo, rows };
}

function change(o: { orderCode: string; orderNo: string }, lines: Record<string, unknown>[], added: Record<string, unknown>[] = []) {
  return api.updateOpenedOrder({ orderCode: o.orderCode, orderNo: o.orderNo, contact: "", phone: "", email: "", address: "", city: "", reason: "בדיקה", lines, added, merged: [] } as never);
}

test("the order window checks only what changed on an existing line (never retroactive), and every added line in full", async () => {
  await plant();
  const o = await opened([{ itemCode: "W1", qty: 100 }]);
  const r = o.rows[0]!;
  // an order line saved before 24.11 with a long code and description, and no code at all on another
  await raw(`update orders set item_code = $2, description = $3 where id = $1`, [r.id, LONG_CODE, LONG_DESC]);
  const keep = { orderId: r.id, itemCode: LONG_CODE, description: LONG_DESC, details: "", qty: 120, unitPrice: "2", action: "keep", cancelReason: "" };
  must(await change(o, [keep]));
  // stored with a space at the end (the screen sends it trimmed): still not a change
  await raw(`update orders set item_code = $2, description = $3 where id = $1`, [r.id, ` ${LONG_CODE} `, `${LONG_DESC} `]);
  must(await change(o, [{ ...keep, qty: 130 }]));
  // a changed description or price: the 25.11 order checks, on the whole line; a changed code: C's own check first
  fails(await change(o, [{ ...keep, description: `${LONG_DESC} חדש` }]), new RegExp(`שורה 1 · פקע ${r.job_no} \\(${LONG_CODE}\\): תיאור ארוך מ־100 תווים`));
  fails(await change(o, [{ ...keep, itemCode: `${LONG_CODE}Z` }]), new RegExp(`^פקע ${r.job_no}: מק״ט עד 20 תווים בחשבשבת`));
  fails(await change(o, [{ ...keep, unitPrice: "1000000" }]), /המחיר 1000000 גדול משדה המחיר בחשבשבת/);
  // fixing them is fine
  must(await change(o, [{ ...keep, itemCode: "W1", description: "קופסה" }]));
  // added lines
  fails(await change(o, [], [{ itemCode: "", description: "שורה בלי מק״ט", details: "", qty: 5, due: "2027-01-20", unitPrice: "1", aux: false }]), /שורה חדשה 1: חסר מק״ט/);
  fails(await change(o, [], [{ itemCode: "W2", description: LONG_DESC, details: "", qty: 5, due: "2027-01-20", unitPrice: "1", aux: false }]), /שורה חדשה 1 \(W2\): תיאור ארוך מ־100/);
  fails(await change(o, [], [{ itemCode: LONG_CODE, description: "שורה חדשה", details: "", qty: 5, due: "2027-01-20", unitPrice: "1", aux: false }]), /^השורה החדשה 1: מק״ט עד 20/);
  must(await change(o, [], [{ itemCode: "W2", description: "שורה חדשה", details: "", qty: 5, due: "2027-01-20", unitPrice: "1", aux: false }]));
});

test("items: a new code or description is checked; an existing long description is left as it is", async () => {
  const { plantId } = await plant();
  fails(await api.createItem({ code: LONG_CODE, description: "קופסה" } as never), /מק״ט עד 20 תווים \(חשבשבת\)/);
  fails(await api.createItem({ description: LONG_DESC } as never), /תיאור עד 100 תווים \(חשבשבת; עכשיו 105\)/);
  const gl = must(await api.createItem({ description: "קופסה חדשה" } as never));
  assert.match(gl.code, /^GL-\d{5}$/, "the one-click GL code on the order line opens the same kind of item");
  await raw(`update items set description = $2 where id = $1 and plant_id = $3`, [gl.id, LONG_DESC, plantId]);
  must(await api.updateItem({ id: gl.id, description: LONG_DESC, notes: "הערה" } as never));
  fails(await api.updateItem({ id: gl.id, description: `${LONG_DESC} חדש` } as never), /תיאור עד 100 תווים/);
});

/** הצעה שאפשר להפוך להזמנה: כמו job() ב־quote-pricing.test.ts */
function quoteOf(over: Partial<QuoteInput>): QuoteInput {
  const base = emptyQuote();
  return { ...base, customer: CUSTOMER, tiers: [1000], qty: 1000, ups: 4, sheetW: 72, sheetL: 102, gsm: 300, paperId: "duplex-white", colors: 4, process: true, dot: "", newDie: false, steps: { ...base.steps, print: true }, ...over };
}
const orderLine = async (plantId: string, orderCode: string) =>
  ((await raw(`select item_code, description from orders where plant_id = $1 and order_code = $2 and not aux`, [plantId, orderCode])) as { item_code: string; description: string }[])[0]!;

test("a quote with no item code becomes an order line with a real code: the customer's item with that description, or a new GL item — never '—'", async () => {
  const { plantId } = await plant();
  await raw(`insert into customers (id, plant_id, name) values ($1, $2, $3)`, [crypto.randomUUID(), plantId, CUSTOMER]);
  // a new job: a GL item opens from the quote's description, for this customer
  const first = must(await quotes.saveQuote({ input: quoteOf({ description: "מארז שוקולד 12" }), id: "" }));
  const a = must(await quotes.convertQuote(first.id));
  const lineA = await orderLine(plantId, a.orderCode);
  assert.match(lineA.item_code, /^GL-\d{5}$/);
  const item = ((await raw(`select origin, customer_id is not null as linked from items where plant_id = $1 and item_code = $2`, [plantId, lineA.item_code])) as { origin: string; linked: boolean }[])[0]!;
  assert.deepEqual([item.origin, item.linked], ["quote", true]);
  // the same description again: the same item, not a second one
  const second = must(await quotes.saveQuote({ input: quoteOf({ description: "מארז  שוקולד 12" }), id: "" }));
  assert.equal((await orderLine(plantId, must(await quotes.convertQuote(second.id)).orderCode)).item_code, lineA.item_code);
  // no description: the item is named after the quote
  const bare = must(await quotes.saveQuote({ input: quoteOf({ description: "" }), id: "" }));
  const c = must(await quotes.convertQuote(bare.id));
  const named = ((await raw(`select description from items where plant_id = $1 and item_code = $2`, [plantId, (await orderLine(plantId, c.orderCode)).item_code])) as { description: string }[])[0]!;
  assert.equal(named.description, `הצעת מחיר ${bare.quoteNo}`);
  // what can't go to Hashavshevet is fixed in the quote first
  const long = must(await quotes.saveQuote({ input: quoteOf({ description: LONG_DESC }), id: "" }));
  fails(await quotes.convertQuote(long.id), /תיאור ארוך מ־100 תווים \(105\).*מתקנים בהצעה/);
  const longCode = must(await quotes.saveQuote({ input: quoteOf({ itemCode: LONG_CODE, description: "קופסה" }), id: "" }));
  fails(await quotes.convertQuote(longCode.id), /מק״ט עד 20 תווים בחשבשבת.*מתקנים בהצעה/);
});

async function draftNote(plantId: string, o: { code: string; description: string; customerNo: string }) {
  const jobNo = String(660000 + Math.floor(Math.random() * 20000) + ++seq);
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: CUSTOMER, itemCode: "TMP-1", description: "זמני", qty: 100, dueDate: israelYmd(), spec: { unitPrice: "2.5" } } as never));
  // what an order saved before 24.11 may hold (the server would refuse it today)
  await raw(`update orders set item_code = $2, description = $3 where id = $1`, [orderId, o.code, o.description]);
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 100, gross: 100 } as never));
  must(await api.saveRoute({ woId, centers: ["pack"] } as never));
  must(await api.releaseWork([woId] as never));
  must(await api.startSetup({ woId, machineId: `${plantId}-pack` } as never));
  must(await api.startRun(woId as never));
  must(await createPallet({ woId, qty: 100, print: false } as never));
  await raw(`insert into customers (id, plant_id, name, customer_no) values ($1, $2, $3, $4) on conflict (plant_id, name) do update set customer_no = $4`, [crypto.randomUUID(), plantId, CUSTOMER, o.customerNo]);
  return must(await api.createDelivery({ lines: [{ orderId, qty: 100 }] } as never)).id as string;
}

test("the note draft says before issuing what will be held, what will be fixed on the way, and which account / item card Hashavshevet will open", async () => {
  const { plantId } = await plant();
  await connectHash(plantId);
  const held = await draftNote(plantId, { code: "—", description: "קופסה בלי מק״ט", customerNo: "" });
  const a = must(await api.getDelivery(held as never));
  assert.equal(a.status, "draft");
  assert.match(a.hashPreview!.hold.join(), /שורה בלי מק״ט \(קופסה בלי מק״ט\)/);
  assert.equal(a.hashPreview!.newAccount, true, "no customer number yet");
  assert.deepEqual(a.hashPreview!.newItems, []);
  const fixed = await draftNote(plantId, { code: "NEW-77", description: LONG_DESC, customerNo: "10434" });
  const b = must(await api.getDelivery(fixed as never));
  assert.deepEqual(b.hashPreview!.hold, []);
  // the description goes as its first 100 characters (CTO 25.11), said in the guard's words
  assert.match(b.hashPreview!.fixed.join(), /תיאור ארוך מ־100 תווים, נחתך בחשבשבת: NEW-77 \(105 תווים\)/);
  assert.equal(b.hashPreview!.newAccount, false);
  assert.deepEqual(b.hashPreview!.newItems, ["NEW-77"], "not from the old catalog and never on an imported note");
  // an item from the old catalog (origin '') is known in Hashavshevet
  await raw(`insert into items (id, plant_id, item_code, description) values ($1, $2, 'NEW-77', 'מהקטלוג הישן') on conflict (plant_id, item_code) do update set origin = ''`, [crypto.randomUUID(), plantId]);
  await raw(`update items set origin = '' where plant_id = $1 and item_code = 'NEW-77'`, [plantId]);
  assert.deepEqual(must(await api.getDelivery(fixed as never)).hashPreview!.newItems, []);
  // after it was sent there is nothing to preview
  must(await api.issueDelivery({ id: fixed } as never));
  await raw(`update deliveries set hash_sent_at = now(), hash_status = 'sent' where id = $1`, [fixed]);
  assert.equal(must(await api.getDelivery(fixed as never)).hashPreview, null);
});

test("QA F14: a line typed -500, 0.4 or text is refused with a clear message on the form and on the server, never dropped; '1,000' is 1000", async () => {
  const { orderQtyValue } = await import("@/lib/mes/rules/order-qty");
  assert.deepEqual(["1,000", "12,500,000", " 5000 ", "", "-500", "0.4", "1,5", "abc", "1e3"].map(orderQtyValue), [1000, 12500000, 5000, 0, -500, 0.4, 1.5, NaN, NaN]);

  // the form: the line is painted and its message is the first one, the same text as the server's
  const head = { customer: "לקוח", orderNo: "PO-1", orderSource: "הזמנת רכש", sourceRef: "", dueDate: "2027-01-10", foreign: false };
  const line = { key: "1", itemCode: "A100", description: "קופסה", qty: "100", unitPrice: "2.5" };
  for (const typed of ["-500", "0.4", "abc"]) {
    const found = orderMissing(head, [line, { ...line, key: "2", qty: typed }]);
    assert.deepEqual(found.lines, { "2": ["qty"] }, typed);
    assert.equal(found.first, `שורה 2: הכמות "${typed}" לא תקינה — מקלידים מספר שלם חיובי (למשל 1000 או 1,000)`, typed);
    assert.deepEqual(found.badQty, { n: 2, typed });
  }
  assert.equal(orderMissing(head, [line, { ...line, key: "2", qty: "1,000" }]).first, "", "1,000 is a quantity");
  assert.equal(orderMissing(head, [line, { key: "2", itemCode: "", description: "", qty: "abc", unitPrice: "" }]).first, "", "an empty line is not checked");

  // the server: refused, and nothing opened
  const p = await plant();
  const count = async () => Number(((await raw(`select count(*)::int as n from orders where plant_id = $1`, [p.plantId])) as { n: number }[])[0]!.n);
  const before = await count();
  for (const qty of ["-500", "0.4", "abc", -500, 0.4]) {
    const res = await api.createPurchaseOrder(orderInput([{ itemCode: "F14-A", qty: 1000 }, { itemCode: "F14-B", qty: qty as never }]));
    fails(res, new RegExp(`^שורה 2: הכמות "${String(qty).replace(".", "\\.")}" לא תקינה`));
  }
  assert.equal(await count(), before, "no order was opened with a line missing");
  // "1,000" is 1000, as typed on the form (the form sends the text)
  const made = must(await api.createPurchaseOrder(orderInput([{ itemCode: "F14-C", qty: "1,000" as never }])));
  const rows = (await raw(`select qty_ordered from orders where plant_id = $1 and order_code = $2`, [p.plantId, made.orderCode])) as { qty_ordered: number }[];
  assert.deepEqual(rows.map((r) => Number(r.qty_ordered)), [1000]);
  // a line with no quantity at all is still left out, as before (an empty row at the end of the table)
  const blank = must(await api.createPurchaseOrder(orderInput([{ itemCode: "F14-D", qty: 500 }, { itemCode: "", description: "", qty: "" as never }])));
  assert.equal(blank.jobNos.length, 1);
});
