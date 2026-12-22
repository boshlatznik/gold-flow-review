// audit 2026-12, PR-5: no query can hold a pool slot for minutes. src/lib/db.ts on the Neon path, against a fake `pg`
// (scripts/fixtures/fake-pg.mjs): the pool's limits, a timed-out transaction drops its connection, a long job sets its own limit.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";

/** run a snippet with src/lib/db.ts loaded on the Neon path and the fake pg; returns what it printed (JSON) */
function withDb(body, env = {}) {
  const code = `
    import { register } from "node:module";
    import { pathToFileURL } from "node:url";
    register("./scripts/fixtures/db-loader.mjs", pathToFileURL("./"));
    const db = await import("./src/lib/db.ts");
    const { seen } = await import("./scripts/fixtures/fake-pg.mjs");
    const out = {};
    ${body}
    console.log("@@OUT " + JSON.stringify(out));
  `;
  const stdout = execFileSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "--input-type=module", "-e", code], {
    encoding: "utf8",
    env: { ...process.env, DATABASE_URL: "postgres://fake/db", DB_QUERY_TIMEOUT_MS: "", ...env },
  });
  return JSON.parse(stdout.split("\n").find((l) => l.startsWith("@@OUT ")).slice(6));
}

test("the pool times out a query at 60 s and a connection attempt at 10 s (it had neither: a stuck query held its slot until 300 s)", () => {
  const out = withDb(`const sql = await db.getSql(); await sql\`select 1\`; out.cfg = seen.poolConfig;`);
  assert.equal(out.cfg.query_timeout, 60_000);
  assert.equal(out.cfg.connectionTimeoutMillis, 10_000);
  assert.equal(out.cfg.max, 5, "unchanged");
  assert.equal(out.cfg.idleTimeoutMillis, 10_000, "unchanged");
});

test("DB_QUERY_TIMEOUT_MS tunes it, 0 turns it off, garbage keeps the default", () => {
  assert.equal(withDb(`await db.getSql(); out.t = seen.poolConfig.query_timeout ?? null;`, { DB_QUERY_TIMEOUT_MS: "20000" }).t, 20_000);
  assert.equal(withDb(`await db.getSql(); out.t = seen.poolConfig.query_timeout ?? null;`, { DB_QUERY_TIMEOUT_MS: "0" }).t, null);
  assert.equal(withDb(`await db.getSql(); out.t = seen.poolConfig.query_timeout ?? null;`, { DB_QUERY_TIMEOUT_MS: "soon" }).t, 60_000);
});

test("a transaction whose query timed out drops its connection (no rollback queued behind the stuck query); another error rolls back and reuses it", () => {
  const out = withDb(`
    await db.getSql();
    try { await db.withTransaction(async (tx) => { await tx\`update t set a = 1\`; await tx\`select pg_sleep(999)\`; }); } catch (e) { out.err = e.message; out.timeout = db.isQueryTimeout(e); }
    out.after1 = { texts: seen.queries.map((q) => q.text), released: [...seen.released], limits: seen.queries.map((q) => q.query_timeout) };
    seen.queries.length = 0; seen.released.length = 0;
    try { await db.withTransaction(async (tx) => { await tx\`select fail_here\`; }); } catch (e) { out.err2 = e.message; }
    out.after2 = { texts: seen.queries.map((q) => q.text), released: [...seen.released] };
  `);
  assert.equal(out.err, "Query read timeout");
  assert.equal(out.timeout, true);
  assert.deepEqual(out.after1.texts.map((t) => t.trim().split(/\s+/)[0]), ["begin", "update", "select"], "no rollback after a timeout");
  assert.deepEqual(out.after1.released, ["destroyed"], "the connection does not go back to the pool");
  assert.ok(out.after1.limits.every((t) => t === 60_000), "every statement of the transaction has the limit");
  assert.equal(out.err2, "syntax error");
  assert.deepEqual(out.after2.texts.map((t) => t.trim().split(/\s+/)[0]), ["begin", "select", "rollback"]);
  assert.deepEqual(out.after2.released, ["reused"]);
});

test("a long job passes its own limit (legacy sync 150 s, legacy reset 290 s) and the code says so", async () => {
  const out = withDb(`await db.getSql(); await db.withTransaction(async (tx) => { await tx\`select 1\`; }, { timeoutMs: 150000 }); out.limits = seen.queries.map((q) => q.query_timeout);`);
  assert.ok(out.limits.length >= 3 && out.limits.every((t) => t === 150_000), JSON.stringify(out.limits));
  const { readFileSync } = await import("node:fs");
  const sync = readFileSync("src/modules/legacy/server/sync.server.ts", "utf8");
  assert.equal((sync.match(/\{ timeoutMs: LEGACY_TX_TIMEOUT_MS \}\)/g) ?? []).length, 2, "both sync transactions");
  assert.match(sync, /const LEGACY_TX_TIMEOUT_MS = 150_000;/);
  assert.match(readFileSync("src/modules/legacy/api-reset.ts", "utf8"), /\}, \{ timeoutMs: 290_000 \}\);/);
});

test("an order no longer reads every job number of the plant unless the user picked the first one", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync("src/lib/mes/api/orders.ts", "utf8");
  const all = [...src.matchAll(/select job_no from orders where plant_id = \$\{member\.plantId\}`/g)];
  assert.equal(all.length, 1, "one such read");
  const at = all[0].index;
  assert.match(src.slice(Math.max(0, at - 400), at), /data\.firstJobNo\s*\n?\s*\?/, "inside the firstJobNo branch");
});
