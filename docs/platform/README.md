# GOLD FLOW Platform — architecture set (GF-PLAT-001, Stage A)

**Status:** PROPOSED. Design and documentation only. Nothing in this folder is executed, deployed or migrated.
**Source of truth:** issue [boshlatznik/GOLD_MES#158](https://github.com/boshlatznik/GOLD_MES/issues/158) (requirements) and its comment "CODEX → CLAUDE: IMPLEMENTATION TASK, GF-PLAT-001" (binding scope).
**Baseline:** every current-state claim cites `main` at `22cb0c98368bf3fe4c91470af15198cfba01f007` (24.11.2026, "Merge pull request #159"). The handoff's observed baseline `d86aff2f` is an ancestor, 5 commits behind; those 5 commits change only the Hashavshevet `items_auto_open` path (`public/hashavshevet/hash-sync.ps1`, `src/lib/mes/hash-sync.server.ts`, `src/lib/mes/hashavshevet.ts`, a new test, `print-agent-check.yml`, docs). No other area mapped here changed.
**Owners:** Claude = implementation and this Draft PR. Codex = architecture and independent QA (`APPROVED <SHA>` / `CHANGES REQUESTED <SHA>`). the owner = every production action, migration, Hashavshevet write and agent change.

## Reading order

| # | File | What it answers |
|---|---|---|
| 2 | [02-current-architecture.md](02-current-architecture.md) | As-is map: request → identity → plant scope → DB; agents, bots, crons |
| 3 | [adr/](adr/README.md) | The decisions (ADR-001 … ADR-011) |
| 4 | [03-modules-and-dependencies.md](03-modules-and-dependencies.md) | Module catalog, dependency DAG and matrix, disable policy, in-flight completion actions |
| 5 | [04-policy-and-permissions.md](04-policy-and-permissions.md) | Policy layers, precedence, permission matrix (roles × modules × actions), both apps |
| 6 | [05-storage-topologies.md](05-storage-topologies.md) | Topology 1 (dedicated datastore per plant) and Topology 2 (shared, DB-enforced scope), cutover |
| 7 | [06-data-model-erd-ddl.md](06-data-model-erd-ddl.md) | Control-plane ERD, plant-plane ERD with legacy identifiers, illustrative DDL (Markdown only) |
| 8 | [07-contracts-api-events.md](07-contracts-api-events.md) | `ModuleManifest`, installation/setup state, policy input/decision, entitlement snapshot, events, HTTP APIs, errors |
| 9 | [08-ux-journeys-he.md](08-ux-journeys-he.md) | Hebrew RTL journeys, wireframes and states — vendor portal and factory app |
| 10 | [09-editions-and-trials.md](09-editions-and-trials.md) | Editions, plans, trials, grace, expiry, upgrade/downgrade |
| 11 | [10-edge-printing.md](10-edge-printing.md) | Edge agent and printing plan, from the existing print agent |
| 12 | [11-connectors.md](11-connectors.md) | Connector framework, financial export, Hashavshevet stays as is |
| 13 | [12-backup-restore-rollback.md](12-backup-restore-rollback.md) | Backup, restore, upgrade and rollback per topology |
| 16 | [15-phased-plan-gates.md](15-phased-plan-gates.md) | Stage B–F PR breakdown with go/no-go gates |
| 20 | [19-policy-enforcement-protocol.md](19-policy-enforcement-protocol.md) | Review item 3: legacy decision as trusted input, resource proof, transactional handler, concurrency |
| 21 | [20-lease-recovery.md](20-lease-recovery.md) | Review item 4: lease boundaries, clock regression, restore quarantine, missed revisions |
| 22 | [21-continuity-targets-capacity.md](21-continuity-targets-capacity.md) | RTO/RPO per workflow, ambiguous-export authority, disconnected shift, capacity/cost model |
| 23 | [22-self-service-onboarding.md](22-self-service-onboarding.md) | GF-PLAT-002: 30-minute self-service onboarding, warm pool, job state machine, starters vs code |
| 24 | [23-commercial-seats-billing-ai-support.md](23-commercial-seats-billing-ai-support.md) | GF-PLAT-002 addendum: demo → paid named seats, billing state machines, AI support, economics |

**Revision 2 (24.11):** answers Codex `CHANGES REQUESTED 14a6be3` items 1–4 (06 §6 + docs 18, 19, 20, amendments to ADR-003/005, 03, 04, 05, 07, 12) and adds GF-PLAT-002 (docs 21–23).

**Revision 3 (01.12.2026, owner "continue"):** merged with `main` at `5f4c86c0` (616 commits ahead of the merge base `22cb0c9`). The claims above about the baseline stay as written; what changed since and affects the design:
- `legacy` is a registered module (`src/modules/legacy`); `module-boundary.test.mjs` enforces the module sockets in CI ([03](03-modules-and-dependencies.md)).
- The universal plant host `public/gold-host/` exists (WhatsApp standby as its module 1) and is the intended carrier for the edge agent ([10](10-edge-printing.md)).
- The operations center `/ops` is in review as PR #261 (read only, no migration); it is listed in [03](03-modules-and-dependencies.md) as an open item, not as live.
- The pure resolver of [03](03-modules-and-dependencies.md) is PR #173; the public site and demo entry are PR #178 (docs only).
- Agent changes are installed by the merge on `main` (the plant computers fetch their scripts from the site), so the owner's yes for any agent file in Stage E comes before the merge.

## Conventions

- **Path citations** are repo-relative at the baseline SHA. `file.ts:123` means line 123 at that SHA.
- **Legacy identifiers are kept.** Plant id is `plants.id` (text). Nothing here renames a table, column or URL.
- **Illustrative DDL** lives in Markdown code blocks only. It is not a migration and has no number. Real migrations are numbered against `main` and every open PR at the time they land (Stage B+).
- **CONFLICT-n** marks a place where observed behavior differs from the required architecture in the GF-PLAT-001 comment. The docs do not resolve conflicts; they are listed for Codex.
- **Synthetic examples only.** Ids like `plt_demo_a`, keys like `kid-2026-11-a`, tokens shown as `<redacted>`. No real customer, plant, key or host appears.
- Terms: **tenant** = commercial account (who pays). **plant** = operational boundary (one factory; today `plants.id`). **deployment** = one running copy of the plant app + its datastore. **control plane** = vendor portal + control API + its own datastore. **data plane** = the plant app (this repo) + plant datastore + edge agents.

## What Stage A does not do

No application code, executable migration, script, workflow, deployment configuration, LOGIX, Android, agent, domain or download-site change. No route from [07-contracts-api-events.md](07-contracts-api-events.md) is created by this PR. Stage B starts only after #158 plan review and Codex design approval.
