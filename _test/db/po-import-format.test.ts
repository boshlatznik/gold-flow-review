// הזמנת רכש לחשבשבת, לפי המפרט הרשמי של H-ERP (stockfromtext.pdf, דף ממשק "קלט תנועות מלאי"; 22.11.2026):
// 1. הקובץ: הדוגמה של שתי שורות, בית אחר בית — cp1255, CRLF אחרי כל רשומה (גם האחרונה), שורה 4 (סוג מסמך) ברוחב 3.
// 2. יומן השגיאות של Masofon2 (goldflow.bat.err) מגיע למסך ההזמנה; "מסמך זה כבר נקלט בעבר" אינו כשל (פסילת כפילות פעילה).
// 3. הסקריפט: הקובץ עובר לארכיון רק אחרי קליטה מוצלחת, וקובץ שלא נקלט נשמר.
// הצפוי נבנה כאן ידנית מטבלת השדות שבמפרט (לא מקוד הייצור), כדי שהבדיקה תתפוס שינוי במבנה.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { encode1255 } from "@/lib/mes/hashavshevet";
import { failureWhy, masofonError } from "@/modules/purchasing/rules/masofon-err";
import { buildPoFile, PO_TYPE_WIDTH, type PoFileOrder } from "@/modules/purchasing/rules/po-file";
// הכתיבה היחידה של הסוכן (כרטיסי פריט ב־dbo.Items, the owner 25.11) מסומנת בקובץ; הבדיקות כאן על כל השאר
import { withoutItemCards } from "./hash-agent-script.ts";

// הדוגמה של המפרט: ספק 21728, הזמנה 26900030, 22/11/2026, אספקה בכותרת 01/12/2026; שתי שורות בשקלים (הדרך של הסוכן: בלי שורה 27)
const EXAMPLE: PoFileOrder = {
  supplierKey: "21728",
  number: 26900030,
  docDate: "2026-11-22",
  details: "הזמנת רכש 26/R00030 - דוגמה",
  due: "2026-12-01",
  noRate: true,
  lines: [
    { itemKey: "MIT530", itemName: 'דיו כסף מטאלי 1 ק"ג', qty: 2, price: 29.64, currency: 'ש"ח', unit: "קג", due: null },
    { itemKey: "MIT531", itemName: 'דיו זהב מטאלי 1 ק"ג', qty: 5, price: 31.2, currency: 'ש"ח', unit: "קג", due: "2026-12-08" },
  ],
  rates: {},
};

const pad = (s: string, n: number) => [...s].length > n ? [...s].slice(0, n).join("") : s + " ".repeat(n - [...s].length);
const right = (s: string, n: number) => " ".repeat(n - s.length) + s;

/** הרשומה של המפרט: (שורה ב־PRM, רוחב, ערך) — בסדר הרשומה */
function record(line: { key: string; name: string; qty: string; price: string; unit: string; no: string; due: string }): [number, number, string][] {
  return [
    [2, 15, pad("21728", 15)],
    [3, 9, right("26900030", 9)],
    [4, 3, right("34", 3)],
    [9, 10, "22/11/2026"],
    [10, 10, "22/11/2026"],
    [12, 9, right("1", 9)],
    [13, 250, pad("הזמנת רכש 26/R00030 - דוגמה", 250)],
    [18, 5, "18.00"],
    [19, 2, right("1", 2)],
    [20, 4, pad('ש"ח', 4)],
    [22, 20, pad(line.key, 20)],
    [23, 10, right(line.qty, 10)],
    [24, 10, right(line.price, 10)],
    [25, 4, pad('ש"ח', 4)],
    [28, 100, pad(line.name, 100)],
    [29, 5, pad(line.unit, 5)],
    [34, 1, "0"],
    [54, 9, right(line.no, 9)],
    [55, 9, right("0", 9)],
    [61, 9, right("0", 9)],
    [83, 10, line.due],
  ];
}

