# ADR-001 — Control plane separate from the plant data plane

**Status:** Proposed · **Baseline:** `22cb0c9` · **Owner:** Claude (draft), Codex (approval)

## Context

Today every vendor-like function (trial signup, leads board, module switching, agent version, backup status) runs inside the plant app and the plant datastore, keyed to the inferred home plant (`homePlantId()`, `src/lib/mes/api/trial.ts:863`; INV-11). #158 asks for an external vendor portal that sees factories, health, licenses, trials, installations and billing events, but **not** plant deliveries, POD or financial documents by default.

## Decision

1. **The plant app stays a modular monolith** in this repository (TanStack Start). Modules keep living under `src/modules/<id>` with the registry as the seed of the catalog (INV-13).
2. **The control plane is a separate deployable** with:
   - its own **identity audience** (vendor staff accounts; tokens issued for audience `control` are never accepted by the plant app and the reverse);
   - its own **credentials** (no plant `DATABASE_URL`, no plant Blob token, no agent keys);
   - its own **datastore** (control DB). It never connects to a plant datastore.
3. **Data that crosses from plant to control plane is allowlisted.** Only:
   - opaque ids: `tenant_id`, `plant_id`, `deployment_id`, `installation_id`, `agent_id`;
   - entitlement and provisioning state, module installation state and versions;
   - app, schema, module and agent versions;
   - **bounded health signals**: counters and enums (e.g. `agents_online: 2`, `print_queue_depth_bucket: "0-10"`, `last_backup_age_h: 7`, `setup_state: "configuring"`), never free text.
   Everything else stays in the plant plane: operational content, customer names, delivery and POD data, print payloads, printer addresses, connection details, connector credentials, financial documents, error messages with content.
4. **Direction of calls:** the plant deployment calls the control API outbound (pull entitlement snapshots, push bounded health). The control plane does not call into plant deployments, except to a provisioning endpoint of a deployment it is creating (Stage C, dry-run only until approved).
5. **Support access** to a plant is not a control-plane capability. It is a plant-side grant: requested in the control plane, **approved in the plant by a plant owner**, scoped (modules, read-only vs read-write), time-limited, audited on both sides (`support_access_grants`, `platform_audit`). Expiry is enforced by the plant.

## Consequences

- A compromise of the control plane does not expose plant data (no plant credentials there).
- The vendor portal can never show a delivery or invoice; a support case needs a plant-approved grant.
- Health dashboards are coarse by design. Detailed diagnostics happen inside the plant app under a support grant.
- The existing in-plant vendor functions keep running until the per-plant opt-in of ADR-010.

## Alternatives considered

- **Control plane inside the same app and DB** (extend `homePlantId()`): cheapest, but every plant's data sits beside the vendor console in one trust zone; rejected.
- **Microservices per module:** rejected (#158: avoid proliferation).

## Evidence required at implementation

- Contract test: the health payload schema rejects any field not on the allowlist (07-contracts-api-events.md §6).
- Token audience test: a `control` token is refused by the plant app; a plant session is refused by the control API.
- Static check: the control-plane package has no import of `src/lib/db.ts` or plant env names.
