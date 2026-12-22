# GOLD FLOW Server, role "ci" unticked (Setup/CiRunner.cs): takes the runner off this computer. As administrator, from the setup.
# The task, the distro (as gf-ci), the account and its profile, and <Root>. GitHub drops a runner that has not connected for 14 days
# by itself; the repository's runner page shows it as offline until then.
param([Parameter(Mandatory = $true)][string]$Root)
$ErrorActionPreference = "Stop"
Set-StrictMode -Version 3
$Account = "gf-ci"
$Distro = "GoldFlowCI"
$wsl = Join-Path $env:SystemRoot "System32\wsl.exe"

foreach ($t in @("GOLD FLOW CI runner", "GOLD FLOW CI runner setup")) {
  Stop-ScheduledTask -TaskName $t -ErrorAction SilentlyContinue
  Unregister-ScheduledTask -TaskName $t -Confirm:$false -ErrorAction SilentlyContinue
}
$user = Get-LocalUser -Name $Account -ErrorAction SilentlyContinue
if ($null -ne $user -and (Test-Path -LiteralPath $wsl)) {
  # the distro is registered for gf-ci: unregistered as gf-ci, through a one-shot task with a new password
  Add-Type -AssemblyName System.Web
  $password = [System.Web.Security.Membership]::GeneratePassword(32, 6)
  Set-LocalUser -Name $Account -Password (ConvertTo-SecureString $password -AsPlainText -Force)
  $action = New-ScheduledTaskAction -Execute $wsl -Argument "--unregister $Distro"
  Register-ScheduledTask -TaskName "GOLD FLOW CI runner remove" -Action $action -User $Account -Password $password -RunLevel Limited | Out-Null
  Start-ScheduledTask -TaskName "GOLD FLOW CI runner remove"
  $deadline = (Get-Date).AddMinutes(5)
  do { Start-Sleep -Seconds 2 } while ((Get-ScheduledTask -TaskName "GOLD FLOW CI runner remove").State -eq "Running" -and (Get-Date) -lt $deadline)
  Unregister-ScheduledTask -TaskName "GOLD FLOW CI runner remove" -Confirm:$false -ErrorAction SilentlyContinue
  $password = $null
}
if ($null -ne $user) {
  $sid = $user.SID.Value
  Get-CimInstance Win32_UserProfile | Where-Object { $_.SID -eq $sid } | Remove-CimInstance -ErrorAction SilentlyContinue
  Remove-LocalUser -Name $Account
}
if (Test-Path -LiteralPath $Root) { Remove-Item -LiteralPath $Root -Recurse -Force }
Write-Output "the CI runner is off this computer"
exit 0
