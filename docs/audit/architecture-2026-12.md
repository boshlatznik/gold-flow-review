# GOLD FLOW architecture audit, December 2026 (phase 1: audit only)

Owner request (the owner, 1.12): "a tidy, fast site, with no excess code or junk, no unused functions, effective use of data systems, cloud access, cache, and everything a system of this size needs."

Everything below was measured on `main` at `a22b315` (1.12.2026). The methods:

- `vite build` (production, no migrate)
- an import graph built with the TypeScript compiler API (every `src/`, `server/`, `_test/` and `scripts/` file)
- a 10-line clone detector over `src/`
- an i18n key scan
- an AST pass over every `sql` template (3,834 calls)
- parsing every file in `migrations/`
- the GitHub Actions REST API (runs and jobs, 25.11–1.12)

Counts from heuristics are marked "about". No production data was read, and no code was changed.

## Score

| Area | Score | One line |
|---|---|---|
| Size and shape | amber | 226k lines in `src`. Very little duplication (0.4%) and only 3 small import cycles, but 13 route/component files are over 1,100 lines |
| Dead code and dependencies | **red** | 41 of 76 runtime dependencies are never imported (React Query, all Radix, recharts…). 14 unreachable files. 1 expired flag |
| Client performance | amber | Route-split and lazy well. The first screen is about 236 kB gzip (`framework` + `core` + CSS). 16 MB of PGlite files are published as static assets nobody loads |
| Server performance and queries | **red** | 532 SQL calls inside loops (120 reads). 125 unbounded reads on large tables. Hot filter columns (`work_orders.status`, `route_steps.status`, `movements.*`) have no index. No statement timeout |
| Cache | amber | A good start (`cachedForPlant`, Runtime Cache, localStorage first paint), but used in one place. `bootstrap` and the reference lists hit the DB on every open. No CDN cache on the 45 MB of guide and film |
| Data and cloud | green/amber | Neon pool with `attachDatabasePool`, crons gated, nightly backup checked. Query stats are written and never read. No scheduled restore drill |
| CI cost | **red** | About 28 billed minutes per `ci` run × about 56 runs a day ≈ **47,000 min/month**. The DB-test shards are 85% of it |

---

## 1. Size and shape

| Area | Files | Lines |
|---|---|---|
| `src/lib` | 657 | 137,987 |
| `src/components` | 139 | 35,075 |
| `src/routes` | 86 | 29,893 |
| `src/modules` | 80 | 22,834 |
| `_test` | 442 | 106,890 |
| `scripts` | 114 | 13,800 |
| `migrations` | 296 | 7,389 |
| `public` | 140 | 130,363 (agent scripts, guide HTML) |

**Largest code files:**

| Lines | File |
|---|---|
| 2,813 | `src/routes/_app/order.tsx` |
| 2,746 | `src/components/hash-reports.tsx` |
| 2,228 | `src/routes/_app/station.$woId.tsx` |
| 1,963 | `src/routes/_app/ship.tsx` |
| 1,898 | `src/routes/_app/quote.tsx` |
| 1,641 | `src/lib/mes/api/delivery.ts` |
| 1,548 | `src/routes/_app/dies.tsx` |
| 1,476 | `src/lib/mes/pallet-api.ts` |
| 1,465 | `src/lib/mes/api/inquiry.ts` |
| 1,460 | `src/components/job-card.tsx` |

The i18n books (he 3,049, en / th / hi about 3,684 lines each) are data.

- **Duplication: 0.4%.** 591 of 131,634 normalized code lines are in clones of 10 lines or more. The largest:
  - 34 lines: `src/lib/mes/api/copy.ts:61` and `src/lib/mes/catalog.ts:431`
  - 22 lines: `src/lib/mes/api/live.ts:41` and `:151`
  - 21 lines: `src/components/sign-notes.tsx:222` and `src/routes/_app/supplier-sign.$id.tsx:145`
  - 18 lines: `intake-accuracy-panel.tsx:21` and `intake-digest-panel.tsx:22`

  **Impact:** low. Not worth a PR on its own; fold it into the file it touches.
- **Circular imports: 3 cycles, all small (runtime imports only):**
  1. `api/dies.ts` → `die-locations.ts` → `dot-defaults.ts` → `die-fill.ts` → `dies.ts`
  2. `rules/hash-query.ts` ↔ `hash-balance.ts` ↔ `hash-supply.ts`
  3. `order-read.server.ts` ↔ `ai/compare.server.ts`

  **Impact:** low today. Cycles make chunk placement unpredictable. Effort: small, by moving the shared piece into a leaf file.
