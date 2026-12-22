#!/usr/bin/env node
// Where CI jobs run (the owner 14.12.2026: the Actions budget ran out; "תבנה תוכנית בדיקות ב gold server").
// A routed job runs on `${{ fromJSON(vars.CI_RUNS_ON || '"ubuntu-latest"') }}`: unset = GitHub-hosted, as before; set to
// ["self-hosted","gold-ci"] = the plant's own runner (the GOLD FLOW Server role "CI runner", WSL2 Ubuntu on GOLD SERVER).
// The plant's runner runs code from PRs on a plant computer, so a routed job may never touch a repository secret, sudo / apt, a
// browser's system packages (--with-deps) or Windows (services are installed there). This check holds every workflow to that,
// and holds the jobs below to the variable, so a job is moved on purpose and never by accident.
// Stage 2 (the owner's yes 14.12, the card's "שלב 1 ושלב 2"): the scheduled watch, the nightly backup and the read-only production query follow
// the variable too, so alerts and backups stop depending on the Actions budget. Those may use their secrets, but only in a workflow no
// pull request or push starts (schedule / workflow_dispatch only): the secret reaches the runner only from main's own file. A step that
// needs sudo (the PostgreSQL client on GitHub's machines) runs only with `if: runner.environment == 'github-hosted'`; the plant's
// runner has it built in (provision.sh).
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

export const RUNS_ON_VAR = `\${{ fromJSON(vars.CI_RUNS_ON || '"ubuntu-latest"') }}`;

/** the jobs that follow CI_RUNS_ON: no secrets, no sudo, Linux. Everything else stays on GitHub-hosted runners */
export const ROUTED = {
  "ci.yml": ["static", "select", "db", "server-core", "checks"],
  "nightly-tests.yml": ["gate", "nightly", "db", "clock", "build", "alert"],
  "deployment-checks.yml": ["code"],
};

/** stage 2: routed jobs that may use their workflow's secrets (the workflow has no pull_request / push trigger) */
export const ROUTED_TRUSTED = {
  "ops-watch.yml": ["watch"],
  "backup.yml": ["backup"],
  "db-read.yml": ["read"],
};

const UNTRUSTED_TRIGGERS = /^\s{2}(pull_request|pull_request_target|push|issue_comment|workflow_run):/m;
/** the workflow's `on:` block has no trigger a branch or a PR can fire */
export function trustedTriggers(text) {
  const on = text.match(/^on:\s*\n([\s\S]*?)^\S/m);
  return on ? !UNTRUSTED_TRIGGERS.test(on[1]) : false;
}

const SECRET = [/\bsecrets\./, "uses a repository secret"];
const SYSTEM = [
  [/\bsudo\b/, "uses sudo"],
  [/--with-deps/, "installs system packages (--with-deps)"],
  [/\bapt(-get)?\s+install\b/, "installs system packages (apt)"],
];
// the step's own condition holds runner.environment == 'github-hosted' with && only (an || could run it here anyway)
const HOSTED_ONLY = /^\s+if:(?![^\n]*\|\|)[^\n]*runner\.environment == 'github-hosted'[^\n]*$/m;

/** a job's steps, each as its lines (a step starts at "      - ") */
function steps(body) {
  const out = [];
  let cur = null;
  for (const line of body) {
    if (/^ {6}- /.test(line)) { cur = []; out.push(cur); }
    if (cur) cur.push(line);
  }
  return out.map((s) => s.join("\n"));
}

/** the jobs of one workflow: name -> { runsOn, body } (a plain two-space YAML layout, as every workflow here has) */
export function parseJobs(text) {
  const jobs = {};
  let inJobs = false;
  let cur = null;
  for (const line of text.split("\n")) {
    if (/^jobs:\s*$/.test(line)) { inJobs = true; continue; }
    if (inJobs && /^\S/.test(line)) { inJobs = false; cur = null; continue; }
    if (!inJobs) continue;
    const m = line.match(/^ {2}([A-Za-z0-9_-]+):\s*$/);
    if (m) { cur = jobs[m[1]] = { runsOn: null, body: [] }; continue; }
    if (!cur) continue;
    // comments say what a job does; only its code counts
    if (/^\s*#/.test(line)) continue;
    const r = line.match(/^ {4}runs-on:\s*(.+?)\s*$/);
    if (r) cur.runsOn = r[1];
    cur.body.push(line);
  }
  return jobs;
}

/** problems in a set of workflows: { "ci.yml": text, ... } -> string[] */
export function checkRouting(files, routed = ROUTED, trusted = routed === ROUTED ? ROUTED_TRUSTED : {}) {
  const errors = [];
  const all = {};
  for (const m of [routed, trusted]) for (const [f, jobs] of Object.entries(m)) all[f] = [...(all[f] ?? []), ...jobs];
  for (const [file, text] of Object.entries(files)) {
    const jobs = parseJobs(text);
    for (const [name, job] of Object.entries(jobs)) {
      const follows = job.runsOn === RUNS_ON_VAR;
      const mentionsVar = (job.runsOn ?? "").includes("CI_RUNS_ON");
      if (mentionsVar && !follows) errors.push(`${file} ${name}: runs-on must be exactly ${RUNS_ON_VAR}`);
      if (!follows) continue;
      if (!(all[file] ?? []).includes(name)) errors.push(`${file} ${name}: follows CI_RUNS_ON but is not in ROUTED (scripts/ci-runner-routing.mjs)`);
      const mayUseSecrets = (trusted[file] ?? []).includes(name);
      if (mayUseSecrets && !trustedTriggers(text)) errors.push(`${file} ${name}: uses secrets on the plant's runner, so the workflow may run only on schedule / workflow_dispatch`);
      const body = job.body.join("\n");
      if (!mayUseSecrets && SECRET[0].test(body)) errors.push(`${file} ${name}: ${SECRET[1]}; it can't run on the plant's runner`);
      for (const step of steps(job.body)) {
        if (HOSTED_ONLY.test(step)) continue;
        for (const [re, why] of SYSTEM) if (re.test(step)) errors.push(`${file} ${name}: ${why}; it can't run on the plant's runner (or guard the step with if: runner.environment == 'github-hosted')`);
      }
    }
    for (const name of all[file] ?? []) {
      if (!jobs[name]) errors.push(`${file} ${name}: in ROUTED but no such job`);
      else if (jobs[name].runsOn !== RUNS_ON_VAR) errors.push(`${file} ${name}: in ROUTED but runs-on is ${jobs[name].runsOn}`);
    }
  }
  for (const file of Object.keys(all)) if (!(file in files)) errors.push(`${file}: in ROUTED but not found`);
  return errors;
}

export function readWorkflows(dir = ".github/workflows") {
  const out = {};
  for (const f of readdirSync(dir)) if (/\.ya?ml$/.test(f)) out[f] = readFileSync(join(dir, f), "utf8");
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const errors = checkRouting(readWorkflows());
  for (const e of errors) console.error(e);
  if (errors.length) process.exit(1);
  console.log(`runner routing ok: ${Object.values(ROUTED).flat().length + Object.values(ROUTED_TRUSTED).flat().length} jobs follow CI_RUNS_ON`);
}
