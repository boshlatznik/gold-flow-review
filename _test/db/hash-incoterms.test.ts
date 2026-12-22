// Inco Terms בקובץ של תעודת יצוא (the owner 26.11: "Inco terms לא עבר לחשבונית"): התעודה שומרת אותם (deliveries.incoterms, מהכרטיס, ניתן לשינוי
// בתעודה, מודפס ב־Packing List) והקובץ לא שלח אותם. עכשיו: Stock.ExtraText3 — שורה 47, "הערה נוספת 3 כותרת", 50 תווים (בלשונית "נתונים נוספים"
// של 80310 בין המשקל, ExtraText2, למקום האספקה, ExtraText4) — רק בתעודת יצוא שיש לה, וקובץ בלעדיהם נשאר בדיוק כמו שהיה
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildHashMove, type HashLine } from "../../src/lib/mes/hashavshevet.ts";

const ISO = "2026-11-25";
const line = (over: Partial<HashLine> = {}): HashLine => ({
  customerKey: "12009", customerName: "CUSTR", address: "", city: "", phone: "", email: "", contact: "", docNo: 26100005, orderRef: 141,
  customerOrder: "0154333", date: ISO, details: "", itemCode: "IM#310650/648794", altKey: "", itemName: "label", qty: 60000, price: 0,
  jobNo: "193001", lineNo: 1, foreign: true, currency: "USD", rate: 3.335, weight: "400", footer: { boxes: 75, perBox: 2000, pallets: 3 }, ...over,
});
const field = (f: { doc: string; prm: string }, row: number, record = 0) => {
  const [from, to] = f.prm.split("\r\n")[row - 1]!.trim().split(/\s+/).map(Number) as [number, number];
  return from ? f.doc.split("\r\n")[record]!.slice(from - 1, to) : null;
};

test("an export note's Inco Terms go to row 47 (Stock.ExtraText3, 50 wide) on every record, right after the weight; without them the file is byte for byte as before", () => {
  const before = buildHashMove([line(), line({ lineNo: 2 })], ISO);
  const withTerms = buildHashMove([line({ incoterms: "EXW" }), line({ lineNo: 2, incoterms: "EXW" })], ISO);
  assert.equal(field(withTerms, 47), "EXW".padEnd(50));
  assert.equal(field(withTerms, 47, 1), "EXW".padEnd(50), "a header field: the same on every record");
  const [wFrom, wTo] = withTerms.prm.split("\r\n")[45]!.split(" ").map(Number) as [number, number];
  const [iFrom] = withTerms.prm.split("\r\n")[46]!.split(" ").map(Number) as [number];
  assert.equal(iFrom, wTo + 1, "right after the weight (row 46)");
  assert.ok(wFrom > 0);
  assert.equal(Number(withTerms.prm.split("\r\n")[0]), Number(before.prm.split("\r\n")[0]) + 50);
  for (const record of withTerms.doc.split("\r\n").filter(Boolean)) assert.equal(record.length, Number(withTerms.prm.split("\r\n")[0]));
  // every other field keeps its value
  for (const row of [2, 3, 4, 20, 21, 22, 23, 24, 25, 27, 45, 46, 49, 71, 73, 78, 81, 82]) assert.equal(field(withTerms, row), field(before, row), `row ${row}`);
  assert.equal(field(before, 47), null, "no Inco Terms: no row 47");
  assert.deepEqual(buildHashMove([line({ incoterms: "  " })], ISO), buildHashMove([line()], ISO), "blank is nothing");
});

test("a local note never carries row 47, even if a value slipped in", () => {
  const local = { ...line(), foreign: false, currency: "ILS", rate: undefined, weight: "", footer: undefined };
  assert.deepEqual(buildHashMove([{ ...local, incoterms: "EXW" }], ISO), buildHashMove([local], ISO));
  assert.equal(field(buildHashMove([{ ...local, incoterms: "EXW" }], ISO), 47), null);
});
