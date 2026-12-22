// ci.yml (תוכנית ה־CI, PR1, 24.11.2026): העבודות רצות במקביל, הבנייה פעם אחת, ו־"ci / checks" — הבדיקה שחוקי הענף ו־release.yml
// דורשים — מחכה לכולן ונכשלת אם אחת מהן לא עברה. בדיקה של הקובץ עצמו: שם שהשתנה או עבודה שנשמטה מ־needs היו מעבירים PR שבור.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const wf = readFileSync(".github/workflows/ci.yml", "utf8");
/** העבודה לפי המפתח שלה: הטקסט עד העבודה הבאה */
const job = (key) => {
  const at = wf.search(new RegExp(`^ {2}${key}:\\s*$`, "m"));
  assert.ok(at >= 0, `job "${key}"`);
  const rest = wf.slice(at + 1);
  const next = rest.search(/^ {2}[a-z][\w-]*:\s*$/m);
  return next < 0 ? rest : rest.slice(0, next);
};
const jobKeys = () => [...wf.slice(wf.indexOf("\njobs:")).matchAll(/^ {2}([a-z][\w-]*):\s*$/gm)].map((m) => m[1]);

test("the required check keeps its name, waits for every other job, runs even when one failed, and fails unless all succeeded", () => {
  const checks = job("checks");
  assert.match(checks, /^\s+name: ci \/ checks\s*$/m, "the name branch rules and release.yml look for");
  assert.match(checks, /^\s+if: always\(\)\s*$/m, "it reports a failure, not 'skipped', when a job before it failed");
  const needs = /needs: \[([^\]]*)\]/.exec(checks)?.[1].split(",").map((s) => s.trim()) ?? [];
  assert.deepEqual([...needs].sort(), jobKeys().filter((k) => k !== "checks").sort(), "every job is in needs");
  assert.match(checks, /j\.result !== "success"/);
  assert.equal((wf.match(/name: ci \/ checks/g) ?? []).length, 1, "only one job has the required name");
});

test("everything the single job checked is still checked: types, lint, unit tests, build, build tests, targeted DB tests", () => {
  assert.match(job("static"), /npx tsc --noEmit/);
  assert.match(job("static"), /npx eslint src/);
  assert.match(job("static"), /npm test/);
  assert.match(job("static"), /vite build/);
  assert.equal((job("static").match(/npm ci/g) ?? []).length, 1, "one install for types, lint, unit tests and build");
  assert.match(job("select"), /scripts\/ci-select-tests\.mjs "\$base" --json/);
  // one file at a time (the runner spawns a process per file, in order), with a hang cut and an engine crash rerun (CI-FLAKES)
  assert.match(job("db"), /node scripts\/run-db-tests\.mjs \$TESTS/);
  assert.match(job("db"), /timeout-minutes: 15/, "a hang fails within minutes, not 30");
  assert.match(job("db"), /fromJSON\(needs\.select\.outputs\.shards\)/, "one DB job per shard the selection returns");
  assert.match(job("db"), /fail-fast: false/, "a red shard doesn't cancel the others: every failure shows");
});

test("a selection with no DB test skips the DB job: an empty matrix would fail it, and \"ci / checks\" with it (#287)", () => {
  assert.match(job("db"), /if: needs\.select\.outputs\.shards != '\[\]'/);
});

test("the site is built once: the build tests check that build, made without Sentry or secrets", () => {
  const build = job("static");
  assert.match(build, /GF_BUILT_OUTPUT: \.vercel\/output/);
  assert.ok(build.indexOf("vite build") < build.indexOf("npm run test:build"), "build before its tests");
  assert.doesNotMatch(wf, /secrets\.|SENTRY/, "no secret and no Sentry in CI");
});

