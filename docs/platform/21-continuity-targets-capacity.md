# 21 — Recovery targets, disconnected operation and capacity model

Answers the non-blocking recommendations in the Codex review of `14a6be3` (24.11). **Every number marked "proposed" is a default for the owner's decision**, not a decided value. Owner of each decision: the owner (via the CTO); verification: written answer on #158.

## 1. Recovery time (RTO) and maximum data loss (RPO) per workflow — proposed defaults

RPO here means data the business can afford to re-enter or reconstruct. External effects (paper printed, goods shipped, documents in Hashavshevet) are not "data loss" but **uncertain effects**, handled in §2.

| Workflow | Today's evidence of the effect | Proposed RTO | Proposed RPO | Why |
|---|---|---|---|---|
| Station reporting (start / run / scrap / finish) | `runs`, `movements` | 1 h | 15 min (workers re-report from the paper job ticket) | production continues on paper; counts can be re-entered |
| Pallet sign / label printing | `pallets`, `print_jobs` | 1 h | 0 for pallets created; print may be repeated as "העתק" | physical label exists or not; reprint is safe |
| Delivery note issue | `deliveries` (numbered), PDF | 2 h | **0 — agreed (the owner, D-4)** | numbering gaps or duplicates are a legal problem |
| POD (driver / supplier signature, photo) | `delivery_events`, Blob `pod/…` | 4 h (driver keeps paper) | **0 for an acknowledged upload — agreed (the owner, D-4)** | legal proof of delivery |
| Dispatch plan | `truck_day_plans` | 2 h | 1 h | plan can be redone |
| Order intake (mail, manual) | `orders`, `mail_*` | 4 h | 0 for saved orders; mail is re-pulled from the mailbox | source of truth is the mailbox |
| Hashavshevet export | `deliveries.hash_status`, files on the plant server | 1 business day | **0, and no duplicate — agreed (the owner, D-4)** | financial record |
| Purchasing (PO, receive) | `purchase_*` | 1 business day | 1 h | low frequency |
| Backup copy | GitHub artifact + GOLD-SERVER copy | — | 24 h (nightly) today | the RPO floor for a full DB loss today is the last nightly dump |

Gap to note: with nightly dumps only, a full DB loss today has an RPO of up to 24 h for everything. Neon point-in-time restore (branch from a timestamp) may shorten this. UNKNOWN-17: the plan's PITR window on the current Neon project (owner the owner; check the Neon console, no code access needed).

## 2. Who authorizes resumption after an ambiguous financial export — **decided: the plant owner (the owner, D-1)**

An export is **ambiguous** when it may or may not have reached the finance system (timeout, agent lost, cutover).
1. The connector worker runs `reconcile(dedupKey)` automatically (read-only).
2. `found` → mark sent. `absent` → retry with the same `dedupKey`, automatically, once the connector is healthy.
3. `unknown` → the export is **held**. A task goes to the plant owner. **Only the plant owner** can choose:
   - mark as sent, with a reference from the finance system, or
   - resend with the same `dedupKey`.
   Both choices are audited with the before/after state.
4. The vendor (control plane) can never resume a financial export.
5. For Hashavshevet today (outside this task), the existing `hash_status` / guard flow stays the authority.

Decided (the owner, 24.11): **owner only.**

## 3. Operations during a plant internet outage — **decided direction: phones on cellular (the owner, D-3)**

the owner (24.11): "ניתן לעבוד עם טלפון סלולרי כמו היום אצלי — העובדים כולם בסלולרי — המחסן בסלולרי — המשרד רק אם אין ברירה".

