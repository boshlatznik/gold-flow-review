#!/usr/bin/env node
/**
 * PR CI (spec 02, .github/workflows/ci.yml): which DB tests to run for the files a PR changed. The full suite is ~35 minutes and runs
 * before each promotion to main (release.yml) and on Friday nights, not on every PR.
 *
 *   node scripts/ci-select-tests.mjs <base-ref>     prints the test files, space separated; the reason goes to stderr
 *
 * The universe is what package.json `test:db` registers. A DB test is picked when
 *   - it is itself in the diff;
 *   - it imports a changed file under src/ (`@/…` with or without the extension, or the folder's index);
 *   - its name is the changed file's name (hash-guard.ts <-> hash-guard.test.ts).
 * A change to the test helpers, migrations, package.json or the database layer, nothing matching, or more than CAP matches (a core file
 * that almost every test imports) runs the fixed smoke set instead, plus the tests picked by name.
 *
 * CI plan PR2 (owner via CTO, 24.11.2026): on top of that, the class of the PR (scripts/ci-classify.mjs) and the areas it touches
 * (scripts/ci-areas.mjs). Migration and shared changes run the full suite in shards; every other class runs the safety set, what the
 * changed files point at, and the tests of the areas they are in. CI_SELECT_MODE=legacy (repository variable) is the switch back to the
 * selection above, unchanged, without a revert.
 *
 *   node scripts/ci-select-tests.mjs <base-ref> --json   { cls, narrowed, full, areas, tests, shards, summary } for ci.yml
 *     (PR_LABELS: JSON array of the PR's labels, PR_TITLE: its title, CI_SELECT_MODE: legacy or empty)
 */
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { areasOf, areaTests } from "./ci-areas.mjs";
import { addedTests, classify, kioskChanged, onlyTestList, serverChanged } from "./ci-classify.mjs";

export const SMOKE = ["flows", "agent-poll", "stale-chunk", "monitor", "backup"].map((n) => `_test/db/${n}.test.ts`);
export const CAP = 40;
/** always runs, in every class: the smoke set and the public-route guard of the P0 (#136) */
export const SAFETY = [...SMOKE, "_test/db/client-stability.test.ts"];
/** areas whose tests always run when a PR touches them, in every class (Hashavshevet / export and the sync with the old system) */
export const NEVER_SKIP = ["hash", "legacy"];
export const SHARDS = 5;
/**
 * a selection longer than this (recorded seconds) is split, up to SHARDS: about this long per DB job. 360 (was 180, audit PR-1): a shard
 * pays ~30 s of setup and its minutes are rounded up, so a small selection split in many jobs cost more minutes for little wall time
 */
export const SHARD_TARGET_S = 360;

/** how many DB jobs: the full suite always SHARDS; otherwise one per SHARD_TARGET_S of recorded time, at most SHARDS */
export function shardCount(tests, full, timings = {}) {
  if (full) return SHARDS;
  const known = Object.values(timings).filter((v) => v > 0).sort((a, b) => a - b);
  const median = known.length ? known[Math.floor(known.length / 2)] : 1;
  const seconds = tests.reduce((sum, t) => sum + (timings[t] > 0 ? timings[t] : median), 0);
  return Math.min(SHARDS, Math.max(1, Math.ceil(seconds / SHARD_TARGET_S)));
}
/**
 * Tests that run whenever a family of code changes, even if no test imports the changed file directly. delivery-cartons failed on main for days
 * (a stale expectation after 477363b9) because nothing in the PRs that touched delivery or stock code selected it.
 */
