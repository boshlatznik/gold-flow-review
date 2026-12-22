# התקנת סוכן הסנכרון ב־Gold-server. מריצים פעם אחת, כ־GOLD, ב־PowerShell רגיל:
#   powershell -ExecutionPolicy Bypass -File install-sync-agent.ps1
#
# 1. שואל את המפתח מהמסך ניהול → מערכת ישנה → "מפתח לסוכן" (מדביקים; הוא לא מוצג על המסך) ושומר אותו מוצפן (DPAPI).
# 2. כותב את קובץ ההגדרות (כתובת האתר, השרת והמסד).
# 3. יוצר משימה מתוזמנת "Nativ legacy sync" שרצה כל דקה כ־GOLD, גם בלי שמישהו מחובר.
#    Windows ישאל פעם אחת את הסיסמה של GOLD כדי להריץ את המשימה ברקע — מקלידים אותה בחלון של Windows.
# 4. מריץ פעם אחת עכשיו ומציג את התוצאה.
#
# הסוכן קורא בלבד מהמערכת הישנה. ההרצה הראשונה היא תמיד יבשה עד שמנהל מאשר כתיבה במסך.

param(
  [string]$Url = "https://gold-mes.vercel.app",
  [string]$Server = "localhost\SQLGOLD",
  [string]$Database = "GOLD_LETTER_PLMS"
)

$ErrorActionPreference = "Stop"
$here = $PSScriptRoot

$token = Read-Host "הדביקו את המפתח לסוכן (nls_...)" -AsSecureString
$plain = [System.Net.NetworkCredential]::new("", $token).Password
if ($plain -notmatch '^nls_[0-9a-f]{48}$') { throw "המפתח לא תקין. העתיקו אותו שוב מהמסך ניהול → מערכת ישנה" }
$token | ConvertFrom-SecureString | Set-Content (Join-Path $here "sync-agent.token") -Encoding ASCII
@{ url = $Url; server = $Server; database = $Database } | ConvertTo-Json | Set-Content (Join-Path $here "sync-agent.config.json") -Encoding UTF8
# מפתח חדש הוא נושא חדש לפעמון (legacy/bell.server.ts): בלי זה המשימה מחכה על הנושא הישן עד שעה, ולא שומעת צלצול
Remove-Item (Join-Path $here "sync-agent.bell.json") -Force -ErrorAction SilentlyContinue

$script = Join-Path $here "sync-agent.ps1"
$action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$script`""
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 1)
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Hours 2) -StartWhenAvailable
$credential = Get-Credential -UserName "$env:USERDOMAIN\$env:USERNAME" -Message "הסיסמה של המשתמש הזה, כדי שהמשימה תרוץ ברקע"
Register-ScheduledTask -TaskName "Nativ legacy sync" -Action $action -Trigger $trigger -Settings $settings -User $credential.UserName -Password $credential.GetNetworkCredential().Password -RunLevel Limited -Force | Out-Null
Write-Host "המשימה נוצרה. הרצה ראשונה עכשיו..."
powershell -NoProfile -ExecutionPolicy Bypass -File $script -Once -Full
Get-Content (Join-Path $here "sync-agent.log") -Tail 3
