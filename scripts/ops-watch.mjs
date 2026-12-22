#!/usr/bin/env node
/**
 * OPS-WATCH (the owner 30.11: "one cheap, effective mechanism that makes sure everything runs and nothing falls"): no AI in the loop, no cost.
 * Runs from .github/workflows/ops-watch.yml, read-only against the repo and the site. Checks: the latest `ci` and `Deployment checks` runs on
 * main, the site and /api/health, the age of the job heartbeats /api/health reports, and open PRs whose `ci / checks` has been red for a day.
 * One issue labelled `ops-alert` per distinct problem (the title is the problem): updated in place, closed when the check is green again.
 * Since the resilience audit (10.12.2026 #1, #3, #14) it also reaches a phone: every run POSTs to the site's /api/control/incident
 * (CRON_SECRET) its own heartbeat (the site alerts when ops-watch is silent 26 h: GitHub runs this schedule about twice a day) and every alert it holds, keyed so the site's incident
 * pipeline dedupes it (a WhatsApp to the owner once per problem, "נפתר" when the issue closes). Issues labelled `workflow-alert` belong to the
 * workflow that opened them (backup.yml, restore.yml): reconcile never closes or edits them, and they are reported to the site too.
 * The decision (`decide`, `reconcile`, `incidentPayload`) is pure: fixtures in, alerts out (scripts/ops-watch.test.mjs).
 */
import { fileURLToPath } from "node:url";

export const LABEL = "ops-alert";
export const MAIN_RED_MINUTES = 30;
export const PR_RED_HOURS = 24;
/** The open-items ledger (issue labelled ops-todo, CTO 30.11): an item still unchecked after this many days is an alert. */
export const LEDGER_DAYS = 2;
export const LEDGER_TITLE = "ops-todo: open items older than 2 days";
export const WORKFLOW_LABEL = "workflow-alert";
/**
 * Expected longest gap per heartbeat, in minutes (health.jobs). `work`: watched in work hours only (the agents and the work-hours crons
 * sleep at night); the others are watched at night too (/api/health?jobs=1 answers off hours with offHours:true). `incident` = the key the
 * site's own watchers use for the same problem, so the WhatsApp is sent once whoever sees it first. The mail pull rule of the app is 2 hours.
 */
export const JOB_LIMITS = {
  mailPull: { limit: 150, work: true, incident: "job:mailPull", label: "Mail intake pull (cron /api/control/mail-pull)" },
  printAgent: { limit: 30, work: true, incident: "job:printAgent", label: "Print agent on the plant computer" },
  // one of several print agents silent while another prints (audit #14): a PC switched off for the night or the weekend is not a fault,
  // so two days; normal (the screen and the weekly summary, no WhatsApp)
  printAgentStale: { limit: 48 * 60, work: true, incident: "job:printAgentStale", severity: "normal", label: "One print agent of the plant silent for two days (another one prints)" },
  // an hourly scheduled task: 30 minutes alerted between two good runs (audit #14); 70 = one run missed
  hashSync: { limit: 70, work: true, incident: "job:hashSync", label: "Hashavshevet sync agent on the plant computer" },
  hashQuery: { limit: 15, work: true, incident: "job:hashQuery", label: "Hashavshevet reports agent (hash-query) on the plant computer" },
  // The meals WhatsApp worker on the bots' computer polls every 20 s to 2 min; the site itself mails at 10 minutes (meals/rules/relay-watch.ts)
  mealsRelay: { limit: 15, work: true, incident: "channel:relay", label: "Meals WhatsApp worker on the bots' computer (/api/meals-relay/jobs)" },
  mealsTick: { limit: 20, work: true, incident: "cron:meals-tick", label: "Vercel cron /api/control/meals-tick" },
  nightly: { limit: 26 * 60, work: false, incident: "cron:nightly", label: "Vercel cron /api/control/nightly" },
  backup: { limit: 26 * 60, work: false, incident: "backup:nightly", label: "Nightly database backup (last OK run of backup.yml)" },
  localBackup: { limit: 36 * 60, work: false, incident: "backup:local", label: "Local backup copy on the plant computer" },
};
/** a count, not an age: notes sent to Hashavshevet more than 2 hours ago with no answer (audit #15). Any is an alert */
export const STUCK_SENT_TITLE = "Hashavshevet: delivery notes stuck in 'sent' with no answer";
export const HEALTH_TIMEOUT_TITLE = "production: /api/health could not read the heartbeats (timeout)";

