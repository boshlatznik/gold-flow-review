// The read-only runner (scripts/db-read.mjs) and its workflow: every guard refuses what it should and lets plain reads through.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import {
  NAME_RE, checkColumns, checkStatement, executeReadOnly, parseMaxRows, runQuery, toCsv, toMarkdown, wrapQuery,
} from "./db-read.mjs";

const refused = (sql, re) => {
  const v = checkStatement(sql);
  assert.equal(v.ok, false, `should be refused: ${sql}`);
  if (re) assert.match(v.reason, re);
};
const accepted = (sql) => {
  const v = checkStatement(sql);
  assert.equal(v.ok, true, `should pass: ${sql} (${v.reason})`);
  return v.statement;
};

test("plain selects and CTEs pass; one trailing ; and comments are dropped from the statement", () => {
  assert.equal(accepted("select 1"), "select 1");
  assert.equal(accepted("  SELECT a, b FROM orders WHERE qty_ordered > 3 ;  "), "SELECT a, b FROM orders WHERE qty_ordered > 3");
  assert.equal(accepted("with x as (select 1 as a) select a from x"), "with x as (select 1 as a) select a from x");
  assert.equal(accepted("WITH RECURSIVE t(n) AS (select 1 union all select n + 1 from t where n < 5) select * from t"), "WITH RECURSIVE t(n) AS (select 1 union all select n + 1 from t where n < 5) select * from t");
  assert.equal(accepted("-- why\nselect 1 -- trailing comment with ) q limit 1\n"), "select 1");
  assert.equal(accepted("/* a /* nested */ delete */ select 2"), "select 2");
});

test("not a read: must start with select or with", () => {
  for (const s of ["insert into t values (1)", "update t set a = 1", "delete from t", "truncate t", "drop table t", "(select 1)", "values (1)", "explain select 1", "show all", ""]) refused(s);
});

test("two statements are refused, a ; inside a string or a comment is not a second statement", () => {
  refused("select 1; select 2", /more than one/);
  refused("select 1; drop table t", /more than one/);
  refused("select 1;;", /more than one/);
  accepted("select 'a;b' as x");
  accepted("select 1 -- a; b\n");
  accepted("select 1 /* a; b */");
});

test("a writing word as a whole word is refused, any case; the same text inside a string or a comment is fine", () => {
  const words = ["insert", "update", "delete", "merge", "truncate", "drop", "alter", "create", "grant", "revoke", "copy", "call", "do", "vacuum", "analyze", "refresh", "lock", "set", "reset", "listen", "notify", "comment", "security"];
  for (const w of words) {
    refused(`select 1 where ${w} = 1`, new RegExp(w));
    refused(`select 1 where ${w.toUpperCase()} = 1`, new RegExp(w));
    const mixed = w[0].toUpperCase() + w.slice(1);
    refused(`select 1 where ${mixed} = 1`, new RegExp(w));
    accepted(`select '${w}' as x`);
    accepted(`select 1 /* ${w} */`);
    accepted(`select 1 -- ${w}\n`);
  }
  // not whole words
  accepted("select updated_at, deleted_flag, settings_id, docomo, creator from orders");
});

test("a writing CTE, select ... into, for update / share are refused", () => {
  refused("with x as (delete from orders returning *) select * from x", /delete/);
  refused("WITH x AS (UPDATE orders SET qty_ordered = 0 RETURNING id) SELECT * FROM x", /update/);
  refused("with x as (insert into orders select * from orders returning id) select * from x", /insert/);
  refused("select * into backup_copy from orders", /into/);
  refused("select * from orders for update", /update/);
  refused("select * from orders for share", /share/);
  refused("select * from orders for no key update", /update/);
});

test("functions that write or reach out are refused", () => {
  for (const f of ["nextval('s')", "setval('s', 1)", "pg_sleep(10)", "pg_sleep_for('1s')", "pg_read_file('/etc/passwd')", "pg_ls_dir('.')", "lo_import('/x')", "lo_unlink(1)", "dblink('x', 'select 1')", "dblink_exec('x', 'y')", "pg_terminate_backend(1)", "pg_cancel_backend(1)", "set_config('a', 'b', false)", "pg_advisory_lock(1)", "pg_notify('a', 'b')", "query_to_xml('delete from t', true, true, '')"]) {
    refused(`select ${f}`);
  }
});

test("session and transaction control, dollar quoting, E strings and unterminated input are refused", () => {
  refused("select 1; commit");
  refused("select $$ x $$");
  refused("select $1");
  refused("select $a$ x $a$");
  refused("select E'\\'; drop table t; --'");
  refused("select 'abc");
  refused("select 1 /* never closed");
  refused('select "abc');
});

