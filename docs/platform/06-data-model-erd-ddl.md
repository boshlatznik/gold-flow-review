# 06 — Data model: ERDs and illustrative DDL

> **Illustrative only.** Nothing below is a migration. No number is assigned. Real migrations are written in Stage B+ against `main` and every open PR, additive only, with tests in `test:db`.

Candidate entities from #158 §5 mapped to a plane and to existing tables:

| Candidate (#158) | Plane | Decision | Existing table reused |
|---|---|---|---|
| tenants | control | new | — |
| plants | control registry + plant | **reuse** `plants.id` as the opaque id; control keeps `cp_plants` | `plants` (0002) |
| plant_deployments | control | new | — |
| plant_datastores | control (metadata only, never a connection string) | new | — |
| module_catalog, module_versions, module_dependencies | control (issuer); plant ships the same manifests in code | new | `src/modules/registry.ts` (code) |
| plans, plan_entitlements | control | new | — |
| tenant_subscriptions, subscription_events | control | new | — |
| trial_grants | control | new (self-serve `trial_plants` stays) | `trial_plants` (0108), plant side |
| plant_module_installations | plant | new; legacy `plant_modules` stays and is read in flag-off | `plant_modules` (0216) |
| module_setup_runs, module_setup_steps | plant | new | — |
| license_leases | control (issued) + plant `entitlement_snapshots` (applied) | new | — |
| usage_events | control (bounded counters) | new | — |
| connector_definitions | control (catalog) | new | — |
| plant_connectors | plant | new (wraps legacy connector rows) | `hash_sync` (0127), `mailboxes` (0030), `legacy_sync` (0038) |
| edge_agents | plant (authoritative) + control mirror (metadata) | **reuse** `print_agents` | `print_agents` (0024) |
| edge_agent_certificates | plant | new (Stage E) | — |
| printers | plant | **reuse** | `printers` (0017) |
| print_queues | plant | **reuse** as mapping | `station_printers` (0017/0069), `machine_printers` (0160) |
| print_jobs | plant | **reuse** | `print_jobs` (0017) |
| provisioning_jobs | control | new | — |
| support_access_grants | control (request) + plant (approval, authoritative) | new | — |
| platform_audit | each plane its own | new | (no generic audit table today, INV-48) |
| module_outbox | plant | new | (per-feature queues stay, INV-49) |
| rollout_switches | plant | new (split from `plant_modules`) | `plant_modules` rows `logix.*` |

## 1. Control-plane ERD

```mermaid
erDiagram
  tenants ||--o{ cp_plants : owns
  tenants ||--o{ tenant_subscriptions : holds
  tenants ||--o{ trial_grants : receives
  cp_plants ||--o{ plant_deployments : "runs as"
  plant_deployments ||--|| plant_datastores : uses
  plans ||--o{ plan_entitlements : grants
  module_catalog ||--o{ module_versions : has
  module_versions ||--o{ module_dependencies : requires
  plan_entitlements }o--|| module_catalog : "of module"
  tenant_subscriptions }o--|| plans : "on plan"
  tenant_subscriptions ||--o{ subscription_events : logs
  cp_plants ||--o{ license_leases : "issued for"
  plant_deployments ||--o{ license_leases : "bound to"
  cp_plants ||--o{ provisioning_jobs : "target of"
  cp_plants ||--o{ cp_installation_mirror : mirrors
  cp_plants ||--o{ cp_agent_mirror : mirrors
  cp_plants ||--o{ usage_events : reports
  cp_plants ||--o{ support_access_requests : "requested for"
  connector_definitions ||--o{ cp_connector_mirror : "type of"
  vendor_users ||--o{ cp_audit : acts
```

## 2. Plant-plane ERD (new tables beside legacy, legacy ids kept)

```mermaid
erDiagram
  plants ||--o{ members : "legacy (user_id PK)"
  plants ||--o{ plant_modules : "legacy activation"
  plants ||--o{ plant_module_installations : "new"
  plant_module_installations ||--o{ module_setup_runs : "setup attempts"
  module_setup_runs ||--o{ module_setup_steps : steps
  plants ||--o{ entitlement_snapshots : "applied leases"
  plants ||--o{ rollout_switches : "new"
  plants ||--o{ plant_connectors : "new"
  plants ||--o{ print_agents : "legacy = edge_agents"
  print_agents ||--o{ edge_agent_certificates : "Stage E"
  plants ||--o{ printers : legacy
  printers ||--o{ print_jobs : legacy
  print_agents ||--o{ print_jobs : "claims"
  plants ||--o{ support_access_grants : approves
  plants ||--o{ platform_audit : records
  plants ||--o{ module_outbox : emits
```

## 3. Illustrative DDL — plant plane

Composite ownership is used on every new table: parents get `unique (plant_id, id)`; children reference `(plant_id, parent_id)`. Legacy tables are not altered here.

```sql
-- ILLUSTRATIVE — NOT A MIGRATION
create table plant_module_installations (
  plant_id        text not null references plants(id),
  module_id       text not null,                       -- manifest id, e.g. 'purchasing'
  state           text not null check (state in ('unavailable','eligible','trial','entitled','provisioning',
                                                 'configuring','ready','active','suspended','archived')),
  module_version  text not null,                       -- semver of the manifest
  schema_version  integer not null default 0,
  version         integer not null default 1,          -- optimistic concurrency
  state_reason    text not null default '',            -- enum-ish code, no free text from users
  changed_at      timestamptz not null default now(),
  changed_by      text,                                -- user id or service identity id
  primary key (plant_id, module_id)
);

create table module_setup_runs (
  id              text primary key,                    -- uuid
  plant_id        text not null references plants(id),
  module_id       text not null,
  idempotency_key text not null,                       -- client-provided, scoped per plant+module
  status          text not null check (status in ('running','waiting_input','failed','succeeded','cancelled')),
  started_at      timestamptz not null default now(),
  finished_at     timestamptz,
  version         integer not null default 1,
  unique (plant_id, id),
  unique (plant_id, module_id, idempotency_key),
  foreign key (plant_id, module_id) references plant_module_installations(plant_id, module_id)
);
-- at most one live run per plant+module
create unique index module_setup_runs_one_live on module_setup_runs (plant_id, module_id)
  where status in ('running','waiting_input');

create table module_setup_steps (
  plant_id        text not null,
  run_id          text not null,
  step_id         text not null,                       -- from manifest.setupWizard.steps[].id
  status          text not null check (status in ('pending','running','done','failed','skipped','compensated')),
  attempt         integer not null default 0,
  input_hash      text not null default '',            -- hash of validated input, never raw secrets
  result          jsonb not null default '{}'::jsonb,  -- bounded, schema-validated
  compensation    text not null default '',            -- action id to undo, '' if none needed
  updated_at      timestamptz not null default now(),
  primary key (plant_id, run_id, step_id),
  foreign key (plant_id, run_id) references module_setup_runs(plant_id, id)
);

create table entitlement_snapshots (
  plant_id        text not null references plants(id),
  revision        bigint not null,                     -- monotonic, from control plane
  deployment_id   text not null,
  kid             text not null,
  issued_at       timestamptz not null,
  not_before      timestamptz not null,
  expires_at      timestamptz not null,
  grace_until     timestamptz not null,
  body            jsonb not null,                      -- the signed document's payload
  signature       text not null,
  applied_at      timestamptz not null default now(),
  primary key (plant_id, revision),
  check (expires_at <= grace_until)
);
create table entitlement_rejections (                  -- bounded log of rejected snapshots
  plant_id text not null references plants(id),
  at timestamptz not null default now(),
  revision bigint, kid text, reason text not null check (reason in
    ('bad_signature','unknown_kid','wrong_scope','stale_revision','expired','clock_skew'))
);

create table rollout_switches (
  plant_id   text not null references plants(id),
  switch_id  text not null,                            -- e.g. 'logix.shadow'
  enabled    boolean not null default false,
  updated_at timestamptz not null default now(),
  updated_by text,
  primary key (plant_id, switch_id)
);

create table plant_connectors (
  plant_id        text not null references plants(id),
  id              text not null,
  adapter         text not null,                       -- 'hashavshevet@legacy'
  grant_scopes    jsonb not null default '[]'::jsonb,  -- data categories the owner approved
  state           text not null check (state in ('draft','testing','connected','paused','error','revoked')),
  secret_ref      text not null default '',            -- pointer to encrypted secret, never the secret
  version         integer not null default 1,
  granted_by      text, granted_at timestamptz,
  primary key (plant_id, id)
);

create table module_outbox (
  plant_id        text not null references plants(id),
  id              text not null,                       -- uuid
  event_type      text not null,                       -- 'module.activated', 'export.requested', …
  dedup_key       text not null,
  payload         jsonb not null,
  payload_hash    text not null,
  status          text not null check (status in ('pending','sending','sent','failed','ambiguous','dead')),
  attempts        integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  created_at      timestamptz not null default now(),
  primary key (plant_id, id),
  unique (plant_id, dedup_key)
);
create index module_outbox_due on module_outbox (status, next_attempt_at) where status in ('pending','failed');

create table support_access_grants (
  plant_id      text not null references plants(id),
  id            text not null,
  request_ref   text not null,                         -- control-plane request id (opaque)
  vendor_user   text not null,                         -- opaque vendor user id
  scope         jsonb not null,                        -- {modules:[…], mode:'read'|'read_write'}
  status        text not null check (status in ('requested','approved','denied','expired','revoked')),
  approved_by   text, approved_at timestamptz,
  expires_at    timestamptz,
  primary key (plant_id, id),
  check (status <> 'approved' or (approved_by is not null and expires_at is not null))
);

create table platform_audit (                          -- append-only (no update/delete grant in Topology 2)
  plant_id    text not null references plants(id),
  id          bigint generated always as identity,
  at          timestamptz not null default now(),
  actor_kind  text not null check (actor_kind in ('user','service','vendor_support','system')),
  actor_id    text not null,
  action      text not null,                           -- 'module.state', 'entitlement.applied', 'support.approved', …
  target      text not null default '',
  before      jsonb, after jsonb,
  request_id  text not null default '',
  primary key (plant_id, id)
);

-- Stage E. First an additive unique index on the legacy table, so children can reference (plant_id, id):
--   create unique index print_agents_plant_id_id on print_agents (plant_id, id);
create table edge_agent_certificates (
  plant_id     text not null,
  agent_id     text not null,
  fingerprint  text not null unique,
  not_after    timestamptz not null,
  revoked_at   timestamptz,
  primary key (plant_id, agent_id, fingerprint),
  foreign key (plant_id, agent_id) references print_agents(plant_id, id)   -- cert of plant A cannot name agent of plant B
);
```

Notes:
- Every new plant-plane child table references its parent by `(plant_id, parent_id)`. Legacy tables are not altered except by additive `unique (plant_id, id)` indexes where a new child needs them (`print_agents` above).
- Retention: `platform_audit` kept ≥ 7 years for financial-relevant actions (UNKNOWN-07 legal check); `entitlement_rejections` 90 days; `module_outbox` sent rows 90 days, dead rows until resolved.
- Transaction boundaries: a state change of `plant_module_installations` + its `platform_audit` row + its `module_outbox` event commit together (one `withTransaction`). Optimistic concurrency: `update … set version = version + 1 where plant_id = $1 and module_id = $2 and version = $expected` → 0 rows = `409 version_conflict`.

## 4. Illustrative DDL — control plane

```sql
-- ILLUSTRATIVE — NOT A MIGRATION (separate database, separate deployable)
create table tenants (
  id text primary key, display_name text not null, country text not null,
  status text not null check (status in ('prospect','trial','active','past_due','suspended','closed')),
  created_at timestamptz not null default now(), version integer not null default 1
);
create table cp_plants (
  plant_id text primary key,                 -- the plant plane's plants.id (opaque here)
  tenant_id text not null references tenants(id),
  display_name text not null,
  hosting_mode text not null check (hosting_mode in ('legacy_shared','managed_dedicated','enterprise_dedicated','hybrid')),
  created_at timestamptz not null default now(), version integer not null default 1,
  unique (tenant_id, plant_id)
);
create table plant_deployments (
  id text primary key, plant_id text not null references cp_plants(plant_id),
  region text not null, app_version text not null, schema_version integer not null,
  state text not null check (state in ('planned','provisioning','live','fenced','read_only','retired')),
  last_health_at timestamptz, version integer not null default 1,
  unique (plant_id, id)                             -- target of composite FKs (lease → deployment of the same plant)
);
-- at most one deployment per plant may accept writes
create unique index plant_deployments_one_writer on plant_deployments (plant_id) where state = 'live';
create table plant_datastores (
  deployment_id text primary key references plant_deployments(id),
  engine text not null, topology text not null check (topology in ('t0_legacy','t1_dedicated','t2_shared')),
  residency text not null, backup_policy text not null      -- NO connection string, NO credentials
);
create table module_catalog (id text primary key, title_he text not null, title_en text not null, sellable boolean not null);
create table module_versions (
  module_id text not null references module_catalog(id), version text not null,
  manifest jsonb not null, manifest_hash text not null, released_at timestamptz,
  primary key (module_id, version)
);
create table module_dependencies (
  module_id text not null, version text not null, requires_id text not null references module_catalog(id),
  range text not null, kind text not null check (kind in ('required','optional')),
  primary key (module_id, version, requires_id),
  foreign key (module_id, version) references module_versions(module_id, version)
);
create table plans (id text primary key, edition text not null, title_he text not null, active boolean not null);
create table plan_entitlements (
  plan_id text not null references plans(id), module_id text not null references module_catalog(id),
  limits jsonb not null default '{}'::jsonb, primary key (plan_id, module_id)
);
create table tenant_subscriptions (
  id text primary key, tenant_id text not null references tenants(id), plan_id text not null references plans(id),
  status text not null check (status in ('trialing','active','grace','past_due','cancelled','expired')),
  current_period_end timestamptz not null, grace_days integer not null default 14,
  version integer not null default 1
);
create table subscription_events (
  id text primary key, subscription_id text not null references tenant_subscriptions(id),
  kind text not null, external_ref text, dedup_key text not null unique, at timestamptz not null default now()
);
create table trial_grants (
  id text primary key,
  tenant_id text not null references tenants(id),
  scope text not null check (scope in ('tenant','plant')),   -- tenant-wide only when explicitly intended
  plant_id text,                                             -- null ⇔ scope = 'tenant'
  modules jsonb not null, starts_at timestamptz not null, ends_at timestamptz not null,
  status text not null check (status in ('active','converted','expired','revoked')),
  check (ends_at > starts_at),
  check ((scope = 'tenant') = (plant_id is null)),
  -- composite ownership: a plant-scoped grant can only name a plant of the SAME tenant.
  -- MATCH SIMPLE (default) skips the check when plant_id is null, which is exactly the tenant-wide case.
  foreign key (tenant_id, plant_id) references cp_plants(tenant_id, plant_id)
);
create table license_leases (                  -- every issued snapshot
  tenant_id text not null,
  plant_id text not null,
  deployment_id text not null,
  revision bigint not null,
  kid text not null,
  issued_at timestamptz not null, not_before timestamptz not null,
  expires_at timestamptz not null, grace_until timestamptz not null,
  body jsonb not null, signature text not null,
  primary key (plant_id, revision),
  check (not_before <= expires_at and expires_at <= grace_until),
  -- the lease's plant belongs to the lease's tenant, and the deployment belongs to the lease's plant
  foreign key (tenant_id, plant_id) references cp_plants(tenant_id, plant_id),
  foreign key (plant_id, deployment_id) references plant_deployments(plant_id, id)
);
-- the signed body is built FROM these columns by the issuer (never the reverse), and a test re-parses the body
-- and compares tenantId/plantId/deploymentId/revision/times to the row (vector FK-7).

create table cp_outbox (                       -- control-plane events, written in the same transaction as the change
  id bigint generated always as identity primary key,
  event_type text not null,                    -- 'lease.issued', 'trial.granted', 'subscription.changed', …
  aggregate_id text not null, dedup_key text not null unique,
  payload jsonb not null, created_at timestamptz not null default now(), sent_at timestamptz
);
create table provisioning_jobs (
  id text primary key, plant_id text references cp_plants(plant_id), kind text not null,
  dry_run boolean not null default true, idempotency_key text not null unique,
  status text not null check (status in ('planned','running','waiting_approval','failed','succeeded','compensated')),
  steps jsonb not null default '[]'::jsonb, approved_by text, version integer not null default 1
);
create table usage_events (                    -- bounded counters only (ADR-001 allowlist)
  plant_id text not null references cp_plants(plant_id), day date not null, metric text not null, value bigint not null,
  primary key (plant_id, day, metric)
);
create table connector_definitions (id text primary key, adapter text not null, version text not null, financial boolean not null);
create table support_access_requests (
  id text primary key, plant_id text not null references cp_plants(plant_id), vendor_user text not null,
  scope jsonb not null, reason_code text not null, status text not null, requested_at timestamptz not null default now()
);
create table cp_audit (id bigint generated always as identity primary key, at timestamptz not null default now(),
  vendor_user text not null, action text not null, target text not null, before jsonb, after jsonb);
```

## 5. Legacy identifiers kept

`plants.id`, `members.user_id`, `print_agents.id`, `printers.id`, `print_jobs.id`, `hash_sync.plant_id`, every URL under `src/routes/**`. The control plane stores `plant_id` as an opaque string equal to `plants.id` in that plant's datastore, and `cp_plants.plant_id` is its primary key, so it must be globally unique. Today `bootstrap` (`src/lib/mes/api/seed.ts:267`) generates `plants.id` with `crypto.randomUUID()`; for new Topology 1 plants, provisioning passes the control-assigned UUID into the bootstrap instead of generating one, and registration of a legacy plant (Gold Letter) refuses an id that already exists. UNKNOWN-14: confirm the trial path (`src/lib/mes/api/trial.ts:191`) and any seed or test path also use UUIDs.

## 6. Cross-tenant integrity — test vectors (review item 1, 24.11)

Setup (synthetic): tenant `tnt_A` owns plant `plt_A` with deployment `dep_A1`; tenant `tnt_B` owns plant `plt_B` with deployment `dep_B1`.

| # | Statement | Expected | Why |
|---|---|---|---|
| FK-1 | `insert into trial_grants (…, tenant_id='tnt_A', scope='plant', plant_id='plt_B')` | **fails** (FK `(tenant_id, plant_id)` → `cp_plants`) | a tenant cannot grant a trial on another tenant's plant |
| FK-2 | `insert into trial_grants (…, tenant_id='tnt_A', scope='plant', plant_id='plt_A')` | succeeds | valid plant-scoped grant |
| FK-3 | `insert into trial_grants (…, tenant_id='tnt_A', scope='tenant', plant_id=null)` | succeeds | explicit tenant-wide grant |
| FK-4 | `insert into trial_grants (…, tenant_id='tnt_A', scope='plant', plant_id=null)` | **fails** (check `(scope='tenant') = (plant_id is null)`) | null plant only where explicitly intended |
| FK-5 | `insert into license_leases (tenant_id='tnt_A', plant_id='plt_A', deployment_id='dep_B1', …)` | **fails** (FK `(plant_id, deployment_id)` → `plant_deployments(plant_id, id)`) | a lease cannot bind plant A to B's deployment |
| FK-6 | `insert into license_leases (tenant_id='tnt_B', plant_id='plt_A', deployment_id='dep_A1', …)` | **fails** (FK `(tenant_id, plant_id)` → `cp_plants`) | lease tenant must own the plant |
| FK-7 | issue a valid lease for `plt_A`/`dep_A1` | succeeds; re-parsed body equals row columns | body built from the row |
| FK-8 | issue transaction for FK-5 that also inserts `cp_outbox('lease.issued')` | whole transaction rolls back; **0 rows in `cp_outbox`** | a rejected transaction emits no entitlement event |
| FK-9 | second deployment of `plt_A` set to `state='live'` while `dep_A1` is live | **fails** (unique partial index `plant_deployments_one_writer`) | one authoritative writer per plant |
| FK-10 | plant plane: `insert into edge_agent_certificates (plant_id='plt_A', agent_id=<agent of plt_B>)` | **fails** (FK `(plant_id, agent_id)` → `print_agents(plant_id, id)`) | no cross-plant child rows |

These vectors become `_test/db/platform-integrity.test.ts` (control-plane schema on PGlite) in Stage C, and the plant-plane rows in Stage E.
