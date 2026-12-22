// The classes of PR CI (CI plan PR2): one case per class, label narrowing, and what a label can never skip.
import assert from "node:assert/strict";
import { test } from "node:test";
import { addedTests, classify, classOfFile, kioskChanged, onlyTestList, serverChanged } from "./ci-classify.mjs";
import { SAFETY, SHARD_TARGET_S, importClosure, SHARDS, selectForPr, shardCount, shardTests, summaryLine } from "./ci-select-tests.mjs";

const universe = [
  "_test/db/flows.test.ts",
  "_test/db/agent-poll.test.ts",
  "_test/db/stale-chunk.test.ts",
  "_test/db/monitor.test.ts",
  "_test/db/backup.test.ts",
  "_test/db/client-stability.test.ts",
  "_test/db/ship-scan.test.ts",
  "_test/db/delivery-cartons.test.ts",
  "_test/db/hash-sync.test.ts",
  "_test/db/hash-export.test.ts",
  "_test/db/legacy-sync.test.ts",
  "_test/db/driver-app.test.ts",
  "_test/db/quote-desk.test.ts",
  "_test/db/meals.test.ts",
];
const imports = new Map(universe.map((t) => [t, new Set()]));
imports.set("_test/db/ship-scan.test.ts", new Set(["@/lib/mes/api/ship-scan"]));
const pick = (changed, extra = {}) => selectForPr({ changed, universe, imports, ...extra });

test("docs: only documentation runs the safety set, nothing else", () => {
  const r = pick(["docs/hash-export-invoice.md", ".claude/skills/gold-flow/SKILL.md", "README.md"]);
  assert.equal(r.cls, "docs");
  assert.deepEqual(r.tests, [...SAFETY].sort());
});

test("feature: the safety set and what the files point at; Hashavshevet and sync tests whenever their code changes; the rest of an area only with the fan-out on", () => {
  const plain = pick(["src/lib/mes/api/ship-scan.ts"]);
  assert.ok(plain.tests.includes("_test/db/ship-scan.test.ts"));
  assert.ok(plain.tests.includes("_test/db/delivery-cartons.test.ts"), "LINKED");
  assert.ok(!plain.tests.includes("_test/db/driver-app.test.ts"));
  const hash = pick(["src/lib/mes/hash-sync.server.ts"]);
  for (const t of ["_test/db/hash-sync.test.ts", "_test/db/hash-export.test.ts"]) assert.ok(hash.tests.includes(t), t);
  const r = pick(["src/lib/mes/api/ship-scan.ts"], { fanOut: true });
  assert.equal(r.cls, "feature");
  assert.deepEqual(r.areas, ["ship"]);
  for (const t of [...SAFETY, "_test/db/ship-scan.test.ts", "_test/db/delivery-cartons.test.ts"]) assert.ok(r.tests.includes(t), t);
  assert.ok(!r.tests.includes("_test/db/hash-sync.test.ts"), "another area stays out");
  assert.equal(r.full, false);
});

test("migration and shared: the full suite, and a label can't make it less", () => {
  for (const f of ["migrations/0305_x.sql", "src/lib/db.ts", "scripts/migrate.mjs"]) assert.equal(classify({ changed: [f] }).cls, "migration", f);
  // CTO 30.11: the full suite on a PR only for the tests' own infrastructure, the lockfile, the CI workflows and the selection scripts
  for (const f of [".github/workflows/ci.yml", "_test/db/register.mjs", "_test/db/helpers.ts", "scripts/ci-select-tests.mjs", "scripts/run-db-tests.mjs", "package-lock.json"]) {
    assert.equal(classify({ changed: [f] }).cls, "shared", f);
  }
  const r = pick(["migrations/0305_x.sql", "src/lib/mes/api/ship-scan.ts"], { labels: ["hotfix"], title: "hotfix: ship" });
  assert.deepEqual([r.cls, r.narrowed, r.full, r.tests.length], ["migration", false, true, universe.length]);
});

test("a src/lib file that no area claims is core: the tests that import it, through the import graph, not the full suite", () => {
  assert.equal(classOfFile("src/lib/mes/brand-new-thing.ts").cls, "core");
  assert.equal(pick(["src/lib/mes/brand-new-thing.ts"]).full, false);
  // outside src/lib too: a src file in no area is unrecognized (CTO 24.11), a mapped component is an ordinary change
  assert.equal(classOfFile("src/components/brand-new-panel.tsx").cls, "core");
  assert.equal(classOfFile("src/components/ship-scan-box.tsx").cls, "feature");
});

