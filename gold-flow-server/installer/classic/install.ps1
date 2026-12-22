# GOLD FLOW Server without MSIX (the owner 13.12.2026, MAIN SERVER: Windows Server 2019 refused the MSIX package, 0x80073CFD, because a packaged
# service needs Windows 10 2004 / 19041). The same files as the package, in the same layout, installed as a classic Windows service:
#   %ProgramFiles%\GOLD FLOW Server\GoldFlowServer.exe, app\, runtime\node.exe, Assets\
#   service GoldFlowServer, automatic, NT AUTHORITY\LocalService (the account the packaged service uses: RootDacl grants it), restart on failure
#   Start menu: "GOLD FLOW Server" (setup first, then the status window), and the Event Log source.
# Run from the unzipped folder, in PowerShell as administrator:
#   powershell -ExecutionPolicy Bypass -File .\install.ps1            (then the setup window opens)
#   powershell -ExecutionPolicy Bypass -File .\install.ps1 -NoLaunch  (CI)
# Running it again over an installed copy updates the files (the service is stopped first and started after). Self-updates of the Node core
# keep working as in the package: they live under %ProgramData%\GOLD FLOW Server, not here.
# Since 0.24.0 (the owner 15.12: "למה אי אפשר לבצע עדכונים אוטומטיים") the host updates itself too: the task "GOLD FLOW Server updater" runs
# "GoldFlowServer.exe host-update" as SYSTEM at start and every 30 minutes (host/src/Update/HostUpdater.cs). It fetches the classic package
# the signed manifest names, checks its sha256, unpacks it under %ProgramFiles%\GOLD FLOW Server Updates and runs this same script there.
param([switch]$NoLaunch)
$ErrorActionPreference = "Stop"
Set-StrictMode -Version 3
$src = Split-Path -Parent $MyInvocation.MyCommand.Path
$name = "GoldFlowServer"
$dest = Join-Path $env:ProgramFiles "GOLD FLOW Server"
$exe = Join-Path $dest "GoldFlowServer.exe"

# a zip downloaded from the internet marks every file it holds; clear the mark so Windows runs the program as installed
Get-ChildItem -Path $src -Recurse -File | Unblock-File -ErrorAction SilentlyContinue

function Fail([string]$he, [string]$en) { Write-Host "$he`n$en" -ForegroundColor Red; exit 1 }

$admin = (New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) { Fail "צריך להריץ את PowerShell כמנהל: קליק ימני על PowerShell ← ״הפעל כמנהל״, ושם שוב את אותה פקודה." "Run PowerShell as administrator: right-click PowerShell → Run as administrator, and run the same command there." }
$net = (Get-ItemProperty "HKLM:\SOFTWARE\Microsoft\NET Framework Setup\NDP\v4\Full" -ErrorAction SilentlyContinue)
if (-not $net -or $net.Release -lt 528040) {
  Fail "חסר .NET Framework 4.8 במחשב הזה. התקינו אותו מ־https://go.microsoft.com/fwlink/?linkid=2088631 , הפעילו מחדש את המחשב והריצו שוב את אותה פקודה." ".NET Framework 4.8 is missing on this computer. Install it from https://go.microsoft.com/fwlink/?linkid=2088631 , restart the computer and run the same command again."
}
foreach ($f in @("GoldFlowServer.exe", "app\core.mjs", "runtime\node.exe")) {
  if (-not (Test-Path (Join-Path $src $f))) { Fail "הקובץ $f חסר: מחלצים את כל ה־zip ומריצים מתוך התיקייה." "$f is missing: unzip everything and run from that folder." }
}
# One install type on every server (the owner 15.12: "כן, התקנה אחת בכל השרתים"): an MSIX package found here is replaced by this install.
# Its data stays where it always was (%ProgramData%\GOLD FLOW Server: pairing, roles, releases, logs; the device key is in the machine's
# key store), so the computer stays connected with the same roles. config\ is copied aside first, and put back if the removal took it.
$msix = @(Get-AppxPackage -Name "GoldFlow.Server" -AllUsers -ErrorAction SilentlyContinue)
$dataDir = Join-Path $env:ProgramData "GOLD FLOW Server"

