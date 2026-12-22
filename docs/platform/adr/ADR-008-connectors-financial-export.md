# ADR-008 — Connector framework and financial export

**Status:** Proposed · **Baseline:** `22cb0c9`

## Context

The Hashavshevet integration (INV-34–36) has its own agents, tokens, modes (`hash_sync.mode` off/dry/live, default dry), guard mode, and feature gates (`hashGateOn`, `items_auto_open`, `importOrders`, `purchase_settings.hash_auto`). It is out of scope for GF-PLAT-001 and must not change.

## Decision

1. **Adapter contract** `connect / discover / check / preview / import / export / reconcile` (07-contracts-api-events.md §8). Each adapter has an id and version (`hashavshevet@legacy`, later `<erp>@1`).
2. **Explicit customer grant:** a connector is enabled per plant by a plant owner, with the data categories it may read or write listed; the grant is audited.
3. **Financial export rule:** a financially impactful write happens only when
   - an authorized plant user approved **the previewed payload** (hash of the exact payload stored with the approval), and
   - the export carries a **stable deduplication key** (`plantId + connector + documentType + sourceDocumentId + payloadVersion`) that the outbox and the adapter both honor, and
   - the connector's own mode allows writes (for Hashavshevet: `live`).
   A retry reuses the same key; an ambiguous result is reconciled (`reconcile`) before any re-send.
4. **No implicit triggers.** Enabling a module, an entitlement change, a trial start or expiry, a setup wizard step or a restore never starts, retries or cancels a financial export. The wizard's "accounting preview" step is read-only.
5. **Hashavshevet stays untouched.** It is wrapped later as `hashavshevet@legacy` with a read-only status adapter (health from `hash_sync.last_seen/last_error`). Any change to its write path is outside this framework's first phases and needs the owner.
6. Outbox (`module_outbox`), retries with backoff, backpressure (max in-flight per connector), audit of every attempt.

## Consequences

- The platform can show connector health without touching the finance write path.
- New ERP adapters follow one contract and one approval model.

## Evidence required

AT-07 (export not duplicated after retry; not triggered by enabling a module), approval-hash test (a payload changed after approval is refused).

## Observed risk outside scope

