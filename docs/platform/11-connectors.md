# 11 — Connectors and financial export

Decision: ADR-008. Contract: 07-contracts-api-events.md §8. **Hashavshevet stays untouched in this task.**

## 1. Connector inventory (today)

| Connector | Direction | Agent / mechanism | Auth | Gates | Inventory |
|---|---|---|---|---|---|
| Hashavshevet sync (notes, items, POs) | plant → finance (writes) | `public/hashavshevet/hash-sync.ps1` on the plant server | `nhs_` | `hash_sync.mode` off/dry/live (default dry), `guard_mode`, `hashGateOn`, `items_auto_open`, `importOrders`, `purchase_settings.hash_auto` | INV-34, INV-35 |
| Hashavshevet query (reports, balances) | finance → plant (reads) | `hash-query.ps1` (SYSTEM, `db_datareader`) | `nhs_` + pairing | owner approval of pairing | INV-36 |
| Old system (GoldPlms) sync | old → plant | `/api/legacy-sync` | `nls_` | `legacy_sync.mode` | INV-40 |
| Mail (Gmail gate, 365 Graph) | mail → plant | cron mail-pull | encrypted secret | mailbox status | INV-50 |
| Driver app | phone ↔ plant | `/api/driver` | `ndr_` device | device not revoked | INV-39 |
| Logistics bot | bot ↔ plant | `/api/bot` | `gfl_` + scopes | `logixOn`, scopes | INV-38 |
| Supplier printer connector | supplier PC ↔ plant | supplier connector exe | enroll code + `npa_` | `partner_id` | INV-30 |

## 2. Framework (target)

- Each connector is a `plant_connectors` row with `adapter`, `grant_scopes` approved by the owner, `state`, `secret_ref` (never the secret), and its own audit.
- Workers read `module_outbox`; per connector: max in-flight (backpressure), exponential backoff, dead-letter after N attempts with an owner task.
- Health is a bounded enum to the control plane (`connected | error | paused | none`).

## 3. Financial export flow (target, for new adapters)

```mermaid
sequenceDiagram
  participant U as Authorized plant user
  participant App as Plant app
  participant OB as module_outbox
  participant W as Connector worker
  participant F as Finance system
  App->>App: build preview (adapter.preview) → payload + payloadHash
  U->>App: approve {payloadHash}
  App->>OB: insert export.requested (dedupKey stable, payloadHash, approvalId) — same tx as approval audit
  W->>OB: claim pending (skip locked)
  W->>F: adapter.export(payload, dedupKey)
  alt sent
    W->>OB: status sent
  else ambiguous (timeout)
    W->>OB: status ambiguous
    W->>F: adapter.reconcile(dedupKey)
    F-->>W: found → sent / absent → retry same dedupKey / unknown → owner task, no resend
  end
```

Rules:
1. `dedupKey = plantId:connectorId:documentType:sourceDocumentId:payloadVersion`. Unique in `module_outbox`. A retry never makes a new key.
2. A payload changed after approval → `payload_changed_since_approval`, new approval needed.
3. **Nothing implicit:** module enable/disable, entitlement changes, trial start/end, wizard steps, restore and upgrades never enqueue `export.requested`.
4. The wizard's "accounting" step calls only `check` and `preview`.

## 4. Hashavshevet in the framework (later, read-only first)

1. Register `hashavshevet@legacy` as a **status-only** adapter: `check` reads `hash_sync.last_seen`, `last_error`, `mode`; no write path.
2. Keep every existing gate and file flow as is. The existing dedup of delivery notes (`deliveries.hash_status`, `hash_batch`) stays the authority.
3. Any move of the Hashavshevet write path into the outbox is a separate, the owner-approved project with its own tests and dry-run (outside GF-PLAT-001).

## 5. Observed risk


## 6. New customers' finance systems (the owner, 24.11, D-2)

the owner: "לא בטוח שיש חשבשבת … תצטרך לקבל קובץ קליטה לדוגמא ולפעול לפיו".

- A new factory may not use Hashavshevet. The platform never assumes a finance system.
- **Connector onboarding step** (follow-up workflow after activation, not part of the 30-minute journey):
  1. the customer uploads a **sample import file** from their own finance system;
  2. the adapter maps GOLD FLOW documents to that file format;
  3. a **preview** export is produced in that format and compared with the sample, field by field;
  4. the customer approves the mapping;
  5. only after that can a real export be approved (§3 rules: approved payload hash + stable dedup key).
- The sample file is customer data. It stays in the plant plane, under the plant's Blob prefix, and is never sent to the control plane or to any AI service.
- Adapters for formats seen in more than one customer become catalog adapters (`connector_definitions`). Hashavshevet (`hashavshevet@legacy`) is one of them.
