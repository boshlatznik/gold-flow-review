// סריקת חשבשבת (בעלים, 29.10.2026: "תסרוק את התיקייה וה DATA BASE של חשבשבת"): הסקריפט שרץ על השרת קורא בלבד — אף
// פקודת SQL שכותבת, עמודות סיסמה לא נקראות, ו־BOM כדי ש־Windows PowerShell יקרא את העברית.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const script = readFileSync("public/hashavshevet/hash-scan.ps1", "utf8");

test("Hashavshevet scan is read-only: only SELECT queries, password columns skipped, no files written but the report, BOM for PowerShell 5.1", () => {
  assert.equal(script.charCodeAt(0), 0xfeff, "BOM");
  const queries = [...script.matchAll(/Query \$cn "([^"]+)"/g)].map((m) => m[1]!);
  assert.ok(queries.length >= 6, `queries: ${queries.length}`);
  for (const q of queries) assert.match(q, /^select /i, q);
  assert.doesNotMatch(script, /\b(insert|update|delete|drop|alter|truncate|exec|execute)\s+(into|from|table|database|proc|sp_|\[)/i, "no write statements");
  assert.match(script, /\$secret = "pass\|pwd\|secret\|token\|סיסמ"/);
  assert.match(script, /if \(\$col\.ColumnName -match \$secret\) \{ \$obj\[\$col\.ColumnName\] = "\(לא נקרא\)"/, "password columns are not read");
  // the old system's database is not read (only listed)
  assert.match(script, /GOLD_LETTER_PLMS\|ReportServer/);
  // writes: only the report (Out-File) — no Set-Content / Remove-Item / New-Item / Copy-Item
  assert.equal([...script.matchAll(/Out-File/g)].length, 1);
  assert.doesNotMatch(script, /\b(Set-Content|Add-Content|Remove-Item|New-Item|Copy-Item|Move-Item|Rename-Item|Start-Process)\b/);
});
