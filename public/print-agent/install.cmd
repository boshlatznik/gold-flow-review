@echo off
rem Netiv print agent installer: opens a Windows dialog (Hebrew), no console text.
start "" powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%~dp0install.ps1"