- **Routes:** 84 route paths, and every screen route is linked from a screen, the menu or a server-built link (QR / mail: `/c/$token`, `/n/$code`, `/t/$token`, `/trial/verify`). **No unused route found.**
- **Migrations:**
  - 295 numbered files, highest **0322**.
  - Three numbers are used twice: `0011_comb_codes` / `0011_shipments`, `0150_boxed_here` / `0150_material_item`, `0259_driver_app_version` / `0259_stock_fix_192561`. They are applied, so history stays; the number check should refuse a new duplicate.
  - 219 tables.

## 2. Dead code, dependencies, flags

- **41 of 76 runtime `dependencies` are imported nowhere**, in `src`, `scripts`, `server`, `_test` or `vite.config.ts`:
  - `@tanstack/react-query`, `@tanstack/react-table`
  - all 21 `@radix-ui/*`
  - `recharts`, `zustand`, `date-fns`, `sonner`, `cmdk`, `vaul`, `react-hook-form`, `@hookform/resolvers`, `react-day-picker`, `react-resizable-panels`
  - `class-variance-authority`, `clsx`, `tailwind-merge`, `tw-animate-css`, `@anthropic-ai/sdk`
  - `typescript` (only tests use it, so it belongs in dev)
  - `@tanstack/router-plugin` and `lightningcss` (check whether a build tool needs them as a peer first)

  These are template scaffolding (there is no `src/components/ui`). They are tree-shaken, so the bundle does not grow, but every Vercel deploy installs them (`installCommand: npm install --omit=dev`) and every CI job runs `npm ci` with them. **Impact:** install time and supply-chain surface. **Effort:** S.
- **React Query is not used at all.** Screens load data with `useEffect` plus `safeCall` and refresh with `startPolling` (`src/lib/poll.ts:17`, visible tab only, never under 30 s). That works, but nothing de-duplicates or shares a request between screens (see §5).
- **Unreachable source files** (not reachable from any route, `start.ts`, `router.tsx` or `server/`): 14 code files, listed in the deletion list at the end. Type-only and test-only files are left out: `po-templates/types.ts`, `i18n/book.ts`, `rules/stock-view.ts`, `platform/module-resolver.ts`, `db-types.check.ts`, and `auth/popup.server.ts` (dev-only, loaded by `vite.config.ts`).
- **Exported but never imported anywhere:** 26 symbols that are not used even inside their own file (list at the end). Another 297 value exports are used only inside their own file; a lint pass can drop the `export`. **Effort:** S.
- **i18n:**
  - 3,074 keys in en / th / hi and 2,987 in he. The 87 keys missing from he fall back.
  - **52–127 keys are never referenced.** 127 have no literal use; 52 remain after allowing any template prefix (`` `wk.day${n}` ``). Mostly `accuracy.*` (17), `pack.*`, `print.*`, `st.*`, `paper.*`.
  - th and hi carry all 3,074 keys, although SKILL §1 says they serve worker screens only. Their chunks are 330 / 321 kB raw (71 / 73 kB gzip). They load only for a th / hi worker, so the impact is low.
- **Flags:**
  - **`OVER_BY_MANAGER_UNTIL = "2026-11-30"` expired yesterday** (`src/lib/mes/rules/over-report.ts:14,38`). The "anyone may report over after a warning" branch is now dead code, unless the owner extends it again.
  - `VITE_AUTH_ENABLED` is always `"true"` in deploys (`scripts/with-app-env.mjs:15-17`), so every `authEnabled === false` branch is template code.
  - `PRINT_FAST_PATH` is off by default (`print-wake.server.ts:5`) with no plan to turn it on.
  - `scripts/check-auth-invariant.mjs` checks only the `VITE_AUTH_ENABLED` agreement, not server-function auth. The name is misleading.

## 3. Client performance

- **Build:** `vite build`, 41.6 s (client 21.0 s, SSR, then nitro). 143 client assets.
- **What every screen downloads** (`CLIENT_CHUNKS`):

  | Chunk | Raw | Gzip |
  |---|---|---|
  | `framework` | 334.6 kB | 106.9 kB |
  | `core` | 332.2 kB | 105.3 kB |
  | `styles` (CSS) | 131.2 kB | 24.0 kB |
  | **Total before the screen's own chunk** | | **≈ 236 kB** |

  The Hebrew book is bundled into `core`. en / th / hi are lazy (`i18n/t.ts:10-16`).
- **Heaviest screen chunks:**
  - `hash` 148.0 kB / 40.6 gz
  - `dispatch` 144.9 / 35.9
  - `ship` 129.9 / 30.9
  - `shared-Dbjc20Di` 83.8 / 23.7
  - `station._woId` 83.7 / 22.5
  - `order` 80.6

  `preview-host-bridge` (88.6 kB) loads only inside the preview frame (`src/components/preview-host-bridge.tsx:15`). Good.
