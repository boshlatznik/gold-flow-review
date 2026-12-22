# The plant host: one program for every plant server

**Owner's words (the owner, 30.11.2026):**
- "תתקין וואטסאפ במחשב GOLD-SERVER"
- "תתקין תוכנה ב GOLD SERVER שמסוגלת בתוכנה אחת ליהיות הגיבויים + הוואטסאפ + DATABASE לתמונות ומידע נדרש + אם צריך CACHE"
- "אני רוצה שתיהיה תוכנה אחת שמתאימה לכל SERVER ותענה על כל הצרכים שכתבתי - היא תיהיה גם התוכנה שמותקנת ב MAIN SERVER והיום חשבשבת"

**Status:** stage 1 (the generic host, plus the WhatsApp module on GOLD-SERVER) is in PR #268. Every other stage is a separate PR, specified here only.

**Hard rule:** nothing of Hashavshevet moves before its own stage and the owner's own yes. #268 does not touch MAIN SERVER, `public/hashavshevet/` or any Hashavshevet task, file or endpoint. A test checks this.

## 1. Why one program

Each plant computer today runs several separate pieces, each with its own install, its own task, its own update path and its own key:

| Piece | Server | Install path | Runs as / when | Self-update | Version | Key / reports |
|---|---|---|---|---|---|---|
| Hashavshevet import `hash-sync.ps1` | MAIN SERVER | `%ProgramData%\GoldFlow` (`hash-sync-setup.ps1`) | task "GOLD FLOW hash-sync", hourly | `run.ps1` downloads it from the site before **every** run | `$AgentVersion` 2026.11.25.3 | `nhs_…` in `hash-sync.json`; `/api/hash-sync/*` |
| Hashavshevet queries `hash-query.ps1` (read-only) | MAIN SERVER | `%ProgramData%\GoldFlow` (`install-hash-query.ps1`) | task at startup + every 5 min | replaces itself when `/api/hash-query/next` says `latest` | `$Version` 1.15.0 | the same `nhs_…`; config DPAPI `hash-query.json` |
| Hashavshevet backup `hash-backup.ps1` | MAIN SERVER | `%ProgramData%\GoldFlow` | task "GOLD FLOW hash-backup", hourly 07–20 + night | no | none | `nhs_…`; `/api/hash-sync/backup` |
| Hashavshevet backup copy `hash-backup-copy.ps1` | GOLD-SERVER | `%ProgramData%\GoldFlow` | task "GOLD FLOW hash-backup copy", nightly | no | none | reads MAIN SERVER's `C$` share |
| Print agent `netiv-print-agent.ps1` | GOLD-SERVER (pisga; fax) and any other print computer | `%LOCALAPPDATA%\NetivPrintAgent` (per user) | task "Netiv Print Agent" at logon | replaces itself on `hello` `latest` | `$Version` 1.6.1 | `npa_…`; `/api/print-agent/*` |
| GOLD FLOW backup copy `gold-flow-backup.ps1` | GOLD-SERVER | `%LOCALAPPDATA%\GoldFlowBackup` (per user) | task "GOLD FLOW Backup", 00:45 | no | none | GitHub token (DPAPI); reports through the **print agent's** key |
| Uptime monitor `gold-flow-monitor.ps1` | GOLD-SERVER | `%LOCALAPPDATA%\GoldFlowMonitor` | task "GOLD FLOW Monitor", every 2 min | no | none | ntfy topic |
| Supplier connector `GoldFlowConnector.exe` | **suppliers' computers**, not ours | `%LOCALAPPDATA%\GoldFlowConnector` | at logon | replaces itself | `$Version` 1.1.3 | enrolment code |

Problems that come from that:
- Per-user tasks stop when that user logs off or changes the password.
- One piece reports through another piece's key.
- There are five update paths, and three pieces never update.

The **host** is one program:
- the same install on every plant server;
- one SYSTEM task that starts at boot, and one self-update;
- one folder that only SYSTEM and administrators can read;
- modules, each in its own process. Which modules run is the server's **profile**.

The supplier connector stays as it is. It runs at suppliers, as a user program, on computers we don't administer.

## 2. The host (stage 1, PR #268)

