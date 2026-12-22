<#
  GOLD FLOW · עותק מקומי של הגיבוי הלילי (משתמש, 18.10.2026: גיבוי גם בענן וגם ב־GOLD-SERVER)
  - בענן: כל לילה מ־23:30 GitHub שומר גיבוי מלא (מסד נתונים + קבצים; הקוד פעם בשבוע) ל־5 ימים (.github/workflows/backup.yml)
  - כאן: משימה מתוזמנת ב־00:45 מורידה כל גיבוי שעוד אין במחשב (גם ימים שהוחמצו), ושומרת 14 יום (משתמש, 19.10.2026)
  - לא נוגע במסד ולא מחזיק סיסמה שלו: רק מפתח קריאה של GitHub (Actions: Read), מוצפן למשתמש הזה (DPAPI)
  - דיווח לאתר (ניהול ← גיבוי): בתחילת הריצה ובסופה — המחשב מופיע מיד, גם כשההורדה הראשונה לוקחת זמן (בעלים, 1.11.2026: "עדיין לא רואים את הגיבוי").
    מה קרה לדיווח נרשם ב־report-status.txt וביומן; ההתקנה אומרת את זה בהודעה שלה.
  הרצה ידנית: powershell -ExecutionPolicy Bypass -File gold-flow-backup.ps1
  -ReportOnly: רק דיווח לאתר, בלי הורדה (ההתקנה). -Once: ניסיון הורדה אחד, בלי להמתין לגיבוי של הלילה.
#>
param([switch]$Once, [switch]$ReportOnly)
$ErrorActionPreference = "Stop"
# בלי פס התקדמות: ב־PowerShell 5.1 הוא מאט הורדה של עשרות MB פי כמה, גם בחלון מוסתר
$ProgressPreference = "SilentlyContinue"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$Home_ = Join-Path $env:LOCALAPPDATA "GoldFlowBackup"
$config = Get-Content (Join-Path $Home_ "config.json") -Raw | ConvertFrom-Json
$Repo = $config.repo
$Dir = $config.dir
# כתובת ה־API של GitHub (לבדיקות: שרת מקומי ב־config.json)
$Api = if ($config.api) { $config.api } else { "https://api.github.com" }
$KeepDays = 14
$Log = Join-Path $Dir "backup.log"
$ReportStatus = Join-Path $Home_ "report-status.txt"
New-Item -ItemType Directory -Force -Path $Dir | Out-Null

function Write-Log([string]$Text) {
  $line = "{0:yyyy-MM-dd HH:mm:ss}  {1}" -f (Get-Date), $Text
  Add-Content -Path $Log -Value $line -Encoding UTF8
}

function Get-Token {
  # Set-Content מוסיף ירידת שורה, ו־ConvertTo-SecureString נכשל עליה ("Input string was not in a correct format")
  $secure = (Get-Content (Join-Path $Home_ "token.dat") -Raw).Trim() | ConvertTo-SecureString
  return [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure))
}

function Invoke-GitHub([string]$Url, [string]$Token) {
  $headers = @{ Authorization = "Bearer $Token"; Accept = "application/vnd.github+json"; "X-GitHub-Api-Version" = "2022-11-28"; "User-Agent" = "gold-flow-backup" }
  return Invoke-RestMethod -Uri $Url -Headers $headers -UseBasicParsing -TimeoutSec 60
}

# קובץ ה־zip של הגיבוי: GitHub מחזיר הפניה לכתובת חתומה — מורידים ממנה בלי המפתח
function Save-Artifact($Artifact, [string]$Token, [string]$Path) {
  # בלי מעקב אחרי ההפניה: Invoke-WebRequest -MaximumRedirection 0 ב־PowerShell 5.1 לא מחזיר את Location (31.10.2026 — אף גיבוי לא היה יורד)
  $request = [Net.HttpWebRequest]::Create($Artifact.archive_download_url)
  $request.AllowAutoRedirect = $false
  $request.UserAgent = "gold-flow-backup"
  $request.Headers.Add("Authorization", "Bearer $Token")
  $request.Timeout = 60000
  try { $response = $request.GetResponse() } catch [Net.WebException] { $response = $_.Exception.Response; if (-not $response) { throw } }
  try { $location = $response.Headers["Location"] } finally { $response.Close() }
  if (-not $location) { throw "GitHub did not return a download address for $($Artifact.name)" }
  $temp = "$Path.part"
  # a stuck download ends (audit 10.12.2026 #23); a file that is not a whole zip never takes the place of a backup
  try {
    Invoke-WebRequest -Uri $location -UseBasicParsing -OutFile $temp -TimeoutSec 900
    $sha = Test-BackupZip $temp $Artifact
  } catch {
    Remove-Item -LiteralPath $temp -Force -ErrorAction SilentlyContinue
    throw "$($Artifact.name): $($_.Exception.Message)"
  }
  Move-Item -Force $temp $Path
  Write-Log "$($Artifact.name) sha256 $sha"
}

