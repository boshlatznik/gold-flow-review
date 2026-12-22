# ADR-007 — Edge agent and printing

**Status:** Proposed · **Baseline:** `22cb0c9`

## Context

The existing print agent (`public/print-agent/netiv-print-agent.ps1` 1.6.1) already is an outbound-only, key-authenticated edge agent with a job queue (`print_jobs`), atomic claim (`for update skip locked`), a freshness rule (`JOB_FRESH_MIN = 15`) and a no-resend rule for ambiguous results (INV-24–30). It also scans its /24 for TCP 9100 every 10 minutes and self-updates without signature checks (INV-27, INV-29).

## Decision

1. **Existing printing is the compatibility baseline.** Its protocol, tables and rules are kept. The platform adds around it; Stage E builds the new agent beside it in an isolated lab.
2. **Enrollment:** an agent is enrolled to exactly one plant by a code shown on the agent and claimed in the plant app by an authorized user (the pattern of `connector_enrollments`, INV-30). The resulting identity is installation-scoped (ADR-002).
3. **Transport:** outbound only (HTTPS long-poll as today; optional WebSocket later). No inbound port on the plant LAN.
4. **Discovery:** **local and operator-initiated.** A plant user starts a discovery run from מדפסות וחיבורים; the agent shows a local consent prompt (or requires the run to be started on the agent's own tray UI); the run has a scope (spooler only, or spooler + chosen subnet + chosen protocols: mDNS/Bonjour, IPP, TCP 9100, SNMP read-only optional), a time limit and a result list. No periodic scan, no cloud-triggered scan without that run (CONFLICT-09 for the current periodic scan).
5. **Untrusted printer data:** names, models, IPP attributes, HTML titles and SNMP strings are data: length-capped, character-whitelisted, never executed, never used in a shell command or file path, rendered escaped. The agent never sends credentials to a discovered device.
6. **Spool reconciliation:** a job whose result is unknown (agent lost after submit) is **reconciled before any retry**: ask the spooler for the job by the agent's job id; if found printed → done; if not found and the job had not left the agent → retry with the same idempotency key; otherwise → `unknown` (no resend, operator decides). This generalizes today's "לא ידוע אם הודפס".
7. **Updates:** signed packages (code signing key held by the vendor, separate from TLS), staged per plant (ring 0 lab → ring 1 pilot → all), **explicit approval per plant** before an agent updates, rollback to the previous signed version. Any change to the existing agents is an agent change under AGENTS.md (the owner's yes).
8. **Least privilege:** runs as a normal user (workstation) or a dedicated service account (server spool); no admin rights after install; no unattended remote administration.

## Consequences

- No change to today's agents until Stage E, and then only with the owner's approval.
- The control plane sees only agent metadata (id, version, online, printer count), never addresses or payloads.

## Evidence required

AT-06 (discovery opt-in; malicious printer data inert), AT-09 (agent isolation; update approval), print dedup test (AT-07 print half).
