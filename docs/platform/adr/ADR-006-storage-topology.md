# ADR-006 — Storage topology

**Status:** Proposed · **Baseline:** `22cb0c9`

## Context

- One deployment, one Neon DB, one Blob store for every plant (INV-41). 177/186 app tables carry `plant_id`, but **no composite FKs, no RLS, no DB roles** (INV-43). Isolation is app-only and well tested for trials (`trial-isolation.test.ts`), not for background jobs, queues or caches.
- The code picks its datastore from one `DATABASE_URL` per process.

## Decision

Three topologies are named. Details: [05-storage-topologies.md](../05-storage-topologies.md).

- **Topology 0 — legacy (as is).** The current deployment and DB, with Gold Letter and self-serve trial plants. **Preserved unchanged through the compatibility rollout.** No new external paying customer is added to it.
- **Topology 1 — dedicated datastore per plant (first new-factory pilot).** One deployment of the same app per plant (or per tenant of one plant), with its own Postgres database, Blob store (or prefix with its own credentials), secrets, crons and backups. App-level `plant_id` predicates stay; the DB contains one plant, so a predicate bug cannot cross plants.
- **Topology 2 — shared datastore, DB-enforced scope (later, only with evidence).** Many plants in one DB. Required before any external customer goes there:
  1. composite ownership constraints: every child FK includes `plant_id` (`(plant_id, parent_id) → parent(plant_id, id)`), backed by `unique (plant_id, id)` on parents;
  2. DB-enforced scoping: RLS policies `using (plant_id = current_setting('app.plant_id'))` on every plant table, `FORCE ROW LEVEL SECURITY`;
  3. **non-bypass runtime identities**: the app connects as a role without `BYPASSRLS` and not table owner; migrations run as a separate owner role;
  4. scope set per transaction (`SET LOCAL app.plant_id`) from the resolved scope only, including pooled connections and background workers;
  5. isolation evidence across pools, workers, files, runtime-cache keys, backups and restore.

## Consequences

- Topology 1 costs one deployment per plant (UNKNOWN-04: hosting cost per plant) but needs no schema change for isolation.
- Topology 2 is a large additive migration program (composite keys on ~165 tables); it is not on the critical path for the pilot.
- Trials stay in Topology 0 (CONFLICT-04 asks whether that is acceptable or whether trials move to their own shared-but-RLS datastore).

## Evidence required

- Topology 1: per-deployment smoke + isolation test across two synthetic deployments (AT-01 variant), restore drill per datastore (AT-08).
- Topology 2: RLS test with a runtime role proving a query without `app.plant_id` returns zero rows and a forged `plant_id` insert fails; pool reuse test; worker test.
