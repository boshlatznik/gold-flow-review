# GOLD FLOW attendance kiosk

The entrance display of the attendance system: a QR that changes every 15 seconds. A worker scans it with their own phone to clock in or out. Two offline displays, same code:

| | what | where it runs |
|---|---|---|
| `GoldFlowKiosk.exe` + `GoldFlowKiosk.exe.config` | a small always-on-top square in the bottom-left corner of the screen, on top of any application, never takes the keyboard focus | Windows XP SP3, 7, 8.1, 10 and 11, 32- and 64-bit: no installer, no admin, no network, nothing to install |
| `kiosk.html` | one self-contained page, full screen, plant name, clock, "scan to clock in" in he / en / th / hi | any browser, Internet Explorer 8 included |

Neither one talks to the network. They read the computer's clock and the secret of this entrance (from `kiosk.txt`, or from the page the site generated for it). The server checks the code, so **the clock of this computer must be right** (see below).

## The contract (fixed; the server implements the same)

- secret: 32 bytes, base64url in the config. step = `floor(unix_seconds / 15)`.
- code = HMAC-SHA256(secret, ASCII decimal string of step) -> first 4 bytes, big-endian uint32 -> `mod 100000000` -> 8 digits, zero padded.
- QR text = `<url>?k=<id>&t=<step>&c=<code>`.
- Golden vectors (secret bytes `00 01 02 ... 1f` = `AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8`): unix 1796745600 -> step 119783040 -> `61676527`; 1796745614 -> `61676527`; 1796745615 -> step 519000020 -> `74237817`; 1797000000 -> step 119800000 -> `47613178`.

## Install the exe on the XP computer

