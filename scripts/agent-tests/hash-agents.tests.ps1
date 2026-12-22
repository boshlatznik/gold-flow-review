# The Hashavshevet agents update safely and roll back (audit 10.12.2026 #7): the hash-sync runner (run.ps1, written by hash-sync.ps1) and
# hash-query.ps1. Runs on the Windows CI job (print-agent-check.yml, Windows PowerShell 5.1 like MAIN_SERVER) and locally with pwsh:
#   pwsh -NoProfile -File scripts/agent-tests/hash-agents.tests.ps1
# The runner runs for real against a fake hash-sync.ps1; the site is a stub (functions win over cmdlets). hash-query's functions are taken
# from the script by its syntax tree.
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$checks = New-Object System.Collections.ArrayList
function Check([bool]$Ok, [string]$What) { [void]$checks.Add(@{ ok = $Ok; what = $What }) }
function Load([string]$File, [string[]]$Names) {
  $errors = $null
  $ast = [System.Management.Automation.Language.Parser]::ParseFile((Join-Path $root $File), [ref]$null, [ref]$errors)
  if ($errors) { throw "$File does not parse: $($errors[0].Message)" }
  foreach ($name in $Names) {
    $fn = $ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name }, $true) | Select-Object -First 1
    if (-not $fn) { throw "no $name in $File" }
    # `exit 0` notes the exit and returns
    Invoke-Expression ($fn.Extent.Text.Replace('exit 0', '$script:Exited = $true; return'))
  }
}
function New-Folder {
  $d = Join-Path ([IO.Path]::GetTempPath()) ("gf-hash-" + [guid]::NewGuid().ToString("n"))
  New-Item -ItemType Directory -Force -Path $d | Out-Null
  return $d
}
$utf8 = New-Object Text.UTF8Encoding $true

# ---------- the site, stubbed ----------
$global:SiteFile = ""
$global:Offline = $false
$global:Events = New-Object System.Collections.ArrayList
function global:Invoke-WebRequest { param($Uri, $OutFile, [switch]$UseBasicParsing, $TimeoutSec) if ($global:Offline) { throw "offline" }; [IO.File]::WriteAllText($OutFile, $global:SiteFile, (New-Object Text.UTF8Encoding $true)) }
function global:Invoke-RestMethod { param($Uri, $Method, $Headers, $ContentType, $Body, $TimeoutSec) [void]$global:Events.Add(@{ uri = $Uri; body = ([Text.Encoding]::UTF8.GetString($Body) | ConvertFrom-Json) }); return @{ ok = $true } }

# ---------- the hash-sync runner ----------
. Load "public/hashavshevet/hash-sync.ps1" @("Write-Caught", "Get-RunnerText", "Install-Runner")
$global:Logged = New-Object System.Collections.ArrayList
function global:Log([string]$text) { [void]$global:Logged.Add($text) }

