<#
  GOLD FLOW · קליטה אוטומטית לחשבשבת
  ==================================
  בעלים, 30.10.2026: "אני מעוניין במערכת אוטומטית - ללא לחיצה על הייבוא" (אושר: "APPROVED").
  רץ במשימה מתוזמנת בשרת חשבשבת (MAIN_SERVER, "GOLD FLOW hash-sync"): מיד כשהונפקה תעודה — סוכן הדוחות (hash-query.ps1)
  מפעיל אותה כשהאתר עונה לו sync — ובגיבוי פעם בשעה (בעלים 1.11: "בכל פעם שמופקת תעודה, נוצר שידור"):
    1. שואל את GOLD FLOW אילו תעודות משלוח מחכות (/api/hash-sync/pending).
    2. בודק בחשבשבת — קריאה בלבד (SELECT): מפתחות הלקוחות התפוסים בטווח 10000–19999, לקוח בלי מס׳ לקוח לפי ח.פ. / שם,
       אילו פריטים כבר קיימים, קוד המיון הנפוץ לפריט, ומחיר לשורה בלי מחיר — מההזמנה בחשבשבת עם אותה הזמנת לקוח.
    3. מקבל מ־GOLD FLOW את הקבצים (/api/hash-sync/files): HESHIN (לקוחות חדשים), ITEMIN (פריטים חדשים), IMOVEIN (התעודות).
    4. במצב live: כותב אותם לתיקיית הקליטה ומריץ כאן, בשרת, את קובץ ההפעלה של "הגדרת יבוא נתונים אוטומטי" (Masofon2) — חשבשבת קולטת בעצמה.
       הסדר: כרטיסי פריט (ITEMIN), אחריהם כרטיסי לקוח (HESHIN), אחריהם התעודות (IMOVEIN). אחרי כל שלב קוראים מחשבשבת (SELECT) שהוא נקלט,
       ורק אז ממשיכים. קובץ ההפעלה רץ עם מגבלת זמן; ריצה שלא הסתיימה נעצרת ומדווחת (last_error + דיווח), לא יוצאת בשקט.
       במצב dry: כותב לתת־תיקייה dry לבדיקה, לא מריץ כלום, ומדווח לאתר מה נכתב.
    5. בודק בחשבשבת (קריאה בלבד) שכל תעודה נוצרה, ומדווח ל־GOLD FLOW (/api/hash-sync/report) מה נוצר: מזהה המסמך, שורות, כמויות, מחירים ומלאי.
  הסקריפט לא כותב ל־SQL של חשבשבת אף פעם — רק קבצי ממשק, שחשבשבת קולטת בעצמה.

  הכל רץ ב־MAIN_SERVER (CTO + הבעלים, 23.11.2026: המחשב של איש ה־IT לשעבר יצא משימוש). אין המתנה למחשב אחר ואין נתיב אליו.
    -Check : בדיקת מוכנות בלבד (קריאה): מפתח, אתר, SQL, תיקיות, קובץ ההפעלה, יומן השגיאות, המשימות. לא קולט כלום. התוצאה גם ב־hash-sync-check.txt.
    -Probe : קליטת ניסיון ריקה (שלושה קבצים ריקים עם PRM תקין) דרך המשימה המתוזמנת, באותם תנאים של קליטה אמיתית. לא נוצר שום מסמך.
             מריצה את Masofon2 באמת, גם במצב dry (רק off מסרב).
    -MakeRunFile : כותב קובץ הפעלה מועמד (goldflow.candidate.bat, שהסוכן לא מריץ) מהשורות ש־Masofon2 רשמה ביומן, בבתים של cp1255.
                   מתקינים אותו עם hash-sync-setup.ps1 -RunFile.
  הגדרות אופציונליות ב־hash-sync.json (ליד המפתח): importDir, importShare, importBat, errDir, runDir, runTimeoutSec, importOrders.
  הזמנות רכש (מודול הרכש) לא נקלטות אוטומטית בשרת: רק הזמנה שמספרה ברשימה importOrders שבקובץ ההגדרות, למשל [26200001]
  (false, true או חסר = כבוי; CTO 23.11). הזמנה שכבר קיימת בחשבשבת לא נשלחת שוב בכל מקרה.
  קובץ הפעלה שקולט למאגר הזמני (-118), או ששורת התעודות שלו (-6) בלי פסילת כפילויות (-YES), לא מורץ.

  המפתח: נוצר ב־GOLD FLOW (מסמכים ← חשבשבת ← חיבור אוטומטי) והבעלים מדביק אותו בעצמו לקובץ ההגדרות:
    %ProgramData%\GoldFlow\hash-sync.json   →   { "token": "nhs_..." }
#>
param(
  [string]$Site = "https://gold-mes.vercel.app",
  [string]$ConfigFile = (Join-Path $env:ProgramData "GoldFlow\hash-sync.json"),
  [string]$Server = "localhost\WIZSOFT",
  [string]$Database = "OT2016",
  # תיקיית הקליטה של Masofon2 (שם HESHIN / ITEMIN / IMOVEIN)
  [string]$ImportDir = "C:\hash\rep\goldflow",
  # אותה תיקייה כפי ש־Masofon2 מקבלת אותה בקובץ ההפעלה (\\main_server\hash\rep\goldflow\itemin.prm): לפני כל קליטה בודקים שהקבצים נראים גם בנתיב הזה
  [string]$ImportShare = "\\main_server\hash\rep\goldflow",
  # תיקיית הממשקים של חשבשבת (כללי ← הגדרות ממשקים; במחשב של איש ה־IT לשעבר H:\rep = \\main_server\hash\rep). Masofon2 קוראת את ה־PRM מכאן ולא מהנתיב
  # שבקובץ ההפעלה: ביומן של 26/P00005 (24.11 22:24:20) מטבע המסמך נקרא "1$" — עמודות 472–475 של H:\rep\imovein.prm מ־1.11 (854, תעודה מקומית),
  # ולא 473–476 שבקובץ שלנו; ושם אין Itemin.prm ("Itemin.prm קובץ לא קיים"). לכן כל קליטה אמיתית כותבת את ה־PRM שלה גם כאן. ריק = לא כותבים
  [string]$MasofonPrmDir = "C:\hash\rep",
  # קובץ ההפעלה ש־Masofon2 יצר (הגדרת יבוא נתונים אוטומטי). ליד המפתח ולא בתיקיית הקליטה: היא פתוחה לכל משתמש בשרת, והסקריפט רץ כמנהל
  [string]$ImportBat = (Join-Path $env:ProgramData "GoldFlow\gold-flow-import.bat"),
  [string]$LogFile = (Join-Path $env:ProgramData "GoldFlow\hash-sync.log"),
  # תיקיית השגיאות של Masofon2 (ErrDataPath ב־Masofon.ini: \\main_server\hash\rep\Err). שם נכתב goldflow.bat.err ועותק עם חותמת זמן בכל הרצה
  [string]$ErrDir = "C:\hash\rep\Err",
  # המשתמש של SQL שהתוכנה של חשבשבת (WizIni / Masofon2) נכנסת איתו. הסוכן עצמו נכנס עם Windows ולא משתמש בו: השם נדרש רק כדי לזהות כניסה שנדחתה
  [string]$SqlUser = "WIZSOFT",
  # כמה שניות קובץ ההפעלה (Masofon2) רשאי לרוץ בכל שלב, ותקציב הזמן של כל הריצה: המשימה המתוזמנת נעצרת אחרי 9 דקות, ואנחנו עוצרים ומדווחים לפניה
  [int]$RunTimeoutSec = 240,
  [int]$BudgetSec = 480,
  # תיקיית העבודה של קובץ ההפעלה. ריק: התיקייה של ה־exe שכתוב בו (תיקיית התוכנה של חשבשבת), ואם אין — התיקייה של הקובץ עצמו
  [string]$RunDir = "",
  [switch]$Check,
  [switch]$Probe,
  # -MakeRunFile: כותב קובץ הפעלה מועמד (לא את זה שהסוכן מריץ) מהשורות ש־Masofon2 רשמה ביומן, בבתים של cp1255 — בלי הקלדה ביד
  [switch]$MakeRunFile,
  [string]$CandidateFile = (Join-Path $env:ProgramData "GoldFlow\goldflow.candidate.bat"),
  [string]$Program = "C:\Hash7\Masofon2.exe",
  # המשתמש של חשבשבת שהקליטה רצה בשמו, כבתים של cp1255 (E2 E9 EC). נבנה מהבתים ולא מוקלד, כדי שהקידוד לא ישתנה בדרך
  [string]$UserHex = "E2 E9 EC",
  # -WriteRunner (hash-sync-setup.ps1): writes run.ps1 in -RunnerDir (the runner that updates this script safely before every run) and ends
  [switch]$WriteRunner,
  [string]$RunnerDir = ""
)

$ErrorActionPreference = "Stop"
# PowerShell 5.1 בשרת: TLS 1.2 לאתר
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

# ביקורת 10.12.2026 #25: שום catch לא בולע שגיאה בשקט — כל אחת נרשמת ביומן (או למסך כשהיומן עוד לא מוכן). ממשיכים כמו קודם
function Write-Caught($err, [string]$where) {
  $text = "! ($where) $($err.Exception.Message)"
  if (Get-Command Log -CommandType Function -ErrorAction SilentlyContinue) { try { Log $text } catch { Write-Host $text } } else { Write-Host $text }
}
$script:Clock = [Diagnostics.Stopwatch]::StartNew()
# היומן לא גדל בלי סוף: מעל 5MB הוא עובר ל־.1 (הקודם נדרס)
try { if ((Test-Path -LiteralPath $LogFile) -and (Get-Item -LiteralPath $LogFile).Length -gt 5MB) { Move-Item -LiteralPath $LogFile -Destination ($LogFile + ".1") -Force } } catch { Write-Caught $_ "top" }
function Log([string]$text) {
  $line = "$((Get-Date).ToString('s')) $text"
  try { Add-Content -LiteralPath $LogFile -Value $line -Encoding UTF8 } catch { Write-Host "! (log file) $($_.Exception.Message)" }
  Write-Host $line
}

# ---------- run.ps1: the runner that installs this script safely (2026.12.13.2, audit 10.12.2026 #7) ----------
# Until now run.ps1 (written once by hash-sync-setup.ps1) replaced this file with whatever the site served that contained "GOLD FLOW",
# with no syntax check, no copy of the previous version and no way back. The runner below is written by this script: by the setup
# (-WriteRunner) and, on a server set up before, by the next run (Install-Runner), so no one has to touch MAIN_SERVER.
function Get-RunnerText([string]$Dir, [string]$SiteUrl) {
  $text = @'
# GOLD FLOW · hash-sync runner. Written by hash-sync.ps1 (Get-RunnerText); do not edit here, the next run writes it again.
# Before every run it downloads hash-sync.ps1 from the site and installs it only when it is a whole, valid GOLD FLOW file (syntax, a full
# version line, the last line). The running copy is kept as hash-sync.prev.ps1. A new version that fails twice in a row while the site
# answers (no hello, and a crash or exit 1) goes back to prev, the site is told (event agent-update-rollback), and that version is not
# installed again for 6 hours (audit 10.12.2026 #7).
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$here = "__DIR__"
$site = "__SITE__"
$cur = Join-Path $here "hash-sync.ps1"
$new = Join-Path $here "hash-sync.new.ps1"
$prev = Join-Path $here "hash-sync.prev.ps1"
$statePath = Join-Path $here "hash-sync-update.json"
$ranPath = Join-Path $here "hash-sync-ran.json"
$logPath = Join-Path $here "hash-sync.log"
function RunLog([string]$t) {
  $line = "$((Get-Date).ToString('s')) runner: $t"
  try { Add-Content -LiteralPath $logPath -Value $line -Encoding UTF8 } catch { Write-Host "! runner log: $($_.Exception.Message)" }
  Write-Host $line
}
function ReadJson([string]$p) {
  try { if (Test-Path -LiteralPath $p) { return (Get-Content -LiteralPath $p -Raw -Encoding UTF8 | ConvertFrom-Json) } } catch { RunLog "unreadable $p`: $($_.Exception.Message)" }
  return $null
}
function WriteJson([string]$p, $v) { [IO.File]::WriteAllText($p, ($v | ConvertTo-Json -Depth 5), (New-Object Text.UTF8Encoding $false)) }
function ReadText([string]$p) { if (Test-Path -LiteralPath $p) { return [string](Get-Content -LiteralPath $p -Raw -Encoding UTF8) } else { return "" } }
function VersionOf([string]$t) { $m = [regex]::Match([string]$t, '(?m)^\$AgentVersion = "([^"]+)"'); if ($m.Success) { return $m.Groups[1].Value } else { return "" } }
function Problem([string]$t) {
  if (-not $t -or $t -notmatch 'GOLD FLOW') { return "not a GOLD FLOW file" }
  $e = $null
  [void][Management.Automation.Language.Parser]::ParseInput($t, [ref]$null, [ref]$e)
  if ($e -and $e.Count -gt 0) { return "syntax error at line $($e[0].Extent.StartLineNumber): $($e[0].Message)" }
  if (-not (VersionOf $t)) { return "no full version line" }
  if ($t -notmatch '(?m)^# --- end of hash-sync\.ps1 ---\s*$') { return "the file is cut (no last line)" }
  return ""
}
function AtOf($s) { try { return [DateTime]::Parse([string]$s, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::RoundtripKind) } catch { return [DateTime]::MinValue } }
function Held([string]$v) {
  $s = ReadJson $statePath
  if (-not $s -or -not $s.held -or [string]$s.held.version -ne $v) { return $false }
  return (AtOf $s.held.until) -gt (Get-Date)
}
function Tell([hashtable]$body) {
  try {
    $token = [string]((Get-Content -LiteralPath (Join-Path $here "hash-sync.json") -Raw -Encoding UTF8 | ConvertFrom-Json).token)
    $bytes = [Text.Encoding]::UTF8.GetBytes(($body | ConvertTo-Json -Compress))
    [void](Invoke-RestMethod -Uri "$site/api/hash-query/event" -Method Post -Headers @{ Authorization = "Bearer $token" } -ContentType "application/json; charset=utf-8" -Body $bytes -TimeoutSec 30)
  } catch { RunLog "the site was not told: $($_.Exception.Message)" }
}

# 1. the site's copy, only when it is whole and valid
$reached = $false
try {
  Invoke-WebRequest -Uri "$site/hashavshevet/hash-sync.ps1" -OutFile $new -UseBasicParsing -TimeoutSec 30
  $reached = $true
  $text = ReadText $new
  $curText = ReadText $cur
  $v = VersionOf $text
  $was = VersionOf $curText
  $bad = Problem $text
  if ($bad) { RunLog "the site's hash-sync.ps1 was not installed: $bad" }
  elseif ($text -eq $curText) { }
  elseif (Held $v) { RunLog "version $v is held (it was rolled back); keeping $was" }
  else {
    if ($curText -and $v -ne $was) {
      Copy-Item -LiteralPath $cur -Destination $prev -Force
      WriteJson $statePath @{ from = $was; to = $v; at = (Get-Date).ToString("o"); fails = 0 }
    }
    Move-Item -LiteralPath $new -Destination $cur -Force
    if ($v -ne $was) { RunLog "installed hash-sync.ps1 $v (was $was, kept as hash-sync.prev.ps1)" }
  }
} catch { RunLog "download: $($_.Exception.Message)" }
finally { Remove-Item -LiteralPath $new -Force -ErrorAction SilentlyContinue }

# 2. the run
$started = Get-Date
$crash = ""
$code = 0
try {
  $global:LASTEXITCODE = 0
  & $cur
  $code = [int]$LASTEXITCODE
} catch {
  $crash = $_.Exception.Message
  RunLog "hash-sync.ps1 stopped: $crash"
}

# 3. a version installed by step 1: it stays once it reached the site, or ran without a crash or exit 1. Two failures while the site
#    answers: back to prev
try {
  $state = ReadJson $statePath
  $now = VersionOf (ReadText $cur)
  if ($state -and -not $state.held -and [string]$state.to -eq $now) {
    $ran = ReadJson $ranPath
    $hello = $ran -and [string]$ran.version -eq $now -and (AtOf $ran.at) -ge $started.AddSeconds(-5)
    if ($hello -or (-not $crash -and $code -ne 1)) {
      Remove-Item -LiteralPath $statePath -Force -ErrorAction SilentlyContinue
      RunLog "version $now came up: the update stays"
    } elseif ($reached) {
      $fails = [int]$state.fails + 1
      $why = if ($crash) { "crashed: $crash" } else { "exit $code before reaching the site" }
      if ($fails -ge 2 -and (Test-Path -LiteralPath $prev)) {
        $back = VersionOf (ReadText $prev)
        Copy-Item -LiteralPath $prev -Destination $cur -Force
        WriteJson $statePath @{ held = @{ version = $now; until = (Get-Date).AddHours(6).ToString("o"); why = $why; back = $back } }
        RunLog "rollback $now -> $back after two failed runs ($why)"
        Tell @{ kind = "agent-update-rollback"; agent = "hash-sync"; computer = $env:COMPUTERNAME; from = $now; to = $back; why = "two failed runs: $why" }
      } else {
        WriteJson $statePath @{ from = [string]$state.from; to = $now; at = [string]$state.at; fails = $fails }
        RunLog "version $now failed ($why), $fails of 2"
      }
    }
  }
} catch { RunLog "update check: $($_.Exception.Message)" }
'@
  return $text.Replace("__DIR__", $Dir).Replace("__SITE__", $SiteUrl.TrimEnd("/"))
}

# run.ps1 next to this script, in the form above, with its own folder and site (read from the run.ps1 that is there). No run.ps1, or one
# whose folder and site cannot be read: left as it is
function Install-Runner([string]$Folder = $PSScriptRoot) {
  $path = Join-Path $Folder "run.ps1"
  if (-not (Test-Path -LiteralPath $path)) { return }
  $old = [string](Get-Content -LiteralPath $path -Raw -Encoding UTF8)
  $dirMatch = [regex]::Match($old, '(?m)^\$(?:here|dir) = "([^"]+)"')
  $siteMatch = [regex]::Match($old, '(?m)^\$site = "([^"]+)"')
  if (-not $siteMatch.Success) { $siteMatch = [regex]::Match($old, '-Uri "([^"]+)/hashavshevet/hash-sync\.ps1"') }
  if (-not $dirMatch.Success -or -not $siteMatch.Success) { Log "! run.ps1 is not in a known form: left as it is"; return }
  $want = Get-RunnerText $dirMatch.Groups[1].Value $siteMatch.Groups[1].Value
  if ($old.TrimEnd() -eq $want.TrimEnd()) { return }
  [IO.File]::WriteAllText($path, $want, (New-Object Text.UTF8Encoding $true))
  Log "run.ps1 now checks each new hash-sync.ps1 before installing it and goes back to the previous one if it fails"
}

if ($WriteRunner) {
  $target = if ($RunnerDir) { $RunnerDir } else { $PSScriptRoot }
  [IO.File]::WriteAllText((Join-Path $target "run.ps1"), (Get-RunnerText $target $Site), (New-Object Text.UTF8Encoding $true))
  Write-Host "run.ps1 written in $target"
  exit 0
}

# משימה שהותקנה כשהיא רצה כל 10 דקות — עוברת לפעם בשעה (התעודות נשלחות מיד דרך hash-query; פחות פניות לאתר ולמסד)
try {
  $trig = @((Get-ScheduledTask -TaskName "GOLD FLOW hash-sync" -ErrorAction Stop).Triggers)[0]
  if ($trig -and $trig.Repetition.Interval -eq "PT10M") {
    $trig.Repetition.Interval = "PT1H"
    Set-ScheduledTask -TaskName "GOLD FLOW hash-sync" -Trigger $trig | Out-Null
    Log "המשימה רצה מעכשיו פעם בשעה, ומיד כשהונפקה תעודה"
  }
} catch { Write-Caught $_ "task trigger" }

# הגדרות אופציונליות מקובץ ההגדרות (ליד המפתח, קריאה למנהלים בלבד): המשימה המתוזמנת מריצה בלי פרמטרים, ולכן תיקייה אחרת נקבעת שם.
# פרמטר שניתן בשורת הפקודה גובר
$script:Given = $PSBoundParameters
# הזמנות רכש נקלטות בשרת רק לפי מספר, מהרשימה importOrders שבקובץ ההגדרות (למשל [26200001]). ברירת המחדל: אף אחת; true לא פותח הכל
# פריטים חדשים נפתחים בקליטת התנועות עצמה (-6), בלי שלב כרטיסי פריט (CTO 24.11). דולק רק כש־hash-sync.json אומר items_auto_open: true —
# אחרי שהאפשרות "קליטת תנועות עם פריטים חדשים" נשמרה בהגדרת היבוא האוטומטי שממנה נבנה קובץ ההפעלה
$script:ItemsAutoOpen = $false
$script:OrdersAllowed = @()
function Apply-Config($cfg) {
  if (-not $cfg) { return }
  $script:OrdersAllowed = @(@($cfg.importOrders) | Where-Object { $_ -isnot [bool] -and ([string]$_) -match '^\d{1,12}$' } | ForEach-Object { [string]$_ })
  # רק true של JSON מדליק: "true", 1 או "yes" לא
  $script:ItemsAutoOpen = ($cfg.items_auto_open -is [bool]) -and [bool]$cfg.items_auto_open
  foreach ($pair in @(@("importDir", "ImportDir"), @("importShare", "ImportShare"), @("importBat", "ImportBat"), @("errDir", "ErrDir"), @("runDir", "RunDir"))) {
    $value = [string]$cfg.($pair[0])
    if ($value -and -not $script:Given.ContainsKey($pair[1])) { Set-Variable -Name $pair[1] -Value $value -Scope Script }
  }
  $n = 0
  if ([int]::TryParse([string]$cfg.runTimeoutSec, [ref]$n) -and $n -ge 30 -and $n -le 420 -and -not $script:Given.ContainsKey("RunTimeoutSec")) { Set-Variable -Name "RunTimeoutSec" -Value $n -Scope Script }
}
$config = $null
try { $config = Get-Content -LiteralPath $ConfigFile -Raw -Encoding UTF8 | ConvertFrom-Json } catch { if (-not ($Check -or $MakeRunFile)) { Log "אין קובץ הגדרות תקין ב-${ConfigFile}: $($_.Exception.Message)"; exit 1 } }
Apply-Config $config
$token = if ($config) { [string]$config.token } else { "" }
if (-not ($Check -or $MakeRunFile) -and $token -notmatch '^nhs_[0-9a-f]{48}$') { Log "אין מפתח תקין ב-$ConfigFile"; exit 1 }
$headers = @{ Authorization = "Bearer $token" }

