# סוכן הסנכרון: מהמערכת הישנה (SQL Server, SQLGOLD) לחדשה, בכיוון אחד. רץ ב־Gold-server כ־GOLD כל דקה (משימה מתוזמנת).
#
# קורא בלבד מהמערכת הישנה ושולח לחדשה ל־/api/legacy-sync/ עם המפתח שנוצר במסך ניהול → מערכת ישנה.
# • המפתח נשמר מוצפן (DPAPI): רק המשתמש שהתקין, ובמחשב הזה, יכול לפענח אותו. לא נשמר כטקסט.
# • הרצה יבשה (dry): ריצה מלאה אחת לחצי שעה. השרת מחשב מה ייכנס ומה ייעצר, ולא כותב נתונים.
# • כתיבה (live): בכל דקה רק מה שהשתנה מאז הריצה הקודמת (עם 5 דקות חפיפה), ופעם בלילה ריצה מלאה.
# • עצמאית (standalone): האתר אומר בכל פנייה מתי לחזור (rules/legacy-next.ts). עד אז הריצה של כל דקה רק שואלת את הפעמון (ntfy) ויוצאת: בלי אתר, בלי SQL ובלי שורה ביומן.
#   צלצלו, הגיע הזמן, או שהפעמון לא עונה: ריצה רגילה. הרצה ידנית (-Once, -Full, -DiesOnly, -PantonesOnly) תמיד רצה.
#   כמה פעמים ברצף הפעמון לא ענה נשלח לאתר עם הפנייה, ומוצג במסך מערכת ישנה: פעמון שנפל לא מעכב דבר, אבל גם לא חוסך, וזה צריך להיראות.
#
# התקנה: install-sync-agent.ps1. הרצה ידנית לבדיקה: powershell -ExecutionPolicy Bypass -File sync-agent.ps1 -Once

param(
  [switch]$Once,
  [switch]$Full,
  # מחסן מבלטים: רק סיכום ה־DOT מכל ההיסטוריה (בלי פקעות) — לרשימת המבלטים והזריקה
  [switch]$DiesOnly,
  # מחסן צבע: רק הפנטונים (המאפיין "צבעים", PR_CLR) בפקעות של שלוש השנים האחרונות (בלי פקעות)
  [switch]$PantonesOnly
)

$ErrorActionPreference = "Stop"
# Vercel דורש TLS 1.2; ב־Windows PowerShell 5.1 זה לא תמיד ברירת המחדל
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$here = $PSScriptRoot
$config = Get-Content (Join-Path $here "sync-agent.config.json") -Raw | ConvertFrom-Json
$stateFile = Join-Path $here "sync-agent.state.json"
$logFile = Join-Path $here "sync-agent.log"
# אצווה קטנה: בשעות העבודה כל אצווה של 200 לקחה כ־40 שניות, ואחת נתקעה מעבר לזמן ההמתנה
$batchSize = 100
# הפעמון (בעלים 4.11.2026: הסוכן מצטרף לפעמון). קובץ משלו: מה שקורה לו לא נוגע במצב הסנכרון, ולהפך.
# הרצה ידנית לא קוראת ולא כותבת אותו: היא רצה תמיד, ולפעמים כמשתמש אחר, שקובץ שלו המשימה לא הייתה יכולה לכתוב
$bellFile = Join-Path $here "sync-agent.bell.json"
# config.bell: רק לבדיקות
$bellUrl = if ($config.bell) { ([string]$config.bell).TrimEnd('/') } else { "https://ntfy.sh" }
# לא מאמינים להמתנה של יותר משעתיים, או לשעה של פנייה שעוד לא הגיעה (השעון הוחזר לאחור): באג באתר או שעון שקפץ לא ישאירו את המיילים בלי דופק
$bellMaxSeconds = 7200
$scheduled = -not ($Once -or $Full -or $DiesOnly -or $PantonesOnly)
$script:hello = $null
$script:helloAt = 0

function Log([string]$text) {
  $line = "{0} {1}" -f (Get-Date -Format "yyyy-MM-dd HH:mm:ss"), $text
  if ($Once) { Write-Host $line }
  # היומן לא עוצר ריצה: קובץ תפוס (המשימה המתוזמנת) או של משתמש אחר — כותבים ליומן של המשתמש הזה
  try {
    Add-Content -Path $logFile -Value $line -Encoding UTF8 -ErrorAction Stop
    if ((Get-Item $logFile).Length -gt 5MB) { Move-Item $logFile "$logFile.1" -Force }
  } catch {
    try { Add-Content -Path (Join-Path $here ("sync-agent." + $env:USERNAME + ".log")) -Value $line -Encoding UTF8 -ErrorAction Stop } catch {}
  }
}

function Token() {
  $secure = (Get-Content (Join-Path $here "sync-agent.token") -Raw).Trim() | ConvertTo-SecureString
  return [System.Net.NetworkCredential]::new("", $secure).Password
}

function Post([string]$action, $body) {
  $json = $body | ConvertTo-Json -Depth 6 -Compress
  $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
  $headers = @{ Authorization = "Bearer $(Token)" }
  try {
    return Invoke-RestMethod -Method Post -Uri "$($config.url.TrimEnd('/'))/api/legacy-sync/$action" -Headers $headers -ContentType "application/json; charset=utf-8" -Body $bytes -TimeoutSec 300
  } catch {
    # הודעת השגיאה של השרת (לא רק הסטטוס)
    $detail = if ($_.ErrorDetails -and $_.ErrorDetails.Message) { $_.ErrorDetails.Message } else { "" }
    throw ("{0} {1}" -f $_.Exception.Message, $detail)
  }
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
        if ($v -is [DBNull]) { $v = $null }
        elseif ($v -is [datetime]) { $v = $v.ToString("yyyy-MM-ddTHH:mm:ss.fff") }
        elseif ($v -is [decimal]) { $v = [double]$v }
        elseif ($v -is [guid]) { $v = $v.ToString() }
        $obj[$col.ColumnName] = $v
      }
      $rows.Add([pscustomobject]$obj)
    }
    return ,($rows.ToArray())
  } finally {
    $cn.Close()
  }
}

