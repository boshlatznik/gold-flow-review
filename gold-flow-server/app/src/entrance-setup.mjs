// The entrance computer's one-time setup, made by the server (the owner 15.12.2026: "השעון של הmain server אמור לתת את השעה". the former IT person's PC, which
// gave the XP its time, is gone; every local need lives in GOLD FLOW Server, so the XP's setup comes from it too). Logic only: the kiosk
// page (kiosk-page.mjs) serves it on the LAN as /setup/<device>.cmd and /undo/<device>.cmd. A person double-clicks it once at the XP
// (nothing can run a program there from afar). It does exactly three things, and saves what was there first so the undo puts it back:
//   1. the time: the Windows Time service takes it from the plant's servers (the one that served the file first, MAIN SERVER at Gold
//      Letter, then the others, then time.windows.com), every 15 minutes; an old time-sync-setup.bat (the one that asked the former IT person's PC) now calls
//      the new one, else a task of its own runs it every 30 minutes;
//   2. at logon: Internet Explorer full screen (-k) on the server's start page /start/<device>, whose QR is drawn by the site's time, so
//      the XP's own clock no longer matters at all;
//   3. GoldFlowKiosk.exe (the always-on-top square that drew the QR by the XP's clock) no longer starts at logon. The exe is not deleted.
// ASCII only with CRLF: cmd.exe on a Hebrew XP reads the file in its own code page, so the console lines are English; the LAN page that
// offers the file explains it in he / en.

export const SETUP_DIR = "%SystemDrive%\\GoldFlowEntrance";
export const TASK = "GOLD FLOW entrance time";
export const RUN_VALUE = "GOLD FLOW entrance";
export const POLL_SECONDS = 900;
const HOST = /^[A-Za-z0-9][A-Za-z0-9.-]{0,62}$/;
const ID = /^[a-z0-9]{10}$/;

/** the w32tm peer list: each host once, in order, with 0x9 (a fixed interval, client mode); time.windows.com last */
export function peerList(hosts) {
  const list = [...new Set(hosts.filter((h) => typeof h === "string" && HOST.test(h)))];
  if (!list.includes("time.windows.com")) list.push("time.windows.com");
  return list.map((h) => `${h},0x9`).join(" ");
}

const crlf = (lines) => lines.join("\r\n") + "\r\n";

/**
 * @param {{ id: string, server: string, port: number, peers: string[], computer?: string, at?: Date }} o  server = the address the XP
 *   reached this one by (an IP); peers = the time servers in order (this one first)
 */
