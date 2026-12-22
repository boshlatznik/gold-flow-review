<#
  GOLD FLOW · התקנת ה־host: תוכנה אחת לכל שרת במפעל (הבעלים 30.11.2026: "תתקין תוכנה ב GOLD SERVER שמסוגלת בתוכנה אחת ליהיות
  הגיבויים + הוואטסאפ + DATABASE לתמונות ומידע נדרש + אם צריך CACHE"; "אני רוצה שתיהיה תוכנה אחת שמתאימה לכל SERVER").
  -Profile בוחר אילו מודולים ירוצו (host.mjs PROFILES). שלב 1: gold-server = מודול הוואטסאפ של הארוחות
  ("תתקין וואטסאפ במחשב GOLD-SERVER"). main-server עוד ריק: שום דבר של חשבשבת לא זז בשלב הזה. מפרט: docs/specs/gold-server-host.md
  פעם אחת, כמנהל. אחר כך הוא מתעדכן לבד מהאתר (host-agent.ps1).
  - שואל את מפתח ה־worker של הוואטסאפ (gfw_…), שנוצר בניהול → ארוחות → אוטומציה → "מפתח ל־GOLD-SERVER"
  - Node נייד (גרסה קבועה, נבדק ב־SHA-256) ל־%ProgramData%\GoldFlowHost\node
  - הקבצים מהאתר (/gold-host/…) ל־app, והחבילות לפי package-lock.json (npm ci, בלי סקריפטים של חבילות)
  - התיקייה כולה: SYSTEM ומנהלים בלבד (שם יישבו מפתחות הסשן של וואטסאפ ומפתחות המודולים)
  - משימה מתוזמנת "GOLD FLOW Host" כ־SYSTEM: בהפעלת המחשב וכל 5 דקות (עותק שני יוצא מיד), בלי הגבלת זמן
  - התקנה חוזרת שומרת את הקישור לוואטסאפ (data\whatsapp\auth) ואת המפתח, אם לא הוזן חדש
  הרצה ב־GOLD-SERVER (קובץ .cmd שהורד מהדפדפן לא רץ שם — שורת PowerShell כן):
    irm https://gold-mes.vercel.app/gold-host/install-gold-host.ps1 -OutFile $env:TEMP\install-gold-host.ps1; powershell -ExecutionPolicy Bypass -File $env:TEMP\install-gold-host.ps1
#>
param(
  [string]$Site = "https://gold-mes.vercel.app",
  [string]$Token = "",
  [ValidateSet("gold-server", "main-server")][string]$Profile = "gold-server"
)
$ErrorActionPreference = "Stop"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[Windows.Forms.Application]::EnableVisualStyles()

$TaskName = "GOLD FLOW Host"
$Title = "GOLD FLOW · התוכנה של השרת ($Profile)"
$Base = Join-Path $env:ProgramData "GoldFlowHost"
$App = Join-Path $Base "app"
$NodeDir = Join-Path $Base "node"
$Data = Join-Path $Base "data"
$Logs = Join-Path $Base "logs"
$Files = @("host.mjs", "version.mjs", "whatsapp/whatsapp.mjs", "whatsapp/worker.mjs", "package.json", "package-lock.json", "host-agent.ps1")
# Node 24 LTS. הגרסה וה־SHA-256 קבועים כאן (מ־https://nodejs.org/dist/v24.22.3/SHASUMS256.txt): קובץ אחר לא נפתח
$NodeVersion = "v24.22.3"
$NodeZip = "node-$NodeVersion-win-x64.zip"
$NodeSha256 = "e612af99f626ab415ea225af6bce5c971feb448cb5cae250bb1c3fa50c5f7d9f"

function Show-Message([string]$Text, [bool]$Error = $false) {
  $icon = if ($Error) { [Windows.Forms.MessageBoxIcon]::Error } else { [Windows.Forms.MessageBoxIcon]::Information }
  $options = [Windows.Forms.MessageBoxOptions]::RtlReading -bor [Windows.Forms.MessageBoxOptions]::RightAlign
  [void][Windows.Forms.MessageBox]::Show($Text, $Title, [Windows.Forms.MessageBoxButtons]::OK, $icon, [Windows.Forms.MessageBoxDefaultButton]::Button1, $options)
}

# כמנהל: המשימה רצה כ־SYSTEM, והתיקייה נסגרת למשתמשים רגילים
$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) {
  $argsList = @("-NoProfile", "-ExecutionPolicy", "Bypass", "-File", ('"' + $PSCommandPath + '"'), "-Site", $Site, "-Profile", $Profile)
  if ($Token) { $argsList += @("-Token", $Token) }
  Start-Process powershell.exe -Verb RunAs -ArgumentList $argsList
  exit 0
}

