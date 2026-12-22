<#
  GOLD FLOW · the host, its supervisor: one program for every plant server (the owner 30.11.2026: "תתקין תוכנה ב GOLD SERVER שמסוגלת
  בתוכנה אחת ליהיות הגיבויים + הוואטסאפ + DATABASE לתמונות ומידע נדרש + אם צריך CACHE"; "אני רוצה שתיהיה תוכנה אחת שמתאימה
  לכל SERVER"; first: "תתקין וואטסאפ במחשב GOLD-SERVER"). The server's profile (config.json) decides its modules (host.mjs).
  Spec: docs/specs/gold-server-host.md. Runs from the scheduled task "GOLD FLOW Host" (SYSTEM, at startup and every 5 minutes;
  a second copy exits at once).
  - Exactly one copy on this computer: the mutex Global\GoldFlowHost (and each module's own lock file).
  - Starts node host.mjs (which runs the modules, each in its own process) and starts it again when it exits
    (10 s, doubling up to 5 minutes; back to 10 s after 10 minutes up).
  - Exit code 3 = the site offers a new version: downloads every file of public/gold-host, checks they are one version,
    runs npm ci only when package-lock.json changed, swaps the folder, and starts again (a new agent script restarts itself).
  - An update replaces nothing until every downloaded file parses (host-agent.ps1 by the PowerShell parser, with its full version line
    and its last line; each .mjs by node --check). The running folder is kept as app.old until the new version has run 10 minutes.
    The host exiting twice within 10 minutes of an update, or the new agent starting 3 times in 15 minutes without that, puts app.old
    back, and that version is not installed again for 6 hours (a refused download: 1 hour); while it is held, the WhatsApp module does
    not exit for it (GOLD_HOST_HELD). Restarts go through the scheduled task (audit 10.12.2026 #7).
  - Logs: %ProgramData%\GoldFlowHost\logs, one file a day per part, 14 days. No token, QR or session key in them.
  Installed by install-gold-host.ps1. Keys and data in %ProgramData%\GoldFlowHost\data (SYSTEM and administrators only).
#>
$Version = "1.3.1"
$ErrorActionPreference = "Stop"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$Base = Join-Path $env:ProgramData "GoldFlowHost"
$App = Join-Path $Base "app"
$NodeExe = Join-Path $Base "node\node.exe"
$Npm = Join-Path $Base "node\npm.cmd"
$Data = Join-Path $Base "data"
$Logs = Join-Path $Base "logs"
$OldApp = Join-Path $Base "app.old"
$StatePath = Join-Path $Base "update-state.json"
$TaskName = "GOLD FLOW Host"
$HoldHours = 6
$ConfirmMinutes = 10
$Files = @("host.mjs", "version.mjs", "whatsapp/whatsapp.mjs", "whatsapp/worker.mjs", "package.json", "package-lock.json", "host-agent.ps1")

New-Item -ItemType Directory -Force -Path $Logs | Out-Null

function Write-Log([string]$Text) {
  $line = "{0} agent {1} {2}" -f (Get-Date -Format "yyyy-MM-dd HH:mm:ss"), $Version, $Text
  Add-Content -Path (Join-Path $Logs ("agent-{0}.log" -f (Get-Date -Format "yyyy-MM-dd"))) -Value $line -Encoding UTF8
}

function Remove-OldLogs {
  Get-ChildItem $Logs -File -ErrorAction SilentlyContinue | Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-14) } | Remove-Item -Force -ErrorAction SilentlyContinue
}

# ---------- one copy only ----------
$mutex = New-Object Threading.Mutex($false, "Global\GoldFlowHost")
$owned = $false
try { $owned = $mutex.WaitOne(60000) } catch [Threading.AbandonedMutexException] { $owned = $true }
if (-not $owned) { exit 0 }

$config = Get-Content (Join-Path $Data "config.json") -Raw -Encoding UTF8 | ConvertFrom-Json
$Site = ([string]$config.site).TrimEnd("/")

function Get-FileVersion([string]$Path, [string]$Pattern) {
  if (-not (Test-Path $Path)) { return "" }
  $m = [regex]::Match((Get-Content $Path -Raw -Encoding UTF8), $Pattern, "Multiline")
  if ($m.Success) { return $m.Groups[1].Value } else { return "" }
}

# ---------- update: checked before it replaces anything, and a way back ----------
function Read-State {
  try { if (Test-Path -LiteralPath $StatePath) { return (Get-Content -LiteralPath $StatePath -Raw -Encoding UTF8 | ConvertFrom-Json) } } catch { Write-Log "update-state.json is unreadable: $($_.Exception.Message)" }
  return $null
}
function Write-State($State) { [IO.File]::WriteAllText($StatePath, ($State | ConvertTo-Json -Depth 5), (New-Object Text.UTF8Encoding $false)) }
function Get-At($Value) { try { return [DateTime]::Parse([string]$Value, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::RoundtripKind) } catch { return [DateTime]::MinValue } }

# the version that is not installed again yet (it was rolled back, or its files were refused), with until when; $null when none
function Get-Held {
  $s = Read-State
  if (-not $s -or -not $s.held -or -not [string]$s.held.version) { return $null }
  $until = Get-At $s.held.until
  if ($until -le (Get-Date)) { return $null }
  return @{ version = [string]$s.held.version; until = $until }
}
function Set-Held([string]$HeldVersion, [double]$Hours, [string]$Why) {
  Write-State @{ held = @{ version = $HeldVersion; until = (Get-Date).AddHours($Hours).ToString("o"); why = $Why } }
}

# "" when every file of the folder can run; otherwise what is wrong with the first that can't
function Test-AppFiles([string]$Dir) {
  $agentPath = Join-Path $Dir "host-agent.ps1"
  $text = if (Test-Path -LiteralPath $agentPath) { [string](Get-Content -LiteralPath $agentPath -Raw -Encoding UTF8) } else { "" }
  $errors = $null
  [void][Management.Automation.Language.Parser]::ParseInput($text, [ref]$null, [ref]$errors)
  if ($errors -and $errors.Count -gt 0) { return "host-agent.ps1: syntax error at line $($errors[0].Extent.StartLineNumber): $($errors[0].Message)" }
  if ($text -notmatch '(?m)^\$Version = "[^"]+"') { return "host-agent.ps1: no full version line" }
  if ($text -notmatch '(?m)^# --- end of host-agent\.ps1 ---\s*$') { return "host-agent.ps1 is cut (no last line)" }
  foreach ($f in $Files) {
    if ($f -notlike "*.mjs") { continue }
    $path = Join-Path $Dir ($f -replace "/", "\")
    # node's error goes to stderr: under "Stop", Windows PowerShell 5.1 would throw on its first line instead of returning it
    $eap = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try { $out = & $NodeExe --check $path 2>&1 } finally { $ErrorActionPreference = $eap }
    if ($LASTEXITCODE -ne 0) { return "${f}: $((@($out) | Select-Object -First 3) -join ' ')" }
  }
  return ""
}

function Update-App {
  $stage = Join-Path $Base "app.new"
  Remove-Item $stage -Recurse -Force -ErrorAction SilentlyContinue
  New-Item -ItemType Directory -Force -Path $stage | Out-Null
  foreach ($f in $Files) {
    $to = Join-Path $stage ($f -replace "/", "\")
    New-Item -ItemType Directory -Force -Path (Split-Path $to -Parent) | Out-Null
    Invoke-WebRequest "$Site/gold-host/$f" -UseBasicParsing -OutFile $to -TimeoutSec 120
  }
  # all files of one version, or nothing is replaced
  $latest = Get-FileVersion (Join-Path $stage "version.mjs") '^export const VERSION = "([^"]+)"'
  $agent = Get-FileVersion (Join-Path $stage "host-agent.ps1") '^\$Version = "([^"]+)"'
  if (-not $latest -or $latest -ne $agent) { throw "the downloaded files are not one version (host '$latest', agent '$agent')" }
  $running = Get-FileVersion (Join-Path $App "version.mjs") '^export const VERSION = "([^"]+)"'
  if ($latest -eq $running -and $agent -eq $Version) { Remove-Item $stage -Recurse -Force; return "none" }
  $held = Get-Held
  if ($held -and $held.version -eq $latest) {
    Remove-Item $stage -Recurse -Force
    Write-Log "version $latest is held until $($held.until.ToString('s')) (it was rolled back or refused); staying on $running"
    return "held"
  }
  # every file parses, or nothing is replaced, and this version is not downloaded again for an hour
  $bad = Test-AppFiles $stage
  if ($bad) {
    Remove-Item $stage -Recurse -Force -ErrorAction SilentlyContinue
    Set-Held $latest 1 "refused: $bad"
    throw "version $latest was not installed: $bad"
  }
  $lockNew = Get-Content (Join-Path $stage "package-lock.json") -Raw -Encoding UTF8
  $lockOld = if (Test-Path (Join-Path $App "package-lock.json")) { Get-Content (Join-Path $App "package-lock.json") -Raw -Encoding UTF8 } else { "" }
  $movedModules = $false
  if ($lockNew -ne $lockOld -or -not (Test-Path (Join-Path $App "node_modules"))) {
    Write-Log "installing the packages of $latest (npm ci)"
    $env:npm_config_cache = Join-Path $Base "npm-cache"
    Push-Location $stage
    try {
      & $Npm ci --omit=dev --legacy-peer-deps --ignore-scripts --no-audit --no-fund --loglevel=error 2>&1 | ForEach-Object { Write-Log "npm: $_" }
      if ($LASTEXITCODE -ne 0) { throw "npm ci failed ($LASTEXITCODE)" }
    } finally { Pop-Location }
  } else {
    Move-Item (Join-Path $App "node_modules") (Join-Path $stage "node_modules")
    $movedModules = $true
  }
  # the running folder stays as app.old until the new version has run $ConfirmMinutes minutes (Confirm-Update) or goes back (Undo-Update)
  Remove-Item $OldApp -Recurse -Force -ErrorAction SilentlyContinue
  Rename-Item $App $OldApp
  Rename-Item $stage $App
  Write-State @{ from = $running; to = $latest; at = (Get-Date).ToString("o"); fails = 0; starts = @(); sharedModules = $movedModules }
  Write-Log "updated to $latest (was $running, kept as app.old)"
  if ($agent -ne $Version) { return "agent" } else { return "app" }
}

# the version installed last that has not yet run $ConfirmMinutes minutes; $null when none
function Get-Pending {
  $s = Read-State
  if (-not $s -or $s.held -or -not [string]$s.to) { return $null }
  return $s
}

function Confirm-Update {
  $s = Get-Pending
  if (-not $s) { return }
  Remove-Item $StatePath -Force -ErrorAction SilentlyContinue
  Remove-Item $OldApp -Recurse -Force -ErrorAction SilentlyContinue
  Write-Log "version $($s.to) ran $ConfirmMinutes minutes: the update stays (app.old removed)"
}

# app.old back in place, the version held for $HoldHours hours. $true when it went back
function Undo-Update([string]$Why) {
  $s = Get-Pending
  if (-not $s) { return $false }
  if (-not (Test-Path -LiteralPath $OldApp)) {
    Write-Log "! version $($s.to) did not come up ($Why), and there is no app.old to go back to"
    Set-Held ([string]$s.to) $HoldHours $Why
    return $false
  }
  $bad = Join-Path $Base "app.bad"
  Remove-Item $bad -Recurse -Force -ErrorAction SilentlyContinue
  Rename-Item $App $bad
  Rename-Item $OldApp $App
  # the packages moved with the update when the lock file did not change: they go back with it
  if (-not (Test-Path (Join-Path $App "node_modules")) -and (Test-Path (Join-Path $bad "node_modules"))) { Move-Item (Join-Path $bad "node_modules") (Join-Path $App "node_modules") }
  Remove-Item $bad -Recurse -Force -ErrorAction SilentlyContinue
  Set-Held ([string]$s.to) $HoldHours $Why
  Write-Log "agent-update-rollback: $($s.to) -> $($s.from) ($Why); $($s.to) is not installed again for $HoldHours hours"
  return $true
}

# at start: a new agent that keeps starting and never reaches $ConfirmMinutes minutes up (3 starts in 15 minutes) goes back
function Invoke-UpdateGuard {
  $s = Get-Pending
  if (-not $s) { return }
  $now = Get-Date
  $starts = @(@($s.starts) | Where-Object { $_ } | Where-Object { (Get-At $_) -gt $now.AddMinutes(-15) }) + @($now.ToString("o"))
  if ($starts.Count -ge 3) {
    if (Undo-Update "the agent started $($starts.Count) times in 15 minutes without staying up") { Restart-Agent }
    return
  }
  Write-State @{ from = [string]$s.from; to = [string]$s.to; at = [string]$s.at; fails = [int]$s.fails; starts = $starts; sharedModules = [bool]$s.sharedModules }
}

# the host exited within $ConfirmMinutes minutes of an update: the second time, back to app.old
function Register-FastExit([int]$Code) {
  $s = Get-Pending
  if (-not $s) { return $false }
  $fails = [int]$s.fails + 1
  if ($fails -ge 2) { return (Undo-Update "the host exited twice within $ConfirmMinutes minutes (code $Code)") }
  Write-State @{ from = [string]$s.from; to = [string]$s.to; at = [string]$s.at; fails = $fails; starts = @($s.starts); sharedModules = [bool]$s.sharedModules }
  Write-Log "version $($s.to): the host exited after less than $ConfirmMinutes minutes (code $Code), $fails of 2"
  return $false
}

# through the scheduled task, so the new copy is the task's own (IgnoreNew, SYSTEM); it starts once this one has exited
function Restart-Agent {
  Write-Log "starting the agent again through the task '$TaskName'"
  try { $mutex.ReleaseMutex() } catch { Write-Log "mutex: $($_.Exception.Message)" }
  Start-Process -FilePath (Join-Path $env:SystemRoot "System32\cmd.exe") -ArgumentList "/c ping -n 4 127.0.0.1 >nul & schtasks.exe /run /tn `"$TaskName`"" -WindowStyle Hidden
  exit 0
}

# ---------- the host ----------
# host.mjs reads config.json itself and gives each module only its own settings; nothing secret on a command line
$env:GOLD_HOST_BASE = $Base

Write-Log "started on $env:COMPUTERNAME"
Remove-OldLogs
Invoke-UpdateGuard
$wait = 10
$fastFails = 0
while ($true) {
  # a version that is held: the WhatsApp module does not exit for it (whatsapp.mjs)
  $held = Get-Held
  $env:GOLD_HOST_HELD = if ($held) { $held.version } else { "" }
  $env:GOLD_HOST_HELD_UNTIL = if ($held) { [string][long]($held.until.ToUniversalTime() - [DateTime]'1970-01-01').TotalMilliseconds } else { "" }
  $pending = [bool](Get-Pending)
  $started = Get-Date
  $err = Join-Path $Logs "node-err.log"
  $p = Start-Process -FilePath $NodeExe -ArgumentList @('"' + (Join-Path $App "host.mjs") + '"') -WorkingDirectory $App -NoNewWindow -PassThru `
    -RedirectStandardOutput (Join-Path $Logs "node-out.log") -RedirectStandardError $err
  $null = $p.Handle  # without this, ExitCode stays empty after the exit
  while (-not $p.WaitForExit(60000)) {
    if ($pending -and ((Get-Date) - $started).TotalMinutes -ge $ConfirmMinutes) { Confirm-Update; $pending = $false }
  }
  $code = $p.ExitCode
  $up = ((Get-Date) - $started).TotalMinutes
  if (Test-Path $err) { Get-Content $err -Tail 20 -Encoding UTF8 -ErrorAction SilentlyContinue | ForEach-Object { Write-Log "node: $_" } }
  Write-Log ("the host exited with code {0} after {1:N1} minutes" -f $code, $up)
  Remove-OldLogs

  if ($pending) {
    if ($up -ge $ConfirmMinutes) { Confirm-Update }
    elseif (Register-FastExit $code) { Restart-Agent }
  }
  if ($up -ge 10) { $wait = 10; $fastFails = 0 } else { $fastFails++ }
  # 3 = the site has a newer version. Three fast failures in a row: maybe the fix is on the site, check too
  if ($code -eq 3 -or $fastFails -ge 3) {
    try {
      $what = Update-App
      if ($what -eq "agent") { Restart-Agent }
      $fastFails = 0
      if ($what -eq "app") { $wait = 10; continue }
    } catch {
      Write-Log "update failed: $($_.Exception.Message)"
    }
  }
  Start-Sleep -Seconds $wait
  $wait = [Math]::Min(300, $wait * 2)
}
# --- end of host-agent.ps1 ---
