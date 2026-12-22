# One app: GOLD FLOW on the phone, for every role (plan, phase 1)

**Owner's words (the owner, 2.12.2026):** "The whole plan is that everything is seen and run through the app, including scanning pallets / notes / signatures / cartons. Upgrade the app so it contains everything."

**Status:** approved by the CTO 2.12. No push provider for now (polling + a reserved hook). The bridge contract is `docs/specs/one-app-bridge.md`. The Android shell is built by a separate session in `GoldFlowDriver/gold-flow-driver`.

**Hard rules (every stage):**
- Everything new sits behind the plant module **`new_app`** (`src/modules/registry.ts`), the one switch (SKILL.md "The new phone app is ONE switch"). With it off, the app on the drivers' phones behaves exactly as v1.0.21 does today, and every new endpoint answers 404.
- A new APK version reaches the phones only by self-update, and is **published only on the CTO's explicit go (the owner's yes)**. Building and testing it is ours; publishing is not.
- Worker screens and the app's own texts in he / en / th / hi (`t()` on the site, `strings.xml` in the app).
- Migrations additive, number checked against `main` and every open PR (today `main` ends at 0329; no open PR has one → **0330**). A PR with a migration is not self-merged.
- No real names, phone numbers or customer data in git, tests or sketches. Sketches use invented data.

Sketches (390 × 844, Hebrew, invented data), sources in `docs/screens/one-app/src/`:

