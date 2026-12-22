// No runtime import cycle in src/lib/mes (audit 2026-12, PR-10). A cycle makes chunk placement and module load order depend on which file
// loads first. Type-only imports (`import type`, `import { type A }`, `export type`) are erased by the build and do not count; neither
// does a dynamic `import()`, which is not evaluated at load time.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";
import { loadFiles, resolveSpec, ROOT } from "./dead-code-scan.mjs";
import { readFileSync } from "node:fs";

// import / export ... from "x", and bare `import "x"`
const STATIC = /^\s*(import|export)\s+(type\s+)?([^;"'`]*?)\s*from\s*["']([^"']+)["']|^\s*import\s*["']([^"']+)["']/gm;

/** the runtime (value) specifiers of a source text */
export function runtimeSpecs(text) {
  const out = [];
  for (const m of text.matchAll(STATIC)) {
    if (m[5]) {
      out.push(m[5]);
      continue;
    }
    if (m[2]) continue; // import type / export type
    const clause = m[3].trim();
    // import { type A, type B } from "x": erased when every named import is a type and there is no default / namespace import
    const named = /^\{([^}]*)\}$/.exec(clause);
    if (named) {
      const items = named[1].split(",").map((x) => x.trim()).filter(Boolean);
      if (items.length && items.every((x) => x.startsWith("type "))) continue;
    }
    out.push(m[4]);
  }
  return out;
}

export function cycles(root = ROOT, scope = "src/lib/mes/") {
  const files = loadFiles(root);
  const all = new Set(files);
  const rel = (p) => relative(root, p).split("\\").join("/");
  const graph = new Map();
  for (const f of files) {
    if (!rel(f).startsWith("src/")) continue;
    const deps = new Set();
    for (const spec of runtimeSpecs(readFileSync(f, "utf8"))) {
      const t = resolveSpec(spec, f, all, root);
      if (t && rel(t).startsWith("src/")) deps.add(t);
    }
    graph.set(f, [...deps]);
  }
  // Tarjan
  let index = 0;
  const idx = new Map(), low = new Map(), on = new Set(), stack = [], found = [];
  const visit = (v) => {
    idx.set(v, index);
    low.set(v, index++);
    stack.push(v);
    on.add(v);
    for (const w of graph.get(v) ?? []) {
      if (!idx.has(w)) {
        visit(w);
        low.set(v, Math.min(low.get(v), low.get(w)));
      } else if (on.has(w)) low.set(v, Math.min(low.get(v), idx.get(w)));
    }
    if (low.get(v) === idx.get(v)) {
      const comp = [];
      let w;
      do {
        w = stack.pop();
        on.delete(w);
        comp.push(rel(w));
      } while (w !== v);
      if (comp.length > 1) found.push(comp.sort());
    }
  };
  for (const v of graph.keys()) if (!idx.has(v)) visit(v);
  return found.filter((c) => c.some((f) => f.startsWith(scope)));
}

test("no runtime import cycle in src/lib/mes", () => {
  assert.deepEqual(cycles(), [], "a runtime import cycle: move the shared piece into a leaf file both sides import");
});

test("the check sees a value cycle and ignores type-only and dynamic imports", () => {
  const root = mkdtempSync(join(tmpdir(), "cyc-"));
  const put = (f, text) => {
    mkdirSync(dirname(join(root, f)), { recursive: true });
    writeFileSync(join(root, f), text);
  };
  put("src/lib/mes/a.ts", 'import { b } from "./b";\nexport const a = b;\n');
  put("src/lib/mes/b.ts", 'import { a } from "./a";\nexport const b = a;\n');
  put("src/lib/mes/c.ts", 'import type { D } from "./d";\nimport { type E } from "./d";\nexport const c = 1;\nexport const lazy = () => import("./d");\n');
  put("src/lib/mes/d.ts", 'import { c } from "./c";\nexport type D = number;\nexport type E = number;\nexport const d = c;\n');
  assert.deepEqual(cycles(root), [["src/lib/mes/a.ts", "src/lib/mes/b.ts"]]);
  rmSync(root, { recursive: true });
});
