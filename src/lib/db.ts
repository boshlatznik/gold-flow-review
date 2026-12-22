import { pendingMigrations } from "../../scripts/migration-plan.mjs";
import { noteNightQuery } from "@/lib/db-night";
import { noteQuery, rlsPlant, rlsPrelude, rlsReady, RLS_READY_SQL } from "@/lib/db-scope";

/** Which database backend is active. */
export type DbSource = "neon" | "pglite";

// An empty/whitespace DATABASE_URL (an easy misconfig in deploy UIs) must mean
// "unset" — otherwise production would silently run on the PGLite fallback.
const rawDatabaseUrl =
  typeof process !== "undefined" ? process.env.DATABASE_URL : undefined;
const databaseUrl =
  rawDatabaseUrl && rawDatabaseUrl.trim() ? rawDatabaseUrl : undefined;

/**
 * Active backend: real **Neon** when `DATABASE_URL` is set (deployed / configured
 * sandbox), otherwise a local embedded **PGLite** (Postgres compiled to WASM) so
 * the app has a working database even with nothing configured — the live preview
 * included. Swap in Neon later by just setting `DATABASE_URL`; no code changes.
 */
export const dbSource: DbSource = databaseUrl ? "neon" : "pglite";

/**
 * Minimal shared SQL surface, satisfied by both Neon and PGLite. Both the
 * tagged-template and `.query()` forms resolve to an array of row objects:
 *
 *   const sql = await getSql();
 *   const rows = await sql`select * from todos where id = ${id}`; // parameterized
 *   const rows2 = await sql.query("select * from todos where id = $1", [id]);
 */
export interface Sql {
  <T = Record<string, unknown>>(
    strings: TemplateStringsArray,
    ...values: NotPromise[]
  ): Promise<T[]>;
  query<T = Record<string, unknown>>(
    text: string,
    params?: unknown[],
  ): Promise<T[]>;
}

/**
 * What a query may receive. Excludes a Promise: a missing `await` on
 * `todayInIsrael()` sent "{}" as a date to the database on 1.11.2026.
 * Guarded by `db-types.check.ts`, which `tsc` checks in the deployment checks.
 */
export type NotPromise = string | number | boolean | null | undefined | Date | bigint | Uint8Array | readonly unknown[] | Record<string, unknown>;

/**
 * Init state lives on globalThis as promises: dev HMR creates new instances of
 * this module, and two instances racing module-level state would open a second
 * pool or run two concurrent PGLite migration passes (whose duplicate
 * `_migrations` insert rejects — and would get memoized, poisoning every later
 * `getSql()`). A failed init clears its slot so the next call retries.
 */
const globalRef = globalThis as typeof globalThis & {
  __pgSqlPromise__?: Promise<Sql>;
  __pgPool__?: import("pg").Pool;
  __pgliteInstance__?: Promise<import("@electric-sql/pglite").PGlite>;
  __pgliteMigrateChain__?: Promise<void>;
};

/**
 * Result-type parity: Postgres sends every value as text plus a type OID — the
 * JS value is the DRIVER's parsing choice, and pg and PGLite disagree (pg:
 * int8 -> string, date -> local-midnight Date; PGLite: int8 -> BigInt, which
 * JSON.stringify rejects, date -> UTC Date). Normalize both so preview and
 * production return identical, JSON-safe shapes:
 *   int8/bigint (incl. count(*)) -> number (past 2^53 loses precision — cast
 *                                   `::text` if you ever need huge integers)
 *   date                         -> 'YYYY-MM-DD' string
 *   interval                     -> Postgres interval text
 * numeric already comes back as a string on both (arbitrary precision).
 */
/**
 * The longest a single query may take before the call fails (audit 2026-12, PR-5). Before, the pool had no timeout at all: a stuck
 * query held its pool slot until the function itself died at 300 s (maxDuration). Client side (pg `query_timeout`): Neon's pooled
 * endpoint does not take `statement_timeout` as a startup parameter, and a session `SET` does not stick through its transaction pooling.
 * A timed-out connection is destroyed, not reused. The two long jobs (legacy sync, legacy reset) pass their own longer limit and keep
 * their server-side `set_config('statement_timeout', …, true)`. `DB_QUERY_TIMEOUT_MS=0` turns it off without a code change.
 */
