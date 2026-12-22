<#
  GOLD FLOW · סריקת חשבשבת — קריאה בלבד
  ======================================
  בעלים, 29.10.2026: "תסרוק את התיקייה וה DATA BASE של חשבשבת - ותבין איך לדחוף את המידע שכל תעודה שהוצאה ב gold flow
  תיראה בחשבשבת". מריצים פעם אחת על המחשב שבו חשבשבת (משתמש רגיל, בלי מנהל):
    irm https://gold-mes.vercel.app/hashavshevet/hash-scan.ps1 -OutFile $env:TEMP\hash-scan.ps1; powershell -ExecutionPolicy Bypass -File $env:TEMP\hash-scan.ps1

  מה נקרא (רק קריאה — לא כותב, לא מוחק ולא מריץ את חשבשבת):
    • תיקיות חשבשבת (wiz / hash / חשבשבת) בכוננים ובתיקיות התוכנה: שמות קבצים, גודל, תאריך וגרסה של exe / dll
    • קבצי ממשק קיימים (IMOVEIN.*, *.prm) — שם ומיקום בלבד
    • הרישום של Windows: מפתחות Wizsoft / Hashavshevet ותוכנות מותקנות בשם הזה (בלי ערכים של סיסמה / מפתח)
    • SQL Server: מסדי הנתונים; בכל מסד שנראה של חשבשבת — שמות הטבלאות, העמודות, מספר השורות והפרוצדורות.
      שורות נתונים — רק מטבלאות הגדרה קטנות (עד 100 שורות, שם של סוג / הגדרה, כמו סוגי המסמכים), בלי עמודות סיסמה.
      לא נקראים נתוני לקוחות, סכומים או מסמכים.
  התוצאה: קובץ gold-flow-hash-scan.json על שולחן העבודה — שולחים אותו ל־Claude.
#>
param(
  [string[]]$Roots = @(),
  [switch]$NoSql,
  # בדיקה: לאן לכתוב (ברירת מחדל — שולחן העבודה), ובלי "Enter לסגירה"
  [string]$OutFile = "",
  [switch]$Quiet
)

$ErrorActionPreference = "Continue"
$secret = "pass|pwd|secret|token|סיסמ"
$looksHash = "wiz|hash|חשבשבת|winhash|h-erp"
$out = [ordered]@{
  computer = $env:COMPUTERNAME; user = $env:USERNAME; at = (Get-Date).ToString("s"); version = "1.0"
  folders = @(); interfaceFiles = @(); installed = @(); registry = @(); services = @(); sql = @(); errors = @()
}
function Note([string]$text) { $script:out.errors += $text; Write-Host "  ! $text" -ForegroundColor Yellow }

