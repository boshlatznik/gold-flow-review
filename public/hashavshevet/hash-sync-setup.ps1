<#
  GOLD FLOW · התקנת הקליטה האוטומטית לחשבשבת (בשרת חשבשבת, MAIN_SERVER)
  =====================================================================
  בעלים 1.11.2026: "אתה תבצע הכל" — הכל מוכן חוץ מהמפתח, שהבעלים מדביק בעצמו (מסמכים ← חשבשבת ← "מפתח חדש לשרת").
  מריצים פעם אחת, משתמש מנהל:  powershell -executionpolicy bypass -file .\hash-sync-setup.ps1
    1. תיקיות: %ProgramData%\GoldFlow (הסקריפט, ההגדרות, היומן) ו־C:\hash\rep\goldflow (קבצי הממשק, ו־dry לבדיקה).
    2. hash-sync.ps1 מהאתר (או מהקובץ שלידו), ו־run.ps1 שמעדכן אותו מהאתר לפני כל ריצה — רק קובץ שלם ותקין, עם עותק של הקודם וחזרה
       אליו אם החדש נכשל פעמיים (ביקורת 10.12.2026 #7; הטקסט של run.ps1 נכתב על ידי hash-sync.ps1 -WriteRunner).
    3. המפתח: אותו מפתח של חיבור השרת — אם כבר ב־hash-sync.json (חיבור בקוד שהבעלים אישר, התקנת השאילתא לחשבשבת),
       משתמשים בו ולא יוצרים חדש (מפתח חדש מחליף את הקיים). רק כשאין — הבעלים מדביק; בחיבור מרחוק Shift הולך לאיבוד —
       "nhs-" או רק 48 התווים מתקבלים גם הם. נשמר ב־hash-sync.json, קריאה רק למנהלים ול־SYSTEM.
    4. משימה מתוזמנת "GOLD FLOW hash-sync" פעם בשעה (ומיד כשהונפקה תעודה — hash-query מפעיל אותה), בשם המשתמש הזה בלי סיסמה (S4U), ובלי חלון.
    5. ריצה ראשונה ומה כתוב ביומן. מפתח חדש מתחיל במצב בדיקה (dry): קבצים בתיקיית dry בלבד, שום דבר לא נקלט.
  לא נוגע ב־SQL של חשבשבת.

  קובץ ההפעלה של Masofon2 (הקליטה רצה בשרת הזה; CTO + הבעלים 23.11.2026). קובץ מועמד נכתב בקוד, בבתים של cp1255, מהשורות ש־Masofon2 רשמה ביומן:
    powershell -executionpolicy bypass -file C:\ProgramData\GoldFlow\hash-sync.ps1 -MakeRunFile
  ואז מתקינים אותו (או קובץ ש"הגדרת יבוא נתונים אוטומטי" יצרה):
    powershell -executionpolicy bypass -file .\hash-sync-setup.ps1 -RunFile C:\path\goldflow.bat
  מעתיק את הקובץ ש"הגדרת יבוא נתונים אוטומטי" יצרה אל %ProgramData%\GoldFlow\gold-flow-import.bat (ליד המפתח, לא בתיקיית הקליטה הפתוחה),
  בית בבית (הארגומנט בעברית נשאר בקידוד שלו), נועל אותו למנהלים ול־SYSTEM, ומריץ את בדיקת המוכנות (hash-sync.ps1 -Check).
  לא נוגע במפתח ולא במשימה, ולא קולט כלום. עם -LocalPaths נתיב הרשת של השרת עצמו (\\main_server\hash\) מוחלף בנתיב המקומי (C:\hash\),
  גם זה בלי לגעת בשאר הבתים: משימה בלי סיסמה לא תמיד רואה נתיב רשת.
#>
param(
  [string]$Site = "https://gold-mes.vercel.app",
  [string]$Dir = (Join-Path $env:ProgramData "GoldFlow"),
  [string]$ImportDir = "C:\hash\rep\goldflow",
  [string]$RunFile = "",
  [switch]$LocalPaths
)

$ErrorActionPreference = "Stop"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
Write-Host "GOLD FLOW · התקנת הקליטה האוטומטית לחשבשבת" -ForegroundColor Cyan

# 1. תיקיות
foreach ($d in @($Dir, $ImportDir, (Join-Path $ImportDir "dry"), (Join-Path $ImportDir "done"), (Join-Path $ImportDir "failed"))) { New-Item -ItemType Directory -Force -Path $d | Out-Null }

# 2. הסקריפט: מהאתר, ואם אין חיבור — מהקובץ שלידו
$script = Join-Path $Dir "hash-sync.ps1"
try {
  Invoke-WebRequest -Uri "$Site/hashavshevet/hash-sync.ps1" -OutFile $script -UseBasicParsing -TimeoutSec 60
  Write-Host "hash-sync.ps1 מהאתר" -ForegroundColor Green
} catch {
  $local = Join-Path $PSScriptRoot "hash-sync.ps1"
  if (-not (Test-Path $local)) { throw "אין חיבור לאתר ואין hash-sync.ps1 ליד ההתקנה" }
  Copy-Item -Force $local $script
  Write-Host "hash-sync.ps1 מהקובץ המקומי" -ForegroundColor Yellow
}
# run.ps1: before every run it downloads hash-sync.ps1 and installs it only when it is whole and valid, keeps the previous one, and goes
# back to it when the new one fails twice (audit 10.12.2026 #7). Its text lives in hash-sync.ps1 (Get-RunnerText), which writes it here
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File $script -WriteRunner -RunnerDir $Dir -Site $Site
if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath (Join-Path $Dir "run.ps1"))) { throw "run.ps1 was not written (hash-sync.ps1 -WriteRunner, exit $LASTEXITCODE)" }