```
%ProgramData%\GoldFlowHost\        SYSTEM + Administrators only (icacls by SID, no inheritance)
  node\                            portable Node v24.22.3, checked by SHA-256 at install
  app\                             public/gold-host/* from the site + node_modules (npm ci, registry only, no scripts)
    host-agent.ps1                 supervisor: mutex Global\GoldFlowHost, restarts host.mjs, updates the folder
    host.mjs                       MODULES + PROFILES; each module in its own node process, restarted alone
    version.mjs                    one version for the whole folder (1.2.0)
    whatsapp\                      module 1
  data\config.json                 { site, profile, computer, modules: { whatsapp: { enabled, token, workerId } } }
  data\<module>\                   each module's own data (whatsapp\auth = WhatsApp session keys)
  logs\                            host-, agent-, <module>-<day>.log, 14 days
Scheduled task "GOLD FLOW Host":   SYSTEM, at startup + every 5 min, IgnoreNew, no time limit
```

- **Profile.** The profile decides which modules a server may run (`PROFILES` in `host.mjs`). A module runs only when the profile lists it and it is configured and on.
  - Stage 1 profiles: `gold-server` = `[whatsapp]`, and `main-server` = `[]`. Installing the host on MAIN SERVER today runs nothing and changes nothing.
  - Stage 1 picks the profile at install (`-Profile`).