$poColumns = "cast(POUID as varchar(40)) as POUID, POID, CatalogID, RequestedQty, Status, Created, AvailTime, StartTime, EndTime, UserID, EndUserID, RequestedDate, CustomerName, ParentPOID, LotID, (select top 1 d.Value from tbl_d_PO d where d.POID = p.POID and d.TagDefId = 'Customer_Order_Number') as CustomerOrderNumber, (select d.TagDefId + nchar(8658) + replace(replace(isnull(d.Value, ''), nchar(8214), ' '), nchar(8658), ' ') + nchar(8214) from tbl_d_PO d where d.POID = p.POID and isnull(d.Value, '') <> '' for xml path(''), type).value('.', 'nvarchar(max)') as Tags, case when p.Status <> 'Deleted' and exists (select 1 from tbl_d_PO t where t.POID = p.POID and t.TagDefId = 'Customer_Order_Number') and exists (select 1 from tbl_d_PO t where t.POID = p.POID and t.TagDefId = 'PO_ITEMS_IN_SHEET') and exists (select 1 from tbl_d_PO t where t.POID = p.POID and t.TagDefId = 'PO_PRE_PRESS') and exists (select 1 from tbl_d_PO t where t.POID = p.POID and t.TagDefId = 'PO_Type') and exists (select 1 from tbl_POSteps s where s.POID = p.POID and s.Status <> 'Closed' and s.RouteID = 'MASTER' and exists (select 1 from tbl_RouteSteps rs join tbl_Routes ro on ro.RouteUID = rs.RouteUID where rs.StepID = s.StepID and ro.RouteID = s.RouteID)) then 1 else 0 end as AtStation, case when p.Status <> 'Deleted' and exists (select 1 from tbl_d_PO t where t.POID = p.POID and t.TagDefId = 'Customer_Order_Number') and exists (select 1 from tbl_d_PO t where t.POID = p.POID and t.TagDefId = 'PO_ITEMS_IN_SHEET') and exists (select 1 from tbl_d_PO t where t.POID = p.POID and t.TagDefId = 'PO_PRE_PRESS') and exists (select 1 from tbl_d_PO t where t.POID = p.POID and t.TagDefId = 'PO_Type') and exists (select 1 from tbl_POSteps s where s.POID = p.POID and s.Status <> 'Closed' and s.RouteID = 'MASTER' and exists (select 1 from tbl_RouteSteps rs join tbl_Routes ro on ro.RouteUID = rs.RouteUID where rs.StepID = s.StepID and ro.RouteID = s.RouteID)) then (select distinct s.StepID + nchar(8214) from tbl_POSteps s where s.POID = p.POID and s.Status <> 'Closed' and s.RouteID = 'MASTER' and exists (select 1 from tbl_RouteSteps rs join tbl_Routes ro on ro.RouteUID = rs.RouteUID where rs.StepID = s.StepID and ro.RouteID = s.RouteID) for xml path(''), type).value('.', 'nvarchar(max)') else '' end as OpenSteps, case when p.Status <> 'Deleted' and exists (select 1 from tbl_d_PO r where r.POID = p.POID and r.TagDefId = 'PO_REL' and r.Value <> 'true') and exists (select 1 from tbl_d_PO t where t.POID = p.POID and t.TagDefId = 'PO_TYPE') and exists (select 1 from tbl_d_PO t where t.POID = p.POID and t.TagDefId = 'Customer_Order_Number') and exists (select 1 from tbl_d_PO t where t.POID = p.POID and t.TagDefId = 'PO_PRE_PRESS') and exists (select 1 from tbl_d_PO t where t.POID = p.POID and t.TagDefId = 'PO_ORIGINAL_QTY') and exists (select 1 from tbl_d_PO t where t.POID = p.POID and t.TagDefId = 'PO_ITEMS_IN_SHEET') then 1 else 0 end as InRelease, (select top 1 r.Value from tbl_d_PO r where r.POID = p.POID and r.TagDefId = 'PO_REL') as Released"