1. Get `GoldFlowKiosk.zip` from the site (the exe, its `.config` and an example `kiosk.txt`) and this entrance's `kiosk.txt` (the entrance's download). Unzip into one folder, put `kiosk.txt` beside them, for example `C:\GoldFlowKiosk\`. `kiosk.example.txt` shows the format: ASCII, one `key=value` per line (`id`, `secret`, `url`, `plant`, and optionally `size=220`, a number of pixels from 120 to 600).
2. Double-click `GoldFlowKiosk.exe`. The square appears in the bottom-left corner. No administrator rights are needed; it writes only `kiosk-pos.txt` (where you dragged it) next to itself.
3. To start it with the computer: right-click the exe -> Create Shortcut, and move the shortcut into `Start -> All Programs -> Startup` (for the user that logs in at the entrance).
4. Drag it with the left mouse button to move it. Right-click: **About** / **Exit** (Exit asks to confirm). A second copy does not start.

**Keep `GoldFlowKiosk.exe` and `GoldFlowKiosk.exe.config` side by side, with those names.** The exe is built for the CLR 2.0 (XP, 7, and any computer with .NET 3.5). Windows 10 and 11 do not have the CLR 2.0 until someone turns on ".NET Framework 3.5", and without the `.config` they show "install .NET Framework 3.5" instead of running it. The `.config` says: CLR 2.0 first, else the CLR 4 (always there on 10 and 11), so the same single exe runs everywhere. That is why the download is a zip. On XP, .NET 2.0 / 3.5 must be installed once (a newer .NET is not needed).

On a screen set to 125-200% the window is DPI aware (Vista and later), so the QR stays sharp; `size=` in `kiosk.txt` is in physical pixels. It stays inside the working area (never under the taskbar, whichever edge it is on) of some screen: after a monitor is unplugged, a resolution change, sleep and resume, or tablet mode, it moves back to its saved or default corner and re-asserts TopMost. If `kiosk.txt` is missing or wrong, the square shows a short red message instead of a QR, and picks up a fixed file at the next 15-second step with no restart.

### Windows 7, 10 and 11

- **SmartScreen "Windows protected your PC"** (the exe is unsigned): click **More info** -> **Run anyway**. Once per computer.
- **Mark of the Web** (the file came from the internet and stays blocked, or the zip was unzipped with the flag on every file): right-click the exe -> Properties -> tick **Unblock** -> OK. Unblock the zip before unzipping and all files are clean.
- **Windows 11 Smart App Control** blocks an unsigned exe with no "Run anyway" and no override. Then use `kiosk.html` in a browser instead (full screen, F11), or turn Smart App Control off (Settings -> Privacy & security -> Windows Security -> App & browser control -> Smart App Control; it cannot be turned back on without resetting Windows). That is the owner's call, per computer.
- **Start with the computer:** press Win+R, type `shell:startup`, Enter, and put a shortcut to the exe in that folder.
- No administrator rights are needed on any of them.

### What Windows XP says about an unsigned exe

The exe is not signed, so XP says so, once:

- Opened from a folder or a USB stick: nothing. Opened after downloading it with Internet Explorer: **Open File - Security Warning, "The publisher could not be verified. Are you sure you want to run this software?"**. Press **Run**. Untick "Always ask before opening this file" so it does not ask at every start.
- If the file stays blocked, right-click it -> Properties -> **Unblock**.
- Antivirus programs on old computers sometimes ask about a new exe; allow the folder.

## The clock

The code comes from the computer's clock (UTC, so the time zone does not matter). An offline XP computer drifts. If the site warns that this entrance's clock drifted, or workers' scans are refused as "expired", set the clock: double-click the clock in the taskbar -> Date and Time -> set the minutes and seconds to match a phone -> OK. Check it again once a month.

## kiosk.html

The site fills the block at the top of the page (`/*KIOSK_CONFIG*/ var KIOSK = {id:"",secret:"",url:"",plant:""}; /*END*/`) when it is downloaded for an entrance. Open it in the browser and press F11. It needs no network: the page loads nothing from anywhere. It is written in ES3 so Internet Explorer 8 runs it.

## For developers

- `src/` C# 2.0 syntax (the build enforces `-langversion:ISO-2`): `QrEncoder.cs` (own QR encoder: byte mode, error correction M, versions 1-10, up to 213 bytes), `KioskCode.cs` (config + code), `Program.cs` (the WinForms corner app; `WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW`, TopMost re-asserted every 5 s), `KioskTool.cs` (test helper, not shipped).
- `node attendance-kiosk/build.mjs [--publish]` compiles with Mono's `mcs` against the pinned .NET 2.0 reference assemblies (NuGet, checked by sha256), so the exe asks for the CLR 2.0 and nothing newer. `--publish` copies the exe, `GoldFlowKiosk.exe.config`, `kiosk.html`, `kiosk.example.txt`, a reproducible `GoldFlowKiosk.zip` and `manifest.json` (version, sha256 of the exe, config, zip and sources) into `public/attendance-kiosk/`; a test fails when the sources changed after the last publish.
- Tests: `npm ci --prefix attendance-kiosk --ignore-scripts` (+ `npx playwright install chromium` unless a Chromium is installed), then `node --test "attendance-kiosk/test/*.test.mjs"` (needs `mono-mcs`, `mono-runtime`, `unzip`). CI sets `GF_REQUIRE_MONO=1` and `GF_REQUIRE_BROWSER=1`, so nothing is skipped there. They check the golden vectors in C# and in the page, that the exe and the page draw the identical QR matrix, that jsQR decodes it to the exact URL for every QR version, that the page parses as ES3 (acorn) and references nothing outside itself, that `kiosk.html` also works in current Chromium (Playwright: the table QR decodes to the exact URL at four screen sizes, refreshes at the next step, makes no request), that the tool gives the golden codes with mono forced to the CLR 4, that the `.config` lists `v2.0.50727` then `v4.0`, and that the published files (exe, `.config`, zip, example, their sha256 in `manifest.json`) match the sources. Not covered: a real CLR 2.0 and a real Windows 10 / 11 loader (mono has neither), and the WinForms window.
- CI: the `attendance kiosk` job of `ci.yml` runs only when this folder changes.
- This folder is an agent folder for the gate (`scripts/agent-gate.mjs`): a change needs the owner's quoted yes in the PR body, the label `agent-approved` and a raised `version.json` (the version also in `src/Program.cs`).
- Not covered by a test: the WinForms window itself (focus, TopMost, drag) needs a Windows XP computer. Try it there, and on a Windows 10 / 11 computer without .NET 3.5, before the PR is approved.
