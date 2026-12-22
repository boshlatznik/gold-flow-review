// DATABASE_URL_READONLY wins in every read-only consumer; DATABASE_URL (today's behaviour) is the fallback.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { readConnection } from "./read-connection.mjs";

test("the read-only url wins, the migration url is the fallback, blank counts as unset", () => {
  assert.deepEqual(readConnection({ DATABASE_URL_READONLY: "ro", DATABASE_URL: "rw" }), { url: "ro", source: "readonly" });
  assert.deepEqual(readConnection({ DATABASE_URL: "rw" }), { url: "rw", source: "fallback" });
  assert.deepEqual(readConnection({ DATABASE_URL_READONLY: "  ", DATABASE_URL: " rw " }), { url: "rw", source: "fallback" });
  assert.deepEqual(readConnection({ DATABASE_URL_READONLY: "", DATABASE_URL: "" }), { url: "", source: "none" });
  assert.deepEqual(readConnection({}), { url: "", source: "none" });
});

test("every read-only consumer goes through readConnection, none reads DATABASE_URL directly", () => {
  for (const f of ["scripts/db-read.mjs", "scripts/query-stats.mjs", "scripts/export-eval-rejections.mjs", "scripts/intake-triage-backtest.ts"]) {
    const src = readFileSync(f, "utf8");
    assert.match(src, /readConnection\(process\.env\)/, f);
    assert.doesNotMatch(src, /process\.env\.DATABASE_URL\b(?!_)/, `${f} must not read DATABASE_URL directly`);
  }
});

test("the workflows that read hand the read-only secret to the script", () => {
  for (const f of [".github/workflows/db-read.yml", ".github/workflows/intake-backtest.yml"]) {
    assert.match(readFileSync(f, "utf8"), /DATABASE_URL_READONLY: \$\{\{ secrets\.DATABASE_URL_READONLY \}\}/, f);
  }
});

test("the ops doc has the SQL, both secret stores and the verification, and no real connection string", () => {
  const doc = readFileSync("docs/ops/neon-readonly-role.md", "utf8");
  for (const needle of ["create role <readonly_role>", "grant select on all tables", "DATABASE_URL_READONLY", "Vercel", "default_transaction_read_only"]) assert.ok(doc.includes(needle), needle);
  assert.doesNotMatch(doc, /postgres(ql)?:\/\/[^<\s]+:[^<\s]+@(?!<)/, "no literal credentials");
});