/** Unchecked checkboxes of the ledger body ("- [ ] text"); a checked one ("- [x]") is done. */
export function openLedgerItems(body) {
  return String(body ?? "")
    .split(/\r?\n/)
    .map((l) => l.match(/^\s*[-*]\s+\[ \]\s+(.+?)\s*$/)?.[1])
    .filter(Boolean);
}

export const MEALS_PENDING_TITLE = "meals: WhatsApp jobs stuck in pending";
export const MEALS_WORKER_NOTICE = "Meals still run on the other WhatsApp worker, but there is no backup now.";

const minutesSince = (iso, now) => (now.getTime() - new Date(iso).getTime()) / 60000;

/** A workflow run is red when its latest finished run failed. In-progress runs are looked past: the last finished one decides. */
function latestFinished(runs) {
  return (runs ?? []).find((r) => r.status === "completed") ?? null;
}

/**
 * @param {{
 *   now: Date,
 *   mainRuns: { ci: any[], deployment: any[] },
 *   site: { rootOk: boolean, rootDetail?: string, health: { status: number, body: any } | null },
 *   prs: { number: number, title: string, url: string, draft?: boolean, ciRun: { conclusion: string | null, status: string, created_at: string, html_url: string } | null }[],
 *   ledger?: { body: string, updatedAt: string, url: string } | null,
 * }} input
 * @returns {{ title: string, body: string }[]}
 */