export const QUERY_TIMEOUT_MS = 60_000;
/** opening a connection (Neon waking from suspend takes ~1–5 s) */
export const CONNECT_TIMEOUT_MS = 10_000;
export function queryTimeoutMs(env: Record<string, string | undefined> = typeof process !== "undefined" ? process.env : {}): number {
  const raw = env.DB_QUERY_TIMEOUT_MS?.trim();
  if (raw === undefined || raw === "") return QUERY_TIMEOUT_MS;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : QUERY_TIMEOUT_MS;
}
/** pg's own message when `query_timeout` fires */
export const isQueryTimeout = (e: unknown) => e instanceof Error && e.message === "Query read timeout";

const OID_INT8 = 20;
const OID_DATE = 1082;
const OID_INTERVAL = 1186;
const identity = (v: string) => v;

type Run = <T>(text: string, params: unknown[]) => Promise<T[]>;

/** Wrap a query runner in the tagged-template + `.query()` `Sql` surface. */
function toSql(run: Run): Sql {
  const sql = (async <T = Record<string, unknown>>(
    strings: TemplateStringsArray,
    ...values: NotPromise[]
  ): Promise<T[]> => {
    // Rebuild with $1, $2, … placeholders so values stay parameterized.
    let text = strings[0];
    for (let i = 0; i < values.length; i += 1) text += `$${i + 1}${strings[i + 1]}`;
    return run<T>(text, values);
  }) as unknown as Sql;
  sql.query = <T = Record<string, unknown>>(text: string, params: unknown[] = []) =>
    run<T>(text, params);
  return sql;
}

function createNeonSql(): Promise<Sql> {
  globalRef.__pgSqlPromise__ ??= (async () => {
    // Regular Postgres driver: node-postgres (`pg`) — works directly with Neon's
    // pooled endpoint. One pool per process; warm serverless instances reuse it.
    const { Pool, types } = await import("pg");
    types.setTypeParser(OID_INT8, Number);
    types.setTypeParser(OID_DATE, identity);
    types.setTypeParser(OID_INTERVAL, identity);
    // max 5 לכל מופע (הרבה מופעים ב־Fluid, כל אחד עם חיבורים משלו) וחיבור סרק נסגר אחרי 10 שניות; attachDatabasePool משחרר
    // חיבורי סרק לפני שהמופע נרדם (מפרט 05A)
    const timeout = queryTimeoutMs();
    const pool = new Pool({ connectionString: databaseUrl, max: 5, idleTimeoutMillis: 10_000, connectionTimeoutMillis: CONNECT_TIMEOUT_MS, ...(timeout > 0 ? { query_timeout: timeout } : {}) });
    const { attachDatabasePool } = await import("@vercel/functions");
    attachDatabasePool(pool);
    globalRef.__pgPool__ = pool;
    return toSql(async <T>(text: string, params: unknown[]) => {
      noteNightQuery();
      const started = Date.now();
      try {
        // RLS (מיגרציה 0360, lib/db-scope.ts): בקשה של מפעל לקוח כשהמתג דולק — טרנזקציה קצרה בתפקיד gold_app עם המפעל
        const plant = rlsPlant();
        if (plant && (await rlsReady(async () => Boolean((await pool.query<{ ok: boolean }>(RLS_READY_SQL)).rows[0]?.ok)))) {
          const client = await pool.connect();
          let broken: unknown = undefined;
          try {
            await client.query(`begin; ${rlsPrelude(plant)}`);
            const res = await client.query(text, params);
            await client.query("commit");
            return res.rows as T[];
          } catch (error) {
            if (isQueryTimeout(error)) broken = error;
            else await client.query("rollback").catch(() => undefined);
            throw error;
          } finally {
            client.release(broken as Error | undefined);
          }
        }
        const res = await pool.query(text, params);
        return res.rows as T[];
      } finally {
        noteQuery(Date.now() - started);
      }
    });
  })().catch((err) => {
    globalRef.__pgSqlPromise__ = undefined;
    throw err;
  });
  return globalRef.__pgSqlPromise__;
}

