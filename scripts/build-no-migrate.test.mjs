import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// The normal Vercel build must not apply SQL. In the past build invoked
// db:migrate after producing assets, before the deployment was accepted.
// Keep this regression guard independent of any DB connection or build run.
const { scripts } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

test("npm run build never applies database migrations", () => {
  assert.deepEqual(
    scripts.build.split(/\s*&&\s*/),
    [
      "node scripts/with-app-env.mjs vite build",
      "node scripts/no-cache-missing-assets.mjs",
      "node scripts/prune-production-output.mjs",
      "node scripts/copy-pglite-data.mjs",
      // Read only: lists pending files; a production build fails while one is pending (#40, LOGIX 0a).
      "npm run db:check",
    ],
    "Only vetted asset-build steps may run during deployment; DB migration requires a separate approved operation.",
  );
  assert.doesNotMatch(scripts.build, /db:migrate|(?:^|[\s/])migrate\.mjs\b/);
});

test("explicit db:migrate command remains available", () => {
  assert.equal(scripts["db:migrate"], "node scripts/migrate.mjs");
});

test("the build's db:check is the read-only mode of the migrator", () => {
  assert.equal(scripts["db:check"], "node scripts/migrate.mjs --check");
});

test("npm build lifecycle has no unreviewed prebuild or postbuild steps", () => {
  for (const hook of ["prebuild", "postbuild"]) {
    assert.equal(scripts[hook], undefined, `Review ${hook} before allowing it during deployment`);
  }
});