- **PGlite is published as client static assets nobody loads:** `pglite-*.wasm` 9.85 MB, `pglite-*.data` 6.15 MB and `initdb-*.wasm` 0.39 MB sit in `.vercel/output/static/assets/`, and no client JS references them (grep over every client `.js`: 0 hits). They come from the SSR graph emitting PGlite's asset URLs. **Impact:** 16.4 MB on every deploy upload. No user cost. **Effort:** S.
- **Big static files:**
  - `public/film/gold-flow-film.mp4` 28 MB
  - `public/guide` 16 MB (6 PDFs of 1.3–3.0 MB, plus `img/` 3.8 MB)

  They have no cache rule (Vercel default: revalidate every time). Fonts are self-hosted, preloaded and `immutable` (`vite.config.ts:278`). Good.
- **Cold start:** the server bundle is 912 `.mjs` files, 28.9 MB. The static import closure of `index.mjs` is only **2 files / 53 kB**, and everything else is a lazy route chunk. Good.
- **The function folder is 95 MB.** 64 MB of it is `@napi-rs/canvas` for **both** `linux-x64-gnu` (34 MB) and `linux-x64-musl` (30 MB), used by one call (`artwork-stamp.server.ts:39`). `npm run build` (`copy-pglite-data.mjs`) also copies the 16 MB of PGlite files into the function. Vercel runs glibc, so the musl binary is dead weight, and PGlite is never used in production (`db.ts:20`, Neon whenever `DATABASE_URL` is set). **Impact:** a 250 MB function limit, and deploy / cold-download time. **Effort:** S.

## 4. Server performance and queries

- **N+1:** **532 SQL calls sit directly inside a loop**, across 296 loops in 121 files. 120 are reads; 412 are writes inside transactions. Only 3 loops use `Promise.all`. It is a lower bound: query helpers called inside a loop are not counted. Hot paths:
  1. `src/lib/mes/api/trucks.ts:67` `trucksView`: 4 selects per truck, plus 31 days of `truck_points` with no limit (`:69`).
  2. `src/lib/mes/deliveries.server.ts:247` (`deliveriesLive`) and `:677` (`deliveriesChanges`, the change feed the screen polls): one `truck_points` read per truck.
  3. `src/lib/mes/api/delivery.ts:1232` `closeShippedJobs`: 4 selects per order. Also `:1112` `linkWaitingPallets`: 2 per order.
  4. `src/lib/mes/api/dispatch.ts:53` (`addressPickNeeded`) and `:443` (`assignJobs`): 2 selects per job.
  5. `src/lib/mes/api/release.ts:619` `releaseWork`: 2 per work order.
  6. `src/lib/mes/pallet-api.ts:885` `createPallet`: 1 per part. The file has 34 in-loop calls.
  7. `src/lib/mes/stock-build.server.ts:155` `stockBalance`: a 4-table sum per customer/item pair.
  8. `src/lib/mes/api/orders.ts:204` `deleteOpenOrders`: 5 selects per order.
- **Unbounded reads:** **125** reads from large tables with no `limit` and no id filter, 96 of them with no time filter either. Many are bounded by an active status, which is fine. The ones that grow with history:
  - `src/lib/mes/api/delivery.ts:400` `listDeliveries`: every delivery note of the plant, plus a `count(*)` subquery per row. Checked by hand.
  - `src/lib/mes/api/customer-index.ts:106`: every customer × 3 correlated `max()` lookups by customer **name**. `deliveries.customer` has no index.
  - `src/lib/mes/api/orders.ts:916`: every `orders.job_no` of the plant, read on each order creation.
  - `src/lib/mes/order-read.server.ts:179`: all `items`, plus `distinct item_code` over all orders, on every AI order read.
  - `src/modules/legacy/server/screens.server.ts:203,210`: plant-wide `movements` scans.
  - `src/lib/mes/api/orders.ts:122`: all non-archived orders (`archived_at` has no index).
