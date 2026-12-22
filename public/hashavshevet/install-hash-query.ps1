<#
  GOLD FLOW · התקנת דוחות חשבשבת בשרת חשבשבת (MAIN_SERVER)
  ==========================================================
  מריצים פעם אחת, כמנהל, בשרת חשבשבת (install-hash-query.cmd, או: powershell -executionpolicy bypass -file .\install-hash-query.ps1).
  מה זה עושה:
    1. משתמש SQL לקריאה בלבד (goldflow_read, db_datareader ב־OT2016) עם סיסמה אקראית שאף אחד לא רואה —
       נשמרת מוצפנת למחשב הזה (DPAPI) ב־%ProgramData%\GoldFlow\hash-query.json.
    2. מוריד את hash-query.ps1 ורושם משימה מתוזמנת "GOLD FLOW Hashavshevet query" (בהפעלת המחשב ובכל 5 דקות אם לא רצה).
    3. בדיקת קריאה מחשבשבת (hash-query.ps1 -test all) — כמה שורות חזרו מכל דוח.
    4. חיבור ל־GOLD FLOW בלי להעתיק מפתח: אם אין עדיין מפתח בשרת — מוצג קוד בן 6 ספרות, הבעלים מאשר אותו ב־GOLD FLOW
       (חשבשבת ← "שרת חשבשבת מבקש להתחבר"), והמפתח מגיע לשרת ישירות.
  לא נוגע בנתוני חשבשבת. הסרה: Unregister-ScheduledTask "GOLD FLOW Hashavshevet query".
#>
param(
  [string]$Site = "https://gold-mes.vercel.app",
  [string]$Server = "localhost\WIZSOFT",
  [string]$Database = "OT2016"
)
$ErrorActionPreference = "Stop"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$dir = Join-Path $env:ProgramData "GoldFlow"
New-Item -ItemType Directory -Force -Path $dir | Out-Null
$keyFile = Join-Path $dir "hash-sync.json"
$queryFile = Join-Path $dir "hash-query.json"
$script = Join-Path $dir "hash-query.ps1"
$task = "GOLD FLOW Hashavshevet query"

function Say([string]$text, [string]$color = "Gray") { Write-Host $text -ForegroundColor $color }

Say "GOLD FLOW - Hashavshevet reports - install (read only)" Cyan

# 1. משתמש SQL לקריאה בלבד
$admin = New-Object System.Data.SqlClient.SqlConnection "Server=$Server;Database=master;Integrated Security=True;Connect Timeout=8"
$admin.Open()
function Exec([string]$sql) { $c = $admin.CreateCommand(); $c.CommandText = $sql; $c.CommandTimeout = 30; return $c.ExecuteScalar() }
$integratedOnly = [int](Exec "select cast(serverproperty('IsIntegratedSecurityOnly') as int)")
if ($integratedOnly -eq 1) {
  Say "SQL accepts Windows logins only: the task runs as SYSTEM with db_datareader on $Database." Yellow
  Exec "if not exists (select 1 from sys.server_principals where name = N'NT AUTHORITY\SYSTEM') create login [NT AUTHORITY\SYSTEM] from windows" | Out-Null
  Exec "use [$Database]; if not exists (select 1 from sys.database_principals where name = N'goldflow_system') create user [goldflow_system] for login [NT AUTHORITY\SYSTEM]; alter role db_datareader add member [goldflow_system];" | Out-Null
  if (Test-Path -LiteralPath $queryFile) { Remove-Item -LiteralPath $queryFile -Force }
} else {
  # סיסמה אקראית: אותיות וספרות בלבד (נכנסת ל־CREATE LOGIN, שלא מקבל פרמטרים)
  $chars = [char[]]"ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789"
  $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
  $buf = New-Object byte[] 32; $rng.GetBytes($buf)
  $pass = -join ($buf | ForEach-Object { $chars[$_ % $chars.Length] })
  Exec "if exists (select 1 from sys.server_principals where name = N'goldflow_read') alter login [goldflow_read] with password = N'$pass', check_policy = off; else create login [goldflow_read] with password = N'$pass', check_policy = off, default_database = [$Database];" | Out-Null
  Exec "use [$Database]; if not exists (select 1 from sys.database_principals where name = N'goldflow_read') create user [goldflow_read] for login [goldflow_read]; alter role db_datareader add member [goldflow_read];" | Out-Null
  Add-Type -AssemblyName System.Security
  $enc = [Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes($pass), $null, [Security.Cryptography.DataProtectionScope]::LocalMachine)
  @{ sqlUser = "goldflow_read"; sqlPass = [Convert]::ToBase64String($enc) } | ConvertTo-Json | Out-File -LiteralPath $queryFile -Encoding utf8
  $pass = $null
  # רק SYSTEM ומנהלים קוראים את הקובץ
  & icacls $queryFile /inheritance:r /grant:r "SYSTEM:(R)" "Administrators:(F)" | Out-Null
  Say "SQL read-only user: goldflow_read (db_datareader on $Database)." Green
}
$admin.Close()

