<#
  GOLD FLOW - a second copy of the Hashavshevet backup, on another computer (approved by the owner 3.11.2026).
  Runs on GOLD-SERVER as a scheduled task every night. It only reads MAIN_SERVER's backup folder, through the administrative share C$,
  so no new share is opened and nothing is left in a folder open to everyone.
    1. Copies the newest backup that isn't here yet, to a .part file, compares SHA-256 with the source, then gives it its name.
    2. Keeps the last backup of each day for 14 days. Deletes only its own file names here, and never touches the source's backups.
    3. Leaves second-copy.json in the source folder: hash-backup.ps1 on MAIN_SERVER reports it to GOLD FLOW (management, backup).
  -Install: asks for the MAIN_SERVER password once, in Windows' own hidden prompt (kept by Windows for this user, never in a file), registers the task.
  The owner types it. The task runs as this user while logged on, as the site's backup copy does.
  ASCII only: on a server with a Hebrew default, Windows PowerShell reads a file without BOM in the local code page.
#>
param(
  [string]$Database = "OT2016",
  [string]$Host_ = "MAIN_SERVER",
  [string]$Source = '\\MAIN_SERVER\C$\GoldFlowBackup\OT2016',
  [string]$Dest = "C:\GOLD-FLOW-Backup\Hashavshevet",
  [int]$KeepDays = 14,
  [string]$LogFile = "",
  [string]$Now = "",
  [switch]$Install
)

$ErrorActionPreference = "Stop"
$clock = if ($Now) { [datetime]::Parse($Now) } else { Get-Date }
if (-not $LogFile) { $LogFile = Join-Path (Split-Path -Parent $Dest) "hash-backup-copy.log" }

function Log([string]$text) {
  $line = "$((Get-Date).ToString('s')) $text"
  try { Add-Content -LiteralPath $LogFile -Value $line -Encoding UTF8 } catch { }
  Write-Host $line
}

function Backup-Names([string]$dir) {
  $pattern = "^${Database}_\d{8}_\d{4}\.bak$"
  return ,@(Get-ChildItem -LiteralPath $dir -File | Where-Object { $_.Name -match $pattern } | Sort-Object Name)
}

if ($Install) {
  New-Item -ItemType Directory -Force -Path $Dest | Out-Null
  if (-not (Test-Path -LiteralPath $Source)) {
    Write-Host "Type the Windows password of $Host_\Administrator. It is not shown, and Windows keeps it for this user." -ForegroundColor Cyan
    & cmdkey /add:$Host_ /user:"$Host_\Administrator" /pass
    if (-not (Test-Path -LiteralPath $Source)) {
      & cmdkey /delete:$Host_ | Out-Null
      throw "Can't read $Source with that password. Nothing was installed."
    }
  }
  $dir = Join-Path $env:ProgramData "GoldFlow"
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  $target = Join-Path $dir "hash-backup-copy.ps1"
  if ($PSCommandPath -ne $target) { Copy-Item -LiteralPath $PSCommandPath -Destination $target -Force }
  $action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$target`""
  $trigger = New-ScheduledTaskTrigger -Daily -At "01:30"
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Hours 2)
  Register-ScheduledTask -TaskName "GOLD FLOW hash-backup copy" -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null
  Log "installed: task GOLD FLOW hash-backup copy, folder $Dest"
}

$errorText = ""
$file = ""
$bytes = 0L
try {
  New-Item -ItemType Directory -Force -Path $Dest | Out-Null
  $list = Backup-Names $Source
  if (-not $list.Count) { throw "no backup in $Source" }
  $newest = $list[$list.Count - 1]
  $file = $newest.Name
  $bytes = $newest.Length
  $target = Join-Path $Dest $file
  if (-not (Test-Path -LiteralPath $target)) {
    $part = "$target.part"
    Copy-Item -LiteralPath $newest.FullName -Destination $part -Force
    $here = (Get-FileHash -LiteralPath $part -Algorithm SHA256).Hash
    $there = (Get-FileHash -LiteralPath $newest.FullName -Algorithm SHA256).Hash
    if ($here -ne $there) {
      Remove-Item -LiteralPath $part -Force
      throw "the copy of $file differs from the source"
    }
    Move-Item -LiteralPath $part -Destination $target
    Log "copied $file, $([math]::Round($bytes / 1MB)) MB"
  }
  # the last backup of each day, for KeepDays; the newest always stays
  $mine = Backup-Names $Dest
  $lastOfDay = @{}
  foreach ($f in $mine) { $lastOfDay[$f.BaseName.Substring($Database.Length + 1, 8)] = $f.Name }
  foreach ($f in $mine) {
    if ($f.Name -eq $file) { continue }
    $day = $f.BaseName.Substring($Database.Length + 1, 8)
    $when = [datetime]::ParseExact($day, "yyyyMMdd", [Globalization.CultureInfo]::InvariantCulture)
    $keep = (($clock - $when).TotalDays -le $KeepDays) -and ($lastOfDay[$day] -eq $f.Name)
    if (-not $keep) { Remove-Item -LiteralPath $f.FullName -Force }
  }
} catch {
  $errorText = $_.Exception.Message
  Log "copy failed: $errorText"
}

# what MAIN_SERVER reports to the site; a source out of reach simply goes stale there, and the site says so
$kept = 0
$total = 0L
if (Test-Path -LiteralPath $Dest) { foreach ($f in (Backup-Names $Dest)) { $kept++; $total += $f.Length } }
$free = 0L
try { $free = [long](Get-PSDrive (Split-Path -Qualifier $Dest).TrimEnd(":")).Free } catch { }
try {
  @{ at = (Get-Date).ToUniversalTime().ToString("s") + "Z"; computer = $env:COMPUTERNAME; file = $file; bytes = $bytes; kept = $kept; totalBytes = $total; freeBytes = $free; error = $errorText } |
    ConvertTo-Json -Compress | Set-Content -LiteralPath (Join-Path $Source "second-copy.json") -Encoding ASCII
} catch { Log "status not left in the source: $($_.Exception.Message)" }
if ($errorText) { exit 1 }
