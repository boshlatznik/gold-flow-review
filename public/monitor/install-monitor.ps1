<#
  GOLD FLOW · התקנת שומר הזמינות ב־GOLD-SERVER (בעלים, 25.10.2026: "התראה כשהאתר נופל")
  - יוצר ערוץ התראות פרטי באפליקציית ntfy (שם אקראי — מי שיודע אותו מקבל את ההודעות; אין בהן פרטי לקוחות)
  - רושם משימה מתוזמנת כל 2 דקות ושולח הודעת בדיקה
  - התקנה חוזרת שומרת את אותו ערוץ (הטלפונים שכבר נרשמו ממשיכים לקבל)
  הרצה: install-monitor.cmd (לחיצה כפולה)
#>
$ErrorActionPreference = "Stop"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[Windows.Forms.Application]::EnableVisualStyles()

$Site = "https://gold-mes.vercel.app"
$TaskName = "GOLD FLOW Monitor"
$Target = Join-Path $env:LOCALAPPDATA "GoldFlowMonitor"
$Title = "GOLD FLOW · התראה כשהאתר נופל"

function Show-Message([string]$Text, [bool]$Error = $false) {
  $icon = if ($Error) { [Windows.Forms.MessageBoxIcon]::Error } else { [Windows.Forms.MessageBoxIcon]::Information }
  $options = [Windows.Forms.MessageBoxOptions]::RtlReading -bor [Windows.Forms.MessageBoxOptions]::RightAlign
  [void][Windows.Forms.MessageBox]::Show($Text, $Title, [Windows.Forms.MessageBoxButtons]::OK, $icon, [Windows.Forms.MessageBoxDefaultButton]::Button1, $options)
}

function New-Topic {
  $chars = "abcdefghijkmnpqrstuvwxyz23456789".ToCharArray()
  $bytes = New-Object byte[] 12
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  return "goldflow-" + (-join ($bytes | ForEach-Object { $chars[$_ % $chars.Length] }))
}

try {
  New-Item -ItemType Directory -Force -Path $Target | Out-Null
  $configPath = Join-Path $Target "config.json"
  $topic = $null
  if (Test-Path $configPath) { $topic = (Get-Content $configPath -Raw -Encoding UTF8 | ConvertFrom-Json).topic }
  if (-not $topic) { $topic = New-Topic }
  @{ site = $Site; topic = $topic } | ConvertTo-Json | Set-Content $configPath -Encoding UTF8

  $local = Join-Path $PSScriptRoot "gold-flow-monitor.ps1"
  if (Test-Path $local) {
    Copy-Item $local (Join-Path $Target "gold-flow-monitor.ps1") -Force
  } else {
    Invoke-WebRequest "$Site/monitor/gold-flow-monitor.ps1" -UseBasicParsing -OutFile (Join-Path $Target "gold-flow-monitor.ps1")
  }

  $script = Join-Path $Target "gold-flow-monitor.ps1"
  $action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$script`""
  $trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 2) -RepetitionDuration (New-TimeSpan -Days 3650)
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 1)
  Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
  Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings `
    -Description "GOLD FLOW: checks the site every 2 minutes and alerts phones (ntfy) when it is down" | Out-Null

  & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $script -Test
  Set-Clipboard -Value $topic
  Show-Message ("השומר הותקן ובודק את האתר כל 2 דקות.`n`n" +
    "בכל טלפון שצריך לקבל התראה:`n" +
    "1. להתקין את האפליקציה ntfy (Android / iPhone)`n" +
    "2. ללחוץ + (Subscribe) ולהקליד את שם הערוץ:`n`n      $topic`n`n" +
    "(השם הועתק — אפשר להדביק בוואטסאפ לטלפון.) נשלחה הודעת בדיקה לערוץ.`n" +
    "יומן: $Target\monitor.log")
} catch {
  Show-Message "ההתקנה לא הושלמה:`n`n$($_.Exception.Message)" $true
  exit 1
}
