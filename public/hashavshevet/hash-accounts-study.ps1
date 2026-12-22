<#
  GOLD FLOW · how customer accounts look in Hashavshevet (read only)
  ===================================================================
  the owner, 13.12.2026: GOLD FLOW will open a new customer's account in Hashavshevet when the order is opened, by writing the account
  straight into the table (as the item cards are written), "B רק אם אתה בטוח ובדקת איך ניראות הטבלאות של לקוחות אחרים, ולא תשבש
  שום דבר!". This script is that check. It only reads. It never writes to Hashavshevet, never touches a file, a task or the import
  folders, and sends nothing anywhere. The result is one text file on the desktop, which the owner uploads to the thread.

  Run on MAIN_SERVER (the Hashavshevet SQL server), as a normal user:
    irm https://gold-mes.vercel.app/hashavshevet/hash-accounts-study.ps1 -OutFile $env:TEMP\hash-accounts-study.ps1; powershell -ExecutionPolicy Bypass -File $env:TEMP\hash-accounts-study.ps1

  What is read:
    A. dbo.Accounts: every column (type, length, null, default, identity), keys and indexes, triggers (their code), foreign keys and
       check constraints, and whether this Windows user may insert there.
    B. Every table that has an account column (AccountKey, AccKey, ...), with its row count.
    C. Two samples of customer accounts (sort group 100-199): the 30 newest, and the 30 newest that have no document and no ledger
       move. For each related table: how many of them have rows there. This shows which tables Hashavshevet fills when it opens an
       account by itself, so the new account gets exactly the same rows.
    D. A profile of each dbo.Accounts column over those samples and over all customers: empty / same in all / varies, and the
       values of a short code column (sort group, agent, terms ...). Personal columns (name, phone, address, tax id, bank, mail,
       remarks) never show a value: only whether they are filled.
    E. The customer key range 10000-19999: how many are taken, the highest keys, and the key GOLD FLOW would pick.
    F. Customer M00441 (tax id 519000012): is there an account already.
    G. Code in the database (procedures, functions, views, triggers) that writes dbo.Accounts: names only.
#>
param(
  [string]$Server = "localhost\WIZSOFT",
  [string]$Database = "OT2016",
  [string]$Out = (Join-Path ([Environment]::GetFolderPath("Desktop")) ("gold-flow-accounts-study-" + (Get-Date).ToString("yyyyMMdd-HHmmss") + ".txt")),
  [int]$Sample = 30,
  [switch]$Quiet
)

$ErrorActionPreference = "Continue"
$report = New-Object System.Text.StringBuilder
function Add([string]$line) { [void]$report.AppendLine($line) }
# a column whose value is about a person or a secret: only "filled / empty" is written, never the value
$personal = '(?i)name|phone|tel|fax|mail|addr|city|street|zip|post|country|tax|vat|bank|branch|card|pass|pwd|secret|token|remark|note|comment|contact|idnum|license|mobile|cell|web|url|details|סיסמ'
# types whose values are not compared
$skipTypes = @('text', 'ntext', 'image', 'xml', 'varbinary', 'binary', 'timestamp', 'rowversion', 'sql_variant', 'geography', 'geometry', 'hierarchyid')
function Mask([string]$text) {
  $t = [regex]::Replace($text, '(?i)(pass(word)?|pwd|סיסמ[הא]|token|secret|user\s*id)\s*[=:]\s*\S+', '$1=***')
  return [regex]::Replace($t, 'nhs_[0-9a-f]{20,}', 'nhs_***')
}