test("hotfix: a label or a 'hotfix:' title narrows a feature to the safety set and what it touches, but never skips Hashavshevet or the sync", () => {
  const plain = pick(["src/lib/mes/api/ship-scan.ts"], { labels: ["hotfix"] });
  assert.deepEqual([plain.cls, plain.narrowed], ["hotfix", true]);
  assert.ok(plain.tests.includes("_test/db/ship-scan.test.ts"), "imports the changed file");
  assert.ok(plain.tests.includes("_test/db/delivery-cartons.test.ts"), "LINKED by name stays");
  assert.ok(!plain.tests.includes("_test/db/driver-app.test.ts"));
  const byTitle = pick(["src/lib/mes/hash-sync.server.ts", "src/modules/legacy/server/sync.server.ts"], { title: "Hotfix: hash sync" });
  assert.equal(byTitle.cls, "hotfix");
  for (const t of ["_test/db/hash-sync.test.ts", "_test/db/hash-export.test.ts", "_test/db/legacy-sync.test.ts"]) assert.ok(byTitle.tests.includes(t), t);
  // only a feature narrows: docs stays docs, an agent change stays an agent change
  assert.equal(classify({ changed: ["README.md"], labels: ["hotfix"] }).cls, "docs");
  assert.equal(classify({ changed: ["public/hashavshevet/hash-sync.ps1"], labels: ["hotfix"] }).cls, "agent");
});

test("agent: the plant computers' scripts are their own class and run their area (no extra flag, CTO 24.11)", () => {
  const r = pick(["public/hashavshevet/hash-sync.ps1"]);
  assert.deepEqual([r.cls, r.full, r.areas], ["agent", false, ["hash"]]);
  assert.ok(r.tests.includes("_test/db/hash-sync.test.ts"));
  assert.equal(classify({ changed: ["public/print-agent/install.ps1"] }).cls, "agent");
  assert.equal(classify({ changed: ["public/legacy/sync-agent.ps1"] }).cls, "agent");
});

test('label "full-ci" runs the full suite on any PR', () => {
  const r = pick(["README.md"], { labels: ["full-ci"] });
  assert.deepEqual([r.cls, r.full, r.tests.length], ["docs", true, universe.length]);
});

test("package.json changed only in its test:db list is not shared: the tests it adds run by name; any other change is shared", () => {
  const before = JSON.stringify({ name: "x", scripts: { "test:db": "node --test _test/db/flows.test.ts" }, dependencies: { a: "1" } });
  const added = JSON.stringify({ name: "x", scripts: { "test:db": "node --test _test/db/flows.test.ts _test/db/meals.test.ts" }, dependencies: { a: "1" } });
  const dep = JSON.stringify({ name: "x", scripts: { "test:db": "node --test _test/db/flows.test.ts" }, dependencies: { a: "2" } });
  assert.equal(onlyTestList(before, added), true);
  assert.equal(onlyTestList(before, dep), false);
  assert.equal(onlyTestList("not json", added), false);
  assert.deepEqual(addedTests(before, added), ["_test/db/meals.test.ts"]);
  const r = pick(["package.json"], { testListOnly: true, added: ["_test/db/meals.test.ts"] });
  assert.deepEqual([r.cls, r.full], ["feature", false]);
  assert.ok(r.tests.includes("_test/db/meals.test.ts"));
  assert.equal(pick(["package.json"]).full, true, "a dependency or another script: the full suite");
});

test("only the workflows and scripts that decide or build what runs are shared; a tool script or another workflow is not", () => {
  for (const f of [".github/workflows/print-agent-check.yml", ".github/workflows/backup.yml", "scripts/fn-bytes-top.mjs", "scripts/check-mail-files-access.mjs"]) assert.equal(classOfFile(f).cls, "feature", f);
  for (const f of ["scripts/ci-areas.mjs", ".github/workflows/nightly-tests.yml"]) assert.equal(classOfFile(f).cls, "shared", f);
  for (const f of ["scripts/with-app-env.mjs", "scripts/server-fn-id.mjs"]) assert.equal(classOfFile(f).cls, "core", f);
});

test("CI_SELECT_MODE=legacy is today's selection, unchanged (the switch back without a revert)", () => {
  const r = pick(["migrations/0305_x.sql"], { mode: "legacy" });
  assert.equal(r.cls, "legacy");
  assert.equal(r.full, false);
  assert.match(r.reason, /smoke set/);
});