# every step below: a failure says what stopped in both languages and what to do, never PowerShell's red text alone (QA 14.12)
trap {
  Fail "ההתקנה נעצרה: $($_.Exception.Message)`nמה לעשות: סגרו את חלון GOLD FLOW Server אם הוא פתוח, והריצו שוב את אותה פקודה. אם זה חוזר, צלמו את המסך ושלחו לתמיכה." "The install stopped: $($_.Exception.Message)`nWhat to do: close the GOLD FLOW Server window if it is open and run the same command again. If it happens again, send support a screenshot."
}

# 0. the move from the MSIX package (0.24.1)
if ($msix.Count -gt 0) {
  Write-Host "מעביר את GOLD FLOW Server מחבילת MSIX להתקנת שירות. החיבור לאתר, התפקידים והנתונים נשמרים." -ForegroundColor Yellow
  Write-Host "Moving GOLD FLOW Server from the MSIX package to the service install. The site connection, roles and data are kept." -ForegroundColor Yellow
  $cfg = Join-Path $dataDir "config"
  $keep = Join-Path $dataDir ("config-before-msix-move-" + (Get-Date -Format "yyyyMMdd-HHmmss"))
  if (Test-Path $cfg) { Copy-Item $cfg $keep -Recurse -Force }
  $psvc = Get-Service -Name $name -ErrorAction SilentlyContinue
  if ($psvc -and $psvc.Status -ne "Stopped") { Stop-Service -Name $name -Force; $psvc.WaitForStatus("Stopped", [TimeSpan]::FromSeconds(60)) }
  Get-Process -Name "GoldFlowServer" -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "*\WindowsApps\*" } | Stop-Process -Force
  foreach ($p in $msix) { Remove-AppxPackage -Package $p.PackageFullName -AllUsers }
  if ((Test-Path $keep) -and -not (Test-Path (Join-Path $cfg "server.json"))) { Copy-Item $keep $cfg -Recurse -Force }
  if (@(Get-AppxPackage -Name "GoldFlow.Server" -AllUsers -ErrorAction SilentlyContinue).Count -gt 0) {
    Fail "חבילת ה־MSIX הישנה לא הוסרה. הפעילו מחדש את המחשב והריצו שוב את אותה פקודה." "The old MSIX package was not removed. Restart the computer and run the same command again."
  }
  # the packaged service is gone with its package; the classic one is registered below under the same name
  for ($i = 0; $i -lt 30 -and (Get-Service -Name $name -ErrorAction SilentlyContinue); $i++) { Start-Sleep 1 }
}

