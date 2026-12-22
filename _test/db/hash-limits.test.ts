// מקור אחד לגבולות של קבצי חשבשבת (CTO 24.11.2026, תוכנית A סעיף 6): rules/hash-limits.ts. כאן: הטבלה שווה למה שהבונים כותבים ב־PRM (כך הם לא
// נפרדים), הטקסט נמדד כמו שהוא נכנס לקובץ (תו = בית), טבלת Windows-1255 שלמה, חיתוך בטוח, ובדיקות המפתחות והמחירים.
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildHashMove, hashOrderRef, hashPriceText, type HashLine } from "@/lib/mes/hashavshevet";
import { buildHashAccounts, buildHashItems } from "@/lib/mes/hash-cards";
import {
  encode1255,
  fileLength,
  fileText,
  HESHIN,
  IMOVEIN,
  isNoItemCode,
  ITEMIN,
  keyIssue,
  lostChars,
  PRICE_FIELD_LEN,
  priceIssue,
  safeCut,
  stripInvisible,
  type HashField,
} from "@/lib/mes/rules/hash-limits";

const RLM = String.fromCharCode(0x200f);
const LRM = String.fromCharCode(0x200e);
const NBSP = String.fromCharCode(0x00a0);
const SHY = String.fromCharCode(0x00ad);
const BELL = String.fromCharCode(0x07);

const line = (over: Partial<HashLine> = {}): HashLine => ({
  customerKey: "10434",
  customerName: "לקוח ג",
  address: "הרצל 1",
  city: "חיפה",
  phone: "04-1234567",
  email: "a@b.co",
  contact: "דנה",
  docNo: 2600100,
  orderRef: 0,
  customerOrder: "PO-262710",
  date: "2026-11-12",
  details: "מכסה",
  itemCode: "IT-1",
  altKey: "DOT167362",
  itemName: "קופסה",
  qty: 1500,
  price: 2.5,
  jobNo: "1003335",
  lineNo: 1,
  ...over,
});

/** שורות ה־PRM: שורה → [התחלה, סוף] */
function prmFields(prm: string): Map<number, [number, number]> {
  const out = new Map<number, [number, number]>();
  prm.split("\r\n").forEach((row, i) => {
    if (i === 0) return;
    const [from, to] = row.trim().split(/\s+/).map(Number);
    if (from && to) out.set(i + 1, [from, to]);
  });
  return out;
}

function widthsMatch(table: Record<string, HashField>, prm: string, skip: string[] = []) {
  const fields = prmFields(prm);
  for (const [name, f] of Object.entries(table)) {
    if (skip.includes(name)) continue;
    const at = fields.get(f.row);
    assert.ok(at, `${name}: row ${f.row} is in the PRM`);
    assert.equal(at[1] - at[0] + 1, f.len, `${name}: row ${f.row} is ${f.len} wide`);
  }
}

test("the table is what the file builders write: every IMOVEIN, ITEMIN and HESHIN field has its row and width in the PRM (local and export notes)", () => {
  // תעודת חו״ל: שדות היצוא נכנסים לקובץ רק כשיש בו מה לשלוח (hashavshevet.ts extrasOf); שדות השער (21, 27, 73, 78) — בכל תעודת יצוא (25.11, Stock.023)
  const EXPORT_ONLY = ["exportDocType", "rate", "lineRate", "revalCurrency", "revalRate", "weight", "incoterms", "pallets", "baseLineNo", "baseMoveId", "shipTo", "boxes", "perBox"];
  // "מס' הזמנה פנימי" (שורה 51) רק כשהמתג דולק (hashLinesFor נותן internalOrder): בתעודה מקומית בלעדיו — לא בקובץ; בשורת היצוא כאן — כן
  widthsMatch(IMOVEIN, buildHashMove([line()], "2026-11-12").prm, [...EXPORT_ONLY, "internalOrder"]);
  widthsMatch(IMOVEIN, buildHashMove([line({ internalOrder: 1003335 })], "2026-11-12").prm, EXPORT_ONLY);
  const abroad = line({ foreign: true, currency: "USD", rate: 3.14, baseMoveId: 77, baseLineNo: 2, weight: "400", incoterms: "EXW", shipTo: "Somewhere 1", footer: { boxes: 3, perBox: 10, pallets: 1 }, internalOrder: 1003335 });
  const exportPrm = buildHashMove([abroad], "2026-11-12").prm;
  widthsMatch(IMOVEIN, exportPrm, ["docType"]);
  for (const row of [21, 27, 73, 78]) assert.notEqual(prmFields(exportPrm).get(row), undefined, `rate field ${row} is written`);
  for (const row of [21, 27, 73, 78]) assert.equal(prmFields(buildHashMove([line()], "2026-11-12").prm).get(row), undefined, `a local note has no rate field ${row}`);
  widthsMatch(ITEMIN, buildHashItems([{ key: "IT-1", name: "קופסה", sortCode: 5, unit: "יח" }]).prm);
  widthsMatch(HESHIN, buildHashAccounts([{ key: "10500", name: "לקוח", sortCode: 100, phone: "", address: "", city: "", agent: 0, taxId: "", email: "" }]).prm);
});