test("shards: the full suite splits into balanced shards by recorded time, every test exactly once", () => {
  const timings = { "_test/db/hash-sync.test.ts": 100, "_test/db/legacy-sync.test.ts": 90, "_test/db/flows.test.ts": 10 };
  const shards = shardTests(universe, 4, timings);
  assert.equal(shards.length, 4);
  assert.deepEqual(shards.flatMap((s) => s.tests).sort(), [...universe].sort());
  const secs = shards.map((s) => s.seconds);
  // greedy by the longest first: no two shards differ by more than the longest single file
  assert.ok(Math.max(...secs) - Math.min(...secs) <= 100, `balanced: ${secs}`);
  assert.equal(shardTests(["_test/db/flows.test.ts"], 4, timings).length, 1, "no empty shard");
  assert.equal(summaryLine({ cls: "hotfix", narrowed: true, areas: ["ship", "driver"], tests: Array(7) }, 1), "class: hotfix (narrowed) · areas: ship, driver · tests: 7");
});

test("how many DB jobs: the full suite always splits; a selection splits only past the target time per job, and never past the cap", () => {
  const t = (n) => Array.from({ length: n }, (_, i) => `_test/db/t${i}.test.ts`);
  const timings = Object.fromEntries(t(80).map((f) => [f, 10]));
  const atTarget = SHARD_TARGET_S / 10;
  assert.equal(shardCount(t(3), true, timings), SHARDS);
  assert.equal(shardCount(t(3), false, timings), 1, "30 s: one job");
  assert.equal(shardCount(t(atTarget), false, timings), 1, `${SHARD_TARGET_S} s: still one`);
  assert.equal(shardCount(t(atTarget + 1), false, timings), 2, `past ${SHARD_TARGET_S} s: two`);
  // audit PR-1: a shard pays ~30 s of setup and rounds up to the minute, so a few minutes of tests stay in one job
  assert.ok(SHARD_TARGET_S >= 360, "a selection under 6 recorded minutes is one DB job");
  assert.equal(shardCount(t(30), false, timings), 1, "300 s (was two jobs at the old 180 s target): one job");
  assert.equal(shardCount(t(40), false, { ...timings, "_test/db/t0.test.ts": 5000 }), SHARDS, "never more than the cap");
});

test("a core file more than CAP tests import: its areas stand in for the import fan-out, with the fan-out switch off too", () => {
  const many = Array.from({ length: 45 }, (_, i) => `_test/db/ship-x${i}.test.ts`);
  const u = [...universe, ...many];
  const imp = new Map(u.map((t) => [t, new Set(many.includes(t) ? ["@/lib/mes/api/delivery"] : [])]));
  const r = selectForPr({ changed: ["src/lib/mes/api/delivery.ts"], universe: u, imports: imp });
  assert.deepEqual([r.full, r.areas], [false, ["ship"]]);
  assert.ok(r.tests.includes("_test/db/ship-scan.test.ts"), "the ship area runs");
  assert.ok(!r.tests.includes("_test/db/ship-x0.test.ts") || r.tests.length < u.length, "not the full suite");
});

test("an unrecognized path is core (CTO 30.11; the full suite before): safety set + the tests that import it — tooling and assets are recognized", () => {
  for (const f of ["newdir/thing.ts", "src/components/brand-new-panel.tsx", "src/routes/_app/brand-new.tsx", "src/lib/mes/brand-new.ts", "server/middleware/x.ts", "vercel.json", "config/app.yaml"]) {
    assert.deepEqual([f, classOfFile(f).cls], [f, "core"]);
  }
  assert.equal(pick(["newdir/thing.ts"]).full, false);
  for (const f of ["scripts/fn-bytes-top.mjs", ".github/workflows/backup.yml", "_test/e2e/browser.test.mjs", "public/guide/atlas.html", "android/app/build.gradle", "eslint.config.mjs", "src/styles.css"]) {
    assert.deepEqual([f, classOfFile(f).cls], [f, "feature"]);
  }
  assert.equal(classOfFile("public/tablet/version.json").cls, "agent");
});

test("docs and hotfix still get DB tests (the safety set), so their DB job runs and the required check can pass", () => {
  for (const r of [pick(["README.md"]), pick(["src/lib/mes/api/ship-scan.ts"], { labels: ["hotfix"] })]) {
    assert.ok(r.tests.length >= SAFETY.length, r.cls);
    assert.ok(shardTests(r.tests, shardCount(r.tests, r.full, {}), {}).length >= 1, `${r.cls}: at least one DB job`);
  }
});

