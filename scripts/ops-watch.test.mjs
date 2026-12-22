import assert from "node:assert/strict";
import { test } from "node:test";
import { decide, reconcile, openLedgerItems, incidentPayload, opsSeverity, JOB_LIMITS, LEDGER_TITLE, MEALS_PENDING_TITLE, STUCK_SENT_TITLE, HEALTH_TIMEOUT_TITLE, WORKFLOW_LABEL } from "./ops-watch.mjs";

const now = new Date("2026-12-01T10:00:00Z");
const ago = (min) => new Date(now.getTime() - min * 60000).toISOString();
const run = (conclusion, minAgo, status = "completed") => ({ status, conclusion, created_at: ago(minAgo), updated_at: ago(minAgo), html_url: "https://x/run" });
const green = { ci: [run("success", 5)], deployment: [run("success", 5)] };
const okSite = { rootOk: true, health: { status: 200, body: { ok: true, db: "ok", at: now.toISOString(), jobs: { mailPull: 5, printAgent: 2, hashSync: 3 } } } };
const titles = (a) => a.map((x) => x.title);

test("everything green: no alerts", () => {
  assert.deepEqual(decide({ now, mainRuns: green, site: okSite, prs: [] }), []);
});

test("main: a red run older than 30 minutes alerts, a fresher one does not, a running one is looked past", () => {
  assert.deepEqual(titles(decide({ now, mainRuns: { ci: [run("failure", 45)], deployment: [run("failure", 10)] }, site: okSite, prs: [] })), ['main: "ci" is red']);
  assert.deepEqual(titles(decide({ now, mainRuns: { ci: [run(null, 1, "in_progress"), run("failure", 90)], deployment: [] }, site: okSite, prs: [] })), ['main: "ci" is red']);
  assert.deepEqual(decide({ now, mainRuns: { ci: [run(null, 1, "in_progress"), run("success", 90)], deployment: [run("cancelled", 99)] }, site: okSite, prs: [] }), []);
});

test("production: no answer, and a failing health endpoint, each alert on their own", () => {
  const down = decide({ now, mainRuns: green, site: { rootOk: false, rootDetail: "timeout", health: null }, prs: [] });
  assert.deepEqual(titles(down), ["production: the site does not answer", "production: /api/health is failing"]);
  const db = decide({ now, mainRuns: green, site: { rootOk: true, health: { status: 503, body: { ok: false, db: "down", error: "quota" } } }, prs: [] });
  assert.deepEqual(titles(db), ["production: /api/health is failing"]);
  assert.match(db[0].body, /503.*quota/);
});

test("jobs: only a heartbeat older than its limit alerts; null (none connected) and missing jobs (night) do not", () => {
  const site = (jobs) => ({ rootOk: true, health: { status: 200, body: { ok: true, at: "t", ...(jobs ? { jobs } : {}) } } });
  const stale = decide({ now, mainRuns: green, site: site({ mailPull: JOB_LIMITS.mailPull.limit + 1, printAgent: JOB_LIMITS.printAgent.limit, hashSync: 999 }), prs: [] });
  assert.deepEqual(titles(stale), [`job stale: ${JOB_LIMITS.mailPull.label}`, `job stale: ${JOB_LIMITS.hashSync.label}`]);
  assert.deepEqual(decide({ now, mainRuns: green, site: site({ mailPull: null, printAgent: null, hashSync: null }), prs: [] }), []);
  assert.deepEqual(decide({ now, mainRuns: green, site: site(undefined), prs: [] }), []);
});

test("jobs: the meals WhatsApp worker (incident 29–30.11) is watched; a fresh or switched-off worker does not alert", () => {
  const site = (jobs) => ({ rootOk: true, health: { status: 200, body: { ok: true, at: "t", jobs } } });
  const base = { mailPull: 5, printAgent: 2, hashSync: 3 };
  assert.deepEqual(titles(decide({ now, mainRuns: green, site: site({ ...base, mealsRelay: 1440 }), prs: [] })), [`job stale: ${JOB_LIMITS.mealsRelay.label}`]);
  assert.deepEqual(decide({ now, mainRuns: green, site: site({ ...base, mealsRelay: 1 }), prs: [] }), []);
  assert.deepEqual(decide({ now, mainRuns: green, site: site({ ...base, mealsRelay: null }), prs: [] }), []);
});

