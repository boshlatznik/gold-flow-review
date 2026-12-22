// The install without MSIX for Windows Server 2019 (the owner 13.12.2026, MAIN SERVER: 0x80073CFD, a packaged service needs 19041).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const repo = join(root, "..");
const read = (p) => readFileSync(join(root, p));

test("the classic scripts carry a UTF-8 BOM, so Windows PowerShell 5.1 reads their Hebrew messages (no BOM = read as ANSI)", () => {
  for (const f of ["installer/classic/install.ps1", "installer/classic/uninstall.ps1"]) {
    const b = read(f);
    assert.deepEqual([...b.subarray(0, 3)], [0xef, 0xbb, 0xbf], `${f} has no BOM`);
  }
});

test("install.ps1 clears the downloaded-zip mark and registers the service as LocalService, automatic", () => {
  const s = read("installer/classic/install.ps1").toString("utf8");
  assert.match(s, /Unblock-File/);
  // sc.exe "binPath= \"...\"" from PowerShell 5.1 loses the inner quotes (CI 13.12: error 1639): New-Service + WMI Change instead
  assert.doesNotMatch(s, /sc\.exe (create|config)/);
  assert.match(s, /New-Service -Name \$name -BinaryPathName \$bin -DisplayName "GOLD FLOW Server" -StartupType Automatic/);
  assert.match(s, /Invoke-CimMethod -MethodName Change -Arguments @\{ PathName = \$bin; StartName = "NT AUTHORITY\\LocalService"; StartPassword = "" \}/);
  assert.match(s, /register-eventlog/);
});

test("the release builds, tests and publishes GoldFlowServer-classic.zip; ci tests it on Windows", () => {
  const rel = readFileSync(join(repo, ".github/workflows/server-release.yml"), "utf8");
  assert.match(rel, /build-classic\.ps1/);
  assert.match(rel, /ci-classic-test\.ps1/);
  assert.match(rel, /\["GoldFlowServer-classic\.zip", "application\/zip"\]/);
  const ci = readFileSync(join(repo, ".github/workflows/ci.yml"), "utf8");
  assert.match(ci, /ci-classic-test\.ps1/);
});

test("install.ps1 (QA 14.12): every stop says what to do next, in Hebrew and English; .NET 4.8 comes with its download link", () => {
  const s = read("installer/classic/install.ps1").toString("utf8").replace(/\r\n/g, "\n");
  assert.match(s, /https:\/\/go\.microsoft\.com\/fwlink\/\?linkid=2088631/, ".NET 4.8 has a link, not only 'missing'");
  assert.match(s, /^trap \{\n  Fail "ההתקנה נעצרה: .*מה לעשות: .*" "The install stopped: .*What to do: .*"\n\}/m, "a failed step is said in words with what to do");
  assert.match(s, /try \{ Start-Service -Name \$name \}\ncatch \{\n  Fail "התוכנה הותקנה אבל השירות לא עלה/, "a service that does not start is said");
  for (const m of s.matchAll(/Fail "([^"]*)" "([^"]*)"/g)) {
    assert.match(m[1], /[א-ת]/, `Hebrew first: ${m[1]}`);
    assert.doesNotMatch(m[2], /[א-ת]/, `English second: ${m[2]}`);
  }
});

test("0.24.0 host auto-update: install.ps1 registers the SYSTEM task that runs host-update and copies itself for a copy to go back to; uninstall.ps1 removes both", () => {
  const s = read("installer/classic/install.ps1").toString("utf8").replace(/\r\n/g, "\n");
  assert.match(s, /\$taskName = "GOLD FLOW Server updater"/);
  assert.match(s, /New-ScheduledTaskAction -Execute \$exe -Argument "host-update"/);
  assert.match(s, /New-ScheduledTaskPrincipal -UserId "SYSTEM" -LogonType ServiceAccount -RunLevel Highest/);
  assert.match(s, /-RepetitionInterval \(New-TimeSpan -Minutes 30\)/);
  assert.match(s, /-MultipleInstances IgnoreNew/);
  assert.match(s, /Copy-Item \(Join-Path \$src "install\.ps1"\) \$dest -Force/);
  const u = read("installer/classic/uninstall.ps1").toString("utf8");
  assert.match(u, /Unregister-ScheduledTask -TaskName "GOLD FLOW Server updater"/);
  assert.match(u, /GOLD FLOW Server Updates/);
  const ci = read("installer/ci-classic-test.ps1").toString("utf8");
  assert.match(ci, /host-update/);
  // the updater's names must match the host's (HostUpdater.TaskName, UpdatesDirFor)
  const h = read("host/src/Update/HostUpdater.cs").toString("utf8");
  assert.match(h, /TaskName = "GOLD FLOW Server updater"/);
  assert.match(h, /"GOLD FLOW Server Updates"/);
});

test("0.24.1 one install type (the owner 15.12): install.ps1 moves an MSIX install to the service, keeping config, and points the ERP service at the new exe", () => {
  const s = read("installer/classic/install.ps1").toString("utf8").replace(/\r\n/g, "\n");
  assert.doesNotMatch(s, /this install is not needed/, "an MSIX install is no longer a stop");
  assert.match(s, /\$msix = @\(Get-AppxPackage -Name "GoldFlow\.Server" -AllUsers/);
  assert.match(s, /Copy-Item \$cfg \$keep -Recurse -Force/, "config copied aside before the package goes");
  assert.match(s, /Remove-AppxPackage -Package \$p\.PackageFullName -AllUsers/);
  assert.match(s, /-not \(Test-Path \(Join-Path \$cfg "server\.json"\)\)\) \{ Copy-Item \$keep \$cfg/, "put back if the removal took it");
  assert.ok(s.indexOf("Remove-AppxPackage") < s.indexOf("$svc = Get-Service -Name $name"), "the package's service is gone before the classic one is registered");
  assert.match(s, /& \$exe repair-services/);
  assert.match(read("host/src/Program.cs").toString("utf8"), /case "repair-services":[\s\S]*Erp\.ErpSetup\.Repair\(o, Console\.WriteLine\)/);
});

test("install.ps1 stops every process run from the program folder, not only the service's exe (MAIN SERVER 15.12: the open status window held app\\)", () => {
  const s = read("installer/classic/install.ps1").toString("utf8").replace(/\r\n/g, "\n");
  assert.match(s, /Where-Object \{ \$_\.Path -and \$_\.Path\.StartsWith\("\$dest\\", \[StringComparison\]::OrdinalIgnoreCase\) \} \| Stop-Process -Force/);
  assert.doesNotMatch(s, /Where-Object \{ \$_\.Path -eq \$exe \}/);
});