# the downloaded file is the artifact GitHub has (its sha256 digest, when GitHub gives one) and a zip that opens and reads to the end
# (every entry). Returns its sha256; throws when it is not
function Test-BackupZip([string]$Path, $Artifact) {
  $sha = (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()
  $digest = [string]$Artifact.digest
  if ($digest -match '^sha256:([0-9a-fA-F]{64})$' -and $Matches[1].ToLowerInvariant() -ne $sha) { throw "the download does not match GitHub's sha256 ($sha, expected $($Matches[1]))" }
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  try { $zip = [IO.Compression.ZipFile]::OpenRead($Path) } catch { throw "the download is not a zip: $($_.Exception.Message)" }
  try {
    if ($zip.Entries.Count -eq 0) { throw "the zip is empty" }
    foreach ($entry in $zip.Entries) {
      $stream = $entry.Open()
      try { $stream.CopyTo([IO.Stream]::Null) } catch { throw "the zip is damaged at $($entry.FullName): $($_.Exception.Message)" } finally { $stream.Dispose() }
    }
  } finally { $zip.Dispose() }
  return $sha
}

function Sync-Backups {
  $token = Get-Token
  $list = Invoke-GitHub "$Api/repos/$Repo/actions/artifacts?per_page=100" $token
  $wanted = $list.artifacts | Where-Object { $_.name -like "gold-flow-backup-*" -and -not $_.expired }
  $got = 0
  foreach ($a in $wanted) {
    $day = $a.name.Substring("gold-flow-backup-".Length)
    $file = Join-Path $Dir "gold-flow-backup-$day.zip"
    if (Test-Path $file) { continue }
    Save-Artifact $a $token $file
    $mb = [Math]::Round((Get-Item $file).Length / 1MB, 1)
    Write-Log "ירד גיבוי $day ($mb MB)"
    $got += 1
  }
  # שומרים 14 יום
  Get-ChildItem $Dir -Filter "gold-flow-backup-*.zip" | Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-$KeepDays) } |
    ForEach-Object { Remove-Item $_.FullName -Force; Write-Log "נמחק גיבוי ישן $($_.Name)" }
  $today = (Get-Date).ToString("yyyy-MM-dd")
  return [bool](Test-Path (Join-Path $Dir "gold-flow-backup-$today.zip")) -or $got -gt 0
}

# דיווח לאתר (ניהול ← גיבוי): מתי, כמה גיבויים יש כאן, האחרון, מקום פנוי בדיסק, ושגיאה אם הייתה.
# דרך מפתח סוכן ההדפסה של המשתמש הזה במחשב הזה (NetivPrintAgent\config.json) — בלי מפתח נוסף.
# אין סוכן למשתמש הזה — אין דיווח, וזה נאמר: ביומן וב־report-status.txt (no-agent / ok / failed: ...)
function Send-Report([string]$ErrorText) {
  try {
    $agentConfig = Join-Path $env:LOCALAPPDATA "NetivPrintAgent\config.json"
    if (-not (Test-Path $agentConfig)) {
      Set-Content -Path $ReportStatus -Value "no-agent" -Encoding UTF8
      Write-Log "אין דיווח לאתר: סוכן ההדפסה לא מותקן למשתמש $env:USERNAME"
      return
    }
    $agent = Get-Content $agentConfig -Raw | ConvertFrom-Json
    $zips = @(Get-ChildItem $Dir -Filter "gold-flow-backup-*.zip" -ErrorAction SilentlyContinue | Sort-Object Name)
    $latest = if ($zips.Count) { $zips[-1].Name.Substring("gold-flow-backup-".Length, 10) } else { "" }
    $total = ($zips | Measure-Object -Property Length -Sum).Sum
    $drive = Get-PSDrive -Name ((Split-Path $Dir -Qualifier).TrimEnd(":")) -ErrorAction SilentlyContinue
    $body = @{ computer = $env:COMPUTERNAME; dir = $Dir; kept = $zips.Count; latestDay = $latest; totalBytes = [double]($total -as [double]); freeBytes = [double]($drive.Free -as [double]); error = $ErrorText } | ConvertTo-Json
    $bytes = [Text.Encoding]::UTF8.GetBytes($body)
    Invoke-RestMethod -Method Post -Uri "$($agent.server.TrimEnd('/'))/api/print-agent/backup" -Headers @{ Authorization = "Bearer $($agent.token)" } -ContentType "application/json; charset=utf-8" -Body $bytes -TimeoutSec 30 | Out-Null
    Set-Content -Path $ReportStatus -Value "ok" -Encoding UTF8
  } catch {
    Set-Content -Path $ReportStatus -Value "failed: $($_.Exception.Message)" -Encoding UTF8
    Write-Log "הדיווח לאתר נכשל: $($_.Exception.Message)"
  }
}

# קודם דיווח: המחשב מופיע באתר עם מה שכבר יש בו, גם אם ההורדה ארוכה (כמה מאות MB בפעם הראשונה) או תקועה
Send-Report ""
if ($ReportOnly) { exit 0 }

# בלילה: מנסים כל 10 דקות עד 03:30 — הגיבוי בענן לוקח כמה דקות, ולפעמים GitHub מאחר
$deadline = (Get-Date).Date.AddHours(3.5)
$lastError = ""
while ($true) {
  try {
    $lastError = ""
    if (Sync-Backups) { break }
    Write-Log "הגיבוי של היום עוד לא מוכן בענן"
  } catch {
    $lastError = $_.Exception.Message
    Write-Log "שגיאה: $lastError"
  }
  if ($Once -or (Get-Date) -gt $deadline) { break }
  Start-Sleep -Seconds 600
}
Send-Report $lastError
