@echo off
rem GOLD FLOW - host on GOLD-SERVER (stage 1: meals WhatsApp standby). Asks for administrator rights, opens a Windows dialog (Hebrew).
rem If a .cmd downloaded from the browser does not run on GOLD-SERVER, use the PowerShell line in README.md.
start "" powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%~dp0install-gold-host.ps1"
