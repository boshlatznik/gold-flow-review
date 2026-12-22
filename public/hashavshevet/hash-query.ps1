<#
  GOLD FLOW · דוחות חשבשבת — שאילתא ישירה, קריאה בלבד
  ======================================================
  בעלים 1.11.2026: "בקשה ספציפית לא בדיקה אוטומטית - בקשה לתעודת משלוח, תגש באותו הרגע למסד הנתונים".
  רץ ברקע בשרת חשבשבת (MAIN_SERVER, משימה מתוזמנת "GOLD FLOW Hashavshevet query" — install-hash-query.cmd):
    1. שואל את GOLD FLOW "יש בקשה?" (/api/hash-query/next). האתר אומר כמה לחכות עד הפנייה הבאה:
       שנייה כשמישהו פתח את הדף, 90 שניות בכל זמן אחר. בזמן ההמתנה מאזין לנושא פרטי ב־ntfy (הפעמון):
       בקשה, תעודה או דף שנפתח באתר שולחים "wake", והסוכן פונה מיד. בלי נתונים; ntfy לא זמין — הסוכן שואל בעצמו כל 15 שניות.
    2. לכל בקשה מריץ שאילתת SELECT קבועה מראש מול OT2016 (אף פעם לא טקסט שמגיע מבחוץ — רק פרמטרים),
       עם הסינון של הסוכן בתוך השאילתה, ומחזיר את השורות (/api/hash-query/answer).
    3. כשהאתר עונה sync (הונפקה תעודה) — מפעיל את משימת הקליטה "GOLD FLOW hash-sync" (hash-sync.ps1).
    4. גרסה חדשה באתר (1.16.0, ביקורת 10.12.2026 #7): הקובץ נבדק (תחביר, שורת גרסה מלאה, שורת הסיום), הנוכחי נשמר כ־hash-query.prev.ps1,
       והמשימה מפעילה את החדש. החדש לא פנה לאתר בהצלחה תוך 2 דקות, או עלה 3 פעמים ב־15 דקות בלי פנייה כזו — חוזר ל־prev, מדווח
       לאתר (event), ולא מנסה את אותה גרסה 6 שעות.
  קריאה בלבד: משתמש SQL עם db_datareader בלבד (goldflow_read, נוצר בהתקנה), ApplicationIntent=ReadOnly,
  ו־READ UNCOMMITTED — השאילתות לא נועלות טבלאות שחשבשבת כותבת אליהן. הסקריפט לא כותב קבצים חוץ מהיומן.

  המפתח: אותו מפתח של הקליטה האוטומטית (nhs_…), ב־%ProgramData%\GoldFlow\hash-sync.json — הבעלים מדביק אותו.
  בדיקה ידנית בשרת: powershell -ExecutionPolicy Bypass -File hash-query.ps1 -Test agents
#>
param(
  [string]$Site = "https://gold-mes.vercel.app",
  [string]$ConfigFile = (Join-Path $env:ProgramData "GoldFlow\hash-sync.json"),
  [string]$QueryConfig = (Join-Path $env:ProgramData "GoldFlow\hash-query.json"),
  [string]$Server = "localhost\WIZSOFT",
  [string]$Database = "OT2016",
  [string]$LogFile = (Join-Path $env:ProgramData "GoldFlow\hash-query.log"),
  # בדיקה מקומית (בלי האתר): all — כל הדוחות עם דוגמאות מהנתונים; או סוג אחד (agents / customers / debts / search / doc ...)
  # עם -Arg. בלי נקודתיים ובלי אותיות גדולות — מקלידים את זה דרך שולחן עבודה מרוחק, שמאבד את Shift
  [string]$Test = "",
  [string]$Arg = ""
)

$Version = "1.17.0"
$ErrorActionPreference = "Stop"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

# ביקורת 10.12.2026 #25: שום catch לא בולע שגיאה בשקט — כל אחת נרשמת ביומן (או למסך כשהיומן עוד לא מוכן). ממשיכים כמו קודם
function Write-Caught($err, [string]$where) {
  $text = "! ($where) $($err.Exception.Message)"
  if (Get-Command Log -CommandType Function -ErrorAction SilentlyContinue) { try { Log $text } catch { Write-Host $text } } else { Write-Host $text }
}

function Log([string]$text) {
  $line = "$((Get-Date).ToString('s')) $text"
  try {
    if ((Test-Path -LiteralPath $LogFile) -and (Get-Item -LiteralPath $LogFile).Length -gt 2MB) { Move-Item -LiteralPath $LogFile -Destination "$LogFile.old" -Force }
    Add-Content -LiteralPath $LogFile -Value $line -Encoding UTF8
  } catch { Write-Host "! (log file) $($_.Exception.Message)" }
  Write-Host $line
}

# ---------- סוגי המסמכים (DocumentsDef של החברה — כמו DOC_GROUPS ב־rules/hash-query.ts) ----------
$Groups = @{
  orders   = "6,11,36,96"
  notes    = "4,10,119,135"
  invoices = "1,2,8,9,35,37,57,62,87"
  credits  = "3,73,120,136"
  returns  = "5,74,133,134"
  quotes   = "7,93,94"
}
$AllTypes = ($Groups.Values -join ",")
$NotesInv = "$($Groups.notes),$($Groups.invoices)"
# תאריכים ל־SQL תמיד yyyyMMdd: בהגדרות שפה עבריות/בריטיות "2020-01-12" נקרא כ־1 בדצמבר
$From = "20200101"
# מסמך במאגר הזמני (Stock.Status = 0, נקרא מ־OT2016 ב־2.11): טיוטה שעוד לא הופקה. בדוחות הוא לא מסמך: לא מוצג ולא נספר.
# סטטוס אחר נשאר (5 = באמצע קליטה, 1 = הופק; אחרים לא נבדקו)
$Issued = "(select * from Stock where isnull(Status, 1) <> 0)"
$TempDocs = "(select ID from Stock where Status = 0)"

# ---------- חשבשבת: קריאה בלבד ----------
function ConnectionString {
  $base = "Server=$Server;Database=$Database;Connect Timeout=8;ApplicationIntent=ReadOnly;Application Name=GOLD FLOW hash-query (read only)"
  if (Test-Path -LiteralPath $QueryConfig) {
    $q = Get-Content -LiteralPath $QueryConfig -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($q.sqlUser -and $q.sqlPass) {
      Add-Type -AssemblyName System.Security
      $bytes = [Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String([string]$q.sqlPass), $null, [Security.Cryptography.DataProtectionScope]::LocalMachine)
      $pass = [Text.Encoding]::UTF8.GetString($bytes)
      return "$base;User ID=$($q.sqlUser);Password=$pass"
    }
  }
  return "$base;Integrated Security=True"
}

$script:cn = $null
function Open-Db {
  if ($script:cn -and $script:cn.State -eq "Open") { return }
  $script:cn = New-Object System.Data.SqlClient.SqlConnection (ConnectionString)
  $script:cn.Open()
  $c = $script:cn.CreateCommand(); $c.CommandText = "set transaction isolation level read uncommitted"; [void]$c.ExecuteNonQuery()
}

# שאילתה → רשימת שורות (שמות העמודות כבר בשאילתה). רק פקודות שמתחילות ב־select / with
function Query([string]$sql, [hashtable]$p = @{}) {
  if ($sql -notmatch '^\s*(select|with)\b') { throw "only SELECT" }
  Open-Db
  $cmd = $script:cn.CreateCommand(); $cmd.CommandText = $sql; $cmd.CommandTimeout = 40
  foreach ($k in $p.Keys) {
    $v = $p[$k]
    if ($v -is [int] -or $v -is [long]) { [void]$cmd.Parameters.Add("@$k", [System.Data.SqlDbType]::Int); $cmd.Parameters["@$k"].Value = [int]$v }
    else { [void]$cmd.Parameters.Add("@$k", [System.Data.SqlDbType]::NVarChar, 200); $cmd.Parameters["@$k"].Value = [string]$v }
  }
  $table = New-Object System.Data.DataTable
  $table.Load($cmd.ExecuteReader())
  $list = New-Object System.Collections.ArrayList
  foreach ($row in $table.Rows) {
    $obj = [ordered]@{}
    foreach ($col in $table.Columns) {
      $v = $row[$col.ColumnName]
      if ($v -is [DBNull]) { $v = $null } elseif ($v -is [datetime]) { $v = $v.ToString("s") } elseif ($v -is [decimal]) { $v = [double]$v } elseif ($v -is [byte[]]) { $v = $null }
      $obj[$col.ColumnName] = $v
    }
    [void]$list.Add($obj)
  }
  return ,$list
}

function Scalar([string]$sql) { $r = Query $sql; if ($r.Count) { return @($r[0].Values)[0] } return $null }

# ---------- השאילתות ----------
$DocCols = "s.ID as id, s.DocumentID as type, d.DocName as typeName, s.DocNumber as number, s.ValueDate as date, s.DueDate as due,
  s.AccountKey as accountKey, s.AccountName as accountName, s.ExtraText1 as customerPo, s.Reference as reference,
  s.TFtal as total, s.TFtalVat as net, s.TFtalVatFree as vatFree, s.Currency as currency, s.Agent as agent, s.DocCancel as cancelled, cast(s.Remarks as nvarchar(400)) as remarks"
$DocFrom = "$Issued s left join DocumentsDef d on d.DocumentID = s.DocumentID"
# מה סופק / חויב מכל שורה: שורות בתעודות ובחשבוניות שהבסיס שלהן השורה; חשבונית על תעודה — דרך התעודה
$LineCols = "m.ID as id, m.StockID as docId, m.LineNum as line, m.ItemKey as itemKey, m.ItemName as itemName, m.Quantity as qty,
  m.Price as price, m.TFtal as total, m.CurrencyCode as currency, cast(m.Details as nvarchar(200)) as details, m.AlterNum as alterNum, m.BaseMoveID as baseId,
  m.DueDate as due, m.CancelBalQuant as closedQty, isnull(sup.q, 0) - isnull(ret.q, 0) as supplied, isnull(invd.q, 0) + isnull(invn.q, 0) as invoiced"
# החזרה יושבת על שורת התעודה, ומורידה ממה שסופק (תעודה 83264: 18,570 יצאו בטעות וחזרו בהחזרה 758)
$LineJoins = "left join (select BaseMoveID, sum(Quantity) as q from StockMoves where BaseMoveID > 0 and StockID not in $TempDocs and DocumentID in ($NotesInv) group by BaseMoveID) sup on sup.BaseMoveID = m.ID
  left join (select n.BaseMoveID, sum(r.Quantity) as q from StockMoves n join StockMoves r on r.BaseMoveID = n.ID
             where n.BaseMoveID > 0 and n.StockID not in $TempDocs and r.StockID not in $TempDocs and n.DocumentID in ($($Groups.notes)) and r.DocumentID in ($($Groups.returns)) group by n.BaseMoveID) ret on ret.BaseMoveID = m.ID
  left join (select BaseMoveID, sum(Quantity) as q from StockMoves where BaseMoveID > 0 and StockID not in $TempDocs and DocumentID in ($($Groups.invoices)) group by BaseMoveID) invd on invd.BaseMoveID = m.ID
  left join (select n.BaseMoveID, sum(i.Quantity) as q from StockMoves n join StockMoves i on i.BaseMoveID = n.ID
             where n.BaseMoveID > 0 and n.StockID not in $TempDocs and i.StockID not in $TempDocs and n.DocumentID in ($($Groups.notes)) and i.DocumentID in ($($Groups.invoices)) group by n.BaseMoveID) invn on invn.BaseMoveID = m.ID"
# סוכן רואה: לקוחות שהוא רשום עליהם בכרטיס, וגם מסמכים שהוא רשום עליהם (בעלים 1.11: "יופיע משניהם")
$ScopeDoc = "(@agent = 0 or s.Agent = @agent or s.AccountKey in (select AccountKey from Accounts where Agent = @agent))"
$ScopeAcc = "(@agent = 0 or a.Agent = @agent or exists (select 1 from $Issued x where x.AccountKey = a.AccountKey and x.Agent = @agent and x.ValueDate >= '$From'))"
$Customers = "a.SortGroup >= 100 and a.SortGroup < 200"
$AccCols = "a.AccountKey as [key], a.FullName as name, a.City as city, a.Phone as phone, a.TaxFileNum as taxId, a.Agent as agent,
  ag.Name as agentName, a.Balance as balance, ct.Details as terms, ld.lastDate as lastDate, a.DocCurr as docCurr, a.MatchCurr as matchCurr, fb.d as balanceCur, fb.n as curMoves"
$AccBase = "Accounts a
  left join AgentWarehouseNames ag on ag.Sort = 1 and ag.NameID = a.Agent
  outer apply (select top 1 Details from CreditTerms where CreditTermsCode = a.CreditTermsCode) ct
  left join (select AccountKey, max(ValueDate) as lastDate from $Issued z where DocumentID in ($AllTypes) group by AccountKey) ld on ld.AccountKey = a.AccountKey"
# שקל בקוד של חשבשבת (ש"ח), באותיות שלא תלויות בקידוד הקובץ
$Nis = "(nchar(1513)+char(34)+nchar(1495))"
# לקוח במטבע חוץ: בכרטסת SuF הוא שקלים לפי השער ביום המסמך (חשבונית 10301: 31,395 מול ‎$10,465), והסכום במטבע שלו ב־SuFDlr. Accounts.Balance בשקלים בלבד
$AccFrom = "$AccBase
  left join (select m.AccountKey, sum(case when m.DebitCredit = 1 then -m.SuFDlr else m.SuFDlr end) as d, sum(case when m.SuFDlr <> 0 then 1 else 0 end) as n from JurnalTransMoves m
    where m.AccountKey in (select AccountKey from Accounts where isnull(DocCurr, '') not in ('', $Nis) or isnull(MatchCurr, '') not in ('', $Nis)) group by m.AccountKey) fb on fb.AccountKey = a.AccountKey"

# שורה בתעודה, בחשבונית או בהחזרה: מה שיצא או חזר מול שורה אחרת (יתרה לאספקה, הוזמן מול סופק)
$MoveCols = "c.ID as id, c.BaseMoveID as baseId, c.StockID as docId, c.ItemKey as itemKey, c.Quantity as qty, s.DocumentID as type, d.DocName as typeName, s.DocNumber as number,
  s.ValueDate as date, s.DocCancel as cancelled, s.ExtraText1 as customerPo, s.Reference as reference, s.AccountKey as accountKey, s.AccountName as accountName"
$MoveFrom = "StockMoves c join $Issued s on s.ID = c.StockID left join DocumentsDef d on d.DocumentID = s.DocumentID"

function IdList($rows, [string]$field = "id") { $ids = @($rows | ForEach-Object { [int]$_[$field] } | Select-Object -Unique); if ($ids.Count) { return ($ids -join ",") } return "0" }
# רווח תופס גם פיסוק: "קליית חממה 1993" מוצא את "קליית חממה (1993) בע""מ"
function LikeOf([string]$q) { return "%" + (($q.Trim() -replace '([\[%_])', '[$1]') -replace '\s+', '%') + "%" }

# מק"ט בלי פיסוק, אותיות קטנות, ובלי DOT שלפני ספרות: Dot166067 = DOT 166067 = 166067
function ItemNorm($s) { return ((([string]$s).ToLowerInvariant()) -replace '[^a-z0-9א-ת]', '') -replace '^dot(?=\d)', '' }
# לחיפוש: רווח, מקף ומעבר בין אותיות לספרות תופסים כל פיסוק (BOX1640 מוצא גם BOX 1640)
function ItemLike([string]$q) {
  $core = (ItemNorm $q) -replace '([\[%_])', '[$1]'
  return "%" + ($core -replace '(?<=[a-zא-ת])(?=\d)|(?<=\d)(?=[a-zא-ת])', '%') + "%"
}
# מי מהפריטים שנמצאו הוא הפריט שביקשו: אותו מק"ט, או מפתח חליפי. פריט אחד שנמצא הוא הפריט. אחרת האתר מציע לבחור
function Pick-ItemKeys([string]$q, $items) {
  $want = ItemNorm $q
  $hit = @($items | Where-Object { (ItemNorm $_.itemKey) -eq $want -or ($_.alterNum -and (ItemNorm $_.alterNum) -eq $want) } | ForEach-Object { [string]$_.itemKey })
  if ($hit.Count) { return ,$hit }
  if (@($items).Count -eq 1) { return ,@([string]@($items)[0].itemKey) }
  return ,@()
}

$script:dcLow = $null
function DcLow { if ($null -eq $script:dcLow) { $script:dcLow = [int](Scalar "select isnull(min(DebitCredit), 0) as v from JurnalTransMoves") } return $script:dcLow }

function Run-Query([string]$kind, $params, [int]$agent) {
  $p = @{ agent = $agent }
  switch ($kind) {
    "search" {
      $q = [string]$params.q
      $p.q = $q; $p.like = LikeOf $q
      $num = 0; if ([int]::TryParse($q, [ref]$num)) { $p.num = $num } else { $p.num = -1 }
      $p.from = if ($params.all) { $From } else { (Get-Date).AddYears(-1).ToString("yyyyMMdd") }
      $accounts = Query "select top 20 $AccCols from $AccFrom where $Customers and $ScopeAcc and (a.FullName like @like or a.AccountKey = @q or a.TaxFileNum = @q or a.Phone like @like) order by ld.lastDate desc" $p
      $docs = Query "select top 40 $DocCols from $DocFrom where s.DocumentID in ($AllTypes) and s.ValueDate >= @from and $ScopeDoc
        and (s.DocNumber = @num or s.Reference = @num or s.ExtraText1 like @like or s.AccountName like @like or s.AccountKey = @q) order by s.ValueDate desc, s.ID desc" $p
      $lines = Query "select $LineCols from StockMoves m $LineJoins where m.StockID in ($(IdList $docs))" @{}
      $items = Query "select top 20 m.ItemKey as itemKey, max(m.ItemName) as itemName, max(m.AlterNum) as alterNum, count(distinct m.StockID) as orders, max(s.ValueDate) as lastDate
        from StockMoves m join $Issued s on s.ID = m.StockID
        where s.DocumentID in ($($Groups.orders)) and s.ValueDate >= '$From' and $ScopeDoc and (m.ItemKey like @like or m.ItemName like @like or m.AlterNum like @like)
        group by m.ItemKey order by max(s.ValueDate) desc" $p
      return @{ accounts = $accounts; docs = $docs; lines = $lines; items = $items }
    }
    "customers" {
      $q = [string]$params.q
      $p.like = LikeOf $q; $p.q = $q
      $accounts = Query "select top 400 $AccCols from $AccFrom where $Customers and $ScopeAcc and (@q = '' or a.FullName like @like or a.AccountKey = @q or a.City like @like)
        order by case when ld.lastDate is null then 1 else 0 end, ld.lastDate desc" $p
      return @{ accounts = $accounts }
    }
    "names" {
      # כל הלקוחות שהמשתמש רואה, הפעיל ביותר קודם: הרשימה שהבקשה החופשית מזהה בה שמות
      $accounts = Query "select top 3000 a.AccountKey as [key], a.FullName as name, a.City as city, ld.lastDate as lastDate from $AccBase where $Customers and $ScopeAcc
        order by case when ld.lastDate is null then 1 else 0 end, ld.lastDate desc" $p
      return @{ accounts = $accounts }
    }
    "customer" {
      $p.key = [string]$params.key
      $accounts = Query "select $AccCols, a.EMail as email, a.Address as address from $AccFrom where a.AccountKey = @key and $ScopeAcc" $p
      if (-not $accounts.Count) { return @{ accounts = @(); docs = @(); lines = @(); scope = @(@{ full = 0 }) } }
      $full = if ($agent -eq 0 -or [int]$accounts[0].agent -eq $agent) { 1 } else { 0 }
      $p.full = $full
      $docs = Query "select top 400 $DocCols from $DocFrom where s.AccountKey = @key and s.DocumentID in ($AllTypes) and s.ValueDate >= '$From'
        and (@full = 1 or s.Agent = @agent) order by s.ValueDate desc, s.ID desc" $p
      $ids = IdList @($docs | Where-Object { ",$($Groups.orders),$($Groups.notes)," -like "*,$($_.type),*" })
      $lines = Query "select top 2500 $LineCols from StockMoves m $LineJoins where m.StockID in ($ids)" @{}
      if ($full -eq 0) { $accounts[0].balance = $null; $accounts[0].balanceCur = $null }
      return @{ accounts = $accounts; docs = $docs; lines = $lines; scope = @(@{ full = $full }) }
    }
    "docs" {
      $types = $Groups[[string]$params.group]
      if (-not $types) { throw "unknown group" }
      $p.from = ([string]$params.from) -replace '-', ''; $p.to = ([string]$params.to) -replace '-', ''; $p.key = [string]$params.key
      $docs = Query "select top 1500 $DocCols from $DocFrom where s.DocumentID in ($types) and s.ValueDate >= @from and s.ValueDate < dateadd(day, 1, cast(@to as date))
        and (@key = '' or s.AccountKey = @key) and $ScopeDoc order by s.ValueDate desc, s.DocNumber desc" $p
      $lines = Query "select top 6000 $LineCols from StockMoves m $LineJoins where m.StockID in ($(IdList $docs))" @{}
      return @{ docs = $docs; lines = $lines }
    }
    "doc" {
      $p.id = [int]$params.id
      $doc = Query "select $DocCols, s.Address as address, s.City as city, s.Phone as phone, cast(s.Details as nvarchar(400)) as details, s.ExtraText2 as weight
        from $DocFrom where s.ID = @id and s.DocumentID in ($AllTypes) and $ScopeDoc" $p
      if (-not $doc.Count) { return @{ doc = @(); lines = @(); parents = @(); children = @() } }
      $lines = Query "select $LineCols from StockMoves m $LineJoins where m.StockID = @id order by m.LineNum, m.ID" @{ id = $p.id }
      $parents = Query "select $DocCols from $DocFrom where s.ID in (select b.StockID from StockMoves b where b.ID in (select BaseMoveID from StockMoves where StockID = @id and BaseMoveID > 0)) and s.ID <> @id order by s.ValueDate" @{ id = $p.id }
      $children = Query "select $DocCols from $DocFrom where s.ID in (select c.StockID from StockMoves c where c.BaseMoveID in (select ID from StockMoves where StockID = @id)) and s.ID <> @id order by s.ValueDate" @{ id = $p.id }
      return @{ doc = $doc; lines = $lines; parents = $parents; children = $children }
    }
    "docfull" {
      # גילוי לקריאה בלבד (תעודת ייצוא → חשבון יצוא, 22.11.2026): כל העמודות של מסמך אחד כמו שהן בחשבשבת, כדי לדעת איפה יושבים הקרטונים,
      # המשטחים, המשקל, Ship To, HS ו־Incoterms. לבעלים בלבד (האתר עוצר כל אחד אחר לפני שהבקשה מגיעה לכאן).
      # אין כאן ניחוש של שמות עמודות: s.* ו־m.* מחזירים הכל, והמבנה של הטבלאות מגיע מ־INFORMATION_SCHEMA. כל חלק שנכשל נרשם ב־errors ולא עוצר את השאר.
      $p.id = [int]$params.id
      $errors = New-Object System.Collections.ArrayList
      $header = Query "select s.*, d.DocName as typeName from $DocFrom where s.ID = @id and s.DocumentID in ($AllTypes) and $ScopeDoc" $p
      if (-not $header.Count) { return @{ header = @(); lines = @(); definitions = @(); exportAddress = @(); columns = @(); errors = @() } }
      $lines = Query "select m.* from StockMoves m where m.StockID = @id order by m.LineNum, m.ID" @{ id = $p.id }
      $definitions = @()
      try { $definitions = Query "select * from DocumentsDef where DocumentID in (35, 36, 119, 120, 135)" @{} } catch { [void]$errors.Add("DocumentsDef: $($_.Exception.Message)") }
      # כתובת הייצוא של המסמך (Stock.ExportAddr → ExportAdress). שם עמודת המפתח בטבלה לא נבדק: מנסים כמה, ומה שנכשל נרשם
      $exportAddress = @()
      $ea = [string]$header[0]["ExportAddr"]
      if ($ea -and $ea -ne "0") {
        foreach ($col in @("ID", "ExportAddr", "ExpAddressID")) {
          try { $exportAddress = Query "select top 3 e.* from ExportAdress e where e.$col = @ea" @{ ea = $ea }; if (@($exportAddress).Count) { break } } catch { [void]$errors.Add("ExportAdress.${col}: $($_.Exception.Message)") }
        }
      }
      # מבנה הטבלאות, וכל עמודה בכל טבלה ששמה כולל Extra: כך רואים אילו שדות נוספים יש בחברה (שמות הכותרות שלהם, אם הם נשמרים בטבלה אחרת, יופיעו כאן)
      $columns = @()
      try { $columns = Query "select TABLE_NAME as tbl, COLUMN_NAME as col, DATA_TYPE as typ, CHARACTER_MAXIMUM_LENGTH as len from INFORMATION_SCHEMA.COLUMNS where TABLE_NAME in ('Stock', 'StockMoves', 'DocumentsDef', 'ExportAdress') or COLUMN_NAME like '%Extra%' order by TABLE_NAME, ORDINAL_POSITION" @{} } catch { [void]$errors.Add("INFORMATION_SCHEMA: $($_.Exception.Message)") }
      return @{ header = $header; lines = $lines; definitions = $definitions; exportAddress = $exportAddress; columns = $columns; errors = @($errors | ForEach-Object { [string]$_ }) }
    }
    "itemfull" {
      # גילוי לקריאה בלבד (זיכוי לקוח ה 15.12.2026, "Invalid column name 'BarCode'"): כל העמודות של עד 10 כרטיסי פריט כמו שהם בחשבשבת,
      # מבנה טבלת Items, וכמה כרטיסים עם ברקוד NULL מול ריק. לבעלים בלבד (האתר עוצר כל אחד אחר). כל חלק שנכשל נרשם ב־errors ולא עוצר את השאר.
      $keys = @($params.codes | ForEach-Object { ([string]$_).Trim() } | Where-Object { $_ } | Select-Object -Unique -First 10)
      if (-not $keys.Count) { return @{ items = @(); columns = @(); barcode = @(); errors = @() } }
      $errors = New-Object System.Collections.ArrayList
      $kp = @{}; $names = @(); for ($i = 0; $i -lt $keys.Count; $i++) { $kp["k$i"] = $keys[$i]; $names += "@k$i" }
      $items = @()
      try { $items = Query "select i.* from Items i where i.ItemKey in ($($names -join ',')) order by i.ID" $kp } catch { [void]$errors.Add("Items: $($_.Exception.Message)") }
      $columns = @()
      try { $columns = Query "select COLUMN_NAME as col, DATA_TYPE as typ, CHARACTER_MAXIMUM_LENGTH as len, IS_NULLABLE as nullable, COLUMN_DEFAULT as def from INFORMATION_SCHEMA.COLUMNS where TABLE_NAME = 'Items' order by ORDINAL_POSITION" @{} } catch { [void]$errors.Add("INFORMATION_SCHEMA: $($_.Exception.Message)") }
      $barcode = @()
      try { $barcode = Query "select count(*) as total, sum(case when i.BarCode is null then 1 else 0 end) as nulls, sum(case when i.BarCode = '' then 1 else 0 end) as empties from Items i" @{} } catch { [void]$errors.Add("BarCode: $($_.Exception.Message)") }
      return @{ items = $items; columns = $columns; barcode = $barcode; errors = @($errors | ForEach-Object { [string]$_ }) }
    }
    "item" {
      $p.key = [string]$params.key
      $docs = Query "select top 800 $DocCols from $DocFrom where s.DocumentID in ($($Groups.orders)) and s.ValueDate >= '$From' and $ScopeDoc
        and s.ID in (select StockID from StockMoves where ItemKey = @key) order by s.ValueDate desc" $p
      $lines = Query "select $LineCols from StockMoves m $LineJoins where m.ItemKey = @key and m.StockID in ($(IdList $docs))" @{ key = $p.key }
      return @{ docs = $docs; lines = $lines }
    }
    "supply" {
      # הוזמן מול סופק: כל הזמנות הלקוח, השורות, מה שיצא עליהן, מה שחזר, ותעודות של הלקוח שלא יושבות על השורות. הצירוף עם GOLD FLOW והחשבון באתר (rules/hash-supply.ts)
      # ExpireDate הוא "ת. אספקה" של השורה; DueDate הוא תאריך התשלום. בלי מחירים: הדוח על כמויות
      $p.key = [string]$params.key
      $accounts = Query "select a.AccountKey as [key], a.FullName as name, a.City as city, a.Agent as agent, ag.Name as agentName
        from Accounts a left join AgentWarehouseNames ag on ag.Sort = 1 and ag.NameID = a.Agent where a.AccountKey = @key and $Customers and $ScopeAcc" $p
      if (-not $accounts.Count) { return @{ accounts = @(); scope = @(@{ full = 0 }); docs = @(); lines = @(); children = @(); returns = @(); loose = @() } }
      $full = if ($agent -eq 0 -or [int]$accounts[0].agent -eq $agent) { 1 } else { 0 }
      $p.full = $full
      $docs = Query "select top 1500 s.ID as id, s.DocumentID as type, d.DocName as typeName, s.DocNumber as number, s.ValueDate as date, s.AccountKey as accountKey, s.AccountName as accountName,
          s.ExtraText1 as customerPo, s.Reference as reference, s.Agent as agent, s.DocCancel as cancelled
        from $DocFrom where s.AccountKey = @key and s.DocumentID in ($($Groups.orders)) and s.ValueDate >= '$From' and (@full = 1 or s.Agent = @agent) order by s.ValueDate desc, s.ID desc" $p
      if (-not @($docs).Count) { return @{ accounts = $accounts; scope = @(@{ full = $full }); docs = @(); lines = @(); children = @(); returns = @(); loose = @() } }
      $docIds = IdList $docs
      $lines = Query "select top 8000 m.ID as id, m.StockID as docId, m.LineNum as line, m.ItemKey as itemKey, m.ItemName as itemName, m.Quantity as qty, cast(m.Details as nvarchar(200)) as details,
          m.AlterNum as alterNum, m.BaseMoveID as baseId, m.DueDate as due, m.ExpireDate as expire, m.CancelBalQuant as closedQty
        from StockMoves m where m.StockID in ($docIds)" @{}
      $children = Query "select $MoveCols from $MoveFrom where c.BaseMoveID in ($(IdList $lines)) and s.DocumentID in ($NotesInv)" @{}
      $loose = Query "select top 2000 $MoveCols from $MoveFrom where s.AccountKey = @key and s.DocumentID in ($($Groups.notes)) and (@full = 1 or s.Agent = @agent)
        and s.ValueDate >= (select min(ValueDate) from Stock where ID in ($docIds)) and c.ID not in ($(IdList $children)) order by s.ValueDate desc, c.ID desc" $p
      $returns = Query "select $MoveCols from $MoveFrom where s.DocumentID in ($($Groups.returns)) and c.BaseMoveID in ($(IdList (@($children) + @($loose))))" @{}
      return @{ accounts = $accounts; scope = @(@{ full = $full }); docs = $docs; lines = $lines; children = $children; returns = $returns; loose = $loose }
    }
    "balance" {
      # יתרה לאספקה: ההזמנות האחרונות של הפריט, מה שיצא על שורותיהן, מה שחזר, ותעודות של הפריט ללקוחות האלה שלא יושבות על השורות
      # (תעודה מ־GOLD FLOW נקלטת בלי קישור). הייצור והחישוב באתר (rules/hash-balance.ts)
      $q = [string]$params.key
      $p.like = ItemLike $q
      $p.account = [string]$params.account
      $items = Query "select top 30 m.ItemKey as itemKey, max(m.ItemName) as itemName, max(m.AlterNum) as alterNum, count(distinct s.ID) as orders, max(s.ValueDate) as lastDate
        from StockMoves m join $Issued s on s.ID = m.StockID
        where s.DocumentID in ($($Groups.orders)) and s.ValueDate >= '$From' and $ScopeDoc and (@account = '' or s.AccountKey = @account) and (m.ItemKey like @like or m.AlterNum like @like)
        group by m.ItemKey order by max(s.ValueDate) desc" $p
      $keys = Pick-ItemKeys $q $items
      $none = @{ items = $items; keys = @(); docs = @(); lines = @(); children = @(); returns = @(); loose = @() }
      if (-not @($keys).Count) { return $none }
      $kp = @{}; $names = @()
      for ($i = 0; $i -lt @($keys).Count; $i++) { $kp["k$i"] = [string]@($keys)[$i]; $names += "@k$i" }
      $in = $names -join ","
      foreach ($k in $kp.Keys) { $p[$k] = $kp[$k] }
      $docs = Query "select top 12 $DocCols from $DocFrom where s.DocumentID in ($($Groups.orders)) and s.ValueDate >= '$From' and $ScopeDoc and (@account = '' or s.AccountKey = @account)
        and s.ID in (select StockID from StockMoves where ItemKey in ($in)) order by s.ValueDate desc, s.ID desc" $p
      if (-not @($docs).Count) { return $none }
      $docIds = IdList $docs
      $lines = Query "select $LineCols from StockMoves m $LineJoins where m.ItemKey in ($in) and m.StockID in ($docIds)" $kp
      $children = Query "select $MoveCols from $MoveFrom where c.BaseMoveID in ($(IdList $lines)) and s.DocumentID in ($NotesInv)" @{}
      $loose = Query "select top 200 $MoveCols from $MoveFrom where c.ItemKey in ($in) and s.DocumentID in ($($Groups.notes))
        and s.AccountKey in (select AccountKey from Stock where ID in ($docIds)) and s.ValueDate >= (select min(ValueDate) from Stock where ID in ($docIds))
        and c.ID not in ($(IdList $children)) order by s.ValueDate desc, c.ID desc" $kp
      $returns = Query "select $MoveCols from $MoveFrom where s.DocumentID in ($($Groups.returns)) and c.BaseMoveID in ($(IdList (@($children) + @($loose))))" @{}
      return @{ items = $items; keys = @(@($keys) | ForEach-Object { @{ key = $_ } }); docs = $docs; lines = $lines; children = $children; returns = $returns; loose = $loose }
    }
    "ledger" {
      $p.key = [string]$params.key
      # חוב — רק ללקוח שהסוכן רשום עליו בכרטיס
      $accounts = Query "select $AccCols from $AccFrom where a.AccountKey = @key and (@agent = 0 or a.Agent = @agent)" $p
      if (-not $accounts.Count) { return @{ accounts = @(); totals = @(); moves = @() } }
      $p.dc = DcLow
      $totals = Query "select sum(case when m.DebitCredit = @dc then m.SuF else 0 end) as sum0, sum(case when m.DebitCredit <> @dc then m.SuF else 0 end) as sum1,
        sum(case when m.DebitCredit = @dc and t.ValueDate < '$From' then m.SuF else 0 end) as open0, sum(case when m.DebitCredit <> @dc and t.ValueDate < '$From' then m.SuF else 0 end) as open1,
        sum(case when m.DebitCredit = @dc and t.ValueDate < '$From' then m.SuFDlr else 0 end) as curOpen0, sum(case when m.DebitCredit <> @dc and t.ValueDate < '$From' then m.SuFDlr else 0 end) as curOpen1
        from JurnalTransMoves m join JurnalTrans t on t.TransID = m.TransID where m.AccountKey = @key" $p
      $moves = Query "select top 3000 t.ValueDate as date, t.DueDate as due, cast(isnull(t.Details, t.Description) as nvarchar(200)) as details, t.Referance as ref, t.DocumentID as docType,
        case when m.DebitCredit = @dc then 0 else 1 end as dc, m.SuF as amount, m.SuFDlr as amountCur, case when m.FullMatch <> 0 then 1 else 0 end as matched
        from JurnalTransMoves m join JurnalTrans t on t.TransID = m.TransID where m.AccountKey = @key and t.ValueDate >= '$From' order by t.ValueDate, t.TransID" $p
      return @{ accounts = $accounts; totals = $totals; moves = $moves }
    }
    "debts" {
      $p.dc = DcLow; $p.today = (Get-Date).ToString("yyyyMMdd")
      $debts = Query "select a.AccountKey as [key], a.FullName as name, ag.Name as agentName, ct.Details as terms, a.Balance as balance, a.DocCurr as docCurr, a.MatchCurr as matchCurr,
          x.sum0, x.sum1, x.overdue0, x.overdue1, x.oldest0, x.oldest1, x.cur0, x.cur1, x.curOverdue1, x.curMoves
        from Accounts a
        left join AgentWarehouseNames ag on ag.Sort = 1 and ag.NameID = a.Agent
        outer apply (select top 1 Details from CreditTerms where CreditTermsCode = a.CreditTermsCode) ct
        left join (select m.AccountKey,
            sum(case when m.DebitCredit = @dc then m.SuF else 0 end) as sum0,
            sum(case when m.DebitCredit <> @dc then m.SuF else 0 end) as sum1,
            sum(case when m.DebitCredit = @dc and m.FullMatch = 0 and isnull(t.DueDate, t.ValueDate) < @today then m.SuF else 0 end) as overdue0,
            sum(case when m.DebitCredit <> @dc and m.FullMatch = 0 and isnull(t.DueDate, t.ValueDate) < @today then m.SuF else 0 end) as overdue1,
            min(case when m.DebitCredit = @dc and m.FullMatch = 0 then isnull(t.DueDate, t.ValueDate) end) as oldest0,
            min(case when m.DebitCredit <> @dc and m.FullMatch = 0 then isnull(t.DueDate, t.ValueDate) end) as oldest1,
            sum(case when m.DebitCredit = @dc then m.SuFDlr else 0 end) as cur0,
            sum(case when m.DebitCredit <> @dc then m.SuFDlr else 0 end) as cur1,
            sum(case when m.DebitCredit <> @dc and m.FullMatch = 0 and isnull(t.DueDate, t.ValueDate) < @today then m.SuFDlr else 0 end) as curOverdue1,
            sum(case when m.SuFDlr <> 0 then 1 else 0 end) as curMoves
          from JurnalTransMoves m join JurnalTrans t on t.TransID = m.TransID group by m.AccountKey) x on x.AccountKey = a.AccountKey
        where $Customers and a.Balance <> 0 and (@agent = 0 or a.Agent = @agent)" $p
      return @{ debts = $debts }
    }
    "agents" {
      if ($agent -ne 0) { throw "agents: all scope only" }
      return @{ agents = (Query "select NameID as no, Name as name, Active as active from AgentWarehouseNames where Sort = 1 order by NameID" @{}) }
    }
    # בקשת חומר עזר (בעלים 3.11). בלי key: הפריטים שהוזמנו מספקים בחצי השנה האחרונה, כל פריט עם ההזמנה האחרונה שלו. עם key (מק"ט נעול): הרכש האחרון שלו, בלי הגבלת זמן. שאר הדוחות כאן הם של לקוחות
    "purchased" {
      if ($agent -ne 0) { throw "purchased: all scope only" }
      $types = @(Query "select DocumentID as id from DocumentsDef where DocName like N'%הזמנ%רכש%' or DocName like N'%הזמנ%ספק%'" @{}) | ForEach-Object { [int]$_.id }
      if (-not @($types).Count) { throw "purchased: no purchase order type in DocumentsDef" }
      $p.key = [string]$params.key
      # ת. אספקה = ExpireDate, תאריך תשלום = DueDate (נבדק על הזמנה 14403). האתר בוחר (rules/hash-query.ts purchaseDue)
      $items = Query "select top 1500 l.itemKey, l.itemName, l.alterNum, l.orders, l.details, l.docId, l.number, l.date, l.lineDue, l.expire, l.extra1, l.extra2, l.baseDate, l.docDue, l.payDate, l.accountKey, l.accountName, l.qty, l.price, l.currency from (
          select m.ItemKey as itemKey, m.ItemName as itemName, m.AlterNum as alterNum, cast(m.Details as nvarchar(200)) as details, s.ID as docId, s.DocNumber as number, s.ValueDate as date, m.DueDate as lineDue, m.ExpireDate as expire, m.ExtraDate1 as extra1, m.ExtraDate2 as extra2, m.BaseDate as baseDate, s.DueDate as docDue, s.PayDate as payDate,
            s.AccountKey as accountKey, s.AccountName as accountName, m.Quantity as qty, m.Price as price, m.CurrencyCode as currency,
            row_number() over (partition by m.ItemKey order by s.ValueDate desc, s.ID desc, m.ID desc) as rn, count(*) over (partition by m.ItemKey) as orders
          from StockMoves m join $Issued s on s.ID = m.StockID
          where s.DocumentID in ($(@($types) -join ',')) and ((@key = '' and s.ValueDate >= dateadd(month, -6, getdate())) or m.ItemKey = @key) and isnull(s.DocCancel, 0) = 0 and isnull(m.ItemKey, '') <> '') l
        where l.rn = 1 order by l.date desc" $p
      return @{ items = $items }
    }
    # רכש, חלק 1 (בעלים 16.11): שורות הזמנות רכש (קוד 34 בקובץ) מ־from, וכל שורה שעוד פתוחה מהשנה האחרונה, עם מה שנקלט עליהן ב־ת.מ. רכש (קוד 23).
    # היתרה לאספקה = SupplyQuantity (נבדק 15-16.11 על הזמנה 26900021: קבלה מורידה, ביטול עם "פתיחת מסמך בסיס" מחזיר). קריאה בלבד, רק בהיקף "הכל"
    "purchasing" {
      if ($agent -ne 0) { throw "purchasing: all scope only" }
      $po = @(Query "select AgentDocComrade as id from DocumentsDefV6 where Version6Code = 34" @{}) | ForEach-Object { [int]$_.id } | Where-Object { $_ -gt 0 }
      $rc = @(Query "select AgentDocComrade as id from DocumentsDefV6 where Version6Code = 23" @{}) | ForEach-Object { [int]$_.id } | Where-Object { $_ -gt 0 }
      # חלק 6: חשבונית רכש (קוד 7 בקובץ). חשבונית שנקלטה ישירות על שורת ההזמנה נספרת גם כ"התקבל"; על ת.מ. — הבסיס שלה הוא שורת ה־ת.מ., לא נספרת פעמיים
      $iv = @(Query "select AgentDocComrade as id from DocumentsDefV6 where Version6Code = 7" @{}) | ForEach-Object { [int]$_.id } | Where-Object { $_ -gt 0 }
      if (-not @($po).Count) { throw "purchasing: no purchase order type in DocumentsDefV6" }
      if (-not @($rc).Count) { $rc = @(0) }
      if (-not @($iv).Count) { $iv = @(0) }
      $in = @($rc) + @($iv)
      $p.from = ([datetime]::ParseExact([string]$params.from, "yyyy-MM-dd", $null)).ToString("yyyyMMdd")
      $lines = Query "select top 2000 m.ID as lineId, s.ID as docId, s.DocNumber as number, s.ValueDate as date, s.AccountKey as accountKey, s.AccountName as accountName,
          m.LineNum as line, m.ItemKey as itemKey, m.ItemName as itemName, cast(m.Details as nvarchar(200)) as details, m.Quantity as qty, m.SupplyQuantity as openQty,
          m.CancelBalQuant as closedQty, isnull(rc.q, 0) as received, rc.lastDate as receivedAt, m.ExpireDate as expire, m.DueDate as lineDue,
          m.Price as price, m.CurrencyCode as currency, s.CloseType as closeType
        from StockMoves m join $Issued s on s.ID = m.StockID
        left join (select r.BaseMoveID, sum(r.Quantity) as q, max(rs.ValueDate) as lastDate from StockMoves r join $Issued rs on rs.ID = r.StockID
                   where r.BaseMoveID > 0 and isnull(rs.DocCancel, 0) = 0 and rs.DocumentID in ($(@($in) -join ','))
                   group by r.BaseMoveID) rc on rc.BaseMoveID = m.ID
        where s.DocumentID in ($(@($po) -join ',')) and isnull(s.DocCancel, 0) = 0 and isnull(m.ItemKey, '') <> ''
          and (s.ValueDate >= @from or (m.SupplyQuantity > 0 and s.ValueDate >= dateadd(year, -1, getdate())))
        order by s.ValueDate desc, s.ID desc, m.LineNum" $p
      # ת.מ. רכש מ־from (חלק 5): כדי לאמת קבלה שהמחסנאי אישר ב־GOLD FLOW ונקלטה — לפי המספר שלנו, הספק והשורה בהזמנה (BaseMoveID)
      $receipts = Query "select top 2000 r.ID as lineId, rs.ID as docId, rs.DocNumber as number, rs.ValueDate as date, rs.AccountKey as accountKey,
          r.BaseMoveID as baseId, r.ItemKey as itemKey, r.Quantity as qty, r.LineNum as line, r.ItemName as itemName, r.Price as price, r.CurrencyCode as currency
        from StockMoves r join $Issued rs on rs.ID = r.StockID
        where rs.DocumentID in ($(@($rc) -join ',')) and isnull(rs.DocCancel, 0) = 0 and rs.ValueDate >= @from
        order by rs.ValueDate desc, rs.ID desc, r.LineNum" $p
      # חלק 6 (1.14.0): חשבוניות רכש מ־from — לאמת חשבונית ספק שהמשרד אישר ב־GOLD FLOW (לפי מספר החשבונית של הספק והספק)
      $invoices = Query "select top 2000 r.ID as lineId, rs.ID as docId, rs.DocNumber as number, rs.ValueDate as date, rs.AccountKey as accountKey,
          r.BaseMoveID as baseId, r.ItemKey as itemKey, r.Quantity as qty, r.LineNum as line, r.Price as price, r.CurrencyCode as currency
        from StockMoves r join $Issued rs on rs.ID = r.StockID
        where rs.DocumentID in ($(@($iv) -join ',')) and isnull(rs.DocCancel, 0) = 0 and rs.ValueDate >= @from
        order by rs.ValueDate desc, rs.ID desc, r.LineNum" $p
      return @{ lines = $lines; receipts = $receipts; invoices = $invoices }
    }
    "lines" {
      $ids = @($params.ids | ForEach-Object { [int]$_ } | Where-Object { $_ -gt 0 } | Select-Object -First 40)
      if (-not $ids.Count) { return @{ lines = @() } }
      $lines = Query "select $LineCols, s.DocNumber as docNumber, s.ValueDate as docDate, s.AccountKey as accountKey, s.AccountName as accountName, s.Currency as docCurrency
        from StockMoves m join $Issued s on s.ID = m.StockID $LineJoins where m.ID in ($($ids -join ',')) and s.DocumentID in ($AllTypes) and $ScopeDoc" $p
      return @{ lines = $lines }
    }
    default { throw "unknown kind $kind" }
  }
}

