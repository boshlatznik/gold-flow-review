// Production ships no PGlite and no musl canvas (audit 2026-12, PR-3).
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pruneProductionOutput } from "../../scripts/prune-production-output.mjs";

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "prune-"));
  const assets = join(dir, "static/assets");
  mkdirSync(assets, { recursive: true });
  for (const f of ["pglite-abc.wasm", "pglite-abc.data", "initdb-abc.wasm", "core-1.js"]) writeFileSync(join(assets, f), "x");
  const nm = join(dir, "functions/__server.func/node_modules/@napi-rs");
  for (const d of ["canvas", "canvas-linux-x64-gnu", "canvas-linux-x64-musl"]) {
    mkdirSync(join(nm, d), { recursive: true });
    writeFileSync(join(nm, d, "a.node"), "x");
  }
  return dir;
}

test("pglite assets and the musl canvas are removed; everything else stays", () => {
  const dir = fixture();
  const { removed } = pruneProductionOutput(dir);
  assert.equal(removed.length, 4);
  assert.deepEqual(readdirSync(join(dir, "static/assets")), ["core-1.js"]);
  assert.deepEqual(readdirSync(join(dir, "functions/__server.func/node_modules/@napi-rs")).sort(), ["canvas", "canvas-linux-x64-gnu"]);
  rmSync(dir, { recursive: true });
});

test("a client file that names a pglite asset stops the build", () => {
  const dir = fixture();
  writeFileSync(join(dir, "static/assets/core-1.js"), 'fetch("/assets/pglite-abc.wasm")');
  assert.throws(() => pruneProductionOutput(dir), /pglite-abc\.wasm/);
  rmSync(dir, { recursive: true });
});

test("the real build output, once pruned, has no pglite static asset and no musl canvas", { skip: !existsSync(".vercel/output/static") }, () => {
  const dir = mkdtempSync(join(tmpdir(), "real-"));
  // Only what the check looks at: file names, so copy the tree shape with the JS (for the reference check) and the canvas folders.
  cpSync(".vercel/output/static", join(dir, "static"), { recursive: true });
  const nm = ".vercel/output/functions/__server.func/node_modules/@napi-rs";
  if (existsSync(nm)) for (const d of readdirSync(nm)) mkdirSync(join(dir, "functions/__server.func/node_modules/@napi-rs", d), { recursive: true });
  pruneProductionOutput(dir);
  const left = readdirSync(join(dir, "static/assets"));
  assert.deepEqual(left.filter((f) => /pglite|initdb/.test(f)), []);
  assert.deepEqual(readdirSync(join(dir, "functions/__server.func/node_modules/@napi-rs")).filter((d) => d.endsWith("musl")), []);
  rmSync(dir, { recursive: true });
});