test("the 2-line example of the spec, byte for byte: 504-character records, Windows-1255, CRLF after every record including the last; the PRM has 87 lines with the document type in 25-27", () => {
  assert.equal(PO_TYPE_WIDTH, 3, "the official width of PRM row 4");
  const recs = [
    record({ key: "MIT530", name: 'דיו כסף מטאלי 1 ק"ג', qty: "2.000", price: "29.640", unit: "קג", no: "1", due: "01/12/2026" }),
    record({ key: "MIT531", name: 'דיו זהב מטאלי 1 ק"ג', qty: "5.000", price: "31.200", unit: "קג", no: "2", due: "08/12/2026" }),
  ];
  // ה־PRM: כל שדה "מ עד" לפי מקומו ברשומה
  const prm = Array.from({ length: 87 }, () => "0  0");
  let pos = 1;
  for (const [row, width] of recs[0]!) {
    prm[row - 1] = `${pos} ${pos + width - 1}`;
    pos += width;
  }
  const length = pos - 1;
  assert.equal(length, 504);
  prm[0] = String(length);
  const wantDoc = `${recs.map((r) => r.map((f) => f[2]).join("")).join("\r\n")}\r\n`;
  const wantPrm = `${prm.join("\r\n")}\r\n`;
  for (const r of recs) assert.equal(r.reduce((n, f) => n + f[1], 0), 504);

  const got = buildPoFile(EXAMPLE);
  assert.equal(got.length, 504);
  assert.equal(got.prm, wantPrm);
  assert.equal(got.doc, wantDoc);
  // הבתים: cp1255, בית לכל תו, CRLF אחרי כל רשומה
  const bytes = Buffer.from(encode1255(got.doc));
  assert.equal(bytes.length, 2 * (504 + 2));
  assert.deepEqual([...bytes.subarray(-2)], [0x0d, 0x0a], "CRLF after the last record too");
  assert.deepEqual([...bytes.subarray(504, 506)], [0x0d, 0x0a]);
  assert.equal(bytes.subarray(24, 27).toString("latin1"), " 34", "document type 34, right-aligned in 3");
  assert.deepEqual([...bytes.subarray(313, 317)], [0xf9, 0x22, 0xe7, 0x20], 'document currency ש"ח in cp1255');
  assert.equal(bytes.length, Buffer.from(encode1255(wantDoc)).length);
  assert.ok(Buffer.from(encode1255(wantDoc)).equals(bytes), "the same bytes");
  // ה־PRM: ASCII, 87 שורות, CRLF אחרי כל שורה
  const prmBytes = Buffer.from(got.prm, "latin1");
  assert.equal(prmBytes.toString("latin1").split("\r\n").length, 88, "87 lines and the empty tail after the last CRLF");
  assert.ok([...prmBytes].every((b) => b < 0x80), "ASCII only");
  assert.deepEqual(got.prm.split("\r\n").slice(0, 5), ["504", "1 15", "16 24", "25 27", "0  0"]);
  assert.equal(got.prm.split("\r\n")[82], "495 504", "row 83: the line delivery date is the last field");
});

test("the receipt (23) and the invoice (7) keep the 2-character document type that was taken live on 16.11; only the purchase order takes the official 3", () => {
  const receipt = buildPoFile({ ...EXAMPLE, code: 23 });
  assert.equal(receipt.length, 503);
  assert.equal(receipt.prm.split("\r\n")[3], "25 26");
  assert.equal(receipt.doc.slice(24, 26), "23");
});

test("the Masofon2 error log reaches the order: the real reason is shown, a duplicate refusal is not a failure, an empty log says so, and an old or empty file adds nothing", () => {
  const stock100 = "Stock100 מטבע המסמך חייב להיות זהה למטבע המוביל\r\nשורה 2\r\nStock100 מטבע המסמך חייב להיות זהה למטבע המוביל\r\n\r\n";
  const a = masofonError(stock100);
  assert.deepEqual([a.duplicate, a.text], [false, "Stock100 מטבע המסמך חייב להיות זהה למטבע המוביל | שורה 2"]);
  assert.equal(failureWhy("לא נמצאה בחשבשבת אחרי הקליטה", stock100), "לא נמצאה בחשבשבת אחרי הקליטה · יומן Masofon2: Stock100 מטבע המסמך חייב להיות זהה למטבע המוביל | שורה 2");
  // כפילות (פסילת מסמכים שיגרמו לכפילות — DISQUALIFICATIONOFDUPLICATION=YES בקובץ ההפעלה)
  assert.equal(masofonError("מסמך זה כבר נקלט בעבר: 26900030").duplicate, true);
  assert.equal(masofonError("The document has already been imported").duplicate, true);
  assert.equal(masofonError(stock100).duplicate, false);
  // ריק: לא ממציאים סיבה
  assert.deepEqual(masofonError("  \r\n \r\n"), { duplicate: false, text: "" });
  assert.deepEqual(masofonError(null), { duplicate: false, text: "" });
  assert.equal(failureWhy("לא נמצאה בחשבשבת אחרי הקליטה", ""), "לא נמצאה בחשבשבת אחרי הקליטה (ביומן Masofon2 אין שגיאה חדשה)");
  // ארוך: נחתך
  assert.ok(masofonError("x".repeat(2000)).text.length <= 500);
});