# לכל אצוות פקעות: ניתוב, שלבים, כמויות, פחת, מכונות, העברות, ביטולים, מאפייני שלב וגיליון (Tbl_PO_Gilion)
function Details($chunk) {
  $ids = ($chunk | ForEach-Object { "N'" + ([string]$_.POID).Replace("'", "''") + "'" }) -join ","
  if (-not $ids) { return @{} }
  return @{
    route       = Query "select POID, StepID, Sequence, cast(isnull(Rework, 0) as int) as Rework from Tbl_PO_Actual_Route where POID in ($ids)"
    steps       = Query "select cast(POSUID as varchar(40)) as POSUID, POID, StepID, Status, CurrentQty, Created, EndTime, InProcessDate, UserID, EndUserID from tbl_POSteps where POID in ($ids)"
    produced    = Query "select POID, StepID, Qty, Created, UserID, Reason from tbl_POStepProduced where POID in ($ids)"
    scrap       = Query "select POID, StepID, ScrapQty as Qty, Created, UserID, ScrapReason as Reason from tbl_POStepScrap where POID in ($ids)"
    machineUses = Query "select POID, StepID, MachineID, Created, UserID from tbl_POStepMachine where POID in ($ids)"
    transfers   = Query "select cast(POHUID as varchar(40)) as UID, POIDt, StepIDo, StepIDt, TransferredQty, Created, UserID from tbl_POHistoryTransfer where POIDt in ($ids)"
    undos       = Query "select cast(POTUID as varchar(40)) as UID, POID, TransactionCode, FromStepID, ToStepID, FromQty, UndoCreated, UndoUserID from tbl_UndoTransaction where POID in ($ids) and UndoCreated is not null"
    stepTags    = Query "select d.POID, s.StepID, d.TagDefId, d.Value from tbl_d_POStep d left join tbl_POSteps s on s.POSUID = d.POSUID where d.POID in ($ids) and d.TagDefId in ('Discrepancy_Reason', 'Qa_Manager_Approved', 'Equipment') and isnull(d.Value, '') not in ('', '.')"
    gilion      = Query "select POID, GilionPOID, PoType, CatalogID, MultQty, RequestedQTY from Tbl_PO_Gilion where GilionPOID in ($ids) or POID in ($ids) or GilionPOID in (select GilionPOID from Tbl_PO_Gilion where POID in ($ids)) and PoType = 'C'"
  }
}

# מסך פתיחת הפקע בישנה: קבצי ההזמנות מה־ERP שמחכים בתיקייה (tbl_d_System: Production_Agile_Xml_Path / Production_Xml_Path,
# ואם ריקות — NewOrders_Xml_Path, היום Gold-server, תיקייה xml_new). קריאה בלבד — לא מזיזים ולא מוחקים קבצים.
# קובץ בלי POAction = הזמנה חדשה. מסומן Opened כשכבר נפתחה לו פקע ב־tbl_PO. $null = התיקייה לא נגישה (לא נוגעים במה שכבר יובא)
function PendingOrders() {
  $path = ""
  foreach ($tag in @("Production_Agile_Xml_Path", "Production_Xml_Path", "NewOrders_Xml_Path")) {
    $row = Query "select top 1 Value from tbl_d_System where TagDefId = @t" @{ "@t" = $tag }
    if ($row.Count -and ([string]$row[0].Value).Trim()) { $path = ([string]$row[0].Value).Trim(); break }
  }
  if (-not $path -or -not (Test-Path -LiteralPath $path)) { return $null }
  $list = New-Object System.Collections.Generic.List[object]
  foreach ($f in (Get-ChildItem -LiteralPath $path -Filter *.xml -File)) {
    try { $x = New-Object System.Xml.XmlDocument; $x.Load($f.FullName) } catch { continue }
    $po = $x.SelectSingleNode("//PO")
    if (-not $po) { continue }
    $action = ([string]$po.POAction).Trim().ToUpper()
    if ($action -and $action -ne "N" -and $action -ne "U") { continue }
    $tags = ""
    foreach ($t in $x.SelectNodes("//POTags/Tag")) {
      $id = [string]$t.GetAttribute("ID")
      $v = ([string]$t.InnerText).Replace([string][char]8214, " ").Replace([string][char]8658, " ")
      if ($id -and $v.Trim()) { $tags += $id + [char]8658 + $v + [char]8214 }
    }
    $list.Add([pscustomobject]@{ File = $f.Name; Modified = $f.LastWriteTime.ToString("yyyy-MM-ddTHH:mm:ss.fff"); POID = ([string]$po.POID).Trim(); CatalogID = [string]$po.CatalogID; RequestedQty = [string]$po.RequestedQty; RequestedDate = [string]$po.RequestedDate; CustomerName = [string]$po.CustomerName; CustomerOrderNumber = [string]$po.CustomerOrderNumber; POType = [string]$po.POType; ParentPOID = [string]$po.ParentPOID; Description = [string]$po.Description; LotID = [string]$po.LotID; OriginalRequestedQty = [string]$po.OriginalRequestedQty; Tags = $tags; Opened = 0 })
  }
  $ids = ($list | Where-Object { $_.POID } | ForEach-Object { "N'" + $_.POID.Replace("'", "''") + "'" }) -join ","
  $opened = @{}
  if ($ids) { foreach ($r in (Query "select POID from tbl_PO where POID in ($ids)")) { $opened[[string]$r.POID] = $true } }
  foreach ($o in $list) { if ($opened.ContainsKey($o.POID)) { $o.Opened = 1 } }
  return ,@($list | Where-Object { $_.POID })
}

# מחסן מבלטים: לכל DOT (תג ST_DOT) בכל ההיסטוריה — כמה פקעות, שימוש ראשון ואחרון, הלקוח האחרון,
# גיליונות (כמות / יח׳ בגיליון), פירוק ומיקום מהפקע האחרונה. נשלח בריצה המלאה בלבד (פעם בלילה).
function DieHistory() {
  $sql = @"
with u as (
  select ltrim(rtrim(d.Value)) as Dot, p.POID, p.CustomerName,
         coalesce(p.EndTime, p.StartTime, p.Created) as UsedAt, p.Created,
         cast(isnull(p.RequestedQty, 0) as float) /
           (case when isnumeric((select top 1 t.Value from tbl_d_PO t where t.POID = p.POID and t.TagDefId = 'PO_ITEMS_IN_SHEET')) = 1
                 and cast((select top 1 t.Value from tbl_d_PO t where t.POID = p.POID and t.TagDefId = 'PO_ITEMS_IN_SHEET') as float) > 0
                 then cast((select top 1 t.Value from tbl_d_PO t where t.POID = p.POID and t.TagDefId = 'PO_ITEMS_IN_SHEET') as float) else 1 end) as Sheets
  from tbl_d_PO d join tbl_PO p on p.POID = d.POID
  where d.TagDefId = 'ST_DOT' and isnull(ltrim(rtrim(d.Value)), '') <> '' and p.Status <> 'Deleted'
)
select u.Dot, count(distinct u.POID) as Jobs, min(u.Created) as FirstUsed, max(u.UsedAt) as LastUsed,
       (select top 1 x.CustomerName from u x where x.Dot = u.Dot order by x.UsedAt desc) as LastCustomer,
       cast(sum(u.Sheets) as bigint) as Sheets,
       (select top 1 t.Value from u x join tbl_d_PO t on t.POID = x.POID and t.TagDefId = 'ST_DIS' where x.Dot = u.Dot order by x.UsedAt desc) as Strip,
       (select top 1 t.Value from u x join tbl_d_PO t on t.POID = x.POID and t.TagDefId = 'ST_LCT_PI' where x.Dot = u.Dot and isnull(t.Value, '') <> '' order by x.UsedAt desc) as Location
from u group by u.Dot
"@
  try { return Query $sql } catch { Log ("die history failed: " + $_.Exception.Message); return $null }
}

