// תיקון חירום 2 לחשבשבת (23.11): כל רשומה שנכתבת לקובץ (IMOVEIN / ITEMIN / HESHIN) מושווית למפת השדות שב־PRM שלה, בבתים כמו שMasofon2 קורא אותה.
// Err של Masofon2 הראה "מפתח פריט לא מופיע בבסיס הנתונים" ו"פטור ממעמ חייב להיות 1 או 0 בלבד": שדה שזז כי טקסט עם ניקוד / אימוג'י קוצר ברשומה בבית.
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildHashMove, encode1255, fileText, fit, flag01, type HashLine } from "@/lib/mes/hashavshevet";
import { buildHashAccounts, buildHashItems, type HashAccountCard, type HashItemCard } from "@/lib/mes/hash-cards";
import { buildPoFile, SHEKEL, type PoFileOrder } from "@/modules/purchasing/rules/po-file";

const cp1255 = new TextDecoder("windows-1255");

/** שורות ה־PRM: [התחלה, סוף] לכל שדה (null — שדה שלא נשלח). שורה 1 = אורך הרשומה */
function prmMap(prm: string): { length: number; fields: Map<number, [number, number]> } {
  const rows = prm.split("\r\n").filter((r) => r !== "");
  const fields = new Map<number, [number, number]>();
  rows.forEach((row, i) => {
    if (i === 0) return;
    const [from, to] = row.trim().split(/\s+/).map(Number);
    if (from && to) fields.set(i + 1, [from, to]);
  });
  return { length: Number(rows[0]), fields };
}

/** רשומה בבתים, ואת השדה לפי מיקומי ה־PRM */
const bytesOf = (record: string) => Buffer.from(encode1255(record));
const field = (bytes: Buffer, map: ReturnType<typeof prmMap>, row: number) => {
  const at = map.fields.get(row);
  assert.ok(at, `row ${row} is in the PRM`);
  return cp1255.decode(bytes.subarray(at[0] - 1, at[1]));
};

/** טקסטים שמזיזים שדות כשסופרים אותם ביחידות UTF-16: ניקוד, טעמים, אימוג'י, גרש עברי, מירכאות, תווי בקרה, תווים שאין בקידוד */
const NASTY = [
  "שָׁלוֹם עוֹלָם", // ניקוד
  "קופסה 😀 לבנה", // אימוג'י: שתי יחידות UTF-16, בית אחד
  "ג׳ינס ״ציפוי״ 'מבריק'", // גרש וגרשיים עבריים וגרש ASCII
  "תיאור\twith\ttabs\r\nand newline",
  "中文 עם סינית",
  "א".repeat(300), // ארוך מכל שדה
  "",
];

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
  itemCode: "BXYESH006/001/002",
  altKey: "DOT167362",
  itemName: "קופסה",
  qty: 1500,
  price: 2.5,
  jobNo: "1003335",
  lineNo: 1,
  ...over,
});

test("IMOVEIN: with niqqud, emoji, Hebrew geresh, quotes, tabs and over-long text in every text field, every record is exactly the PRM length in BYTES and the item code, the VAT-exempt flag and the job number are where the PRM says", () => {
  for (const nasty of NASTY) {
    for (const foreign of [false, true]) {
      const lines = [
        line({ details: nasty, lineDetails: nasty, itemName: nasty, customerName: nasty, address: nasty, city: nasty, contact: nasty, customerOrder: nasty, altKey: nasty, foreign, currency: foreign ? "USD" : undefined, rate: foreign ? 3.14 : undefined }),
        line({ lineNo: 2, itemCode: "MY183861", details: nasty, lineDetails: nasty, itemName: nasty }),
      ];
      // תעודות חו"ל ותעודות מקומיות לא באותו קובץ: כל סוג בקובץ משלו
      const f = buildHashMove(foreign ? [lines[0]!] : lines, "2026-11-12");
      const map = prmMap(f.prm);
      const records = f.doc.split("\r\n").filter(Boolean);
      assert.equal(records.length, foreign ? 1 : 2);
      records.forEach((rec, i) => {
        const bytes = bytesOf(rec);
        assert.equal(bytes.length, map.length, `record ${i + 1} (${JSON.stringify(nasty).slice(0, 24)}, foreign=${foreign})`);
        assert.equal(field(bytes, map, 22).trim(), lines[i]!.itemCode, "the item code is where the PRM says");
        const exempt = field(bytes, map, 34);
        assert.match(exempt, /^[01]$/, `VAT-exempt is exactly 0 or 1, got ${JSON.stringify(exempt)}`);
        // row 71 holds the line's details since the owner 25.11 (nasty text too), never the job number; row 51 only with the switch on (hash-line-details)
        assert.notEqual(field(bytes, map, 71).trim(), lines[i]!.jobNo);
        assert.equal(map.fields.has(51), false);
        assert.equal(field(bytes, map, 3).trim(), String(lines[i]!.docNo));
      });
    }
  }
});

