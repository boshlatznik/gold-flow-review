# בדיקת התאמה: המערכת הישנה מול החדשה. קורא בלבד מהישנה (כמו סוכן הסנכרון) ושולח לחדשה להשוואה.
# בודק: קומבינציות (C) והבנים שלהן (E), מאפייני התחנות של כל פקע, תגים שאין להם מקום בחדשה,
# ויח׳ בגיליון וחיתוך (פ.גיליון) של כל הפקעות — גם שנפתחו בחדשה (מול הפקע הישנה האחרונה עם אותו מק״ט).
# הרצה: powershell -ExecutionPolicy Bypass -File verify.ps1   (הדוח נשמר ב־verify-report.txt)

$ErrorActionPreference = "Stop"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$here = $PSScriptRoot
$config = Get-Content (Join-Path $here "sync-agent.config.json") -Raw | ConvertFrom-Json
$state = Get-Content (Join-Path $here "sync-agent.state.json") -Raw | ConvertFrom-Json

function Token() {
  $secure = (Get-Content (Join-Path $here "sync-agent.token") -Raw).Trim() | ConvertTo-SecureString
  return [System.Net.NetworkCredential]::new("", $secure).Password
}

function Post([string]$action, $body) {
  $json = $body | ConvertTo-Json -Depth 6 -Compress
  $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
  return Invoke-RestMethod -Method Post -Uri "$($config.url.TrimEnd('/'))/api/legacy-sync/$action" -Headers @{ Authorization = "Bearer $(Token)" } -ContentType "application/json; charset=utf-8" -Body $bytes -TimeoutSec 300
}

function Query([string]$sql, [hashtable]$params = @{}) {
  $cn = New-Object System.Data.SqlClient.SqlConnection "Server=$($config.server);Database=$($config.database);Integrated Security=SSPI;ApplicationIntent=ReadOnly;Connect Timeout=15"
  $cn.Open()
  try {
    $cmd = $cn.CreateCommand()
    $cmd.CommandText = $sql
    $cmd.CommandTimeout = 300
    foreach ($k in $params.Keys) { [void]$cmd.Parameters.AddWithValue($k, $params[$k]) }
    $table = New-Object System.Data.DataTable
    $table.Load($cmd.ExecuteReader())
    $rows = New-Object System.Collections.Generic.List[object]
    foreach ($row in $table.Rows) {
      $obj = [ordered]@{}
      foreach ($col in $table.Columns) {
        $v = $row[$col.ColumnName]
        if ($v -is [DBNull]) { $v = $null } elseif ($v -is [decimal]) { $v = [double]$v } elseif ($v -is [datetime]) { $v = $v.ToString("yyyy-MM-dd") }
        $obj[$col.ColumnName] = $v
      }
      $rows.Add([pscustomobject]$obj)
    }
    return ,($rows.ToArray())
  } finally { $cn.Close() }
}

$tagsCol = "(select d.TagDefId + nchar(8658) + replace(replace(isnull(d.Value, ''), nchar(8214), ' '), nchar(8658), ' ') + nchar(8214) from tbl_d_PO d where d.POID = p.POID and isnull(d.Value, '') <> '' for xml path(''), type).value('.', 'nvarchar(max)') as Tags"
$p = @{ "@cutoff" = [datetime]$state.cutoff }
$pos = Query @"
with chosen as (
  select p.POID from tbl_PO p where p.Created >= @cutoff
     or (p.Status <> 'Deleted' and exists (select 1 from tbl_d_PO t where t.POID = p.POID and t.TagDefId = 'Customer_Order_Number') and exists (select 1 from tbl_d_PO t where t.POID = p.POID and t.TagDefId = 'PO_ITEMS_IN_SHEET') and exists (select 1 from tbl_d_PO t where t.POID = p.POID and t.TagDefId = 'PO_PRE_PRESS') and exists (select 1 from tbl_d_PO t where t.POID = p.POID and t.TagDefId = 'PO_Type') and exists (select 1 from tbl_POSteps s where s.POID = p.POID and s.Status <> 'Closed' and s.RouteID = 'MASTER' and exists (select 1 from tbl_RouteSteps rs join tbl_Routes ro on ro.RouteUID = rs.RouteUID where rs.StepID = s.StepID and ro.RouteID = s.RouteID)))
     or (p.Status <> 'Deleted' and exists (select 1 from tbl_d_PO r where r.POID = p.POID and r.TagDefId = 'PO_REL' and r.Value <> 'true') and exists (select 1 from tbl_d_PO t where t.POID = p.POID and t.TagDefId = 'PO_TYPE') and exists (select 1 from tbl_d_PO t where t.POID = p.POID and t.TagDefId = 'Customer_Order_Number') and exists (select 1 from tbl_d_PO t where t.POID = p.POID and t.TagDefId = 'PO_PRE_PRESS') and exists (select 1 from tbl_d_PO t where t.POID = p.POID and t.TagDefId = 'PO_ORIGINAL_QTY') and exists (select 1 from tbl_d_PO t where t.POID = p.POID and t.TagDefId = 'PO_ITEMS_IN_SHEET'))
)
select p.POID, $tagsCol from tbl_PO p where p.POID in (select POID from chosen) and p.Status <> 'Deleted'
"@ $p
# כל שורות הגיליון של קומבינציות שאחת מהן (C או E) בקבוצה
$gilion = Query @"
with chosen as (
  select p.POID from tbl_PO p where p.Created >= @cutoff
     or (p.Status <> 'Deleted' and exists (select 1 from tbl_d_PO t where t.POID = p.POID and t.TagDefId = 'Customer_Order_Number') and exists (select 1 from tbl_d_PO t where t.POID = p.POID and t.TagDefId = 'PO_ITEMS_IN_SHEET') and exists (select 1 from tbl_d_PO t where t.POID = p.POID and t.TagDefId = 'PO_PRE_PRESS') and exists (select 1 from tbl_d_PO t where t.POID = p.POID and t.TagDefId = 'PO_Type') and exists (select 1 from tbl_POSteps s where s.POID = p.POID and s.Status <> 'Closed' and s.RouteID = 'MASTER' and exists (select 1 from tbl_RouteSteps rs join tbl_Routes ro on ro.RouteUID = rs.RouteUID where rs.StepID = s.StepID and ro.RouteID = s.RouteID)))
     or (p.Status <> 'Deleted' and exists (select 1 from tbl_d_PO r where r.POID = p.POID and r.TagDefId = 'PO_REL' and r.Value <> 'true') and exists (select 1 from tbl_d_PO t where t.POID = p.POID and t.TagDefId = 'PO_TYPE') and exists (select 1 from tbl_d_PO t where t.POID = p.POID and t.TagDefId = 'Customer_Order_Number') and exists (select 1 from tbl_d_PO t where t.POID = p.POID and t.TagDefId = 'PO_PRE_PRESS') and exists (select 1 from tbl_d_PO t where t.POID = p.POID and t.TagDefId = 'PO_ORIGINAL_QTY') and exists (select 1 from tbl_d_PO t where t.POID = p.POID and t.TagDefId = 'PO_ITEMS_IN_SHEET'))
)
select g.POID, g.GilionPOID, g.PoType, g.MultQty, g.RequestedQTY, (select top 1 x.Status from tbl_PO x where x.POID = g.POID) as POStatus, (select top 1 x.Created from tbl_PO x where x.POID = g.POID) as POCreated from Tbl_PO_Gilion g
where g.GilionPOID in (select GilionPOID from Tbl_PO_Gilion where POID in (select POID from chosen) or GilionPOID in (select POID from chosen))
"@ $p
$tagDefs = Query "select TagDefId, count(*) as N from tbl_d_PO where isnull(Value, '') not in ('', nchar(1500) + nchar(1488)) group by TagDefId"
$prioSample = Query "select top 15 d.Value, s.StepID, count(*) as N from tbl_d_POStep d left join tbl_POSteps s on s.POSUID = d.POSUID where d.TagDefId = 'OrderPriority' group by d.Value, s.StepID order by count(*) desc"
$prioOpen = Query "select top 15 d.POID, s.StepID, s.Status, d.Value from tbl_d_POStep d join tbl_POSteps s on s.POSUID = d.POSUID where d.TagDefId = 'OrderPriority' and s.Status <> 'Closed' and s.RouteID = 'MASTER' order by d.POID desc"
$stepTagDefs = Query "select TagDefId, count(*) as N from tbl_d_POStep where isnull(Value, '') not in ('', '.') group by TagDefId"