test("every DB test command exits when its tests are done: PGlite's own 10 s timer kept each test file alive ~10 s after its last test", () => {
  // test:db, the PR DB job and (since 13.12) the nightly shards go through scripts/run-db-tests.mjs, whose own command carries the flag
  const runner = readFileSync("scripts/run-db-tests.mjs", "utf8");
  assert.match(runner, /"--test", "--test-force-exit"/, "the runner's command");
  const direct = readFileSync(".github/workflows/nightly-tests.yml", "utf8").split("\n").filter((l) => l.includes("register.mjs --test"));
  for (const c of direct) assert.match(c, /--test-force-exit/, c.trim().slice(0, 120));
  const viaRunner = [
    JSON.parse(readFileSync("package.json", "utf8")).scripts["test:db"],
    ...[".github/workflows/ci.yml", ".github/workflows/nightly-tests.yml"].flatMap((f) => readFileSync(f, "utf8").split("\n").filter((l) => /^\s*node scripts\/run-db-tests\.mjs/.test(l))),
  ];
  assert.equal(viaRunner.length, 3, "test:db, the PR DB job and the nightly shards");
  for (const c of viaRunner) assert.match(c, /node scripts\/run-db-tests\.mjs /, c.trim().slice(0, 80));
});

test("a docs or hotfix PR passes the required check like any other: the DB job is skipped only when the selection has no DB test, and only then is that a pass", () => {
  const checks = job("checks");
  assert.match(checks, /SHARDS: \$\{\{ needs\.select\.outputs\.shards \}\}/);
  assert.match(checks, /process\.env\.SHARDS === "\[\]" && needs\.select\?\.result === "success"/);
  assert.match(checks, /name === "db" && noDb && j\.result === "skipped"/);
});

test("minutes: a pull request cancels its superseded run, main / next pushes never cancel, and pr-review / backmerge stay cheap", () => {
  assert.match(wf, /cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}/);
  const review = readFileSync(".github/workflows/pr-review.yml", "utf8");
  assert.match(review, /cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}/);
  assert.doesNotMatch(review, /types: \[[^\]]*synchronize/, "no review run per push");
  assert.match(readFileSync(".github/workflows/backmerge.yml", "utf8"), /if: vars\.BACKMERGE == '1'/);
});

