@echo off
rem GOLD FLOW nightly backup copy: opens a Windows dialog (Hebrew), no console text.
rem Runs the site's latest install-backup.ps1, so an old copy left in Downloads never runs again (owner 31.10: the old one hid why it failed).
rem No internet to the site: the install-backup.ps1 next to this file.
set "GF_HERE=%~dp0"
start "" powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -Command "$f = Join-Path $env:TEMP 'gold-flow-install-backup.ps1'; try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12; Invoke-WebRequest 'https://gold-mes.vercel.app/backup/install-backup.ps1' -UseBasicParsing -OutFile $f } catch { $f = Join-Path $env:GF_HERE 'install-backup.ps1' }; if (Test-Path $f) { & $f } else { Add-Type -AssemblyName System.Windows.Forms; [void][Windows.Forms.MessageBox]::Show('Could not download the installer from gold-mes.vercel.app. Check the internet connection and try again.', 'GOLD FLOW') }"