test("jobs: two meals workers (30.11, GOLD-SERVER standby): one down = its own notice; all down = only the stale alert; all fine = nothing", () => {
  const site = (jobs) => ({ rootOk: true, health: { status: 200, body: { ok: true, at: "t", jobs } } });
  const base = { mailPull: 5, printAgent: 2, hashSync: 3 };
  // the primary works, the standby is gone (or never scanned): one notice per worker, not the "all silent" alert
  assert.deepEqual(titles(decide({ now, mainRuns: green, site: site({ ...base, mealsRelay: 1, mealsWorkers: { "bot-box": 1, "gold-server": 40 } }), prs: [] })), ["meals worker down: gold-server"]);
  assert.deepEqual(titles(decide({ now, mainRuns: green, site: site({ ...base, mealsRelay: 1, mealsWorkers: { "bot-box": 1, "gold-server": null } }), prs: [] })), ["meals worker down: gold-server"]);
  assert.deepEqual(titles(decide({ now, mainRuns: green, site: site({ ...base, mealsRelay: 2, mealsWorkers: { "bot-box": 300, "gold-server": 2 } }), prs: [] })), ["meals worker down: bot-box"]);
  // both silent: only the one stale alert
  assert.deepEqual(titles(decide({ now, mainRuns: green, site: site({ ...base, mealsRelay: 60, mealsWorkers: { "bot-box": 60, "gold-server": 90 } }), prs: [] })), [`job stale: ${JOB_LIMITS.mealsRelay.label}`]);
  assert.deepEqual(decide({ now, mainRuns: green, site: site({ ...base, mealsRelay: 1, mealsWorkers: { "bot-box": 1, "gold-server": 3 } }), prs: [] }), []);
});

test("PRs: red ci for more than a day alerts, per PR; red for less, green or still running do not", () => {
  const pr = (number, ciRun) => ({ number, title: `t${number}`, url: "u", ciRun });
  const alerts = decide({ now, mainRuns: green, site: okSite, prs: [pr(1, run("failure", 25 * 60)), pr(2, run("failure", 3 * 60)), pr(3, run("success", 50 * 60)), pr(4, run(null, 50 * 60, "in_progress")), pr(5, null)] });
  assert.deepEqual(titles(alerts), ["PR #1: ci / checks red for more than a day"]);
});

test("reconcile: new problem opens, same problem updates the same issue, a green problem closes it", () => {
  const open = [{ number: 7, title: "a" }, { number: 8, title: "b" }];
  const plan = reconcile([{ title: "a", body: "A2" }, { title: "c", body: "C" }], open);
  assert.deepEqual(plan, { create: [{ title: "c", body: "C" }], update: [{ number: 7, body: "A2" }], close: [8] });
  assert.deepEqual(reconcile([], []), { create: [], update: [], close: [] });
});

test("ledger: open boxes in an issue nobody touched for over two days make one alert with the Hebrew line; fresher, or all checked, do not", () => {
  const body = "## מחכה להבעלים\n- [ ] אישור הגירה\n- [x] בוצע\n## ארוחות\n- [ ] בדיקה ביום ראשון";
  assert.deepEqual(openLedgerItems(body), ["אישור הגירה", "בדיקה ביום ראשון"]);
  const run = (ledger) => decide({ now, mainRuns: green, site: okSite, prs: [], ledger });
  const old = run({ body, updatedAt: ago(3 * 24 * 60), url: "https://x/issues/9" });
  assert.deepEqual(titles(old), [LEDGER_TITLE]);
  assert.ok(old[0].body.startsWith("יומן הפתוחים: 2 פריטים פתוחים יותר מיומיים"));
  assert.deepEqual(run({ body, updatedAt: ago(47 * 60), url: "u" }), [], "edited within two days");
  assert.deepEqual(run({ body: "- [x] a\n- [X] b", updatedAt: ago(9 * 24 * 60), url: "u" }), [], "nothing open");
  assert.deepEqual(run(null), [], "no ledger issue");
  // the title never carries the count, so the same issue is updated, not a new one each time the number changes
  const fewer = run({ body: "- [ ] a", updatedAt: ago(3 * 24 * 60), url: "u" });
  assert.equal(fewer[0].title, old[0].title);
});

