@echo off
rem GOLD FLOW - pull Pantones (old system "colors" field, last 3 years) into the ink store.
rem Run on the old-system server (Pisga-Server) as GOLD: double-click. Reads only from the old system.
rem 1. finds the sync agent folder (from its scheduled task)  2. backs up and updates sync-agent.ps1 from the site
rem 3. runs it once with -PantonesOnly (retries if the scheduled run is busy)  4. shows the result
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

  Copy-Item sync-agent.ps1 sync-agent.ps1.bak -Force
  Write-Host "Backup: sync-agent.ps1.bak"
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  Invoke-WebRequest "https://gold-mes.vercel.app/legacy/sync-agent.ps1" -OutFile sync-agent.new.ps1 -UseBasicParsing
  if (-not (Select-String -Path sync-agent.new.ps1 -Pattern "PantonesOnly" -Quiet)) {
    Remove-Item sync-agent.new.ps1 -Force
    throw "The agent on the site has no -PantonesOnly yet (deploy not finished?). Nothing was changed."
  }
  Move-Item sync-agent.new.ps1 sync-agent.ps1 -Force
  Write-Host "Agent updated from the site"

  # the scheduled run (every minute) holds a lock; if it is busy, wait and try again
  $done = $false
  for ($i = 1; $i -le 8 -and -not $done; $i++) {
    Write-Host ("Pulling Pantones from the old system (attempt {0})..." -f $i)
    $out = & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $dir "sync-agent.ps1") -PantonesOnly -Once 2>&1 | Out-String
    Write-Host $out
    if ($out -match "pantones:") { $done = $true } else { Start-Sleep -Seconds 20 }
  }
  if ($done) { Write-Host "DONE - the Pantones are in the ink store (GOLD FLOW > ink store)." -ForegroundColor Green }
  else { Write-Host "Did not finish - send a photo of this window." -ForegroundColor Red }
} catch {
  Write-Host ("ERROR: " + $_.Exception.Message) -ForegroundColor Red
  Write-Host "Send a photo of this window." -ForegroundColor Red
}
