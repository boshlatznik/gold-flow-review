# GOLD FLOW Server, role "ci" (the owner 14.12.2026: "תבנה תוכנית בדיקות ב gold server"): sets up the GitHub Actions runner on this computer.
# Started by GoldFlowServer.exe (Setup/CiRunner.cs) from the setup, as administrator, with the runner's registration token on stdin.
# Never run by hand: the setup writes this file next to provision.sh and versions.json and runs it.
#
#   1. WSL: present and able to run WSL2; else WSL is installed and the script ends with 3010 (restart Windows, run the setup again).
#      A missing WSL 2 kernel is installed from Microsoft's signed kernel package (no restart). wsl.exe is not asked: it fails as SYSTEM.
#   2. A local account gf-ci, not an administrator, with a new random password known only to the Task Scheduler; "log on as a batch job".
#   3. The distro GoldFlowCI: Ubuntu 24.04 (pinned, sha256 checked) imported as gf-ci into <Root>\distro, then provision.sh as root in it
#      (the runners, no sudo, no Windows drives, no Windows programs, the plant's network closed: Internet only).
#   4. <gf-ci profile>\.wslconfig: memory and processors capped, so the plant's work comes first.
#   5. The task "GOLD FLOW CI runner": at startup, as gf-ci, below-normal priority, restarted every minute when it stops; its output goes
#      to <Root>\logs\runner.log, which GOLD FLOW Server reads for its heartbeat (hello, self-test).
# Exit 0 = done; 3010 = restart Windows first; anything else = failed (the reason is on stderr and in <Root>\logs\setup.log).
param(
  [Parameter(Mandatory = $true)][string]$Root,
  [Parameter(Mandatory = $true)][string]$RepoUrl,
  [Parameter(Mandatory = $true)][string]$Name,
  [string]$Labels = "gold-ci",
  [ValidateRange(1, 4)][int]$Count = 2,
  [ValidateRange(4, 64)][int]$MemoryGb = 6
)
$ErrorActionPreference = "Stop"
Set-StrictMode -Version 3
if ($Root -notmatch '^[A-Za-z]:\\[A-Za-z0-9_\\-]+$') { [Console]::Error.WriteLine("-Root must be a plain local folder with no spaces"); exit 2 }
if ($RepoUrl -notmatch '^https://github\.com/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$') { [Console]::Error.WriteLine("-RepoUrl must be https://github.com/owner/repo"); exit 2 }
if ($Name -notmatch '^[A-Za-z0-9_.-]{1,40}$' -or $Labels -notmatch '^[a-z0-9-]+(,[a-z0-9-]+)*$') { [Console]::Error.WriteLine("bad -Name or -Labels"); exit 2 }

$Account = "gf-ci"
$Distro = "GoldFlowCI"
$TaskName = "GOLD FLOW CI runner"
$SetupTask = "GOLD FLOW CI runner setup"

function Say([string]$m) { Write-Output $m; Add-Content -LiteralPath (Join-Path $Root "logs\setup.log") -Value ("{0:u} {1}" -f (Get-Date).ToUniversalTime(), $m) -Encoding UTF8 }
function Fail([string]$m) { [Console]::Error.WriteLine($m); try { Add-Content -LiteralPath (Join-Path $Root "logs\setup.log") -Value ("{0:u} FAILED {1}" -f (Get-Date).ToUniversalTime(), $m) -Encoding UTF8 } catch { }; exit 1 }

$token = [Console]::In.ReadLine()
if ($null -eq $token -or $token -notmatch '^[A-Za-z0-9]{20,100}$') { Fail "no registration token on stdin" }

$versions = Get-Content -LiteralPath (Join-Path $Root "versions.json") -Raw -Encoding UTF8 | ConvertFrom-Json
foreach ($d in @("logs", "in", "distro")) { New-Item -ItemType Directory -Force -Path (Join-Path $Root $d) | Out-Null }

