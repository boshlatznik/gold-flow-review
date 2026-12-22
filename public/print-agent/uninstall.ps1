# נתיב · הסרת סוכן ההדפסה: עוצר, מוחק את המשימה המתוזמנת ואת התיקייה (כולל המפתח).
$TaskName = "Netiv Print Agent"
Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" |
  Where-Object { $_.CommandLine -match "netiv-print-agent\.ps1" } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
Remove-Item (Join-Path $env:LOCALAPPDATA "NetivPrintAgent") -Recurse -Force -ErrorAction SilentlyContinue
Write-Host "סוכן ההדפסה הוסר. כדאי לבטל גם את המפתח שלו באתר (ניהול → מדפסות)."