test("meals: a WhatsApp job pending over 10 minutes alerts (the relay's own silence is the generic job limit)", () => {
  const siteWith = (jobs) => ({ rootOk: true, health: { status: 200, body: { ok: true, at: "t", jobs } } });
  const run = (jobs) => decide({ now, mainRuns: green, site: siteWith(jobs), prs: [] });
  assert.deepEqual(titles(run({ mealsRelay: 5, mealsPending: 18 })), [MEALS_PENDING_TITLE], "the real miss of 30.11: 18 jobs pending");
  assert.deepEqual(run({ mealsRelay: 5, mealsPending: 0 }), []);
  assert.deepEqual(run({ mealsRelay: null, mealsPending: 0 }), [], "no enabled plant: nothing to watch");
  assert.deepEqual(titles(run({ mealsRelay: 20 * 60, mealsPending: 0 })), [`job stale: ${JOB_LIMITS.mealsRelay.label}`], "silence: the generic limit");
});

test("a draft PR is red on purpose until it is marked ready (ci.yml, CTO 1.12): no alert for it, the same PR ready is alerted", () => {
  const red = { conclusion: "failure", status: "completed", created_at: new Date(now.getTime() - 48 * 3600_000).toISOString(), html_url: "https://x/run" };
  const site = okSite;
  const pr = { number: 7, title: "wip", url: "https://x/pr/7", ciRun: red };
  assert.deepEqual(decide({ now, mainRuns: green, site, prs: [{ ...pr, draft: true }] }).map((a) => a.title), []);
  assert.deepEqual(decide({ now, mainRuns: green, site, prs: [{ ...pr, draft: false }] }).map((a) => a.title), ["PR #7: ci / checks red for more than a day"]);
});

test("audit 10.12 #1 #14 #15: crons, backups and stuck notes are watched; a state that is not a number alerts; off hours only the night jobs", () => {
  const site = (jobs, extra = {}) => ({ rootOk: true, health: { status: 200, body: { ok: true, at: "t", jobs, ...extra } } });
  const base = { mailPull: 5, printAgent: 2, hashSync: 3 };
  // the hourly Hashavshevet task: 60 minutes between two runs is fine now (it alerted at 30), one missed run is not
  assert.deepEqual(decide({ now, mainRuns: green, site: site({ ...base, hashSync: 65 }), prs: [] }), []);
  assert.deepEqual(titles(decide({ now, mainRuns: green, site: site({ ...base, hashSync: 71 }), prs: [] })), [`job stale: ${JOB_LIMITS.hashSync.label}`]);
  const night = decide({ now, mainRuns: green, site: site({ ...base, nightly: 27 * 60, backup: 30 * 60, mealsTick: 400, printAgent: 900, localBackup: 37 * 60 }, { offHours: true }), prs: [] });
  assert.deepEqual(titles(night), [`job stale: ${JOB_LIMITS.nightly.label}`, `job stale: ${JOB_LIMITS.backup.label}`, `job stale: ${JOB_LIMITS.localBackup.label}`], "off hours: the agents and the work-hours crons are not judged");
  assert.deepEqual(night.map((a) => a.incident), ["cron:nightly", "backup:nightly", "backup:local"], "the site's own keys, so one WhatsApp per problem");
  assert.deepEqual(titles(decide({ now, mainRuns: green, site: site({ ...base, mailPull: "disconnected" }), prs: [] })), [`job stale: ${JOB_LIMITS.mailPull.label}`]);
  assert.deepEqual(titles(decide({ now, mainRuns: green, site: site({ ...base, stuckSent: 2 }), prs: [] })), [STUCK_SENT_TITLE]);
  assert.deepEqual(titles(decide({ now, mainRuns: green, site: site("timeout"), prs: [] })), [HEALTH_TIMEOUT_TITLE]);
});

