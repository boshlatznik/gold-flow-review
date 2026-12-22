// CI minutes, audit PR-1 (CTO 1.12): the push of a merge reuses the DB tests its PR passed on the same tree, and nothing else.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { applyReuse, coveredTests, jobNameOf, recordName } from "./ci-reuse.mjs";

const T = (n) => `_test/db/t${n}.test.ts`;
const selection = (groups) => ({
  summary: "class: shared",
  full: true,
  shards: groups.map((g, i) => ({ shard: i + 1, of: groups.length, seconds: g.length * 10, tests: g.map(T).join(" ") })),
});
const timings = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [T(i), 10]));

test("a record covers its tests only on the very same tree, and only when its shard job passed", () => {
  const records = [
    { tree: "aaa", tests: [T(1), T(2)], jobPassed: true },
    { tree: "bbb", tests: [T(3)], jobPassed: true }, // another tree: main moved, or the PR changed after
    { tree: "aaa", tests: [T(4)], jobPassed: false }, // its shard did not pass
    { tree: "aaa", tests: [T(5)] }, // no proof from the API that the job passed
    null,
  ];
  assert.deepEqual([...coveredTests(records, "aaa")].sort(), [T(1), T(2)]);
  assert.equal(coveredTests(records, "").size, 0, "no tree, no reuse");
  assert.equal(coveredTests(records, "ccc").size, 0);
});

test("every selected test still runs unless it was covered: covered ones drop out, the rest are re-sharded", () => {
  const sel = selection([[1, 2, 3], [4, 5, 6], [7, 8], [9, 10]]);
  const out = applyReuse(sel, new Set([T(1), T(2), T(4), T(99)]), timings);
  const ran = out.shards.flatMap((s) => s.tests.split(" "));
  assert.deepEqual(ran.sort(), [3, 5, 6, 7, 8, 9, 10].map(T).sort(), "selected minus covered, nothing more dropped");
  assert.deepEqual(out.reused.sort(), [T(1), T(2), T(4)].sort(), "a covered test the push did not select is not counted");
  assert.equal(out.shards.length, 1, "70 recorded seconds left: one DB job, not the full suite's 4");
  assert.match(out.summary, /reused from the PR: 3 · run now: 7/);
});

test("nothing covered: the selection is returned untouched (same shards, same count)", () => {
  const sel = selection([[1, 2], [3, 4], [5], [6]]);
  const out = applyReuse(sel, new Set([T(40)]), timings);
  assert.deepEqual(out.shards, sel.shards);
  assert.deepEqual(out.reused, []);
});

test("everything covered: no DB shard, which ci / checks accepts only as an empty selection with a green select job", () => {
  const sel = selection([[1, 2], [3]]);
  const out = applyReuse(sel, new Set([T(1), T(2), T(3)]), timings);
  assert.deepEqual(out.shards, []);
  assert.equal(out.reused.length, 3);
});

test("artifact and job names pair up: db-passed-<shard>-of-<of> is the record of job \"DB tests <shard>/<of>\"", () => {
  assert.equal(recordName(2, 4), "db-passed-2-of-4");
  assert.equal(jobNameOf(recordName(2, 4)), "DB tests 2/4");
  assert.equal(jobNameOf("db-passed-x"), null);
  assert.equal(jobNameOf("something-else"), null);
});

test("record prints the tree of HEAD and the shard's tests; apply without a merge or an API runs the whole selection", () => {
  const dir = mkdtempSync(join(tmpdir(), "ci-reuse-"));
  const run = (args, env = {}) =>
    execFileSync(process.execPath, [join(process.cwd(), "scripts/ci-reuse.mjs"), ...args], { cwd: dir, encoding: "utf8", env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  const git = (...a) => execFileSync("git", a, { cwd: dir, encoding: "utf8" }).trim();
  git("init", "-q");
  git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "one");
  const rec = JSON.parse(run(["record", `${T(1)}  ${T(2)}`]));
  assert.equal(rec.tree, git("rev-parse", "HEAD^{tree}"));
  assert.deepEqual(rec.tests, [T(1), T(2)]);
  // not a merge commit (and no gh/API in this sandbox): the selection is left whole
  const sel = selection([[1, 2], [3]]);
  const file = join(dir, "select.json");
  writeFileSync(file, JSON.stringify(sel));
  run(["apply", file], { GITHUB_REPOSITORY: "owner/repo" });
  const after = JSON.parse(readFileSync(file, "utf8"));
  assert.deepEqual(after.shards, sel.shards, "any doubt: every selected test runs");
  assert.deepEqual(after.reused, []);
});