$cn = New-Object System.Data.SqlClient.SqlConnection "Server=$Server;Database=$Database;Integrated Security=True;Connect Timeout=8;Application Name=GOLD FLOW accounts study (read only)"
function Query([string]$sql, [hashtable]$params = @{}) {
  $cmd = $cn.CreateCommand()
  $cmd.CommandText = $sql
  $cmd.CommandTimeout = 120
  foreach ($k in $params.Keys) { [void]$cmd.Parameters.AddWithValue("@$k", $params[$k]) }
  $t = New-Object System.Data.DataTable
  $t.Load($cmd.ExecuteReader())
  return ,$t
}
# @k0, @k1 ... for a list of account keys
function KeyParams($keys) {
  $p = @{}
  $names = @()
  for ($i = 0; $i -lt @($keys).Count; $i++) { $p["k$i"] = [string]@($keys)[$i]; $names += "@k$i" }
  return @{ params = $p; list = ($names -join ', ') }
}
function Section([string]$title, [scriptblock]$body) {
  Add ""
  Add "=== $title ==="
  try { & $body } catch { Add "! $($_.Exception.Message)" }
}

Add "GOLD FLOW accounts study (read only) · $((Get-Date).ToString('s')) · $env:COMPUTERNAME · $Database"
if (-not $Quiet) { Write-Host "GOLD FLOW · how customer accounts look in Hashavshevet (read only)" -ForegroundColor Cyan }
try { $cn.Open() } catch {
  Add "! cannot connect to $Server / ${Database}: $($_.Exception.Message)"
  [System.IO.File]::WriteAllText($Out, $report.ToString(), [System.Text.Encoding]::UTF8)
  if (-not $Quiet) { Write-Host "Cannot connect. The file is on the desktop: $Out" -ForegroundColor Yellow; Read-Host "Enter to close" | Out-Null }
  exit 1
}

# ---------- A. dbo.Accounts itself ----------
$columns = @()
Section "A1. dbo.Accounts columns (name · type · length · null · identity · computed · default)" {
  $rows = Query "select c.column_id, c.name, t.name as type, c.max_length, c.precision, c.scale, c.is_nullable, c.is_identity, c.is_computed, isnull(d.definition, '') as dflt, isnull(c.collation_name, '') as coll from sys.columns c join sys.types t on t.user_type_id = c.user_type_id left join sys.default_constraints d on d.object_id = c.default_object_id where c.object_id = object_id('dbo.Accounts') order by c.column_id"
  foreach ($r in $rows.Rows) {
    $script:columns += @{ name = [string]$r.name; type = [string]$r.type; identity = [bool]$r.is_identity; computed = [bool]$r.is_computed }
    Add ("{0,3} {1,-28} {2,-10} {3,5} {4} {5} {6} default={7} {8}" -f $r.column_id, $r.name, $r.type, $r.max_length, $(if ($r.is_nullable) { "null" } else { "NOT NULL" }), $(if ($r.is_identity) { "IDENTITY" } else { "" }), $(if ($r.is_computed) { "COMPUTED" } else { "" }), $r.dflt, $r.coll)
  }
  Add "columns: $($rows.Rows.Count)"
}
Section "A2. keys and indexes on dbo.Accounts" {
  $rows = Query "select i.name, i.type_desc, i.is_primary_key, i.is_unique, i.is_unique_constraint, stuff((select ', ' + c.name from sys.index_columns ic join sys.columns c on c.object_id = ic.object_id and c.column_id = ic.column_id where ic.object_id = i.object_id and ic.index_id = i.index_id order by ic.key_ordinal for xml path('')), 1, 2, '') as cols from sys.indexes i where i.object_id = object_id('dbo.Accounts') and i.type > 0 order by i.index_id"
  foreach ($r in $rows.Rows) { Add "$($r.name) · $($r.type_desc) · pk=$($r.is_primary_key) unique=$($r.is_unique) · ($($r.cols))" }
  if (-not $rows.Rows.Count) { Add "(no index)" }
}
Section "A3. triggers on dbo.Accounts (with their code)" {
  $rows = Query "select t.name, t.is_disabled, t.is_instead_of_trigger, isnull(m.definition, '') as code from sys.triggers t left join sys.sql_modules m on m.object_id = t.object_id where t.parent_id = object_id('dbo.Accounts')"
  if (-not $rows.Rows.Count) { Add "(no trigger)" }
  foreach ($r in $rows.Rows) { Add "--- $($r.name) disabled=$($r.is_disabled) insteadOf=$($r.is_instead_of_trigger)"; Add (Mask ([string]$r.code)) }
}
Section "A4. foreign keys to or from dbo.Accounts, and check constraints" {
  $rows = Query "select f.name, object_name(f.parent_object_id) as child, object_name(f.referenced_object_id) as parent, f.is_disabled from sys.foreign_keys f where f.parent_object_id = object_id('dbo.Accounts') or f.referenced_object_id = object_id('dbo.Accounts')"
  if (-not $rows.Rows.Count) { Add "(no foreign key)" }
  foreach ($r in $rows.Rows) { Add "FK $($r.name): $($r.child) -> $($r.parent) disabled=$($r.is_disabled)" }
  $chk = Query "select name, definition, is_disabled from sys.check_constraints where parent_object_id = object_id('dbo.Accounts')"
  if (-not $chk.Rows.Count) { Add "(no check constraint)" }
  foreach ($r in $chk.Rows) { Add "CHECK $($r.name) disabled=$($r.is_disabled): $($r.definition)" }
}
Section "A5. INSERT permission on dbo.Accounts for this Windows user (asked of SQL, nothing is tried)" {
  $r = (Query "select suser_sname() as who, has_perms_by_name('dbo.Accounts', 'OBJECT', 'INSERT') as can_insert, has_perms_by_name('dbo.Accounts', 'OBJECT', 'SELECT') as can_select").Rows[0]
  Add "user $($r.who): insert=$($r.can_insert) select=$($r.can_select)"
}

