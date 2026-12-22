# 10 — Edge agent and printing plan

**Refresh 01.12.2026 (main `5f4c86c0`):** a second plant-side program now exists: the universal plant host in `public/gold-host/` (the owner 30.11: one program on the plant server for backups, WhatsApp, the photo/data store and cache). Stage 1 has one module, the WhatsApp standby for the meals relay; it runs each module of its profile in its own node process and updates its own folder from the site. The print agent, the Hashavshevet agents, backup and monitor are later host stages (each agent change needs the owner's own yes). For this plan the host is the natural carrier of the edge agent in Stage E, so Stage E should extend `host.mjs` `MODULES`/`PROFILES` instead of adding a third installer. Nothing in this PR changes it.

Decision: ADR-007. Baseline: the existing print agent (INV-24 … INV-30). **No change to any installed agent in Stages A–D.** Stage E works in an isolated lab; any change to `public/print-agent/**`, `public/hashavshevet/**` or the supplier connector is an agent change that needs the owner's own yes (AGENTS.md), in a separate commit, flagged in the PR.

## 1. What exists and is kept

| Capability | Today | Kept as |
|---|---|---|
| Outbound-only polling | `hello` 60 s, `jobs` with `AGENT_WAIT` busy 2 / work 10 / idle 330 s | transport v0 |
| Atomic claim | `for update skip locked` in `nextJob` | queue contract |
| Freshness | `JOB_FRESH_MIN = 15`; old queued → failed "לא הודפס בזמן"; stuck → failed "לא ידוע אם הודפס" (never re-sent); fresh stuck → requeue on hello | spool reconciliation baseline |
| Keep / expiry | `print_jobs.keep`, `not_before`, `expires_at` (fax) | job options |
| Backup agent | `print_agents.backup`, takes over when the main is offline | HA pattern |
| Supplier printers | enroll code → claim → `partner_id` scoping | enrollment pattern |
| Printer mapping | machine → stage → plant default, per kind (`machine_printers`, `station_printers`) | mapping model |
| Wake fast path | `PRINT_FAST_PATH=1`, runtime cache `gold-pa` | optional |

## 2. Gaps to close (Stage E)

| Gap | Today | Target | Risk id |
|---|---|---|---|
| Workstation vs server spool | one script per Windows user (scheduled task at logon) | two install profiles: workstation (user) and print server (service account, no admin after install) | — |
| Offline buffering | jobs wait in the cloud queue up to 15 min | unchanged for cloud-origin jobs; local buffer only for agent-origin events (status), bounded | — |
| Template versioning | page raster built in the browser (`lib/mes/page-raster.ts`) | template id + version on each job; agent prints only the payload (no template logic on the agent) | — |

## 3. Enrollment flow (target)

```mermaid
sequenceDiagram
  participant Op as Plant operator (at the PC)
  participant Ag as Edge agent (installer)
  participant App as Plant app
  participant Ow as Plant owner (browser)
  Op->>Ag: run signed installer (local consent, no admin after install)
  Ag->>App: POST enroll (no secret) → receives 8-char code + pending key
  Ag-->>Op: shows code on screen
  Ow->>App: מדפסות וחיבורים → "חיבור סוכן" → types code
  App->>App: claim: code single-use, expires 72 h (today: CONNECTOR_CODE_HOURS), bind to plant
  App-->>Ag: next poll: identity active for this plant
  App->>App: platform_audit agent.enrolled
```

## 4. Discovery run (target)

1. Owner presses "חיפוש מדפסות" and picks a scope: Windows spooler only (default), or + LAN with chosen protocols (IPP, mDNS/Bonjour, TCP 9100; SNMP read-only only if ticked) and a subnet the agent's own interface belongs to.
2. The agent shows a local prompt ("GOLD FLOW מבקש לחפש מדפסות ברשת הזו למשך 2 דקות. לאשר?"). No answer in 5 min → run cancelled.
3. The agent probes, sanitizes each field, returns a list. Results stay in the plant DB (`print_agents.discovered` today). The control plane receives only `found: N`.
4. Nothing is added automatically (as today since 0025). The owner selects, names and maps printers; a test print confirms.

## 5. Spool reconciliation (generalizing today's rule)

| Agent result | Action |
|---|---|
| `done` | job `done` |
| `failed` with spooler error before submit | retry allowed (same job id) while fresh |
| no result, agent back online, spooler has job id | ask spooler: printed → `done`; queued → wait; absent → `unknown` |
| no result, job older than `JOB_FRESH_MIN` | `failed` "לא ידוע אם הודפס" — no resend (today's rule) |
| operator reprint | new job with a new id, marked "העתק" where the document type requires (delivery note copies, today's behavior) |

## 6. Isolation and least privilege

- An agent identity is bound to one plant (and optionally one partner). It can claim only jobs of its plant whose target is in its own discovered list (today's rule for `win:` targets).
- No inbound ports, no remote shell, no file access outside its folder, no unattended remote administration.
- Tests to add: agent of plant A cannot claim, see or report plant B jobs (today only supplier-vs-supplier is tested, `remote-printer.test.ts`); malicious printer strings are inert (AT-06); update without approval refused (AT-09).

## 7. Plant internet outage (the owner, 25.11, D-9)

- **Recommended:** a router with cellular failover at each plant, so the agent's PC stays online. This is part of the plant setup checklist (operations, no code).
- **Without failover:** printing pauses. Today's rule stays: a job older than `JOB_FRESH_MIN` (15 min) fails with "לא הודפס בזמן" and is never printed late, so the operator reprints it after reconnection. Phones on cellular keep every screen working meanwhile (D-3).
