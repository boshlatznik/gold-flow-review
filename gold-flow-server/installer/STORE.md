# GOLD FLOW Server in the Microsoft Store: the package, its capabilities, the review, and the fallback

the owner 1.12.2026 (spec `docs/specs/gold-flow-server.md` §1): an MSIX package for the Microsoft Store, which signs it for free. No
certificate, no Inno Setup. **Nothing here has been submitted or published.** Submitting is a "sending outside" step and the owner's.

## What is in the package

| File | What |
|---|---|
| `GoldFlowServer.exe` | the C# host: the Windows service, the first-run setup, the status window, the CLI (`selftest`, `setup --silent`) |
| `runtime\node.exe` | the official Node build, signed by the OpenJS Foundation, kept as is (`build-msix.ps1` refuses another) |
| `app\core.mjs`, `app\modules\*.mjs`, `app\files.json` | the esbuild bundles; no `node_modules`, no install script |
| `Assets\*.png` | the tile images, drawn by `build-msix.ps1` |
| `AppxManifest.xml` | from `installer/AppxManifest.xml` |

No `.ps1`, `.cmd`, `.bat` or `.vbs` is packaged (the build refuses one). Nothing is written under the package folder (read-only in
MSIX): config, logs and secrets go to `%ProgramData%\GOLD FLOW Server\`, data to the data folder (D:, up to 100 GB).

## The restricted capabilities, and why each one

A restricted capability needs a written justification in Partner Center (Submission → "Submission options" → restricted capabilities),
and the Store review may refuse it or take longer. The package asks for three, and no more:

| Capability | Why we need it | The text for the submission |
|---|---|---|
| `runFullTrust` | it is a desktop (Win32) program: the C# host, WinForms windows, and the Node runtime it starts | "GOLD FLOW Server is a desktop program (.NET Framework 4.8) that runs a bundled Node.js runtime as a child process." |
| `packagedServices` | the Windows service `GoldFlowServer` (`desktop6:Service`), so the program runs without anyone logged on and restarts after a reboot or a crash | "The product is a server agent for a factory's production system: backup, print queue and site connection must run when no user is logged on. The service runs as LocalService (not LocalSystem), installs and uninstalls with the package." |
| `allowElevation` | the first-run setup asks UAC once: it sets the DACL of its two root folders, creates the machine device key (CNG) and restarts the service | "The first-run setup elevates once (UAC prompt) to set folder permissions, create a non-exportable machine key for device pairing and restart the product's own service." |

**Not asked:** `localSystemServices` (needed only for a LocalSystem service; ours is LocalService), `unvirtualizedResources`, any
`broadFileSystemAccess`. The updater service of §2 (LocalSystem) is **not** in this package: it would add `localSystemServices`, and
the Store itself updates the package's files. How our own JS updates (§7) fit a Store package is the updates stage's question (spec §1,
risk 3).

### The account (a change from spec §2)

MSIX packaged services run as `localSystem`, `localService` or `networkService` only: there is no virtual account
(`NT SERVICE\GoldFlowServer`). The service runs as **LocalService**, the least of the three. The root DACL grants LocalService
modify (no WRITE_DAC, no WRITE_OWNER); the device key's DACL grants it read. Other services that run as LocalService share that SID:
that is the cost of the package, stated here so the CTO can weigh it.

## What the Store review asks (beyond the capabilities)

- A Partner Center developer account (company), the **reserved product name**, and the package identity it gives: `Identity Name` and
  `Publisher` in the manifest must be the reserved ones (`build-msix.ps1 -Publisher "CN=…"`). The test builds use `CN=GOLD FLOW Test`.
- The version's fourth part is 0 (`0.2.0.0`); every submission a higher version.
- The **Windows App Certification Kit** passes on the package (run it before each submission).
- A **privacy policy URL** (the program connects to the internet) and support contact details.
- The store listing in Hebrew and English: description, at least one screenshot (the setup's roles page and the status window), the
  age rating questionnaire, the category (Business / Productivity).
- Notes for the certification team: how to test without a real plant. The self-test runs without pairing and says what is missing;
  a test pairing code can be made on the site for the reviewer, valid 15 minutes, shown to the team only through Partner Center's notes.
- **Policy 10.2.2 (no dynamic code that changes the described functionality):** our signed JS updates (§7) must stay within what the
  listing describes. To be stated in the submission notes; if the Store objects, the JS updates go through Store package updates.

## Two ways a server is updated (decided 2.12.2026, CTO; spec §7 "As built")

A Store package's folder is read-only and only the Store replaces it. Our own signed update (§7) cannot and does not touch it. So
each part of the program has exactly one way in:

| What | How it is updated | Trust | Who starts it |
|---|---|---|---|
| `GoldFlowServer.exe` (the service, setup, status window), `node.exe`, the manifest and the tile images | **the Store**, as a new package version; the Store checks it, signs it and installs it, and the packaged service restarts | the Store's signature | a Store submission: a release step for the owner, never automatic |
| the Node core and its modules (`core.mjs`, `modules/*.mjs`) | **our signed manifest**: staged by the service into `%ProgramData%\GOLD FLOW Server\versions\<v>\`, run on a 5-minute trial, rolled back by itself if unhealthy | the Ed25519 release key (`release/KEY.md`) | `server-release.yml`, by itself, after an approved merge (the owner 1.12) |

- **Why not everything through the manifest:** the exe and `node.exe` would have to be written somewhere a LocalService process can
  write and then run from there, outside the package: that is the unsigned-binary path the Store package exists to avoid, and the
  Store's policy treats replacing the packaged program from outside as changing its described functionality.
- **Why not everything through the Store:** every JS fix would wait for a manual submission and the Store's review, which breaks
  "אם הוא בדוק העדכון יעודכן" and the critical path (all servers at once, minutes, health gate, rollback).
- **How they fit:** each manifest names `minHost`, the oldest exe it runs on. A server whose exe is older refuses that release (logged,
  red in the self-test) until the Store brings the new exe; then it takes it. A JS release never needs an exe change unless it says so.
  The package also carries its own copy of the core (`app\`): the service falls back to it when no release verifies.
- **Policy 10.2.2:** the manifest updates only the JS the listing describes, signed by us, checked file by file. Said in the submission
  notes. If the Store objects, the JS goes through Store package updates only and the manifest path stays for sideloaded installs.

## Until the Store listing: the download on the site (the owner 2.12.2026)

"שים את התוכנה להורדה שתהיה באתר, בכניסה לאתר, במקום שניתן לראות." Until the package is in the Store, `server-release.yml` builds a
second package beside each release (publisher `CN=GOLD FLOW Server`), signs it with a certificate made in that run (code signing only,
not a CA, non-exportable key, timestamped) and **deletes the private key in the same step**: the certificate vouches for that release's
package only, and nothing can be signed with it again. `GoldFlowServer.msix` and the public `GoldFlowServer.cer` go to
`server-releases/<version>/` beside the manifest, never overwritten. The manifest does not list them: servers never fetch them.

The owner and the administration manager open «הורדות» from the first screen (`/downloads`, `src/components/downloads.tsx`); its GOLD FLOW Server entry shows
the version, both files, and three steps. Windows installs a package only from a trusted publisher, so an admin trusts the `.cer` once
per computer: `Import-Certificate … -CertStoreLocation Cert:\LocalMachine\TrustedPeople` (never Root). Each release has its own
certificate, so a newer download needs its own trust step; the running program keeps updating its Node core by itself (§7).

Once the Store listing exists, the Store signs the package with the Partner Center publisher, which differs from `CN=GOLD FLOW Server`:
the sideloaded package and the Store one are different packages, so a server moves by uninstalling one and installing the other
(the data in `%ProgramData%` and the data folder stays).

## If the packaged service is refused

Then the Store package cannot run a service, and a server program without a service does not do the job (a `StartupTask` runs only
while someone is logged on). The options, cheapest first; **the choice is the owner's** (options 2 and 3 cost money or change §8):

1. **Sideload the same MSIX, outside the Store**, for our own computers (GOLD-SERVER, MAIN SERVER): the package is signed with our own
   certificate and that certificate is trusted on each computer once, by an administrator. Free; the service stays; but it does not
   scale to customers or suppliers, who would each have to trust our certificate.
2. **List an MSI/EXE in the Store** (the Store accepts Win32 installers that we host). The Store does **not** re-sign an EXE/MSI, so it
   needs our own code-signing certificate: a payment, which the owner declined in §13 q2.
3. **An unsigned installer outside the Store** (the Inno Setup plan of the spec's history). SmartScreen and Smart App Control warn or
   block (§8, §13 new q1).

The package and the setup are built so that any of these keeps the same exe, the same first-run setup and the same self-test: only the
way the service is registered changes.

## How CI tests it (`.github/workflows/ci.yml`, job `server-install`)

Only when `gold-flow-server/` changes. On a throwaway Windows runner: build the bundles and the host, `build-msix.ps1`, sign a copy with a
throwaway self-signed certificate (created, trusted and removed in the same job; never kept), `Add-AppxPackage` silently, check the
packaged service, run `setup --silent` against `test/mock-site.mjs` on 127.0.0.1 (the real site is never reached), check the self-test
in Hebrew and English, check that the package folder is untouched and that the two roots carry the SDDL DACL, then `Remove-AppxPackage`
and check that the package, the service, the files and the processes are gone. What stays after an uninstall, by design: the config,
logs and data folders, the machine device key, and the Event Log source name. The site keeps the computer until "נתק שרת".
