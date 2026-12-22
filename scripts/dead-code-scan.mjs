/**
 * Dead-code scan (audit 2026-12, PR-8). Regex based and read only; used by scripts/dead-code.test.mjs.
 *  - unreachableFiles(): code files in src/ that no route, start.ts, router.tsx, server/, test, script or vite.config.ts reaches.
 *  - unusedExports(): a named export that no other file mentions and its own file does not use.
 *  - unusedI18nKeys(): keys of the Hebrew book that no source file names (a `prefix${…}` template counts as a use of every key
 *    that starts with the prefix).
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CODE = /\.(m?[jt]sx?|cjs)$/;
const SKIP_DIR = new Set(["node_modules", ".git", ".vercel", "dist", ".output"]);

export function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (SKIP_DIR.has(name)) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

const read = (p) => readFileSync(p, "utf8");

/** Type-only or tooling files that nothing imports at runtime but that are not dead (audit "Not dead" list). */
export const REACHABLE_ALLOW = new Map([
  ["src/lib/auth/popup.server.ts", "dev middleware loaded by vite.config.ts"],
  ["src/lib/db-types.check.ts", "type check (tsc) in the deployment checks"],
  ["src/lib/mes/po-templates/types.ts", "type-only"],
  ["src/lib/i18n/book.ts", "type-only"],
  ["src/lib/mes/rules/stock-view.ts", "type-only"],
  ["src/routeTree.gen.ts", "generated"],
]);

const SPEC = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)["'`]([^"'`]+)["'`]/g;

export function resolveSpec(spec, from, all, root) {
  let base;
  if (spec.startsWith("@/")) base = join(root, "src", spec.slice(2));
  else if (spec.startsWith(".")) base = resolve(dirname(from), spec);
  else return null;
  base = base.replace(/\?.*$/, "");
  for (const c of [base, ...["", ".ts", ".tsx", ".mjs", ".js", ".cjs"].map((e) => base + e), ...["index.ts", "index.tsx", "index.mjs", "index.js"].map((i) => join(base, i))]) {
    if (all.has(c)) return c;
  }
  return null;
}

export function loadFiles(root = ROOT) {
  const roots = ["src", "server", "_test", "scripts", "gold-flow-server"].map((r) => join(root, r));
  const files = roots.flatMap((r) => walk(r)).filter((p) => CODE.test(p));
  files.push(join(root, "vite.config.ts"), join(root, "eslint.config.mjs"));
  return files.filter((f) => existsSync(f));
}

export function unreachableFiles(root = ROOT) {
  const rel = (p) => relative(root, p).split("\\").join("/");
  const files = loadFiles(root);
  const all = new Set(files);
  const entries = files.filter((f) => {
    const r = rel(f);
    return !r.startsWith("src/") || /\.(test\.[mc]?[jt]s|d\.ts)$/.test(r) || r.startsWith("src/routes/") || r === "src/start.ts" || r === "src/router.tsx" || r === "src/routeTree.gen.ts";
  });
  const seen = new Set(entries);
  const stack = [...entries];
  while (stack.length) {
    const f = stack.pop();
    const text = read(f);
    for (const m of text.matchAll(SPEC)) {
      const t = resolveSpec(m[1], f, all, root);
      if (t && !seen.has(t)) {
        seen.add(t);
        stack.push(t);
      }
    }
    // new URL("./x.mjs", import.meta.url) and string paths to sibling files
    for (const m of text.matchAll(/new URL\(\s*["'`](\.[^"'`]+)["'`]\s*,\s*import\.meta\.url/g)) {
      const t = resolveSpec(m[1], f, all, root);
      if (t && !seen.has(t)) {
        seen.add(t);
        stack.push(t);
      }
    }
  }
  return files
    .map(rel)
    .filter((r) => r.startsWith("src/") && !seen.has(join(root, r)) && !REACHABLE_ALLOW.has(r))
    .sort();
}

const EXPORT_DECL = /^export\s+(?:declare\s+)?(?:async\s+)?(?:const|let|var|function\*?|class|type|interface|enum|abstract class)\s+([A-Za-z_$][\w$]*)/gm;

export function unusedExports(root = ROOT) {
  const rel = (p) => relative(root, p).split("\\").join("/");
  const files = loadFiles(root);
  // the guard test lists every baseline symbol by name: it must not count as a use
  const texts = new Map(files.filter((f) => !/scripts\/dead-code(\.test|-scan)\.mjs$/.test(rel(f))).map((f) => [f, read(f)]));
  const out = [];
  for (const [f, text] of texts) {
    const r = rel(f);
    if (!r.startsWith("src/") || r.startsWith("src/routes/") || r.endsWith(".gen.ts")) continue;
    for (const m of text.matchAll(EXPORT_DECL)) {
      const name = m[1];
      const word = new RegExp(`(?<![\\w$])${name.replace(/\$/g, "\\$")}(?![\\w$])`, "g");
      if ((text.match(word) || []).length > 1) continue;
      let used = false;
      for (const [g, other] of texts) if (g !== f && word.test(other)) {
        used = true;
        break;
      } else word.lastIndex = 0;
      if (!used) out.push(`${r}: ${name}`);
    }
  }
  return out.sort();
}

export function hebrewKeys(root = ROOT) {
  const text = read(join(root, "src/lib/i18n/he.ts"));
  return [...text.matchAll(/^\s{2}"([^"]+)":/gm)].map((m) => m[1]);
}

/** Keys that are used without being named in code. Say why. */
export const KEEP_KEYS = new Map([["pickup.atPlant", "_test/db/self-pickup.test.ts asserts it exists in every book (built from a list of names)"]]);

export function unusedI18nKeys(root = ROOT) {
  const books = new Set(["he", "en", "th", "hi"].map((b) => join(root, `src/lib/i18n/${b}.ts`)));
  const files = loadFiles(root).filter((f) => !books.has(f));
  files.push(...walk(join(root, "src")).filter((p) => p.endsWith(".css") || p.endsWith(".md")));
  const tokens = new Set();
  const prefixes = new Set();
  for (const f of files) {
    const text = read(f);
    for (const m of text.matchAll(/["'`]([A-Za-z][\w.\-]*)["'`]/g)) tokens.add(m[1]);
    // only a prefix that looks like a key ("wk.day${n}"), not `s${x}` out of an SQL string
    for (const m of text.matchAll(/`([A-Za-z][\w\-]*\.[\w.\-]*)\$\{/g)) prefixes.add(m[1]);
    for (const m of text.matchAll(/["']([A-Za-z][\w\-]*\.[\w.\-]*)["']\s*\+/g)) prefixes.add(m[1]);
  }
  return hebrewKeys(root).filter((k) => !KEEP_KEYS.has(k) && !tokens.has(k) && ![...prefixes].some((p) => k.startsWith(p)));
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  console.log("unreachable files:", unreachableFiles());
  console.log("unused exports:", unusedExports());
  const k = unusedI18nKeys();
  console.log(`unused i18n keys (${k.length}):`, k);
}