- **Indexes:** 506 index structures (232 `create index`, 222 PKs, 52 unique). Hot columns with no index that starts with them (counts are about):

  | Column | Uses in `where` / `on` | Index today |
  |---|---|---|
  | `work_orders.status` | 225 | none |
  | `route_steps.status` | 119 | none |
  | `movements.undone_at` / `plant_id` / `kind` | 55 / 40 / 40 | only `(work_order_id, created_at)` (`movements_wo_idx`) |
  | `orders.cancelled_at` / `archived_at` / `customer` | 40 / 19 / 27 | partial indexes only on `customer` |
  | `deliveries.pod_name` / `hash_status` / `kind` / `issued_at` | 27 / 16 / 15 / 14 | none |
  | `pallets.plant_id` / `from_center` | 28 / 18 | none |
  | `runs.phase` | 31 | none |
  | `mail_proposals.message_id` | join key | none |
  | `machines.center_id` | 21 | none |

  There are 15 single-column indexes that are a left prefix of a composite one: `orders_plant_idx`, `work_orders_plant_idx`, `route_steps_wo_idx`, `customers_plant_idx`, `items_plant_idx` and others. They cost writes and should be dropped **only after** `pg_stat_user_indexes` confirms they are unused.

  **Do not add indexes from this table blindly.** Run the measurement in PR-4 first: the plant tables are small today, and Postgres may rightly prefer a scan.
- **Timeouts:** the pool is `max: 5, idleTimeoutMillis: 10_000` (`src/lib/db.ts:106`). It has **no `statement_timeout`, `query_timeout` or `connectionTimeoutMillis`**. Only the legacy sync (`sync.server.ts:1121,1173`), the legacy reset (`api-reset.ts:72`) and `db-read` set one. A stuck query holds a pool slot until the function dies after 300 s (`maxDuration`); SKILL §9 already notes this for `riskCountsFor`.
- **Query stats are written and never read:** the nightly job stores the top 30 `pg_stat_statements` rows for 60 days (`query-stats.server.ts:18-19`, `control-api.ts:493`). No screen, report or alert reads `query_stats_snapshots`.

## 5. Cache

**Today:**

- **CDN:**
  - `/assets/*` is immutable, and a missing asset gets `no-store` (`scripts/no-cache-missing-assets.mjs`).
  - Fonts are immutable.
  - API and agent JSON is `no-store`.
  - Files are `private, max-age=86400` (`files/serve.server.ts:81,87`).
  - HTML and server functions get no cache. That is right: everything is per user.
- **Shared Runtime Cache** (`@vercel/functions` `getCache`, one region):
  - `cachedForPlant` (60 s, `plant-cache.server.ts:15-53`), but **used in one place** (`orders.ts:161`)
  - the hash bell / relay (300 s), the hash-sync flag (1 day) and the cron gate (2 h)
- **Per-instance `Map`s.** Each Fluid instance keeps its own, so hits are lower than the TTL suggests:
  - `cachedMember`, 30 s (`api/core.ts:191`)
  - risk counts, 3 min (`risk-api.ts:392`)
  - intake rules and item memory, 60 s
  - JWKS, 5 min
  - model prices, 24 h
- **Client:**
  - localStorage first paint (`lib/last-seen.ts`, `gf-last:*`): profile, today dot, role home, shortcuts, floor
  - lazy language chunks
  - **no shared query cache**

**Should be:**

1. **`bootstrap`** (`api/seed.ts:240`, called from `__root.tsx:52` on every full load). Its `loadMember` (`seed.ts:249`) **skips** `cachedMember`. Plant modules, grants, machines and stages are plant-wide and fit `cachedForPlant`.
2. **Reference lists**: `listCustomers` (`orders.ts:482`, opened from 5 screens), `listItems` (`orders.ts:541`) and `listDies` (`dies.ts:384`). Use `cachedForPlant` with a key cleared on write.
3. **Dashboards**: `loadRisk` (`/brief`, `risk-api.ts:385`, no cache), `floorStats` (no cache) and `getOpsCenter` (`api/ops.ts:13`, polled every 120 s by `ops.tsx:42`). A 30–60 s plant-keyed cache is safe; `/brief` is a morning read.
4. **Static files**: `/guide/*` and `/film/*`. Add `public, max-age=86400, stale-while-revalidate=604800`. The file names don't change, so not `immutable`.
5. **Client**: the same server function is fetched again by each screen (customers, items). A small shared in-memory promise cache keyed by function and arguments, with a short TTL, inside `safeCall`, gives most of what React Query would, without adding a library. Adopting React Query instead is a larger change, and no screen needs it today.

## 6. Data and cloud

- **Neon:**
  - one `pg` pool per instance (`max: 5`, idle 10 s) with `attachDatabasePool`
  - region `fra1`
  - `/api/health` and the crons don't wake the DB at night (`health.server.ts`, `cron-gate.server.ts`)
  - **Not verified from code: whether `DATABASE_URL` is the `-pooler` host.** The CTO should confirm in Vercel env; values were not read.
  - The read-only role is used only by `scripts/db-read.mjs` / `query-stats.mjs` (`scripts/read-connection.mjs`). The app has no read-only path, which is right, since reports run in the same transaction model.
