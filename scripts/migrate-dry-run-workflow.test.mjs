// הרצת הניסיון של מיגרציות על ענף Neon זמני (.github/workflows/migrate-dry-run.yml): הבטיחות של ה־workflow עצמו (ביקורת ה־CTO על #144).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const wf = readFileSync(".github/workflows/migrate-dry-run.yml", "utf8");
/** השלב לפי השם שלו: הטקסט עד השלב הבא */
const step = (name) => {
  const at = wf.indexOf(`- name: ${name}`);
  assert.ok(at >= 0, `step "${name}"`);
  const next = wf.indexOf("\n      - ", at + 10);
  return wf.slice(at, next < 0 ? undefined : next);
};

test("started by hand only, from main only; scripts from main; actions pinned to commit SHAs", () => {
  assert.match(wf, /on:\s*\n\s*workflow_dispatch:/);
  assert.doesNotMatch(wf, /^\s*(pull_request|push|schedule):/m, "never on a PR, a push or a timer");
  assert.match(step("Only from main, and the inputs"), /GITHUB_REF" != "refs\/heads\/main"/);
  assert.match(wf, /actions\/checkout@[0-9a-f]{40}\s*\n\s*with:\s*\n\s*ref: main/);
  assert.match(wf, /actions\/setup-node@[0-9a-f]{40}/);
  assert.doesNotMatch(wf, /uses: [^@\n]+@v\d/, "no tag-only action");
});

test("only migrations/*.sql come from the branch; the inputs are validated", () => {
  const files = step("The migration files of the branch (SQL only), and what they may not do");
  assert.match(files, /git checkout FETCH_HEAD -- migrations\//);
  assert.match(files, /\^migrations\/\[\^\/\]\+\\\.sql\$/);
  assert.match(wf, /\[\[ "\$REF" =~ \^\[A-Za-z0-9\._\/-\]\{1,120\}\$ \]\]/);
  assert.match(wf, /\[\[ "\$DESCRIBE" =~/);
});

test("(b) a migration that could reach outside the database stops the run before any SQL — the same pattern the step uses", () => {
  const files = step("The migration files of the branch (SQL only), and what they may not do");
  const m = /grep -l -i -E '([^']+)'/.exec(files);
  assert.ok(m, "the deny pattern");
  const dir = mkdtempSync(join(tmpdir(), "dryrun-"));
  const bad = [
    "create extension dblink;",
    "select dblink_connect('host=x');",
    "CREATE EXTENSION postgres_fdw;",
    "create   server s foreign data wrapper postgres_fdw;",
    "create subscription s connection 'x' publication p;",
    "create user mapping for current_user server s;",
    "copy t from program 'curl x';",
    "select lo_import('/etc/passwd');",
    "select pg_read_file('/etc/passwd');",
    "select pg_read_binary_file('x');",
  ];
  for (const [i, sql] of bad.entries()) {
    const f = join(dir, `bad${i}.sql`);
    writeFileSync(f, sql);
    const hit = execFileSync("bash", ["-c", `grep -l -i -E '${m[1]}' "${f}" || true`]).toString().trim();
    assert.equal(hit, f, sql);
  }
  const good = join(dir, "good.sql");
  writeFileSync(good, "alter table plants add column if not exists intake_auto_triage text not null default 'off';\ncreate table if not exists intake_notices (id text primary key);\ncopy x to stdout;");
  assert.equal(execFileSync("bash", ["-c", `grep -l -i -E '${m[1]}' "${good}" || true`]).toString().trim(), "", "an ordinary migration passes");
  // and the migrations already on main pass it (no false stop)
  const onMain = execFileSync("bash", ["-c", `grep -l -i -E '${m[1]}' migrations/*.sql || true`]).toString().trim();
  assert.equal(onMain, "");
  assert.ok(wf.indexOf("מיגרציה עם פקודה אסורה") < wf.indexOf("A throwaway Neon branch"), "checked before the branch is even created");
});

test("(a) the branch gets its own password before any SQL; the copied production password is never used; (3) everything secret is masked", () => {
  const b = step("A throwaway Neon branch with its own password");
  assert.match(b, /\/roles\/\$role\/reset_password/);
  assert.match(b, /uri="postgresql:\/\/\$role:\$enc@\$host\/\$db\?sslmode=require"/, "the connection is built from the new password");
  assert.match(b, /\[ "\$pw" != "\$old_pw" \]/, "the new password is not the copied one");
  assert.doesNotMatch(b, /BRANCH_URI=\$old_uri|BRANCH_URI=.*connection_uri/, "the copied URI is never the connection");
  for (const v of ["$old_pw", "$old_uri", "$host", "$role@$host", "$pw", "$uri", "$live_host"]) assert.ok(b.includes(`::add-mask::${v}`), `mask ${v}`);
  // the reset comes before the first psql and before the migration step
  assert.ok(b.indexOf("reset_password") < b.indexOf("$PGBIN/psql"));
  assert.ok(wf.indexOf("reset_password") < wf.indexOf("node scripts/migrate.mjs"));
});

test("(2) the branch expires in two hours, explicit parent, a unique name per run, and a host check without any live-database secret", () => {
  const b = step("A throwaway Neon branch with its own password");
  assert.match(b, /expires=\$\(date -u -d '\+2 hours'/);
  assert.match(b, /expires_at: \$e/);
  assert.match(b, /Neon לא קיבל expires_at/, "a branch without the expiry fails the run");
  assert.ok(b.indexOf('echo "id=$id"') < b.indexOf("Neon לא קיבל expires_at"), "the id is recorded first, so the delete step still runs");
  assert.match(b, /parent_id: \$p/);
  assert.match(b, /select\(\.default == true\)/);
  assert.match(b, /\$GITHUB_RUN_ID-\$GITHUB_RUN_ATTEMPT/);
  assert.match(b, /כתובת הענף זהה למסד החי — עוצר/);
  assert.doesNotMatch(wf, /DATABASE_URL_BACKUP|LIVE_URL/, "no live-database secret in the job");
  assert.match(step("Delete the branch"), /if: always\(\) && steps\.branch\.outputs\.id != ''/);
  assert.match(step("Delete the branch"), /-X DELETE "\$NEON_API\/projects\/\$NEON_PROJECT_ID\/branches\/\$BRANCH_ID"/);
});

test("the run: migrations from main's script on the branch only, a pending check, and a schema diff before → after in the summary", () => {
  const r = step("Run the migrations on the branch, check nothing is pending, and diff the schema");
  assert.match(r, /pg_dump "\$BRANCH_URI" --schema-only[^\n]*> before\.sql/);
  assert.match(r, /pg_dump "\$BRANCH_URI" --schema-only[^\n]*> after\.sql/);
  assert.ok(r.indexOf("before.sql") < r.indexOf("node scripts/migrate.mjs") && r.indexOf("node scripts/migrate.mjs") < r.indexOf("> after.sql"));
  assert.match(r, /diff -u before\.sql after\.sql/);
  assert.match(r, /DATABASE_URL="\$BRANCH_URI" node scripts\/migrate\.mjs/);
  assert.match(r, /VERCEL_ENV=production node scripts\/migrate\.mjs --check/);
});
