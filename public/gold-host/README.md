# GOLD FLOW host: one program for every plant server

the owner, 30.11.2026: "תתקין תוכנה ב GOLD SERVER שמסוגלת בתוכנה אחת ליהיות הגיבויים + הוואטסאפ + DATABASE לתמונות ומידע נדרש + אם צריך CACHE", and "אני רוצה שתיהיה תוכנה אחת שמתאימה לכל SERVER ותענה על כל הצרכים שכתבתי - היא תיהיה גם התוכנה שמותקנת ב MAIN SERVER והיום חשבשבת". One installed program with one admin install, one SYSTEM task and one self-update, running modules. The server's **profile** decides which modules run (`PROFILES` in `host.mjs`; stage 1: `gold-server` = whatsapp, `main-server` = nothing yet). Spec and later stages, including moving today's MAIN SERVER agents: `docs/specs/gold-server-host.md`. Stage 1 does not touch Hashavshevet or MAIN SERVER.

| File | What |
|---|---|
| `host-agent.ps1` | the supervisor: one copy (mutex), restarts `host.mjs`, updates the whole folder |
| `host.mjs` | `MODULES` and `PROFILES`; runs each module of the server's profile in its own node process and restarts it alone |
| `version.mjs` | the one version of the folder |
| `whatsapp/` | module 1, below |
| `install-gold-host.ps1` / `.cmd` | the one-time install (`-Profile gold-server` by default) |

Stage 1 has one module. The site-assigned profile, backup, monitor, print agent, the Hashavshevet agents (each with the owner's own yes), files and cache come as later stages (separate PRs).

## Module 1: WhatsApp standby (the owner: "תתקין וואטסאפ במחשב GOLD-SERVER")

A second linked device on the bots' WhatsApp number, so the lunch automation keeps working when the bots' computer is down (on 29.11 the only worker was down for a day).

It is the same worker as on the bots' computer (`whatsapp/worker.mjs`, served from here; the bots' computer runs it as `scripts/meals-relay/worker.mjs`). Instead of `wa.py` it has its own WhatsApp connection (`whatsapp/whatsapp.mjs`, `@whiskeysockets/baileys`, a linked device, no browser).

## Who sends

- `bot-box` (the bots' computer) is the primary: it takes jobs whenever its WhatsApp works.
- `gold-server` is the standby: it calls the site every 20 s, but takes jobs only when no primary has worked (called with WhatsApp connected) for more than 5 minutes (`standbyMayTake`, `src/modules/meals/rules/relay-watch.ts`).
- A worker whose WhatsApp is not connected (waiting for the scan, unlinked) takes nothing and does not count as alive.
- A job is taken once: one `update … for update skip locked`, also when both workers ask at the same moment. A job that is not back within 10 minutes is handed out again with `verify`: the worker reads the chat first. Both are linked devices of one number, so a message sent by one shows in the other's chat as its own. A failure reported by a worker that no longer holds the job is ignored. Tests: `_test/db/meals-relay-standby.test.ts`.

## Install (once)

1. GOLD FLOW → ניהול → ארוחות → אוטומציה → "מפתח ל־GOLD-SERVER" (owner only). The key (`gfw_…`) is shown once; only its sha256 is kept.
2. On GOLD-SERVER, in PowerShell (a `.cmd` downloaded from the browser does not run there; this line does). It asks for administrator rights and for the key:

   ```powershell
   irm https://gold-mes.vercel.app/gold-host/install-gold-host.ps1 -OutFile $env:TEMP\install-gold-host.ps1; powershell -ExecutionPolicy Bypass -File $env:TEMP\install-gold-host.ps1
   ```

3. Back in ניהול → ארוחות → אוטומציה: "הצגת הקוד לסריקה", and on the phone of the bots' number: WhatsApp → Linked devices → Link a device. Open the screen on a computer, not on that phone.

What the install does: portable Node `v24.22.3` (checked by SHA-256) in `%ProgramData%\GoldFlowHost\node`; the files of this folder in `app`; the packages by `package-lock.json` (`npm ci --ignore-scripts`, registry only); `%ProgramData%\GoldFlowHost` for SYSTEM and administrators only; the scheduled task "GOLD FLOW Host" as SYSTEM, at startup and every 5 minutes (a second copy exits at once), with no time limit. Running it again keeps the WhatsApp link and the key.

## After the install

- **Updates by themselves.** Every answer of `/api/meals-relay/jobs` carries `latest` (`GOLD_HOST_VERSION`, `src/lib/mes/rules/gold-host.ts`). When it differs from `version.mjs`, the module exits with 3, the host stops the others and exits 3, and `host-agent.ps1` downloads every file here, checks they are one version, runs `npm ci` only when the lockfile changed, swaps the folder and starts again. So **merging a change here installs it on GOLD-SERVER within a minute of the deploy**: the owner's yes before the merge, the label `agent-approved`, and one version raised in all three places (`version.mjs`, `host-agent.ps1`, `GOLD_HOST_VERSION`; `scripts/gold-host/host.test.mjs` checks they match, `scripts/agent-gate.mjs` checks it was raised).
- **Restarts by itself.** `host.mjs` restarts a module 10 s after it exits (doubling to 5 minutes), without touching the others; the agent restarts the host the same way; the task restarts the agent within 5 minutes and at every boot.
- **Logs:** `%ProgramData%\GoldFlowHost\logs` (`host-<day>.log`, `meals-wa-<day>.log`, `agent-<day>.log`, 14 days). No token, QR or session key in them.
- **Session keys:** `%ProgramData%\GoldFlowHost\data\whatsapp\auth`, on this disk only. The site gets only the QR string while waiting for the scan, and clears it when connected.
- **Unlinked from the phone:** the worker wipes the old link and shows a new QR on the screen.

## Is it alive

- ניהול → ארוחות → אוטומציה: each worker, primary or standby, when it last worked, and its WhatsApp state.
- `/api/health`: `jobs.mealsRelay` (minutes since any worker worked) and `jobs.mealsWorkers` (each one).
- Mail to `MEALS_ALERT_EMAIL`: "all workers down" once per outage (as before), and a separate "worker X down, the other goes on" once per outage. ops-watch opens `job stale: Meals WhatsApp worker…` when all are silent and `meals worker down: <id>` for one.

## Rules

Never mark-read (no `readMessages`), never "online" (`markOnlineOnConnect: false`), so the phone keeps its notifications. A test job (`dryRun`) never reaches WhatsApp. Exactly one copy per computer (mutex + lock file).
