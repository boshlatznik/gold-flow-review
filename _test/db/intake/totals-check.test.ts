// בדיקת הסכומים בקליטת הזמנה (תוכנית הקליטה P1-7, ביקורת 18.11.2026): סכום השורות (כמות × מחיר) מול הסכום שבמסמך.
// פער מעל 0.5% = הערה למנהל (נכנסת ל"לא חד־משמעי" של ההצעה) ותג אדום במסך האישורים (totalsCheck.ok = false).
// המקרים האמיתיים מהביקורת:
//   • לקוח יג 1738: במסמך 1.55 × 15,000 = 23,250; ב־GOLD FLOW נפתחה ב־1.42.
//   • custr 154157: מחירי המסמך 0.0872 / 0.0289 / 0.0761 / 0.1155 מול 0.10465 / 0.03224 / 0.10465 / 0.135 ב־GOLD FLOW.
// קבצי הלקוחות לא נמצאים כאן ולא נכנסים לגיט: הטקסט של לקוח יג ושל לקוח ג נבנה מהעובדות שבתוכנית (פריסת המסמך משוערת);
// הכמויות והמחירים של custr 154157 הם אלה של הקובץ האמיתי, כמו ב־foreign-order.test.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { checkTotals } from "@/lib/mes/il-order";
import { applyScan } from "@/lib/mes/scan-read";
import { pullPurchaseOrder, type PulledLine } from "@/lib/mes/po-read";
import { docTotalsFromText, foundTotals, isTotalsNote, sameSum, totalsCheck, TOTAL_GAP_PCT, withTotalsCheck } from "@/lib/mes/rules/po-totals";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const line = (qty: string, unitPrice: string, over: Partial<PulledLine> = {}): PulledLine => ({ itemCode: "X", barcode: "", description: "", qty, unitPrice, due: "", details: "", ...over });

// לקוח יג 1738: שורה אחת, 15,000 יח׳ ב־1.55. תחתית המסמך כמו שהיא נשלפת משמאל לימין ומימין לשמאל
const BRODY_LTR = ['הזמנת טובין 1738', "קופסה דופלקס לבן 300 גר' 15,000 1.55 23,250.00", 'סה"כ לפני מע"מ 23,250.00', 'מע"מ 18% 4,185.00', 'סה"כ לתשלום 27,435.00'].join("\n");
const BRODY_RTL = '23,250.00 סה"כ לפני מע"מ 4,185.00 מע"מ 18.00% 27,435.00 סה"כ לתשלום';

test("document totals are read from the text in either reading order, and a count or a date is never a total", () => {
  assert.deepEqual(docTotalsFromText(BRODY_LTR), { subtotal: 23250, vat: 4185, total: 27435 });
  assert.deepEqual(docTotalsFromText(BRODY_RTL), { subtotal: 23250, vat: 4185, total: 27435 }, "right-to-left text: the number comes before its label");
  assert.deepEqual(docTotalsFromText("Sub Total: $ 1,200.00\nTotal Amount: 1,200.00"), { subtotal: 1200, total: 1200 });
  assert.deepEqual(docTotalsFromText('סה"כ 23,250.00 ש"ח'), { total: 23250 }, "a bare סה״כ with a money amount");
  assert.equal(foundTotals('סה"כ: 3 שורות'), undefined, "a line count is not a sum");
  assert.equal(docTotalsFromText('סה"כ: 3').total, undefined, "a number without agorot next to a bare סה״כ is only a maybe");
  assert.equal(foundTotals("תאריך אספקה 02/12/26\nהזמנה מספר 1738"), undefined);
  assert.equal(docTotalsFromText('סה"כ לא כולל מע"מ 5,200.00').subtotal, 5200);
  assert.ok(!docTotalsFromText('סה"כ לתשלום 27,435.00 (עשרים ושבעה אלף ארבע מאות שלושים וחמישה)').perThousand, "a sum in words is not a per-thousand price");
});

