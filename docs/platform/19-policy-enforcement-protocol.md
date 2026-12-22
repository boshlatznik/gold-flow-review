# 19 — Policy enforcement protocol: legacy decision, resource proof, transactions (review item 3, 24.11)

Amends ADR-003, 04 §1 and 07 §3. Codex found two problems at `14a6be3`:
1. The pure `decide(input)` returned `legacyAllow` without ever receiving the legacy decision.
2. Its input could not tell an already-issued note from a new note under the same operation id.

This document defines who proves what, inside which transaction.

## 1. Three pure functions, one impure handler step

```ts
// pure: the platform layers only (scope, rollout, entitlement, installation, authorization, configuration)
decidePlatform(input: PlatformPolicyInput): PlatformDecision

// pure: composition with the legacy result, which is computed OUTSIDE and passed in as data
combine(args: { legacy: LegacyDecision; platform: PlatformDecision | null; mode: "off" | "shadow" | "enforce" }): FinalDecision

// pure: completion eligibility from facts the handler proved in its transaction
completionEligible(args: { action: CompletionActionDef; resource: ResourceProof; installation: InstallationProof }): boolean
```

- **`LegacyDecision`** = `{ allow: boolean; code: string | null; message: string | null }`. It is produced by running today's checks unchanged (`requireMember`, `requireRole`, `requireModule`, `assertTrialOpen`, `assertPartnerWo`, …). The adapter catches their `MesError` and records `allow:false` with the original message. It is a **trusted input**: it never comes from the client.
- **`combine`**:
  - `mode = "off"`: returns the legacy result exactly. `platform` is ignored and may be `null` (it is not even computed).
  - `mode = "shadow"`: returns the legacy result; logs `platform` whenever it disagrees.
  - `mode = "enforce"`: `allow = legacy.allow && platform.allow`. The error shown is the legacy message if legacy denied, else the platform code.

  The platform can only narrow, never widen (ADR-010).
- `PolicyDecision.legacyAllow` from 07 §3 is **removed**. `FinalDecision` carries `{ allow, source: "legacy" | "platform" | "both", legacy, platform, mode }`.

## 2. Resource proof (the handler proves, in its transaction)

A completion action (03 §5) is allowed while the module is suspended or the lease is expired **only for a resource that already qualified before suspension**. An operation id alone cannot show that, so the handler loads the resource and builds a proof:

```ts
interface ResourceProof {
  kind: string;                 // "delivery"
  id: string;
  plantId: string;              // from the row, must equal the resolved scope
  exists: boolean;              // false → the action is refused as not_found (forged id)
  state: string;                // e.g. deliveries.status = 'issued'
  qualifyingAt: string | null;  // when the resource entered the qualifying state, e.g. deliveries.issued_at
  alreadyDone: boolean;         // e.g. pod_name <> '' → idempotent success path, no second write
}
interface InstallationProof {
  state: InstallState; version: number;
  suspendedAt: string | null;   // plant_module_installations.changed_at when it entered 'suspended'
  leaseStatus: "valid" | "grace" | "expired" | "quarantined"; leaseExpiredAt: string | null;
}
```

`completionEligible` is true only when **all** of these hold:
- `resource.exists`;
- `resource.plantId === scope.plantId`;
- `resource.state ∈ action.qualifyingStates`;
- `resource.qualifyingAt < cutoff`, where `cutoff = min(suspendedAt, leaseExpiredAt)` among those that are set.

A resource created or brought into the qualifying state after the cutoff is **not** eligible.

Each completion action declares its qualifying states in its manifest entry (`disablePolicy.completionActions`), for example:

| Action id | Resource | Qualifying state | Qualifying time column |
|---|---|---|---|
| `dispatch.sign_issued_note` | `deliveries` | `status='issued'` | `issued_at` |
| `dispatch.mark_delivered` | `deliveries` | `status in ('issued','shipped')` | `issued_at` |
| `purchasing.receive_sent_po` | `purchase_orders` | sent to supplier | `sent_at` |
| `printing.finish_fresh_job` | `print_jobs` | `status in ('queued','printing')` and fresh | `created_at` |