function Call([string]$action, $body) {
  $json = $body | ConvertTo-Json -Depth 6 -Compress
  $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
  return Invoke-RestMethod -Uri "$Site/api/hash-sync/$action" -Method Post -Headers $headers -ContentType "application/json; charset=utf-8" -Body $bytes -TimeoutSec 60
}

# ---------- חשבשבת: קריאה בלבד ----------
$cn = New-Object System.Data.SqlClient.SqlConnection "Server=$Server;Database=$Database;Integrated Security=True;Connect Timeout=8;Application Name=GOLD FLOW hash-sync (read only)"
function Query([string]$sql, [hashtable]$params = @{}) {
  $cmd = $cn.CreateCommand()
  $cmd.CommandText = $sql
  $cmd.CommandTimeout = 60
  foreach ($k in $params.Keys) { [void]$cmd.Parameters.AddWithValue("@$k", [string]$params[$k]) }
  $t = New-Object System.Data.DataTable
  $t.Load($cmd.ExecuteReader())
  return ,$t
}

# >>> item cards: the only write to Hashavshevet's SQL (insert into dbo.Items)
# ---------- כרטיסי פריט ישירות ב־dbo.Items (the owner 25.11 10:17: "תיקון שאני לא צריך להתערב בו בכלל") ----------
# Masofon2 לא קולט כרטיסי פריט: שלב -2 עונה "Itemin.prm קובץ לא קיים 4" בכל ריצה, גם כש־Procmon מראה שהקובץ נפתח ונקרא (25.11 09:37).
# לכן הכרטיס נכתב ישירות לטבלה, כמו 16 הכרטיסים של 25.11 09:05 (אחריהם נקלטו 20 תעודות): עותק של כרטיס אמיתי קיים — אותה יחידה, בלי עץ,
# מטריצה או שורות בטבלאות הצד — עם המפתח, השם, היחידה וקוד המיון שהאתר שלח. טרנזקציה אחת: בדיוק מספר הכרטיסים, ורק מפתח שאין בטבלה,
# אחרת ROLLBACK ושום דבר לא נכתב. כל מזהה שנכתב נרשם ביומן (החזרה: delete from dbo.Items where ID in (...)). חיבור נפרד: החיבור של הקריאה נשאר לקריאה.
$ItemCardCopy = @{
  # BarCode / Localization: NULL, as on a card Hashavshevet opens itself. '' made Hashavshevet put BarCode into the StockMoves update of a credit
  # invoice, and the save failed: "Invalid column name 'BarCode'" (לקוח ה, invoice 84144, 15.12.2026)
  'ItemKey' = 'n.k'; 'ItemName' = 'n.nm'; 'SalesUnit' = '@u'; 'SortGroup' = '@sort'; 'ForignName' = "''"; 'BarCode' = 'null'; 'Localization' = 'null'
  'ItemNote' = "''"; 'ExtText1' = "''"; 'ExtText2' = "''"; 'Price' = '0'; 'PurchPrice' = '0'; 'Quantity' = '0'; 'LastQuantity' = '0'; 'Expected' = '0'
  'BDate' = 'cast(cast(getdate() as date) as datetime)'
}
# הפקודה, בלי מסד (נבדקת ב־CI): העמודות של dbo.Items (בלי identity / מחושבות), ומספר הכרטיסים. פרמטרים: @k0.. @n0.. @u @sort @src
function Get-ItemCardSql([string[]]$columns, [int]$count) {
  $exprs = @($columns | ForEach-Object { if ($ItemCardCopy.ContainsKey($_)) { $ItemCardCopy[$_] } else { "s.[$_]" } })
  $values = @(for ($i = 0; $i -lt $count; $i++) { "(@k$i, @n$i)" })
  return @"
set xact_abort on;
declare @n table (k varchar(20) not null primary key, nm varchar(100) not null);
declare @ids table (ID int not null, ItemKey varchar(20) not null);
insert into @n (k, nm) values $($values -join ', ');
begin tran;
if (select count(*) from @n) <> $count or exists (select 1 from dbo.Items with (updlock, holdlock) where ItemKey in (select k from @n))
begin rollback tran; raiserror('GOLD FLOW: not exactly $count new item keys - rolled back, nothing written', 16, 1); return; end
insert into dbo.Items ($(($columns | ForEach-Object { "[$_]" }) -join ', '))
output inserted.ID, inserted.ItemKey into @ids (ID, ItemKey)
select $($exprs -join ', ') from dbo.Items s cross join @n n where s.ID = @src;
if (select count(*) from @ids) <> $count
begin rollback tran; raiserror('GOLD FLOW: the insert did not write exactly $count cards - rolled back', 16, 1); return; end
commit tran;
select ID, ItemKey from @ids order by ID;
"@
}
# כרטיסים מהאתר ($files.cards: key, name, unit, sort). מחזיר ok, ids, error. מפתח שכבר בטבלה לא נכתב שוב (ומי שכתב אותו — לא אנחנו — לא נוגעים בו)
function Add-ItemCards($cards) {
  $list = @($cards | Where-Object { $_ -and ([string]$_.key).Trim() })
  if (-not $list.Count) { return @{ ok = $true; ids = @(); error = "" } }
  $w = New-Object System.Data.SqlClient.SqlConnection "Server=$Server;Database=$Database;Integrated Security=True;Connect Timeout=8;Application Name=GOLD FLOW hash-sync (item cards)"
  function W([string]$sql) { $c = $w.CreateCommand(); $c.CommandText = $sql; $c.CommandTimeout = 60; $t = New-Object System.Data.DataTable; $t.Load($c.ExecuteReader()); return ,$t }
  try {
    $w.Open()
    $guard = (W "select (select count(*) from sys.triggers where parent_id = object_id('dbo.Items')) as trg, (select count(*) from sys.foreign_keys where referenced_object_id = object_id('dbo.Items') or parent_object_id = object_id('dbo.Items')) as fks").Rows[0]
    if ([int]$guard.trg -or [int]$guard.fks) { return @{ ok = $false; ids = @(); error = "dbo.Items has triggers ($($guard.trg)) or foreign keys ($($guard.fks)): a copied card may be incomplete, nothing written" } }
    $units = @($list | ForEach-Object { ([string]$_.unit).Trim() } | Select-Object -Unique)
    if ($units.Count -ne 1) { return @{ ok = $false; ids = @(); error = "cards with different units ($($units -join ', ')): nothing written" } }
    $unit = $units[0]
    $fresh = @()
    foreach ($c in $list) {
      $k = ([string]$c.key).Trim()
      $c2 = $w.CreateCommand(); $c2.CommandText = "select count(*) from dbo.Items where ItemKey = @k"; [void]$c2.Parameters.Add("@k", [Data.SqlDbType]::VarChar, 20); $c2.Parameters["@k"].Value = $k
      if ([int]$c2.ExecuteScalar() -eq 0 -and -not (@($fresh | ForEach-Object { $_.key }) -contains $k)) { $fresh += @{ key = $k; name = ([string]$c.name).Trim(); sort = [int]$c.sort } }
    }
    if (-not $fresh.Count) { return @{ ok = $true; ids = @(); error = "" } }
    # כרטיס המקור: החדש ביותר עם אותה יחידה, בלי עץ / מטריצה / דמה, ובלי שורה בטבלאות הצד של פריט (כך עותק שלו שלם ככרטיס)
    $side = @('AlterKeys', 'AlternativeItems', 'ItemsPerUnit', 'PriceLists', 'SpecialPrices', 'IMatrixItems', 'ItemsInstances', 'Trees') | Where-Object { -not ((W "select object_id('dbo.$_') as o").Rows[0].o -is [DBNull]) }
    $notIn = ($side | ForEach-Object { " and not exists (select 1 from dbo.[$_] x where x.ItemKey = i.ItemKey)" }) -join ''
    $src = $w.CreateCommand()
    $src.CommandText = "select top 1 i.ID from dbo.Items i where isnull(i.ItemName, '') <> '' and i.SalesUnit = @u and isnull(i.TreeType, 0) = 0 and isnull(i.MatrixFlag, 0) = 0 and isnull(i.Dumi, 0) = 0$notIn order by i.ID desc"
    [void]$src.Parameters.Add("@u", [Data.SqlDbType]::VarChar, 5); $src.Parameters["@u"].Value = $unit
    $srcId = $src.ExecuteScalar()
    if ($null -eq $srcId -or $srcId -is [DBNull]) { return @{ ok = $false; ids = @(); error = "no existing card with unit '$unit' to copy: nothing written" } }
    $columns = @((W "select name from sys.columns where object_id = object_id('dbo.Items') and is_identity = 0 and is_computed = 0 order by column_id").Rows | ForEach-Object { [string]$_.name })
    $cmd = $w.CreateCommand(); $cmd.CommandTimeout = 120; $cmd.CommandText = Get-ItemCardSql $columns $fresh.Count
    for ($i = 0; $i -lt $fresh.Count; $i++) {
      [void]$cmd.Parameters.Add("@k$i", [Data.SqlDbType]::VarChar, 20); $cmd.Parameters["@k$i"].Value = $fresh[$i].key
      [void]$cmd.Parameters.Add("@n$i", [Data.SqlDbType]::VarChar, 100); $cmd.Parameters["@n$i"].Value = $fresh[$i].name
    }
    [void]$cmd.Parameters.Add("@u", [Data.SqlDbType]::VarChar, 5); $cmd.Parameters["@u"].Value = $unit
    [void]$cmd.Parameters.Add("@sort", [Data.SqlDbType]::Int); $cmd.Parameters["@sort"].Value = [int]$fresh[0].sort
    [void]$cmd.Parameters.Add("@src", [Data.SqlDbType]::Int); $cmd.Parameters["@src"].Value = [int]$srcId
    $t = New-Object System.Data.DataTable
    $t.Load($cmd.ExecuteReader())
    $ids = @($t.Rows | ForEach-Object { "$($_.ID)=$($_.ItemKey)" })
    Log "כרטיסי פריט נכתבו ישירות ב-dbo.Items (עותק של כרטיס $srcId): $($ids -join ', ')"
    # קריאה חוזרת: השם והיחידה כפי שנשמרו (הקידוד של העברית עובר דרך ה־collation של הטבלה)
    foreach ($f in $fresh) {
      $rb = $w.CreateCommand(); $rb.CommandText = "select ItemName, SalesUnit from dbo.Items where ItemKey = @k"; [void]$rb.Parameters.Add("@k", [Data.SqlDbType]::VarChar, 20); $rb.Parameters["@k"].Value = $f.key
      $r = $rb.ExecuteReader(); [void]$r.Read(); $nm = ([string]$r["ItemName"]).Trim(); $un = ([string]$r["SalesUnit"]).Trim(); $r.Close()
      if ($nm -ne $f.name -or $un -ne $unit) { return @{ ok = $false; ids = $ids; error = "card $($f.key) was written but reads back different (name '$nm', unit '$un')" } }
    }
    return @{ ok = $true; ids = $ids; error = "" }
  }
  catch { return @{ ok = $false; ids = @(); error = $_.Exception.Message } }
  finally { if ($w.State -eq "Open") { $w.Close() } }
}
# כרטיס שנכתב עם ברקוד / מיקום '' (במקום NULL, כמו בכרטיס שחשבשבת פותחת) מפיל שמירת זיכוי: "Invalid column name 'BarCode'" (לקוח ה, 15.12.2026,
# הבעלים: "כן, לתקן כרטיסים + סוכן"). פעם אחת: '' → NULL בשתי העמודות, רק כשיש עד $EmptyCodesMax כרטיסים כאלה (15.12: 21), בלי triggers על הטבלה,
# בטרנזקציה עם המספר המדויק או ROLLBACK, והמזהים + פקודת ההחזרה ביומן. כשאין כרטיס כזה: קריאה אחת ושום כתיבה.
$EmptyCodesMax = 30
function Repair-EmptyCardCodes {
  $w = New-Object System.Data.SqlClient.SqlConnection "Server=$Server;Database=$Database;Integrated Security=True;Connect Timeout=8;Application Name=GOLD FLOW hash-sync (item cards)"
  function W([string]$sql) { $c = $w.CreateCommand(); $c.CommandText = $sql; $c.CommandTimeout = 60; $t = New-Object System.Data.DataTable; $t.Load($c.ExecuteReader()); return ,$t }
  try {
    $w.Open()
    $rows = @((W "select ID, ItemKey, case when BarCode = '' then 1 else 0 end as b, case when Localization = '' then 1 else 0 end as l from dbo.Items where BarCode = '' or Localization = '' order by ID").Rows)
    $n = $rows.Count
    if (-not $n) { return @{ fixed = 0; error = "" } }
    if ($n -gt $EmptyCodesMax) { $e = "$n item cards with an empty barcode / location (more than $EmptyCodesMax): not changed, check by hand"; Log $e; return @{ fixed = 0; error = $e } }
    $g = (W "select (select count(*) from sys.triggers where parent_id = object_id('dbo.Items')) as trg, isnull(has_perms_by_name('dbo.Items', 'OBJECT', 'UPDATE'), 0) as up").Rows[0]
    if ([int]$g.trg) { $e = "dbo.Items has triggers ($($g.trg)): empty barcodes not changed"; Log $e; return @{ fixed = 0; error = $e } }
    if (-not [int]$g.up) { $e = "no UPDATE right on dbo.Items for this account: empty barcodes not changed"; Log $e; return @{ fixed = 0; error = $e } }
    $ids = @($rows | ForEach-Object { [int]$_.ID })
    $barIds = @($rows | Where-Object { [int]$_.b } | ForEach-Object { [int]$_.ID })
    $locIds = @($rows | Where-Object { [int]$_.l } | ForEach-Object { [int]$_.ID })
    [void](W @"
set xact_abort on;
begin tran;
update dbo.Items set BarCode = case when BarCode = '' then null else BarCode end, Localization = case when Localization = '' then null else Localization end
  where ID in ($($ids -join ',')) and (BarCode = '' or Localization = '');
if @@rowcount <> $n begin rollback tran; raiserror('GOLD FLOW: the empty barcodes changed meanwhile - rolled back, nothing written', 16, 1); return; end
commit tran;
select 1 as ok;
"@)
    $undo = @()
    if ($barIds.Count) { $undo += "update dbo.Items set BarCode = '' where ID in ($($barIds -join ','))" }
    if ($locIds.Count) { $undo += "update dbo.Items set Localization = '' where ID in ($($locIds -join ','))" }
    Log "כרטיסי פריט: ברקוד / מיקום ריק ('') הוחלף ב-NULL ב-$n כרטיסים: $(@($rows | ForEach-Object { "$($_.ID)=$($_.ItemKey)" }) -join ', '). החזרה: $($undo -join '; ')"
    return @{ fixed = $n; error = "" }
  }
  catch { $e = "empty barcodes not changed: $($_.Exception.Message)"; Log $e; return @{ fixed = 0; error = $e } }
  finally { if ($w.State -eq "Open") { $w.Close() } }
}
# <<< item cards

# הקליטה רצה כאן, בשרת (CTO + הבעלים 23.11: המחשב של איש ה־IT לשעבר יצא משימוש). אין יותר המתנה למחשב אחר: קובץ שנשאר בתיקייה מריצה שנעצרה
# לא נקלט בדיעבד — הוא עובר ל־failed\ והתעודות שלו נבדקות בחשבשבת אחת אחת (ראו בתחילת הריצה, למטה).
$Doc = Join-Path $ImportDir "IMOVEIN.DOC"
# הדיווח לאתר סומך על הקובץ הזה, ולכן גם הוא ליד המפתח
$StateFile = Join-Path $env:ProgramData "GoldFlow\waiting.json"
# כרטיס פריט שהקליטה פתחה ולא תואם ל־GOLD FLOW: כל עוד הקובץ קיים, שום קליטה לא יוצאת (ליד המפתח, למנהלים בלבד)
$HoldFile = Join-Path $env:ProgramData "GoldFlow\items-hold.json"
# הגרסה של הסוכן: מוצגת ב־-Check ונשלחת ב־hello. run.ps1 מוריד את הקובץ מהאתר לפני כל ריצה, ולכן היא רק אומרת איזה קובץ רץ
$AgentVersion = "2026.12.15.1"
# בקשה לקליטת ניסיון (-Probe) והתוצאה שלה: ליד המפתח, לא בתיקיית הקליטה הפתוחה
$ProbeFile = Join-Path $env:ProgramData "GoldFlow\probe.request"
$ProbeResult = Join-Path $env:ProgramData "GoldFlow\probe.result.txt"
$CheckFile = Join-Path $env:ProgramData "GoldFlow\hash-sync-check.txt"
# מתי הקליטה התחילה לרוץ בשרת הזה: נכתב פעם אחת, לפני הריצה הראשונה של קובץ ההפעלה. יומני goldflow.bat.err* מלפני כן הם של הקליטה הישנה
$SinceFile = Join-Path $env:ProgramData "GoldFlow\server-import-since.txt"

# מה נוצר: לפי מפתח הלקוח ומספר התעודה (אסמכתא), ת.מ. סוכן (10) או ת.מ. יצוא סוכן (135), וגם המסמכים הרגילים של הקבצים מלפני 2.11
# המסמך עצמו עובר לאתר, שמשווה אותו למה שנשלח (בדיקה אחרי קליטה). מלאי: רק כשמסמך אחר לא נגע בפריט מאז השליחה (maxStockId)
# $notFound — הסיבה לתעודה שלא נמצאה כשהיא ידועה (קובץ שלא נקלט, ריצה שנעצרה); ריק — מה שיומן Masofon2 אמר.
# $problem — תקלה של הריצה כולה (למשל: קובץ ההפעלה לא הסתיים בזמן): נשמרת באתר כ־last_error, יחד עם הדיווח
function Report-Batch([string]$batch, $batchNotes, $before, $maxStockId, [datetime]$since = [datetime]::MinValue, [string]$notFound = "", [string]$problem = "") {
  $results = @()
  $errLog = $null
  foreach ($n in @($batchNotes)) {
    $rows = @((Query "select ID, DocumentID, Status from dbo.Stock where AccountKey = @key and DocNumber = @doc and DocumentID in (4, 10, 119, 135) and isnull(Status, 1) <> 0 order by ID desc" @{ key = $n.customerKey; doc = [string]$n.hashDocNo }).Rows)
    if ($rows.Count) {
      $id = [int]$rows[0].ID
      $documentId = [int]$rows[0].DocumentID
      $moves = @((Query "select ItemKey, Quantity, Price * (1 - isnull(DiscountPrc, 0) / 100) as Net from dbo.StockMoves where StockID = @id and isnull(Tree, 0) <> 1" @{ id = [string]$id }).Rows)
      $lines = @($moves | ForEach-Object { @{ item = [string]$_.ItemKey; qty = [double]$_.Quantity; price = [double]$_.Net } })
      $balance = @()
      if ($null -ne $maxStockId) {
        $sign = [double](Query "select StockUpdate from dbo.DocumentsDef where DocumentID = @doc" @{ doc = [string]$documentId }).Rows[0].StockUpdate
        foreach ($item in @($lines | ForEach-Object { $_.item } | Select-Object -Unique)) {
          $others = [int](Query "select count(*) as n from dbo.StockMoves where ItemKey = @item and StockID > @max and StockID <> @id" @{ item = $item; max = [string]$maxStockId; id = [string]$id }).Rows[0].n
          if ($others -gt 0) { continue }
          $was = @($before | Where-Object { $_.item -eq $item })
          $start = if ($was.Count) { [double]$was[0].qty } else { 0 }
          $after = [double](Query "select isnull(Quantity, 0) as q from dbo.Items where ItemKey = @item" @{ item = $item }).Rows[0].q
          $sum = 0.0
          foreach ($l in $lines) { if ($l.item -eq $item) { $sum += $l.qty } }
          $balance += @{ item = $item; before = $start; after = $after; expected = $start + $sign * $sum }
        }
      }
      # תעודת חו"ל: הפוטר כמו שנשמר בחשבשבת (ExtraText2 משקל, ExtraText5 משטחים, ExtraNum1 קרטונים, ExtraNum2 יח' בקרטון), לבדיקה מול מה שנשלח.
      # קריאה בלבד. כשל בקריאה הזאת מוותר על הבדיקה הזאת בלבד ולא על הדיווח
      $extra = $null
      if ($documentId -eq 135) {
        try {
          $e = @((Query "select ExtraText2, ExtraText5, ExtraNum1, ExtraNum2 from dbo.Stock where ID = @id" @{ id = [string]$id }).Rows)[0]
          $extra = @{ weight = ([string]$e.ExtraText2).Trim(); pallets = ([string]$e.ExtraText5).Trim(); boxes = [double]($e.ExtraNum1 -as [double]); perBox = [double]($e.ExtraNum2 -as [double]) }
        } catch { Log "קריאת פוטר היצוא נכשלה ($($n.docNo)): $($_.Exception.Message)" }
      }
      $doc = @{ count = $rows.Count; status = [int]$rows[0].Status; documentId = $documentId; lines = $lines; balance = $balance; extra = $extra }
      $results += @{ id = $n.id; stockId = $id; documentId = $documentId; doc = $doc }
    }
    else {
      # הסיבה האמיתית: יומן Masofon2 (goldflow.bat*.err) שנכתב מאז תחילת ההרצה; האתר שומר אותו על התעודה (תיקון חירום 23.11)
      # קובץ שלא נקלט בכלל (ריצה שנעצרה): יומן Masofon2 של ריצות אחרות לא שייך לתעודה
      if ($null -eq $errLog) { $errLog = if ($notFound -and -not $script:ErrHits.Count) { "" } else { Read-ErrLog $since } }
      $reason = if ($script:ErrHits.Count -or -not $notFound) { Why-NotFound "לא נמצאה בחשבשבת אחרי הקליטה — ראו את יומן השגיאות של Masofon2" } else { $notFound }
      $results += @{ id = $n.id; error = $reason; errLog = $errLog }
    }
  }
  $script:LastImported = @($results | Where-Object { $_.stockId } | ForEach-Object { [string]$_.id })
  $report = Call "report" @{ batch = $batch; results = $results; error = $problem; run = $script:LastRun; diag = (Get-Diag) }
  $script:LastFailed = [int]$report.failed
  Log "נקלטו $($report.imported), נכשלו $($report.failed)"
}
$script:LastImported = @()

# ---------- פריטים שהקליטה פותחת בעצמה (items_auto_open, CTO 24.11) ----------
# העמודות של שם הפריט ויחידת המידה בכרטיס הפריט (dbo.Items), מהטבלה עצמה (INFORMATION_SCHEMA), פעם אחת לריצה. קריאה בלבד
$script:ItemCols = $null
function Get-ItemCardColumns {
  if ($script:ItemCols) { return $script:ItemCols }
  $cols = @((Query "select COLUMN_NAME as name from INFORMATION_SCHEMA.COLUMNS where TABLE_SCHEMA = 'dbo' and TABLE_NAME = 'Items'").Rows | ForEach-Object { [string]$_.name })
  $name = ""
  foreach ($c in @("ItemName", "Name")) { $hit = @($cols | Where-Object { $_ -ieq $c }); if ($hit.Count -and -not $name) { $name = [string]$hit[0] } }
  $unit = ""
  foreach ($c in @("Unit", "UnitName", "MeasureUnit", "Measure", "UnitDesc")) { $hit = @($cols | Where-Object { $_ -ieq $c }); if ($hit.Count -and -not $unit) { $unit = [string]$hit[0] } }
  $script:ItemCols = @{ name = $name; unit = $unit; all = $cols }
  return $script:ItemCols
}
# כרטיס הפריט כמו שהוא בחשבשבת: שם ויחידה ($null = העמודה לא ידועה), או $null כשאין כרטיס
function Read-ItemCard([string]$key) {
  $c = Get-ItemCardColumns
  $nameSql = if ($c.name -match '^[A-Za-z0-9_]+$') { "[$($c.name)]" } else { "null" }
  $unitSql = if ($c.unit -match '^[A-Za-z0-9_]+$') { "[$($c.unit)]" } else { "null" }
  $rows = @((Query "select top 1 $nameSql as name, $unitSql as unit from dbo.Items where ItemKey = @key" @{ key = $key }).Rows)
  if (-not $rows.Count) { return $null }
  return @{ name = $(if ($c.name) { [string]$rows[0].name } else { $null }); unit = $(if ($c.unit) { [string]$rows[0].unit } else { $null }) }
}
function Normalize-CardText([string]$text) { return (($text -replace '\s+', ' ').Trim()) }
# מה שנמצא בכרטיס מול מה ש־GOLD FLOW שלח בשורה (שם ויחידה). ריק: זהה. אחרת: מה שונה, במילים
function Compare-ItemCard($want, $found) {
  if ($null -eq $found) { return "אין כרטיס פריט בחשבשבת" }
  $why = @()
  if ($null -eq $found.name) { $why += "שם הפריט לא נקרא (אין עמודת שם מוכרת ב־dbo.Items)" }
  elseif ((Normalize-CardText $found.name) -cne (Normalize-CardText ([string]$want.name))) { $why += "השם בחשבשבת '$(Normalize-CardText $found.name)' ולא '$(Normalize-CardText ([string]$want.name))'" }
  if ($null -eq $found.unit) { $why += "יחידת המידה לא נקראה (אין עמודת יחידה מוכרת ב־dbo.Items)" }
  elseif ((Normalize-CardText $found.unit) -cne (Normalize-CardText ([string]$want.unit))) { $why += "היחידה בחשבשבת '$(Normalize-CardText $found.unit)' ולא '$(Normalize-CardText ([string]$want.unit))'" }
  return ($why -join "; ")
}
# אחרי קליטה: כל פריט שהקליטה פתחה, של תעודה שנקלטה, נקרא בחזרה מחשבשבת. מחזיר את מה שלא תואם
function Test-AutoOpenItems($items, $imported) {
  $bad = @()
  foreach ($i in @($items)) {
    if (-not $i) { continue }
    $mine = @(@($i.notes) | Where-Object { @($imported) -contains [string]$_ })
    if (-not $mine.Count) { continue }
    $why = Compare-ItemCard $i (Read-ItemCard ([string]$i.key))
    if ($why) { $bad += @{ key = [string]$i.key; name = [string]$i.name; unit = [string]$i.unit; why = $why } }
  }
  return ,$bad
}
# כרטיס שלא תואם: נרשם בקובץ העצירה ומדווח (last_error). הקליטה נעצרת, וכל ריצה הבאה בודקת שוב לפני שהיא שולחת משהו (Test-ItemsHold)
function Stop-ForItems($bad, [string]$when) {
  try { (@{ at = (Get-Date).ToString("s"); items = @($bad) } | ConvertTo-Json -Depth 4) | Set-Content -LiteralPath $HoldFile -Encoding UTF8 } catch { Log "קובץ העצירה לא נכתב: $($_.Exception.Message)" }
  $text = (@($bad) | ForEach-Object { "$($_.key): $($_.why)" }) -join " · "
  Report-Stop "item-cards" "כרטיסי פריט שנפתחו בקליטה לא תואמים ל־GOLD FLOW ($when): $text. שום קליטה לא יוצאת עד שהכרטיסים מתוקנים בחשבשבת ($HoldFile)"
}
# בתחילת ריצה: קובץ עצירה מריצה קודמת. כל הכרטיסים שבו תקינים עכשיו — העצירה מוסרת; אחרת מדווחים שוב ולא שולחים כלום
function Test-ItemsHold {
  if (-not (Test-Path -LiteralPath $HoldFile)) { return $true }
  $hold = $null
  try { $hold = Get-Content -LiteralPath $HoldFile -Raw -Encoding UTF8 | ConvertFrom-Json } catch { Write-Caught $_ "Test-ItemsHold" }
  if (-not $hold -or -not @($hold.items).Count) {
    Report-Stop "item-cards" "קובץ העצירה של כרטיסי הפריט ($HoldFile) לא נקרא. שום קליטה לא יוצאת; בודקים את הכרטיסים בחשבשבת ומוחקים את הקובץ"
    return $false
  }
  $still = @()
  try {
    if ($cn.State -ne "Open") { $cn.Open() }
    foreach ($i in @($hold.items)) {
      $why = Compare-ItemCard $i (Read-ItemCard ([string]$i.key))
      if ($why) { $still += @{ key = [string]$i.key; name = [string]$i.name; unit = [string]$i.unit; why = $why } }
    }
  } finally { if ($cn.State -eq "Open") { $cn.Close() } }
  if ($still.Count) { Stop-ForItems $still "עדיין"; return $false }
  Remove-Item -LiteralPath $HoldFile -Force
  Log "כרטיסי הפריט שעצרו את הקליטה תואמים עכשיו בחשבשבת: $(@($hold.items | ForEach-Object { $_.key }) -join ', '). העצירה הוסרה"
  return $true
}

# ---------- הזמנות רכש (מודול הרכש; בעלים 20.11.2026: "כן, לבנות") ----------
# הזמנה שאושרה ב־GOLD FLOW, כשהמתג של הבעלים דולק: אותו מבנה שנקלט ביד בחברה האמיתית ב־15.11 (קוד 34, המספר שלנו נשמר).
# בריצה משלהן — PRM אחד לקובץ, והתעודות קודם. בחשבשבת רק קריאה; המסמך נוצר רק דרך הקליטה (Masofon2) במחשב של איש ה־IT לשעבר.
function Po-Types {
  $ids = @((Query "select AgentDocComrade as id from dbo.DocumentsDefV6 where Version6Code = 34").Rows | ForEach-Object { [int]$_.id } | Where-Object { $_ -gt 0 })
  if (-not $ids.Count) { throw "אין בחשבשבת סוג מסמך להזמנת רכש (DocumentsDefV6, קוד 34)" }
  return ,$ids
}
# המסמך של ההזמנה בחשבשבת: לפי הספק והמספר שלנו. issuedOnly — רק מופק (לפני השליחה: נקלטה כבר ביד?)
function Po-Doc($o, $types, [bool]$issuedOnly) {
  $status = if ($issuedOnly) { "s.Status = 1" } else { "isnull(s.Status, 1) <> 0" }
  # הפסיק: מערך גם כשיש שורה אחת (אחרת $rows[0] היה העמודה הראשונה של השורה)
  return ,@((Query "select top 1 s.ID, s.DocumentID from dbo.Stock s where s.AccountKey = @key and s.DocNumber = @doc and s.DocumentID in ($($types -join ',')) and $status and isnull(s.DocCancel, 0) = 0 order by s.ID desc" @{ key = [string]$o.supplierKey; doc = [string]$o.number }).Rows)
}
# השורות של המסמך, באותם שמות של שאילתת הרכש של hash-query (האתר בודק אותן מול ההזמנה ומקשר את הבקשות)
function Po-Result($o, $row, [bool]$before) {
  $id = [int]$row.ID
  $lines = @()
  foreach ($m in (Query "select m.ID as lineId, s.ID as docId, s.DocNumber as number, convert(varchar(10), s.ValueDate, 23) as date, s.AccountKey as accountKey, s.AccountName as accountName,
      isnull(m.LineNum, 0) as line, m.ItemKey as itemKey, m.ItemName as itemName, cast(m.Details as nvarchar(200)) as details, isnull(m.Quantity, 0) as qty,
      isnull(m.SupplyQuantity, 0) as openQty, isnull(m.CancelBalQuant, 0) as closedQty, convert(varchar(10), m.ExpireDate, 23) as expire,
      convert(varchar(10), m.DueDate, 23) as lineDue, isnull(m.Price, 0) as price, m.CurrencyCode as currency, isnull(s.CloseType, 0) as closeType
    from dbo.StockMoves m join dbo.Stock s on s.ID = m.StockID where s.ID = @id and isnull(m.ItemKey, '') <> '' order by m.LineNum" @{ id = [string]$id }).Rows) {
    $lines += @{ lineId = [int]$m.lineId; docId = [int]$m.docId; number = [string]$m.number; date = [string]$m.date; accountKey = [string]$m.accountKey; accountName = [string]$m.accountName
      line = [int]$m.line; itemKey = [string]$m.itemKey; itemName = [string]$m.itemName; details = [string]$m.details; qty = [double]$m.qty; openQty = [double]$m.openQty
      closedQty = [double]$m.closedQty; received = 0; expire = [string]$m.expire; lineDue = [string]$m.lineDue; price = [double]$m.price; currency = [string]$m.currency
      closeType = [int]$m.closeType }
  }
  return @{ id = [string]$o.id; stockId = $id; documentId = [int]$row.DocumentID; lines = $lines; before = $before }
}
# הטקסט המלא של יומן השגיאות החדש ביותר של Masofon2 (goldflow.bat*.err*), רק אם נכתב אחרי $since: אחרת הוא של הרצה קודמת. cp1255
# היומן נקרא על שם קובץ ההפעלה (<שם>.err): קודם השם ההיסטורי goldflow.bat, ואם אין כזה מאז $since — השם של קובץ ההפעלה בשרת.
# גם העותקים עם החותמת (goldflow.bat.err.DMY-<תאריך>.HMS-<שעה>.LOG): מ־24.11 Masofon2 במחשב של איש ה־IT לשעבר כותבת רק אותם, בלי goldflow.bat.err,
# והסוכן לא קרא אף מילה מהיומן — הסיבה לא הגיעה לאתר. יומן הצלחה (goldflow.bat.ok.…) אינו יומן שגיאות ולא נקרא
# איפה Masofon2 כותבת את היומן: התיקייה שבהגדרות (ErrDataPath, \\main_server\hash\rep\Err), ובמחשב שבו Masofon2 עוד לא הוגדרה — ברירת המחדל
# שלה, hashdoc\Err בתיקיית התוכנית (כך בשרת ב־23.11: C:\Hash7\hashdoc\Err). הסוכן קורא משתיהן; תיקייה שאין — מדולגת
function Get-ErrDirs {
  $dirs = @($ErrDir)
  try {
    $default = Join-Path (Find-RunDir) "hashdoc\Err"
    if ((Test-Path -LiteralPath $default) -and ($dirs -notcontains $default)) { $dirs += $default }
  } catch { Write-Caught $_ "Get-ErrDirs" }
  return $dirs
}
function Get-ErrLogs([string]$filter) {
  $logs = @()
  foreach ($d in (Get-ErrDirs)) {
    try { $logs += @(Get-ChildItem -LiteralPath $d -Filter $filter -ErrorAction Stop | Where-Object { -not $_.PSIsContainer }) } catch { Write-Caught $_ "Get-ErrLogs" }
  }
  return $logs
}
function Get-ErrFiles([datetime]$since) {
  $list = @(Get-ErrLogs "goldflow.bat*.err*" | Where-Object { $_.LastWriteTime -ge $since -and $_.Length -gt 0 })
  if (-not $list.Count) {
    $own = "*" + [System.IO.Path]::GetFileName($ImportBat) + "*.err*"
    $list = @(Get-ErrLogs $own | Where-Object { $_.LastWriteTime -ge $since -and $_.Length -gt 0 })
  }
  return @($list | Sort-Object LastWriteTime -Descending)
}
function Get-ErrText([datetime]$since) {
  try {
    $f = @(Get-ErrFiles $since)
    if (-not $f.Count) { return "" }
    return [System.Text.Encoding]::GetEncoding(1255).GetString([System.IO.File]::ReadAllBytes($f[0].FullName))
  } catch { return "" }
}
# מה שנשלח לאתר: עד 1500 תווים
function Read-ErrLog([datetime]$since) {
  $text = Get-ErrText $since
  return $(if ($text.Length -gt 1500) { $text.Substring(0, 1500) } else { $text })
}
# מה Masofon2 אמרה על הקבצים עצמם (תיקון חירום 2, 23.11). אותן שלוש תבניות כמו ב־rules/masofon-err.ts (מבחן משווה אותן):
# "קובץ לא קיים" (ה־PRM או ה־DAT לא נמצא), "מפתח פריט לא מופיע בבסיס הנתונים", "פטור ממעמ חייב להיות 1 או 0 בלבד"
function Get-ErrFindings([string]$text) {
  $lines = @(($text -split "`r?`n") | ForEach-Object { ($_ -replace '\s+', ' ').Trim() } | Where-Object { $_ } | Select-Object -Unique)
  return @{
    missingFile = @($lines | Where-Object { $_ -match 'קובץ\s+לא\s+קיים' })
    missingItem = @($lines | Where-Object { $_ -match 'מפתח\s+פריט\s+לא\s+מופיע' })
    vatFlag = @($lines | Where-Object { $_ -match 'פטור\s+ממעמ' })
  }
}
# שורת הזמנת היצוא לשורה של תעודת יצוא (the owner 25.11 07:21: "כן, מאשר שינוי בסוכן לקישור להזמנת היצוא"; 26/P00005: בהזמנה 141 שתי שורות לכל פריט).
# שורה אחת — כמו קודם. כמה שורות באותה הזמנה — הראשונה לפי מספר השורה שהיתרה הפתוחה שלה (כמות פחות מה שסופק, פחות מה שנסגר, פחות מה שתעודה
# קודמת בריצה הזו כבר לקחה) מכסה את כמות התעודה. שורות בכמה הזמנות — בלי קישור: לא מנחשים איזו הזמנה. מחזיר line (או null) ו־why
function Select-ExportLine($rows, [double]$want, [hashtable]$taken) {
  $rows = @($rows)
  if (-not $rows.Count) { return @{ line = $null; why = "no order line" } }
  $open = { param($r) [double]$r.qty - [double]$r.supplied - [double]$r.closed - [double]$taken[[string]$r.lineId] }
  if ($rows.Count -eq 1) {
    if ((& $open $rows[0]) -lt ($want - 0.0005)) { return @{ line = $null; why = "open balance is less than the note" } }
    return @{ line = $rows[0]; why = "" }
  }
  $orders = @($rows | ForEach-Object { [string]$_.orderNo } | Select-Object -Unique)
  if ($orders.Count -ne 1) { return @{ line = $null; why = "$($rows.Count) order lines match in $($orders.Count) export orders" } }
  $fit = @($rows | Where-Object { (& $open $_) -ge ($want - 0.0005) } | Sort-Object { [int]$_.lineNum })
  if (-not $fit.Count) { return @{ line = $null; why = "$($rows.Count) order lines match, none has the open balance" } }
  return @{ line = $fit[0]; why = "first open line $($fit[0].lineNum) of $($rows.Count) in export order $($fit[0].orderNo)" }
}
# הממצאים של ההרצה האחרונה: הם הסיבה שנשמרת על כל תעודה שלא נקלטה
$script:ErrHits = @()
$script:PrmAlerted = $false
# ---------- אבחון: מה Masofon2 והתיקייה ראו (hotfix-2: "Itemin.prm קובץ לא קיים" למרות ש־Put כתב אותו) ----------
# נשלח עם הדיווח הרגיל (report / error) ומוצג לאדמין במסך חשבשבת. בלי סודות: שורה שנראית כסיסמה / מפתח מוחלפת (גם באתר נעשה אותו ניקוי)
$script:ScanSince = (Get-Date).AddHours(-1)
function Hide-Secrets([string]$text) {
  $lines = @(($text -split "`r?`n") | ForEach-Object { if ($_ -match '(?i)pass|pwd|סיסמ|secret|token|nhs_|\bkey\b|\s-p\s?\S|/p[: ]') { "[שורה הוסתרה: ייתכן שיש בה סיסמה]" } else { $_ } })
  $out = $lines -join "`n"
  return $(if ($out.Length -gt 6000) { $out.Substring(0, 6000) } else { $out })
}
function List-Dir([string]$path) {
  try { return @(Get-ChildItem -LiteralPath $path -Force -ErrorAction Stop | Select-Object -First 80 | ForEach-Object { @{ name = $_.Name; size = $(if ($_.PSIsContainer) { -1 } else { $_.Length }); mtime = $_.LastWriteTime.ToString("s") } }) }
  catch { return @(@{ name = "(לא נגיש: $($_.Exception.Message))"; size = -1; mtime = "" }) }
}
function Get-Diag([string]$folder = "") {
  if (-not $folder) { $folder = $ImportDir }
  $bat = @()
  # קובץ ההפעלה של הסוכן, קובץ ההפעלה שנוצר בתיקיית התוכנה (אם יש) והגדרות Masofon2 (שורות -1 / -2 / -6), גם מתיקיית העבודה של הריצה
  foreach ($path in @(@($ImportBat, "C:\Hash7\goldflow.bat", "C:\Hash7\masofon.ini", "C:\Hash\goldflow.bat", (Join-Path (Find-RunDir) "masofon.ini")) | Select-Object -Unique)) {
    try { if (Test-Path -LiteralPath $path) { $bat += @{ path = $path; mtime = (Get-Item -LiteralPath $path).LastWriteTime.ToString("s"); text = (Hide-Secrets ([System.Text.Encoding]::GetEncoding(1255).GetString([System.IO.File]::ReadAllBytes($path)))) } } } catch { Write-Caught $_ "Get-Diag" }
  }
  $err = @()
  try {
    foreach ($f in @(Get-ErrFiles $script:ScanSince | Select-Object -First 4)) {
      $err += @{ name = $f.Name; mtime = $f.LastWriteTime.ToString("s"); text = (Hide-Secrets ([System.Text.Encoding]::GetEncoding(1255).GetString([System.IO.File]::ReadAllBytes($f.FullName)))) }
    }
  } catch { Write-Caught $_ "Get-Diag" }
  return @{ at = (Get-Date).ToString("s"); computer = $env:COMPUTERNAME; importDir = $folder; importShare = $ImportShare; dir = (List-Dir $folder); share = (List-Dir $ImportShare); bat = $bat; err = $err }
}
# התראת "קובץ PRM חסר": פעם אחת בכל הרצה של הסקריפט (לא פעם לכל תעודה), כמשימה אחת למשרד באתר ובשורה בולטת ביומן
function Raise-MissingPrm([string]$detail) {
  Log "! קובץ PRM חסר: $detail"
  if ($script:PrmAlerted) { return }
  $script:PrmAlerted = $true
  try { [void](Call "error" @{ error = "קובץ PRM חסר: $detail"; kind = "missing-prm"; diag = (Get-Diag) }) } catch { Log "ההתראה לא נשלחה: $($_.Exception.Message)" }
}
# מצב שלושת ה־PRM (ושלושת קבצי הנתונים) בתיקיית הקליטה, ורישום ליומן. מחזיר רשימת מה שחסר או ריק
function Get-PrmState([string]$dir) {
  $missing = @()
  $bits = @()
  foreach ($name in @("HESHIN.PRM", "ITEMIN.PRM", "IMOVEIN.PRM", "HESHIN.DAT", "ITEMIN.DAT", "IMOVEIN.DOC")) {
    $path = Join-Path $dir $name
    $isPrm = $name -like "*.PRM"
    if (Test-Path -LiteralPath $path) {
      $len = (Get-Item -LiteralPath $path).Length
      $bits += "$name=$len"
      if ($isPrm -and $len -eq 0) { $missing += "$name (ריק, $path)" }
    }
    else {
      $bits += "$name=חסר"
      if ($isPrm) { $missing += "$name (לא נמצא ב־$path)" }
    }
  }
  Log "תיקיית הקליטה $dir : $($bits -join ', ')"
  return $missing
}
# הנתיב ש־Masofon2 מקבלת בקובץ ההפעלה: רק בקליטה אמיתית (בתיקיית הקליטה עצמה). חוסר כאן אומר שהקובץ שלנו לא נראה לה; לא עוצר את הקליטה
# (ייתכן שהבדיקה עצמה טועה), אלא רק מתריע
function Get-ShareIssues([string]$dir) {
  $issues = @()
  if ($dir -ne $ImportDir) { return $issues }
  # רק כשקובץ ההפעלה באמת פונה לנתיב הרשת. בשרת עצמו הקבצים נקראים מהדיסק המקומי, ומשימה בלי סיסמה (S4U) לא תמיד רואה נתיב רשת —
  # בדיקה כזו הייתה מרימה התראת "PRM חסר" כוזבת
  if (-not ([string](Get-RunFileText)).ToLower().Contains($ImportShare.ToLower())) { return $issues }
  foreach ($name in @("HESHIN.PRM", "ITEMIN.PRM", "IMOVEIN.PRM")) {
    try { if (-not (Test-Path -LiteralPath (Join-Path $ImportShare $name))) { $issues += "$name (לא נראה ב־$ImportShare)" } }
    catch { $issues += "$name (הנתיב $ImportShare לא נגיש: $($_.Exception.Message))" }
  }
  return $issues
}
# אחרי קליטה: קוראים את היומן החדש. רק "קובץ לא קיים" (חסר PRM / DAT) מעלה התראה אחת. "מפתח פריט לא מופיע" ו"פטור ממעמ" נשארים ביומן
# ובסיבת הכשל של התעודה (Why-NotFound), בלי התראה: הם אומרים משהו על התעודה, לא על ההתקנה. הממצאים נשמרים לסיבה על התעודות שלא נקלטו.
# $dir — התיקייה, כדי לרשום מה נשאר בה (Masofon2 עלולה לצרוך קבצים אחרי שקראה אותם)
function Scan-ErrLog([datetime]$since, [string]$dir) {
  $script:ScanSince = $since
  $f = Get-ErrFindings (Get-ErrText $since)
  $script:ErrHits = @($f.missingFile + $f.missingItem + $f.vatFlag)
  if ($f.missingItem.Count) { Log "! יומן Masofon2: $($f.missingItem -join ' | ')" }
  if ($f.vatFlag.Count) { Log "! יומן Masofon2: $($f.vatFlag -join ' | ')" }
  if ($f.missingFile.Count) {
    [void](Get-PrmState $dir)
    Raise-MissingPrm ((@($f.missingFile) | Select-Object -First 3) -join " | ")
  }
}
# הסיבה על התעודה שלא נקלטה: מה שחשבשבת אמרה (הממצאים), ואם לא אמרה כלום — כמו קודם
function Why-NotFound([string]$was) {
  if ($script:ErrHits.Count) { return "Masofon2: $((@($script:ErrHits) | Select-Object -First 3) -join ' | ')" }
  return $was
}
# הקובץ שנקלט עובר לארכיון רק כשההזמנה באמת נמצאה בחשבשבת (done\); קובץ שלא נקלט נשאר (failed\) עם יומן השגיאות לידו, ולא נמחק.
# שניהם מחוץ לתיקיית הקליטה עצמה, כדי שקובץ ישן לא יחכה שם ויתחבר ל־PRM של הרצה אחרת
function Archive-Import([bool]$ok, [string]$errText) {
  $stamp = (Get-Date).ToString("yyyyMMdd-HHmmss")
  $to = Join-Path $ImportDir $(if ($ok) { "done" } else { "failed" })
  New-Item -ItemType Directory -Force -Path $to | Out-Null
  foreach ($name in @("IMOVEIN.DOC", "IMOVEIN.PRM", "HESHIN.DAT", "ITEMIN.DAT")) {
    $from = Join-Path $ImportDir $name
    if (-not (Test-Path -LiteralPath $from)) { continue }
    # כרטיסים (DAT): רק קובץ שיש בו רשומות עובר לארכיון. אחרי כל שלב לא נשאר בתיקייה שום דבר שאפשר לקלוט שוב בטעות
    if ($name -like "*.DAT" -and (Get-Item -LiteralPath $from).Length -eq 0) { continue }
    Move-Item -LiteralPath $from -Destination (Join-Path $to ("$(($name -split '\.')[0]).$stamp.$(($name -split '\.')[1])")) -Force
  }
  if (-not $ok -and $errText) { [System.IO.File]::WriteAllText((Join-Path $to "IMOVEIN.$stamp.err.txt"), $errText, [System.Text.Encoding]::UTF8) }
}
# ---------- הרצת הקליטה בשרת (MAIN_SERVER) ----------
$script:LastRun = $null
$script:LastFailed = 0
$script:LastErrLog = $null
$script:RunFileText = $null
function Time-Left { return [int]($BudgetSec - $script:Clock.Elapsed.TotalSeconds) }
# כמה זמן קובץ ההפעלה מקבל עכשיו: מגבלת השלב, ולא יותר ממה שנשאר לריצה כולה (פחות 20 שניות לדיווח)
function Run-Timeout {
  $left = (Time-Left) - 20
  if ($left -gt $RunTimeoutSec) { return $RunTimeoutSec }
  if ($left -lt 10) { return 10 }
  return $left
}
# הטקסט של קובץ ההפעלה (cp1255), פעם אחת בריצה. אין קובץ: ריק
function Get-RunFileText {
  if ($null -eq $script:RunFileText) {
    $script:RunFileText = ""
    try { if (Test-Path -LiteralPath $ImportBat) { $script:RunFileText = [System.Text.Encoding]::GetEncoding(1255).GetString([System.IO.File]::ReadAllBytes($ImportBat)) } } catch { Write-Caught $_ "Get-RunFileText" }
  }
  return $script:RunFileText
}
function Find-RunDir {
  if ($RunDir) { return $RunDir }
  try {
    $m = [regex]::Match([string](Get-RunFileText), '(?i)([a-z]:\\[^"\r\n<>|*?]*?\.exe)')
    if ($m.Success) {
      $exeDir = Split-Path -Parent $m.Groups[1].Value
      if ($exeDir -and (Test-Path -LiteralPath $exeDir)) { return $exeDir }
    }
  } catch { Write-Caught $_ "Find-RunDir" }
  # תיקיית התוכנה של חשבשבת: קובץ ההפעלה המקורי קורא לתוכנית בשמה בלבד, ו־masofon.ini נמצא שם
  if (Test-Path -LiteralPath "C:\Hash7") { return "C:\Hash7" }
  return (Split-Path -Parent $ImportBat)
}
# השורות של Masofon2 בטקסט (קובץ ההפעלה, או יומן השגיאות שמעתיק אותן): "<תוכנית> <חברה> -<קוד> -<קובץ> -FixedLength -Ansi2Ansi -<prm> ...".
# קוד 2 = פריטים (ITEMIN), 1 = חשבונות (HESHIN), 6 = מסמכי מלאי (IMOVEIN); 118 = מסמכי מלאי למאגר הזמני
function Get-RunLines([string]$text) {
  $out = @()
  # שורות היומן של Masofon2 נגמרות ב־CR CR: מפצלים על כל רצף של CR / LF
  foreach ($line in ($text -split "[`r`n]+")) {
    $m = [regex]::Match($line, '^(?<head>.*?)\s-(?<code>\d{1,3})\s+(?<rest>-\S.*)$')
    if (-not $m.Success) { continue }
    $out += @{ code = $m.Groups["code"].Value; head = $m.Groups["head"].Value.Trim(); list = @($m.Groups["rest"].Value.Trim() -split '\s+'); line = $line.Trim() }
  }
  return ,$out
}
# המשתמש של חשבשבת כפי שהוא בקובץ: מהבתים (cp1255), לא מהקלדה
function Get-ImportUser {
  return [System.Text.Encoding]::GetEncoding(1255).GetString([byte[]]@($UserHex -split '\s+' | Where-Object { $_ } | ForEach-Object { [Convert]::ToByte($_, 16) }))
}
# הצורה של שורה כפי ש־Masofon2 רשמה אותה ביומן ב־23.11 (מהבתים של היומן): אחרי ה־PRM — ריק, המשתמש, ריק, -0, -0 (אפס, לא האות O), ארבעה ריקים;
# בשורת התעודות (-6) הרביעי הוא -YES ואחריו עוד ריק
function Get-ExpectedList([string]$code, [string]$folder) {
  $data = @{ "2" = "itemin.dat"; "1" = "heshin.dat"; "6" = "imovein.doc" }[$code]
  $prm = @{ "2" = "itemin.prm"; "1" = "heshin.prm"; "6" = "imovein.prm" }[$code]
  if (-not $data) { return $null }
  $list = @(("-" + (Join-Path $folder $data)), "-FixedLength", "-Ansi2Ansi", ("-" + (Join-Path $folder $prm)), "-", ("-" + (Get-ImportUser)), "-", "-0", "-0", "-", "-", "-")
  if ($code -eq "6") { $list += @("-YES", "-") } else { $list += "-" }
  return ,$list
}
# מה לא בסדר בארגומנטים של שורה (באנגלית, ל־-Check ול־-MakeRunFile). ריק: השורה בצורה המוכרת
function Test-ArgForm([string]$code, $items) {
  $issues = @()
  $list = @($items)
  if ($list.Count -lt 4) { return ,@("too few arguments") }
  if ($list[0] -notmatch '^-.+\.(dat|doc)$') { $issues += "argument 1 must be -<data file> (.dat / .doc), found $($list[0])" }
  if ($list[1] -cne "-FixedLength") { $issues += "argument 2 must be -FixedLength, found $($list[1])" }
  if ($list[2] -cne "-Ansi2Ansi") { $issues += "argument 3 must be -Ansi2Ansi, found $($list[2])" }
  if ($list[3] -notmatch '^-.+\.prm$') { $issues += "argument 4 must be -<prm file>, found $($list[3])" }
  if (@($list | Where-Object { -not $_.StartsWith("-") }).Count) { $issues += "every argument must start with '-' (an empty one is a bare '-')" }
  $rest = @($list | Select-Object -Skip 4)
  $user = "-" + (Get-ImportUser)
  if (@($rest | Where-Object { $_ -ceq $user }).Count -ne 1) { $issues += "the Hashavshevet user argument (cp1255 $UserHex) must appear exactly once" }
  if (@($rest | Where-Object { $_ -ceq "-O" -or $_ -ceq "-o" }).Count) { $issues += "-O (the letter) found: it must be -0 (zero)" }
  $zero = [array]::IndexOf($rest, "-0")
  if ($zero -lt 0 -or [string]$rest[$zero + 1] -cne "-0") { $issues += "-0 -0 (two zeros) is missing" }
  if ($code -eq "6" -and @($rest | Where-Object { $_ -ceq "-YES" }).Count -ne 1) { $issues += "-YES must appear once on the -6 line" }
  $extra = @($rest | Where-Object { $_ -cne "-" -and $_ -cne $user -and $_ -cne "-0" -and $_ -cne "-YES" -and $_ -cne "-O" -and $_ -cne "-o" })
  if ($extra.Count) { $issues += "unexpected arguments: $($extra -join ' ')" }
  return ,$issues
}
# מה שאסור להריץ: "temp-store" — קליטה למאגר הזמני (-118): המסמך לא נוצר באמת; "no-yes" — שורת התעודות (-6) בלי -YES: בלי פסילת כפילויות
function Get-RunFileProblems {
  $problems = @()
  $text = [string](Get-RunFileText)
  $lines = Get-RunLines $text
  if (@($lines | Where-Object { $_.code -eq "118" }).Count -or $text -match '(?<![\w.\\-])-118(?!\w)') { $problems += "temp-store" }
  if (@($lines | Where-Object { $_.code -eq "6" -and @($_.list) -notcontains "-YES" }).Count) { $problems += "no-yes" }
  return ,$problems
}
# יומני האצווה של חשבשבת בתיקיית התוכנה (BatchLog*.txt): הגודל לפני הריצה, כדי לקרוא אחריה רק את מה שנוסף
function Get-BatchMarks {
  $marks = @{}
  try { foreach ($f in @(Get-ChildItem -LiteralPath (Find-RunDir) -Filter "BatchLog*.txt" -ErrorAction Stop)) { $marks[$f.FullName] = $f.Length } } catch { Write-Caught $_ "Get-BatchMarks" }
  return $marks
}
# כשל כניסה לחברה (SQL של חשבשבת): שורה חדשה ביומן האצווה, בפלט או ביומן Masofon2 שאומרת Login failed, או שורת שגיאה שמזכירה את WIZSOFT.
# WIZSOFT לבדו לא מספיק: זה גם שם השרת (LOCALHOST\WIZSOFT), ושורה רגילה עם השם הייתה עוצרת קליטה תקינה. מחזיר את השורה (בלי סודות), או ריק
function Find-AuthFailure($marks, [string]$output) {
  $texts = @($output)
  try {
    foreach ($f in @(Get-ChildItem -LiteralPath (Find-RunDir) -Filter "BatchLog*.txt" -ErrorAction Stop)) {
      $from = 0
      if ($marks.ContainsKey($f.FullName)) { $from = [int]$marks[$f.FullName] }
      if ($f.Length -le $from) { continue }
      $bytes = [System.IO.File]::ReadAllBytes($f.FullName)
      $texts += [System.Text.Encoding]::GetEncoding(1255).GetString($bytes, $from, ($bytes.Length - $from))
    }
  } catch { Write-Caught $_ "Find-AuthFailure" }
  foreach ($line in (($texts -join "`n") -split "[`r`n]+")) {
    if ($line -match '(?i)login failed' -or ($line -match '(?i)wizsoft' -and $line -match '(?i)fail|denied|error|cannot|invalid|שגיא|נכשל')) { return (Hide-Secrets (($line -replace '\s+', ' ').Trim())) }
  }
  return ""
}
# טקסט של חלון, חלק חלק (כותרת, כל פקד, כל שורה): חלק שנראה כמו פרטי חיבור (DSN= / UID= / SERVER= ...) או שיש בו מילה של סוד מוחלף כולו.
# כך "Login failed for user WIZSOFT" נשאר, והשורה שלידו עם פרטי החיבור לא יוצאת מהשרת. הודעה שנבלעה בחלק מוסתר נשארת כסימן בלבד
function Hide-WindowText([string]$text) {
  $parts = @()
  foreach ($p in ($text -split '\s\|\s|[\r\n]+')) {
    $t = ($p -replace '\s+', ' ').Trim()
    if (-not $t) { continue }
    if ($t -match '(?i)\b(dsn|uid|user id|server|data source|database|driver)\s*=') { $t = "[connection details hidden]" }
    elseif ((Hide-Secrets $t) -ne $t) { $t = "[hidden]" }
    $parts += $t
  }
  $out = $parts -join " | "
  if ($text -match '(?i)login failed' -and $out -notmatch '(?i)login failed') { $out = "$out | Login failed (in a hidden part)" }
  return $out
}
# SQL Server רושם ביומן האירועים של Windows (Application, אירוע 18456) כל כניסה שהוא דחה: המשתמש, הסיבה ומאיפה. כניסה שנדחתה מהמחשב הזה
# מאז $since: התוכנה של חשבשבת (WizIni) לא נכנסה ל-SQL. רק קריאה. מחזיר שורה אחת, מנוסחת כך שהאתר לא יסתיר אותה, או ריק
# מה נספר: כניסה שנדחתה של המשתמש של הקליטה ($SqlUser), תמיד; של משתמש אחר — רק כשהריצה עצמה נכשלה ($anyUser: נעצרה בזמן או קוד יציאה לא 0).
# תוכנה אחרת בשרת שטעתה בכניסה בזמן קליטה תקינה לא עוצרת אותה
function Find-SqlRefusal([datetime]$since, [bool]$anyUser = $false) {
  try {
    $events = @(Get-WinEvent -FilterHashtable @{ LogName = "Application"; Id = 18456; StartTime = $since } -MaxEvents 30 -ErrorAction Stop | Where-Object { $_.ProviderName -like "MSSQL*" })
    foreach ($e in $events) {
      $m = (([string]$e.Message) -replace '\s+', ' ').Trim()
      if (-not $m) { $m = ((@($e.Properties | ForEach-Object { [string]$_.Value }) -join ' ') -replace '\s+', ' ').Trim() }
      if ($m -match '(?i)CLIENT:' -and $m -notmatch '(?i)CLIENT:\s*(127\.0\.0\.1|::1|<local machine>)') { continue }
      $who = ""
      $user = ""
      if ($m -match "(?i)user '([^']{1,60})'") { $user = [string]$Matches[1]; $who = " of '$user'" }
      if (-not $anyUser -and $user -ne $SqlUser) { continue }
      $why = ""
      if ($m -match '(?i)Reason:\s*(.+?)\s*(\[CLIENT|$)') { $why = " " + (($Matches[1] -replace '(?i)passwords?', 'credential').Trim()) }
      return "SQL Server refused the sign-in$who from this server at $($e.TimeCreated.ToString('HH:mm:ss')) (event 18456).$why"
    }
  } catch { Write-Caught $_ "Find-SqlRefusal" }
  return ""
}
# שדה שמקלידים בו (תיבת עריכה מכל סוג, רשימה נפתחת, שדה עם תווים מוסתרים) לא נקרא אף פעם: במקומו נרשם [edit]. מה שכתוב בו יכול להיות סיסמה
# על מה קובץ ההפעלה מחכה כשהוא לא מסתיים: התהליכים שהוא הפעיל, והחלונות שלהם (סוג, כותרת וטקסט). במשימה בלי מסך אף אחד לא רואה מסך כניסה
# או הודעה של Masofon2 — כאן הם נקראים ונרשמים רגע לפני שהריצה נעצרת. רק קריאה: שום חלון לא נסגר ושום מקש לא נשלח
function Get-RunWaiting([int]$rootPid) {
  $say = @()
  $ids = @($rootPid)
  try {
    $all = @(Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId, Name -ErrorAction Stop)
    for ($i = 0; $i -lt $ids.Count; $i++) {
      foreach ($c in $all) { if ([int]$c.ParentProcessId -eq $ids[$i] -and $ids -notcontains [int]$c.ProcessId) { $ids += [int]$c.ProcessId } }
    }
    $names = @($all | Where-Object { $ids -contains [int]$_.ProcessId -and [int]$_.ProcessId -ne $rootPid -and $_.Name -ne "conhost.exe" } | ForEach-Object { [string]$_.Name })
    if ($names.Count) { $say += "running: $($names -join ', ')" } else { $say += "running: nothing under cmd" }
  } catch { $say += Hide-Secrets "processes not read: $($_.Exception.Message)" }
  try {
    if (-not ("GoldFlowWindows" -as [type])) {
      Add-Type -ErrorAction Stop -TypeDefinition @"
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class GoldFlowWindows {
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr p, EnumProc f, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int index);
  // a control a person types into (an edit box of any kind, a combo box, a memo), or one with the style of a hidden-characters box: never read
  static bool Typed(IntPtr h) {
    StringBuilder c = new StringBuilder(100);
    GetClassName(h, c, 100);
    string name = c.ToString().ToLowerInvariant();
    if (name.Contains("edit") || name.Contains("textbox") || name.Contains("combo") || name.Contains("memo") || name.Contains("password")) return true;
    return (GetWindowLong(h, -16) & 0x20) != 0;
  }
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessageTimeout(IntPtr h, uint msg, IntPtr w, StringBuilder l, uint flags, uint ms, out IntPtr res);
  static string Text(IntPtr h) {
    StringBuilder s = new StringBuilder(300);
    IntPtr r;
    SendMessageTimeout(h, 0x000D, (IntPtr)300, s, 0x0002, 400, out r);
    return s.ToString().Trim();
  }
  public static string[] List(int[] pids) {
    List<uint> mine = new List<uint>();
    foreach (int p in pids) mine.Add((uint)p);
    List<string> found = new List<string>();
    EnumWindows(delegate(IntPtr h, IntPtr l) {
      uint pid;
      GetWindowThreadProcessId(h, out pid);
      if (!mine.Contains(pid) || !IsWindowVisible(h) || found.Count >= 6) return true;
      StringBuilder cls = new StringBuilder(100);
      GetClassName(h, cls, 100);
      List<string> parts = new List<string>();
      EnumChildWindows(h, delegate(IntPtr c, IntPtr l2) {
        if (parts.Count < 10 && IsWindowVisible(c)) {
          if (Typed(c)) { if (!parts.Contains("[edit]")) parts.Add("[edit]"); }
          else { string t = Text(c); if (t.Length > 0) parts.Add(t); }
        }
        return true;
      }, IntPtr.Zero);
      found.Add("[" + cls.ToString() + "] " + (Typed(h) ? "[edit]" : Text(h)) + (parts.Count > 0 ? " | " + String.Join(" | ", parts.ToArray()) : ""));
      return true;
    }, IntPtr.Zero);
    return found.ToArray();
  }
}
"@
    }
    $wins = @([GoldFlowWindows]::List([int[]]$ids) | ForEach-Object { Hide-WindowText ([string]$_) })
    if ($wins.Count) { $say += "windows: $($wins -join ' ;; ')" } else { $say += "no window" }
  } catch { $say += Hide-Secrets "windows not read: $($_.Exception.Message)" }
  $text = (($say -join " · ") -replace '\s+', ' ').Trim()
  if ($text.Length -gt 380) { $text = $text.Substring(0, 380) }
  return $text
}
# עוצר תהליך עם כל הילדים שלו (Masofon2 שנתקעה), בלי להעביר את הפלט דרך PowerShell
function Stop-Tree([int]$procId) {
  try {
    $kill = New-Object System.Diagnostics.ProcessStartInfo
    $kill.FileName = Join-Path $env:SystemRoot "System32\taskkill.exe"
    $kill.Arguments = "/PID $procId /T /F"
    $kill.UseShellExecute = $false
    $kill.CreateNoWindow = $true
    $k = [System.Diagnostics.Process]::Start($kill)
    [void]$k.WaitForExit(15000)
  } catch { Write-Caught $_ "Stop-Tree" }
}
# מריץ את קובץ ההפעלה של Masofon2 עם מגבלת זמן. מחזיר: מתי התחיל, כמה שניות, קוד היציאה, האם נעצר כי לא הסתיים בזמן, הפלט (בלי סודות).
# קוד היציאה והפלט רק נרשמים: מה שקובע אם נקלט הוא הקריאה בחזרה מחשבשבת (SELECT) אחרי הריצה
function Invoke-RunFile([int]$timeoutSec) {
  $result = @{ started = (Get-Date); exitCode = -1; timedOut = $false; seconds = 0; output = ""; error = ""; waiting = "" }
  $outFile = Join-Path ([System.IO.Path]::GetTempPath()) ("goldflow-run-" + [guid]::NewGuid().ToString("N") + ".txt")
  $watch = [Diagnostics.Stopwatch]::StartNew()
  try {
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = Join-Path $env:SystemRoot "System32\cmd.exe"
    $psi.Arguments = "/d /c `"`"$ImportBat`" > `"$outFile`" 2>&1`""
    $psi.WorkingDirectory = (Find-RunDir)
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $p = [System.Diagnostics.Process]::Start($psi)
    if ($p.WaitForExit($timeoutSec * 1000)) { $result.exitCode = $p.ExitCode }
    else {
      $result.timedOut = $true
      # לפני העצירה: על מה היא מחכה (התהליכים והחלונות שלה)
      try { $result.waiting = Get-RunWaiting $p.Id } catch { Write-Caught $_ "Invoke-RunFile" }
      Stop-Tree $p.Id
      [void]$p.WaitForExit(10000)
    }
  } catch { $result.error = $_.Exception.Message }
  $result.seconds = [int]$watch.Elapsed.TotalSeconds
  try {
    if (Test-Path -LiteralPath $outFile) {
      $result.output = Hide-Secrets ([System.Text.Encoding]::GetEncoding(1255).GetString([System.IO.File]::ReadAllBytes($outFile)))
      Remove-Item -LiteralPath $outFile -Force
    }
  } catch { Write-Caught $_ "Invoke-RunFile" }
  if ($result.output.Length -gt 1500) { $result.output = $result.output.Substring(0, 1500) }
  return $result
}
# מה שנשלח לאתר על הריצה האחרונה של קובץ ההפעלה (last_report.run), ונרשם ביומן
function Note-Run([string]$phase, $run) {
  $script:LastRun = @{ phase = $phase; at = $run.started.ToString("s"); seconds = [int]$run.seconds; exitCode = [int]$run.exitCode; timedOut = [bool]$run.timedOut; computer = $env:COMPUTERNAME; runFile = $ImportBat; runDir = (Find-RunDir); error = [string]$run.error }
  if ($run.waiting) { $script:LastRun.error = ("waiting at: $($run.waiting) " + [string]$run.error).Trim() }
  $tail = ""
  if ($run.timedOut) { $tail = " — נעצר: לא הסתיים בזמן" }
  if ($run.error) { $tail = "$tail — $($run.error)" }
  Log "קובץ ההפעלה ($phase): $($run.seconds) שניות, קוד יציאה $($run.exitCode)$tail"
  if ($run.output) { Log "פלט קובץ ההפעלה: $(($run.output -replace '\s+', ' ').Trim())" }
  if ($run.waiting) { Log "! קובץ ההפעלה לא הסתיים. מה שהיה פתוח כשנעצר: $($run.waiting)" }
}
# ריצה שנעצרה מדווחת תמיד: last_error באתר, הריצה האחרונה והאבחון. kind "continue" מבקש מהאתר להריץ שוב מיד (נגמר הזמן אחרי התקדמות)
function Report-Stop([string]$kind, [string]$text) {
  Log "! $text"
  try { [void](Call "error" @{ error = $text; kind = $kind; run = $script:LastRun; diag = (Get-Diag) }) } catch { Log "הדיווח לא נשלח: $($_.Exception.Message)" }
}
# מה קרה לריצה של קובץ ההפעלה, במילים (ריק: רצה והסתיימה)
function Run-Problem($run) {
  if ($run.auth) { return "Masofon2 לא נכנסה לחברה בחשבשבת (auth): $($run.auth) — פרטי הכניסה ל-SQL שחשבשבת בשרת הזה שולחת אינם אלה ש-SQL Server מכיר. מתקנים בהגדרת החיבור של חשבשבת בשרת; ב-SQL עצמו לא משנים כלום" }
  if ($run.timedOut -and $run.waiting) { return "קובץ ההפעלה של Masofon2 לא הסתיים תוך $($run.seconds) שניות ונעצר. מה שהיה פתוח כשנעצר: $($run.waiting)" }
  if ($run.timedOut) { return "קובץ ההפעלה של Masofon2 לא הסתיים תוך $($run.seconds) שניות ונעצר (ייתכן שהוא חיכה במסך כניסה)" }
  if ($run.error) { return "קובץ ההפעלה של Masofon2 לא רץ: $($run.error)" }
  return ""
}
# בלי קובץ הפעלה בשרת אין קליטה: שום קובץ לא נכתב ושום תעודה לא מסומנת. מדווח במקום לחכות בשקט
function Test-RunFile {
  if (-not ((Test-Path -LiteralPath $ImportBat) -and (Get-Item -LiteralPath $ImportBat).Length -gt 0)) {
    Report-Stop "no-run-file" "אין בשרת קובץ הפעלה של Masofon2 ($ImportBat) — שום דבר לא נשלח לקליטה, והתעודות נשארות בתור. מתקינים אותו פעם אחת (hash-sync-setup.ps1 -RunFile), ובודקים עם hash-sync.ps1 -Check"
    return $false
  }
  # קובץ הפעלה שהיה קולט למאגר הזמני, או תעודות בלי פסילת כפילויות, לא מורץ בכלל
  $bad = Get-RunFileProblems
  if ($bad.Count) {
    $say = @()
    if ($bad -contains "temp-store") { $say += "יש בו -118 (קליטה למאגר הזמני; מסמך אמיתי הוא -6)" }
    if ($bad -contains "no-yes") { $say += "בשורת התעודות (-6) אין -YES (פסילת מסמכים שיגרמו לכפילות)" }
    Report-Stop "bad-run-file" "קובץ ההפעלה של Masofon2 לא מורץ ($ImportBat): $($say -join ' · '). שום דבר לא נשלח לקליטה, והתעודות נשארות בתור"
    return $false
  }
  return $true
}
# מריץ את הקליטה על הקבצים שבתיקייה ($dir), וסורק את יומן Masofon2. מחזיר את תוצאת הריצה; מי שקרא בודק בחשבשבת (SELECT) מה נקלט
function Invoke-Import([string]$phase, [string]$dir) {
  # שלושת ה־PRM בתיקייה (ונראים בנתיב הרשת, אם קובץ ההפעלה פונה אליו). חסר — התראה אחת וביומן המצב של התיקייה; Masofon2 תדווח "קובץ לא קיים"
  $lacking = @(Get-PrmState $dir) + @(Get-ShareIssues $dir)
  if ($lacking.Count) { Raise-MissingPrm ($lacking -join " | ") }
  $marks = Get-BatchMarks
  $errMarks = Get-ErrMarks
  # הריצה הראשונה של קובץ ההפעלה בשרת הזה: מכאן והלאה יומני Masofon2 הם שלנו, לא של הקליטה הישנה
  if (-not (Test-Path -LiteralPath $SinceFile)) { try { [System.IO.File]::WriteAllText($SinceFile, (Get-Date).ToString("o")) } catch { Write-Caught $_ "Invoke-Import" } }
  $run = Invoke-RunFile (Run-Timeout)
  $run.errMarks = $errMarks
  Note-Run $phase $run
  Start-Sleep -Seconds 3
  # כניסה שנכשלה (Login failed): מה שנוסף ליומני האצווה של חשבשבת, הפלט, ויומן Masofon2 של הריצה הזו
  # קודם מה ש-SQL Server עצמו רשם (אירוע 18456), ואז יומני האצווה, הפלט, החלון שהריצה חיכתה בו ויומן Masofon2
  $run.auth = Find-SqlRefusal $run.started ([bool]($run.timedOut -or ([int]$run.exitCode -ne 0)))
  if (-not $run.auth) { $run.auth = Find-AuthFailure $marks (([string]$run.output) + "`n" + ([string]$run.waiting) + "`n" + (Get-ErrText $run.started)) }
  if ($run.auth) {
    $script:LastRun.error = "auth: $($run.auth)"
    Log "! Masofon2 לא נכנסה לחברה בחשבשבת: $($run.auth)"
  }
  Scan-ErrLog $run.started $dir
  return $run
}

# $since — מתי התחילה ההרצה של Masofon2 (מה שנכתב ביומן לפני כן אינו שלה). מחזיר true רק אם כל ההזמנות נמצאו בחשבשבת
function Report-Orders([string]$batch, $batchOrders, [datetime]$since = [datetime]::MinValue) {
  $types = Po-Types
  $results = @()
  $allFound = $true
  $errLog = $null
  foreach ($o in @($batchOrders)) {
    $rows = Po-Doc $o $types $false
    if ($rows.Count) { $results += (Po-Result $o $rows[0] $false) }
    else {
      $allFound = $false
      if ($null -eq $errLog) { $errLog = Read-ErrLog $since }
      # הסיבה האמיתית מיומן Masofon2 (למשל Stock100); כפילות שחשבשבת דחתה מפורשת בטקסט, והאתר לא רואה בה כשל
      $results += @{ id = [string]$o.id; error = (Why-NotFound "לא נמצאה בחשבשבת אחרי הקליטה"); errLog = $errLog }
    }
  }
  $report = Call "po-report" @{ batch = $batch; results = $results }
  Log "הזמנות רכש: נקלטו $($report.imported), נכשלו $($report.failed)"
  $script:LastErrLog = $errLog
  return $allFound
}
# ה־PRM של הקליטה גם בתיקיית הממשקים של חשבשבת ($MasofonPrmDir), שממנה Masofon2 קוראת אותו בפועל. רק לקליטה אמיתית (תיקיית הקליטה עצמה, לא dry).
# הקובץ שהיה שם לפני הפעם הראשונה נשמר פעם אחת לצידו (<שם>.before-goldflow), לא נמחק. כשל כאן לא עוצר את הריצה: נרשם ביומן
function Mirror-Prm([string]$dir, [string]$name, [string]$prm) {
  if (-not $MasofonPrmDir) { return }
  # רק IMOVEIN: על הכרטיסים (ITEMIN / HESHIN) Masofon2 עונה "קובץ לא קיים" כי שם אין PRM, והכרטיסים נכתבים בדרך אחרת — שינוי שלהם הוא החלטה נפרדת
  if ($name -notmatch '^IMOVEIN\.') { return }
  try {
    if ([System.IO.Path]::GetFullPath($dir).TrimEnd('\') -ne [System.IO.Path]::GetFullPath($ImportDir).TrimEnd('\')) { return }
    $target = Join-Path $MasofonPrmDir (($name -split '\.')[0] + ".PRM")
    $backup = "$target.before-goldflow"
    if ((Test-Path -LiteralPath $target) -and -not (Test-Path -LiteralPath $backup)) {
      [System.IO.File]::Copy($target, $backup, $false)
      Log "PRM ישן בתיקיית הממשקים נשמר: $backup"
    }
    [System.IO.File]::WriteAllText($target, $prm, [System.Text.Encoding]::ASCII)
  } catch { Log "! ה־PRM לא נכתב לתיקיית הממשקים ($MasofonPrmDir): $($_.Exception.Message)" }
}
function Put-File([string]$dir, [string]$name, [string]$b64, [string]$prm) {
  $dat = Join-Path $dir $name
  if ($b64) { [System.IO.File]::WriteAllBytes($dat, [Convert]::FromBase64String($b64)) } else { [System.IO.File]::WriteAllBytes($dat, [byte[]]@()) }
  [System.IO.File]::WriteAllText((Join-Path $dir (($name -split '\.')[0] + ".PRM")), $prm, [System.Text.Encoding]::ASCII)
  Mirror-Prm $dir $name $prm
}
function Send-Orders($orders) {
  if ($cn.State -ne "Open") { $cn.Open() }
  $types = Po-Types
  # נקלטה כבר (ביד, מהקובץ שירד מ"קובץ לחשבשבת"): מדווחים ולא שולחים שוב
  $before = @()
  $todo = @()
  foreach ($o in $orders) {
    $rows = Po-Doc $o $types $true
    if ($rows.Count) { $before += (Po-Result $o $rows[0] $true) } else { $todo += $o }
  }
  if ($before.Count) {
    [void](Call "po-report" @{ batch = "before"; results = $before })
    Log "הזמנות רכש שכבר היו בחשבשבת (לא נשלחו שוב): $($before.Count)"
  }
  if (-not $todo.Count) { return }
  # הזמנות רכש לא נקלטות בחשבשבת אוטומטית (CTO 23.11): במצב live שום קובץ לא מתבקש, לא נכתב ולא מורץ, וההזמנה נשארת בתור באתר —
  # חוץ מהזמנה שמספרה ברשימה importOrders שבקובץ ההגדרות של השרת (הבעלים אישר הזמנה אחת, לפי מספר). מה שלמעלה רק קורא מחשבשבת ומדווח,
  # והזמנה שכבר קיימת שם לא מגיעה לכאן. במצב dry הקבצים נכתבים ל־dry\ כמו קודם
  if ([string]$hello.mode -eq "live") {
    $allowed = @($todo | Where-Object { $script:OrdersAllowed -contains [string]$_.number })
    if ($allowed.Count -lt $todo.Count) { Log "$($todo.Count - $allowed.Count) הזמנות רכש בתור לא נשלחות: המספר שלהן לא ברשימה importOrders שב־hash-sync.json (קליטת הזמנות רכש כבויה כברירת מחדל)" }
    $todo = $allowed
    if (-not $todo.Count) { return }
    if (-not (Test-RunFile)) { exit 2 }
  }
  # ספק או פריט שאין בחשבשבת: האתר עוצר את ההזמנה עם הסיבה (לא נפתח כרטיס בשקט)
  $missingItems = @()
  foreach ($k in @($todo | ForEach-Object { $_.items } | ForEach-Object { [string]$_ } | Where-Object { $_ } | Select-Object -Unique)) {
    if ((Query "select count(*) as n from dbo.Items where ItemKey = @key" @{ key = $k }).Rows[0].n -eq 0) { $missingItems += $k }
  }
  $missingAccounts = @()
  foreach ($k in @($todo | ForEach-Object { [string]$_.supplierKey } | Where-Object { $_ } | Select-Object -Unique)) {
    if ((Query "select count(*) as n from dbo.Accounts where AccountKey = @key" @{ key = $k }).Rows[0].n -eq 0) { $missingAccounts += $k }
  }
  $files = Call "po-files" @{ ids = @($todo | ForEach-Object { [string]$_.id }); missingItems = $missingItems; missingAccounts = $missingAccounts; importOrders = @($script:OrdersAllowed) }
  foreach ($f in @($files.failed)) { if ($f) { Log "הזמנת רכש $($f.number) לא נשלחה: $($f.why)" } }
  if (-not @($files.orders | Where-Object { $_ }).Count) { Log "אין הזמנות רכש לשליחה בריצה הזו"; return }
  $dir = if ($files.mode -eq "live") { $ImportDir } else { Join-Path $ImportDir "dry" }
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  # המצב נשמר לפני הקבצים: גם אם הריצה תיפסק, הדיווח לא הולך לאיבוד
  if ($files.mode -eq "live") { (@{ kind = "po"; batch = $files.batch; orders = @($files.orders) } | ConvertTo-Json -Depth 4) | Set-Content -LiteralPath $StateFile -Encoding UTF8 }
  Put-File $dir "HESHIN.DAT" $files.files.heshin.dat $files.files.heshin.prm
  Put-File $dir "ITEMIN.DAT" $files.files.itemin.dat $files.files.itemin.prm
  Put-File $dir "IMOVEIN.DOC" $files.files.imovein.doc $files.files.imovein.prm
  Log "קבצים ב-$dir : $(@($files.orders).Count) הזמנות רכש"
  if ($files.mode -ne "live") { return }
  # כמו בתעודות: קובץ ההפעלה רץ כאן, בשרת, עם מגבלת זמן
  $run = Invoke-Import "orders" $dir
  $found = Report-Orders ([string]$files.batch) $files.orders $run.started
  # הקובץ מועבר לארכיון רק אחרי קליטה מוצלחת; נכשלה — נשמר ב־failed\ עם היומן
  Archive-Import $found ([string]$script:LastErrLog)
  if (-not $found) { Log "הזמנת רכש לא נקלטה — הקובץ נשמר ב־failed\ עם יומן השגיאות" }
  Remove-Item -LiteralPath $StateFile -Force
  $problem = Run-Problem $run
  if ($problem) {
    $kind = if ($run.auth) { "auth" } else { "import-timeout" }
    Report-Stop $kind "$problem (הזמנות רכש)"
    exit 3
  }
}

# ---------- בדיקת מוכנות (-Check): קריאה בלבד. לא קולט, לא כותב לתיקיית הקליטה, לא מריץ את קובץ ההפעלה ----------
# באנגלית ו־ASCII: המסך בחיבור מרחוק לא תמיד מציג עברית. התוצאה נשמרת גם ב־hash-sync-check.txt ונשלחת לאתר (מסך חשבשבת, אדמין)
$script:CheckFails = 0
# השורה האחרונה ש־Masofon2 רשמה לכל קוד (2 / 1 / 6) ביומני השגיאות של הקליטה הישנה (goldflow.bat.err*, cp1255), מהחדש לישן
# מתי הקליטה התחילה לרוץ כאן (הסימון נכתב ב־Invoke-Import). אין סימון: עוד לא רצה, וכל היומנים הם של הקליטה הישנה
function Get-ServerSince {
  try {
    if (Test-Path -LiteralPath $SinceFile) {
      try { return [datetime]::ParseExact(([System.IO.File]::ReadAllText($SinceFile)).Trim(), "o", [System.Globalization.CultureInfo]::InvariantCulture) } catch { return (Get-Item -LiteralPath $SinceFile).LastWriteTime }
    }
  } catch { Write-Caught $_ "Get-ServerSince" }
  return [datetime]::MaxValue
}
# השורה ש־Masofon2 רשמה לכל קוד (2 / 1 / 6) בקליטה הישנה: רק מהיומנים ההיסטוריים goldflow.bat.err* (cp1255) שנכתבו לפני שהקליטה התחילה לרוץ
# בשרת הזה — אף פעם לא מהיומנים של הריצות של הסוכן עצמו (אחרת קליטת ניסיון שנייה הייתה משווה את עצמה לראשונה). מהיומן החדש לישן,
# ובתוך יומן השורה האחרונה לכל קוד קובעת
function Get-LoggedLines {
  $seen = @{}
  try {
    $ansi = [System.Text.Encoding]::GetEncoding(1255)
    $cut = Get-ServerSince
    foreach ($f in @(Get-ChildItem -LiteralPath $ErrDir -Filter "goldflow.bat.err*" -ErrorAction Stop | Where-Object { $_.LastWriteTime -lt $cut } | Sort-Object LastWriteTime -Descending | Select-Object -First 40)) {
      $last = @{}
      foreach ($l in (Get-RunLines ($ansi.GetString([System.IO.File]::ReadAllBytes($f.FullName))))) { $last[$l.code] = $l }
      foreach ($code in @($last.Keys)) { if (-not $seen.ContainsKey($code)) { $seen[$code] = $last[$code] } }
      if ($seen.ContainsKey("1") -and $seen.ContainsKey("2") -and $seen.ContainsKey("6")) { break }
    }
  } catch { Write-Caught $_ "Get-LoggedLines" }
  return $seen
}
# כל יומני Masofon2 לפני הריצה: גודל, זמן, ולקבצים קטנים מהשבוע האחרון גם חתימה של התוכן — כדי לקרוא אחרי הריצה רק את מה שהיא כתבה
function Get-ErrMarks {
  $marks = @{}
  try {
    $md5 = [System.Security.Cryptography.MD5]::Create()
    $recent = (Get-Date).AddDays(-7)
    foreach ($f in @(Get-ErrLogs "*.err*")) {
      $mark = @{ len = $f.Length; time = $f.LastWriteTimeUtc.Ticks; sum = "" }
      if ($f.LastWriteTime -ge $recent -and $f.Length -le 262144) { $mark.sum = [Convert]::ToBase64String($md5.ComputeHash([System.IO.File]::ReadAllBytes($f.FullName))) }
      $marks[$f.FullName] = $mark
    }
  } catch { Write-Caught $_ "Get-ErrMarks" }
  return $marks
}
# השורות ש־Masofon2 רשמה בריצה הזו בלבד: יומן חדש — כולו; יומן שנוסף לו — רק הבתים שאחרי הגודל הקודם (שורות ישנות באותו קובץ לא נספרות);
# יומן שנכתב מחדש (ההתחלה שלו השתנתה, או שהתקצר) — כולו; יומן שלא השתנה — כלום. השורה האחרונה לכל קוד קובעת
function Get-NewLoggedLines($marks) {
  $seen = @{}
  try {
    $ansi = [System.Text.Encoding]::GetEncoding(1255)
    $md5 = [System.Security.Cryptography.MD5]::Create()
    foreach ($f in @(Get-ErrLogs "*.err*" | Sort-Object LastWriteTime)) {
      $was = $marks[$f.FullName]
      if ($was -and $was.len -eq $f.Length -and $was.time -eq $f.LastWriteTimeUtc.Ticks) { continue }
      $bytes = [System.IO.File]::ReadAllBytes($f.FullName)
      $from = 0
      if ($was -and $bytes.Length -gt $was.len) {
        if (-not $was.sum -or [Convert]::ToBase64String($md5.ComputeHash($bytes, 0, [int]$was.len)) -eq $was.sum) { $from = [int]$was.len }
      }
      foreach ($l in (Get-RunLines ($ansi.GetString($bytes, $from, ($bytes.Length - $from))))) { $seen[$l.code] = $l }
    }
  } catch { Write-Caught $_ "Get-NewLoggedLines" }
  return $seen
}
# ארגומנט להשוואה: התיקייה של קובצי הממשק (נתיב הרשת של הקליטה הישנה, או התיקייה המקומית) מוחלפת בסימן אחד; כל השאר נשאר תו בתו
function Get-ArgShape([string]$arg) {
  foreach ($prefix in @("\\main_server\hash\rep\goldflow\", ($ImportShare.TrimEnd('\') + "\"), ($ImportDir.TrimEnd('\') + "\"))) {
    if ($arg.Length -gt $prefix.Length -and $arg.Substring(1).StartsWith($prefix, [System.StringComparison]::OrdinalIgnoreCase)) { return "-<folder>\" + $arg.Substring(1 + $prefix.Length).ToLower() }
  }
  return $arg
}
# ארגומנט מהיומן של הקליטה הישנה, עם התיקייה המקומית במקום נתיב הרשת
# שתי רשימות ארגומנטים, אחד אחד (רק התיקייה של קובצי הממשק רשאית להיות שונה). ריק: זהות. אחרת: איזה ארגומנט שונה, עם הבתים שלו ב־cp1255
function Compare-ArgLists($mine, $theirs) {
  $ansi = [System.Text.Encoding]::GetEncoding(1255)
  $a = @($mine | ForEach-Object { Get-ArgShape $_ })
  $b = @($theirs | ForEach-Object { Get-ArgShape $_ })
  for ($i = 0; $i -lt [Math]::Max($a.Count, $b.Count); $i++) {
    if ([string]$a[$i] -cne [string]$b[$i]) {
      $hexA = ($ansi.GetBytes([string]$a[$i]) | ForEach-Object { $_.ToString("X2") }) -join " "
      $hexB = ($ansi.GetBytes([string]$b[$i]) | ForEach-Object { $_.ToString("X2") }) -join " "
      return "argument $($i + 1) differs: '$($a[$i])' [$hexA] against '$($b[$i])' [$hexB] ($($a.Count) and $($b.Count) arguments)"
    }
  }
  return ""
}
function Get-LocalArg([string]$arg) {
  foreach ($prefix in @("\\main_server\hash\rep\goldflow\", ($ImportShare.TrimEnd('\') + "\"))) {
    if ($arg.Length -gt $prefix.Length -and $arg.Substring(1).StartsWith($prefix, [System.StringComparison]::OrdinalIgnoreCase)) { return ("-" + $ImportDir.TrimEnd('\') + "\" + $arg.Substring(1 + $prefix.Length)) }
  }
  return $arg
}
# ---------- -MakeRunFile: קובץ הפעלה מועמד, נכתב בקוד (cp1255), אף פעם לא מוקלד ----------
# כל שורה: התוכנית, החברה, הקוד, והארגומנטים כפי ש־Masofon2 עצמה רשמה אותם ביומן האחרון (רק התיקייה מוחלפת במקומית), ורק כשהם בצורה המוכרת;
# אין יומן, או שהוא בצורה אחרת: הצורה הקבועה. הסדר: -2 (פריטים), -1 (לקוחות), -6 (תעודות). נכתב לקובץ מועמד; את הקובץ שהסוכן מריץ מתקינים עם hash-sync-setup.ps1 -RunFile
function Invoke-MakeRunFile {
  $ansi = [System.Text.Encoding]::GetEncoding(1255)
  $logged = Get-LoggedLines
  # chcp 1255: cmd קורא קובץ bat בקידוד של המסוף (862 / 437), והקובץ הזה נכתב ב־cp1255 — בלי השורה הזו הארגומנט בעברית היה מגיע ל־Masofon2 אחר
  $lines = @("@echo off", "chcp 1255 >nul")
  foreach ($code in @("2", "1", "6")) {
    $list = Get-ExpectedList $code $ImportDir
    $from = "the built-in form"
    $old = $logged[$code]
    if ($old) {
      $mine = @($old.list | ForEach-Object { Get-LocalArg $_ })
      $bad = Test-ArgForm $code $mine
      if ($bad.Count) { Write-Host "WARN  -$code the logged line is not in the known form ($($bad -join '; ')); the built-in form is used" }
      else { $list = $mine; $from = "the logged line" }
    }
    $lines += ($Program + " " + $Database + " -" + $code + " " + ($list -join " "))
    Write-Host "OK    -$code from $from, $($list.Count) arguments"
  }
  [System.IO.File]::WriteAllLines($CandidateFile, [string[]]$lines, $ansi)
  Write-Host "written (cp1255) $CandidateFile"
  Write-Host "the agent does not run this file. Install it: hash-sync-setup.ps1 -RunFile $CandidateFile"
}
function Invoke-Check {
  $rows = New-Object System.Collections.ArrayList
  function Row([string]$state, [string]$name, [string]$detail) {
    [void]$rows.Add(@{ state = $state; name = $name; detail = $detail })
    Write-Host ("{0,-5} {1}: {2}" -f $state, $name, $detail)
  }
  $admin = $false
  try { $admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) } catch { Write-Caught $_ "Invoke-Check" }
  Row "INFO" "computer" "$env:COMPUTERNAME, user $env:USERDOMAIN\$env:USERNAME, PowerShell $($PSVersionTable.PSVersion), administrator=$admin"
  Row "INFO" "agent" "hash-sync.ps1 $AgentVersion"
  $keyOk = $token -match '^nhs_[0-9a-f]{48}$'
  if ($keyOk) { Row "OK" "key" $ConfigFile } else { Row "FAIL" "key" "no valid key in $ConfigFile" }
  if ($keyOk) {
    try {
      $mode = [string](Call "hello" @{ computer = $env:COMPUTERNAME }).mode
      Row "OK" "site" "$Site answered, mode=$mode"
    } catch { Row "FAIL" "site" $_.Exception.Message }
  }
  try {
    $cn.Open()
    $who = [string](Query "select suser_sname() as u").Rows[0].u
    Row "OK" "sql" "$Server / $Database as $who (the agent reads; it writes only new item cards, in dbo.Items)"
    $types = @((Query "select DocumentID from dbo.DocumentsDef where DocumentID in (10, 135)").Rows | ForEach-Object { [int]$_.DocumentID })
    if ($types.Count -eq 2) { Row "OK" "document types" "10 and 135 exist" } else { Row "FAIL" "document types" "found only: $($types -join ', ')" }
    $max = [int](Query "select isnull(max(ID), 0) as n from dbo.Stock").Rows[0].n
    $mid = [int](Query "select count(*) as n from dbo.Stock where Status = 5").Rows[0].n
    Row "INFO" "stock" "last document id $max; documents left in the middle of an import (Status 5): $mid"
    # כרטיסי פריט נכתבים ישירות ב־dbo.Items (Add-ItemCards): צריך הרשאת INSERT לחשבון שמריץ את הסוכן, ובלי triggers / מפתחות זרים על הטבלה
    $ins = [int](Query "select isnull(has_perms_by_name('dbo.Items', 'OBJECT', 'INSERT'), 0) as p").Rows[0].p
    $tf = (Query "select (select count(*) from sys.triggers where parent_id = object_id('dbo.Items')) as trg, (select count(*) from sys.foreign_keys where referenced_object_id = object_id('dbo.Items') or parent_object_id = object_id('dbo.Items')) as fks").Rows[0]
    if ($ins -and -not [int]$tf.trg -and -not [int]$tf.fks) { Row "OK" "item cards" "$who may add rows to the item table (dbo.Items), which has no triggers or foreign keys: new item cards are written directly" }
    else { Row "FAIL" "item cards" "adding rows to the item table (dbo.Items): $(if ($ins) { 'allowed' } else { 'NOT allowed' }) for $who; triggers $($tf.trg), foreign keys $($tf.fks). New item cards cannot be written; their notes wait" }
  } catch { Row "FAIL" "sql" $_.Exception.Message } finally { if ($cn.State -eq "Open") { $cn.Close() } }
  foreach ($d in (@($ImportDir) + @(Get-ErrDirs))) {
    if (Test-Path -LiteralPath $d) { Row "OK" "folder" $d } else { Row "FAIL" "folder" "$d does not exist" }
  }
  $left = @()
  foreach ($name in @("IMOVEIN.DOC", "HESHIN.DAT", "ITEMIN.DAT")) {
    $path = Join-Path $ImportDir $name
    if ((Test-Path -LiteralPath $path) -and (Get-Item -LiteralPath $path).Length -gt 0) { $left += "$name=$((Get-Item -LiteralPath $path).Length)" }
  }
  if ($left.Count) { Row "INFO" "interface files" ($left -join ", ") }
  if (Test-Path -LiteralPath $Doc) { Row "WARN" "waiting file" "IMOVEIN.DOC is in $ImportDir (a batch nobody took). A cards batch is simply written again; a notes batch is moved to failed and its notes are checked in Hashavshevet" }
  if (Test-Path -LiteralPath $StateFile) { Row "WARN" "state file" "$StateFile exists: a notes batch was written and never reported. The next run reports it" }
  $text = [string](Get-RunFileText)
  if (-not $text) { Row "FAIL" "run file" "$ImportBat is missing or empty: nothing can be imported. Install it: hash-sync-setup.ps1 -RunFile <the batch file that Masofon2 created>" }
  else {
    $item = Get-Item -LiteralPath $ImportBat
    Row "OK" "run file" "$ImportBat, $($item.Length) bytes, $($item.LastWriteTime.ToString('s'))"
    # every Masofon2 line: the order, the arguments one by one, the program, and the same line as Masofon2 itself logged when the import still worked
    $runLines = Get-RunLines $text
    $codes = @($runLines | ForEach-Object { $_.code })
    if (($codes -join ",") -eq "2,1,6") { Row "OK" "run file order" "-2 (item cards), -1 (customers), -6 (notes)" }
    elseif (($codes -join ",") -eq "1,2,6") { Row "WARN" "run file order" "the lines are -1, -2, -6. It works (every step sends one file at a time and the notes are last); the agreed order is -2, -1, -6" }
    else { Row "FAIL" "run file order" "the Masofon2 lines are [$($codes -join ', ')]; they must be -2, -1, -6, in this order" }
    $bad = Get-RunFileProblems
    if ($bad -contains "temp-store") { Row "FAIL" "run file" "-118 found: that imports stock documents into the TEMPORARY store, real documents are -6. The agent refuses to run this file" }
    if ($bad -contains "no-yes") { Row "FAIL" "run file" "the -6 line has no -YES (documents that would be duplicates must be rejected). The agent refuses to run this file" }
    $logged = Get-LoggedLines
    $ansi = [System.Text.Encoding]::GetEncoding(1255)
    # cmd reads a .bat in the console (OEM) code page, not in cp1255: a Hebrew argument survives only if the file switches to 1255 first, or was written in the OEM page
    $oem = [System.Globalization.CultureInfo]::CurrentCulture.TextInfo.OEMCodePage
    if ($text -match '[^\x00-\x7F]') {
      if ($text -match '(?im)^\s*chcp\s+1255\b') { Row "OK" "run file encoding" "chcp 1255 before the Masofon2 lines (console code page here: $oem)" }
      else { Row "WARN" "run file encoding" "a non-ASCII argument and no 'chcp 1255' line: cmd reads the file in the console code page ($oem), so the argument may reach Masofon2 changed. -Probe shows what Masofon2 really received" }
    }
    foreach ($l in $runLines) {
      $label = "run file -$($l.code)"
      $list = @($l.list)
      # the exact form: the data file, -FixedLength, -Ansi2Ansi, the PRM, the user as cp1255 bytes, -0 -0 (zeros), -YES on -6, nothing else
      $issues = @(Test-ArgForm $l.code $list | ForEach-Object { $_ })
      if ($list.Count -ge 4) {
        foreach ($i in 0, 3) {
          $folder = Split-Path -Parent ($list[$i].Substring(1))
          if (-not $folder -or -not (Test-Path -LiteralPath $folder)) { $issues += "folder of argument $($i + 1) does not exist ($folder)" }
        }
      }
      $want = Get-ExpectedList $l.code $ImportDir
      if ($want -and $list.Count -ne $want.Count) { Row "WARN" "$label argument count" "$($list.Count) arguments; the form read from the log on 23.11 has $($want.Count). The comparison with the log below decides" }
      $words = @($l.head -split '\s+')
      $program = $words[0].Trim('"')
      if ($words.Count -ne 2) { $issues += "the line must start with <program> <company>, found '$($l.head)'" }
      elseif ($words[1] -ne $Database) { $issues += "the company is $($words[1]); the agent reads $Database" }
      $where = $program
      if (-not [System.IO.Path]::IsPathRooted($program)) { $where = Join-Path (Find-RunDir) $program }
      if (-not ((Test-Path -LiteralPath $where) -or (Test-Path -LiteralPath ($where + ".exe")))) { $issues += "the program does not exist ($where)" }
      elseif ([System.IO.Path]::GetFileNameWithoutExtension($program) -ne "Masofon2") { $issues += "the program is not Masofon2 ($program)" }
      if ($issues.Count) { Row "FAIL" $label ($issues -join "; ") } else { Row "OK" $label "$program, $($list.Count) arguments" }
      # the same line as in the newest log of the old import (the folder may differ; everything else must be identical, blanks included)
      $old = $logged[$l.code]
      if (-not $old) { Row "WARN" "$label against the log" "no logged line for -$($l.code) in $ErrDir (goldflow.bat.err*)" }
      else {
        $diff = Compare-ArgLists $list ($old.list)
        if ($diff) { Row "FAIL" "$label against the log" "run file against log: $diff" }
        else { Row "OK" "$label against the log" "identical to the logged line ($(@($old.list).Count) arguments)" }
      }
      # the Hebrew argument, as cp1255 bytes: the run file next to the logged value
      $hexOf = { param($items) (@($items | Where-Object { $_ -match '[^\x00-\x7F]' } | ForEach-Object { ($ansi.GetBytes([string]$_) | ForEach-Object { $_.ToString("X2") }) -join " " }) -join " | ") }
      $mineHex = & $hexOf $list
      $oldHex = if ($old) { & $hexOf $old.list } else { "" }
      if ($mineHex -or $oldHex) { Row "INFO" "$label non-ASCII argument (cp1255 hex)" "run file [$mineHex], log [$oldHex]" }
    }
    foreach ($other in @([regex]::Matches($text, '\\\\([A-Za-z0-9_.\-]+)\\') | ForEach-Object { $_.Groups[1].Value.ToLower() } | Select-Object -Unique)) {
      if (@("main_server", "localhost", "127.0.0.1", $env:COMPUTERNAME.ToLower()) -contains $other) { Row "INFO" "run file path" "network path to this server (\\$other). A task without a stored password may not see it; the local path is safer ($ImportDir)" }
      else { Row "FAIL" "run file path" "refers to another computer (\\$other)" }
    }
    foreach ($letter in @([regex]::Matches($text, '(?i)(?<![a-z])([a-z]):\\') | ForEach-Object { $_.Groups[1].Value.ToUpper() } | Select-Object -Unique)) {
      try {
        $drive = New-Object System.IO.DriveInfo ($letter + ":\")
        if ($drive.DriveType -eq [System.IO.DriveType]::Network) { Row "FAIL" "run file drive" "$letter is a mapped network drive: a scheduled task does not have it" }
        elseif (-not $drive.IsReady) { Row "FAIL" "run file drive" "$letter does not exist on this server" }
      } catch { Row "FAIL" "run file drive" "$letter $($_.Exception.Message)" }
    }
    $workDir = Find-RunDir
    if (Test-Path -LiteralPath $workDir) { Row "OK" "working folder" $workDir } else { Row "FAIL" "working folder" "$workDir does not exist" }
    $masofon = @(Get-ChildItem -LiteralPath $workDir -Filter "masofon*" -ErrorAction SilentlyContinue | ForEach-Object { "$($_.Name) ($($_.Length))" })
    if ($masofon.Count) { Row "OK" "masofon" ($masofon -join ", ") } else { Row "WARN" "masofon" "no Masofon file in $workDir" }
    try {
      $ini = Join-Path $workDir "masofon.ini"
      if (Test-Path -LiteralPath $ini) {
        $found = [regex]::Match([System.Text.Encoding]::GetEncoding(1255).GetString([System.IO.File]::ReadAllBytes($ini)), '(?im)^\s*ErrDataPath\s*=\s*(.+?)\s*$')
        if ($found.Success) { Row "INFO" "masofon.ini ErrDataPath" "$($found.Groups[1].Value) (the agent reads $((Get-ErrDirs) -join ', '))" }
      }
    } catch { Write-Caught $_ "Invoke-Check" }
    try {
      $loose = @()
      foreach ($rule in (Get-Acl -LiteralPath $ImportBat).GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier])) {
        $writes = ([int]$rule.FileSystemRights -band ([int][System.Security.AccessControl.FileSystemRights]::Write -bor [int][System.Security.AccessControl.FileSystemRights]::Delete)) -ne 0
        if ([string]$rule.AccessControlType -eq "Allow" -and $writes -and @("S-1-1-0", "S-1-5-11", "S-1-5-32-545") -contains [string]$rule.IdentityReference.Value) { $loose += [string]$rule.IdentityReference.Value }
      }
      if ($loose.Count) { Row "FAIL" "run file permissions" "every user can change it ($($loose -join ', ')), and the agent runs it as an administrator. Install it again with hash-sync-setup.ps1 -RunFile" }
      else { Row "OK" "run file permissions" "only administrators can change it" }
    } catch { Row "WARN" "run file permissions" $_.Exception.Message }
  }
  try {
    $last = @(Get-ErrLogs "*.err" | Sort-Object LastWriteTime -Descending | Select-Object -First 1)
    if ($last.Count) { Row "INFO" "Masofon2 log" "$($last[0].FullName), $($last[0].LastWriteTime.ToString('s'))" } else { Row "INFO" "Masofon2 log" "no .err file in $((Get-ErrDirs) -join ', ') yet" }
    # כניסה ל-SQL שנדחתה מהשרת הזה ביממה האחרונה (אירוע 18456): כך נראית חשבשבת שלא מוגדרת בשרת. רק מידע — קליטת ניסיון (-Probe) מראה אם זה תוקן
    $refused = Find-SqlRefusal (Get-Date).AddHours(-24)
    if ($refused) { Row "WARN" "Hashavshevet sign-in to SQL" "$refused This is the newest refusal in the last 24 hours; -Probe shows whether it still happens" }
    else { Row "INFO" "Hashavshevet sign-in to SQL" "no sign-in from this server was refused in the last 24 hours (event 18456)" }
  } catch { Row "WARN" "Masofon2 log" $_.Exception.Message }
  # פריטים שהקליטה פותחת בעצמה: הדגל, והעמודות שהסוכן קורא בכרטיס הפריט אחרי כל קליטה (בלעדיהן כל קליטה הייתה נעצרת)
  if ($script:ItemsAutoOpen) {
    Row "INFO" "items auto-open" "items_auto_open is on in hash-sync.json: new items are opened by the stock-document import (-6), there is no item-card step, and a note whose customer has no account in Hashavshevet is held"
    try {
      if ($cn.State -ne "Open") { $cn.Open() }
      $ic = Get-ItemCardColumns
      if ($ic.name -and $ic.unit) { Row "OK" "item card columns" "dbo.Items: name $($ic.name), unit $($ic.unit); every item the import opens is read back and compared with GOLD FLOW" }
      else { Row "FAIL" "item card columns" "dbo.Items has no $(if (-not $ic.name) { 'name' } else { 'unit' }) column the agent knows ($(@($ic.all) -join ', ')): the read-back would hold every import that opens an item" }
    } catch { Row "WARN" "item card columns" $_.Exception.Message } finally { if ($cn.State -eq "Open") { $cn.Close() } }
  }
  else { Row "INFO" "items auto-open" "items_auto_open is off: a new item goes through the item-card step first (-2, ITEMIN), and its note waits for the card" }
  if (Test-Path -LiteralPath $HoldFile) { Row "WARN" "item cards hold" "$HoldFile exists: no import goes out until the item cards in it match GOLD FLOW (every run checks again) or the file is removed" }
  foreach ($name in @("GOLD FLOW hash-sync", "GOLD FLOW Hashavshevet query")) {
    try {
      $task = Get-ScheduledTask -TaskName $name -ErrorAction Stop
      $info = Get-ScheduledTaskInfo -TaskName $name -ErrorAction Stop
      Row "OK" "task" "$name, state=$($task.State), user=$($task.Principal.UserId), logon=$($task.Principal.LogonType), limit=$($task.Settings.ExecutionTimeLimit), last run=$($info.LastRunTime.ToString('s')), result=$($info.LastTaskResult)"
    } catch { Row "FAIL" "task" "$name $($_.Exception.Message)" }
  }
  $script:CheckFails = @($rows | Where-Object { $_.state -eq "FAIL" }).Count
  $lines = @($rows | ForEach-Object { "{0,-5} {1}: {2}" -f $_.state, $_.name, $_.detail })
  try { [System.IO.File]::WriteAllLines($CheckFile, [string[]]$lines, (New-Object System.Text.UTF8Encoding $true)) } catch { Write-Caught $_ "Invoke-Check" }
  if ($keyOk) {
    try { [void](Call "check" @{ rows = @($rows); diag = (Get-Diag) }); Write-Host "sent to GOLD FLOW (Hashavshevet tab)" } catch { Write-Host "not sent to GOLD FLOW: $($_.Exception.Message)" }
  }
  Write-Host "$($script:CheckFails) FAIL. Saved in $CheckFile"
}

# ---------- קליטת ניסיון ריקה (-Probe): רצה בתוך המשימה המתוזמנת, באותם תנאים של קליטה אמיתית ----------
# שלושה קבצים ריקים עם PRM תקין (כמו HESHIN / IMOVEIN ביום בלי חדשים): Masofon2 עולה, קוראת, מסיימת — ושום מסמך או כרטיס לא נוצר.
# מראה לפני קליטה אמיתית שקובץ ההפעלה רץ מהמשימה (בלי מסך), מסתיים בזמן, וכותב את יומן השגיאות למקום שהסוכן קורא
function Invoke-Probe {
  $lines = @()
  try {
    if (-not (Test-RunFile)) { $lines += "FAIL no run file ($ImportBat)" }
    else {
      $empty = Call "probe" @{}
      if (-not $empty.files) { $lines += "FAIL the site gave no probe files" }
      else {
        New-Item -ItemType Directory -Force -Path $ImportDir | Out-Null
        # קבצים עם תוכן שנשארו בתיקייה מריצה ישנה לא נדרסים ולא נקלטים: עוברים ל־failed\ לפני שהקבצים הריקים נכתבים
        $left = @()
        foreach ($name in @("IMOVEIN.DOC", "HESHIN.DAT", "ITEMIN.DAT")) {
          $path = Join-Path $ImportDir $name
          if ((Test-Path -LiteralPath $path) -and (Get-Item -LiteralPath $path).Length -gt 0) { $left += $name }
        }
        if ($left.Count) {
          Archive-Import $false "set aside before a trial import (-Probe): left in the folder by an older run and never imported"
          $lines += "INFO set aside to failed\ before the probe, not imported: $($left -join ', ')"
        }
        Put-File $ImportDir "HESHIN.DAT" "" $empty.files.heshin.prm
        Put-File $ImportDir "ITEMIN.DAT" "" $empty.files.itemin.prm
        Put-File $ImportDir "IMOVEIN.DOC" "" $empty.files.imovein.prm
        $run = Invoke-Import "probe" $ImportDir
        $problem = Run-Problem $run
        $errText = Read-ErrLog $run.started
        if (Test-Path -LiteralPath $Doc) { Remove-Item -LiteralPath $Doc -Force }
        $lines += "run file $ImportBat"
        $lines += "working folder $(Find-RunDir)"
        $lines += "seconds $($run.seconds), exit code $($run.exitCode), timed out $($run.timedOut)"
        if ($run.output) { $lines += "output $($run.output)" }
        if ($run.waiting) { $lines += "waiting at $($run.waiting)" }
        if ($errText) { $lines += "Masofon2 log $errText" } else { $lines += "WARN nothing new in $((Get-ErrDirs) -join ', ') since the run began: either Masofon2 did not start, or its log goes to another folder (errDir)" }
        if ($problem) { $lines += "FAIL $problem" } else { $lines += "OK the run file started and ended in time; all three files were empty, so nothing was imported" }
        # מה ש־Masofon2 קיבלה בפועל: השורות שהיא רשמה ביומן בריצה הזו מול השורות של הקליטה הישנה, ארגומנט אחד אחד. cmd קורא קובץ bat בקידוד
        # של המסוף (862 / 437), לא בהכרח cp1255 — ארגומנט בעברית (המשתמש) שהשתנה בדרך נראה רק כאן. כל הבדל הוא FAIL
        # "הריצה הזו": רק הבתים שנכתבו ליומנים אחרי שהריצה התחילה. "הקליטה הישנה": רק היומנים ההיסטוריים goldflow.bat.err* מלפני שהקליטה
        # התחילה לרוץ בשרת — לא יומנים של קליטת ניסיון קודמת
        $now = Get-NewLoggedLines $run.errMarks
        $was = Get-LoggedLines
        $differs = $false
        foreach ($code in @("2", "1", "6")) {
          if (-not $now[$code]) { $lines += "FAIL Masofon2 logged no -$code line in this run, so it cannot be compared with the old import"; $differs = $true; continue }
          if (-not $was[$code]) { $lines += "WARN no older logged -$code line to compare with"; continue }
          $diff = Compare-ArgLists ($now[$code].list) ($was[$code].list)
          if ($diff) { $lines += "FAIL -$code did not reach Masofon2 as in the old import, this run against the old log: $diff"; $differs = $true }
          else { $lines += "OK -$code reached Masofon2 exactly as in the old import ($(@($now[$code].list).Count) arguments)" }
        }
        if ($differs -and -not $problem) { $problem = "השורות ש־Masofon2 קיבלה שונות מאלה של הקליטה הישנה (הקידוד של קובץ ההפעלה?) — ראו probe.result.txt" }
        $say = if ($problem) { "קליטת ניסיון: $problem" } else { "" }
        try { [void](Call "report" @{ batch = "probe"; results = @(); error = $say; run = $script:LastRun; diag = (Get-Diag) }) } catch { $lines += "report not sent $($_.Exception.Message)" }
      }
    }
  } catch { $lines += "FAIL $($_.Exception.Message)" }
  try { [System.IO.File]::WriteAllLines($ProbeResult, [string[]]$lines, (New-Object System.Text.UTF8Encoding $true)) } catch { Write-Caught $_ "Invoke-Probe" }
  foreach ($l in $lines) { Log "probe $l" }
}

if ($MakeRunFile) {
  Invoke-MakeRunFile
  exit 0
}
if ($Check) {
  Invoke-Check
  if ($script:CheckFails) { exit 1 }
  exit 0
}
# מי שמבקש קליטת ניסיון (בחיבור מרחוק) רק משאיר בקשה ומפעיל את המשימה: הניסיון עצמו רץ בתוכה, כמו קליטה אמיתית. בקשה בת יותר מרבע שעה לא מבוצעת
if ($Probe) {
  if (Test-Path -LiteralPath $ProbeResult) { Remove-Item -LiteralPath $ProbeResult -Force }
  Set-Content -LiteralPath $ProbeFile -Value (Get-Date).ToString("s") -Encoding ASCII
  Start-ScheduledTask -TaskName "GOLD FLOW hash-sync"
  Write-Host "probe requested; waiting for the scheduled task"
  $until = (Get-Date).AddSeconds($RunTimeoutSec + 120)
  while (-not (Test-Path -LiteralPath $ProbeResult) -and (Get-Date) -lt $until) { Start-Sleep -Seconds 5 }
  if (Test-Path -LiteralPath $ProbeResult) {
    $result = @(Get-Content -LiteralPath $ProbeResult -Encoding UTF8)
    $result | ForEach-Object { Write-Host $_ }
    if (@($result | Where-Object { $_ -like "FAIL*" }).Count) { exit 1 }
    exit 0
  }
  Write-Host "no result yet: the task may be busy with a run. Look at $ProbeResult and $LogFile in a few minutes"
  exit 1
}

# ריצה אחת בכל רגע: המשימה המתוזמנת כבר לא מתחילה פעמיים, והנעילה שומרת גם מפני הרצה ביד בזמן שהיא רצה
$script:Mutex = $null
$script:Locked = $false
try {
  $script:Mutex = New-Object System.Threading.Mutex($false, "Global\GoldFlowHashSync")
  try { $script:Locked = $script:Mutex.WaitOne(0) } catch { if ($_.Exception.GetBaseException().GetType().Name -eq "AbandonedMutexException") { $script:Locked = $true } }
} catch {
  # נעילה של משתמש אחר: ריצה אחרת פעילה. כל תקלה אחרת: ממשיכים בלי נעילה
  if ($_.Exception.GetBaseException().GetType().Name -eq "UnauthorizedAccessException") { Log "ריצה אחרת של hash-sync פעילה (משתמש אחר). הריצה הזו מסתיימת"; exit 0 }
  Log "אין נעילה בין ריצות: $($_.Exception.Message)"
}
if ($script:Mutex -and -not $script:Locked) { Log "ריצה אחרת של hash-sync פעילה. הריצה הזו מסתיימת"; exit 0 }
if (-not ($Check -or $MakeRunFile)) { try { Install-Runner } catch { Write-Caught $_ "run.ps1" } }

try {
  # ריצה קודמת כתבה קבצי תעודות ולא דיווחה (נעצרה, או שהשרת כבה): מדווחים עליה קודם
  if (Test-Path -LiteralPath $StateFile) {
    $state = $null
    try { $state = Get-Content -LiteralPath $StateFile -Raw -Encoding UTF8 | ConvertFrom-Json } catch { Write-Caught $_ "run" }
    $since = (Get-Item -LiteralPath $StateFile).LastWriteTime
    if (-not $state) {
      Move-Item -LiteralPath $StateFile -Destination ($StateFile + ".bad") -Force
      Report-Stop "bad-state" "קובץ המצב של הריצה הקודמת לא נקרא והועבר הצידה ($StateFile.bad). בדקו במסך חשבשבת אילו תעודות נשארו במצב נשלחה"
    }
    else {
      $cn.Open()
      $notFound = ""
      if (Test-Path -LiteralPath $Doc) {
        # הקובץ נשאר בתיקייה: חשבשבת לא לקחה אותו. הוא לא נקלט בדיעבד (ייתכן שהוא ישן, ומה שבו כבר לא אמור להישלח) — עובר ל־failed\,
        # וכל תעודה נבדקת בחשבשבת: נמצאה — נקלטה (עם מזהה המסמך); לא נמצאה — נכשלה עם הסיבה, ושולחים אותה שוב מהמסך, אחת אחת
        Archive-Import $false "the run that wrote this file at $($since.ToString('s')) stopped before Hashavshevet took it; it was not imported afterwards"
        $notFound = "קובץ הקליטה לא נלקח: הריצה שכתבה אותו ($($since.ToString('dd/MM HH:mm'))) נעצרה לפני הקליטה בחשבשבת. הקובץ הועבר ל־failed ולא נקלט בדיעבד; שולחים את התעודה שוב מהמסך"
        Log "! קובץ מריצה שנעצרה ($($since.ToString('s'))) הועבר ל־failed. התעודות שלו נבדקות בחשבשבת"
      }
      else { Scan-ErrLog $since $ImportDir }
      $held = @()
      if ([string]$state.kind -eq "po") { [void](Report-Orders ([string]$state.batch) $state.orders $since) }
      else {
        Report-Batch ([string]$state.batch) $state.notes $state.before $state.maxStockId $since $notFound
        if (@($state.autoOpenItems).Count) { $held = Test-AutoOpenItems $state.autoOpenItems $script:LastImported }
      }
      $cn.Close()
      Remove-Item -LiteralPath $StateFile -Force
      if (@($held).Count) {
        Stop-ForItems $held "ריצה קודמת"
        exit 3
      }
    }
  }
  $hello = Call "hello" @{ computer = $env:COMPUTERNAME; version = $AgentVersion }
  # the runner (run.ps1) reads this: this version reached the site, so an update to it stays (audit #7)
  try { [IO.File]::WriteAllText((Join-Path $PSScriptRoot "hash-sync-ran.json"), (@{ version = $AgentVersion; at = (Get-Date).ToString("o") } | ConvertTo-Json -Compress)) } catch { Write-Caught $_ "ran mark" }
  # בקשה לקליטת ניסיון (-Probe): רק בקשה מרבע השעה האחרונה, ופעם אחת
  $probing = $false
  if (Test-Path -LiteralPath $ProbeFile) {
    $probing = (Get-Item -LiteralPath $ProbeFile).LastWriteTime -gt (Get-Date).AddMinutes(-15)
    Remove-Item -LiteralPath $ProbeFile -Force
  }
  if ($hello.mode -eq "off") {
    if ($probing) { try { [System.IO.File]::WriteAllLines($ProbeResult, [string[]]@("FAIL the connection is switched off in GOLD FLOW (mode off): no probe")) } catch { Write-Caught $_ "run" } }
    Log "החיבור כבוי ב-GOLD FLOW"
    exit 0
  }
  $live = ([string]$hello.mode -eq "live")
  if ($probing) { Invoke-Probe; exit 0 }
  # כרטיס פריט שהקליטה פתחה ולא תאם ל־GOLD FLOW (ריצה קודמת): שום דבר לא נשלח עד שהוא מתוקן בחשבשבת
  if ($live -and -not (Test-ItemsHold)) { exit 3 }
  # >>> item cards: empty-text barcode / location on cards GOLD FLOW wrote become NULL, once (Repair-EmptyCardCodes)
  if ($live) { [void](Repair-EmptyCardCodes) }
  # <<< item cards
  $pending = Call "pending" @{}
  $notes = @($pending.notes)
  if (-not $notes.Count) {
    # אין תעודות: הזמנות רכש (מודול הרכש) — בריצה משלהן. כשיש גם וגם, האתר מבקש את הריצה הבאה מיד
    $orders = @($pending.orders | Where-Object { $_ })
    if ($orders.Count) {
      Log "$($orders.Count) הזמנות רכש מחכות (מצב $($hello.mode))"
      Send-Orders $orders
    }
    exit 0
  }
  Log "$($notes.Count) תעודות מחכות (מצב $($hello.mode))"
  # בלי קובץ הפעלה בשרת לא מבקשים קבצים: שום תעודה לא מסומנת "נשלחה" ושום קובץ לא נכתב
  if ($live -and -not (Test-RunFile)) { exit 2 }
  $cn.Open()

  # מפתחות תפוסים בטווח הלקוחות
  $used = @()
  foreach ($r in (Query "select AccountKey from dbo.Accounts where len(AccountKey) = 5 and AccountKey between '10000' and '19999'").Rows) { $used += [string]$r.AccountKey }

  # לקוח בלי מס׳ לקוח: חשבון בחשבשבת לפי ח.פ., אחרת לפי שם זהה (רק כשיש התאמה אחת)
  $found = @{}
  foreach ($n in $notes) {
    if ($n.customerNo -or $found.ContainsKey($n.customer)) { continue }
    $tax = ([string]$n.taxId) -replace '\D', ''
    $rows = @()
    if ($tax.Length -ge 7) { $rows = @((Query "select AccountKey from dbo.Accounts where SortGroup between 100 and 199 and replace(replace(TaxFileNum, '-', ''), ' ', '') = @tax" @{ tax = $tax }).Rows) }
    if ($rows.Count -ne 1) { $rows = @((Query "select AccountKey from dbo.Accounts where SortGroup between 100 and 199 and ltrim(rtrim(FullName)) = @name" @{ name = ([string]$n.customer).Trim() }).Rows) }
    if ($rows.Count -eq 1) { $found[$n.customer] = [string]$rows[0].AccountKey }
  }

  # פריטים שכבר קיימים
  $codes = @($notes | ForEach-Object { $_.items } | ForEach-Object { [string]$_.code } | Where-Object { $_ } | Select-Object -Unique)
  # אילו מק״טים יש להם כרטיס בחשבשבת (וגם מק״ט שכתוב אחרת שם: באתר 254866-524191, בחשבשבת IM#254866/524191 — הקובץ משתמש בכרטיס הקיים,
  # ולא נפתח פריט חדש). פונקציה, כדי לקרוא שוב אחרי שכרטיסים חדשים נקלטו (תיקון חירום 23.11)
  function Get-Have($list) {
    $h = @()
    $k = @{}
    foreach ($c in $list) {
      if ((Query "select count(*) as n from dbo.Items where ItemKey = @key" @{ key = $c }).Rows[0].n -gt 0) { $h += $c; continue }
      if ($c -match '^\d+-\d+$') {
        $im = "IM#" + ($c -replace '-', '/')
        if ((Query "select count(*) as n from dbo.Items where ItemKey = @key" @{ key = $im }).Rows[0].n -gt 0) { $h += $im; $k[$c] = $im }
      }
    }
    return @{ have = $h; itemKeys = $k }
  }
  $got = Get-Have $codes
  $have = @($got.have)
  $itemKeys = $got.itemKeys
  $sortRow = (Query "select top 1 SortGroup from dbo.Items group by SortGroup order by count(*) desc").Rows
  $itemSort = if ($sortRow.Count) { [int]$sortRow[0].SortGroup } else { 0 }

  # שורה בלי מחיר (פקע מהמערכת הישנה): המחיר מההזמנה בחשבשבת (מסמך 6, הזמנת יצוא 36) עם אותה הזמנת לקוח (ExtraText1) ואותו מק״ט — בעלים 1.11
  # בהזמנת יצוא איש ה־IT לשעבר רושם מחיר של 3 ספרות ואחוז הנחה: המחיר נטו
  $prices = @()
  foreach ($n in $notes) {
    $key = if ($n.customerNo) { [string]$n.customerNo } elseif ($found.ContainsKey($n.customer)) { [string]$found[$n.customer] } else { "" }
    foreach ($it in @($n.items | Where-Object { $_.needsPrice -and $_.order -and $_.code })) {
      $itemKey = if ($itemKeys.ContainsKey([string]$it.code)) { [string]$itemKeys[[string]$it.code] } else { [string]$it.code }
      $rows = @((Query "select top 1 m.Price, isnull(m.DiscountPrc, 0) as DiscountPrc, s.DocumentID from dbo.Stock s join dbo.StockMoves m on m.StockID = s.ID where s.DocumentID in (6, 36) and isnull(s.Status, 1) <> 0 and ltrim(rtrim(s.ExtraText1)) = @order and m.ItemKey = @code and (@key = '' or s.AccountKey = @key) order by s.ID desc" @{ order = ([string]$it.order).Trim(); code = $itemKey; key = $key }).Rows)
      if ($rows.Count -and [double]$rows[0].Price -gt 0) {
        $price = [double]$rows[0].Price
        if ([int]$rows[0].DocumentID -eq 36) { $price = $price * (1 - [double]$rows[0].DiscountPrc / 100) }
        $prices += @{ order = [string]$it.order; code = [string]$it.code; price = $price }
      }
    }
  }

  # תעודת חו"ל (22.11, "תעודת ייצוא → חשבון יצוא"): שורת הזמנת היצוא בחשבשבת (סוג 36) שהתעודה נסגרת מולה — StockMoves.ID שלה נכנס לקובץ בשורה 61. קריאה בלבד.
  # לפי לקוח + הזמנת הלקוח (ExtraText1, בלי אפסים מובילים: 0154333 = 154333) + מק"ט. רק שורה אחת חד־משמעית שהיתרה שלה (כמות פחות מה שסופק בתעודות פחות מה שנסגר) מספיקה.
  # אחרת לא מקשרים ולא מנחשים: האתר מסמן על התעודה "לא קושרה להזמנת יצוא בחשבשבת". כשל בחיפוש (SQL, חיבור) הוא אותו דבר, ולא עוצר את הריצה:
  # תעודות מקומיות ושאר התעודות ממשיכות (סקירת CTO, 23.11)
  $baseLines = @()
  # כמה כל שורת הזמנה כבר קיבלה בריצה הזו, כדי ששתי תעודות לא יקחו את אותה יתרה
  $taken = @{}
  # מק״ט → פריט שורת הזמנת היצוא, כשהקישור נמצא לפי המספר הראשון בלבד (ראו למטה). נשלח בכל קריאה ל־files, גם אחרי שלב כרטיסים
  $exportKeys = @{}
  foreach ($n in $notes) {
    if (-not $n.foreign) { continue }
    $key = if ($n.customerNo) { [string]$n.customerNo } elseif ($found.ContainsKey($n.customer)) { [string]$found[$n.customer] } else { "" }
    foreach ($it in @($n.items | Where-Object { $_.order -and $_.code -and $_.qty })) {
      $link = @{ id = [string]$n.id; code = [string]$it.code; jobNo = [string]$it.jobNo; baseId = 0; baseLine = 0; orderNo = 0; why = "" }
      try {
        $itemKey = if ($itemKeys.ContainsKey([string]$it.code)) { [string]$itemKeys[[string]$it.code] } else { [string]$it.code }
        $po = ([string]$it.order).Trim().TrimStart('0')
        $want = [double]$it.qty
        $rows = @()
        if ($key -and $po) {
          $rows = @((Query "select s.DocNumber as orderNo, m.ID as lineId, m.LineNum as lineNum, m.Quantity as qty, isnull(m.CancelBalQuant, 0) as closed, isnull((select sum(c.Quantity) from dbo.StockMoves c join dbo.Stock cs on cs.ID = c.StockID where c.BaseMoveID = m.ID and isnull(cs.Status, 1) <> 0 and isnull(cs.DocCancel, 0) = 0 and cs.DocumentID in (4, 10, 119, 135)), 0) as supplied from dbo.Stock s join dbo.StockMoves m on m.StockID = s.ID where s.DocumentID = 36 and isnull(s.Status, 1) <> 0 and isnull(s.DocCancel, 0) = 0 and s.AccountKey = @key and replace(ltrim(replace(ltrim(rtrim(s.ExtraText1)), '0', ' ')), ' ', '0') = @po and isnull(m.Tree, 0) <> 1 and m.ItemKey = @code" @{ key = $key; po = $po; code = $itemKey }).Rows)
          # בהזמנה המפתח לפעמים רק המספר הראשון (IM#254994 במקום IM#254994/524464): רק כשזו השורה היחידה בהזמנה עם המספר הזה
          if (-not $rows.Count -and ([string]$it.code) -match '^(\d+)-\d+$') {
            $first = $Matches[1]
            $rows = @((Query "select s.DocNumber as orderNo, m.ItemKey as itemKey, m.ID as lineId, m.LineNum as lineNum, m.Quantity as qty, isnull(m.CancelBalQuant, 0) as closed, isnull((select sum(c.Quantity) from dbo.StockMoves c join dbo.Stock cs on cs.ID = c.StockID where c.BaseMoveID = m.ID and isnull(cs.Status, 1) <> 0 and isnull(cs.DocCancel, 0) = 0 and cs.DocumentID in (4, 10, 119, 135)), 0) as supplied from dbo.Stock s join dbo.StockMoves m on m.StockID = s.ID where s.DocumentID = 36 and isnull(s.Status, 1) <> 0 and isnull(s.DocCancel, 0) = 0 and s.AccountKey = @key and replace(ltrim(replace(ltrim(rtrim(s.ExtraText1)), '0', ' ')), ' ', '0') = @po and isnull(m.Tree, 0) <> 1 and (m.ItemKey = @im or m.ItemKey like @imslash)" @{ key = $key; po = $po; im = "IM#$first"; imslash = "IM#$first/%" }).Rows)
          }
        }
        if (-not $key -or -not $po) { $link.why = "no account or no customer order" }
        else {
          $pick = Select-ExportLine $rows $want $taken
          if ($pick.line) {
            $link.baseId = [int]$pick.line.lineId; $link.baseLine = [int]$pick.line.lineNum; $link.orderNo = [int]$pick.line.orderNo
            $taken[[string]$pick.line.lineId] = [double]$taken[[string]$pick.line.lineId] + $want
            # שורה שנמצאה לפי המספר הראשון בלבד (IM#254994): התעודה יוצאת עם הפריט של שורת ההזמנה. בפריט אחר חשבשבת דוחה את המסמך כולו
            # (the owner 13.12, 26/P00014: נשלחה עם כרטיס חדש 254994-524464 מקושרת לשורה של IM#254994, ונכשלה פעמיים). האתר מקבל את המפתח ב־itemKeys
            # ולא פותח כרטיס חדש
            $orderKey = ([string]$pick.line.itemKey).Trim()
            if ($orderKey -and $orderKey -ne $itemKey) {
              $exportKeys[[string]$it.code] = $orderKey
              Log "קישור להזמנת יצוא ($($n.docNo), $($it.code)): הפריט בהזמנה $orderKey — התעודה יוצאת עם הפריט של ההזמנה"
            }
            if ($pick.why) { $link.why = $pick.why; Log "קישור להזמנת יצוא ($($n.docNo), $($it.code)): $($pick.why)" }
          }
          else { $link.why = $pick.why }
        }
      } catch {
        $link.baseId = 0; $link.baseLine = 0; $link.orderNo = 0
        $link.why = "lookup failed: $($_.Exception.Message)"
        Log "קישור להזמנת יצוא נכשל ($($n.docNo), $($it.code)): $($_.Exception.Message)"
      }
      $baseLines += $link
    }
  }

  # תעודה שכבר יש בחשבשבת מסמך מופק במספר שלה (M00007 נקלטה פעמיים ב־30.10: בדיקת הכפילות של הקליטה משווה רק לסוג שבקובץ).
  # לפי המספר, בכל חשבון (CTO 24.11: M00008 היא מסמך 10 מספר 2600008 בחשבון 11310). באותו חשבון — כבר קיימת. בחשבון אחר, או כשאין
  # לתעודה מפתח חשבון — נעצרת לבדיקה ביד (עד 24.11 תעודה בלי מפתח לא נבדקה בכלל). אף פעם לא לפי טקסט
  $existing = @{}
  foreach ($n in $notes) {
    if (-not $n.hashDocNo) { continue }
    $key = if ($n.customerNo) { [string]$n.customerNo } elseif ($found.ContainsKey($n.customer)) { [string]$found[$n.customer] } else { "" }
    $rows = @((Query "select top 5 s.ID, s.DocumentID, s.AccountKey from dbo.Stock s where s.DocNumber = @doc and isnull(s.Status, 1) <> 0 and s.DocumentID in (4, 10, 119, 135) order by s.ID desc" @{ doc = [string]$n.hashDocNo }).Rows)
    if (-not $rows.Count) { continue }
    $own = @($rows | Where-Object { $key -and ([string]$_.AccountKey).Trim() -eq $key.Trim() })
    if ($own.Count) { $existing[[string]$n.id] = "מסמך $([int]$own[0].DocumentID), מזהה $([int]$own[0].ID)" }
    else { $existing[[string]$n.id] = "המספר $($n.hashDocNo) קיים בחשבון $(([string]$rows[0].AccountKey).Trim()): מסמך $([int]$rows[0].DocumentID), מזהה $([int]$rows[0].ID) — בודקים ביד לפני שליחה" }
  }

  # חשבון הלקוח: מפתח שרשום בכרטיס הלקוח באתר ואין לו חשבון בחשבשבת (כרטיס שנשלח פעם ולא נקלט) — האתר שולח את הכרטיס שוב, לפני התעודות
  function Get-MissingAccounts($keys) {
    $gone = @()
    foreach ($k in @($keys | ForEach-Object { ([string]$_).Trim() } | Where-Object { $_ } | Select-Object -Unique)) {
      if ((Query "select count(*) as n from dbo.Accounts where AccountKey = @key" @{ key = $k }).Rows[0].n -eq 0) { $gone += $k }
    }
    return ,$gone
  }
  $accountKeys = @($notes | ForEach-Object { ([string]$_.customerNo).Trim() } | Where-Object { $_ } | Select-Object -Unique)
  $missingAccounts = Get-MissingAccounts $accountKeys

  # הקבצים
  # cardsFirst + accountsFirst: הסוכן יודע ריצה בשלבים. כרטיסי פריט חדשים בקובץ משלהם, אחריהם כרטיסי לקוח חדשים בקובץ משלהם, והתעודות אחרונות —
  # כל שלב רק אחרי שהקודם נקרא בחזרה מחשבשבת (תיקון חירום 23.11; כרטיסי הלקוח: המעבר ל־MAIN_SERVER)
  function Ask-Files {
    $keys = @{}
    foreach ($k in $itemKeys.Keys) { $keys[$k] = $itemKeys[$k] }
    foreach ($k in $exportKeys.Keys) { $keys[$k] = $exportKeys[$k] }
    $items = @(@($have) + @($exportKeys.Values) | Select-Object -Unique)
    return Call "files" @{ ids = @($notes | ForEach-Object { $_.id }); found = $found; usedKeys = $used; items = $items; itemSort = $itemSort; prices = $prices; itemKeys = $keys; existing = $existing; baseLines = $baseLines; cardsFirst = $true; accountsFirst = $true; missingAccounts = $missingAccounts; itemsAutoOpen = [bool]$script:ItemsAutoOpen }
  }
  function Log-Guard($f) {
    foreach ($g in @($f.guard)) { if ($g) { Log "בדיקה לפני שליחה $($g.docNo): $(@(@($g.stop) + @($g.warn)) -join ' · ')$(if ($g.stopped) { ' — נעצרה' })" } }
  }
  function Put([string]$name, [string]$b64, [string]$prm) {
    $dat = Join-Path $dir "$name"
    if ($b64) { [System.IO.File]::WriteAllBytes($dat, [Convert]::FromBase64String($b64)) } else { [System.IO.File]::WriteAllBytes($dat, [byte[]]@()) }
    [System.IO.File]::WriteAllText((Join-Path $dir (($name -split '\.')[0] + ".PRM")), $prm, [System.Text.Encoding]::ASCII)
    Mirror-Prm $dir $name $prm
  }
  $files = Ask-Files
  Log-Guard $files
  # שלבי ההכנה, לפי הסדר שהאתר נותן: כרטיסי פריט, ואחריהם כרטיסי לקוח. התעודות לא נשלחות ולא מסומנות בשלבים האלה; אחרי כל קליטה קוראים
  # בחזרה מחשבשבת (SELECT), ורק כשהכל שם — קוראים שוב ל־files. כרטיס שלא נקלט: התעודות נשארות בתור עם ההסבר (לא נכשלות), והריצה מדווחת ונעצרת
  $rounds = 0
  while ([string]$files.phase -eq "cards" -or [string]$files.phase -eq "accounts") {
    $phase = [string]$files.phase
    $rounds++
    if ($rounds -gt 4) {
      Report-Stop "prep-loop" "שלב ההכנה ($phase) חוזר על עצמו אחרי שהכרטיסים נקראו בחזרה מחשבשבת. התעודות נשארות בתור; בדקו את האבחון"
      exit 3
    }
    # >>> item cards: the card phase writes them directly (Add-ItemCards)
    # כרטיסי פריט ישירות בטבלה (האתר שולח cards): בלי Masofon2, בלי קבצים. אחרי הכתיבה — אותה קריאה חוזרת ואותו המשך כמו אחרי קליטה
    if ($phase -eq "cards" -and @($files.cards).Count) {
      $sent = @($files.cards | ForEach-Object { [string]$_.key })
      Log "כרטיסי פריט חדשים נכתבים ישירות בחשבשבת: $($sent -join ', '). התעודות אחריהם, באותה ריצה"
      $added = Add-ItemCards $files.cards
      $got = Get-Have $codes
      $missing = @($sent | Where-Object { @($got.have) -notcontains $_ })
      if (-not $added.ok -or $missing.Count) {
        $parts = @()
        if ($missing.Count) { $parts += "כרטיסי פריט לא נכתבו בחשבשבת: $($missing -join ', ')" }
        if ($added.error) { $parts += "dbo.Items: $($added.error)" }
        Report-Stop "cards-failed" "$($parts -join ' · '). התעודות נשארות בתור"
        exit 3
      }
      $have = @($got.have)
      $itemKeys = $got.itemKeys
      Log "הכרטיסים נכתבו ונקראו בחזרה: $($sent -join ', ')"
      if ((Time-Left) -lt 90) {
        Report-Stop "continue" "כרטיסי הפריט נכתבו. לא נשאר זמן בריצה הזו לתעודות, והן יוצאות מיד בריצה הבאה"
        exit 0
      }
      $files = Ask-Files
      Log-Guard $files
      continue
    }
    # <<< item cards
    $dir = $ImportDir
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
    Put "HESHIN.DAT" $files.files.heshin.dat $files.files.heshin.prm
    Put "ITEMIN.DAT" $files.files.itemin.dat $files.files.itemin.prm
    Put "IMOVEIN.DOC" $files.files.imovein.doc $files.files.imovein.prm
    if ($phase -eq "cards") {
      $sent = @($files.newItems | ForEach-Object { [string]$_ })
      Log "כרטיסי פריט חדשים נשלחים לבדם: $($sent -join ', '). התעודות מחכות עד שהכרטיסים יקלטו"
    }
    else {
      $sent = @($files.newAccounts | ForEach-Object { [string]$_.key })
      Log "כרטיסי לקוח חדשים נשלחים לבדם: $($sent -join ', '). התעודות מחכות עד שהחשבונות יקלטו"
    }
    $run = Invoke-Import $phase $dir
    if ($phase -eq "cards") {
      $got = Get-Have $codes
      $missing = @($sent | Where-Object { @($got.have) -notcontains $_ })
    }
    else { $missing = Get-MissingAccounts $sent }
    $why = Read-ErrLog $run.started
    Archive-Import (($missing.Count -eq 0) -and (-not $run.auth)) ([string]$why)
    # כרטיס שלא נקרא בחזרה, או כניסה שנכשלה: הריצה נעצרת ומדווחת
    if ($missing.Count -or $run.auth) {
      $label = if ($phase -eq "cards") { "כרטיסי פריט לא נקלטו בחשבשבת" } else { "כרטיסי לקוח לא נקלטו בחשבשבת" }
      $parts = @()
      if ($missing.Count) { $parts += "${label}: $($missing -join ', ')" }
      $problem = Run-Problem $run
      if ($problem) { $parts += $problem }
      if ($why) { $parts += "יומן Masofon2: $why" }
      $kind = if ($run.auth) { "auth" } elseif ($run.timedOut) { "import-timeout" } else { "$phase-failed" }
      Report-Stop $kind "$($parts -join ' · '). התעודות נשארות בתור"
      exit 3
    }
    if ($phase -eq "cards") {
      $have = @($got.have)
      $itemKeys = $got.itemKeys
      Log "הכרטיסים נקלטו ונקראו בחזרה: $($sent -join ', ')"
    }
    else {
      $missingAccounts = Get-MissingAccounts (@($accountKeys) + @($sent))
      Log "כרטיסי הלקוח נקלטו ונקראו בחזרה: $($sent -join ', ')"
    }
    # השלב הבא מסמן תעודות "נשלחה": לא מתחילים אותו כשלא נשאר זמן לקליטה ולדיווח. האתר מריץ שוב מיד (kind continue)
    if ((Time-Left) -lt 90) {
      Report-Stop "continue" "השלב ($phase) נקלט. לא נשאר זמן בריצה הזו לשלב הבא, והוא רץ מיד בריצה הבאה"
      exit 0
    }
    $files = Ask-Files
    Log-Guard $files
  }
  # אין מה לשלוח (נעצרו בבדיקה, או חסר שער): קובץ ריק לא נכתב לתיקיית הקליטה
  if (-not @($files.notes).Count) {
    Log "אין תעודות לשליחה בריצה הזו"
    # תעודה שנעצרה (בדיקה / שער) נשארת ממתינה בכל ריצה: הזמנות הרכש לא מחכות לה
    $orders = @($pending.orders | Where-Object { $_ })
    if ($orders.Count -and $rounds -eq 0) { Send-Orders $orders }
    exit 0
  }
  # המלאי לפני השליחה, לבדיקה אחרי הקליטה
  $maxStockId = [int](Query "select isnull(max(ID), 0) as n from dbo.Stock").Rows[0].n
  $before = @()
  foreach ($c in @($have | Select-Object -Unique)) {
    $rows = @((Query "select isnull(Quantity, 0) as q from dbo.Items where ItemKey = @key" @{ key = $c }).Rows)
    if ($rows.Count) { $before += @{ item = $c; qty = [double]$rows[0].q } }
  }
  $dir = if ($files.mode -eq "live") { $ImportDir } else { Join-Path $ImportDir "dry" }
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  # המצב נשמר לפני הקבצים: גם אם הריצה תיפסק, הדיווח לא הולך לאיבוד
  if ($files.mode -eq "live") { (@{ batch = $files.batch; notes = @($files.notes); before = $before; maxStockId = $maxStockId; autoOpenItems = @($files.autoOpenItems | Where-Object { $_ }) } | ConvertTo-Json -Depth 5) | Set-Content -LiteralPath $StateFile -Encoding UTF8 }
  Put "HESHIN.DAT" $files.files.heshin.dat $files.files.heshin.prm
  Put "ITEMIN.DAT" $files.files.itemin.dat $files.files.itemin.prm
  Put "IMOVEIN.DOC" $files.files.imovein.doc $files.files.imovein.prm
  Log "קבצים ב-$dir : $(@($files.newAccounts).Count) לקוחות חדשים, $(@($files.newItems).Count) פריטים חדשים, $(@($files.notes).Count) תעודות"
  if ($files.mode -ne "live") {
    # בדיקה (dry): שום דבר לא נקלט ולא מסומן. הדיווח מראה באתר מה נכתב ולאן, כדי שאפשר יהיה לאשר את הריצה היבשה בלי להיכנס לשרת
    $dry = @{ phase = "dry"; at = (Get-Date).ToString("s"); computer = $env:COMPUTERNAME; runFile = $ImportBat; notes = @($files.notes | ForEach-Object { [string]$_.docNo }); newItems = @(@($files.newItems | ForEach-Object { [string]$_ }) + @($files.autoOpenItems | Where-Object { $_ } | ForEach-Object { [string]$_.key })); newAccounts = @($files.newAccounts | ForEach-Object { [string]$_.key }) }
    try { [void](Call "report" @{ batch = [string]$files.batch; results = @(); run = $dry; diag = (Get-Diag $dir) }) } catch { Log "הדיווח על ריצת הבדיקה לא נשלח: $($_.Exception.Message)" }
    exit 0
  }

  # התעודות: קובץ ההפעלה רץ כאן, ואז כל תעודה נקראת בחזרה מחשבשבת. נמצאה — נקלטה, עם מזהה המסמך; לא נמצאה — נכשלה עם הסיבה.
  # ריצה שלא הסתיימה בזמן נעצרת, התעודות נבדקות אותו דבר, והתקלה נשמרת באתר (last_error) יחד עם הדיווח
  $run = Invoke-Import "notes" $dir
  $problem = Run-Problem $run
  $notFound = if ($problem) { "לא נמצאה בחשבשבת: $problem" } else { "" }
  Report-Batch ([string]$files.batch) $files.notes $before $maxStockId $run.started $notFound $problem
  Archive-Import ((-not $problem) -and ($script:LastFailed -eq 0)) ([string](Read-ErrLog $run.started))
  Remove-Item -LiteralPath $StateFile -Force
  # פריטים שהקליטה פתחה (items_auto_open): כל אחד נקרא בחזרה — קיים, ובשם וביחידה של GOLD FLOW. משהו לא תואם: מדווחים ועוצרים את שאר התור
  $opened = @($files.autoOpenItems | Where-Object { $_ })
  if ($opened.Count) {
    $bad = Test-AutoOpenItems $opened $script:LastImported
    if (@($bad).Count) {
      Stop-ForItems $bad "אחרי הקליטה"
      exit 3
    }
    Log "פריטים שנפתחו בקליטה ונקראו בחזרה (שם ויחידה כמו ב־GOLD FLOW): $(@($opened | Where-Object { @(@($_.notes) | Where-Object { @($script:LastImported) -contains [string]$_ }).Count } | ForEach-Object { $_.key }) -join ', ')"
  }
  if ($problem) { exit 3 }
} catch {
  $message = $_.Exception.Message
  Log "שגיאה: $message"
  try { Call "error" @{ error = $message; kind = "exception"; run = $script:LastRun } | Out-Null } catch { Write-Caught $_ "run" }
  exit 1
} finally {
  if ($cn.State -eq "Open") { $cn.Close() }
  if ($script:Locked) { try { $script:Mutex.ReleaseMutex() } catch { Write-Caught $_ "run" } }
}
# --- end of hash-sync.ps1 ---