# ---------- B. tables with an account column ----------
$related = @()
Section "B. tables with an account column (and their row count)" {
  $rows = Query "select c.TABLE_SCHEMA as s, c.TABLE_NAME as t, c.COLUMN_NAME as c, c.DATA_TYPE as type, (select sum(p.rows) from sys.partitions p where p.object_id = object_id(quotename(c.TABLE_SCHEMA) + '.' + quotename(c.TABLE_NAME)) and p.index_id in (0, 1)) as n from INFORMATION_SCHEMA.COLUMNS c join INFORMATION_SCHEMA.TABLES tb on tb.TABLE_SCHEMA = c.TABLE_SCHEMA and tb.TABLE_NAME = c.TABLE_NAME and tb.TABLE_TYPE = 'BASE TABLE' where (c.COLUMN_NAME like '%AccountKey%' or c.COLUMN_NAME in ('AccKey', 'Account', 'CustKey', 'CustomerKey', 'AccountID')) and c.TABLE_NAME <> 'Accounts' order by c.TABLE_NAME, c.COLUMN_NAME"
  foreach ($r in $rows.Rows) {
    Add ("{0}.{1}.{2} ({3}) rows={4}" -f $r.s, $r.t, $r.c, $r.type, $r.n)
    if (@('char', 'varchar', 'nchar', 'nvarchar') -contains [string]$r.type) { $script:related += @{ table = "[$($r.s)].[$($r.t)]"; col = [string]$r.c } }
  }
  Add "tables: $($rows.Rows.Count) (compared below: $($related.Count) with a text key)"
}