test("quoted identifiers are read too (a quoted keyword or table is not a way round)", () => {
  refused('select 1 from "user"', /user/);
  refused('select "insert" from t', /insert/);
  accepted('select "plant_id" from orders');
});

test("the sign-in tables are refused as sources, also schema-qualified and quoted; current_user is a different word", () => {
  for (const t of ["user", "session", "account", "verification", '"user"', "public.session", 'public."account"', "PUBLIC.VERIFICATION"]) refused(`select 1 from ${t}`);
  accepted("select 1 as user_count from orders");
  accepted("select current_user");
});

test("a secret-looking name is refused wherever the query names it (an alias must not carry it out)", () => {
  for (const n of ["password", "password_hash", "token", "access_token", "secret", "client_secret", "hash", "api_key", "cookie", "session_id", "PASSWORD", "ApiKey_hash"]) {
    refused(`select ${n} from t`);
    refused(`select 1 as ${n}`);
  }
  accepted("select 'password' as note");
});

test("the row cap is the runner's: the query is wrapped, one extra row tells it was cut", () => {
  assert.equal(wrapQuery("select 1", 200), "select * from (select 1\n) q limit 201");
  assert.deepEqual(parseMaxRows(undefined), { maxRows: 200, clamped: false });
  assert.deepEqual(parseMaxRows(""), { maxRows: 200, clamped: false });
  assert.deepEqual(parseMaxRows("50"), { maxRows: 50, clamped: false });
  assert.deepEqual(parseMaxRows("2000"), { maxRows: 2000, clamped: false });
  assert.deepEqual(parseMaxRows("999999"), { maxRows: 2000, clamped: true });
  for (const bad of ["0", "-1", "abc", "1.5", "10; drop", " "]) assert.throws(() => parseMaxRows(bad), /max_rows/);
});

test("a result is cut at max_rows and says so; the wrapped query is what reaches the connection", async () => {
  const seen = [];
  const client = {
    async query(text) {
      seen.push(text);
      if (/^select \* from/.test(text)) return { rows: Array.from({ length: 4 }, (_, i) => ({ n: i })), fields: [{ name: "n" }] };
      return { rows: [], fields: [] };
    },
  };
  const r = await runQuery(client, "select generate_series(1, 10) as n;", 3);
  assert.equal(r.rows.length, 3);
  assert.equal(r.truncated, true);
  assert.ok(seen.some((t) => t === "select * from (select generate_series(1, 10) as n\n) q limit 4"));
  const full = await runQuery({ query: async (t) => (/^select \* from/.test(t) ? { rows: [{ n: 1 }], fields: [{ name: "n" }] } : { rows: [] }) }, "select 1 as n", 3);
  assert.equal(full.truncated, false);
});

test("the transaction is read only, the timeouts are the runner's, and it always ends with rollback (also when the query fails)", async () => {
  const log = [];
  const client = { async query(t) { log.push(t); if (t === "boom") throw new Error("x"); return { rows: [], fields: [] }; } };
  await executeReadOnly(client, "select 1");
  assert.equal(log[0], "begin transaction read only");
  assert.ok(log.includes("set local statement_timeout = '30s'"));
  assert.ok(log.includes("set local lock_timeout = '2s'"));
  assert.ok(log.some((t) => /^set local idle_in_transaction_session_timeout = /.test(t)));
  assert.equal(log.at(-1), "rollback");
  log.length = 0;
  await assert.rejects(executeReadOnly(client, "boom"), /x/);
  assert.equal(log.at(-1), "rollback");
  assert.ok(!log.includes("commit"));
});

test("a refused statement never reaches the connection", async () => {
  let calls = 0;
  const client = { async query() { calls += 1; return { rows: [], fields: [] }; } };
  await assert.rejects(runQuery(client, "select 1; delete from t", 10), /refused/);
  await assert.rejects(runQuery(client, "delete from t", 10), /refused/);
  assert.equal(calls, 0);
});

test("a result with a secret-looking column is refused, not trimmed", async () => {
  const client = { async query(t) { return /^select \* from/.test(t) ? { rows: [{ a: 1, x: "s" }], fields: [{ name: "a" }, { name: "Password_Hash" }] } : { rows: [] }; } };
  await assert.rejects(runQuery(client, "select 1 as a, 'x' as b", 10), /Password_Hash/);
  for (const n of ["password", "token", "secret", "hash", "api_key", "cookie", "session", "SessionId", "refresh_token", "x_HASH"]) assert.equal(checkColumns([n]).ok, false, n);
  assert.equal(checkColumns(["plant_id", "job", "stored_sheets"]).ok, true);
});

