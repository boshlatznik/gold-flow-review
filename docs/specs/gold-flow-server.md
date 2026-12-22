# GOLD FLOW Server: one program that does everything

**Owner's vision (the owner, 1.12.2026):** one program, installed on any server. It handles backup, cache, printing, finding and connecting to the ERP (Hashavshevet first), finding printers, storing data from the site, "and all the external needs of the site in one program". Future customers install it themselves with a wizard, "with no problems and no thinking". It must look professional and get past the computer's security (SmartScreen, antivirus).

**Owner's answers to the first version's questions (the owner, 1.12.2026, in the CTO's chat), the short version:**
- "התוכנה צריכה גם להתחבר לחשבשבת! היא אמורה לעשות הכל ב-1, גם להיות התוכנה לספק חיצוני שמדפיס בעצמו את השילוט / מדבקות אם יש / תעודות! תוכנה אחת עושה הכל" and "לא, התוכנה תחליף הכל". The program **replaces** every agent on the plant's computers (§10) and is also the program an external supplier installs (§5a).
- "תוותר" on code signing, and "אצל כולם כך יהיה": unsigned everywhere (§8).
- "אם הוא בדוק העדכון יעודכן": a release that passed CI and the install test goes out by itself (§7).
- "תלוי כמה הוא חשוב": each release has an urgency (§7).
- "אתה תתקין בכל מחשב / סרוור את מה שנדרש עבורו": the wizard asks what this computer does (§1).

All the decisions are in §13.

**Status:** stage 1 (the skeleton in `gold-flow-server/`, 1.12.2026) is built; the installer (an MSIX package for the Store, its first-run setup, status window, WhatsApp QR and tray icon, #333, 2.12.2026) is merged, never submitted; updates (the signed manifest, `server-release.yml`, the health gate, rollback, pin, 2.12.2026) are built and wait for the owner's yes and his release key. Nothing is installed, published or fetched by a server yet. The site side of pairing (§3: codes, keys, tokens, hello, commands, events, releases, ניהול → שרתים) is built with migration 0324; the supplier scope check exists but `/api/print-agent/*` does not take a server token yet. Every other stage in §12 is its own PR, and the stages that need the owner are marked.

**What it builds on:** `docs/specs/gold-server-host.md` (the plant host, 1.2.3, on GOLD-SERVER today) and `public/gold-host/`. That spec's decisions still hold where this one doesn't replace them: D: up to 100 GB, 7 days of backups, files mirror option B, offline 7a/7b/7c, and Hashavshevet one part at a time. This file turns the host into a **product**: an installer with a roles page, Windows services, pairing by code, signed updates, and in the end the only GOLD FLOW program on any computer.

---

## תקציר להבעלים (עברית)

**מה בונים:** תוכנה אחת בשם **GOLD FLOW Server**. מתקינים אותה בכל מחשב או שרת: אצלנו, אצל לקוחות עתידיים ואצל ספקים חיצוניים. התקנה רגילה של Windows: קובץ אחד, אשף בעברית או באנגלית.

**עדכון 2.12:** ההתקנה היא חבילת MSIX דרך Microsoft Store, שחותמת אותה בחינם (בלי "Windows protected your PC"). השירות רץ בחשבון Windows מוגבל (LocalService). את התוכנה עצמה מעדכן ה־Store; את הקוד של המודולים מעדכנת התוכנה לבד, רק כשהוא חתום במפתח שלך (§7). סעיף §8 ("בלי חתימה") נשאר כגיבוי אם ה־Store יסרב.

**תוכנה אחת מחליפה הכל:** סוכן ההדפסה, הסקריפטים של חשבשבת (`run.ps1` / `hash-sync.ps1`, `hash-query.ps1`, `hash-backup`), תוכנית החיבור לספקים והתוכנה הנוכחית ב־GOLD-SERVER (1.2.3). כל אחד מהם עובר בנפרד, ורק אחרי שהחלק החדש עובד, הישן נכבה (לא נמחק). המחיקה בסוף מחכה ל"כן" שלך.

**האשף שואל מה המחשב הזה עושה:** דף "תפקידים" עם תיבות סימון: שרת ראשי (גיבוי, מטמון, עותק נתונים), תחנת הדפסה, מחבר חשבשבת, WhatsApp, הדפסה אצל ספק חיצוני. ליד כל אחד שורה אחת פשוטה ומה הוא צריך. האתר רק מציע מה לסמן. חיפוש מדפסות רץ רק אם סימנו תפקיד של הדפסה.

**ספק חיצוני:** הספק מתקין את אותה תוכנה, מתחבר לחשבון הספק שלו באתר, ומדפיס אצלו שילוט, מדבקות (אם יש) ותעודות משלוח לעבודות שנותבו אליו, במדפסות שלו. הוא רואה רק את העבודות שלו.

**איך מחברים לאתר:** באתר, ניהול ← שרתים ← "הוספת שרת" (ואצל ספק: מהמסך שלו באתר), מופיע קוד של 8 תווים לרבע שעה. מקלידים אותו באשף וזהו. אין מפתח להדביק. אפשר לנתק מחשב מהאתר בלחיצה.

**איך היא רצה:** כשירות Windows אמיתי, לא כמשימה מתוזמנת. היא קמה לבד אחרי נפילה ואחרי הפעלה מחדש, ורצה בחשבון מוגבל ולא כמנהל. רק חלק חשבשבת רץ בחשבון Windows נפרד, שנבחר באשף, כי רק לו מותר לגשת לחשבשבת.

**בלי חתימת קוד (ההחלטה שלך):** בלי תשלום ובלי תעודה, אצל כולם. בפעם הראשונה Windows מציג "Windows protected your PC": לוחצים "מידע נוסף" ואז "הפעל בכל זאת". מדריך ההתקנה מראה את זה בתמונות, בעברית ובאנגלית. עדכונים לא מציגים את ההודעה. כדי שאנטי־וירוס לא יחשוד: בלי כיווץ ובלי הסתרת קוד, שמות קבצים קבועים, פרטי היצרן בקובץ, כל גרסה נשלחת לבדיקה של Microsoft Defender, והתוכנה אף פעם לא מורידה ומריצה סקריפט.

**עדכונים:**
- עדכון נכנס רק אם הוא חתום במפתח שלנו (Ed25519). זו ההגנה היחידה על העדכון, כי אין חתימת קוד.
- אין לחיצה שלך ב־GitHub לכל גרסה: גרסה שעברה CI ואת בדיקת ההתקנה יוצאת לבד.
- החוק הקיים נשאר: שינוי בתוכנה צריך את ה"כן" שלך על ה־PR לפני המיזוג, תווית `agent-approved` והעלאת גרסה. אחרי המיזוג השחרור אוטומטי.
- **דחיפות:** עדכון קריטי (אבטחה, הדפסה שבורה, סנכרון שבור) נכנס לכל המחשבים בבת אחת. עדכון רגיל נכנס קודם ל־GOLD-SERVER, ולכל השאר אחרי 24 שעות תקינות. בשניהם: אם משהו נשבר, המחשב חוזר לבד לגרסה הקודמת.

**חשבשבת:**
- התוכנה תתחבר לחשבשבת ותחליף את הסקריפטים, **חלק אחרי חלק: זיהוי, שאילתות, גיבוי, הקליטה שכותבת**.
- **כל חלק של חשבשבת הוא שלב נפרד, והמיזוג שלו מחכה ל"כן" שלך. זה חוק ולא משתנה.** הקליטה שכותבת מחכה ל"כן" נפרד, פעמיים: פעם להרצה במקביל ופעם למעבר.
- לפני כל מעבר יש תקופת "במקביל": הסקריפט הישן והחלק החדש מחשבים אותו דבר על נתונים אמיתיים, **ורק הישן כותב**. רק כשהתוצאות זהות לאורך זמן, החדש מחליף את הישן.
- כתיבה לחשבשבת, מספור וכסף תמיד רק אונליין.

**הסדר:**
1. GOLD-SERVER מקבל את התוכנה ראשון, בלי חשבשבת.
2. WhatsApp עובר מ־1.2.3 בלי הפסקה.
3. ההדפסה עוברת, מדפסת אחרי מדפסת.
4. MAIN SERVER מקבל את התוכנה עם שרת ראשי והדפסה. מחבר חשבשבת מופיע באשף, אבל כבוי עד שהשלבים שלו עולים (שלב 11).
5. ספקים חיצוניים עוברים מתוכנית החיבור, ספק אחרי ספק.
6. חשבשבת עוברת אחרונה, חלק אחרי חלק.

**השאלות החדשות אליך** (3, כן/לא) בסוף, ב־§13.

---

## 1. Packaging: one installer, a roles page

### Superseded (the owner 1.12): MSIX via the Microsoft Store

**MSIX via the Store (the owner 1.12): Store-signed, free; services via the MSIX packaged-service extension; the wizard/roles become the app's first-run setup.**
- A company account in the Store is free since May 2026, and the Store signs MSIX packages for free. A Store-signed MSIX also passes Smart App Control. An EXE or MSI submitted to the Store is **not** re-signed, so the package must be MSIX. **Inno Setup is out**; the Inno decision below stays only as history; its wizard pages and roles page carry over to the first-run setup.
- No code-signing certificate is bought (§8); the Store signs the package. Our own updates of the JS stay trusted by the Ed25519-signed manifest (§7).
- The two services (§2) are declared with the MSIX packaged-service extension (`desktop6:Service`).
- The wizard pages and the roles (main server, printing station, Hashavshevet connector, WhatsApp worker, external supplier printing) become the app's first-run setup.
- The host stays MSIX-compatible from stage 2 on: nothing is written under its install folder (read-only in a package); config, logs, data and secrets live under `%ProgramData%\GOLD FLOW Server\` and the data drive.

**Risks to verify in the installer stage (stage 3), before anything else is built on it:**
1. A packaged service needs the restricted capability `packagedServices` (and `localSystemServices` for a LocalSystem service such as the updater). Restricted capabilities need justification and pass Store review, which may refuse them or take time.
2. A second Windows account for the ERP module: the Hashavshevet connector may need to run under its own account. Check whether a packaged service can run under a chosen account, or whether that module needs another way to start (the supervisor already lets a module bring its own launcher).
3. How the automatic self-update (§7, stage 4) fits a Store-installed package: the JS under `%ProgramData%` versus the package's own files, which only the Store updates.

### The installer as built (2.12.2026, `gold-flow-server/installer/`, `host/src/Setup/`, `host/src/Ui/`)

- **The package:** `AppxManifest.xml` with one packaged service, `GoldFlowServer`, `StartAccount="localService"`, automatic, and three
  restricted capabilities: `runFullTrust`, `packagedServices`, `allowElevation`. `build-msix.ps1` packs it with makeappx and signs
  nothing. `installer/STORE.md` has the justification text for each capability, what the Store review asks, and the fallback.
- **Risk 1 (restricted capabilities):** no LocalSystem service is packaged, so `localSystemServices` is not asked. The updater service
  (LocalSystem, §2) is left out of the package until the updates stage settles risk 3. If `packagedServices` is refused, STORE.md lists
  the options (sideload for our own computers; a signed MSI/EXE in the Store = a certificate, the owner's call; unsigned outside the Store).
- **The account (changes §2, accepted by the CTO 2.12):** MSIX has no virtual account. The service runs as **LocalService**; the root
  DACL grants it modify (no WRITE_DAC/WRITE_OWNER) and the device key grants it read.
- **Accepted by the CTO 2.12, with the two above:** the pairing page comes before the roles page, and the updater service is left
  out of the package (the service applies JS releases itself, §7 "As built").
- **First-run setup:** language → pairing code → roles → data folder → apply + self-test. The code comes before the roles because its
  kind fixes which roles are offered and its profile pre-ticks them. The roles page is `host/src/roles.json` (the site's ids and
  modules, held equal to `src/lib/mes/rules/gold-server.ts` by a test). Hashavshevet is shown, with its line and needs, and cannot be
  ticked in this version. `setup --silent` is the same for IT.
- **Files:** nothing is written under the package folder (ConfigFile refuses it; a test). One protected SDDL DACL on each root
  (`%ProgramData%\GOLD FLOW Server`, the data folder), set once, children inherit; no icacls, no tree walk (a test).
- **Uninstall** is Windows' own (Settings → Apps): the package and its service go; config, logs, data, the device key and the Event Log
  source name stay, and the status window says so.
- **CI:** the `server-host` Windows job builds the MSIX, signs a copy with a throwaway certificate, installs it silently, runs the setup
  against `test/mock-site.mjs` on 127.0.0.1, checks the self-test in Hebrew and English, and uninstalls it cleanly.

### History, superseded by the MSIX package (the owner 1.12): one `.exe` built with Inno Setup 6

*Kept only as the record of the first plan. What is built is the MSIX package above ("The installer as built"); its first-run setup
carries the wizard pages and the roles page below.*

- **Hebrew wizard that really reads right-to-left.** Inno Setup has a Hebrew translation with `RightToLeft=yes`, and the wizard is mirrored. The standard WiX/MSI dialogs have no real RTL; we would have to hand-build an MSI UI, or a Burn bundle with a custom WPF front end.
- **Custom pages are easy.** Inno's Pascal script adds the pages the wizard needs: the pairing code, the roles, the data drive, each role's settings, and the self-test.
- **One file.** `GoldFlowServerSetup-<version>.exe`. A customer or a supplier downloads one thing. It is **unsigned** (§8).
- **IT can still deploy it silently:** `GoldFlowServerSetup.exe /VERYSILENT /PAIRCODE=XXXX-XXXX /ROLES=main,print /DATADIR=D:\GoldFlowServer`.
- **Why not MSI:** MSI's real advantages are GPO/Intune deployment and transactional repair. Our customers are small plants where an owner or an IT person runs a wizard. Our own updates don't go through the installer (§7), so MSI's patching model buys nothing. If a customer's IT ever requires an MSI, we wrap the same payload in a WiX MSI with a basic English UI. That is a later stage, not part of this plan.
- **Wizard languages:** Hebrew and English. The language is picked on the first page and defaults to the Windows display language. The other screens of the program (status window, logs) follow the same choice. Thai and Hindi are not needed: these are admin screens, not worker screens (SKILL.md §1).

### Wizard pages

1. Language, then the licence and a short privacy text.
2. Pairing code (§3). The wizard checks the code online, and shows the plant name (or the supplier's name, for a supplier code) and the suggested profile before going on.
3. **Roles: "מה המחשב הזה עושה?"** (below).
4. Data folder, only if a ticked role keeps data (main server, printing cache, offline). The default is the largest non-system fixed drive, `D:\GoldFlowServer`, with free space shown. The program files go to `C:\Program Files\GOLD FLOW Server`.
5. One settings page per ticked role, and only for the ticked roles: the printer search choice (printing roles), the Windows account and the Hashavshevet checks (Hashavshevet connector), the WhatsApp move or QR (WhatsApp).
6. Installing, then the self-test (§6), then Finish, with "open status" ticked.

**QA of the wizard (the owner 14.12.2026, 0.22.0: "תבצע QA על האשף כולל כל הודעות השגיאה", and fix the instructions when something is wrong):**
- Running the setup again ("שינוי תפקידים", and every "run the setup again" a fix names) keeps the saved connection: `SetupRun.SavedPair` from `server.json` while the device key is still on the computer. No new code, no new device key, no second server row on the site. A new code only re-connects (after "נתק שרת", or to another plant).
- The Hashavshevet page checks the existing account against Windows on "Next" (`ErpAccount.CheckOnMachine`: the name resolves, then a network logon with the password; not found / wrong password / disabled / locked / expired each say what to do). `setup --silent` checks the same before the code is used. "Back" works after the apply too, and going back re-applies.
- Every refusal says what is wrong and what to do; a site page is a link (`{0}` = `<site>/manage?tab=servers` or `<site>/downloads`), never a menu path. A stopped apply says why in words (`SetupRun.ApplyFailed`) and where the log is. The setup's texts name no person and no customer (they ship to customers). The classic install's "Remove" copies its own uninstall line (it has no entry in Windows' Apps); the program never starts PowerShell.

### The roles page (the owner 1.12: "אתה תתקין בכל מחשב / סרוור את מה שנדרש עבורו")

The installer ticks what this computer does. Each role is one checkbox, one plain line, and its requirements. A requirement that this computer doesn't meet is shown in red under the role with the reason, and the role can't be ticked until it is met (for example "חשבשבת לא נמצאה במחשב הזה").

| Role (he / en) | The one line on the page | Modules it turns on | Requirements shown |
|---|---|---|---|
| **שרת ראשי** / Main server | "גיבוי לילי של האתר, מטמון ועותק של הקבצים והנתונים" | `backup`, `monitor`, `cache`, `files` | a fixed drive with at least 110 GB free (100 GB cap + 10 GB guard), the read-only GitHub token of the backup copy |
| **תחנת הדפסה** / Printing station | "מדפיס שלטים, מדבקות ותעודות מהאתר במדפסות של המחשב הזה" | `print`, `printers`, `cache` (print share) | at least one printer installed for the whole computer, or one on the network (the search is offered under this role) |
| **מחבר חשבשבת** / Hashavshevet connector | "מחבר את האתר לחשבשבת: שאילתות, גיבוי וקליטת תעודות" | `erp-hashavshevet` (only the parts compiled into this version, §10) | Hashavshevet installed on this computer, its SQL instance running, a Windows account with access (§2), the site's `nhs_` key or the old config to take it from |
| **WhatsApp** | "מכשיר מקושר לגיבוי של בוט הארוחות" | `whatsapp` | a phone to scan the QR once, or the 1.2.3 folder to move |
| **הדפסה אצל ספק חיצוני** / External supplier printing | "מדפיס אצל הספק את השילוט, המדבקות והתעודות של העבודות שנותבו אליו" | `supplier-print`, `printers`, `cache` (print share) | a supplier pairing code (§3); at least one printer for the whole computer |
| **מצב לא מקוון** / Offline (later, stage 18+) | "עותק לקריאה בלבד ברשת המקומית כשאין אינטרנט" | `offline` | the main server role; opening a LAN port (§9) |

**Rules of the page:**
- **The site's profile only suggests.** The profile chosen when the code was made (`gold-server`, `main-server`, `print-only`, `customer-default`, `external-supplier`) pre-ticks the roles. The installer can untick or tick any role this computer meets the requirements for.
- **What the pairing kind fixes, not the profile:** a supplier code offers only "הדפסה אצל ספק חיצוני". A plant code never offers it. This is checked again by the site at every token (§3), not only in the wizard.
- **Printer search runs only if a printing role is ticked.** Without one, the program never looks for printers, local or on the network. Under a printing role, "לחפש מדפסות גם ברשת" is a separate checkbox, unticked by default (§4).
- **Changing roles later:** run the installer again ("שינוי"), or the status window's "שינוי תפקידים" (elevated). The site shows the roles and can turn a role off, but cannot turn on a role the installer didn't tick.
- A role is only a group of modules. The site and the program store the module list; the role names are labels.

### Decision: embedded Node runtime plus our own small service host (not a Node single-executable)

The layout as built (MSIX, 2.12.2026). The package folder is Windows' own and read-only; nothing of ours is written there.

```
C:\Program Files\WindowsApps\GoldFlow.Server_<v>_x64__<id>\   the MSIX package: read-only, replaced only by the Store (installer/STORE.md)
  GoldFlowServer.exe          ours: the Windows service (packaged, LocalService) + first-run setup + status window + tray + CLI (C#, .NET 4.8)
  runtime\node.exe            official Node LTS build, Authenticode-signed by the OpenJS Foundation (kept as is)
  app\core.mjs, app\modules\<name>.mjs, app\files.json   the package's own core: what runs until a signed release verifies (§7)
  Assets\, resources.pri, AppxManifest.xml
  (GoldFlowErp.exe            the Hashavshevet service host: stage 13, its packaging decided then, §2)
%ProgramData%\GOLD FLOW Server\                one protected SDDL DACL on this root only: SYSTEM, Administrators full, LocalService modify
  config\                     core.json, setup.json, server.json, host.json, current.json; written without BOM (§11)
  versions\<v>\               signed releases of the Node core: manifest.json, manifest.sig, app\ (the active one and the one before, §7)
  secrets\                    DPAPI blobs (§3)
  erp\                        the Hashavshevet service's own folder (stage 13, §2)
  logs\                       (§6)
D:\GoldFlowServer\            data (cap 100 GB, §5): backup\ files\ cache\ offline\ exports\; the same root DACL
```

**Why not Node SEA (single executable):**
- SEA re-stamps `node.exe`, so every code change ships about 90 MB again.
- Native addons cannot be embedded.
- The real OpenJS signature is lost. Without a signature of our own, that signature on the largest file matters even more (§8).

With the runtime kept apart, an update of our code is a few MB of JS covered by the signed manifest. The runtime is updated only when a Node LTS security release comes out.

**Why a C# host at all:** Node cannot be a real Windows service by itself. The usual wrappers (WinSW, nssm) come unsigned or signed by someone else, and some antivirus tools flag them. The C# host:
- is about 300 lines, plain, with full publisher metadata in its version resource (§8);
- uses `ServiceBase` and a Job Object, so the Node children die with the service;
- carries the parts that need Windows APIs: WMI for printers, the registry, the Event Log, ACLs, the named pipe and the status window.

.NET Framework 4.8 is built into Windows 10 1903+, Windows 11 and Server 2019+. On Server 2016 the installer checks for it and stops with a clear message instead of installing it silently.

**Why esbuild bundles instead of `node_modules`:**
- There is no `npm ci` on the customer's server, so the registry is never reached at runtime.
- No install scripts run, ever.
- One file per module is easy to hash and put in the manifest.
- The bundles are **not minified past esbuild's defaults and never obfuscated** (§8).

Baileys (WhatsApp) is pure JS and bundles. A dependency that needs a native addon is refused by a build test. The Hashavshevet SQL reads use a pure-JS TDS driver (`tedious`), with Windows integrated login through the ERP service's account (§2).

**Where the source lives:** a new top-level folder `gold-flow-server/`, because `server/` is already Nitro's. It has `host/` (C#), `app/` (TS/JS), `installer/` (Inno script) and `test/`.

---

## 2. Windows services, least privilege

### Decision: one service, a second only with the Hashavshevet role (as built 2.12, accepted by the CTO)

| Service | Account | Does | Start | Recovery |
|---|---|---|---|---|
| **GoldFlowServer** ("GOLD FLOW Server") | **LocalService** (an MSIX packaged service, `desktop6:Service`: MSIX has no virtual account; not an administrator) | every module except Hashavshevet, the status pipe, the reports to the site, and applying signed releases of the Node core (§7) | Automatic | restart after 10 s, 30 s, 60 s; failure count resets after 1 day; event 7031 logged |
| ~~GoldFlowUpdater~~ | — | **not built.** The service applies JS releases itself in its own data folder (§7 "As built"); the Store updates the package. The verbs below that need more than LocalService (`old-task`, `firewall-rule`, `grant-printer-access`) are decided in their own stages: each one by an elevated step of the status window (UAC) or a packaged LocalSystem service with `localSystemServices`, whichever Store review accepts | — | — |
| **GoldFlowErp** ("GOLD FLOW Hashavshevet") | **a dedicated Windows account, set in the wizard** (below) | only `erp-hashavshevet` | Automatic (Delayed Start), only if the role is ticked | same as above |

**The privileged verbs (planned for the updater; each comes with its own stage, as above):**
- ~~`apply-update`~~, ~~`rollback`~~: done by the service itself, without privilege (§7 "As built").
- **`old-task enable|disable|start <name>`:** only for task names on a list compiled into the updater (`GOLD FLOW Host`, `Netiv Print Agent`, `GOLD FLOW Backup`, `GOLD FLOW Monitor`, the supplier connector's Run entry; each Hashavshevet task is added only in its own stage, §10). Nothing is ever deleted (`Unregister` is not on the list).
- **`firewall-rule offline-page on|off`:** stage 18 only (§9).
- **`grant-printer-access`:** the one ACL fix the print stage may need (§4).

There is no "run this command" verb. A verb outside the list is refused and logged. This is what keeps "what the site can make the server do" bounded (§9).

**Why not run as SYSTEM, the way 1.2.3 does:** a bug or a bad update would then own the whole server. LocalService can do what the modules need:
- reach the site over HTTPS;
- write its own data folder and the `D:` folder, whose root DACL the first-run setup grants to LocalService;
- open TCP 9100 to printers;
- read the registry.

The things that need more go through the short list above, each in its own stage.

### The Hashavshevet identity

Hashavshevet access belongs to one Windows account, never to the main service and never to SYSTEM.

- **Which account:** the wizard's Hashavshevet page asks for it: an existing account (on MAIN SERVER, the account that runs the Hashavshevet tasks today, so SQL and folder rights are already right) or a new local account `goldflow-erp` that the wizard creates. Which one is §13 question 2.
- **What it needs, and only that:**
  - Windows login to the SQL instance (`WIZSOFT` today) mapped to `db_datareader` on the company databases (as `hash-query.ps1` uses);
  - read and write on the interface folder (`C:\hash\rep\goldflow`, `C:\hash\rep` for the PRM, `C:\hash\rep\Err`);
  - run Hashavshevet's own import program (Masofon2) through the import file made by Hashavshevet's "הגדרת יבוא נתונים אוטומטי" (today `%ProgramData%\GoldFlow\gold-flow-import.bat`);
  - write its backup folder (the `hash-backup` part).
  - **Not** an administrator, **no** `db_datawriter`, **no** right on the main service's folders or secrets.
- **The password** is given once in the wizard and handed straight to the Service Control Manager (`ChangeServiceConfig`), which stores it in LSA. The program never writes it to a file, a log or the site. The wizard grants the account "Log on as a service". If the password changes, the status window's "עדכון סיסמת חשבון חשבשבת" (elevated) sets it again.
- **Its own key:** the site's `nhs_` key is taken once from `%ProgramData%\GoldFlow\hash-sync.json` (with the admin's tick in the wizard) and stored DPAPI under the ERP account, in `%ProgramData%\GOLD FLOW Server\erp\secrets\`. The `/api/hash-*` endpoints keep accepting only that key, as today; the server's device token never opens them (§3).
- **Talk with the main service:** a second named pipe, `\\.\pipe\GoldFlowErp`, ACL to the GoldFlowServer SID and Administrators. Over it the main service sends only state requests and the site's `cutover`/`parity` choices; the ERP service answers with its state and the redacted log tail. The main service cannot ask it to run SQL or a file.
- **The writer never writes SQL.** As `hash-sync.ps1` today: it writes interface files and runs Masofon2, which imports them itself, then reads back (SELECT) that each document exists.

**As built (stage 13, 7.12.2026: `host/src/Erp/`, `app/src/modules/erp-hashavshevet.mjs`, `app/src/erp-hashavshevet/`):**
- **The account (the owner 7.12, §13 q2, "כן"):** the setup's Hashavshevet page defaults to "an existing account" (on MAIN SERVER, the one that runs the Hashavshevet tasks today); "a new account `goldflow-erp`" is the other choice, made by the setup as a local non-administrator account with a 32-character random password nobody is shown. Windows' own accounts (SYSTEM, Local Service, Network Service, Guest, `NT AUTHORITY\…`, `NT SERVICE\…`) are refused. The local Administrator is accepted (the owner 14.12: it runs the Hashavshevet tasks on MAIN SERVER and holds the SQL rights). An administrator account is accepted (MAIN SERVER's may be one) and shows yellow in the self-test.
- **The password** lives only in a `SecureString`: the wizard's box is emptied when the page is left, `setup --silent` reads it from one line of stdin (`--erp-password-stdin`; `--erp-password` is refused), and it goes to the account (a new one) and to `CreateService` / `ChangeServiceConfig`, nowhere else. A test holds the config and the setup's lines free of it.
- **The service:** `GoldFlowErp` ("GOLD FLOW Hashavshevet"), the same exe with `erp-service`, created by the setup (it is not a packaged service: MSIX packaged services cannot take a chosen account), Automatic (Delayed Start), restart after 10 s / 30 s / 60 s, "Log on as a service" granted to the account (LSA). Unticking the role stops and disables it; nothing is deleted (the service entry, the account, the folder stay). The package folder moves with each Store update, so the elevated app sets the service's command line to the current exe at every start (no account or password change), and the self-test is yellow while it points elsewhere.
- **Its folder:** its own root `%ProgramData%\GOLD FLOW Server ERP\` (config, logs, `discovery.json`), not `GOLD FLOW Server\erp\`: the main root's DACL grants LocalService and the main start check requires LocalService on every file under it, while the ERP account must have no right there and the main service none in this one. One protected SDDL DACL (SYSTEM, Administrators, the ERP account), set by `RootDacl`; the ERP service checks it at every start. The `nhs_` key is not taken in this stage (nothing calls the site); `secrets\` comes with the first part that needs it.
- **The pipe** `\\.\pipe\GoldFlowErp`: Administrators and the ERP account; the main service (LocalService) read/write only; network denied. Verbs `ping`, `state`, `log-tail`; anything else is refused and counted. The main service asks `state` every 15 s and passes the module's state on in its hello (`erp-hashavshevet`, or `not-running`) and in the status window.
- **The bundle:** the ERP service runs the package's own Node bundle (the signed releases of §7 sit in the main service's folder, where the ERP account has no right), with `GF_SERVICE=erp`: that core starts only `erp-hashavshevet`, and the main core never starts it (`modules.mjs` `ERP_MODULES`). The release rule (`release/manifest.mjs`, `Update/Release.cs`, `installer/build-msix.ps1`) now lets exactly `modules/erp-hashavshevet.mjs` in, and only while it holds nothing beyond `ERP_PARTS = ["discovery"]`: no `child_process`, socket, SQL driver, interface-file name or PRM.
- **The gate:** `scripts/agent-gate.mjs` `HASH_PART_FILES` (the module, its folder, `host/**/Erp*`) needs the body line `Hashavshevet part: <discovery | queries | backups | writer-shadow | writer-live> — the owner's yes: "<quote>"`, on top of the label and the quote.

**Proxy:** a service doesn't see the logged-on user's IE/WinINET proxy. The host reads the WinHTTP proxy (`netsh winhttp show proxy`) and an optional `proxy` in config. It passes it to Node, through Node's `NODE_USE_ENV_PROXY` and `HTTPS_PROXY`. The self-test (§6) reports which proxy was used.

---

## 3. Pairing: a one-time code from the site, no pasted key

### Flow

1. **The code is made on the site:**
   - **A plant computer:** ניהול → שרתים → "הוספת שרת" (owner/admin role only). They choose a profile (`gold-server`, `main-server`, `print-only`, `customer-default`) and a name.
   - **A supplier computer:** the supplier user's card "מדפסת במשרד שלכם" on /centers (today it downloads the connector, SKILL.md), or an admin in ניהול → שרתים choosing "ספק חיצוני" and the supplier. The supplier comes from the supplier user's session, never from the request (as `claimMyConnector` today). The profile is `external-supplier`.
   - The site shows a code: 8 characters, Crockford base32, in two groups (`7KQ3-9XMP`). It is valid for 15 minutes and works once.
   - The site stores only `sha256(code)`, the plant, the supplier (if any), the profile, who made it and when it expires.
2. **The wizard (or `GoldFlowServer.exe pair 7KQ3-9XMP`)** makes a device key pair in Windows CNG: ECDSA P-256, `Microsoft Software Key Storage Provider`, a machine key, **non-exportable**, with read access for the service SID only. It then sends `POST /api/server/pair { code, publicKey, computer, os, version }`.
3. **The site checks the code:** right hash, not used, not expired, at most 5 tries per code and 20 per IP per hour. It then creates the `servers` row with the public key, marks the code used, and answers `{ serverId, plantName, supplierName?, kind, profile, suggestedModules }`. `kind` is `plant` or `supplier`. The wizard shows the name, so a mistyped code that hits someone else would be noticed. With 32⁸ codes, 15 minutes and the rate limits, that collision is practically impossible.
4. **From then on there is no stored secret on either side.**
   - **Token:** every hour the service calls `POST /api/server/token { serverId, nonce, signature }`, signing the site's nonce with the device key. The site checks the signature against the stored public key and answers with a 1-hour access token. That token is an HMAC over `{serverId, plantId, partnerId?, kind, exp}` with a site secret (`GOLD_SERVER_TOKEN_SECRET`, set in Vercel by the owner; never in code).
   - **Memory:** the token lives only in the service's memory.
   - **If the disk is copied:** the key is non-exportable, so a copied disk image cannot be used to act as the server on another machine.

### Module secrets

Some secrets come from outside: the WhatsApp session keys, the read-only GitHub token of the backup copy, and the Hashavshevet `nhs_` key.
- They are kept in `%ProgramData%\GOLD FLOW Server\secrets\<module>.bin` (the `nhs_` key in `erp\secrets\`, §2).
- Each is encrypted with **DPAPI in the scope of the service account that uses it**, so another account on the machine, administrators included, cannot decrypt it without impersonating that service.
- The file ACL allows that service's account and Administrators. Administrators can delete it and re-pair, but cannot read it.
- The WhatsApp `auth` folder stays a folder (Baileys needs files), with the service-only ACL.

### Rotation and revocation

- **Access token:** 1 hour, renewed automatically.
- **Device key:** rotated yearly, or when the site says `rotate` in `hello`. The server makes a new key and sends the new public key signed by the old one, and the site swaps them. A failed rotation keeps the old key.
- **Revoke ("נתק שרת" on the screen; a supplier's own computers also from its /centers card):** sets `servers.revoked_at`. Token requests fail at once, and existing tokens are refused within 60 s (the revoked list is cached for 60 s). The program shows "מנותק מהאתר" in its status window and stops all modules except logging.
- **Re-pairing:** a new code, a new key, a new row. The old row stays as history.

### Site side (built in stage 2; the migration is additive and gets its own approval)

**Tables** (one migration; the number is checked against `main` and every open PR when it lands):

| Table | Columns (main) |
|---|---|
| `servers` | id, plant_id, **partner_id** (null for a plant computer), kind, name, computer, profile, modules, public_key, key_alg, paired_at, paired_by, revoked_at, revoked_by, last_hello_at, version, ring, pinned_version, status jsonb (modules, disk, discovery summary, parity summary) |
| `server_pair_codes` | code_hash, plant_id, partner_id, profile, name, created_by, expires_at, used_at, server_id, tries |
| `server_commands` | id, server_id, verb, args jsonb, created_by, created_at, status, result jsonb, done_at. Verbs from a fixed enum (§9). |
| `server_events` | id, server_id, at, kind (paired, revoked, token_refused, update_applied, rollback, cutover, command, parity), detail jsonb. The audit trail, including each parity comparison (§10). |
| `server_releases` | version, **urgency** (`normal` / `critical`), urgency_reason, manifest_url, manifest_sha256, published_at, paused, notes |

This replaces the `host_servers` table planned in `gold-server-host.md` §2, which was never built.

**Endpoints** (all under `/api/server/`; everything except `pair` and `token` needs the access token):
- `POST pair`
- `POST token`
- `POST hello`: state in; modules, non-secret settings, `latest` and pending commands out. **Every 15 minutes** with ±15% jitter (the owner 2.12: "כל דקה דיווח זה מוגזם!"), and **at once** on a real change: a module's state, a red line appearing or clearing, a release applied or rolled back, the disk below 10 GB (at most one every 20 s). Commands from the screen are picked up at the next hello, within 15 minutes: a long-poll would keep a serverless function open around the clock for every server, 96 short requests a day cost far less. On ניהול → שרתים, "last seen" is amber after 20 minutes without a hello and red after 35. The token is still renewed every hour; a disconnected computer ("נתק שרת") learns it at its next hello or token, within 15 minutes.
- `POST command-result`
- `POST discovery`: printers and ERP findings (§4)
- `POST parity`: the ERP service's side of a parity comparison (hashes only, §10)
- `POST logs`: a redacted log tail, only when an admin asks for it on the screen
- `GET release/:version`: the signed manifest URL

The existing module endpoints (`/api/meals-relay/*`, `/api/print-agent/*`, `/api/gold-host/backup`) also accept the server token of a **plant** server whose modules include that module. `/api/print-agent/*` accepts a **supplier** server's token with the supplier rules of §5a. `/api/hash-*` accepts only the `nhs_` key, as today (§2).

**Screen:** ניהול → שרתים. It lists every computer (plant and supplier) and shows:
- kind, supplier, roles, version, last contact;
- each module's state;
- disk on D:;
- the printers found;
- ERP findings and each Hashavshevet part's parity count (§10);
- buttons: add server, disconnect, pin version / roll back, cutover per module, ask for logs.

All texts go through `t()` (he/en).

---

## 4. Discovery

Discovery runs in the C# host (WMI, registry, sockets), not in PowerShell. A service that starts `powershell.exe -ExecutionPolicy Bypass` looks like malware to EDR products (§9). The results go to the site with `POST /api/server/discovery` and show on ניהול → שרתים. Discovery **never changes anything**.

### Printers (only when a printing role is ticked)

- **Without a printing role, nothing below runs.** Not at install, not hourly, not on a button.
- **Local and shared queues:** `Win32_Printer` (name, driver, port, shared, whether the service account sees it) and `Win32_TCPIPPrinterPort` (IP, port). This replaces `Get-Printer` in the print agent and the printer list of the supplier connector.
- **Per-user printers:** a printer that is installed per user and not visible to the service is listed as "seen only by user X". The point is the fax queue "Lexmark Universal Fax" on GOLD-SERVER, the open question from `gold-server-host.md` stage 3, and a supplier's office printer added only in one user's profile. The print stage then decides per printer (§5).
- **Network printers:**
  - **Opt-in** under the printing role ("לחפש מדפסות גם ברשת", unticked by default).
  - It looks only at the computer's own IPv4 subnets, at most a /24 each, with up to 20 connections at a time.
  - It tries TCP 9100 and 631, then reads the model: SNMP v1 `sysDescr` with community `public`, read-only; else the printer's HTTP title.
  - Once at install, then once an hour, and on a "חפש עכשיו" button.
  - It is a mild port scan. That is why it is opt-in and slow: it should never trip a customer's IDS.

### ERP: Hashavshevet (first ERP)

Runs in the ERP service, only with the Hashavshevet role, and only from the version that has stage 13. It only reads:

| Reads | Where |
|---|---|
| Install | `HKLM\SOFTWARE\WOW6432Node\Wizsoft*`, uninstall entries named Wizsoft/חשבשבת, version of the main exe |
| SQL instances | `HKLM\SOFTWARE\Microsoft\Microsoft SQL Server\Instance Names\SQL` (`WIZSOFT` today), service state of `MSSQL$<instance>` |
| Data folders | the paths from the registry, plus known roots (`C:\wizsoft`, `C:\hash`): names, sizes and dates only, never contents |
| Interface folder | whether `C:\hash\rep\goldflow` (or the configured one) exists, and the import file (path, size, date) |
| Company databases | with the ERP account's Windows login: database names and the presence of `dbo.Stock` / `Accounts`. No rows. |

The same table feeds the roles page's requirements for "מחבר חשבשבת" (§1).

**As built (stage 13):** the Windows side is C# (`host/src/Erp/ErpProbe.cs`: `HKLM\SOFTWARE\WOW6432Node\Wizsoft*` and the 64-bit `SOFTWARE\Wizsoft*` one level down, only values that hold a path and whose name does not look like a password or a key; the uninstall entries named or published like Hashavshevet; `Has.exe`'s size, date and version; the SQL instance names and the state of each `MSSQL$<name>` service). The roles page reads it: "מחבר חשבשבת" is red with "חשבשבת לא נמצאה במחשב הזה" or "שרת ה-SQL של חשבשבת לא פועל", and it is never pre-ticked by a profile. In the ERP service the same facts go to the module in its settings; the module (`app/src/erp-hashavshevet/discover.mjs`, pure JS, `lstatSync` / `readdirSync` only, a test holds it to that) lists every folder they name plus `C:\Hash7`, `C:\wizsoft`, `C:\hash` (relative names, sizes, dates, 3000 entries, two levels, links listed and never followed), the interface folder and the import file, every 6 hours. The full result stays in `discovery.json` in the ERP root; the state carries a summary. **Company databases are not read in this stage** (the brief limited stage 13 to SQL instance presence: no SQL login at all); they come with the queries part (stage 14), which connects to SQL anyway. **Parity with `hash-scan.ps1`:** that script was run by hand and wrote its JSON on a desktop; copied to the ERP root as `hash-scan.json`, the module compares folders, Hashavshevet's programs and SQL instances and reports `match` (its programs and instances found again; a folder only the old scan saw is shown, not a failure).

**As built (stage 14, the queries in watch mode; waits for the owner's yes):** `app/src/erp-hashavshevet/queries.mjs` is `hash-query.ps1` 1.15.0's `Run-Query` with its helpers (IdList, LikeOf, ItemNorm/ItemLike, Pick-ItemKeys, DcLow) and PowerShell's own conversions (`[int]` half to even, `[string]`, truth, a case-insensitive hashtable). `test/erp-queries.test.mjs` expands the old script's own variables and holds the port to it both ways: every statement the port sends is one of the script's, and the port sends every one of them. The module does not connect to SQL: each statement goes over IPC (module → core → host, `{"t":"sql"}` / `{"t":"sql-result"}`, only in the ERP service and only for this module) to `host/src/Erp/ErpSql.cs`, which checks it again (one SELECT or WITH; no `;`, no comment; outside string literals none of the words that write, run, change a setting or reach outside: the list is one in the module and the host, a test compares them), binds the values as the old script did (int, else nvarchar(200)), runs it inside a transaction at READ UNCOMMITTED that is always rolled back (40 s, at most 50 000 rows) and turns the rows as the old script did before ConvertTo-Json (null, a date as `s`, a decimal as a double written `R`, bytes as null). The identity is the old script's: the `goldflow_read` login from its `%ProgramData%\GoldFlow\hash-query.json` (DPAPI LocalMachine), else this service's Windows account; `ApplicationIntent=ReadOnly`. The log has counts and times only, never a value, a row or an SQL error's text.

**The site's side (no migration):** while a module watched in the last 15 minutes, `/api/hash-query/next` copies each request it hands the old script, once, into the plant's parity queue in the relay's temporary store; `/answer` keeps of a copied request's answer only its digest. The module's one call, `POST /api/server/hash-query/watch` (a plant server whose modules include `erp-hashavshevet`; the token's HMAC, then the server row from the temporary store for 5 minutes, so the poll does not wake Neon; "נתק שרת" closes it there at once), carries its reports (`id`, `kind`, `ok`, `hash`, per-part `{n, h}`, `ms`: nothing else is accepted) and its "would start" times, and returns the waiting copies, `sync` and the wait. Each batch that compared something is one `server_events` row of kind `parity` (`detail.part = "hash-query"`: counts per kind, up to 5 differences with their part names and row counts, never a value). The digest is canonical JSON (keys sorted) under SHA-256, the same function in `rules/hash-parity.ts` and `parity.mjs` (a DB test holds them equal); `docfull`'s error texts are compared by count only, because PowerShell words a .NET error its own way. A request the module answers before the old script does waits up to an hour for the old side; an old side that never comes is dropped, not counted. ניהול → שרתים shows per kind how many matched and differed in 30 days, the last difference and where (part, old rows / new rows), the kinds not seen yet, and whether the bar is met (every kind seen, 3 working days Sunday–Thursday without a difference).

**The token:** the ERP account has no right on the device key, so the main service hands it the token over the ERP pipe (`site-token`, a `gfs_` token only, nothing runs; the pipe's line limit is 2048 now) at each renewal and whenever the ERP state says it has none. The ERP service uses it only against the site the setup wrote in its own `erp.json` (`site`, https only).

**The sync trigger:** the module gets the same `sync` as the old script and decides as it does (at most once a minute); in watch mode it only counts "would start" and the site compares that time with when the old script was told (±3 minutes). The old script still starts `GOLD FLOW hash-sync`. Starting it from the module (`old-task start`) and disabling the old task belong to the cutover, which is not in this stage.

**Read-only versus write, for every Hashavshevet part:**

| Part | Replaces | Kind | Online-only | Needs |
|---|---|---|---|---|
| Discovery (above) | `hash-scan.ps1` | read | — | the owner's yes (stage 13) |
| Queries (reports, lookups) | `hash-query.ps1` | read (SELECT, db_datareader, READ UNCOMMITTED) | yes | the owner's yes (stage 14) |
| Backups | `hash-backup.ps1`, `hash-backup-copy.ps1` | reads the database; writes only its own backup files | — | the owner's yes (stage 15) |
| Import of notes and POs, shadow | `run.ps1` / `hash-sync.ps1` | reads Hashavshevet, builds the files, **writes nothing to Hashavshevet** | yes | the owner's own yes (stage 16) |
| Import of notes and POs, live | `run.ps1` / `hash-sync.ps1` | **write** into Hashavshevet (through Masofon2) | **always** | the owner's own, separate yes (stage 17) |
| Any new write path | — | **write** | **always** | the owner's own yes for that part; none is planned here |

The other helper scripts in `public/hashavshevet/` (`hash-customers`, `hash-evidence`, `hash-agents`, `hash-sync-setup`) are either folded into the part they serve, decided in that part's stage, or retired in stage 21. `gil-import.vbs` is already out of use (the former IT person's PC left service on 23.11).

**Other ERPs (Priority, SAP B1, Rivhit…):** later. The module boundary is set now: an ERP connector is a module with `discover()`, `read(query)` and an optional `write(...)`, run by the ERP service, and `write` is off unless the plant turns it on and the owner approves the connector. No ERP other than Hashavshevet is in this plan.

---

## 5. Modules

Each module runs in its own Node child, restarted alone with backoff from 10 s to 5 minutes, as in 1.2.3. A module runs only when its role is ticked on this computer, the site's `hello` hasn't turned it off, and its own settings are complete. A computer paired as a supplier runs only the supplier modules, whatever the site sends (§5a).

| Module | What | Data | Replaces |
|---|---|---|---|
| `whatsapp` | the meals standby linked device, as in 1.2.3 (`public/gold-host/whatsapp`, the same code) | `secrets\whatsapp\auth`, a few MB | 1.2.3's WhatsApp |
| `backup` | the nightly copy of the cloud backups | `D:\…\backup`, **7 days**, prunes only its own verified copies (`gold-server-host.md` §2a) | `gold-flow-backup.ps1` |
| `monitor` | uptime checks | none | `gold-flow-monitor.ps1` |
| `printers` | discovery (§4), printing roles only | none | `Get-Printer` in the agents |
| `print` | takes jobs from `/api/print-agent/jobs` | `cache\print` | the print agent (`netiv-print-agent.ps1`) |
| `supplier-print` | the same as `print`, with a supplier's token and the rules of §5a | `cache\print` | the supplier connector (`GoldFlowConnector.exe`) |
| `cache` | content-addressed store (sha256), used by `print`, `files` and `offline`; LRU inside its share of the cap | `D:\…\cache`, default 10 GB (1 GB on a printing-only or supplier computer) | — |
| `files` | read-only mirror of Vercel Blob plus the nightly read-only export (`gold-server-host.md` §7, option B) | `D:\…\files`, `exports`, 7 days | — |
| `erp-hashavshevet` | in the ERP service: discovery, then each Hashavshevet part ported, with parity (§10) | `erp\` | `hash-scan`, `hash-query`, `hash-backup(-copy)`, `run.ps1`/`hash-sync.ps1` |
| `offline` | 7a: read-only snapshot and LAN page; 7b: queued actions | `D:\…\offline` | stage 18/19 |
| `adkanit` | the attendance export: the adclock.dat batches made on /hours into Adkanit's folder (role `attendance`; integration 10.12) | `<data>\adkanit`, a few KB a batch | copying adclock.dat by hand |

**Printing, for `print` and `supplier-print`:** raw 9100 and IPP from the service; driver printing (A4 `png-pages`, delivery notes, the Lexmark fax) through the C# host's `System.Drawing.Printing`, only for printers the service sees. A printer seen only by a user keeps its old agent until it is installed machine-wide (the updater's `grant-printer-access` or the admin).

**Disk:** one cap for the whole program, **100 GB on D:** by default on a main server (set in the wizard), plus a 10 GB free-space guard. Over the cap, the oldest items the program made itself are deleted first. The 7 backup days are never deleted for space. All as `gold-server-host.md` §2a.

**Offline, in stages** (as `gold-server-host.md` §8):
1. **7a:** a read-only copy, and printing of labels the site already rendered.
2. **7b:** floor actions queued with a UUID and replayed exactly once.
3. **7c, always online-only:** Hashavshevet, document and job numbering, and money. The offline page doesn't offer them; it says "דורש חיבור לאינטרנט".

### 5a. The external supplier profile (the owner 1.12)

**What it is:** the same installer, at a supplier, paired with a supplier code (§3) to that supplier's account on the site. It prints that supplier's **signs, labels (if any) and delivery notes** for the jobs routed to it, on the supplier's own printers. It replaces `GoldFlowConnector.exe`.

**What it can see: only its own routed work, and only what printing needs.** The site already has the rules (SKILL.md, the supplier sections and #269); the program adds no new data path:
- **Jobs:** print jobs whose printer has `printers.partner_id` = this supplier. A job for any other printer is never offered to it, even if asked for by id.
- **Which work makes those jobs:** the supplier's queue as #269 made it (`SUPPLIER_VISIBLE`, from `routed` on, only allocations routed to this supplier; `assertPartnerWo`): its signs and labels from `box-api`/`pallet-api` (`memberOf(userId, woId, printerId)`), and its delivery notes, original and copy, to `partnerNotePrinter`, after the office approved the note.
- **What the job carries:** the rendered page or label and the printer, as today. No prices (`specForPartner` already blanks them), no other customers' data, no plant data.
- **Printed status:** "הודפסה" for a note is recorded only when this program reports the original done (`logPartnerPrint` from the `result`), as with the connector today, so a failed job doesn't lose the original; a failed job opens a task.

**The site endpoints a supplier computer may call** (the token's `kind = supplier` and `partnerId` decide; everything else is refused with 403 and logged as `token_refused`):

| Endpoint | For |
|---|---|
| `POST /api/server/pair`, `POST /api/server/token` | pairing and the hourly token |
| `POST /api/server/hello` | state in; out: only `supplier-print`, `printers`, `cache`, the release and commands |
| `POST /api/server/discovery` | its printers only (no ERP) |
| `POST /api/server/command-result`, `POST /api/server/logs`, `GET /api/server/release/:version` | as any server |
| `POST /api/print-agent/hello`, `GET /api/print-agent/jobs`, `POST /api/print-agent/result` | the print protocol, scoped to printers of its supplier |

**Never:** `/api/meals-relay/*`, `/api/gold-host/backup`, the files mirror, `/api/hash-*`, the offline snapshot, any plant module.

**In the program itself (not only on the site):** a computer paired with `kind = supplier` runs only `supplier-print`, `printers` and `cache`, and refuses any other module the site might name. The roles page offers nothing else.

**Printers at the supplier:** the supplier's printers are added to the site as today (ניהול → מדפסות, or the /centers card), each tied to the supplier. The program reports the printers it sees; linking one to a site printer is done on the site by the supplier user or an admin.

**Install by the supplier:** the installer needs an administrator on that computer (a service). The supplier follows the same guide (§8), with the SmartScreen steps. A computer where no one is an administrator keeps the old connector until someone with rights installs.

**Moving from the connector:** per supplier, in stage 12 (§10). The connector already replaces itself; the last connector version shows "עברו לתוכנה החדשה" with the download link and stops after the new program has printed on that printer.

---

## 6. Self-test, status, logs

### Self-test (the last wizard page, and `GoldFlowServer.exe selftest`, and on every start)

Each line is green, yellow or red, with a Hebrew/English sentence and a fix:

1. The services of the ticked roles are installed, running, recovery set, accounts correct (the ERP service: its account can log on as a service).
2. **ACLs, read back from every file and folder:** no file with an empty DACL, and every file carries SYSTEM, Administrators and the right service account as expected (lesson §11).
3. **Encodings:** every config file has no BOM and parses as JSON (lesson §11).
4. The signed manifest verifies against the release public key, and matches every file on disk (sha256).
5. Outbound HTTPS to the site works; the proxy used is shown; the clock is within 2 minutes of the site's `Date` header.
6. Pairing: a token is obtained, and `hello` answers with the plant (or supplier) name.
7. Data drive: writable by the service, free space, cap (only if a role keeps data).
8. Each chosen module started and reported its first state, for example WhatsApp "waiting for scan" with the QR shown **locally** (lesson §11).
9. Printers found, and which the service can print to (printing roles only).
10. Hashavshevet (only with that role): SQL login as the ERP account, the interface folder writable by it, the import file present.

Red on 1–6 keeps the wizard on the page with "נסה שוב" and "שמור חבילת תמיכה". The program is not left half-installed and silent.

### Status window

- `GoldFlowServer.exe status`, a Start-menu shortcut "GOLD FLOW Server – מצב".
- A small WinForms window, Hebrew RTL or English.
- It reads the services' state over the local named pipe. **There is no HTTP port**, so nothing is exposed even on localhost.
- **It shows:** paired plant or supplier, roles, version, each module and its last success, disk, printers, the WhatsApp QR while waiting, each Hashavshevet part (watch / parity n of N / live), the last 200 log lines, and buttons "בדיקה עצמית", "שמור חבילת תמיכה", "פתח תיקיית יומנים" and "שינוי תפקידים".
- The same state shows on the site (ניהול → שרתים).

### Logs

- **Where:** `%ProgramData%\GOLD FLOW Server\logs\` (the ERP service in `erp\logs\`). Readable by Administrators, written by the service.
- **Format:** UTF-8 **without BOM**, one line per event: `2026-12-01T10:00:00.123+02:00 INFO  whatsapp  WA_CONNECTED  מחובר ל־WhatsApp`. The stable English code is for search and alerts; the sentence follows the install language.
- **Rotation:** one file per day per source (`core-`, `<module>-`, `updater-`, `erp-`). A file rolls over at 20 MB. 14 days are kept, at most 500 MB in total.
- **Windows Event Log:** start, stop, crash, update, rollback, revoke, cutover and every red self-test line are also written to *Application* under the source "GOLD FLOW Server", where a customer's IT already looks.
- **Never in a log:** tokens, keys, passwords (the ERP account's included), the QR, session keys, message text, Hashavshevet rows. There is one redaction function, and a test feeds it every secret shape we have (`gfw_`, `nhs_`, `npa_`, `gfs_`, JWTs, base64 key blobs).
- **Support bundle:** the zip that "שמור חבילת תמיכה" saves. It holds logs, the self-test and a config without secrets, already redacted.

---

## 7. Self-update: signed manifest, automatic, staged by urgency, reversible

### The only trust anchor: the release key

There is no Authenticode signature (§8), so **the Ed25519 release key is the only thing that makes an update trusted.** Everything rests on it:
- The **private** key exists only as a GitHub Actions secret in the environment `server-release`, which only workflows on `main` may use (deployment branch rule). It is never on the site, on a server or in a log. the owner creates it and sets the secret (stage 4).
- The **public** key is embedded in `GoldFlowServer.exe` (`release/release-key.pub`) and in the site. A new key reaches servers only inside an update signed by the old key (`release/KEY.md`).
- The updater installs nothing whose manifest doesn't verify, and no file whose sha256 isn't in that manifest. A file on the Blob, a URL from the site or a "latest" answer gives no trust by itself.
- **If the key leaks:** a `critical` release, signed with the old key, carries the new public key, and the old key is put on a revoked list compiled into that release. This is written down in stage 4 as a runbook.

### How a release is made (no click per release: the owner 1.12, "אם הוא בדוק העדכון יעודכן")

1. A PR changes `gold-flow-server/`. That folder is added to the `agent` class in `scripts/ci-classify.mjs`, and to `BUNDLES` and `VERSIONED` in `scripts/agent-gate.mjs`, with `gold-flow-server/version.json` as the version file. So **the repo rule keeps holding** (CLAUDE.md): a change a plant computer fetches needs **the owner's yes quoted in the PR body before the merge**, the label `agent-approved`, and the version raised. The gate's own test gets a case for the new folder.
   - Every Hashavshevet part (stages 13–17) also needs its own line in the body, `Hashavshevet part: <name> — the owner's yes: "<quote>"`, checked by the gate for any change under `gold-flow-server/app/modules/erp-hashavshevet/` or `host/Erp*` (stage 13 adds this check and its test).
2. The PR sets the release's **urgency** in `gold-flow-server/version.json`: `normal` (the default) or `critical` with a reason (`security`, `printing-broken`, `sync-broken`). The urgency is part of what the owner approves on the PR.
3. On merge to `main`, the workflow `server-release.yml` (Windows runner) runs by itself:
   - checks that the merged PR carried `agent-approved` (a second, automatic check of the gate);
   - builds twice and compares the hashes (reproducible);
   - runs the install test (§12 stage 3): silent install, self-test green, update from the previous release, rollback, uninstall clean;
   - writes `manifest.json` (version, urgency, every file's sha256, minimum updater version);
   - signs the manifest with the release key;
   - uploads to a public Vercel Blob prefix `server-releases/<version>/`;
   - inserts the `server_releases` row;
   - writes the release's file hashes into the job summary for the Defender submission (§8).
4. Any failed step: nothing is published. There is no manual approval step.

### How a server takes it

- `hello` says `latest`. The service downloads the manifest and the files, then checks the manifest signature against the compiled public key, then every file's sha256. Any failure: nothing is switched, and `update_refused` is logged.
- The service stages into `%ProgramData%\GOLD FLOW Server\versions\<new>\`, points `config\current.json` at it and restarts the core (as built: no updater, no junction).
- **Health gate:** within 5 minutes the new version must get a token, send `hello`, and have every module that was healthy before report healthy again. If not, the updater switches back on its own, reports `rollback` with the reason, and the site pauses that release for every server that hasn't taken it yet.
- **Kept:** the previous version (instant rollback) and one more. Older folders are removed by the updater (its own files only).
- Updates are downloaded by the service, not by a browser, and are JS run by the packaged `node.exe`: no Mark-of-the-Web, no SmartScreen.

### Rollout by urgency (the owner 1.12, "תלוי כמה הוא חשוב")

| Urgency | When | Who gets it | Promotion |
|---|---|---|---|
| **critical** | security; printing broken; sync broken (Hashavshevet or site sync) | **all servers at once**: plant, customers, suppliers | none: everyone takes it at their next `hello`. The health gate and auto-rollback hold on each server. A rollback on any server pauses the release for those that haven't taken it. |
| **normal** | everything else | **GOLD-SERVER first** | everyone else (MAIN SERVER, customers, suppliers) after **24 healthy hours** on GOLD-SERVER with no rollback, automatically |

- An admin can **pin** a server to a version, or **roll back** (`server_commands`). A pinned server ignores `latest`, critical included, and the screen shows it in red while a critical release is pending for it.
- The runtime (`node.exe`) follows the same path, as its own manifest entry.

### The host updates itself too (0.24.0, 15.12.2026: the owner "למה אי אפשר לבצע עדכונים אוטומטיים")

The Store was never used, so the exe, the service and the Hashavshevet writer came only with a reinstall (a bot over remote desktop).
From 0.24.0 a **classic install** (install.ps1, `%ProgramFiles%\GOLD FLOW Server`) updates its host by itself:
- **The manifest names the install packages** (`packages`: kind `classic` / `msix` / `cer`, fixed file name, sha256, size), signed with
  everything else. `make.mjs dist out installer` hashes them; a release without the classic zip is refused. Old manifests are unchanged.
- **The service** saves each release's store address beside it (`versions\<v>\source.url`, only the release store's).
- **The task "GOLD FLOW Server updater"** (install.ps1, SYSTEM, at start and every 30 minutes) runs `GoldFlowServer.exe host-update`
  (`host/src/Update/HostUpdater.cs`): only when the core release passed its health gate (`current.json` state `good`), so the ring
  rule holds (GOLD-SERVER first, the rest 24 hours later); only to a newer version; the manifest verified again with the compiled key;
  the zip fetched beside it and checked by sha256 and size before it is written into `%ProgramFiles%\GOLD FLOW Server Updates\<v>`
  (administrators and SYSTEM only), then that folder's `install.ps1 -NoLaunch` runs.
- **Back if it fails:** the running files are copied there first. If the new service is not running within 10 minutes the copy before is
  installed again and that version is held; an install that did not take is tried 3 times. The hello reports `status.hostUpdate`
  (`installing` / `good` / `failed` / `rolled-back` + version) and the servers screen shows it.
- **One install type (0.24.1, the owner 15.12 "כן, התקנה אחת בכל השרתים"):** the one-line install is always the classic service; install.ps1 moves an MSIX install to it (config copied aside, package removed, ERP service pointed at the new exe via `repair-services`), keeping pairing, roles and data.
- The first 0.24.0 install on each server is by hand (the one-line install); every one after is automatic.

### As built (stage 5, 2.12.2026: `gold-flow-server/release/`, `host/src/Update/`, `.github/workflows/server-release.yml`)

Decided with the Store package (installer/STORE.md, "Two ways a server is updated"):
- **Two ways in.** The Store updates the package (the exe, `node.exe`). The signed manifest updates **only the Node core and its
  modules**. So the runtime does **not** follow the manifest path (changes the line above), and there is **no LocalSystem updater**:
  the service (LocalService) stages, checks, switches and rolls back in its own data folder, `%ProgramData%\GOLD FLOW Server\versions\<v>\`
  with `config\current.json` saying which runs. No junction, no `Program Files` folder: the package's folder is read-only.
- **The manifest** (`release/manifest.mjs`): `format`, `version`, `urgency` (+ `urgencyReason`), `minHost`, `keyId`, and every file's
  path, sha256 and size; the signature (`manifest.sig`) is Ed25519 over the exact bytes. The urgency is written in `version.json`
  by the PR, so it is part of what the owner approves. `minHost`: an older exe refuses the release until the Store brings the new one.
- **The release key** (`release/KEY.md`): the owner creates it on his own computer; the private half only in the GitHub environment
  `server-release` (main only); the public half in `release/release-key.pub`, embedded in the exe and copied in the site
  (`RELEASE_PUBLIC_KEYS`). `none` until then: every release is refused everywhere. Two keys may be trusted while rotating. The
  runbook covers creation, rotation and a leak.
- **`server-release.yml`:** on a push to `main` that changes `gold-flow-server/`: the merged PR must carry `agent-approved` and
  the owner's quote; the key must be set; the bundle builds twice to the same bytes; the host tests and the MSIX install test pass; then,
  in the `server-release` environment only, the manifest is signed, uploaded to the public Blob prefix `server-releases/<version>/`
  (never overwritten) and given to the site, which records it (`POST /api/server/releases`) only after checking the signature with
  the same key. The file hashes go to the job summary for the Defender submission.
- **On a server:** the host's site link (`host/src/Site/SiteLink.cs`, built after this stage) sends `hello` every 15 minutes and at once on a real change (§3), and applies
  `latest` when it differs from the version running; `GoldFlowServer.exe update --manifest-url` does the same by hand, and the core
  can ask with `{"t":"update","manifestUrl":…}`. The token is the host's (only it can sign with the CNG device key); it reaches the
  modules on the core's stdin and over IPC, memory only. The host accepts only the
  release store over HTTPS, checks the signature, then every file's sha256 and size, stages into `versions\<v>.part\` and renames,
  then runs it **on trial**. **Health gate:** every module healthy before the switch must be healthy again within 5 minutes; one
  restarting, or the time gone, and the service switches back by itself and logs it (Event Log too). **At every start** the active
  release is checked again, signature and every file, and an extra file fails it: a release that fails is not run, the package's
  own core is, and the self-test is red. Kept: the active release and the one before.
- **Site:** a normal release reaches the servers outside GOLD-SERVER only **24 hours after GOLD-SERVER applied it** (`update_applied`,
  which a server sends after its health gate passed), not 24 hours after publishing; with no GOLD-SERVER paired, 24 hours after
  publishing. A `rollback` reported by any server **pauses** that release for everyone who hasn't taken it. Critical: everyone at once.
  Pin: unchanged (a pinned server takes only its version).
- **Never Hashavshevet:** the manifest tooling refuses a path or a content of Hashavshevet (`public/hashavshevet`, `hash-*.ps1`,
  `run.ps1`, `erp-hashavshevet`, Masofon, WIZSOFT), and only `core.mjs`, `files.json` and `modules/*.mjs` may be in a release; the
  host refuses the same paths even in a signed manifest, and the MSIX build refuses them in the package. Stage 13 will open the ERP
  module path deliberately, with its own gate check.

### Interplay with the agents that update themselves today

- Until a part is cut over, its old agent (the print agent, `hash-query.ps1`, `run.ps1`/`hash-sync.ps1`, the supplier connector, host 1.2.3) keeps its own update path and its own version in `VERSIONED`. At its cutover its folder is frozen (no more changes), so it doesn't update itself under us.
- A program release **never carries a file from `public/hashavshevet/`** or any `hash-*.ps1`: the ported module is our own code under `gold-flow-server/`. A package test checks it, and checks that the ERP module files are present only from the version that has stage 13.

---

## 8. Unsigned everywhere (the owner 1.12: "תוותר", "אצל כולם כך יהיה")

**Superseded in part (the owner 1.12, later): MSIX via the Microsoft Store.** Still no certificate and no payment, but the package that people install is an MSIX that the Store signs for free, which also passes Smart App Control (§1, "MSIX via the Microsoft Store"). An EXE or MSI sent to the Store is not re-signed. The unsigned steps below stay for any build installed outside the Store, and as history. Our own trust anchor is still only the Ed25519-signed manifest (§7).

No code-signing certificate and no payment. GOLD-SERVER, MAIN SERVER, customers and suppliers all get the same unsigned installer. Update integrity rests on the signed manifest alone (§7).

### What the person installing sees, and the steps (in the install guide, he/en, with screenshots)

The guide is a page on the site (stage 20) and a section of the PDF that goes with the download. It shows each screen and the button to press:

| Step | What Windows shows (he / en) | What to do |
|---|---|---|
| 1. Download | Edge may say "GoldFlowServerSetup.exe isn't commonly downloaded" / "הקובץ אינו מורד בדרך כלל" | "…" → "Keep" / "שמור", then "Show more" → "Keep anyway" / "שמור בכל זאת" |
| 2. Open the file | a blue window: "Windows protected your PC" / "Windows הגן על המחשב שלך", "Microsoft Defender SmartScreen prevented an unrecognized app from starting", publisher "Unknown publisher" / "מפרסם לא ידוע" | click "More info" / "מידע נוסף", check that the file name is `GoldFlowServerSetup-<version>.exe`, then "Run anyway" / "הפעל בכל זאת" |
| 3. Permission | "Do you want to allow this app to make changes to your device?", "Unknown publisher" | "Yes" / "כן" (an administrator is needed, because the program is a service) |
| 4. The wizard | the GOLD FLOW wizard in Hebrew or English | as §1 |

- **Check the file:** the download page shows the installer's SHA-256 next to the link, and the guide says how to compare it (`Get-FileHash`), for an IT person who wants to.
- **A blocked download** (an antivirus quarantines the file): the guide says what to send us (the antivirus's name and its message), and how the plant's IT can allow the file by hash.
- **Smart App Control (Windows 11):** when it is on, Windows blocks unsigned programs with **no** "Run anyway". The guide says how to recognise that screen. What to tell the customer then is §13 question 1.
- **Updates show nothing:** they are downloaded by the updater, not by a browser, so they carry no Mark-of-the-Web.

### Keeping antivirus false positives low without a signature

Built into the program and checked in CI where a test can check it:
- **No packers, no obfuscation.** No UPX, no protector, no self-extracting payload inside our exes. The JS bundles keep esbuild's readable output. A build test fails on a packed PE section or an obfuscated bundle.
- **Stable file names and locations,** the same in every release (`GoldFlowServer.exe`, `GoldFlowUpdater.exe`, `GoldFlowErp.exe`, `GoldFlowServerSetup-<version>.exe`, `C:\Program Files\GOLD FLOW Server`).
- **Publisher metadata in every version resource:** CompanyName, ProductName "GOLD FLOW Server", FileDescription, FileVersion, ProductVersion, LegalCopyright, OriginalFilename, the same every release. A build test reads them back.
- **Keep the OpenJS signature on `node.exe`** (the largest file, never re-stamped, §1).
- **Behaviour that doesn't look like malware:** no PowerShell from the services, no hidden windows, no writes to user profiles, no persistence besides the services, no LAN scan unless ticked (§4, §9).
- **The program never downloads and runs a script.** The only code it ever runs is in a manifest signed by the release key. The ERP service runs one outside program: Hashavshevet's own Masofon2, through the import file at a path set locally in the wizard; the site can't change that path.
- **Submit each release to Microsoft Defender's false-positive portal** (Microsoft Security Intelligence, "Submit a file", software developer, "incorrectly detected"), free. This is a step of the release routine: the release job writes the files and their SHA-256 in its summary, and the files are submitted the same day. It doesn't hold the release. A Defender detection on any of our servers (Event Log, reported by the self-test) shows on ניהול → שרתים as a task to submit again.
- **Downloads only from one stable HTTPS URL** on the site.

---

## 9. Security review points

**Attack surface:**
- the services (two, three with Hashavshevet);
- the named pipe `\\.\pipe\GoldFlowServer`: ACL to Administrators and the service SID; the status window runs elevated (manifest `requireAdministrator`);
- the updater pipe (service SID only) and the ERP pipe (service SID and Administrators);
- outbound HTTPS to the site and to the Blob release prefix;
- the optional LAN scan.

**Local ports:**
- **None listening.**
- The one future exception is the offline page of stage 18: off by default, LAN-only, a firewall rule scoped to the local subnet and to `GoldFlowServer.exe`, PIN sign-in, read-only in 7a. Turning it on is its own yes.

**As built, stage 18 (offline 7a, 8.12.2026):** the setup's tick "מצב לא מקוון" (under the main server role, off by default) is the only thing that adds a rule: inbound TCP on the page's port (8787), remote `LocalSubnet`, program = the service's `node.exe`, domain and private profiles, through the firewall's COM API (`host/src/Setup/OfflinePage.cs`; `GoldFlowServer.exe firewall-rule offline-page on|off`). Unticking removes it. The sign-in is the plant's offline code (6–12 digits), kept only as a PBKDF2-SHA256 hash sealed with DPAPI; per-worker PINs need a table and come with 7b (stage 19). The page is read only: LAN addresses only, GET/HEAD plus sign-in/out, a lockout after wrong codes, no script, the copy's time on every page.

**Firewall rules:** the installer adds none. Outbound is allowed by Windows by default. A customer whose IT blocks outbound gets the exact hostnames in the self-test message: the site host and the Blob host.

**Secrets:**
- the device key is non-exportable CNG;
- module secrets are DPAPI-encrypted under the account that uses them;
- the ERP account's password is held by the Service Control Manager, never by us;
- the access token is kept in memory only;
- the site keeps only public keys and hashes;
- nothing secret goes in logs, command lines (settings reach modules through the environment, as in 1.2.3) or the support bundle;
- the release private key is a GitHub environment secret usable only from `main`;
- `GOLD_SERVER_TOKEN_SECRET` is in Vercel, set by the owner.

**What the site can make the server do** (the most important point: a compromised site must not become a remote shell on the plant's or a supplier's computers):
- **It can:** turn off a module, or turn back on one whose role the installer ticked; send their non-secret settings; offer an update, which only installs if the release key signed it, and that key is not on the site; and send `server_commands` from a fixed enum: `pin`, `rollback`, `selftest`, `send-logs`, `rediscover`, `rotate-key`, `cutover <module> watch|parity|live`.
- **It cannot:** run code, run a script by URL, change ACLs, read arbitrary files, add a role, change the Hashavshevet import path, run SQL, or add a verb. Those exist nowhere in the program.
- **Cutover of a Hashavshevet part** is refused by the program itself unless the installed version has that part compiled in (which needed the owner's yes on its PR), and the move to `live` for the writer is refused unless the site's parity record for that part has reached the bar (§10).
- **A supplier computer** can't be made into a plant computer from the site: its kind is fixed at pairing and enforced in the program and in every token.

**Supply chain:**
- the lockfile is pinned and installed with `--ignore-scripts`;
- the build fails on a git or non-registry source (as today);
- native addons are refused;
- esbuild output is reproducible: the CI job builds twice and compares the hashes.

**Uninstall (as built: Windows' own, Settings → Apps)** removes the package and its service. Config, logs, data, the device key and the Event Log source name stay, and the status window says so (installer/STORE.md). The plan this replaced: **uninstall** removes the services, the program, the junctions, the firewall rule if any, and the Event Log source. The data folder and secrets stay, unless the admin ticks "מחק גם נתונים". The ERP account the wizard created is removed only if the admin ticks it. The site row is not deleted; it is shown as "not seen". Uninstall never re-enables or deletes an old agent; that is the screen's cutover button.

---

## 10. Migration: the program replaces every agent (the owner 1.12, "התוכנה תחליף הכל")

**What it replaces, and in which stage:**

| Old | Where | Replaced by | Stage |
|---|---|---|---|
| host 1.2.3 (WhatsApp, backup, monitor) | GOLD-SERVER | `whatsapp`, `backup`, `monitor` | 6, 7 |
| print agent (`netiv-print-agent.ps1`, task "Netiv Print Agent") | plant computers with printers | `print`, `printers` | 9 |
| supplier connector (`GoldFlowConnector.exe`) | suppliers | `supplier-print` | 12 |
| `hash-scan.ps1` | MAIN SERVER | ERP discovery | 13 |
| `hash-query.ps1` | MAIN SERVER | ERP queries | 14 |
| `hash-backup.ps1`, `hash-backup-copy.ps1` | MAIN SERVER | ERP backups | 15 |
| `run.ps1` / `hash-sync.ps1` | MAIN SERVER | ERP import | 16 (shadow), 17 (live) |

**The same pattern for every part:**
1. **watch:** the new module is installed and reports; the old agent does the work.
2. **parity** (where the part has an output to compare): both compute the same thing on real data. **Only the old one acts** (prints, writes, sends). The site compares and keeps the count.
3. **live:** the cutover button (`cutover <module> live`). The updater disables the old task (never deletes it), the new module acts. The old agent's folder is frozen.
4. **Undo:** the same button, or automatic when the module isn't healthy in time: stop the module, enable the old task. Its files and config are untouched, so it works at once.
5. **Retire:** after two clean weeks, stage 21 removes the disabled tasks. Deleting the old folders is a **delete** and waits for the owner's yes.

**Order:** GOLD-SERVER → MAIN SERVER with the Hashavshevet role off (stage 11) → suppliers → each Hashavshevet part, with its own yes.

### GOLD-SERVER: replacing host 1.2.3 without a WhatsApp or printing gap

1. **Freeze `public/gold-host/`** at 1.2.3 from stage 5 on.
2. **Install the new program** with profile `gold-server` (roles: main server, printing station, WhatsApp), all modules in `watch`. It pairs, reports and touches nothing. The old task "GOLD FLOW Host" keeps running WhatsApp.
3. **WhatsApp cutover** (a button on ניהול → שרתים), only while `bot-box` (the primary) has worked in the last 5 minutes, so the standby being down for a minute changes nothing for the lunch automation. Two processes must never hold the same linked-device session, so:
   1. the updater disables task "GOLD FLOW Host" (`old-task disable`) and stops its process tree;
   2. the program copies `%ProgramData%\GoldFlowHost\data\whatsapp\auth` into its own secrets folder, with the new ACL, **copy and never move**;
   3. it starts its `whatsapp` module with the same `workerId` `gold-server` and the same `gfw_` key, read once from the old `config.json` and stored DPAPI;
   4. it must be "connected" within 2 minutes.
   - **Undo** (the same button, or automatic if not connected in time): stop the module, enable the old task. The old folder is untouched, so the old link still works.
   - **As built (stage 6, 2.12.2026):** without the LocalSystem updater, the switch is the elevated command `GoldFlowServer.exe cutover whatsapp --confirm-primary` on GOLD-SERVER (the person confirms on the site that bot-box worked in the last 5 minutes; the site button comes when a privileged path exists, §2). Order as above: the task disabled and ended, 1.2.3's `node.exe` processes stopped, the session copied, the key sealed with **DPAPI machine scope** in `secrets\whatsapp.bin` (the folder's DACL keeps other accounts out; the service's own DPAPI scope is not reachable from an elevated writer), the module `live`, the service restarted, "connected" within 2 minutes or undone by itself. `--dry-run` rehearses everything but the WhatsApp connection; `--undo` goes back. The module is 1.2.3's code bundled as it is (`public/gold-host/` stays frozen), and stays in `watch` until the cutover.
   - **No new QR scan** in the normal case.
4. **Backup and monitor:** side by side (both copy; the new copy is checked against the old by file hashes), then the same cutover. During the switch, a night's copy is not missed: catch-up runs at start.
   - **As built (stage 7, 7.12.2026):** both modules are compiled in and run in `watch`; nothing is cut over. `backup` copies the cloud backups itself (GitHub API, read-only token, no PowerShell): each day is downloaded whole, checked as a real zip (every entry's CRC, `manifest.json` for that day), its sha256 written to its own `copies.json`, and only then renamed; 7 days kept in `<data folder>\backup`; only files in `copies.json` are ever deleted, and only beyond the newest 7 verified; the 100 GB cap and the 10 GB free-space guard stop writing, never delete the 7 days; a catch-up at start, then 00:45 to 03:30 every 10 minutes while today's copy is missing. It reports to `POST /api/gold-host/backup` (a plant server token whose modules include `backup`), which records a `parity` event against the old copy (`backup_copies`, from the print agent's report) and counts matching reports in a row; it changes nothing of the old copy. `settings.backup.compareDir` (a folder this service can read) adds a size-then-sha256 comparison with the old script's folder. `monitor` makes the old script's checks and decisions (2 failures in a row, again every 30 minutes, "back" with the duration) every 2 minutes; in `watch` it only reports `wouldAlert`; in `live` it sends through ntfy.
   - **Not in this stage, before the cutover:** (1) the host does not yet deliver the two secrets (`backup`: the GitHub token; `monitor`: the ntfy topic): until it does (`secrets\<module>.bin`, sealed the way the WhatsApp key is), `backup` says `waiting-token`, so no copy is made in `watch`; (2) the site keeps no row for a server in `backup_copies` (its `agent_id` points at `print_agents`; a change needs a migration), so ניהול ← גיבוי still shows only the old copy and a `live` report is recorded as a `parity` event only; the cutover stage decides where the real copy is shown.
5. **Printing:**
   - The print agent runs today as the logged-on user ("Netiv Print Agent", at logon).
   - The `print` module first runs in `watch`. Discovery reports which printers the service sees.
   - Cutover for printing on 9100 (labels) comes first, printer by printer. While it runs, the old agent is told by the site to skip those printers (a per-printer `owner` field in the printer settings), so a job is never taken twice. The site's job claim is already once-only.
   - Driver printers (A4, the Lexmark fax) move only after a test print at the printer, the owner's check. Until then the old agent keeps them.
   - Jobs wait in the site's queue during a switch, so there is no lost print. The worst case is about one minute of delay.
   - **As built (stage 9, 8.12.2026):** the `print` module is compiled in and runs in **watch**: it looks at the plant's queue every minute without taking a job (`/api/print-agent/jobs` with `peek`, no payload) and reports what it would print (raw 9100, a driver queue the service sees) and why not (the fax, a queue only one user sees, a target that is not a local address). The per-printer owner is `servers.status.printOwner` (no migration): written only by the site (`setPrintOwner`, the owner role, one owner per printer, only a plant printer the server can print: a local IPv4 target or a queue its own discovery shows the service sees; recorded as a `cutover` event), kept through the server's hello and never taken from it. With an owner, the old agent's claim skips that printer's `raw`, `ql-raster` and `png-pages` jobs; the fax on it stays with the old agent. `live` takes only owned printers' jobs of those formats, prints raw from Node and A4 through the C# host (`System.Drawing.Printing`, the old agent's drawing), and reports; unknown is never resent, and the old agent's hello never requeues a server's job. **Not in this stage:** the cutover itself (the screen button and setting `live` on GOLD-SERVER), IPP, and `supplier-print` (stage 12; a supplier's token is refused on this path). Before the merge: the owner's yes and his test print on the fax queue.

### MAIN SERVER (stage 11)

The first plan was "no Hashavshevet role compiled in". Two later answers of the owner's changed that: the program does connect to Hashavshevet (§13 decision 6, "תוכנה אחת עושה הכל"), and on MAIN SERVER the ERP service runs as the Windows account that runs the Hashavshevet tasks there today (§13 open question 2, the owner 7.12 "כן"). Stage 13 compiled the Hashavshevet role in, as read-only discovery. So "without Hashavshevet" now means **off by default**, not absent.

**Decided (stage 11, 8.12.2026, built in 0.10.0):**
- **Pre-ticked:** `main-server` pre-ticks the main server role and printing (printing only when the computer has a printer, as for every profile). Modules: `backup`, `monitor`, `cache`, `files`, `print`, `printers`.
- **Shown, left off:** the Hashavshevet connector is listed on the roles page as this computer's (`PROFILE_OFF_ROLES` in `src/lib/mes/rules/gold-server.ts`, `profilesOff` in `host/src/roles.json`). It is never pre-ticked. Under it the page says: "שייך למחשב הזה, וכבוי בברירת המחדל: מסמנים אותו רק כשהשלב שלו עולה, אחרי אישור של הבעלים. בגרסה הזו הוא רק קורא, ושום דבר לא נכתב לחשבשבת." (`roles.offByProfile`). It can be ticked only where Hashavshevet is installed and its SQL is running (stage 13's rule), and its account page then defaults to the existing account (the owner 7.12).
- **When it is ticked:** the Hashavshevet stages tick it, starting with stage 13 going live, each with the owner's yes. Until then the install on MAIN SERVER leaves it off: no `GoldFlowErp` service, no ERP account and no ERP folder are created, and `setup.json` has `"erpAccount": null`.
- **No ERP write is offered**, ticked or not:
  - the release rule lets the ERP bundle in only with `ERP_PARTS = ["discovery"]`;
  - the closed verb list has no write;
  - the site refuses a `cutover` of `erp-hashavshevet` in every mode (`checkCommand` → `erp-part`), because Hashavshevet moves part by part in its own stages and never by a command from the screen;
  - the server's device token never opens `/api/hash-*`.
- **Not touched:** nothing of `public/hashavshevet/`, `C:\hash`, SQL or the `nhs_` key.
- **The old tasks:** the only old task the program knows is 1.2.3's "GOLD FLOW Host" (a MAIN SERVER does not have it). `hash-scan`, `hash-query`, `hash-backup` and `run.ps1`/`hash-sync.ps1` keep running as today. Each one moves only in its own stage (14–17).
- **The site's profile label:** "MAIN SERVER: שרת ראשי והדפסה; חשבשבת כבוי".
- **Tests:**
  - `gold-flow-server/test/main-server.test.mjs`: the profile, the off list, "no ERP write is offered", and the old-task list;
  - `host/tests/SetupTests.cs` "main-server profile (stage 11)": pre-ticked roles on a MAIN SERVER with Hashavshevet; `core.json` and `setup.json` without ERP;
  - `_test/db/gold-server.test.ts`: the `erp-part` refusal.
- **Install steps:** `docs/ops/server-main-server-install.md`.

### Suppliers, one at a time (stage 12)

1. The supplier (or an admin, with the supplier on the phone) installs the program with a supplier code; roles: supplier printing only.
2. `watch`: the program reports its printers; the connector keeps printing.
3. Cutover per printer, as for the plant: the site's per-printer `owner` moves to the new program, so the connector stops getting that printer's jobs. A test print of a sign and of a delivery note copy ("העתק") at the supplier.
4. When all of a supplier's printers moved, the updater disables the connector's start-up entry. The connector is a per-user program; if it runs under another user, the next connector version (its own last update) stops itself when the site says its printers moved.

### Hashavshevet, part by part (each part: its own stage, its own yes; the writer: two)

**The rules don't change:** writes to Hashavshevet, numbering and money only online; the writer never writes SQL, only interface files that Masofon2 imports; a PO only from `importOrders`; nothing in dry mode is imported.

**Parity, how it is compared:** for the same input, both sides send the site a hash of what they would produce; the site stores the comparison as a `server_events` row of kind `parity` (no new table) and keeps the count per part. Rows from Hashavshevet never go to the site for this, only hashes and counts. A difference resets the count, shows on ניהול → שרתים with both sides' redacted detail, and opens a task.

- **Stage 13, discovery (read-only):** the ERP service and the dedicated account (§2), the roles page's Hashavshevet role, discovery from §4. Compared with `hash-scan.ps1`'s last result. No SQL login beyond the ERP account's own.
- **Stage 14, queries (read-only), replaces `hash-query.ps1`:** for every request the site sends `hash-query`, it sends the same request to the new module; the answers' hashes are compared. Only the old script's answer is used. Bar: every request kind seen at least once and 3 working days with no difference. Then cutover; the old task is disabled. The `sync` trigger (`hash-query` today starts `hash-sync` when the site answers `sync`) moves with it: until stage 17 the new module starts the old writer's task through `old-task start "GOLD FLOW hash-sync"`, added to the updater's list in this version.
- **Stage 15, backups, replaces `hash-backup.ps1` / `-copy`:** both run; the new one writes to its own folder; each backup is checked by `RESTORE VERIFYONLY` and compared with the old by size, database list and date. Bar: 7 nights. Then cutover. The 7-day backup rule holds.
- **Stage 16, the writer in shadow, alongside `run.ps1` / `hash-sync.ps1`:** for each pending note and PO, the new module does the same read lookups (customer keys 10000–19999, existing items, sort codes, prices) and builds HESHIN / ITEMIN / IMOVEIN with the PRM **into `erp\parity\` only**. It **never** writes to the interface folder, **never** runs Masofon2 and **never** marks anything on the site (`/api/hash-sync/*` gets a `shadow` flag that marks nothing). The comparison is byte for byte with the files the old script wrote for the same note (cp1255 bytes, PRM columns, order of files). Only the old script writes. Bar: §13 question 3.
- **Stage 17, the writer live:** only after the bar is met and the owner's own, separate yes. The cutover disables the old task (never deletes it), and the new module writes the files, runs Masofon2 with the same time limits, reads back each document, and reports to `/api/hash-sync/report` exactly as today. Undo is the button: the old task is enabled again and its files and config are untouched. After cutover the old script no longer runs, so there is nothing to compare with; instead, for the first two weeks the screen shows each document's read-back result (document id, lines, quantities, prices, stock), and any failure opens a task as today.

- **Customer accounts, the one SQL write (0.23.0, the owner 13.12.2026, path B):** the exception to "the writer never writes SQL". Masofon2's HESHIN import has failed since 24.11 (`Heshin.prm` missing), so no new customer's account opens. the owner chose a direct row in `dbo.Accounts`: "B רק אם אתה בטוח ובדקת איך ניראות הטבלאות של לקוחות אחרים, ולא תשבש שום דבר!". The accounts study (0.17.0, 14.12, OT2016) showed: 138 columns, ID identity, AccountKey unique, no trigger, foreign key or procedure that writes it, and a customer with no document has no row in any other table, so opening = one INSERT. Part `accounts` of `erp-hashavshevet` (`accounts-open.mjs`): when the site's watch answer says customers wait, the module reads the customer accounts (read only), the site decides each one (link by tax id / exact name, hold when a name is similar, else open with the next key after the office's sequence: 12237 on 14.12), and the host writes each by its own fixed statement (`host/src/Erp/ErpAccounts.cs`): one SERIALIZABLE transaction, the table must have exactly the study's columns, the name column code page 1255, an INSERT right, the key free, no customer account with the tax id or the name; then INSERT … SELECT from the newest sort-100 account (its settings: balance code, currencies, filter, VAT, report codes), our fields from the card, a customer's own data cleared (NULL / 0), read back, commit. As the service's Windows account (the one that runs Hashavshevet's tasks), never `goldflow_read`. Only for a plant whose Hashavshevet link is `live`. Needs the owner's yes on the release card (`Hashavshevet part: accounts`).

### Integration 10.12.2026: one program for every local need (0.13.0, branch `server/integration-1210`)

**the owner 10.12.2026:** "כן תבנה בצורה מסודרת - התוכנה צריכה להחליף את כל הצרכים של האתר על כל מחשב". The stages built out of order (#471 stage 9, #462 stage 11, #468 stage 14, #474 stage 14a, #467 stage 18) are merged in this order on one branch with merge commits, under one version raise (0.13.0), and the two small missing pieces are added. Each part keeps watch → parity → live, and nothing old is switched off until its live mode is proven.

**Duplicates removed in the merge:** stages 9 and 14 each added a "send one line to the core's stdin" to `NodeCore.cs` (`Reply` and `SendLine`): one is kept (`SendLine`), and the print handler uses it. Their supervisor answers (`print-result`, `sql-result`) both go through the supervisor's one `sendTo`. Five version raises (0.10.0 three times, 0.11.0, 0.12.0) became one, 0.13.0, with one «מה חדש» list. Stage 11's test was written before stage 14 existed: `ERP_PARTS` is now discovery + queries (both read only), and still no write part.

**The replacement table (every local need → what replaces it):**

| Need on a plant computer | Old | Module (stage) | Cutover | Status in 0.13.0 |
|---|---|---|---|---|
| Printing signs, labels, notes | `netiv-print-agent.ps1` | `print` (9) | watch → per-printer owner on ניהול ← שרתים → live per printer; the fax after the owner's test print | built, watch |
| Printer discovery | `Get-Printer` in the agents | `printers` (8) | read only, nothing to switch | built |
| Hashavshevet queries | `hash-query.ps1` | `erp-hashavshevet` part `queries` (14) | watch with parity counts → live after the bar and the owner's yes | built in watch; live not built |
| Hashavshevet discovery | `hash-scan.ps1` | `erp-hashavshevet` part `discovery` (13) | read only | built |
| Setup import of customers and items | a file | `erp-read` command (14a) | read only, on request | built |
| Hashavshevet backups | `hash-backup(-copy).ps1` | stage 15 | watch → 7 nights parity → live | **not built** (M) |
| Hashavshevet import (the writer) | `run.ps1` / `hash-sync.ps1` | stages 16 (shadow), 17 (live) | shadow → 10 identical notes → the owner's separate yes | **not built** (L + M) |
| Meals WhatsApp, standby | host 1.2.3 `whatsapp.mjs` | `whatsapp` (6) | `GoldFlowServer.exe cutover whatsapp` | built |
| Meals WhatsApp, primary | `wa.py` + `worker.mjs` on the bots' computer | `whatsapp` + the primary switch (this integration) | watch (standby) → parity (connected, a test sent in 24 h) → live (roles swapped; the bots' computer becomes the standby) | built |
| Attendance export to Adkanit | download adclock.dat on /hours, copy by hand | `adkanit`, role `attendance` (this integration) | watch → parity (matches the hand copy) → live (drops into Adkanit's folder) | built |
| Nightly backup copy | `gold-flow-backup.ps1` | `backup` (7) | watch → live | built in watch; the cutover needs the host to deliver the GitHub token and a server row in `backup_copies` (migration) |
| Uptime monitoring | `gold-flow-monitor.ps1` | `monitor` (7) | watch → live | built in watch; the cutover needs the ntfy topic from the host |
| Files mirror and cache | — | `files`, `cache` (10) | watch (count only) → live | built |
| Offline copy | — | `offline` 7a (18); 7b (19) | off until ticked; the LAN port is the owner's yes | 7a built; 7b **not built** (L ×2–3, migration) |
| Entrance clock QR | `GoldFlowKiosk.exe` (or `kiosk.html`) on the XP at the entrance, by the XP's own clock (drifts ~7 s an hour) | `kiosk`, role `kiosk` (0.20.0, the owner 13.12) | nothing to switch on the server: the XP opens `http://<server>:8788/start/<id>` instead of the exe, after the owner's yes on the cutover plan | built |
| Supplier printing | `GoldFlowConnector.exe` | `supplier-print` (12) | per printer | **not built** (M) |

**Attendance export, as built (`app/src/adkanit.mjs`, `modules/adkanit.mjs`, site `lib/mes/gold-server-adkanit.server.ts`):** the site stays the only place a batch is made (who, which days, which punches). `GET /api/server/attendance-exports` (a plant computer with the `adkanit` module, and only while the plant's attendance module is on) lists its own plant's batches since a moment, oldest first, with the sha256 of the stored bytes, and gives one file by id. The module keeps each batch under `<data>\adkanit\batches\<id>.dat` after checking the sha256 (`watch`); in `parity` it also counts a batch matched when a file in `compareDir` (where the person copies by hand today) has the same bytes; in `live` it writes `adclock.dat` into `dropDir`: oldest first, one at a time, only when no `adclock.dat` is waiting there (Adkanit takes it away on import), as a temporary name then a rename, and only batches made after the module first ran live (the earlier ones were copied by hand), so a batch is never delivered twice. The folders are set on the computer (`settings.adkanit` in `config\core.json`), never by the site. Tests: `test/adkanit.test.mjs`, `_test/db/server-adkanit.test.ts`.

**Meals primary, as built (`src/modules/meals/rules/primary-cutover.ts`, `setMealsPrimary`, ניהול ← ארוחות):** the switch swaps the roles in `meal_relay_workers`; no program on the bots' computer is stopped. The owner of the home plant only, with a reason (logged with before / after), and only when the program's worker (`gold-server`) is connected now and a test message from it was sent in the last 24 hours. Undo is the same button. A new standby key made on the same screen puts the program back to standby. Tests in `_test/db/meals-relay-standby.test.ts`.

### Local needs 13.12.2026 (0.15.0; the owner: "כל מה שלוקאלי ... בתוכנת השרת ובאשף")

Every local need of the site is set up by GOLD FLOW Server's own setup, never by hand on one computer. This version adds:

- **Time source** (`host/src/Setup/TimeSource.cs`, the setup's tick "מקור זמן למחשבי המפעל", plant computers, off by default). On: Windows Time serves NTP (`TimeProviders\NtpServer` Enabled 1), `AnnounceFlags` 5, the service starts with Windows (through the Service Control Manager), and the computer takes its own time from `time.windows.com, pool.ntp.org` unless it is in a domain (`NT5DS`: the domain's hierarchy is kept). One inbound rule: UDP 123, service `w32time`, `LocalSubnet`, domain + private (COM, no netsh). Every value is saved first in `config\time-source-before.json`; unticking puts back exactly that (a missing value is deleted again) and removes the rule. It is the host module `time` (`SERVER_MODULES`, `SelfTest.HostModules`): hello reports `status.modules.time.state` running / failed. The self-test has a `time` line, and its `clock` line now measures against `POST /api/server/time` (the site's own ms, no token, no database), the shortest of 3 round trips: with the time source ticked, more than 2 s off after the measurement's uncertainty is **red** (not blocking); without it, 2 minutes is yellow as before; an older site without the address falls back to the Date header.
- **Adkanit's page** (stage 23, `host/src/Setup/AdkanitSetup.cs`, wizard page after the data folder, only with the attendance role): mode watch / parity / live, the drop and compare folders (picker or typed; a local path or `\\computer\share\folder`; both on one computer), "בדיקה". A local drop folder: the folder's rules read for LocalService's token groups (list + add file + delete), and the tick "לתת לשירות הרשאת כתיבה" adds ONE explicit ACE (LocalService, Modify, to the folder and its files) — the only ACL change outside `RootDacl`, held by `test/setup-catalog.test.mjs`; the setup remembers the folder (`setup.json` `adkanit.grantedDir`) and takes exactly that ACE back when the folder changes or the role is unticked. A share: LocalService has no identity on the network, so the account and password are sealed (DPAPI, `secrets\adkanit-share.bin`) and the host connects the share itself every 10 minutes (`WNetAddConnection2`, no drive letter; the module, a child of the service, writes through that logon session's connection). `core.json` gets `settings.adkanit` = mode, folders, `share`; never the account or the password. The module checks its folders as the service at start and hourly (`probe()`: a probe file written, renamed, deleted; never `adclock.dat`) and reports `folders` in its state: the self-test's `adkanit` lines and hello (`folders.drop` / `folders.compare` words only, never a path).
- **7A, the copies for real:** the ticks "עותק חי של קבצי האתר והנתונים" (`settings.files.mode` live, else watch as before) and "עותק לא מקוון במחשב הזה" (the `offline` module with `lan: false`: the copy, no page, no firewall rule), both under the main server role. Hello now carries, beside each module's state, a closed list of facts (`HostRuntime.HelloFacts`): files / cache (mode, files, bytes, capBytes, remote counts, lastSyncAt, exportDay), offline (lan, snapshotAt, lastPullAt, day, jobs, notes), backup (mode, kept, latestDay, totalBytes, freeBytes), adkanit (mode, batches, matched, delivered, newest, folders). Never a path.
- **8B, encrypted at rest, part 1:** the setup reads BitLocker on the data folder's drive (WMI `Win32_EncryptableVolume`, administrators only) into `config\at-rest.json`; hello reports it as `status.security` `{ bitlocker: on | encrypting | off | unknown, drive, at }`; the self-test's `at-rest` line is green when on and yellow (with how to turn it on) when off. Whether the program also encrypts the copies itself is the owner's choice (it would bind a copy to this computer's key).

### The entrance clock (role `kiosk`, 0.20.0; the owner 13.12.2026: "everything local in the server software", plan items 1, 5 and 8C)

- **Why:** the XP at the entrance drew the code by its own clock, which drifts about 7 s an hour; the site accepts ±2 steps (30 s), so scans were refused until someone set the clock. The server draws the code by the **site's** time instead.
- **Site:** `GET /api/server/kiosks` (`lib/mes/gold-server-kiosk.server.ts`), only a plant computer whose `kiosk` module is on (`serverMayCall`), only while the plant's attendance module is on, only its own plant: the live clocks (not revoked, up to 20) with their secrets (the same as kiosk.txt; opened from `secret_sealed`), the punch address (`<site>/punch`, from the host the server reached), `now` in ms, and the plant's clock servers (`modules ? 'kiosk'`, first ring first, then by pairing). Read only. Test `_test/db/server-kiosk.test.ts`.
- **Server:** `modules/kiosk.mjs` pulls at the token and every 15 minutes, keeps `<data>\kiosk\kiosks.json` (the data root's rights are checked at every start) so a restart without internet keeps the QR, and takes the offset site − middle of the round trip when the round trip is ≤ 5 s. The LAN listener is its own, port 8788: the modules are separate processes and the offline page holds 8787.
- **The page (8C):** `/kiosk/<id>` has no script at all: the QR (the `qrcode` package, ECC M) as a table with colspans, `<meta http-equiv="refresh">` 0.4 s after the next step by the browser's relative timer (the XP's clock plays no part), `?px=` 4–30. `/start/<id>` is the entrance computer's page: an ES3 frame that probes `/alive.gif?k=<id>` on each server in the site's order every 15 s, shows the first that answers and goes back to the first one when it answers again; it holds no secret. LAN peers only, GET/HEAD only.
- **Setup:** the role "שעון כניסה (QR)" is pre-ticked on the `gold-server`, `main-server` and `customer-default` profiles; ticked, the setup adds the rule "GOLD FLOW Server entrance clock" (TCP 8788, `LocalSubnet`, `node.exe`, domain + private), unticked removes it (`host/src/Setup/KioskFirewall.cs`).
- **The site's screen:** ניהול → שעון נוכחות shows per clock the start link of the first server and each server's own page with its state from hello (`status.modules.kiosk.state`, `listening` = up).
- **Not in this stage:** changing the XP (the cutover plan is shown to the owner first); a downloaded start page kept on the XP for when both servers are down.

---

### The CI runner (role `ci`, 0.21.0; the owner 14.12.2026: "תבנה תוכנית בדיקות ב gold server", plan approved on its card 09:09 UTC)

The GitHub Actions budget ran out on 14.12, which stopped CI, db-read, backups and ops-watch. The role puts GitHub's own runner on GOLD SERVER:

- **Gold Letter's own, never a customer's.** `roles.json` `"vendorOnly": true`: the roles page shows it only where the site's profile names it.
  Today that is `gold-server` in `profilesOff`, so the role is offered but left off, with its own line (`roles.offByProfileCi`). A customer's plant never sees it.
- **Needs:** WSL2 (Windows build 19041+, so not MAIN SERVER on Server 2019), 8 GB of memory, 40 GB free on C:, and a runner registration
  token from `https://github.com/boshlatznik/GOLD_MES/settings/actions/runners/new`. The token is valid for one hour and goes to the script on
  stdin only (`--ci-token-stdin` when silent).
- **Install** (`Setup/CiRunner.cs`, the last step of apply, up to 40 minutes, a failure is reported and never stops the setup). The scripts are
  embedded in the exe (`gold-flow-server/ci-runner/`) and written to their own root, `%ProgramData%\GoldFlowCI`, away from GOLD FLOW Server's
  folders. `install.ps1` does the following:
  - installs WSL if it is missing (exit 3010: restart Windows);
  - creates the local account `gf-ci` (not an administrator; random password held by the Task Scheduler; "log on as a batch job");
  - imports Ubuntu 24.04 (pinned, sha256 checked) as `GoldFlowCI` under gf-ci;
  - runs `provision.sh` as root in it. That registers 2 runners with the label `gold-ci` under a user `runner` with no sudo. It turns off
    automount and interop (no Windows drives, no Windows programs). It closes the plant's network at every boot (private, link-local and
    CGNAT ranges, IPv4 and IPv6), so jobs reach only the Internet and DNS through the WSL gateway. A job-started hook empties the work folder;
  - writes `.wslconfig` (memory: a quarter of RAM, 4 to 8 GB; half the processors);
  - creates the task "GOLD FLOW CI runner": at startup, as gf-ci, priority 7, restarted every minute.
- **Watch:** `gf-ci-run` writes `gf-ci alive <epoch> <alive>/<count>` every 5 minutes to `logs\runner.log`, which LocalService can read.
  The host reports the host module `ci-runner` in hello (`running`, `starting`, `failed`, `stopped`, `needs-setup`). The self-test line is
  yellow, never red, because the plant never depends on it.
- **What runs there:** only the jobs `scripts/ci-runner-routing.mjs` lets follow the repository variable `CI_RUNS_ON`. Those have no
  repository secret, no sudo or apt, and no Windows. Unset, they stay on GitHub-hosted `ubuntu-latest`.
- **Unticked:** `remove.ps1` removes the task, the distro, the account with its profile, and the root. GitHub drops the offline runner after 14 days.

## 11. Lessons from GOLD-SERVER on 1.12, designed out

| What happened (1.12.2026) | Why | Designed out by |
|---|---|---|
| `host-agent.ps1` began with two BOMs; PowerShell 5.1 saw a character before `<#` and the task exited 1 before any log (fixed in 1.2.1) | the file was saved through a tool that added a BOM to a file that had one | **The new program runs no `.ps1`.** The services, the updater, discovery and the Hashavshevet part are compiled C# or bundled JS. For the `.ps1` files still served until their cutover, the existing test stays and is widened: exactly one BOM where required, never two (`scripts/gold-host/host.test.mjs` already checks `public/**/*.ps1`). |
| `icacls … /T` after `/inheritance:r` left files with **empty DACLs**; nobody, administrators included, could read them (fixed in 1.2.2) | an ACL tool run file by file, in the wrong order | **No `icacls` at all.** The installer sets one explicit, protected DACL (SDDL) on each **root** folder, and every child inherits. The C# host checks it at every start and in the self-test: it reads back the DACL of every file and turns red on an empty DACL or a missing SID. The CI install test (stage 3) runs the real installer on a Windows runner and asserts the same. |
| Windows PowerShell 5.1 `Set-Content -Encoding UTF8` wrote `config.json` **with a BOM**, and `JSON.parse` crashed (fixed in 1.2.3) | PS 5.1's "UTF8" means UTF-8 with BOM | Config is written only by C# (`new UTF8Encoding(false)`) or Node, never by PowerShell. Every reader strips a leading BOM anyway. A test writes config with and without a BOM, and the self-test flags any config file that has one. The Hashavshevet files keep their own encoding (cp1255), written by one tested function. |
| The WhatsApp QR showed on the site **only after the worker's first contact with the site**, so an install that couldn't reach the site looked like "nothing happens" | state existed only on the site, and the server row was created by the module's first call | Pairing happens **in the wizard, before any module starts**, so the `servers` row exists from the first second. Every module reports its state **at start**, not at its first job poll. The status window shows every state locally (including the QR) even when the site can't be reached, and says why ("אין חיבור לאתר: proxy / DNS / שעון"). |

**The general rule taken from all four:** every failure must be visible on the computer itself, in Hebrew, in the status window and in the Event Log, before anyone has to look at the site.

---

## 12. Stages (each one a PR a fresh session can build)

Size: S (≤ 1 day), M (2–3 days), L (a week). Model tier: **top** = the strongest model available (security, installer, Windows internals, Hashavshevet); **standard** = the regular model (screens, i18n, tests around existing code). Everything a computer fetches is an agent change: it needs the owner's yes quoted before the merge, the label `agent-approved` and a raised version; the release after that merge is automatic (§7).

| # | Stage | Size | Tier | Touches | Needs the owner |
|---|---|---|---|---|---|
| 0 | This spec, and this revision with the 1.12 decisions | S | top | `docs/specs/` | review by the CTO |
| 1 | **Built (#291).** Skeleton: `gold-flow-server/` with the C# service host (`ServiceBase`, Job Object, pipe, Event Log, ACL check, version resource), Node core (supervisor, config without BOM, logs, redaction), esbuild bundling, a Windows CI job, the false-positive build tests (no packer, no obfuscation, version resource read back), and the gate extended (`ci-classify`, `agent-gate` BUNDLES/VERSIONED + tests). No installer, nothing published. | L | top | new folder, `scripts/ci-classify.mjs`, `scripts/agent-gate.mjs`(+test), `.github/workflows/ci.yml` | none (nothing reaches a computer yet) |
| 2 | **Built (#299, migration 0324).** Site: pairing (plant and supplier codes, `kind`, `partner_id`), tokens, hello, commands, events, releases with urgency; the supplier scope on `/api/print-agent/*`; the ניהול → שרתים screen (he/en) | L | top | `src/`, **one additive migration**, i18n, DB tests in `test:db` | **migration on production**; `GOLD_SERVER_TOKEN_SECRET` set by the owner |
| 3 | **Built (#333) as an MSIX package for the Store, not Inno Setup (§1 "The installer as built").** Installer: Hebrew RTL/English wizard, pairing page, **roles page** with requirements and profile defaults, data drive, per-role settings pages, services, ACL by SDDL, self-test page, status window ("שינוי תפקידים"), uninstall; the CI install test on a Windows runner (silent install per role set, self-test green, uninstall clean) | L | top | `gold-flow-server/installer`, `host/` | none to merge (nothing published yet) |
| 4 | **Built (#338); the release key waits for the owner (`release/KEY.md`). As built: no updater service, the Store updates the exe and node.exe (§7 "As built").** Updates: `server-release.yml` (automatic, `main` only, PR label re-check), Ed25519 manifest as the only trust anchor, Blob publish, urgency rollout (critical: all at once; normal: GOLD-SERVER then 24 h), health gate, rollback, pin, key-rotation runbook, Defender submission summary; the test that no `public/hashavshevet` file is in the package | L | top | workflow, `host/` updater, `src/` release endpoints | **the owner creates the release key and sets the secret**; first publish = agent change |
| 5 | First install on GOLD-SERVER (profile `gold-server`, all modules `watch`); freeze `public/gold-host/` | S | standard | docs, profile | **agent change**: the owner's yes; the owner runs the installer and types the code |
| 6 | **Built (see the PR; waits for the owner's yes).** `whatsapp` module and the 1.2.3 cutover (§10) | M | top | `app/modules/whatsapp`, updater list | **agent change** |
| 7 | **Built (see the PR; waits for the owner's yes; the cutover is not in it, "As built (stage 7)" in §10).** `backup` (D:, 7 days, cap) + `monitor`, side by side and their cutover | M | standard | modules, `/api/gold-host/backup` accepts the server token | **agent change** |
| 8 | **Built (see the PR; waits for the owner's yes).** `printers` discovery (local + opt-in network), only under a printing role | M | standard | `host/` WMI, discovery endpoint, screen | **agent change** |
| 9 | **Built (0.11.0; waits for the owner's yes and a test print on the fax queue; no cutover in it, "As built (stage 9)" in §10).** `print` module: 9100 first, then driver printers; per-printer owner; cutover from the print agent | L | top | module, `host/` printing, `/api/print-agent/*` | **agent change**; the owner's test print on the fax |
| 10 | **Built (0.8.0; waits for the owner's yes).** `cache` + `files` mirror + exports, side by side with host 1.2.3 in watch mode (no cutover): `app/src/modules/cache.mjs`, `files.mjs`, `GET /api/server/files` (list with `since`, one file, one table page of a closed list, plant computers with the `files` module only), the screen shows files, bytes, last sync, last export and errors. Files are mirrored under their own pathname, not through the cache; the order of what is dropped over the cap is the export days older than 7 only until stage 7 brings the verified-backup list | M | standard | modules, one read-only list endpoint | **agent change** |
| 11 | **Built (0.10.0; waits for the owner's yes).** MAIN SERVER install, profile `main-server`. The row said "no Hashavshevet role compiled in"; after §13 decision 6 and question 2 (the owner 7.12) it is: main + printing pre-ticked, the Hashavshevet role shown as this computer's and **off by default** until its stages go live, and no ERP write offered (§10 "MAIN SERVER (stage 11)") | S | standard | profile, `PROFILE_OFF_ROLES`, the site's `erp-part` refusal, tests that it has no ERP write, `docs/ops/server-main-server-install.md` | **agent change** |
| 12 | External supplier profile: `supplier-print`, supplier pairing from /centers, the program refuses non-supplier modules, the supplier endpoint list enforced and tested, the guide for suppliers, cutover from the connector per supplier, the connector's last version | M | top | module, `src/` (/centers card, print-agent scope), `public/supplier-connector` (last version) | **agent change**; first supplier install = sending outside: the owner's yes |
| 13 | **Built (see the PR; waits for the owner's yes).** Hashavshevet: the ERP service (`GoldFlowErp`, dedicated account, SCM password, pipe), the roles page's Hashavshevet role, read-only discovery; the gate's `Hashavshevet part:` check | M | top | `host/Erp*`, `erp-hashavshevet` discover, `scripts/agent-gate.mjs`(+test) | **Hashavshevet part: the owner's yes**; the owner chooses the account (§13 q2) |
| 14 | **Built in watch mode (0.10.0; see the PR; waits for the owner's yes; the cutover is not in it, §4 "As built (stage 14)").** Hashavshevet queries: port of `hash-query.ps1` (read-only), parity, cutover; the `sync` trigger | M | top | module, updater list, `/api/hash-query` parity | **Hashavshevet part: the owner's yes** |
| 14a | **Import read (0.12.0, builder J; waits for the owner's yes).** A new plant's setup imports customers and items from Hashavshevet: server verb `erp-read` (closed list; args rebuilt from kind customers/items, page 0–199, company), queued only for the plant's own online plant server with `erp-hashavshevet`, never in hello, taken by the ERP module's watch call; two fixed SELECTs + the company list (`app/src/erp-hashavshevet/erp-read.mjs`, 500 rows a page, through the host's read-only SQL of stage 14), the page posted to `/api/server/erp-rows` (only that module), kept in `erp_read_pages` (migration 0356) for that plant, handed to the import pipeline (`importRows`, source `hashavshevet`, default mapping in `erp-read.server.ts`). No row in any log. | S | top | module, `/api/server/erp-rows`, setup import step | **Hashavshevet part: the owner's yes** |
| 15 | Hashavshevet backups: port of `hash-backup(-copy)`, parity (7 nights), cutover | M | top | module | **Hashavshevet part: the owner's yes** |
| 16 | Hashavshevet writer **in shadow**: port of `run.ps1`/`hash-sync.ps1` building files into `erp\parity\` only, `/api/hash-sync` `shadow` flag, byte-for-byte parity on real notes; the old script still the only writer | L | top | module, `src/` hash-sync shadow + parity, tests | **Hashavshevet part: the owner's own yes** |
| 17 | Hashavshevet writer **live**: cutover after the parity bar; the new module writes and runs Masofon2; undo button | M | top | module, updater list, screen | **Hashavshevet write: the owner's own, separate yes**, after the bar is met |
| 18 | **Built (in the integration, 0.13.0; off until ticked; waits for the owner's yes for the LAN port).** Offline 7a: read-only copy, LAN page, firewall rule | L | top | module, snapshot endpoint, updater firewall verb | **opening a LAN port**: the owner's yes |
| 19 | Offline 7b: queued actions, replayed once | L ×2–3 | top | module, `offline_actions` migration, idempotent API | **migration**; its own yes after 7a has run |
| 20 | Customer readiness: public download page with SHA-256, install guide (he/en) with the SmartScreen steps and screenshots, customer profile, the Defender submission routine written down | M | standard | `public/` page, docs | first customer install = sending outside: the owner's yes. **Built 7.12:** the drawn Windows guide on `/downloads` (`SERVER_GUIDE`, `components/install-guide.tsx`), `docs/ops/server-defender-submission.md`, `docs/ops/server-customer-profile.md`; not built: the SHA-256 value on the page (the release job would have to publish it), a public page outside the login, the PDF |
| 6a | **Built (integration 10.12, 0.13.0).** Meals WhatsApp primary: GOLD FLOW Server takes the primary role from the bots' computer (`wa.py`), which becomes the standby; watch → parity → live, undo (§10 "Integration 10.12") | S | standard | `src/modules/meals` | **agent change** (part of the release) |
| 22 | **Built (integration 10.12, 0.13.0).** Attendance export to Adkanit: role `attendance`, module `adkanit`, `GET /api/server/attendance-exports`; watch → parity → live (§10 "Integration 10.12") | S | standard | module, one read-only endpoint | **agent change** |
| 23 | **Built (0.15.0, 13.12.2026; "Local needs 13.12" in §10).** The setup's page for the attendance role (the drop and compare folders, a folder picker, the write right for LocalService on Adkanit's folder checked, a folder on another computer with its share account) instead of editing `core.json` | S | standard | `host/src/Setup`, `Ui` | **agent change** |
| 24 | Backup and monitor cutover: the host delivers the GitHub token and the ntfy topic (`secrets\<module>.bin`), a server row in `backup_copies` (additive migration), the cutover button. **Backup part built (0.19.0, 13.12.2026, plan item 9; the owner: "להכניס לתוכנת השרת"):** the token typed in the setup's roles page, sealed (`secrets\backup.bin`, `Setup/BackupSetup.cs`) and handed to the module only; the tick "this computer keeps the plant's backup copy" = `settings.backup.mode` live (the cutover button); 14 days; hello carries `latestDay` / `newestAt` / `why`. **No migration:** the server's row is its own `servers` row (`status.modules.backup`); `rules/backup-health` `LOCAL_BACKUP_COPIES` puts a live server in place of the old script's `backup_copies` row of that plant for ops-watch, incidents, the ops center, the backup page and the wizard's step 5 (>36 h = red). The monitor's ntfy topic: not yet | M | top | `host/`, modules, `src/`, one migration | **agent change**; **migration** |
| 21 | Retire the old agents: 1.2.3, the print agent, the connector, the Hashavshevet scripts and tasks; their folders | S | standard | cleanup | **delete**: the owner's yes |

**Numbering:** the CTO's briefs count one higher from stage 2 on (the CTO's "stage 4, the installer" is row 3 here, "stage 5, updates" is row 4, "stage 7, WhatsApp" is row 6). The site connection module (token, `hello`, events, `latest` to the host) is not a row of its own: it is built before row 6, because every module that talks to the site needs its token.

Stage 1 and stage 2 can run in parallel; 3 needs 1; 4 needs 2 and 3; 5+ needs 4. Stage 12 needs 9. Stages 13–17 run in order, each after the one before is live. Stage 20 can start after 4 (the guide is needed for our own installs too). Each stage raises the version in `gold-flow-server/version.json`. If a module fails, the other modules must keep running.

---

## 13. Decisions, the owner 1.12

| # | The question in the first version | the owner's answer | What it changed |
|---|---|---|---|
| 1 | Build the program as described | yes (he gave details on how) | — |
| 2 | Code signing (a payment) | "תוותר" | no certificate, no payment; old stage 1 removed; §8 rewritten for unsigned; the signed manifest is the only trust anchor (§7) |
| 3 | Unsigned builds only on our two servers | "אצל כולם כך יהיה" | unsigned everywhere, customers and suppliers included (§8) |
| 4 | A click on GitHub per release | "אם הוא בדוק העדכון יעודכן" | a release that passed CI and the install test goes out by itself; the owner's yes on the PR before the merge stays (CLAUDE.md) (§7) |
| 5 | GOLD-SERVER first, then MAIN SERVER after 24 h | "תלוי כמה הוא חשוב" | an urgency on each release: critical = all at once with health gate and rollback; normal = GOLD-SERVER first, the rest after 24 healthy hours (§7) |
| 6 | MAIN SERVER without Hashavshevet | "התוכנה צריכה גם להתחבר לחשבשבת! … תוכנה אחת עושה הכל" | the program connects to Hashavshevet and is also the external supplier's program (§2, §4, §5a); MAIN SERVER still starts without it (stage 11), Hashavshevet comes part by part (stages 13–17) |
| 7 | Hashavshevet scripts stay, the program only watches | "לא, התוכנה תחליף הכל" | the program replaces every agent, with parity before each cutover (§10) |
| 8 | Network printer search on for us, off for customers | "יהיה צורך בבחירה של פעולות שאתה רוצה לבצע עם התוכנה, זה יהיה אשף התקנה, אתה תתקין בכל מחשב / סרוור את מה שנדרש עבורו" | the roles page; printer search only under a printing role, network search a separate tick (§1, §4) |

**Unchanged hard rules:** every Hashavshevet part is its own stage and its merge needs the owner's own yes; a production migration, an agent change, a delete and sending outside wait for the owner; writes to Hashavshevet, numbering and money are online-only.

### New open questions (yes / no)

1. **Smart App Control.** **the owner 7.12: "פשוט מפעילים למרות אזהרה".** Decided by the CTO: the guide shows "Run anyway" for SmartScreen; the Store-signed MSIX passes Smart App Control, so no computer is turned away and no one is told to switch it off. A build installed outside the Store on a computer where Smart App Control blocks it waits for the Store package.
2. **The Hashavshevet account on MAIN SERVER.** **the owner 7.12: "כן".** The ERP service runs as the Windows account that runs the Hashavshevet tasks there today; no `goldflow-erp` account on MAIN SERVER (stage 13).
3. **The bar for the writer to go live.** The new import replaces `hash-sync.ps1` only after 30 real delivery notes in a row with byte-identical files, over at least 5 working days, including at least one new customer and one new item, and then your separate yes. Is that the bar? **כן / לא** **the owner 7.12: "מספיק 10 תעודות לא תלוי במספר הימים".** The bar is 10 real delivery notes in a row with byte-identical files, with no minimum number of days, then the owner's separate yes (stage 17).