test("Brody 1738: 1.55 × 15,000 = 23,250 matches the document; the price GOLD FLOW was opened with (1.42) is a mismatch with both sums named", () => {
  const good = totalsCheck([line("15000", "1.55")], docTotalsFromText(BRODY_LTR));
  assert.deepEqual([good.ok, good.docTotal, good.linesTotal, good.basis, good.note], [true, 23250, 23250, "subtotal", ""]);
  for (const text of [BRODY_LTR, BRODY_RTL]) {
    const bad = totalsCheck([line("15,000", "1.42")], docTotalsFromText(text));
    assert.equal(bad.ok, false);
    assert.deepEqual([bad.docTotal, bad.linesTotal, bad.gapPct], [23250, 21300, 8.39]);
    assert.ok(isTotalsNote(bad.note));
    assert.match(bad.note, /21,300\.00/);
    assert.match(bad.note, /23,250\.00/);
    assert.match(bad.note, /8\.4%/);
    // הציון של השוואת המודלים (ai/order-score) סופר הערות סכומים לפי המילה הזו
    assert.match(bad.note, /שונה/);
  }
  // רק "לתשלום" (כולל מע״מ): נבדק גם מול הסכום בלי 18%
  const onlyGross = { total: 27435 };
  assert.deepEqual([totalsCheck([line("15000", "1.55")], onlyGross).ok, totalsCheck([line("15000", "1.55")], onlyGross).basis], [true, "total_less_vat"]);
  assert.equal(totalsCheck([line("15000", "1.42")], onlyGross).ok, false);
});

// custr 154157: שמונה השורות של הקובץ האמיתי (כמות, מחיר), Total Amount 37,815.50, בלי מע״מ
const CUSTR_154157: [string, string][] = [
  ["60000", "0.0872"], ["60000", "0.0289"], ["220000", "0.0761"], ["150000", "0.0289"],
  ["25000", "0.1155"], ["25000", "0.1265"], ["25000", "0.0289"], ["25000", "0.12"],
];
const CUSTR_DOC = { total: 37815.5, exact: true };

test("custr 154157: the document's prices add up to Total Amount; the prices in GOLD FLOW (0.10465 / 0.03224 / 0.10465 / 0.135) do not", () => {
  const doc = CUSTR_154157.map(([q, p]) => line(q, p));
  const ok = totalsCheck(doc, CUSTR_DOC, { foreign: true });
  assert.deepEqual([ok.ok, ok.docTotal, ok.linesTotal, ok.basis], [true, 37815.5, 37815.5, "total"]);
  const goldFlow = doc.map((l, i) => ({ ...l, unitPrice: ({ 0: "0.10465", 1: "0.03224", 2: "0.10465", 4: "0.135" } as Record<number, string>)[i] ?? l.unitPrice }));
  const bad = totalsCheck(goldFlow, CUSTR_DOC, { foreign: true });
  assert.equal(bad.ok, false);
  assert.deepEqual([bad.docTotal, bad.linesTotal], [37815.5, 45831.4]);
  assert.match(bad.note, /45,831\.40/);
  assert.match(bad.note, /37,815\.50/);
  // הזמנה מחו״ל: אין מע״מ, ולכן סכום שיוצא "לתשלום חלקי 1.18" אינו התאמה
  assert.equal(totalsCheck([line("1000", "1")], { total: 1180 }, { foreign: true }).ok, false);
  assert.equal(totalsCheck([line("1000", "1")], { total: 1180 }).ok, true);
});

test("one threshold: a gap up to 0.5% is not a gap, above it is; the exact custr reader still notices any gap beyond rounding", () => {
  assert.equal(TOTAL_GAP_PCT, 0.5);
  // מחיר שהודפס מעוגל: 100,000 × 0.087 = 8,700 מול 8,720 במסמך (0.23%)
  const rounded = totalsCheck([line("100000", "0.087")], { subtotal: 8720 });
  assert.deepEqual([rounded.ok, rounded.note, rounded.gapPct], [true, "", 0.23]);
  assert.equal(totalsCheck([line("100000", "0.0865")], { subtotal: 8720 }).ok, false, "0.8% is over the line");
  assert.equal(sameSum(8700, 8720), true);
  assert.equal(sameSum(8700, 8720, true), false);
  // custr: שורה שנשמטה ושווה פחות מ־0.5% מההזמנה עדיין נרשמת (הקורא מעתיק מחירים כמו שהודפסו)
  assert.equal(totalsCheck([line("1000", "1")], { total: 1002, exact: true }, { foreign: true }).ok, false);
  assert.equal(totalsCheck([line("1000", "1")], { total: 1002 }, { foreign: true }).ok, true);
  // קריאת ה־AI (il-order checkTotals) עוברת באותו סף: שורה בפער של 0.23% לא מסומנת, שורה בפער של 16% כן
  assert.deepEqual(checkTotals([{ ...line("100000", "0.087"), lineTotal: "8720.00" }], { subtotal: "8720", vat: "", total: "" }), []);
  assert.equal(checkTotals([{ ...line("500", "1.2"), lineTotal: "700.00" }], {}).length, 1);
  // מסמך בלי "לפני מע״מ": שדה ריק אינו 0, ואין הערה "שונה מ־0.00"
  assert.deepEqual(checkTotals([line("15000", "1.55")], { subtotal: "", vat: "", total: "" }), []);
});

