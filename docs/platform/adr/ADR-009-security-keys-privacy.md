# ADR-009 — Security, keys, secrets and privacy

**Status:** Proposed · **Baseline:** `22cb0c9`

## Context

- Keys today: `npa_`, `nhs_`, `gfl_`, `ndr_`, `gfi_`, `gfm_`, `nls_` bearer tokens, 48 hex, stored as unsalted SHA-256 (INV-26). High entropy makes unsalted hashing acceptable for lookup.
- Mailbox secrets stored encrypted (`mailboxes.secret_enc`). Restore password scrypt (INV-32).
- Error reporting scrubs PII (INV-47). Cross-site requests refused (INV-01).

## Decision

1. **Key custody:**
   - Entitlement signing keys: control plane only, in a managed KMS/HSM; plants hold public keys by `kid`; rotation by publishing a new `kid` before use, old `kid` accepted until its last snapshot expires; revocation list in every snapshot pull.
   - Agent update signing key: separate from entitlement keys and from TLS.
   - Per-plant secrets (connector credentials, mailbox tokens): in the plant plane only, encrypted at rest with a per-deployment key (Topology 1) or per-plant data key (Topology 2). Never sent to the control plane.
2. **Service identities** are scoped to one plant and one installation; stored as hashes; shown once; revocable; rotation supported without downtime (two active keys during rotation).
3. **Replay protection** for agent and control API calls: TLS everywhere; agent requests carry a timestamp and nonce signed with the agent key (Stage E); idempotency keys on every write; monotonic revisions on snapshots.
4. **mTLS or scoped client certificates** for edge agents in Stage E (UNKNOWN-06: whether the Vercel edge supports client-cert auth or a separate ingress is needed).
5. **Support access** per ADR-001 §5: plant-approved, scoped, expiring, audited; no standing vendor access.
6. **Audit:** `platform_audit` (append-only, plant side) for module state changes, entitlement applies/rejections, support grants, connector grants, agent enrollments and updates. Control-plane audit for vendor actions.
7. **Privacy:** Israeli Privacy Protection Law and Regulations (Data Security) 2017, and GDPR where a plant or trial buyer is in the EU, are **assessed** before the first external customer (UNKNOWN-07, owner the owner with counsel). Data map: personal data stays in the plant plane; the control plane holds tenant contacts and billing data only. Retention and export/delete per plant are documented in the plan; trial deletion today is the only automatic deletion (CONFLICT-08).
8. **No secrets** in code, commits, PR text, chat, fixtures or docs (CLAUDE.md). Synthetic fixtures only.

## Evidence required

Wrong-scope and replay tests (AT-02 family), key rotation test, support grant expiry test, secret-scan of the repository in CI (UNKNOWN-08: whether to add one).
