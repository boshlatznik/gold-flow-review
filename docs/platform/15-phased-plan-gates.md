# 15 — Phased PR plan with go/no-go gates

Every PR: branch → Draft PR into `main` (agents do not merge; the CTO merges after Codex `APPROVED <SHA>`); green `ci / checks`; `npm run build` tail in the body; a test that fails before and passes after for every fix; new DB tests appended to `test:db`; all screen text via `t()` (he/en, th/hi on worker screens); migrations additive and numbered against `main` and every open PR at landing. Estimates are rough working days of one implementer, excluding review waits.

## Stage A — design (this PR)

| PR | Content | Gate to Stage B |
|---|---|---|

## Stage B — catalog, manifests, pure resolver (behind default-off flag, no DB change)

| PR | Content | Tests | Est. |
|---|---|---|---|
| B1 | `src/platform/contracts/*.ts`: v1 types + JSON Schemas (manifest, installation, policy, snapshot, event, health) | schema unit tests (valid/invalid fixtures, `additionalProperties: false` on health) | 2 |
| B2 | manifests for existing modules generated from `src/modules/registry.ts` (no behavior change); catalog test (DAG acyclic, ids without `.`, routes covered by `canOpen`, table namespace) | catalog test in `npm test` | 2 |
| B3 | pure `decide(PolicyInput)` resolver + truth-table tests (5 layers × 6 classes), dependency check (`dependency_missing`, `dependents_active`) | AT-03, AT-04a–c (pure) | 3 |
| B4 | shadow adapter: build `PolicyInput` from today's `Member` + `plant_modules` (legacy mapping 03 §4), call resolver, log disagreement; flag `platform.policy` default off; **no call site enforces** | flag-off parity: full `test:db` passes unchanged; shadow log test | 3 |
| B5 | isolation suite extension (tests only): background jobs, print queue, mail queue, runtime-cache keys, files for trial A vs GL vs B | AT-01b–d | 3 |

**Rollback:** revert PRs; flag off (no data).

## GF-PLAT-002 additions (24.11)

| Where | PR | Content | Tests |
|---|---|---|---|
| C | C6 | onboarding job + journey timer (control plane), warm-slot table and atomic claim, synthetic provider | OB-1…OB-10 (22 §8) |
| C | C7 | adapters 1 (clean bootstrap) and 4 (claim-gated first user) in the plant app, flag-gated | fail-before/pass-after per adapter; flag-off parity |
| C | C8 | adapter 2 (per-plant material recipients); adapter 3 only after the Codex/the owner decision (CONFLICT-11) | per adapter |
| C/D | C9 | billing records, provider event ledger, reconciliation, seat assignment — sandbox provider only | CB-1…CB-16 (23 §6) |
| D | D6 | seats in the snapshot, user-level entitlement in the resolver | EP vectors with seats |
| F | — | support AI on docs + scrubbed diagnostics, after provider decision | CB-13…CB-15 |

**Gate for any real onboarding or real charge:** the release gate in 22 §8, the CB tests green in a sandbox, and the owner's explicit authorization.

## Stage C — control plane skeleton + vendor portal + provisioning dry-run

| PR | Content | Tests | Est. |
|---|---|---|---|
| C1 | separate deployable (new package/app, own env, own DB) with vendor auth (audience `control`) | audience tests (ADR-001) | 5 |
| C2 | control DB migrations (control plane only), tenants/plants/catalog/plans read-only portal (Hebrew RTL, `t()`) | portal e2e on synthetic data | 5 |
| C3 | provisioning jobs **dry-run only**: plan for Topology 1 (DB, migrator, Blob, env, deploy, bootstrap) as a report | idempotency (double submit = one job), resume after crash | 4 |
| C4 | plant-side setup wizard engine (state in new plant tables, additive migration) behind flag; demo module setup with synthetic steps | AT-07a (wizard retry no duplicates), compensation test | 5 |
| C5 | health report endpoint (allowlist) + plant pusher behind flag | `422` on extra fields | 2 |

**Go/no-go C → D:** portal shows only allowlisted data (review); no real tenant/plant created; wizard retry/crash tests green; Topology 1 cost estimate (UNKNOWN-04) presented; the owner's explicit approval for any real provisioning.
**Rollback:** control plane is separate — turn it off; plant flags off.

## Stage D — licensing, trials, existing plant into the model

| PR | Content | Tests | Est. |
|---|---|---|---|
| D1 | snapshot signing (control) + verification and lease (plant), `entitlement_snapshots` table (additive) | AT-02d–f (signature, replay, wrong scope), AT-05 (offline) | 4 |
| D2 | resolver enforcement path for opted-in plant+operation (still also requires legacy allow) | AT-02a–c (expiry blocks new writes, keeps POD/audit, completion actions) | 4 |
| D3 | rollout switches split from `plant_modules` (CONFLICT-01 decision) with read-both period | flag-off parity; LOGIX switch tests unchanged | 2 |
| D4 | Gold Letter dry-run report: tenant/plant/deployment/installations/snapshot it would get; no write | report snapshot test | 2 |
| D5 | production opt-in for Gold Letter, one operation class at a time | **the owner's new approval**; shadow period report | — |

**Go/no-go D → E:** dry-run report accepted; shadow disagreements zero for the agreed period; the owner approves production migration and opt-in; rollback rehearsed (flag off restores legacy only).

## Stage E — edge agent v2 and printer discovery (isolated lab)

| PR | Content | Tests | Est. |
|---|---|---|---|
| E1 | agent v2 in a new folder (not replacing `public/print-agent`), enrollment with key pair, signed requests | AT-09a | 6 |
| E2 | operator-initiated discovery with local consent; sanitization | AT-06 | 4 |
| E3 | signed update channel with rings and per-plant approval | AT-09b | 4 |
| E4 | spool reconciliation generalized; print dedup | AT-07 (print half) | 3 |
| E5 | private datastore deployment pilot (Topology 1) on synthetic data; connector pilot (status-only Hashavshevet adapter) | AT-08, AT-07b | 5 |

**Go/no-go E → F:** lab evidence for every AT; the owner approves any change to an installed agent (separate commit, rebase-merge, no version bump without his yes).

## Stage F — measured rollout

Independent QA at each PR HEAD; isolation and security review; pilot with one new factory in Topology 1; support runbook (support access, restore, agent re-enroll, lease renewal); privacy assessment done (UNKNOWN-07).

**Go/no-go for general availability:** pilot 30 days without a cross-plant finding or a blocked production job; restore drill passed on the pilot's datastore; the owner's approval.