| File | Shows |
|---|---|
| `docs/screens/one-app/login.png` | one sign-in screen: a user (name + PIN / password) or "truck phone" (paired device, as today); language buttons |
| `docs/screens/one-app/home-warehouse.png` | the warehouse keeper's home: one big "scan" that recognises what it reads, and a tile per flow |
| `docs/screens/one-app/scan-truck.png` | native scanner, continuous, loading pallets onto a truck, each row's queue state |
| `docs/screens/one-app/receive.png` | pallet receive against a purchase order: supplier note photo + GS1 pallet labels |
| `docs/screens/one-app/sign-pad.png` | the shared 3/4 signing pad, offline, kept in the queue |
| `docs/screens/one-app/queue.png` | the offline queue: everything waiting, sent, or refused with the reason |
| `docs/screens/one-app/home-owner.png` | owner home (live map, today's numbers) with the role switch |

## 1. What exists today (and is reused)

| Piece | Where | Reused for |
|---|---|---|
| Native Android app "GOLD FLOW נהג" v1.0.21: pairing (request + office approval, or manager code), the day's route, foreground location service, offline signature queue, start on boot, self-update from `DRIVER_SITE/version.json` | repo `GoldFlowDriver/gold-flow-driver` | the shell. Same package name and signing key, so v2 installs over v1 and keeps the pairing |
| The app's WebView page `public/driver-app/home.html` and its bridge `window.Driver` (`api`, `scan`, `plan`, `status`, `here`, `sign`, `openNote`, `waze`, `call`, `installUpdate`, …) served by `src/lib/mes/driver-app.server.ts` | site | proof that "native shell + site page + bridge" already works on the drivers' phones; the driver screen stays as it is |
| `/m` (owner home with the live map, dispatcher home), `/m/warehouse` (scan onto truck), roles from `rules/mobile-roles.ts`, `api/mobile.ts` | site, behind `new_app` | the role homes inside the app |
| Pallet scan into note drafts (`/ship-scan`, `scanPalletCore`, cartons `api/ship-cartons.ts`), notes signing (`/ship-sign`, `rules/sign-many.ts`), the shared 3/4 pad (`components/sign-pad.tsx`, `public/driver-app/sign-pad.js`), receive by scan (`/receive/scan`, `server/receive-scan.server.ts`), paper receive (`/receive/paper`), POD photos (`/api/driver/photo`, `pod_photos` in Blob) | site | every scan flow; no business rule is written twice |
| Sign-in: Better Auth, user name + password, 4-digit PIN allowed for workers (`rules/worker-login.ts`), worker language saved per user | site | the app's user sign-in is the site's own `/login` |

What is missing today: the native camera scanner is used only by the driver screen; a warehouse keeper, the office and the owner use Chrome (web camera scan, no offline queue, no background, no push); there is one app per role-type (driver phone, tablet app, browser).

## 2. Architecture (recommended): native shell + the site's `/m` screens in a WebView + a JS bridge

```
┌──────────── GOLD FLOW app (Android, one APK) ────────────┐
│ native shell                                             │
│  · sign-in mode: user (site session cookie) | truck phone (device key, as today)
│  · location service (unchanged)    · camera + barcode (CameraX + ML Kit)
│  · document photo (crop/straighten) · offline queue (SQLite + WorkManager)
│  · self-update (unchanged + channel) · push (stage 6, decision §9)
│                                                          │
│  WebView ── loads https://<site>/m (user) or the existing driver home (truck phone)
│     ▲  window.GoldApp  (new bridge)   window.Driver (kept, unchanged)
└─────┼────────────────────────────────────────────────────┘
      │ HTTPS: the same server functions + /api/app/* (idempotent actions)
      ▼
   GOLD FLOW site (rules, permissions, languages, audit) ── Neon
```

**Why this and not a fully native app:**

1. **One place for the rules.** Every flow above already lives on the site with its checks (stock limits, one customer per note, supplier scope, `new_app`, LOGIX switches). A native rewrite would copy hundreds of rules into Java and drift; every SKILL.md rule would have two homes.
2. **Screens update with every deploy, no APK.** A change to a screen reaches every phone at the next navigation (the site's own version reload). An APK needs the owner's yes and a rollout each time; with the WebView only the shell (camera, queue, location, update) needs a release, and that changes rarely.
3. **It is already proven on these phones.** The driver app is a WebView page with a bridge today (v1.0.21, `window.Driver`).
4. **Languages and permissions come for free:** `t()` with he / en / th / hi, `canOpen`, `requireModule`, the same session.
5. **Native only where the web is weak:** continuous barcode reading (ML Kit is far faster than the web camera, reads GS1-128 / Code 128 / QR / EAN, works with gloves and in the yard, torch, vibration), document photos, background location, a durable offline queue, push, self-update.

**What a fully native app would give and why it isn't worth it now:** a nicer feel offline and on slow phones. Covered by native capture screens for the moments without reception (§5), at a fraction of the cost.

**Risks and answers:**
- *No reception → the WebView page can't load.* The shell detects it and opens its own small offline screens (scan / photo / sign) that write to the same queue (§5). The driver already works like this (`D.sign` falls back to the app's own screen).
- *A site bug breaks the phone screens.* The shell keeps working (queue, location, update), and the site has its own rollback.
- *WebView of an old Android.* Minimum Android stays as v1.0.21's; the Android System WebView updates from Play.

## 3. Sign-in and the home by role

- **Two ways in** (sketch `login.png`):
  - **User:** the site's `/login` inside the WebView (user name + password or a worker's 4-digit PIN, the existing auth). The cookie is kept by Android's `CookieManager`, so the app stays signed in. The language picked there is the user's, as on the site.
  - **Truck phone:** pairing exactly as today (request to the office, or the manager code), device key, no user. The driver's home is today's `home.html`.
- **Role decides the home** (`rules/mobile-roles.ts` extended, pure, tested):
  - paired truck phone → driver home (unchanged);
  - warehouse keeper (`canScanPallets`, or the storekeeper grant) → `/m/warehouse` (sketch `home-warehouse.png`);
  - dispatcher (admin / production) → `/m` dispatcher home;
  - owner / manager → `/m` owner home (sketch `home-owner.png`);
  - office (admin without dispatch, sales, prepress) → new `/m/office`: tasks, mail orders to approve, notes to sign, "scan a note";
  - several roles → the switch at the top (exists on `/m`).
- Drivers stay device-paired (the location service belongs to the truck, not to a person). A user who is also a driver signs in on a truck phone with the truck mode, as today.
- A supplier user (`members.partner_id`) gets only what `PARTNER_SCREENS` allows (station, queue, scan its pallets, supplier-sign). Trial plants: no app.

## 4. The bridge `window.GoldApp`