# 2א. רק קובץ ההפעלה של Masofon2 (-RunFile): העתקה, נעילה ובדיקת מוכנות. בלי המפתח ובלי המשימה — הם כבר מותקנים
if ($RunFile) {
  if (-not (Test-Path -LiteralPath $RunFile)) { throw "אין קובץ כזה: $RunFile" }
  $bat = Join-Path $Dir "gold-flow-import.bat"
  # בית בבית: Latin-1 שומר כל בית כמו שהוא, ומה שמוחלף הוא ASCII בלבד — הארגומנט בעברית (cp1255) לא משתנה
  $bytes = [System.IO.File]::ReadAllBytes($RunFile)
  if ($LocalPaths) {
    $latin = [System.Text.Encoding]::GetEncoding(28591)
    $bytes = $latin.GetBytes([regex]::Replace($latin.GetString($bytes), '(?i)\\\\(main_server|localhost|' + [regex]::Escape($env:COMPUTERNAME) + ')\\hash\\', 'C:\hash\'))
  }
  [System.IO.File]::WriteAllBytes($bat, $bytes)
  & icacls $bat /inheritance:r /grant:r "*S-1-5-32-544:F" "*S-1-5-18:F" | Out-Null
  Write-Host "קובץ ההפעלה הועתק ל-$bat (מנהלים ו-SYSTEM בלבד)" -ForegroundColor Green
  & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $script -Check
  Read-Host "Enter לסגירה" | Out-Null
  exit
}

# 3. המפתח: אותו מפתח של חיבור השרת (hash_sync) — אם כבר קיים (חיבור בקוד שהבעלים אישר, התקנת השאילתא לחשבשבת) — משתמשים בו
#    ולא יוצרים חדש: מפתח חדש מחליף את הקיים ועוצר את השאילתא. רק כשאין — הבעלים מדביק
$config = Join-Path $Dir "hash-sync.json"
$existing = ""
if (Test-Path -LiteralPath $config) { try { $existing = [string]((Get-Content -LiteralPath $config -Raw -Encoding UTF8 | ConvertFrom-Json).token) } catch { Write-Host "hash-sync.json לא נקרא: $($_.Exception.Message)" -ForegroundColor Yellow } }
$hex = ""
if ($existing -match '^nhs_[0-9a-f]{48}$') { Write-Host "המפתח כבר בשרת (חיבור השרת) — משתמשים בו" -ForegroundColor Green }
else { while ($true) {
  $raw = Read-Host "הדבק את מפתח החיבור מ-GOLD FLOW (מסמכים ← חשבשבת ← מפתח חדש לשרת)"
  $hex = ($raw.Trim().ToLower() -replace '^nhs[_\-=]?', '')
  if ($hex -match '^[0-9a-f]{48}$') { break }
  Write-Host "זה לא מפתח של GOLD FLOW (nhs_ ואחריו 48 תווים). נסה שוב." -ForegroundColor Red
}
Set-Content -LiteralPath $config -Value ('{ "token": "nhs_' + $hex + '" }') -Encoding UTF8
& icacls $config /inheritance:r /grant:r "*S-1-5-32-544:F" "*S-1-5-18:F" | Out-Null
Write-Host "המפתח נשמר" -ForegroundColor Green
}

# 4. המשימה המתוזמנת: פעם בשעה כגיבוי (תעודה שהונפקה — hash-query מפעיל מיד), בשם המשתמש הזה בלי סיסמה (S4U), בלי חלון
$action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$(Join-Path $Dir 'run.ps1')`""
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Hours 1) -RepetitionDuration (New-TimeSpan -Days 3650)
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType S4U -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 9) -StartWhenAvailable
Register-ScheduledTask -TaskName "GOLD FLOW hash-sync" -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
Write-Host "משימה מתוזמנת: GOLD FLOW hash-sync, פעם בשעה ומיד כשהונפקה תעודה" -ForegroundColor Green

# 5. ריצה ראשונה
Start-ScheduledTask -TaskName "GOLD FLOW hash-sync"
Start-Sleep -Seconds 30
$log = Join-Path $Dir "hash-sync.log"
if (Test-Path $log) { Get-Content -LiteralPath $log -Tail 8 -Encoding UTF8 } else { Write-Host "עוד אין יומן — הריצה הבאה בעוד כמה דקות" }
Write-Host "סיום. ב-GOLD FLOW (מסמכים ← חשבשבת) השרת יופיע כמחובר, במצב בדיקה." -ForegroundColor Cyan
Read-Host "Enter לסגירה" | Out-Null