function Ask-Token([string]$Saved) {
  $form = New-Object Windows.Forms.Form
  $form.Text = $Title
  $form.RightToLeft = "Yes"
  $form.RightToLeftLayout = $true
  $form.StartPosition = "CenterScreen"
  $form.FormBorderStyle = "FixedDialog"
  $form.MaximizeBox = $false
  $form.MinimizeBox = $false
  $form.ClientSize = New-Object Drawing.Size(540, 210)
  $form.Font = New-Object Drawing.Font("Segoe UI", 10)
  $form.TopMost = $true
  $intro = New-Object Windows.Forms.Label
  $intro.Text = "את המפתח יוצרים ב־GOLD FLOW: ניהול ← ארוחות ← אוטומציה ← ""מפתח ל־GOLD-SERVER"". מעתיקים ומדביקים כאן." + $(if ($Saved) { "`nריק = להשאיר את המפתח הקיים." } else { "" })
  $intro.SetBounds(20, 15, 500, 60)
  $form.Controls.Add($intro)
  $box = New-Object Windows.Forms.TextBox
  $box.RightToLeft = "No"
  $box.SetBounds(20, 85, 500, 26)
  $form.Controls.Add($box)
  $ok = New-Object Windows.Forms.Button
  $ok.Text = "התקנה"
  $ok.SetBounds(20, 140, 120, 36)
  $ok.DialogResult = [Windows.Forms.DialogResult]::OK
  $form.AcceptButton = $ok
  $form.Controls.Add($ok)
  $cancel = New-Object Windows.Forms.Button
  $cancel.Text = "ביטול"
  $cancel.SetBounds(150, 140, 120, 36)
  $cancel.DialogResult = [Windows.Forms.DialogResult]::Cancel
  $form.CancelButton = $cancel
  $form.Controls.Add($cancel)
  if ($form.ShowDialog() -ne [Windows.Forms.DialogResult]::OK) { return $null }
  return $box.Text.Trim()
}