# ---------- C. which tables a new customer account has rows in ----------
$order = if (@($columns | Where-Object { $_.identity }).Count) { "[" + (@($columns | Where-Object { $_.identity })[0].name) + "] desc" } else { "AccountKey desc" }
$hasStock = -not ((Query "select object_id('dbo.Stock') as o").Rows[0].o -is [DBNull])
$hasJurnal = -not ((Query "select object_id('dbo.JurnalTransMoves') as o").Rows[0].o -is [DBNull])
$noDocs = ""
if ($hasStock) { $noDocs += " and not exists (select 1 from dbo.Stock s where s.AccountKey = a.AccountKey)" }
if ($hasJurnal) { $noDocs += " and not exists (select 1 from dbo.JurnalTransMoves j where j.AccountKey = a.AccountKey)" }
$newest = @((Query "select top ($Sample) a.AccountKey from dbo.Accounts a where a.SortGroup between 100 and 199 order by $order").Rows | ForEach-Object { [string]$_.AccountKey })
$idle = @((Query "select top ($Sample) a.AccountKey from dbo.Accounts a where a.SortGroup between 100 and 199$noDocs order by $order").Rows | ForEach-Object { [string]$_.AccountKey })
Section "C. rows per related table, for the $($newest.Count) newest customers (ordered by $order) and for the $($idle.Count) newest with no document and no ledger move" {
  Add "newest customer keys: $($newest -join ', ')"
  Add "newest with no documents: $($idle -join ', ')"
  Add "table.column : newest - how many have rows (min-max rows each) | no-documents - how many have rows (min-max)"
  foreach ($rel in $related) {
    $line = "$($rel.table).$($rel.col) : "
    foreach ($set in @($newest, $idle)) {
      if (-not $set.Count) { $line += "(none) | "; continue }
      $kp = KeyParams $set
      try { $rows = Query "select [$($rel.col)] as k, count(*) as n from $($rel.table) where [$($rel.col)] in ($($kp.list)) group by [$($rel.col)]" $kp.params } catch { $line += "! $($_.Exception.Message) | "; continue }
      $counts = @($rows.Rows | ForEach-Object { [int]$_.n })
      $min = if ($counts.Count -eq $set.Count) { ($counts | Measure-Object -Minimum).Minimum } else { 0 }
      $max = if ($counts.Count) { ($counts | Measure-Object -Maximum).Maximum } else { 0 }
      $line += "$($rows.Rows.Count)/$($set.Count) ($min-$max) | "
    }
    Add $line.TrimEnd(' ', '|')
  }
}

# ---------- D. column profile ----------
Section "D. dbo.Accounts column profile: newest customers | no-document customers | all customers (sort group 100-199)" {
  $all = (Query "select count(*) as n from dbo.Accounts where SortGroup between 100 and 199").Rows[0].n
  Add "customers in sort group 100-199: $all"
  $groups = Query "select SortGroup, count(*) as n from dbo.Accounts group by SortGroup order by SortGroup"
  Add "all sort groups: $(@($groups.Rows | ForEach-Object { "$($_.SortGroup)=$($_.n)" }) -join ', ')"
  Add "column : filled/rows, distinct (values when short and not personal)"
  foreach ($c in $columns) {
    if ($skipTypes -contains $c.type) { Add "$($c.name) ($($c.type)): not compared"; continue }
    $line = "$($c.name): "
    try {
    $sets = @(@{ label = "newest"; keys = $newest }, @{ label = "no-docs"; keys = $idle }, @{ label = "all"; keys = $null })
    foreach ($s in $sets) {
      if ($null -ne $s.keys -and -not @($s.keys).Count) { $line += "$($s.label) - | "; continue }
      $where = "SortGroup between 100 and 199"
      $params = @{}
      if ($null -ne $s.keys) { $kp = KeyParams $s.keys; $where = "AccountKey in ($($kp.list))"; $params = $kp.params }
      $r = (Query "select count(*) as n, sum(case when [$($c.name)] is null or ltrim(rtrim(cast([$($c.name)] as nvarchar(4000)))) in ('', '0') then 0 else 1 end) as filled, count(distinct [$($c.name)]) as d from dbo.Accounts where $where" $params).Rows[0]
      $part = "$($s.label) $($r.filled)/$($r.n) d=$($r.d)"
      if ([int]$r.d -le 6 -and [int]$r.d -gt 0) {
        if ($c.name -match $personal) { $part += " (personal: values not shown)" }
        else {
          $vals = Query "select top 6 cast([$($c.name)] as nvarchar(200)) as v, count(*) as n from dbo.Accounts where $where group by [$($c.name)] order by count(*) desc" $params
          $part += " [" + (@($vals.Rows | ForEach-Object { "$(if ($_.v -is [DBNull]) { 'NULL' } else { "'$($_.v)'" })x$($_.n)" }) -join ' ') + "]"
        }
      }
      $line += "$part | "
    }
    } catch { $line += "! $($_.Exception.Message)" }
    Add $line.TrimEnd(' ', '|')
  }
}

