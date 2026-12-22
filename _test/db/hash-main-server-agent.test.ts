// הסוכן בשרת חשבשבת (public/hashavshevet/hash-sync.ps1) אחרי המעבר ל־MAIN_SERVER (CTO + הבעלים 23.11.2026) — בקומיט נפרד, כמו כל שינוי בסוכן:
// הוא מתעדכן מהאתר לפני כל ריצה. בדיקה סטטית (אין PowerShell ב־Linux CI); התחביר והרצת קובץ ההפעלה נבדקים ב־Windows PowerShell 5.1
// ב־.github/workflows/print-agent-check.yml. צד האתר: hash-main-server.test.ts.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
// הכתיבה היחידה של הסוכן (כרטיסי פריט ב־dbo.Items, the owner 25.11) מסומנת בקובץ; הבדיקות כאן על כל השאר
import { withoutItemCards } from "./hash-agent-script.ts";

const raw = withoutItemCards(readFileSync("public/hashavshevet/hash-sync.ps1", "utf8"));
const script = raw.replace(/^﻿/, "").replace(/\r\n/g, "\n");
const setup = readFileSync("public/hashavshevet/hash-sync-setup.ps1", "utf8").replace(/^﻿/, "").replace(/\r\n/g, "\n");
const part = (from: string, to: string) => script.slice(script.indexOf(from), script.indexOf(to, script.indexOf(from) + from.length));

