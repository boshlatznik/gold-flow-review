import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { checkVerdict, describeTarget, isMigrationFile, migrationName, migrationSkipReason, pendingMigrations } from "./migration-plan.mjs";
import { projectRoot } from "./with-app-env.mjs";

const AUTH_MIGRATION = "0001_auth.sql";

test("explicit production and local migration commands pass the environment gate", () => {
  assert.equal(migrationSkipReason({ VERCEL_ENV: "production" }), null);
  assert.equal(migrationSkipReason({}), null, "no VERCEL_ENV: a local explicit migration command is allowed");
  assert.equal(migrationSkipReason({ VERCEL_ENV: "" }), null);
});

test("manual migrator invoked in a preview environment does not reach the database", () => {
  assert.match(migrationSkipReason({ VERCEL_ENV: "preview" }), /preview/);
  assert.match(migrationSkipReason({ VERCEL_ENV: "development" }), /development/);
  assert.match(migrationSkipReason({ VERCEL_ENV: "preview", MIGRATE_ON_PREVIEW: "false" }), /preview/);
  assert.match(migrationSkipReason({ VERCEL_ENV: "preview", MIGRATE_ON_PREVIEW: "1" }), /preview/, "only the exact word opens it");
});

test("MIGRATE_ON_PREVIEW=true opens it, for a separate preview database", () => {
  assert.equal(migrationSkipReason({ VERCEL_ENV: "preview", MIGRATE_ON_PREVIEW: "true" }), null);
});

// המיגרציה עצמה, מול כתובת מתה: "ניסתה להתחבר" = נכשלה ב־exit 1, "דילגה" = יצאה ב־0 בלי לגעת במסד
function runMigrate(extra, args = []) {
  const env = { ...process.env, DATABASE_URL: "postgres://nobody@127.0.0.1:1/none", ...extra };
  if (!("VERCEL_ENV" in extra)) delete env.VERCEL_ENV;
  if (!("MIGRATE_ON_PREVIEW" in extra)) delete env.MIGRATE_ON_PREVIEW;
  return spawnSync(process.execPath, [fileURLToPath(new URL("./migrate.mjs", import.meta.url)), ...args], { env, encoding: "utf8", timeout: 30_000 });
}

test("migrate.mjs on a preview build skips with a clear line and never connects", () => {
  const run = runMigrate({ VERCEL_ENV: "preview" });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /\[migrate\] .*skipping/);
});

test("migrate.mjs still goes to the database on production, locally, and with the switch", () => {
  for (const extra of [{ VERCEL_ENV: "production" }, {}, { VERCEL_ENV: "preview", MIGRATE_ON_PREVIEW: "true" }]) {
    const run = runMigrate(extra);
    assert.equal(run.status, 1, JSON.stringify(extra));
    assert.match(run.stderr, /\[migrate\] failed/, JSON.stringify(extra));
  }
});

/**
 * The auth-on copy of the Better Auth schema and its source, or null when the
 * app has not turned sign-in on (the shipped state).
 */
function authSchemaCopy(root) {
  const copy = join(root, "migrations", AUTH_MIGRATION);
  const source = join(root, "migrations/auth", AUTH_MIGRATION);
  if (!existsSync(copy) || !existsSync(source)) return null;
  return { copy: readFileSync(copy, "utf8"), source: readFileSync(source, "utf8") };
}

test("_migrations keys on basename, not path", () => {
  assert.equal(migrationName("/migrations/0002_todos.sql"), "0002_todos.sql");
  assert.equal(migrationName("migrations/auth/0001_auth.sql"), "0001_auth.sql");
  assert.equal(migrationName("0001_auth.sql"), "0001_auth.sql");
});

test("a file already applied from another directory does not re-apply", () => {
  // The auth-on path copies migrations/auth/0001_auth.sql into the globbed
  // directory; a database that already has it must not run it twice.
  assert.deepEqual(pendingMigrations(["/migrations/0001_auth.sql"], ["0001_auth.sql"]), []);
});

test("pending migrations are returned in name order", () => {
  assert.deepEqual(
    pendingMigrations(
      ["/migrations/0003_c.sql", "/migrations/0001_a.sql", "/migrations/0002_b.sql"],
      ["0001_a.sql"],
    ),
    [
      { name: "0002_b.sql", path: "/migrations/0002_b.sql" },
      { name: "0003_c.sql", path: "/migrations/0003_c.sql" },
    ],
  );
});