# ── 1. WSL ──
# The setup from the site runs as SYSTEM (the updater task), where `wsl --status` fails even when WSL is fine, so it looped on 3010
# (GOLD SERVER 16.12). WSL is judged by the Windows features and the kernel file only; wsl.exe is never asked as SYSTEM.
$wsl = Join-Path $env:SystemRoot "System32\wsl.exe"
if ([Environment]::OSVersion.Version.Major -lt 10) { Fail "this Windows can't run WSL2 (Windows 10 2004 / Server 2022 or later)" }
$restart = $false
foreach ($feature in @("Microsoft-Windows-Subsystem-Linux", "VirtualMachinePlatform")) {
  $state = try { [string](Get-WindowsOptionalFeature -Online -FeatureName $feature -ErrorAction Stop).State } catch { Fail ("could not read the Windows feature " + $feature + ": " + $_.Exception.Message) }
  if ($state -eq "Enabled") { continue }
  if ($state -ne "EnablePending") {
    Say "turning on the Windows feature $feature"
    try { Enable-WindowsOptionalFeature -Online -FeatureName $feature -All -NoRestart -ErrorAction Stop | Out-Null }
    catch { Fail ("could not turn on the Windows feature " + $feature + ": " + $_.Exception.Message) }
  }
  $restart = $true
}
if ($restart -or -not (Test-Path -LiteralPath $wsl)) {
  Say "WSL is turned on but Windows has not restarted since. Restart Windows, then run the setup again"
  exit 3010
}
# the WSL 2 kernel: Server 2022's own WSL has none ("The WSL 2 kernel file is not found", GOLD SERVER 16.12). The old WSL reads it
# from lxss\tools; the Store WSL carries its own under Program Files\WSL. Microsoft's kernel package installs it, no restart.
function Test-WslKernel {
  if (Test-Path -LiteralPath (Join-Path $env:SystemRoot "System32\lxss\tools\kernel")) { return $true }
  return (Test-Path -LiteralPath (Join-Path $env:ProgramFiles "WSL\tools\kernel"))
}
if (-not (Test-WslKernel)) {
  Say "the WSL 2 kernel is missing: installing Microsoft's kernel package (no restart)"
  $msi = Join-Path $Root "in\wsl_update_x64.msi"
  try { Invoke-WebRequest -UseBasicParsing -Uri $versions.wslKernel.url -OutFile $msi -ErrorAction Stop } catch { Fail ("could not download the WSL 2 kernel: " + $_.Exception.Message) }
  $sig = Get-AuthenticodeSignature -LiteralPath $msi
  if ($sig.Status -ne "Valid" -or $sig.SignerCertificate.Subject -notmatch "O=Microsoft Corporation") { Remove-Item -LiteralPath $msi -Force; Fail "the WSL 2 kernel package is not signed by Microsoft: not installed" }
  $p = Start-Process -FilePath "msiexec.exe" -ArgumentList @("/i", "`"$msi`"", "/qn", "/norestart") -Wait -PassThru
  Remove-Item -LiteralPath $msi -Force -ErrorAction SilentlyContinue
  if (-not (Test-WslKernel)) { Fail ("the WSL 2 kernel could not be installed (msiexec exit " + $p.ExitCode + ")") }
  Say "WSL 2 kernel installed"
}

# ── 2. the account ──
Add-Type -AssemblyName System.Web
$password = [System.Web.Security.Membership]::GeneratePassword(32, 6)
$secure = ConvertTo-SecureString $password -AsPlainText -Force
$user = Get-LocalUser -Name $Account -ErrorAction SilentlyContinue
if ($null -eq $user) {
  New-LocalUser -Name $Account -Password $secure -PasswordNeverExpires -UserMayNotChangePassword -AccountNeverExpires -Description "GOLD FLOW Server CI runner (no administrator)" | Out-Null
  Say "account $Account created"
} else {
  Set-LocalUser -Name $Account -Password $secure -PasswordNeverExpires $true
  Enable-LocalUser -Name $Account
}
$sid = (Get-LocalUser -Name $Account).SID.Value
# never an administrator: taken out of Administrators (S-1-5-32-544) if it is in. Through the WinNT provider by the group's SID, because
# the LocalAccounts group cmdlet failed on GOLD SERVER ("Group S-1-5-32-544 was not found", 16.12) although the group is there.
$adminsName = (New-Object System.Security.Principal.SecurityIdentifier("S-1-5-32-544")).Translate([System.Security.Principal.NTAccount]).Value.Split("\")[-1]
$adminsGroup = [ADSI]("WinNT://" + $env:COMPUTERNAME + "/" + $adminsName + ",group")
$inAdmins = $false
foreach ($m in @($adminsGroup.psbase.Invoke("Members"))) {
  $bytes = [byte[]]$m.GetType().InvokeMember("objectSid", "GetProperty", $null, $m, $null)
  if ((New-Object System.Security.Principal.SecurityIdentifier($bytes, 0)).Value -eq $sid) { $inAdmins = $true }
}
if ($inAdmins) { $adminsGroup.psbase.Invoke("Remove", ("WinNT://" + $env:COMPUTERNAME + "/" + $Account + ",user")); Say "account $Account taken out of $adminsName" }

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Security.Principal;
public static class GfLsa {
  [StructLayout(LayoutKind.Sequential)] struct LSA_UNICODE_STRING { public ushort Length; public ushort MaximumLength; public IntPtr Buffer; }
  [StructLayout(LayoutKind.Sequential)] struct LSA_OBJECT_ATTRIBUTES { public int Length; public IntPtr RootDirectory; public IntPtr ObjectName; public int Attributes; public IntPtr SecurityDescriptor; public IntPtr SecurityQualityOfService; }
  [DllImport("advapi32.dll")] static extern uint LsaOpenPolicy(IntPtr system, ref LSA_OBJECT_ATTRIBUTES attrs, int access, out IntPtr handle);
  [DllImport("advapi32.dll")] static extern uint LsaAddAccountRights(IntPtr handle, byte[] sid, LSA_UNICODE_STRING[] rights, int count);
  [DllImport("advapi32.dll")] static extern uint LsaClose(IntPtr handle);
  [DllImport("advapi32.dll")] static extern int LsaNtStatusToWinError(uint status);
  public static void Grant(string sid, string right) {
    var attrs = new LSA_OBJECT_ATTRIBUTES();
    IntPtr h;
    uint st = LsaOpenPolicy(IntPtr.Zero, ref attrs, 0x00000810, out h);
    if (st != 0) throw new System.ComponentModel.Win32Exception(LsaNtStatusToWinError(st));
    try {
      var s = new SecurityIdentifier(sid);
      var b = new byte[s.BinaryLength]; s.GetBinaryForm(b, 0);
      var r = new LSA_UNICODE_STRING[1];
      r[0].Buffer = Marshal.StringToHGlobalUni(right); r[0].Length = (ushort)(right.Length * 2); r[0].MaximumLength = (ushort)(right.Length * 2 + 2);
      try { st = LsaAddAccountRights(h, b, r, 1); } finally { Marshal.FreeHGlobal(r[0].Buffer); }
      if (st != 0) throw new System.ComponentModel.Win32Exception(LsaNtStatusToWinError(st));
    } finally { LsaClose(h); }
  }
}
"@
[GfLsa]::Grant($sid, "SeBatchLogonRight")

# the folders: Administrators and SYSTEM full; gf-ci full on distro/in/logs; LocalService (the GOLD FLOW Server service) reads logs
function Set-Folder([string]$path, [string[]]$extra) {
  $acl = New-Object System.Security.AccessControl.DirectorySecurity
  $acl.SetAccessRuleProtection($true, $false)
  $inherit = [System.Security.AccessControl.InheritanceFlags]"ContainerInherit, ObjectInherit"
  $none = [System.Security.AccessControl.PropagationFlags]::None
  foreach ($who in @("S-1-5-32-544", "S-1-5-18")) {
    $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule((New-Object System.Security.Principal.SecurityIdentifier($who)), "FullControl", $inherit, $none, "Allow")))
  }
  foreach ($e in $extra) {
    $p = $e.Split("=")
    $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule((New-Object System.Security.Principal.SecurityIdentifier($p[0])), $p[1], $inherit, $none, "Allow")))
  }
  Set-Acl -LiteralPath $path -AclObject $acl
}
Set-Folder (Join-Path $Root "distro") @("$sid=FullControl")
Set-Folder (Join-Path $Root "in") @("$sid=Modify")
Set-Folder (Join-Path $Root "logs") @("$sid=Modify", "S-1-5-19=ReadAndExecute")

# ── 3. the distro ──
$rootfs = Join-Path $Root "in\ubuntu.tar.gz"
function Sha([string]$p) { (Get-FileHash -LiteralPath $p -Algorithm SHA256).Hash.ToLowerInvariant() }
if (-not (Test-Path -LiteralPath $rootfs) -or (Sha $rootfs) -ne $versions.ubuntu.sha256) {
  Say "downloading Ubuntu 24.04 for WSL"
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  Invoke-WebRequest -UseBasicParsing -Uri $versions.ubuntu.url -OutFile $rootfs
  if ((Sha $rootfs) -ne $versions.ubuntu.sha256) { Remove-Item -LiteralPath $rootfs -Force; Fail "the Ubuntu download does not match its sha256" }
}
Copy-Item -LiteralPath (Join-Path $Root "provision.sh") -Destination (Join-Path $Root "in\provision.sh") -Force
# the token for the setup task only: gf-ci reads it once, the file is deleted right after (and on any failure below)
$tokenFile = Join-Path $Root "in\token.txt"
[IO.File]::WriteAllText($tokenFile, $token + "`n", (New-Object System.Text.UTF8Encoding($false)))
$token = $null

$mnt = "/mnt/" + $Root.Substring(0, 1).ToLowerInvariant() + ($Root.Substring(2) -replace '\\', '/')
# wsl.exe -- runs bash with these as plain arguments (no shell): none of them has a space or a quote (checked in provision.sh too)
$provArgs = "--repo $RepoUrl --name $Name --labels $Labels --count $Count --runner-url $($versions.runner.url) --runner-sha256 $($versions.runner.sha256)"
$cmd = Join-Path $Root "in\setup-as-gf-ci.cmd"
$lines = @(
  "@echo off",
  "`"$wsl`" --unregister $Distro >nul 2>&1",
  "`"$wsl`" --import $Distro `"$Root\distro`" `"$rootfs`" --version 2 || exit /b 11",
  "`"$wsl`" -d $Distro -u root -- bash `"$mnt/in/provision.sh`" $provArgs < `"$tokenFile`" || exit /b 12",
  "`"$wsl`" --terminate $Distro",
  "exit /b 0"
)
[IO.File]::WriteAllLines($cmd, $lines, (New-Object System.Text.UTF8Encoding($false)))

try {
  Unregister-ScheduledTask -TaskName $SetupTask -Confirm:$false -ErrorAction SilentlyContinue
  $action = New-ScheduledTaskAction -Execute "cmd.exe" -Argument ("/c `"`"$cmd`" > `"$Root\logs\provision.log`" 2>&1`"")
  $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Minutes 40) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
  Register-ScheduledTask -TaskName $SetupTask -Action $action -Settings $settings -User $Account -Password $password -RunLevel Limited | Out-Null
  Say "setting up the distro and the runners as $Account (up to 40 minutes)"
  Start-ScheduledTask -TaskName $SetupTask
  $deadline = (Get-Date).AddMinutes(41)
  do { Start-Sleep -Seconds 5; $t = Get-ScheduledTask -TaskName $SetupTask } while ($t.State -eq "Running" -and (Get-Date) -lt $deadline)
  $result = (Get-ScheduledTaskInfo -TaskName $SetupTask).LastTaskResult
} finally {
  Remove-Item -LiteralPath $tokenFile -Force -ErrorAction SilentlyContinue
  Unregister-ScheduledTask -TaskName $SetupTask -Confirm:$false -ErrorAction SilentlyContinue
}
if ($result -ne 0) { Fail "the distro setup ended with $result (see $Root\logs\provision.log)" }
Say "distro $Distro ready, $Count runner(s) registered as $Name-1..$Count"

# ── 4. the caps ──
$userProfile = (Get-CimInstance Win32_UserProfile | Where-Object { $_.SID -eq $sid } | Select-Object -First 1).LocalPath
if (-not $userProfile) { Fail "no profile folder for $Account after its first run" }
$cores = [Math]::Max(2, [int][Math]::Floor([Environment]::ProcessorCount / 2))
$wslconfig = "[wsl2]`r`nmemory=${MemoryGb}GB`r`nprocessors=$cores`r`nswap=2GB`r`n"
[IO.File]::WriteAllText((Join-Path $userProfile ".wslconfig"), $wslconfig, (New-Object System.Text.UTF8Encoding($false)))
Say "capped at $MemoryGb GB and $cores processors"

# ── 5. the runner task ──
Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
$action = New-ScheduledTaskAction -Execute "cmd.exe" -Argument ("/c `"`"$wsl`" -d $Distro -u root -- /usr/local/sbin/gf-ci-run > `"$Root\logs\runner.log`" 2>&1`"")
$trigger = New-ScheduledTaskTrigger -AtStartup
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -Priority 7 -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -StartWhenAvailable
Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -User $Account -Password $password -RunLevel Limited | Out-Null
$password = $null
Start-ScheduledTask -TaskName $TaskName
Say "task '$TaskName' registered and started"
exit 0