export function decide({ now, mainRuns, site, prs, ledger = null }) {
  const alerts = [];
  for (const [key, name] of [["ci", "ci"], ["deployment", "Deployment checks"]]) {
    const run = latestFinished(mainRuns[key]);
    if (run && ["failure", "timed_out"].includes(run.conclusion) && minutesSince(run.updated_at ?? run.created_at, now) > MAIN_RED_MINUTES) {
      alerts.push({ title: `main: "${name}" is red`, body: `The latest finished "${name}" run on main is ${run.conclusion} for more than ${MAIN_RED_MINUTES} minutes: ${run.html_url}` });
    }
  }
  if (!site.rootOk) alerts.push({ title: "production: the site does not answer", body: `GET https://gold-mes.vercel.app/ failed: ${site.rootDetail ?? "no answer"}.` });
  const h = site.health;
  if (!h || h.status !== 200 || !h.body || h.body.ok !== true) {
    alerts.push({ title: "production: /api/health is failing", body: `GET /api/health answered ${h ? h.status : "nothing"}${h?.body?.error ? ` (${h.body.error})` : ""}. 503 with db "down" means the database does not answer (kind: quota / timeout / connect).` });
  } else if (h.body.jobs === "timeout") {
    alerts.push({ title: HEALTH_TIMEOUT_TITLE, body: `GET /api/health?jobs=1 answered, but reading the heartbeats took more than 4 seconds (at ${h.body.at}). The database is slow or a table is locked.`, incident: "health:jobs-timeout" });
  } else if (h.body.jobs && typeof h.body.jobs === "object") {
    const offHours = h.body.offHours === true;
    for (const [key, { limit, work, incident, label, severity }] of Object.entries(JOB_LIMITS)) {
      if (work && offHours) continue;
      const age = h.body.jobs[key];
      if (typeof age === "number" && age > limit) {
        alerts.push({ title: `job stale: ${label}`, body: `Last heartbeat ${age} minutes ago; expected at most every ${limit} minutes${work ? " in work hours" : ""} (reported by /api/health at ${h.body.at}).`, incident, ...(severity ? { severity } : {}) });
      } else if (typeof age === "string") {
        // not a number is not "fine" (audit #14): e.g. mailPull "disconnected" = a Gmail box exists but none is connected
        alerts.push({ title: `job stale: ${label}`, body: `Heartbeat state "${age}" instead of an age (reported by /api/health at ${h.body.at}).`, incident });
      }
    }
    if (typeof h.body.jobs.stuckSent === "number" && h.body.jobs.stuckSent > 0) {
      alerts.push({ title: STUCK_SENT_TITLE, body: `${h.body.jobs.stuckSent} delivery note(s) were sent to Hashavshevet more than 2 hours ago and no result came back (reported by /api/health at ${h.body.at}). The site puts a note back in the queue after 3 hours.`, incident: "hash:stuck-sent" });
    }
    // The meals WhatsApp workers one by one (bot-box, gold-server standby). Only while another one still works: when all are silent,
    // "job stale: Meals WhatsApp worker" above is the alert. One worker down = no backup, meals still run: a separate, milder notice.
    const workers = h.body.jobs.mealsWorkers;
    const all = h.body.jobs.mealsRelay;
    if (!offHours && workers && typeof workers === "object" && typeof all === "number" && all <= JOB_LIMITS.mealsRelay.limit) {
      for (const [id, age] of Object.entries(workers)) {
        if (age === null || (typeof age === "number" && age > JOB_LIMITS.mealsRelay.limit)) {
          alerts.push({
            title: `meals worker down: ${id}`,
            body: `${MEALS_WORKER_NOTICE} Worker "${id}" ${age === null ? "was never connected to WhatsApp (waiting for the QR scan?)" : `last worked ${age} minutes ago`} (reported by /api/health at ${h.body.at}).`,
          });
        }
      }
    }
  }
  if (h && h.status === 200 && h.body?.jobs && typeof h.body.jobs === "object" && h.body.offHours !== true) {
    // the relay's own silence is already alerted by the generic job limit above (mealsRelay); here only the jobs it left pending
    const { mealsPending } = h.body.jobs;
    if (typeof mealsPending === "number" && mealsPending > 0) {
      alerts.push({ title: MEALS_PENDING_TITLE, body: `${mealsPending} meal WhatsApp job(s) have been pending for more than 10 minutes (reported by /api/health at ${h.body.at}).` });
    }
  }
  for (const pr of prs) {
    // a draft's ci / checks is red on purpose until it is marked ready (ci.yml: the DB tests wait for that)
    if (pr.draft) continue;
    const run = pr.ciRun;
    if (run && run.status === "completed" && ["failure", "timed_out"].includes(run.conclusion ?? "") && minutesSince(run.created_at, now) > PR_RED_HOURS * 60) {
      alerts.push({ title: `PR #${pr.number}: ci / checks red for more than a day`, body: `${pr.title}\n${pr.url}\nLatest ci run: ${run.html_url}` });
    }
  }
  // The ledger: items cannot be dated one by one (a checkbox has no history), so the edit date of the issue stands for them all:
  // nothing in the ledger changed for more than two days and boxes are still open.
  if (ledger) {
    const open = openLedgerItems(ledger.body);
    if (open.length && minutesSince(ledger.updatedAt, now) > LEDGER_DAYS * 24 * 60) {
      alerts.push({ title: LEDGER_TITLE, body: `יומן הפתוחים: ${open.length} פריטים פתוחים יותר מיומיים\n\n${open.map((t) => `- ${t}`).join("\n")}\n\n${ledger.url}` });
    }
  }
  return alerts;
}

/** an issue carries a label (GitHub gives labels as objects or as names) */
export const hasLabel = (issue, name) => (issue.labels ?? []).some((l) => (typeof l === "string" ? l : l?.name) === name);

