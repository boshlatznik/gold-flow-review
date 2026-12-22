// The nightly full suite (CI plan PR3, decision B): only when main changed, the whole suite in balanced shards, and one alert issue that
// opens on a red night and closes on the next green one.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { alertAction, TITLE } from "./ci-nightly-alert.mjs";
import { nightlyShards, nightlyTests } from "./ci-nightly-shards.mjs";
import { dbTestUniverse, SHARDS } from "./ci-select-tests.mjs";

const wf = readFileSync(".github/workflows/nightly-tests.yml", "utf8");
const job = (key) => {
  const at = wf.search(new RegExp(`^ {2}${key}:\\s*$`, "m"));
  assert.ok(at >= 0, `job "${key}"`);
  const rest = wf.slice(at + 1);
  const next = rest.search(/^ {2}[a-z][\w-]*:\s*$/m);
  return next < 0 ? rest : rest.slice(0, next);
};
const green = { gate: { result: "success" }, nightly: { result: "success" }, db: { result: "success" }, build: { result: "success" }, browser: { result: "skipped" } };

test("the full suite runs every night main changed (not after every push), and nothing runs when it didn't", () => {
  assert.match(wf, /cron: "30 21 \* \* 0-4,6"/);
  assert.doesNotMatch(wf, /^\s+push:/m, "decision B: not after every push to main");
  assert.match(job("gate"), /-30 hours/);
  for (const k of ["nightly", "db", "build", "browser"]) assert.match(job(k), /needs\.gate\.outputs\.changed == 'true'/, k);
  assert.match(job("browser"), /needs\.gate\.outputs\.weekly == 'true'/, "the browser tests stay weekly");
  assert.match(job("db"), /fromJSON\(needs\.gate\.outputs\.shards\)/);
  assert.match(job("db"), /fail-fast: false/);
  assert.match(job("db"), /node scripts\/run-db-tests\.mjs \$TESTS/, "the same runner as the PR shards: a hang is named, a crash runs once more");
});

test("the shards hold every test of test:db once, foreign-order included (its fixture is in git), balanced by recorded time", () => {
  const universe = dbTestUniverse(JSON.parse(readFileSync("package.json", "utf8")));
  const timings = JSON.parse(readFileSync("scripts/ci-timings.json", "utf8"));
  const rows = nightlyShards(universe, timings);
  assert.equal(rows.length, SHARDS);
  const all = rows.flatMap((r) => r.tests.split(" "));
  assert.equal(new Set(all).size, all.length, "no test twice");
  assert.deepEqual([...all].sort(), nightlyTests(universe).sort());
  assert.ok(all.some((t) => t.includes("foreign-order")), "foreign-order runs at night too");
  const secs = rows.map((r) => r.seconds);
  assert.ok(Math.max(...secs) - Math.min(...secs) <= Math.max(...Object.values(timings)), `balanced: ${secs}`);
});

test("a full-suite shard stays well under the 15-minute step limit of ci.yml (PR 551: 4 shards of 904 recorded s timed out)", () => {
  const universe = dbTestUniverse(JSON.parse(readFileSync("package.json", "utf8")));
  const timings = JSON.parse(readFileSync("scripts/ci-timings.json", "utf8"));
  const ci = readFileSync(".github/workflows/ci.yml", "utf8");
  const limit = Number(/- name: DB tests \(PGlite\)\n\s+timeout-minutes: (\d+)/.exec(ci)?.[1]) * 60;
  assert.ok(limit > 0, "the DB step limit is found in ci.yml");
  const worst = Math.max(...nightlyShards(universe, timings).map((r) => r.seconds));
  assert.ok(worst <= limit * 0.85, `the slowest shard is ${worst} s of recorded time, the step limit ${limit} s: raise SHARDS`);
});

test("a red night opens one issue, or comments on the one that is open; a green night closes it; a green night with none does nothing", () => {
  const red = { ...green, db: { result: "failure" } };
  const runUrl = "https://example.test/run/1";
  const opened = alertAction({ needs: red, failedJobs: ["full DB suite 2/4"], openIssue: null, runUrl });
  assert.equal(opened.action, "open");
  assert.match(opened.body, /full DB suite 2\/4/);
  assert.match(opened.body, /example\.test\/run\/1/);
  assert.equal(alertAction({ needs: red, failedJobs: [], openIssue: 12, runUrl }).action, "comment");
  assert.match(alertAction({ needs: red, failedJobs: [], openIssue: 12, runUrl }).body, /- db \(failure\)/, "the job results when the run's jobs aren't known");
  assert.equal(alertAction({ needs: { ...green, build: { result: "cancelled" } }, failedJobs: [], openIssue: null, runUrl }).action, "open", "a cancelled job (a timeout) is red too");
  assert.deepEqual(alertAction({ needs: green, failedJobs: [], openIssue: 12, runUrl }), { action: "close", body: `Green again: ${runUrl}` });
  assert.equal(alertAction({ needs: green, failedJobs: [], openIssue: null, runUrl }).action, "none");
  assert.equal(TITLE, "Nightly full suite is red");
});

test("the alert runs after every job, even a failed one, and only it may write issues; no secrets", () => {
  const alert = job("alert");
  assert.match(alert, /needs: \[gate, nightly, db, clock, build, browser\]/);
  assert.match(alert, /if: always\(\) && needs\.gate\.outputs\.changed == 'true'/);
  assert.match(alert, /issues: write/);
  assert.equal((wf.match(/issues: write/g) ?? []).length, 1, "only the alert job");
  assert.match(wf, /^permissions:\s*\n\s+contents: read/m, "read-only by default");
  assert.doesNotMatch(wf, /secrets\./);
});
