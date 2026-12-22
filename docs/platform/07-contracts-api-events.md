# 07 — Versioned contracts: manifest, installation, policy, entitlement, events, APIs

All contracts are **v1 drafts** for review. Versioning rule: additive fields keep `v1`; a removed or re-typed field is `v2`, and both are accepted during a stated overlap. Every document carries `schema: "<name>/v1"`. **No route below is created by this PR** (#158 §5: "do not create these routes just because they appear here").

## 1. `ModuleManifest` v1

```ts
type SemVer = string;                       // "1.4.0"
type ModuleId = string;                     // [a-z][a-z0-9_]* ; no "." (dots are rollout switches)

interface ModuleManifest {
  schema: "module-manifest/v1";
  id: ModuleId;                             // "purchasing"
  version: SemVer;
  title: { he: string; en: string; th?: string; hi?: string };
  sellable: boolean;                        // false for core
  requiredModules: { id: ModuleId; range: string }[];   // ">=1.0.0 <2"
  optionalModules: { id: ModuleId; range: string; degrades: string }[]; // degrades = i18n key
  permissions: {                            // what the module adds to L1
    grants: { id: string; label: string; screens: string[] }[];   // today's ModuleGrant
    actions: { id: string; class: OpClass; roles: ManagerRole[] | "worker" | "partner" }[];
  };
  routes: string[];                         // screen prefixes, today's `screens`
  nav: { tab?: string; group: "floor" | "office" | "manage"; order: number; icon: string }[];
  setupWizard: { steps: SetupStepDef[] } | null;
  db: { namespace: string; migrations: string[]; minCoreSchema: number };  // "purchase_"
  requiredConnectors: { type: string; optional: boolean }[];             // "hashavshevet"
  events: { emits: string[]; consumes: string[] };
  healthChecks: { id: string; kind: "sql" | "agent" | "connector"; severity: "info" | "warn" | "block" }[];
  disablePolicy: {
    onDisable: "suspend";                   // only value in v1: never delete
    completionActions: string[];            // action ids allowed while suspended (03 §5)
    onDependencyDisabled: "suspend_dependent" | "block";
    archivalReads: string[];                // action ids allowed for read_archival
  };
}

interface SetupStepDef {
  id: string;                               // "connect_hashavshevet"
  title: { he: string; en: string };
  kind: "form" | "check" | "connector_test" | "import_preview" | "import_apply" | "demo_data" | "agent_link" | "confirm";
  required: boolean;
  idempotent: true;                         // v1 requires every step to be idempotent
  compensation: string | null;              // action id that undoes the step
  dependsOn: string[];                      // step ids
}

type OpClass = "read" | "read_archival" | "write_new" | "write_completion" | "admin" | "background";
type ManagerRole = "owner" | "sales" | "print" | "production" | "admin" | "prepress";
```

Mapping from today's `ModuleDef` (`src/modules/registry.ts`): `id→id`, `name→title`, `screens→routes`, `tabs→nav[].tab`, `grants→permissions.grants`, `needs`→ split into `requiredModules` / `requiredConnectors` (reviewed per module, UNKNOWN-10), `description` → catalog text.

## 2. Installation and setup state

```ts
type InstallState = "unavailable" | "eligible" | "trial" | "entitled" | "provisioning"
                  | "configuring" | "ready" | "active" | "suspended" | "archived";

interface ModuleInstallation {
  schema: "module-installation/v1";
  plantId: string; moduleId: ModuleId;
  state: InstallState; stateReason: string;     // code, e.g. "owner_disabled", "lease_expired", "dependency_suspended"
  moduleVersion: SemVer; schemaVersion: number;
  version: number;                              // optimistic concurrency
  effective: { canWriteNew: boolean; canBackground: boolean; canReadArchival: boolean; completionActions: string[] };
  changedAt: string; changedBy: string;
}

interface SetupRun {
  schema: "setup-run/v1";
  id: string; plantId: string; moduleId: ModuleId;
  idempotencyKey: string;
  status: "running" | "waiting_input" | "failed" | "succeeded" | "cancelled";
  steps: { id: string; status: "pending" | "running" | "done" | "failed" | "skipped" | "compensated"; attempt: number; error?: ErrorBody }[];
  version: number;
}
```

## 3. Policy input / decision (amended 24.11 — see [19-policy-enforcement-protocol.md](19-policy-enforcement-protocol.md))

```ts
interface PlatformPolicyInput {
  schema: "policy-input/v2";
  scope: { kind: "membership"; userId: string; plantId: string } | { kind: "service"; identityId: string; plantId: string };
  operation: { id: string; moduleId: ModuleId; class: OpClass };
  actor: { role: "manager" | "operator"; roles: ManagerRole[]; grants: string[]; partnerId: string; salesAgent: boolean };
  installation: { state: InstallState; version: number; suspendedAt: string | null } | null;
  lease: { status: "valid" | "grace" | "expired" | "quarantined" | "none"; revision: number; expiredAt: string | null;
           module?: { state: "entitled" | "trial"; edition: string } };
  rollout: { switchOn: boolean };
  config: { valid: boolean; problems: string[] };
  completion: { actionId: string; eligible: boolean } | null;   // computed by completionEligible() from the handler's ResourceProof
  now: string;                                                   // lease clock (20 §2)
}

interface PlatformDecision {
  schema: "policy-decision/v2";
  allow: boolean;
  layer: "scope" | "rollout" | "entitlement" | "installation" | "authorization" | "configuration" | null; // first denying layer
  code: ErrorCode | null;
  completionAction: boolean;                    // allowed only as a listed completion action
  reasons: string[];                            // i18n keys
}

interface LegacyDecision { allow: boolean; code: string | null; message: string | null }   // trusted, computed by today's checks
interface FinalDecision {
  allow: boolean; source: "legacy" | "platform" | "both"; mode: "off" | "shadow" | "enforce";
  legacy: LegacyDecision; platform: PlatformDecision | null;
}
```

`decidePlatform(input)` and `combine({legacy, platform, mode})` are **pure** (Stage B). The legacy decision is computed outside by today's checks and passed in as data; v1's `legacyAllow` field is removed. Completion eligibility is proven by the transactional handler from the resource row (19 §2–3), never from the operation id.

## 4. Entitlement snapshot

```ts
interface EntitlementSnapshot {
  schema: "entitlement-snapshot/v1";
  kid: string; alg: "Ed25519";
  body: {
    tenantId: string; plantId: string; deploymentId: string;
    revision: number; prevRevision: number;
    issuedAt: string; notBefore: string; expiresAt: string; graceUntil: string;  // control-plane clock
    modules: { id: ModuleId; state: "entitled" | "trial"; edition: string; limits: Record<string, number>; completionActions: string[] }[];
    revokedKids: string[];
    nonce: string;
  };
  signature: string;                            // over canonical JSON of body
}
```

Example (synthetic):

```json
{
  "schema": "entitlement-snapshot/v1", "kid": "kid-2026-11-a", "alg": "Ed25519",
  "body": {
    "tenantId": "tnt_demo_1", "plantId": "plt_demo_a", "deploymentId": "dep_demo_a1",
    "revision": 7, "prevRevision": 6,
    "issuedAt": "2026-12-01T06:00:00Z", "notBefore": "2026-12-01T06:00:00Z",
    "expiresAt": "2027-01-01T00:00:00Z", "graceUntil": "2027-01-15T00:00:00Z",
    "modules": [
      { "id": "core", "state": "entitled", "edition": "standard", "limits": {}, "completionActions": [] },
      { "id": "purchasing", "state": "trial", "edition": "pro", "limits": { "users": 5 }, "completionActions": ["purchasing.receive_sent_po"] }
    ],
    "revokedKids": [], "nonce": "<random>"
  },
  "signature": "<redacted>"
}
```

## 5. Events (outbox, plant plane)

Envelope:

```ts
interface PlatformEvent<T> {
  schema: "platform-event/v1";
  id: string; type: string; plantId: string; at: string;
  dedupKey: string;            // stable for the logical event
  actor: { kind: "user" | "service" | "system" | "vendor_support"; id: string };
  data: T;
}
```

| Type | Data | Consumers |
|---|---|---|
| `module.state_changed` | `{moduleId, from, to, reason, version}` | sidebar cache, control mirror (enum only) |
| `module.setup_step` | `{runId, stepId, status, attempt}` | wizard UI |
| `entitlement.applied` / `entitlement.rejected` | `{revision, reason?}` | audit, control health |
| `agent.enrolled` / `agent.revoked` / `agent.heartbeat_missed` | `{agentId}` | printers screen, control mirror |
| `printer.discovery_completed` | `{agentId, runId, found: number}` | printers screen (results stay in plant) |
| `export.requested` / `export.sent` / `export.ambiguous` / `export.reconciled` | `{connectorId, documentType, sourceId, dedupKey, payloadHash}` | connector worker |
| `support.requested` / `support.approved` / `support.expired` | `{grantId, scope, expiresAt}` | audit, both planes |

## 6. Health report (plant → control), allowlisted

```ts
interface HealthReport {
  schema: "health-report/v1";
  plantId: string; deploymentId: string; at: string;
  appVersion: string; schemaVersion: number;
  lease: { revision: number; status: "valid" | "grace" | "expired" | "none" };
  modules: { id: ModuleId; state: InstallState; version: SemVer }[];
  agents: { online: number; offline: number; versions: string[] };
  printers: { count: number };
  connectors: { type: string; state: "connected" | "error" | "paused" | "none" }[];
  backup: { lastOkAgeHours: number | null };
  errorsBucket: "0" | "1-10" | "11-100" | ">100";   // count of server errors in 24 h
}
```

The control API **rejects any additional property** (JSON Schema `additionalProperties: false`). No names, addresses, free text or payloads.

## 7. HTTP APIs (sketches)

Common rules:
- **Auth:** control API = vendor session (audience `control`) or deployment credential (audience `control-deployment`, for snapshot pull and health). Plant API = plant session (membership scope) or service identity.
- **Idempotency:** every `POST`/`PUT`/`PATCH` requires `Idempotency-Key` (scoped per actor + plant + route, kept 24 h); a replay with the same key and same body returns the first result; same key different body → `422 idempotency_mismatch`.
- **Optimistic concurrency:** mutable resources return `version`; writes send `If-Match: <version>`; mismatch → `409 version_conflict` with the current resource.
- **Errors:** `{ "error": { "code": ErrorCode, "message_key": "i18n.key", "details": {…}, "request_id": "…" } }`.

```ts
type ErrorCode =
  | "unauthenticated" | "scope_mismatch" | "forbidden_role"
  | "entitlement_missing" | "entitlement_expired" | "module_not_ready" | "module_suspended"
  | "dependency_missing" | "dependents_active" | "version_conflict" | "idempotency_mismatch"
  | "config_invalid" | "rate_limited" | "snapshot_rejected" | "agent_revoked" | "export_requires_approval"
  | "payload_changed_since_approval" | "not_found" | "deployment_fenced" | "lease_quarantined";
```

### Control plane

| Method & path | Actor | Purpose | Notes / errors |
|---|---|---|---|
| `GET /control/v1/tenants?query=` | vendor_* | directory | paginated |
| `POST /control/v1/tenants` | vendor_admin | create tenant | idempotent |
| `GET /control/v1/plants/:plantId` | vendor_* | hosting, versions, lease, health enums | no operational data |
| `POST /control/v1/plants` | vendor_admin | register plant (creates provisioning job, `dry_run: true` default) | `409` if plant id exists |
| `GET /control/v1/module-catalog` | vendor_*, deployment | manifests + versions | cacheable, ETag |
| `GET/POST /control/v1/subscriptions` | vendor_admin, vendor_billing | plan, period, grace | payment webhooks write `subscription_events` with `dedup_key` |
| `POST /control/v1/provisioning` | vendor_admin | start job `{kind, plantId, dryRun}` | real (`dryRun:false`) needs `approved_by` (the owner) |
| `GET /control/v1/provisioning/:id` | vendor_* | steps, status | |
| `GET /control/v1/deployments/:id/snapshot?after=<rev>` | deployment | pull newest snapshot | `304` if none newer |
| `POST /control/v1/deployments/:id/health` | deployment | `HealthReport` | `422` on any extra field |
| `POST /control/v1/plants/:plantId/support-requests` | vendor_admin, vendor_support | request access | plant must approve |

Example — snapshot pull:

```http
GET /control/v1/deployments/dep_demo_a1/snapshot?after=6
Authorization: Bearer <deployment credential, redacted>
→ 200 { "schema": "entitlement-snapshot/v1", … "revision": 7 … }
→ 304 (no newer revision)
→ 403 { "error": { "code": "scope_mismatch" } }   // credential of another deployment
```

### Plant app

| Method & path | Actor | Purpose | Notes / errors |
|---|---|---|---|
| `GET /plant/v1/modules` | member | gallery: each module's `ModuleInstallation` + lease view + dependency status | the sidebar is computed from the same answer |
| `POST /plant/v1/modules/:id/install` | owner | `entitled|trial → provisioning` | `403 entitlement_missing`, `409 dependency_missing` |
| `POST /plant/v1/modules/:id/activate` | owner | `ready → active` | `409 module_not_ready` |
| `POST /plant/v1/modules/:id/disable` | owner | `active → suspended`; body `{dependents: {id: "suspend_dependent"}}`, returns impact preview when `?preview=1` | `409 dependents_active` |
| `GET /plant/v1/modules/:id/setup` | owner | current `SetupRun` | |
| `POST /plant/v1/modules/:id/setup` | owner | start or resume run (Idempotency-Key) | returns existing live run |
| `POST /plant/v1/modules/:id/setup/steps/:step` | owner | submit step input / retry | idempotent per step attempt |
| `POST /plant/v1/modules/:id/setup/cancel` | owner | run compensations | |
| `GET /plant/v1/agents` | owner, prepress (read) | enrolled agents, online, version | |
| `POST /plant/v1/agents/claim` | owner | claim enrollment code | single use, expiry |
| `POST /plant/v1/agents/:id/discovery` | owner | start operator-initiated discovery run `{scope, protocols, subnet?}` | agent must confirm locally |
| `GET /plant/v1/printers` | owner, prepress | printers + mapping | |
| `PUT /plant/v1/printers/:id` | owner | save mapping (`If-Match`) | |
| `GET /plant/v1/connectors` | owner | connector states | |
| `POST /plant/v1/connectors/:id/test` | owner | `check` | no writes |
| `POST /plant/v1/connectors/:id/exports/:exportId/approve` | authorized finance role | approve previewed payload `{payloadHash}` | `422 payload_changed_since_approval` |
| `POST /plant/v1/support/:grantId/approve` | owner | approve support access with expiry | |

These sketches will be implemented as TanStack server functions or `src/routes/api/**` handlers; the path names are for the contract, not a commitment to REST routes inside the plant app.

### Agent heartbeat and lease

- Agents keep today's `hello` cadence (60 s) and job wait rules (`AGENT_WAIT`). Online = seen within `agentOnlineInterval` (3 min day / 8 night), as today.
- The plant deployment pulls a snapshot every 15 min and on start; failure is retried with backoff; lease status is computed locally (ADR-005).

## 8. Connector adapter contract

```ts
interface ConnectorAdapter<Cfg, Doc> {
  id: string; version: string; financial: boolean;
  connect(cfg: Cfg, secretRef: string): Promise<{ ok: true } | { ok: false; code: string }>;
  discover(): Promise<{ entities: string[] }>;                     // read-only
  check(): Promise<{ state: "connected" | "error"; code?: string }>;
  preview(input: Doc[]): Promise<{ payload: unknown; payloadHash: string; lines: number }>;
  import(req: { since?: string; dedupKey: string }): Promise<{ imported: number }>;
  export(req: { payload: unknown; payloadHash: string; dedupKey: string; approvalId: string }): Promise<{ status: "sent" | "ambiguous" | "duplicate" }>;
  reconcile(req: { dedupKey: string }): Promise<{ status: "found" | "absent" | "unknown" }>;
}
```

`export` must refuse without `approvalId` whose stored `payloadHash` equals the request's; `duplicate` is a success for the caller.