test("unit basis: a per-thousand price (Custc) is never a false mismatch, and without the word אלף in the document a ×1,000 gap is still a mismatch", () => {
  // לקוח ג PO263046 (D3): 2,500 גיליונות, 0.78 לגיליון = 1,950. במסמך: 2.5 אלף במחיר 780 לאלף
  const CUSTC = ['הזמנת רכש מספר PO263046', 'קרטון מודפס 2.500 אלף 780.00 1,950.00', 'סה"כ לפני מע"מ 1,950.00', 'מע"מ 18% 351.00', 'סה"כ לתשלום 2,301.00'].join("\n");
  const doc = docTotalsFromText(CUSTC);
  assert.equal(doc.perThousand, true);
  assert.equal(doc.subtotal, 1950);
  // נקרא כמו שהודפס (2.5 × 780), נקרא ביחידות (2,500 × 780 לאלף), ונפתח בגיליונות לפי D3 (2,500 × 0.78)
  for (const [qty, price] of [["2.5", "780"], ["2500", "780"], ["2500", "0.78"]] as const) {
    const res = totalsCheck([line(qty, price)], doc);
    assert.deepEqual([res.ok, res.note, res.docTotal], [true, "", 1950], `${qty} × ${price}`);
  }
  assert.equal(totalsCheck([line("2500", "780")], doc).perThousand, true, "matched only as a per-thousand price");
  // מוזכר אלף ושום חישוב לא מסתדר: בסיס היחידה לא ברור — לא נבדק ולא מסומן
  const unclear = totalsCheck([line("2500", "0.5")], doc);
  assert.deepEqual([unclear.ok, unclear.note], [true, ""]);
  assert.match(unclear.skipped, /אלף/);
  // "אלף" בפרטי השורה עצמה
  assert.equal(totalsCheck([line("2500", "780", { details: "מחיר לאלף" })], { subtotal: 1950 }).ok, true);
  // בלי "אלף" במסמך: כמות "15.000" שנקראה 15 נראית בדיוק פי 1,000 — וזה פער
  assert.equal(totalsCheck([line("15", "1.55")], docTotalsFromText(BRODY_LTR)).ok, false);
});

test("Custa print + finish: two price lines of one product add up, also after they are merged into one line (D2)", () => {
  const doc = { subtotal: 2016 };
  assert.equal(totalsCheck([line("1000", "0.77"), line("1000", "1.246")], doc).ok, true);
  assert.equal(totalsCheck([line("1000", "2.016")], doc).ok, true);
});

test("nothing to compare is not a mismatch: no total in the document, a line without a price, or an unsure number", () => {
  assert.match(totalsCheck([line("100", "2")], undefined).skipped, /אין סכום/);
  const partly = totalsCheck([line("100", "2"), line("50", "")], { subtotal: 500 });
  assert.deepEqual([partly.ok, partly.note], [true, ""]);
  assert.match(partly.skipped, /בלי מחיר/);
  // לא ברור איזה מספר הוא הסכום: מתאים — נבדק; לא מתאים — לא מסומן
  assert.equal(totalsCheck([line("100", "2")], { maybe: [200, 3] }).ok, true);
  assert.deepEqual([totalsCheck([line("100", "2")], { maybe: [3] }).ok, totalsCheck([line("100", "2")], { maybe: [3] }).note], [true, ""]);
});

