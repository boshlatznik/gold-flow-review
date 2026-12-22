#!/usr/bin/env node
/**
 * The alert of the nightly run (CI plan PR3): a red night opens one issue, "Nightly full suite is red", or adds a comment to the one that
 * is open; the next green night says so on it and closes it. One issue, never one a night.
 *
 * In the workflow: NEEDS (the jobs' results, toJSON(needs)), RUN_URL, RUN_ID, REPO and GH_TOKEN. The issue is found by its title among the
 * open issues; the failed jobs (each DB shard by its name) come from the run's jobs.
 */
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const TITLE = "Nightly full suite is red";

/**
 * What to do with the issue.
 * @param {{ needs: Record<string, { result: string }>, failedJobs: string[], openIssue: number | null, runUrl: string }} input
 * @returns {{ action: "open" | "comment" | "close" | "none", body: string }}
 */
export function alertAction({ needs, failedJobs, openIssue, runUrl }) {
  const red = Object.entries(needs).filter(([name, j]) => name !== "gate" && (j.result === "failure" || j.result === "cancelled"));
  if (!red.length) return openIssue ? { action: "close", body: `Green again: ${runUrl}` } : { action: "none", body: "" };
  const jobs = failedJobs.length ? failedJobs : red.map(([name, j]) => `${name} (${j.result})`);
  const body = [`The nightly run on main is red: ${runUrl}`, "", "Failed:", ...jobs.map((j) => `- ${j}`), "", "The run's summary lists the failing tests of each DB shard. A PR's selection may have skipped them: check what merged since the last green night."].join("\n");
  return openIssue ? { action: "comment", body } : { action: "open", body };
}

const gh = (args, input) => execFileSync("gh", args, { encoding: "utf8", input });

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const repo = process.env.REPO;
  const needs = JSON.parse(process.env.NEEDS || "{}");
  const failedJobs = JSON.parse(gh(["api", `repos/${repo}/actions/runs/${process.env.RUN_ID}/jobs?per_page=100`, "--jq", '[.jobs[] | select(.conclusion == "failure" or .conclusion == "cancelled") | .name]']) || "[]");
  const open = JSON.parse(gh(["api", `repos/${repo}/issues?state=open&per_page=100`, "--jq", `[.[] | select(.pull_request == null and .title == "${TITLE}") | .number]`]) || "[]");
  const issue = open[0] ?? null;
  const { action, body } = alertAction({ needs, failedJobs, openIssue: issue, runUrl: process.env.RUN_URL ?? "" });
  if (action === "open") gh(["api", `repos/${repo}/issues`, "-f", `title=${TITLE}`, "-F", "body=@-"], body);
  if (action === "comment") gh(["api", `repos/${repo}/issues/${issue}/comments`, "-F", "body=@-"], body);
  if (action === "close") {
    gh(["api", `repos/${repo}/issues/${issue}/comments`, "-F", "body=@-"], body);
    gh(["api", "-X", "PATCH", `repos/${repo}/issues/${issue}`, "-f", "state=closed", "-f", "state_reason=completed"]);
  }
  // the night is already red through the jobs that failed; this job only reports
  console.log(`[ci-nightly-alert] ${action}${issue ? ` #${issue}` : ""}`);
}