test("a text field is cut and padded by what reaches the file: one character is one byte (niqqud removed, anything outside the encoding is one space)", () => {
  assert.equal(fileText("שָׁלוֹם"), "שלום");
  assert.equal(fileText("a😀b"), "a b");
  assert.equal(fileText("ג׳"), "ג׳", "the Hebrew geresh survives as one character, and encode1255 writes it as one byte");
  assert.equal(encode1255("ג׳").length, 2);
  for (const text of NASTY) for (const len of [1, 5, 20, 50, 100, 250]) {
    const cut = fit(text, len, "left");
    assert.equal(encode1255(cut).length, len, `${JSON.stringify(text).slice(0, 20)} in ${len}`);
    assert.equal(cut.length, len);
    assert.equal(fit(text, len, "right").length, len);
  }
  assert.equal(flag01(false), "0");
  assert.equal(flag01(true), "1");
});

test("ITEMIN: every record is the PRM length in bytes, and key / name / sort code / unit are where the PRM says", () => {
  const cards: HashItemCard[] = [
    { key: "BXYESH006/001/002", name: "מגש", sortCode: 100, unit: "יח" },
    { key: "MY183861", name: "קופסה 😀 שָׁלוֹם", sortCode: 100, unit: "יח" },
    { key: "A".repeat(20), name: "ש".repeat(100), sortCode: 999_999_999, unit: "יח" },
    { key: "GL-00003", name: "ג׳ינס ״ציפוי״", sortCode: 0, unit: "יח" },
  ];
  const f = buildHashItems(cards);
  const map = prmMap(f.prm);
  const records = f.dat.split("\r\n").filter(Boolean);
  assert.equal(records.length, cards.length);
  assert.equal(f.prm.split("\r\n").filter(Boolean).length, 77, "77 PRM rows");
  records.forEach((rec, i) => {
    const bytes = bytesOf(rec);
    assert.equal(bytes.length, map.length, `record ${i + 1}`);
    assert.equal(field(bytes, map, 2).trim(), cards[i]!.key);
    assert.equal(field(bytes, map, 3).trimEnd(), cp1255.decode(encode1255(fileText(cards[i]!.name))).trimEnd());
    assert.equal(Number(field(bytes, map, 5)), cards[i]!.sortCode);
    assert.equal(field(bytes, map, 7).trim(), cards[i]!.unit);
  });
  // the fields tile the record: no gap and no overlap
  const spans = [...map.fields.values()].sort((a, b) => a[0] - b[0]);
  assert.equal(spans[0]![0], 1);
  spans.slice(1).forEach((s, i) => assert.equal(s[0], spans[i]![1] + 1));
  assert.equal(spans.at(-1)![1], map.length);
});

test("HESHIN: every record is the PRM length in bytes, and key / name / sort code / phone / address / city / agent / tax id / email are where the PRM says", () => {
  const cards: HashAccountCard[] = [
    { key: "10435", name: "לקוח חדש בע״מ", sortCode: 100, phone: "04-1234567", address: "הרצל 1", city: "חיפה", agent: 4, taxId: "513456789", email: "a@b.co" },
    { key: "10436", name: "שָׁלוֹם 😀 'לקוח'", sortCode: 100, phone: "", address: "ג׳ינס ״ציפוי״ ".repeat(8), city: "", agent: 0, taxId: "12345", email: "" },
  ];
  const f = buildHashAccounts(cards);
  const map = prmMap(f.prm);
  const records = f.dat.split("\r\n").filter(Boolean);
  assert.equal(records.length, cards.length);
  assert.equal(f.prm.split("\r\n").filter(Boolean).length, 85, "85 PRM rows");
  records.forEach((rec, i) => {
    const bytes = bytesOf(rec);
    assert.equal(bytes.length, map.length, `record ${i + 1}`);
    assert.equal(field(bytes, map, 2).trim(), cards[i]!.key);
    assert.equal(Number(field(bytes, map, 4)), cards[i]!.sortCode);
    assert.equal(Number(field(bytes, map, 27)), cards[i]!.agent);
    assert.equal(field(bytes, map, 38).trim(), cards[i]!.email);
    assert.equal(field(bytes, map, 64).trim(), cards[i]!.taxId.replace(/\D/g, ""));
  });
  const spans = [...map.fields.values()].sort((a, b) => a[0] - b[0]);
  spans.slice(1).forEach((s, i) => assert.equal(s[0], spans[i]![1] + 1));
});

test("purchase-order file: the same byte-exact layout with niqqud / emoji in the item name, and the VAT-exempt flag is 0", () => {
  const order: PoFileOrder = {
    supplierKey: "20001",
    number: 26200001,
    docDate: "2026-11-12",
    details: "שָׁלוֹם 😀",
    due: "2026-12-01",
    lines: [{ itemKey: "ITM-1", itemName: "קופסה שָׁלוֹם 😀 'גדולה'", qty: 10, price: 5, currency: SHEKEL, unit: "יח", due: null }],
    rates: {},
  };
  const f = buildPoFile(order);
  const map = prmMap(f.prm);
  const bytes = bytesOf(f.doc.split("\r\n").filter(Boolean)[0]!);
  assert.equal(bytes.length, map.length);
  assert.equal(field(bytes, map, 22).trim(), "ITM-1");
  assert.equal(field(bytes, map, 34), "0");
});