# ---------- E. the key range ----------
Section "E. customer keys 10000-19999" {
  $r = (Query "select count(*) as n, min(AccountKey) as lo, max(AccountKey) as hi from dbo.Accounts where len(AccountKey) = 5 and AccountKey between '10000' and '19999'").Rows[0]
  Add "taken: $($r.n), lowest $($r.lo), highest $($r.hi)"
  $lens = Query "select len(AccountKey) as l, count(*) as n from dbo.Accounts where SortGroup between 100 and 199 group by len(AccountKey) order by l"
  Add "customer key lengths: $(@($lens.Rows | ForEach-Object { "$($_.l) chars=$($_.n)" }) -join ', ')"
  $top = Query "select top 20 a.AccountKey, a.SortGroup, case when exists (select 1 from dbo.Accounts b where b.AccountKey = right('0000' + cast(cast(a.AccountKey as int) + 1 as varchar(6)), 5)) then 'taken' else 'free' end as nextKey from dbo.Accounts a where len(a.AccountKey) = 5 and a.AccountKey not like '%[^0-9]%' and a.AccountKey between '10000' and '19999' order by a.AccountKey desc"
  foreach ($t in $top.Rows) { Add "$($t.AccountKey) sort=$($t.SortGroup) next=$($t.nextKey)" }
  # the rule GOLD FLOW uses (PR 534): after the highest taken key whose next number is free
  $pick = Query "select top 1 cast(a.AccountKey as int) + 1 as k from dbo.Accounts a where len(a.AccountKey) = 5 and a.AccountKey not like '%[^0-9]%' and a.AccountKey between '10000' and '19998' and not exists (select 1 from dbo.Accounts b where b.AccountKey = cast(cast(a.AccountKey as int) + 1 as varchar(6))) order by a.AccountKey desc"
  Add "GOLD FLOW would pick (before keys already on GOLD FLOW cards): $(if ($pick.Rows.Count) { $pick.Rows[0].k } else { 'none' })"
}

# ---------- F. M00441 ----------
Section "F. M00441 (tax id 519000012, לקוח לא): an account already?" {
  $rows = Query "select AccountKey, SortGroup, FullName from dbo.Accounts where replace(replace(isnull(TaxFileNum, ''), '-', ''), ' ', '') = @tax or FullName like @name" @{ tax = "519000012"; name = "%לקוח לא%" }
  if (-not $rows.Rows.Count) { Add "no account with this tax id or a name with לקוח לא" }
  foreach ($r in $rows.Rows) { Add "$($r.AccountKey) sort=$($r.SortGroup) $($r.FullName)" }
}

# ---------- G. code that writes dbo.Accounts ----------
Section "G. procedures / functions / views / triggers whose code writes dbo.Accounts (names only)" {
  $rows = Query "select o.type_desc, schema_name(o.schema_id) + '.' + o.name as name from sys.sql_modules m join sys.objects o on o.object_id = m.object_id where m.definition like '%insert%Accounts%' or m.definition like '%update%Accounts%' order by o.type_desc, o.name"
  if (-not $rows.Rows.Count) { Add "(none)" }
  foreach ($r in $rows.Rows) { Add "$($r.type_desc) $($r.name)" }
  $seq = Query "select name, cast(current_value as varchar(40)) as v from sys.sequences"
  Add "sequences: $(if ($seq.Rows.Count) { @($seq.Rows | ForEach-Object { "$($_.name)=$($_.v)" }) -join ', ' } else { '(none)' })"
}

$cn.Close()
[System.IO.File]::WriteAllText($Out, $report.ToString(), [System.Text.Encoding]::UTF8)
if (-not $Quiet) {
  Write-Host ""
  Write-Host "Done. Nothing was changed. The file is on the desktop:" -ForegroundColor Green
  Write-Host "  $Out"
  Write-Host "Upload it to the Claude thread."
  Read-Host "Enter to close" | Out-Null
}