test("non-.sql entries are dropped (readdir also yields the auth/ directory)", () => {
  assert.equal(isMigrationFile("auth"), false);
  assert.deepEqual(pendingMigrations(["auth", "README.md"], []), []);
});

test("the auth folder itself is never a migration, and its source stays there", () => {
  const migrationsDir = join(projectRoot(), "migrations");
  assert.ok(!pendingMigrations(readdirSync(migrationsDir), []).some(({ name }) => name === "auth"));
  assert.ok(readdirSync(join(migrationsDir, "auth")).includes("0001_auth.sql"));
});

test("this workspace's auth schema copy is byte-identical to its source", () => {
  // An edited copy diverges silently: basename keying skips it on a database
  // that already ran the original, and applies it on a fresh PGLite preview.
  const pair = authSchemaCopy(projectRoot());
  if (pair === null) return; // sign-in off — nothing has been copied up
  assert.equal(
    pair.copy,
    pair.source,
    "migrations/0001_auth.sql has been edited — it must stay a verbatim copy of migrations/auth/0001_auth.sql",
  );
});

test("the copy check reads both files and catches an edit", () => {
  const root = mkdtempSync(join(tmpdir(), "auth-schema-"));
  mkdirSync(join(root, "migrations/auth"), { recursive: true });
  writeFileSync(join(root, "migrations/auth", AUTH_MIGRATION), "create table t ();\n");
  assert.equal(authSchemaCopy(root), null);

  writeFileSync(join(root, "migrations", AUTH_MIGRATION), "create table t ();\n");
  const same = authSchemaCopy(root);
  assert.equal(same.copy, same.source);

  writeFileSync(join(root, "migrations", AUTH_MIGRATION), "create table t (x int);\n");
  const drifted = authSchemaCopy(root);
  assert.notEqual(drifted.copy, drifted.source);
});

// LOGIX שלב 0א (הבעלים 19.11, ממצא Codex 6): הבנייה לא מריצה הגירה על המסד החי. היא רק בודקת, בקריאה בלבד,
// ונכשלת בפרודקשן כשיש קובץ שלא רץ, כך שגרסה שצריכה שינוי במסד לא עולה לפני שעבודת ההגירה (migrate.yml) הריצה אותו.
test("the build never migrates: it only checks, and the migrate command stays separate", () => {
  const pkg = JSON.parse(readFileSync(join(projectRoot(), "package.json"), "utf8"));
  assert.doesNotMatch(pkg.scripts.build, /db:migrate|migrate\.mjs(?! --check)/, pkg.scripts.build);
  assert.match(pkg.scripts.build, /npm run db:check$/);
  assert.equal(pkg.scripts["db:check"], "node scripts/migrate.mjs --check");
  assert.equal(pkg.scripts["db:migrate"], "node scripts/migrate.mjs");
});

test("check verdict: production with a pending file fails the build, elsewhere it only warns", () => {
  assert.equal(checkVerdict([], { VERCEL_ENV: "production" }).ok, true);
  const prod = checkVerdict(["0240_x.sql"], { VERCEL_ENV: "production" });
  assert.equal(prod.ok, false);
  assert.match(prod.message, /0240_x\.sql/);
  assert.match(prod.message, /migrate\.yml/);
  assert.equal(checkVerdict(["0240_x.sql"], {}).ok, true, "a local build only warns");
  assert.match(checkVerdict(["0240_x.sql"], {}).message, /0240_x\.sql/);
});

test("the migration target is shown without its password", () => {
  assert.equal(describeTarget("postgres://user:user27@example.com/neondb?sslmode=require"), "ep-abc.eu.neon.tech/neondb");
  assert.equal(describeTarget("not a url"), "(unreadable address)");
});

test("migrate.mjs --check on a preview build skips and never connects", () => {
  const run = runMigrate({ VERCEL_ENV: "preview" }, ["--check"]);
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /skipping/);
});

test("migrate.mjs --check with no DATABASE_URL skips (PGlite)", () => {
  const run = runMigrate({ DATABASE_URL: "" }, ["--check"]);
  assert.equal(run.status, 0, run.stdout + run.stderr);
});

test("migrate.mjs --check on production goes to the database (read only) and fails when it can't", () => {
  const run = runMigrate({ VERCEL_ENV: "production" }, ["--check"]);
  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.match(run.stderr, /\[migrate\] failed/);
  assert.doesNotMatch(run.stdout + run.stderr, /nobody@/, "the address is never printed with its user");
});