/**
 * One issue per alert title. open: [{number, title, labels?}] (issues labelled ops-alert, open). An issue labelled `workflow-alert` is the
 * workflow's own (backup.yml / restore.yml open and close it): it is left out entirely, never closed as "green again".
 * @returns {{ create: {title:string, body:string}[], update: {number:number, body:string}[], close: number[] }}
 */
export function reconcile(alerts, openAll) {
  const open = openAll.filter((i) => !hasLabel(i, WORKFLOW_LABEL));
  const byTitle = new Map(open.map((i) => [i.title, i]));
  const wanted = new Set(alerts.map((a) => a.title));
  return {
    create: alerts.filter((a) => !byTitle.has(a.title)),
    update: alerts.filter((a) => byTitle.has(a.title)).map((a) => ({ number: byTitle.get(a.title).number, body: a.body })),
    close: open.filter((i) => !wanted.has(i.title)).map((i) => i.number),
  };
}

/**
 * What the site hears (POST /api/control/incident): the heartbeat, every alert held now (the site dedupes by key, so a held alert costs
 * nothing and a lost POST is made good on the next run), the open workflow-alert issues, and the keys of the issues just closed.
 * @param {{ title: string, body: string, incident?: string }[]} alerts
 * @param {{ number: number, title: string, body?: string, html_url?: string, labels?: any[] }[]} workflowOpen open issues labelled workflow-alert
 * @param {string[]} closedTitles titles of the ops-alert issues closed in this run
 * @param {string} repoUrl e.g. https://github.com/owner/repo
 */
/**
 * How loud an ops-watch alert is on the site. 13.12 21:31: the ops-todo ledger (old checklist items, not a fault) paged the owner as a new
 * incident: it is "low" (the incidents screen only). One meals worker down while another works is "normal" (no WhatsApp: meals still run).
 */
export function opsSeverity(a) {
  if (a.title === LEDGER_TITLE) return "low";
  if (a.title.startsWith("meals worker down:")) return "normal";
  return a.incident?.startsWith("backup:") || a.title.startsWith("production:") ? "critical" : "high";
}

export function incidentPayload(alerts, workflowOpen, closedTitles, repoUrl, byTitle = new Map()) {
  const out = [];
  for (const a of alerts) {
    const issue = byTitle.get(a.title);
    out.push({ key: a.incident ?? a.title, title: a.title, body: a.body.slice(0, 900), link: issue?.html_url ?? `${repoUrl}/issues?q=is%3Aopen+label%3A${LABEL}`, severity: a.severity ?? opsSeverity(a) });
  }
  for (const i of workflowOpen) out.push({ key: `workflow:${i.title}`, title: i.title, body: String(i.body ?? "").slice(0, 900), link: i.html_url ?? `${repoUrl}/issues/${i.number}`, severity: "critical" });
  return { beat: true, alerts: out, resolved: closedTitles };
}