Checked at `22cb0c9`: `deliveries.issued_at` exists (`migrations/0020_delivery_pod.sql`) and `purchase_orders.sent_at` exists (`migrations/0219_purchase_send.sql`). UNKNOWN-20: confirm the column for every other action in Stage B. Owner: Claude; verification: the catalog test reads the columns from `information_schema`.

## 3. The transactional handler

Every write handler under enforcement follows one shape. Today's handlers already run most of these steps; the platform adds steps 2–4.

```
withTransaction(tx):
  1. scope ← session/service identity (never the body)                 -- ADR-002
  2. inst  ← select state, version, changed_at from plant_module_installations
             where plant_id = scope and module_id = M  FOR SHARE          -- serializes with suspension
  3. lease ← applied snapshot + lease clock (20-lease-recovery.md)
  4. res   ← select … from <resource> where plant_id = scope and id = $id FOR UPDATE   (completion/write on an existing row)
  5. legacy ← run today's checks (unchanged)        → LegacyDecision
  6. platform ← decidePlatform({scope, op, actor, inst, lease, rollout, config, completion: completionEligible(…)})
  7. final ← combine({legacy, platform, mode})      → deny ⇒ throw (rollback, nothing written)
  8. if res.alreadyDone → return the existing result (idempotent), no write
  9. write; platform_audit row if a completion action was used; outbox event
  commit
```

**Concurrent suspension.** Disabling a module runs `update plant_module_installations … where plant_id and module_id and version = $v` inside its own transaction. That update takes a row lock (`FOR UPDATE` semantics), which conflicts with the handler's `FOR SHARE` from step 2. The outcomes are therefore defined:

| Order | Outcome |
|---|---|
| handler takes `FOR SHARE` first | suspension waits until the handler commits; the write counts as an active-module write; the suspension then commits with `changed_at` after it |
| suspension commits first | the handler reads `suspended` + `suspendedAt`; only listed completion actions on qualifying resources pass |
| suspension starts while the handler waits on the resource lock | the handler already holds `FOR SHARE`, so suspension waits as in the first row; no deadlock, because the lock order is always installation, then resource |

**Recheck before commit:** the `FOR SHARE` lock is held to commit, so installation state cannot change inside the transaction. The lease is evaluated once, at step 3, with the lease clock. A lease boundary crossed during a sub-second transaction is accepted as "decided at start" (documented, tested as EP-9).

## 4. Test vectors

| # | Mode | Setup | Request | Expected |
|---|---|---|---|---|
| EP-1 | off | legacy denies (sales tries owner action) | any | denied with today's message; platform not computed |
| EP-2 | off | legacy allows, platform would deny (module expired) | write | **allowed** (flag-off parity) |
| EP-3 | shadow | as EP-2 | write | allowed; disagreement logged once |
| EP-4 | enforce | legacy allows, lease expired, note X issued before expiry | driver signs X | allowed as completion action; audit row `completion_action_used` |
| EP-5 | enforce | as EP-4 but note Y issued **after** expiry | sign Y | denied `entitlement_expired` |
| EP-6 | enforce | as EP-4, actor is a device of **another plant** with X's id | sign X | denied at scope (`not_found`, resource not in plant), nothing written |
| EP-7 | enforce | as EP-4, actor authorized device, X **forged id** | sign | denied `not_found` |
| EP-8 | enforce | as EP-4, actor is a worker **without** role/machine for the action | sign X | denied by L1 even though X qualifies |
| EP-9 | enforce | X signed already (same device/signer/at) | repeat sign X | idempotent success (`again`), no second event (matches `driver-app.server.ts:205`) |
| EP-10 | enforce | handler holds `FOR SHARE`; owner disables dispatch concurrently | sign new note Z (issued before) | handler commits first as active write; disable commits after; next sign of another new note follows completion rules |
| EP-11 | enforce | disable commits first | sign Z issued before `suspendedAt` | allowed (completion) |
| EP-12 | enforce | purchasing suspended | receive against PO sent before suspension | allowed; receive against PO approved but not sent → denied |
| EP-13 | any | client body contains `plantId` of another plant | any write | `scope_mismatch` (ADR-002), nothing written |

Planned: pure vectors EP-1…3 and the `combine`/`completionEligible` truth tables in `npm test` (Stage B). Transactional vectors EP-4…13 in `_test/db/platform-enforce.test.ts` (Stage D), using PGlite transactions and two connections for EP-10/11.