# ---------- בדיקה ידנית ----------
function Show-Test([string]$kind, $params, [int]$agent = 0) {
  $sw = [Diagnostics.Stopwatch]::StartNew()
  try {
    $res = Run-Query $kind $params $agent
    $parts = @($res.Keys | ForEach-Object { "$_=$(@($res[$_]).Count)" })
    Write-Host ("{0,-10} ok  {1,6} ms  {2}" -f $kind, $sw.ElapsedMilliseconds, ($parts -join " ")) -ForegroundColor Green
    return $res
  } catch {
    Write-Host ("{0,-10} ERR {1}" -f $kind, $_.Exception.Message) -ForegroundColor Red
    return $null
  }
}

if ($Test -eq "all") {
  # כל דוח עם דוגמה אמיתית מהנתונים — כדי לראות שכל שאילתה רצה מול OT2016, ומה הכיוון של חובה בכרטסת
  $ag = Show-Test "agents" @{}
  [void](Show-Test "purchasing" @{ from = (Get-Date).AddDays(-30).ToString("yyyy-MM-dd") })
  $cs = Show-Test "customers" @{ q = "" }
  $key = ""; if ($cs -and @($cs.accounts).Count) { $key = [string]@($cs.accounts)[0].key }
  $from = (Get-Date).AddMonths(-1).ToString("yyyy-MM-01"); $to = (Get-Date).ToString("yyyy-MM-dd")
  [void](Show-Test "docs" @{ group = "notes"; from = $from; to = $to; key = "" })
  [void](Show-Test "docs" @{ group = "invoices"; from = $from; to = $to; key = "" })
  $cu = $null; if ($key) { $cu = Show-Test "customer" @{ key = $key } }
  $order = $null; if ($cu) { $order = @($cu.docs | Where-Object { ",$($Groups.orders)," -like "*,$($_.type),*" })[0] }
  if ($order) {
    $d = Show-Test "doc" @{ id = [int]$order.id }
    $first = $null; if ($d) { $first = @($d.lines)[0] }
    if ($first) {
      [void](Show-Test "item" @{ key = [string]$first.itemKey })
      [void](Show-Test "lines" @{ ids = @([int]$first.id) })
      Write-Host ("  line: {0} qty {1} supplied {2} invoiced {3}" -f $first.itemKey, $first.qty, $first.supplied, $first.invoiced)
    }
  }
  $q = if ($Arg) { $Arg } elseif ($key) { $key } else { "10" }
  [void](Show-Test "search" @{ q = $q; all = $true })
  if ($key) {
    $l = Show-Test "ledger" @{ key = $key }
    if ($l -and @($l.accounts).Count -and @($l.totals).Count) {
      $t = @($l.totals)[0]; $bal = @($l.accounts)[0].balance
      Write-Host ("  ledger {0}: balance {1} · sum0-sum1 {2} · open moves {3}" -f $key, $bal, ([double]$t.sum0 - [double]$t.sum1), @($l.moves | Where-Object { $_.matched -eq 0 }).Count)
    }
  }
  $db = Show-Test "debts" @{}
  if ($db) {
    foreach ($r in @($db.debts | Select-Object -First 3)) {
      Write-Host ("  debt {0}: balance {1} · sum0-sum1 {2} · overdue0 {3} · overdue1 {4}" -f $r.key, $r.balance, ([double]$r.sum0 - [double]$r.sum1), $r.overdue0, $r.overdue1)
    }
  }
  Write-Host "DebitCredit low value: $(DcLow)"
  exit 0
}
if ($Test) {
  [void](Show-Test $Test @{ q = $Arg; id = $Arg; key = $Arg; all = $true })
  exit 0
}