- **Blob:** one wrapper (`files/blob.server.ts:8-43`), every file `private`, served through `/api/files` after the auth and plant check. Cleanup exists per feature (trial plant, mail files, proof of delivery). There is **no orphan sweep**: files whose DB row was deleted stay forever.
- **Vercel crons** (all behind `CRON_SECRET`, `routes/api/control/$.ts:10`):
  - `nightly` at 20:45 UTC
  - `mail-pull` every 10 min (gated: about hourly, every 2 min while a queue remains)
  - `meals-tick` every 5 min (no DB outside order days)

  The secret is compared with `!==`, not in constant time. Low risk.
- **GitHub schedules:**
  - backup (2 slots, one runs)
  - nightly tests (only when `main` changed, 4 shards)
  - ops-watch (every 30 min by day, hourly at night)
- **Background work:** 9 `waitUntil` calls, and no queue. Fine at this size.
- **Plant agents:**
  - **Print agent:** 2 s while printing, 10 s in work hours, 330 s at night (`rules/agent-wait.ts`). That is about **360 requests an hour per agent by day**, each a DB read; the no-DB fast path (`PRINT_FAST_PATH`) is off.
  - **hash-query:** long poll, 1–90 s.
  - **hash-sync:** hourly.
  - **gold-host and the connector:** server-paced.
- **Observability:**
  - Sentry server: errors only, scrubbed.
  - Sentry browser: `sampleRate 1`, `tracesSampleRate 0.05`.
  - Speed Insights, filtered to real visits.
  - Slow-call log over 3 s, and a Sentry event over 15 s (`error-report/slow.ts`).
  - Readable function ids.

  Good for the size. Missing: DB-side metrics on a screen (the query stats above).
- **Backups:**
  - nightly `pg_dump`, checked to open and to contain the core tables, plus Blob files
  - a weekly git bundle
  - a GitHub artifact kept **5 days**, plus a GOLD-SERVER copy kept 14 days
  - restore into a fresh Neon branch, on demand (`restore.yml`)

  **No restore drill is scheduled.** Neon's own point-in-time window depends on the plan and was not checked.

## 8. CI cost

Measured from the Actions API, 25.11 10:16 to 1.12 19:26 (6.4 days, the last 1,000 runs):

| Workflow | Runs | Billed minutes |
|---|---|---|
| `ci` | 361 (242 PR + 119 push) | **about 28 per run** (sum of jobs rounded up; Windows ×2) |
| Deployment checks | 108 | about 2.5 per run |
| Migrate | 31 | about 2.3 per run |
| Nightly tests | 6 | about 8 per run |
| `pr-review` | 335 | 0 (all skipped) |

Per `ci` run, from a sample of 30 PR and 30 push runs:

| Job | Billed minutes per run |
|---|---|
| DB tests, 4 shards | **23–24** |
| types, lint and build | 2.3 |
| select | 1 |
| checks | 1 |
| agent gate | 1 |
| Server Windows host (only when `gold-flow-server/` changes) | 2 |

- **Rate:** about 56 `ci` runs a day × 28 min ≈ **1,580 billed minutes a day ≈ 47,000 a month**.
  - At GitHub's Linux list price ($0.006–0.008 a minute) that is about **$280–380 a month**, well over the **$70 budget**, unless included minutes or a spending cap absorb it.
  - **The CTO should confirm against the billing page.** The billing endpoints returned no data for this token.
- **Where it goes:**
  - Push runs on `main` repeat the DB tests the PR already ran: 119 push runs × about 27 min ≈ 1/3 of the total.
  - Each shard pays `npm ci` (with 41 unused dependencies) and a Postgres start.
  - Every push to an open PR re-runs everything that was selected.

---

## Cleanup plan: the top 10 PRs, in order

Each is a self-contained brief. None has a migration, an agent change or a Hashavshevet write, except where marked. All need green `ci / checks`, the `npm run build` tail in the body, and a test that fails before and passes after.

### PR-1: Cut CI minutes (largest money item)
- **Scope:**
  1. On `push` to `main`, skip the DB-test shards when the merge commit's tree equals the PR head the shards already passed on. Simplest form: run the DB tests on push only when `scripts/ci-select-tests.mjs` selects files changed by the merge itself, not by the PR.
  2. The npm cache is already on (`ci.yml:44,121`). With PR-2 merged, `npm ci` gets lighter in every shard.
  3. Measure whether 3 shards instead of 4 cost fewer total minutes: each shard pays its own setup.
  4. Keep `concurrency.cancel-in-progress` for PRs (already there).