async function createPgliteSql(): Promise<Sql> {
  // Embedded Postgres, imported on demand so it never loads on the Neon path.
  // One in-memory instance per process, shared across HMR module instances, so
  // data survives source edits (it resets on dev-server restart).
  globalRef.__pgliteInstance__ ??= (async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const pg = new PGlite({
      parsers: {
        [OID_INT8]: Number,
        [OID_DATE]: identity,
        [OID_INTERVAL]: identity,
      },
    });
    await pg.waitReady;
    await pg.exec(
      "create table if not exists _migrations (name text primary key, applied_at timestamptz not null default now())",
    );
    return pg;
  })().catch((err) => {
    globalRef.__pgliteInstance__ = undefined;
    throw err;
  });
  const pg = await globalRef.__pgliteInstance__;

  // Apply migrations/ (including pallet printer) so preview
  // matches production.
  // SQL is inlined by the bundler via import.meta.glob (no runtime fs); applied
  // files are tracked in _migrations. The glob does not descend, so the opt-in
  // auth schema under migrations/auth/ stays out. Runs once per module instance
  // — so an HMR reload after adding a migration file applies it live — with
  // passes serialized on a global chain so concurrent callers never
  // double-apply.
  const migrate = async (): Promise<void> => {
    const migrations = import.meta.glob("/migrations/*.sql", {
      query: "?raw",
      import: "default",
      eager: true,
    }) as Record<string, string>;
    const doneRows = await pg.query<{ name: string }>(
      "select name from _migrations",
    );
    const done = doneRows.rows.map((r) => r.name);
    for (const { name, path } of pendingMigrations(Object.keys(migrations), done)) {
      // Apply + record atomically (parity with scripts/migrate.mjs) so a failed
      // statement can't leave a file half-applied but untracked.
      await pg.transaction(async (tx) => {
        await tx.exec(migrations[path]);
        await tx.query("insert into _migrations (name) values ($1)", [name]);
      });
    }
  };
  const pass = (globalRef.__pgliteMigrateChain__ ?? Promise.resolve())
    .catch(() => undefined) // an earlier failed pass must not wedge the chain
    .then(migrate);
  globalRef.__pgliteMigrateChain__ = pass;
  await pass;

  return toSql(async <T>(text: string, params: unknown[]) => {
    const started = Date.now();
    try {
      const plant = rlsPlant();
      if (plant) return await pg.transaction(async (t) => {
        await t.exec(rlsPrelude(plant));
        return (await t.query<T>(text, params)).rows;
      });
      const result = await pg.query<T>(text, params);
      return result.rows;
    } finally {
      noteQuery(Date.now() - started);
    }
  });
}

let sqlPromise: Promise<Sql> | null = null;

async function createSql(): Promise<Sql> {
  if (typeof window !== "undefined") {
    throw new Error(
      "@/lib/db is server-only — call getSql() from a createServerFn handler " +
        "or a server route loader, never from client code.",
    );
  }
  return dbSource === "neon" ? createNeonSql() : createPgliteSql();
}

/**
 * Get the shared, **server-only** SQL client. Neon when `DATABASE_URL` is set,
 * otherwise the local PGLite fallback. Memoized — safe to call per request.
 *
 * Schema comes from `migrations/*.sql`, auto-applied before the first query on
 * both backends — define tables there, never inline in server functions.
 */
export function getSql(): Promise<Sql> {
  sqlPromise ??= createSql().catch((err) => {
    sqlPromise = null; // don't memoize failures — let the next call retry
    throw err;
  });
  return sqlPromise;
}

