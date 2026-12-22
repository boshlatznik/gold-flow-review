#!/usr/bin/env node
/**
 * CI minutes, PR-1 of the December audit (docs/audit/architecture-2026-12.md §8; CTO 1.12): a push to main / next runs again the DB
 * tests its pull request already passed. When the pushed commit is the merge of a PR and its tree is the very tree the PR's DB shards
 * passed on (main did not move in between), those test files are not run a second time. Every other selected file still runs.
 *
 * Nothing is loosened:
 *   - a test counts as covered only if a DB shard of a `ci` pull_request run passed it on an identical tree (same code, same tests);
 *   - the shard's job must have concluded "success", read from the Actions API, not from the record alone;
 *   - any doubt (not a merge, no run, an API error, a different tree) means no reuse: the push runs its full selection, as before;
 *   - the nightly full suite (nightly-tests.yml) still runs every test every night main changed.
 *
 *   node scripts/ci-reuse.mjs record "<tests>"      on a PR DB shard: prints { tree, tests } for the artifact
 *   node scripts/ci-reuse.mjs apply select.json     on a push: drops covered tests from select.json, re-shards the rest
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { shardCount, shardTests } from "./ci-select-tests.mjs";

/** the artifact a passing PR DB shard leaves: one per shard, kept 3 days */
export const RECORD_PREFIX = "db-passed-";
export const recordName = (shard, of) => `${RECORD_PREFIX}${shard}-of-${of}`;
/** the job of that shard in the same run (ci.yml: "DB tests <shard>/<of>") */
export const jobNameOf = (artifactName) => {
  const m = /^db-passed-(\d+)-of-(\d+)$/.exec(artifactName);
  return m ? `DB tests ${m[1]}/${m[2]}` : null;
};
/** how many recent PR runs of the merged head are looked at */
export const MAX_RUNS = 5;

/** the test files a record covers on `tree`: only records of that exact tree, whose shard job passed */
export function coveredTests(records, tree) {
  const covered = new Set();
  if (!tree) return covered;
  for (const r of records) {
    if (!r || r.tree !== tree || r.jobPassed !== true || !Array.isArray(r.tests)) continue;
    for (const t of r.tests) if (typeof t === "string" && t) covered.add(t);
  }
  return covered;
}

/**
 * The push's DB jobs after reuse: the selected tests minus the covered ones, sharded again by recorded time. A remainder is a partial
 * selection, so it gets as many shards as its own time needs (shardCount), not the full suite's fixed 4, unless nothing was covered.
 */
export function applyReuse(selection, covered, timings = {}) {
  const selected = (selection.shards ?? []).flatMap((s) => String(s.tests).split(/\s+/).filter(Boolean));
  const reused = selected.filter((t) => covered.has(t));
  if (reused.length === 0) return { ...selection, reused: [] };
  const remaining = selected.filter((t) => !covered.has(t));
  const shards = remaining.length ? shardTests(remaining, shardCount(remaining, false, timings), timings) : [];
  const rows = shards.map((s, i) => ({ shard: i + 1, of: shards.length, seconds: s.seconds, tests: s.tests.join(" ") }));
  return { ...selection, shards: rows, reused, summary: `${selection.summary} · reused from the PR: ${reused.length} · run now: ${remaining.length}` };
}

const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const gh = (...args) => execFileSync("gh", args, { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });

/** the records of the PR whose merge is HEAD: newest runs first, each record marked with its shard job's real conclusion */
function loadRecords(repo) {
  let head;
  try {
    head = git("rev-parse", "--verify", "-q", "HEAD^2");
  } catch {
    return { records: [], why: "HEAD is not a merge commit" };
  }
  const runs = JSON.parse(gh("api", `repos/${repo}/actions/runs?event=pull_request&head_sha=${head}&per_page=20`)).workflow_runs ?? [];
  const ci = runs.filter((r) => r.path === ".github/workflows/ci.yml").slice(0, MAX_RUNS);
  const records = [];
  for (const run of ci) {
    const jobs = JSON.parse(gh("api", `repos/${repo}/actions/runs/${run.id}/jobs?per_page=100`)).jobs ?? [];
    const passed = new Set(jobs.filter((j) => j.conclusion === "success").map((j) => j.name));
    const arts = (JSON.parse(gh("api", `repos/${repo}/actions/runs/${run.id}/artifacts?per_page=100`)).artifacts ?? []).filter((a) => !a.expired && a.name.startsWith(RECORD_PREFIX));
    for (const a of arts) {
      const job = jobNameOf(a.name);
      if (!job || !passed.has(job)) continue;
      const dir = mkdtempSync(join(tmpdir(), "db-passed-"));
      gh("run", "download", String(run.id), "-R", repo, "-n", a.name, "-D", dir);
      for (const f of readdirSync(dir)) {
        const r = JSON.parse(readFileSync(join(dir, f), "utf8"));
        records.push({ ...r, jobPassed: true, run: run.id });
      }
    }
  }
  return { records, why: ci.length ? `${ci.length} PR run(s) of ${head.slice(0, 7)}` : `no ci run of ${head.slice(0, 7)}` };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [cmd, arg] = process.argv.slice(2);
  if (cmd === "record") {
    const tests = String(arg ?? "").split(/\s+/).filter(Boolean);
    console.log(JSON.stringify({ tree: git("rev-parse", "HEAD^{tree}"), tests }));
  } else if (cmd === "apply") {
    const selection = JSON.parse(readFileSync(arg, "utf8"));
    let out = { ...selection, reused: [] };
    let note = "";
    try {
      const repo = process.env.GITHUB_REPOSITORY;
      if (!repo) throw new Error("GITHUB_REPOSITORY is not set");
      const tree = git("rev-parse", "HEAD^{tree}");
      const { records, why } = loadRecords(repo);
      let timings = {};
      try {
        timings = JSON.parse(readFileSync("scripts/ci-timings.json", "utf8"));
      } catch {
        timings = {};
      }
      out = applyReuse(selection, coveredTests(records, tree), timings);
      note = `${why}; ${records.filter((r) => r.tree === tree).length} record(s) on this tree; reused ${out.reused.length} test file(s)`;
    } catch (err) {
      // any doubt: run the whole selection, as before this script existed
      out = { ...selection, reused: [] };
      note = `no reuse (${err instanceof Error ? err.message.split("\n")[0] : String(err)})`;
    }
    writeFileSync(arg, JSON.stringify(out));
    console.error(`[ci-reuse] ${note}`);
  } else {
    console.error("usage: ci-reuse.mjs record \"<tests>\" | apply <select.json>");
    process.exit(2);
  }
}
