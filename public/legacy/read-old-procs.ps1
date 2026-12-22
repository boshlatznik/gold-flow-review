# קריאה בלבד, שלב 3: הקוד של הפרוצדורות, ה־views והפונקציות במערכת הישנה — לא נתונים.
# שם יושבת הלוגיקה (האתר רק קורא להן בשם), והיא עונה על משמעות השדות: הזמנת לקוח, גיליון, Rework, PoType ועוד.
# לא כותב כלום. מריצים כמו את read-old-schema.ps1 (כ־GOLD, באותו חלון):
#   powershell -ExecutionPolicy Bypass -File read-old-procs.ps1 -Server "tcp:10.20.30.163,49212"
# התוצאה: old-schema\GOLD_LETTER_PLMS.procs.json (שם, סוג, תאריך שינוי, והקוד).
# שורות עם סיסמה או מחרוזת חיבור מוסתרות לפני השמירה.

param(
  [string]$Server = "localhost\SQLGOLD",
  [string]$Database = "GOLD_LETTER_PLMS"
)

$ErrorActionPreference = "Stop"
$outDir = $env:USERPROFILE
New-Item -ItemType Directory -Force -Path $outDir | Out-Null

$cn = New-Object System.Data.SqlClient.SqlConnection "Server=$Server;Database=$Database;Integrated Security=SSPI;ApplicationIntent=ReadOnly;Connect Timeout=15"
$cn.Open()
try {
  $cmd = $cn.CreateCommand()
  $cmd.CommandTimeout = 300
  $cmd.CommandText = @"
select s.name as [schema], o.name as [name], o.type_desc as [type], o.modify_date as [modified], m.definition as [code]
from sys.sql_modules m
join sys.objects o on o.object_id = m.object_id
join sys.schemas s on s.schema_id = o.schema_id
where o.is_ms_shipped = 0
order by o.type_desc, o.name
"@
  $table = New-Object System.Data.DataTable
  $table.Load($cmd.ExecuteReader())
  $list = New-Object System.Collections.Generic.List[object]
  foreach ($row in $table.Rows) {
    $code = [string]$row["code"]
    # סיסמאות ומחרוזות חיבור לא יוצאות מהשרת
    $code = [regex]::Replace($code, "(?im)^.*(password|pwd\s*=|user id\s*=|connectionstring).*$", "-- [הוסתר]")
    $list.Add([pscustomobject]@{
      schema   = [string]$row["schema"]
      name     = [string]$row["name"]
      type     = [string]$row["type"]
      modified = ([datetime]$row["modified"]).ToString("yyyy-MM-dd")
      code     = $code
    })
  }
  [pscustomobject]@{ database = $Database; readAt = (Get-Date).ToString("yyyy-MM-ddTHH:mm:ss"); count = $list.Count; modules = $list.ToArray() } |
    ConvertTo-Json -Depth 4 | Out-File -Encoding utf8 (Join-Path $outDir "$Database.procs.json")
  Write-Host "נקראו $($list.Count) פרוצדורות / views / פונקציות. הקובץ ב־$outDir"
} finally {
  $cn.Close()
}
