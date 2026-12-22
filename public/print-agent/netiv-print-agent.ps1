<#
  נתיב · סוכן הדפסה
  ==================
  רץ ברקע על מחשב במפעל. מושך עבודות הדפסה מהאתר בענן ושולח אותן למדפסות ברשת המקומית.

  מה הוא עושה:
    1. שואל את האתר אם יש עבודה (POST /api/print-agent/jobs). כמה לחכות בין פנייה לפנייה — האתר אומר (wait):
       2 שניות אחרי הדפסה, 5 בשעות העבודה, דקה בלילה ובשבת.
    2. עבודה מוכנה מודפסת:
         ql-raster / raw  → שליחה גולמית ל־IP:9100 של המדפסת (מדבקות Brother QL ועוד)
         png-pages        → עמודי A4 דרך הדרייבר של מדפסת שמותקנת ב־Windows (HP, Lexmark...)
         fax              → פקס (1.4.0, mode "pcl" — ברירת המחדל): ה־PDF הופך לתמונות עמוד (Windows.Data.Pdf), הסוכן ממיר
                            אותן ל־PCL 5 (raster שחור־לבן, GoldFax.Pcl), ומוסיף @PJL LFAX ו־ENTER LANGUAGE=PCL. 15.11: דרך הדרייבר
                            יצא PCL XL, והמדפסת הדפיסה עמוד במקום לשלוח פקס — PCL XL לא תומך בפקס.
                            mode "ps" (1.5.0): אותו raster כ־PostScript (imagemask) עם ENTER LANGUAGE=POSTSCRIPT.
                            mode "driver" (1.3.0): מודפס דרך הדרייבר של המדפסת
                            לקובץ (השפה של המדפסת עצמה, כמו כל הדפסה רגילה), מתווספת שורת הפקס של Lexmark (@PJL LFAX),
                            ונשלח גולמי לפורט 9100. פלט שאינו עבודת PJL של הדרייבר — לא נשלח בכלל (15.11: PDF גולמי הודפס
                            כג'יבריש). dryRun — הקבצים נשמרים בתיקיית הסוכן ושום דבר לא נשלח
                            1.6.0 (15.11, אחרי בדיקה): הפקס עבר רק דרך הדרייבר "Lexmark Universal Fax" (PostScript של
                            Lexmark, אותו פורט כמו משרד ב). הדרייבר כותב בעצמו @PJL LFAX עם המספר מההעדפות שלו —
                            הסוכן מחליף רק את המספר (Set-FaxPjl). דרייבר PCL XL — לא נשלח בכלל. ה־PostScript שהסוכן בונה
                            (mode "ps") פירק את העבודה במדפסת למאות פקסים שנכשלו והדפיס דף שגיאה לכל אחד — לא להשתמש בו
         fax-probe        → בדיקת המדפסת לפקס: קורא דפים מדף הניהול שלה ומחזיר אותם לאתר (כדי ללמוד איך מזהים שהפקס עבר)
    3. מדווח לאתר הודפס / נכשל (POST /api/print-agent/result).
    4. כל דקה מדווח שהוא חי ואילו מדפסות הוא רואה (POST /api/print-agent/hello).
       אם האתר מודיע על גרסה חדשה (latest) — מוריד את הסוכן החדש, בודק אותו (תחביר, שורת גרסה מלאה, סוף הקובץ), שומר את הנוכחי
       כ־netiv-print-agent.prev.ps1, מחליף, ויוצא: המשימה המתוזמנת מפעילה את החדש (1.7.0).
       החדש לא שלח hello תוך 2 דקות, או עלה 3 פעמים ב־15 דקות בלי hello — חוזר ל־prev, מדווח לאתר (event), ולא מנסה שוב את אותה
       גרסה 6 שעות (ביקורת 10.12.2026 #7).
    5. עותק אחד בלבד (Global\NetivPrintAgent). המשימה המתוזמנת מפעילה אותו בכניסה ל־Windows וכל 5 דקות (עותק שני יוצא מיד),
       כך שסוכן שנפל קם לבד. מפתח שבוטל (401) — לא נעצרים: מחכים ובודקים שוב (ביקורת #6).
    6. עבודה שהודפסה נזכרת מקומית (done-jobs.json, 24 שעות): אם אותה עבודה חוזרת (התוצאה לא הגיעה לאתר) — שולחים שוב את התוצאה
       ולא מדפיסים שוב. בזמן הדפסה ארוכה — progress כל דקה, כדי שהעבודה לא תחזור לתור (ביקורת #17).
       מדפסות Windows נלקחות מ־Get-Printer. מדפסות רשת נמצאות בסריקה של הרשת המקומית (פורט 9100),
       פעם ב־10 דקות, והדגם נקרא מדף האינטרנט של המדפסת.

  הגדרות: config.json באותה תיקייה: { "server": "https://gold-mes.vercel.app", "token": "npa_..." }
  יומן: agent.log באותה תיקייה (נשמרים 2MB אחרונים).
  הסוכן רק פונה החוצה לאתר. לא פותחים פורטים בראוטר.
#>
param(
  [string]$Dir = $PSScriptRoot,
  [switch]$Once  # להרצה ידנית: סבב אחד ויציאה
)

$ErrorActionPreference = "Stop"
# שגיאה לפני שהיומן מוכן (למשל קובץ הגדרות חסר) נרשמת ב־%TEMP%\netiv-agent-startup.log
trap {
  Add-Content -Path (Join-Path $env:TEMP "netiv-agent-startup.log") -Value ("{0}  {1}  @ {2}" -f (Get-Date -Format "yyyy-MM-dd HH:mm:ss"), $_, $_.InvocationInfo.PositionMessage) -Encoding UTF8
  break
}
$Version = "1.7.0"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
Add-Type -AssemblyName System.Drawing

$ConfigPath = Join-Path $Dir "config.json"
$LogPath = Join-Path $Dir "agent.log"

function Write-Log([string]$Message) {
  $line = "{0}  {1}" -f (Get-Date -Format "yyyy-MM-dd HH:mm:ss"), $Message
  Add-Content -Path $LogPath -Value $line -Encoding UTF8
  if ((Get-Item $LogPath).Length -gt 2MB) {
    $tail = Get-Content $LogPath -Tail 2000 -Encoding UTF8
    Set-Content -Path $LogPath -Value $tail -Encoding UTF8
  }
}

if (-not (Test-Path $ConfigPath)) { throw "חסר $ConfigPath. מריצים קודם את install.cmd" }
$Config = Get-Content $ConfigPath -Raw -Encoding UTF8 | ConvertFrom-Json
$Server = ($Config.server).TrimEnd("/")
$Headers = @{ Authorization = "Bearer $($Config.token)" }

function Invoke-Agent([string]$Action, $Body) {
  $json = if ($Body) { $Body | ConvertTo-Json -Depth 6 -Compress } else { "{}" }
  $bytes = [Text.Encoding]::UTF8.GetBytes($json)
  return Invoke-RestMethod -Method Post -Uri "$Server/api/print-agent/$Action" -Headers $Headers `
    -ContentType "application/json; charset=utf-8" -Body $bytes -TimeoutSec 60
}

# ---------- עותק אחד, ומשימה שמרימה אותו (ביקורת 10.12 #6) ----------

$TaskName = "Netiv Print Agent"
$AgentFile = Join-Path $Dir "netiv-print-agent.ps1"
$PrevFile = Join-Path $Dir "netiv-print-agent.prev.ps1"
$StatePath = Join-Path $Dir "update-state.json"
$DonePath = Join-Path $Dir "done-jobs.json"

function Read-JsonFile([string]$Path) {
  try {
    if (Test-Path -LiteralPath $Path) { return (Get-Content -LiteralPath $Path -Raw -Encoding UTF8 | ConvertFrom-Json) }
  } catch { Write-Log "לא נקרא $Path`: $($_.Exception.Message)" }
  return $null
}

function Write-JsonFile([string]$Path, $Value) {
  [IO.File]::WriteAllText($Path, ($Value | ConvertTo-Json -Depth 6), (New-Object Text.UTF8Encoding $false))
}

# המשימה רצה בכניסה ל־Windows וגם כל 5 דקות, ולא מפעילה עותק שני (IgnoreNew). התקנה ישנה (רק AtLogOn): מוסיפים את החזרה פעם אחת,
# כי מעכשיו הסוכן יוצא אחרי עדכון והמשימה מפעילה את החדש. לא הצליח (הרשאות) — נשאר כמו קודם, והעדכון מפעיל את החדש בעצמו
function Repair-AgentTask {
  if ($Once -or -not (Get-Command Get-ScheduledTask -ErrorAction SilentlyContinue)) { return $false }
  try {
    $task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    if (-not $task) { return $false }
    $repeats = @($task.Triggers | Where-Object { $_.Repetition -and $_.Repetition.Interval }).Count -gt 0
    if ($repeats -and [string]$task.Settings.MultipleInstances -eq "IgnoreNew") { return $true }
    $triggers = @($task.Triggers | Where-Object { $_ })
    if (-not $repeats) {
      $triggers += New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 5) -RepetitionDuration (New-TimeSpan -Days 3650)
    }
    $settings = $task.Settings
    $settings.MultipleInstances = "IgnoreNew"
    Set-ScheduledTask -TaskName $TaskName -Trigger $triggers -Settings $settings -ErrorAction Stop | Out-Null
    Write-Log "המשימה המתוזמנת עודכנה: גם כל 5 דקות, ובלי עותק שני"
    return $true
  } catch {
    Write-Log "המשימה המתוזמנת לא עודכנה: $($_.Exception.Message)"
    return $false
  }
}

# הפעלה מחדש אחרי עדכון או חזרה לגרסה קודמת: התהליך הזה יוצא, ואחרי 3 שניות המשימה מפעילה את הקובץ מחדש — כעבודה של המשימה,
# לא כתהליך צדדי שהמשימה לא רואה. אין משימה (הרצה ידנית) — מפעילים את הקובץ ישירות, כמו עד 1.6.1
function Restart-Agent {
  try { $script:Mutex.ReleaseMutex() } catch {}
  $ps = "powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$AgentFile`""
  if (Get-Command Get-ScheduledTask -ErrorAction SilentlyContinue) {
    if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) { $ps = "schtasks.exe /run /tn `"$TaskName`"" }
  }
  # לא הצליח — המשימה מפעילה אותו בתוך 5 דקות (החזרה שלה), גם בלי זה
  try { Start-Process cmd.exe -WindowStyle Hidden -ArgumentList "/c ping -n 4 127.0.0.1 >nul & $ps >nul 2>&1" } catch { Write-Log "הפעלה מחדש: $($_.Exception.Message)" }
}

# ---------- עדכון בטוח: בדיקה לפני, וחזרה לגרסה הקודמת אם החדשה לא עלתה (ביקורת 10.12 #7) ----------

# "" = הקובץ שלם ותקין. אחרת — למה לא
function Test-AgentText([string]$Text, [string]$Want) {
  if (-not $Text) { return "הקובץ ריק" }
  $errors = $null
  [void][Management.Automation.Language.Parser]::ParseInput($Text, [ref]$null, [ref]$errors)
  if ($errors -and $errors.Count -gt 0) { return ("שגיאת תחביר בשורה {0}: {1}" -f $errors[0].Extent.StartLineNumber, $errors[0].Message) }
  $line = [regex]::Match($Text, '(?m)^\$Version = "([^"]+)"\s*$')
  if (-not $line.Success) { return "אין שורת גרסה מלאה" }
  if ($Want -and $line.Groups[1].Value -ne $Want) { return "הקובץ הוא גרסה $($line.Groups[1].Value) ולא $Want" }
  if ($Text -notmatch '(?m)^# --- end of netiv-print-agent\.ps1 ---\s*$') { return "הקובץ לא שלם (אין שורת הסיום)" }
  return ""
}

function Get-TextVersion([string]$Text) {
  $m = [regex]::Match([string]$Text, '(?m)^\$Version = "([^"]+)"')
  if ($m.Success) { return $m.Groups[1].Value } else { return "" }
}

# גרסה שהסוכן חזר ממנה לא מותקנת שוב 6 שעות (אולי זה המחשב ולא הגרסה): אחר כך מנסים שוב
function Test-HeldVersion([string]$Latest) {
  $state = Read-JsonFile $StatePath
  if (-not $state -or -not $state.held -or [string]$state.held.version -ne $Latest) { return $false }
  try { return [DateTime]::Parse([string]$state.held.until, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::RoundtripKind) -gt (Get-Date) } catch { return $false }
}

function Send-AgentEvent($Body) {
  try { Invoke-Agent "event" $Body | Out-Null; return $true } catch { Write-Log "הדיווח לאתר נכשל: $($_.Exception.Message)"; return $false }
}

# חזרה לגרסה הקודמת: prev נכנס במקום הקובץ, האתר מקבל event, והגרסה הזו מוחזקת 6 שעות. אין prev — רק רושמים
function Undo-AgentUpdate([string]$Why) {
  if (-not (Test-Path -LiteralPath $PrevFile)) { Write-Log "הגרסה $Version לא עלתה ($Why), ואין גרסה קודמת לחזור אליה"; return $false }
  $prevText = Get-Content -LiteralPath $PrevFile -Raw -Encoding UTF8
  $prevVersion = Get-TextVersion $prevText
  Copy-Item -LiteralPath $PrevFile -Destination $AgentFile -Force
  Write-JsonFile $StatePath @{ held = @{ version = $Version; until = (Get-Date).AddHours(6).ToString("o"); why = $Why; back = $prevVersion } }
  Write-Log "חזרה לגרסה $prevVersion`: הגרסה $Version לא עלתה ($Why)"
  [void](Send-AgentEvent @{ kind = "agent-update-rollback"; computer = $env:COMPUTERNAME; from = $Version; to = $prevVersion; why = $Why })
  return $true
}

# בכל עלייה: גרסה שהותקנה עכשיו ועוד לא שלחה hello סופרת עליות. העלייה השלישית תוך 15 דקות = שתי יציאות מהירות — חוזרים
function Invoke-UpdateGuard {
  $state = Read-JsonFile $StatePath
  if (-not $state -or [string]$state.to -ne $Version -or $state.confirmed) { return }
  $now = Get-Date
  $starts = @(@($state.starts) | Where-Object { $_ } | ForEach-Object {
      try { [DateTime]::Parse([string]$_, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::RoundtripKind) } catch { $null }
    } | Where-Object { $_ -and ($now - $_).TotalMinutes -lt 15 })
  if ($starts.Count -ge 2) {
    if (Undo-AgentUpdate "עלה 3 פעמים תוך 15 דקות בלי hello") { Restart-Agent; exit 0 }
    return
  }
  $all = @($starts | ForEach-Object { $_.ToString("o") }) + @($now.ToString("o"))
  Write-JsonFile $StatePath @{ from = [string]$state.from; to = $Version; at = [string]$state.at; starts = $all }
  $script:UpdateWatch = $now
}

# hello הצליח בגרסה החדשה: העדכון נשאר. prev נשמר לעדכון הבא
function Confirm-AgentUpdate {
  if (-not $script:UpdateWatch) { return }
  $script:UpdateWatch = $null
  Remove-Item -LiteralPath $StatePath -Force -ErrorAction SilentlyContinue
  Write-Log "גרסה $Version עלתה ושלחה hello — העדכון נשאר"
}

$script:UpdateWatch = $null
$script:Mutex = New-Object Threading.Mutex($false, "Global\NetivPrintAgent")
$owned = $false
try { $owned = $script:Mutex.WaitOne(30000) } catch [Threading.AbandonedMutexException] { $owned = $true }
if (-not $owned -and -not $Once) { exit 0 }
if (-not $Once) {
  Invoke-UpdateGuard
  $script:TaskRepeats = Repair-AgentTask
}

# ---------- מציאת מדפסות ----------

$script:NetworkPrinters = @()
$script:LastScan = [DateTime]::MinValue

# כתובת ה־IP של מדפסת Windows (מהפורט שלה). אין — ""
function Get-PrinterIp([string]$PrinterName) {
  try {
    $printer = Get-Printer -Name $PrinterName -ErrorAction Stop
    $port = Get-PrinterPort -Name $printer.PortName -ErrorAction SilentlyContinue
    if ($port -and $port.PrinterHostAddress) { return [string]$port.PrinterHostAddress }
    if ($printer.PortName -match "(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})") { return $Matches[1] }
  } catch {}
  return ""
}

function Get-WindowsPrinters {
  # מדפסות אמיתיות בלבד: בלי OneNote, תורי פקס של Windows, PDF ו־XPS (תור הפקס לא מופיע לעובדים כמדפסת)
  # 1.6.1: חוץ מתור הפקס של Lexmark ("Lexmark Universal Fax") — הפקס למסעדה יוצא דרכו (15.11). האתר נותן עבודת win:
  # רק לסוכן שמדווח על התור, ובלעדיו הפקס נשאר בתור. מסומן faxQueue — לא מדפסת לשילוט
  Get-Printer | Where-Object { $_.Name -notmatch "OneNote|PDF|XPS" -and ($_.Name -notmatch "Fax" -or $_.Name -eq "Lexmark Universal Fax") } | ForEach-Object {
    $model = ($_.DriverName -replace "\s+(Class Driver|PCL ?\d*|PS|Series)\b", "" -replace "\s+", " ").Trim()
    # שם כמו ET0021B719BD7E-2 לא אומר כלום לעובד: מציגים את הדגם
    $name = if ($_.Name -match "\(|\s") { $_.Name } else { "$model ($($_.Name))" }
    $row = @{ target = "win:$($_.Name)"; name = $name; model = $model; kind = "windows" }
    # 1.2.0: מדפסת Lexmark עם פקס (MX — רב־תכליתית) — האתר יודע שאפשר לשלוח דרכה פקס, ובאיזו כתובת
    $ip = Get-PrinterIp $_.Name
    if ($ip) { $row.ip = $ip }
    if ("$($_.DriverName) $($_.Name)" -match "Lexmark.*\bMX\d|\bMX\d{3}") { $row.fax = $true }
    if ($_.Name -eq "Lexmark Universal Fax") { $row.faxQueue = $true; $row.name = "Lexmark Universal Fax (פקס למסעדה — לא לשילוט)" }
    $row
  }
}

function Get-LocalSubnet {
  $ip = Get-NetIPAddress -AddressFamily IPv4 | Where-Object {
    $_.IPAddress -notmatch "^(127|169\.254)\." -and $_.PrefixLength -ge 16 -and $_.PrefixLength -le 30
  } | Sort-Object InterfaceMetric | Select-Object -First 1
  if (-not $ip) { return $null }
  $parts = $ip.IPAddress.Split(".")
  return "$($parts[0]).$($parts[1]).$($parts[2])"
}

function Find-NetworkPrinters {
  $subnet = Get-LocalSubnet
  if (-not $subnet) { return @() }
  $probes = @{}
  foreach ($n in 1..254) {
    $ip = "$subnet.$n"
    $client = New-Object Net.Sockets.TcpClient
    $probes[$ip] = @($client, $client.ConnectAsync($ip, 9100))
  }
  Start-Sleep -Milliseconds 1500
  $found = @()
  foreach ($ip in $probes.Keys) {
    $client, $task = $probes[$ip]
    $open = $task.Status -eq "RanToCompletion" -and $client.Connected
    $client.Dispose()
    if (-not $open) { continue }
    $model = ""
    try {
      $page = Invoke-WebRequest "http://$ip/" -UseBasicParsing -TimeoutSec 3
      if ($page.Content -match "<title>([^<]+)</title>") { $model = ($Matches[1] -replace "&nbsp;", " " -replace "\s+", " ").Trim() }
    } catch {}
    # כותרות של דפי ניהול: "Remote UI: Login: LBP211/212: LBP211/212", "EpsonNet Config Rev.2.1b"
    $model = ($model -replace [regex]::Escape($ip), "" -replace "Remote UI|Login|Config Rev\.?[\d.]+\w*|Web Image Monitor|Top Page", "")
    $parts = @($model -split "[:|]" | ForEach-Object { $_.Trim(" -") } | Where-Object { $_ } | Select-Object -Unique)
    $model = ($parts -join " ").Trim()
    if ($model -match "^EpsonNet") { $model = "Epson" }
    $name = if ($model) { "$model · $ip" } else { "מדפסת רשת · $ip" }
    $found += @{ target = $ip; name = $name; model = $model; kind = "network" }
  }
  return $found
}

function Send-Hello {
  if (((Get-Date) - $script:LastScan).TotalMinutes -ge 10) {
    $script:NetworkPrinters = @(Find-NetworkPrinters)
    $script:LastScan = Get-Date
    Write-Log ("סריקת רשת: {0} מדפסות על פורט 9100" -f $script:NetworkPrinters.Count)
  }
  $printers = @(Get-WindowsPrinters) + $script:NetworkPrinters
  $reply = Invoke-Agent "hello" @{ computer = $env:COMPUTERNAME; version = $Version; printers = $printers }
  if ($reply.added -gt 0) { Write-Log "נוספו $($reply.added) מדפסות לאתר" }
  if ($reply.latest -and $reply.latest -ne $Version -and -not $Once) { Update-Agent ([string]$reply.latest) }
}

# ---------- עדכון עצמי ----------

function Update-Agent([string]$Latest) {
  if (Test-HeldVersion $Latest) { return }
  $temp = Join-Path $Dir "netiv-print-agent.new.ps1"
  try {
    Invoke-WebRequest "$Server/print-agent/netiv-print-agent.ps1" -UseBasicParsing -OutFile $temp -TimeoutSec 60
    # רק קובץ שלם ותקין של הגרסה שהאתר הודיע עליה מחליף את הסוכן: תחביר, שורת גרסה מלאה, שורת הסיום
    $content = Get-Content $temp -Raw -Encoding UTF8
    $bad = Test-AgentText $content $Latest
    if ($bad) { throw "הקובץ שהורד לא הותקן: $bad" }
    Copy-Item -LiteralPath $AgentFile -Destination $PrevFile -Force
    Write-JsonFile $StatePath @{ from = $Version; to = $Latest; at = (Get-Date).ToString("o"); starts = @() }
    Copy-Item $temp $AgentFile -Force
    Remove-Item $temp -Force -ErrorAction SilentlyContinue
    Write-Log "עודכן לגרסה $Latest (הקודמת נשמרה כ־prev). מפעיל מחדש"
    Restart-Agent
    exit 0
  } catch {
    Remove-Item $temp -Force -ErrorAction SilentlyContinue
    Write-Log "עדכון לגרסה $Latest נכשל: $($_.Exception.Message)"
  }
}

# ---------- הדפסה ----------

function Send-Raw([string]$Target, [byte[]]$Bytes, [int]$Copies) {
  $hostName, $port = $Target.Split(":")
  if (-not $port) { $port = 9100 }
  for ($c = 0; $c -lt [Math]::Max(1, $Copies); $c++) {
    $client = New-Object Net.Sockets.TcpClient
    try {
      $connected = $false
      try { $connected = $client.ConnectAsync($hostName, [int]$port).Wait(10000) } catch { $connected = $false }
      if (-not $connected -or -not $client.Connected) {
        throw "אין חיבור למדפסת $hostName (כבויה, לא מחוברת לרשת, או שהכתובת השתנתה)"
      }
      # מדפסת שקיבלה חיבור ונתקעה לא מקפיאה את הסוכן: כתיבה שלא נגמרת תוך 30 שניות נכשלת (ביקורת #16)
      $client.SendTimeout = 30000
      $client.ReceiveTimeout = 30000
      $stream = $client.GetStream()
      $stream.WriteTimeout = 30000
      $stream.Write($Bytes, 0, $Bytes.Length)
      $stream.Flush()
      Start-Sleep -Milliseconds 300
    } finally {
      $client.Dispose()
    }
  }
}

function Print-Pages([string]$PrinterName, $Pages, [int]$Copies, [string]$Title, [string]$ToFile = "") {
  $images = @($Pages | ForEach-Object { [Drawing.Image]::FromStream((New-Object IO.MemoryStream (, [Convert]::FromBase64String($_)))) })
  try {
    $doc = New-Object Drawing.Printing.PrintDocument
    $doc.PrinterSettings.PrinterName = $PrinterName
    if (-not $doc.PrinterSettings.IsValid) { throw "המדפסת '$PrinterName' לא מותקנת במחשב הזה" }
    $doc.DocumentName = $Title
    $doc.PrinterSettings.Copies = [Math]::Max(1, $Copies)
    $doc.OriginAtMargins = $false
    # בלי חלון "מדפיס..." על המסך: הסוכן רץ ברקע
    $doc.PrintController = New-Object Drawing.Printing.StandardPrintController
    if ($ToFile) {
      # פקס: הפלט של הדרייבר נכתב לקובץ במקום למדפסת — אליו מוסיפים את שורת הפקס
      $doc.PrinterSettings.PrintToFile = $true
      $doc.PrinterSettings.PrintFileName = $ToFile
    } elseif ($PrinterName -match "Print to PDF") {
      # מדפסת PDF של Windows שואלת שם קובץ בחלון. כאן שומרים לתיקיית הסוכן.
      $doc.PrinterSettings.PrintToFile = $true
      $doc.PrinterSettings.PrintFileName = Join-Path $Dir ("print-{0}.pdf" -f (Get-Date -Format "yyyyMMdd-HHmmss"))
    }
    $script:pageIndex = 0
    $doc.add_PrintPage({
      param($sender, $e)
      $img = $images[$script:pageIndex]
      # התמונה היא דף A4 מלא. מציירים אותה על כל הדף הפיזי, בתיקון השוליים שהמדפסת לא מדפיסה בהם.
      $e.Graphics.InterpolationMode = [Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
      $w = $e.PageBounds.Width; $h = $e.PageBounds.Height
      $x = -$e.PageSettings.HardMarginX; $y = -$e.PageSettings.HardMarginY
      $e.Graphics.DrawImage($img, [single]$x, [single]$y, [single]$w, [single]$h)
      $script:pageIndex++
      $e.HasMorePages = $script:pageIndex -lt $images.Count
    })
    $doc.Print()
  } finally {
    $images | ForEach-Object { $_.Dispose() }
  }
}

# ---------- פקס (1.2.0) ----------

# המדפסת לפקס: כתובת IP ישירה, או מדפסת Windows שה־IP שלה נלקח מהפורט
function Resolve-FaxIp([string]$Target) {
  if ($Target -match "^(\d{1,3}\.){3}\d{1,3}(:\d+)?$") { return $Target }
  $ip = Get-PrinterIp ($Target -replace "^win:", "")
  if (-not $ip) { throw "לא נמצאה כתובת IP למדפסת $Target (הפקס נשלח לפורט 9100 שלה)" }
  return $ip
}

# PDF → תמונות עמוד PNG, דרך רכיב ה־PDF של Windows (Windows.Data.Pdf) — בלי תוכנה נוספת
function Convert-PdfToPngs([byte[]]$Pdf) {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
  $null = [Windows.Data.Pdf.PdfDocument, Windows.Data.Pdf, ContentType = WindowsRuntime]
  $null = [Windows.Data.Pdf.PdfPageRenderOptions, Windows.Data.Pdf, ContentType = WindowsRuntime]
  $null = [Windows.Storage.Streams.InMemoryRandomAccessStream, Windows.Storage.Streams, ContentType = WindowsRuntime]
  $methods = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq "AsTask" -and $_.GetParameters().Count -eq 1 }
  $asTaskOf = $methods | Where-Object { $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' } | Select-Object -First 1
  $asTaskAction = $methods | Where-Object { $_.GetParameters()[0].ParameterType.Name -eq "IAsyncAction" } | Select-Object -First 1
  $path = Join-Path $Dir ("fax-{0}.pdf" -f (Get-Date -Format "yyyyMMdd-HHmmss"))
  [IO.File]::WriteAllBytes($path, $Pdf)
  try {
    $task = $asTaskOf.MakeGenericMethod([Windows.Storage.StorageFile]).Invoke($null, @([Windows.Storage.StorageFile]::GetFileFromPathAsync($path)))
    if (-not $task.Wait(30000)) { throw "קריאת ה־PDF לא הסתיימה" }
    $file = $task.Result
    $task = $asTaskOf.MakeGenericMethod([Windows.Data.Pdf.PdfDocument]).Invoke($null, @([Windows.Data.Pdf.PdfDocument]::LoadFromFileAsync($file)))
    if (-not $task.Wait(30000)) { throw "פתיחת ה־PDF לא הסתיימה" }
    $pdfDoc = $task.Result
    $pages = New-Object System.Collections.ArrayList
    for ($i = 0; $i -lt $pdfDoc.PageCount; $i++) {
      $page = $pdfDoc.GetPage([uint32]$i)
      $stream = New-Object Windows.Storage.Streams.InMemoryRandomAccessStream
      $options = New-Object Windows.Data.Pdf.PdfPageRenderOptions
      # A4 ב־200 DPI — מספיק לפקס (פקס רגיל הוא 200x100 עד 200x200)
      $options.DestinationWidth = [uint32]1654
      $options.DestinationHeight = [uint32]2339
      $render = $asTaskAction.Invoke($null, @($page.RenderToStreamAsync($stream, $options)))
      if (-not $render.Wait(30000)) { throw "ציור עמוד $($i + 1) לא הסתיים" }
      $net = [System.IO.WindowsRuntimeStreamExtensions]::AsStreamForRead($stream.GetInputStreamAt(0))
      $ms = New-Object IO.MemoryStream
      $net.CopyTo($ms)
      [void]$pages.Add([Convert]::ToBase64String($ms.ToArray()))
      $ms.Dispose(); $net.Dispose(); $stream.Dispose(); $page.Dispose()
    }
    if ($pages.Count -eq 0) { throw "ב־PDF אין עמודים" }
    return ,$pages.ToArray()
  } finally {
    Remove-Item $path -Force -ErrorAction SilentlyContinue
  }
}

# PNG → PCL 5: raster שחור־לבן ב־200 DPI, דחיסה 2 (PackBits). C# כי לולאה על 3.8 מיליון פיקסלים ב־PowerShell איטית מדי.
# מקומפל רק בעבודת פקס (Add-Type), כך ששגיאה כאן לא נוגעת בשאר ההדפסות. נבדק ב־GitHub (print-agent-check) על Windows.
$FaxPclSource = @'
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

namespace GoldFax {
  public static class Pcl {
    const string Esc = "\u001b";

    static void Put(Stream s, string text) {
      byte[] b = Encoding.ASCII.GetBytes(text);
      s.Write(b, 0, b.Length);
    }

    // TIFF PackBits — מצב דחיסה 2 של PCL
    public static byte[] PackBits(byte[] d) {
      MemoryStream o = new MemoryStream();
      int i = 0, n = d.Length;
      while (i < n) {
        int run = 1;
        while (i + run < n && run < 128 && d[i + run] == d[i]) run++;
        if (run >= 2) {
          o.WriteByte((byte)(257 - run));
          o.WriteByte(d[i]);
          i += run;
          continue;
        }
        int start = i, lit = 0;
        while (i < n && lit < 128) {
          if (i + 1 < n && d[i] == d[i + 1]) break;
          i++;
          lit++;
        }
        if (lit == 0) { i++; lit = 1; }
        o.WriteByte((byte)(lit - 1));
        o.Write(d, start, lit);
      }
      return o.ToArray();
    }

    // עמוד PNG → שורות של ביטים (1 = שחור), ברוחב ובגובה של התמונה
    static byte[][] Bits(byte[] png, int threshold, out int w, out int h) {
      using (Bitmap src = new Bitmap(new MemoryStream(png)))
      using (Bitmap bmp = new Bitmap(src.Width, src.Height, PixelFormat.Format32bppArgb)) {
        using (Graphics g = Graphics.FromImage(bmp)) {
          g.Clear(Color.White);
          g.DrawImage(src, 0, 0, src.Width, src.Height);
        }
        w = bmp.Width;
        h = bmp.Height;
        int rowBytes = (w + 7) / 8;
        BitmapData data = bmp.LockBits(new Rectangle(0, 0, w, h), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
        byte[] px = new byte[data.Stride * h];
        Marshal.Copy(data.Scan0, px, 0, px.Length);
        int stride = data.Stride;
        bmp.UnlockBits(data);
        byte[][] rows = new byte[h][];
        for (int y = 0; y < h; y++) {
          byte[] row = new byte[rowBytes];
          int o = y * stride;
          for (int x = 0; x < w; x++) {
            int k = o + x * 4;
            int lum = (px[k + 2] * 299 + px[k + 1] * 587 + px[k] * 114) / 1000;
            if (lum < threshold) row[x >> 3] |= (byte)(0x80 >> (x & 7));
          }
          rows[y] = row;
        }
        return rows;
      }
    }

    // עמודים (PNG) → עבודת PCL 5 שלמה, A4, 200 DPI. threshold: בהירות שמתחתיה הנקודה שחורה (0–255)
    public static byte[] FromPngs(byte[][] pngs, int threshold) {
      MemoryStream ms = new MemoryStream();
      Put(ms, Esc + "E" + Esc + "&l26A" + Esc + "&l0O" + Esc + "&l0L" + Esc + "*t200R");
      foreach (byte[] png in pngs) {
        int w, h;
        byte[][] rows = Bits(png, threshold, out w, out h);
        Put(ms, Esc + "*p0x0Y" + Esc + "*r" + w + "S" + Esc + "*r" + h + "T" + Esc + "*r1A" + Esc + "*b2M");
        foreach (byte[] row in rows) {
          byte[] packed = PackBits(row);
          Put(ms, Esc + "*b" + packed.Length + "W");
          ms.Write(packed, 0, packed.Length);
        }
        Put(ms, Esc + "*rB\f");
      }
      Put(ms, Esc + "E");
      return ms.ToArray();
    }

    // עמודים (PNG) → PostScript: כל עמוד imagemask על כל דף A4, הנתונים ב־RunLengthDecode (= PackBits), סוף נתונים 128.
    // לפי מדריך הפקס של Lexmark ל־MX410, פקס מהמחשב עובד עם דרייבר PostScript — זו השפה שבה הוא מעצב פקס
    public static byte[] FromPngsPs(byte[][] pngs, int threshold) {
      MemoryStream ms = new MemoryStream();
      Put(ms, "%!PS-Adobe-3.0\n%%Creator: GOLD FLOW\n%%Pages: " + pngs.Length + "\n%%EndComments\n");
      int page = 0;
      foreach (byte[] png in pngs) {
        page++;
        int w, h;
        byte[][] rows = Bits(png, threshold, out w, out h);
        Put(ms, "%%Page: " + page + " " + page + "\n<< /PageSize [595 842] >> setpagedevice\ngsave\n0 0 translate 595 842 scale\n");
        Put(ms, w + " " + h + " true [" + w + " 0 0 -" + h + " 0 " + h + "] currentfile /RunLengthDecode filter imagemask\n");
        foreach (byte[] row in rows) {
          byte[] packed = PackBits(row);
          ms.Write(packed, 0, packed.Length);
        }
        ms.WriteByte(128);
        Put(ms, "\ngrestore\nshowpage\n");
      }
      Put(ms, "%%EOF\n");
      return ms.ToArray();
    }
  }
}
'@

function Use-FaxPcl {
  if (-not ("GoldFax.Pcl" -as [type])) {
    Add-Type -TypeDefinition $FaxPclSource -ReferencedAssemblies System.Drawing
  }
}

# הזרם לפקס במצב pcl: UEL, PJL (שורת הפקס), ENTER LANGUAGE=PCL, ה־PCL, ושוב UEL
function Build-PclFax($Pages, $Lines, [string]$Mode = "pcl") {
  Use-FaxPcl
  $pngs = New-Object 'byte[][]' $Pages.Count
  for ($i = 0; $i -lt $Pages.Count; $i++) { $pngs[$i] = [Convert]::FromBase64String($Pages[$i]) }
  # ps (1.5.0): PostScript — השפה שבה מדריך הפקס של MX410 אומר שפקס מהמחשב עובד
  if ($Mode -eq "ps") { $pcl = [GoldFax.Pcl]::FromPngsPs($pngs, 160); $language = "POSTSCRIPT" } else { $pcl = [GoldFax.Pcl]::FromPngs($pngs, 160); $language = "PCL" }
  $uel = "$([char]27)%-12345X"
  $head = [Text.Encoding]::ASCII.GetBytes("$uel@PJL`r`n" + (($Lines | ForEach-Object { "$_`r`n" }) -join "") + "@PJL ENTER LANGUAGE=$language`r`n")
  $tail = [Text.Encoding]::ASCII.GetBytes("$uel@PJL EOJ`r`n$uel")
  $out = New-Object IO.MemoryStream
  $out.Write($head, 0, $head.Length)
  $out.Write($pcl, 0, $pcl.Length)
  $out.Write($tail, 0, $tail.Length)
  return ,$out.ToArray()
}

# mode driver (1.6.0): ההדפסה דרך דרייבר הפקס רצה בצד, עם זמן מוגבל. אם הדרייבר פותח חלון ("Send Fax" — כשמסומן
# "Always display settings prior to faxing" בהעדפות של Lexmark Universal Fax), הסוכן לא נתקע: אחרי 90 שניות הפקס נכשל
# עם הסבר, ושאר ההדפסות במפעל ממשיכות.
# 1.7.0: גם עמודי A4 (png-pages) עוברים כאן — דרייבר תקוע לא מקפיא את הסוכן ואת שאר ההדפסות במפעל (ביקורת #16). בזמן ההמתנה
# progress כל דקה, כדי שהעבודה לא תחזור לתור אחרי 3 דקות ותודפס שוב (ביקורת #17)
function Print-PagesTimed([string]$PrinterName, $Pages, [string]$Title, [string]$ToFile, [int]$Seconds = 90, [int]$Copies = 1) {
  $ps = [powershell]::Create()
  $body = ${function:Print-Pages}.ToString()
  $null = $ps.AddScript("param(`$n, `$p, `$c, `$t, `$f, `$d)`nAdd-Type -AssemblyName System.Drawing`n`$ErrorActionPreference = 'Stop'`n`$Dir = `$d`nfunction Print-Pages {`n$body`n}`nPrint-Pages `$n `$p `$c `$t `$f")
  $null = $ps.AddParameter("n", $PrinterName).AddParameter("p", $Pages).AddParameter("c", [Math]::Max(1, $Copies)).AddParameter("t", $Title).AddParameter("f", $ToFile).AddParameter("d", $Dir)
  $handle = $ps.BeginInvoke()
  $clock = [Diagnostics.Stopwatch]::StartNew()
  $lastProgress = 0
  $finished = $false
  while (-not $finished -and $clock.Elapsed.TotalSeconds -lt $Seconds) {
    $slice = [int][Math]::Max(1, [Math]::Min(15, $Seconds - $clock.Elapsed.TotalSeconds)) * 1000
    $finished = $handle.AsyncWaitHandle.WaitOne($slice)
    if (-not $finished -and $clock.Elapsed.TotalSeconds - $lastProgress -ge 60) { $lastProgress = $clock.Elapsed.TotalSeconds; Send-Progress }
  }
  if (-not $finished) {
    try { $null = $ps.BeginStop($null, $null) } catch {}
    if ($ToFile) { throw "הדרייבר '$PrinterName' לא סיים תוך $Seconds שניות — כנראה פתוח ב־gold-server חלון 'Send Fax'. מבטלים בהעדפות של המדפסת את 'Always display settings prior to faxing'" }
    throw "המדפסת '$PrinterName' לא סיימה לקבל את העבודה תוך $Seconds שניות (הדרייבר תקוע, או חלון פתוח במחשב). לבדוק את המדפסת ולהדפיס שוב מהמסך"
  }
  try {
    $null = $ps.EndInvoke($handle)
    if ($ps.Streams.Error.Count -gt 0) { throw $ps.Streams.Error[0].Exception }
  } finally {
    $ps.Dispose()
  }
}

# mode driver: שורת הפקס בפלט של הדרייבר.
# • דרייבר הפקס של Lexmark ("Lexmark Universal Fax", PostScript — הדרך שעבדה 15.11) כותב בעצמו @PJL LFAX PHONENUMBER="..."
#   עם המספר מההעדפות שלו (במשרד: 095550002). כאן מחליפים רק את המספר שבשורה הזו במספר של העבודה.
# • דרייבר בלי שורת פקס: שורות ה־PJL מההגדרות נכנסות לפני @PJL ENTER LANGUAGE (כמו ב־1.3.0).
# שמירה: בסוף צריכה להיות בדיוק שורת LFAX אחת, עם המספר של העבודה — אחרת לא שולחים.
function Set-FaxPjl([byte[]]$Raw, $Lines, [string]$Number) {
  $Number = $Number -replace "\D", ""
  if (-not $Number) { throw "חסר מספר לחיוג" }
  $head = [Text.Encoding]::ASCII.GetString($Raw, 0, [Math]::Min($Raw.Length, 16384))
  $enter = $head.IndexOf("@PJL ENTER LANGUAGE")
  if ($enter -lt 0) { throw "הפלט של הדרייבר לא מתחיל בפקודות PJL" }
  $lfax = $head.IndexOf("@PJL LFAX")
  $out = New-Object IO.MemoryStream
  if ($lfax -ge 0 -and $lfax -lt $enter) {
    $eol = $head.IndexOf("`n", $lfax)
    if ($eol -lt 0 -or $eol -gt $enter) { throw "שורת הפקס של הדרייבר לא שלמה" }
    $old = $head.Substring($lfax, $eol - $lfax).TrimEnd("`r")
    if ($old -notmatch 'PHONENUMBER="[^"]*"') { throw "בשורת הפקס של הדרייבר אין PHONENUMBER" }
    $new = [Text.Encoding]::ASCII.GetBytes(($old -replace 'PHONENUMBER="[^"]*"', ('PHONENUMBER="' + $Number + '"')))
    $out.Write($Raw, 0, $lfax)
    $out.Write($new, 0, $new.Length)
    $out.Write($Raw, $lfax + $old.Length, $Raw.Length - $lfax - $old.Length)
  } else {
    $use = @($Lines | Where-Object { $_ -match "^@PJL " })
    if ($use.Count -eq 0) { throw "חסרה שורת הפקס (@PJL LFAX)" }
    $insert = [Text.Encoding]::ASCII.GetBytes((($use | ForEach-Object { "$_`r`n" }) -join ""))
    $out.Write($Raw, 0, $enter)
    $out.Write($insert, 0, $insert.Length)
    $out.Write($Raw, $enter, $Raw.Length - $enter)
  }
  $bytes = $out.ToArray()
  $check = [Text.Encoding]::ASCII.GetString($bytes, 0, [Math]::Min($bytes.Length, 16384))
  $check = $check.Substring(0, $check.IndexOf("@PJL ENTER LANGUAGE"))
  $faxLines = @([regex]::Matches($check, "@PJL LFAX[^\r\n]*") | ForEach-Object { $_.Value })
  if ($faxLines.Count -ne 1) { throw "בפלט יש $($faxLines.Count) שורות פקס במקום אחת — לא נשלח" }
  if ($faxLines[0] -notmatch ('PHONENUMBER="' + $Number + '"')) { throw "המספר בשורת הפקס הוא לא המספר של העבודה — לא נשלח" }
  return ,$bytes
}

function Send-Fax($Job) {
  $doc = $Job.payload | ConvertFrom-Json
  if (-not $doc.pdf) { throw "עבודת פקס בלי PDF (גרסת אתר ישנה) — לא נשלח" }
  if ($Job.target -notmatch "^win:") { throw "פקס נשלח דרך מדפסת Windows (משרד ב) — היעד $($Job.target) אינו כזה" }
  $printer = $Job.target -replace "^win:", ""
  $ip = Resolve-FaxIp $Job.target
  $pages = Convert-PdfToPngs ([Convert]::FromBase64String($doc.pdf))
  $lines = @($doc.pjl | Where-Object { $_ -match "^@PJL " })
  if ($lines.Count -eq 0) { throw "חסרה שורת הפקס (@PJL LFAX)" }
  # 1.6.0: ה־PostScript של הסוכן פירק את העבודה במדפסת למאות פקסים שנכשלו + דף שגיאה לכל אחד (15.11). רק בבדיקה בלי שליחה
  if ($doc.mode -eq "ps" -and -not $doc.dryRun) { throw "צורת השליחה PostScript של הסוכן חסומה (15.11: מאות פקסים שנכשלו ודפי שגיאה). בוחרים 'דרך הדרייבר' ואת המדפסת Lexmark Universal Fax" }
  if ($doc.mode -ne "driver") {
    # ברירת המחדל: PCL 5 שהסוכן בונה — השפה שבה LFAX עובד (PCL XL של הדרייבר הודפס במקום פקס, 15.11)
    $bytes = Build-PclFax $pages $lines ([string]$doc.mode)
    $summary = "{0} עמודים · {1} · המדפסת {2} · {3} בתים" -f $pages.Count, $(if ($doc.mode -eq "ps") { "PostScript" } else { "PCL 5" }), $ip, $bytes.Length
    if ($doc.dryRun) {
      $faxFile = Join-Path $Dir ("fax-{0}-pcl.prn" -f (Get-Date -Format "yyyyMMdd-HHmmss"))
      [IO.File]::WriteAllBytes($faxFile, $bytes)
      $script:JobStatus = "dry_run"
      $script:JobDetail = "לא נשלח (בדיקה). $summary · נשמר: $faxFile"
      return
    }
    Send-Raw $ip $bytes 1
    $script:JobStatus = "sent_to_printer"
    $script:JobDetail = "נשלח למדפסת. $summary"
    return
  }
  # הדרייבר כותב לקובץ את מה שהיה שולח למדפסת
  $stamp = Get-Date -Format "yyyyMMdd-HHmmss"
  $driverFile = Join-Path $Dir "fax-$stamp-driver.prn"
  Print-PagesTimed $printer $pages ([string]$doc.title) $driverFile
  $deadline = (Get-Date).AddSeconds(30)
  while (-not (Test-Path $driverFile) -or (Get-Item $driverFile).Length -eq 0) {
    if ((Get-Date) -gt $deadline) { throw "הדרייבר לא כתב את הקובץ" }
    Start-Sleep -Milliseconds 300
  }
  Start-Sleep -Milliseconds 800
  $raw = [IO.File]::ReadAllBytes($driverFile)
  $head = [Text.Encoding]::ASCII.GetString($raw, 0, [Math]::Min($raw.Length, 16384))
  # שמירה: רק עבודה של הדרייבר עם PJL — אחרת המדפסת מדפיסה אותה כטקסט (ג'יבריש), ולא שולחים כלום
  $enter = $head.IndexOf("@PJL ENTER LANGUAGE")
  if ($enter -lt 0) { throw "הפלט של הדרייבר לא מתחיל בפקודות PJL — לא נשלח, כדי שלא יודפס ג'יבריש. הקובץ: $driverFile" }
  $language = ($head.Substring($enter) -split "`r?`n")[0].Trim()
  # 1.6.0: PCL XL לא שולח פקס (15.11 — הודפס דף). לא שולחים בכלל, כדי שלא יודפס
  if ($language -match "PCLXL") { throw "הדרייבר של '$printer' כותב PCL XL — המדפסת מדפיסה במקום לשלוח פקס. בוחרים בהגדרות הפקס את המדפסת 'Lexmark Universal Fax'. הקובץ: $driverFile" }
  $bytes = Set-FaxPjl $raw @($doc.pjl) ([string]$doc.number)
  $summary = "{0} עמודים · {1} · המדפסת {2} · {3} בתים" -f $pages.Count, $language, $ip, $bytes.Length
  if ($doc.dryRun) {
    $faxFile = Join-Path $Dir "fax-$stamp-send.prn"
    [IO.File]::WriteAllBytes($faxFile, $bytes)
    $script:JobStatus = "dry_run"
    $script:JobDetail = "לא נשלח (בדיקה). $summary · נשמר: $faxFile"
    return
  }
  Remove-Item $driverFile -Force -ErrorAction SilentlyContinue
  Send-Raw $ip $bytes 1
  $script:JobStatus = "sent_to_printer"
  $script:JobDetail = "נשלח למדפסת. $summary"
}

# קורא דפים מדף הניהול של המדפסת ומחזיר אותם — לא שולח פקס
function Probe-Fax($Job) {
  $doc = $Job.payload | ConvertFrom-Json
  $ip = Resolve-FaxIp $Job.target
  $info = @{ ip = $ip; target = $Job.target; pages = @() }
  try {
    $p = Get-Printer -Name ($Job.target -replace "^win:", "") -ErrorAction Stop
    $info.driver = $p.DriverName; $info.port = $p.PortName
  } catch {}
  foreach ($path in $doc.paths) {
    $page = @{ path = [string]$path }
    try {
      $r = Invoke-WebRequest ("http://{0}{1}" -f ($ip -replace ":\d+$", ""), $path) -UseBasicParsing -TimeoutSec 6
      $text = ($r.Content -replace "(?s)<script.*?</script>", " " -replace "<[^>]+>", " " -replace "&nbsp;", " " -replace "\s+", " ").Trim()
      $page.status = [int]$r.StatusCode
      $page.text = if ($text.Length -gt 2500) { $text.Substring(0, 2500) } else { $text }
    } catch {
      $page.status = 0
      $page.error = $_.Exception.Message
    }
    $info.pages += $page
  }
  $script:JobStatus = "probe"
  $script:JobDetail = ($info | ConvertTo-Json -Depth 5 -Compress)
}

# ---------- עבודות שהסתיימו: זיכרון מקומי, כדי לא להדפיס פעמיים (ביקורת #17) ----------
# id → { result, at, sent }. נשמר בקובץ (done-jobs.json) גם אחרי הפעלה מחדש: 24 שעות, עד 300 עבודות

$script:Done = @{}
$script:CurrentJobId = ""

function Read-DoneJobs {
  $script:Done = @{}
  $saved = Read-JsonFile $DonePath
  if (-not $saved) { return }
  $limit = (Get-Date).AddHours(-24)
  foreach ($p in $saved.PSObject.Properties) {
    try {
      $at = [DateTime]::Parse([string]$p.Value.at, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::RoundtripKind)
      if ($at -gt $limit) { $script:Done[$p.Name] = @{ result = $p.Value.result; at = [string]$p.Value.at; sent = [bool]$p.Value.sent } }
    } catch {}
  }
}

function Save-DoneJobs {
  $keep = @($script:Done.GetEnumerator() | Sort-Object { [string]$_.Value.at } -Descending | Select-Object -First 300)
  $out = [ordered]@{}
  foreach ($e in $keep) { $out[$e.Key] = $e.Value }
  try { Write-JsonFile $DonePath $out } catch { Write-Log "done-jobs.json לא נשמר: $($_.Exception.Message)" }
}

function Send-Result([string]$Id) {
  $entry = $script:Done[$Id]
  if (-not $entry) { return }
  try {
    Invoke-Agent "result" $entry.result | Out-Null
    $entry.sent = $true
    Save-DoneJobs
  } catch {
    Write-Log "התוצאה של $Id לא הגיעה לאתר (תישלח שוב): $($_.Exception.Message)"
  }
}

# תוצאות שלא הגיעו לאתר (אין רשת אחרי ההדפסה): נשלחות שוב לפני עבודה חדשה
function Send-PendingResults {
  foreach ($id in @($script:Done.Keys)) {
    if (-not $script:Done[$id].sent) { Send-Result $id }
  }
}

function Send-Progress {
  if (-not $script:CurrentJobId) { return }
  try { Invoke-Agent "progress" @{ id = $script:CurrentJobId } | Out-Null } catch { Write-Log "progress לא נשלח: $($_.Exception.Message)" }
}

function Invoke-Job($Job) {
  $id = [string]$Job.id
  if ($script:Done.ContainsKey($id)) {
    # העבודה כבר הודפסה כאן, והתוצאה לא הגיעה לאתר — העבודה חזרה לתור. שולחים שוב את התוצאה, לא מדפיסים שוב
    Write-Log "עבודה $id כבר הסתיימה כאן — שולח שוב את התוצאה, בלי להדפיס שוב"
    $script:Done[$id].sent = $false
    Send-Result $id
    $script:Resent = $true
    return
  }
  $script:Resent = $false
  $started = Get-Date
  $script:JobStatus = ""
  $script:JobDetail = ""
  $script:CurrentJobId = $id
  try {
    switch ($Job.format) {
      { $_ -in "ql-raster", "raw" } {
        Send-Raw $Job.target ([Convert]::FromBase64String($Job.payload)) 1
      }
      "png-pages" {
        $doc = $Job.payload | ConvertFrom-Json
        $printer = $Job.target -replace "^win:", ""
        Print-PagesTimed $printer $doc.pages ([string]$doc.title) "" 90 ([int]$Job.copies)
      }
      "fax" { Send-Fax $Job }
      "fax-probe" { Probe-Fax $Job }
      default { throw "סוג עבודה לא מוכר: $($Job.format)" }
    }
    $result = @{ id = $id; ok = $true; status = $script:JobStatus; detail = $script:JobDetail }
    Write-Log ("הודפס: {0} → {1} ({2:N1} שנ׳)" -f $Job.format, $Job.target, ((Get-Date) - $started).TotalSeconds)
  } catch {
    $message = $_.Exception.Message
    $result = @{ id = $id; ok = $false; error = $message; status = $script:JobStatus; detail = $script:JobDetail }
    Write-Log "נכשל: $($Job.format) → $($Job.target): $message"
  } finally {
    $script:CurrentJobId = ""
  }
  # קודם נזכרים (בקובץ), ורק אז מדווחים: נפל כאן — העבודה לא תודפס שוב
  $script:Done[$id] = @{ result = $result; at = (Get-Date).ToString("o"); sent = $false }
  Save-DoneJobs
  Send-Result $id
}

# ---------- הלולאה ----------

Write-Log "הסוכן עלה · גרסה $Version · $Server"
Read-DoneJobs
$lastHello = [DateTime]::MinValue
$backoff = 2
$wait = 2
$refused = $null
while ($true) {
  try {
    # גרסה שהותקנה עכשיו ולא שלחה hello תוך 2 דקות — חוזרים לקודמת (ביקורת #7)
    if ($script:UpdateWatch -and ((Get-Date) - $script:UpdateWatch).TotalMinutes -ge 2) {
      if (Undo-AgentUpdate "אין hello תוך 2 דקות") { Restart-Agent; exit 0 }
      $script:UpdateWatch = $null
    }
    if (((Get-Date) - $lastHello).TotalSeconds -ge 60) {
      Send-Hello
      $lastHello = Get-Date
      Confirm-AgentUpdate
    }
    Send-PendingResults
    $reply = Invoke-Agent "jobs" $null
    $refused = $null
    if ($reply.job) {
      Invoke-Job $reply.job
      $backoff = 2
      # אולי יש עוד עבודה בתור. עבודה שכבר הסתיימה וחזרה: רק שליחה חוזרת של התוצאה, ואז המתנה רגילה — לא סבב מהיר על אותה עבודה
      if (-not $script:Resent) { continue }
    }
    $backoff = 2
    # האתר אומר כמה לחכות (אתר ישן בלי wait — 2 שניות כמו קודם)
    $wait = if ($reply.wait) { [Math]::Max(1, [Math]::Min(300, [int]$reply.wait)) } else { 2 }
  } catch {
    $status = $_.Exception.Response.StatusCode.value__
    if ($status -eq 401) {
      # המפתח לא תקף (בוטל באתר, או תקלה רגעית באתר). עד 1.6.1 הסוכן נעצר עד הכניסה הבאה ל־Windows. עכשיו: מחכים, דקה ועד 10 דקות,
      # קוראים שוב את config.json (אולי הותקן מפתח חדש) ומנסים שוב. ביומן פעם בשעה (ביקורת #6)
      if ($Once) { Write-Log "המפתח לא תקף (בוטל באתר?)"; break }
      if (-not $refused -or ((Get-Date) - $refused).TotalMinutes -ge 60) { Write-Log "המפתח לא תקף (בוטל באתר?). מנסה שוב כל כמה דקות"; $refused = Get-Date }
      try {
        $Config = Get-Content $ConfigPath -Raw -Encoding UTF8 | ConvertFrom-Json
        $Headers = @{ Authorization = "Bearer $($Config.token)" }
      } catch {}
      $backoff = [Math]::Min(600, [Math]::Max(60, $backoff * 2))
      $wait = $backoff
    } else {
      Write-Log "אין חיבור לאתר: $($_.Exception.Message)"
      $backoff = [Math]::Min(60, $backoff * 2)
      $wait = $backoff
    }
  }
  if ($Once) { break }
  Start-Sleep -Seconds $wait
}
# --- end of netiv-print-agent.ps1 ---
