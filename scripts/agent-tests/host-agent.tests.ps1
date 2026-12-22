# The GOLD-SERVER host agent updates safely and rolls back (audit 10.12.2026 #7): public/gold-host/host-agent.ps1. Runs on the Windows CI
# job (print-agent-check.yml, Windows PowerShell 5.1 like GOLD-SERVER) and locally with pwsh:
#   pwsh -NoProfile -File scripts/agent-tests/host-agent.tests.ps1
# The agent's functions are taken from the script by its syntax tree and run against a temporary %ProgramData%\GoldFlowHost; the site is a
# folder of files (Invoke-WebRequest stubbed), node --check is real.
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$file = "public/gold-host/host-agent.ps1"
$checks = New-Object System.Collections.ArrayList
function Check([bool]$Ok, [string]$What) { [void]$checks.Add(@{ ok = $Ok; what = $What }) }
$errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile((Join-Path $root $file), [ref]$null, [ref]$errors)
if ($errors) { throw "$file does not parse: $($errors[0].Message)" }
function Load([string[]]$Names) {
  foreach ($name in $Names) {
    $fn = $ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name }, $true) | Select-Object -First 1
    if (-not $fn) { throw "no $name in $file" }
    Invoke-Expression $fn.Extent.Text
  }
}
. Load @("Get-FileVersion", "Read-State", "Write-State", "Get-At", "Get-Held", "Set-Held", "Test-AppFiles", "Update-App", "Get-Pending", "Confirm-Update", "Undo-Update", "Invoke-UpdateGuard", "Register-FastExit")
# the file list and the times, as the script has them
$text = [IO.File]::ReadAllText((Join-Path $root $file))
Invoke-Expression ([regex]::Match($text, '(?m)^\$Files = @\([^)]*\)').Value)
Invoke-Expression ([regex]::Match($text, '(?m)^\$HoldHours = \d+').Value)
Invoke-Expression ([regex]::Match($text, '(?m)^\$ConfirmMinutes = \d+').Value)