A new object, next to `window.Driver` (kept byte for byte for the driver page). Every call is async: the page passes a request id, the shell answers through `window.__goldApp(id, result)`. The site wraps it in `src/lib/app-bridge.ts`:

| Call | Native | Web fallback (same screen in Chrome) |
|---|---|---|
| `capabilities()` | `{ version, scan, photo, sign, location, queue, push }` | `null` (not in the app) |
| `scan({ kinds, continuous, title })` → stream of `{ text, format }` | CameraX + ML Kit, continuous, torch, vibrate, beep; formats QR, Code 128, GS1-128, EAN-13 | today's web camera scanner |
| `photo({ max, document })` → `{ files: [{ id, size }] }` | camera with edge crop / straighten for documents, shrunk to 1600 px | `<input capture>` / `tablet-camera` |
| `sign({ title, lines })` → `{ png, name }` | the 3/4 pad (same numbers as `rules/sign-pad.ts`), used offline only | `components/sign-pad.tsx` (online the web pad is used in the app too) |
| `location()` → `{ lat, lng, at, accuracy }` | fused location | `navigator.geolocation` |
| `enqueue({ action, body, files })` → `{ clientId }` | writes to the queue (§5) | sends at once; refuses when offline |
| `queue()` / event `queueChanged` | queue state for the badge and the queue screen | empty |

The site decides everything else. The shell never interprets a barcode: it hands the text to the page, which sends it to the existing parser (`jobFromScan`, `parsePalletCode`, `scanKind`, `rules/scan.ts`).

## 5. Every scan flow in the app, and the offline queue

| Flow | Screen | Server core (exists) | Queue action |
|---|---|---|---|
| Pallets onto a truck | `/m/warehouse` (sketch `scan-truck.png`) | `scanOntoTruck` (`api/mobile.ts`), same-content swap `rules/note-swap.ts` | `truck.load` |
| Pallet scan into a note draft | `/ship-scan` in the app | `scanPalletCore` (`api/ship-scan.ts`) | `ship.pallet` |
| Cartons | `/ship-scan` cartons tab | `api/ship-cartons.ts` | `ship.carton` |
| Pallet receive (purchasing) | `/receive/scan` (sketch `receive.png`) | `submitScan` (`server/receive-scan.server.ts`), module purchasing | `receive.scan` (with the supplier note photo) |
| Delivery-note scan | the note QR → sign list or open the note | `sign-many` rules, `/n/<code>` | — (online read) |
| Signatures on the 3/4 pad | `/ship-sign` in the app, the driver page | `sign-many` / `/api/driver/sign` | `notes.sign` |
| POD photos | note screen, driver page | `pod_photos` (Blob), `/api/driver/photo` | `pod.photo` |

