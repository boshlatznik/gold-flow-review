// A runtime dependency that nothing imports is install time and supply-chain
// surface on every deploy and every CI job (audit 2026-12, PR-2). Fails when a
// package in "dependencies" is referenced nowhere in the code or build config.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));

// Packages that are used without an import statement. Say why.
const ALLOW = {
  vite: "the build / dev CLI (package.json scripts)",
  nitro: "the server runtime that @tanstack/react-start builds into (peer)",
  tailwindcss: "src/styles.css: @import \"tailwindcss\"",
  "@vitejs/plugin-react": "imported by vite.config.ts",
};

const SCAN = [
  "src", "server", "scripts", "_test", "gold-flow-server", ".github",
  "vite.config.ts", "eslint.config.mjs", "tsconfig.json", "vercel.json", "package.json",
];
const EXT = /\.(m?[jt]sx?|cjs|css|json|ya?ml|sh)$/;

function* walk(p) {
  if (!fs.existsSync(p)) return;
  const s = fs.statSync(p);
  if (s.isDirectory()) {
    if (["node_modules", ".git", ".vercel"].includes(path.basename(p))) return;
    for (const f of fs.readdirSync(p)) yield* walk(path.join(p, f));
  } else if (EXT.test(p) && p !== path.join(root, "scripts", "unused-deps.test.mjs")) {
    yield p;
  }
}

function esc(s) {
  return s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
}

test("every runtime dependency is referenced somewhere", () => {
  let text = "";
  for (const r of SCAN) for (const f of walk(path.join(root, r))) {
    let t = fs.readFileSync(f, "utf8");
    if (f.endsWith("package.json") && f === path.join(root, "package.json")) {
      // only the scripts block, not the dependency lists themselves
      t = JSON.stringify(JSON.parse(t).scripts);
    }
    text += "\n" + t;
  }
  const unused = Object.keys(pkg.dependencies).filter((name) => {
    if (ALLOW[name]) return false;
    // a quoted specifier: "name" or "name/sub", in import / require / config
    return !new RegExp(`["'\`]${esc(name)}(/[^"'\`]*)?["'\`]`).test(text);
  });
  assert.deepEqual(unused, [], `runtime dependencies imported nowhere: ${unused.join(", ")}`);
});

test("the allowlist has no stale entries", () => {
  for (const name of Object.keys(ALLOW)) assert.ok(pkg.dependencies[name] || pkg.devDependencies[name], `${name} is not a dependency any more`);
});
