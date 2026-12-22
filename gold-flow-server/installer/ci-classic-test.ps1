# The CI test of the classic (non-MSIX) install, on a throwaway Windows runner only: unzip GoldFlowServer-classic.zip, run install.ps1
# -NoLaunch, check the service (automatic, LocalService, running and answering `status`), the Start menu entry and the files, run it again
# (an update over itself), then uninstall.ps1 and check that the service, the entry and the program folder are gone.
#   pwsh installer/ci-classic-test.ps1 -Zip <GoldFlowServer-classic.zip>
param([Parameter(Mandatory = $true)][string]$Zip)
$ErrorActionPreference = "Stop"
Set-StrictMode -Version 3
$failures = New-Object System.Collections.Generic.List[string]
function Check([bool]$ok, [string]$what) { if ($ok) { Write-Host "ok   $what" } else { Write-Host "FAIL $what"; $failures.Add($what) } }
$dir = Join-Path ([IO.Path]::GetTempPath()) "gf-classic-test"
if (Test-Path $dir) { Remove-Item -Recurse -Force $dir }
Expand-Archive -Path $Zip -DestinationPath $dir
$dest = Join-Path $env:ProgramFiles "GOLD FLOW Server"
$lnk = Join-Path $env:ProgramData "Microsoft\Windows\Start Menu\Programs\GOLD FLOW Server.lnk"
foreach ($round in 1, 2) {
  & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $dir "install.ps1") -NoLaunch
  Check ($LASTEXITCODE -eq 0) "install.ps1 round $round exits 0"
  $svc = Get-CimInstance Win32_Service -Filter "Name='GoldFlowServer'"
  Check ($null -ne $svc) "round ${round}: the service exists"
  if ($svc) {
    Check ($svc.StartMode -eq "Auto") "round ${round}: automatic"
    Check ($svc.StartName -eq "NT AUTHORITY\LocalService") "round ${round}: LocalService ($($svc.StartName))"
    Check ($svc.PathName -eq "`"$dest\GoldFlowServer.exe`" service") "round ${round}: binPath ($($svc.PathName))"
  }
  $ok = $false
  for ($i = 0; $i -lt 30 -and -not $ok; $i++) { Start-Sleep 2; $ok = (Get-Service GoldFlowServer).Status -eq "Running" }
  Check $ok "round ${round}: the service is running"
  Check (Test-Path (Join-Path $dest "app\core.mjs")) "round ${round}: the bundle is in place"
  Check (Test-Path (Join-Path $dest "runtime\node.exe")) "round ${round}: node.exe is in place"
  Check (Test-Path $lnk) "round ${round}: the Start menu entry"
  $task = Get-ScheduledTask -TaskName "GOLD FLOW Server updater" -ErrorAction SilentlyContinue
  Check ($null -ne $task) "round ${round}: the host updater task exists"
  if ($task) {
    Check ($task.Principal.UserId -eq "SYSTEM") "round ${round}: the updater runs as SYSTEM ($($task.Principal.UserId))"
    Check ($task.Actions[0].Execute -eq "$dest\GoldFlowServer.exe" -and $task.Actions[0].Arguments -eq "host-update") "round ${round}: the updater runs host-update"
  }
  & (Join-Path $dest "GoldFlowServer.exe") host-update
  Check ($LASTEXITCODE -eq 0) "round ${round}: host-update runs and finds nothing to do"
  $v = & (Join-Path $dest "GoldFlowServer.exe") version
  Check ($LASTEXITCODE -eq 0 -and "$v" -match '\d+\.\d+\.\d+') "round ${round}: GoldFlowServer.exe version ($v)"
}
& powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $dest "uninstall.ps1")
Check ($LASTEXITCODE -eq 0) "uninstall.ps1 exits 0"
Check ($null -eq (Get-Service GoldFlowServer -ErrorAction SilentlyContinue)) "the service is gone"
Check (-not (Test-Path $dest)) "the program folder is gone"
Check (-not (Test-Path $lnk)) "the Start menu entry is gone"
Check ($null -eq (Get-ScheduledTask -TaskName "GOLD FLOW Server updater" -ErrorAction SilentlyContinue)) "the updater task is gone"
if ($failures.Count) { throw "classic install test: $($failures.Count) failed: $($failures -join '; ')" }
Write-Host "classic install test: all passed"