# ---------- תיקיות ----------
Write-Host "GOLD FLOW · סריקת חשבשבת (קריאה בלבד)" -ForegroundColor Cyan
Write-Host "1/4 תיקיות..."
if (-not $Roots.Count) {
  $Roots = @($env:ProgramFiles, ${env:ProgramFiles(x86)}, $env:ProgramData) + (Get-PSDrive -PSProvider FileSystem | Where-Object { $_.Used -ne $null } | ForEach-Object { $_.Root })
}
$found = @()
foreach ($root in ($Roots | Where-Object { $_ } | Select-Object -Unique)) {
  if (-not (Test-Path -LiteralPath $root)) { continue }
  foreach ($dir in (Get-ChildItem -LiteralPath $root -Directory -ErrorAction SilentlyContinue)) {
    if ($dir.Name -match $looksHash) { $found += $dir.FullName; continue }
    if ($dir.Name -match '^(Windows|\$Recycle\.Bin|System Volume Information)$') { continue }
    foreach ($sub in (Get-ChildItem -LiteralPath $dir.FullName -Directory -ErrorAction SilentlyContinue)) {
      if ($sub.Name -match $looksHash) { $found += $sub.FullName }
    }
  }
}
foreach ($folder in ($found | Select-Object -Unique)) {
  $files = @()
  foreach ($f in (Get-ChildItem -LiteralPath $folder -Recurse -Depth 2 -File -ErrorAction SilentlyContinue | Select-Object -First 3000)) {
    $row = [ordered]@{ path = $f.FullName.Substring($folder.Length).TrimStart("\"); size = $f.Length; modified = $f.LastWriteTime.ToString("s") }
    if ($f.Extension -match "^\.(exe|dll)$") {
      $v = $f.VersionInfo
      $row.product = $v.ProductName; $row.fileVersion = $v.FileVersion; $row.description = $v.FileDescription
    }
    $files += [pscustomobject]$row
  }
  $out.folders += [pscustomobject]@{ folder = $folder; files = $files }
  Write-Host "  נמצא: $folder ($($files.Count) קבצים)"
}

# ---------- קבצי ממשק ----------
Write-Host "2/4 קבצי ממשק (IMOVEIN, PRM)..."
$places = @($found) + @(Get-ChildItem "C:\Users" -Directory -ErrorAction SilentlyContinue | ForEach-Object { Join-Path $_.FullName "Documents"; Join-Path $_.FullName "Desktop" })
foreach ($place in ($places | Where-Object { $_ -and (Test-Path -LiteralPath $_) } | Select-Object -Unique)) {
  foreach ($f in (Get-ChildItem -LiteralPath $place -Recurse -Depth 4 -File -ErrorAction SilentlyContinue | Where-Object { $_.Name -match "^(I?MOVEIN|IMOVE|IDOC|MOVEOUT)" -or $_.Extension -match "^\.prm$" } | Select-Object -First 500)) {
    $out.interfaceFiles += [pscustomobject]@{ path = $f.FullName; size = $f.Length; modified = $f.LastWriteTime.ToString("s") }
  }
}
Write-Host "  $($out.interfaceFiles.Count) קבצים"

# ---------- רישום ושירותים ----------
Write-Host "3/4 רישום ושירותים..."
foreach ($u in @("HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*", "HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*")) {
  Get-ItemProperty $u -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -match "$looksHash|SQL Server" -or $_.Publisher -match $looksHash } | ForEach-Object {
    $out.installed += [pscustomobject]@{ name = $_.DisplayName; version = $_.DisplayVersion; publisher = $_.Publisher; location = $_.InstallLocation }
  }
}
function Read-Key([string]$path, [int]$depth) {
  $item = Get-Item -LiteralPath $path -ErrorAction SilentlyContinue
  if (-not $item) { return }
  $values = [ordered]@{}
  foreach ($name in $item.GetValueNames()) {
    if ($name -match $secret) { $values[$name] = "(לא נקרא)"; continue }
    $v = $item.GetValue($name)
    if ($v -is [byte[]]) { $v = "(בינארי, $($v.Length) בתים)" }
    $values[$name] = "$v"
  }
  $script:out.registry += [pscustomobject]@{ key = $path; values = $values }
  if ($depth -gt 0) { foreach ($child in (Get-ChildItem -LiteralPath $path -ErrorAction SilentlyContinue)) { Read-Key $child.PSPath $($depth - 1) } }
}
foreach ($base in @("HKLM:\SOFTWARE", "HKLM:\SOFTWARE\WOW6432Node", "HKCU:\SOFTWARE", "HKCU:\SOFTWARE\WOW6432Node")) {
  Get-ChildItem -LiteralPath $base -ErrorAction SilentlyContinue | Where-Object { $_.PSChildName -match $looksHash } | ForEach-Object { Read-Key $_.PSPath 3 }
}
Get-Service -ErrorAction SilentlyContinue | Where-Object { $_.Name -match "MSSQL|SQLAgent|SQLBrowser|$looksHash" -or $_.DisplayName -match $looksHash } | ForEach-Object {
  $out.services += [pscustomobject]@{ name = $_.Name; display = $_.DisplayName; status = "$($_.Status)" }
}

# ---------- SQL Server ----------
function Query($cn, [string]$sql) {
  $cmd = $cn.CreateCommand(); $cmd.CommandText = $sql; $cmd.CommandTimeout = 120
  $table = New-Object System.Data.DataTable
  $table.Load($cmd.ExecuteReader())
  $list = @()
  foreach ($row in $table.Rows) {
    $obj = [ordered]@{}
    foreach ($col in $table.Columns) {
      if ($col.ColumnName -match $secret) { $obj[$col.ColumnName] = "(לא נקרא)"; continue }
      $v = $row[$col.ColumnName]
      if ($v -is [DBNull]) { $v = $null }
      elseif ($v -is [datetime]) { $v = $v.ToString("s") }
      elseif ($v -is [byte[]]) { $v = "(בינארי)" }
      elseif ($v -is [string] -and $v.Length -gt 120) { $v = $v.Substring(0, 120) + "..." }
      $obj[$col.ColumnName] = $v
    }
    $list += [pscustomobject]$obj
  }
  return ,$list
}

if (-not $NoSql) {
  Write-Host "4/4 SQL Server (קריאה בלבד)..."
  $servers = @()
  foreach ($k in @("HKLM:\SOFTWARE\Microsoft\Microsoft SQL Server\Instance Names\SQL", "HKLM:\SOFTWARE\WOW6432Node\Microsoft\Microsoft SQL Server\Instance Names\SQL")) {
    $item = Get-Item -LiteralPath $k -ErrorAction SilentlyContinue
    if ($item) { foreach ($n in $item.GetValueNames()) { $servers += $(if ($n -eq "MSSQLSERVER") { "localhost" } else { "localhost\$n" }) } }
  }
  foreach ($server in ($servers | Select-Object -Unique)) {
    $entry = [ordered]@{ server = $server; databases = @() }
    try {
      $cn = New-Object System.Data.SqlClient.SqlConnection "Server=$server;Database=master;Integrated Security=True;Connect Timeout=8;Application Name=GOLD FLOW hash-scan (read only)"
      $cn.Open()
      $entry.version = (Query $cn "select @@version as v")[0].v
      foreach ($db in (Query $cn "select name, create_date, state_desc from sys.databases where database_id > 4 order by name")) {
        $info = [ordered]@{ name = $db.name; created = $db.create_date; state = $db.state_desc }
        if ($db.state_desc -ne "ONLINE" -or $db.name -match "GOLD_LETTER_PLMS|ReportServer") { $entry.databases += [pscustomobject]$info; continue }
        try {
          $cn.ChangeDatabase($db.name)
          $tables = Query $cn "select s.name as sch, t.name as tbl, sum(p.rows) as rows from sys.tables t join sys.schemas s on s.schema_id = t.schema_id join sys.partitions p on p.object_id = t.object_id and p.index_id in (0, 1) group by s.name, t.name order by t.name"
          $info.tables = $tables
          $info.procedures = (Query $cn "select name from sys.procedures order by name") | ForEach-Object { $_.name }
          $info.views = (Query $cn "select name from sys.views order by name") | ForEach-Object { $_.name }
          $info.triggers = (Query $cn "select o.name as tbl, t.name as trg from sys.triggers t join sys.objects o on o.object_id = t.parent_id order by o.name")
          if ($tables.Count -lt 2000) {
            $info.columns = Query $cn "select t.name as tbl, c.name as col, ty.name as type, c.max_length as len, c.is_nullable as nullable, c.is_identity as ident from sys.tables t join sys.columns c on c.object_id = t.object_id join sys.types ty on ty.user_type_id = c.user_type_id order by t.name, c.column_id"
          }
          # טבלאות הגדרה קטנות (סוגי מסמכים, הגדרות) — השורות עצמן, בלי עמודות סיסמה
          $info.small = @()
          foreach ($t in ($tables | Where-Object { [long]$_.rows -gt 0 -and [long]$_.rows -le 100 -and ($_.tbl -match "type|def|kind|sug|doc|param|company|comp" -or $db.name -match "wizcomp") })) {
            try { $info.small += [pscustomobject]@{ table = "$($t.sch).$($t.tbl)"; rows = (Query $cn "select top 100 * from [$($t.sch)].[$($t.tbl)]") } } catch { Note "$($db.name).$($t.tbl): $($_.Exception.Message)" }
          }
          Write-Host "  $server · $($db.name): $($tables.Count) טבלאות"
        } catch { Note "$server · $($db.name): $($_.Exception.Message)" }
        $entry.databases += [pscustomobject]$info
      }
      $cn.Close()
    } catch { Note "${server}: $($_.Exception.Message)" }
    $out.sql += [pscustomobject]$entry
  }
}

$file = if ($OutFile) { $OutFile } else { Join-Path ([Environment]::GetFolderPath("Desktop")) "gold-flow-hash-scan.json" }
$out | ConvertTo-Json -Depth 8 | Out-File -Encoding utf8 -LiteralPath $file
Write-Host ""
Write-Host "הסריקה הסתיימה. הקובץ: $file" -ForegroundColor Green
Write-Host "שולחים אותו ל־Claude. (לא נכתב ולא שונה דבר במחשב, בחשבשבת או במסד.)"
if (-not $Quiet -and $Host.Name -eq "ConsoleHost") { Read-Host "Enter לסגירה" | Out-Null }