# ---------- הלולאה מול GOLD FLOW ----------
$config = Get-Content -LiteralPath $ConfigFile -Raw -Encoding UTF8 | ConvertFrom-Json
$token = [string]$config.token
if ($token -notmatch '^nhs_[0-9a-f]{48}$') { Log "no valid key in $ConfigFile"; exit 1 }
$headers = @{ Authorization = "Bearer $token" }

function Call([string]$action, $body) {
  $json = $body | ConvertTo-Json -Depth 8 -Compress
  $bytes = [Text.Encoding]::UTF8.GetBytes($json)
  $r = Invoke-WebRequest -UseBasicParsing -Uri "$Site/api/hash-query/$action" -Method Post -Headers $headers -ContentType "application/json; charset=utf-8" -Body $bytes -TimeoutSec 60
  $ms = New-Object IO.MemoryStream; $r.RawContentStream.CopyTo($ms)
  return ([Text.Encoding]::UTF8.GetString($ms.ToArray()) | ConvertFrom-Json)
}

# ---------- הפעמון (ntfy) ----------
# האתר מצלצל כשיש בקשה או תעודה (בעלים 1.11: "תעלה ובנה השכמה"; 4.11: "כן" לסוכן הזה בפעמון במקום שאלה כל 15 שניות).
# ntfy לא מבטיח זמינות, ולכן הכל נופל לבד: פעמון שלא נפתח או שנפל באמצע — שואלים בעצמנו כל $BellRetry שניות, ומנסים אותו שוב בכל סיבוב
$BellRetry = 15
$SyncEvery = 60
$script:bellTopic = ""
$script:bellLast = ""
$script:bellHeard = New-Object System.Collections.Generic.List[string]
$script:bellDown = $false
$script:asked = [Diagnostics.Stopwatch]::StartNew()

