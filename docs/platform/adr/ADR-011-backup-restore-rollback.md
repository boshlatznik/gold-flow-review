# ADR-011 — Backup, restore and rollback

**Status:** Proposed · **Baseline:** `22cb0c9`

## Context

Nightly whole-DB `pg_dump` + all plants' Blob files (`backup.yml`), restore into a new Neon branch (`restore.yml`), off-site copy on GOLD-SERVER (INV-31–33). Tests are static (workflow shape) plus `wipe-public.sql` on PGlite; no test restores a real dump and checks data. An owner of any plant can request a restore of the whole DB into a branch (CONFLICT-07).

## Decision

1. **Topology 0:** keep the current backup and restore unchanged.
2. **Topology 1:** one backup set per datastore (DB dump + that plant's files), encrypted with the deployment's key, retention per plan, off-site copy optional per plant. Restore = new branch/database for that plant only; never into another plant's datastore.
3. **Topology 2:** logical per-plant export (all rows `where plant_id = $p` + files under its prefix) in addition to the physical backup; restore of one plant into an empty or alternate datastore; physical restore only by vendor operations with dual approval.
4. **Restore drill:** an automated job restores the latest backup into a throwaway database, runs migrations to HEAD, and checks synthetic invariants (row counts per table equal the source snapshot, a known synthetic order readable, files referenced exist). Evidence stored per run. Runs on synthetic data in CI; on real data only as an owner-approved operation.
5. **Plant restore to alternate hosting** (e.g. Topology 0 → 1 for a pilot copy): export → import → verify counts → switch DNS/route only with approval; the source stays read-only until verified.
6. **Rollback per change type:**
   - code: redeploy previous build (Vercel), flags off first;
   - additive migration: leave in place (unused) — no down-migration on production;
   - entitlement: issue the previous snapshot content as a newer revision;
   - agent: previous signed version (ADR-007);
   - module install: `suspended`, data kept.

## Evidence required

AT-08 (synthetic restore, compatibility and rollback), backup isolation test in Topology 1 (plant A's backup contains no row of plant B).