test("withTotalsCheck: the result and one note on the order; an earlier totals note is replaced, other notes stay, and it can run again after the lines change", () => {
  const order = { ...pullPurchaseOrder(""), lines: [line("15000", "1.42")], layoutNotes: ['סכום השורות 21,300.00 שונה מ"לפני מע״מ" במסמך (23,250.00)', "שיוך לא חד־משמעי: x"] };
  const bad = withTotalsCheck(order, BRODY_LTR);
  assert.equal(bad.totalsCheck?.ok, false);
  assert.equal(bad.layoutNotes?.filter(isTotalsNote).length, 1, "one totals note, not two");
  assert.ok(bad.layoutNotes?.includes("שיוך לא חד־משמעי: x"));
  assert.deepEqual(bad.docTotals, { subtotal: 23250, vat: 4185, total: 27435 }, "kept on the order for the next check");
  const fixed = withTotalsCheck({ ...bad, lines: [line("15000", "1.55")] });
  assert.equal(fixed.totalsCheck?.ok, true);
  assert.deepEqual(fixed.layoutNotes, ["שיוך לא חד־משמעי: x"]);
  // הקריאה מהטקסט: הסכומים נשמרים על ההזמנה כבר ב־pullPurchaseOrder
  assert.deepEqual(pullPurchaseOrder(BRODY_LTR).docTotals, { subtotal: 23250, vat: 4185, total: 27435 });
  assert.equal(pullPurchaseOrder("שלום, נא לספק 2 משטחים").docTotals, undefined);
});

async function plant() {
  const uid = `tc-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  return must(await api.bootstrap({ plantName: "מפעל בדיקת סכומים" })).plantId;
}

test("the read pipeline: an order read by the AI with a wrong price leaves the reader flagged (totalsCheck) with the note in layoutNotes — what the approvals queue shows", async () => {
  const plantId = await plant();
  const { finishPulled } = await import("@/lib/mes/order-read.server");
  // ה־AI קרא 1.42 במקום 1.55 (לקוח יג 1738); הסכומים שבמסמך נקראו נכון
  const reply = (price: string) =>
    JSON.stringify({ text: "", customer: "לקוח יג", orderNo: "1738", subtotal: "23250.00", vat: "4185.00", total: "27435.00", lines: [{ itemCode: "BOX-1738", productName: "קופסה", details: "", qty: "15000", unitPrice: price, lineTotal: "23250.00" }] });
  const bad = (await finishPulled(plantId, applyScan(reply("1.42"))!)).pulled;
  assert.equal(bad.totalsCheck?.ok, false);
  assert.deepEqual([bad.totalsCheck?.docTotal, bad.totalsCheck?.linesTotal], [23250, 21300]);
  assert.equal(bad.layoutNotes?.filter(isTotalsNote).length, 1);
  assert.ok(bad.layoutNotes?.some((n) => /אבל במסמך/.test(n)), "the per-line note stays too");
  const good = (await finishPulled(plantId, applyScan(reply("1.55"))!)).pulled;
  assert.equal(good.totalsCheck?.ok, true);
  // אין הערה על הסכום. המסמך בבדיקה הזו בלי תאריך אספקה, ולכן ההערה היחידה היא שהתאריך לא נמצא (rules/intake-dates noDueNote)
  assert.deepEqual(good.layoutNotes?.filter((n) => !n.startsWith("תאריך אספקה לא נמצא במסמך")), []);
  // custr (קורא מדויק, חו״ל): הסכום של המסמך מגיע עם ההזמנה, והמחירים של GOLD FLOW מסומנים
  const custr = { ...pullPurchaseOrder(""), customer: "custr International LLC", orderNo: "0154157", foreign: true, currency: "USD", docTotals: CUSTR_DOC };
  const lines = CUSTR_154157.map(([q, p], i) => line(q, p, { itemCode: `PCX-${i + 1}` }));
  assert.equal((await finishPulled(plantId, { ...custr, lines })).pulled.totalsCheck?.ok, true);
  const raised = (await finishPulled(plantId, { ...custr, lines: lines.map((l, i) => (i === 0 ? { ...l, unitPrice: "0.10465" } : l)) })).pulled;
  assert.equal(raised.totalsCheck?.ok, false);
  assert.match(raised.layoutNotes?.join(" ") ?? "", /37,815\.50/);
});

test("an order from the mail body (no file) is checked too", async () => {
  const plantId = await plant();
  const { completeOrder } = await import("@/lib/mes/mail/ingest");
  const body = { ...pullPurchaseOrder(""), orderNo: "1738", lines: [line("15000", "1.42")], docTotals: { subtotal: 23250 } };
  const done = await completeOrder(plantId, body, { orderNos: [] }, { from: "someone@unknown-sender.test", body: "" });
  assert.equal(done?.totalsCheck?.ok, false);
  assert.equal(done?.layoutNotes?.filter(isTotalsNote).length, 1);
});
