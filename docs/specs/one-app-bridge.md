# One app: the bridge contract between the Android shell and the site (protocol 1)

The contract for `docs/specs/one-app.md` §4–§7. The Android builder (repo `GoldFlowDriver/gold-flow-driver`) and the site builder (`boshlatznik/GOLD_MES`) both work to this file. A change here is a PR on GOLD_MES first.

**Fixed for v1 (CTO 2.12):** no push provider (no FCM). The shell polls `/api/app/config`, and `push.register` is reserved (§3.9).

## 0. Terms

- **Shell:** the native Android app (v2.x). **Page:** a site page loaded in the shell's WebView.
- **Site origin:** the HTTPS origin the shell is built for (production `https://gold-mes.vercel.app`). Settable only in a debug build.
- **Mode:** `user` (signed in with the site's own `/login`, session cookie) or `truck` (paired device key, exactly as v1.0.21).
- **Protocol:** an integer, `1` in this document. It changes only for a breaking change (§6).

## 1. Security (both sides must hold)

1. `window.GoldApp` is injected **only** while the WebView's top document is on the site origin. The shell checks the current URL's origin **on every call** and answers `forbidden` otherwise. Navigation to another origin opens the system browser, never the WebView.
2. No secret reaches the page: the device key, the cookie jar and file paths stay native. Files are named to the page by an opaque `local:<uuid>`.
3. The shell never parses a barcode or decides a business rule. It hands the raw text to the page, and the site decides.
4. In `truck` mode the shell keeps `window.Driver` exactly as v1.0.21 (the driver page `home.html` is unchanged). `window.GoldApp` is also present there, but the driver page does not use it in v1.
5. Everything new on the site sits behind the plant module `new_app`. With it off, `/api/app/*` answers 404 (except `/api/app/config`, which answers `{ "newApp": false }`), and the shell behaves as v1.0.21: truck mode only.

## 2. Transport

### 2.1 Page → shell

One entry point, strings only (Android `@JavascriptInterface`):

```
GoldApp.protocol()                       → "1"            (sync)
GoldApp.call(id, method, argsJson)       → void           (async; the reply arrives via __goldApp)
```

- `id`: a string made by the page, unique per call (e.g. `"c17"`).
- `method`: a name from §3.
- `argsJson`: a JSON object as a string (`"{}"` when none).

### 2.2 Shell → page

```
window.__goldApp(id, replyJson)          reply to one call, exactly once per call
window.__goldAppEvent(name, dataJson)    events (§4), any time
```

The shell calls them with `evaluateJavascript` on the UI thread. A missing function (page not loaded yet) is not an error: the reply is dropped, and the page gets `app.resume` when it loads.

Reply shape:

```json
{ "ok": true,  "result": { ... } }
{ "ok": false, "error": { "code": "cancelled", "message": "optional text, English, for logs" } }
```

### 2.3 Error codes (closed list)

| code | meaning |
|---|---|
| `not_supported` | this shell has no such method or capability |
| `invalid_args` | `argsJson` is missing a required field or has a wrong type |
| `cancelled` | the person closed the native screen |
| `permission_denied` | Android permission refused (camera, location) |
| `busy` | another native screen of the same kind is open |
| `offline` | needs the network and there is none (only where stated) |
| `forbidden` | the page is not on the site origin (§1.1) |
| `internal` | anything else; `message` says what |

The page treats an unknown code as `internal`. The shell treats an unknown method as `not_supported`.

## 3. Methods

### 3.1 `app.info` → `{ protocol, version, versionCode, mode, channel, android, model, lang, online }`
`version` `"2.0.0"`, `versionCode` integer, `mode` `"user"|"truck"`, `channel` `"stable"|"beta"`, `android` SDK int, `lang` the app language (`he|en|th|hi`), `online` boolean.

### 3.2 `capabilities` → `{ scan, photo, document, sign, location, queue, push }`
Booleans. `push` is `false` in v1.

### 3.3 `scan.start` → `{ session }`
Args: `{ "kinds": ["qr","code128","gs1","ean13","ean8","code39","datamatrix"], "continuous": true, "title": "text shown on top", "hint": "text under the frame", "torch": false }`.
- Opens the native scanner over the WebView (full screen, the page stays loaded underneath).
- `kinds` empty or missing = all of the list.
- Each read is sent as event `scan.result` (§4) with the same `session`. In `continuous` mode the scanner stays open; the same text is not sent twice within 1.5 s. Not continuous: the first read closes it.
- Vibrate + short beep on each read.
- The scanner shows the page's last `scan.feedback` text (below) under the frame.
- Ends with event `scan.closed { session, reason: "done"|"cancelled"|"stopped" }`.

### 3.4 `scan.feedback` → `{}`
Args: `{ "session", "tone": "ok"|"warn"|"bad", "text": "1003381/6/1 · עלה למשאית" }`. Shows the line on the open scanner (green / amber / red) and a different vibration for `bad`. The site sends it after it checked the read.

### 3.5 `scan.stop` → `{}`
Args: `{ "session" }`. Closes the scanner (`scan.closed` with `stopped`).

### 3.6 `photo` → `{ files: [{ id, width, height, bytes, at }] }`
Args: `{ "max": 1..6, "document": true|false, "title": "text" }`.
- `document: true`: edge detection, crop and straighten, contrast for paper.
- JPEG, long side ≤ 1600 px, quality 80, EXIF location removed, the shell's own `at` (ISO time) kept.
- `id` is `local:<uuid>`. The page uses it only in `queue.enqueue` (or `photo.preview`).
- `cancelled` if nothing was taken.

### 3.7 `sign` → `{ file: { id, width, height, bytes, at }, name }`
Args: `{ "title": "חתימה על 2 תעודות · ...", "lines": ["M00412/26", "M00413/26"], "askName": true, "name": "prefill" }`.
- The native 3/4 pad. Its numbers must equal `src/lib/mes/rules/sign-pad.ts` (75% of the height, ≥ 12 moves, ink ≥ 40 × 15 px, crop to ink + 16 px, ≤ 1000 × 500, PNG).
- Used **offline only**; online the page uses its own web pad (`components/sign-pad.tsx`).

### 3.8 `location` → `{ lat, lng, accuracy, at }`
Args: `{ "maxAgeSec": 120 }`. The last fix not older than `maxAgeSec`, else a new one with a 10 s timeout. `permission_denied`, or `internal` with message `"no fix"`.

### 3.9 `push.register` → error `not_supported` (v1)
Reserved. A later protocol-compatible shell may return `{ provider, token }`. The site already sends `push: null` in config (§5.1).

### 3.10 `queue.enqueue` → `{ clientId }`
Args:

```json
{
  "action": "truck.load",
  "body": { "...": "action-specific, §5.3" },
  "files": ["local:6f1c..."],
  "label": "משטח 1003377/2 → משאית 2",
  "here": true
}
```

- The shell makes `clientId` (UUID v4), stores the row, and answers at once (also offline).
- `here: true` adds the location at that moment (`location` with `maxAgeSec` 120; none → no location, not an error).
- `label` is the row's text on the queue screen (Hebrew or the user's language, made by the page).
- `action` must be in the list in §5.3; anything else is `invalid_args`.