test("the agent script: the Masofon2 error log is read (cp1255, only what was written after the run began) and sent with the report; the taken file is archived to done\\ only when every order was found, and kept in failed\\ with the log otherwise; it still only reads SQL", () => {
  const script = withoutItemCards(readFileSync("public/hashavshevet/hash-sync.ps1", "utf8"));
  assert.match(script, /\[string\]\$ErrDir = "C:\\hash\\rep\\Err"/);
  // also the timestamped copies goldflow.bat.err.DMY-….LOG (#169, 24.11: Masofon2 on the former IT person's PC writes only those)
  assert.match(script, /Get-ErrLogs "goldflow\.bat\*\.err\*"/);
  assert.match(script, /\$_\.LastWriteTime -ge \$since/, "only the log of this run");
  assert.match(script, /GetEncoding\(1255\)/);
  assert.match(script, /errLog = \$errLog/, "sent with the report");
  assert.match(script, /function Archive-Import\(\[bool\]\$ok, \[string\]\$errText\)/);
  assert.match(script, /\$\(if \(\$ok\) \{ "done" \} else \{ "failed" \}\)/);
  assert.match(script, /\$found = Report-Orders[\s\S]{0,400}Archive-Import \$found/, "archived after the report, by its outcome");
  // לא נמחק עוד בלי לדעת אם נקלט: אין Remove-Item של הקובץ בהזמנות הרכש אחרי הרצת ה־bat
  const po = script.slice(script.indexOf("function Send-Orders"), script.indexOf("\ntry {"));
  assert.doesNotMatch(po, /Remove-Item -LiteralPath \$Doc/, "a failed file is not deleted");
  for (const q of [...script.matchAll(/Query\s+"([^"]+)"/g)].map((m) => m[1]!)) assert.match(q, /^select\s/i, q);
  assert.doesNotMatch(script, /\b(insert\s+into|update\s+dbo|delete\s+from|ExecuteNonQuery)\b/i);
});

test("the owner 13.12, 26/P00014: the run file's echo lines and the empty step lines no longer fill the 500 characters, so what Masofon2 said about the notes (-6) reaches the note; a log with only echo lines is kept as it was", () => {
  const echo = (step: string, file: string) =>
    `[MAIN_SERVER_10304.goldflow.bat] --->OT2016 ${step} -c:\\hash\\rep\\goldflow\\${file}.dat -FixedLength -Ansi2Ansi -c:\\hash\\rep\\goldflow\\${file}.prm - -איש ה־IT לשעבר - -0 -0 - - - -`;
  const raw = [
    echo("-1", "heshin"),
    "[13/12/26 16:34:04] c:\\hash\\rep\\goldflow\\heshin.dat:",
    echo("-2", "itemin"),
    "[13/12/26 16:34:05] c:\\hash\\rep\\goldflow\\itemin.dat:",
    echo("-6", "imovein"),
    "[13/12/26 16:34:06] c:\\hash\\rep\\goldflow\\imovein.doc:",
    "Stock023 שגיאה בשורה 1 של המסמך 26100014",
  ].join("\r\n");
  assert.equal(masofonError(raw).text, "Stock023 שגיאה בשורה 1 של המסמך 26100014");
  assert.match(failureWhy("לא נמצאה בחשבשבת אחרי הקליטה", raw), /יומן Masofon2: Stock023 שגיאה בשורה 1 של המסמך 26100014$/);
  const onlyEcho = [echo("-6", "imovein"), "[13/12/26 16:34:06] c:\\hash\\rep\\goldflow\\imovein.doc:"].join("\r\n");
  assert.ok(masofonError(onlyEcho).text.startsWith("[MAIN_SERVER_10304.goldflow.bat] --->OT2016 -6"), "nothing else said: the echo stays, so the screen is not empty");
});
