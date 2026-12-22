import { test } from "node:test";
import assert from "node:assert/strict";
import { checkRouting, readWorkflows, RUNS_ON_VAR, parseJobs } from "./ci-runner-routing.mjs";

test("the real workflows: the routed jobs follow CI_RUNS_ON and none of them touches a secret, sudo or Windows", () => {
  assert.deepEqual(checkRouting(readWorkflows()), []);
});

test("unset variable = GitHub-hosted ubuntu-latest, as before", () => {
  assert.ok(RUNS_ON_VAR.includes(`'"ubuntu-latest"'`));
  assert.equal(JSON.parse('"ubuntu-latest"'), "ubuntu-latest");
});

const wf = (runsOn, extra = "") => `name: x\njobs:\n  a:\n    runs-on: ${runsOn}\n    steps:\n      - run: echo hi\n${extra}`;

test("a routed job that uses a secret is refused", () => {
  const errs = checkRouting({ "x.yml": wf(RUNS_ON_VAR, "        env:\n          T: ${{ secrets.TOKEN }}\n") }, { "x.yml": ["a"] });
  assert.match(errs.join("\n"), /repository secret/);
});

test("sudo, apt and --with-deps are refused on a routed job", () => {
  for (const cmd of ["sudo apt-get install -y mono", "npx playwright install --with-deps chromium", "apt install x"]) {
    const errs = checkRouting({ "x.yml": wf(RUNS_ON_VAR, `      - run: ${cmd}\n`) }, { "x.yml": ["a"] });
    assert.ok(errs.length > 0, cmd);
  }
});

test("a job listed in ROUTED that still says ubuntu-latest fails; one moved without being listed fails", () => {
  assert.match(checkRouting({ "x.yml": wf("ubuntu-latest") }, { "x.yml": ["a"] }).join(), /runs-on is ubuntu-latest/);
  assert.match(checkRouting({ "x.yml": wf(RUNS_ON_VAR) }, {}).join(), /not in ROUTED/);
});

test("a hand-written variant of the variable is refused (one spelling, one default)", () => {
  assert.match(checkRouting({ "x.yml": wf("${{ vars.CI_RUNS_ON }}") }, {}).join(), /must be exactly/);
});

test("comments don't count as code", () => {
  const jobs = parseJobs(wf(RUNS_ON_VAR, "      # sudo is not used here; secrets.X neither\n"));
  assert.deepEqual(checkRouting({ "x.yml": wf(RUNS_ON_VAR, "      # sudo and secrets.X\n") }, { "x.yml": ["a"] }), []);
  assert.equal(jobs.a.runsOn, RUNS_ON_VAR);
});

test("stage 2: a routed job may use secrets only when listed as trusted and its workflow has no pull_request / push trigger", () => {
  const wfOn = (on, extra = "") => `name: x\non:\n${on}\njobs:\n  a:\n    runs-on: ${RUNS_ON_VAR}\n    steps:\n      - run: echo \${{ secrets.T }}\n${extra}`;
  assert.deepEqual(checkRouting({ "x.yml": wfOn("  schedule:\n    - cron: '0 1 * * *'\n  workflow_dispatch:") }, {}, { "x.yml": ["a"] }), []);
  assert.match(checkRouting({ "x.yml": wfOn("  workflow_dispatch:\n  pull_request:") }, {}, { "x.yml": ["a"] }).join(), /only on schedule \/ workflow_dispatch/);
  assert.match(checkRouting({ "x.yml": wfOn("  push:\n    branches: [main]") }, {}, { "x.yml": ["a"] }).join(), /only on schedule/);
  assert.match(checkRouting({ "x.yml": wfOn("  schedule:\n    - cron: '0 1 * * *'") }, { "x.yml": ["a"] }, {}).join(), /repository secret/, "listed as plain routed: no secret");
});

test("stage 2: sudo is allowed only in a step guarded to GitHub's machines (&& only)", () => {
  const job = (step) => `name: x\non:\n  workflow_dispatch:\njobs:\n  a:\n    runs-on: ${RUNS_ON_VAR}\n    steps:\n${step}`;
  assert.deepEqual(checkRouting({ "x.yml": job("      - name: pg\n        if: steps.g.outputs.skip != '1' && runner.environment == 'github-hosted'\n        run: sudo apt-get install -y x\n") }, { "x.yml": ["a"] }, {}), []);
  assert.ok(checkRouting({ "x.yml": job("      - name: pg\n        if: always() || runner.environment == 'github-hosted'\n        run: sudo apt-get install -y x\n") }, { "x.yml": ["a"] }, {}).length > 0, "|| defeats the guard");
  assert.ok(checkRouting({ "x.yml": job("      - name: pg\n        run: sudo true\n") }, { "x.yml": ["a"] }, {}).length > 0, "unguarded");
});