export const LINKED = [
  { when: /^src\/lib\/mes\/(api\/)?(delivery|deliveries|stock|supply|ship)|^src\/lib\/mes\/(pallet-api|box-api)\.ts$|^src\/lib\/mes\/rules\/(delivery|supply|stock|ship)|^src\/routes\/(_app\/)?(ship|supplier-sign|dispatch)|^src\/routes\/(n|s)\.\$|^src\/components\/(stock|delivery|ship)/, tests: ["_test/db/delivery-cartons.test.ts"] },
  // ספק חיצוני (ext_routes) וסינון הספקים לפי ספק: כל שינוי בקוד שלהם מריץ את הבדיקות שלהם, גם בלי ייבוא ישיר (נוסף עם P1)
  { when: /^src\/lib\/mes\/(api\/(ext-[a-z]+|truck-plan|week-plan|dispatch|deliveries-plan|stock|station|core|stages|machine-break|home|ship-scan|pallet-reopen)|subcontract-hook|driver-app\.server|truck-plan\.server|plant-stages|pallet-api|box-api|traits-api)\.ts$|^src\/lib\/mes\/rules\/ext-|^src\/modules\/purchasing\/|^src\/components\/(ext-section|manage-stages)/, tests: ["_test/db/ext-routing.test.ts", "_test/db/ext-schema-guard.test.ts", "_test/db/ext-po.test.ts", "_test/db/ext-return.test.ts", "_test/db/ext-scan.test.ts", "_test/db/ext-scope.test.ts", "_test/db/ext-truck.test.ts", "_test/db/ext-truck-guard.test.ts", "_test/db/supplier-scope.test.ts"] },
  // משלוחים לספק על המשאית (P4): הסידור היומי והשבועי ואפליקציית הנהג — רק כשקוד התכנון, המשלוחים או הנהג משתנה (לא סריקה במחסן)
  { when: /^src\/lib\/mes\/(api\/(ext-shipments|truck-plan|week-plan|dispatch|deliveries-plan)|driver-app\.server|truck-plan\.server)\.ts$/, tests: ["_test/db/day-plan.test.ts", "_test/db/week-plan.test.ts", "_test/db/driver-app.test.ts"] },
];
const BROAD = [/^_test\/db\/(?!.*\.test\.ts$)/, /^migrations\//, /^package(-lock)?\.json$/, /^src\/lib\/db(-types\.check)?\.ts$/, /^scripts\/migrat/];

/** the test files `test:db` runs, from the package.json script (globs of one folder expanded) */
export function dbTestUniverse(pkg, root = ".") {
  const out = [];
  for (const token of String(pkg.scripts?.["test:db"] ?? "").split(/\s+/)) {
    if (!/^_test\/db\/.*\.test\.ts$/.test(token)) continue;
    if (!token.includes("*")) {
      out.push(token);
      continue;
    }
    const dir = token.slice(0, token.lastIndexOf("/"));
    for (const f of readdirSync(join(root, dir))) if (f.endsWith(".test.ts")) out.push(`${dir}/${f}`);
  }
  return [...new Set(out)];
}

/** the `@/…` specifiers a test imports, static or dynamic */
export function importsOf(text) {
  const out = new Set();
  for (const m of text.matchAll(/(?:from|import\s*\(|import)\s*["'](@\/[^"']+)["']/g)) out.add(m[1]);
  return out;
}

const specOf = (file) => "@/" + file.replace(/^src\//, "").replace(/\.(tsx?|mjs)$/, "");

/**
 * Tests that never touch the database (rules, books, source guards). They are cheap, so ci / checks runs all of them on every PR,
 * not only when a changed file points at them (i18n-books failed on main because nothing in its PR matched it).
 * A test counts as DB-free when its source has no database or API-layer import and no getSql / asUser / raw(.
 * @param {string[]} universe @param {(file: string) => string} read
 */
export function noDbTests(universe, read) {
  const usesDb = /@\/lib\/db"|@\/lib\/mes\/api"|from "@\/lib\/mes\/[a-z-]+-api"|getSql|asUser|raw\(/;
  return universe.filter((t) => !usesDb.test(read(t)));
}

/**
 * @param {{ changed: string[], universe: string[], imports: Map<string, Set<string>>, always?: string[] }} input
 * @returns {{ tests: string[], reason: string }}
 */
export function selectTests({ changed, universe, imports, always = [] }) {
  const r = pickTests({ changed, universe, imports });
  const extra = always.filter((t) => universe.includes(t) && !r.tests.includes(t));
  return extra.length ? { tests: [...r.tests, ...extra].sort(), reason: `${r.reason}; plus ${extra.length} DB-free test(s) that always run` } : r;
}

function pickTests({ changed, universe, imports }) {
  const known = new Set(universe);
  const byName = new Set();
  const byImport = new Set();
  let broad = false;
  for (const f of changed) {
    if (known.has(f)) {
      byName.add(f);
      continue;
    }
    if (BROAD.some((re) => re.test(f))) broad = true;
    for (const link of LINKED) if (link.when.test(f)) for (const t of link.tests) if (known.has(t)) byName.add(t);
    const name = basename(f).replace(/\.[^.]+$/, "");
    for (const t of universe) if (basename(t) === `${name}.test.ts`) byName.add(t);
    if (!f.startsWith("src/")) continue;
    const spec = specOf(f);
    const stem = spec.replace(/\/index$/, "");
    for (const t of universe) {
      for (const i of imports.get(t) ?? []) if (i === spec || i === stem || i === `${spec}/index`) byImport.add(t);
    }
  }
  const smoke = SMOKE.filter((t) => known.has(t));
  const matched = new Set([...byName, ...byImport]);
  if (broad) return { tests: [...new Set([...smoke, ...byName])], reason: "a helper, migration, package or database-layer change: smoke set" };
  if (matched.size === 0) return { tests: smoke, reason: "no DB test matches the changed files: smoke set" };
  if (matched.size > CAP) return { tests: [...new Set([...smoke, ...byName])], reason: `${matched.size} tests import the changed files (cap ${CAP}): smoke set, the full suite runs before release` };
  return { tests: [...matched].sort(), reason: `${matched.size} test file(s) match the changed files` };
}

/** what the changed files point at directly: the tests themselves, by name, by import, and the LINKED families */
function direct({ changed, universe, imports }) {
  const known = new Set(universe);
  const byName = new Set();
  const byImport = new Set();
  for (const f of changed) {
    if (known.has(f)) {
      byName.add(f);
      continue;
    }
    for (const link of LINKED) if (link.when.test(f)) for (const t of link.tests) if (known.has(t)) byName.add(t);
    const name = basename(f).replace(/\.[^.]+$/, "");
    for (const t of universe) if (basename(t) === `${name}.test.ts`) byName.add(t);
    if (!f.startsWith("src/")) continue;
    const spec = specOf(f);
    const stem = spec.replace(/\/index$/, "");
    for (const t of universe) for (const i of imports.get(t) ?? []) if (i === spec || i === stem || i === `${spec}/index`) byImport.add(t);
  }
  return { byName, byImport };
}

/**
 * The import graph (CTO 30.11): for each DB test, every module it loads directly or through other modules (`@/…` and relative imports,
 * static and dynamic), as the same `@/…` specifiers `importsOf` returns. A change in a shared module then selects every test that depends
 * on it, however far down. Modules outside the repo (packages) are not followed.
 * @param {string[]} universe @param {(file: string) => string | null} read file text, or null if missing
 * @returns {Map<string, Set<string>>}
 */
export function importClosure(universe, read) {
  const EXT = ["", ".ts", ".tsx", ".mjs", ".js", "/index.ts", "/index.tsx"];
  const resolve = (spec, from) => {
    const base = spec.startsWith("@/") ? join("src", spec.slice(2)) : normalize(join(dirname(from), spec));
    for (const e of EXT) if (/\.(tsx?|mjs|js)$/.test(base + e) && read(base + e) != null) return base + e;
    return null;
  };
  const deps = new Map();
  const depsOf = (file) => {
    if (deps.has(file)) return deps.get(file);
    const found = new Set();
    deps.set(file, found);
    const text = read(file) ?? "";
    for (const m of text.matchAll(/(?:from|import\s*\(|import)\s*["'](@\/[^"']+|\.{1,2}\/[^"']+)["']/g)) {
      const r = resolve(m[1], file);
      if (r) found.add(r);
    }
    return found;
  };
  const out = new Map();
  for (const t of universe) {
    const seen = new Set();
    const stack = [t];
    while (stack.length) for (const d of depsOf(stack.pop())) if (!seen.has(d)) (seen.add(d), stack.push(d));
    const specs = new Set();
    for (const f of seen) if (f.startsWith("src/")) (specs.add(specOf(f)), specs.add(specOf(f).replace(/\/index$/, "")));
    out.set(t, specs);
  }
  return out;
}

/**
 * The DB tests for a PR by its class (scripts/ci-classify.mjs).
 * @param {{ changed: string[], universe: string[], imports: Map<string, Set<string>>, always?: string[], labels?: string[], title?: string, mode?: string }} input
 * @returns {{ cls: string, narrowed: boolean, full: boolean, areas: string[], tests: string[], reason: string }}
 */
export function selectForPr({ changed, universe, imports, always = [], labels = [], title = "", mode = "", testListOnly = false, added = [], fanOut = false, closure = null }) {
  if (mode === "legacy") {
    const r = selectTests({ changed, universe, imports, always });
    return { cls: "legacy", narrowed: false, full: false, areas: [], tests: r.tests, reason: `CI_SELECT_MODE=legacy: ${r.reason}` };
  }
  const c = classify({ changed, labels, title, testListOnly });
  const base = { cls: c.cls, narrowed: c.narrowed, full: c.full, areas: c.areas };
  if (c.full) {
    const why = c.forced ? 'label "full-ci"' : c.because.slice(0, 3).join(", ") + (c.because.length > 3 ? ` and ${c.because.length - 3} more` : "");
    return { ...base, tests: [...universe].sort(), reason: `full suite: ${why}` };
  }
  const known = new Set(universe);
  const safety = [...SAFETY, ...always].filter((t) => known.has(t));
  if (c.cls === "docs") return { ...base, tests: [...new Set(safety)].sort(), reason: "documentation only: the safety set" };
  if (c.cls === "core" && closure) {
    // shared source: every test that depends on a changed module, however indirectly (no cap: a widely used module runs its dependents)
    const { byName, byImport } = direct({ changed: [...changed, ...added], universe, imports: closure });
    const areas = c.areas.filter((a) => NEVER_SKIP.includes(a));
    const tests = [...new Set([...safety, ...byName, ...byImport, ...areaTests(areas, universe)])].sort();
    return { ...base, tests, reason: `core: safety set + ${byName.size} by name + ${byImport.size} that import a changed module (import graph)` };
  }
  const { byName, byImport } = direct({ changed: [...changed, ...added], universe, imports });
  const unmapped = changed.filter((f) => f.startsWith("src/") && !known.has(f) && areasOf(f).length === 0);
  // a core file almost every test imports: the areas cover it; outside any area there is nothing to narrow to, so the full suite
  if (byImport.size > CAP && unmapped.length) return { ...base, full: true, tests: [...universe].sort(), reason: `${byImport.size} tests import ${unmapped[0]}, which is in no area: full suite` };
  const imported = byImport.size > CAP ? [] : [...byImport];
  // the tests of every touched area only with the fan-out on (CI_AREA_FANOUT=1): measured on the last 60 PRs it doubles a feature PR's DB
  // tests (median 57 -> 114 files) and its DB runner time about 7x. Hashavshevet and the sync always run; a hotfix never fans out
  // over CAP the import fan-out is dropped, so the areas stand in for it, fan-out switch or not
  const areas = (fanOut && c.cls !== "hotfix") || byImport.size > CAP ? c.areas : c.areas.filter((a) => NEVER_SKIP.includes(a));
  const tests = [...new Set([...safety, ...byName, ...imported, ...areaTests(areas, universe)])].sort();
  const parts = [`${byName.size + imported.length} direct`, areas.length ? `areas ${areas.join(", ")}` : "", byImport.size > CAP ? `import fan-out over ${CAP} left to the areas` : ""].filter(Boolean);
  return { ...base, tests, reason: `${c.cls}${c.narrowed ? " (narrowed)" : ""}: safety set + ${parts.join(" + ")}` };
}

/**
 * Split tests into n shards of about the same time (the longest first, each to the lightest shard). A test with no recorded time
 * counts as the median of the recorded ones.
 * @param {string[]} tests @param {number} n @param {Record<string, number>} timings seconds per test file
 */
export function shardTests(tests, n, timings = {}) {
  const known = Object.values(timings).filter((v) => v > 0).sort((a, b) => a - b);
  const median = known.length ? known[Math.floor(known.length / 2)] : 1;
  const cost = (t) => (timings[t] > 0 ? timings[t] : median);
  const shards = Array.from({ length: Math.max(1, n) }, () => ({ tests: [], seconds: 0 }));
  for (const t of [...tests].sort((a, b) => cost(b) - cost(a) || a.localeCompare(b))) {
    const lightest = shards.reduce((m, s) => (s.seconds < m.seconds ? s : m));
    lightest.tests.push(t);
    lightest.seconds += cost(t);
  }
  return shards.filter((s) => s.tests.length).map((s) => ({ tests: s.tests.sort(), seconds: Math.round(s.seconds) }));
}

/** documentation only: nothing that builds, runs or ships changed (package.json, even its test list, counts as code) */
export function isDocsOnly({ cls, forced = false, changed }) {
  return cls === "docs" && !forced && changed.length > 0 && !changed.includes("package.json");
}

/** "class: hotfix (narrowed) · areas: ship, driver · tests: 7" */
export function summaryLine(r, shards) {
  return [`class: ${r.cls}${r.narrowed ? " (narrowed)" : ""}`, `areas: ${r.areas.length ? r.areas.join(", ") : "none"}`, `tests: ${r.tests.length}`, shards > 1 ? `shards: ${shards}` : ""].filter(Boolean).join(" · ");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const base = process.argv[2] || "origin/main";
  const json = process.argv.includes("--json");
  const changed = execFileSync("git", ["diff", "--name-only", `${base}...HEAD`], { encoding: "utf8" }).split("\n").filter(Boolean);
  const universe = dbTestUniverse(JSON.parse(readFileSync("package.json", "utf8")));
  const imports = new Map(universe.map((t) => [t, importsOf(readFileSync(t, "utf8"))]));
  const always = noDbTests(universe, (t) => readFileSync(t, "utf8"));
  if (!json) {
    const { tests, reason } = selectTests({ changed, universe, imports, always });
    console.error(`[ci-select-tests] ${changed.length} changed file(s); ${reason}`);
    console.log(tests.join(" "));
  } else {
    let labels = [];
    try {
      labels = JSON.parse(process.env.PR_LABELS || "[]");
    } catch {
      labels = [];
    }
    // package.json at the base: changed only in its test:db list?
    let before = "";
    try {
      before = execFileSync("git", ["show", `${base}:package.json`], { encoding: "utf8" });
    } catch {
      before = "";
    }
    const after = readFileSync("package.json", "utf8");
    const testListOnly = changed.includes("package.json") && Boolean(before) && onlyTestList(before, after);
    const added = testListOnly ? addedTests(before, after) : [];
    const closure = importClosure(universe, (f) => {
      try {
        return readFileSync(f, "utf8");
      } catch {
        return null;
      }
    });
    const r = selectForPr({ changed, universe, imports, closure, always, labels, title: process.env.PR_TITLE ?? "", mode: process.env.CI_SELECT_MODE ?? "", testListOnly, added, fanOut: process.env.CI_AREA_FANOUT === "1" });
    let timings = {};
    try {
      timings = JSON.parse(readFileSync("scripts/ci-timings.json", "utf8"));
    } catch {
      timings = {};
    }
    // a PR that changes only documentation (CI_DOCS_SKIP=1, set by ci.yml on pull_request events only) runs no heavy job: no DB shard, no
    // types / lint / build. On main the same change still runs everything. "full-ci" and a package.json change never count as docs only.
    const docsOnly = process.env.CI_DOCS_SKIP === "1" && isDocsOnly({ cls: r.cls, forced: labels.map((l) => String(l).toLowerCase()).includes("full-ci"), changed });
    const shards = docsOnly ? [] : shardTests(r.tests, shardCount(r.tests, r.full, timings), timings);
    console.error(`[ci-select-tests] ${changed.length} changed file(s); ${r.reason}${docsOnly ? "; docs only: no heavy job" : ""}`);
    console.log(JSON.stringify({ ...r, docsOnly, server: serverChanged(changed), kiosk: kioskChanged(changed), shards: shards.map((s, i) => ({ shard: i + 1, of: shards.length, seconds: s.seconds, tests: s.tests.join(" ") })), summary: summaryLine(r, shards.length) }));
  }
}