test("a migration selects the full suite on a PR; a change in one module selects the tests that depend on it, however indirectly, and no others", () => {
  assert.deepEqual([pick(["migrations/0400_x.sql"]).full, pick(["migrations/0400_x.sql"]).tests.length], [true, universe.length]);
  assert.equal(pick(["package.json"]).full, true);
  assert.equal(pick(["scripts/run-db-tests.mjs"]).full, true);
  assert.equal(pick(["README.md"], { labels: ["full-ci"] }).full, true);
  const files = {
    "_test/db/a.test.ts": 'import { x } from "@/lib/mes/mid";',
    "_test/db/b.test.ts": 'import "./helpers"; const d = await import("@/lib/other")',
    "_test/db/c.test.ts": 'import { y } from "@/lib/lonely";',
    "_test/db/helpers.ts": 'import { z } from "@/lib/mes/deep";',
    "src/lib/mes/mid.ts": 'import { deep } from "./deep";',
    "src/lib/mes/deep.ts": "export const deep = 1;",
    "src/lib/other.ts": "export const o = 1;",
    "src/lib/lonely.ts": "export const l = 1;",
  };
  const u = ["_test/db/a.test.ts", "_test/db/b.test.ts", "_test/db/c.test.ts", "_test/db/flows.test.ts"];
  const closure = importClosure(u, (f) => files[f] ?? null);
  const sel = (changed) => selectForPr({ changed, universe: u, imports: new Map(u.map((t) => [t, new Set()])), closure }).tests;
  // deep.ts is only imported by mid.ts (a) and by the helper (b): a and b depend on it, c does not
  const deep = sel(["src/lib/mes/deep.ts"]);
  assert.ok(deep.includes("_test/db/a.test.ts") && deep.includes("_test/db/b.test.ts"), "transitive and through a helper");
  assert.ok(!deep.includes("_test/db/c.test.ts"));
  assert.ok(sel(["src/lib/lonely.ts"]).includes("_test/db/c.test.ts"));
  assert.ok(!sel(["src/lib/lonely.ts"]).includes("_test/db/a.test.ts"));
});

test("gold-flow-server/ is an agent folder; the Windows job runs only when it changes (not for its .md files, not for anything else)", () => {
  assert.equal(classify({ changed: ["gold-flow-server/host/src/AclCheck.cs"] }).cls, "agent");
  assert.equal(classify({ changed: ["gold-flow-server/README.md"] }).cls, "agent", "agent wins over docs, as for public/gold-host");
  assert.equal(serverChanged(["gold-flow-server/host/src/AclCheck.cs", "src/routes/index.tsx"]), true);
  assert.equal(serverChanged(["gold-flow-server/app/package-lock.json"]), true);
  assert.equal(serverChanged(["gold-flow-server/README.md", "docs/specs/gold-flow-server.md"]), false);
  assert.equal(serverChanged(["src/lib/x.ts", "scripts/agent-gate.mjs", ".github/workflows/ci.yml"]), false);
  assert.equal(serverChanged(["scripts/server-msix-sign.ps1"]), true, "the download package's signing runs in that job");
  assert.equal(classOfFile("scripts/server-msix-sign.ps1").cls, "agent", "it signs what admins install on the plant's servers");
  assert.equal(serverChanged([]), false);
});

test("attendance-kiosk/ is an agent folder; its mono job runs only when it changes (not for its .md files, not for anything else)", () => {
  assert.equal(classify({ changed: ["attendance-kiosk/src/Program.cs"] }).cls, "agent");
  assert.equal(classify({ changed: ["public/attendance-kiosk/GoldFlowKiosk.exe"] }).cls, "agent");
  assert.equal(classify({ changed: ["attendance-kiosk/README.md"] }).cls, "agent", "agent wins over docs, as for gold-flow-server");
  assert.equal(kioskChanged(["attendance-kiosk/kiosk.html", "src/routes/index.tsx"]), true);
  assert.equal(kioskChanged(["public/attendance-kiosk/kiosk.html"]), true);
  assert.equal(kioskChanged(["attendance-kiosk/test/kiosk.test.mjs"]), true);
  assert.equal(kioskChanged(["attendance-kiosk/README.md"]), false);
  assert.equal(kioskChanged(["src/lib/x.ts", "gold-flow-server/host/src/AclCheck.cs", ".github/workflows/ci.yml"]), false);
  assert.equal(kioskChanged(["attendance-kioskx/a.cs", "docs/attendance-kiosk/a.cs"]), false);
  assert.equal(kioskChanged([]), false);
  assert.equal(serverChanged(["attendance-kiosk/src/Program.cs"]), false, "the Windows job is not for the kiosk");
});
