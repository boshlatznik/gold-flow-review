@echo off
rem GOLD FLOW - second copy of the Hashavshevet backup. Double-click on GOLD-SERVER, next to hash-backup-copy.ps1. Asks for the MAIN_SERVER password once.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0hash-backup-copy.ps1" -Install
echo.
pause