- **Continuity path:** workers and the warehouse already work on their own phones over cellular data. If the plant's LAN or internet fails, the app keeps working on those phones, because it is a cloud app. The office desktop is the last priority.
- **Requirement for every platform screen** (module gallery, wizards, banners) that a worker or the warehouse uses: fully usable on a phone. This matches the existing rule that nothing may widen the page on a phone (SKILL §6).
- **Printing — decided (the owner, 25.11, D-9: both options).** Printing (pallet signs, labels, delivery notes) goes through the print agent on a LAN PC, which needs internet.
  1. **Recommended setup:** a router with cellular failover at each plant, so the agent's PC stays online. This is operations, with no code.
  2. **Where there is no failover:** printing pauses during the outage. Jobs that wait longer than `JOB_FRESH_MIN` (15 min) fail with today's "לא הודפס בזמן" rule (never printed late) and are reprinted by hand after reconnection.

  The onboarding and printer setup screens state this, and the cellular-failover recommendation goes into the plant setup checklist (`10`).
- **A real cloud outage** (the provider itself) is different: phones cannot help, and the paper fallback below still applies.

Earlier analysis, kept for the cloud-outage case:

- **Today:** the plant app runs in the cloud. If the **plant's internet** is down, no screen works. The print agent cannot fetch jobs, and the driver app cannot sync. The offline lease (ADR-005) covers only a **vendor control-plane** outage, not a plant internet outage.
- **Proposed minimum for a full disconnected shift (8 h), for the owner's decision:**
  - (a) Paper fallback runbook: printed job tickets already exist; add a printable "today's floor" sheet per station, printed at shift start.
  - (b) The driver app keeps POD photos and signatures locally until sync. Whether the driver app (separate repository `GoldFlowDriver/gold-flow-driver`) already does this is UNKNOWN-18, owned by the driver workstream.
  - (c) After reconnection, staff re-enter station reports from paper, using the normal screens. No local edge datastore in Stages B–F.
- A real offline-capable plant edge (local DB + sync) is a separate, large decision. It is listed as a future option, not planned.

## 4. Capacity and cost model for dedicated deployments (Topology 1)

No prices are invented here; the model is a formula with inputs to fill from the providers' current price lists (UNKNOWN-04).

Per plant deployment:

| Driver | Source in code / ops | Unit | Notes |
|---|---|---|---|
| DB compute | Neon autosuspend after idle; `pg.Pool max 5` per function instance (`src/lib/db.ts`) | compute-hours/month | crons wake the DB: `mail-pull` every 10 min (gated off-hours by `cron-gate.server.ts`), nightly 20:45 |
| DB storage | today one plant ≈ backup artifact size (~100 MB compressed per night, SKILL §10b) | GB-month | plus Neon history retention |
| Connections | 5 per active function instance | peak connections | must stay under the plan's connection limit; pooled endpoint recommended |
| App hosting | Vercel functions + build per deployment | invocations, GB-s, builds | one build per release × N deployments |
| Blob | POD, photos, PDFs | GB-month + operations | |
| Backups | GitHub artifacts per deployment (5 days) or provider backups | GB | GitHub storage quota is shared across all workflows |
| Upgrades | migrator per datastore (`scripts/migrate.mjs`, advisory lock per DB) | minutes × N | fan-out with concurrency limit C |
| Idle load | crons + agent polling (`AGENT_WAIT` idle 330 s) | requests/day | agents poll the app, not the DB, on the fast path (`PRINT_FAST_PATH`) |

Cost per plant per month ≈ `DB_compute + DB_storage + hosting + blob + backup + support_share`. Contribution per paid seat (doc 23) must cover it.

**Concurrent upgrade window:** N deployments, average migration time m, concurrency C → window ≈ ⌈N / C⌉ × m. Proposal: C = 5, keep the window ≤ 30 min.

**Measurable trigger to re-evaluate shared storage (Topology 2)** — any one of the following, measured monthly:
1. infrastructure cost per plant > 15% of that plant's subscription revenue, for the median plant;
2. N > 25 live dedicated deployments;
3. the upgrade window exceeds 30 min at C = 5;
4. provisioning a new plant from the warm pool (doc 22) misses the 8-minute budget in more than 5% of runs.

When triggered, a Topology 2 evaluation is opened with the evidence list from ADR-006. Nothing switches automatically.
