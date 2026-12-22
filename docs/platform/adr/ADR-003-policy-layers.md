# ADR-003 — Five independent policy layers and their precedence

**Status:** Proposed · **Baseline:** `22cb0c9`

## Context

Today one row in `plant_modules` (0216) means "licensed", "installed", "active" and, for `logix.*` ids, "rollout switch on" (INV-14, INV-15). The plant owner sets it. Roles are separate (`requireRole`, INV-05). Configuration lives in per-feature tables (INV-12).

## Decision

Every server operation is decided by five **independent** layers. Each layer has its own storage, owner and audit. No layer is derived from another.

| # | Layer | Question | Source of truth | Who changes it |
|---|---|---|---|---|
| L1 | **Authorization** | May this actor do this operation in this plant? | plant: `members.role/roles`, `member_grants`, partner scope; service identity scopes | plant owner/admin |
| L2 | **Entitlement** | Has the tenant licensed this module/edition for this plant now? | signed entitlement snapshot from the control plane (ADR-005) | vendor (control plane) |
| L3 | **Installation readiness** | Is the module installed and in a state that allows this operation? | plant: `plant_module_installations.state` | plant owner via setup wizard |
| L4 | **Rollout** | Is the code path switched on for this plant? | plant: rollout switch (today `logix.*` rows) | vendor engineering / CTO |
| L5 | **Configuration** | With which settings? | per-feature tables (INV-12) | plant owner/admin |

### Precedence (evaluation order and result)

1. **Scope first:** resolve plant from session or service identity (ADR-002). Failure → `401 unauthenticated` / `403 scope_mismatch`.
2. **Deny wins.** The decision is `allow` only when every layer that applies allows. Order of checks (for clear error codes, not for overriding): L4 rollout (is the code path even on) → L2 entitlement → L3 installation state → L1 authorization → L5 configuration validity.
3. **Reads vs writes.** Operation classes: `read`, `read_archival`, `write_new`, `write_completion`, `admin`, `background`. Expired entitlement or `suspended` installation denies `write_new` and `background` but allows `read_archival` to authorized actors and allows the module's explicitly listed `write_completion` actions (ADR-004 §in-flight).
4. **No layer grants another.** A role never bypasses entitlement; an entitlement never grants a role; a rollout switch never grants entitlement.
5. **Legacy authority (ADR-010):** while a plant/operation has not opted in, the legacy checks (`requireMember`, `requireRole`, `requireModule`) are authoritative and the resolver runs in **shadow** (logs its decision, never blocks). After the reviewed per-plant, per-operation opt-in, the resolver decision is enforced **in addition to** the legacy checks (both must allow).

### Where it is enforced

Server only. The menu/sidebar is composed from the same decision (`canOpen`/`canTab` call the resolver's read projection), but hiding is never the enforcement.

## Consequences

- `plant_modules` stops being the licensing source (CONFLICT-01). The plant owner keeps the on/off that is theirs to make (L3), and the vendor sets L2.
- Each denial carries a layer code, so support can tell "not licensed" from "not your role".

## Evidence required

- Pure resolver unit tests: full truth table over the five layers × six operation classes (AT-03 policy precedence).
- Flag-off parity: with the resolver off, every existing `test:db` file passes unchanged.
- Shadow mode test: resolver disagreements are logged, never block.

## Amendment 1 (24.11, after Codex review of `14a6be3`, item 3)

The legacy decision is a **trusted input** computed outside the pure resolver. `combine({legacy, platform, mode})` composes the two: `off` returns legacy exactly, `shadow` returns legacy and logs, `enforce` requires both. Completion actions need a **resource proof** built by the transactional handler, which locks the installation row `FOR SHARE` and the resource row `FOR UPDATE`, so the outcome of a concurrent suspension is defined. Full protocol and vectors: [19-policy-enforcement-protocol.md](../19-policy-enforcement-protocol.md). This replaces §Precedence point 5's wording "the resolver decision is enforced in addition"; the meaning is unchanged, but it is now implementable.
