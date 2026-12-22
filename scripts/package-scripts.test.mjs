// package.json test lists (code review 13.12.2026): a test file that no script runs is a test that never fails.
// Found then: 8 test files under _test ran nowhere, and `eval:intake` ran neon-sleep.test.ts instead of the intake eval
// (node runs only the first file on its command line; the rest are argv).
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const scripts = Object.values(pkg.scripts).join(" ");

/** test files that run by hand only, each with the reason */
const MANUAL = new Map([
  ["_test/db/trial-real-ai.test.ts", "asks the real AI model and costs money (KEEP_XAI)"],
  ["_test/db/scan-probe.test.ts", "reads sample orders from a folder on the plant's computer"],
  ["_test/db/server-imports.test.ts", "too strict since TanStack Start strips handler-only .server imports: `npm run build` is the real check"],
]);

function walk(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.test\.ts$/.test(e.name)) out.push(p.replaceAll("\\", "/"));
  }
  return out;
}

const listed = (file) => {
  if (scripts.includes(file)) return true;
  const dir = file.slice(0, file.lastIndexOf("/"));
  return scripts.includes(`${dir}/*.test.ts`);
};

test("every DB test file under _test/db is in a package.json script, or is a known by-hand test", () => {
  const missing = walk("_test/db").filter((f) => !listed(f) && !MANUAL.has(f));
  assert.deepEqual(missing, [], "add these to test:db (and to an area in scripts/ci-areas.mjs), or to MANUAL here with the reason");
});

test("eval:intake runs the intake eval: node runs only the first file it is given", () => {
  const words = pkg.scripts["eval:intake"].split(/\s+/);
  const files = words.filter((w) => /\.(ts|mjs)$/.test(w) && !w.startsWith("./_test/db/register"));
  assert.deepEqual(files, ["_test/eval/run.ts"]);
});
