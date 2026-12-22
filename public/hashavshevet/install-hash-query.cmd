@echo off
rem GOLD FLOW - Hashavshevet reports (read only). Run once on MAIN_SERVER as administrator.
net session >nul 2>&1
if %errorlevel% neq 0 (
  powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  exit /b
)
powershell -NoProfile -ExecutionPolicy Bypass -Command "[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12; $f = Join-Path $env:TEMP 'gf-install-hash-query.ps1'; (New-Object Net.WebClient).DownloadFile('https://gold-mes.vercel.app/hashavshevet/install-hash-query.ps1', $f); & $f"
pause
