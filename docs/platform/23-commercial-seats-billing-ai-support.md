# 23 — Commercial design: demo → first module → paid named seats; billing; AI support (GF-PLAT-002 addendum)

**Design only.** No real charge, no payment-provider settings, no card storage, no paid API purchase, no ERP export, no live change. **Prices are a product hypothesis** (Codex, 24.11): $500 Production, $750 Supply Chain, $1,000 Advanced, per named seat per month, USD.

## 1. Funnel

```mermaid
flowchart LR
  D["Demo (disposable, synthetic, no card)"] -->|"Start my factory"| W["Onboarding wizard (22): clean factory, 30-min clock starts at wizard launch"]
  W --> A["First module active + first action (free activation period)"]
  A -->|"Buy seats (hosted checkout)"| P["Paid: named seats, monthly"]
  P -->|payment fails| G["Past due → grace"]
  G -->|recovered| P
  G -->|grace over| S["Suspended licensed work (history kept)"]
  P -->|dated cancellation| C["Cancelled at period end"]
```

- **Demo** is a separate, disposable workspace on a demo deployment with synthetic data only. It has its own identity (`demo-…`) and **never** shares a datastore with a live workspace. No card. Auto-deleted after N days (proposal: 14).
  - The existing `/trial` flow (Topology 0, production DB, buyers' own photos) is **not** this demo; see CONFLICT-04/13.
- **Conversion** is an explicit "פתיחת המפעל שלי" action. It opens the onboarding wizard (22): a new clean factory, a new 30-minute clock from wizard launch, **no copy** of demo transactions, files or settings.
  - At most, the starter choice and the factory name are pre-filled, as text the customer confirms.
- **Free activation period** after the first module is active (proposal: 14 days, the owner decides), implemented as a `trial_grant` → snapshot `state: trial`. Purchase converts it to seats with the same data.
- **Legacy plants** (Gold Letter) are **not billed by default**: no subscription is created for them unless the owner explicitly decides.

## 2. Tiers and the entitlement matrix (proposal)

| Tier (per named seat / month) | Modules entitled | Notes |
|---|---|---|
| **Production — $500** | core, printing, quotes, dies | floor, jobs, delivery notes |
| **Supply Chain — $750** | Production + purchasing, dispatch, mail_intake, connector_hashavshevet (status/import adapters) | |
| **Advanced — $1,000** | Supply Chain + logix_ops, logix_blocks, logix_agent_notify, logistics_bot, dedicated-datastore hosting priority | |

A plant's module set is the union of the tiers of its **active seats** (proposal; alternative: the highest tier purchased on the subscription). The snapshot (07 §4) gains `seats: [{ identityRef, tier }]` and `modules` derived from them.

### Billing unit — **decided by the owner (24.11, D-7): "כל המפעל לפי כמות משתמשים"**

**One subscription per plant (the whole factory), priced by the plant's number of users.** This replaces the per-named-seat model below, which is kept only as history.

Consequences:
- The billing quantity is the plant's **user count**. Proposal: active logins at the start of the period, plus prorated additions.
- **Packages by number of users (the owner, 25.11, D-8: "זה יהיה בחבילות של מספר משתמשים").** Price is set per plant package, by user-count band. Package sizes and amounts are the owner's commercial decision; the design keeps them in configurable price versions (`price_versions` keyed by package, not by seat). GPT's $500/$750/$1,000 per-seat points no longer apply as seat prices.
- No per-identity seat assignment. The plant gets the modules of its tier for all its users.
- Open: which logins count (UNKNOWN-25). Driver devices and bots are not users.

The tests change meaning: CB-5/6/7 become "concurrent user additions", "user-count recount" and "a removed user stops counting at period end".

*(History, superseded by D-7:)* Who is a "named paid user"? (CONFLICT-12, billing unit)

Today the plant has these user kinds:
- managers with roles (owner, admin, production, prepress, sales, print);
- workers (operator, 4-digit login at stations, often many per plant);
- external supplier users (`partner_id`);
- driver devices;
- bots.

At $500+/month per person, billing every worker would price out the floor.

**Proposal:**
- **Seat = a manager-role identity** (anyone with `role='manager'`).
- Workers at stations, supplier users, driver devices and bots are **not seats**; they are included with caps per tier.
- An unassigned manager can still sign in and read, but licensed `write_new` needs an assigned seat (user-level entitlement, #158 §1 "optionally site/user level").

This changes the billing unit, so it needs architectural approval and the owner's decision.

### One identity, billed once, across authorized plants

- A seat belongs to a **control-plane identity** (the account login), not to a plant user row.
- It is billed **once per subscription**, whatever number of plants the identity is authorized for in that tenant.
- In the plant, `member_identity_links(plant_id, user_id, identity_ref)` maps a plant user to the opaque identity ref carried in the snapshot.
- **Dependency:** today a user belongs to one plant (CONFLICT-02), and Topology 1 has one login per deployment (UNKNOWN-03). Until identity federation exists, a multi-plant manager has one plant user per plant, all linked to the **same identity ref**. They are billed once, and each link is checked per plant.

## 3. Billing roles, state machines and records

**Customer roles (control plane):**
- `account_owner` (buyer);
- `billing_admin` (pays, sees receipts);
- `seat_admin` (assigns seats).

Vendor roles stay as in 04 §4 (`vendor_billing` handles refunds).

**Subscription state machine**

```mermaid
stateDiagram-v2
  [*] --> checkout_pending: customer confirms seats × price × currency × effective date
  checkout_pending --> active: provider confirms payment (verified webhook or reconciliation)
  checkout_pending --> abandoned: checkout expired
  active --> cancel_scheduled: dated cancellation (effective at period end)
  cancel_scheduled --> active: cancellation withdrawn before date
  cancel_scheduled --> cancelled: period end
  active --> past_due: renewal payment failed
  past_due --> active: payment recovered
  past_due --> grace: retries exhausted (proposal: 3 retries / 7 days)
  grace --> active: payment recovered
  grace --> suspended: grace over (proposal: 14 days) → snapshot without paid modules
  suspended --> active: payment recovered → new snapshot revision
  suspended --> cancelled: owner cancels or 90 days
```

`suspended` and `cancelled` **never delete history**. Licensed `write_new` is blocked, while `read_archival` and the listed completion actions stay allowed (19). A data export is offered.

**Seat state machine:** `available → assigned(identity, effective_from) → unassigned(effective_to)`. Rules:
- an identity holds at most one active assignment per subscription item;
- a seat holds at most one identity at a time;
- reassignment takes effect immediately; proposed anti-sharing rule: the same seat can be reassigned at most once per 30 days, except by vendor support;
- buying seats = increasing the item quantity, prorated (proposal);
- removing seats takes effect at period end.

**Before purchase the customer sees:** exact seat count per tier, unit price, **monthly total**, currency (USD), effective date, next renewal date, and the cancellation rule. The confirmation stores the exact text version shown (`price_version_id`, `terms_version`).

### Illustrative DDL (control plane, Markdown only)

```sql
-- ILLUSTRATIVE — NOT A MIGRATION
create table price_versions (
  id text primary key, tier text not null check (tier in ('production','supply_chain','advanced')),
  amount_cents integer not null check (amount_cents > 0), currency text not null default 'USD',
  effective_from timestamptz not null, effective_to timestamptz,
  unique (tier, effective_from)
);
create table subscription_items (
  id text primary key, subscription_id text not null references tenant_subscriptions(id),
  price_version_id text not null references price_versions(id),
  quantity integer not null check (quantity >= 0), effective_from timestamptz not null, effective_to timestamptz,
  version integer not null default 1
);
create table seat_assignments (
  id text primary key, subscription_item_id text not null references subscription_items(id),
  seat_no integer not null, identity_ref text not null,
  effective_from timestamptz not null, effective_to timestamptz,
  assigned_by text not null
);
-- one identity per seat at a time, one active seat per identity per item
create unique index seat_one_holder on seat_assignments (subscription_item_id, seat_no) where effective_to is null;
create unique index seat_one_per_identity on seat_assignments (subscription_item_id, identity_ref) where effective_to is null;

create table provider_events (                 -- verified webhook ledger (no card data, ever)
  provider text not null, provider_event_id text not null,
  object_type text not null, object_id text not null, object_version bigint,   -- provider object version / created time
  received_at timestamptz not null default now(), signature_ok boolean not null,
  payload_hash text not null, applied_at timestamptz, apply_result text,
  primary key (provider, provider_event_id)                                 -- dedup
);
create table entitlement_revision_requests (   -- idempotent: one snapshot revision per logical billing state
  dedup_key text primary key,                  -- subscription_id + ':' + billing_state_version
  plant_id text not null, revision bigint, created_at timestamptz not null default now()
);
create table checkout_sessions (
  id text primary key, account_id text not null, provider_session_ref text not null unique,
  quote jsonb not null,                        -- seats × price_version × currency × effective date, exactly as shown
  state text not null check (state in ('pending','completed','expired','cancelled')),
  expires_at timestamptz not null
);
```

**Webhooks:**
- Verify the signature, then insert into `provider_events` (a duplicate is a no-op).
- Apply in order of `object_version`. An event older than the applied version is recorded but not applied.
- A **reconciliation job** pulls the provider's subscription state:
  - hourly for `checkout_pending` / `past_due`;
  - daily for all others.

  It repairs missing or out-of-order events.
- Every billing state change requests an entitlement revision with a `dedup_key`, so the same state never yields two revisions.

**Receipts and refunds:** receipts and invoices are provider-hosted. A refund is a `vendor_billing` action with audit and a `provider_events` echo. **Vendor SaaS billing never writes to the plant's ERP/Hashavshevet**; plant ERP exports stay independent (ADR-008).

Payment provider: UNKNOWN-22 (the owner). The design assumes hosted checkout with signed webhooks and no card data on our side.

## 4. AI support — scope and boundaries

| Allowed | Not allowed |
|---|---|
| Answers from **versioned product docs** (user-facing docs generated from `docs/`, in he/en), with doc version cited | factory business data (orders, customers, prices, deliveries, POD), secrets, keys, connection strings |
| **Approved bounded diagnostics:** the allowlisted `HealthReport` enums (07 §6) + error codes the plant user chooses to attach, after the same scrubbing as Sentry (`src/lib/error-report/scrub.ts`: Hebrew → `[he]`, emails, 6+ digits, quoted text) | free text from plant screens, files, mail |
| **Suggest reversible steps** (which screen, which setting; a link) | executing any action; **no autonomous production writes**, ever |
| **Escalation:** open a support ticket; propose a support-access request that the **plant owner approves** (ADR-001 §5) | starting support access by itself |
| Session bound to one account and one plant; refuses questions about other plants | cross-plant answers |

**Fallback:** when the AI service is unavailable or over budget, the support page shows searchable docs and a human-support form. Nothing is blocked.

**Budget:** bounded tokens per seat per month (proposal: a cap that keeps AI cost < 3% of seat price, §5). Over the cap → docs search + human.

**Provider:** UNKNOWN-23 (no paid API use in this task). External AI providers receive only docs + scrubbed allowlisted diagnostics.

## 5. Economics — contribution margin per paid seat (model, assumptions to replace)

```
margin_per_seat = price
                − hosting_per_plant / seats_per_plant          (21 §4)
                − warm_pool_cost / paid_seats_total            (22 §4)
                − processing(price)                            (provider % + fixed)
                − support_cost_per_seat
                − ai_cost_per_seat                             (bounded by cap)
```

Worked example. **ALL INPUTS ARE ASSUMPTIONS for illustration, to be replaced with provider quotes (UNKNOWN-04, -22, -23):** Production tier $500; 4 seats per plant; hosting $120/plant/month → $30/seat; warm pool 3 slots × $40 over 100 paid seats → $1.2/seat; processing 3% + $0.30 → $15.30; support 1 h/seat/month × $40 → $40; AI cap $10 → **margin ≈ $403.50/seat (~81%)**.

Sensitivity (other inputs fixed): the margin falls below 60% ($300) when hosting exceeds about $534/plant at 4 seats (`433.5 − H/4 < 300`), or when support exceeds about 3.6 h/seat/month (`443.5 − 40h < 300`). These are the numbers to watch in the pilot.

## 6. Required tests (sandbox / synthetic only)

| # | Scenario | Expected |
|---|---|---|
| CB-1 | same webhook delivered 3× | one `provider_events` row applied; one entitlement revision |
| CB-2 | `payment_succeeded` arrives before `checkout.completed` | stored; applied in object-version order; final state `active`; one revision |
| CB-3 | webhook lost | hourly reconciliation repairs; state `active` |
| CB-4 | checkout pending then expired | `abandoned`; no seats; no revision |
| CB-5 | two admins buy seats concurrently | quantities add; no lost update (`If-Match` version) |
| CB-6 | two admins assign the same seat concurrently | one succeeds, one `409` (`seat_one_holder`) |
| CB-7 | reassign seat A → B | A loses licensed `write_new` at effective time, B gains it; history of A's work kept |
| CB-8 | renewal fails → past_due → recovered | no interruption; no revision change except state |
| CB-9 | grace ends | new revision without paid modules; reads + completion actions work; no deletion |
| CB-10 | free activation period ends without purchase | as CB-9 |
| CB-11 | demo user tries to read live plant / live user reads demo | refused (separate deployments; no shared identity) |
| CB-12 | conversion from demo | new factory has 0 demo rows (orders, WOs, files) |
| CB-13 | AI asked about another plant / for a customer list | refused; nothing outside docs + allowlisted diagnostics in the prompt log |
| CB-14 | diagnostics with Hebrew names, emails, long numbers | scrubbed before leaving the plant |
| CB-15 | AI provider down | docs search + human form shown; no error page |
| CB-16 | billing event of any kind | no write to the plant's ERP/Hashavshevet, no outbox `export.requested` |

## 7. Decisions needed

| Id | Decision | Owner |
|---|---|---|
| CONFLICT-12 | billing unit — **decided (D-7): whole plant by user count**; which logins count is UNKNOWN-25 | the owner |
| CONFLICT-13 | **direction decided (D-6): `/trial` moves to its own module**; Codex to confirm the separate demo deployment | Codex |
| UNKNOWN-22 | payment provider and its fees — not known yet (D-5) | the owner |
| UNKNOWN-23 | support-AI provider and cost cap — not known yet (D-5) | the owner |
| — | free activation period length, grace length, proration, reassignment cooldown, demo retention | the owner (proposals above) |
