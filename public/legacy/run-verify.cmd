@echo off
rem Old vs new check (read only from the old system). Run on GOLD-SERVER from C:\CNativSync.
rem Downloads the latest verify.ps1 from GOLD FLOW and runs it; the report is saved to verify-report.txt.
cd /d C:\CNativSync
powershell -NoProfile -ExecutionPolicy Bypass -Command "[Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12; Invoke-WebRequest -UseBasicParsing https://gold-mes.vercel.app/legacy/verify.ps1 -OutFile verify.ps1"
powershell -NoProfile -ExecutionPolicy Bypass -File .\verify.ps1
echo.
echo Report: C:\CNativSync\verify-report.txt
pause
