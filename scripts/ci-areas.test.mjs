// The area map against the real files (CI plan PR2): no DB test drops out of selection, no area points at nothing, and what is left
// outside the map under src/lib is on purpose (a PR that touches it runs the full suite).
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { AREAS, areasOf, testName } from "./ci-areas.mjs";
import { dbTestUniverse, noDbTests, SAFETY } from "./ci-select-tests.mjs";

const universe = dbTestUniverse(JSON.parse(readFileSync("package.json", "utf8")));
const walk = (dir, out = []) => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p.split("\\").join("/"));
  }
  return out;
};

test("map coverage: every DB test in test:db is in an area or always runs — a new test can't silently drop out of PR selection", () => {
  const always = new Set([...SAFETY, ...noDbTests(universe, (t) => readFileSync(t, "utf8"))]);
  const lost = universe.filter((t) => !always.has(t) && !AREAS.some((a) => a.tests.test(testName(t))));
  assert.deepEqual(lost.map(testName), [], "add these tests to an area in scripts/ci-areas.mjs");
});

test("no area points at nothing: each one has tests in test:db and files in the repository", () => {
  const files = [...walk("src"), ...walk("public")];
  for (const a of AREAS) {
    assert.ok(universe.some((t) => a.tests.test(testName(t))), `${a.name}: no test`);
    assert.ok(files.some((f) => a.paths.test(f)), `${a.name}: no file`);
  }
});

test("under src/lib only the files every part of the app uses are in no area (a change to them runs the full suite)", () => {
  const lib = walk("src/lib").filter((f) => /\.(ts|tsx|mjs|json)$/.test(f) && !f.endsWith(".test.ts") && !/^src\/lib\/db[^/]*\.ts$/.test(f));
  assert.deepEqual(lib.filter((f) => areasOf(f).length === 0).sort(), ["src/lib/env.server.ts", "src/lib/html-escape.ts", "src/lib/mes/rules/adkanit.ts", "src/lib/mes/rules/dates.ts"]);
});
