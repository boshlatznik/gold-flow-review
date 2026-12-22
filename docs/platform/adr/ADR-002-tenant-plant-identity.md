# ADR-002 — Tenant, plant and service identity

**Status:** Proposed · **Baseline:** `22cb0c9`

## Context

- Today: user → `members` row → `plant_id`. `members.user_id` is the primary key, so a user belongs to exactly one plant (`migrations/0002_plant.sql`; INV-03). No validator accepts a client `plantId`.
- Machine clients (print agent `npa_`, Hashavshevet `nhs_`, bot `gfl_`, driver `ndr_`, intake `gfi_`, meals `gfm_`, legacy `nls_`) carry a key whose row names the plant (INV-26, INV-34, INV-38–40).
- There is no tenant concept. The vendor plant is inferred (INV-11).

## Decision

1. **Tenant = commercial account boundary** (who signs, pays, holds subscriptions). Lives in the control plane only. A tenant has 1..n plants.
2. **Plant = operational boundary**. The data plane's unit of isolation. Keeps the legacy identifier `plants.id`.
3. **Scope resolution** in the plant app is one of exactly two kinds:
   - **Membership scope:** authenticated user session → membership row → plant. Today `members` (1:1). A user acting in plant P must hold a membership row for P.
   - **Installation-scoped service identity:** a key or certificate issued for one installation (agent, bot, connector) in one plant. The plant comes from the identity record, never from the request body.
   A client-controlled `plantId` is **never** an authority. If a request carries a plant id (e.g. a URL), it must equal the resolved scope or the request fails `scope_mismatch` (403) — not 404, so it is visible in audit.
4. **Scope is enforced on every path:** request handlers, background jobs (each job carries the plant it was enqueued for and re-resolves policy), files (path prefix check stays, INV-44), integrations (connector identity is per plant).
5. **Multi-plant users** (a tenant manager seeing two plants): not built in Stages B–D. When needed, an **additive** membership table keyed `(user_id, plant_id)` with an explicit "active plant" selected per session, `members` kept as the default membership. This changes the meaning of a primary identity and is **CONFLICT-02** (needs Codex decision before any migration).
6. **Vendor identity:** the control plane has its own users (vendor staff) and roles (`vendor_admin`, `vendor_support`, `vendor_billing`, `vendor_readonly`). They hold no plant membership. The "home plant" in code becomes an explicit configuration (CONFLICT-03).

## Consequences

- Topology 1 (dedicated datastore per plant) makes the 1:1 membership natural: each deployment has its own `members` table.
- A tenant with several plants in Topology 1 has several deployments and several logins until federation is decided (UNKNOWN-03).

## Evidence required

- Test: a server function that receives a body field `plantId` different from the resolved plant is refused with `scope_mismatch` (new guard, Stage B, flag-off parity first).
- Lint/static test: no `createServerFn` validator returns a field named `plantId` used in SQL (UNKNOWN-02 tracks the rule).
