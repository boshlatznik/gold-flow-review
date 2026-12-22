# The CI install test of the MSIX package (docs/specs/gold-flow-server.md section 12, the installer stage), on a throwaway Windows runner only:
#   sign a copy of the package with a throwaway certificate (the Store signs the real one), install it silently, check the packaged
#   service, run the first-run setup silently against a stand-in of the site on 127.0.0.1 (test/mock-site.mjs; the real site is never
#   reached), check the self-test in Hebrew and English, check that nothing was written under the install folder and that the root
#   folders carry the SDDL DACL, then uninstall and check that the package, its service, its files and its processes are gone.
#   pwsh installer/ci-install-test.ps1 -Msix <file.msix> -Publisher "CN=..."
param(
  [Parameter(Mandatory = $true)][string]$Msix,
  [Parameter(Mandatory = $true)][string]$Publisher
)
$ErrorActionPreference = "Stop"
Set-StrictMode -Version 3
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$OutputEncoding = [Console]::OutputEncoding
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$root = Split-Path -Parent $here
$hebrew = '[\u05D0-\u05EA]'
$failures = New-Object System.Collections.Generic.List[string]
function Check([bool]$ok, [string]$what) {
  if ($ok) { Write-Host "ok   $what" } else { Write-Host "FAIL $what"; $failures.Add($what) }
}

$programData = Join-Path $env:ProgramData "GOLD FLOW Server"
$dataFolder = "C:\GoldFlowCiData"
foreach ($p in @($programData, $dataFolder)) { if (Test-Path $p) { Remove-Item -Recurse -Force $p } }

