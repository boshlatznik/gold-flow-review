# 02 — Current architecture (as-is, baseline `22cb0c9`)

GOLD FLOW today is **one TanStack Start application, one Postgres datastore (Neon), one Blob store and one deployment (Vercel, region fra1)**. It already holds more than one plant: the vendor's own plant ("Gold Letter", the home plant), self-serve trial plants, and any plant opened with `PLANT_SIGNUP=open`. Plant separation is done in application code only.

## 1. Runtime map

```mermaid
flowchart LR
  subgraph Browser["Browser / tablet / phone"]
    UI["Plant app screens (src/routes/_app/**)"]
  end
  subgraph Vercel["Vercel deployment (one)"]
    SF["Server functions\ncreateServerFn + authMiddleware"]
    API["Server routes src/routes/api/**"]
    CRON["Crons (vercel.json)\n/api/control/nightly, /api/control/mail-pull"]
    RC["Vercel Runtime Cache\ngold-pa, gold-hs, gold-cron"]
  end
  DB[("Neon Postgres\none DB, all plants\n_migrations")]
  BLOB[("Vercel Blob\nplants/<plantId>/…")]
  subgraph Plant["Plant LAN (each plant)"]
    PA["Print agent .ps1\n(npa_ key)"]
    HS["Hashavshevet agents\nhash-sync / hash-query (nhs_ key)"]
    BK["Backup copy .ps1\n(GitHub read key, DPAPI)"]
    PR["Printers (spooler, 9100)"]
  end
  DRV["Driver app\n(ndr_ device key)"]
  BOT["Logistics bot\n(gfl_ plant key)"]
  GH["GitHub Actions\nbackup / restore / migrate / ci"]

  UI --> SF
  SF --> DB
  SF --> BLOB
  API --> DB
  CRON --> DB
  PA -- "outbound HTTPS poll" --> API
  HS -- "outbound HTTPS poll" --> API
  BK -- "report" --> API
  PA --> PR
  DRV --> API
  BOT --> API
  GH --> DB
  SF --> RC
  API --> RC
```

## 2. How a request finds its plant

```mermaid
sequenceDiagram
  participant B as Browser
  participant MW as authMiddleware (src/lib/auth/middleware.ts)
  participant H as Handler (e.g. api/dispatch.ts)
  participant C as requireMember (api/core.ts:191)
  participant DB as Postgres
  B->>MW: server fn call (session cookie)
  MW->>MW: assertSameSiteRequest()
  MW->>MW: requireUserId() ; refuse "trial-…" unless trialAuthMiddleware
  MW->>H: context.userId
  H->>C: requireMember(userId, {trial?, partner?})
  C->>DB: loadMember: members ⋈ plants ⋈ user ⋈ trial_plants ⋈ partners + plant_modules + member_grants (where m.user_id = $1)
  DB-->>C: one row (members.user_id is PK)
  C-->>H: Member {plantId, role, roles, modules, grants, trial, partnerId}
  H->>H: requireRole / requireModule / assertTrialOpen / assertPartnerWo
  H->>DB: queries with "where plant_id = member.plantId"
```

Key facts:
- **The plant is always derived from the authenticated user** (`members.plant_id`). No server function validator accepts a client `plantId` (verified by grep of validators; UNKNOWN-02 asks for a lint rule to keep it so).
- **Keyed machine clients** (print agent, Hashavshevet agents, bot, driver, intake bot, meals bot, legacy sync) resolve the plant from the key row. Keys are stored as unsalted SHA-256 (`hashToken`, `src/lib/mes/print-agent.ts`).
- **Crons** authenticate with `CRON_SECRET` and iterate plants themselves (`regularPlantIds()`, mailbox list).

## 3. Where plant scope is enforced today

| Layer | Mechanism | Path | Gap |
|---|---|---|---|
| Request | session → member → `plantId` | `core.ts` | 1 user = 1 plant |
| Screen | `canOpen`, `canTab` | `src/lib/mes/rules/roles.ts` | UI only; server re-checks |
| Server action | `requireRole`, `requireModule`, `assertTrialOpen`, `assertPartnerWo` | `core.ts` | per function, by convention |
| SQL | `where plant_id = $plant` | every API file | **no DB enforcement** (no RLS, no composite FKs) |
| Files | path prefix `plants/<plantId>/` must match member | `src/lib/mes/files/serve.server.ts` | good |
| Background | per-plant loops, direct `plant_modules` checks | `control-api.ts`, hooks | not centralized (INV-16) |

## 4. Product-level "vendor" functions living inside the plant app

These already behave like a small control plane, but inside the plant datastore and keyed to the inferred home plant:

| Vendor-like function | Where | Notes |
|---|---|---|
| Trial signup (public) | `api/trial.ts` `startTrial` | creates a plant in the production DB |
| Trial leads board | `api/trial.ts` `listTrialPlants` (home-plant owner only) | reads every trial plant's profile |
| Trial expiry and deletion | `trial-care.server.ts` | 30 days → read-only; +60 → delete |
| Module switching | `src/modules/api.ts` `setModule` | plant owner switches; no vendor involvement |
| Agent version rollout | `AGENT_VERSION` in `rules/agent-wait.ts` | global for every plant |
| Backup status | `api/backups.ts` | `backup_runs` is global |

The platform design moves these to the control plane **without breaking the existing ones** (ADR-010: legacy remains authoritative until a per-plant opt-in).

## 5. Deployment and release flow today

- Production deploys from `main` on Vercel. `ci / checks` runs on every PR into `main`/`next` (`.github/workflows/ci.yml`).
- Migrations: `db:check` (read-only) in build; `db:migrate` only via `migrate.yml` with a backup first. `release.yml` stops while a production migration is pending.
- Agents self-update from files under `public/` when the server reports a new version.

## 6. What this means for the platform

1. The existing app is already a **modular monolith with a module registry and per-plant activation**. The platform extends it; it does not replace it.
2. **One datastore per deployment** is the current reality. Topology 1 ("a dedicated datastore per plant") is the smallest step: one more deployment per new plant, same code, no shared-DB isolation risk (ADR-006).
3. A shared datastore for external customers needs DB-enforced scope that does not exist today (no RLS, no composite FKs). That is Topology 2 and comes later, with its own evidence.
4. The "vendor" functions above must get an explicit vendor identity (CONFLICT-03) before any second regular customer plant exists.