$lines = New-Object System.Collections.Generic.List[string]
$size = 300
for ($i = 0; $i -lt [Math]::Max(1, $pos.Count); $i += $size) {
  $body = @{ pos = @($pos[$i..([Math]::Min($i + $size - 1, $pos.Count - 1))]) }
  if ($i -eq 0) { $body["gilion"] = @($gilion); $body["tagDefs"] = @($tagDefs); $body["stepTagDefs"] = @($stepTagDefs); $body["prioSample"] = @($prioSample); $body["prioOpen"] = @($prioOpen); $body["first"] = $true }
  $r = Post "verify" $body
  foreach ($l in $r.lines) { $lines.Add([string]$l) }
}
# יח׳ בגיליון וחיתוך: לכל פקע בשלוש השנים האחרונות — "יח.לגיליון" (PO_ITEMS_IN_SHEET) ו"פ.גיליון" (CU_SPLIT_GILION).
# החדשה משווה: פקע שיובאה — מול עצמה; פקע שנפתחה בחדשה / מסך הפתיחה — מול הפקע הישנה האחרונה עם אותו מק״ט.
$sheetRows = Query @"
select p.POID, isnull(p.CatalogID, '') as CatalogID, p.Created,
  (select top 1 d.Value from tbl_d_PO d where d.POID = p.POID and d.TagDefId = 'PO_ITEMS_IN_SHEET') as Items,
  (select top 1 d.Value from tbl_d_PO d where d.POID = p.POID and d.TagDefId = 'CU_SPLIT_GILION') as Split
from tbl_PO p where p.Status <> 'Deleted' and p.Created >= dateadd(year, -3, getdate())
order by p.CatalogID, p.Created
"@
Write-Host "sheet rows: $($sheetRows.Count)"
$chunk = New-Object System.Text.StringBuilder
$n = 0
$lastItem = $null
foreach ($r in $sheetRows) {
  $item = [string]$r.CatalogID
  # חבילה נסגרת רק בין מק״טים — כל הפקעות של מק״ט באותה חבילה
  if ($n -ge 4000 -and $item -ne $lastItem) {
    $res = Post "verify" @{ sheets = $chunk.ToString() }
    foreach ($l in $res.lines) { $lines.Add([string]$l) }
    [void]$chunk.Clear(); $n = 0
  }
  $clean = { param($v) ([string]$v) -replace "[\t\r\n]", " " }
  [void]$chunk.Append((& $clean $r.POID) + "`t" + (& $clean $item) + "`t" + (& $clean $r.Created) + "`t" + (& $clean $r.Items) + "`t" + (& $clean $r.Split) + "`n")
  $n++; $lastItem = $item
}
if ($n -gt 0) {
  $res = Post "verify" @{ sheets = $chunk.ToString() }
  foreach ($l in $res.lines) { $lines.Add([string]$l) }
}

$lines | Set-Content -Path (Join-Path $here "verify-report.txt") -Encoding UTF8
$lines | ForEach-Object { Write-Host $_ }