### 3.11 `queue.list` → `{ items: [QueueItem] }`, newest first, the last 200
QueueItem:

```json
{ "clientId", "action", "label", "at", "state": "waiting"|"sending"|"sent"|"refused",
  "attempts": 0, "error": { "status": 409, "code": "not_at_ship", "message": "לא בממתין למשלוח" } | null,
  "result": { } | null }
```

`sent` rows are kept 7 days, `refused` rows until removed.

### 3.12 `queue.retry` → `{}`
Args: `{ "clientId" }` or `{}` (all waiting now, skip the backoff). A refused row is never retried (§5.4).

### 3.13 `queue.remove` → `{}`
Args: `{ "clientId" }`. Only for a `refused` row. Anything else is `invalid_args`.

### 3.14 `app.openSettings` → `{}`
Args: `{ "screen": "app"|"location"|"camera" }`. Opens the Android settings page.

### 3.15 `app.checkUpdate` → `{ available: "2.0.1"|null }` and `app.installUpdate` → `{}`
The shell's own self-update (the v1 mechanism, the channel from config). `installUpdate` is refused with `busy` while the location service says the truck is moving.

## 4. Events (`__goldAppEvent(name, data)`)

| name | data |
|---|---|
| `scan.result` | `{ session, text, format, at }`: `format` one of the kinds in §3.3; `text` raw, GS1 FNC1 as `\u001d` |
| `scan.closed` | `{ session, reason }` |
| `queue.changed` | `{ waiting, sending, refused, lastSentAt }` (counts) |
| `queue.sent` | `{ clientId, action, result }` |
| `queue.refused` | `{ clientId, action, error }` |
| `network` | `{ online }` |
| `app.resume` | `{}`: the app came back to the foreground, or the page loaded after a reply was dropped |

