// כרטיסים חדשים לחשבשבת (בעלים 30.10.2026: "החשבשבת צריכה לקלוט לקוחות חדשים \ פריטים חדשים"; "לקוחות בין 10000-19999 —
// תבדוק מספר אחרון בחשבשבת ותוסיף"): HESHIN לחשבונות, ITEMIN לפריטים — PRM של מיקום התחלה–סוף, והמפתח הבא בטווח.
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildHashAccounts, buildHashItems, nextAccountKeys } from "@/lib/mes/hash-cards";

const fields = (prm: string) => prm.split("\r\n").filter(Boolean).map((l) => l.split(/\s+/).map(Number) as [number, number]);
const cut = (line: string, [from, to]: [number, number]) => line.slice(from - 1, to);

test("HESHIN (new customer accounts): key, name, sort 100, phone, address, city, agent, VAT number and tax id at from–to positions; a 9-digit company number is also the עוסק מורשה", () => {
  const { dat, prm } = buildHashAccounts([
    { key: "11745", name: 'לקוח חדש בע"מ', sortCode: 100, phone: "03-1234567", address: "הבנאי 3", city: "מודיעין", agent: 8, taxId: "516-434-669", email: "a@b.co" },
    { key: "11746", name: "עוסק קטן", sortCode: 100, phone: "", address: "", city: "", agent: 0, taxId: "12345678", email: "" },
  ]);
  const f = fields(prm);
  assert.equal(f.length, 85, "85 PRM lines, as the official HESHIN template (84 CRLF + the last row without one)");
  const rows = dat.split("\r\n").filter(Boolean);
  assert.equal(rows.length, 2);
  assert.equal(f[0]![0], rows[0]!.length, "line 1 = the record length");
  const at = (line: number) => f[line - 1]!;
  assert.deepEqual([at(2), at(3), at(4)], [[1, 15], [16, 65], [66, 74]]);
  assert.equal(cut(rows[0]!, at(2)).trim(), "11745");
  assert.equal(cut(rows[0]!, at(3)).trim(), 'לקוח חדש בע"מ');
  assert.equal(cut(rows[0]!, at(4)).trim(), "100");
  assert.equal(cut(rows[0]!, at(7)).trim(), "הבנאי 3");
  assert.equal(cut(rows[0]!, at(9)).trim(), "מודיעין");
  assert.equal(cut(rows[0]!, at(27)).trim(), "8", "the customer's agent");
  assert.equal(cut(rows[0]!, at(30)), "519000236", "עוסק מורשה (9 digits)");
  assert.equal(cut(rows[0]!, at(64)).trim(), "519000236");
  assert.equal(cut(rows[1]!, at(30)).trim(), "0", "not 9 digits — not a VAT number");
  assert.equal(cut(rows[1]!, at(64)).trim(), "12345678", "kept as the id");
  assert.deepEqual(at(5), [0, 0], "fields not sent stay 0 0");
  // positions run on with no overlap
  const used = f.slice(1).filter(([a]) => a > 0).sort((x, y) => x[0] - y[0]);
  used.forEach(([a, b], i) => i && assert.equal(a, used[i - 1]![1] + 1, `${a}-${b}`));
});

test("ITEMIN (new items): the item key is the order's item code, the name, the sort code and the unit", () => {
  const { dat, prm } = buildHashItems([{ key: "BOX1632", name: "מארז 150/150/40 - Dot160789", sortCode: 0, unit: "יח" }]);
  const f = fields(prm);
  assert.equal(f.length, 77, "77 PRM lines, as the official ITEMIN template");
  const row = dat.split("\r\n")[0]!;
  assert.equal(f[0]![0], row.length);
  assert.deepEqual([f[1], f[2]], [[1, 20], [21, 120]]);
  assert.equal(cut(row, f[1]!).trim(), "BOX1632");
  assert.equal(cut(row, f[2]!).trim(), "מארז 150/150/40 - Dot160789");
  assert.equal(cut(row, f[6]!).trim(), "יח");
  assert.equal(buildHashItems([]).dat, "", "nothing new — an empty file");
});

test("next customer keys (owner 30.10): after the highest key used in 10000–19999 (in Hashavshevet or on a card), never a used one; outside the range is ignored; a full range gives null", () => {
  assert.deepEqual(nextAccountKeys(["10101", "11744", "10434", "20000", "abc", "9999", " 11000 "], 2), ["11745", "11746"]);
  assert.deepEqual(nextAccountKeys([], 1), ["10000"]);
  assert.deepEqual(nextAccountKeys(["11744", "11745"], 1), ["11746"]);
  // the owner 13.12 (M00441): a reserved key at the end of the range does not stop new customers — the next after the last in the sequence
  assert.deepEqual(nextAccountKeys(["10425", "10439", "12009", "19999"], 1), ["12010"]);
  assert.deepEqual(nextAccountKeys(["12009", "12011", "19998", "19999"], 2), ["12012", "12013"], "the run after the last free one, skipping taken keys");
  assert.deepEqual(nextAccountKeys(["19999"], 1), ["10000"]);
  assert.deepEqual(nextAccountKeys(["19998"], 2), ["10000", "10001"]);
  assert.equal(nextAccountKeys(Array.from({ length: 10000 }, (_, i) => String(10000 + i)), 1), null, "the range is really full");
});

test("next customer key (the owner 14.12): the office's sequence goes on — OT2016 on 14.12 picked 16001 after a lone 16000; now 12237 after 12234-12236", () => {
  const ot2016 = ["10000", "10431", "11074", "12222", "12223", "12233", "12234", "12235", "12236", "12299", "12999", "15000", "16000", "19999"];
  assert.deepEqual(nextAccountKeys(ot2016, 1), ["12237"]);
  assert.deepEqual(nextAccountKeys(ot2016, 3), ["12237", "12238", "12239"]);
  // our own card 16001 (saved before) next to 16000 is not a sequence of the office
  assert.deepEqual(nextAccountKeys([...ot2016, "16001"], 1), ["12237"]);
  // a run that ends where the next is taken goes on after it, never over a taken key
  assert.deepEqual(nextAccountKeys(["12234", "12235", "12236", "12238", "16000"], 2), ["12237", "12239"]);
});
