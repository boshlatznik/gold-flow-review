// תיקון חירום 2 לחשבשבת (23.11), הסוכן — בקומיט נפרד, ויוצא רק באישור מפורש של הבעלים (hash-sync.ps1 מתעדכן מהאתר לפני כל ריצה;
// gil-import.vbs הוסר 13.12, הקליטה ב־MAIN SERVER). בדיקה סטטית של הסקריפטים (אין PowerShell ב־Linux CI).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { MASOFON_MISSING_FILE, MASOFON_MISSING_ITEM, MASOFON_VAT_FLAG } from "@/lib/mes/rules/masofon-err";
// הכתיבה היחידה של הסוכן (כרטיסי פריט ב־dbo.Items, the owner 25.11) מסומנת בקובץ; הבדיקות כאן על כל השאר
import { withoutItemCards } from "./hash-agent-script.ts";

const script = withoutItemCards(readFileSync("public/hashavshevet/hash-sync.ps1", "utf8").replace(/\r\n/g, "\n"));

test("agent: the Err patterns in hash-sync.ps1 are the same three as in rules/masofon-err.ts", () => {
  // PowerShell's -match and JS RegExp agree on these (\s, literal Hebrew)
  for (const re of [MASOFON_MISSING_FILE, MASOFON_MISSING_ITEM, MASOFON_VAT_FLAG]) {
    assert.ok(script.includes(`'${re.source}'`), `${re.source} is in the script`);
  }
});

test("agent: after every import the Err log is scanned; the missing-PRM alert is raised once per run; a note that was not found is failed with the real Masofon2 text", () => {
  assert.match(script, /function Scan-ErrLog/);
  assert.match(script, /function Raise-MissingPrm/);
  assert.match(script, /if \(\$script:PrmAlerted\) \{ return \}\n\s+\$script:PrmAlerted = \$true/, "the alert goes once per run of the script");
  assert.match(script, /kind = "missing-prm"/);
  // every import (item cards, customer cards, notes, purchase orders, the probe) goes through Invoke-Import, which scans; a batch found at the start of a run is scanned too
  const importer = script.slice(script.indexOf("function Invoke-Import"), script.indexOf("function Report-Orders"));
  assert.match(importer, /Scan-ErrLog \$run\.started \$dir/);
  assert.match(script, /\$run = Invoke-Import "orders" \$dir/);
  assert.match(script, /Scan-ErrLog \$since \$ImportDir/);
  assert.doesNotMatch(script, /& cmd\.exe/, "the run file is never started outside Invoke-RunFile");
  // the reason on a note that was not found
  assert.match(script, /Why-NotFound "לא נמצאה בחשבשבת אחרי הקליטה — ראו את יומן השגיאות של Masofon2"/);
  assert.match(script, /error = \$reason; errLog = \$errLog/);
  assert.match(script, /error = \(Why-NotFound "לא נמצאה בחשבשבת אחרי הקליטה"\)/);
  assert.match(script, /return "Masofon2: /);
  // the log text itself still goes with the failure (#106)
  assert.match(script, /errLog = \$errLog/);
});

test("agent: only 'file does not exist' raises the alert (item key / VAT flag stay in the log and the note's reason); the report carries the folder listing, run file and full Err files", () => {
  const scan = script.slice(script.indexOf("function Scan-ErrLog"), script.indexOf("function Why-NotFound"));
  assert.match(scan, /if \(\$f\.missingFile\.Count\) \{/);
  assert.doesNotMatch(scan, /missingItem\.Count\) \{\s*\[void\]|-or \$f\.missingItem/, "the item key never raises the alert");
  assert.equal((scan.match(/Raise-MissingPrm/g) ?? []).length, 1);
  assert.match(scan, /Raise-MissingPrm \(\(@\(\$f\.missingFile\)/);
  assert.match(script, /function Get-Diag/);
  assert.match(script, /Call "report" @\{ batch = \$batch; results = \$results; error = \$problem; run = \$script:LastRun; diag = \(Get-Diag\) \}/);
  assert.match(script, /kind = "missing-prm"; diag = \(Get-Diag\)/);
  assert.match(script, /"C:\\Hash7\\goldflow\.bat"/);
  assert.match(script, /function Hide-Secrets/);
});

test("agent: before an import the three PRM files are checked in the folder and at the path Masofon2 uses (logged, one alert if one is missing, the import itself is not blocked); read-only against Hashavshevet's SQL", () => {
  assert.match(script, /function Get-PrmState/);
  assert.match(script, /"HESHIN\.PRM", "ITEMIN\.PRM", "IMOVEIN\.PRM", "HESHIN\.DAT", "ITEMIN\.DAT", "IMOVEIN\.DOC"/);
  assert.match(script, /\$ImportShare = "\\\\main_server\\hash\\rep\\goldflow"/);
  const invoke = script.slice(script.indexOf("function Invoke-Import"), script.indexOf("function Invoke-Import") + 900);
  assert.ok(invoke.indexOf("Get-PrmState") < invoke.indexOf("Invoke-RunFile"), "checked before the run file starts");
  assert.match(invoke, /if \(\$lacking\.Count\) \{ Raise-MissingPrm \(\$lacking -join " \| "\) \}/);
  assert.doesNotMatch(invoke.slice(0, invoke.indexOf("Invoke-RunFile")), /return|exit/, "the check never blocks: Masofon2 itself says which file it did not find");
  // the network path is checked only when the run file really uses it: on the server itself the files are read from the local disk
  assert.match(script, /if \(-not \(\[string\]\(Get-RunFileText\)\)\.ToLower\(\)\.Contains\(\$ImportShare\.ToLower\(\)\)\) \{ return \$issues \}/);
  assert.doesNotMatch(script, /\b(insert|update|delete)\s+(into\s+)?dbo\./i, "nothing is written to Hashavshevet's SQL");
});

test("agent: the run file is still found by its absolute path, and nothing new lands in the import folder or on MAIN_SERVER besides the interface files", () => {
  assert.match(script, /\$ImportBat = \(Join-Path \$env:ProgramData "GoldFlow\\gold-flow-import\.bat"\)/);
  assert.match(script, /\$psi\.Arguments = "\/d \/c `"`"\$ImportBat`" > `"\$outFile`" 2>&1`""/);
  // run.ps1's text (Get-RunnerText, audit 10.12.2026 #7) keeps the previous hash-sync.ps1 next to itself, in its own folder ($here), never a shared one
  const runner = script.slice(script.indexOf("function Get-RunnerText"), script.indexOf("function Install-Runner"));
  assert.ok(runner.length > 1000);
  for (const copy of runner.match(/Copy-Item[^\n]*/g) ?? []) assert.match(copy, /^Copy-Item -LiteralPath \$(cur|prev) -Destination \$(prev|cur) -Force$/, copy);
  assert.match(runner, /\$prev = Join-Path \$here "hash-sync\.prev\.ps1"/);
  assert.doesNotMatch(script.replace(runner, ""), /Copy-Item|\.bat['"]\s*\|\s*Set-Content/, "no script or bat is written into a shared folder");
});

