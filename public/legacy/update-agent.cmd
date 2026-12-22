@echo off
rem GOLD FLOW - update the sync agent on the old-system server (GOLD-SERVER) from the site. Double-click.
rem 1. finds the agent folder (from its scheduled task)  2. downloads the new one and checks it  3. backs up sync-agent.ps1 and puts the new one in place
rem The scheduled run (every minute) picks it up by itself. Reads only from the old system, as before.
powershell -NoProfile -ExecutionPolicy Bypass -Command "$s = Get-Content -LiteralPath '%~f0' -Raw; Invoke-Expression ($s.Substring($s.LastIndexOf('#PS-START#') + 10))"
echo.
pause
exit /b
#PS-START#
$ErrorActionPreference = "Stop"
try {
  $task = Get-ScheduledTask | Where-Object { $_.TaskName -like "*legacy*" } | Select-Object -First 1
  if (-not $task) { throw "The sync agent's scheduled task (Nativ legacy sync) was not found on this computer" }
  $file = [regex]::Match([string]$task.Actions.Arguments, '-File "([^"]+)"').Groups[1].Value
  if (-not $file -or -not (Test-Path $file)) { throw "sync-agent.ps1 was not found ($file)" }
  $dir = Split-Path $file
  Set-Location $dir
  Write-Host "Agent folder: $dir"
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  Invoke-WebRequest "https://gold-mes.vercel.app/legacy/sync-agent.ps1" -OutFile sync-agent.new.ps1 -UseBasicParsing
  # the marker: only the agent that waits for the bell has it. Before the upload the site still serves the old one, and nothing here changes
  if (-not (Select-String -Path sync-agent.new.ps1 -Pattern "BellQuiet" -Quiet)) {
    Remove-Item sync-agent.new.ps1 -Force
    throw "The agent on the site is not the new one yet (deploy not finished?). Nothing was changed."
  }
  Copy-Item sync-agent.ps1 sync-agent.ps1.bak -Force
  Write-Host "Backup: sync-agent.ps1.bak"
  Move-Item sync-agent.new.ps1 sync-agent.ps1 -Force
  Write-Host "DONE - the agent is updated. From the next minute it asks the site only when told: about every 15 minutes in work hours, about every hour off hours, and at once when a job is requested in GOLD FLOW." -ForegroundColor Green
} catch {
  Write-Host ("ERROR: " + $_.Exception.Message) -ForegroundColor Red
  Write-Host "Send a photo of this window." -ForegroundColor Red
}
