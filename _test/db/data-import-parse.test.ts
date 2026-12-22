// Setup import wizard, the reading side (browser code, no database): encoding, header row, merged cells, Excel dates, numbers with commas,
// duplicates, chunked reading with progress. Listed in test:db (it needs the "@/" alias loader, not a database).
import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanDate, cleanNumber, cleanRecord, detectHeaderRow, fileChecks, nameKey, recordOf, autoMap, splitSites } from "@/lib/mes/rules/data-import";
import { decodeText, detectEncoding, looksRight, parseDelimited, parseXlsx, tableOf } from "@/lib/mes/import-parse";
import { BANNER_ROWS, CUSTOMER_CSV, MERGED_XLSX, buf, encode1255, utf16le, utf8 } from "./import-wizard-fixture.ts";

test("encoding: UTF-8 first, Windows-1255 when the bytes are not UTF-8, UTF-16 by its BOM", () => {
  assert.equal(detectEncoding(utf8(CUSTOMER_CSV)), "utf-8");
  assert.equal(detectEncoding(encode1255(CUSTOMER_CSV)), "windows-1255");
  assert.equal(detectEncoding(utf16le(CUSTOMER_CSV)), "utf-16le");
  assert.equal(decodeText(encode1255(CUSTOMER_CSV)), CUSTOMER_CSV.replace(/״/g, "״"));
  assert.equal(decodeText(utf16le(CUSTOMER_CSV)).replace(/^\uFEFF/, ""), CUSTOMER_CSV);
});

test("the Hebrew-looks-right check: wrong reading is flagged, and the toggle's other encoding fixes it", () => {
  const good = decodeText(encode1255("שם לקוח,עיר"));
  assert.equal(looksRight(good), true);
  // the same Windows-1255 bytes forced as UTF-8 give replacement marks
  const bad = decodeText(encode1255("שם לקוח,עיר"), "utf-8");
  assert.equal(looksRight(bad), false);
  // UTF-8 bytes forced as Windows-1255: Latin-looking garbage, flagged
  const mojibake = decodeText(utf8("שם לקוח,עיר"), "windows-1255");
  assert.equal(looksRight(mojibake), false);
  assert.equal(looksRight(decodeText(utf8("שם לקוח,עיר"))), true);
  assert.equal(looksRight("plain ascii only"), true);
});

test("a Windows-1255 CSV is read into the right customers", async () => {
  const rows = await parseDelimited(decodeText(encode1255(CUSTOMER_CSV)));
  const t = tableOf("", [], rows, "customers");
  assert.deepEqual(t.headers, ["שם לקוח", "ח.פ.", "עיר"]);
  assert.equal(t.rows[0]![0], "אקמה בע״מ".replace("״", "״"));
  assert.equal(t.rows.length, 2);
});

test("header row: a title banner above the real headers is skipped, and the first data row number is right", () => {
  assert.equal(detectHeaderRow("customers", BANNER_ROWS), 3);
  const t = tableOf("", [], BANNER_ROWS, "customers");
  assert.deepEqual(t.headers, ["שם לקוח", "ח.פ.", "עיר"]);
  assert.equal(t.rows.length, 2);
  assert.equal(t.firstRow, 5, "the first data row is row 5 of the table that was read (4 = header)");
  // a file that starts with its headers: row 0, data from row 2
  assert.equal(detectHeaderRow("customers", [["שם לקוח", "עיר"], ["א", "ב"]]), 0);
  assert.equal(tableOf("", [], [["שם לקוח", "עיר"], ["א", "ב"]], "customers").firstRow, 2);
  // headers of another tab still win over a data-looking line; no known header at all: the first wide row
  assert.equal(detectHeaderRow("items", [["x"], ["col a", "col b"], ["1", "2"]]), 1);
  assert.equal(detectHeaderRow("wip", [["מספר פקע", "לקוח", "מק״ט", "כמות", "תאריך אספקה", "תחנה"], ["1", "2", "3", "4", "5", "6"]]), 0);
});

test("merged cells in xlsx are filled down into the rows below", async () => {
  const book = await parseXlsx(buf(MERGED_XLSX()));
  assert.deepEqual(book.rows[2], ["אקמה בע״מ", "514000009", "ביאליק 5 עכו"]);
  assert.deepEqual(book.rows[3], ["אקמה בע״מ", "514000009", "נמל 3 אשדוד"]);
  assert.deepEqual(book.rows[4], ["בטא", "", "הנשיא 2 נתניה"], "a row outside the merge is untouched");
});

test("Excel dates: serial numbers (with a time part), dd/mm/yyyy, 2-digit years, ISO, month names; nonsense is refused", () => {
  assert.equal(cleanDate("46364"), "2026-12-08");
  assert.equal(cleanDate("46364.75"), "2026-12-08");
  assert.equal(cleanDate("08/12/2026"), "2026-12-08");
  assert.equal(cleanDate("08/12/2026 14:30"), "2026-12-08");
  assert.equal(cleanDate("8.12.26"), "2026-12-08");
  assert.equal(cleanDate("2026-12-08T00:00:00"), "2026-12-08");
  assert.equal(cleanDate("2026/12/08"), "2026-12-08");
  assert.equal(cleanDate("8 Dec 2026"), "2026-12-08");
  assert.equal(cleanDate("08-Dec-26"), "2026-12-08");
  assert.equal(cleanDate("31/02/2026"), "");
  assert.equal(cleanDate("soon"), "");
});

