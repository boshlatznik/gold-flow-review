# The print agent's self-update, rollback and no-reprint (audit 10.12.2026 #6 #7 #17), tested on the agent's own functions.
# Runs on the Windows CI job (print-agent-check.yml, Windows PowerShell 5.1 like the plant) and locally with pwsh:
#   pwsh -NoProfile -File scripts/agent-tests/print-agent.tests.ps1
# The functions are taken from public/print-agent/netiv-print-agent.ps1 by its syntax tree; the site, the restart and the printer are stubs.
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$agentPath = Join-Path $root "public/print-agent/netiv-print-agent.ps1"
$agentText = [IO.File]::ReadAllText($agentPath)
$errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($agentPath, [ref]$null, [ref]$errors)
if ($errors) { $errors | ForEach-Object { Write-Host $_.Message }; exit 1 }
$running = [regex]::Match($agentText, '(?m)^\$Version = "([^"]+)"').Groups[1].Value

$names = @("Read-JsonFile", "Write-JsonFile", "Test-AgentText", "Get-TextVersion", "Test-HeldVersion", "Send-AgentEvent", "Undo-AgentUpdate",
  "Invoke-UpdateGuard", "Confirm-AgentUpdate", "Update-Agent", "Read-DoneJobs", "Save-DoneJobs", "Send-Result", "Send-PendingResults", "Invoke-Job")
foreach ($name in $names) {
  $fn = $ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name }, $true) | Select-Object -First 1
  if (-not $fn) { Write-Host "no $name in the agent"; exit 1 }
  # `exit 0` would end this test: here it notes the exit and returns (a throw would be caught by the function's own try)
  Invoke-Expression ($fn.Extent.Text.Replace('exit 0', '$script:Exited = $true; return'))
}

# ---------- stubs ----------
$script:Logged = New-Object System.Collections.ArrayList
$script:Calls = New-Object System.Collections.ArrayList
$script:Restarts = 0
$script:FailResults = 0
$script:Printed = 0
$script:Download = ""
function Write-Log([string]$Message) { [void]$script:Logged.Add($Message) }
function Invoke-Agent([string]$Action, $Body) {
  [void]$script:Calls.Add(@{ action = $Action; body = $Body })
  if ($Action -eq "result" -and $script:FailResults -gt 0) { $script:FailResults--; throw "no network" }
  return @{ ok = $true }
}
function Restart-Agent { $script:Restarts++ }
function Invoke-WebRequest { param($Uri, [switch]$UseBasicParsing, $OutFile, $TimeoutSec) [IO.File]::WriteAllText($OutFile, $script:Download, (New-Object Text.UTF8Encoding $true)) }
function Send-Raw([string]$Target, [byte[]]$Bytes, [int]$Copies) { $script:Printed++ }

$checks = New-Object System.Collections.ArrayList
function Check([bool]$Ok, [string]$What) { [void]$checks.Add(@{ ok = $Ok; what = $What }) }
function Versioned([string]$V) { return [regex]::Replace($agentText, '(?m)^\$Version = "[^"]+"', ('$Version = "' + $V + '"')) }

function New-Folder {
  $d = Join-Path ([IO.Path]::GetTempPath()) ("gf-pa-" + [guid]::NewGuid().ToString("n"))
  New-Item -ItemType Directory -Force -Path $d | Out-Null
  $script:Dir = $d
  $script:AgentFile = Join-Path $d "netiv-print-agent.ps1"
  $script:PrevFile = Join-Path $d "netiv-print-agent.prev.ps1"
  $script:StatePath = Join-Path $d "update-state.json"
  $script:DonePath = Join-Path $d "done-jobs.json"
  $script:Logged.Clear(); $script:Calls.Clear(); $script:Restarts = 0; $script:UpdateWatch = $null
  return $d
}
$Server = "https://site.test"
$Version = $running

# ---------- the file check before an update ----------
Check ((Test-AgentText $agentText $running) -eq "") "the agent itself passes the check ($(Test-AgentText $agentText $running))"
Check ((Test-AgentText $agentText.Substring(0, [int]($agentText.Length / 2)) $running) -ne "") "half a file is refused"
Check ((Test-AgentText ($agentText -replace '(?m)^# --- end of netiv-print-agent\.ps1 ---\s*$', '') $running) -match 'שורת הסיום') "a file without its last line is refused"
Check ((Test-AgentText ($agentText + "`r`nfunction Broken {") $running) -match 'שגיאת תחביר') "a syntax error is refused, with its line"
Check ((Test-AgentText $agentText "9.9.9") -match '9\.9\.9') "another version than the site announced is refused"
Check ((Test-AgentText ($agentText -replace '(?m)^\$Version = "[^"]+"', '$Version = ') "") -match 'גרסה') "a file without a full version line is refused"
Check ((Test-AgentText "" $running) -ne "") "an empty file is refused"