# מאזין עד $seconds שניות. ring — נשמע צלצול · quiet — עבר כל הזמן בשקט · down — לא נפתח או נפל באמצע.
# since הוא המזהה של הצלצול האחרון ששמענו: צלצול שנשלח בין שתי האזנות נשמע בהאזנה הבאה.
# עוד לא שמענו צלצול, או שהחיבור לא נפתח: משך מאז תחילת הפנייה האחרונה לאתר, בשעון של ntfy. השעון של המחשב הזה לא נכנס לעניין.
# צלצול מעיר פעם אחת, מה שלא יהיה ש־ntfy מחזיר: זוכרים את המזהים ששמענו, יותר ממכסה של יום שלם (כ־250).
# ntfy מחזיר עם since=<מזהה> גם צלצולים מאותה שנייה (נראה מולו ב־4.11: שני צלצולים באותה שנייה העירו זה את זה בלי סוף), ומה הוא עושה עם מזהה שכבר לא אצלו לא כתוב בתיעוד
function Listen-Bell([string]$topic, [double]$seconds) {
  if ($topic -ne $script:bellTopic) { $script:bellTopic = $topic; $script:bellLast = ""; $script:bellHeard.Clear() }
  $sw = [Diagnostics.Stopwatch]::StartNew()
  $req = $null; $resp = $null; $reader = $null
  $heard = $false
  $until = $seconds
  try {
    $since = if ($script:bellLast) { $script:bellLast } else { "$([int][Math]::Ceiling($script:asked.Elapsed.TotalSeconds) + 3)s" }
    $req = [Net.HttpWebRequest]::Create("https://ntfy.sh/$topic/json?since=$since")
    $req.Timeout = 5000
    $resp = $req.GetResponse()
    $stream = $resp.GetResponseStream()
    $reader = New-Object IO.StreamReader($stream)
    while ($true) {
      $left = $until - $sw.Elapsed.TotalSeconds
      if ($left -le 0.05) { break }
      # כל קריאה עד סוף הזמן: keepalive כל 45 שניות לא מאריך את ההמתנה. תם הזמן בלי שורה — חריגה, וזה הסוף הרגיל של המתנה מלאה
      $stream.ReadTimeout = [int]($left * 1000)
      $line = $reader.ReadLine()
      if ($null -eq $line) { break }
      $m = $null
      try { $m = $line | ConvertFrom-Json } catch { Write-Caught $_ "Listen-Bell" }
      # open ו־keepalive לא צלצול, וגם לא מזהה שאפשר לבקש אחריו
      if (-not $m -or $m.event -ne "message" -or [string]$m.id -notmatch '^[-_A-Za-z0-9]{1,64}$' -or $script:bellHeard.Contains([string]$m.id)) { continue }
      $script:bellHeard.Add([string]$m.id); while ($script:bellHeard.Count -gt 300) { $script:bellHeard.RemoveAt(0) }
      $script:bellLast = [string]$m.id
      if (-not $heard) {
        $heard = $true
        # צלצול חי: מיד. צלצול שחיכה: מי שחיכו איתו מגיעים באותו רגע, ונקראים עכשיו, כדי שלא יעירו אחד אחד
        if ($sw.Elapsed.TotalSeconds -ge 2) { break }
        $until = $sw.Elapsed.TotalSeconds + 0.3
      }
    }
  } catch {
    # לא נפתח: מזהה שנדחה לא ייתקע. בפעם הבאה לפי משך, ושום צלצול לא הולך לאיבוד כי המשך נמדד מהפנייה האחרונה לאתר
    if (-not $resp) { $script:bellLast = "" }
  } finally {
    if ($req) { try { $req.Abort() } catch { Write-Caught $_ "Listen-Bell" } }
    if ($reader) { try { $reader.Dispose() } catch { Write-Caught $_ "Listen-Bell" } }
    if ($resp) { try { $resp.Close() } catch { Write-Caught $_ "Listen-Bell" } }
  }
  if ($heard) { return "ring" }
  if ($sw.Elapsed.TotalSeconds -ge ($seconds - 0.5)) { return "quiet" }
  return "down"
}

