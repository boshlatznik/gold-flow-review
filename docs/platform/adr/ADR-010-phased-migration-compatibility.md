# ADR-010 — Phased migration and compatibility

**Status:** Proposed · **Baseline:** `22cb0c9`

## Context

Gold Letter runs production on this app every day. LOGIX work is active in parallel. Owner rules: no production migration, Hashavshevet write or agent change without the owner's yes; PRs only; every fix with a test; additive migrations.

## Decision

1. **Legacy authorization remains authoritative** (`requireMember`, `requireRole`, `requireModule`, `canOpen`, `canTab`) for every plant and operation until a **reviewed opt-in per plant and per operation class**. After opt-in, the new resolver is enforced *in addition*; it never loosens a legacy check.
2. **Default-off flag** for every platform behavior. Stage B ships a pure resolver and manifests with the flag off; with it off, behavior is byte-for-byte the same (**flag-off parity**: the full `test:db` suite passes unchanged).
3. **Shadow first:** when switched on for a plant, the resolver first runs in shadow (decide + log, never block) for an agreed period with a disagreement report, then enforce.
4. **Additive schema only.** New tables and nullable columns; no rename, no drop, no type change of legacy identifiers; old URLs keep working (server enforcement, not redirects).
5. **Existing single factory into the new model (Stage D):** dry-run first (a read-only report of what its tenant, plant, deployment, installations and entitlement would be), isolated tests on a copy, production cutover only with the owner's new approval.
6. **Rollback per stage** is defined before the stage starts (15-phased-plan-gates.md).
7. **Stay out of other workstreams:** no change to LOGIX code, `src/lib/mes/mail/**`, `po-templates/**`, Android, agents, unless a spec marks the PR COORDINATION.

## Consequences

- Slow, observable rollout; no big-bang switch.
- The shadow period needs a disagreement log (plant-side, bounded).

## Evidence required

Flag-off parity run (full `test:db` with the flag off), shadow-mode disagreement test, per-plant opt-in audit row.
