# קריאה בלבד מהמערכת הישנה (SQL Server, SQLGOLD) — לא כותב כלום, לא לישנה ולא לחדשה.
# מריצים על Gold-server כמשתמש GOLD:
#   powershell -ExecutionPolicy Bypass -File read-old-schema.ps1
# התוצאה: תיקייה old-schema ליד הקובץ, עם קובץ JSON לכל מסד נתונים. מעבירים אותה למחשב של המערכת החדשה.
#
# מה נקרא: רשימת הטבלאות, מספר שורות, מפתח ראשי, מפתחות זרים, עמודות וסוגים, ו־3 שורות לדוגמה לכל טבלה.
# מה מדולג: מסדי מערכת (master, model, msdb, tempdb) וטבלאות שהשם שלהן נראה כמו לוג, גיבוי או מערכת.

param(
  [string]$Server = "localhost\SQLGOLD",
  [int]$SampleRows = 3
)

$ErrorActionPreference = "Stop"
$outDir = Join-Path $PSScriptRoot "old-schema"
New-Item -ItemType Directory -Force -Path $outDir | Out-Null

function Query([System.Data.SqlClient.SqlConnection]$cn, [string]$sql) {
  $cmd = $cn.CreateCommand()
  $cmd.CommandText = $sql
  $cmd.CommandTimeout = 120
  $table = New-Object System.Data.DataTable
  $table.Load($cmd.ExecuteReader())
  return ,$table
}

function Rows($table) {
  $list = @()
  foreach ($row in $table.Rows) {
    $obj = [ordered]@{}
    foreach ($col in $table.Columns) {
      $v = $row[$col.ColumnName]
      if ($v -is [DBNull]) { $v = $null }
      elseif ($v -is [byte[]]) { $v = "<binary $($v.Length) bytes>" }
      elseif ($v -is [datetime]) { $v = $v.ToString("yyyy-MM-ddTHH:mm:ss.fff") }
      elseif ($v -is [string] -and $v.Length -gt 300) { $v = $v.Substring(0, 300) + "…" }
      $obj[$col.ColumnName] = $v
    }
    $list += [pscustomobject]$obj
  }
  return ,$list
}

$skip = '(?i)(^sys|^dt_|^MSpeer|^MSpub|(?<!cata)log|audit|backup|_bak|bak_|_old$|^tmp|^temp|history_?$|trace|sysdiagram)'

$master = New-Object System.Data.SqlClient.SqlConnection "Server=$Server;Integrated Security=SSPI;ApplicationIntent=ReadOnly;Connect Timeout=15"
$master.Open()
$who = (Query $master "select SUSER_SNAME() as login, @@SERVERNAME as server, @@VERSION as version").Rows[0]
Write-Host "מחובר כ־$($who.login) לשרת $($who.server)"
$dbs = Query $master "select name from sys.databases where database_id > 4 and state_desc = 'ONLINE' and HAS_DBACCESS(name) = 1 order by name"
$master.Close()

foreach ($dbRow in $dbs.Rows) {
  $db = $dbRow.name
  Write-Host "קורא את $db ..."
  $cn = New-Object System.Data.SqlClient.SqlConnection "Server=$Server;Database=$db;Integrated Security=SSPI;ApplicationIntent=ReadOnly;Connect Timeout=15"
  $cn.Open()
  try {
    $tables = Query $cn @"
select s.name as [schema], t.name as [table],
       (select sum(p.rows) from sys.partitions p where p.object_id = t.object_id and p.index_id in (0, 1)) as [rows]
from sys.tables t join sys.schemas s on s.schema_id = t.schema_id
where t.is_ms_shipped = 0
order by s.name, t.name
"@
    $columns = Rows (Query $cn @"
select s.name as [schema], t.name as [table], c.column_id as pos, c.name as [column], ty.name as [type],
       c.max_length, c.precision, c.scale, c.is_nullable, c.is_identity
from sys.columns c
join sys.tables t on t.object_id = c.object_id
join sys.schemas s on s.schema_id = t.schema_id
join sys.types ty on ty.user_type_id = c.user_type_id
where t.is_ms_shipped = 0
order by s.name, t.name, c.column_id
"@)
    $keys = Rows (Query $cn @"
select s.name as [schema], t.name as [table], i.name as [key], i.is_primary_key, i.is_unique, c.name as [column], ic.key_ordinal
from sys.indexes i
join sys.tables t on t.object_id = i.object_id
join sys.schemas s on s.schema_id = t.schema_id
join sys.index_columns ic on ic.object_id = i.object_id and ic.index_id = i.index_id
join sys.columns c on c.object_id = ic.object_id and c.column_id = ic.column_id
where t.is_ms_shipped = 0 and (i.is_primary_key = 1 or i.is_unique = 1)
order by s.name, t.name, i.name, ic.key_ordinal
"@)
    $foreign = Rows (Query $cn @"
select fk.name as [fk], ps.name as [schema], pt.name as [table], pc.name as [column],
       rs.name as [refSchema], rt.name as [refTable], rc.name as [refColumn]
from sys.foreign_key_columns k
join sys.foreign_keys fk on fk.object_id = k.constraint_object_id
join sys.tables pt on pt.object_id = k.parent_object_id
join sys.schemas ps on ps.schema_id = pt.schema_id
join sys.columns pc on pc.object_id = k.parent_object_id and pc.column_id = k.parent_column_id
join sys.tables rt on rt.object_id = k.referenced_object_id
join sys.schemas rs on rs.schema_id = rt.schema_id
join sys.columns rc on rc.object_id = k.referenced_object_id and rc.column_id = k.referenced_column_id
order by ps.name, pt.name, fk.name
"@)
    $result = @()
    foreach ($t in $tables.Rows) {
      $name = "$($t.schema).$($t.table)"
      $skipped = $t.table -match $skip
      $sample = @()
      if (-not $skipped -and $SampleRows -gt 0) {
        # עמודות סיסמה / מפתח לא נקראות לעולם
        $safe = ($columns | Where-Object { $_.schema -eq $t.schema -and $_.table -eq $t.table -and $_.column -notmatch '(?i)pass|pwd|secret|token|hash' } | ForEach-Object { "[" + $_.column + "]" }) -join ", "
        if ($safe) { $sample = Rows (Query $cn "select top ($SampleRows) $safe from [$($t.schema)].[$($t.table)]") }
      }
      $result += [pscustomobject]@{
        table   = $name
        rows    = [int64]($(if ($t.rows -is [DBNull]) { 0 } else { $t.rows }))
        skipped = $skipped
        sample  = $sample
      }
    }
    [pscustomobject]@{
      database = $db
      readAt   = (Get-Date).ToString("yyyy-MM-ddTHH:mm:ss")
      login    = $who.login
      tables   = $result
      columns  = $columns
      keys     = $keys
      foreign  = $foreign
    } | ConvertTo-Json -Depth 6 | Out-File -Encoding utf8 (Join-Path $outDir "$db.json")
  } finally {
    $cn.Close()
  }
}
Write-Host "סיום. הקבצים ב־$outDir"