test("a docs-only PR skips the static job, and that skip passes the required check only with a green selection saying code=false", () => {
  assert.match(job("static"), /if: needs\.select\.outputs\.code == 'true'/);
  const checks = job("checks");
  assert.match(checks, /process\.env\.CODE === "false" && needs\.select\?\.result === "success"/);
  assert.match(checks, /name === "static" && noCode && j\.result === "skipped"/);
  assert.match(wf, /CI_DOCS_SKIP: \$\{\{ github\.event_name == 'pull_request'/, "only on pull_request events: main runs everything");
});

test("GOLD FLOW Server: the Windows host job and the Linux core job run only when gold-flow-server/ changed", () => {
  const win = job("server-host");
  assert.match(win, /runs-on: windows-latest/);
  assert.match(win, /if: needs\.select\.outputs\.server == 'true'/, "Windows minutes only for a server change");
  assert.match(win, /--locked-mode/, "NuGet restore from the lock files");
  assert.match(win, /npm ci --ignore-scripts/, "no install script runs");
  assert.match(win, /GF_REQUIRE_WINDOWS = "1"/, "the Windows tests must run, not be passed over");
  assert.match(win, /GoldFlowServer\.Host\.Tests\.exe/);
  assert.match(job("select"), /server=\$\{r\.server \? "true" : "false"\}/);
  assert.match(job("select"), /server: \$\{\{ steps\.select\.outputs\.server \}\}/);
  const linux = job("server-core");
  // Linux: GitHub-hosted ubuntu-latest, or the plant's Linux runner through CI_RUNS_ON (scripts/ci-runner-routing.mjs); never Windows
  assert.match(linux, /runs-on: (ubuntu-latest|\$\{\{ fromJSON\(vars\.CI_RUNS_ON \|\| '"ubuntu-latest"'\) \}\})\n/);
  assert.match(linux, /if: needs\.select\.outputs\.server == 'true'/);
  assert.match(linux, /npm ci --prefix gold-flow-server\/app --ignore-scripts/);
  assert.match(linux, /node --test "gold-flow-server\/test\/\*\.test\.mjs"/);
  const checks = job("checks");
  assert.match(checks, /process\.env\.SERVER !== "true" && needs\.select\?\.result === "success"/, "skipped passes only when nothing of the server changed");
  assert.match(checks, /\(name === "server-host" \|\| name === "server-core"\) && noServer && j\.result === "skipped"/);
});

/** the agent gate: a step of select since 13.12 (code review: its own job cost a billed minute on every run) */
const agentStep = () => {
  const select = job("select");
  const at = select.indexOf("- name: Scripts of the plant's computers need the owner's yes");
  assert.ok(at > 0, "the agent gate step in select");
  const rest = select.slice(at + 1);
  const next = rest.search(/^\s+- (name|uses):/m);
  return next < 0 ? rest : rest.slice(0, next);
};

test("the agent gate reads the PR body from the environment (the owner's quoted yes), never interpolated into the script", () => {
  const gate = agentStep();
  assert.match(gate, /PR_BODY: \$\{\{ github\.event_name == 'pull_request' && github\.event\.pull_request\.body \|\| '' \}\}/);
  assert.doesNotMatch(gate.split("run: |")[1] ?? "", /\$\{\{/, "no expression inside the script");
});

// audit PR-1 (CTO 1.12): the push of a merge does not run again the DB tests its PR passed on the same tree — and nothing is loosened
test("a push reuses the merged PR's passed DB tests only through scripts/ci-reuse.mjs, after the normal selection", () => {
  const select = job("select");
  const run = select.slice(select.indexOf("name: Class, areas and DB tests")).split("run: |")[1] ?? "";
  assert.ok(run.includes("ci-select-tests.mjs") && run.indexOf("ci-select-tests.mjs") < run.indexOf("ci-reuse.mjs apply"), "reuse trims the selection; it never replaces it");
  assert.match(run, /if \[ "\$EVENT" = "push" \]; then node scripts\/ci-reuse\.mjs apply select\.json/, "only on a push, never on a PR");
  assert.match(select, /EVENT: \$\{\{ github\.event_name \}\}/);
  // read-only: it can see runs and artifacts, it cannot write anything
  assert.match(select, /permissions:\s*\n\s+contents: read\s*\n\s+actions: read\s*\n/);
  assert.doesNotMatch(wf, /actions: write|contents: write/);
  assert.match(wf, /^permissions:\s*\n\s+contents: read\s*$/m, "the workflow default stays read-only");
});

test("each PR DB shard records what it passed, and only after its tests passed (a failed step skips the record)", () => {
  const db = job("db");
  const tests = db.indexOf("node scripts/run-db-tests.mjs $TESTS");
  const record = db.indexOf("node scripts/ci-reuse.mjs record");
  const upload = db.indexOf("actions/upload-artifact@v4");
  assert.ok(tests > 0 && tests < record && record < upload, "tests, then the record, then the upload");
  const after = db.slice(tests);
  assert.doesNotMatch(after, /if: (always|failure)\(\)|continue-on-error/, "a red shard leaves no record");
  assert.equal((after.match(/if: github\.event_name == 'pull_request'/g) ?? []).length, 2, "recorded on PRs only");
  assert.match(after, /name: db-passed-\$\{\{ matrix\.shard \}\}-of-\$\{\{ matrix\.of \}\}/, "the name ci-reuse.mjs pairs with the job");
  assert.match(after, /retention-days: 3/, "tiny, and gone in 3 days");
});

test("the required check and the full nightly suite are unchanged: every test still runs before or at merge, and every night", () => {
  const checks = job("checks");
  assert.match(checks, /name === "db" && noDb && j\.result === "skipped"/, "a skipped DB job passes only with an empty selection");
  assert.doesNotMatch(checks, /reuse/, "reuse adds no exception to the gate");
  const nightly = readFileSync(".github/workflows/nightly-tests.yml", "utf8");
  assert.match(nightly, /node scripts\/ci-nightly-shards\.mjs/, "the nightly runs the whole test:db list in shards");
  assert.match(readFileSync("scripts/ci-nightly-shards.mjs", "utf8"), /shardTests\(nightlyTests\(universe\), n, timings\)/);
});

// CI round 2 (CTO 1.12): a draft runs select, build and the agent gate; the DB shards wait for "ready for review". The gate stays:
// a PR can't merge without the full selected DB run on its final head
test("a draft runs no DB shard, and marking it ready (or back to draft) runs the workflow again on its head", () => {
  assert.match(wf, /types: \[[^\]]*\bready_for_review\b[^\]]*\]/, "ready for review starts the full run");
  assert.match(wf, /types: \[[^\]]*\bconverted_to_draft\b[^\]]*\]/, "back to draft turns the check red again");
  assert.match(wf, /types: \[[^\]]*\bsynchronize\b[^\]]*\]/, "every push to a ready PR runs again: the DB run is on the final head");
  assert.match(job("db"), /if: needs\.select\.outputs\.shards != '\[\]' && needs\.select\.outputs\.draft != 'true'/);
  assert.match(job("select"), /draft: \$\{\{ steps\.draft\.outputs\.draft \}\}/);
  assert.match(job("select"), /DRAFT_EVENT: \$\{\{ github\.event_name == 'pull_request' && github\.event\.pull_request\.draft && 'true' \|\| 'false' \}\}/, "a push is never a draft");
  assert.doesNotMatch(agentStep(), /draft/, "the agent gate runs on a draft too");
  // a draft gets types only (the owner 13.12): the static job runs, and every step after Types waits for ready
  const stat = job("static");
  assert.doesNotMatch(stat.slice(0, stat.indexOf("- name: Types")), /draft/, "the static job itself runs on a draft");
  for (const step of ["Lint (site code)", "Unit tests", "Build", "Build tests (on this build)"]) {
    const body = stat.slice(stat.indexOf(`- name: ${step}\n`));
    assert.match(body.split(/\n\s+- (?:name|uses|run):/)[0], /if: needs\.select\.outputs\.draft != 'true'/, `${step} waits for ready`);
  }
  assert.doesNotMatch(stat.slice(stat.indexOf("- name: Types"), stat.indexOf("- name: Lint")), /if:/, "types run on a draft");
});