# 1. stop a running copy (an update over an earlier classic install)
$svc = Get-Service -Name $name -ErrorAction SilentlyContinue
if ($svc -and $svc.Status -ne "Stopped") {
  Stop-Service -Name $name -Force
  $svc.WaitForStatus("Stopped", [TimeSpan]::FromSeconds(60))
}
# every process run from the program folder: the status window, its tray icon and any node.exe (MAIN SERVER 15.12: a reinstall failed with
# "cannot access the file ...\app" while the status window was open; the updater runs this with nobody there to close it)
Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path.StartsWith("$dest\", [StringComparison]::OrdinalIgnoreCase) } | Stop-Process -Force
Start-Sleep -Seconds 2

# 2. the files, the same layout as the package (no "current" folder: HostOptions reads it as the packaged layout)
New-Item -ItemType Directory -Force -Path $dest | Out-Null
foreach ($d in @("app", "runtime", "Assets")) { if (Test-Path (Join-Path $dest $d)) { Remove-Item -Recurse -Force (Join-Path $dest $d) } }
Copy-Item (Join-Path $src "GoldFlowServer.exe") $dest -Force
if (Test-Path (Join-Path $src "GoldFlowServer.exe.config")) { Copy-Item (Join-Path $src "GoldFlowServer.exe.config") $dest -Force }
foreach ($d in @("app", "runtime", "Assets")) { if (Test-Path (Join-Path $src $d)) { Copy-Item (Join-Path $src $d) $dest -Recurse -Force } }
Copy-Item (Join-Path $src "uninstall.ps1") $dest -Force
# this script too, so the host updater can keep a copy of the running install to go back to
if ($src -ne $dest) { Copy-Item (Join-Path $src "install.ps1") $dest -Force }
# Program Files is writable by administrators only (inherited); nothing here is ever written by the service

# 3. the service. New-Service and the WMI Change method take the quoted path as one value (sc.exe with "binPath= \"...\"" from
# PowerShell 5.1 loses the inner quotes: error 1639 on the CI runner); the account is set by Change, which takes LocalService with no
# password (New-Service would need a credential for it).
$bin = "`"$exe`" service"
if (-not $svc) {
  New-Service -Name $name -BinaryPathName $bin -DisplayName "GOLD FLOW Server" -StartupType Automatic -Description "GOLD FLOW Server: the plant's local needs for the GOLD FLOW site" | Out-Null
} else {
  Set-Service -Name $name -StartupType Automatic -Description "GOLD FLOW Server: the plant's local needs for the GOLD FLOW site"
}
$r = Get-CimInstance Win32_Service -Filter "Name='$name'" | Invoke-CimMethod -MethodName Change -Arguments @{ PathName = $bin; StartName = "NT AUTHORITY\LocalService"; StartPassword = "" }
if (-not $r -or $r.ReturnValue -ne 0) { Fail "רישום השירות נכשל (קוד $(if ($r) { $r.ReturnValue })). הפעילו מחדש את המחשב והריצו שוב את אותה פקודה; אם זה חוזר, צלמו את המסך ושלחו לתמיכה." "Registering the service failed (code $(if ($r) { $r.ReturnValue })). Restart the computer and run the same command again; if it happens again, send support a screenshot." }
& sc.exe failure $name reset= 86400 actions= restart/5000/restart/30000/restart/60000 | Out-Null
& $exe register-eventlog | Out-Null
# the Hashavshevet service (GoldFlowErp, when that role is ticked) names the exe it runs: after a move from the package, this one
& $exe repair-services | Out-Null

# 4. the Start menu entry (the tile of the package: setup until it is done, then the status window)
$lnk = Join-Path $env:ProgramData "Microsoft\Windows\Start Menu\Programs\GOLD FLOW Server.lnk"
$shell = New-Object -ComObject WScript.Shell
$s = $shell.CreateShortcut($lnk)
$s.TargetPath = $exe
$s.WorkingDirectory = $dest
$s.IconLocation = "$exe,0"
$s.Save()

# 5. the host updater (0.24.0): SYSTEM, at start and every 30 minutes; it only ever installs a package the signed manifest names
# (0.24.4) it also applies a role change the owner sent from the site's servers page (Setup/RolesRequest.cs); a CI runner install takes
# up to 40 minutes, so the run may last 90
$taskName = "GOLD FLOW Server updater"
$action = New-ScheduledTaskAction -Execute $exe -Argument "host-update" -WorkingDirectory $dest
$triggers = @((New-ScheduledTaskTrigger -AtStartup), (New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(5) -RepetitionInterval (New-TimeSpan -Minutes 30)))
$principal = New-ScheduledTaskPrincipal -UserId "SYSTEM" -LogonType ServiceAccount -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 90) -StartWhenAvailable
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $triggers -Principal $principal -Settings $settings -Description "GOLD FLOW Server: installs a newer signed version of the program by itself" -Force | Out-Null

try { Start-Service -Name $name }
catch {
  Fail "התוכנה הותקנה אבל השירות לא עלה: $($_.Exception.Message)`nמה לעשות: Win+R, eventvwr.msc ← Windows Logs ← Application, חפשו שגיאה של GOLD FLOW Server ושלחו צילום לתמיכה." "Installed, but the service did not start: $($_.Exception.Message)`nWhat to do: Win+R, eventvwr.msc → Windows Logs → Application, find the GOLD FLOW Server error and send support a screenshot."
}
Write-Host "GOLD FLOW Server הותקן ב־$dest. השירות פועל." -ForegroundColor Green
Write-Host "GOLD FLOW Server is installed in $dest. The service is running." -ForegroundColor Green
if (-not $NoLaunch) { Start-Process -FilePath $exe -WorkingDirectory $dest }
