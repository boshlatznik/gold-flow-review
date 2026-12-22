/**
 * One command for every Windows (the owner 14.12.2026: "למה אין קובץ אוניברסלי שמתאים לכל SERVER או מחשב? ופקודה אחת במקום שתי פקודות").
 *
 * The administrator pastes ONE line into PowerShell (as administrator) on any plant computer:
 *   irm https://<site>/api/public/install-server | iex
 * The site answers with the script below, built for its newest published release. Since 0.24.1 it is ONE install type on every
 * Windows (the owner 15.12: "כן, התקנה אחת בכל השרתים"): the classic Windows service, the one that updates its own host by itself (0.24.0).
 *   - .NET Framework 4.8 is installed first when missing (Server 2019 ships 4.7.2), then the same line is run again after the restart.
 *   - A computer that runs the MSIX package is moved to the service install by install.ps1 (pairing, roles and data kept).
 *   - A computer that already runs the classic install gets the zip again = an update over itself, never two installs.
 * Nothing is downloaded from anywhere but the release store the site recorded the release in, over https.
 */
import type { ServerDownload } from "@/lib/mes/rules/gold-server-release";

/** the one line shown on /downloads and in the /start server step */
export const installLine = (origin: string) => `irm ${origin.replace(/\/+$/, "")}/api/public/install-server | iex`;

/** Microsoft's offline installer of .NET Framework 4.8 (for Windows Server 2019, which ships 4.7.2) */
export const NET48_URL = "https://go.microsoft.com/fwlink/?linkid=2088631";
/** the first build that takes a packaged service (desktop6:Service) */
export const MSIX_MIN_BUILD = 19041;

const q = (s: string) => `'${s.replace(/'/g, "''")}'`;

export function installScript(dl: ServerDownload, origin = "https://gold-mes.vercel.app"): string {
  const downloads = `${origin.replace(/\/+$/, "")}/downloads`;
  const head = [
    "# GOLD FLOW Server: one install for every Windows (Windows 10/11, Windows Server 2019/2022)",
    "& {",
    "$ErrorActionPreference = 'Stop'",
    "$ProgressPreference = 'SilentlyContinue'",
    "[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12",
    "function Say([string]$he, [string]$en) { Write-Host $he -ForegroundColor Cyan; Write-Host $en }",
    // every error says what is wrong and what to do (QA 14.12), never PowerShell's red English alone
    "function Fetch([string]$url, [string]$file) {",
    "  try { Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $file; return $true }",
    "  catch { Say \"ההורדה נכשלה ($($_.Exception.Message)). בדקו שהמחשב מחובר לאינטרנט ושהאתר נפתח בדפדפן, והדביקו שוב את אותה שורה.\" \"The download failed ($($_.Exception.Message)). Check that this computer is online and the site opens in a browser, then paste the same line again.\"; return $false }",
    "}",
  ];
  if (!dl) return [...head, "Say 'עוד לא פורסמה גרסה של GOLD FLOW Server.' 'No GOLD FLOW Server version is published yet.'", "}", ""].join("\n");
  return [
    ...head,
    `$version = ${q(dl.version)}`,
    `$zipUrl = ${q(dl.classicUrl ?? "")}`,
    "$admin = (New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)",
    "if (-not $admin) { Say 'צריך לפתוח את PowerShell כמנהל (קליק ימני ← הפעל כמנהל) ולהדביק שוב.' 'Open PowerShell as administrator (right-click → Run as administrator) and paste again.'; return }",
    "$build = [Environment]::OSVersion.Version.Build",
    "$dir = Join-Path $env:TEMP 'GoldFlowServer-install'",
    "New-Item -ItemType Directory -Force -Path $dir | Out-Null",
    `if (-not $zipUrl) { Say 'הגרסה הזו לא כוללת התקנה ל־Windows הזה. פנו לתמיכה של GOLD FLOW, או הורידו ידנית מ־${downloads}' 'This version has no install for this Windows. Contact GOLD FLOW support, or download by hand from ${downloads}'; return }`,
    "$net = Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\NET Framework Setup\\NDP\\v4\\Full' -ErrorAction SilentlyContinue",
    "if (-not $net -or $net.Release -lt 528040) {",
    "  Say 'מתקין קודם .NET Framework 4.8 (כמה דקות)...' 'Installing .NET Framework 4.8 first (a few minutes)...'",
    "  $ndp = Join-Path $dir 'ndp48-offline.exe'",
    `  if (-not (Fetch ${q(NET48_URL)} $ndp)) { return }`,
    "  $p = Start-Process -FilePath $ndp -ArgumentList '/q', '/norestart' -Wait -PassThru",
    `  if ($p.ExitCode -ne 0 -and $p.ExitCode -ne 3010) { Say ".NET 4.8 לא הותקן (קוד $($p.ExitCode)). התקינו אותו ידנית מ־${NET48_URL} , הפעילו את המחשב מחדש והדביקו שוב את אותה שורה." ".NET 4.8 was not installed (code $($p.ExitCode)). Install it by hand from ${NET48_URL} , restart the computer and paste the same line again."; return }`,
    "  Say 'הותקן .NET Framework 4.8. מפעילים את המחשב מחדש (התחל ← הפעלה ← הפעלה מחדש, או הפקודה Restart-Computer) ומדביקים שוב את אותה שורה.' '.NET Framework 4.8 is installed. Restart the computer (Start → Power → Restart, or the command Restart-Computer) and paste the same line again.'",
    "  return",
    "}",
    "Say \"GOLD FLOW Server ${version}: התקנה כשירות Windows (Windows build $build).\" \"GOLD FLOW Server ${version}: installing as a Windows service (Windows build $build).\"",
    "$zip = Join-Path $dir 'GoldFlowServer-classic.zip'; $out = Join-Path $dir 'classic'",
    "if (-not (Fetch $zipUrl $zip)) { return }",
    "if (Test-Path $out) { Remove-Item -Recurse -Force $out }",
    "Expand-Archive -Path $zip -DestinationPath $out -Force",
    "& powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $out 'install.ps1')",
    "}",
    "",
  ].join("\n");
}