# ---------- a good update: prev kept, state written, restart through the task, the process ends ----------
$Version = "1.6.9"
New-Folder | Out-Null
$old = Versioned "1.6.9"
[IO.File]::WriteAllText($AgentFile, $old)
$script:Download = Versioned "1.7.9"
$script:Exited = $false
Update-Agent "1.7.9"
$ended = $script:Exited
$state = Read-JsonFile $StatePath
Check $ended "after the update the process ends (the task starts the new one)"
Check ($script:Restarts -eq 1) "the restart goes through Restart-Agent ($script:Restarts)"
Check ((Get-TextVersion ([IO.File]::ReadAllText($AgentFile))) -eq "1.7.9") "the new file is in place"
Check ((Get-TextVersion ([IO.File]::ReadAllText($PrevFile))) -eq "1.6.9") "the running version is kept as prev"
Check ($state.to -eq "1.7.9" -and $state.from -eq "1.6.9") "the state names the update ($($state.from) -> $($state.to))"
Check (-not (Test-Path (Join-Path $Dir "netiv-print-agent.new.ps1"))) "the downloaded copy is removed"

# ---------- a broken download never replaces the agent ----------
New-Folder | Out-Null
[IO.File]::WriteAllText($AgentFile, $old)
$script:Download = (Versioned "1.7.9") + "`r`nfunction Broken {"
Update-Agent "1.7.9"
Check ((Get-TextVersion ([IO.File]::ReadAllText($AgentFile))) -eq "1.6.9") "a download with a syntax error does not replace the agent"
Check (-not (Test-Path $PrevFile) -and -not (Test-Path $StatePath)) "nothing is kept or noted for a refused download"
Check ((@($script:Logged) -join "|") -match 'לא הותקן') "the log says why"
$script:Download = (Versioned "1.7.9").Substring(0, 4000)
Update-Agent "1.7.9"
Check ((Get-TextVersion ([IO.File]::ReadAllText($AgentFile))) -eq "1.6.9") "a cut download does not replace the agent"

# ---------- the new version starts: counted; the third start in 15 minutes without a hello rolls back ----------
$Version = "1.7.9"
New-Folder | Out-Null
[IO.File]::WriteAllText($AgentFile, (Versioned "1.7.9"))
[IO.File]::WriteAllText($PrevFile, $old)
Write-JsonFile $StatePath @{ from = "1.6.9"; to = "1.7.9"; at = (Get-Date).ToString("o"); starts = @() }
Invoke-UpdateGuard
$state = Read-JsonFile $StatePath
Check (@($state.starts).Count -eq 1 -and $script:UpdateWatch) "the first start is counted and watched for a hello"
Confirm-AgentUpdate
Check (-not (Test-Path $StatePath) -and (Test-Path $PrevFile)) "a hello confirms the update: the state goes, prev stays for the next update"
Check ($script:Restarts -eq 0) "no restart for a version that came up"

New-Folder | Out-Null
[IO.File]::WriteAllText($AgentFile, (Versioned "1.7.9"))
[IO.File]::WriteAllText($PrevFile, $old)
Write-JsonFile $StatePath @{ from = "1.6.9"; to = "1.7.9"; at = (Get-Date).ToString("o"); starts = @((Get-Date).AddMinutes(-4).ToString("o"), (Get-Date).AddMinutes(-2).ToString("o")) }
$script:Exited = $false
Invoke-UpdateGuard
$ended = $script:Exited
$state = Read-JsonFile $StatePath
$event = @($script:Calls | Where-Object { $_.action -eq "event" }) | Select-Object -First 1
Check $ended "the third start in 15 minutes without a hello rolls back and ends"
Check ((Get-TextVersion ([IO.File]::ReadAllText($AgentFile))) -eq "1.6.9") "prev is back in place"
Check ($state.held.version -eq "1.7.9") "the version is held"
Check ($event -and $event.body.kind -eq "agent-update-rollback" -and $event.body.from -eq "1.7.9" -and $event.body.to -eq "1.6.9") "the site is told: agent-update-rollback 1.7.9 -> 1.6.9"
Check ($script:Restarts -eq 1) "the previous version is started"

