# 20 — Lease boundaries, clock rules and recovery after restore (review item 4, 24.11)

Amends ADR-005 and 12-backup-restore-rollback.md. Problem raised by Codex at `14a6be3`: restoring a plant database rewinds both the applied snapshot revision (`entitlement_snapshots`) and any cached authorization. A restored revision N could revive a module revoked at N+1.

## 1. Time boundaries (half-open intervals, plant DB clock)

Let `t` = the **lease clock** (§2), not the browser and not the app server's clock.

| Interval | Status | Licensed `write_new` / `background` | `read_archival` | listed `write_completion` |
|---|---|---|---|---|
| `t < notBefore` | **pending** — snapshot is stored but not applied; the previous applied snapshot stays in force | per previous snapshot | per previous | per previous |
| `notBefore ≤ t < expiresAt` | **valid** | allowed | allowed | allowed |
| `expiresAt ≤ t < graceUntil` | **grace** | allowed (+ banner, vendor alert) | allowed | allowed |
| `t ≥ graceUntil` | **expired** | **blocked** | allowed | allowed |
| quarantine (§3) | **quarantined** | **blocked** | allowed | allowed |

Invariant checked on accept: `issuedAt ≤ notBefore ≤ expiresAt ≤ graceUntil`.

## 2. Lease clock and clock regression

- The plant keeps a **high-water mark** `lease_hwm` (one row per plant, plant DB): `max(previous lease_hwm, db now(), applied snapshot issuedAt)`, updated on every snapshot apply and every policy decision that reads the lease (cheap: one row, updated at most once per minute).
- Lease clock `t = max(db now(), lease_hwm)`. Time never goes backward for lease purposes.
- If `db now() < lease_hwm − 5 min` → **clock regression**: decisions use `lease_hwm`; an alert `lease.clock_regression` goes to the plant owner and (as an enum) to the control plane. No automatic unblock comes from a clock going backwards.
- Snapshot acceptance still rejects `issuedAt > t + 5 min` (`clock_skew`).
- Note: `lease_hwm` lives in the same DB, so a DB restore also rewinds it. §3 handles that case; §2 only protects against a host clock that drifts or is set back.

## 3. Restore detection and recovery quarantine

**Binding record.** Each deployment has an immutable `deployment_instance_id` set in its environment at provisioning and never stored only in the DB. The plant DB stores `bound_instance_id` and `bound_at` in a one-row `deployment_binding` table.

**Detected restore** = on startup (and on every snapshot pull) `bound_instance_id ≠ env deployment_instance_id`, **or** the control plane reports `restore_epoch` greater than the DB's stored `restore_epoch` (the control plane increments `restore_epoch` for every restore it performs or is told about).

**On detected restore the plant enters quarantine:**
1. Licensed `write_new` and `background` are blocked for every non-core module. **Core** stays writable (production must continue; core is not a licensed add-on, ADR-004 §2).
2. `read_archival` and the listed `write_completion` actions stay allowed. Approved archival and completion paths are preserved.
3. Quarantine ends only when **all** of the following hold:
   - the deployment is (re)bound: `bound_instance_id := env deployment_instance_id`, `restore_epoch := control-plane value`;
   - the plant holds a snapshot that is **bound to the new `deploymentId`** and has `revision ≥ control-plane latest revision` (the control plane answers `latestRevision` on every pull);
   - that snapshot is valid or in grace by the lease clock.
4. **Offline path (vendor unreachable):** quarantine stays. Break-glass = a signed snapshot delivered out-of-band (a file the plant owner uploads in ניהול → מודולים). It is verified the same way (signature, `kid`, plant, new `deploymentId`), so no trust is added. The control plane issues it to a vendor operator, with an audit row.
5. Each step is audited (`platform_audit`: `lease.quarantine_entered`, `lease.quarantine_cleared`, `lease.breakglass_applied`).

**Equivalent independent monotonic state.** None is claimed. The plant cannot prove monotonicity on its own after its DB is rewound. The bound on exposure, when restore detection is bypassed (e.g. a self-hosted enterprise customer restores in place and forges the binding row), is the **remaining lifetime of the restored snapshot**: `graceUntil(N)`. Snapshot `expiresAt` is therefore kept short (proposal: 35 days, renewed weekly; CONFLICT-10 value for Codex) so a rewind buys at most that window.

## 4. Missed revisions

- Every snapshot is a **complete** statement of entitlement for its plant (not a delta). Going from N to N+3 directly is correct; N+1 and N+2 need not be applied.
- `prevRevision` is informational (audit gap detection only). A gap is logged (`lease.revision_gap`), not rejected.
- A snapshot with `revision ≤ applied revision` is rejected (`stale_revision`), **except** during quarantine, where the bar is the control-plane latest (§3.3).

## 5. Test vectors

| # | Setup | Action | Expected |
|---|---|---|---|
| LR-1 | applied N (purchasing entitled); control plane at N+1 (purchasing removed); DB restored to a point with N applied; **online** | startup | quarantine entered (instance mismatch) → pull → N+1 bound to new deployment applied → purchasing `write_new` refused (`entitlement_missing`), purchasing history readable, `receive` against a PO already sent allowed (completion), core writes allowed throughout |
| LR-2 | same as LR-1, **offline** | startup; owner opens /purchasing; worker reports a station run | quarantine; purchasing `write_new` refused (`lease_quarantined`); purchasing archival reads allowed; station run (core) allowed; no unblock while offline |
| LR-3 | LR-2, then break-glass file with N+1 for the new deployment | upload | applied; quarantine cleared; outcome as LR-1 |
| LR-4 | LR-2, then break-glass file with N (old deployment id) | upload | rejected `wrong_scope`; quarantine stays |
| LR-5 | applied N; DB clock set back 10 days | decision on a licensed write | uses `lease_hwm`; result as if no regression; `lease.clock_regression` alert |
| LR-6 | snapshot N+1 with `notBefore` = t + 2 h | pull | stored as pending; N stays in force until `notBefore`; then N+1 applies without a new pull |
| LR-7 | t = `expiresAt` exactly | licensed write | grace (allowed); at t = `graceUntil` exactly → expired (refused) |
| LR-8 | applied N; pull returns N+3 | apply | applied; `lease.revision_gap` logged; no rejection |
| LR-9 | applied N+1; replay of N | apply | rejected `stale_revision` |
| LR-10 | quarantine, control plane latest = N+2, plant receives N+1 for the new deployment | apply | accepted as the applied snapshot but **quarantine stays** (revision < latest) |

Planned tests: `_test/db/platform-lease.test.ts` (Stage D), pure clock/interval tests in `npm test` (Stage B, resolver input only).
