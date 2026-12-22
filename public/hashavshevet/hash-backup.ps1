<#
  GOLD FLOW - scheduled backup of the Hashavshevet company (approved by the owner 2.11.2026).
  Runs on MAIN_SERVER as a scheduled task, every hour in work hours and at night:
    1. A copy-only full backup with checksums, then verifies the file. It writes no data and doesn't change the company's settings.
    2. Keeps everything for 3 days, then the last backup of each day for 30 days. Deletes only its own file names, and only after a good backup.
    3. Reports to GOLD FLOW (management, backup). A failed report never fails the backup.
  -RestoreTest: restores the newest file under its own name (<db>_RESTORETEST), compares row counts with the live company and drops that copy.
  It never restores over a database, and refuses when a database with the test name already exists.
  -Install: creates the folder, gives the SQL service access, copies this script to ProgramData and registers the task.
  ASCII only: on a server with a Hebrew default, Windows PowerShell reads a file without BOM in the local code page.
#>
param(
  [string]$Database = "OT2016",
  [string]$Server = "localhost\WIZSOFT",
  [string]$BackupDir = "C:\GoldFlowBackup\OT2016",
  [string]$Site = "https://gold-mes.vercel.app",
  [string]$ConfigFile = (Join-Path $env:ProgramData "GoldFlow\hash-sync.json"),
  [string]$LogFile = (Join-Path $env:ProgramData "GoldFlow\hash-backup.log"),
  [string]$StateFile = (Join-Path $env:ProgramData "GoldFlow\hash-backup-state.json"),
  [int]$KeepAllDays = 3,
  [int]$KeepDailyDays = 30,
  [int]$MinFreeGb = 10,
  [string]$Now = "",
  [switch]$RetentionOnly,
  [switch]$RestoreTest,
  [switch]$Install
)

$ErrorActionPreference = "Stop"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$TestDb = "${Database}_RESTORETEST"
$clock = if ($Now) { [datetime]::Parse($Now) } else { Get-Date }

function Log([string]$text) {
  $line = "$((Get-Date).ToString('s')) $text"
  try { Add-Content -LiteralPath $LogFile -Value $line -Encoding UTF8 } catch { }
  Write-Host $line
}

# ---------- retention ----------
function Backup-Files {
  $pattern = "^${Database}_\d{8}_\d{4}\.bak$"
  $list = @()
  foreach ($f in @(Get-ChildItem -LiteralPath $BackupDir -File)) {
    if ($f.Name -notmatch $pattern) { continue }
    $stamp = $f.BaseName.Substring($Database.Length + 1)
    $list += [pscustomobject]@{ File = $f; When = [datetime]::ParseExact($stamp, "yyyyMMdd_HHmm", [Globalization.CultureInfo]::InvariantCulture); Stamp = $stamp }
  }
  return ,@($list | Sort-Object When)
}
function Apply-Retention {
  $files = Backup-Files
  if (-not $files.Count) { return }
  $newest = $files[$files.Count - 1]
  $lastOfDay = @{}
  foreach ($b in $files) { $lastOfDay[$b.When.ToString("yyyyMMdd")] = $b.Stamp }
  foreach ($b in $files) {
    if ($b.Stamp -eq $newest.Stamp) { continue }
    $age = ($clock - $b.When).TotalDays
    $keep = ($age -le $KeepAllDays) -or (($age -le $KeepDailyDays) -and ($lastOfDay[$b.When.ToString("yyyyMMdd")] -eq $b.Stamp))
    if (-not $keep) { Remove-Item -LiteralPath $b.File.FullName -Force }
  }
}
if ($RetentionOnly) { Apply-Retention; exit 0 }

