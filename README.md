# GOLD FLOW: review snapshot

GOLD FLOW is a manufacturing execution system (MES) for a print and packaging plant: customer order intake (mail, PDF and AI reading), work orders and combinations, shop-floor stations, pallets and labels, delivery notes, attendance, a driver app, and an on-site Windows server ("GOLD FLOW Server") that runs the local roles (printing, accounting-system bridge, backups, attendance kiosk).

This is a one-commit copy of a private repository, made for an outside code and architecture review. It has no git history, and it is not the copy that is deployed.

## Where to start

- Architecture: [`docs/platform/02-current-architecture.md`](docs/platform/02-current-architecture.md), [`03-modules-and-dependencies.md`](docs/platform/03-modules-and-dependencies.md), the [decision records](docs/platform/adr), and the [December 2026 architecture audit](docs/audit/architecture-2026-12.md).
- Web app (TanStack Start + Postgres): `src/`, schema in `migrations/`, tests in `_test/`.
- On-site server software: `gold-flow-server/`, spec in [`docs/specs/gold-flow-server.md`](docs/specs/gold-flow-server.md).
- CI: `docs/ci/github/workflows/` (moved out of `.github/` so nothing runs from this copy).

## What differs from the private repository

- **Removed:** production data queries, one-off data-fix migrations, QA and security reports, the risk register, operations runbooks, screenshots and guides, sample order files, signature images, compiled programs, and agent instruction files.
- **Replaced with invented values:** phone numbers, e-mail addresses, company and personal ID numbers, WhatsApp group ids, plant network addresses, and the names of staff, customers and suppliers (for example `custa`, `לקוח א`). One preview credential is now `REPLACE_WITH_PREVIEW_CLIENT_SECRET`.
- Migration numbers therefore have gaps, some links in the docs lead to removed files, and tests that depend on the removed files or exact values fail here. `npm run typecheck` passes.