# מחסן מבלטים: כל הפקעות של כל DOT בישנה (פקע, לקוח, מק״ט, תאריך שימוש, כמות) — רשימה בלבד, לא ייבוא פקעות
function DieUses() {
  $sql = @"
select ltrim(rtrim(d.Value)) as Dot, p.POID, p.CustomerName, p.CatalogID,
       coalesce(p.EndTime, p.StartTime, p.Created) as UsedAt, p.RequestedQty as Qty
from tbl_d_PO d join tbl_PO p on p.POID = d.POID
where d.TagDefId = 'ST_DOT' and isnull(ltrim(rtrim(d.Value)), '') <> '' and p.Status <> 'Deleted'
"@
  try { return Query $sql } catch { Log ("die uses failed: " + $_.Exception.Message); return $null }
}

# רשימת הפקעות נשלחת באצוות של 3000 שורות; הראשונה מחליפה את כל הרשימה בשרת
function SendDieUses([string]$runId) {
  $uses = DieUses
  if ($null -eq $uses) { return 0 }
  $all = @($uses)
  $sent = 0
  for ($i = 0; $i -lt $all.Count; $i += 3000) {
    $chunk = @($all[$i..([Math]::Min($i + 2999, $all.Count - 1))])
    $r = Post "batch" @{ runId = $runId; first = ($i -eq 0); last = ($i + 3000 -ge $all.Count); users = @(); catalog = @(); pos = @(); dieUses = $chunk; dieUsesReset = ($i -eq 0) }
    $sent += $chunk.Count
  }
  Log ("die uses: sent {0} rows" -f $sent)
  return $sent
}

# מחסן צבע: לכל פקע משלוש השנים האחרונות — הטקסט של "צבעים" בתחנת ההדפסה (בדרך כלל P186). רשימה בלבד, לא ייבוא פקעות
function PantoneUses() {
  $sql = @"
select p.POID, ltrim(rtrim(d.Value)) as Colors, p.CustomerName, p.CatalogID,
       coalesce(p.EndTime, p.StartTime, p.Created) as UsedAt, p.RequestedQty as Qty
from tbl_d_PO d join tbl_PO p on p.POID = d.POID
where d.TagDefId = 'PR_CLR' and isnull(ltrim(rtrim(d.Value)), '') <> '' and p.Status <> 'Deleted'
  and p.Created >= dateadd(year, -3, getdate())
"@
  try { return Query $sql } catch { Log ("pantone uses failed: " + $_.Exception.Message); return $null }
}

# באצוות של 3000 שורות; הראשונה מחליפה את כל הרשימה בשרת
function SendPantoneUses([string]$runId) {
  $uses = PantoneUses
  if ($null -eq $uses) { throw "pantone uses query failed (see log)" }
  $all = @($uses)
  $sent = 0
  $saved = 0
  for ($i = 0; $i -lt $all.Count; $i += 3000) {
    $chunk = @($all[$i..([Math]::Min($i + 2999, $all.Count - 1))])
    $r = Post "batch" @{ runId = $runId; first = ($i -eq 0); last = ($i + 3000 -ge $all.Count); users = @(); catalog = @(); pos = @(); pantoneUses = $chunk; pantoneUsesReset = ($i -eq 0) }
    $sent += $chunk.Count
    $saved = $r.report.pantoneUses
  }
  Log ("pantone uses: sent {0} jobs, saved {1} rows" -f $sent, $saved)
  return @{ sent = $sent; saved = $saved }
}

# מסכי התחנות בישנה עם הכמות שהם מציגים: הפרוצדורה של המסך עצמו (SP_MOBILE_GET_PRODUCTION_ORDERS_ON_STEP) לכל תחנה בניתוב MASTER.
# RequestedQty שלה כבר מוכפל ביח׳ בגיליון אחרי תחנת MULT_QTY — בדיוק מה שהעובד ראה. קריאה בלבד (הפרוצדורה רק בוחרת).
# בעלים 31.10.2026: "תבדוק שהכמויות תואמות בכל הפקעות שנמצאות בתחנה — שכל מה שצריך הוכפל". נשלח בריצה המלאה
function StationQty() {
  try {
    $steps = Query "select distinct rs.StepID from tbl_RouteSteps rs join tbl_Routes ro on ro.RouteUID = rs.RouteUID where ro.RouteID = 'MASTER'"
    $out = New-Object System.Collections.Generic.List[object]
    foreach ($st in $steps) {
      $rows = Query "exec SP_MOBILE_GET_PRODUCTION_ORDERS_ON_STEP @step, 'gold'" @{ "@step" = [string]$st.StepID }
      foreach ($r in $rows) { if ($r.POID) { $out.Add([pscustomobject]@{ POID = [string]$r.POID; StepID = [string]$r.StepID; Qty = $r.RequestedQty; Current = $r.CurrentQty }) } }
    }
    Log ("station quantities: {0} rows from {1} stations" -f $out.Count, @($steps).Count)
    return ,($out.ToArray())
  } catch { Log ("station quantities failed: " + $_.Exception.Message); return $null }
}

