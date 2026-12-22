# 09 — Editions, plans, trials, grace and expiry

Decision: ADR-005. Prices are **not** set here: they are the owner's commercial decision (UNKNOWN-15). The edition matrix below is a structure to fill, with a proposed default allocation for review.

## 1. Edition matrix (proposed structure)

| Module | Basic | Professional | Enterprise | Sold as add-on |
|---|---|---|---|---|
| core (orders, jobs, floor, stations, pallets, delivery notes) | ✓ | ✓ | ✓ | — |
| printing (agent, label/sign/A4) | ✓ (1 agent) | ✓ | ✓ | extra agents |
| quotes | ✓ | ✓ | ✓ | — |
| dies (+ GOLD-NEST layout) | — | ✓ | ✓ | ✓ |
| mail_intake | — | ✓ | ✓ | ✓ |
| dispatch (truck plan, driver app) | — | ✓ | ✓ | ✓ |
| logix_ops / logix_blocks / logix_agent_notify | — | — | ✓ | ✓ |
| logistics_bot | — | — | ✓ | ✓ |
| purchasing | — | ✓ | ✓ | ✓ |
| meals | ✓ | ✓ | ✓ | ✓ |
| connector_hashavshevet | — | ✓ | ✓ | ✓ |
| hosting: dedicated datastore (Topology 1) | — | — | ✓ | ✓ |
| support SLA | email | business hours | 24/7 | — |

Limits per edition (`plan_entitlements.limits`): users, agents, plants per tenant, storage GB, AI readings per month (UNKNOWN-15).

## 2. Trial kinds

| Kind | Where | Start/end clock | During | At end | Data |
|---|---|---|---|---|---|
| **Self-serve demo** (existing `/trial`) | Topology 0, `trial_plants` | DB `now()`; `locks_at = now() + 30 d` (`TRIAL_DAYS`) | caps: 8 readings, 60 quotes, 20 orders, 4 machines (`rules/trial.ts`) | read-only (`assertTrialOpen`) | **deleted 60 days after lock** (`trial-care.server.ts`), with mails at −3 / −7 days. Kept as is (CONFLICT-08). |
| **Module trial** for an existing customer plant (new) | snapshot `state: trial` | control-plane time (`trial_grants.starts_at/ends_at`) | full module | module → `suspended` for `write_new`; completion actions + archival reads kept | **never deleted**; buy = same data continues |

## 3. Timeline of a paid term

```
issuedAt ──── term ──── expiresAt ──── grace ──── graceUntil ──── expired
   │ valid: all works       │ grace: all works, banner (managers),  │ new licensed work blocked;
   │                        │ vendor alerted                         │ reads, POD, audit kept;
   │                        │                                        │ completion actions allowed;
   │                        │                                        │ no financial action started
```

- **Renewal** = a newer snapshot revision with a later `expiresAt`. It is applied on the next pull; nothing else changes.
- **Upgrade** (Basic → Professional) = newer revision with more modules; new modules arrive as `entitled` and need setup.
- **Downgrade** = newer revision without a module; that module goes `suspended` (data kept). If an active module depends on it, the control plane refuses to issue the snapshot until the plan includes a decision per dependent (ADR-004 §3).
- **Payment failure** → subscription `past_due` → control plane stops extending; the existing lease runs into grace on its own schedule. No sudden cut.

## 4. Trial and lease edge cases (with tests)

|---|---|---|
| Trial ends mid-session while a worker reports a station | the report in flight completes if it is a listed completion action, otherwise refused with a clear message; nothing half-written (transaction) | AT-02c |
| Grace ends while the vendor is down | lease is computed locally; expiry happens on time, not "never" | AT-05b |
| Plant clock wrong by +2 days | `issuedAt` skew check rejects a snapshot from "the future" > 5 min; lease expiry uses DB clock (Neon/Postgres server time), not the browser | AT-05c |
| Old snapshot replayed | `stale_revision` rejection | AT-02e |
| Snapshot of plant B sent to plant A | `wrong_scope` rejection | AT-02f |
| Trial expires with a Hashavshevet export pending approval | export stays pending; nothing sent, nothing cancelled | AT-07c |
