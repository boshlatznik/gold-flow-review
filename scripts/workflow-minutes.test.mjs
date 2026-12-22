// Actions-minutes guards (CTO brief 6.12): every job has a timeout, Windows workflows cancel superseded PR runs, and a production
// (main) run is never cancelled. Reads .github/workflows as text; no YAML dependency.
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

const DIR = ".github/workflows";
const files = readdirSync(DIR).filter((f) => f.endsWith(".yml"));
const read = (f) => readFileSync(`${DIR}/${f}`, "utf8");

test("every job in every workflow has timeout-minutes", () => {
  const missing = [];
  for (const f of files) {
    const jobs = read(f).split(/\njobs:\n/)[1] ?? "";
    for (const block of jobs.split(/\n(?=  [A-Za-z0-9_-]+:\n)/)) {
      if (!/^\s+runs-on:/m.test(block)) continue; // a reusable-workflow call has no runner
      const head = block.split(/\n    steps:/)[0];
      if (!/^    timeout-minutes:/m.test(head)) missing.push(`${f}: ${block.trim().split(":")[0]}`);
    }
  }
  assert.deepEqual(missing, []);
});

test("Windows-only PR workflows cancel a superseded run, but never a push to main", () => {
  for (const f of ["print-agent-check.yml", "supplier-connector.yml"]) {
    const t = read(f);
    assert.match(t, /\nconcurrency:\n/, f);
    assert.match(t, /cancel-in-progress: \$\{\{ (github\.event_name == 'pull_request'|github\.ref != 'refs\/heads\/main') \}\}/, f);
  }
});

test("deployment-checks cancels a superseded preview, never a main deployment, and falls back to a group of its own", () => {
  const t = read("deployment-checks.yml");
  assert.match(t, /group: deployment-checks-\$\{\{ github\.event\.client_payload\.git\.ref \|\| github\.run_id \}\}/);
  assert.match(t, /cancel-in-progress: \$\{\{ github\.event\.client_payload\.git\.ref != '' && github\.event\.client_payload\.git\.ref != 'main' \}\}/);
});

test("ci.yml: PR runs cancel, push runs never do, and ci / checks keeps its name", () => {
  const t = read("ci.yml");
  assert.match(t, /cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}/);
  assert.match(t, /name: ci \/ checks/);
});

test("ci.yml: draft-first flow — ready_for_review triggers, a draft runs no DB shard, and ci / checks is red on a draft", () => {
  const t = read("ci.yml");
  assert.match(t, /types: \[[^\]]*\bready_for_review\b[^\]]*\]/);
  assert.match(t, /types: \[[^\]]*\bconverted_to_draft\b[^\]]*\]/);
  // the DB shards are skipped on a draft and run otherwise (a ready PR always gets them before the gate can pass)
  assert.match(t, /needs\.select\.outputs\.shards != '\[\]' && needs\.select\.outputs\.draft != 'true'/);
  // the gate exits 1 on a draft, before any "all green" evaluation
  const gate = t.split("name: ci / checks")[1];
  assert.ok(gate.indexOf('process.env.DRAFT === "true"') > -1);
  assert.ok(gate.indexOf('process.env.DRAFT === "true"') < gate.indexOf("const bad ="));
  assert.match(gate, /process\.env\.DRAFT === "true"\) \{[\s\S]*?process\.exit\(1\);\s*\}\s*const bad =/);
});

test("deployment-checks runs for main (or an unknown branch) only, both jobs", () => {
  const t = read("deployment-checks.yml");
  const cond = /if: github\.event\.client_payload\.git\.ref == 'main' \|\| github\.event\.client_payload\.git\.ref == ''/;
  for (const job of ["code", "smoke"]) {
    const block = t.split(new RegExp(`\\n  ${job}:\\n`))[1].split(/\n  [a-z]+:\n/)[0];
    assert.match(block, cond, job);
  }
});
