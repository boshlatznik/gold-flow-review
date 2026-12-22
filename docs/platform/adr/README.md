# Architecture decision records

All ADRs are **Proposed** until Codex posts `APPROVED <SHA>` on #158 for the PR HEAD that contains them. An approved ADR is changed only by a new ADR that supersedes it.


| ADR | Title | Decides | Depends on |
|---|---|---|---|
| [ADR-001](ADR-001-control-plane-data-plane.md) | Control plane separate from the plant data plane | Separate deployable, identity audience, credentials and datastore for the vendor plane; allowlisted data | — |
| [ADR-002](ADR-002-tenant-plant-identity.md) | Tenant, plant and service identity | Tenant = commercial boundary; plant = operational boundary; scope from membership or installation-scoped service identity | 001 |
| [ADR-003](ADR-003-policy-layers.md) | Five independent policy layers and their precedence | authorization ≠ entitlement ≠ installation readiness ≠ rollout ≠ configuration | 002 |
| [ADR-004](ADR-004-module-manifest-lifecycle.md) | Module manifest, DAG and installation lifecycle | `ModuleManifest` v1; dependency-safe enable/upgrade/disable; disable preserves history | 003 |
| [ADR-005](ADR-005-entitlement-snapshots-trials.md) | Signed entitlement snapshots, trials, grace, offline lease | Snapshot binding, revision, expiry rules; expiry never triggers financial writes | 001, 004 |
| [ADR-006](ADR-006-storage-topology.md) | Storage topology | Dedicated datastore per plant for the first new-factory pilot; legacy topology preserved; shared datastore only with DB-enforced scope | 002 |
| [ADR-007](ADR-007-edge-agent-printing.md) | Edge agent and printing | Existing print agent is the baseline; enrolled agent, outbound transport, operator-initiated discovery, signed updates | 002, 009 |
| [ADR-008](ADR-008-connectors-financial-export.md) | Connector framework and financial export | Adapter contract; approval of the previewed payload; stable dedup key; Hashavshevet untouched | 004, 009 |
| [ADR-009](ADR-009-security-keys-privacy.md) | Security, keys, secrets and privacy | Key custody, rotation, replay protection, support access, privacy obligations | 001, 002 |
| [ADR-010](ADR-010-phased-migration-compatibility.md) | Phased migration and compatibility | Legacy authorization authoritative; per-plant, per-operation opt-in; flag-off parity | all |
| [ADR-011](ADR-011-backup-restore-rollback.md) | Backup, restore and rollback | Per-datastore backup, tested restore drill, rollback per stage | 006 |