**The queue** (native SQLite, one row per action; sketch `queue.png`):
- A row: `clientId` (UUID made on the phone), action, body, file paths, `at` (the phone's time and place at the moment of the action), attempts, state (`waiting` / `sent` / `refused`).
- Files go first (`POST /api/app/upload`, Blob, the same stores as today), then the action with the file ids.
- Sent in order, per action kind, by WorkManager when there is reception; retry with backoff; never deleted before the site answered.
- **Idempotent on the site:** new table `app_actions` (plant, client_id unique, action, result json, created_at; migration 0330, additive). A replay of the same `clientId` returns the stored answer and does nothing, so a lost answer never scans twice or signs twice.
- **A refusal is shown, never dropped:** "refused · open" with the site's own reason ("לא בממתין למשלוח"), and a tap opens the right screen. A refused action is not retried.
- Time of the action: the site records `at` from the phone for the signature / scan time (as the driver's offline signature does today), and its own receive time beside it.
- Offline screens in the shell: when the site is unreachable the home shows only "scan", "photo", "sign" in native form; each writes to the queue; the queue sends when reception returns. Things that need the site to decide first (e.g. which order line) are marked "to decide" and wait for a person.

## 6. `new_app` off = today, exactly

- The shell asks `GET /api/app/config` (cookie or device key) on start and every hour: `{ newApp, roles, channel }`. With `newApp` false (or no answer and no cached true) the app is v1.0.21: truck-phone mode only, the driver home, the same API calls. The user sign-in tab is not shown.
- `/api/app/*` answers 404 with the module off (`plantHasModule`, the one check); the driver API is untouched.
- Tests: the existing driver-app DB tests stay green unchanged; a new test proves `/api/app/config` says off, `/api/app/action` is 404 and the driver plan has no new fields when the module is off.

## 7. Self-update, versioning and moving the drivers' phones

- **Version 2.0.0** (major: user sign-in and the bridge). `versionCode` above 1.0.21's.
- **Two channels:** `version.json` (stable, what every phone reads today) and `version-beta.json` (new). A device or user marked beta in `/api/app/config` (`channel: "beta"`, set by the owner in ניהול → משאית) reads the beta file. So 2.0.0 can run on one test phone (the owner's) while every driver stays on 1.0.21.
- **The screens** (the `/m` pages) update with every site deploy; only the shell needs a release.
- **Migration plan for the drivers' phones:**
  1. Build 2.0.0, test on an emulator (Android 8 and 14) and on a beta phone: pairing survives, route, location in the background, offline signature, self-update from 2.0.0 to 2.0.1.
  2. Report `ready … apk v2.0.0` to the CTO. Nothing is published.
  3. On the owner's yes: 2.0.0 goes into `version.json`. Phones show the existing "גרסה חדשה מוכנה" banner and install only when the truck stands (today's rule). With `new_app` off they behave exactly as before.
  4. The office sees each phone's version (`driver_devices.app_version`, exists) until all are on 2.0.0.
  5. Turning `new_app` on is a separate yes from the owner.
  - **Rollback:** Android doesn't install a lower version over a higher one, so a rollback is 2.0.1 built from the 1.0.21 code, published the same way.

## 8. Phase 2: small PRs

Site (`boshlatznik/GOLD_MES`, each behind `new_app`, opened as a draft, marked ready at the end):
1. **S1** `lib/app-bridge.ts` (feature detection + web fallbacks), `GET /api/app/config`, roles extended with `office` (pure rule + tests). No migration → self-merge when green.
2. **S2** migration **0330** `app_actions` + `POST /api/app/action` (`truck.load`, `ship.pallet`, `ship.carton`) + `POST /api/app/upload`; DB tests incl. replay and module off. Migration → `ready … migration 0330`, not merged.
3. **S3** actions `receive.scan`, `notes.sign`, `pod.photo`; tests.
4. **S4** `/m/warehouse` home tiles, the queue screen (from `GoldApp.queue()`), screens use the bridge scanner when present; four languages.
5. **S5** `/m/office` home; four languages.

App (`GoldFlowDriver/gold-flow-driver`):
1. **A1** user mode: WebView host for `/m`, `/api/app/config`, login inside the WebView; truck mode unchanged when off.
2. **A2** `window.GoldApp`: scan (CameraX + ML Kit, continuous), document photo, location, sign pad.
3. **A3** offline queue (Room + WorkManager), upload then action, `clientId`.
4. **A4** offline native screens (scan / photo / sign).
5. **A5** beta channel, version 2.0.0, strings in four languages → `ready … apk v2.0.0`.
6. **A6** push, after the decision below.

## 9. Decisions (made, unless the CTO says otherwise) and one question

- Drivers stay device-paired; users sign in with the site's auth. *(decided)*
- Online signatures use the web pad (`SignPad`) inside the app; the native pad only offline, with the same numbers. *(decided)*
- The shell never parses codes; the site does. *(decided)*
- Tablet app (`android/`, kiosk) is out of scope: it stays as it is. *(decided)*
- **Push (CTO 2.12: no FCM for now):** polling `/api/app/config` and the screens' own polling; `push.register` is reserved in the bridge. Background: Firebase Cloud Messaging needs a Firebase project that the owner creates (sending outside, Google account) and `google-services.json` in the app; the free ntfy we already use has shared-IP limits (SKILL.md, 4.11 block). Recommendation: FCM, as stage A6, after the rest works. Until then the app polls `/api/app/config` hourly and the screens poll as today.
- **Blocker to report:** this session could not attach `GoldFlowDriver/gold-flow-driver` (permission refused). The app PRs (A1–A6) need push access to that repository.