# a fake hash-sync.ps1: "ok" reaches the site (writes the ran mark), "crash" throws, "exit1" ends with 1 before the site
function Fake([string]$Version, [string]$Kind) {
  $body = switch ($Kind) {
    "ok" { '[IO.File]::WriteAllText((Join-Path $PSScriptRoot "hash-sync-ran.json"), (@{ version = $AgentVersion; at = (Get-Date).ToString("o") } | ConvertTo-Json -Compress))' }
    "crash" { 'throw "boom in ' + $Version + '"' }
    "exit1" { 'exit 1' }
  }
  return "# GOLD FLOW fake hash-sync`r`n`$AgentVersion = `"$Version`"`r`n[IO.File]::AppendAllText((Join-Path `$PSScriptRoot `"runs.txt`"), `"$Version`r`n`")`r`n$body`r`n# --- end of hash-sync.ps1 ---`r`n"
}
function Runner([string]$Dir) { & (Join-Path $Dir "run.ps1") | Out-Null }
function Cur([string]$Dir) { return [regex]::Match([IO.File]::ReadAllText((Join-Path $Dir "hash-sync.ps1")), 'AgentVersion = "([^"]+)"').Groups[1].Value }
function State([string]$Dir) { $p = Join-Path $Dir "hash-sync-update.json"; if (Test-Path $p) { return (Get-Content $p -Raw | ConvertFrom-Json) } else { return $null } }
function Setup([string]$Version, [string]$Kind) {
  $d = New-Folder
  [IO.File]::WriteAllText((Join-Path $d "run.ps1"), (Get-RunnerText $d "https://site.test"), $utf8)
  [IO.File]::WriteAllText((Join-Path $d "hash-sync.ps1"), (Fake $Version $Kind), $utf8)
  [IO.File]::WriteAllText((Join-Path $d "hash-sync.json"), '{ "token": "nhs_000000000000000000000000000000000000000000000000" }', $utf8)
  return $d
}

# the runner text itself parses, and names its folder and site
$text = Get-RunnerText "C:\ProgramData\GoldFlow" "https://gold-mes.vercel.app/"
$errors = $null
[void][System.Management.Automation.Language.Parser]::ParseInput($text, [ref]$null, [ref]$errors)
Check (-not $errors) "run.ps1 parses"
Check ($text -match '(?m)^\$here = "C:\\ProgramData\\GoldFlow"' -and $text -match '(?m)^\$site = "https://gold-mes\.vercel\.app"') "run.ps1 has its folder and site"

# the runner accepts the real hash-sync.ps1 (whole, valid, with its last line)
$rast = [System.Management.Automation.Language.Parser]::ParseInput($text, [ref]$null, [ref]$null)
foreach ($fname in "VersionOf", "Problem") { Invoke-Expression ($rast.FindAll({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $fname }, $true) | Select-Object -First 1).Extent.Text }
$realSync = [IO.File]::ReadAllText((Join-Path $root "public/hashavshevet/hash-sync.ps1"))
Check ((Problem $realSync) -eq "") "the runner accepts the real hash-sync.ps1 ($(Problem $realSync))"
Check ((Problem $realSync.Substring(0, [int]($realSync.Length * 0.6))) -ne "") "the runner refuses a cut copy of the real hash-sync.ps1"

# a good new version: installed, the previous kept, and it stays once it reached the site
$d = Setup "v1" "ok"
$global:SiteFile = Fake "v2" "ok"
Runner $d
Check ((Cur $d) -eq "v2") "the new version is installed ($(Cur $d))"
Check ([regex]::Match([IO.File]::ReadAllText((Join-Path $d "hash-sync.prev.ps1")), 'AgentVersion = "([^"]+)"').Groups[1].Value -eq "v1") "the previous version is kept as hash-sync.prev.ps1"
Check (-not (State $d)) "it reached the site: the update stays"
Check ((Get-Content (Join-Path $d "runs.txt")) -join "," -eq "v2") "the run used the new version"

# a new version that crashes: once is counted, twice goes back to the previous; held after that
$d = Setup "v1" "ok"
$global:SiteFile = Fake "v2" "crash"
$global:Events.Clear()
Runner $d
Check ((Cur $d) -eq "v2" -and (State $d).fails -eq 1) "one failed run is counted ($((State $d).fails))"
Runner $d
Check ((Cur $d) -eq "v1") "the second failed run goes back to the previous version ($(Cur $d))"
Check ((State $d).held.version -eq "v2") "v2 is held"
$ev = @($global:Events) | Select-Object -Last 1
Check ($ev -and $ev.uri -eq "https://site.test/api/hash-query/event" -and $ev.body.kind -eq "agent-update-rollback" -and $ev.body.agent -eq "hash-sync" -and $ev.body.from -eq "v2" -and $ev.body.to -eq "v1") "the site is told: hash-sync rolled back v2 -> v1"
Runner $d
Check ((Cur $d) -eq "v1") "the held version is not installed again"
Check ((Get-Content (Join-Path $d "runs.txt")) -join "," -eq "v2,v2,v1") "the runs: v2 failed twice, then v1 ($((Get-Content (Join-Path $d "runs.txt")) -join ","))"

# exit 1 before the site counts like a crash; while the site does not answer nothing is counted
$d = Setup "v1" "ok"
$global:SiteFile = Fake "v2" "exit1"
Runner $d
Check ((State $d).fails -eq 1) "exit 1 before reaching the site is a failure"
$global:Offline = $true
Runner $d
Check ((Cur $d) -eq "v2" -and (State $d).fails -eq 1) "no internet: the failed run is not counted"
$global:Offline = $false

# a broken or cut file from the site never replaces the agent
$d = Setup "v1" "ok"
$global:SiteFile = (Fake "v2" "ok") + "function Broken {"
Runner $d
Check ((Cur $d) -eq "v1" -and -not (State $d)) "a file with a syntax error is not installed"
$global:SiteFile = (Fake "v2" "ok").Replace("# --- end of hash-sync.ps1 ---", "")
Runner $d
Check ((Cur $d) -eq "v1") "a cut file is not installed"
$global:SiteFile = (Fake "v2" "ok").Replace("GOLD FLOW", "something")
Runner $d
Check ((Cur $d) -eq "v1") "a file that is not GOLD FLOW's is not installed"

# a server set up before: the old run.ps1 is rewritten by hash-sync.ps1 with the same folder and site
$d = New-Folder
$old = "# GOLD FLOW · old runner`r`n[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12`r`n`$dir = `"$d`"`r`ntry {`r`n  Invoke-WebRequest -Uri `"https://other.test/hashavshevet/hash-sync.ps1`" -OutFile `"`$dir\hash-sync.new.ps1`" -UseBasicParsing -TimeoutSec 30`r`n} catch { }`r`n& `"`$dir\hash-sync.ps1`"`r`n"
[IO.File]::WriteAllText((Join-Path $d "run.ps1"), $old, $utf8)
Install-Runner $d
$now = [IO.File]::ReadAllText((Join-Path $d "run.ps1"))
Check ($now -match [regex]::Escape("`$site = `"https://other.test`"") -and $now -match [regex]::Escape("`$here = `"$d`"") -and $now -match 'hash-sync\.prev\.ps1') "the old run.ps1 becomes the new runner, same folder and site"
$global:Logged.Clear()
Install-Runner $d
Check ($global:Logged.Count -eq 0 -and [IO.File]::ReadAllText((Join-Path $d "run.ps1")) -eq $now) "a current run.ps1 is left as it is"
[IO.File]::WriteAllText((Join-Path $d "run.ps1"), "something else", $utf8)
Install-Runner $d
Check ([IO.File]::ReadAllText((Join-Path $d "run.ps1")) -eq "something else") "a run.ps1 in an unknown form is not touched"

# ---------- hash-query.ps1 ----------
. Load "public/hashavshevet/hash-query.ps1" @("Read-JsonFile", "Write-JsonFile", "Get-TextVersion", "Test-AgentText", "Test-HeldVersion", "Undo-AgentUpdate", "Invoke-UpdateGuard", "Confirm-AgentUpdate", "Update-Agent")
$hq = [IO.File]::ReadAllText((Join-Path $root "public/hashavshevet/hash-query.ps1"))
function HQ([string]$V) { return [regex]::Replace($hq, '(?m)^\$Version = "[^"]+"', ('$Version = "' + $V + '"')) }
$global:Restarts = 0
function Restart-Self { $global:Restarts++ }
function Call([string]$action, $body) { [void]$global:Events.Add(@{ uri = $action; body = $body }); return @{ ok = $true } }
function HQFolder {
  $dq = New-Folder
  $script:SelfFile = Join-Path $dq "hash-query.ps1"
  $script:PrevFile = Join-Path $dq "hash-query.prev.ps1"
  $script:UpdateState = Join-Path $dq "hash-query-update.json"
  $script:UpdateWatch = $null; $global:Restarts = 0; $global:Events.Clear(); $script:Exited = $false
  $script:RefusedVersion = ""; $script:RefusedAt = [DateTime]::MinValue
  return $dq
}
$Site = "https://site.test"
$running = [regex]::Match($hq, '(?m)^\$Version = "([^"]+)"').Groups[1].Value
Check ((Test-AgentText $hq $running) -eq "") "hash-query.ps1 itself passes its own check ($(Test-AgentText $hq $running))"
Check ((Test-AgentText $hq.Substring(0, 5000) $running) -ne "") "half of hash-query.ps1 is refused"

$Version = "1.15.9"
HQFolder | Out-Null
[IO.File]::WriteAllText($SelfFile, (HQ "1.15.9"))
$global:SiteFile = HQ "1.16.9"
Update-Agent "1.16.9"
Check ($script:Exited -and $global:Restarts -eq 1) "hash-query: after an update the process ends and the task starts the new one"
Check ((Get-TextVersion ([IO.File]::ReadAllText($SelfFile))) -eq "1.16.9" -and (Get-TextVersion ([IO.File]::ReadAllText($PrevFile))) -eq "1.15.9") "hash-query: new in place, previous kept"

HQFolder | Out-Null
[IO.File]::WriteAllText($SelfFile, (HQ "1.15.9"))
$global:SiteFile = (HQ "1.16.9") + "`r`nfunction Broken {"
$threw = $false
try { Update-Agent "1.16.9" } catch { $threw = $true }
Check ($threw -and (Get-TextVersion ([IO.File]::ReadAllText($SelfFile))) -eq "1.15.9" -and -not (Test-Path $PrevFile)) "hash-query: a broken download does not replace it"
$threw = $false
try { Update-Agent "1.16.9" } catch { $threw = $true }
Check (-not $threw) "hash-query: a refused file is not downloaded again within the hour"

$Version = "1.16.9"
HQFolder | Out-Null
[IO.File]::WriteAllText($SelfFile, (HQ "1.16.9"))
[IO.File]::WriteAllText($PrevFile, (HQ "1.15.9"))
Write-JsonFile $UpdateState @{ from = "1.15.9"; to = "1.16.9"; at = (Get-Date).ToString("o"); starts = @((Get-Date).AddMinutes(-3).ToString("o"), (Get-Date).AddMinutes(-1).ToString("o")) }
Invoke-UpdateGuard
$ev = @($global:Events) | Select-Object -Last 1
Check ($script:Exited -and (Get-TextVersion ([IO.File]::ReadAllText($SelfFile))) -eq "1.15.9") "hash-query: the third start in 15 minutes goes back to the previous version"
Check ($ev -and $ev.uri -eq "event" -and $ev.body.kind -eq "agent-update-rollback" -and $ev.body.agent -eq "hash-query") "hash-query: the site is told"
$Version = "1.15.9"
$global:SiteFile = HQ "1.16.9"
$script:Exited = $false
Update-Agent "1.16.9"
Check (-not $script:Exited -and (Get-TextVersion ([IO.File]::ReadAllText($SelfFile))) -eq "1.15.9") "hash-query: the held version is not installed again"

$Version = "1.16.9"
HQFolder | Out-Null
Write-JsonFile $UpdateState @{ from = "1.15.9"; to = "1.16.9"; at = (Get-Date).ToString("o"); starts = @() }
Invoke-UpdateGuard
Check ($script:UpdateWatch -and -not $script:Exited) "hash-query: the first start is watched"
Confirm-AgentUpdate
Check (-not (Test-Path $UpdateState)) "hash-query: reaching the site confirms the update"

# ---------- audit #25: no catch swallows an error ----------
foreach ($f in "public/hashavshevet/hash-sync.ps1", "public/hashavshevet/hash-query.ps1", "public/hashavshevet/hash-sync-setup.ps1") {
  $n = ([regex]::Matches([IO.File]::ReadAllText((Join-Path $root $f)), 'catch \{\s*\}')).Count
  Check ($n -eq 0) "no empty catch in $f ($n)"
}

$failed = $false
foreach ($c in $checks) { if ($c.ok) { Write-Host "OK   $($c.what)" } else { Write-Host "FAIL $($c.what)"; $failed = $true } }
if ($failed) { exit 1 }
Write-Host "hash agents: $($checks.Count) checks"
exit 0
