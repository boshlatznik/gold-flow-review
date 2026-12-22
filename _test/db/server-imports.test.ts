// CTO review on #84 (item 2), extends the #83/#85 print-wake guard to every .server module.
// TanStack Start's import protection fails `npm run build` when a file the browser bundle reaches imports a .server module at the top.
// The test walks the static import graph from the client entries (router, screens, components) and stops at .server files;
// every file it reaches may import a .server module only as `import type`, or with `await import()` inside a handler.
// Server-only routes (src/routes/api/**) are not client entries.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, normalize, relative } from "node:path";
import { test } from "node:test";

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sources(path, out);
    else if (/\.tsx?$/.test(name)) out.push(path);
  }
  return out;
}

function resolve(from: string, spec: string): string | null {
  let base: string;
  if (spec.startsWith("@/")) base = join("src", spec.slice(2));
  else if (spec.startsWith(".")) base = join(dirname(from), spec);
  else return null;
  for (const c of [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")]) {
    if (existsSync(c) && statSync(c).isFile()) return normalize(c);
  }
  return null;
}

// Static value imports and re-exports (not `import type` / `export type`), each with its module specifier.
function staticImports(text: string): string[] {
  const out: string[] = [];
  const re = /^(?:import|export)\s+(?!type\s)(?:[^;'"]*?\sfrom\s+)?["']([^"']+)["']/gm;
  for (const m of text.matchAll(re)) out.push(m[1]);
  return out;
}

const isServer = (f: string) => /\.server\.tsx?$/.test(f);

// Files owned by another session, left as they are on purpose (CTO on #86). main already builds with these imports.
const ALLOW = new Set([
  // mail/** belongs to the intake session; LOGIX does not touch it
  normalize("src/lib/mes/mail/ingest.ts"),
  // came in from main after #86 opened (hash hotfix #106, order price alerts); main builds with them, their sessions own them
  normalize("src/lib/mes/api/orders.ts"),
  normalize("src/lib/mes/api/hash-export.ts"),
  normalize("src/lib/mes/api/order-book.ts"),
]);

function clientReachable(): string[] {
  const all = sources("src").map((f) => normalize(f));
  const api = normalize(join("src", "routes", "api"));
  const entries = all.filter((f) => !isServer(f) && !f.startsWith(api) && (f.startsWith(normalize("src/routes")) || f.startsWith(normalize("src/components")) || f === normalize("src/router.tsx")));
  const seen = new Set<string>();
  const stack = [...entries];
  while (stack.length) {
    const f = stack.pop()!;
    if (seen.has(f) || isServer(f) || f.startsWith(api)) continue;
    seen.add(f);
    for (const spec of staticImports(readFileSync(f, "utf8"))) {
      const r = resolve(f, spec);
      if (r && !seen.has(r)) stack.push(r);
    }
  }
  return [...seen];
}

test("no client-reachable file imports any .server module at the top level (value import); type imports and await import() are fine", () => {
  const files = clientReachable();
  assert.ok(files.length > 100, `the walk found only ${files.length} files`);
  const offenders: string[] = [];
  for (const f of files) {
    if (ALLOW.has(f)) continue;
    for (const spec of staticImports(readFileSync(f, "utf8"))) {
      if (/\.server$/.test(spec) || /\.server\.tsx?$/.test(spec)) offenders.push(`${relative(".", f)} -> ${spec}`);
    }
  }
  assert.deepEqual(offenders, [], `top-level .server import in a client-reachable file breaks \`npm run build\`:\n${offenders.join("\n")}`);
});

test("the guard itself sees a value import and ignores a type import", () => {
  assert.deepEqual(staticImports(`import { a, type B } from "@/x.server";\nimport type { C } from "@/y.server";\nexport { d } from "./z.server";`), ["@/x.server", "./z.server"]);
});
