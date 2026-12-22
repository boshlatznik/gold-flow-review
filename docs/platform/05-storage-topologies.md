# 05 — Storage topologies and cutover

Decision: ADR-006. Metadata vs operational data: ADR-001.

## 1. What lives where (both topologies)

| Data | Plane | Store | Examples |
|---|---|---|---|
| Tenant, contacts, billing, subscriptions, trials, catalog, plans | control | control DB | `tenants`, `tenant_subscriptions` |
| Plant registry (opaque ids, hosting mode, versions, health enums) | control | control DB | `cp_plants`, `plant_deployments` |
| Issued entitlement snapshots (signed docs) | control (issuer) + plant (applied copy) | both | `license_leases` / `entitlement_snapshots` |
| Operational records (orders, jobs, deliveries, POD, customers, prices, mail, files) | plant | plant DB + plant Blob | legacy tables |
| Print payloads, printer addresses, LAN details | plant | plant DB / agent | `print_jobs.payload`, `print_agents.discovered` |
| Connector credentials and connection details | plant | plant DB (encrypted) | `mailboxes.secret_enc`, `hash_sync.token_hash`, new `plant_connectors` |
| Module installation and setup state | plant (authoritative) → control (mirror, enum only) | plant DB | `plant_module_installations` |
| Platform audit | both (each its own) | each DB | `platform_audit` |

## 2. Topology 0 — legacy (preserved)

```mermaid
flowchart LR
  subgraph V0["Deployment gold-flow (today)"]
    APP0["Plant app"]
  end
  DB0[("Neon DB\nGold Letter + trial plants")]
  B0[("Blob\nplants/<id>/…")]
  APP0 --> DB0
  APP0 --> B0
  CP["Control plane (new)"] -. "snapshot pull / bounded health (after opt-in)" .- APP0
```

- Unchanged. Gold Letter keeps its URL, data and workflows.
- Self-serve trials stay here (CONFLICT-04).
- After the per-plant opt-in (ADR-010) the deployment pulls a snapshot for Gold Letter; before that, entitlement is computed from `plant_modules` in shadow.

## 3. Topology 1 — dedicated datastore per plant (first new-factory pilot)

```mermaid
flowchart LR
  CP["Control plane\n(own deployable, own DB)"]
  subgraph T1A["Deployment plant-A"]
    APPA["Plant app (same build)"]
  end
  subgraph T1B["Deployment plant-B"]
    APPB["Plant app (same build)"]
  end
  DBA[("DB plant-A")]
  DBB[("DB plant-B")]
  BA[("Blob A")]
  BB[("Blob B")]
  EA["Edge agent A"] -- outbound --> APPA
  EB["Edge agent B"] -- outbound --> APPB
  APPA --> DBA
  APPA --> BA
  APPB --> DBB
  APPB --> BB
  APPA -- "pull snapshot / push health" --> CP
  APPB -- "pull snapshot / push health" --> CP
```

- **Same build** of this repository per deployment; per-deployment env: `DATABASE_URL`, Blob credentials, `CRON_SECRET`, `BETTER_AUTH_SECRET`, deployment id, control-plane public keys.
- **Hosting modes** covered by the same shape: managed cloud (vendor-run Vercel + Neon project per plant), dedicated server/DB for an enterprise factory (UNKNOWN-05: the app runs on Vercel today; a self-hosted Node + Postgres target is unverified), hybrid (cloud app + plant-hosted DB) only after a latency test.
- Provisioning (Stage C, dry-run until approved): create DB → run migrator to HEAD → create Blob/prefix → set env → deploy → bootstrap owner invite → register deployment in control plane → first snapshot.
- Isolation proof is simple: plant A's deployment has no credential for plant B's DB.

## 4. Topology 2 — shared datastore with DB-enforced scope (later)

```mermaid
flowchart LR
  subgraph T2["Deployment shared-1"]
    APP2["Plant app\nconnects as role app_rt (no BYPASSRLS)"]
  end
  DB2[("Shared DB\nRLS FORCE on plant tables\ncomposite FKs")]
  APP2 -- "BEGIN; SET LOCAL app.plant_id = $resolved; …" --> DB2
  MIG["Migrator\nrole app_owner"] --> DB2
```

Preconditions (all, with evidence): composite ownership FKs; RLS with `FORCE`; runtime role without `BYPASSRLS` and not owner; `SET LOCAL` per transaction from resolved scope only; pooled-connection and worker tests; files under per-plant prefixes with per-plant signed URLs; runtime-cache keys prefixed with deployment and plant; per-plant logical backup and restore.

Code impact (Stage F+): `withTransaction` must set `app.plant_id`; every non-transactional `getSql()` query needs a scoped wrapper; background loops set scope per plant iteration. Size: every query path (UNKNOWN-13: count of `getSql()` call sites outside transactions).

## 5. Cutover paths

| From → to | When | Steps | Rollback |
|---|---|---|---|
| none → Topology 1 (new pilot plant) | Stage C/D with approval | provision (above), synthetic smoke, owner invite, setup wizard, activation | delete the new deployment before go-live; after go-live: export + keep read-only |
| Topology 1 → Topology 2 | if many small plants make 1 deployment each too costly | logical import into shared DB under RLS, verify, switch | keep Topology 1 deployment until verified |
| Trials in Topology 0 → separate trial datastore | CONFLICT-04 decision | new deployment for trials (shared, RLS) | keep current trial flow |

Every cutover starts with a **migration preview only** (#158 §6): a read-only report of what would move (tables, row counts, file counts, size), no writes.
