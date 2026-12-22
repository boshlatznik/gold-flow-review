# Builds the GOLD FLOW Server MSIX package (docs/specs/gold-flow-server.md section 1, the owner 1.12: MSIX for the Microsoft Store, which signs it).
# Runs on a build machine or the CI Windows runner, never on a plant's computer, and is not inside the package. It does NOT sign: the
# Store signs what is submitted; the CI install test signs its own copy with a throwaway certificate (ci-install-test.ps1).
#
#   pwsh installer/build-msix.ps1 -HostExe <GoldFlowServer.exe> -AppDist <app/dist> -NodeExe <node.exe> -Out <file.msix> [-Publisher "CN=..."]
#
# The package holds exactly: GoldFlowServer.exe (+ .config), app\ (the esbuild bundles and files.json), runtime\node.exe (the official
# build, Authenticode-signed by the OpenJS Foundation, kept as is), Assets\ (the GF logo, installer/assets), resources.pri and
# AppxManifest.xml. No script of any kind.
param(
  [Parameter(Mandatory = $true)][string]$HostExe,
  [Parameter(Mandatory = $true)][string]$AppDist,
  [Parameter(Mandatory = $true)][string]$NodeExe,
  [Parameter(Mandatory = $true)][string]$Out,
  [string]$Publisher = "CN=GOLD FLOW Test",
  [string]$Arch = "x64",
  [switch]$AllowUnsignedNode
)
$ErrorActionPreference = "Stop"
Set-StrictMode -Version 3
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$root = Split-Path -Parent $here
$noBom = New-Object System.Text.UTF8Encoding($false)

$version = (Get-Content -Raw (Join-Path $root "version.json") | ConvertFrom-Json).version
if ($version -notmatch '^\d+\.\d+\.\d+$') { throw "version.json: '$version' is not x.y.z" }
$msixVersion = "$version.0"

# node.exe: the official build only (spec section 1, section 8: its signature on the largest file matters more without one of our own)
$sig = Get-AuthenticodeSignature $NodeExe
if (-not $AllowUnsignedNode) {
  if ($sig.Status -ne "Valid" -or $sig.SignerCertificate.Subject -notmatch "OpenJS Foundation") {
    throw "node.exe is not the official build signed by the OpenJS Foundation ($($sig.Status), $($sig.SignerCertificate.Subject))"
  }
}

$stage = Join-Path ([IO.Path]::GetTempPath()) ("gf-msix-" + [Guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Force -Path $stage, (Join-Path $stage "app"), (Join-Path $stage "runtime"), (Join-Path $stage "Assets") | Out-Null
Copy-Item $HostExe (Join-Path $stage "GoldFlowServer.exe")
$config = "$HostExe.config"
if (Test-Path $config) { Copy-Item $config (Join-Path $stage "GoldFlowServer.exe.config") }
Copy-Item (Join-Path $AppDist "*") (Join-Path $stage "app") -Recurse
Copy-Item $NodeExe (Join-Path $stage "runtime\node.exe")
if (-not (Test-Path (Join-Path $stage "app\core.mjs"))) { throw "$AppDist has no core.mjs: run node build.mjs first" }

# the tile, Start menu, taskbar and Store images: the real GOLD FLOW "GF" logo (public/favicon.svg), drawn at every size by
# installer/make-icons.mjs and committed in installer/assets/
Copy-Item (Join-Path $here "assets\*.png") (Join-Path $stage "Assets")
if (-not (Test-Path (Join-Path $stage "Assets\Square44x44Logo.targetsize-256.png"))) { throw "installer/assets is incomplete: run installer/make-icons.mjs" }

$manifest = [IO.File]::ReadAllText((Join-Path $here "AppxManifest.xml"), $noBom)
$manifest = $manifest.Replace("@VERSION@", $msixVersion).Replace("@PUBLISHER@", [Security.SecurityElement]::Escape($Publisher)).Replace("@ARCH@", $Arch)
if ($manifest -match "@[A-Z]+@") { throw "a token is left in the manifest: $($Matches[0])" }
[IO.File]::WriteAllText((Join-Path $stage "AppxManifest.xml"), $manifest, $noBom)

# nothing in the package runs a script (spec section 11)
$scripts = Get-ChildItem -Recurse -File $stage | Where-Object { $_.Extension -in ".ps1", ".psm1", ".cmd", ".bat", ".vbs", ".js" -and $_.FullName -notlike "*\app\*.mjs" }
if ($scripts) { throw "a script would be packaged: $($scripts.FullName -join ', ')" }
# nothing of Hashavshevet in the package but a part that had its own stage with the owner's yes: since stage 13 the erp-hashavshevet module
# bundle (read-only discovery and queries), checked by release/manifest.mjs ERP_PARTS (spec section 7, FORBIDDEN_PATH)
$erp = Get-ChildItem -Recurse -File $stage | Where-Object { $_.FullName.Substring($stage.Length).Replace('\', '/') -match '(^|/)(hashavshevet|erp-hashavshevet(?!\.mjs$)|hash-[a-z-]*\.ps1|run\.ps1|masofon)' }
if ($erp) { throw "a Hashavshevet file would be packaged: $($erp.FullName -join ', ')" }

$kit = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin\*\x64\makepri.exe" -ErrorAction SilentlyContinue | Sort-Object { [version]($_.Directory.Parent.Name) } | Select-Object -Last 1
if (-not $kit) { throw "makepri.exe not found (Windows 10/11 SDK)" }
# resources.pri: lets Windows pick the image of the right scale and target size (Square44x44Logo.targetsize-24.png for the taskbar, ...)
$priConfig = Join-Path ([IO.Path]::GetTempPath()) ("gf-pri-" + [Guid]::NewGuid().ToString("N").Substring(0, 8) + ".xml")
& $kit.FullName createconfig /cf $priConfig /dq en-US /pv 10.0.0 /o | Out-Host
if ($LASTEXITCODE -ne 0) { throw "makepri createconfig failed ($LASTEXITCODE)" }
& $kit.FullName new /pr $stage /cf $priConfig /mn (Join-Path $stage "AppxManifest.xml") /of (Join-Path $stage "resources.pri") /o | Out-Host
if ($LASTEXITCODE -ne 0) { throw "makepri new failed ($LASTEXITCODE)" }
Remove-Item $priConfig

$makeappx = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin\*\x64\makeappx.exe" -ErrorAction SilentlyContinue | Sort-Object { [version]($_.Directory.Parent.Name) } | Select-Object -Last 1
if (-not $makeappx) { throw "makeappx.exe not found (Windows 10/11 SDK)" }
New-Item -ItemType Directory -Force -Path (Split-Path -Parent ([IO.Path]::GetFullPath($Out))) | Out-Null
& $makeappx.FullName pack /o /h SHA256 /d $stage /p $Out | Out-Host
if ($LASTEXITCODE -ne 0) { throw "makeappx failed ($LASTEXITCODE)" }
Remove-Item -Recurse -Force $stage
$hash = (Get-FileHash -Algorithm SHA256 $Out).Hash.ToLowerInvariant()
Write-Host "built $Out  version $msixVersion  sha256 $hash"