## 5. Site endpoints the shell calls

All on the site origin. Every request carries `X-GoldApp: <version>` and `X-GoldApp-Protocol: 1`.

Auth:
- `user` mode: the WebView's session cookie for the site origin, copied from `CookieManager` into the shell's HTTP client.
- `truck` mode: `Authorization: Bearer <device key>`, as `/api/driver/*` today.

Common answers: `401` = signed out (user) / unpaired (truck); `404` = `new_app` off or unknown action; `429` with `Retry-After`; `5xx`.

### 5.1 `GET /api/app/config`
Call it on start, on `app.resume` if the last call is older than 15 min, and every 60 min.

```json
{
  "newApp": true,
  "mode": "user",
  "home": "/m/warehouse",
  "roles": ["warehouse", "dispatcher"],
  "lang": "he",
  "channel": "stable",
  "minShell": "2.0.0",
  "minProtocol": 1,
  "poll": { "configSec": 3600 },
  "push": null,
  "companyDevice": false
}
```

- `newApp: false` → the shell is v1.0.21 (truck mode only, no user sign-in tab). This is also the answer with no session.
- No answer (offline): use the last cached answer; if none, `newApp: false`.
- `home`: the page the shell loads after sign-in (user mode). Truck mode always loads the driver page.
- `minShell` above the app's version → the shell shows "update the app" and offers `installUpdate`. `minProtocol` above `1` → same.
- `channel`: `"beta"` → read `version-beta.json` beside `version.json` on the driver site.
- `companyDevice` (truck mode, the owner 2.12): the phone is a company device that stays in the vehicle. The app keeps the location service on all day, every day, from boot (no 07:00–19:00 window, no "stop for today"), and keeps sending its heartbeat. The driver plan's `phone` says the same: `{ kind: "vehicle", autoTrack: true, fromMinute: 0, toMinute: 1440 }`. It is `false` for every other phone, and with `new_app` off the plan says `work` as before.

### 5.2 `POST /api/app/upload`
- Body: the raw file bytes. Headers: `Content-Type: image/jpeg|image/png`, `X-GoldApp-File: <local uuid>`, `X-GoldApp-Kind: photo|document|signature`.
- ≤ 4 MB.
- Answer `200 { "fileId": "f_..." }`. The same `X-GoldApp-File` again returns the same `fileId` (idempotent).

### 5.3 `POST /api/app/action`
Body:

```json
{
  "clientId": "uuid",
  "action": "truck.load",
  "at": "2026-12-02T10:43:12.120+02:00",
  "here": { "lat": 32.1, "lng": 34.9, "accuracy": 12, "at": "..." } | null,
  "files": ["f_..."],
  "body": { }
}
```

Answers:
- `200 { "ok": true, "result": { ... } }`: done. The same `clientId` again returns the stored answer and does nothing (table `app_actions`).
- `422 { "ok": false, "code": "not_at_ship", "message": "לא בממתין למשלוח" }`: refused by a rule. Final.
- `409 { "ok": false, "code": "ask", "message": "...", "ask": { ... } }`: needs a person (e.g. "order not on this truck, load anyway?"). Final for the queue. The page offers it again online, with `force`.