- **From stage 2 the site assigns the profile.**
  - The host gets its own key `gfh_…`, made in ניהול → שרתים (a new screen listing every server).
  - It calls `POST /api/gold-host/hello` every few minutes with `{ computer, version, profile, modules: { name: { state, version, lastOk } } }`.
  - The answer carries the profile chosen on the screen, the list of modules to run, `latest`, and each module's settings that aren't secrets.
  - Secrets (module keys) never travel in that answer. They are pasted once at install, or made on the screen and pasted on the server, and kept only in `data\`.
  - A new table `host_servers` holds this, in one additive migration.
- **Updates:** the site sends its version as `latest` (`GOLD_HOST_VERSION`). A module seeing a different version exits with 3, and the host stops every module and exits 3. The agent downloads every file and checks they are all one version. It runs `npm ci` only when the lockfile changed, swaps the folder and starts again. A merge to `public/gold-host/` therefore installs on every server within about a minute of the deploy. That is why the agent gate needs the owner's yes, the label `agent-approved`, and a raised version (`BUNDLES` in `scripts/agent-gate.mjs`).
  - From stage 2, `hello` carries `latest` for every server, so a server with no WhatsApp also updates.
- **A module's settings** reach it only through its environment: never on a command line, never in a log.

### Module 1: WhatsApp standby (done in #268, profile gold-server)

A second linked device on the bots' number.
- The standby takes jobs only when the bots' computer has not worked for more than 5 minutes.
- Each job is claimed once: one `update … for update skip locked`, plus `taken_by`.
- The pairing QR shows on ניהול → ארוחות → אוטומציה. The session keys stay only in `data\whatsapp\auth`.
- Migration 0319. Details are in `public/gold-host/README.md`.

## 2a. Disk on GOLD-SERVER (the owner answered question 1, 30.11: "בסדר")

- Everything that grows lives on **drive D:**, in `D:\GoldFlowHost\` (backups, the files mirror, exports, the cache): `data_dir` in `config.json`. Only the program, the keys and the logs stay under `%ProgramData%\GoldFlowHost` on C:. `D:\GoldFlowHost` gets the same ACL (SYSTEM + administrators only).
- **One cap for the whole host: 100 GB** on D: (`disk_cap_gb: 100`), shared by every module that stores data.
- **Backups: 7 days (the owner answered question 2, 30.11: "7 ימים מספיק").** The backup module keeps the newest 7 days of copies on D:.
  - It removes **only copies it made itself**: files under `D:\GoldFlowHost\backup` named by its own pattern, listed in its own `copies.json` with their sha256. It never touches the cloud backups (GitHub artifacts, Vercel Blob), the old `%LOCALAPPDATA%\GoldFlowBackup` folder, or any file it didn't write.
  - **The first prune runs only after a full new copy is verified:** downloaded whole, unzips, `manifest.json` present and its day matching, sha256 recorded. Every prune after that also needs that day's copy verified first, so there are always at least 7 good copies before an old one goes.
- **The oldest data is cleaned first.** Before any write, the host checks the total under `D:\GoldFlowHost`. Over the cap, it deletes the oldest items it created itself, oldest first across modules, until it is back under:
  - export days older than 7;
  - mirror files that are also inside a verified backup;
  - offline-copy days older than today (§8).
  The 7 days of backups are never deleted for space. If they alone pass the cap, the host stops writing and reports `error: disk`.
- **Free space guard:** the host also stops writing when free space on D: would drop below 10 GB, even under the cap, so the server itself never fills up.
- Each module reports its bytes, and the host reports the total and the free space on D:. They show on ניהול → שרתים, with a mail and an ops-watch alert above 90 % of the cap.
- Stage 1 (WhatsApp) stores only a few MB (the session and recent images, 3 days) and stays under `%ProgramData%`. The cap applies from stage 2, the first module that stores data.

## 3. Security, for every module

- **No inbound port.** Every module only calls out to the site over HTTPS. Nothing listens. The one exception is the offline page of stage 7 (§8): on the LAN only, behind the Windows firewall, with its own sign-in.
- **Keys stay on the server's disk only**, in `data\`, which only SYSTEM and administrators can read.
  - Each module keeps its own key (`gfw_…`, `nhs_…`, `npa_…`), plus the host's `gfh_…`. The site keeps only sha256 hashes and can revoke any key on the screen.
  - The DPAPI-per-user files of today are read once at cutover and rewritten under `data\<module>\`.
- **Nothing secret in the logs:** no token, no QR, no session key, no message text, no Hashavshevet rows.
- **Packages:** one pinned lockfile, registry plus sha512 only, `--ignore-scripts`. A test fails on any git or non-registry source.
- The host runs as SYSTEM, so `app\` must not be writable by users. The ACL covers it.

## 4. How an existing agent moves onto the host (zero downtime)

The same for every agent. One module at a time, never two at once.

1. **The module is a launcher, not a rewrite.**
   - For a PowerShell agent, the module runs the **same script file**, downloaded from the same URL as today, with the same arguments, the same config file and the same working folder.
   - It runs it on the schedule the old task used (hourly, every 5 minutes, at logon), as a child process with the same time limit.
   - The script is not changed. Its version line and its own self-update stay as they are.
2. **Side by side, watching only.**
   - The module is installed with `mode: "watch"`. It does not run the agent.
   - It reports whether the old task exists, when it last ran and its last result (`Get-ScheduledTask` / `Get-ScheduledTaskInfo`), and the agent's own log tail with secrets removed.
   - The screen shows "old task: running, module: ready".
3. **Cutover**, on a button in ניהול → שרתים:
   - the module sets `mode: "run"`, disables the old task (`Disable-ScheduledTask`, never `Unregister`), and starts running the script;
   - **a module never runs while the old task is enabled**: it checks before every run and skips if the task is on, so the two can never run together;
   - the site's heartbeat for that agent (`hash_sync.last_seen`, `print_agents.last_seen`) must keep moving within one normal interval, or the cutover is undone.
4. **Undo:** the same button sets `mode: "watch"` and enables the old task again. Nothing was deleted, so undo is immediate.
5. **Cleanup**, a later PR after two clean weeks: the installer removes the disabled task. The old folder stays, because the module still uses its files.

## 5. Stage 2: the site assigns profiles; the GOLD-SERVER backup copy moves in

- `host_servers`, `POST /api/gold-host/hello` and the `gfh_` key (§2), plus a ניהול → שרתים screen listing each server, its profile, its modules and their state.
- **Module `backup`** for `gold-flow-backup.ps1`: a launcher (§4), nightly 00:45 plus catch-up at start.
  - It reports with the host key to `POST /api/gold-host/backup` (the same `backup_copies` row), so it no longer depends on the print agent.
  - Its limits: it stores to `D:\GoldFlowHost\backup`, keeps 7 days (the owner, 30.11), prunes only its own verified copies (§2a), and is held to the host's 100 GB cap.
  - The GitHub token is read once from the old DPAPI file at cutover. That works because the cutover runs as the user who owns it, from the installer.
- **Module `monitor`** for `gold-flow-monitor.ps1`: a launcher, every 2 minutes.
- **Cost:** none new. GitHub artifact downloads already happen, and `hello` replaces calls that already happen.

## 6. Later stages for MAIN SERVER and the print agent (each needs the owner's own yes)

| Stage | Module | Server | What changes | What must not change |
|---|---|---|---|---|
| 3 | `print` | GOLD-SERVER first, then any print computer | the launcher runs `netiv-print-agent.ps1` as SYSTEM instead of at user logon | the script, its key and its self-update. Printing as SYSTEM must be checked on the fax queue "Lexmark Universal Fax" first, because a printer installed per user may not be visible to SYSTEM. If it isn't, the module runs the script in the logged-on user's session, as today. |
| 4 | `hash-query` (read-only) | MAIN SERVER | the launcher replaces the task from `install-hash-query.ps1` | **byte-for-byte**: the same `hash-query.ps1` from the same URL, with its own `$Version` self-update, the same `nhs_` key and DPAPI config, the same SQL, and the same `/api/hash-query/*` calls. No new query, no new write. |
| 5 | `hash-sync` (the import, the only Hashavshevet **writer**) | MAIN SERVER | the launcher replaces task "GOLD FLOW hash-sync" and `run.ps1` | **byte-for-byte**: the module downloads `hash-sync.ps1` before every run exactly as `run.ps1` does, and runs it with the same arguments, config, `gold-flow-import.bat`, interface folder `C:\hash\rep\goldflow` and dry folder. No change to what is sent to Hashavshevet, no new write path, the same hourly timing. |
| 5 | `hash-backup` + `hash-backup-copy` | MAIN SERVER / GOLD-SERVER | the launcher replaces their tasks | the same scripts, the same SQL service access, the same share read |

**Proving byte-for-byte for Hashavshevet** (the gate for stages 4 and 5):
- The module's only input is the agent file the site already serves.
- A test checks that the module passes the file to `powershell.exe -File` unchanged, compared by sha256 with `public/hashavshevet/<file>`.
- A test checks that the module's own code has no SQL, no Hashavshevet path and no `/api/hash-` call.
- During the side-by-side run, the script logs of the old task and of the module (watch mode records which file would run, with its sha256) are compared by the CTO before cutover.

## 7. GOLD-SERVER data: a local store for images and needed data (stage 6)

**Where the files are today:**
- Every image and scan is in **Vercel Blob** (private): delivery-note signatures and photos, supplier notes and invoices, paper receipts, materials, die layouts, AI photo references, agent quotes, driver and meals photos.
- Mail attachments are in `mail_files`, moving to Blob.
- The nightly backup copies all of Blob to GitHub for 5 days.

**Option A: serve the images from the plant server.**
- It needs an inbound port, or a relay through Vercel on every image a screen shows.
- It is slower and costs more invocations (Hobby ran out on 5.11).
- It stops working when the plant's internet is down. Office users outside the plant would lose images.
- **Not chosen.**

**Option B (chosen): the cloud stays the source of truth, and the host keeps a full local mirror.**
- **Module `files`:** every 15 minutes, in work hours, it asks for new Blob paths since its cursor (one indexed query, at most 500 per page). It downloads each once into `data\files\`.
- It writes nothing back, so it can never corrupt the cloud copy.
- **What it buys:** a second copy of every file with no 5-day limit, and a restore source if Blob is lost.
- **"Needed data":** a nightly read-only export (CSV/JSON, kept 7 days) of the plant's working tables, read through the `db-read` read-only path. No write path to production. What the plant needs during an outage is the offline copy (§8), which builds on this module.
- **Limits:** it stores to `D:\GoldFlowHost\files`, inside the host's 100 GB cap on D:. Over the cap, the oldest files that are also in a nightly backup are dropped first (§2a). It reports bytes, files, last sync and errors to ניהול → שרתים.
- **Cost:** each file leaves Blob once. The first sync is about one nightly backup's `files`, then only the new files each day. The list query adds a little Neon load in work hours only, so Neon can still sleep at night. The PR measures the real sizes before the module is turned on.

## 8. Stage 7: offline mode, as staged goals (the owner answered question 3, 30.11: "עדיף שהכל יוכל לעבוד")

Not built in stage 1. Each step is its own PR, decided after the one before it has run for a while.

Today every screen needs the site. When the plant's internet is down, screens, printing and scans stop. Browsers make this harder: the site is HTTPS, so a page from gold-mes.vercel.app cannot quietly switch to a plain-HTTP server on the LAN. Offline work therefore happens on **a separate offline page that the host serves on the LAN** (for example `http://gold-server:8787`). Workers open it from a bookmark when the line is down. It has its own sign-in: each worker's PIN, synced as a hash and never the site password.

### 7a. Read-only local copy: printing and viewing keep working

- **What:** every 5 minutes in work hours, the host pulls a snapshot of what the plant is working on:
  - today's open jobs, the station queues and the job cards;
  - today's delivery notes;
  - the labels and pallet signs of today's jobs, **already rendered by the site** as PDF/PNG.
  It writes them to `D:\GoldFlowHost\offline\<day>\`. The offline page shows them read-only.
- **Printing:** it sends those prepared files to the plant's network printers (port 9100 on the LAN, the same targets the print agent uses). No rendering logic is copied to the host, so a printed label is exactly what the site produced.
- **Cost:**
  - one snapshot endpoint, one indexed read every 5 minutes in work hours (rendering is cached per job version, so only changed jobs re-render);
  - a few MB a day on D:;
  - the offline page;
  - one inbound LAN port.
  Estimated as one medium PR.
- **Risks:**
  - The copy can be up to 5 minutes old, so a job changed at 10:58 and printed offline at 11:02 may print the old version. The page shows the snapshot time on every screen and every printout.
  - The LAN port is a new surface: read-only, LAN only, firewall-scoped to the plant subnet, PIN sign-in, no admin actions.
  - Printing as SYSTEM to a printer installed per user may not work, the same question as stage 3.

### 7b. Offline actions, queued and replayed exactly once

- **What:** on the offline page, workers do the floor actions that don't touch money or numbering: station scans, step start and finish, pallet counts and moves. Each action is stored on the host with a UUID made at the moment of the action, the worker, the time and what the worker saw (the snapshot version).
- **Replay:** when the line returns, the host sends them in order to the site's normal API with the UUID as an idempotency key. The site records each key once (a new `offline_actions` table, in one additive migration), so a replay that is cut off and retried never doubles an action.
- **Conflict rules:** the server is the only source of truth, and every replayed action is checked against the current state as if it were done now.
  - It applies if it is still valid: the step is not finished, the job is not cancelled, the pallet is not shipped.
  - If someone online already did the same thing (step already finished), it is marked "already done" and dropped.
  - Anything else (the job was cancelled, the quantity no longer fits) is **not applied**. It goes to a list for a manager, who decides by hand. Nothing is merged automatically.
  - Times are kept as the worker's own time and marked "recorded offline".
- **Cost:** high. Every action that may run offline needs an idempotent API path, a replay path, conflict tests and the manager's list. Estimated as two or three PRs, one family of actions at a time, scans first.
- **Risks:**
  - Two places act on the same job during the outage, for example the office online through a phone hotspot and the floor offline. The conflict list catches it, but someone must work through it.
  - The host's clock: actions keep the host time and the site logs the difference.
  - A long outage builds a long replay; it is sent in small batches and stops at the first error that isn't a conflict.

### 7c. Stays online-only, always

Anything that touches **Hashavshevet, document or job numbering, or money** is never done offline: delivery notes and their numbers, invoices, prices, purchase orders, new jobs or orders, customer cards, and anything sent to Hashavshevet. The offline page does not offer these at all; it says "דורש חיבור לאינטרנט". This keeps numbering single-sourced and keeps the Hashavshevet rules of §6 intact.

## 9. Rollout

| Stage | Needs the owner | Notes |
|---|---|---|
| 1 host + WhatsApp (#268) | migration 0319 on production; the merge; one install + QR on GOLD-SERVER | MAIN SERVER untouched |
| 2 profiles from the site + backup copy (7 days) + monitor | the merge. Installing the host on MAIN SERVER with the empty profile is approved (the owner, 30.11: "אפשר") | side by side, then cutover |
| 3 print agent | the merge; a test print on the fax at the printer | cutover per computer |
| 4 hash-query (read-only) | **the owner's own yes** | byte-for-byte, side by side |
| 5 hash-sync + hash backups | **the owner's own yes**, separately | the only writer; cutover on a quiet hour, undo ready |
| 6 files + export | — (disk answered: D:, 100 GB) | off until the sizes are known |
| 7a offline read-only copy + printing | opening a LAN port | after stage 6 |
| 7b offline actions, replayed once | its own yes after 7a has run; one migration | scans first, then step finishes |
| 7c | — | Hashavshevet, numbering and money stay online-only |

Each stage raises the host version, adds its module to `MODULES` and its profile, adds its own tests, and must leave the other modules running if it fails.

## 10. the owner's answers (30.11)

1. **Disk:** "בסדר": drive D:, up to 100 GB, oldest cleaned first (§2a).
2. **Backup:** "7 ימים מספיק": 7 days on GOLD-SERVER; the host prunes only its own verified copies (§2a).
3. **Without internet:** "עדיף שהכל יוכל לעבוד": offline mode as staged goals 7a–7c (§8); Hashavshevet, numbering and money stay online-only.
4. **MAIN SERVER:** "אפשר": the empty host (profile `main-server`) goes on MAIN SERVER in stage 2. Each Hashavshevet part moves later, one at a time, each with the owner's own yes (§6).

Still open for the owner: the yes for migration 0319 on production, the merge of #268 (an agent change), and later each stage's own yes as in §9.
