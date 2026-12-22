@echo off
rem GOLD FLOW tablet app: create the fixed signing key once (see make-tablet-key.ps1)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0make-tablet-key.ps1"
pause
