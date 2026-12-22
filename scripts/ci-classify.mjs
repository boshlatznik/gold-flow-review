/**
 * The class of a PR, from the files it changes (CI plan PR2, owner via CTO 24.11.2026). scripts/ci-select-tests.mjs runs the DB tests
 * the class calls for; scripts/ci-classify.test.mjs pins the rules.
 *
 *   docs       only documentation: *.md, docs/, .claude/skills/, AGENTS.md, CONTRIBUTING*            → the safety set
 *   hotfix     label "hotfix" or a title that starts "hotfix:", on what would be a feature           → safety + what it touches directly
 *   feature    the default                                                                           → safety + direct + its areas
 *   agent      the scripts that run on the plant's computers (public/hashavshevet, print-agent, ...)  → like feature (CTO 24.11: no extra flag)
 *   migration  migrations/, src/lib/db*.ts, scripts/migrat*                                          → the full suite
 *   core       (CTO 30.11) shared source: a src/lib file no area claims, vite / tsconfig, src/start, router, root, server/, vercel.json, app
 *              build scripts, and any path nothing here recognizes  → safety + every DB test that imports a changed module, directly or not
 *   shared     package.json / lock (more than its test:db list), the CI workflows (ci, nightly-tests), scripts/ci-*, scripts/run-db-tests,
 *              _test/db helpers                                                                      → the full suite
 *
 * The strongest class wins: migration = shared > core > agent > feature > hotfix > docs. A label only narrows, and only a plain feature: it never
 * skips what a path calls for. Label "full-ci" runs the full suite on any PR.
 */
import { areasOf } from "./ci-areas.mjs";