# ההמתנה בין פניות: עד $seconds שניות, או עד צלצול. פעמון שלא זמין — לכל היותר $BellRetry שניות. ביומן רק כשהמצב משתנה, לא בכל סיבוב
function Wait-Wake([string]$topic, [double]$seconds) {
  $sw = [Diagnostics.Stopwatch]::StartNew()
  $heard = Listen-Bell $topic $seconds
  if ($heard -eq "down") {
    if (-not $script:bellDown) { $script:bellDown = $true; Log "bell: down, asking every $BellRetry s" }
    $left = [Math]::Min($seconds, $BellRetry) - $sw.Elapsed.TotalSeconds
    if ($left -gt 0) { Start-Sleep -Milliseconds ([int]($left * 1000)) }
  } elseif ($script:bellDown) {
    $script:bellDown = $false
    Log "bell: back"
  }
  return $heard
}

# ---------- עדכון בטוח וחזרה לגרסה הקודמת (1.16.0, ביקורת 10.12.2026 #7) ----------
$TaskName = "GOLD FLOW Hashavshevet query"
$SelfFile = $PSCommandPath
$SelfDir = Split-Path -Parent $PSCommandPath
$PrevFile = Join-Path $SelfDir "hash-query.prev.ps1"
$UpdateState = Join-Path $SelfDir "hash-query-update.json"
$script:UpdateWatch = $null
$script:RefusedVersion = ""
$script:RefusedAt = [DateTime]::MinValue

