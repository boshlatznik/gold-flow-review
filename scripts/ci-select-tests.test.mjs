import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { isDocsOnly, CAP, LINKED, SMOKE, dbTestUniverse, importsOf, noDbTests, selectTests } from "./ci-select-tests.mjs";

const universe = ["_test/db/flows.test.ts", "_test/db/agent-poll.test.ts", "_test/db/stale-chunk.test.ts", "_test/db/monitor.test.ts", "_test/db/backup.test.ts", "_test/db/hash-guard.test.ts", "_test/db/skew.test.ts", "_test/db/meals.test.ts"];
const imports = new Map([
  ["_test/db/hash-guard.test.ts", new Set(["@/lib/mes/rules/hash-guard"])],
  ["_test/db/skew.test.ts", new Set(["@/lib/skew", "@/lib/new-version"])],
  ["_test/db/meals.test.ts", new Set(["@/modules/meals/api", "@/lib/mes/api"])],
  ["_test/db/flows.test.ts", new Set(["@/lib/mes/api"])],
]);
const pick = (...changed) => selectTests({ changed, universe, imports });

test("importsOf reads static and dynamic imports of @/ modules only", () => {
  const text = `import a from "@/lib/x";\nimport { b } from '@/lib/y';\nconst c = await import("@/modules/z/api");\nimport d from "node:fs";\nimport e from "./local";`;
  assert.deepEqual([...importsOf(text)].sort(), ["@/lib/x", "@/lib/y", "@/modules/z/api"]);
});

test("a changed source file picks the tests that import it, and the test of the same name", () => {
  assert.deepEqual(pick("src/lib/skew.ts").tests, ["_test/db/skew.test.ts"]);
  assert.deepEqual(pick("src/lib/mes/rules/hash-guard.ts").tests, ["_test/db/hash-guard.test.ts"]);
  assert.deepEqual(pick("src/lib/new-version.ts").tests, ["_test/db/skew.test.ts"]);
  assert.deepEqual(pick("src/components/hash-guard.tsx").tests, ["_test/db/hash-guard.test.ts"], "by name");
  assert.deepEqual(pick("src/modules/meals/api.ts").tests, ["_test/db/meals.test.ts"]);
});

test("a changed test file runs itself; docs only, or no match, runs the smoke set", () => {
  assert.deepEqual(pick("_test/db/skew.test.ts").tests, ["_test/db/skew.test.ts"]);
  assert.deepEqual(pick("docs/x.md").tests, SMOKE);
  assert.deepEqual(pick("src/components/unrelated.tsx").tests, SMOKE);
});

test("helpers, migrations, package.json and the database layer run the smoke set (plus tests picked by name)", () => {
  for (const f of ["_test/db/fakes.mjs", "migrations/0999_x.sql", "package.json", "src/lib/db.ts"]) {
    assert.deepEqual(pick(f).tests, SMOKE, f);
  }
  assert.deepEqual(pick("package.json", "_test/db/skew.test.ts").tests.sort(), [...SMOKE, "_test/db/skew.test.ts"].sort());
});

test("a core file nearly every test imports does not run the whole suite on a PR: smoke set, with the reason said", () => {
  const many = Array.from({ length: CAP + 5 }, (_, i) => `_test/db/t${i}.test.ts`);
  const big = new Map(many.map((t) => [t, new Set(["@/lib/mes/api/core"])]));
  const r = selectTests({ changed: ["src/lib/mes/api/core.ts"], universe: [...SMOKE, ...many], imports: big });
  assert.deepEqual(r.tests, SMOKE);
  assert.match(r.reason, /cap/);
});

test("the real universe is what package.json registers, and the smoke tests are in it", () => {
  const universe2 = dbTestUniverse(JSON.parse(readFileSync("package.json", "utf8")));
  for (const t of SMOKE) assert.ok(universe2.includes(t), t);
  assert.ok(universe2.length > 200);
  assert.ok(universe2.some((t) => t.startsWith("_test/db/intake/")), "the intake folder glob is expanded");
});

