# 03 — Modules, dependency DAG, lifecycle and disable policy

## 1. Catalog (proposed v1)

Refreshed 01.12.2026 against `main` at `5f4c86c0`: registered ids today are `purchasing`, `meals`, `legacy`, `logix_ops`, `logix_blocks`, `logix_agent_notify`. `scripts/module-boundary.test.mjs` already fails on a core import of a module that is not a listed socket, so the "core never imports a module" rule below is enforced in CI today.

"Registered" = a `MODULES` entry in `src/modules/registry.ts` today. "Core area" = code that exists in `src/lib/mes` and is part of the product but not a registered module. Whether a core area is sold separately is a **product decision** (UNKNOWN-09, owner the owner via CTO); the catalog lists it so the DAG is complete.

| Module id | Today | Code anchor | Tables (namespace) | Screens / tabs | Required | Optional | Connectors |
|---|---|---|---|---|---|---|---|
| `core` | core area (always on) | `src/lib/mes/api/{orders,open,release,station,workorder,stock,delivery}.ts` | `orders`, `work_orders`, `runs`, `movements`, `pallets`, `deliveries`, … | `/order`, `/open`, `/release`, `/centers`, `/station`, `/queue`, `/ship` … | — | — | — |
| `printing` | core area | `printer-api.ts`, `print-agent*.ts`, `public/print-agent/**` | `printers`, `station_printers`, `machine_printers`, `print_jobs`, `print_agents`, `connector_enrollments` | ניהול → מדפסות | core | — | `edge_agent` |
| `quotes` | core area | `src/lib/mes/quote-api.ts`, `quote.ts`, `quote-rules.ts`, `api/agent.ts`, `pack-pricing.server.ts` | `quotes`, `agent_quotes`, `agent_links` | `/quote`, `/p/<token>` | core | `dies` | — |
| `dies` | core area | `src/lib/mes/api/dies.ts`, `die-*.ts`, `die-layout-api.ts` (GOLD-NEST) | `dies`, `die_events` | `/dies` | core | — | — |
| `mail_intake` | core area (out of scope to change) | `src/lib/mes/mail/**` | `mailboxes`, `mail_messages`, `mail_files`, `mail_rules` | ניהול → תיבת דואר | core | — | `mail` |
| `dispatch` | core area | `api/dispatch.ts`, `truck-plan.ts`, `week-plan.ts`, `driver-app.server.ts` | `truck_*`, `driver_devices`, `route_requests`, `delivery_actions` | `/dispatch`, ניהול → משאית | core | `printing` | `driver_app` |
| `logix_ops` | **registered** | `logix-ops.server.ts` | `logix_proposals`, `logix_exceptions`, `promised_dates` | tab in `/dispatch` | dispatch | — | — |
| `logix_blocks` | **registered** | `logix.server.ts` | — | — | dispatch | — | — |
| `logix_agent_notify` | **registered** | `logix.server.ts` | `tasks` rows | — | dispatch | — | — |
| `logistics_bot` | core area | `logistics-bot.server.ts` | `logistics_bot`, `bot_feedback` | ניהול card | dispatch | `connector_hashavshevet` (read, money stripped) | — |
| `purchasing` | **registered** | `src/modules/purchasing/**` | `purchase_*` | `/purchasing`, `/receive` | core | `connector_hashavshevet` (status, PO import) | — |
| `meals` | **registered** | `src/modules/meals/**` | `meal_*` | tab `meals` | core | `printing` (fax) | — |
| `connector_hashavshevet` | core area (untouched) | `hash-sync.server.ts`, `hash-query.server.ts`, `public/hashavshevet/**` | `hash_sync`, `hash_pairings`, `hash_queries`, `deliveries.hash_*` | `/hash`, ניהול → חשבשבת | core | — | `hashavshevet@legacy` |
| `legacy` (was `legacy_sync` in rev 1–2) | **registered** (since the rev 1 baseline; `MODULE_IDS` has it on `main` 01.12) | `src/modules/legacy/**`, socket `lib/mes/legacy-sync-hook.ts` | `legacy_sync`, `legacy_decisions` | tab `legacy` in ניהול → מערכת ישנה | core | — | `goldplms` |
| `ops_center` | **registered, on by default** (stage B PR 3, 01.12; read only, owner/admin, no AI, no migration) | `src/modules/ops_center/**` (api, server, rules, ui), `scripts/ops-watch.mjs` | none of its own (reads other areas, filtered by `plant_id`) | `/ops` (מרכז תפעול) | core | the other modules' tiles show only when they are on | — |
| `gantt` | **registered, on by default** (stage B PR 3, 01.12) | `src/modules/gantt/**` (api, ui); the rules `rules/gantt.ts` stay in the core (risk-api reads them) | none of its own (plan columns on `work_orders`) | `/gantt` | core | — | — |
| `trial_demo` | core area today (`src/lib/mes/api/trial.ts`, `trial-floor.ts`, `routes/trial.*`); **to become its own module (the owner, D-6)** | `api/trial.ts`, `api/trial-floor.ts`, `trial-care.server.ts` | `trial_plants`, `trial_files`, `trial_events` | `/trial`, `/trial-plants` | core | — | — |
| `backup` | core area (owner tab) | `api/backups.ts`, workflows | `backup_*` | ניהול → גיבוי | core | `printing` (agent key reports the copy) | — |

Rules from today that stay: module tables carry the module's name (`purchase_*`); core never imports a module except through documented sockets (`subcontract-hook.ts`, `purchase-hash-hook.ts`); a partner user gets modules only via personal grants.

## 2. Dependency DAG

