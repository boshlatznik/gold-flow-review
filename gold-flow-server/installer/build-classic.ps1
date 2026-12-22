# Builds GoldFlowServer-classic.zip: the package's files in the package's layout, plus classic\install.ps1 and classic\uninstall.ps1, for a
# Windows that can't take the MSIX package (Windows Server 2019 and Windows 10 before 2004: a packaged service needs 19041; the owner 13.12.2026,
# MAIN SERVER, 0x80073CFD). Runs on the CI Windows runner only, beside build-msix.ps1, from the same inputs.
#   pwsh installer/build-classic.ps1 -HostExe <GoldFlowServer.exe> -AppDist <app/dist> -NodeExe <node.exe> -Out <file.zip>
param(
  [Parameter(Mandatory = $true)][string]$HostExe,
  [Parameter(Mandatory = $true)][string]$AppDist,
  [Parameter(Mandatory = $true)][string]$NodeExe,
  [Parameter(Mandatory = $true)][string]$Out
)
$ErrorActionPreference = "Stop"
Set-StrictMode -Version 3
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$stage = Join-Path ([IO.Path]::GetTempPath()) ("gf-classic-" + [Guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Force -Path $stage, (Join-Path $stage "app"), (Join-Path $stage "runtime"), (Join-Path $stage "Assets") | Out-Null
Copy-Item $HostExe (Join-Path $stage "GoldFlowServer.exe")
if (Test-Path "$HostExe.config") { Copy-Item "$HostExe.config" (Join-Path $stage "GoldFlowServer.exe.config") }
Copy-Item (Join-Path $AppDist "*") (Join-Path $stage "app") -Recurse
Copy-Item $NodeExe (Join-Path $stage "runtime\node.exe")
Copy-Item (Join-Path $here "assets\*.png") (Join-Path $stage "Assets")
Copy-Item (Join-Path $here "classic\install.ps1"), (Join-Path $here "classic\uninstall.ps1") $stage
if (-not (Test-Path (Join-Path $stage "app\core.mjs"))) { throw "$AppDist has no core.mjs: run node build.mjs first" }
if (Test-Path $Out) { Remove-Item -Force $Out }
Compress-Archive -Path (Join-Path $stage "*") -DestinationPath $Out
Remove-Item -Recurse -Force $stage
Write-Host "built $Out ($([math]::Round((Get-Item $Out).Length / 1MB, 1)) MB)"
