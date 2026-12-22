# ADR-005 — Signed entitlement snapshots, trials, grace and the offline lease

**Status:** Proposed · **Baseline:** `22cb0c9`

## Context

Today the only time-limited access is the self-serve trial: `trial_plants.locks_at = now() + 30 days` from the DB clock, then read-only (`assertTrialOpen`, `core.ts:202`), then deleted 60 days later (`trial-care.server.ts`; INV-19–21). Paid plants have no license object at all.

## Decision

1. **Entitlement snapshot** (schema in 07-contracts-api-events.md §4): a document signed by the control plane, carrying
   - `plantId`, `deploymentId` (binding), `tenantId`;
   - `kid` (signing key id), `alg`;
   - `revision` (monotonic per plant, never reused);
   - `issuedAt`, `notBefore`, `graceUntil`, `expiresAt` — all **trusted control-plane times**;
   - `modules[]`: `{id, edition, state: entitled|trial, limits, completionActions}`;
   - `nonce` and `prevRevision`.
2. **The plant accepts a snapshot only if:** signature valid for a known, non-revoked `kid`; `plantId` and `deploymentId` equal its own; `revision > current revision`; `issuedAt` not in the future beyond a skew of 5 minutes (plant DB clock); not expired. Otherwise it keeps the current one and logs `snapshot_rejected` with the reason (`bad_signature`, `unknown_kid`, `wrong_scope`, `stale_revision`, `expired`, `clock_skew`).
3. **Lease:** the accepted snapshot is the lease. Status computed from the plant's DB clock (`now()`):
   - `now < expiresAt` → **valid**;
   - `expiresAt ≤ now < graceUntil` → **grace**: everything still works, banners shown, vendor alerted;
   - `now ≥ graceUntil` → **expired**.
   (Field order: `expiresAt ≤ graceUntil`; the grace period follows the paid term.)
4. **Vendor outage:** a disconnected control plane does not change the lease. A still-valid or in-grace cached lease is honored fully. Production jobs already in progress are never stopped by connectivity alone (AT-05).
5. **On expiry** (lease expired, or module removed from a newer snapshot):
   - block `write_new` and `background` for that module;
   - keep `read_archival` for authorized actors (deliveries, POD, audit, documents);
   - allow the module's listed `completionActions`;
   - **never** start, retry or cancel a financial write; never change `hash_sync.mode` or any connector state (ADR-008).
6. **Trials** (new tenants) are `trial_grants` in the control plane that produce snapshots with `state: trial` and short `expiresAt`. Trial start and end come from control-plane server time. The existing self-serve `/trial` flow stays as is (CONFLICT-04 and CONFLICT-08 cover its shared-DB placement and its deletion rule).
7. **Legacy plants** (Gold Letter): until opt-in (ADR-010) they run with a synthetic "perpetual legacy" entitlement computed from `plant_modules` in shadow mode. No behavior change.

## Consequences

- License is enforceable offline for a bounded time; the bound is commercial (grace length), not technical.
- Revocation is "issue a newer revision without the module"; it takes effect on the next pull, or at expiry if the plant is offline.

## Evidence required

AT-02 (expiry blocks new privileged writes, keeps POD/audit reads, grace), AT-05 (offline lease), replay/wrong-scope tests (old revision, other plant's snapshot, unknown `kid`, future `issuedAt`).

## Amendment 1 (24.11, after Codex review of `14a6be3`, item 4)

- Interval boundaries, `notBefore` handling, the lease clock with a high-water mark, clock regression, missed revisions and **recovery quarantine after a restore** are specified in [20-lease-recovery.md](../20-lease-recovery.md). They replace §3 "Status computed from the plant's DB clock" where they differ.
- A restored plant DB never revives a revoked module: on detected restore, licensed non-core work is quarantined until the deployment is re-bound and holds a snapshot for the new deployment at the control plane's latest revision. Archival reads, listed completion actions and core production stay available.
- No independent monotonic state is claimed; exposure when detection is bypassed is bounded by the restored snapshot's `graceUntil`, so `expiresAt` is kept short (proposal 35 days, CONFLICT-10).