/**
 * The shared PGLite instance (preview only), with `migrations/*.sql` applied.
 * Lets Better Auth persist to the SAME embedded DB as app data in preview (via a
 * Kysely dialect). Throws when `DATABASE_URL` is set (that path uses Neon).
 */
export async function getPglite(): Promise<import("@electric-sql/pglite").PGlite> {
  if (dbSource !== "pglite") {
    throw new Error("getPglite() is only available on the PGLite fallback (no DATABASE_URL)");
  }
  await getSql();
  const pg = await globalRef.__pgliteInstance__;
  if (!pg) throw new Error("PGLite instance failed to initialize");
  return pg;
}

/**
 * Finish DB bootstrap before the server handles traffic.
 *
 * - **PGLite** (preview / no `DATABASE_URL`): open the in-memory DB and apply
 *   `migrations/*.sql`. Idempotent — concurrent callers share one promise.
 * - **Neon**: no-op (pool is created lazily on first query).
 *
 * Vite `configureServer` awaits this at dev startup; production imports of this
 * module kick it off immediately (see bottom of file).
 */
export function ensureDbReady(): Promise<void> {
  if (dbSource !== "pglite") return Promise.resolve();
  return getSql().then(() => undefined);
}

// Server-only eager start: kick PGLite bootstrap as soon as this module loads in
// Node. Client bundles never hit this path (`getSql` throws in the browser).
const globalBoot = globalThis as typeof globalThis & {
  __pgBootstrapPromise__?: Promise<void>;
};
if (typeof window === "undefined" && dbSource === "pglite") {
  globalBoot.__pgBootstrapPromise__ ??= ensureDbReady().catch((err) => {
    globalBoot.__pgBootstrapPromise__ = undefined;
    console.error("[db] PGLite bootstrap failed:", err);
    throw err;
  });
}

/**
 * Run several statements as ONE transaction: all commit together, or nothing does.
 * `fn` receives a Sql bound to the transaction — use it (not getSql()) for every
 * statement that must be part of it. A thrown error rolls back and re-throws.
 */
export async function withTransaction<T>(fn: (sql: Sql) => Promise<T>, opts: { timeoutMs?: number } = {}): Promise<T> {
  await getSql(); // init + migrations
  if (dbSource === "neon") {
    const pool = globalRef.__pgPool__;
    if (!pool) throw new Error("database pool not ready");
    const client = await pool.connect();
    // a job that needs longer than QUERY_TIMEOUT_MS says so (legacy sync / reset); per-query config wins over the pool's
    const timeout = opts.timeoutMs ?? queryTimeoutMs();
    const run = (text: string, params: unknown[] = []) => client.query({ text, values: params, ...(timeout > 0 ? { query_timeout: timeout } : {}) });
    let broken: unknown = undefined;
    try {
      await run("begin");
      const plant = rlsPlant();
      if (plant && (await rlsReady(async () => Boolean((await pool.query<{ ok: boolean }>(RLS_READY_SQL)).rows[0]?.ok)))) await client.query(rlsPrelude(plant));
      const tx = toSql(async <R>(text: string, params: unknown[]) => (await run(text, params)).rows as R[]);
      const out = await fn(tx);
      await run("commit");
      return out;
    } catch (error) {
      // a timed-out query may still be running on this connection: a rollback would wait behind it, and the connection must not go back
      // to the pool. Destroying it ends the transaction on the server (rolled back) once the query stops
      if (isQueryTimeout(error)) broken = error;
      else await run("rollback").catch(() => undefined);
      throw error;
    } finally {
      client.release(broken as Error | undefined);
    }
  }
  const pg = await globalRef.__pgliteInstance__;
  if (!pg) throw new Error("database not ready");
  return pg.transaction(async (t) => {
    const plant = rlsPlant();
    if (plant) await t.exec(rlsPrelude(plant));
    return fn(toSql(async <R>(text: string, params: unknown[]) => (await t.query<R>(text, params)).rows));
  });
}