async function main() {
  const repo = process.env.GITHUB_REPOSITORY;
  const token = process.env.GITHUB_TOKEN;
  const site = (process.env.OPS_SITE || "https://gold-mes.vercel.app").replace(/\/$/, "");
  const api = async (path, init = {}) => {
    const res = await fetch(`https://api.github.com/repos/${repo}${path}`, {
      ...init,
      headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", ...(init.body ? { "content-type": "application/json" } : {}) },
    });
    if (!res.ok) throw new Error(`GitHub ${init.method ?? "GET"} ${path} -> ${res.status}`);
    return res.status === 204 ? null : res.json();
  };
  const timed = (url) => fetch(url, { signal: AbortSignal.timeout(15000), headers: { "cache-control": "no-cache" } });

  const [ci, deployment, openPrs, runs, open, todo] = await Promise.all([
    api("/actions/workflows/ci.yml/runs?branch=main&per_page=5"),
    api("/actions/workflows/deployment-checks.yml/runs?per_page=5"),
    api("/pulls?state=open&per_page=50"),
    api("/actions/workflows/ci.yml/runs?event=pull_request&per_page=100"),
    api(`/issues?state=open&labels=${LABEL}&per_page=100`),
    api("/issues?state=open&labels=ops-todo&per_page=5"),
  ]);
  const ledgerIssue = todo.find((i) => !i.pull_request);

  let rootOk = false;
  let rootDetail = "";
  try {
    const r = await timed(`${site}/`);
    rootOk = r.status < 500;
    if (!rootOk) rootDetail = `HTTP ${r.status}`;
  } catch (e) {
    rootDetail = e instanceof Error ? e.message : String(e);
  }
  let health = null;
  try {
    const r = await timed(`${site}/api/health?jobs=1`);
    health = { status: r.status, body: await r.json().catch(() => null) };
  } catch {
    health = null;
  }

  const prs = openPrs.map((p) => ({
    number: p.number,
    title: p.title,
    url: p.html_url,
    draft: p.draft === true,
    ciRun: runs.workflow_runs.find((r) => r.head_sha === p.head.sha) ?? null,
  }));
  const alerts = decide({ now: new Date(), mainRuns: { ci: ci.workflow_runs, deployment: deployment.workflow_runs }, site: { rootOk, rootDetail, health }, prs, ledger: ledgerIssue ? { body: ledgerIssue.body ?? "", updatedAt: ledgerIssue.updated_at, url: ledgerIssue.html_url } : null });
  const issues = open.filter((i) => !i.pull_request);
  const plan = reconcile(alerts, issues);
  const byTitle = new Map(issues.map((i) => [i.title, i]));
  for (const a of plan.create) byTitle.set(a.title, await api("/issues", { method: "POST", body: JSON.stringify({ title: a.title, body: a.body, labels: [LABEL] }) }));
  for (const u of plan.update) await api(`/issues/${u.number}`, { method: "PATCH", body: JSON.stringify({ body: u.body }) });
  for (const n of plan.close) {
    await api(`/issues/${n}/comments`, { method: "POST", body: JSON.stringify({ body: "Green again: closed by ops-watch." }) });
    await api(`/issues/${n}`, { method: "PATCH", body: JSON.stringify({ state: "closed", state_reason: "completed" }) });
  }
  console.log(`[ops-watch] alerts=${alerts.length} opened=${plan.create.length} updated=${plan.update.length} closed=${plan.close.length}`);
  // the phone (audit #3): the site's incident pipeline. Without the secret (a fork, a new install) or before the route exists: a log line only
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return console.log("[ops-watch] CRON_SECRET is not set: nothing sent to the site's incident pipeline");
  const closedTitles = issues.filter((i) => plan.close.includes(i.number)).map((i) => i.title);
  const closedKeys = closedTitles.map((t) => Object.values(JOB_LIMITS).find((j) => t === `job stale: ${j.label}`)?.incident ?? (t === STUCK_SENT_TITLE ? "hash:stuck-sent" : t === HEALTH_TIMEOUT_TITLE ? "health:jobs-timeout" : t));
  const workflowOpen = issues.filter((i) => hasLabel(i, WORKFLOW_LABEL));
  const payload = incidentPayload(alerts, workflowOpen, closedKeys, `https://github.com/${repo}`, byTitle);
  try {
    const r = await fetch(`${site}/api/control/incident`, { method: "POST", signal: AbortSignal.timeout(20000), headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" }, body: JSON.stringify(payload) });
    console.log(`[ops-watch] incident pipeline: HTTP ${r.status} ${(await r.text()).slice(0, 200)}`);
  } catch (e) {
    console.log(`[ops-watch] incident pipeline not reached: ${e instanceof Error ? e.message : e}`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(`[ops-watch] ${e instanceof Error ? e.message : e}`);
    process.exit(1);
  });
}