try {
  New-Item -ItemType Directory -Force -Path $Base, $App, $NodeDir, $Data, $Logs | Out-Null
  # SYSTEM (S-1-5-18) ומנהלים (S-1-5-32-544) בלבד, בלי ירושה: מפתחות הסשן של וואטסאפ ומפתח ה־worker לא נקראים ע״י משתמש רגיל
  # Only the folder itself gets explicit rules; everything under it inherits them. (1.2.1 used /T: on a file the (OI)(CI) grant fails,
  # but /inheritance:r already ran, so every file was left with an empty DACL: nobody, administrators included, could read
  # host-agent.ps1 or run node.exe. GOLD-SERVER 1.12.2026.) A copy damaged that way is taken back by the administrators first.
  & takeown.exe /f $Base /r /d y /a | Out-Null
  & icacls.exe $Base /inheritance:r /grant:r "*S-1-5-18:(OI)(CI)F" "*S-1-5-32-544:(OI)(CI)F" /C /Q | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "icacls failed ($LASTEXITCODE)" }
  & icacls.exe (Join-Path $Base "*") /reset /T /C /Q | Out-Null

  $configPath = Join-Path $Data "config.json"
  $saved = if (Test-Path $configPath) { [string](Get-Content $configPath -Raw -Encoding UTF8 | ConvertFrom-Json).modules.whatsapp.token } else { "" }
  # מודול הוואטסאפ (רק בפרופיל gold-server) צריך את מפתח ה־worker שלו
  $wantsWhatsapp = $Profile -eq "gold-server"
  if ($wantsWhatsapp) {
    if (-not $Token) { $Token = Ask-Token $saved }
    if ($null -eq $Token) { exit 0 }
    if (-not $Token) { $Token = $saved }
    if ($Token -notmatch '^gfw_[0-9a-f]{48}$') { throw "זה לא מפתח worker (מתחיל ב־gfw_ ואחריו 48 תווים). יוצרים אותו בניהול ← ארוחות ← אוטומציה." }
  }

  # עוצרים עותק שרץ (התקנה חוזרת)
  Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  Get-Process node -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path.StartsWith($NodeDir, [StringComparison]::OrdinalIgnoreCase) } | Stop-Process -Force -ErrorAction SilentlyContinue

  # Node נייד
  $nodeExe = Join-Path $NodeDir "node.exe"
  $haveNode = (Test-Path $nodeExe) -and ((& $nodeExe --version) -eq $NodeVersion)
  if (-not $haveNode) {
    $zip = Join-Path $Base $NodeZip
    Invoke-WebRequest "https://nodejs.org/dist/$NodeVersion/$NodeZip" -UseBasicParsing -OutFile $zip -TimeoutSec 600
    $hash = (Get-FileHash $zip -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($hash -ne $NodeSha256) { Remove-Item $zip -Force; throw "קובץ ה־Node שהורד לא תואם (SHA-256)" }
    $unpack = Join-Path $Base "node.unpack"
    Remove-Item $unpack -Recurse -Force -ErrorAction SilentlyContinue
    Expand-Archive $zip -DestinationPath $unpack -Force
    Remove-Item $NodeDir -Recurse -Force -ErrorAction SilentlyContinue
    Move-Item (Join-Path $unpack "node-$NodeVersion-win-x64") $NodeDir
    Remove-Item $unpack, $zip -Recurse -Force -ErrorAction SilentlyContinue
  }

  # הקבצים מהאתר, כולם מאותה גרסה
  foreach ($f in $Files) {
    $to = Join-Path $App ($f -replace "/", "\")
    New-Item -ItemType Directory -Force -Path (Split-Path $to -Parent) | Out-Null
    Invoke-WebRequest "$Site/gold-host/$f" -UseBasicParsing -OutFile $to -TimeoutSec 120
  }
  $v1 = [regex]::Match((Get-Content (Join-Path $App "version.mjs") -Raw -Encoding UTF8), '(?m)^export const VERSION = "([^"]+)"').Groups[1].Value
  $v2 = [regex]::Match((Get-Content (Join-Path $App "host-agent.ps1") -Raw -Encoding UTF8), '(?m)^\$Version = "([^"]+)"').Groups[1].Value
  if (-not $v1 -or $v1 -ne $v2) { throw "הקבצים שהורדו מהאתר לא מאותה גרסה ($v1 / $v2)" }

  $env:npm_config_cache = Join-Path $Base "npm-cache"
  Push-Location $App
  try {
    & (Join-Path $NodeDir "npm.cmd") ci --omit=dev --legacy-peer-deps --ignore-scripts --no-audit --no-fund --loglevel=error
    if ($LASTEXITCODE -ne 0) { throw "npm ci נכשל ($LASTEXITCODE)" }
  } finally { Pop-Location }

  # מודולים: שלב 1 — whatsapp. המודולים הבאים (גיבוי, קבצים, מטמון) נוספים כאן בשלבים הבאים (docs/specs/gold-server-host.md)
  $modules = @{}
  if ($wantsWhatsapp) { $modules.whatsapp = @{ enabled = $true; token = $Token; workerId = "gold-server" } }
  @{ site = $Site.TrimEnd("/"); profile = $Profile; computer = $env:COMPUTERNAME; modules = $modules } | ConvertTo-Json -Depth 5 | ForEach-Object { [IO.File]::WriteAllText($configPath, $_, (New-Object Text.UTF8Encoding $false)) }

  $action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument ("-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"{0}`"" -f (Join-Path $App "host-agent.ps1"))
  $atStartup = New-ScheduledTaskTrigger -AtStartup
  $every5 = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 5) -RepetitionDuration (New-TimeSpan -Days 3650)
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew `
    -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1)
  $principal = New-ScheduledTaskPrincipal -UserId "S-1-5-18" -LogonType ServiceAccount -RunLevel Highest
  Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger @($atStartup, $every5) -Settings $settings -Principal $principal -Force `
    -Description "GOLD FLOW host ($Profile): the plant modules of this server (stage 1: meals WhatsApp standby on gold-server). Logs: $Logs" | Out-Null
  Start-ScheduledTask -TaskName $TaskName

  $paired = (-not $wantsWhatsapp) -or (Test-Path (Join-Path $Data "whatsapp\auth\creds.json"))
  Show-Message ("הותקן (גרסה $v1) ורץ ברקע כ־SYSTEM, גם אחרי הפעלה מחדש של המחשב.`n`n" +
    $(if ($paired) { "הקישור לוואטסאפ נשמר מההתקנה הקודמת. " } else {
      "נשאר דבר אחד: לקשר את הוואטסאפ, פעם אחת.`n" +
      "1. ב־GOLD FLOW (במחשב, לא בטלפון): ניהול ← ארוחות ← אוטומציה. תוך דקה יופיע שם קוד QR.`n" +
      "2. בטלפון של מספר הבוטים: וואטסאפ ← מכשירים מקושרים ← קישור מכשיר, ולסרוק.`n`n" }) +
    "המצב מופיע באותו מסך. יומן: $Logs")
} catch {
  Show-Message "ההתקנה לא הושלמה:`n`n$($_.Exception.Message)" $true
  exit 1
}
