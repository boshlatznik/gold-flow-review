<#
  GOLD FLOW · התקנת העותק המקומי של הגיבוי הלילי (GOLD-SERVER)
  - חלון אחד: קישור לטופס מפתח ממולא ב־GitHub (Fine-grained, Actions: Read-only), הדבקת המפתח ותיקיית הגיבויים
  - בודק שהמפתח עובד. אם לא — אומר בדיוק למה ומה לתקן, וחוזר לחלון (משתמש, 31.10.2026: "לא מצליח להתקין" — ההודעה הקודמת הסתירה את הסיבה)
  - שומר את המפתח מוצפן למשתמש הזה (DPAPI), ורושם משימה מתוזמנת כל לילה ב־00:45
  - מדווח לאתר ואומר מה קרה לדיווח, ומוריד ברקע את הגיבויים שכבר קיימים בענן (בעלים, 1.11.2026: ההודעה אמרה "הותקן" והאתר אמר "לא הותקן")
  הרצה: install-backup.cmd (לחיצה כפולה) — הוא מריץ את הגרסה האחרונה של הקובץ הזה מהאתר
#>
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[Windows.Forms.Application]::EnableVisualStyles()

$Site = "https://gold-mes.vercel.app"
$Api = "https://api.github.com"
$Repo = "boshlatznik/GOLD_MES"
$TaskName = "GOLD FLOW Backup"
$Target = Join-Path $env:LOCALAPPDATA "GoldFlowBackup"
$Title = "GOLD FLOW · גיבוי לילי ב־GOLD-SERVER"
$DefaultDir = if (Test-Path "D:\") { "D:\GOLD-FLOW-Backup" } else { "C:\GOLD-FLOW-Backup" }
# טופס מפתח ממולא ב־GitHub (שם, בעלים, בלי תפוגה, Actions: Read-only). את הריפו GitHub לא ממלא מכתובת — בוחרים אותו בטופס
$NewTokenUrl = "https://github.com/settings/personal-access-tokens/new?name=GOLD-SERVER+backup&description=GOLD+FLOW+nightly+backup+copy&target_name=boshlatznik&expires_in=none&actions=read"

function Show-Message([string]$Text, [bool]$Error = $false) {
  $icon = if ($Error) { [Windows.Forms.MessageBoxIcon]::Error } else { [Windows.Forms.MessageBoxIcon]::Information }
  $options = [Windows.Forms.MessageBoxOptions]::RtlReading -bor [Windows.Forms.MessageBoxOptions]::RightAlign
  [void][Windows.Forms.MessageBox]::Show($Text, $Title, [Windows.Forms.MessageBoxButtons]::OK, $icon, [Windows.Forms.MessageBoxDefaultButton]::Button1, $options)
}

# מה שהודבק, בלי רווחים, שורות, תווי כיוון נסתרים ומירכאות
function Get-CleanToken([string]$Text) {
  return ($Text -replace '[\s\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF"'']', '')
}

# "" = נראה כמו מפתח של GitHub. לא מציג את מה שהודבק — רק את האורך
function Get-TokenShapeProblem([string]$Token) {
  if (-not $Token) { return "לא הודבק מפתח." }
  if ($Token -cmatch '^(github_pat_|ghp_)[A-Za-z0-9_]{20,}$') { return "" }
  return "מה שהודבק ($($Token.Length) תווים) הוא לא מפתח של GitHub: מפתח מתחיל ב־github_pat_.`nבשליטה מרחוק ההדבקה לפעמים לא עוברת בין המחשבים. יוצרים את המפתח בדפדפן של המחשב הזה (הקישור בחלון) ומדביקים שוב."
}

# שואל את GitHub אם המפתח רואה את הגיבויים. "" = תקין; אחרת — למה, מה לתקן, ומה GitHub ענה
function Get-GitHubProblem([string]$Token, [string]$ApiBase, [string]$RepoName) {
  try {
    Invoke-RestMethod -Uri "$ApiBase/repos/$RepoName/actions/artifacts?per_page=1" -Headers @{ Authorization = "Bearer $Token"; "X-GitHub-Api-Version" = "2022-11-28" } -UserAgent "gold-flow-backup" -UseBasicParsing -TimeoutSec 30 | Out-Null
    return ""
  } catch {
    $response = $_.Exception.Response
    if (-not $response) {
      return "המחשב הזה לא מצליח להגיע ל־GitHub ($ApiBase).`nבודקים שיש בו אינטרנט, ושחומת האש לא חוסמת את PowerShell.`n`n$($_.Exception.Message)"
    }
    $status = [int]$response.StatusCode
    $said = ""
    try { $said = [string]($_.ErrorDetails.Message | ConvertFrom-Json).message } catch { }
    # ב־PowerShell 5.1 גוף התשובה של 401/403 לא מגיע ל־ErrorDetails — קוראים אותו מהתשובה
    if (-not $said) { try { $said = [string]((New-Object IO.StreamReader($response.GetResponseStream())).ReadToEnd() | ConvertFrom-Json).message } catch { } }
    $classic = $Token.StartsWith("ghp_")
    $why = switch ($status) {
      401 { "GitHub לא מכיר את המפתח: הוא לא הודבק עד הסוף, נמחק, או שפג תוקפו.`nיוצרים מפתח חדש (הקישור בחלון) ומדביקים אותו." }
      403 {
        if ($said -match "rate limit") { "GitHub חוסם זמנית אחרי הרבה ניסיונות. מנסים שוב בעוד שעה." }
        else { "למפתח אין הרשאה לקרוא את הגיבויים.`nב־GitHub: Settings ← Developer settings ← Fine-grained tokens ← המפתח ← Edit ← Permissions ← Actions: Read-only ← Update.`nאחר כך לוחצים כאן שוב התקנה, עם אותו מפתח." }
      }
      404 {
        if ($classic) { "מפתח קלאסי (ghp_) רואה ריפו פרטי רק עם ההרשאה repo.`nעדיף מפתח Fine-grained: הקישור בחלון פותח טופס ממולא." }
        else { "המפתח לא רואה את הריפו $RepoName (ריפו פרטי).`nב־GitHub: המפתח ← Edit ← Repository access ← Only select repositories ← GOLD_MES ← Update, ולוחצים כאן שוב התקנה עם אותו מפתח.`nאם GOLD_MES לא ברשימה — בעל המפתח (Resource owner) צריך להיות boshlatznik: יוצרים מפתח חדש מהקישור בחלון." }
      }
      default { "GitHub החזיר שגיאה $status." }
    }
    $answer = if ($said) { $said } else { [string]$status }
    return "$why`n`nGitHub: $answer"
  }
}

# מה קרה לדיווח לאתר (report-status.txt של הסקריפט הלילי): ok / no-agent / failed: ... — משפט למי שמתקין
function Get-ReportNote([string]$Status, [string]$UserName) {
  $text = ([string]$Status).Trim()
  if ($text -eq "ok") { return "המחשב מופיע עכשיו בניהול ← גיבוי. הגיבויים יתווספו שם כשההורדה תסתיים." }
  if ($text -eq "no-agent") { return "שימו לב: המחשב לא יופיע בניהול ← גיבוי. האתר מקבל את הדיווח דרך סוכן ההדפסה, והוא לא מותקן למשתמש $UserName.`nההורדה עצמה עובדת. כדי שיופיע: מתקינים את הגיבוי מחדש כשמחוברים למשתמש Windows שבו רץ סוכן ההדפסה." }
  if ($text -like "failed:*") { return "שימו לב: הדיווח לאתר נכשל, ולכן המחשב עוד לא מופיע בניהול ← גיבוי. ינסה שוב בסוף ההורדה.`n$($text.Substring(7).Trim())" }
  return "לא ידוע אם הדיווח לאתר הגיע. בודקים בניהול ← גיבוי."
}

function Ask-Settings([string]$TokenText, [string]$DirText) {
  $form = New-Object Windows.Forms.Form
  $form.Text = $Title
  $form.RightToLeft = "Yes"
  $form.RightToLeftLayout = $true
  $form.StartPosition = "CenterScreen"
  $form.FormBorderStyle = "FixedDialog"
  $form.MaximizeBox = $false
  $form.MinimizeBox = $false
  $form.ClientSize = New-Object Drawing.Size(560, 330)
  $form.Font = New-Object Drawing.Font("Segoe UI", 10)
  $form.TopMost = $true

  $intro = New-Object Windows.Forms.Label
  $intro.Text = "כל לילה מ־23:30 נשמר גיבוי מלא בענן (מסד נתונים, קבצים וקוד). המחשב הזה יוריד עותק ב־00:45 וישמור 14 יום."
  $intro.SetBounds(16, 12, 528, 44)
  $form.Controls.Add($intro)

  $link = New-Object Windows.Forms.LinkLabel
  $link.Text = "1. יוצרים מפתח ב־GitHub — הטופס נפתח ממולא"
  $link.Tag = $NewTokenUrl
  $link.SetBounds(16, 60, 528, 22)
  $link.Add_LinkClicked({ param($sender) Start-Process $sender.Tag })
  $form.Controls.Add($link)

  $steps = New-Object Windows.Forms.Label
  $steps.Text = "2. ב־Repository access בוחרים Only select repositories ← GOLD_MES, ולוחצים Generate token.`n3. מעתיקים את המפתח (מתחיל ב־github_pat_) ומדביקים כאן:"
  $steps.SetBounds(16, 86, 528, 44)
  $form.Controls.Add($steps)

  $token = New-Object Windows.Forms.TextBox
  $token.UseSystemPasswordChar = $true
  $token.RightToLeft = "No"
  $token.Text = $TokenText
  $token.SetBounds(16, 134, 440, 26)
  $form.Controls.Add($token)
  # רואים מה הודבק (בשליטה מרחוק ההדבקה לפעמים לא עוברת)
  $show = New-Object Windows.Forms.CheckBox
  $show.Text = "הצגה"
  $show.Tag = $token
  $show.SetBounds(466, 134, 78, 26)
  $show.Add_CheckedChanged({ param($sender) $sender.Tag.UseSystemPasswordChar = -not $sender.Checked })
  $form.Controls.Add($show)

  $l2 = New-Object Windows.Forms.Label
  $l2.Text = "תיקיית הגיבויים:"
  $l2.SetBounds(16, 176, 528, 22)
  $form.Controls.Add($l2)
  $dir = New-Object Windows.Forms.TextBox
  $dir.Text = $DirText
  $dir.RightToLeft = "No"
  $dir.SetBounds(16, 200, 528, 26)
  $form.Controls.Add($dir)

  $ok = New-Object Windows.Forms.Button
  $ok.Text = "התקנה"
  $ok.DialogResult = "OK"
  $ok.SetBounds(16, 274, 120, 36)
  $form.Controls.Add($ok)
  $form.AcceptButton = $ok
  $cancel = New-Object Windows.Forms.Button
  $cancel.Text = "ביטול"
  $cancel.DialogResult = "Cancel"
  $cancel.SetBounds(146, 274, 120, 36)
  $form.Controls.Add($cancel)
  $form.CancelButton = $cancel

  if ($form.ShowDialog() -ne "OK") { return $null }
  return @{ Token = (Get-CleanToken $token.Text); Dir = $dir.Text.Trim() }
}

try {
  # עד שהמפתח עובד: מסבירים מה לא בסדר וחוזרים לחלון עם מה שכבר הוקלד
  $s = @{ Token = ""; Dir = $DefaultDir }
  while ($true) {
    $s = Ask-Settings $s.Token $s.Dir
    if (-not $s) { exit 0 }
    $problem = if (-not $s.Dir) { "לא נבחרה תיקייה." } else { Get-TokenShapeProblem $s.Token }
    if (-not $problem) { $problem = Get-GitHubProblem $s.Token $Api $Repo }
    if (-not $problem) { break }
    Show-Message "המפתח עוד לא עובד:`n`n$problem" $true
  }

  New-Item -ItemType Directory -Force -Path $Target | Out-Null
  New-Item -ItemType Directory -Force -Path $s.Dir | Out-Null
  # הסקריפט הלילי: הגרסה מהאתר; בלי אינטרנט לאתר — העותק שליד הקובץ הזה
  $script = Join-Path $Target "gold-flow-backup.ps1"
  try {
    Invoke-WebRequest "$Site/backup/gold-flow-backup.ps1" -UseBasicParsing -OutFile $script
  } catch {
    $local = Join-Path $PSScriptRoot "gold-flow-backup.ps1"
    if (-not (Test-Path $local)) { throw "לא הצלחתי להוריד את gold-flow-backup.ps1 מהאתר: $($_.Exception.Message)" }
    Copy-Item $local $script -Force
  }
  @{ repo = $Repo; dir = $s.Dir } | ConvertTo-Json | Set-Content (Join-Path $Target "config.json") -Encoding UTF8
  # המפתח מוצפן — רק המשתמש הזה במחשב הזה יכול לפתוח אותו
  ConvertTo-SecureString $s.Token -AsPlainText -Force | ConvertFrom-SecureString | Set-Content (Join-Path $Target "token.dat")

  $action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$script`""
  $trigger = New-ScheduledTaskTrigger -Daily -At "00:45"
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Hours 4)
  Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
  Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings `
    -Description "GOLD FLOW: copies the nightly cloud backup (database, files, code) to this computer" | Out-Null

  # קודם הדיווח לאתר, ואז ההורדה ברקע: בפעם הראשונה כמה מאות MB — לא משאירים את ההתקנה בלי חלון עד שתסתיים
  & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $script -ReportOnly
  $statusFile = Join-Path $Target "report-status.txt"
  $status = if (Test-Path $statusFile) { Get-Content $statusFile -Raw -Encoding UTF8 } else { "" }
  $note = Get-ReportNote $status $env:USERNAME
  Start-Process powershell.exe -WindowStyle Hidden -ArgumentList @("-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "`"$script`"", "-Once")
  $log = Join-Path $s.Dir "backup.log"
  Show-Message "הגיבוי הלילי הותקן.`n`n$note`n`nההורדה הראשונה רצה עכשיו ברקע (כמה מאות MB, אפשר לסגור את החלון).`nכל לילה ב־00:45 יורד לכאן העותק של הגיבוי מהענן, ונשמרים 14 יום.`nתיקייה: $($s.Dir)`nיומן: $log"
} catch {
  Show-Message "ההתקנה לא הושלמה:`n`n$($_.Exception.Message)" $true
  exit 1
}
