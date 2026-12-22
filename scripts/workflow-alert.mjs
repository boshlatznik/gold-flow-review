#!/usr/bin/env node
/**
 * One GitHub issue per failing workflow (resilience audit 10.12.2026, #13): backup.yml and restore.yml call this from an
 * `if: failure()` step (`open`) and from an `if: success()` step (`close`).
 *
 *   node scripts/workflow-alert.mjs open  "<title>" "<body>"   — opens the issue, or comments on the open one with the same title
 *   node scripts/workflow-alert.mjs close "<title>" "<body>"   — closes the open issue with that title (nothing open = nothing done)
 *
 * The issue carries the labels `ops-alert` (counted on /ops with the other alerts) and `workflow-alert`. ops-watch.mjs leaves
 * `workflow-alert` issues alone (it does not close them as "green again") and sends the incident alert once for each new one, so the
 * phone hears about a failed backup too. Env: GITHUB_TOKEN (issues: write), GITHUB_REPOSITORY. Read and written only through the REST API.
 */
import { fileURLToPath } from "node:url";

export const LABELS = ["ops-alert", "workflow-alert"];

/**
 * What to do with the issues. open: [{number, title}] — open issues labelled workflow-alert.
 * @returns {{ create?: { title: string, body: string, labels: string[] }, comment?: { number: number, body: string }, close?: number }}
 */
export function alertPlan(mode, title, body, open) {
  if (mode !== "open" && mode !== "close") throw new Error(`mode must be open or close, got ${mode}`);
  if (!title || !title.trim()) throw new Error("a title is needed");
  const same = open.find((i) => i.title === title && !i.pull_request);
  if (mode === "open") return same ? { comment: { number: same.number, body } } : { create: { title, body, labels: [...LABELS] } };
  return same ? { comment: { number: same.number, body }, close: same.number } : {};
}

async function main() {
  const [mode, title, body = ""] = process.argv.slice(2);
  const repo = process.env.GITHUB_REPOSITORY;
  const token = process.env.GITHUB_TOKEN;
  if (!repo || !token) throw new Error("GITHUB_REPOSITORY and GITHUB_TOKEN are needed");
  const api = async (path, init = {}) => {
    const res = await fetch(`https://api.github.com/repos/${repo}${path}`, {
      ...init,
      signal: AbortSignal.timeout(15_000),
      headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", ...(init.body ? { "content-type": "application/json" } : {}) },
    });
    if (!res.ok) throw new Error(`GitHub ${init.method ?? "GET"} ${path} -> ${res.status}`);
    return res.status === 204 ? null : res.json();
  };
  const open = await api(`/issues?state=open&labels=workflow-alert&per_page=100`);
  const plan = alertPlan(mode, title, body, open);
  if (plan.create) {
    const made = await api("/issues", { method: "POST", body: JSON.stringify(plan.create) });
    console.log(`[workflow-alert] opened #${made.number}: ${title}`);
  }
  if (plan.comment) await api(`/issues/${plan.comment.number}/comments`, { method: "POST", body: JSON.stringify({ body: plan.comment.body }) });
  if (plan.close) {
    await api(`/issues/${plan.close}`, { method: "PATCH", body: JSON.stringify({ state: "closed", state_reason: "completed" }) });
    console.log(`[workflow-alert] closed #${plan.close}: ${title}`);
  }
  if (!plan.create && !plan.close && plan.comment) console.log(`[workflow-alert] commented on #${plan.comment.number}: ${title}`);
  if (!plan.create && !plan.comment) console.log(`[workflow-alert] nothing open for: ${title}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    // the alert itself failing must not hide the run's own result: say so, and fail this step
    console.error(`::error::[workflow-alert] ${e instanceof Error ? e.message : e}`);
    process.exit(1);
  });
}