test("a draft can never pass ci / checks: it fails before any skip is excused, so only a ready run can turn it green", () => {
  const checks = job("checks");
  assert.match(checks, /DRAFT: \$\{\{ needs\.select\.outputs\.draft \}\}/);
  const draftAt = checks.indexOf('if (process.env.DRAFT === "true")');
  const badAt = checks.indexOf("const bad = Object.entries(needs)");
  assert.ok(draftAt > 0 && draftAt < badAt, "the draft rule comes first");
  assert.match(checks.slice(draftAt, badAt), /process\.exit\(1\)/);
  // run the gate's own script: a draft with every job green or skipped still fails; the same run marked ready passes
  const script = /node -e '\n([\s\S]*?)\n\s*'\s*$/m.exec(checks)?.[1];
  assert.ok(script, "the gate script");
  const run = (env, needs) => {
    try {
      execFileSync(process.execPath, ["-e", script], { input: JSON.stringify(needs), env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "pipe"] });
      return 0;
    } catch (e) {
      return e.status;
    }
  };
  const ok = { result: "success" };
  const needs = { static: ok, select: ok, db: { result: "skipped" }, "server-core": { result: "skipped" }, "server-host": { result: "skipped" } };
  const shards = JSON.stringify([{ shard: 1, of: 1, tests: "_test/db/flows.test.ts" }]);
  assert.equal(run({ DRAFT: "true", SHARDS: shards, CODE: "true", SERVER: "false" }, needs), 1, "draft, DB skipped: red");
  assert.equal(run({ DRAFT: "true", SHARDS: "[]", CODE: "true", SERVER: "false" }, needs), 1, "draft, nothing selected: still red");
  assert.equal(run({ DRAFT: "false", SHARDS: shards, CODE: "true", SERVER: "false" }, needs), 1, "ready, DB selected but skipped: red");
  assert.equal(run({ DRAFT: "false", SHARDS: shards, CODE: "true", SERVER: "false", AGENT: "success" }, { ...needs, db: ok }), 0, "ready, DB passed: green");
  assert.equal(run({ DRAFT: "false", SHARDS: "[]", CODE: "true", SERVER: "false", AGENT: "success" }, needs), 0, "ready, nothing selected: green as before");
  // the agent gate (a continue-on-error step of select): its outcome alone turns the check red
  assert.equal(run({ DRAFT: "false", SHARDS: "[]", CODE: "true", SERVER: "false", AGENT: "failure" }, needs), 1, "agent gate red: red");
  assert.equal(run({ DRAFT: "false", SHARDS: "[]", CODE: "true", SERVER: "false" }, needs), 1, "agent gate outcome missing: red");
});

