// HESHIN / ITEMIN בלי רשומות (יום בלי לקוח או פריט חדש, וההזמנות רכש שמצרפות קבצים ריקים): ה־PRM חייב לתאר את המבנה — אורך הרשומה ומפת השדות —
// ולא "0" בשורה 1. "Heshin.prm 25" ביומן Masofon2, וההתראה הכוזבת על PRM חסר, באו מזה. ה־DAT נשאר ריק.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { buildHashAccounts, buildHashItems } from "@/lib/mes/hash-cards";
import { buildHashMove } from "@/lib/mes/hashavshevet";
import { asExportAtZero } from "./hash-export-shekel.ts";
import { withLineDetails } from "./hash-line-details-layout.ts";

test("an empty HESHIN has a real PRM: the record length and all 85 rows (the official template) of the field map, the same map as a file with a record, and an empty DAT", () => {
  const account = { key: "10435", name: "לקוח", sortCode: 100, phone: "", address: "", city: "", agent: 0, taxId: "", email: "" };
  const empty = buildHashAccounts([]);
  const full = buildHashAccounts([account]);
  assert.equal(empty.dat, "");
  assert.ok(Number(empty.prm.split("\r\n")[0]) > 0, "line 1 is the record length, never 0");
  assert.equal(empty.prm.split("\r\n").filter(Boolean).length, 85);
  assert.equal(empty.prm, full.prm);
  assert.notEqual(empty.prm.split("\r\n")[1], "0  0", "the key field (row 2) is mapped");
  assert.equal(Number(empty.prm.split("\r\n")[0]), full.dat.split("\r\n")[0]!.length, "the length is the record's");
});

test("an empty ITEMIN has a real PRM: 134 characters, all 77 rows (the official template), the sort code on row 5 (columns 121–129), the same map as a file with a record, and an empty DAT — sort code 0 stays valid", () => {
  const empty = buildHashItems([]);
  const full = buildHashItems([{ key: "ITM-1", name: "x", sortCode: 0, unit: "יח" }]);
  assert.equal(empty.dat, "");
  assert.equal(Number(empty.prm.split("\r\n")[0]), 134);
  assert.equal(empty.prm.split("\r\n").filter(Boolean).length, 77);
  assert.equal(empty.prm.split("\r\n")[4], "121 129");
  assert.equal(empty.prm, full.prm);
  // 0 is a real sort code at this plant (all existing items use it): it is written as it is
  const [from, to] = full.prm.split("\r\n")[4]!.split(" ").map(Number) as [number, number];
  assert.equal(full.dat.slice(from - 1, to), "        0");
});

test("the files a purchase order sends beside its IMOVEIN (empty HESHIN and ITEMIN) carry the same real PRMs", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync("src/modules/purchasing/server/hash-send.server.ts", "utf8");
  assert.match(src, /buildHashAccounts\(\[\]\)/);
  assert.match(src, /buildHashItems\(\[\]\)/);
});

test("the PRMs come from a fixed layout, not from the first record: ITEMIN 77 rows / HESHIN 85 rows, the record length convention of IMOVEIN (CRLF not counted), every row outside the used fields is '0  0'", () => {
  const items = buildHashItems([]).prm.split("\r\n").filter(Boolean);
  const accounts = buildHashAccounts([]).prm.split("\r\n").filter(Boolean);
  assert.equal(items.length, 77);
  assert.equal(accounts.length, 85);
  assert.equal(accounts[84], "0  0", "row 85 (credit-software type, edition 2022) is not used");
  assert.deepEqual(items.map((r, i) => (r === "0  0" ? 0 : i + 1)).filter(Boolean), [1, 2, 3, 5, 7]);
  assert.deepEqual(accounts.map((r, i) => (r === "0  0" ? 0 : i + 1)).filter(Boolean), [1, 2, 3, 4, 6, 7, 9, 27, 30, 38, 64]);
  // the same PRM whatever the first record holds (long / empty / odd text)
  const odd = buildHashItems([{ key: "א".repeat(40), name: "😀".repeat(120), sortCode: 999_999_999, unit: "x".repeat(9) }]);
  assert.equal(odd.prm, buildHashItems([]).prm);
  // the record length excludes the line break, like IMOVEIN's
  const rec = buildHashItems([{ key: "ITM-1", name: "x", sortCode: 0, unit: "יח" }]).dat.split("\r\n")[0]!;
  assert.equal(Number(items[0]), rec.length);
  const move = buildHashMove([], "2026-11-12");
  assert.equal(move.prm.split("\r\n").filter(Boolean).length, 87, "IMOVEIN keeps its 87 rows");
});

test("IMOVEIN output is byte-identical to main (golden generated from main be14db42: local and empty); the foreign file is the golden in its currency with the rate, at price 0 (the owner 24.11 23:31; Stock.023 25.11); since the owner 25.11 row 71 holds the line's details (none here) instead of the job number — every other byte as in the golden", () => {
  const golden = JSON.parse(readFileSync("_test/golden/hash-imovein-main.json", "utf8")) as Record<"local" | "foreign" | "empty", { doc: string; prm: string }>;
  const base = { customerKey: "10434", customerName: "לקוח ג", address: "הרצל 1", city: "חיפה", phone: "04-1234567", email: "a@b.co", contact: "דנה", docNo: 2600100, orderRef: 0, customerOrder: "PO-262710", date: "2026-11-12", details: "מכסה", itemCode: "IT-1", altKey: "DOT167362", itemName: "קופסה", qty: 11028, price: 7.3, jobNo: "1003335", lineNo: 1 };
  assert.deepEqual(buildHashMove([base, { ...base, price: 0.466498, itemCode: "IT-2", lineNo: 2 }], "2026-11-12"), withLineDetails(golden.local));
  assert.deepEqual(buildHashMove([{ ...base, foreign: true, currency: "USD", rate: 3.106, price: 1.23456 }], "2026-11-12"), withLineDetails(asExportAtZero(golden.foreign)));
  assert.deepEqual(buildHashMove([], "2026-11-12"), withLineDetails(golden.empty));
});