- **Files:** `.github/workflows/ci.yml`, `scripts/ci-select-tests.mjs`, `scripts/ci-classify.mjs`, plus their tests.
- **Tests:** extend `scripts/ci-workflow.test.mjs` / `ci-select-tests.test.mjs`: a push whose diff equals the merged PR selects no DB files, and a backmerge / direct push still selects.
- **Risk:** medium. A missed regression on `main` is caught by the nightly full suite (`nightly-tests.yml`, already on main changes).
- **Gain:** about 1/3 of the minutes.

### PR-2: Remove the 41 unused dependencies
- **Scope:**
  - Delete from `package.json` the packages listed in §2.
  - Move `typescript` to `devDependencies`.
  - For `@tanstack/router-plugin` and `lightningcss`, run `vite build` without each before removing it.
  - Regenerate `package-lock.json`.
- **Files:** `package.json`, `package-lock.json`.
- **Tests:** add `scripts/unused-deps.test.mjs`. It fails if a runtime dependency is imported nowhere in `src` / `server` / `vite.config.ts` / `scripts`, with an allowlist for build peers.
- **Risk:** low (tree-shaken today, so there is no runtime difference). Check the `npm run build` tail.

### PR-3: Stop shipping PGlite and the musl canvas to production
- **Scope:**
  - Exclude `pglite*.wasm` / `.data` / `initdb.wasm` from `.vercel/output/static/assets`: either a post-build delete with a check that no client JS references them, or keep PGlite out of the client graph.
  - Make `scripts/copy-pglite-data.mjs` a no-op when `VERCEL_ENV` is set (production uses Neon, `db.ts:20`).
  - Keep only `@napi-rs/canvas-linux-x64-gnu` in the function: a nitro `externals` trace exclude, or delete the musl folder after the build.
- **Files:** `scripts/copy-pglite-data.mjs`, `scripts/no-cache-missing-assets.mjs` (or a new post-build step), `vite.config.ts`.
- **Tests:** in `_test/build/`, the built static assets contain no `pglite*` and the function has no `canvas-linux-x64-musl`. The preview / PGlite path still boots locally (existing tests).
- **Risk:** low. Watch `artwork-stamp.server.ts` (the canvas) in the deployment checks.
- **Gain:** about 16 MB of static upload and about 46 MB of function per deploy.

### PR-4: Measure before indexing: a query-stats view
- **Scope:**
  - Show the newest `query_stats_snapshots` (already stored nightly) on `/ops`: top 15 by total time, calls, mean, and change since last week.
  - Add a db-read query file `scripts/db-read/index-usage.sql` (`pg_stat_user_indexes` + `pg_stat_user_tables` seq_scan / idx_scan for the 15 hot tables) for the CTO to run.
- **Files:** `src/lib/mes/api/ops.ts`, `src/routes/_app/ops.tsx`, `src/lib/mes/query-stats.server.ts`, the i18n books, `scripts/db-read/index-usage.sql`.
- **Tests:** a DB test that the ops payload carries the top rows from a seeded snapshot.
- **Risk:** low (read only, admin only). **The CTO runs the db-read workflow; a builder does not.**

### PR-5: Statement timeout and bounded reads
- **Scope:**
  1. In `src/lib/db.ts`, set `statement_timeout` (for example 25 s via the `options` connection parameter or `SET` on connect) and `connectionTimeoutMillis: 10_000`. The legacy sync and reset keep their own longer `SET LOCAL`.
  2. Add a `limit` / date window to the history-growing reads in §4: `listDeliveries` (paging, and the line count by `group by` instead of a subquery per row), `customer-index.ts:106`, `orders.ts:916` (an `exists` check on the new number instead of reading every one), `order-read.server.ts:179`, `trucks.ts:69`.
- **Files:** `src/lib/db.ts`, `src/lib/mes/api/delivery.ts`, `customer-index.ts`, `orders.ts`, `order-read.server.ts`, `trucks.ts`, and the screens that page.
- **Tests:** a DB test per read (the limit is respected, and paging returns the next page). A test that a `pg_sleep` past the timeout fails cleanly with the existing error toast.
- **Risk:** medium. A legitimate long nightly query could hit the timeout, so the nightly path gets its own `SET LOCAL`.

### PR-6: Fix the hot N+1 loops
- **Scope:** rewrite the hot reads in §4 items 1–5 as one set-based query each:
  - `trucksView`, `deliveriesLive`, `deliveriesChanges`: one `truck_points` query with `distinct on (truck_id)` or `= any($ids)`
  - `addressPickNeeded`, `assignJobs`, `releaseWork`, `linkWaitingPallets`: `= any($ids)` reads before the loop, writes unchanged