test("the draft state is read live from the API, the event's payload only as the fallback (#323: ready 6 s after a push got no ready run)", () => {
  const select = job("select");
  const step = select.slice(select.indexOf("- name: Draft?"), select.indexOf("- uses: actions/checkout@v5"));
  assert.match(step, /gh api "repos\/\$GITHUB_REPOSITORY\/pulls\/\$PR_NUMBER" --jq '\.draft'/);
  assert.match(step, /if \[ "\$live" = "true" \] \|\| \[ "\$live" = "false" \]; then DRAFT="\$live"; fi/, "only a real answer replaces the payload");
  assert.match(step, /DRAFT="\$DRAFT_EVENT"/, "the payload is the default");
  assert.doesNotMatch(step.split("run: |")[1] ?? "", /\$\{\{/, "no expression inside the script");
  assert.match(select, /permissions:\s*\n\s+contents: read\s*\n\s+actions: read\s*\n(\s+#.*\n)?\s+pull-requests: read\s*\n/, "read only");
  assert.doesNotMatch(wf, /pull-requests: write/);
});

test("attendance kiosk: a Linux job with mono runs only when attendance-kiosk/ changed, and a skip passes the required check only then", () => {
  const kiosk = job("attendance-kiosk");
  assert.match(kiosk, /runs-on: ubuntu-latest/, "no Windows minutes: the XP exe is built with mono against pinned .NET 2.0 references");
  assert.match(kiosk, /if: needs\.select\.outputs\.kiosk == 'true'/);
  assert.match(kiosk, /mono-mcs mono-runtime/);
  assert.match(kiosk, /npm ci --prefix attendance-kiosk --ignore-scripts/, "test dependencies from the folder's own lockfile, no install script");
  assert.match(kiosk, /GF_REQUIRE_MONO: "1"/, "the C# tests must run in CI, not be skipped");
  assert.match(kiosk, /playwright install --with-deps chromium/);
  assert.match(kiosk, /GF_REQUIRE_BROWSER: "1"/, "the Chromium test must run in CI, not be skipped");
  assert.match(kiosk, /node --test "attendance-kiosk\/test\/\*\.test\.mjs"/);
  assert.match(job("select"), /kiosk=\$\{r\.kiosk \? "true" : "false"\}/);
  assert.match(job("select"), /kiosk: \$\{\{ steps\.select\.outputs\.kiosk \}\}/);
  const checks = job("checks");
  assert.match(checks, /needs: \[[^\]]*attendance-kiosk\]/);
  assert.match(checks, /KIOSK: \$\{\{ needs\.select\.outputs\.kiosk \}\}/);
  assert.match(checks, /process\.env\.KIOSK !== "true" && needs\.select\?\.result === "success"/);
  assert.match(checks, /name === "attendance-kiosk" && noKiosk && j\.result === "skipped"/);
  // the gate's own script: a failed kiosk job is red, a skipped one is green only when the selection said kiosk=false
  const script = /node -e '\n([\s\S]*?)\n\s*'\s*$/m.exec(checks)?.[1];
  const run = (env, needs) => {
    try {
      execFileSync(process.execPath, ["-e", script], { input: JSON.stringify(needs), env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "pipe"] });
      return 0;
    } catch (e) {
      return e.status;
    }
  };
  const ok = { result: "success" };
  const base = { static: ok, select: ok, db: ok, "server-core": { result: "skipped" }, "server-host": { result: "skipped" } };
  const env = { DRAFT: "false", SHARDS: "[]", CODE: "true", SERVER: "false", AGENT: "success" };
  assert.equal(run({ ...env, KIOSK: "false" }, { ...base, "attendance-kiosk": { result: "skipped" } }), 0, "no kiosk change: skipped is green");
  assert.equal(run({ ...env, KIOSK: "true" }, { ...base, "attendance-kiosk": { result: "skipped" } }), 1, "a kiosk change whose job did not run is red");
  assert.equal(run({ ...env, KIOSK: "true" }, { ...base, "attendance-kiosk": { result: "failure" } }), 1);
  assert.equal(run({ ...env, KIOSK: "true" }, { ...base, "attendance-kiosk": ok }), 0);
});
