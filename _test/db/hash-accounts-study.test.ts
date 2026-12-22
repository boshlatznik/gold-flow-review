// hash-accounts-study.ps1 (the owner 13.12.2026: open a new customer by writing the account straight into the table "רק אם אתה בטוח ובדקת איך
// ניראות הטבלאות של לקוחות אחרים, ולא תשבש שום דבר!"): the check before any such write. It only reads: every query is a SELECT, nothing in
// Hashavshevet or on the server's disk changes except the one result file, nothing is sent anywhere, and personal columns never show a value.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const script = readFileSync("public/hashavshevet/hash-accounts-study.ps1", "utf8");

test("the accounts study only reads: every query is a SELECT, no writing SQL, only the result file is written, nothing is sent", () => {
  assert.equal(script.charCodeAt(0), 0xfeff, "BOM for PowerShell 5.1 (Hebrew in the script)");
  const queries = [...script.matchAll(/Query\s+"([^"]+)"/g)].map((m) => m[1]!);
  assert.ok(queries.length >= 15, `queries: ${queries.length}`);
  for (const q of queries) assert.match(q, /^select\s/i, q);
  assert.doesNotMatch(script, /\b(insert\s+into|update\s+dbo|delete\s+from|drop\s+table|alter\s+table|truncate|exec\s+sp_|ExecuteNonQuery|ExecuteScalar|begin\s+tran)\b/i, "no writing SQL");
  assert.doesNotMatch(script, /Remove-Item|Move-Item|Copy-Item|Rename-Item|New-Item|Set-Content|Add-Content|Out-File|Start-Process|schtasks|Register-ScheduledTask|Set-ScheduledTask/i, "no file or task changes");
  const writes = [...script.matchAll(/WriteAllText\(([^,]+),/g)].map((m) => m[1]!.trim());
  assert.deepEqual([...new Set(writes)], ["$Out"], "the only write is the result file");
  assert.doesNotMatch(script, /Invoke-RestMethod|Invoke-WebRequest|Net\.WebClient|HttpClient/, "nothing is sent anywhere");
  assert.match(script, /Application Name=GOLD FLOW accounts study \(read only\)/);
  assert.match(script, /Integrated Security=True/);
  assert.doesNotMatch(script, /nhs_[0-9a-f]{48}/, "no token in the script");
});

test("personal columns never show a value, trigger code is masked, and the samples compare related tables by count only", () => {
  // name, phone, address, tax id, bank, mail, remarks: only filled / empty
  assert.match(script, /\$personal = '\(\?i\)name\|phone\|tel\|fax\|mail\|addr\|city\|street\|zip\|post\|country\|tax\|vat\|bank/);
  assert.match(script, /if \(\$c\.name -match \$personal\) \{ \$part \+= " \(personal: values not shown\)" \}/);
  assert.match(script, /Add \(Mask \(\[string\]\$r\.code\)\)/);
  // section C reads counts per key, never the rows themselves
  assert.match(script, /select \[\$\(\$rel\.col\)\] as k, count\(\*\) as n from \$\(\$rel\.table\)/);
  // customers only (sort group 100-199), and a sample of accounts with no document and no ledger move
  assert.match(script, /a\.SortGroup between 100 and 199\$noDocs/);
  assert.match(script, /not exists \(select 1 from dbo\.Stock s where s\.AccountKey = a\.AccountKey\)/);
  assert.match(script, /not exists \(select 1 from dbo\.JurnalTransMoves j where j\.AccountKey = a\.AccountKey\)/);
});

test("the key section uses the same rule as nextAccountKeys: after the highest taken key whose next number is free", () => {
  assert.match(script, /a\.AccountKey between '10000' and '19998' and not exists \(select 1 from dbo\.Accounts b where b\.AccountKey = cast\(cast\(a\.AccountKey as int\) \+ 1 as varchar\(6\)\)\) order by a\.AccountKey desc/);
});
