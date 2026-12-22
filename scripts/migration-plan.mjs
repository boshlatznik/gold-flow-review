// @ts-check
/**
 * Migration bookkeeping shared by the two appliers — `scripts/migrate.mjs`
 * (explicit CLI, `readdir`) and `src/lib/db.ts` (PGLite preview, `import.meta.glob`).
 *
 * Applied files are keyed by BASENAME, so the same file applies once no matter
 * which directory it is globbed from. That is what makes the auth schema safe to
 * copy from `migrations/auth/` into `migrations/` when an app turns sign-in on:
 * a database that already has `0001_auth.sql` will not re-run it.
 *
 * Neither applier descends into subdirectories, so `migrations/auth/*.sql` is
 * out of scope for both until it is copied up.
 */

/**
 * Why an explicitly invoked migrator must skip, or null when allowed by the
 * environment gate. This guard does NOT verify which database is targeted.
 * Vercel previews can expose a live DATABASE_URL; applying unmerged SQL there
 * would mutate production. MIGRATE_ON_PREVIEW=true is only for a separate
 * preview database. No VERCEL_ENV: a local manual invocation is allowed.
 * @param {{ VERCEL_ENV?: string, MIGRATE_ON_PREVIEW?: string }} env
 * @returns {string | null}
 */
export function migrationSkipReason(env) {
  const target = env.VERCEL_ENV;
  if (!target || target === "production" || env.MIGRATE_ON_PREVIEW === "true") return null;
  return `VERCEL_ENV=${target}: only production builds migrate (MIGRATE_ON_PREVIEW=true is for a separate database)`;
}

/**
 * The `_migrations` key for a migration path (or bare filename).
 * @param {string} path
 * @returns {string}
 */
export function migrationName(path) {
  return path.split("/").pop() ?? path;
}

/**
 * @param {string} path
 * @returns {boolean}
 */
export function isMigrationFile(path) {
  return path.endsWith(".sql");
}

/**
 * Migrations in `paths` that are not yet in `applied`, in apply order.
 * Non-`.sql` entries (a `readdir` also yields `migrations/auth/`) are dropped.
 * @param {Iterable<string>} paths
 * @param {Iterable<string>} applied
 * @returns {Array<{ name: string, path: string }>}
 */
export function pendingMigrations(paths, applied) {
  const done = new Set(applied);
  return [...paths]
    .filter(isMigrationFile)
    .map((path) => ({ name: migrationName(path), path }))
    .sort((a, b) => a.name.localeCompare(b.name))
    .filter(({ name }) => !done.has(name));
}

/**
 * What the build's read-only check says about the pending files (LOGIX step 0a, owner 19.11).
 * The build no longer migrates: on production a pending file fails the build, so a version that
 * needs a schema change cannot go live before the migrate workflow (.github/workflows/migrate.yml)
 * applied it. A local build only warns.
 * @param {string[]} pending names of the files not yet in `_migrations`
 * @param {{ VERCEL_ENV?: string }} env
 * @returns {{ ok: boolean, message: string }}
 */
export function checkVerdict(pending, env) {
  if (pending.length === 0) return { ok: true, message: "[migrate] check: up to date." };
  const list = pending.join(", ");
  if (env.VERCEL_ENV === "production") {
    return {
      ok: false,
      message: `[migrate] check: ${pending.length} migration(s) not applied yet: ${list}. The build does not migrate any more — run the "Migrate database" workflow (.github/workflows/migrate.yml) first, then redeploy.`,
    };
  }
  return { ok: true, message: `[migrate] check: warning, not applied yet: ${list}` };
}

/**
 * The migration target as host/database, never with the user or password.
 * @param {string} url
 * @returns {string}
 */
export function describeTarget(url) {
  try {
    const u = new URL(url);
    if (!u.hostname) return "(unreadable address)";
    return `${u.hostname}${u.pathname}`;
  } catch {
    return "(unreadable address)";
  }
}

/**
 * Takes the migration lock without waiting forever (resilience audit 10.12, #21): `pg_try_advisory_lock` up to `tries` times,
 * `waitMs` apart. Another run holding it longer than that = this run stops with a clear message instead of hanging until the
 * job's timeout. `query(text, params)` returns pg's `{ rows }`.
 * @param {(text: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>} query
 * @param {number | bigint} key
 * @param {{ tries?: number, waitMs?: number, sleep?: (ms: number) => Promise<void> }} [opts]
 * @returns {Promise<number>} the attempt that got it (1 = at once)
 */
export async function takeMigrationLock(query, key, { tries = 30, waitMs = 2000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  for (let attempt = 1; attempt <= tries; attempt += 1) {
    const { rows } = await query("SELECT pg_try_advisory_lock($1) AS ok", [key]);
    if (rows[0]?.ok === true) return attempt;
    if (attempt < tries) await sleep(waitMs);
  }
  throw new Error(
    `another migration run holds the lock (tried ${tries} times over ${Math.round(((tries - 1) * waitMs) / 1000)} s): wait for it to finish, then run again`,
  );
}

/**
 * The longest one statement of a migration may run (audit #21): a migration stuck on a long statement stops and rolls back
 * instead of holding the site's tables. MIGRATE_STATEMENT_TIMEOUT overrides it (e.g. "20min" for a known big index), checked.
 * @param {{ MIGRATE_STATEMENT_TIMEOUT?: string }} env
 */
export function statementTimeout(env) {
  const v = (env.MIGRATE_STATEMENT_TIMEOUT ?? "").trim();
  if (!v) return "5min";
  if (!/^\d{1,4}(ms|s|min)$/.test(v)) throw new Error(`MIGRATE_STATEMENT_TIMEOUT must look like 30s / 5min / 20min, got ${v}`);
  return v;
}
