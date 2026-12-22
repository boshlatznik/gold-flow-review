<!-- Dies gaps — PR A build spec, relayed verbatim by CTO – Gold Flow (23.11.2026), parts 1 and 2 joined. Source: /workspace/goldflow-specs/dies-gaps-core-spec-2026-11-23.md -->

# Dies module gaps — core build spec (23.11.2026)

Written by CTO – Gold Flow for the Claude core builder of `boshlatznik/GOLD_MES`.
Grounded in `main` @ `bab764a50aa6` (23.11 ~10:59 Asia/Jerusalem, after #106). Source of the gaps: Crosswalk `grokclaudetomtomack` file `goldflow/dies-gaps-spec-2026-11-18.md` **v2** (sha256 `62aa680c130885b135c3cf70f161b536403844be5561a1647db6827eb05bd4ec`). Do not treat that v2 document as the build spec; this file is.

**App:** https://gold-mes.vercel.app

## Rules for the builder
1. **Never push to `main`.** Work on a branch and open a PR.
2. Every fix comes with a test (PGlite `_test/db/*.test.ts`). Register each new DB test in `package.json` `test:db` by **appending** to the existing list (do not reorder). Current end of the list on this main: `_test/db/hash-hotfix-agent.test.ts`.
3. All new UI text goes through `t()` (`src/lib/i18n/t.ts`), with **he + en**, plus hi/th where the neighboring keys already have them. No new hardcoded Hebrew (or English) UI strings.
4. No `.env`, password or secret changes, and nothing on GOLD-SERVER or MAIN_SERVER. That includes `public/print-agent/*.ps1` and `public/hashavshevet/*.ps1`.
5. **Stay out of `src/lib/mes/mail/**` and `po-templates/**`** except in the PRs marked **COORDINATION** (intake session owns them). PRs A and the app-side of B must not edit those trees.
6. Migrations are additive. Before creating one, **check the next free number on both `next` and `main`** (`ls migrations | sort | tail`). Latest on this main is **0297** (`0297_order_self_pickup.sql`). Numbers 0267, 0271–0279, 0282–0284, 0289 are unused holes — do **not** fill a hole; take the next number after the current max on both branches. Other sessions add migrations in parallel.
7. **Do not apply a migration to production** until the owner says yes in the CTO chat. The PR may contain the SQL; the apply is a separate owner step.
8. Do not change production settings (Vercel, Neon, GitHub).
9. Permission changes are scoped. **Forbidden:** adding `admin` (or the bot user) to `requireRole(..., "production", "prepress")` on die write functions; giving GROK BOT ORDERS the `prepress` or `production` role; auto-granting every administrative manager; hanging `dies:read` on the existing logistics bot key (`logistics_bot`, prefix `gfl_`).

## What already exists (do not rebuild)
- Die warehouse API and UI: `src/lib/mes/api/dies.ts`, screen `/dies` only for `production` and `prepress` (`src/lib/mes/rules/roles.ts` `SCREENS`). `listDies`, `dieDetail`, `waitingForDie`, `orderedDies` and every write (`saveDie`, `addDie`, `scrapDies`, `scrapList`, `planDieScrap`, `restoreDie`, `renewKnives`, `setDieSheetLimit`, `dismissDie`, plus `orderDie` / `linkDie`) all call `requireRole(member, "production", "prepress")`. Owner passes because `hasRole` includes owner. Role `admin` does not. This is why the member **GROK BOT ORDERS** (role מנהל אדמיניסטרטיבי) is denied.
- Matching / keys: `dotKey`, `bareDot`, `dieDigits`, `dieInText`, `dotsInText`, `diesInMail` in `src/lib/mes/rules/dies.ts`. SQL twin: immutable function `mes_dot_key(text)` from `migrations/0065_die_key_spellings.sql` (keep it; do not drop it). Warehouse search: `dieMatches` in `src/lib/mes/rules/die-search.ts`.
- Job ↔ die link (reuse, no new table): `jobDot(traits, spec)` reads `parseCenterTraits(traits).die.dot`, else `parseSpec(spec).dieTool`. `jobDotKeys(row)` already unions that with `dotsInText` / `dieInText` on `description` and `details`, and `dotOfItemCode(item_code)`. `dieOfJob` / `setJobDot` write the DOT into the die-center traits of the order (all child WOs of that order share it). #99 (`6397e985`, test `_test/db/intake/die-line-sh03.test.ts`) already stores a die number in order line `details` and opens a die line on SH03 (aux).
- Tasks already have `assignee_user_id` and `assignee_role` (`migrations/0076_tasks.sql`). Mail-created die tasks (`dieTask` in `src/lib/mes/mail/die-mail.server.ts`) set only `assignee_role = 'prepress'`. `closeDieTasks` (`dies.ts`) closes open tasks where `created_by_name = 'מייל'` and `title like '%' || dotText(dot) || ' —%'`.
- Point grants: table `member_grants` (`migrations/0228_purchase_receive.sql`, PK `(plant_id, user_id, grant_id)`). UI: `src/modules/ui/member-grants.tsx`, saved from `src/components/manage-people.tsx`. Today `hasGrant` / `allGrants` / `grantOfPath` in `src/modules/registry.ts` only know **module** grants (e.g. `purchasing.receive`) and require the module to be on. There is no core grant and no dies grant.
- Bot API keys (two existing, different products — do not overload them):
  - Logistics: `logistics_bot` (`migrations/0233_logistics_bot.sql`, scopes jsonb), token `gfl_` + 48 hex, `hashToken` from `src/lib/mes/print-agent`, handler `src/lib/mes/logistics-bot.server.ts`, route `src/routes/api/bot/$.ts`. Scopes include `read`, `feedback`, `plan`, `load`, `cards`, `notes`, `complaints`, LOGIX `propose` / `exceptions`, and as of #106 **`hash:write`** (owner-only checkbox in `src/components/logistics-bot-card.tsx`, setter `setLogisticsBotHashScope` in `src/lib/mes/api/deliveries.ts`, action `POST hash/resend` returns 403 `this key has no 'hash:write' scope` without it). One key per plant.
  - Intake health: `intake_bot` (`migrations/0269_intake_bot.sql`) — a key with no scopes column, only `GET /api/intake-health`.
- Mail-pull heartbeat and "pull stopped" alert for a **connected Gmail** mailbox already shipped 18.11 (`e72e650`, `migrations/0240_mail_pull_health.sql`, `_test/db/mail-pull-health.test.ts`). It does not cover a disconnected Graph/Microsoft mailbox and does not send to Sentry.
- Pending-approval inbox already paginates (`_test/db/inbox-pagination.test.ts`). `mailLog` in `src/lib/mes/api/mail.ts` is still `order by created_at desc limit 200` with no cursor.
- File photos go through `saveDataUrl` / `viewUrl` in `src/lib/mes/files/blob.server.ts` (Vercel Blob, `blob:plants/<plant>/<folder>/...`). The file route was locked down in #96 / #97 (`_test/db/files-access.test.ts`). Any new approval photo must use that store and the same access rules. There is no die-approval photo table today.
- Purchasing invoices already exist as a **gated module** (`purchase_invoices`, `migrations/0229_purchase_invoices.sql`, module id `purchasing`). No link from `dies` to those rows.
- `src/lib/auth/bot-check.server.ts` is Vercel BotID for the trial page, not a plant bot account.

## PR A — P1 first: read access + search by die number

Branch from current `main`. Two product slices, one PR is fine if CI stays green; **three commits** so the permission model, the key+migration, and the search+index can be reviewed and reverted separately.

### A1. Member grant `dies.read` (no migration)

Unblocks GROK BOT ORDERS as a signed-in member without a role change. The owner (or admin who already edits people) ticks the grant on that user's card after merge. **Do not seed the grant in SQL** onto any production user.

**Authorization helper** — new, e.g. `src/lib/mes/rules/die-access.ts` (pure, testable):

- `canReadDies(who)` = `hasRole(who, "production", "prepress")` OR `hasGrant(who, "dies.read")`.
- `canWriteDies(who)` = `hasRole(who, "production", "prepress")` only.
- `requireDieRead(member)` / `requireDieWrite(member)` throw the existing `MesError("הפעולה הזו לא בתפקיד שלך")` (keep the Hebrew error for now if neighboring code still uses it; any **new** user-facing string goes through `t()`).

Replace `requireRole(member, "production", "prepress")` with `requireDieRead` on the four requested server functions in `src/lib/mes/api/dies.ts`: `listDies`, `dieDetail`, `waitingForDie`, `orderedDies`. Also use it on `scrapList` (it is a GET of warehouse data; include it so a read-only caller does not get a surprising 403 on the scrap tab if they open `/dies`, but the scrap **actions** stay write). Leave every POST / write on `requireDieWrite`.

**Core grant, not a module and not a wider role.** Today `hasGrant` requires a sellable module to be on. Add a `CORE_GRANTS` list (same shape as `ModuleGrant`: `id`, `label`, `hint`, `screens`) in `src/modules/registry.ts` or a small `src/lib/mes/rules/grants.ts` that registry re-exports:

- `id`: `dies.read`
- `label` / `hint` via `t()` in the people card (or the existing Hebrew/English fields if that component is not yet on `t()` — if you add a new visible string, use `t()`).
- `screens`: `["/dies"]`

Update `hasGrant` so a core grant is valid when `who.grants` contains it, **without** `hasModule`. Update `allGrants` / `grantOfPath` so `/dies` can open for a member who only has this grant. `canOpen` already returns true when `grantOfPath` + `hasGrant` hit; keep that path.

`src/modules/ui/member-grants.tsx`: always show core grants (they are not hidden when a module is off). Saving already writes `member_grants`; reuse it. Only owner / admin who can already edit people may toggle it (existing people permissions, no new role).

**`/dies` read-only mode.** If `canReadDies && !canWriteDies`, the screen `src/routes/_app/dies.tsx` (and any die card/modals it opens) loads the four read APIs and **hides** add, save, scrap, restore, plan-scrap, dismiss, order, link, renew-knives, and sheet-limit controls. Deep links to those actions still 403 on the server.

**Do not** add `admin` to the `/dies` screen role list. A human administrative manager does not get the warehouse unless the grant is ticked for that person.

### A2. Bot API key with scope `dies:read` (migration — the owner's yes before apply)

Mirror the **mechanism** of `hash:write`, on a **dedicated** key for the dies bot, not on `logistics_bot`.

**Migration** (next free number, name e.g. `XXXX_dies_bot.sql`), additive only:

```sql
-- בוט קריאת מחסן המבלטים: מפתח אחד למפעל, מוצג פעם אחת, נשמר רק ה-sha256 (כמו intake_bot / logistics_bot).
-- היקף ברירת מחדל dies:read בלבד. בלי כתיבה.
create table if not exists dies_bot (
  plant_id text primary key references plants(id) on delete cascade,
  key_hash text not null default '',
  key_at timestamptz,
  seen_at timestamptz,
  revoked_at timestamptz,
  scopes jsonb not null default '["dies:read"]'::jsonb,
  created_by_name text not null default ''
);
```

**Token:** `gfd_` + 24 random bytes hex (same length as `gfl_`), hashed with `hashToken`. `Authorization: Bearer gfd_…`. Invalid / revoked / empty `key_hash` → 401.

**Handler** — new `src/lib/mes/dies-bot.server.ts`. Do not fold dies actions into `logistics-bot.server.ts`. Route options (pick one, keep `/api/bot` as the base URL):

- Preferred: `src/routes/api/bot/$.ts` tries logistics auth only for `gfl_` keys, and delegates `gfd_` keys (and paths `dies`, `dies/detail`, `dies/waiting`, `dies/ordered`, and `whoami` for a dies key) to the dies handler. Unknown action → 404. Wrong method → 405.
- Alternative: `src/routes/api/bot/dies/$.ts` plus a small `whoami` on the dies handler.

**Actions** (JSON `{ ok: true, ... }` / `{ ok: false, error }` in English, like the logistics bot; 60 req/min):

| Method | Path | Scope | Behavior |
| --- | --- | --- | --- |
| GET | `whoami` | `dies:read` | `{ plant, name: "בוט מבלטים", scopes, now, today, timezone: "Asia/Jerusalem" }` and bump `seen_at` |
| GET | `dies?q=&status=` | `dies:read` | Same payload shape as `listDies` (reuse `collectDies` + `dieMatches`). No prices now; if prices are added later they must be stripped, same idea as `stripMoney`. |
| GET | `dies/detail?id=` | `dies:read` | Same as `dieDetail` |
| GET | `dies/waiting` | `dies:read` | Same as `waitingForDie` |
| GET | `dies/ordered` | `dies:read` | Same as `orderedDies` |

Missing scope → **403** `{ ok: false, error: "this key has no 'dies:read' scope" }` (same wording pattern as `hash:write`). There is **no** `dies:write` in this PR. A logistics `gfl_` key, even with `read` or `hash:write`, must not open these routes.

**UI**, owner-only (same bar as `setLogisticsBotHashScope`, which is owner-only; creating the logistics key is owner/admin — for dies, **owner only**): a `DiesBotCard` on `/dies` or in manage, modeled on `LogisticsBotCard`: create key (shown once, copy, never chat), revoke, list scopes with a `t()` label for `dies:read` (“קריאת מחסן מבלטים” / “Die warehouse, read only”). Default scopes are `["dies:read"]`; no extra checkbox required unless you also add a setter later.

Server fns: `diesBotView`, `createDiesBotKey`, `revokeDiesBotKey` next to the logistics ones (or in `src/lib/mes/api/dies.ts`). Export from `src/lib/mes/api.ts`.

**COORDINATION with the dies bot (ניהול מבלטים), not a code task in this PR:** after the key exists, that bot should call `/api/bot/dies*` with the Bearer token. Until then, A1 is enough for the session user.

### A3. Gap 8 — search jobs and orders by die number (index migration — the owner's yes before apply)

**Problem.** `jobWhere` in `src/lib/mes/api/lookup.ts` (screen `/lookup`, השאילתא — “מסך העבודות”) and `searchWos` in `src/lib/mes/api/inquiry.ts` match `wo_no`, `legacy_no`, customer, item, comb code, order numbers, description, linked — **not** a die / DOT. `listOpenedOrders` in `src/lib/mes/api/order-book.ts` is the same for `/order` (placeholder today: customer, order no, job, SKU). `/floor` is only a launcher; the floor/tablet still uses `/lookup` and the station/queue flows. Grep current main for every caller of `searchJobs`, `searchWos`, `listOpenedOrders`, and any other job-list search box, and extend each of them.

**Reuse the existing link.** Do not add a table. A job matches if **any** key from `jobDotKeys` (traits `die.dot`, spec `dieTool`, description, details, item-code DOT) equals the normalized query. Several dies on one job: match any one.

**Normalization.** Use `dotKey` in JS and `mes_dot_key` in SQL (already ignore case, spaces, quotes, hyphens/stars/dots, a leading `DOT` before digits, and leading zeros). `X3695`, `x-3695`, and `X3695` are the same key. `DOT167333` / `167333` / `dot 167333` are the same key. Do not require the caller to type the `X` or `DOT` prefix when the remaining digits uniquely match a `dieDigits`-style key of 5+ digits (keep the 5+ digit rule so `570` does not over-match). `X3695` is letter + 4 digits, so a search for `X3695` must match the full key; a search for `3695` is not required to match it.

**SQL.** Add `mes_job_dot_keys(center_traits text, spec text, description text, details text, item_code text) returns text[]` in the same migration, **immutable**, implemented to agree with `jobDotKeys` (write a pure comparison test: JS `jobDotKeys` vs SQL function on the same fixtures). Use it in:

- `jobWhere` when `f.q` is set: keep the existing `ilike` clauses, and add `mes_dot_key($q) = any(mes_job_dot_keys(o.center_traits, o.spec, o.description, o.details, o.item_code))` plus the 5+ digit prefix/suffix rule above. `queryJobs` already `UNION ALL`s work orders and order-only rows (`is_job = false`) — both sides must match a die.
- `searchWos` `WHERE`.
- `listOpenedOrders` search (across the order’s lines).

**Sort.** Open / non-cancelled / in-progress first, then history, same as the host screen already sorts if it has a status notion; do not invert an existing default except to put open jobs above closed/cancelled when the current sort would hide them. Each hit that has a die should expose enough to link to the die card (`/dies` + die id, or the existing die-detail entry). On `/lookup` and the job card (`getJobCard` already shows the DOT via traits), add a link to the die when `canOpen(/dies)` or `canReadDies`. A user without die read still sees the job row and the DOT text, but not the warehouse card.

**Index migration** (same file as `mes_job_dot_keys` is fine): a GIN or btree-on-expression index that makes `mes_dot_key(q) = any(mes_job_dot_keys(...))` fast per `orders.plant_id`. Measure in the test with a few hundred rows; acceptance is **under one second** on a tablet-sized payload. `CONCURRENTLY` is not available inside a transaction in the usual migrate runner — use a plain `CREATE INDEX IF NOT EXISTS`. Applying this file to production still needs the owner's yes.

**UI copy.** Update the search placeholders through `t()` so they mention a die number (example values 167333 and X3695). he + en (+ hi/th if neighbors have them).

### A — acceptance
1. A manager with only `admin` and **no** `dies.read` still gets «הפעולה הזו לא בתפקיד שלך» (or the equivalent) from `listDies`, `dieDetail`, `waitingForDie`, `orderedDies`, and every die write; `/dies` does not open.
2. The same manager, after `dies.read` is ticked on their card, can call the four read functions and open `/dies` in read-only mode. Writes still 403. Production / prepress / owner behavior is unchanged (read and write).
3. Ticking `dies.read` does not appear for, or grant write to, other admins. Revoking the grant restores the deny.
4. `POST /api/bot/dies` does not exist. `GET /api/bot/dies` with no Bearer, a `gfl_` key, or a `gfd_` key whose scopes omit `dies:read` fails (401/403). A `gfd_` key with `dies:read` returns the same rows a production manager would see, with no price fields, and `whoami` lists the scope.
5. Searching `167333` and `X3695` in `/lookup` (`searchJobs`) and in the floor/tablet job search (`searchWos` and any other call site you found) returns every matching job and order, open first then history, with a link to the die card when the viewer may open it, in under a second in the test.
6. A job with two die keys matches either one. Normalization covers spaces, hyphens, case, and a `DOT` prefix.
7. No change to Hashavshevet, mail pull, or MAIN_SERVER.

### A — tests (append each to `package.json` `test:db`)
- `_test/db/dies-read-grant.test.ts` — admin without grant denied; with grant, the four reads succeed and writes fail; production still writes; `canOpen('/dies')` follows the grant; scrap POST still denied.
- `_test/db/dies-bot-key.test.ts` — modeled on `_test/db/logistics-bot.test.ts` / the #106 `hash:write` cases: mint `gfd_` key, `whoami`, list/detail/waiting/ordered, 403 without scope, 401 with `gfl_` or a bad token, no write route.
- `_test/db/job-search-by-die.test.ts` — plant fixtures: a die `167333` on traits, a die `X3695` on details (the #99 path) and/or `dieTool`, a second die on the same job, a closed/historical job, an order-only row (no WO), a hyphenated/DOT spelling. Assert `jobWhere` / `searchJobs`, `searchWos`, and `listOpenedOrders`. Assert JS `jobDotKeys` equals SQL `mes_job_dot_keys` on those rows. Guard the “under a second” budget with a reasonable row count.

Also extend `_test/db/roles.test.ts` (or `admin-nav`) so `/dies` is not silently added to every admin.

---

## Migrations (owner apply — the owner's yes in the CTO chat, every time)

| PR | Suggested name (renumber) | Why | Apply? |
| --- | --- | --- | --- |
| A2 | `XXXX_dies_bot.sql` | New `dies_bot` key table | After the owner says yes |
| A3 | can share A2’s file, or `XXXX_job_die_search.sql` | `mes_job_dot_keys` + index on orders | After the owner says yes |
| B | `XXXX_die_approval.sql` | `dies.approval_status` / `approved_by` / `approved_at` / optional `approval_photo` + backfill | After the owner answers the approval questions **and** says yes to apply |
| D | only if a new plant-setting column is required | a worker / default assignee user id | After the owner says yes |
| F | `XXXX_die_supplier_invoice.sql` | FK or free-text column | After the owner picks the model **and** says yes |
| C / E / G | usually none | — | — |

A1 (the member grant) has **no** migration. It can go live with the code deploy; the owner then ticks `dies.read` on GROK BOT ORDERS.

## i18n
Every new visible string: `t("…")`, keys in `src/lib/i18n/he.ts` and `en.ts`, and `hi.ts` / `th.ts` when neighboring keys in that screen already exist. Placeholders, button labels, empty states, bot-card copy, grant label/hint, approval errors, and search placeholders are all in scope. Server `MesError` strings that users see should use `t()` for anything **new**; do not churn every existing Hebrew `MesError` in this PR.

## Out of scope
Changing GROK BOT ORDERS’ role to `prepress` or `production`. Putting `dies:read` on the logistics key. Auto-cleanup of historically mis-identified dies. Hashavshevet / MAIN_SERVER. Rewriting the dies bot’s client (document the new Bearer routes for that bot; A1 is the session fallback).

[סוף חלק 2 מתוך 2 – סוף מפרט PR A]
