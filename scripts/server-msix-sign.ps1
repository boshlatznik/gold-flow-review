# Signs a GOLD FLOW Server package for the site's download card (the owner 2.12.2026: "שים את התוכנה להורדה שתהיה באתר") until the Store
# listing exists (gold-flow-server/installer/STORE.md). The certificate is made here (code signing only, not a CA, non-exportable key),
# signs the one package, and its private key is deleted before this script ends, also when signing fails: it vouches for this package
# only and nothing can be signed with it again. Out: the signed package and the public .cer, side by side.
# Run by .github/workflows/server-release.yml for each release, and by ci.yml on every server change (so a release never meets it first).
#   pwsh scripts/server-msix-sign.ps1 -Msix <in.msix> -Subject "CN=..." -OutDir <dir>
param(
  [Parameter(Mandatory = $true)][string]$Msix,
  [Parameter(Mandatory = $true)][string]$Subject,
  [Parameter(Mandatory = $true)][string]$OutDir
)
$ErrorActionPreference = "Stop"

New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$signed = Join-Path $OutDir "GoldFlowServer.msix"
$cerFile = Join-Path $OutDir "GoldFlowServer.cer"
Copy-Item $Msix $signed -Force

$cert = New-SelfSignedCertificate -Type Custom -Subject $Subject -KeyUsage DigitalSignature -KeyExportPolicy NonExportable -NotAfter (Get-Date).AddYears(3) `
  -FriendlyName "GOLD FLOW Server download (key deleted after signing)" -CertStoreLocation "Cert:\CurrentUser\My" `
  -TextExtension @("2.5.29.37={text}1.3.6.1.5.5.7.3.3", "2.5.29.19={text}")
try {
  Export-Certificate -Cert $cert -FilePath $cerFile | Out-Null
  $signtool = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin\*\x64\signtool.exe" | Sort-Object { [version]($_.Directory.Parent.Name) } | Select-Object -Last 1
  if (-not $signtool) { throw "signtool.exe not found (Windows SDK)" }
  # timestamped, so the signature stays valid after the certificate's end date; the time server gets three tries
  $ok = $false
  foreach ($try in 1..3) {
    & $signtool.FullName sign /fd SHA256 /sha1 $cert.Thumbprint /tr http://timestamp.digicert.com /td SHA256 $signed | Out-Host
    if ($LASTEXITCODE -eq 0) { $ok = $true; break }
    Start-Sleep -Seconds (5 * $try)
  }
  if (-not $ok) { throw "signtool failed" }
} finally {
  Remove-Item -Path "Cert:\CurrentUser\My\$($cert.Thumbprint)" -DeleteKey -ErrorAction Stop
}

if (Get-ChildItem "Cert:\CurrentUser\My" | Where-Object { $_.Thumbprint -eq $cert.Thumbprint }) { throw "the signing key is still here" }
$pub = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2 $cerFile
if ($pub.HasPrivateKey) { throw "the .cer must carry the public half only" }
if ($pub.Subject -ne $Subject) { throw "the certificate's subject $($pub.Subject) is not the package's publisher $Subject" }
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [IO.Compression.ZipFile]::OpenRead($signed)
try {
  if (-not ($zip.Entries | Where-Object { $_.FullName -eq "AppxSignature.p7x" })) { throw "the package carries no signature" }
} finally {
  $zip.Dispose()
}
Get-ChildItem $OutDir | ForEach-Object { "$($_.Name) sha256 $((Get-FileHash $_.FullName -Algorithm SHA256).Hash) $($_.Length) bytes" }