function Read-JsonFile([string]$Path) {
  try { if (Test-Path -LiteralPath $Path) { return (Get-Content -LiteralPath $Path -Raw -Encoding UTF8 | ConvertFrom-Json) } } catch { Write-Caught $_ "read $Path" }
  return $null
}
function Write-JsonFile([string]$Path, $Value) { [IO.File]::WriteAllText($Path, ($Value | ConvertTo-Json -Depth 6), (New-Object Text.UTF8Encoding $false)) }
function Get-TextVersion([string]$Text) {
  $m = [regex]::Match([string]$Text, '(?m)^\$Version = "([^"]+)"')
  if ($m.Success) { return $m.Groups[1].Value } else { return "" }
}
# "" = שלם ותקין. אחרת — למה לא
function Test-AgentText([string]$Text, [string]$Want) {
  if (-not $Text) { return "empty file" }
  $errors = $null
  [void][Management.Automation.Language.Parser]::ParseInput($Text, [ref]$null, [ref]$errors)
  if ($errors -and $errors.Count -gt 0) { return ("syntax error at line {0}: {1}" -f $errors[0].Extent.StartLineNumber, $errors[0].Message) }
  $line = [regex]::Match($Text, '(?m)^\$Version = "([^"]+)"\s*$')
  if (-not $line.Success) { return "no full version line" }
  if ($Want -and $line.Groups[1].Value -ne $Want) { return "the file is $($line.Groups[1].Value), not $Want" }
  if ($Text -notmatch '(?m)^# --- end of hash-query\.ps1 ---\s*$') { return "the file is cut (no last line)" }
  return ""
}
function Test-HeldVersion([string]$Latest) {
  $state = Read-JsonFile $UpdateState
  if (-not $state -or -not $state.held -or [string]$state.held.version -ne $Latest) { return $false }
  try { return [DateTime]::Parse([string]$state.held.until, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::RoundtripKind) -gt (Get-Date) } catch { return $false }
}
# אחרי עדכון או חזרה: התהליך יוצא, ואחרי 3 שניות המשימה מפעילה את הקובץ מחדש (כעבודה של המשימה). לא הצליח — החזרה של המשימה (5 דקות)
function Restart-Self {
  $cmd = "schtasks.exe /run /tn `"$TaskName`""
  if (-not (Get-Command Get-ScheduledTask -ErrorAction SilentlyContinue) -or -not (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue)) {
    $cmd = "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$SelfFile`""
  }
  try { Start-Process cmd.exe -WindowStyle Hidden -ArgumentList "/c ping -n 4 127.0.0.1 >nul & $cmd >nul 2>&1" } catch { Write-Caught $_ "restart" }
}
function Undo-AgentUpdate([string]$Why) {
  if (-not (Test-Path -LiteralPath $PrevFile)) { Log "! version $Version did not come up ($Why), and there is no previous version to go back to"; return $false }
  $prevVersion = Get-TextVersion (Get-Content -LiteralPath $PrevFile -Raw -Encoding UTF8)
  Copy-Item -LiteralPath $PrevFile -Destination $SelfFile -Force
  Write-JsonFile $UpdateState @{ held = @{ version = $Version; until = (Get-Date).AddHours(6).ToString("o"); why = $Why; back = $prevVersion } }
  Log "! rollback $Version -> $prevVersion`: $Why"
  try { [void](Call "event" @{ kind = "agent-update-rollback"; agent = "hash-query"; computer = $env:COMPUTERNAME; from = $Version; to = $prevVersion; why = $Why }) } catch { Write-Caught $_ "rollback report" }
  return $true
}
# כל עלייה של גרסה שהותקנה ועוד לא אושרה נספרת. השלישית תוך 15 דקות = שתי יציאות מהירות — חוזרים
function Invoke-UpdateGuard {
  $state = Read-JsonFile $UpdateState
  if (-not $state -or [string]$state.to -ne $Version) { return }
  $now = Get-Date
  $starts = @(@($state.starts) | Where-Object { $_ } | ForEach-Object {
      try { [DateTime]::Parse([string]$_, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::RoundtripKind) } catch { $null }
    } | Where-Object { $_ -and ($now - $_).TotalMinutes -lt 15 })
  if ($starts.Count -ge 2) {
    if (Undo-AgentUpdate "3 starts in 15 minutes without reaching the site") { Restart-Self; exit 0 }
    return
  }
  Write-JsonFile $UpdateState @{ from = [string]$state.from; to = $Version; at = [string]$state.at; starts = @(@($starts | ForEach-Object { $_.ToString("o") }) + @($now.ToString("o"))) }
  $script:UpdateWatch = $now
}
function Confirm-AgentUpdate {
  if (-not $script:UpdateWatch) { return }
  $script:UpdateWatch = $null
  Remove-Item -LiteralPath $UpdateState -Force -ErrorAction SilentlyContinue
  Log "version $Version reached the site: the update stays"
}
function Update-Agent([string]$Latest) {
  if (Test-HeldVersion $Latest) { return }
  # a file that was refused is not downloaded again for an hour (the site may be mid-deploy; the log says it once)
  if ($script:RefusedVersion -eq $Latest -and ((Get-Date) - $script:RefusedAt).TotalMinutes -lt 60) { return }
  $new = "$SelfFile.new"
  try {
    Invoke-WebRequest -Uri "$Site/hashavshevet/hash-query.ps1" -OutFile $new -UseBasicParsing -TimeoutSec 60
    $bad = Test-AgentText ([IO.File]::ReadAllText($new)) $Latest
    if ($bad) { $script:RefusedVersion = $Latest; $script:RefusedAt = Get-Date; throw "update to $Latest refused: $bad" }
    Copy-Item -LiteralPath $SelfFile -Destination $PrevFile -Force
    Write-JsonFile $UpdateState @{ from = $Version; to = $Latest; at = (Get-Date).ToString("o"); starts = @() }
    Move-Item -LiteralPath $new -Destination $SelfFile -Force
    Log "updated $Version -> $Latest (previous kept as hash-query.prev.ps1), restarting through the task"
    Restart-Self
    exit 0
  } finally {
    Remove-Item -LiteralPath $new -Force -ErrorAction SilentlyContinue
  }
}