/** סורק קטן של PowerShell: מחרוזות ('..' עם '' · ".." עם ` ו־$( ) מקונן), הערות (# ו־<# #>), ואז איזון סוגריים. שגיאת תחביר עוצרת את כל הקליטה */
function unbalanced(src: string): string[] {
  const stack: { c: string; line: number }[] = [];
  const errors: string[] = [];
  let i = 0;
  let line = 1;
  const n = src.length;
  const pop = (c: string) => {
    const open = ({ ")": "(", "}": "{", "]": "[" } as Record<string, string>)[c];
    const top = stack.pop();
    if (!top || top.c !== open) errors.push(`line ${line}: '${c}' closes ${top ? `'${top.c}' from line ${top.line}` : "nothing"}`);
  };
  const single = () => {
    i++;
    while (i < n) {
      if (src[i] === "\n") line++;
      if (src[i] === "'") {
        if (src[i + 1] === "'") i += 2;
        else return void i++;
      } else i++;
    }
    errors.push("unterminated ' string");
  };
  const double = () => {
    i++;
    while (i < n) {
      const ch = src[i];
      if (ch === "\n") line++;
      if (ch === "`") i += 2;
      else if (ch === '"') {
        if (src[i + 1] === '"') i += 2;
        else return void i++;
      } else if (ch === "$" && src[i + 1] === "(") {
        i += 2;
        code(")");
      } else i++;
    }
    errors.push('unterminated " string');
  };
  function code(until: string): void {
    const depth = stack.length;
    while (i < n) {
      const ch = src[i]!;
      if (ch === "\n") {
        line++;
        i++;
      } else if (ch === "`") i += 2;
      else if (ch === "<" && src[i + 1] === "#") {
        const end = src.indexOf("#>", i);
        line += src.slice(i, end < 0 ? n : end).split("\n").length - 1;
        i = end < 0 ? n : end + 2;
      } else if (ch === "#" && (i === 0 || /[\s;({]/.test(src[i - 1]!))) {
        while (i < n && src[i] !== "\n") i++;
      } else if (ch === "@" && (src[i + 1] === "'" || src[i + 1] === '"') && /\r?\n/.test(src.slice(i + 2, i + 4))) {
        // a here-string (@' … '@ / @" … "@): its text is not code; it ends at a line that starts with '@ or "@
        const end = src.indexOf(`\n${src[i + 1]}@`, i + 2);
        line += src.slice(i, end < 0 ? n : end + 1).split("\n").length - 1;
        i = end < 0 ? n : end + 3;
        if (end < 0) errors.push("unterminated here-string");
      } else if (ch === '"') double();
      else if (ch === "'") single();
      else if ("({[".includes(ch)) {
        stack.push({ c: ch, line });
        i++;
      } else if (")}]".includes(ch)) {
        if (until && ch === until && stack.length === depth) return void i++;
        pop(ch);
        i++;
      } else i++;
    }
    if (until) errors.push("unterminated $( in a string");
  }
  code("");
  for (const s of stack) errors.push(`line ${s.line}: '${s.c}' is never closed`);
  return errors;
}

test("agent: BOM and CRLF for PowerShell 5.1; every bracket and string closes; no '$name:' that PowerShell would read as a drive", () => {
  assert.equal(raw.charCodeAt(0), 0xfeff, "BOM");
  assert.deepEqual(unbalanced(script), []);
  assert.deepEqual(unbalanced(setup), []);
  // the scanner does see a missing bracket
  assert.notDeepEqual(unbalanced(script.replace("function Run-Timeout {", "function Run-Timeout")), []);
  const code = script
    .split("\n")
    .filter((l) => !l.trim().startsWith("#"))
    .join("\n");
  const drive = [...code.matchAll(/\$([A-Za-z_][A-Za-z0-9_]*):(?!:)/g)].map((m) => m[1]!).filter((name) => !["env", "script", "global", "local", "private", "using"].includes(name));
  assert.deepEqual(drive, [], "write ${name}: inside a string");
});

test("agent: the run file is started only through Invoke-RunFile: by its absolute path, with a time limit, the whole process tree stopped when it hangs, its output kept without credentials", () => {
  const run = part("function Invoke-RunFile", "function Note-Run");
  assert.match(run, /\$psi\.FileName = Join-Path \$env:SystemRoot "System32\\cmd\.exe"/);
  assert.match(run, /if \(\$p\.WaitForExit\(\$timeoutSec \* 1000\)\) \{ \$result\.exitCode = \$p\.ExitCode \}/);
  assert.match(run, /\$result\.timedOut = \$true\n[^\n]+\n\s+try \{ \$result\.waiting = Get-RunWaiting \$p\.Id \} catch \{ Write-Caught \$_ "[^"]+" \}\n\s+Stop-Tree \$p\.Id/, "what it waits for is read before it is stopped");
  assert.match(run, /\$result\.output = Hide-Secrets /);
  assert.match(part("function Stop-Tree", "function Invoke-RunFile"), /"\/PID \$procId \/T \/F"/);
  // the limit: the step's own, never more than what is left of the whole run (the scheduled task is stopped after 9 minutes)
  assert.match(script, /\[int\]\$RunTimeoutSec = 240/);
  assert.match(script, /\[int\]\$BudgetSec = 480/);
  assert.match(part("function Run-Timeout", "function Get-RunFileText"), /\$left = \(Time-Left\) - 20\n\s+if \(\$left -gt \$RunTimeoutSec\) \{ return \$RunTimeoutSec \}/);
  assert.equal((script.match(/Invoke-RunFile \(/g) ?? []).length, 1, "one place starts it");
  assert.doesNotMatch(script, /Start-Process|Invoke-Expression|\biex\b/);
  // the working folder: the one in the settings, else the folder of the program named in the run file, else C:\Hash7 (the original run file names
  // the program without a path, and masofon.ini is there), and only then the run file's own folder
  const dirOf = part("function Find-RunDir", "function Get-RunLines");
  assert.match(dirOf, /if \(\$RunDir\) \{ return \$RunDir \}/);
  assert.ok(dirOf.indexOf('if (Test-Path -LiteralPath "C:\\Hash7") { return "C:\\Hash7" }') < dirOf.indexOf("return (Split-Path -Parent $ImportBat)"));
  assert.ok(dirOf.indexOf('if (Test-Path -LiteralPath "C:\\Hash7")') > 0);
});

test("agent: a run that stops always reports (last_error + the last run + diagnostics) and ends with a non-zero code; nothing exits quietly", () => {
  const stop = part("function Report-Stop", "function Run-Problem");
  assert.match(stop, /Call "error" @\{ error = \$text; kind = \$kind; run = \$script:LastRun; diag = \(Get-Diag\) \}/);
  for (const kind of ["no-run-file", "bad-run-file", "auth", "prep-loop", "import-timeout", "continue", "bad-state"]) assert.ok(script.includes(`"${kind}"`), kind);
  assert.match(script, /\$kind = if \(\$run\.auth\) \{ "auth" \} elseif \(\$run\.timedOut\) \{ "import-timeout" \} else \{ "\$phase-failed" \}\n\s+Report-Stop \$kind "\$\(\$parts -join ' · '\)\. התעודות נשארות בתור"\n\s+exit 3/);
  // the notes step: a hung run file still reports every note (found in Hashavshevet or not), keeps the problem as last_error, then exits 3
  const notes = script.slice(script.indexOf('$run = Invoke-Import "notes" $dir'));
  assert.match(notes, /\$problem = Run-Problem \$run/);
  assert.match(notes, /Report-Batch \(\[string\]\$files\.batch\) \$files\.notes \$before \$maxStockId \$run\.started \$notFound \$problem/);
  assert.ok(notes.indexOf("Remove-Item -LiteralPath $StateFile -Force") < notes.indexOf("if ($problem) { exit 3 }"));
  // an unexpected error is reported with the last run, and the lock is released
  assert.match(notes, /Call "error" @\{ error = \$message; kind = "exception"; run = \$script:LastRun \}/);
  assert.match(notes, /if \(\$script:Locked\) \{ try \{ \$script:Mutex\.ReleaseMutex\(\) \} catch \{ Write-Caught \$_ "[^"]+" \} \}/);
  // every exit with code 0 after the lock is one of: another run holds the lock (2), the connection is off, the probe, no notes, "continue", nothing to send, a dry run
  const main = script.slice(script.indexOf("$script:Mutex = $null"));
  assert.equal((main.match(/exit 0/g) ?? []).length, 8);
  assert.doesNotMatch(main, /Start-Sleep -Seconds 10/, "no polling for someone else to take the file");
});

test("agent: the order is item cards, then customer cards, then notes; each step is read back from Hashavshevet (SELECT) before the next is asked for; no time left: stop before the step that marks notes sent", () => {
  assert.match(script, /cardsFirst = \$true; accountsFirst = \$true; missingAccounts = \$missingAccounts/);
  const loop = part('while ([string]$files.phase -eq "cards" -or [string]$files.phase -eq "accounts") {', "  # אין מה לשלוח");
  const at = (text: string) => {
    const i = loop.indexOf(text);
    assert.ok(i >= 0, text);
    return i;
  };
  assert.ok(at('Put "IMOVEIN.DOC"') < at("$run = Invoke-Import $phase $dir"));
  assert.ok(at("$run = Invoke-Import $phase $dir") < at("$got = Get-Have $codes"));
  assert.ok(at("$got = Get-Have $codes") < at("$missing = Get-MissingAccounts $sent"));
  assert.ok(at("if ($missing.Count) {") < at("if ((Time-Left) -lt 90) {"));
  assert.ok(at("if ((Time-Left) -lt 90) {") < at("$files = Ask-Files"));
  assert.match(loop, /Report-Stop "continue" /);
  assert.match(loop, /if \(\$rounds -gt 4\) \{/);
  // the customer account is looked up by its key, read only
  assert.match(script, /Query "select count\(\*\) as n from dbo\.Accounts where AccountKey = @key" @\{ key = \$k \}\)\.Rows\[0\]\.n -eq 0\) \{ \$gone \+= \$k \}/);
  for (const q of [...script.matchAll(/Query\s+"([^"]+)"/g)].map((m) => m[1]!)) assert.match(q, /^select\s/i, q);
  assert.doesNotMatch(script, /\b(insert\s+into|update\s+dbo|delete\s+from|drop\s+table|truncate|exec\s+sp_|ExecuteNonQuery)\b/i);
});

test("agent: a batch left by a run that stopped is never imported afterwards: the file goes to failed\\, each note is looked up in Hashavshevet and reported (imported with its document id, or failed with the reason)", () => {
  const start = script.slice(script.lastIndexOf("  if (Test-Path -LiteralPath $StateFile) {"), script.indexOf('  $hello = Call "hello"'));
  assert.match(start, /if \(Test-Path -LiteralPath \$Doc\) \{/);
  assert.ok(start.indexOf("Archive-Import $false") < start.indexOf("Report-Batch ([string]$state.batch)"));
  assert.doesNotMatch(start, /Invoke-Import|Invoke-RunFile/, "the old file is not run");
  assert.match(start, /Report-Batch \(\[string\]\$state\.batch\) \$state\.notes \$state\.before \$state\.maxStockId \$since \$notFound/);
  assert.match(start, /Move-Item -LiteralPath \$StateFile -Destination \(\$StateFile \+ "\.bad"\) -Force/, "a state file that cannot be read never blocks the next runs");
  // after every step nothing importable stays in the folder
  assert.match(part("function Archive-Import", "# ---------- הרצת הקליטה"), /foreach \(\$name in @\("IMOVEIN\.DOC", "IMOVEIN\.PRM", "HESHIN\.DAT", "ITEMIN\.DAT"\)\)/);
  // one run at a time
  assert.match(script, /New-Object System\.Threading\.Mutex\(\$false, "Global\\GoldFlowHashSync"\)/);
  assert.ok(script.indexOf("$script:Mutex = $null") < script.lastIndexOf("if (Test-Path -LiteralPath $StateFile) {"));
});

test("agent: nothing waits for, reads from or names another computer; the Masofon2 log is found by the run file's own name too; the log file does not grow without end", () => {
  assert.doesNotMatch(script, /gil_?7120/i);
  assert.doesNotMatch(script, /AddMinutes\(8\)/);
  assert.match(script, /\$own = "\*" \+ \[System\.IO\.Path\]::GetFileName\(\$ImportBat\) \+ "\*\.err\*"/);
  assert.match(script, /\.Length -gt 5MB\) \{ Move-Item -LiteralPath \$LogFile -Destination \(\$LogFile \+ "\.1"\) -Force \}/);
  // optional settings come only from the file next to the key (administrators only); a parameter given on the command line wins
  assert.match(script, /foreach \(\$pair in @\(@\("importDir", "ImportDir"\), @\("importShare", "ImportShare"\), @\("importBat", "ImportBat"\), @\("errDir", "ErrDir"\), @\("runDir", "RunDir"\)\)\)/);
  assert.match(script, /-not \$script:Given\.ContainsKey\(\$pair\[1\]\)/);
});

test("agent: -Check only reads (no import, no run file started, nothing written to the import folder); -Probe asks the scheduled task to import three empty files and never runs when a request is older than 15 minutes; a dry run reports to the site", () => {
  const check = part("function Invoke-Check {", "# ---------- קליטת ניסיון ריקה");
  assert.doesNotMatch(check, /Invoke-RunFile|Invoke-Import|Put-File|WriteAllBytes|Set-Content|Remove-Item|Move-Item/);
  assert.match(check, /Call "check" @\{ rows = @\(\$rows\); diag = \(Get-Diag\) \}/);
  assert.match(check, /refers to another computer/);
  assert.match(check, /-118 found/);
  assert.ok(script.indexOf("if ($Check) {") < script.indexOf("$script:Mutex = $null"), "the check never takes the lock or reaches the import");
  const probe = part("function Invoke-Probe {", "if ($Check) {");
  for (const name of ["HESHIN.DAT", "ITEMIN.DAT", "IMOVEIN.DOC"]) assert.ok(probe.includes(`Put-File $ImportDir "${name}" "" $empty.files.`), `${name} is written empty`);
  assert.match(probe, /Call "probe" @\{\}/);
  assert.match(script, /\$probing = \(Get-Item -LiteralPath \$ProbeFile\)\.LastWriteTime -gt \(Get-Date\)\.AddMinutes\(-15\)/);
  assert.match(script, /\$ProbeFile = Join-Path \$env:ProgramData "GoldFlow\\probe\.request"/, "the request sits next to the key, not in the open import folder");
  assert.match(script, /if \(\$files\.mode -ne "live"\) \{\n[\s\S]{0,700}Call "report" @\{ batch = \[string\]\$files\.batch; results = @\(\); run = \$dry; diag = \(Get-Diag \$dir\) \}/);
});

test("setup (hash-sync-setup.ps1 -RunFile): the run file is copied next to the key, locked to administrators and SYSTEM, and the readiness check runs; the key and the task are not touched; no SQL", () => {
  const block = setup.slice(setup.indexOf("if ($RunFile) {"), setup.indexOf("# 3. המפתח"));
  assert.match(block, /\$bat = Join-Path \$Dir "gold-flow-import\.bat"/);
  assert.match(block, /icacls \$bat \/inheritance:r \/grant:r "\*S-1-5-32-544:F" "\*S-1-5-18:F"/);
  assert.match(block, /-File \$script -Check/);
  assert.match(block, /\n  exit\n/);
  assert.doesNotMatch(block, /Read-Host "הדבק|Register-ScheduledTask/);
  assert.doesNotMatch(setup, /SqlConnection|select\s|insert\s|update\s|delete\s/i);
});

test("agent: supplier purchase orders are never imported by themselves — in live only an order whose number is in importOrders (a list in the server's own settings file, e.g. [26200001]) is asked for, written and run; true, false or missing allow none; an order already in Hashavshevet is reported and never sent", () => {
  assert.match(script, /\$script:OrdersAllowed = @\(\)\nfunction Apply-Config/);
  assert.match(script, /\$script:OrdersAllowed = @\(@\(\$cfg\.importOrders\) \| Where-Object \{ \$_ -isnot \[bool\] -and \(\[string\]\$_\) -match '\^\\d\{1,12\}\$' \}/, "numbers only: true does not open everything");
  assert.doesNotMatch(script, /\[switch\]\$ImportOrders|OrdersOn/, "no parameter and no on/off switch");
  const po = part("function Send-Orders", "# ---------- בדיקת מוכנות");
  const gate = po.indexOf("$allowed = @($todo | Where-Object { $script:OrdersAllowed -contains [string]$_.number })");
  assert.ok(gate > 0);
  assert.match(po.slice(gate, gate + 700), /\$todo = \$allowed\n\s+if \(-not \$todo\.Count\) \{ return \}/, "nothing allowed: the function ends there");
  for (const later of ['Call "po-files"', "Put-File $dir", "Invoke-Import", "$StateFile -Encoding UTF8", "Test-RunFile"]) assert.ok(po.indexOf(later) > gate, `${later} comes only after the list`);
  // the duplicate check stays in front: an order already issued in Hashavshevet is reported (read only) and leaves the list before anything is sent
  assert.ok(po.indexOf("Po-Doc $o $types $true") < gate && po.indexOf('Call "po-report" @{ batch = "before"') < gate);
  assert.match(po, /importOrders = @\(\$script:OrdersAllowed\)/, "the site hands out live files only for these numbers");
});

test("agent: a run file that would import into the temporary store (-118), or whose -6 line has no -YES, is never run: reported as bad-run-file before any file is asked for", () => {
  const problems = part("function Get-RunFileProblems", "function Get-BatchMarks");
  assert.match(problems, /\$_\.code -eq "118"/);
  assert.match(problems, /\$_\.code -eq "6" -and @\(\$_\.list\) -notcontains "-YES"/);
  const ready = part("function Test-RunFile", "function Invoke-Import");
  assert.ok(ready.indexOf("$bad = Get-RunFileProblems") > ready.indexOf('Report-Stop "no-run-file"'));
  assert.match(ready, /Report-Stop "bad-run-file"[^\n]*\n\s+return \$false/);
  assert.ok(ready.lastIndexOf("return $true") > ready.indexOf('Report-Stop "bad-run-file"'), "true only after both checks");
  // the probe and the purchase orders go through the same gate
  assert.match(part("function Invoke-Probe {", "if ($Check) {"), /if \(-not \(Test-RunFile\)\)/);
});

test("agent: a failed sign-in is its own error — new lines of BatchLog*.txt, the output and the Masofon2 log are read after every run; 'Login failed' (or an error line naming WIZSOFT) stops the run with kind auth; a timeout says it may be a login screen", () => {
  const importer = part("function Invoke-Import", "function Report-Orders");
  assert.ok(importer.indexOf("$marks = Get-BatchMarks") < importer.indexOf("Invoke-RunFile (Run-Timeout)"), "the sizes are taken before the run");
  assert.match(importer, /\$run\.auth = Find-SqlRefusal \$run\.started \(\[bool\]\(\$run\.timedOut -or \(\[int\]\$run\.exitCode -ne 0\)\)\)\n\s+if \(-not \$run\.auth\) \{ \$run\.auth = Find-AuthFailure \$marks \(\(\[string\]\$run\.output\) \+ "`n" \+ \(\[string\]\$run\.waiting\) \+ "`n" \+ \(Get-ErrText \$run\.started\)\) \}/, "what SQL Server itself recorded, then the batch logs, the output, the window it waited at, Masofon2's log");
  const auth = part("function Find-AuthFailure", "function Stop-Tree");
  assert.match(auth, /-Filter "BatchLog\*\.txt"/);
  assert.match(auth, /\$line -match '\(\?i\)login failed' -or \(\$line -match '\(\?i\)wizsoft' -and \$line -match '\(\?i\)fail\|denied\|error\|cannot\|invalid\|שגיא\|נכשל'\)/, "the instance name alone (LOCALHOST\\WIZSOFT) is not a failure");
  assert.match(auth, /return \(Hide-Secrets /);
  const problem = part("function Run-Problem", "function Test-RunFile");
  assert.ok(problem.indexOf("if ($run.auth)") < problem.indexOf("if ($run.timedOut)"));
  assert.match(problem, /ייתכן שהוא חיכה במסך כניסה/);
  assert.match(script, /if \(\$missing\.Count -or \$run\.auth\) \{/, "also when the cards happen to be there");
});

test("agent -Check: every Masofon2 line is validated against the exact form — the order -2, -1, -6; the data file, -FixedLength, -Ansi2Ansi, the PRM; the Hashavshevet user as cp1255 bytes (E2 E9 EC); -0 -0 with zeros, never the letter O; -YES on -6 and no -118 (FAIL); the program exists and is Masofon2; identical to the newest logged line; the user argument shown as hex beside the logged one", () => {
  const check = part("function Invoke-Check {", "# ---------- קליטת ניסיון ריקה");
  assert.match(check, /if \(\(\$codes -join ","\) -eq "2,1,6"\)/);
  assert.match(check, /if \(\$bad -contains "temp-store"\) \{ Row "FAIL"/);
  assert.match(check, /if \(\$bad -contains "no-yes"\) \{ Row "FAIL"/);
  assert.match(check, /\$issues = @\(Test-ArgForm \$l\.code \$list \| ForEach-Object \{ \$_ \}\)/);
  for (const rule of ['-ne "Masofon2"', "$words[1] -ne $Database"]) assert.ok(check.includes(rule), rule);
  const form = part("function Test-ArgForm", "# מה שאסור להריץ");
  for (const rule of ["'^-.+\\.(dat|doc)$'", '-cne "-FixedLength"', '-cne "-Ansi2Ansi"', "'^-.+\\.prm$'", '-not $_.StartsWith("-")', '$_ -ceq "-O" -or $_ -ceq "-o"', '[array]::IndexOf($rest, "-0")', '$_ -ceq "-YES" }).Count -ne 1', "$_ -ceq $user }).Count -ne 1"]) assert.ok(form.includes(rule), rule);
  // the user: built from its cp1255 bytes, never typed in the script
  assert.match(script, /\[string\]\$UserHex = "E2 E9 EC"/);
  assert.match(part("function Get-ImportUser", "function Get-ExpectedList"), /GetEncoding\(1255\)\.GetString\(\[byte\[\]\]@\(\$UserHex -split/);
  assert.ok(!script.includes("-\u05d2\u05d9\u05dc"), "the user argument itself is typed nowhere in the script");
  // the form read from the log on 23.11: blank, the user, blank, -0, -0, four blanks; on -6 the fourth is -YES and one more blank follows
  assert.match(part("function Get-ExpectedList", "function Test-ArgForm"), /"-", \("-" \+ \(Get-ImportUser\)\), "-", "-0", "-0", "-", "-", "-"\)\n\s+if \(\$code -eq "6"\) \{ \$list \+= @\("-YES", "-"\) \} else \{ \$list \+= "-" \}/);
  assert.match(check, /\$logged = Get-LoggedLines/);
  assert.match(check, /\$diff = Compare-ArgLists \$list \(\$old\.list\)\n\s+if \(\$diff\) \{ Row "FAIL"/);
  assert.match(part("function Compare-ArgLists", "function Get-LocalArg"), /\[string\]\$a\[\$i\] -cne \[string\]\$b\[\$i\]/, "compared argument by argument, case and blanks included");
  assert.match(check, /\$_\.ToString\("X2"\)/);
  assert.match(check, /non-ASCII argument \(cp1255 hex\)/);
  assert.match(part("function Get-LoggedLines", "function Get-ErrMarks"), /-Filter "goldflow\.bat\.err\*"/);
  // only the folder of the interface files may differ between the run file and the log
  assert.match(part("function Get-ArgShape", "function Compare-ArgLists"), /"\\\\main_server\\hash\\rep\\goldflow\\"/);
  // the Masofon2 logs end their lines with CR CR: any run of CR / LF splits
  assert.match(part("function Get-RunLines", "function Get-ImportUser"), /-split "\[`r`n\]\+"/);
});

test("agent -MakeRunFile: the run file is generated by code as cp1255 bytes, never typed — the program, the company, then the arguments Masofon2 itself logged (only the folder swapped for the local one) when they are in the known form, else the built-in form; written to a candidate file the agent never runs", () => {
  const make = part("function Invoke-MakeRunFile {", "function Invoke-Check {");
  assert.match(make, /foreach \(\$code in @\("2", "1", "6"\)\)/, "item cards, customers, notes");
  assert.match(make, /\$bad = Test-ArgForm \$code \$mine/);
  assert.match(make, /\$lines \+= \(\$Program \+ " " \+ \$Database \+ " -" \+ \$code \+ " " \+ \(\$list -join " "\)\)/);
  assert.match(make, /\[System\.IO\.File\]::WriteAllLines\(\$CandidateFile, \[string\[\]\]\$lines, \$ansi\)/);
  assert.doesNotMatch(make, /\$ImportBat/, "never the file the agent runs");
  assert.match(script, /\[string\]\$Program = "C:\\Hash7\\Masofon2\.exe"/);
  assert.match(script, /\[string\]\$CandidateFile = \(Join-Path \$env:ProgramData "GoldFlow\\goldflow\.candidate\.bat"\)/);
  assert.ok(script.indexOf("if ($MakeRunFile) {") < script.indexOf("$script:Mutex = $null"), "no lock, no site, no SQL");
});

test("agent -Probe: what Masofon2 really received is compared with the old import — the lines it logged in this run against the lines logged before it, argument by argument; any difference (or no logged line) is a FAIL, reported to the site; cmd reads a .bat in the console code page, so the generated run file switches to 1255 first", () => {
  const probe = part("function Invoke-Probe {", "if ($MakeRunFile) {");
  assert.match(probe, /\$now = Get-NewLoggedLines \$run\.errMarks\n\s+\$was = Get-LoggedLines\n/);
  assert.match(probe, /\$diff = Compare-ArgLists \(\$now\[\$code\]\.list\) \(\$was\[\$code\]\.list\)/);
  assert.match(probe, /if \(-not \$now\[\$code\]\) \{ \$lines \+= "FAIL Masofon2 logged no -\$code line in this run/);
  assert.match(probe, /if \(\$diff\) \{ \$lines \+= "FAIL -\$code did not reach Masofon2 as in the old import/);
  assert.ok(probe.indexOf("if ($differs -and -not $problem) { $problem =") < probe.indexOf('Call "report" @{ batch = "probe"'), "a difference is the probe's problem, so it reaches last_error");
  assert.match(script, /if \(@\(\$result \| Where-Object \{ \$_ -like "FAIL\*" \}\)\.Count\) \{ exit 1 \}/, "the one who asked for the probe gets a non-zero exit");
  // "the old import": only the historical goldflow.bat.err* logs, written before the import first ran on this server — never the agent's own runs
  // (a second probe would otherwise be compared with the first one). Inside a log the last line for a code wins
  const old = part("function Get-LoggedLines {", "function Get-ErrMarks");
  assert.match(old, /-Filter "goldflow\.bat\.err\*" -ErrorAction Stop \| Where-Object \{ \$_\.LastWriteTime -lt \$cut \}/);
  assert.doesNotMatch(old, /\$ImportBat|gold-flow-import|"\*/, "no other log name, no wildcard in front");
  assert.match(old, /\{ \$last\[\$l\.code\] = \$l \}\n\s+foreach \(\$code in @\(\$last\.Keys\)\) \{ if \(-not \$seen\.ContainsKey\(\$code\)\) \{ \$seen\[\$code\] = \$last\[\$code\] \} \}/);
  assert.match(script, /\$SinceFile = Join-Path \$env:ProgramData "GoldFlow\\server-import-since\.txt"/);
  const importer = part("function Invoke-Import", "function Report-Orders");
  assert.ok(importer.indexOf("if (-not (Test-Path -LiteralPath $SinceFile)) {") < importer.indexOf("Invoke-RunFile (Run-Timeout)"), "the mark is written before the first run, and only once");
  // "this run": only the bytes written to each log after the run started (sizes and content marks are taken before it)
  assert.ok(importer.indexOf("$errMarks = Get-ErrMarks") < importer.indexOf("Invoke-RunFile (Run-Timeout)"));
  assert.match(importer, /\$run\.errMarks = \$errMarks/);
  const fresh = part("function Get-NewLoggedLines", "# ארגומנט להשוואה");
  assert.match(fresh, /if \(\$was -and \$was\.len -eq \$f\.Length -and \$was\.time -eq \$f\.LastWriteTimeUtc\.Ticks\) \{ continue \}/, "an untouched log gives nothing");
  assert.match(fresh, /if \(\$was -and \$bytes\.Length -gt \$was\.len\) \{\n\s+if \(-not \$was\.sum -or [^\n]+ -eq \$was\.sum\) \{ \$from = \[int\]\$was\.len \}/, "an appended log gives only what was added");
  assert.match(fresh, /GetString\(\$bytes, \$from, \(\$bytes\.Length - \$from\)\)/);
  assert.match(part("function Invoke-MakeRunFile {", "function Invoke-Check {"), /\$lines = @\("@echo off", "chcp 1255 >nul"\)/);
  assert.match(part("function Invoke-Check {", "# ---------- קליטת ניסיון ריקה"), /Row "WARN" "run file encoding"/);
});

// 23.11.2026, the first trial import on MAIN_SERVER: 240 seconds, stopped, nothing in Masofon2's log, and no way to tell why. A task with no
// desktop shows a sign-in screen or a message to nobody
test("agent: a run file that does not end says what it was waiting for (its processes and their windows), read only, before it is stopped", () => {
  const waiting = part("function Get-RunWaiting", "function Stop-Tree");
  assert.match(waiting, /Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId, Name/);
  assert.match(waiting, /EnumWindows/);
  assert.match(waiting, /SendMessageTimeout\(h, 0x000D, /, "WM_GETTEXT with a time limit: a program that does not answer does not hold the agent");
  assert.match(waiting, /\| ForEach-Object \{ Hide-WindowText \(\[string\]\$_\) \}/, "every window's text goes through the hiding, part by part");
  assert.doesNotMatch(waiting, /\$say \+= "(processes|windows) not read/, "an error text is not sent as it is");
  assert.match(waiting, /\$text\.Length -gt 380/, "fits the 400 characters the site keeps for the run's error");
  // read only: no window is closed, no key or message that changes anything is sent, nothing is stopped here
  assert.doesNotMatch(waiting, /PostMessage|SendKeys|SetForegroundWindow|WM_CLOSE|0x0010|keybd_event|SendInput|Stop-Process|taskkill/i);
  const note = part("function Note-Run", "function Report-Stop");
  assert.match(note, /if \(\$run\.waiting\) \{ \$script:LastRun\.error = \("waiting at: \$\(\$run\.waiting\) " \+ \[string\]\$run\.error\)\.Trim\(\) \}/, "the site shows it with the last run");
  const problem = part("function Run-Problem", "function Test-RunFile");
  assert.match(problem, /if \(\$run\.timedOut -and \$run\.waiting\) \{ return "[^"]+\$\(\$run\.waiting\)" \}/);
  const probe = part("function Invoke-Probe {", "if ($MakeRunFile) {");
  assert.match(probe, /if \(\$run\.waiting\) \{ \$lines \+= "waiting at \$\(\$run\.waiting\)" \}/);
});

test("agent: the trial import never overwrites files with content that an older run left in the import folder: they go to failed first", () => {
  const probe = part("function Invoke-Probe {", "if ($MakeRunFile) {");
  const aside = probe.indexOf('Archive-Import $false "set aside before a trial import');
  assert.ok(aside > 0 && aside < probe.indexOf('Put-File $ImportDir "HESHIN.DAT"'), "set aside before the empty files are written");
  assert.match(probe, /foreach \(\$name in @\("IMOVEIN\.DOC", "HESHIN\.DAT", "ITEMIN\.DAT"\)\) \{\n\s+\$path = Join-Path \$ImportDir \$name\n\s+if \(\(Test-Path -LiteralPath \$path\) -and \(Get-Item -LiteralPath \$path\)\.Length -gt 0\) \{ \$left \+= \$name \}/, "only files with content");
});


// 23.11.2026, 20:56, MAIN_SERVER: the cause of the stopped trial import. SQL Server's event 18456: "Login failed for user 'WIZSOFT'. Reason:
// Password did not match ... [CLIENT: 127.0.0.1]"; on the desktop a WizIni window with the connection details and "Login failed for user WIZSOFT"
test("agent: a sign-in that SQL Server refused from this server (event 18456) is auth, read from the Windows event log, worded so that nothing hides it", () => {
  const refusal = part("function Find-SqlRefusal", "function Get-RunWaiting");
  assert.match(refusal, /Get-WinEvent -FilterHashtable @\{ LogName = "Application"; Id = 18456; StartTime = \$since \}/);
  assert.match(refusal, /\$_\.ProviderName -like "MSSQL\*"/);
  assert.match(refusal, /-notmatch '\(\?i\)CLIENT:\\s\*\(127\\\.0\\\.0\\\.1\|::1\|<local machine>\)'\) \{ continue \}/, "another station's wrong sign-in is not this server's");
  assert.match(refusal, /-replace '\(\?i\)passwords\?', 'credential'/, "the reason stays readable: the site hides a line with that word");
  assert.doesNotMatch(refusal, /Clear-EventLog|Remove-|Set-|Write-EventLog|Invoke-Sqlcmd|ALTER|sp_password/i, "read only; the SQL login itself is never touched");
  const problem = part("function Run-Problem", "function Test-RunFile");
  assert.match(problem, /if \(\$run\.auth\) \{ return "[^"]+ב-SQL עצמו לא משנים כלום" \}/, "the message says where it is fixed, and where not");
  const check = part("function Invoke-Check {", "# ---------- קליטת ניסיון ריקה");
  assert.match(check, /\$refused = Find-SqlRefusal \(Get-Date\)\.AddHours\(-24\)\n\s+if \(\$refused\) \{ Row "WARN" "Hashavshevet sign-in to SQL"/);
});

test("agent: a window's text leaves the server part by part: connection details and anything that looks like a secret are replaced, 'Login failed' stays", () => {
  const hide = part("function Hide-WindowText", "function Find-SqlRefusal");
  assert.match(hide, /\$text -split '\\s\\\|\\s\|\[\\r\\n\]\+'/, "by control and by line");
  assert.match(hide, /if \(\$t -match '\(\?i\)\\b\(dsn\|uid\|user id\|server\|data source\|database\|driver\)\\s\*='\) \{ \$t = "\[connection details hidden\]" \}/);
  assert.match(hide, /elseif \(\(Hide-Secrets \$t\) -ne \$t\) \{ \$t = "\[hidden\]" \}/);
  assert.match(hide, /if \(\$text -match '\(\?i\)login failed' -and \$out -notmatch '\(\?i\)login failed'\) \{ \$out = "\$out \| Login failed \(in a hidden part\)" \}/, "the fact survives, the line does not");
});

test("agent: Masofon2's log is read from the folder in the settings and from the program's own default (hashdoc\\Err), the old import's lines only from the first", () => {
  const dirs = part("function Get-ErrDirs", "function Get-ErrFiles");
  assert.match(dirs, /\$default = Join-Path \(Find-RunDir\) "hashdoc\\Err"/);
  assert.match(dirs, /if \(\(Test-Path -LiteralPath \$default\) -and \(\$dirs -notcontains \$default\)\) \{ \$dirs \+= \$default \}/);
  assert.match(part("function Get-ErrMarks", "function Get-NewLoggedLines"), /foreach \(\$f in @\(Get-ErrLogs "\*\.err\*"\)\)/);
  assert.match(part("function Get-NewLoggedLines", "function Get-ArgShape"), /foreach \(\$f in @\(Get-ErrLogs "\*\.err\*" \| Sort-Object LastWriteTime\)\)/);
  // the old import never wrote to the program's default folder on this server: its lines are read from the settings' folder alone
  assert.match(part("function Get-LoggedLines", "function Get-ErrMarks"), /Get-ChildItem -LiteralPath \$ErrDir -Filter "goldflow\.bat\.err\*"/);
});

// CTO review, 23.11 (before the next trial import on the server, which may stop at WizIni's sign-in window)
test("agent: a field a person types into is never read from a window: an edit box of any kind, a combo box, a hidden-characters box give [edit]", () => {
  const waiting = part("function Get-RunWaiting", "function Stop-Tree");
  assert.match(waiting, /static bool Typed\(IntPtr h\) \{/);
  assert.match(waiting, /name\.Contains\("edit"\) \|\| name\.Contains\("textbox"\) \|\| name\.Contains\("combo"\) \|\| name\.Contains\("memo"\) \|\| name\.Contains\("password"\)/, "Edit, TEdit, RichEdit*, TMaskEdit, WindowsForms EDIT, ThunderTextBox, ComboBox, TMemo");
  assert.match(waiting, /return \(GetWindowLong\(h, -16\) & 0x20\) != 0;/, "ES_PASSWORD, whatever the class is called");
  assert.match(waiting, /if \(Typed\(c\)\) \{ if \(!parts\.Contains\("\[edit\]"\)\) parts\.Add\("\[edit\]"\); \}\n\s+else \{ string t = Text\(c\);/, "the text is not even asked for");
  assert.match(waiting, /\(Typed\(h\) \? "\[edit\]" : Text\(h\)\)/, "nor of a window that is itself one");
  // the only place a control's text is read is behind that test
  assert.equal((waiting.match(/Text\(c\)/g) ?? []).length, 1);
  assert.equal((waiting.match(/Text\(h\)/g) ?? []).length, 1);
});

test("agent: a refused sign-in counts only for the import's own SQL user, or for any user when the run itself failed (stopped at the limit, or a non-zero exit)", () => {
  assert.match(script, /\[string\]\$SqlUser = "WIZSOFT"/);
  const refusal = part("function Find-SqlRefusal", "function Get-RunWaiting");
  assert.match(refusal, /function Find-SqlRefusal\(\[datetime\]\$since, \[bool\]\$anyUser = \$false\)/, "strict unless asked");
  assert.match(refusal, /if \(-not \$anyUser -and \$user -ne \$SqlUser\) \{ continue \}/);
  const importer = part("function Invoke-Import", "function Report-Orders");
  assert.match(importer, /Find-SqlRefusal \$run\.started \(\[bool\]\(\$run\.timedOut -or \(\[int\]\$run\.exitCode -ne 0\)\)\)/);
  // the readiness check looks back a day: only the import's own user
  assert.match(part("function Invoke-Check {", "# ---------- קליטת ניסיון ריקה"), /\$refused = Find-SqlRefusal \(Get-Date\)\.AddHours\(-24\)\n/);
});

test("agent: Masofon2's per-run error log is also read from its timestamped copies (goldflow.bat.err.DMY-….LOG) — on 24.11 Masofon2 on the former IT person's PC wrote only those, so no reason reached the site; a success log (.ok.) is not read", () => {
  const files = part("function Get-ErrFiles", "function Get-ErrText");
  assert.ok(files.includes('Get-ErrLogs "goldflow.bat*.err*"'), "the historical name, with its timestamped copies");
  assert.ok(files.includes('$own = "*" + [System.IO.Path]::GetFileName($ImportBat) + "*.err*"'), "the run file's own name, with its copies");
  assert.doesNotMatch(files, /\*\.err"/, "no filter that stops at .err");
  // the same wildcard as Get-ChildItem -Filter: * is any run of characters, and the whole name has to match
  const glob = (pattern: string) => new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`, "i");
  const filter = glob("goldflow.bat*.err*");
  for (const name of ["goldflow.bat.err", "goldflow.bat.err.DMY-24.11.26.HMS-21.22.13.LOG", "goldflow.bat.err.DMY-23.11.26.HMS-15.30.15.LOG"]) assert.match(name, filter, name);
  assert.doesNotMatch("goldflow.bat.ok.DMY-24.11.26.HMS-21.22.13.LOG", filter);
  assert.doesNotMatch("goldflow.bat.err.DMY-24.11.26.HMS-21.22.13.LOG", glob("goldflow.bat*.err"), "the old filter missed the copies");
});