```mermaid
flowchart BT
  core
  printing --> core
  quotes --> core
  dies --> core
  quotes -. optional .-> dies
  mail_intake --> core
  dispatch --> core
  dispatch -. optional .-> printing
  logix_ops --> dispatch
  logix_blocks --> dispatch
  logix_agent_notify --> dispatch
  logistics_bot --> dispatch
  logistics_bot -. optional .-> hash["connector_hashavshevet"]
  purchasing --> core
  purchasing -. optional .-> hash
  meals --> core
  meals -. optional .-> printing
  hash --> core
  legacy_sync --> core
  backup --> core
```

Today `purchasing.needs` says "חיבור לחשבשבת (הסוכן בשרת)" (free text). In the DAG it is **optional**, because purchasing works without Hashavshevet (drafts, approval, receive) and only the PO import/status needs it. UNKNOWN-10 asks the CTO to confirm.

## 3. Dependency matrix (row requires column)

R = required, O = optional (feature degrades, module still works), — = none.

| ↓ requires → | core | printing | dies | dispatch | connector_hashavshevet |
|---|---|---|---|---|---|
| printing | R | — | — | — | — |
| quotes | R | — | O | — | — |
| dies | R | — | — | — | — |
| mail_intake | R | — | — | — | — |
| dispatch | R | O | — | — | — |
| logix_ops | R | — | — | R | — |
| logix_blocks | R | — | — | R | — |
| logix_agent_notify | R | — | — | R | — |
| logistics_bot | R | — | — | R | O |
| purchasing | R | — | — | — | O |
| meals | R | O | — | — | — |
| connector_hashavshevet | R | — | — | — | — |
| legacy_sync | R | — | — | — | — |
| backup | R | O | — | — | — |

## 4. Installation lifecycle (per plant × module)

```mermaid
stateDiagram-v2
  [*] --> unavailable
  unavailable --> eligible: catalog lists it for the plan
  eligible --> trial: trial grant (snapshot state=trial)
  eligible --> entitled: subscription (snapshot state=entitled)
  trial --> entitled: purchase
  trial --> eligible: trial ended, never installed
  entitled --> provisioning: owner starts setup
  trial --> provisioning: owner starts setup
  provisioning --> configuring: schema/namespace ready
  configuring --> ready: all required steps done + readiness checks pass
  configuring --> configuring: retry step (idempotent)
  ready --> active: owner activates
  active --> suspended: owner disables / entitlement expired / dependency suspended
  suspended --> active: re-enable (entitled + deps active)
  suspended --> archived: explicit archive (retention rules)
  archived --> suspended: restore from archive (if retention allows)
  provisioning --> eligible: cancel (compensating actions)
  configuring --> eligible: cancel (compensating actions)
```

| State | New writes | Background | Reads | Archival reads | Completion actions | Menu |
|---|---|---|---|---|---|---|
| unavailable / eligible | no | no | no | no | no | gallery only |
| trial / entitled (not installed) | no | no | no | no | no | gallery: "התקנה" |
| provisioning / configuring | setup only | setup only | setup screens | no | no | wizard |
| ready | no (except test actions) | no | yes | yes | no | "הפעלה" |
| active | yes | yes | yes | yes | yes | full |
| suspended | **no** | **no** | authorized only | yes | **listed only** | read-only badge |
| archived | no | no | no | per retention, owner only | no | hidden |

Entitlement and installation are separate (ADR-003): an `active` installation whose lease expired behaves as `suspended` for writes without its state being changed, so renewing restores it with no data step.

**Legacy mapping (flag-off, Topology 0):** `plant_modules.enabled = true` ⇔ `active`; row with `enabled = false` ⇔ `suspended`; no row ⇔ `eligible`. No data migration in Stage B.

## 5. Disable policy and in-flight completion actions

Each module lists its completion actions in its manifest (`disablePolicy.completionActions`), each with the resource, the qualifying state and the qualifying-time column the handler must prove (19 §2). Each one is reviewed individually (GF-PLAT-001 §3) and audited on use (`platform_audit` row `completion_action_used`). Proposed lists — **every entry needs Codex/CTO review** (UNKNOWN-11):

| Module | Completion actions allowed while suspended | Blocked while suspended | Never affected |
|---|---|---|---|
| core | n/a (cannot be disabled) | — | — |
| dispatch | driver signs/POD for notes already issued and on a truck; mark delivered; print an already-issued note copy | new truck plan, new assignment, bot plan writes | delivery notes, POD files, `delivery_events` (legal evidence) |
| logix_* | none (they are switches over dispatch) | proposals, exceptions, blocks | data in `logix_*` kept |
| purchasing | receive goods against a PO already sent to a supplier; record a supplier invoice for it | new PO, approval, sending to supplier, Hashavshevet queueing | `purchase_*` history |
| meals | close today's order list already sent | new menu, new order | history, monthly report read |
| printing | jobs already queued and fresh (`JOB_FRESH_MIN`) finish | new jobs | printers config |
| logistics_bot | none | all bot calls (`401 module_suspended`) | `delivery_actions` log |
| connector_hashavshevet | `reconcile` of exports already sent | new exports, imports | `hash_sync` settings and history |

Dependency on disable: disabling `dispatch` while `logix_ops` is active → `409 dependents_active` unless the request lists `logix_ops: suspend_dependent`. Optional dependencies degrade with a message (e.g. purchasing without Hashavshevet shows "החיבור לחשבשבת לא פעיל").

## 6. Upgrades across schema versions

- A module version declares `db.migrations` (additive files, numbered against `main` at landing) and `requires.coreSchema >= N`.
- Upgrade runs: preflight (DAG + version ranges + readiness) → apply migrations (migrator, one transaction per file, as today) → health checks → flip `module_version` on the installation. A failed health check leaves the previous code path active (flag) and the new tables unused.
- Downgrade of code is allowed while the new schema stays (additive); downgrade of schema is not done on production.
