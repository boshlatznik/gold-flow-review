# 12 — Backup, restore, upgrade and rollback

Decision: ADR-011. Baseline: INV-31 … INV-33.

## 1. Per topology

| Topology | Backup | Restore | Who may restore | Evidence |
|---|---|---|---|---|
| T0 legacy | as today: nightly whole-DB `pg_dump` + all Blob files (`backup.yml`), 5 days in GitHub, 14 days on GOLD-SERVER | as today: new Neon branch (`restore.yml`), manual switch in Neon | today: owner of any plant with the restore password (CONFLICT-07) | `backup.test.ts` (static) |
| T1 dedicated | per deployment: DB dump + that plant's files, encrypted, retention per plan; optional off-site copy per plant | new DB/branch for that plant only; verify; switch only with approval | plant owner (request) + vendor ops (execute) | restore drill per deployment |
| T2 shared | physical backup of the shared DB + logical per-plant export | one plant into an empty/alternate datastore; physical restore by vendor ops with dual approval | vendor ops | per-plant logical restore test |

## 2. Restore drill (new, synthetic in CI)

1. Build a synthetic plant (fixtures only) in PGlite or a throwaway Postgres.
2. Dump it (`pg_dump -Fc` in CI, or logical export for T2).
3. Restore into an empty database; run the migrator to HEAD.
4. Check invariants: per-table row counts equal the source; a known synthetic order and its delivery note read back; every `blob:` ref resolves in the restored file set; `_migrations` complete.
5. Record the result (job summary). Fail the job on any mismatch.

On real data the drill runs only as an owner-approved operation (the owner), never automatically.

## 3. Plant restore to alternate hosting


## 4. Upgrade and rollback

| Change | Forward | Rollback |
|---|---|---|
| App code | deploy new build with flags off; enable per plant | previous build (Vercel redeploy); flags off first |
| Additive migration | migrator, backup first (`migrate.yml`) | leave in place unused; no down-migration on production |
| Module version | preflight (DAG, versions, readiness) → migrations → health checks → flip `module_version` | previous code path via flag; new tables unused |
| Entitlement | newer snapshot revision | newer revision with the previous content |
| Edge agent (Stage E) | signed package, ring 0 → 1 → all, approval per plant | previous signed version |
| Topology move | preview → export/import → verify → switch | switch back; source untouched |

## 5. Compatibility matrix (to maintain from Stage B)

| App version | Min schema | Manifest schema | Snapshot schema | Agent protocol | Notes |
|---|---|---|---|---|---|
| baseline `22cb0c9` | 0297 | n/a | n/a | print agent 1.6.1 / connector 1.1.3 / hash-query 1.15.0 | today |
| Stage B | baseline | `module-manifest/v1` | n/a | unchanged | resolver off |
| Stage D | + platform tables | v1 | `entitlement-snapshot/v1` | unchanged | shadow then enforce per plant |
| Stage E | + agent tables | v1 | v1 | new agent v2 beside v1 | lab only |