test("numbers with commas: thousands and decimals in both conventions; a non-whole quantity is refused", () => {
  for (const [raw, want] of [["1,200", "1200"], ["1.200", "1200"], ["1 200", "1200"], ["1,200.00", "1200"], ["1.200,00", "1200"], ["2,000,000", "2000000"], ["12000", "12000"], ["007", "7"], ["1,200 ", "1200"]]) {
    assert.equal(cleanNumber(raw!), want, raw);
  }
  for (const raw of ["12,5", "0.5", "abc", "", "1,2,x", "-5"]) assert.equal(cleanNumber(raw), "", raw);
  const rec = cleanRecord("wip", { legacyNo: "A1", customer: "x", item: "y", qty: "12,500", dueDate: "46364", station: "print" });
  assert.equal(rec.qty, "12500");
  assert.equal(rec.dueDate, "2026-12-08");
});

test("duplicates: customer number, then tax id, then the normalized name (Ltd / spacing / case) — each with its reason", () => {
  const rows = [
    { name: "אקמה בע״מ", taxId: "514000009", customerNo: "7" },
    { name: "אחר לגמרי", taxId: "", customerNo: "7" },
    { name: "שלישי", taxId: "514000009", customerNo: "" },
    { name: "אקמה", taxId: "", customerNo: "" },
    { name: "ACME Ltd.", taxId: "", customerNo: "" },
    { name: "acme  LTD", taxId: "", customerNo: "" },
    { name: "ייחודי", taxId: "", customerNo: "" },
  ].map((r) => cleanRecord("customers", { paymentTerms: "x", ...r }));
  const checks = fileChecks("customers", rows);
  assert.equal(checks[0], null);
  assert.deepEqual(checks[1], { code: "dup", of: 2, by: "no" });
  assert.deepEqual(checks[2], { code: "dup", of: 2, by: "tax" });
  assert.deepEqual(checks[3], { code: "dup", of: 2, by: "name" }, "'אקמה' equals 'אקמה בע״מ' once the company suffix is dropped");
  assert.equal(checks[4], null, "ACME is a different name");
  assert.deepEqual(checks[5], { code: "dup", of: 6, by: "name" });
  assert.equal(checks[6], null);
  assert.equal(nameKey("אקמה בע״מ"), nameKey("אקמה"));
  assert.equal(nameKey("בע״מ"), "", "a name that is only a suffix has no key");
});

test("the same open job twice in one file is a duplicate by its old number", () => {
  const mk = (legacyNo: string) => cleanRecord("wip", { legacyNo, customer: "c", item: "i", qty: "5", dueDate: "08/12/2026", station: "print" });
  const checks = fileChecks("wip", [mk("190001"), mk("190002"), mk(" 190001 ")]);
  assert.equal(checks[0], null);
  assert.deepEqual(checks[2], { code: "dup", of: 2, by: "job" });
});

test("every customer-card field and the item unit are mapped from their headers (he and en)", () => {
  const headers = ["שם לקוח", "תנאי תשלום", "שפת מסמכים", "מטבע", "חו״ל", "אינקוטרמס", "HS CODE", "מיילים לתעודות", "אופן אספקה", "מספר סוכן", "מקומות אספקה", "כתובת אספקה"];
  const m = autoMap("customers", headers);
  for (const k of ["name", "paymentTerms", "docLang", "currency", "foreign", "incoterms", "hsCode", "docsEmails", "deliveryMethod", "agentNo", "sites", "shipAddress"]) assert.ok((m[k] ?? -1) >= 0, k);
  const en = autoMap("customers", ["Customer", "Payment Terms", "Delivery Method", "Agent No", "Docs Emails", "Incoterms", "HS Code", "Currency", "Foreign"]);
  for (const k of ["paymentTerms", "deliveryMethod", "agentNo", "docsEmails", "incoterms", "hsCode", "currency", "foreign"]) assert.ok((en[k] ?? -1) >= 0, `en ${k}`);
  assert.ok((autoMap("items", ["תיאור", "יחידת מידה"]).unit ?? -1) >= 0);
  const rec = cleanRecord("customers", recordOf("customers", ["אקמה", "שוטף + 30", "אנגלית", "usd", "כן", "fob", "1234.56", "a@x.test; b@x.test", "איסוף עצמי", "12", "א 1 | ב 2\nא  1", "ג 3"], autoMap("customers", headers)));
  assert.equal(rec.deliveryMethod, "pickup");
  assert.equal(rec.agentNo, "12");
  assert.equal(rec.sites, "א 1 | ב 2");
  assert.deepEqual(splitSites("x 1;y 2 | X  1"), ["x 1", "y 2"]);
});

test("a big file is read in chunks and reports progress", async () => {
  const lines = ["שם לקוח,עיר"];
  for (let i = 0; i < 5000; i++) lines.push(`לקוח ${i},עיר ${i}`);
  const seen: number[] = [];
  const rows = await parseDelimited(lines.join("\n"), (n) => seen.push(n));
  assert.equal(rows.length, 5001);
  assert.ok(seen.length >= 4, `progress reported in chunks (${seen.length})`);
  assert.deepEqual(seen, [...seen].sort((a, b) => a - b));
});