test("DB-free tests (books, rules, source guards) always run, on top of whatever the changed files pick", () => {
  const sources = {
    "_test/db/i18n-books.test.ts": 'import { en } from "@/lib/i18n/en";',
    "_test/db/flows.test.ts": 'import { raw } from "@/lib/db";',
    "_test/db/orders.test.ts": 'import * as api from "@/lib/mes/api";',
    "_test/db/pallet.test.ts": 'import { createPallet } from "@/lib/mes/pallet-api";',
    "_test/db/guard.test.ts": 'import { readFileSync } from "node:fs";',
  };
  const universe = Object.keys(sources);
  assert.deepEqual(noDbTests(universe, (t) => sources[t]), ["_test/db/i18n-books.test.ts", "_test/db/guard.test.ts"]);
  const always = noDbTests(universe, (t) => sources[t]);
  const imports = new Map(universe.map((t) => [t, new Set()]));
  const r = selectTests({ changed: ["docs/x.md"], universe, imports, always });
  assert.deepEqual(r.tests, ["_test/db/flows.test.ts", "_test/db/guard.test.ts", "_test/db/i18n-books.test.ts"], "docs-only: the smoke set (flows is the only one here) plus the DB-free tests");
  const withAlways = selectTests({ changed: ["_test/db/flows.test.ts"], universe, imports, always });
  assert.deepEqual(withAlways.tests, ["_test/db/flows.test.ts", "_test/db/guard.test.ts", "_test/db/i18n-books.test.ts"]);
  assert.ok(withAlways.reason.includes("always run"));
});

test("the real repo: i18n-books is DB-free and therefore always selected", () => {
  const universe = dbTestUniverse(JSON.parse(readFileSync("package.json", "utf8")));
  assert.ok(noDbTests(universe, (t) => readFileSync(t, "utf8")).includes("_test/db/i18n-books.test.ts"));
});

test("delivery and stock code always selects delivery-cartons, whatever imports what", () => {
  const universe = ["_test/db/flows.test.ts", "_test/db/delivery-cartons.test.ts", "_test/db/other.test.ts"];
  const imports = new Map(universe.map((t) => [t, new Set()]));
  for (const f of ["src/lib/mes/api/delivery.ts", "src/lib/mes/api/delivery-desk.ts", "src/lib/mes/api/stock.ts", "src/lib/mes/api/stock-calloff.ts", "src/lib/mes/stock-calloff.server.ts", "src/lib/mes/rules/supply-mode.ts", "src/lib/mes/api/ship-scan.ts", "src/routes/_app/ship.tsx", "src/components/stock-panel.tsx", "src/lib/mes/rules/delivery-pack.ts", "src/lib/mes/pallet-api.ts", "src/lib/mes/box-api.ts", "src/lib/mes/rules/ship-cartons.ts", "src/lib/mes/rules/ship-scan.ts", "src/routes/n.$code.tsx", "src/routes/s.$token.tsx", "src/routes/_app/dispatch.tsx", "src/routes/_app/supplier-sign.$id.tsx", "src/routes/_app/ship-sign.tsx"]) {
    assert.ok(selectTests({ changed: [f], universe, imports }).tests.includes("_test/db/delivery-cartons.test.ts"), f);
  }
  assert.ok(!selectTests({ changed: ["src/lib/mes/api/mail.ts"], universe, imports }).tests.includes("_test/db/delivery-cartons.test.ts"), "an unrelated change does not");
  assert.ok(LINKED.every((l) => l.tests.every((t) => t.startsWith("_test/db/"))));
});

test("the real repo: delivery-cartons is in test:db, so the link can select it", () => {
  assert.ok(dbTestUniverse(JSON.parse(readFileSync("package.json", "utf8"))).includes("_test/db/delivery-cartons.test.ts"));
});

test("the repo ignores node_modules as a file too (a symlink to it must not be committed)", () => {
  assert.ok(readFileSync(".gitignore", "utf8").split("\n").includes("node_modules"));
  assert.ok(!readFileSync(".gitignore", "utf8").split("\n").includes("node_modules/"));
});

test("docs only: a PR of documentation alone runs no heavy job; code, package.json and full-ci never count as docs only", () => {
  assert.equal(isDocsOnly({ cls: "docs", changed: ["docs/a.md", "README.md"] }), true);
  assert.equal(isDocsOnly({ cls: "docs", changed: ["package.json"] }), false);
  assert.equal(isDocsOnly({ cls: "docs", forced: true, changed: ["docs/a.md"] }), false);
  assert.equal(isDocsOnly({ cls: "feature", changed: ["src/lib/mes/api.ts"] }), false);
  assert.equal(isDocsOnly({ cls: "docs", changed: [] }), false);
});
