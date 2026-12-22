# Removes the classic (non-MSIX) GOLD FLOW Server install made by install.ps1: the service, the Start menu entry, the program folder.
# The data (%ProgramData%\GOLD FLOW Server and the data folder) is kept, as the package's removal keeps it. PowerShell as administrator:
#   powershell -ExecutionPolicy Bypass -File "$env:ProgramFiles\GOLD FLOW Server\uninstall.ps1"
$ErrorActionPreference = "Stop"
Set-StrictMode -Version 3
$name = "GoldFlowServer"
$dest = Join-Path $env:ProgramFiles "GOLD FLOW Server"
$svc = Get-Service -Name $name -ErrorAction SilentlyContinue
if ($svc) {
  if ($svc.Status -ne "Stopped") { Stop-Service -Name $name -Force; $svc.WaitForStatus("Stopped", [TimeSpan]::FromSeconds(60)) }
  & sc.exe delete $name | Out-Null
}
Get-Process -Name "GoldFlowServer" -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$dest\*" } | Stop-Process -Force
Unregister-ScheduledTask -TaskName "GOLD FLOW Server updater" -Confirm:$false -ErrorAction SilentlyContinue
$updates = Join-Path $env:ProgramFiles "GOLD FLOW Server Updates"
if (Test-Path $updates) { Remove-Item -Recurse -Force $updates }
Remove-Item (Join-Path $env:ProgramData "Microsoft\Windows\Start Menu\Programs\GOLD FLOW Server.lnk") -ErrorAction SilentlyContinue
Set-Location $env:SystemRoot
if (Test-Path $dest) { Remove-Item -Recurse -Force $dest }
Write-Host "GOLD FLOW Server removed (the data folders are kept)."