# 2. הסקריפט והמשימה
(New-Object Net.WebClient).DownloadFile("$Site/hashavshevet/hash-query.ps1", $script)
Say "Downloaded: $script" Green
$action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$script`""
$triggers = @(
  (New-ScheduledTaskTrigger -AtStartup),
  (New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 5))
)
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -StartWhenAvailable -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
$principal = New-ScheduledTaskPrincipal -UserId "SYSTEM" -LogonType ServiceAccount -RunLevel Highest
Register-ScheduledTask -TaskName $task -Action $action -Trigger $triggers -Settings $settings -Principal $principal -Force | Out-Null
Say "Scheduled task: $task" Green

# 3. בדיקת קריאה מחשבשבת
Say "Read test from Hashavshevet (every report, row counts):" Gray
& powershell -NoProfile -ExecutionPolicy Bypass -File $script -Test all

# 4. החיבור ל־GOLD FLOW
function Post([string]$action, $body) {
  $bytes = [Text.Encoding]::UTF8.GetBytes(($body | ConvertTo-Json -Compress))
  $r = Invoke-WebRequest -UseBasicParsing -Uri "$Site/api/hash-query/$action" -Method Post -ContentType "application/json; charset=utf-8" -Body $bytes -TimeoutSec 30
  $ms = New-Object IO.MemoryStream; $r.RawContentStream.CopyTo($ms)
  return ([Text.Encoding]::UTF8.GetString($ms.ToArray()) | ConvertFrom-Json)
}
$token = ""
if (Test-Path -LiteralPath $keyFile) { $token = [string]((Get-Content -LiteralPath $keyFile -Raw -Encoding UTF8 | ConvertFrom-Json).token) }
if ($token -match '^nhs_[0-9a-f]{48}$') {
  Say "Key already on this server." Green
} else {
  $buf = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($buf)
  $nonce = -join ($buf | ForEach-Object { $_.ToString("x2") })
  $deadline = (Get-Date).AddMinutes(30)
  $shown = ""
  while ((Get-Date) -lt $deadline) {
    try {
      $r = Post "pair" @{ nonce = $nonce; computer = $env:COMPUTERNAME }
      if ($r.status -eq "approved" -and $r.token -match '^nhs_[0-9a-f]{48}$') {
        @{ token = [string]$r.token } | ConvertTo-Json | Out-File -LiteralPath $keyFile -Encoding utf8
        & icacls $keyFile /inheritance:r /grant:r "SYSTEM:(R)" "Administrators:(F)" | Out-Null
        $token = [string]$r.token
        Say "Approved. The key is saved on this server." Green
        break
      }
      if ($r.status -eq "pending" -and $shown -ne $r.code) {
        $shown = [string]$r.code
        Say "" ; Say "==================================================" Yellow
        Say ("   PAIRING CODE:   " + ($shown -replace '(\d{3})(\d{3})', '$1 $2')) Yellow
        Say "   Approve in GOLD FLOW: Hashavshevet page (owner)" Yellow
        Say "==================================================" Yellow ; Say ""
        Say "Waiting for approval (up to 30 minutes)..." Gray
      }
      if ($r.status -eq "expired") { Say "The code expired. Run the installer again." Red; break }
    } catch {
      Say "! $($_.Exception.Message)" DarkYellow
    }
    Start-Sleep -Seconds 3
  }
}

if ($token -match '^nhs_[0-9a-f]{48}$') {
  Start-ScheduledTask -TaskName $task
  Say "Installed and connected. The GOLD FLOW Hashavshevet page shows 'connected' within a minute." Cyan
} else {
  Say "Installed, but not connected yet: run the installer again to get a new code." Yellow
}