export function setupCmd({ id, server, port, peers, computer = "", at = new Date() }) {
  if (!ID.test(id)) throw new Error("bad device id");
  if (!HOST.test(server)) throw new Error("bad server address");
  const list = peerList([server, ...peers]);
  const start = `http://${server}:${port}/start/${id}`;
  const undo = `http://${server}:${port}/undo/${id}.cmd`;
  const by = HOST.test(computer) ? computer : server;
  return crlf([
    "@echo off",
    `rem GOLD FLOW - entrance computer setup. Made by GOLD FLOW Server on ${by} at ${at.toISOString()}.`,
    "rem What it does, and nothing else:",
    `rem  1. the time from the plant's servers (${list}), every 15 minutes`,
    `rem  2. at logon: Internet Explorer full screen on ${start} (the QR is drawn by the server)`,
    "rem  3. GoldFlowKiosk.exe no longer starts at logon (the exe stays where it is)",
    `rem What it changes is saved first in ${SETUP_DIR}\\before. To undo: ${undo}`,
    "setlocal",
    `set "GF=${SETUP_DIR}"`,
    'set "BK=%GF%\\before"',
    'set "W32=HKLM\\SYSTEM\\CurrentControlSet\\Services\\W32Time"',
    'set "RUN=HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run"',
    'if not exist "%BK%" mkdir "%BK%"',
    'if not exist "%BK%" goto :norights',
    "echo GOLD FLOW entrance setup",
    "echo.",
    "rem --- 0. what is there now, once (running this again keeps the first copy)",
    'if not exist "%BK%\\w32time.reg" reg export "%W32%" "%BK%\\w32time.reg" >nul',
    'if not exist "%BK%\\w32time.reg" goto :norights',
    "rem --- 1. the time",
    `> "%GF%\\time-sync.cmd" echo @echo off`,
    `>> "%GF%\\time-sync.cmd" echo w32tm /config /manualpeerlist:"${list}" /syncfromflags:manual /update`,
    `>> "%GF%\\time-sync.cmd" echo w32tm /resync /nowait`,
    `w32tm /config /manualpeerlist:"${list}" /syncfromflags:manual /update >nul`,
    'if errorlevel 1 goto :norights',
    `reg add "%W32%\\TimeProviders\\NtpClient" /v SpecialPollInterval /t REG_DWORD /d ${POLL_SECONDS} /f >nul`,
    "net stop w32time >nul 2>&1",
    "net start w32time >nul 2>&1",
    "w32tm /resync /nowait >nul 2>&1",
    'set "OLD="',
    'for %%D in (C D E) do if exist "%%D:\\GoldFlow\\time-sync-setup.bat" call :oldsync "%%D:\\GoldFlow\\time-sync-setup.bat"',
    `schtasks /delete /tn "${TASK}" /f >nul 2>&1`,
    `if not defined OLD schtasks /create /tn "${TASK}" /tr "%GF%\\time-sync.cmd" /sc minute /mo 30 /ru "System" >nul`,
    `echo 1. Time: from ${list}`,
    "rem --- 2. at logon: the clock page from the server",
    `reg add "%RUN%" /v "${RUN_VALUE}" /t REG_SZ /d "\\"%ProgramFiles%\\Internet Explorer\\iexplore.exe\\" -k ${start}" /f >nul`,
    `echo 2. At logon: ${start}`,
    "rem --- 3. GoldFlowKiosk.exe off at logon (its shortcuts are moved aside, not deleted)",
    'for /f "tokens=2*" %%a in (\'reg query "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Shell Folders" /v Startup 2^>nul ^| find "REG_SZ"\') do call :moveshortcuts "%%b"',
    'for /f "tokens=3*" %%a in (\'reg query "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Shell Folders" /v "Common Startup" 2^>nul ^| find "REG_SZ"\') do call :moveshortcuts "%%b"',
    "taskkill /im GoldFlowKiosk.exe /f >nul 2>&1",
    "if errorlevel 1 tskill GoldFlowKiosk >nul 2>&1",
    "echo 3. GoldFlowKiosk.exe no longer starts at logon",
    "echo.",
    'schtasks /query /fo list /v 2>nul | find /i "time-sync" >nul',
    `if not errorlevel 1 if not defined OLD echo NOTE: another scheduled task mentions time-sync. Open Scheduled Tasks and check it does not set another time server.`,
    "echo Done. The clock page opens now.",
    `start "" "%ProgramFiles%\\Internet Explorer\\iexplore.exe" -k ${start}`,
    "goto :eof",
    "",
    ":oldsync",
    'set "OLD=1"',
    'if not exist "%BK%\\time-sync-setup.bat" copy /y "%~1" "%BK%\\time-sync-setup.bat" >nul',
    '> "%BK%\\time-sync-setup.path" echo %~1',
    '> "%~1" echo @call "%GF%\\time-sync.cmd"',
    "goto :eof",
    "",
    ":moveshortcuts",
    'if not exist "%BK%\\startup" mkdir "%BK%\\startup"',
    'for %%F in ("%~1\\*GoldFlowKiosk*.lnk") do (',
    '  >> "%BK%\\startup\\from.txt" echo %%~fF',
    '  move /y "%%~fF" "%BK%\\startup\\" >nul',
    ")",
    "goto :eof",
    "",
    ":norights",
    "echo.",
    "echo FAILED: this needs a Windows user with administrator rights on this computer.",
    "echo Log on as an administrator and run this file again. Nothing was changed.",
    "pause",
    "goto :eof",
  ]);
}

/** puts back what setupCmd saved: the Windows Time values, the old time-sync-setup.bat, the logon value, the exe's shortcuts */
export function undoCmd({ id, server, port }) {
  if (!ID.test(id)) throw new Error("bad device id");
  if (!HOST.test(server)) throw new Error("bad server address");
  return crlf([
    "@echo off",
    `rem GOLD FLOW - undo the entrance computer setup (the setup is at http://${server}:${port}/setup/${id}.cmd).`,
    "rem Puts back what the setup saved in " + SETUP_DIR + "\\before. Nothing else is touched.",
    "setlocal",
    `set "GF=${SETUP_DIR}"`,
    'set "BK=%GF%\\before"',
    'set "RUN=HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run"',
    'if not exist "%BK%\\w32time.reg" goto :nothing',
    'reg import "%BK%\\w32time.reg" >nul 2>&1',
    'if errorlevel 1 regedit /s "%BK%\\w32time.reg"',
    "net stop w32time >nul 2>&1",
    "net start w32time >nul 2>&1",
    "w32tm /resync /nowait >nul 2>&1",
    'if exist "%BK%\\time-sync-setup.path" for /f "usebackq delims=" %%P in ("%BK%\\time-sync-setup.path") do copy /y "%BK%\\time-sync-setup.bat" "%%P" >nul',
    `schtasks /delete /tn "${TASK}" /f >nul 2>&1`,
    `reg delete "%RUN%" /v "${RUN_VALUE}" /f >nul 2>&1`,
    'if exist "%BK%\\startup\\from.txt" for /f "usebackq delims=" %%L in ("%BK%\\startup\\from.txt") do move /y "%BK%\\startup\\%%~nxL" "%%L" >nul',
    'ren "%BK%" "before-undone-%RANDOM%" >nul 2>&1',
    "echo Undone: the time settings, the logon page and the GoldFlowKiosk.exe shortcut are as they were before the setup.",
    "pause",
    "goto :eof",
    ":nothing",
    "echo Nothing to undo: the setup was not run on this computer (no " + SETUP_DIR + "\\before).",
    "pause",
  ]);
}