test("CSV and table output escape quotes, commas, newlines and pipes", () => {
  assert.equal(toCsv(["a", "b"], [{ a: 'x"y', b: "p,q\nr" }, { a: null, b: 5 }]), 'a,b\r\n"x""y","p,q\nr"\r\n,5\r\n');
  const { markdown, shown } = toMarkdown(["a"], [{ a: "x|y\nz" }]);
  assert.equal(shown, 1);
  assert.match(markdown, /x\\\|y z/);
  assert.equal(toMarkdown(["a"], Array.from({ length: 50 }, () => ({ a: "x".repeat(100) })), 1000).shown < 50, true);
});

test("the query name pattern", () => {
  for (const ok of ["ab", "combined-jobs-short-sheets", "a1", "0a"]) assert.ok(NAME_RE.test(ok), ok);
  for (const bad of ["a", "-ab", "Ab", "a_b", "a b", "../x", "a/b", "a.sql", "a\nb", "x".repeat(62)]) assert.ok(!NAME_RE.test(bad), bad);
});

test("every committed query file passes the guard as written (no begin / rollback in a file: the runner adds them)", () => {
  const files = readdirSync("scripts/db-read").filter((f) => f.endsWith(".sql"));
  assert.ok(files.length >= 1);
  for (const f of files) {
    assert.match(f.replace(/\.sql$/, ""), NAME_RE, f);
    const v = checkStatement(readFileSync(`scripts/db-read/${f}`, "utf8"));
    assert.equal(v.ok, true, `${f}: ${v.reason}`);
  }
});

const wf = readFileSync(".github/workflows/db-read.yml", "utf8");

test("workflow: dispatch only, four inputs (print is off by default), main only, no free-text SQL, one-day artifact", () => {
  assert.match(wf, /^on:\n {2}workflow_dispatch:\n {4}inputs:\n/m);
  assert.doesNotMatch(wf, /^\s+(push|pull_request|schedule|workflow_run|issue_comment):/m);
  assert.deepEqual([...wf.matchAll(/^ {6}(\w+):\n {8}description:/gm)].map((m) => m[1]), ["query", "ref", "max_rows", "print"]);
  assert.match(wf, /print:\n {8}description:[^\n]*\n {8}required: false\n {8}default: false\n {8}type: boolean/);
  assert.match(wf, /if: github\.ref == 'refs\/heads\/main'/);
  assert.match(wf, /retention-days: 1\b/);
  assert.match(wf, /\^\[a-z0-9\]\[a-z0-9-\]\{1,60\}\$/);
  assert.match(wf, /scripts\/db-read\/\$\{QUERY\}\.sql/);
});

test("workflow: an input is never interpolated into a shell command, only into env / with", () => {
  const lines = wf.split("\n");
  let inRun = false;
  let runIndent = 0;
  const bad = [];
  lines.forEach((line, i) => {
    const indent = line.length - line.trimStart().length;
    if (inRun && line.trim() && indent <= runIndent) inRun = false;
    if (/^\s*(- )?run:/.test(line)) {
      inRun = true;
      runIndent = indent;
      if (/\$\{\{/.test(line)) bad.push(`${i + 1}: ${line.trim()}`);
      return;
    }
    if (inRun && /\$\{\{/.test(line)) bad.push(`${i + 1}: ${line.trim()}`);
  });
  assert.deepEqual(bad, [], "no ${{ }} inside a run block");
  // each input reaches a command only through an env variable, quoted
  assert.match(wf, /QUERY: \$\{\{ inputs\.query \}\}/);
  assert.match(wf, /node scripts\/db-read\.mjs "\$QUERY" "\$MAX_ROWS"/);
});

test("workflow: the read-only secret wins, the migration secret is the fallback, and neither is ever echoed", () => {
  assert.match(wf, /DATABASE_URL_READONLY: \$\{\{ secrets\.DATABASE_URL_READONLY \}\}/);
  assert.match(wf, /DATABASE_URL: \$\{\{ secrets\.DATABASE_URL_BACKUP \}\}/);
  assert.doesNotMatch(wf, /echo[^\n]*\$\{?(DATABASE_URL\w*|RO|FALLBACK)\b/);
  const src = readFileSync("scripts/db-read.mjs", "utf8");
  assert.match(src, /readConnection\(process\.env\)/); // DATABASE_URL_READONLY first: scripts/read-connection.test.mjs
  assert.doesNotMatch(src, /\$\{\s*(url|readonlyUrl|fallbackUrl)\s*\}|console\.\w+\((url|readonlyUrl|fallbackUrl)\b/);
});
