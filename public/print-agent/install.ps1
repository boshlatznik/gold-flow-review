<#
  נתיב · התקנת סוכן ההדפסה
  - חלון התקנה (Windows) עם כתובת האתר ומפתח הסוכן. חלונות מציגים עברית, בניגוד לחלון הפקודות.
  - מעתיק את הסוכן ל־%LOCALAPPDATA%\NetivPrintAgent ושומר כתובת ומפתח (config.json, רק למשתמש הזה)
  - רושם משימה מתוזמנת שמפעילה את הסוכן בכל כניסה ל־Windows וגם כל 5 דקות (סוכן שנפל, או שיצא אחרי עדכון, קם לבד; עותק שני לא
    עולה — IgnoreNew, וגם mutex בסוכן עצמו), ומפעילה אותו עכשיו (ביקורת 10.12.2026 #6)
  - -AtStartup (רק בהרצה כמנהל): גם בהפעלת המחשב, בלי שמישהו נכנס ל־Windows. רץ בשם אותו משתמש בלי סיסמה (S4U)
  הרצה: install.cmd (לחיצה כפולה), או בלי חלון: powershell -ExecutionPolicy Bypass -File install.ps1 -Server <כתובת> -Token <מפתח>
#>
param(
  [string]$Server = "",
  [string]$Token = "",
  [switch]$AtStartup
)
$ErrorActionPreference = "Stop"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[Windows.Forms.Application]::EnableVisualStyles()

$TaskName = "Netiv Print Agent"
$Target = Join-Path $env:LOCALAPPDATA "NetivPrintAgent"
$Title = "נתיב · התקנת סוכן הדפסה"

function Show-Message([string]$Text, [bool]$Error = $false) {
  $icon = if ($Error) { [Windows.Forms.MessageBoxIcon]::Error } else { [Windows.Forms.MessageBoxIcon]::Information }
  $options = [Windows.Forms.MessageBoxOptions]::RtlReading -bor [Windows.Forms.MessageBoxOptions]::RightAlign
  [void][Windows.Forms.MessageBox]::Show($Text, $Title, [Windows.Forms.MessageBoxButtons]::OK, $icon, [Windows.Forms.MessageBoxDefaultButton]::Button1, $options)
}

# חלון אחד: כתובת האתר (ממולאת) ומפתח הסוכן
function Ask-Settings {
  $form = New-Object Windows.Forms.Form
  $form.Text = $Title
  $form.RightToLeft = "Yes"
  $form.RightToLeftLayout = $true
  $form.StartPosition = "CenterScreen"
  $form.FormBorderStyle = "FixedDialog"
  $form.MaximizeBox = $false
  $form.MinimizeBox = $false
  $form.ClientSize = New-Object Drawing.Size(520, 250)
  $form.Font = New-Object Drawing.Font("Segoe UI", 10)
  $form.TopMost = $true

  $intro = New-Object Windows.Forms.Label
  $intro.Text = "את המפתח יוצרים באתר: ניהול ← מדפסות ← חיבור מחשב. מעתיקים ומדביקים כאן."
  $intro.SetBounds(20, 15, 480, 40)
  $form.Controls.Add($intro)

  $serverLabel = New-Object Windows.Forms.Label
  $serverLabel.Text = "כתובת האתר"
  $serverLabel.SetBounds(20, 62, 480, 22)
  $form.Controls.Add($serverLabel)
  $serverBox = New-Object Windows.Forms.TextBox
  $serverBox.Text = if ($script:SavedServer) { $script:SavedServer } else { "https://gold-mes.vercel.app" }
  $serverBox.RightToLeft = "No"
  $serverBox.SetBounds(20, 86, 480, 26)
  $form.Controls.Add($serverBox)

  $tokenLabel = New-Object Windows.Forms.Label
  $tokenLabel.Text = "מפתח הסוכן (מתחיל ב־npa_)"
  $tokenLabel.SetBounds(20, 122, 480, 22)
  $form.Controls.Add($tokenLabel)
  $tokenBox = New-Object Windows.Forms.TextBox
  $tokenBox.RightToLeft = "No"
  $tokenBox.UseSystemPasswordChar = $true
  # מותקן כבר: המפתח שנשמר במחשב ממולא — "התקנה" משאירה אותו, הדבקה של מפתח חדש מחליפה אותו
  if ($script:SavedToken) { $tokenBox.Text = $script:SavedToken }
  $tokenBox.SetBounds(20, 146, 480, 26)
  $form.Controls.Add($tokenBox)

  $ok = New-Object Windows.Forms.Button
  $ok.Text = "התקנה"
  $ok.SetBounds(20, 195, 120, 34)
  $ok.DialogResult = [Windows.Forms.DialogResult]::OK
  $form.Controls.Add($ok)
  $form.AcceptButton = $ok

  $cancel = New-Object Windows.Forms.Button
  $cancel.Text = "ביטול"
  $cancel.SetBounds(150, 195, 100, 34)
  $cancel.DialogResult = [Windows.Forms.DialogResult]::Cancel
  $form.Controls.Add($cancel)
  $form.CancelButton = $cancel

  $form.Add_Shown({ $tokenBox.Focus() })
  if ($form.ShowDialog() -ne [Windows.Forms.DialogResult]::OK) { return $null }
  return @{ server = $serverBox.Text; token = $tokenBox.Text }
}

try {
  $interactive = -not $Token
  # עדכון של סוכן מותקן: הכתובת והמפתח שנשמרו כאן ממולאים בחלון (המפתח מוצג באתר רק פעם אחת), ואפשר להדביק חדש.
  # משתמש, 18–19.10.2026: הסוכנים נשארו בגרסה 1.0.0; ההתקנה מחדש לקחה בשקט את המפתח השמור, והמפתחות החדשים
  # שנוצרו באתר נשארו "עוד לא התחבר"
  $saved = Join-Path $Target "config.json"
  if ($interactive -and (Test-Path $saved)) {
    try { $old = Get-Content $saved -Raw | ConvertFrom-Json } catch { $old = $null }
    if ($old -and ([string]$old.token) -match "^npa_[0-9a-f]{48}$") {
      $script:SavedServer = [string]$old.server
      $script:SavedToken = [string]$old.token
    }
  }
  if ($interactive) {
    $answer = Ask-Settings
    if (-not $answer) { exit 0 }
    $Server = $answer.server
    $Token = $answer.token
  }
  if (-not $Server) { $Server = "https://gold-mes.vercel.app" }
  $Server = $Server.Trim().TrimEnd("/")
  $Token = $Token.Trim()
  if ($Token -notmatch "^npa_[0-9a-f]{48}$") { throw "המפתח לא תקין. הוא מתחיל ב־npa_ ואחריו 48 תווים. העתיקו אותו שוב מהאתר." }

  # בדיקה שהאתר מכיר את המפתח, לפני שמתקינים
  try {
    Invoke-RestMethod -Method Post -Uri "$Server/api/print-agent/jobs" -Headers @{ Authorization = "Bearer $Token" } `
      -ContentType "application/json" -Body "{}" -TimeoutSec 30 | Out-Null
  } catch {
    $status = $_.Exception.Response.StatusCode.value__
    if ($status -eq 401) { throw "האתר לא מכיר את המפתח (אולי בוטל). צרו מפתח חדש באתר ונסו שוב." }
    throw "אין חיבור ל־$Server`n$($_.Exception.Message)"
  }

  New-Item -ItemType Directory -Force -Path $Target | Out-Null
  $local = Join-Path $PSScriptRoot "netiv-print-agent.ps1"
  if (Test-Path $local) {
    Copy-Item $local $Target -Force
  } else {
    # הותקן מקובץ install.ps1 בודד: מורידים את הסוכן מהאתר
    Invoke-WebRequest "$Server/print-agent/netiv-print-agent.ps1" -UseBasicParsing -OutFile (Join-Path $Target "netiv-print-agent.ps1")
  }
  $configPath = Join-Path $Target "config.json"
  @{ server = $Server; token = $Token } | ConvertTo-Json | Set-Content -Path $configPath -Encoding UTF8

  # המפתח שמור רק למשתמש הזה
  $acl = Get-Acl $configPath
  $acl.SetAccessRuleProtection($true, $false)
  $rule = New-Object Security.AccessControl.FileSystemAccessRule("$env:USERDOMAIN\$env:USERNAME", "FullControl", "Allow")
  $acl.SetAccessRule($rule)
  Set-Acl $configPath $acl

  # עוצרים סוכן ישן אם רץ, ורושמים מחדש
  Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" |
    Where-Object { $_.CommandLine -match "netiv-print-agent\.ps1" } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }

  $script = Join-Path $Target "netiv-print-agent.ps1"
  $action = New-ScheduledTaskAction -Execute "powershell.exe" `
    -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$script`""
  $user = "$env:USERDOMAIN\$env:USERNAME"
  # בכניסה ל־Windows, וכל 5 דקות: סוכן שנפל או שיצא אחרי עדכון עצמי קם לבד (עד 1.6.1 — רק בכניסה הבאה)
  $triggers = @(
    (New-ScheduledTaskTrigger -AtLogOn -User $user),
    (New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 5) -RepetitionDuration (New-TimeSpan -Days 3650))
  )
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew `
    -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -StartWhenAvailable
  $elevated = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  $principal = $null
  if ($AtStartup -and $elevated) {
    # גם בהפעלת המחשב, לפני שמישהו נכנס: בשם אותו משתמש (המפתח שמור רק לו), בלי סיסמה
    $triggers += New-ScheduledTaskTrigger -AtStartup
    $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType S4U
  }
  Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
  $register = @{ TaskName = $TaskName; Action = $action; Trigger = $triggers; Settings = $settings; Description = "Netiv: pulls print jobs from the website and sends them to printers on the local network (at log on and every 5 minutes; a second copy does not start)" }
  if ($principal) { $register.Principal = $principal }
  Register-ScheduledTask @register | Out-Null
  Start-ScheduledTask -TaskName $TaskName

  $done = "הסוכן הותקן ופועל.`n`nתוך דקה הוא יופיע באתר כמחובר, והמדפסות של הרשת יתווספו בניהול ← מדפסות.`n`nהסוכן יופעל לבד בכל כניסה ל־Windows, ונבדק כל 5 דקות — אם נפל, הוא עולה שוב.`nיומן: $Target\agent.log"
  if ($interactive) { Show-Message $done } else { Write-Host "Netiv print agent installed: $Target" }
} catch {
  $message = $_.Exception.Message
  if ($interactive -or -not $Token) { Show-Message "ההתקנה לא הושלמה:`n`n$message" $true } else { Write-Error $message }
  exit 1
}