# ---------- install ----------
if ($Install) {
  New-Item -ItemType Directory -Force -Path $BackupDir | Out-Null
  # SQL Server itself writes the file, under its own service account
  $instance = ($Server -split "\\")[-1]
  $account = [string](Get-CimInstance Win32_Service -Filter "Name='MSSQL`$$instance'").StartName
  if (-not $account) { throw "service MSSQL`$$instance not found" }
  if ($account -eq "LocalSystem") { $account = "SYSTEM" }
  & icacls $BackupDir /grant "${account}:(OI)(CI)M" | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "icacls failed for $account" }
  $dir = Split-Path -Parent $LogFile
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  $target = Join-Path $dir "hash-backup.ps1"
  if ($PSCommandPath -ne $target) { Copy-Item -LiteralPath $PSCommandPath -Destination $target -Force }
  $action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$target`""
  $hourly = New-ScheduledTaskTrigger -Daily -At "07:00"
  $hourly.Repetition = (New-ScheduledTaskTrigger -Once -At "07:00" -RepetitionInterval (New-TimeSpan -Hours 1) -RepetitionDuration (New-TimeSpan -Hours 13)).Repetition
  $night = New-ScheduledTaskTrigger -Daily -At "23:30"
  $principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType S4U -RunLevel Highest
  $settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 30) -StartWhenAvailable
  Register-ScheduledTask -TaskName "GOLD FLOW hash-backup" -Action $action -Trigger @($hourly, $night) -Principal $principal -Settings $settings -Force | Out-Null
  Log "installed: task GOLD FLOW hash-backup, folder $BackupDir"
  exit 0
}

# ---------- sql ----------
$cn = New-Object System.Data.SqlClient.SqlConnection "Server=$Server;Database=master;Integrated Security=True;Connect Timeout=10;Application Name=GOLD FLOW backup"
function Run-Sql([string]$sql) {
  $cmd = $cn.CreateCommand()
  $cmd.CommandText = $sql
  $cmd.CommandTimeout = 1500
  # no result set here; an error still throws
  if ($sql -match '^(BACKUP|DROP|RESTORE DATABASE|RESTORE VERIFYONLY)') { [void]$cmd.ExecuteNonQuery(); return }
  $t = New-Object System.Data.DataTable
  $t.Load($cmd.ExecuteReader())
  return ,$t
}

function Report($body) {
  try {
    $config = Get-Content -LiteralPath $ConfigFile -Raw -Encoding UTF8 | ConvertFrom-Json
    $json = $body | ConvertTo-Json -Depth 4 -Compress
    Invoke-RestMethod -Uri "$Site/api/hash-sync/backup" -Method Post -Headers @{ Authorization = "Bearer $([string]$config.token)" } -ContentType "application/json; charset=utf-8" -Body ([Text.Encoding]::UTF8.GetBytes($json)) -TimeoutSec 60 | Out-Null
  } catch { Log "report failed: $($_.Exception.Message)" }
}

function Read-State {
  if (Test-Path -LiteralPath $StateFile) {
    try { return (Get-Content -LiteralPath $StateFile -Raw -Encoding UTF8 | ConvertFrom-Json).restoreTest } catch { }
  }
  return $null
}

# Restores a file under the test name, compares it with the live company, drops the copy. Never touches the live company.
function Test-Restore([string]$file) {
  $created = $false
  $note = ""
  $ok = $false
  try {
    if ((Run-Sql "SELECT db_id(N'$TestDb') AS id").Rows[0].id -isnot [DBNull]) { throw "a database named $TestDb already exists" }
    $move = @()
    foreach ($r in (Run-Sql "RESTORE FILELISTONLY FROM DISK = N'$file'").Rows) {
      $ext = if ([string]$r.Type -eq "L") { "ldf" } else { "mdf" }
      $move += "MOVE N'$($r.LogicalName)' TO N'$(Join-Path $BackupDir "$TestDb.$ext")'"
    }
    $moves = $move -join ", "
    $created = $true
    Run-Sql "RESTORE DATABASE [$TestDb] FROM DISK = N'$file' WITH $moves, RECOVERY, CHECKSUM" | Out-Null
    $parts = @()
    $bad = @()
    foreach ($t in @("Stock", "StockMoves", "Accounts", "Items")) {
      $copy = [long](Run-Sql "SELECT count_big(*) AS n FROM [$TestDb].dbo.[$t]").Rows[0].n
      $live = [long](Run-Sql "SELECT count_big(*) AS n FROM [$Database].dbo.[$t]").Rows[0].n
      $parts += "$t $copy/$live"
      # the live company goes on working after the backup: the copy may be a little behind, never ahead or empty
      if ($copy -le 0 -or $copy -gt $live -or ($live - $copy) -gt 2000) { $bad += $t }
    }
    $ok = ($bad.Count -eq 0)
    $note = ($parts -join ", ")
    if (-not $ok) { $note = "counts differ: $note" }
  } catch {
    $note = $_.Exception.Message
    $ok = $false
  } finally {
    if ($created) {
      try { Run-Sql "DROP DATABASE [$TestDb]" | Out-Null } catch { $note = "$note; drop failed: $($_.Exception.Message)"; $ok = $false }
    }
  }
  return [pscustomobject]@{ at = (Get-Date).ToUniversalTime().ToString("s") + "Z"; ok = $ok; note = $note }
}

# ---------- run ----------
$started = Get-Date
$file = Join-Path $BackupDir ("${Database}_" + $started.ToString("yyyyMMdd_HHmm") + ".bak")
$errorText = ""
$bytes = 0
$restored = Read-State
try {
  $drive = (Get-Item -LiteralPath $BackupDir).PSDrive.Name
  $free = (Get-PSDrive $drive).Free
  if ($free -lt ($MinFreeGb * 1GB)) { throw "only $([int]($free / 1GB))GB free on drive $drive" }
  $cn.Open()
  Run-Sql "BACKUP DATABASE [$Database] TO DISK = N'$file' WITH COPY_ONLY, CHECKSUM, COMPRESSION, INIT" | Out-Null
  Run-Sql "RESTORE VERIFYONLY FROM DISK = N'$file' WITH CHECKSUM" | Out-Null
  $bytes = (Get-Item -LiteralPath $file).Length
  Log "backup ok: $file, $([math]::Round($bytes / 1MB)) MB"
  Apply-Retention
  if ($RestoreTest) {
    $restored = Test-Restore $file
    Log "restore test ok=$($restored.ok): $($restored.note)"
    (@{ restoreTest = $restored } | ConvertTo-Json -Depth 3) | Set-Content -LiteralPath $StateFile -Encoding UTF8
  }
} catch {
  $errorText = $_.Exception.Message
  Log "backup failed: $errorText"
  # a file that didn't verify isn't a backup
  if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file -Force }
} finally {
  if ($cn.State -eq "Open") { $cn.Close() }
}

$files = @()
if (Test-Path -LiteralPath $BackupDir) { $files = Backup-Files }
$total = 0L
foreach ($b in $files) { $total += $b.File.Length }
$freeNow = 0L
try { $freeNow = [long](Get-PSDrive (Split-Path -Qualifier $BackupDir).TrimEnd(":")).Free } catch { }
# what the other computer left when it copied (hash-backup-copy.ps1)
$secondCopy = $null
try { $secondCopy = Get-Content -LiteralPath (Join-Path $BackupDir "second-copy.json") -Raw -ErrorAction Stop | ConvertFrom-Json } catch { }
Report @{
  computer = $env:COMPUTERNAME
  file = if ($errorText) { "" } else { Split-Path -Leaf $file }
  bytes = $bytes
  seconds = [int]((Get-Date) - $started).TotalSeconds
  kept = $files.Count
  totalBytes = $total
  freeBytes = $freeNow
  error = $errorText
  restoreTest = $restored
  secondCopy = $secondCopy
}
if ($errorText) { exit 1 }
