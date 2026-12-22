// audit 2026-12, PR-9: a server function can't ship without saying how it is authorised (scripts/server-fn-auth.mjs).
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { checkServerFns, KNOWN, PUBLIC_BY_DESIGN, serverFnsOf, siteFiles } from "./server-fn-auth.mjs";

test("every server function in src/ has a known middleware, or is public by design with its reason", () => {
  const { count, problems } = checkServerFns(siteFiles());
  assert.ok(count > 600, `found ${count} server functions: the scan works`);
  assert.deepEqual(problems, []);
});

test("the public list stays exact: every entry still exists and still has no middleware", () => {
  for (const key of Object.keys(PUBLIC_BY_DESIGN)) {
    const [file, name] = key.split("#");
    assert.ok(existsSync(file), `${file} is gone: remove ${key}`);
    const fn = serverFnsOf(file, readFileSync(file, "utf8")).find((f) => f.name === name);
    assert.ok(fn, `${key}: no such server function any more`);
    assert.equal(fn.middlewares.flat().length, 0, `${key} has a middleware now: remove it from the list`);
  }
});

test("the check catches a forgotten middleware, an unknown one, and a chain written over several lines", () => {
  const read = (f) => SOURCES[f];
  const SOURCES = {
    "src/x.ts": `export const open = createServerFn({ method: "POST" }).handler(async () => 1);`,
    "src/y.ts": `export const odd = createServerFn({ method: "GET" })\n  .middleware([myOwnMiddleware])\n  .handler(async () => 1);`,
    "src/z.ts": `export const fine = createServerFn({ method: "GET" })\n  .validator((x) => x)\n  .middleware([authMiddleware])\n  .handler(async () => 1);`,
  };
  const { count, problems } = checkServerFns(Object.keys(SOURCES), read);
  assert.equal(count, 3);
  assert.deepEqual(problems.map((p) => p.at), ["src/x.ts:1 open", "src/y.ts:1 odd"]);
  assert.match(problems[0].why, /no middleware/);
  assert.match(problems[1].why, /unknown middleware "myOwnMiddleware"/);
  assert.deepEqual(Object.keys(KNOWN).sort(), ["agentLinkMiddleware", "authMiddleware", "clockAuthMiddleware", "profileAuthMiddleware", "publicMiddleware", "trialAuthMiddleware"]);
});
