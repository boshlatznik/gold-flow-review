#!/usr/bin/env node
/**
 * Database migrator (node-postgres, `pg`).
 *
 * Two modes (LOGIX step 0a, owner 19.11 — a build used to migrate the live
 * database before the new version was even serving):
 *
 *   node scripts/migrate.mjs --check   — what `npm run build` runs. READ ONLY:
 *     lists the files not yet in `_migrations` and, on a production build, fails
 *     when any is pending, so code that needs a schema change cannot go live
 *     before its migration ran. Never writes.
 *
 *   node scripts/migrate.mjs           — applies the pending files. Run only by
 *     the manual "Migrate database" workflow (.github/workflows/migrate.yml), after
 *     its backup, or by restore.yml on a restored copy. Prints the target (host and
 *     database, never the password) and the list first, holds a session advisory
 *     lock so two runs never interleave (taken with bounded tries, never an endless
 *     wait), and bounds lock waits and each statement's run time.
 *
 * Each file is applied in one transaction and recorded in `_migrations`, so it
 * runs once and is safe to re-run. A failed file stops the run; files before it
 * stay applied (that is why migrations only add).
 *
 * The read is non-recursive, so the opt-in auth schema under migrations/auth/
 * is not applied to an app that never asked for sign-in.
 *
 * No DATABASE_URL (local / preview builds) -> skip; the PGLite fallback applies
 * the same files at startup instead (see src/lib/db.ts).
 *
 * A Vercel build of a branch -> skip, see migrationSkipReason.
 */
import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import pg from "pg";
import { checkVerdict, describeTarget, migrationSkipReason, pendingMigrations, statementTimeout, takeMigrationLock } from "./migration-plan.mjs";

const CHECK = process.argv.includes("--check");
// One number for every GOLD FLOW migration run (pg_advisory_lock takes a bigint).
const LOCK_KEY = 4_711_190_2026;

const skipReason = migrationSkipReason(process.env);
if (skipReason) {
  console.log(`[migrate] ${skipReason} — skipping.`);
  process.exit(0);
}

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.log(
    "[migrate] DATABASE_URL not set — skipping (the PGLite fallback migrates itself).",
  );
  process.exit(0);
}

const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), "..", "migrations");

/** @param {import("pg").PoolClient} client */
async function appliedNames(client) {
  const exists = await client.query("SELECT to_regclass('public._migrations') IS NOT NULL AS ok");
  if (!exists.rows[0].ok) return [];
  return (await client.query("SELECT name FROM _migrations")).rows.map((r) => r.name);
}

async function main() {
  let entries;
  try {
    entries = await readdir(migrationsDir);
  } catch {
    console.log("[migrate] no migrations/ directory — nothing to do.");
    return;
  }
  // An app with no schema of its own must not pay for a database connection.
  if (pendingMigrations(entries, []).length === 0) {
    console.log("[migrate] no migrations — nothing to do.");
    return;
  }

  const pool = new pg.Pool({ connectionString: databaseUrl, max: 1 });
  const client = await pool.connect();
  try {
    console.log(`[migrate] target: ${describeTarget(databaseUrl)}`);

    if (CHECK) {
      await client.query("BEGIN READ ONLY");
      let names;
      try {
        names = pendingMigrations(entries, await appliedNames(client)).map((m) => m.name);
      } finally {
        await client.query("ROLLBACK");
      }
      const verdict = checkVerdict(names, process.env);
      (verdict.ok ? console.log : console.error)(verdict.message);
      if (!verdict.ok) process.exitCode = 1;
      return;
    }

    // Never waits forever on another run (audit 10.12 #21): a bounded number of tries, then a clear error.
    const attempt = await takeMigrationLock((text, params) => client.query(text, params), LOCK_KEY);
    if (attempt > 1) console.log(`[migrate] lock taken on try ${attempt}`);
    try {
      // A migration that waits on a busy table gives up instead of freezing the site behind it,
      // and one statement that runs too long stops (and its file rolls back) instead of holding the tables.
      await client.query("SET lock_timeout = '10s'");
      await client.query(`SET statement_timeout = '${statementTimeout(process.env)}'`);
      await client.query(
        "CREATE TABLE IF NOT EXISTS _migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())",
      );
      const pending = pendingMigrations(entries, await appliedNames(client));
      console.log(
        pending.length
          ? `[migrate] pending (${pending.length}): ${pending.map((m) => m.name).join(", ")}`
          : "[migrate] pending: none",
      );

      let count = 0;
      for (const { name } of pending) {
        const text = await readFile(join(migrationsDir, name), "utf8");
        try {
          await client.query("BEGIN");
          // pg's simple-query protocol runs a whole multi-statement file at once.
          await client.query(text);
          await client.query("INSERT INTO _migrations (name) VALUES ($1)", [name]);
          await client.query("COMMIT");
        } catch (err) {
          console.error(`[migrate] error applying ${name}`);
          try {
            await client.query("ROLLBACK");
          } catch {
            // ROLLBACK fails when the connection died — keep the original error.
          }
          throw err;
        }
        console.log(`[migrate] applied ${name}`);
        count += 1;
      }
      console.log(count ? `[migrate] done — ${count} migration(s) applied.` : "[migrate] up to date.");
    } finally {
      await client.query("SELECT pg_advisory_unlock($1)", [LOCK_KEY]).catch(() => {});
    }
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((err) => {
  console.error("[migrate] failed:", err?.message || err);
  // pg errors carry the context needed to debug a bad SQL file.
  for (const key of ["code", "detail", "hint", "position", "where"]) {
    if (err?.[key] != null) console.error(`[migrate]   ${key}: ${err[key]}`);
  }
  process.exit(1);
});
