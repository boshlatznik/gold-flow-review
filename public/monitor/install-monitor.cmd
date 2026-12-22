@echo off
rem GOLD FLOW availability monitor: opens a Windows dialog (Hebrew), no console text.
rem One file is enough: without install-monitor.ps1 next to it, it is downloaded from the site.
set "PS1=%~dp0install-monitor.ps1"
if not exist "%PS1%" (
  set "PS1=%TEMP%\gold-flow-install-monitor.ps1"
  powershell -NoProfile -ExecutionPolicy Bypass -Command "[Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12; Invoke-WebRequest https://gold-mes.vercel.app/monitor/install-monitor.ps1 -UseBasicParsing -OutFile $env:TEMP\gold-flow-install-monitor.ps1"
)
start "" powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%PS1%"
