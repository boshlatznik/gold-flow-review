<#
  GOLD FLOW · שומר זמינות (GOLD-SERVER). בעלים, 25.10.2026: "התראה כשהאתר נופל".
  - כל 2 דקות (משימה מתוזמנת) בודק את $Site/api/health
  - שתי בדיקות כושלות ברצף (~4 דקות) → הודעה לטלפון באפליקציית ntfy, ושוב כל 30 דקות כל עוד האתר למטה
  - חזר לעבוד → הודעה "חזר" עם משך התקלה
  - אין אינטרנט במפעל → לא שולח (אי אפשר), רק רושם ביומן
  ההגדרות: config.json באותה תיקייה (site, topic). המצב: state.json. יומן: monitor.log (נשמר עד 1MB)
#>
param([switch]$Test)
$ErrorActionPreference = "Stop"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$Dir = $PSScriptRoot
$Config = Get-Content (Join-Path $Dir "config.json") -Raw -Encoding UTF8 | ConvertFrom-Json
$StatePath = Join-Path $Dir "state.json"
$LogPath = Join-Path $Dir "monitor.log"
$FailuresToAlert = 2
$RepeatMinutes = 30

function Write-Log([string]$Text) {
  if ((Test-Path $LogPath) -and (Get-Item $LogPath).Length -gt 1MB) { Move-Item $LogPath "$LogPath.old" -Force }
  Add-Content $LogPath ("{0:yyyy-MM-dd HH:mm:ss}  {1}" -f (Get-Date), $Text) -Encoding UTF8
}

function Send-Alert([string]$Title, [string]$Message, [int]$Priority, [string]$Tag) {
  $body = @{ topic = $Config.topic; title = $Title; message = $Message; priority = $Priority; tags = @($Tag); click = $Config.site } | ConvertTo-Json -Compress
  Invoke-RestMethod -Uri "https://ntfy.sh/" -Method Post -Body ([Text.Encoding]::UTF8.GetBytes($body)) -ContentType "application/json; charset=utf-8" -TimeoutSec 20 -UseBasicParsing | Out-Null
}

function Read-State {
  if (Test-Path $StatePath) { return Get-Content $StatePath -Raw -Encoding UTF8 | ConvertFrom-Json }
  return [pscustomobject]@{ failures = 0; downSince = ""; lastAlert = ""; alerted = $false }
}

function Save-State($State) { $State | ConvertTo-Json | Set-Content $StatePath -Encoding UTF8 }

function Test-Internet {
  try { Invoke-WebRequest "https://www.gstatic.com/generate_204" -UseBasicParsing -TimeoutSec 10 | Out-Null; return $true } catch { return $false }
}

if ($Test) {
  Send-Alert "GOLD FLOW · בדיקה" "השומר ב־GOLD-SERVER מחובר. הודעה תגיע לכאן אם האתר לא עונה." 3 "white_check_mark"
  Write-Log "test message sent"
  exit 0
}

$state = Read-State
$now = Get-Date
$ok = $false
$why = ""
try {
  $reply = Invoke-WebRequest "$($Config.site)/api/health" -UseBasicParsing -TimeoutSec 25
  $health = $reply.Content | ConvertFrom-Json
  $ok = [bool]$health.ok
  if (-not $ok) { $why = "המסד לא עונה ($($health.error))" }
} catch {
  $err = $_
  $code = $null
  if ($err.Exception.Response) { $code = [int]$err.Exception.Response.StatusCode }
  if ($code -eq 503) {
    try {
      $stream = $err.Exception.Response.GetResponseStream()
      $health = (New-Object IO.StreamReader($stream)).ReadToEnd() | ConvertFrom-Json
      $why = "המסד לא עונה ($($health.error))"
    } catch { $why = "המסד לא עונה" }
  } elseif ($code) {
    $why = "האתר מחזיר שגיאה $code"
  } else {
    $why = "האתר לא עונה"
  }
}

if ($ok) {
  if ($state.alerted) {
    $since = [datetime]$state.downSince
    $minutes = [math]::Round(($now - $since).TotalMinutes)
    try {
      Send-Alert "GOLD FLOW חזר לעבוד" ("האתר עונה שוב מ־{0:HH:mm}. התקלה נמשכה כ־{1} דקות." -f $now, $minutes) 3 "white_check_mark"
      Write-Log "recovered after $minutes min, message sent"
    } catch { Write-Log "recovered after $minutes min, message failed: $($_.Exception.Message)" }
  } elseif ($state.failures -gt 0) {
    Write-Log "ok again after $($state.failures) failure(s), no alert was needed"
  }
  Save-State ([pscustomobject]@{ failures = 0; downSince = ""; lastAlert = ""; alerted = $false })
  exit 0
}

# כשל: אם גם האינטרנט במפעל לא עובד — אי אפשר לשלוח, ולא האתר אשם
if (-not (Test-Internet)) {
  Write-Log "check failed and there is no internet here: $why"
  exit 0
}

$state.failures = [int]$state.failures + 1
if (-not $state.downSince) { $state.downSince = $now.ToString("o") }
Write-Log "failure $($state.failures): $why"

$due = $state.failures -ge $FailuresToAlert -and (-not $state.lastAlert -or ($now - [datetime]$state.lastAlert).TotalMinutes -ge $RepeatMinutes)
if ($due) {
  $since = [datetime]$state.downSince
  try {
    Send-Alert "GOLD FLOW לא עונה" ("{0} מאז {1:HH:mm}. הרצפה לא יכולה לדווח עד שזה יחזור." -f $why, $since) 5 "rotating_light"
    $state.lastAlert = $now.ToString("o")
    $state.alerted = $true
    Write-Log "alert sent"
  } catch { Write-Log "alert failed: $($_.Exception.Message)" }
}
Save-State $state