function SendAll([string]$runId, $users, $catalog, $pos, [string]$cutoff = "", $pending = $null, [bool]$isFull = $false) {
  $dies = if ($isFull) { DieHistory } else { $null }
  $stationQty = if ($isFull) { StationQty } else { $null }
  # משתמשים ופריטים קודם (פקעות תלויות בהם), אחר כך פקעות. האצווה האחרונה מסומנת last.
  $chunks = @()
  $chunks += , @{ users = $users; catalog = @(); pos = @() }
  for ($i = 0; $i -lt $catalog.Count; $i += 1000) { $chunks += , @{ users = @(); catalog = @($catalog[$i..([Math]::Min($i + 999, $catalog.Count - 1))]); pos = @() } }
  for ($i = 0; $i -lt $pos.Count; $i += $batchSize) { $chunks += , @{ users = @(); catalog = @(); pos = @($pos[$i..([Math]::Min($i + $batchSize - 1, $pos.Count - 1))]) } }
  $n = 0
  $last = $null
  foreach ($c in $chunks) {
    $n += 1
    $body = @{ runId = $runId; first = ($n -eq 1); last = ($n -eq $chunks.Count); users = $c.users; catalog = $c.catalog; pos = $c.pos; cutoff = $cutoff; full = $isFull }
    # מסך הפתיחה: האצווה האחרונה (אחרי שהפקעות כבר יובאו, כדי לא להציג פעמיים)
    if ($n -eq $chunks.Count -and $null -ne $pending) { $body["pending"] = @($pending) }
    if ($n -eq $chunks.Count -and $null -ne $dies) { $body["dies"] = @($dies) }
    if ($n -eq $chunks.Count -and $null -ne $stationQty) { $body["stationQty"] = @($stationQty) }
    if ($c.pos.Count -gt 0) { foreach ($kv in (Details $c.pos).GetEnumerator()) { $body[$kv.Key] = $kv.Value } }
    $last = Post "batch" $body
  }
  return $last
}

# פקעות שהאתר ביקש עכשיו (מסך ההשוואה ישנה מול חדשה): נשלחות בריצה הזו גם אם לא השתנו כאן
function AddRefresh($hello, $pos) {
  $ids = @($hello.refresh | Where-Object { $_ } | ForEach-Object { ([string]$_).Trim() } | Where-Object { $_ -match "^[\w/.-]{1,40}$" })
  if ($ids.Count -eq 0) { return ,$pos }
  $have = @{}
  foreach ($x in $pos) { $have[[string]$x.POID] = $true }
  $p = @{}
  $names = @()
  for ($i = 0; $i -lt $ids.Count; $i++) { $p["@r$i"] = $ids[$i]; $names += "@r$i" }
  $extra = Query ("select $poColumns from tbl_PO p where p.POID in (" + ($names -join ",") + ")") $p
  $list = New-Object System.Collections.Generic.List[object]
  foreach ($x in $pos) { $list.Add($x) }
  foreach ($x in $extra) { if (-not $have[[string]$x.POID]) { $list.Add($x) } }
  Log ("refresh requested by the site: {0}, found {1}" -f $ids.Count, @($extra).Count)
  return ,($list.ToArray())
}

# כלפי מטה, לא עיגול: ערך שנשמר עכשיו לא יהיה בעוד רגע "בעתיד" מול השעון שמשווים אליו
function NowSeconds() { return [long][Math]::Floor(([DateTime]::UtcNow - [DateTime]"1970-01-01").TotalSeconds) }

# מה שזכור על הפעמון: מתי לפנות לאתר, הנושא, מאיזה רגע לשאול (זמן של ntfy), מתי הייתה הפנייה, וכמה פעמים ברצף הפעמון לא ענה. חסר או שבור: כאילו אין, וזו ריצה רגילה
function ReadBell([string]$file) {
  try {
    $b = Get-Content -LiteralPath $file -Raw -ErrorAction Stop | ConvertFrom-Json
    if ([string]$b.topic -notmatch '^[-_A-Za-z0-9]{1,64}$' -or [string]$b.since -notmatch '^[0-9]{1,12}$') { return $null }
    return [pscustomobject]@{ nextAt = [long]$b.nextAt; topic = [string]$b.topic; since = [long]$b.since; at = [long]$b.at; fails = [int]$b.fails }
  } catch { return $null }
}

# לא נכתב (הרשאה, דיסק מלא): בדקה הבאה פשוט ריצה רגילה, כמו תמיד
function WriteBell([string]$file, [long]$nextAt, [string]$topic, [long]$since, [long]$at, [int]$fails) {
  try { [pscustomobject]@{ nextAt = $nextAt; topic = $topic; since = $since; at = $at; fails = $fails } | ConvertTo-Json -Compress | Set-Content -LiteralPath $file -Encoding ASCII -ErrorAction Stop } catch { }
}

