import { copyFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

// Production (Vercel) uses Neon, never PGlite (db.ts): ship none of its 16 MB (audit 2026-12, PR-3).
if (process.env.VERCEL_ENV) {
  console.log("[pglite] Vercel build: PGlite is not used in production, nothing copied");
  process.exit(0);
}

const root = new URL("..", import.meta.url).pathname;
const dist = join(root, "node_modules/@electric-sql/pglite/dist");
const assets = ["pglite.data", "pglite.wasm", "initdb.wasm"];
const out = join(root, ".vercel/output/functions");

function walk(dir, found) {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, found);
    else if (name.includes("pglite") && name.endsWith(".mjs")) found.push(path);
  }
}

const found = [];
walk(out, found);
if (found.length === 0) {
  console.log("[pglite] no bundled runtime to patch");
  process.exit(0);
}
for (const file of found) {
  const dir = join(file, "..");
  for (const asset of assets) {
    const source = join(dist, asset);
    if (!existsSync(source)) continue;
    copyFileSync(source, join(dir, asset));
  }
  console.log("[pglite] copied wasm assets next to", file);
}
