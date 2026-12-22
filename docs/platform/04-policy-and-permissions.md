# 04 — Policy layers and permission matrices

Layers and precedence: ADR-003. Contract shapes: 07-contracts-api-events.md §3.

## 1. Decision flow

```mermaid
flowchart TD
  A[Request or job] --> S{Scope resolved?\nsession→membership or service identity}
  S -- no --> E401[401 unauthenticated / 403 scope_mismatch]
  S -- yes --> L4{L4 rollout on for plant + op?}
  L4 -- no --> LEG[Legacy path only\nlegacy checks authoritative]
  L4 -- yes --> L2{L2 entitlement\nlease valid/grace?}
  L2 -- expired --> CLS{op class}
  CLS -- read_archival / completion listed --> L1
  CLS -- other --> E402[403 entitlement_expired]
  L2 -- ok --> L3{L3 installation state allows op?}
  L3 -- no --> E409[409 module_not_ready / 403 module_suspended]
  L3 -- yes --> L1{L1 role / grant / partner scope}
  L1 -- no --> E403[403 forbidden_role]
  L1 -- yes --> L5{L5 configuration valid?}
  L5 -- no --> E422[422 config_invalid]
  L5 -- yes --> AND{legacy checks also allow?}
  AND -- yes --> OK[allow]
  AND -- no --> E403L[legacy error message as today]
```

In shadow mode the right half runs, logs the decision and the legacy result, and the legacy result is returned. **Amended 24.11:** the legacy result is computed first by today's checks and passed in as data; completion actions need a resource proof from the handler's transaction (19-policy-enforcement-protocol.md).

## 2. Operation classes

| Class | Meaning | Example |
|---|---|---|
| `read` | current operational read | open a job card |
| `read_archival` | historical/legal read | delivery note PDF, POD, audit, movements |
| `write_new` | starts new work | open PO, new truck plan, new print job |
| `write_completion` | finishes work started before suspension (listed per module) | sign a delivery already on the truck |
| `admin` | configuration, setup, roles | stage printers, module setup |
| `background` | scheduled or queued work | nightly snapshot, mail pull, Hashavshevet queue |

## 3. Factory app — role × module × class

Roles from `src/lib/mes/rules/roles.ts`. `owner` passes every role check (as today). ✓ = allowed (subject to L2/L3), R = read only, — = no, G = only with the module grant.

| Module · class | owner | admin | production | prepress | sales | print | operator (worker) | partner (supplier) |
|---|---|---|---|---|---|---|---|---|
| core · read | ✓ | ✓ | ✓ | ✓ | own customers | ✓ | floor screens | its jobs only |
| core · write_new | ✓ | orders, release | open/release, floor | open jobs, dies | quotes | inks | station actions | station on its machines |
| printing · admin | ✓ | — | — | stage/machine printer | — | — | — | — |
| dispatch · write_new | ✓ | ✓ | ✓ | — | — | — | scan (ship machine) | — |
| dispatch · write_completion | ✓ | ✓ | ✓ | — | — | — | driver app (device) | supplier-sign own notes |
| purchasing · write_new | ✓ | per purchasing rules | per purchasing rules | — | — | — | G `purchasing.receive` | G `purchasing.receive` |
| meals · admin | ✓ | ✓ | — | — | — | — | order from station | — |
| connector_hashavshevet · admin | ✓ | — | — | — | — | — | — | — |
| /hash reports · read | ✓ | ✓ | — | — | ✓ | — | sales agent flag | — |
| backup · admin | ✓ | — | — | — | — | — | — | — |
| **platform: modules & setup · admin** | ✓ | — | — | — | — | — | — | — |
| **platform: support access approve** | ✓ | — | — | — | — | — | — | — |
| **platform: agent enrollment** | ✓ | — | — | — | — | — | — | — |
| **platform: connector grant** | ✓ | — | — | — | — | — | — | — |

The non-bold rows describe today's behavior (from `roles.ts`, `MANAGE_TABS`, `PARTNER_SCREENS`); the platform does not change them. Bold rows are new platform actions, owner-only by default, matching today's "setup is the owner's" rule (SKILL.md §8). Detailed per-function role checks stay in code; this table is the summary for review, not a replacement (UNKNOWN-12: generate it from code in Stage B).

## 4. Vendor portal — vendor role × capability

| Capability | vendor_admin | vendor_support | vendor_billing | vendor_readonly |
|---|---|---|---|---|
| Tenants & plants directory (ids, names, hosting, versions) | ✓ | R | R | R |
| Create tenant / plant (provisioning job) | ✓ (dry-run until approved) | — | — | — |
| Catalog, plans, editions | ✓ | R | R | R |
| Subscriptions, trials, grace | ✓ | R | ✓ | R |
| Issue / revoke entitlement snapshot | ✓ (dual approval for revoke) | — | — | — |
| Installation & provisioning jobs | ✓ | R | — | R |
| Agents & printers inventory (metadata) | R | R | — | R |
| Connector status (health enum) | R | R | — | R |
| Request support access | ✓ | ✓ | — | — |
| Use support access (inside plant app) | only after plant approval | only after plant approval | — | — |
| Audit & incidents | R | R | R (billing) | R |
| Backup/restore status (bounded) | R | R | — | R |
| Metering & reports | ✓ | R | ✓ | R |

No vendor role can read plant deliveries, POD, customers or financial documents through the control plane (ADR-001).

## 5. Service identities × allowed operations

| Identity | Today | Plant from | Allowed classes | Never |
|---|---|---|---|---|
| print agent `npa_` | INV-26 | key row | jobs/result/hello/backup report | read business data |
| supplier connector | INV-30 | key row + `partner_id` | its printers' jobs | other suppliers' jobs |
| Hashavshevet `nhs_` | INV-34 | key row | its plant's notes/files/report | change mode |
| logistics bot `gfl_` | INV-38 | key row + `scopes` | per scope | money fields |
| driver device `ndr_` | INV-39 | device row | its vehicle's day | other devices' plans |
| control-plane puller (new) | — | deployment config | fetch snapshot, push health | any plant table except platform tables |