# שאלה אחת מהירה לפעמון, בתחילת ריצה של המשימה. $true: עוד לא הגיע הזמן לפנות לאתר ולא צלצלו, והריצה נגמרת כאן, בלי אתר, בלי SQL ובלי שורה ביומן.
# $false: ריצה רגילה עכשיו: הגיע הזמן, צלצלו, הזיכרון שבור, או שהפעמון לא עונה. פעמון שנפל עולה בדיוק מה שעלה עד היום, ושום דבר לא מתעכב.
# לפי התיעוד של ntfy: poll=1 מחזיר מה שנשמר (12 שעות) ונסגר, ו־since מקבל זמן או מזהה. לפי הערות מריצה קודמת על ntfy.sh ב־4.11, שלא חזרה מאז (בדיקה מהמחשב הזה נאסרה אחרי שהביאה לחסימה), וצריכה אישור על החי:
# since=זמן הוא מהשנייה הזו כולל; צלצול נשמר אצלם עד כ־2 שניות אחרי השליחה, ואז שאלה מוקדמת מדי לא רואה אותו, והבאה רואה.
# לא since=מזהה: לפי אותה ריצה הוא מחזיר גם מה שפורסם באותה שנייה, אז שני צלצולים באותה שנייה חוזרים זה על זה בכל שאלה, עד שפגים אחרי 12 שעות.
function BellQuiet([string]$file, [string]$url) {
  $b = ReadBell $file
  if (-not $b) { return $false }
  $now = NowSeconds
  $left = $b.nextAt - $now
  if ($now -lt $b.at -or $left -le 0 -or $left -gt $bellMaxSeconds) { return $false }
  $resp = $null; $reader = $null; $rangAt = 0
  try {
    $req = [Net.HttpWebRequest]::Create("$url/$($b.topic)/json?poll=1&since=$($b.since)")
    $req.Timeout = 5000
    $req.ReadWriteTimeout = 5000
    $resp = $req.GetResponse()
    $reader = New-Object IO.StreamReader($resp.GetResponseStream())
    foreach ($line in ($reader.ReadToEnd() -split "`n")) {
      if (-not $line.Trim()) { continue }
      $m = $line | ConvertFrom-Json
      if ($m.event -eq "message" -and [long]$m.time -gt $rangAt) { $rangAt = [long]$m.time }
    }
  } catch {
    # הטקסט קבוע: הודעת שגיאה יכולה להכיל את הכתובת, והנושא לא נכתב ביומן. הספירה נשלחת עם הפנייה שבאה עכשיו
    WriteBell $file $b.nextAt $b.topic $b.since $b.at ($b.fails + 1)
    Log "bell unreachable: a normal run"
    return $false
  } finally {
    if ($reader) { try { $reader.Dispose() } catch { } }
    if ($resp) { try { $resp.Close() } catch { } }
  }
  if (-not $rangAt) {
    if ($b.fails) { WriteBell $file $b.nextAt $b.topic $b.since $b.at 0 }
    return $true
  }
  # נשמר לפני הריצה: צלצול נראה פעם אחת. nextAt 0: אם הריצה נופלת, הדקה הבאה לא מחכה.
  # צלצול נוסף באותה שנייה שעוד לא נשמר אצלם: הבקשה שלו כבר במסד, והפנייה שבאה עכשיו מביאה אותה
  WriteBell $file 0 $b.topic ($rangAt + 1) $b.at 0
  Log "bell rang: a normal run now"
  return $false
}

# אחרי תשובת האתר: מתי לחזור. בלי next, או next שלא מאמינים לו (אתר ישן, מצב אחר, באג): אין זיכרון, וכל דקה פונים כמו תמיד
function SaveBell($hello, [long]$at) {
  $next = ([string]$hello.next) -as [double]
  if ($next -lt 1 -or $next -gt $bellMaxSeconds -or [string]$hello.bell -notmatch '^[-_A-Za-z0-9]{1,64}$' -or [string]$hello.bellSince -notmatch '^[0-9]{1,12}$') {
    Remove-Item -LiteralPath $bellFile -Force -ErrorAction SilentlyContinue
    return
  }
  # הפנייה הזו כבר ראתה כל מה שהיה לפני bellSince (שעון האתר, לא של המחשב הזה). אותו נושא, וצלצול שכבר נראה אחרי זה: לא חוזרים אליו
  $since = [long]$hello.bellSince
  $old = ReadBell $bellFile
  if ($old -and $old.topic -eq [string]$hello.bell -and $old.since -gt $since) { $since = $old.since }
  $fails = if ($old -and $old.topic -eq [string]$hello.bell) { $old.fails } else { 0 }
  WriteBell $bellFile ($at + [long]$next) ([string]$hello.bell) $since $at $fails
}

# מצב הסנכרון. עצמאית, כשהוא חסר או שבור: ממשיכים משעה אחורה, בלי ריצה מלאה של כל המערכת הישנה (השרת ממילא מתעלם ממנה), ופקע שביקשו עדיין מגיעה.
# בשאר המצבים כמו תמיד: חסר = ריצה מלאה, שבור = שגיאה ביומן
function ReadState([string]$mode) {
  $alone = $mode -eq "standalone"
  $read = $null
  if (Test-Path $stateFile) {
    try {
      $read = Get-Content $stateFile -Raw | ConvertFrom-Json
    } catch {
      if (-not $alone) { throw }
      Log "state file is broken: going on from an hour ago"
    }
  }
  if ($read -and ($read.watermark -or -not $alone)) { return $read }
  return [pscustomobject]@{ watermark = $(if ($alone) { (Get-Date).AddHours(-1).ToString("o") } else { "" }); lastFullAt = ""; lastDryAt = "" }
}