test("workflow-alert issues (backup.yml / restore.yml) are the workflow's own: never closed, edited or duplicated by reconcile", () => {
  const open = [
    { number: 7, title: "workflow failed: Backup", labels: [{ name: "ops-alert" }, { name: WORKFLOW_LABEL }] },
    { number: 8, title: "old problem", labels: [{ name: "ops-alert" }] },
  ];
  assert.deepEqual(reconcile([], open), { create: [], update: [], close: [8] });
  assert.deepEqual(reconcile([{ title: "workflow failed: Backup", body: "x" }], open).update, [], "not edited either");
});

test("audit 10.12 #3: the site hears every held alert (it dedupes), the open workflow alerts, the closed keys and the heartbeat", () => {
  const alerts = [{ title: `job stale: ${JOB_LIMITS.nightly.label}`, body: "b", incident: "cron:nightly" }, { title: 'main: "ci" is red', body: "c" }];
  const byTitle = new Map([['main: "ci" is red', { html_url: "https://github.com/o/r/issues/9" }]]);
  const p = incidentPayload(alerts, [{ number: 7, title: "workflow failed: Backup", body: "run x", html_url: "https://github.com/o/r/issues/7" }], ["backup:nightly"], "https://github.com/o/r", byTitle);
  assert.equal(p.beat, true);
  assert.deepEqual(p.alerts.map((a) => [a.key, a.severity]), [["cron:nightly", "high"], ['main: "ci" is red', "high"], ["workflow:workflow failed: Backup", "critical"]]);
  assert.equal(p.alerts[1].link, "https://github.com/o/r/issues/9");
  assert.deepEqual(p.resolved, ["backup:nightly"]);
});

test("13.12 19:31: an office PC switched off for the evening is not 'print agent stale'; one silent two days is, as normal (no WhatsApp)", () => {
  const site = (jobs) => ({ rootOk: true, health: { status: 200, body: { ok: true, at: "t", jobs } } });
  const base = { mailPull: 5, printAgent: 2, hashSync: 3 };
  const evening = decide({ now, mainRuns: green, site: site({ ...base, printAgentStale: 381 }), prs: [] });
  assert.ok(!evening.some((a) => a.title.includes("print agent")), "before: 'job stale: Print agent' at 381 minutes, a WhatsApp to the owner");
  const dead = decide({ now, mainRuns: green, site: site({ ...base, printAgentStale: 49 * 60 }), prs: [] });
  const a = dead.find((x) => x.incident === "job:printAgentStale");
  assert.ok(a);
  const payload = incidentPayload([a], [], [], "https://github.com/o/r");
  assert.equal(payload.alerts[0].severity, "normal");
});

test("13.12 21:31: the ops-todo ledger is not a page (low), one meals worker down is normal, a backup or production alert is critical", () => {
  const p = incidentPayload([{ title: LEDGER_TITLE, body: "- [ ] x" }, { title: "meals worker down: gold-server", body: "b" }, { title: "job stale: x", body: "b", incident: "backup:local" }, { title: "job stale: y", body: "b", incident: "job:hashSync" }], [], [], "https://github.com/o/r");
  assert.deepEqual(p.alerts.map((a) => a.severity), ["low", "normal", "critical", "high"], "before: the ledger was high, a WhatsApp to the owner");
  assert.equal(opsSeverity({ title: "production: ci on main is red" }), "critical");
});