test("text is measured as the file holds it: niqqud dropped, invisible marks removed, control characters a space, the whole Windows-1255 set kept (× ° ± € ½ ÷), anything else a space", () => {
  assert.equal(fileText("שָׁלוֹם"), "שלום");
  assert.equal(fileText(`A${RLM}B${LRM}C${SHY}D`), "ABCD", "invisible marks out (inside a code they made another item)");
  assert.equal(fileText(`A${BELL}B`), "A B", "a control character is a space, never a raw byte in a fixed-width record");
  assert.equal(fileText(`70×100 · 5° ±1 €2 ½ ÷`), "70×100 · 5° ±1 €2 ½ ÷", "the cp1255 signs are no longer spaces");
  assert.deepEqual([...encode1255("×°±€½÷")], [0xaa, 0xb0, 0xb1, 0x80, 0xbd, 0xba]);
  assert.equal(fileText(`קופסה 😀 中文`), `קופסה${" ".repeat(5)}`, "emoji and Chinese: one space each (hotfix-2: one character, one byte)");
  assert.equal(fileText(`a${NBSP}b`), "a b");
  assert.equal(fileLength("קופסה 😀 לבנה"), "קופסה   לבנה".length);
  assert.deepEqual(lostChars("קופסה 😀 中 × ã"), ["😀", "中", "ã"]);
  assert.deepEqual(lostChars("IM#254866/524191 ג׳ ״"), []);
  assert.equal(stripInvisible(`X${RLM}${BELL}Y`), "X Y");
});

test("a safe cut: never longer than the field, at a word when there is a space near the end, otherwise at the field; byte for byte", () => {
  const text = "קופסה לבנה עם חלון ומכסה ".repeat(6).trim();
  const cut = safeCut(text, 100);
  assert.ok(cut.length <= 100);
  assert.ok(text.startsWith(cut));
  assert.ok(!cut.endsWith(" "));
  assert.equal(text[cut.length], " ", "cut at a space, not inside a word");
  assert.equal(safeCut("x".repeat(130), 100), "x".repeat(100), "no space: cut at the field");
  assert.equal(safeCut("קצר", 100), "קצר");
  assert.equal(safeCut(`שָׁ${"ל".repeat(120)}`, 100).length, 100, "measured after niqqud is dropped");
});

test("item codes and customer keys are never cut or changed: empty (also our '—' and zeros), too long, or a character the file can't hold", () => {
  for (const none of ["", "  ", "—", " — ", "000", RLM]) assert.equal(isNoItemCode(none), true, JSON.stringify(none));
  assert.equal(isNoItemCode("A1"), false);
  assert.equal(keyIssue("itemCode", "—"), "empty");
  assert.equal(keyIssue("itemCode", "A".repeat(21)), "long");
  assert.equal(keyIssue("itemCode", "A".repeat(20)), "");
  assert.equal(keyIssue("itemCode", "A中1"), "chars");
  assert.equal(keyIssue("itemCode", `IM#254866/524191${RLM}`), "", "an invisible mark is removed, not counted");
  assert.equal(keyIssue("customerKey", "1".repeat(16)), "long");
  assert.equal(keyIssue("customerKey", "000"), "empty");
  assert.equal(keyIssue("customerKey", "10434"), "");
});

test("prices: negative or over 999,999.999 can't be written; 0 and many decimals are fine — row 24 takes every digit that fits (#185), and an export note goes at 0 (the owner 24.11)", () => {
  assert.equal(priceIssue(-1), "negative");
  assert.equal(priceIssue(Number.NaN), "negative");
  assert.equal(priceIssue(1_000_000), "max");
  assert.equal(priceIssue(0), "");
  assert.equal(priceIssue(0.466498), "");
  assert.equal(priceIssue(0.123456789), "", "a long price is written with every digit row 24 holds, not held");
  assert.equal(PRICE_FIELD_LEN, IMOVEIN.price.len, "one width for row 24");
  assert.equal(hashPriceText(0.466498), "  0.466498");
  assert.equal(hashPriceText(0.123456789).length, PRICE_FIELD_LEN);
});

test("אסמכתא 2: a single number of up to 9 digits; a longer one is 0, never its first 9 digits (4500048562 was written 450004856)", () => {
  assert.equal(hashOrderRef("4500048562"), 0);
  assert.equal(hashOrderRef("123456789"), 123456789);
  assert.equal(hashOrderRef("PO-12345"), 12345);
  assert.equal(hashOrderRef("סוכנת ב מייל 6.10"), 0);
  const f = buildHashMove([line({ orderRef: hashOrderRef("4500048562"), customerOrder: "4500048562" })], "2026-11-12");
  const at = prmFields(f.prm).get(IMOVEIN.orderRef.row)!;
  const record = Buffer.from(encode1255(f.doc.split("\r\n")[0]!));
  assert.equal(record.subarray(at[0] - 1, at[1]).toString("latin1"), "        0");
});

test("a new customer account: the VAT dealer number (row 30) only for a valid Israeli ID; ת.ז./ח.פ. (row 64) up to 11 digits, otherwise empty, never cut", () => {
  const card = { key: "10500", name: "לקוח", sortCode: 100, phone: "", address: "", city: "", agent: 0, email: "" };
  const fields = (taxId: string) => {
    const f = buildHashAccounts([{ ...card, taxId }]);
    const map = prmFields(f.prm);
    const rec = Buffer.from(encode1255(f.dat.split("\r\n")[0]!));
    const of = (row: number) => rec.subarray(map.get(row)![0] - 1, map.get(row)![1]).toString("latin1");
    return { vat: of(HESHIN.vatNo.row), tax: of(HESHIN.taxId.row) };
  };
  assert.deepEqual(fields("123456782"), { vat: "123456782", tax: "123456782  " }, "a valid ID: both");
  assert.deepEqual(fields("GB123456789"), { vat: "        0", tax: "123456789  " }, "a foreign VAT's digits are not an Israeli ID");
  assert.deepEqual(fields("123456789012"), { vat: "        0", tax: " ".repeat(11) }, "12 digits are not cut to 11");
});
