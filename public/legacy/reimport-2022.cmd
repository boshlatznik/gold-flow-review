@echo off
rem GOLD FLOW - full import from the old system since 1.1.2022 (owner 31.10.2026, the night before the switch). Double-click on GOLD-SERVER.
rem 1. finds the sync agent's folder (its scheduled task)  2. updates sync-agent.ps1 from the site (backup kept)
rem 3. sets the agent to import from 2022-01-01 and to start with a full run  4. starts the agent's scheduled task now
rem Reads only from the old system, as before. The import itself starts when the sync is on "live" in GOLD FLOW.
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
  if (-not (Select-String -Path sync-agent.new.ps1 -Pattern "resetId" -Quiet)) {
    Remove-Item sync-agent.new.ps1 -Force
    throw "The agent on the site is not the new one yet (deploy not finished?). Nothing was changed."
  }
  Copy-Item sync-agent.ps1 sync-agent.ps1.bak -Force
  Move-Item sync-agent.new.ps1 sync-agent.ps1 -Force
  Write-Host "Agent updated (backup: sync-agent.ps1.bak)"
  $stateFile = Join-Path $dir "sync-agent.state.json"
  # from 1.1.2022, and the next run is a full one. The agent also does this itself when the site asks (it runs as its own user,
  # who owns this file) - so a file this user may not write is fine
  try {
    if (Test-Path $stateFile) { Copy-Item $stateFile "$stateFile.bak" -Force }
    [pscustomobject]@{ watermark = ""; lastFullAt = ""; lastDryAt = ""; cutoff = "2022-01-01"; pendingKey = "" } | ConvertTo-Json | Set-Content $stateFile -Encoding UTF8
    Write-Host "The agent will import from 2022-01-01 (state backup: sync-agent.state.json.bak)"
  } catch {
    Write-Host "This user may not write the agent state - the agent resets itself from the site (from 2022-01-01)." -ForegroundColor Yellow
  }
  Start-ScheduledTask -TaskName $task.TaskName -TaskPath $task.TaskPath
  Write-Host "DONE - the agent runs now. When GOLD FLOW is on 'live', the full import starts (about an hour); progress in GOLD FLOW: Admin - Old system." -ForegroundColor Green
} catch {
  Write-Host ("ERROR: " + $_.Exception.Message) -ForegroundColor Red
  Write-Host "Send a photo of this window." -ForegroundColor Red
}
