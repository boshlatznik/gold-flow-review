# 04 — Demo start / resume / reset / expire / cleanup contracts, and the handoff to onboarding

**Design only.** No route, table or deployment is created by this task. The routes below are sketches in the style of #160 doc 07; they are not built just because they appear here.

## 1. Ground rules

1. **Separate deployment and datastore (D-6).** The demo runs on `{DEMO}` with its own database, its own Blob store (or none) and its own auth secret. It holds **synthetic data only**. It has no credential for `{APP}`, `{CP}` or any plant. The current `/trial` (production DB, buyers' own photos) is not this demo (#160 doc 23 §1, CONFLICT-13).
2. **No allocation without an explicit POST.** Crawlers, link previews, prefetch and every GET allocate nothing: no row, no cookie, no slot.
3. **No identity, no PII.** A demo is anonymous. No e-mail, no name, no phone. The only state that links a browser to its demo is the `__Host-gf_demo` cookie.
4. **External side effects are blocked by construction** (§7): no mail, print, accounting export, AI call, webhook or SMS.
5. **Unmistakable.** Every demo screen carries a fixed banner ("Demo · made-up data") that cannot be closed, and every demo document carries "Demo. Not a real document." (like `demoNoteDoc` today).

## 2. Demo session record (demo datastore only)

```sql
-- ILLUSTRATIVE — NOT A MIGRATION (demo deployment's own DB)
create table demo_sessions (
  id              text primary key,             -- random 128-bit, never shown in a URL
  cookie_hash     text not null unique,         -- sha256 of the cookie secret; the secret itself is never stored
  locale          text not null check (locale in ('he','en')),
  starter         text not null check (starter in ('production_wo')),
  state           text not null check (state in ('starting','ready','expired','deleted')),
  workspace_id    text,                         -- the synthetic workspace (a pooled demo plant)
  created_at      timestamptz not null default now(),
  last_seen_at    timestamptz not null default now(),
  expires_at      timestamptz not null,         -- absolute, set once at start, never extended
  reset_count     integer not null default 0,
  first_action_at timestamptz,                  -- set once, by the server, on the starter's read-back
  net_bucket      text not null                 -- keyed hash of the /24 (IPv4) or /48 (IPv6) for rate limiting; rotated daily key
);
create unique index demo_one_live_per_cookie on demo_sessions (cookie_hash) where state in ('starting','ready');
```

Retention values are proposals for the owner (#160 doc 23 §7 lists "demo retention" as his decision): **absolute life `expires_at = created_at + 14 days`**, **idle expiry 72 hours** after `last_seen_at`, **hard delete ≤ 24 hours** after expiry.

## 3. Contracts

All responses carry `Cache-Control: no-store` and `X-Robots-Tag: noindex, nofollow`. Errors use `{ "error": "<code>" }` with no detail that reveals another session.

### 3.1 Start — `POST {DEMO}/demo/v1/sessions`

| | |
|---|---|
| Request | form-encoded or JSON: `locale` (`he`\|`en`), `starter` (`production_wo`, default). Sent from the public site's `/x/demo` form. Unknown fields are ignored; invalid values → `422 invalid_input` |
| CSRF / origin | `Origin` must be `{SITE}` or `{DEMO}`; otherwise `403 bad_origin`. The form is a top-level navigation, so the response can set the cookie |
| Bot check | invisible challenge, like `startTrial`'s BotID (`src/lib/auth/bot-check.server.ts`); failure → `403 bot_check` |
| Duplicate start | if the request carries a valid live `__Host-gf_demo` cookie, **no new session**: `303` to the running demo (resume). Two concurrent POSTs with the same cookie → one session (`demo_one_live_per_cookie`) |
| Rate limits (proposal) | per `net_bucket`: 5 starts / hour, 20 / day; global: `demo_pool_size` live sessions. Over the limit → `429 rate_limited` with `Retry-After`; pool empty → `503 capacity` |
| Allocation | claim a warm synthetic workspace (the same `for update skip locked` pattern as #160 doc 22 §4) or build one from the fixed synthetic seed; `expires_at` set once |
| Success | `303 Location: {DEMO}/` + `Set-Cookie: __Host-gf_demo=<secret>; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=<until expires_at>` |
| Emits | `demo_started` (server, once per session; doc 05) |

### 3.2 Resume — `GET {DEMO}/` and `GET {DEMO}/demo/v1/sessions/current`

| | |
|---|---|
| Lookup | by `sha256(cookie)` only. There is **no endpoint that takes a session id**, so one browser cannot address another browser's demo |
| Live session | `200 { state, locale, starter, expiresAt, firstActionDone }`; touches `last_seen_at` |
| No cookie / unknown / another session's id in any parameter | `404 no_demo` and the "No active demo in this browser" page. No allocation |
| Expired | `410 expired` and the "This demo has ended" page; the cookie is cleared |

### 3.3 Reset — `POST {DEMO}/demo/v1/sessions/current/reset`

Restores the workspace to the synthetic seed. Same cookie, same session, **same `expires_at`** (a reset never extends the life). `reset_count += 1`; cap (proposal) 10 per session → `429 reset_limit`. `first_action_at` stays set (the funnel event is not counted twice). Origin check as 3.1.

### 3.4 Expire — server only

A job every 15 minutes (proposal) moves sessions with `now() > expires_at` or `now() > last_seen_at + 72 h` to `expired`. From then on every request with that cookie → `410`. Emits `demo_expired` with reason `absolute` \| `idle` (aggregate only).

### 3.5 Cleanup — server only, idempotent

For each `expired` session older than 24 hours: delete the workspace's rows (or return the pooled workspace to "rebuild"), delete its files, set `state = 'deleted'`, null `workspace_id`, keep only `{id, created_at, state, reset_count, first_action_at is not null}` for 30 days for aggregate reporting, then delete the row. Runs safely twice (a second run finds nothing to do). Logs counts only.

### 3.6 Starter journey (`production_wo`) inside the demo

The demo runs the **same factory app code** as the product on its own deployment (no second engine, as `/trial/job` does today). The steps map to existing server functions:

| Step | User sees | Existing function | Read-back |
|---|---|---|---|
| 1. Open a sample WO | the queue of a sample station, a sample WO card | `listQueue`, `getStation` (`src/lib/mes/api/station.ts:83, :237`), `getWo` (`workorder.ts:196`) | — |
| 2. Record progress | start the run, enter a quantity | `startRun` (`station.ts:432`), `setQty` (`:461`) or `addStationQty` (`station-add.ts:62`) | the quantity is stored |
| 3. See the changed order | the WO card / order shows the new quantity and status | `getWo` | `first_action_at` set when the server reads the changed WO back |

Starter screens must be fully translated in both languages before the English demo is offered (worker screens are already in `t()` with en; the WO card is a manager screen, Hebrew today, `EN_SCREENS` empty). Until then the English demo entry is labelled accordingly or the English starter uses only worker screens (UNKNOWN-PS-05).

## 4. Demo state machine

```mermaid
stateDiagram-v2
  [*] --> starting: POST /sessions (bot check, origin, rate limit ok)
  starting --> ready: workspace claimed or built
  starting --> [*]: capacity / failure (no cookie set)
  ready --> ready: resume (GET) / reset (POST, same expires_at)
  ready --> expired: absolute or idle expiry (server time)
  expired --> deleted: cleanup (≥ 24 h later)
  deleted --> [*]
```

## 5. What the demo never does

- never reads or writes `{APP}`, `{CP}` or any plant datastore;
- never sends mail (no mail credential on the deployment), never queues a print job (no print-agent key), never writes an accounting file or outbox `export.requested`, never calls an AI provider (the starter has no photo reading; `/trial`'s pack reading stays out of the demo);
- never accepts uploads (proposal; removes the file-abuse surface);
- never becomes a factory: there is no "convert this demo" operation.

## 6. Handoff to onboarding (demo → factory, and direct → factory)

Both "Open my factory" in the demo banner and "Open a factory" on the public site are **plain links**:

```
GET {CP}/onboarding?locale=he&starter=production_wo
```

**Carried:** `locale` and `starter`. **Nothing else.** No demo id, no cookie, no factory name, no quantity, no WO, no campaign tag. This is narrower than #160 doc 23 §1, which allowed pre-filling the factory name; GF-PLAT-003 limits the handoff to locale + starter, and the customer types the name in wizard step 2.

**Validation on `{CP}`:**

| Parameter | Allowed | Otherwise |
|---|---|---|
| `locale` | `he`, `en` | ignored; wizard uses its own default (`he`) and its language switch |
| `starter` | values in the onboarding starter allowlist (#160 doc 22 §5; today `production_wo` is the only supported one) | ignored; the wizard asks |
| any other parameter | — | dropped before logging; never stored |

The values only **pre-select** wizard choices; the customer confirms them in step 2.

**Preserving the onboarding deadline (#160 doc 22 §1):**
- The clock starts at the **first load of the wizard**, not at the demo, not at the click on the public site.
- One open journey per account (and per journey cookie before sign-up). A second handoff, a back-button, a retry, a reload or a new tab **resumes the open journey** with its stored `deadline_at`. The handoff parameters never create a second journey and never reset `deadline_at`.
- If the open journey has a different starter than the handoff asks for, the open journey wins and the wizard says so ("You already started opening a factory. We continued where you stopped.").
- **Direct-to-factory** uses the same link without passing through the demo, so it gets the same clock and the same rules.

No change to the onboarding clock is proposed here (approval A-6 is therefore not requested; listed only so Codex can confirm).

## 7. Side-effect blocking, layer by layer

| Layer | Control | Test |
|---|---|---|
| Deployment config | no mail, print-agent, Hashavshevet, AI or payment credentials exist on `{DEMO}` | PS-T09 checks the env name list (names only) |
| Network | egress allowlist: none beyond the demo's own DB | PS-T09 asserts zero outbound requests |
| App | the demo workspace is a plant flagged `demo`; functions that send mail / print / export refuse for it (same pattern as `requireMember` refusing a supplier or trial) | PS-T09: counters of mail, print jobs, outbox rows stay 0 |
| Data | synthetic seed only; customer names like "Sample Carton Ltd" | PS-T10 seed lint: no real customer names from the reference plant |
