// 10.12.2026: the attendance screens failed live with "tsyringe requires a reflect polyfill" (@simplewebauthn/server → @peculiar/x509 → tsyringe).
// A static import of the library lets the bundler evaluate x509 before any polyfill. So: no runtime static import of @simplewebauthn/server
// anywhere on the server; it is loaded only through loadWebauthn(), which imports reflect-metadata first; and reflect-metadata is a direct dependency.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname;
function files(dir) {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx)$/.test(n) && !/\.test\./.test(n) ? [p] : [];
  });
}

test("no runtime static import of @simplewebauthn/server", () => {
  const bad = files(join(root, "src")).filter((f) => /^import\s+(?!type\b)[^;]*from\s+["']@simplewebauthn\/server["']/m.test(readFileSync(f, "utf8")));
  assert.deepEqual(bad, []);
});

test("loadWebauthn imports reflect-metadata before the library", () => {
  const src = readFileSync(join(root, "src/modules/attendance/server/passkey.server.ts"), "utf8");
  assert.match(src, /import\("reflect-metadata"\)\.then\(\(\) => import\("@simplewebauthn\/server"\)\)/);
});

test("reflect-metadata is a direct dependency", () => {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  assert.ok(pkg.dependencies["reflect-metadata"]);
});
