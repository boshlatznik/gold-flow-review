# קריאה בלבד, שלב 2: אילו שדות יש במערכת הישנה ואיפה הם — כדי למפות שדה־שדה.
# לא כותב כלום, לא לישנה ולא לחדשה. מריצים בדיוק כמו את read-old-schema.ps1 (כ־GOLD):
#   powershell -ExecutionPolicy Bypass -File fields.ps1 -server localhost,49212
# התוצאה: old-schema\GOLD_LETTER_PLMS.fields.json ליד הקובץ.
#
# מה נקרא:
# • טבלאות התכונות (tbl_d_PO, tbl_d_Catalog, tbl_d_POStep, tbl_d_POSPO, tbl_d_RouteItem): כל TagDefId — כמה שורות,
#   לכמה רשומות, התיאור שלו ב־tbl_TagDefinitions, ודוגמה אמיתית אחרונה שאינה ריקה.
# • tbl_Catalog (פריטים): 5 שורות לדוגמה ומספר מק״טים. (בשלב 1 דולגה בטעות: "Catalog" מכיל "log".)
# • tbl_PO (פק״עות): שמות לקוח שונים והנפוצים, סטטוסים, טווח תאריכים, דוגמאות למספרי פק״ע.
# • Tbl_PO_Gilion: מספרי הזמנה שונים.

param(
  [string]$Server = "localhost\SQLGOLD",
  [string]$Database = "GOLD_LETTER_PLMS"
)

$ErrorActionPreference = "Stop"
$outDir = $env:USERPROFILE
New-Item -ItemType Directory -Force -Path $outDir | Out-Null

function Query([System.Data.SqlClient.SqlConnection]$cn, [string]$sql) {
  $cmd = $cn.CreateCommand()
  $cmd.CommandText = $sql
  $cmd.CommandTimeout = 300
  $table = New-Object System.Data.DataTable
  $table.Load($cmd.ExecuteReader())
  $list = @()
  foreach ($row in $table.Rows) {
    $obj = [ordered]@{}
    foreach ($col in $table.Columns) {
      $v = $row[$col.ColumnName]
      if ($v -is [DBNull]) { $v = $null }
      elseif ($v -is [datetime]) { $v = $v.ToString("yyyy-MM-ddTHH:mm:ss.fff") }
      elseif ($v -is [string] -and $v.Length -gt 300) { $v = $v.Substring(0, 300) + "..." }
      $obj[$col.ColumnName] = $v
    }
    $list += [pscustomobject]$obj
  }
  return ,$list
}

$cn = New-Object System.Data.SqlClient.SqlConnection "Server=$Server;Database=$Database;Integrated Security=SSPI;ApplicationIntent=ReadOnly;Connect Timeout=15"
$cn.Open()
$result = [ordered]@{ database = $Database; readAt = (Get-Date).ToString("yyyy-MM-ddTHH:mm:ss") }
try {
  $tags = [ordered]@{}
  foreach ($t in @(
      @{ table = "tbl_d_PO"; key = "POID" },
      @{ table = "tbl_d_Catalog"; key = "CatalogID" },
      @{ table = "tbl_d_POStep"; key = "TaglinkUID" },
      @{ table = "tbl_d_POSPO"; key = "TaglinkUID" },
      @{ table = "tbl_d_RouteItem"; key = "TaglinkUID" })) {
    Write-Host "תכונות ב־$($t.table) ..."
    $tags[$t.table] = Query $cn @"
select d.TagDefId,
       count(*) as rows,
       count(distinct d.$($t.key)) as records,
       sum(case when isnull(d.Value, '') = '' then 0 else 1 end) as filled,
       (select top 1 td.Description from tbl_TagDefinitions td where td.TagDefId = d.TagDefId) as description,
       (select top 1 x.Value from $($t.table) x where x.TagDefId = d.TagDefId and isnull(x.Value, '') <> '' order by x.TimeStamp desc) as example,
       (select top 1 x.$($t.key) from $($t.table) x where x.TagDefId = d.TagDefId and isnull(x.Value, '') <> '' order by x.TimeStamp desc) as exampleOf
from $($t.table) d
group by d.TagDefId
order by count(*) desc
"@
  }
  $result.tags = $tags

  Write-Host "פריטים ..."
  $result.catalog = [ordered]@{
    counts = Query $cn "select count(*) as rows, count(distinct CatalogID) as codes, min(Created) as first, max(Created) as last from tbl_Catalog"
    sample = Query $cn "select top 5 * from tbl_Catalog order by Created desc"
    uom    = Query $cn "select UnitofMeasure, count(*) as n from tbl_Catalog group by UnitofMeasure order by n desc"
  }

  Write-Host "פק״עות ..."
  $result.po = [ordered]@{
    counts    = Query $cn "select count(*) as rows, count(distinct POID) as poids, count(distinct CustomerName) as customers, min(Created) as first, max(Created) as last, sum(case when isnull(ParentPOID,'') <> '' then 1 else 0 end) as withParent from tbl_PO"
    status    = Query $cn "select Status, count(*) as n from tbl_PO group by Status order by n desc"
    customers = Query $cn "select top 40 CustomerName, count(*) as n, max(Created) as last from tbl_PO group by CustomerName order by n desc"
    recent    = Query $cn "select top 5 * from tbl_PO order by Created desc"
    routes    = Query $cn "select RouteID, count(*) as n from tbl_PO group by RouteID order by n desc"
  }


  Write-Host "הגדרות תכונות, קבוצות ושיוך לתחנות ..."
  # עמודות נבחרות בלבד: בטבלאות האלה יש גם Password ו־ConnectStr — הן לא נקראות
  $result.tagDefs = Query $cn "select d.TagDefId, cast(d.GroupUID as varchar(40)) as GroupUID, d.Label, d.Description, d.LongDescription, d.ControlType, d.LimitToList, d.DefaultValue, d.Visible, d.SortOrder from tbl_TagDefinitions d order by d.SortOrder"
  $result.groups = Query $cn "select cast(GroupUID as varchar(40)) as GroupUID, GroupID, CategoryType, Sequence_No from tbl_Groups"
  $result.members = Query $cn "select m.TagDefId, m.Item, m.SortOrder from tbl_TagDefinitions_Members m order by m.TagDefId, m.SortOrder"
  $result.tagLinks = Query $cn "select l.AssociationType, td.TagDefId, cast(l.UID1 as varchar(40)) as UID1, cast(l.UID2 as varchar(40)) as UID2, l.Label, l.Description, l.SortOrder from tbl_TagLinks l left join tbl_TagDefinitions td on td.TagDefUID = l.TagDefUID"
  $result.routeSteps = Query $cn "select cast(StepUID as varchar(40)) as StepUID, cast(RouteUID as varchar(40)) as RouteUID, StepID, Description from tbl_RouteSteps"
  $result.stepTags = Query $cn "select d.StepID, d.TagDefId, count(*) as n from tbl_d_Step d group by d.StepID, d.TagDefId order by d.StepID"
  $result.initSteps = Query $cn "select Code, Description, WC, OperTypeCode, OperTypeDesc, FullNameWC from InitSteps"

  Write-Host "גיליון ..."
  $result.gilion = Query $cn "select count(*) as rows, count(distinct OrderNumber) as orders, count(distinct GilionPOID) as gilions, count(distinct Customer) as customers from Tbl_PO_Gilion"
} finally {
  $cn.Close()
}
$result | ConvertTo-Json -Depth 6 | Out-File -Encoding utf8 (Join-Path $outDir "$Database.fields.json")
Write-Host "סיום. הקובץ ב־$outDir"