# starts older than 15 minutes do not count
New-Folder | Out-Null
[IO.File]::WriteAllText($AgentFile, (Versioned "1.7.9"))
[IO.File]::WriteAllText($PrevFile, $old)
Write-JsonFile $StatePath @{ from = "1.6.9"; to = "1.7.9"; at = (Get-Date).ToString("o"); starts = @((Get-Date).AddMinutes(-40).ToString("o"), (Get-Date).AddMinutes(-20).ToString("o")) }
Invoke-UpdateGuard
Check ((Get-TextVersion ([IO.File]::ReadAllText($AgentFile))) -eq "1.7.9" -and @((Read-JsonFile $StatePath).starts).Count -eq 1) "old starts are forgotten: no rollback"

# a held version is not downloaded again; another version is
$Version = "1.6.9"
$script:Calls.Clear()
Write-JsonFile $StatePath @{ held = @{ version = "1.7.9"; until = (Get-Date).AddHours(6).ToString("o") } }
[IO.File]::WriteAllText($AgentFile, $old)
$script:Download = Versioned "1.7.9"
Update-Agent "1.7.9"
Check ((Get-TextVersion ([IO.File]::ReadAllText($AgentFile))) -eq "1.6.9") "a held version is not installed again"
Check (Test-HeldVersion "1.7.9") "held for 6 hours"
Write-JsonFile $StatePath @{ held = @{ version = "1.7.9"; until = (Get-Date).AddHours(-1).ToString("o") } }
Check (-not (Test-HeldVersion "1.7.9")) "after 6 hours it is tried again"
Check (-not (Test-HeldVersion "1.8.0")) "another version is not held"

# no prev: nothing to roll back to, said in the log, the agent keeps running
New-Folder | Out-Null
$Version = "1.7.9"
Check (-not (Undo-AgentUpdate "test")) "no prev: no rollback"
Check ((@($script:Logged) -join "|") -match 'אין גרסה קודמת') "the log says there is nothing to go back to"

# ---------- a printed job is remembered; a job that comes back is not printed again ----------
New-Folder | Out-Null
$script:Done = @{}
$script:Printed = 0
$script:FailResults = 1
$job = @{ id = "job-1"; format = "raw"; target = "127.0.0.1"; payload = [Convert]::ToBase64String([byte[]](1, 2, 3)); copies = 1 }
Invoke-Job $job
Check ($script:Printed -eq 1) "the job is printed once"
Check (-not $script:Resent) "a printed job: the loop asks for the next one at once"
Check ($script:Done["job-1"] -and -not $script:Done["job-1"].sent) "the result did not reach the site: remembered as not sent"
Check (Test-Path $DonePath) "remembered in done-jobs.json"
Read-DoneJobs
Check ($script:Done.ContainsKey("job-1") -and -not $script:Done["job-1"].sent) "after a restart the agent still knows the job"
Send-PendingResults
$sent = @($script:Calls | Where-Object { $_.action -eq "result" -and $_.body.id -eq "job-1" })
Check ($sent.Count -ge 2 -and $script:Done["job-1"].sent) "the pending result is sent again ($($sent.Count) tries)"
Invoke-Job $job
Check ($script:Printed -eq 1) "the same job coming back from the queue is not printed again"
Check ($script:Resent) "a job that came back: the loop waits before asking again (no fast loop on the same job)"
$last = @($script:Calls | Where-Object { $_.action -eq "result" })[-1]
Check ($last.body.id -eq "job-1" -and $last.body.ok -eq $true) "its result is sent again instead"
$script:Done["old"] = @{ result = @{ id = "old"; ok = $true }; at = (Get-Date).AddHours(-30).ToString("o"); sent = $true }
Save-DoneJobs
Read-DoneJobs
Check (-not $script:Done.ContainsKey("old") -and $script:Done.ContainsKey("job-1")) "jobs older than 24 hours are forgotten"

$failed = $false
foreach ($c in $checks) { if ($c.ok) { Write-Host "OK   $($c.what)" } else { Write-Host "FAIL $($c.what)"; $failed = $true } }
if ($failed) { exit 1 }
Write-Host "print agent: $($checks.Count) checks"
exit 0