test("the apply path takes a lock and bounded lock waits, and the check opens a read-only transaction", () => {
  const src = readFileSync(fileURLToPath(new URL("./migrate.mjs", import.meta.url)), "utf8");
  assert.match(src, /pg_advisory_lock/);
  assert.match(src, /lock_timeout/);
  assert.match(src, /BEGIN READ ONLY/);
});

test("the migrate workflow is manual only, lists before applying, and backs up first", () => {
  const wf = readFileSync(join(projectRoot(), ".github/workflows/migrate.yml"), "utf8");
  assert.match(wf, /workflow_dispatch:/);
  assert.doesNotMatch(wf, /^\s*(push|schedule|pull_request|repository_dispatch):/m);
  assert.match(wf, /--check/);
  assert.match(wf, /pg_dump/);
  assert.ok(wf.indexOf("pg_dump") < wf.indexOf("node scripts/migrate.mjs\n"), "backup before apply");
  assert.match(wf, /concurrency:/);
});

test("the migration lock is tried a bounded number of times, never waited on forever; then a clear error (audit 10.12 #21)", async () => {
  const { takeMigrationLock } = await import("./migration-plan.mjs");
  const asked = [];
  const slept = [];
  let freeOn = 3;
  const query = async (text, params) => {
    asked.push([text, params]);
    return { rows: [{ ok: asked.length >= freeOn }] };
  };
  assert.equal(await takeMigrationLock(query, 42, { tries: 5, waitMs: 100, sleep: async (ms) => slept.push(ms) }), 3);
  assert.match(asked[0][0], /pg_try_advisory_lock/);
  assert.deepEqual(asked[0][1], [42]);
  assert.deepEqual(slept, [100, 100]);
  freeOn = Infinity;
  asked.length = 0;
  slept.length = 0;
  await assert.rejects(takeMigrationLock(query, 42, { tries: 4, waitMs: 100, sleep: async (ms) => slept.push(ms) }), /another migration run holds the lock/);
  assert.equal(asked.length, 4);
  assert.equal(slept.length, 3, "no wait after the last try");
});

test("each migration statement has a time limit: 5 minutes unless MIGRATE_STATEMENT_TIMEOUT says otherwise (checked) (audit 10.12 #21)", async () => {
  const { statementTimeout } = await import("./migration-plan.mjs");
  assert.equal(statementTimeout({}), "5min");
  assert.equal(statementTimeout({ MIGRATE_STATEMENT_TIMEOUT: "20min" }), "20min");
  assert.throws(() => statementTimeout({ MIGRATE_STATEMENT_TIMEOUT: "5min'; drop table x; --" }), /must look like/);
  const src = readFileSync(fileURLToPath(new URL("./migrate.mjs", import.meta.url)), "utf8");
  assert.match(src, /takeMigrationLock\(/);
  assert.doesNotMatch(src, /SELECT pg_advisory_lock\(/, "no endless wait on the lock");
  assert.match(src, /SET statement_timeout/);
});

test("migrate workflow (audit 10.12 #21): scripts always from main, only migrations/*.sql from the ref; the apply job waits for the production-migrate environment's reviewer; the list does not", () => {
  const wf = readFileSync(join(projectRoot(), ".github/workflows/migrate.yml"), "utf8");
  const apply = wf.slice(wf.indexOf("\n  apply:"));
  const plan = wf.slice(wf.indexOf("\n  plan:"), wf.indexOf("\n  apply:"));
  for (const job of [plan, apply]) {
    assert.match(job, /GITHUB_REF" != "refs\/heads\/main"/, "started from main only");
    assert.match(job, /actions\/checkout@v4\n\s+with:\n\s+ref: main\n/, "the checkout is main");
    assert.match(job, /git checkout FETCH_HEAD -- migrations\//, "only the migrations folder from the ref");
    assert.match(job, /\^migrations\/\[\^\/\]\+\\\.sql\$/, "and only .sql files in it");
    assert.match(job, /\[\[ "\$REF" =~ \^\[A-Za-z0-9\._\/-\]\{1,120\}\$ \]\]/, "the ref is checked");
    assert.doesNotMatch(job, /ref: \$\{\{ inputs\.ref \}\}/, "the ref is never checked out whole");
  }
  assert.match(apply, /needs: plan/);
  assert.match(apply, /if: inputs\.apply/);
  assert.match(apply, /environment: production-migrate/);
  assert.doesNotMatch(plan, /environment:/, "the read-only list does not wait for approval");
  assert.ok(apply.indexOf("pg_dump") < apply.indexOf("node scripts/migrate.mjs\n"), "backup before apply");
});