# 1. a throwaway code-signing certificate for this run only (CurrentUser\My, trusted in LocalMachine\TrustedPeople, removed at the end)
$cert = New-SelfSignedCertificate -Type Custom -Subject $Publisher -KeyUsage DigitalSignature -FriendlyName "GOLD FLOW CI install test (throwaway)" `
  -CertStoreLocation "Cert:\CurrentUser\My" -TextExtension @("2.5.29.37={text}1.3.6.1.5.5.7.3.3", "2.5.29.19={text}")
$cer = Join-Path ([IO.Path]::GetTempPath()) "gf-ci.cer"
Export-Certificate -Cert $cert -FilePath $cer | Out-Null
Import-Certificate -FilePath $cer -CertStoreLocation "Cert:\LocalMachine\TrustedPeople" | Out-Null
$signed = Join-Path ([IO.Path]::GetTempPath()) "GoldFlowServer-ci.msix"
Copy-Item $Msix $signed -Force
$signtool = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin\*\x64\signtool.exe" | Sort-Object { [version]($_.Directory.Parent.Name) } | Select-Object -Last 1
& $signtool.FullName sign /fd SHA256 /sha1 $cert.Thumbprint $signed | Out-Host
if ($LASTEXITCODE -ne 0) { throw "signtool failed" }

$mock = $null
try {
  # 2. install, silently
  Add-AppxPackage -Path $signed
  $pkg = Get-AppxPackage -Name "GoldFlow.Server"
  Check ($null -ne $pkg) "the package is installed"
  $install = $pkg.InstallLocation
  $version = (Get-Content -Raw (Join-Path $root "version.json") | ConvertFrom-Json).version
  Check ($pkg.Version -eq "$version.0") "the package carries version.json ($($pkg.Version))"
  $svc = Get-CimInstance Win32_Service -Filter "Name='GoldFlowServer'"
  Check ($null -ne $svc) "the packaged service GoldFlowServer exists"
  if ($svc) {
    Check ($svc.StartName -match "LocalService") "it runs as LocalService ($($svc.StartName)), not LocalSystem"
    Check ($svc.StartMode -eq "Auto") "it starts automatically ($($svc.StartMode))"
  }
  # the package folder, listed before and after the setup: the setup and the service must leave it as it came
  $before = (Get-ChildItem -Recurse -Force -File $install | ForEach-Object { "$($_.FullName)|$($_.Length)|$($_.LastWriteTimeUtc.Ticks)" }) -join "`n"

  # 3. the stand-in site, and the first-run setup, silent
  $info = Join-Path ([IO.Path]::GetTempPath()) "gf-mock.json"
  if (Test-Path $info) { Remove-Item $info }
  $requests = Join-Path ([IO.Path]::GetTempPath()) "gf-mock-requests.jsonl"
  if (Test-Path $requests) { Remove-Item $requests }
  $mock = Start-Process -FilePath (Get-Command node).Source -ArgumentList @("`"$root\test\mock-site.mjs`"", "--out", "`"$info`"", "--log", "`"$requests`"") -PassThru -WindowStyle Hidden
  for ($i = 0; $i -lt 50 -and -not (Test-Path $info); $i++) { Start-Sleep -Milliseconds 200 }
  $site = Get-Content -Raw $info | ConvertFrom-Json
  $exe = Join-Path $env:LOCALAPPDATA "Microsoft\WindowsApps\goldflow-server.exe"
  if (-not (Test-Path $exe)) { $exe = Join-Path $install "GoldFlowServer.exe" }
  $roles = "whatsapp"
  if (@(Get-CimInstance Win32_Printer).Count -gt 0) { $roles = "print,whatsapp" }
  Write-Host "roles for this runner: $roles"

  $refused = & $exe setup --silent --lang he --roles "supplier-print,print" --pair-code $site.code --site $site.site 2>&1 | Out-String
  Check ($LASTEXITCODE -ne 0 -and $refused -match $hebrew) "a choice that is never right is refused in Hebrew, before the code is used"
  $out = & $exe setup --silent --lang he --roles $roles --data-folder $dataFolder --pair-code $site.code --site $site.site 2>&1 | Out-String
  Write-Host $out
  Check ($LASTEXITCODE -eq 0) "setup --silent exits 0"
  Check ($out -match $hebrew) "the setup speaks Hebrew"

  # 4. the self-test, machine-readable and in both languages
  $json = & $exe selftest --json 2>&1 | Out-String
  $st = $json | ConvertFrom-Json
  Check (-not $st.red) "the self-test has no red line"
  foreach ($id in @("setup", "service", "pipe", "acl", "config", "site")) {
    $line = @($st.lines | Where-Object { $_.id -eq $id })
    Check ($line.Count -eq 1 -and $line[0].level -eq "green") "self-test '$id' is green"
  }
  Check (@($st.lines | Where-Object { $_.text -match $hebrew }).Count -eq @($st.lines).Count) "every self-test line is in Hebrew"
  $en = & $exe selftest --lang en 2>&1 | Out-String
  Check ($en -match "Summary: all good\.") "the self-test in English"

  # the service itself (LocalService) connects to the site: a token signed with the device key, then hello with what runs
  $hello = $null
  for ($i = 0; $i -lt 45 -and -not $hello; $i++) {
    Start-Sleep -Seconds 2
    if (Test-Path $requests) { $hello = Get-Content $requests | ForEach-Object { $_ | ConvertFrom-Json } | Where-Object { $_.path -eq "/api/server/hello" -and $_.authed } | Select-Object -First 1 }
  }
  Check ($null -ne $hello) "the service sent hello to the site with its own token (the device key signs as LocalService)"
  if ($hello) {
    Check (($hello.roles -join ",") -eq $roles) "hello reports the ticked roles ($($hello.roles -join ','))"
    Check ($hello.version -match '^\d+\.\d+\.\d+$') "hello reports the version that runs ($($hello.version))"
  }
  $logs = Get-ChildItem (Join-Path $programData "logs") -File | ForEach-Object { Get-Content -Raw $_.FullName }
  Check (-not ($logs -match 'gfs_[A-Za-z0-9_-]{20,}')) "no site token in any log"
  $state = & $exe status 2>&1 | Out-String
  Check ($state -match '"lastHello":"') "the status pipe shows the last hello"

  # WhatsApp: in watch after the setup (two processes must never hold one linked device: only the cutover makes it live)
  function WaState { try { ((& $exe status 2>$null | Out-String) | ConvertFrom-Json).core.modules.whatsapp.state } catch { $null } }
  $wa = $null
  for ($i = 0; $i -lt 30 -and $wa -ne "watch"; $i++) { Start-Sleep -Seconds 1; $wa = WaState }
  Check ($wa -eq "watch") "the WhatsApp module runs in watch after the setup ($wa)"

  # the cutover's dry run against a stand-in for host 1.2.3: a task that does nothing, a made-up worker key, a session folder
  $oldRoot = Join-Path $env:ProgramData "GoldFlowHost"
  $fakeKey = "gfw_" + ("0123456789abcdef" * 3)
  New-Item -ItemType Directory -Force -Path (Join-Path $oldRoot "data\whatsapp\auth") | Out-Null
  Set-Content -Path (Join-Path $oldRoot "data\whatsapp\auth\creds.json") -Value '{"ci":true}' -Encoding ascii
  Set-Content -Path (Join-Path $oldRoot "data\config.json") -Value ('{"modules":{"whatsapp":{"enabled":true,"token":"' + $fakeKey + '","workerId":"gold-server"}}}') -Encoding ascii
  schtasks /Create /TN "GOLD FLOW Host" /TR "cmd.exe /c exit 0" /SC ONCE /ST 23:59 /RU SYSTEM /F | Out-Null
  try {
    $cut = & $exe cutover whatsapp --dry-run --wait-seconds 90 2>&1 | Out-String
    Check ($LASTEXITCODE -ne 0 -and $cut -match $hebrew) "without --confirm-primary nothing moves, said in Hebrew"
    Check ((Get-ScheduledTask -TaskName "GOLD FLOW Host").State -ne "Disabled") "the old task untouched by a refused cutover"
    $cut = & $exe cutover whatsapp --confirm-primary --dry-run --wait-seconds 90 2>&1 | Out-String
    Write-Host $cut
    Check ($LASTEXITCODE -eq 0) "the cutover's dry run passes"
    Check ((Get-ScheduledTask -TaskName "GOLD FLOW Host").State -eq "Disabled") "the old task is disabled"
    Check (Test-Path (Join-Path $programData "whatsapp\auth\creds.json")) "the session is copied"
    Check (Test-Path (Join-Path $oldRoot "data\whatsapp\auth\creds.json")) "the old session is still there (copy, never move)"
    $sealed = Join-Path $programData "secrets\whatsapp.bin"
    Check ((Test-Path $sealed) -and -not ((Get-Content -Raw $sealed) -match 'gfw_')) "the worker key is sealed (DPAPI), never in clear"
    Check ((WaState) -eq "dry-run") "the module reached the dry run with the key the service handed it"
    $logsNow = Get-ChildItem (Join-Path $programData "logs") -File | ForEach-Object { Get-Content -Raw $_.FullName }
    Check (-not ($logsNow -match [regex]::Escape($fakeKey))) "the worker key is in no log"
    & $exe cutover whatsapp --undo 2>&1 | Out-Host
    Check ((Get-ScheduledTask -TaskName "GOLD FLOW Host").State -ne "Disabled") "undo: the old task is enabled again"
    $wa = $null
    for ($i = 0; $i -lt 30 -and $wa -ne "watch"; $i++) { Start-Sleep -Seconds 1; $wa = WaState }
    Check ($wa -eq "watch") "undo: the module is back in watch ($wa)"
  }
  finally {
    Unregister-ScheduledTask -TaskName "GOLD FLOW Host" -Confirm:$false -ErrorAction SilentlyContinue
    Remove-Item -Recurse -Force $oldRoot -ErrorAction SilentlyContinue
  }

  # 5. files: nothing under the install folder; config without a BOM; the DACL set on the roots, inherited below
  $after = (Get-ChildItem -Recurse -Force -File $install | ForEach-Object { "$($_.FullName)|$($_.Length)|$($_.LastWriteTimeUtc.Ticks)" }) -join "`n"
  Check ($before -eq $after) "nothing was written under the install folder"
  foreach ($f in Get-ChildItem (Join-Path $programData "config") -Filter *.json) {
    $b = [IO.File]::ReadAllBytes($f.FullName)
    Check (-not ($b.Length -ge 3 -and $b[0] -eq 0xEF -and $b[1] -eq 0xBB -and $b[2] -eq 0xBF)) "$($f.Name) has no BOM"
  }
  $core = Get-Content -Raw (Join-Path $programData "config\core.json") | ConvertFrom-Json
  Check (($core.roles -join ",") -eq $roles) "core.json lists only the ticked roles ($($core.roles -join ','))"
  Check (-not ($core.modules -contains "erp-hashavshevet") -and -not ($core.modules -contains "supplier-print")) "no Hashavshevet or supplier module"
  foreach ($r in @($programData) + @($(if ($roles -match "print") { $dataFolder } else { @() }))) {
    $sddl = (Get-Acl $r).Sddl
    Check ($sddl -match "D:P[A-Z]*AI" -and $sddl -match "\(A;OICI;FA;;;SY\)" -and $sddl -match "\(A;OICI;FA;;;BA\)" -and $sddl -match "\(A;OICI;0x1301bf;;;LS\)") "$r carries the root SDDL ($sddl)"
    $children = @(Get-ChildItem -Recurse -Force $r | Where-Object { -not (Get-Acl $_.FullName).AreAccessRulesProtected })
    $all = @(Get-ChildItem -Recurse -Force $r)
    Check ($children.Count -eq $all.Count) "every child of $r inherits (no explicit protected DACL below the root)"
  }
}
finally {
  if ($mock -and -not $mock.HasExited) { Stop-Process -Id $mock.Id -Force }
  # 6. uninstall, and nothing of the package is left
  $pkg = Get-AppxPackage -Name "GoldFlow.Server"
  $install = if ($pkg) { $pkg.InstallLocation } else { $null }
  if ($pkg) { Remove-AppxPackage -Package $pkg.PackageFullName }
  Start-Sleep -Seconds 2
  Check ($null -eq (Get-AppxPackage -Name "GoldFlow.Server")) "uninstall: the package is gone"
  Check ($null -eq (Get-CimInstance Win32_Service -Filter "Name='GoldFlowServer'")) "uninstall: the service is gone"
  Check (-not $install -or -not (Test-Path $install)) "uninstall: the install folder is gone"
  Check ($null -eq (Get-Process -Name "GoldFlowServer" -ErrorAction SilentlyContinue)) "uninstall: no GoldFlowServer process is left"
  $nodes = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.ExecutablePath -like "*WindowsApps*GoldFlow*" })
  Check ($nodes.Count -eq 0) "uninstall: no Node process of the package is left"
  # what stays by design (the status window says so): config, logs and the data folder; the device key until the site disconnects it
  Write-Host "kept by design: $programData, $dataFolder (data, config, logs), the device key, the Event Log source"
  Remove-Item -Recurse -Force $programData, $dataFolder -ErrorAction SilentlyContinue
  Get-ChildItem "Cert:\LocalMachine\TrustedPeople", "Cert:\CurrentUser\My" | Where-Object { $_.Thumbprint -eq $cert.Thumbprint } | Remove-Item
}
if ($failures.Count) { Write-Host "failed: $($failures -join '; ')"; exit 1 }
Write-Host "the MSIX install test passed"