$Base = Join-Path ([IO.Path]::GetTempPath()) ("gf-host-" + [guid]::NewGuid().ToString("n"))
$App = Join-Path $Base "app"
$OldApp = Join-Path $Base "app.old"
$StatePath = Join-Path $Base "update-state.json"
$NodeExe = (Get-Command node -ErrorAction Stop).Source
$Npm = "npm-is-not-run-here"
$Site = "https://site.test"
$SiteDir = Join-Path $Base "site"
$global:Logged = New-Object System.Collections.ArrayList
function Write-Log([string]$Text) { [void]$global:Logged.Add($Text) }
$script:Restarted = $false
function Restart-Agent { $script:Restarted = $true }
function global:Invoke-WebRequest { param([Parameter(Position = 0)]$Uri, [switch]$UseBasicParsing, $OutFile, $TimeoutSec) Copy-Item -LiteralPath (Join-Path $SiteDir ($Uri -replace '^https://site\.test/gold-host/', '' -replace '/', '\')) -Destination $OutFile -Force }

$utf8 = New-Object Text.UTF8Encoding $true
function New-AppFiles([string]$Dir, [string]$V, [string]$AgentV = $V, [switch]$BrokenAgent, [switch]$CutAgent, [switch]$BrokenMjs) {
  Remove-Item $Dir -Recurse -Force -ErrorAction SilentlyContinue
  New-Item -ItemType Directory -Force -Path (Join-Path $Dir "whatsapp") | Out-Null
  [IO.File]::WriteAllText((Join-Path $Dir "version.mjs"), "export const VERSION = `"$V`";`n")
  [IO.File]::WriteAllText((Join-Path $Dir "host.mjs"), $(if ($BrokenMjs) { "export const = ;`n" } else { "import { VERSION } from `"./version.mjs`";`nexport { VERSION };`n" }))
  [IO.File]::WriteAllText((Join-Path $Dir "whatsapp\whatsapp.mjs"), "export const a = 1;`n")
  [IO.File]::WriteAllText((Join-Path $Dir "whatsapp\worker.mjs"), "export const b = 2;`n")
  [IO.File]::WriteAllText((Join-Path $Dir "package.json"), "{ `"version`": `"$V`" }")
  [IO.File]::WriteAllText((Join-Path $Dir "package-lock.json"), "{ `"lockfileVersion`": 3 }")
  $agent = "# GOLD FLOW host agent`r`n`$Version = `"$AgentV`"`r`n" + $(if ($BrokenAgent) { "function Broken {`r`n" } else { "Write-Host ok`r`n" }) + $(if ($CutAgent) { "" } else { "# --- end of host-agent.ps1 ---`r`n" })
  [IO.File]::WriteAllText((Join-Path $Dir "host-agent.ps1"), $agent, $utf8)
}
function Get-AppVersion { Get-FileVersion (Join-Path $App "version.mjs") '^export const VERSION = "([^"]+)"' }

try {
  # the server today: 1.2.3 with its packages
  New-AppFiles $App "1.2.3"
  New-Item -ItemType Directory -Force -Path (Join-Path $App "node_modules\pkg") | Out-Null
  $Version = "1.2.3"

  # ---------- a good update keeps the running folder ----------
  New-AppFiles $SiteDir "1.3.0"
  $what = Update-App
  Check ($what -eq "agent") "a new agent script: the agent starts again ($what)"
  Check ((Get-AppVersion) -eq "1.3.0") "app is the new version"
  Check ((Get-FileVersion (Join-Path $OldApp "version.mjs") '^export const VERSION = "([^"]+)"') -eq "1.2.3") "the running folder is kept as app.old"
  Check (Test-Path (Join-Path $App "node_modules\pkg")) "the packages moved with it (the lock file did not change)"
  $p = Get-Pending
  Check ($p -and $p.to -eq "1.3.0" -and $p.from -eq "1.2.3" -and [int]$p.fails -eq 0) "the update waits for $ConfirmMinutes minutes up"

  # ---------- two fast exits: back to app.old ----------
  Check (-not (Register-FastExit 1)) "the first fast exit only counts"
  Check ([int](Get-Pending).fails -eq 1) "1 of 2"
  Check (Register-FastExit 1) "the second goes back"
  Check ((Get-AppVersion) -eq "1.2.3") "app is 1.2.3 again"
  Check (Test-Path (Join-Path $App "node_modules\pkg")) "with its packages"
  Check (-not (Test-Path $OldApp) -and -not (Test-Path (Join-Path $Base "app.bad"))) "no leftover folders"
  $h = Get-Held
  Check ($h -and $h.version -eq "1.3.0" -and $h.until -gt (Get-Date).AddHours($HoldHours - 0.1) -and $h.until -le (Get-Date).AddHours($HoldHours)) "1.3.0 is held for $HoldHours hours"
  Check (-not (Get-Pending)) "nothing pending while held"
  Check (@($global:Logged | Where-Object { $_ -like "agent-update-rollback: 1.3.0 -> 1.2.3*" }).Count -eq 1) "the rollback is logged as agent-update-rollback"

  # ---------- a held version is not installed again ----------
  Check ((Update-App) -eq "held") "the held version: nothing replaced"
  Check ((Get-AppVersion) -eq "1.2.3" -and -not (Test-Path (Join-Path $Base "app.new"))) "app unchanged, the download removed"

  # ---------- a newer fix is installed, and stays after $ConfirmMinutes minutes ----------
  New-AppFiles $SiteDir "1.3.1"
  Check ((Update-App) -eq "agent") "a newer version than the held one is installed"
  Confirm-Update
  Check (-not (Test-Path $OldApp) -and -not (Test-Path $StatePath)) "confirmed: app.old and the state are removed"
  Check ((Get-AppVersion) -eq "1.3.1") "1.3.1 stays"
  $Version = "1.3.1"

  # ---------- files that can't run are refused before anything is replaced ----------
  New-AppFiles $SiteDir "1.3.2" -BrokenAgent
  $err = ""
  try { [void](Update-App) } catch { $err = $_.Exception.Message }
  Check ($err -like "*1.3.2 was not installed*syntax error*") "a syntax error in host-agent.ps1 is refused ($err)"
  Check ((Get-AppVersion) -eq "1.3.1" -and -not (Test-Path $OldApp) -and -not (Test-Path (Join-Path $Base "app.new"))) "app unchanged"
  $h = Get-Held
  Check ($h -and $h.version -eq "1.3.2" -and $h.until -le (Get-Date).AddHours(1)) "a refused version waits an hour"
  Remove-Item $StatePath -Force
  New-AppFiles $SiteDir "1.3.3" -CutAgent
  $err = ""
  try { [void](Update-App) } catch { $err = $_.Exception.Message }
  Check ($err -like "*cut*") "a cut host-agent.ps1 is refused ($err)"
  Remove-Item $StatePath -Force
  New-AppFiles $SiteDir "1.3.4" -BrokenMjs
  $err = ""
  try { [void](Update-App) } catch { $err = $_.Exception.Message }
  Check ($err -like "*host.mjs*") "a .mjs that node --check refuses is refused ($err)"
  Check ((Get-AppVersion) -eq "1.3.1") "app still unchanged"
  Remove-Item $StatePath -Force
  New-AppFiles $SiteDir "1.3.5" -AgentV "1.3.4"
  $err = ""
  try { [void](Update-App) } catch { $err = $_.Exception.Message }
  Check ($err -like "*not one version*") "files of two versions are refused, as before"

  # ---------- an agent that keeps starting and never stays up ----------
  New-AppFiles $SiteDir "1.3.6"
  [void](Update-App)
  Invoke-UpdateGuard
  Invoke-UpdateGuard
  Check (-not $script:Restarted -and @((Get-Pending).starts).Count -eq 2) "two starts are counted"
  Invoke-UpdateGuard
  Check ($script:Restarted) "the third start in 15 minutes goes back and starts the agent again"
  Check ((Get-AppVersion) -eq "1.3.1" -and (Get-Held).version -eq "1.3.6") "back on 1.3.1, 1.3.6 held"

  # ---------- the script itself ----------
  $restart = ($ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq "Restart-Agent" }, $true) | Select-Object -First 1).Extent.Text
  Check ($restart -match 'schtasks\.exe /run /tn' -and $restart -notmatch 'powershell\.exe') "the agent starts again through its scheduled task"
  Check ($text -match '(?m)^# --- end of host-agent\.ps1 ---\s*$') "host-agent.ps1 has its last line"
  Check ($text -match '\$env:GOLD_HOST_HELD = ') "the held version is passed to the modules"
  Check ($text -match 'while \(-not \$p\.WaitForExit\(60000\)\)') "the update is confirmed while the host is up"
  Check ($text -match '(?m)^Invoke-UpdateGuard\r?$') "the start guard runs"
} finally {
  Remove-Item $Base -Recurse -Force -ErrorAction SilentlyContinue
}

$failed = 0
foreach ($c in $checks) {
  if ($c.ok) { Write-Host "OK   $($c.what)" } else { Write-Host "FAIL $($c.what)"; $failed++ }
}
Write-Host "host agent: $($checks.Count) checks"
if ($failed) { Write-Host "$failed failed"; exit 1 }
