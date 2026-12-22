/**
 * Production output without dead weight (audit 2026-12, PR-3).
 * Runs after `vite build` (package.json). Does nothing outside a Vercel build.
 *
 *  1. PGlite (embedded Postgres for local dev and tests) is never used in production: db.ts picks Neon whenever
 *     DATABASE_URL is set. Its wasm / data files are emitted as static assets by the server graph, nobody loads them.
 *     They are deleted from static/assets, after checking that no client JS names them.
 *  2. Vercel runs glibc: the musl build of @napi-rs/canvas in the function is dead weight (30 MB).
 *
 * Tests and local dev do not run this: PGlite still works there.
 */
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const PGLITE_ASSET = /^(pglite|initdb)[-.].*\.(wasm|data)$/;

function walk(dir, visit) {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, visit);
    else visit(path, name);
  }
}

/** @returns {{ removed: string[] }} paths removed */
export function pruneProductionOutput(outputDir) {
  const removed = [];
  const assets = join(outputDir, "static", "assets");

  const pglite = [];
  walk(assets, (path, name) => PGLITE_ASSET.test(name) && pglite.push({ path, name }));
  if (pglite.length) {
    walk(assets, (path, name) => {
      if (!name.endsWith(".js") && !name.endsWith(".css") && !name.endsWith(".mjs")) return;
      const text = readFileSync(path, "utf8");
      for (const f of pglite) if (text.includes(f.name)) throw new Error(`${path} references ${f.name}: not deleting a PGlite asset a client file loads`);
    });
    for (const f of pglite) {
      rmSync(f.path);
      removed.push(f.path);
    }
  }

  const stack = [join(outputDir, "functions")];
  while (stack.length) {
    const dir = stack.pop();
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (!statSync(path).isDirectory()) continue;
      if (/^canvas-linux-.*-musl$/.test(name) && dir.endsWith(join("@napi-rs"))) {
        rmSync(path, { recursive: true });
        removed.push(path);
      } else stack.push(path);
    }
  }
  return { removed };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!process.env.VERCEL_ENV) console.log("[prune] not a Vercel build, nothing to do");
  else {
    const { removed } = pruneProductionOutput(".vercel/output");
    console.log(`[prune] removed ${removed.length} paths`, removed);
  }
}