function RunOnce() {
  # קודם הפנייה לאתר: היא הדופק של המיילים, ולא תלויה בקובץ המצב
  $helloBody = @{ computer = $env:COMPUTERNAME; version = "1" }
  # רק ריצה של המשימה יודעת על הפעמון. לא שולחים: מבחינת האתר הוא בסדר
  if ($scheduled) { $known = ReadBell $bellFile; if ($known -and $known.fails) { $helloBody["bellFails"] = $known.fails } }
  $hello = Post "hello" $helloBody
  $script:hello = $hello
  $script:helloAt = NowSeconds
  $mode = $hello.mode
  $state = ReadState $mode
  # ייבוא מחדש שהאתר ביקש (בעלים 31.10.2026: מ־1.1.2022): הסוכן — שרץ כמשתמש שלו ויכול לכתוב את הקובץ שלו — מאפס את המצב
  # לתאריך שנשלח ולריצה מלאה. פעם אחת לכל בקשה (resetId), גם כשהסנכרון עצור; הייבוא עצמו רץ כשהאתר ב"כתיבה"
  if ($hello.reset -and $hello.reset.id -and [string]$state.resetId -ne [string]$hello.reset.id) {
    $state = [pscustomobject]@{ watermark = ""; lastFullAt = ""; lastDryAt = ""; cutoff = [string]$hello.reset.cutoff; pendingKey = ""; resetId = [string]$hello.reset.id }
    $state | ConvertTo-Json | Set-Content $stateFile -Encoding UTF8
    Log ("reset requested by the site: from {0}, full run" -f $hello.reset.cutoff)
  }
  if ($mode -eq "off") { Log "off"; return }
  $now = Get-Date
  $runId = [guid]::NewGuid().ToString()
  if ($DiesOnly) {
    $dies = DieHistory
    if ($null -eq $dies) { throw "die history query failed (see log)" }
    $r = Post "batch" @{ runId = $runId; first = $true; last = $true; users = @(); catalog = @(); pos = @(); dies = @($dies) }
    Log ("dies only: sent {0} DOT, updated {1}" -f @($dies).Count, $r.report.dies)
    $uses = SendDieUses ([guid]::NewGuid().ToString())
    if ($Once) { Write-Host ("dies {0}, updated {1}, job rows {2}" -f @($dies).Count, $r.report.dies, $uses) }
    return
  }
  if ($PantonesOnly) {
    if ($mode -ne "live") { throw "the site is not in write mode (live) — nothing would be saved" }
    $p = SendPantoneUses $runId
    if ($Once) { Write-Host ("pantones: {0} old jobs with colors, {1} job-pantone rows saved" -f $p.sent, $p.saved) }
    return
  }
  $users = Query "select cast(UserUID as varchar(40)) as UserUID, UserID, Description from tbl_Users"

  # ריצה מלאה: בבקשה, בפעם הראשונה, בריצת הכתיבה הראשונה (הייבוא עצמו — לא רק "מה שהשתנה" מאז ההרצות היבשות), ופעם בלילה
  $needFull = $Full -or -not $state.watermark -or ($mode -eq "live" -and -not $state.lastFullAt) -or ($mode -eq "live" -and $state.lastFullAt -and ((Get-Date $state.lastFullAt).Date -lt $now.Date) -and $now.Hour -ge 2)
  if ($mode -eq "dry") {
    # הרצה יבשה: ריצה מלאה, לכל היותר פעם בחצי שעה
    if (-not $Full -and $state.lastDryAt -and ($now - (Get-Date $state.lastDryAt)).TotalMinutes -lt 30) { return }
    $needFull = $true
  }

  if ($needFull) {
    $catalog = Query "select cast(CatalogUID as varchar(40)) as CatalogUID, CatalogID, Description, Created from tbl_Catalog"
    # ייבוא ראשון: השנה האחרונה בלבד, ועוד כל פקע שמוצגת היום בתחנה או במסך השחרור בישנה (גם ישנה). נקודת החיתוך נקבעת פעם אחת ונשמרת
    if (-not $state.cutoff) { $state | Add-Member -Force NoteProperty cutoff ($now.AddYears(-1).ToString("yyyy-MM-dd")) }
    # ועוד: חלקי גיליון ופקעות אב של מה שנכנס (גם ישנים), כדי שהקישור לא ייפול בגלל החיתוך
    $pos = Query @"
with chosen as (
  select p.POID from tbl_PO p where p.Created >= @cutoff
     or (p.Status <> 'Deleted' and exists (select 1 from tbl_d_PO t where t.POID = p.POID and t.TagDefId = 'Customer_Order_Number') and exists (select 1 from tbl_d_PO t where t.POID = p.POID and t.TagDefId = 'PO_ITEMS_IN_SHEET') and exists (select 1 from tbl_d_PO t where t.POID = p.POID and t.TagDefId = 'PO_PRE_PRESS') and exists (select 1 from tbl_d_PO t where t.POID = p.POID and t.TagDefId = 'PO_Type') and exists (select 1 from tbl_POSteps s where s.POID = p.POID and s.Status <> 'Closed' and s.RouteID = 'MASTER' and exists (select 1 from tbl_RouteSteps rs join tbl_Routes ro on ro.RouteUID = rs.RouteUID where rs.StepID = s.StepID and ro.RouteID = s.RouteID)))
     or (p.Status <> 'Deleted' and exists (select 1 from tbl_d_PO r where r.POID = p.POID and r.TagDefId = 'PO_REL' and r.Value <> 'true') and exists (select 1 from tbl_d_PO t where t.POID = p.POID and t.TagDefId = 'PO_TYPE') and exists (select 1 from tbl_d_PO t where t.POID = p.POID and t.TagDefId = 'Customer_Order_Number') and exists (select 1 from tbl_d_PO t where t.POID = p.POID and t.TagDefId = 'PO_PRE_PRESS') and exists (select 1 from tbl_d_PO t where t.POID = p.POID and t.TagDefId = 'PO_ORIGINAL_QTY') and exists (select 1 from tbl_d_PO t where t.POID = p.POID and t.TagDefId = 'PO_ITEMS_IN_SHEET'))
),
linked as (
  select POID from chosen
  union select g.POID from Tbl_PO_Gilion g where g.GilionPOID in (select POID from chosen)
  union select x.ParentPOID from tbl_PO x where x.POID in (select POID from chosen) and isnull(x.ParentPOID, '') <> ''
)
select $poColumns from tbl_PO p where p.POID in (select POID from linked) order by p.Created
"@ @{ "@cutoff" = [datetime]$state.cutoff }
    $pos = AddRefresh $hello $pos
  } else {
    $since = (Get-Date $state.watermark).AddMinutes(-5)
    $p = @{ "@since" = $since }
    $catalog = Query "select cast(CatalogUID as varchar(40)) as CatalogUID, CatalogID, Description, Created from tbl_Catalog where Created >= @since" $p
    # פקע שהשתנתה: נפתחה / שוחררה / התחילה / הסתיימה, או שנרשמה עליה תנועה בתחנות
    $pos = Query @"
select $poColumns from tbl_PO p
where p.Created >= @since or p.AvailTime >= @since or p.StartTime >= @since or p.EndTime >= @since
   or p.POID in (select POID from tbl_POSteps where Created >= @since or EndTime >= @since)
   or p.POID in (select POIDt from tbl_POHistoryTransfer where Created >= @since)
   or p.POID in (select POID from tbl_POStepProduced where Created >= @since)
   or p.POID in (select POID from tbl_POStepScrap where Created >= @since)
   or p.POID in (select POID from tbl_POStepMachine where Created >= @since)
   or p.POID in (select POID from tbl_UndoTransaction where Created >= @since or UndoCreated >= @since)
"@ $p
    $pos = AddRefresh $hello $pos
    $pending = PendingOrders
    $pendingKey = if ($null -ne $pending) { (($pending | ForEach-Object { $_.File + "|" + $_.Modified }) -join ";").GetHashCode().ToString() } else { "" }
    if ($pos.Count -eq 0 -and $catalog.Count -eq 0 -and $pendingKey -eq [string]$state.pendingKey) {
      $state.watermark = $now.ToString("o")
      $state | ConvertTo-Json | Set-Content $stateFile -Encoding UTF8
      return
    }
  }
  if ($needFull) {
    $pending = PendingOrders
    $pendingKey = if ($null -ne $pending) { (($pending | ForEach-Object { $_.File + "|" + $_.Modified }) -join ";").GetHashCode().ToString() } else { "" }
  }
  $result = SendAll $runId $users $catalog $pos ([string]$state.cutoff) $pending ([bool]$needFull)
  # מחסן מבלטים: בריצה המלאה (פעם בלילה) גם רשימת הפקעות של כל DOT
  if ($needFull -and $mode -eq "live") { [void](SendDieUses ([guid]::NewGuid().ToString())) }
  if ($mode -eq "live") { $state | Add-Member -Force NoteProperty pendingKey $pendingKey }
  $r = $result.report
  Log ("{0} {1}: work orders {2} (new {3}, updated {4}, stopped {5}, detached {6})" -f $mode, ($(if ($needFull) { "full" } else { "changes" })), $r.workOrders.received, $r.workOrders.new, $r.workOrders.updated, $r.workOrders.stopped, $r.workOrders.detached)
  if ($needFull -and $r.screens) {
    foreach ($sc in $r.screens.PSObject.Properties) {
      $v = $sc.Value
      Log ("screen {0}: old {1} new {2}{3}{4}" -f $sc.Name, $v.old, $v.new, $(if ($v.missing.Count) { " missing " + ($v.missing -join ",") } else { "" }), $(if ($v.extra.Count) { " extra " + ($v.extra -join ",") } else { "" }))
    }
  }
  $state.watermark = $now.ToString("o")
  if ($needFull -and $mode -eq "live") { $state | Add-Member -Force NoteProperty lastFullAt $now.ToString("o") }
  if ($mode -eq "dry") { $state | Add-Member -Force NoteProperty lastDryAt $now.ToString("o") }
  $state | ConvertTo-Json | Set-Content $stateFile -Encoding UTF8
}

# ריצה אחת בכל רגע: ידנית ומהמשימה המתוזמנת לא רצות יחד
$mutex = New-Object System.Threading.Mutex($false, "Global\NativLegacySync")
if (-not $mutex.WaitOne(0)) {
  Log "another run is active, skipping"
  if ($Once) { Write-Host "ריצה אחרת כבר פעילה (המשימה המתוזמנת). התוצאות במסך מערכת ישנה" }
  return
}
try {
  if ($scheduled -and (BellQuiet $bellFile $bellUrl)) { return }
  RunOnce
  if ($scheduled -and $script:hello) { SaveBell $script:hello $script:helloAt }
} catch {
  Log ("error: " + $_.Exception.Message)
  # הפנייה לאתר עברה והריצה נפלה אחריה (למשל ה־SQL הישן). לא ביקשו פקע: הדופק של המיילים כבר נעשה, וממשיכים לחכות. ביקשו, או שהאתר לא ענה: הדקה הבאה לא מחכה
  if ($scheduled -and $script:hello -and -not @($script:hello.refresh | Where-Object { $_ }).Count) { SaveBell $script:hello $script:helloAt }
  if ($Once) { throw }
} finally {
  $mutex.ReleaseMutex()
}
