# The local copy of the nightly backup on GOLD-SERVER keeps only whole backups (audit 10.12.2026 #23): public/backup/gold-flow-backup.ps1.
# Runs on the Windows CI job (print-agent-check.yml, Windows PowerShell 5.1) and locally with pwsh:
#   pwsh -NoProfile -File scripts/agent-tests/backup.tests.ps1
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$file = "public/backup/gold-flow-backup.ps1"
$checks = New-Object System.Collections.ArrayList
function Check([bool]$Ok, [string]$What) { [void]$checks.Add(@{ ok = $Ok; what = $What }) }
$errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile((Join-Path $root $file), [ref]$null, [ref]$errors)
if ($errors) { throw "$file does not parse: $($errors[0].Message)" }
$fn = { param($name) ($ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name }, $true) | Select-Object -First 1).Extent.Text }
Invoke-Expression (& $fn "Test-BackupZip")

$dir = Join-Path ([IO.Path]::GetTempPath()) ("gf-backup-" + [guid]::NewGuid().ToString("n"))
New-Item -ItemType Directory -Force -Path (Join-Path $dir "content") | Out-Null
try {
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  [IO.File]::WriteAllText((Join-Path $dir "content\db.sql"), ("insert into t values (1);`n" * 5000))
  $good = Join-Path $dir "good.zip"
  [IO.Compression.ZipFile]::CreateFromDirectory((Join-Path $dir "content"), $good)
  $sha = (Get-FileHash -LiteralPath $good -Algorithm SHA256).Hash.ToLowerInvariant()

  Check ((Test-BackupZip $good @{ name = "b" }) -eq $sha) "a whole zip passes and its sha256 is returned"
  Check ((Test-BackupZip $good @{ name = "b"; digest = "sha256:$sha" }) -eq $sha) "it matches GitHub's digest"
  $err = ""
  try { [void](Test-BackupZip $good @{ name = "b"; digest = ("sha256:" + ("0" * 64)) }) } catch { $err = $_.Exception.Message }
  Check ($err -like "*does not match GitHub's sha256*") "another digest is refused ($err)"

  $text = Join-Path $dir "text.zip"
  [IO.File]::WriteAllText($text, "PK-not-really")
  $err = ""
  try { [void](Test-BackupZip $text @{ name = "b" }) } catch { $err = $_.Exception.Message }
  Check ($err -like "*not a zip*") "a file that is not a zip is refused ($err)"

  # a download cut in the middle: the end of the zip (its directory) is missing
  $bytes = [IO.File]::ReadAllBytes($good)
  $cut = Join-Path $dir "cut.zip"
  [IO.File]::WriteAllBytes($cut, $bytes[0..([int]($bytes.Length / 2))])
  $err = ""
  try { [void](Test-BackupZip $cut @{ name = "b" }) } catch { $err = $_.Exception.Message }
  Check ($err -ne "") "a cut download is refused ($err)"

  # damaged data inside a zip whose directory is whole: .NET Framework (Windows PowerShell 5.1) does not check an entry's CRC, so GitHub's
  # sha256 digest of the artifact is what catches it
  $bad = Join-Path $dir "bad.zip"
  $broken = [byte[]]$bytes.Clone()
  for ($i = 60; $i -lt 200; $i++) { $broken[$i] = 0xFF }
  [IO.File]::WriteAllBytes($bad, $broken)
  $err = ""
  try { [void](Test-BackupZip $bad @{ name = "b"; digest = "sha256:$sha" }) } catch { $err = $_.Exception.Message }
  Check ($err -ne "") "damaged data is refused by GitHub's digest ($err)"

  $empty = Join-Path $dir "empty.zip"
  New-Item -ItemType Directory -Force -Path (Join-Path $dir "none") | Out-Null
  [IO.Compression.ZipFile]::CreateFromDirectory((Join-Path $dir "none"), $empty)
  $err = ""
  try { [void](Test-BackupZip $empty @{ name = "b" }) } catch { $err = $_.Exception.Message }
  Check ($err -like "*empty*") "an empty zip is refused ($err)"

  $save = & $fn "Save-Artifact"
  Check ($save -match '-OutFile \$temp -TimeoutSec \d+' -and $save.IndexOf('Test-BackupZip $temp') -lt $save.IndexOf('Move-Item -Force $temp $Path')) "the download has a time limit and is checked before it takes a backup's place"
  Check ($save -match 'Remove-Item -LiteralPath \$temp') "a refused download is removed"
  Check ((& $fn "Invoke-GitHub") -match '-TimeoutSec \d+') "the GitHub API call has a time limit"
} finally {
  Remove-Item $dir -Recurse -Force -ErrorAction SilentlyContinue
}

$failed = 0
foreach ($c in $checks) {
  if ($c.ok) { Write-Host "OK   $($c.what)" } else { Write-Host "FAIL $($c.what)"; $failed++ }
}
Write-Host "backup: $($checks.Count) checks"
if ($failed) { Write-Host "$failed failed"; exit 1 }