- **Files:** `src/lib/mes/api/trucks.ts`, `deliveries.server.ts`, `api/dispatch.ts`, `api/release.ts`, `api/delivery.ts`.
- **Tests:** the existing DB tests for these (`dispatch`, `logistics-bot`, `route-plan`, `release-issues`, `ship-scan`) must stay green. Add a test that counts queries (a wrapper around `getSql` in the test harness) for `trucksView` with 5 trucks: it must be constant, not 5 × 4.
- **Risk:** medium (logic-preserving rewrite). One area per commit.

### PR-7: Cache bootstrap, reference lists and dashboards
- **Scope:**
  1. `bootstrap` uses `cachedMember` and puts modules, machines and stages in `cachedForPlant`.
  2. `listCustomers`, `listItems` and `listDies` go through `cachedForPlant` (60 s), and each write to those tables clears the key (`forgetPlant(plantId, key)`).
  3. `loadRisk`, `floorStats` and `getOpsCenter`: a 60 s plant-keyed cache.
  4. A client-side promise de-dupe in `safeCall` for identical in-flight calls.
- **Files:** `src/lib/mes/plant-cache.server.ts`, `api/seed.ts`, `api/core.ts`, `api/orders.ts`, `api/dies.ts`, `risk-api.ts`, `api/ops.ts`, `src/lib/safe-call.ts`.
- **Tests:**
  - A DB test: a second call within the TTL runs no query, a write clears the key, and a member's role change is seen after `forget`.
  - A unit test for the in-flight de-dupe.
  - Extend `_test/db/plant-cache.test.ts` and `cache-by-key.test.ts`.
- **Risk:** medium (stale data). Keep TTLs ≤ 60 s and clear on every write path; `/brief` gets "as of" text through `t()`.

### PR-8: Delete confirmed dead code (after the CTO confirms the list below)
- **Scope:**
  - Delete the files and exports in the list below that the CTO confirms.
  - Remove the expired `OVER_BY_MANAGER_UNTIL` branch only if the owner does not extend it.
  - Remove the confirmed unused i18n keys from all four books.
  - Drop `export` from the 297 symbols used only in their own file (mechanical; optional and separate).
- **Files:** the files in the list, `src/lib/i18n/*.ts`, `src/lib/mes/rules/over-report.ts`.
- **Tests:**
  - `scripts/dead-files.test.mjs`: every `src` file is reachable from a route, `start.ts`, `router.tsx`, `server/` or a test, with an allowlist for type-only files.
  - `_test/db/i18n-books.test.ts`: every key has a use.
- **Risk:** low. **It is a delete, so it waits for the CTO's yes on the list.**

### PR-9: A guard that every server function has auth middleware
- **Scope:** a test that walks `src/**` for `createServerFn(` and fails if a function has no `.middleware([...])` from `src/lib/auth/middleware.ts`. Allowlist the 7 token functions by name. Rename `scripts/check-auth-invariant.mjs` to say what it checks (`check-auth-flag`), or document it.
- **Files:** `scripts/server-fn-auth.test.mjs` (new), `scripts/check-auth-invariant.mjs`, `package.json` (test list).
- **Tests:** the new test itself, plus a fixture file without middleware that it rejects.
- **Risk:** none at runtime.

### PR-10: Cache headers for /guide and /film, and break the 3 import cycles
- **Scope:**
  - Add a route rule `"/guide/**"`, `"/film/**"`: `public, max-age=86400, stale-while-revalidate=604800` (`vite.config.ts` next to the `/fonts` rule at :278).
  - Move the shared pieces of the three cycles in §1 into leaf files (`api/die-common.ts`, `rules/hash-common.ts`, `ai/compare-types.ts`).
- **Files:** `vite.config.ts`, the 9 files in the cycles.
- **Tests:**
  - `_test/build/` checks the header on a built `/guide/*.pdf`.
  - `scripts/module-boundary.test.mjs` (or a new test) fails on any runtime import cycle in `src/lib/mes`.
- **Risk:** low.

### Later (not top 10)

- **Agent self-update signature:** sign `hash-sync.ps1` / `hash-query.ps1` at release and verify on the plant computer. This is an **agent change**, so the owner's yes is needed before the merge.
- **A scheduled monthly restore drill** (`restore.yml` on a schedule into a throwaway Neon branch, then delete the branch).
- **A Blob orphan sweep** (nightly: list a prefix and delete files no row references, dry run first). This is a delete, so the CTO decides.
- **Print agent fast path** (`PRINT_FAST_PATH=1`): about 360 DB reads an hour per agent by day drop to near zero. Needs a production flag change, so the CTO decides.
- **Postgres RLS for plant isolation:** a migration. Large; only if outside buyers (trial plants) grow.
- **Index additions from PR-4's measurement** (`work_orders(plant_id, status)`, `route_steps(work_order_id, status)`, `movements(plant_id, kind, created_at)` and so on): a migration.
- **Split the files over 1,500 lines** when they are next touched (`order.tsx`, `hash-reports.tsx`, `station.$woId.tsx`, `ship.tsx`, `quote.tsx`, `delivery.ts`).
- **Number-check guard:** refuse a duplicate migration number (three exist: 0011, 0150, 0259).

