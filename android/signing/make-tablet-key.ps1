# GOLD FLOW tablet app - create the fixed signing key ONCE and store it as GitHub secrets.
# The owner runs this (double-click make-tablet-key.cmd). Nobody else sees the password:
# it is generated here, saved next to the key in Documents\goldflow-tablet-key, and sent to GitHub as a secret.
# Without one fixed key Android refuses to update an installed app (docs/gold-app/tablet-app.md).
$ErrorActionPreference = 'Stop'
$repo = 'boshlatznik/GOLD_MES'
$dir = Join-Path $env:USERPROFILE 'Documents\goldflow-tablet-key'
$ks = Join-Path $dir 'goldflow-tablet.p12'

if (Test-Path $ks) {
  Write-Host "A key already exists: $ks"
  Write-Host 'Nothing was changed. A new key would stop updates on tablets that already have the app.'
  exit 1
}

$keytool = $null
$found = Get-Command keytool -ErrorAction SilentlyContinue
if ($found) { $keytool = $found.Source }
if (-not $keytool) {
  $keytool = Get-ChildItem 'C:\Program Files\Java\*\bin\keytool.exe', 'C:\Program Files (x86)\Java\*\bin\keytool.exe' -ErrorAction SilentlyContinue |
    Select-Object -First 1 -ExpandProperty FullName
}
if (-not $keytool) { throw 'keytool (Java) was not found on this computer.' }
if (-not (Get-Command gh -ErrorAction SilentlyContinue)) { throw 'GitHub CLI (gh) was not found on this computer.' }
& gh auth status *> $null
if ($LASTEXITCODE -ne 0) { throw 'gh is not logged in to GitHub. Run: gh auth login' }

New-Item -ItemType Directory -Force $dir | Out-Null
$chars = [char[]]'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789'
$bytes = New-Object byte[] 32
[System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
$pw = -join ($bytes | ForEach-Object { $chars[$_ % $chars.Length] })

& $keytool -genkeypair -storetype PKCS12 -keystore $ks -alias goldflow-tablet -keyalg RSA -keysize 4096 -validity 10000 `
  -storepass $pw -keypass $pw -dname 'CN=GOLD FLOW Tablet, O=Gold Letter Packaging, C=IL'
if ($LASTEXITCODE -ne 0) { throw 'keytool failed - nothing was sent to GitHub.' }
Set-Content -Path (Join-Path $dir 'password.txt') -Value $pw -Encoding ascii

$b64 = [Convert]::ToBase64String([IO.File]::ReadAllBytes($ks))
& gh secret set TABLET_KEYSTORE_B64 --repo $repo --body $b64
if ($LASTEXITCODE -ne 0) { throw 'Could not save TABLET_KEYSTORE_B64 in GitHub.' }
& gh secret set TABLET_KEY_PASSWORD --repo $repo --body $pw
if ($LASTEXITCODE -ne 0) { throw 'Could not save TABLET_KEY_PASSWORD in GitHub.' }

Write-Host ''
Write-Host 'Done. The key is saved in GitHub (TABLET_KEYSTORE_B64, TABLET_KEY_PASSWORD).'
Write-Host "A copy is in: $dir"
Write-Host 'Copy that folder to a USB stick or a safe place. Without it, tablets would need a manual reinstall.'
