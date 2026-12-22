<#
  GOLD FLOW · סוכנים מחשבשבת — קריאה בלבד
  ========================================
  בעלים, 29.10.2026: "התאמת הסוכנים מהחשבשבת לתוך GOLD FLOW - תשייך כל לקוח לסוכן שלו". מריצים על השרת שבו
  ה־SQL של חשבשבת (MAIN_SERVER), משתמש רגיל:
    irm https://gold-mes.vercel.app/hashavshevet/hash-agents.ps1 -OutFile $env:TEMP\hash-agents.ps1; powershell -ExecutionPolicy Bypass -File $env:TEMP\hash-agents.ps1

  מה נקרא (רק קריאה — לא כותב לחשבשבת): כרטיסי הלקוחות (קוד מיון 1xx) — מפתח, שם, ח.פ., עיר, מספר הסוכן בכרטיס ושמו
  (טבלת AgentWarehouseNames, Sort=1), האם הסוכן פעיל, ותאריך המסמך האחרון של הלקוח.
  התוצאה: gold-flow-hash-agents.csv על שולחן העבודה — מעלים אותו ב־GOLD FLOW: ניהול ← ספקים ולקוחות ← סוכנים מחשבשבת.
#>
param(
  [string]$Server = "localhost\WIZSOFT",
  [string]$Database = "OT2016",
  # בדיקה: לאן לכתוב (ברירת מחדל — שולחן העבודה), ובלי "Enter לסגירה"
  [string]$OutFile = "",
  [switch]$Quiet
)

$ErrorActionPreference = "Stop"
$file = if ($OutFile) { $OutFile } else { Join-Path ([Environment]::GetFolderPath("Desktop")) "gold-flow-hash-agents.csv" }
$sql = @"
select a.AccountKey, a.FullName, a.TaxFileNum, a.City, a.Agent, n.Name as AgentName,
  case when n.Active = 0 then 0 else 1 end as AgentActive,
  (select max(s.ValueDate) from dbo.Stock s where s.AccountKey = a.AccountKey) as LastDoc
from dbo.Accounts a
left join dbo.AgentWarehouseNames n on n.Sort = 1 and n.NameID = a.Agent
where a.SortGroup between 100 and 199
order by a.AccountKey
"@
Write-Host "GOLD FLOW · סוכנים מחשבשבת (קריאה בלבד)" -ForegroundColor Cyan
try {
  $cn = New-Object System.Data.SqlClient.SqlConnection "Server=$Server;Database=$Database;Integrated Security=True;Connect Timeout=8;Application Name=GOLD FLOW hash-agents (read only)"
  $cn.Open()
  $cmd = $cn.CreateCommand()
  $cmd.CommandText = $sql
  $cmd.CommandTimeout = 120
  $table = New-Object System.Data.DataTable
  $table.Load($cmd.ExecuteReader())
  $cn.Close()
  $table | Export-Csv -Path $file -NoTypeInformation -Encoding UTF8
  Write-Host "נכתב: $file ($($table.Rows.Count) לקוחות)" -ForegroundColor Green
} catch {
  Write-Host "לא הצלחתי לקרוא מחשבשבת: $($_.Exception.Message)" -ForegroundColor Red
}
if (-not $Quiet) { Read-Host "Enter לסגירה" | Out-Null }