Actions in protocol 1 (the body is what the page sends; the shell passes it through untouched):

| action | body | site core |
|---|---|---|
| `truck.load` | `{ deviceId, day, code, force? }` | `scanOntoTruckCore` |
| `ship.pallet` | `{ code, samePlace?, samePalletAs? }`. `samePalletAs` = the previous tag's pallet number: "another tag on the same pallet" (the owner 2.12). The link is made right after the scan, so it never arrives before its pallet. A refused link comes back as `result.samePallet { ok: false, error }` beside the added pallet | `scanPalletCore` + `samePalletCore` |
| `ship.carton` | `{ code }` | `scanCartonCore` |
| `receive.scan` | `{ poNumber, supplierKey, pallets: [{ lineId, qty, label, lot }], noteNumber, note }` + `files` (the supplier note photo, required). The page resolves each label to its line online (`/receive/scan`) before it queues | `submitScan` |
| `notes.sign` | `{ codes: ["..."], name }` + `files` (one signature PNG). A code is the note QR's code or a typed number (M00123) | `signNotesCore` |
| `pod.photo` | `{ code, kind: "pod"|"paper" }` + `files` (1–6 photos) | `addNotePhoto` (`pod_photos`; paper → the manager's approval when LOGIX paper is on) |

In protocol 1 the actions are for `user` mode; a truck key answers `422 user_only` (the truck phone keeps `/api/driver/*`). A new action is additive: same protocol. The page checks that a shell queues it with `capabilities` + `app.info.version`.

### 5.4 Queue sending rules (shell)

- Order: FIFO per action kind; different kinds may interleave.
- Files first (`/api/app/upload`), then the action with the `fileId`s. A missing file → the row is refused with code `file_lost`.
- `200` → `sent`. `422`, `409`, `404`, `400`, `413` → `refused` (final, kept, shown).
- Network error, `5xx`, `408`, `429` → retry with backoff 15 s, 30 s, 1 min, 2 min, … max 15 min (honour `Retry-After`).
- `401` → pause the whole queue and show "sign in again". Nothing is lost.
- WorkManager with a network constraint, also when the app is in the background. Rows are never deleted before an answer.

## 6. Versioning

- **Protocol** (`GoldApp.protocol()`, `X-GoldApp-Protocol`): bumped only for a breaking change (a method removed, or a field's meaning changed). The site supports the current and the previous protocol, and refuses an older one with `minProtocol`.
- **Additive changes** (a new method, field, event or action) keep the protocol number. The page checks `capabilities` / `app.info.version` before using one. Both sides ignore unknown fields.
- **Shell version:** semver (`2.0.0`). `versionCode` strictly increasing. A rollback ships as a higher version built from older code.
- The page learns the shell version from `app.info`. The site learns it from `X-GoldApp` and records it like `driver_devices.app_version` today.

## 7. Web fallback (the same pages in Chrome)

`src/lib/app-bridge.ts` on the site wraps this contract. Without `window.GoldApp`:
- `scan.*` uses today's web camera scanner;
- `photo` uses `<input capture>`;
- `sign` is not called (the web pad is used);
- `location` uses `navigator.geolocation`;
- `queue.enqueue` sends `/api/app/action` at once and fails with `offline` with no network.

So every `/m` screen works in a browser too.

## 8. Acceptance checks for the Android builder

1. With `new_app` off (config `newApp: false`), the app is behaviourally v1.0.21: pairing kept across the upgrade, route, background location, offline signature, self-update.
2. `window.GoldApp` is absent / `forbidden` on any origin other than the site.
3. `scan.start` continuous on a phone reads 10 different Code 128 pallet labels in under 10 s, with no duplicate within 1.5 s.
4. In airplane mode, enqueue 5 actions + 1 photo, restart the phone, then reconnect: all 6 sent in order, once each (the site's replay returns the stored answer).
5. A `422` row stays `refused`, is not retried, and `queue.remove` clears it.
6. A `401` pauses the queue, and it resumes after sign-in.
7. Strings in he / en / th / hi.
