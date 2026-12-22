# 22 — Self-service onboarding with a hard 30-minute first-module deadline (GF-PLAT-002)

**Task:** GF-PLAT-002, Stage A design amendment (#158, Codex, 24.11). **Design only.** No runtime, infrastructure, payment or production change. Every provisioning step below runs as a synthetic pilot only until the owner authorizes it.

## 1. Journey and timer

- **Clock start:** the first load of the onboarding wizard. The control plane creates a `journey` row with a server timestamp and sets an httpOnly journey cookie. Signup and every later step link to that row. Refresh, retry, re-login or a new tab never create a new journey for the same account (one open journey per verified account; a second launch resumes the first).
- **Clock end:** the first persisted domain operation of the chosen starter, **confirmed by read-back** from the plant app (§5).
- **Deadline:** `deadline_at = started_at + 30 min`, stored once, never recomputed.
- **Failure:** any supported journey that passes `deadline_at` without a confirmed first action is a **failed run**, whatever the cause: abandonment, capacity rejection, provider outage. Its cause code is recorded (`customer_idle`, `capacity`, `provider`, `probe_failed`, `internal`).
- **Reporting:** two durations are reported separately: **readiness** (start → plant active) and **first action** (start → read-back). Customer idle time (wizard waiting for input) is measured separately and never subtracted from the deadline.
- **No universal guarantee is claimed** while the customer is away or offline.

### Time budget (minutes, cumulative ≤ 30)

| Phase | Budget | Who waits | Contents |
|---|---|---|---|
| A. Identity & selection | 4 | customer | sign up / sign in, email verification, factory name, country, starter module, consent text |
| B. Provisioning | 8 | system | claim a warm slot (§4), bind identity and scoped secrets, register deployment |
| C. Installation | 7 | system | bootstrap owner + roles + stages/machines (clean, no demo data), issue signed entitlement, install manifest-required modules |
| D. Checks | 5 | system | isolated probes (§3.6), activation consent, atomic activation, plant URL returned |
| E. First action | 6 | customer | guided first command in the plant app + read-back |

B–D run while the customer is on a progress screen. A–E are on one wall clock.

## 2. Wizard screens (Hebrew RTL, all text through `t()` he/en)

<div dir="rtl">

```
┌─ שלב 1 מתוך 5 · כ־4 דקות ───────────────────────────── ⏱ 29:12 ┐
│ פתיחת מפעל ב־GOLD FLOW                                          │
│  אימייל [______________]   סיסמה [________]                     │
│  [הרשמה]   כבר רשום? [כניסה]                                    │
│  שלחנו קוד אימות לאימייל.  קוד [______]                         │
└──────────────────────────────────────────────────────────────────┘
┌─ שלב 2 מתוך 5 ───────────────────────────────────────── ⏱ 27:40 ┐
│ שם המפעל [______________]   מדינה [ישראל ▾]                    │
│ במה מתחילים?                                                    │
│  (•) פקע לייצור        ( ) בקשת חומר מהתחנה   ( ) קבלת סחורה*   │
│  * דורש חיבור שיגיע אחר כך — ראו הסבר                          │
│ [✓] אני מאשר/ת פתיחת מפעל חדש בענן (תנאים · פרטיות)            │
│                                                  [פתיחת המפעל] │
└──────────────────────────────────────────────────────────────────┘
┌─ שלב 3 מתוך 5 · מקימים את המפעל ────────────────────── ⏱ 26:55 ┐
│ ✓ שמרנו מקום למפעל                                              │
│ ✓ מאבטחים את החיבור                                             │
│ ● מתקינים: ליבה, ייצור                                          │
│ ○ בדיקות אחרונות                                                │
│ אפשר לסגור את הדף — נמשיך מאותה נקודה. הזמן לא מתאפס.          │
└──────────────────────────────────────────────────────────────────┘
┌─ שלב 4 מתוך 5 · הפעלה ───────────────────────────────── ⏱ 18:02 ┐
│ הכל מוכן. בהפעלה המפעל נפתח לשימוש שלך.                         │
│ אין נתוני הדגמה. אין חיבור להנהלת חשבונות. אין הדפסות.          │
│                                                 [הפעלת המפעל]  │
└──────────────────────────────────────────────────────────────────┘
┌─ שלב 5 מתוך 5 · פעולה ראשונה ───────────────────────── ⏱ 16:30 ┐
│ פקע ראשונה                                                      │
│  לקוח [__________]  מס' הזמנה [______]  תאריך אספקה [__/__/__]  │
│  פריט [__________]  כמות [_____]                               │
│  מסלול: [דפוס] → [אריזה] → [משלוח]   (אפשר לשנות אחר כך)        │
│                                                  [יצירת פקע]   │
│ ✓ נשמר ונבדק: פקע 260001 קיימת במערכת                          │
└──────────────────────────────────────────────────────────────────┘
```

States per screen: **error** ("לא הצלחנו להשלים את השלב. ננסה שוב אוטומטית" + [נסו שוב]); **deadline reached** ("לא הספקנו לפתוח את המפעל בזמן. שום דבר לא חויב ושום מפעל לא נפתח לשימוש. [לנסות שוב] [שיחה עם תמיכה]"); **capacity** ("אין כרגע מקום פנוי. נעדכן במייל כשיתפנה" — counted as a failed run); **resumed** ("המשכנו מאיפה שעצרת").

</div>

## 3. Onboarding job — state machine and checkpoints

```mermaid
stateDiagram-v2
  [*] --> started: wizard launch (server time)
  started --> identity_verified
  identity_verified --> selected: name, country, starter, consent text accepted
  selected --> claiming
  claiming --> claimed: warm slot claimed atomically
  claiming --> failed_capacity: no slot and cold path > remaining budget
  claimed --> bound: identity + scoped secrets bound to slot
  bound --> bootstrapped: owner, roles, stages, machines (clean)
  bootstrapped --> entitled: signed snapshot applied (20)
  entitled --> installed: manifest-required modules active-ready
  installed --> probed: isolated probes pass
  probed --> awaiting_consent
  awaiting_consent --> active: explicit customer activation, atomic
  active --> first_action_confirmed: read-back ok
  claimed --> fenced: step failure
  bound --> fenced
  bootstrapped --> fenced
  entitled --> fenced
  installed --> fenced
  probed --> fenced
  fenced --> claimed: resume from last checkpoint
  fenced --> reclaiming: unrecoverable or deadline, slot never activated
  reclaiming --> reclaimed: ownership verified + zero customer records
  started --> failed_deadline
  selected --> failed_deadline
  active --> failed_deadline: no first action by deadline (plant stays, customer keeps it)
```

1. **Checkpoints** are the states. Each step is idempotent, records `attempt`, and is resumable.
2. **External effects use intent → effect → record.** Before creating anything outside the control DB (a deployment binding, a secret), the job writes the intended external id, derived from `job_id`. A retry looks the resource up by that id before creating it, so a crash between effect and record never creates a second resource.
3. **Fencing a failed slot:** `fenced` sets the slot's deployment to refuse every request except the job's own probes, so a half-built plant can never be used.
4. **Reclaim** happens only when all of these hold:
   - the slot was never `active`;
   - its `claimed_by_job` equals this job (ownership verified);
   - the plant DB has zero rows in customer-data tables (`orders`, `work_orders`, `deliveries`, `customers`, `material_requests`, `purchase_*`, files).
   Otherwise it stays fenced for manual review, and the run is reported as a failure with technician intervention.
5. **Activation is atomic:** in one control-plane transaction, the slot moves to `live`, the job moves to `active`, and the plant URL is returned. The unique partial index from 06 ensures one live writer.
6. **Isolated probes** (Phase D), against the claimed deployment only:
   - login with the new owner;
   - write and read a probe row in a probe table, then delete it;
   - the entitlement snapshot verifies;
   - `canOpen` of the starter screen is true;
   - another plant's id is refused (`scope_mismatch`);
   - **no** print job, mail, export or external call happens (counters stay at 0).

## 4. Capacity: warm pool and admission

- **Cold path, estimated:** creating a database, a Blob store or prefix, environment and a deployment build, then migrating ~270 files. This is expected to exceed the 8-minute provisioning budget. UNKNOWN-21: measure the cold path p95 on the current providers (owner Claude in Stage C, synthetic, no production).
- **Warm slot:** a fully provisioned, migrated-to-HEAD, **empty** deployment, kept closed:
  - every route except the provisioning probe returns 503;
  - **self sign-up is closed even for the first user** (§7, adapter 4).

  Its states are `building → warm → claimed → live`, plus `recycled`.
- **Atomic claim:**

  ```
  update warm_slots set state = 'claimed', claimed_by_job = $job, claimed_at = now()
  where id = (select id from warm_slots where state = 'warm' and app_version = $current
              order by built_at limit 1 for update skip locked)
  returning id
  ```

  This rules out double allocation under concurrent onboarding (test OB-6).
- **Pool size:** `size ≥ λ × R + k`.
  - λ = peak onboarding starts per hour;
  - R = hours to build one slot;
  - k = safety (proposal: 2).
  - Example: λ = 2/h, R = 0.5 h → size ≥ 3. Idle slots cost money (21 §4), which goes into the commercial model (23).
- **Version drift:** on each release, warm slots are migrated to the new HEAD or recycled. A claim only takes `app_version = current`.
- **Admission:** at `claiming`, if no slot is free and `cold p95 > remaining budget`, the job fails `failed_capacity` immediately with an honest message. It never "half starts". It is reported as a failed run with cause `capacity`.

## 5. First action — starters validated against current code (`22cb0c9`)

| Starter | Commands today | Preconditions in code | First persisted op + read-back | Verdict |
|---|---|---|---|---|
| **Production work order** | `createPurchaseOrder` → `openPurchaseOrder` (`src/lib/mes/api/orders.ts:800, :818`), then `advanceOrder` (`src/lib/mes/api/open.ts:35`) | role admin/sales (owner passes); customer upserted on the fly; `plant_counters` self-created (`numbering.ts`); `plant_stages` self-seeded (`plant-stages.ts`) | `work_orders` row with `status='draft'` from `advanceOrder`; read-back via `getWo`/`readWo` | **Supported with adapter 1** (clean bootstrap). Route + release (`saveRoute` `release.ts:36`, `releaseWork` `:478`) are optional, after the clock |
| **Inventory receipt** | `receiveSubmit` → `receive` (`src/modules/purchasing/server/receive.server.ts:49`) | purchasing module on; role admin/production or grant `purchasing.receive`; **the PO must be an open Hashavshevet PO read by the agent** (`openOrders` from `purchase_snapshot`, `:50–52`); a delivery-note photo is required | `purchase_receipts` row | **Not achievable as a starter today.** Connectors are follow-up workflows (GF-PLAT-002), so no Hashavshevet PO can exist within 30 minutes. **Adapter 3 required** (a receipt not tied to a Hashavshevet PO), or another third starter. Reported as CONFLICT-11 |

## 6. Interfaces (control plane, v1 sketches)

| Operation | Request | Response | Errors |
|---|---|---|---|
| `POST /control/v1/onboarding` | `{ factoryName, country, starter, consentVersion }` + `Idempotency-Key`; caller = verified account | `{ jobId, state, deadlineAt, version }` | `409 onboarding_open` (one per account), `422 idempotency_mismatch` (same key, different request hash), `429 quota` |
| `GET /control/v1/onboarding/:id` | — | `{ state, step, attempt, elapsedMs, readinessMs?, firstActionMs?, deadlineAt, plantUrl? }` | `404` if not this account's job |
| `POST /control/v1/onboarding/:id/resume` | `If-Match: version` | same as GET | `409 version_conflict`, `410 failed_deadline` |
| `POST /control/v1/onboarding/:id/activate` | `{ consent: true }` + `If-Match` | `{ state: "active", plantUrl, ownerHandoffToken }` | `409 not_ready` |

Stored on the job: `account_id`, `idempotency_key`, `request_hash`, `template_version`, `started_at`, `deadline_at`, `state`, `attempts` per step, `external_ids` (intent records), `slot_id`, `version`.

**Owner hand-off:** the plant app accepts the single-use `ownerHandoffToken` (≤ 10 min, bound to slot and account) and creates the owner session. It is the only way to create the first user on a claimed slot.

**Progress events** (allowlist only): `{ jobId, state, step, attempt, elapsedMs }`. No factory name, email or plant data in events or logs sent to the control plane.

## 7. Adapters required (new work, Stage C/D, each with its own PR and tests)

| # | Adapter | Why | Touches |
|---|---|---|---|
| 1 | **Clean bootstrap** | `bootstrap` always calls `seedFloor`, which inserts 15 demo machines, **8 demo orders and 3 demo WOs** (`seed.ts:164–232, :280`). A new customer plant must never contain demo transactions. The adapter creates plant, owner, stages and the machines the customer chose, with no orders | `api/seed.ts` (new path, old path unchanged) |
| 2 | **Per-plant material-request recipients** | `MATERIAL_TO` is fixed in code | `api/materials.ts` + a settings row |
| 3 | **Receipt without a Hashavshevet PO**, or a different third starter | `receive` requires a Hashavshevet open PO | `src/modules/purchasing/**`; decision for Codex/the owner |
| 4 | **Claim-gated first user** | `signupAllowed()` lets the first user of an empty DB register (`src/lib/auth/server.ts:158`), so a warm slot must not be reachable for self sign-up | `auth/server.ts` (env-gated rule) |

## 7a. Security

- **Verified email** before claiming a slot. A bot check like the trial's BotID on `startTrial`.
- **Per-account quotas** (proposal): 1 open onboarding, 3 plants per day, 10 per month.
- **Explicit activation consent**, stored with its version.
- **No legacy plant mutation:** Topology 0 is never touched by onboarding.
- **No local installation:** printing agents are a follow-up workflow.
- **No data export.**
- **Probes prove** cross-plant refusal and zero external effects.

## 8. Required automated tests (pre-pilot, synthetic)

**Per starter, ≥ 30 timed synthetic journeys.** At least 5 of each of the following kinds; all journeys in a kind are timed end to end:

| Kind | What is injected | Expected |
|---|---|---|
| OB-1 cold start | empty pool, cold path within budget (synthetic fast provider) / over budget | within budget: pass; over budget: `failed_capacity`, honest message, no activation |
| OB-2 concurrent | 10 onboardings at once, pool of 5 | 5 claim distinct slots (no double allocation), 5 `failed_capacity` or wait within budget |
| OB-3 duplicate submit | same Idempotency-Key ×3; same key + different payload | one job; `422 idempotency_mismatch` |
| OB-4 worker crash | kill the worker after each external effect, before its record | resume finds the resource by intent id; no second resource |
| OB-5 browser resume | close the tab at each phase, reopen | same job, same deadline, timer not reset |
| OB-6 isolation | two journeys complete; each owner tries the other's ids | refused; no cross-plant read or write |
| OB-7 no external effects | all journeys | 0 print jobs, 0 mails, 0 exports, 0 calls to finance/ERP |
| OB-8 outage | provider fails during B | fenced; retried within budget, or `failed_deadline` with cause `provider`; never activated by surprise later |
| OB-9 deadline | customer idles at E | `failed_deadline`; plant stays active and owned; idle time reported |
| OB-10 reclaim | failure before activation | reclaimed only with zero customer rows; a slot with any customer row is never reclaimed |

**Report:** max, p95 and median for readiness and for first action; failures by cause; **technician interventions (target 0)**.

**Release gate (proposal for Codex):**
- per starter, 30/30 supported runs confirmed within 30 minutes;
- p95 first action ≤ 25 minutes;
- 0 technician interventions;
- 0 cross-plant or external-effect findings;
- capacity rejections reported, and the pool sized so the drill has none.

## 9. Acceptance matrix additions