---

## For the CTO to confirm before anything is deleted

Evidence for each item:

- "unreachable" means no import path from any route, `src/start.ts`, `src/router.tsx` or `server/` (static or dynamic `import()`).
- "no importer" means no file in `src`, `server`, `_test` or `scripts` imports the name.

**Files that are unreachable from the app** (code, not type-only):

| File | Evidence |
|---|---|
| `src/components/barcode.tsx` | unreachable; its only importee `src/lib/mes/barcode.ts` is used by nothing else |
| `src/lib/mes/barcode.ts` | imported only by `barcode.tsx` above |
| `src/components/order-spec.tsx` | unreachable; `SpecSections` has no importer |
| `src/lib/mes/structure.ts` | unreachable; `STRUCTURE` has no importer |
| `src/lib/multiplayer/index.ts`, `src/lib/multiplayer/p2p.ts` | unreachable; template peer-to-peer module (only `VITE_STUN_URLS` refers to it) |
| `src/lib/app-data/index.ts`, `readiness.ts`, `use-connector-readiness.ts` | unreachable; template connector-readiness hooks. `readiness.ts` holds the one public server function with no middleware |
| `src/lib/app-data/client.server.ts`, `errors.ts`, `login.ts`, `readiness-schedule.ts`, `server-only.ts` | reachable only from tests (`src/lib/app-data/app-data.test.ts`, `readiness-schedule.test.ts`). Delete with their tests if the connector platform is not used |

**Exports with no importer and no use in their own file:**

- `src/lib/auth/gates.tsx:27,36,54`: `SignedIn`, `SignedOut`, `SignInGate`
- `src/lib/auth/server.ts:304`: `readSessionToken`
- `src/lib/mes/api/prepress.ts:153`: `prepressFor`
- `src/lib/mes/hash-audit.server.ts:13`: `HASH_SETTING_ACTIONS`
- `src/lib/mes/rules/ext-route.ts:46`: `isInHouse`
- `src/lib/mes/rules/hash-intent-lexicon.ts:231`: `isStop`
- `src/lib/mes/rules/material-memory.ts:65`: `closeness`
- `src/lib/mes/rules/pallet-qa.ts:9`: `QA_DEFAULT_SCOPE`
- `src/lib/mes/rules/pallet-state.ts:29`: `POD_KIND_LABEL`
- `src/lib/mes/rules/po-complete.ts:69`: `eanCode`
- `src/lib/mes/rules/remote-printer.ts:31`: `printerFromRemoteTarget`
- `src/lib/mes/rules/stock-mode.ts:25`: `SURPLUS_CODE`
- `src/lib/mes/rules/two-sided.ts:25`: `SIDE_LABEL`
- `src/lib/nest/engine/generator/template.mjs:135`: `zoneSizes`
- `src/lib/nest/engine/parse.mjs:23`: `parsePdf`
- `src/lib/skew-fetch.ts:26`: `throwsSkew`
- Types: `rules/intake-inbox.ts:12` `InboxOutcome`, `rules/job-flow.ts:10` `FlowPerson`, `rules/stock-mode.ts:28` `StockSign`

**Runtime dependencies imported nowhere** (41): the list in §2.

**Feature branches that are off for good:**

- `rules/over-report.ts` `overByManagerOpen` after 30.11. Delete unless the owner extends it.
- `authEnabled === false` branches. `VITE_AUTH_ENABLED` is always on in deploys.

**i18n keys never referenced** (52 sure, up to 127). By namespace:

| Namespace | Keys |
|---|---|
| `accuracy.*` | 17 (the intake accuracy panel's old columns) |
| `pack.*` | 12 |
| `print.*` | 11 |
| `st.*` | 10 (for example `st.stepInstr`, `st.labelsBatch`, `st.notInRoute`) |
| `paper.*` | 10 |
| `foil.*` | 8 |
| `wk.day1`–`wk.day6` | 6, probably used through a template; keep |
| `mount.*` | 6 |

The full list comes from the scan script in PR-8's test.

**Not dead (checked), keep:**

- `src/lib/auth/popup.server.ts` (dev middleware in `vite.config.ts`)
- `src/lib/db-types.check.ts` (type check in the deployment checks)
- the type-only files `po-templates/types.ts`, `i18n/book.ts`, `rules/stock-view.ts`
- `preview-host-bridge` (lazy, frame only)
- every route