Log "hash-query $Version started on $env:COMPUTERNAME"
Invoke-UpdateGuard
$done = New-Object System.Collections.Generic.List[string]
$syncClock = $null
$wake = ""
while ($true) {
  $wait = 30
  try {
    $script:asked.Restart()
    # גרסה שהותקנה עכשיו ולא הגיעה לאתר תוך 2 דקות — חוזרים לקודמת (ביקורת #7)
    if ($script:UpdateWatch -and ((Get-Date) - $script:UpdateWatch).TotalMinutes -ge 2) {
      if (Undo-AgentUpdate "did not reach the site in 2 minutes") { Restart-Self; exit 0 }
      $script:UpdateWatch = $null
    }
    $next = Call "next" @{ computer = $env:COMPUTERNAME; version = $Version; done = @($done) }
    Confirm-AgentUpdate
    if ($next.latest -and $next.latest -ne $Version) {
      # גרסה חדשה באתר: נבדקת, הנוכחית נשמרת כ־prev, והמשימה מפעילה את החדשה (לא מתוך התהליך הזה). קובץ שלא עבר — לא מחליפים
      Update-Agent ([string]$next.latest)
    }
    $wait = [double]$next.wait
    $wake = if ([string]$next.wake -match '^[-_A-Za-z0-9]{1,64}$') { [string]$next.wake } else { "" }
    # בלי נושא אין פעמון שיעיר: לא ישנים את כל ההמתנה הארוכה
    if (-not $wake -and $wait -gt $BellRetry) { $wait = $BellRetry }
    foreach ($req in @($next.requests)) {
      if (-not $req -or $done.Contains([string]$req.id)) { continue }
      $done.Add([string]$req.id); while ($done.Count -gt 60) { $done.RemoveAt(0) }
      $sw = [Diagnostics.Stopwatch]::StartNew()
      try {
        $data = Run-Query ([string]$req.params.kind) $req.params ([int]$req.agent)
        [void](Call "answer" @{ id = $req.id; ok = $true; data = $data; ms = $sw.ElapsedMilliseconds })
        Log "$($req.params.kind) agent=$($req.agent) $($sw.ElapsedMilliseconds)ms"
      } catch {
        $msg = $_.Exception.Message
        Log "! $($req.params.kind): $msg"
        if ($script:cn) { try { $script:cn.Close() } catch { Write-Caught $_ "answer" }; $script:cn = $null }
        try { [void](Call "answer" @{ id = $req.id; ok = $false; error = $msg }) } catch { Write-Caught $_ "answer" }
      }
    }
    # תעודה הונפקה ב־GOLD FLOW: מפעילים עכשיו את הקליטה לחשבשבת (המשימה "GOLD FLOW hash-sync") — באותה פנייה,
    # בלי פנייה נוספת לאתר (בעלים 1.11: "כל הבקשות למיניהן צריכות להגיע יחד בבקשה אחת"). לכל היותר פעם בדקה.
    if ($next.sync) {
      $left = if ($syncClock) { $SyncEvery - $syncClock.Elapsed.TotalSeconds } else { 0 }
      if ($left -le 0) {
        $syncClock = [Diagnostics.Stopwatch]::StartNew()
        try { Start-ScheduledTask -TaskName "GOLD FLOW hash-sync"; Log "sync: hash-sync started" } catch { Log "! sync: $($_.Exception.Message)" }
      } elseif ($left -lt $wait) {
        # המגבלה חסמה ריצה שנדרשת: הפנייה הבאה כשהיא נגמרת, לא אחרי ההמתנה הארוכה
        $wait = $left
      }
    }
  } catch {
    Log "! $($_.Exception.Message)"
    $wait = 30
  }
  if ($wait -lt 1) { $wait = 1 }
  if ($wake -and $wait -ge 3) { [void](Wait-Wake $wake $wait) } else { Start-Sleep -Milliseconds ([int]($wait * 1000)) }
}
# --- end of hash-query.ps1 ---