const DOCS = [/\.md$/i, /^docs\//, /^\.claude\/skills\//, /^AGENTS\.md$/, /^CONTRIBUTING/];
const MIGRATION = [/^migrations\//, /^src\/lib\/db[^/]*\.ts$/, /^scripts\/migrat/];
/**
 * gold-flow-server/ (docs/specs/gold-flow-server.md §7) is the program every server runs, and .github/workflows/server-release.yml is
 * what will publish it to them (stage 5). scripts/agent-gate.mjs holds both like any agent once a release workflow exists.
 * scripts/server-msix-sign.ps1 signs the package that workflow puts on the site for download (the owner 2.12.2026): it touches what admins
 * install on the plant's servers, so it is held the same way.
 */
const AGENT = [
  /^public\/hashavshevet\//,
  /^public\/print-agent\//,
  /^public\/legacy\/.*\.(ps1|cmd|vbs)$/,
  /^public\/backup\//,
  /^public\/(monitor|supplier-connector|tablet|gold-host)\//,
  /^gold-flow-server\//,
  /^\.github\/workflows\/server-release\.yml$/,
  /^scripts\/server-msix-sign\.ps1$/,
  // the entrance QR displays (Windows XP exe and kiosk.html): attendance-kiosk/ is the source, public/attendance-kiosk/ what the site serves
  /^attendance-kiosk\//,
  /^public\/attendance-kiosk\//,
];

/**
 * The Windows job of ci.yml (build and test the C# host, a real service install) costs Windows minutes, so it runs only when the
 * server program changes: a file under gold-flow-server/ other than a README or other .md, or the download package's signing script
 * (scripts/server-msix-sign.ps1, which that job runs). Everything else skips it (the owner 30.11, budget).
 */
export const serverChanged = (changed) => changed.some((f) => (/^gold-flow-server\//.test(f) && !/\.md$/i.test(f)) || f === "scripts/server-msix-sign.ps1");
/**
 * The Linux job of ci.yml that builds the XP kiosk with mono and decodes its QR runs only when the kiosk changes: a file under
 * attendance-kiosk/ or public/attendance-kiosk/ other than a README or other .md (CI minutes, same rule as serverChanged).
 */
export const kioskChanged = (changed) => changed.some((f) => /^(public\/)?attendance-kiosk\//.test(f) && !/\.md$/i.test(f));
/**
 * Recognized files that no DB test runs: tool scripts and other workflows (their own unit tests run in npm test on every PR), the browser,
 * build, eval and golden tests, the guide and static assets, the Android shell, editor and agent settings. Anything that is in none of the
 * lists here and in no area of scripts/ci-areas.mjs is unrecognized, and runs the full suite (CTO 24.11).
 */
const TOOLING = [
  /^scripts\//,
  /^\.github\//,
  /^_test\/(e2e|build|eval|golden|nest|fixtures)\//,
  /^_test\/[^/]+\.(ts|mjs)$/,
  /^public\/(guide|brand|fonts|film|__grok)\//,
  /^public\/[^/]+\.(svg|png|ico|jpg|webmanifest|txt)$/,
  /^android\//,
  /^\.claude\//,
  /^(eslint\.config\.mjs|\.gitignore|\.gitattributes|\.prettierrc[^/]*|startup\.sh)$/,
  /^src\/styles\.css$/,
  /\.txt$/,
];
/**
 * Full suite on a PR only for what changes the tests themselves or the way they run (CTO 30.11, Actions budget): package.json / lockfile,
 * the DB test runner and test infrastructure, the CI workflows and the scripts that select tests. Main keeps the full suite on every push.
 */
const SHARED_SCRIPTS = /^scripts\/(ci-[a-z-]+|run-db-tests)\.mjs$/;
const SHARED = [
  /^package(-lock)?\.json$/,
  /^\.github\/workflows\/(ci|nightly-tests)\.yml$/,
  SHARED_SCRIPTS,
  /^_test\/db\/register\.mjs$/,
  /^_test\/db\/(?!.*\.test\.ts$)/,
];
/**
 * "core": shared source the whole app loads (a src/lib file no area claims, the build and app scripts, vite / tsconfig, start, router, root,
 * server/, vercel.json, and any path nothing recognizes). The DB tests that import a changed module, directly or through other modules,
 * run (the import graph, scripts/ci-select-tests.mjs), plus the safety set. Before 30.11 these ran the full suite.
 */
const CORE = [
  /^scripts\/(with-app-env|app-env-plugin|copy-pglite-data|no-cache-missing-assets|server-fn-id|grok-pwa-plugin|sign-out-plan|query-stats-sql)\.mjs$/,
  /^vite\.config\.ts$/,
  /^tsconfig[^/]*\.json$/,
  /^src\/start\.tsx?$/,
  /^src\/router\.tsx?$/,
  /^src\/routes\/__root\.tsx$/,
  /^src\/routeTree\.gen\.ts$/,
  /^server\//,
  /^vercel\.json$/,
  /^\.grok\//,
];

export const RANK = { docs: 0, hotfix: 1, feature: 2, agent: 3, core: 3.5, shared: 4, migration: 4 };

/**
 * package.json changed only in the `test:db` list: every PR that adds a DB test does that, and it changes nothing the app runs. The tests
 * it adds are picked by name. Anything else in package.json (a dependency, another script) is shared.
 * @param {string} before @param {string} after the file's text at the base and at the head
 */
export function onlyTestList(before, after) {
  try {
    const a = JSON.parse(before);
    const b = JSON.parse(after);
    if (a.scripts) delete a.scripts["test:db"];
    if (b.scripts) delete b.scripts["test:db"];
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

/** the tests a `test:db` list adds, from the file's text at the base and at the head */
export function addedTests(before, after) {
  const list = (text) => {
    try {
      return String(JSON.parse(text).scripts?.["test:db"] ?? "").split(/\s+/);
    } catch {
      return [];
    }
  };
  const had = new Set(list(before));
  return list(after).filter((t) => /^_test\/db\/.*\.test\.ts$/.test(t) && !had.has(t));
}

/** the class of one file, and why. testListOnly: package.json changed only in its `test:db` list */
export function classOfFile(file, { testListOnly = false } = {}) {
  if (MIGRATION.some((re) => re.test(file))) return { cls: "migration", why: "migration or database layer" };
  if (file === "package.json" && testListOnly) return { cls: "docs", why: "only the test:db list" };
  if (SHARED.some((re) => re.test(file))) return { cls: "shared", why: "shared file" };
  if (CORE.some((re) => re.test(file))) return { cls: "core", why: "core file: the tests that import it" };
  if (/^src\/lib\//.test(file) && areasOf(file).length === 0) return { cls: "core", why: "src/lib file in no area: the tests that import it" };
  if (AGENT.some((re) => re.test(file))) return { cls: "agent", why: "script on the plant's computers" };
  if (DOCS.some((re) => re.test(file))) return { cls: "docs", why: "documentation" };
  if (areasOf(file).length || /^_test\/db\/.*\.test\.ts$/.test(file) || TOOLING.some((re) => re.test(file))) return { cls: "feature", why: "" };
  // a path the map does not know (a new folder, a new kind of file, a src file in no area): the full suite, not a guess
  return { cls: "core", why: "unrecognized path: the tests that import it" };
}

/**
 * @param {{ changed: string[], labels?: string[], title?: string, testListOnly?: boolean }} pr
 * @returns {{ cls: string, narrowed: boolean, full: boolean, forced: boolean, areas: string[], because: string[] }}
 */
export function classify({ changed, labels = [], title = "", testListOnly = false }) {
  // only package.json's test list (and docs): what it adds runs, so at least a feature
  let cls = changed.length ? "docs" : "feature";
  if (testListOnly && changed.includes("package.json")) cls = "feature";
  const because = [];
  for (const file of changed) {
    const c = classOfFile(file, { testListOnly });
    if (RANK[c.cls] > RANK[cls] || (RANK[c.cls] === RANK[cls] && c.cls === "migration")) cls = c.cls;
    if (c.cls === "migration" || c.cls === "shared") because.push(`${file} (${c.why})`);
  }
  const lower = labels.map((l) => String(l).toLowerCase());
  const hotfix = lower.includes("hotfix") || /^\s*hotfix\s*:/i.test(title);
  const narrowed = hotfix && cls === "feature";
  if (narrowed) cls = "hotfix";
  const forced = lower.includes("full-ci");
  const areas = [...new Set(changed.flatMap(areasOf))].sort();
  return { cls, narrowed, full: forced || cls === "migration" || cls === "shared", forced, areas, because };
}
