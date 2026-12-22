# ADR-004 — Module manifest, dependency DAG and installation lifecycle

**Status:** Proposed · **Baseline:** `22cb0c9`

## Context

`src/modules/registry.ts` (INV-13) already gives each module `id`, `name`, `screens`, `tabs`, `needs` (free text) and `grants`. Off = "as if it didn't exist", data kept (`_test/db/purchase-part1.test.ts:350`). There is no dependency graph, no version, no setup state.

## Decision

1. **`ModuleManifest` v1** (schema in 07-contracts-api-events.md §1) is a pure, versioned object per module: `id, version, title, requiredModules, optionalModules, permissions, routes, nav, setupWizard, db {namespace, migrations}, requiredConnectors, events, healthChecks, disablePolicy`. The registry entries become manifests; the registry file stays the import point.
2. **Core is a module** (`core`): orders, work orders, floor, stations, deliveries. It cannot be disabled. Every other module requires `core` implicitly.
3. **Dependency DAG**, checked at build (test) and at runtime:
   - **enable B** requires every `requiredModules` of B to be `active` (or `ready` in the same transaction plan). Otherwise `409 dependency_missing` listing the missing ids.
   - **upgrade** checks the version ranges of dependents (`requiredModules: [{id, range}]`).
   - **disable A** with an `active` dependent B: refused with `409 dependents_active` unless the request includes an explicit plan for each dependent, chosen from B's `disablePolicy.onDependencyDisabled` (`suspend_dependent` | `block`). There is no silent cascade.
   - Cycles fail the catalog test.
4. **Installation lifecycle** per plant and module (state machine in 03-modules-and-dependencies.md §4):
   `unavailable → eligible → trial | entitled → provisioning → configuring → ready → active → suspended (read-only) → archived`, with `active ⇄ suspended` reversible and `archived` reachable only by explicit action.
5. **Disable never deletes.** Disable = `suspended`: new work blocked (`write_new`, `background`), history kept, authorized archival reads allowed, listed completion actions allowed. Re-enable continues from the same data (same as today).
6. **In-flight completion actions** are listed per module in its manifest (`disablePolicy.completionActions`), reviewed one by one, and audited when used. Example for `dispatch`: sign/POD capture of notes already issued, print of an already-issued note. Example for `purchasing`: receive goods against a PO already sent to the supplier. Anything not listed is blocked. (Full list: 03-modules-and-dependencies.md §5.)
7. **Rollout switches are not modules.** `logix.report` / `logix.shadow` move to a rollout namespace (CONFLICT-01); the catalog test fails if a manifest id contains a `.`.

## Consequences

- "Module B cannot activate without A" and "disabling A cannot silently corrupt B" become testable rules (AT-04).
- Stage B is a pure resolver + manifests behind a default-off flag; no DB change.

## Evidence required

- Catalog test: every manifest validates against the v1 schema; DAG acyclic; every `routes` prefix is covered by `canOpen`; every module table name starts with its `db.namespace`.
- Lifecycle tests: illegal transitions refused; disable with active dependents refused; re-enable keeps data.
