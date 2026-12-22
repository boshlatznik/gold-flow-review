<#
  GOLD FLOW · פרטי לקוחות מחשבשבת — קריאה בלבד
  ==============================================
  בעלים, 1.11.2026: "אתה תמשוך את כל מה שצריך מהחשבשבת בעצמך" (א. לקוח כב — הכרטיס ב־GOLD FLOW היה ריק).
  מריצים על השרת שבו ה־SQL של חשבשבת (MAIN_SERVER), משתמש רגיל:
    irm https://gold-mes.vercel.app/hashavshevet/hash-customers.ps1 -OutFile $env:TEMP\hash-customers.ps1; powershell -ExecutionPolicy Bypass -File $env:TEMP\hash-customers.ps1

  מה נקרא (רק קריאה — לא כותב לחשבשבת): כרטיסי הלקוחות (קוד מיון 1xx) — מפתח, שם, ח.פ., טלפונים, אימייל, כתובת, עיר,
  מיקוד, ארץ, תנאי התשלום (CreditTerms לפי הקוד שבכרטיס), הסוכן (מספר, שם ופעיל — AgentWarehouseNames, Sort=1; בעלים
  1.11: "כל פרטי הלקוח כולל הסוכן / ח.פ.") ותאריך המסמך האחרון של הלקוח. לא נקראים פרטי בנק, אשראי וסיסמה.
  התוצאה: gold-flow-hash-customers.csv על שולחן העבודה — מעלים אותו ב־GOLD FLOW: ניהול ← ספקים ולקוחות ← פרטי לקוחות מחשבשבת.
#>
param(
  [string]$Server = "localhost\WIZSOFT",
  [string]$Database = "OT2016",
  # בדיקה: לאן לכתוב (ברירת מחדל — שולחן העבודה), ובלי "Enter לסגירה"
  [string]$OutFile = "",
  [switch]$Quiet
)

$ErrorActionPreference = "Stop"
$file = if ($OutFile) { $OutFile } else { Join-Path ([Environment]::GetFolderPath("Desktop")) "gold-flow-hash-customers.csv" }
$sql = @"
select a.AccountKey, a.FullName, a.SortGroup, a.TaxFileNum, a.Phone, a.SPhone, a.Fax, a.EMail, a.Address, a.City, a.Zip, a.Country,
  a.CreditTermsCode, t.Details as CreditTerms, t.Month as TermsMonth, t.Days as TermsDays,
  a.Agent, n.Name as AgentName, case when n.Active = 0 then 0 else 1 end as AgentActive,
  (select max(s.ValueDate) from dbo.Stock s where s.AccountKey = a.AccountKey) as LastDoc
from dbo.Accounts a
left join dbo.AgentWarehouseNames n on n.Sort = 1 and n.NameID = a.Agent
outer apply (select top 1 c.Details, c.Month, c.Days from dbo.CreditTerms c where c.CreditTermsCode = a.CreditTermsCode order by c.ID) t
where a.SortGroup between 100 and 199
order by a.AccountKey
"@
Write-Host "GOLD FLOW · פרטי לקוחות מחשבשבת (קריאה בלבד)" -ForegroundColor Cyan
try {
  $cn = New-Object System.Data.SqlClient.SqlConnection "Server=$Server;Database=$Database;Integrated Security=True;Connect Timeout=8;Application Name=GOLD FLOW hash-customers (read only)"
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
