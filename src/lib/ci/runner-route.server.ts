/**
 * The CI runner's switch (the owner 14.12.2026; src/lib/ci/runner-route.ts has the rule). Every mail-pull tick (10 minutes in work hours, hourly
 * at night): which servers' runners are live (their hello), the repository variable CI_RUNS_ON as GitHub has it, and the one change the
 * rule asks for. Back to GitHub = an incident (WhatsApp to the owner, src/lib/incidents); runner live again = the incident closes.
 * Needs GITHUB_CI_VARS_TOKEN in Vercel: a fine-grained token for this repository with "Variables: Read and write" and nothing else. With no
 * token it does nothing (not even the database) and says so.
 */
import type { Sql } from "@/lib/db";
import { decideRoute, liveRunners, type RunnerServer } from "@/lib/ci/runner-route";

export const CI_INCIDENT_KEY = "ci:runner";
const VAR = "CI_RUNS_ON";

type Fetch = typeof fetch;
type Env = Record<string, string | undefined>;

async function readVar(repo: string, token: string, f: Fetch): Promise<string | null> {
  const r = await f(`https://api.github.com/repos/${repo}/actions/variables/${VAR}`, { headers: gh(token), signal: AbortSignal.timeout(10_000) });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`GitHub ${r.status} reading ${VAR}`);
  const j = (await r.json()) as { value?: unknown };
  return typeof j.value === "string" ? j.value : null;
}

async function writeVar(repo: string, token: string, value: string, exists: boolean, f: Fetch): Promise<void> {
  const url = exists ? `https://api.github.com/repos/${repo}/actions/variables/${VAR}` : `https://api.github.com/repos/${repo}/actions/variables`;
  const r = await f(url, { method: exists ? "PATCH" : "POST", headers: { ...gh(token), "content-type": "application/json" }, body: JSON.stringify({ name: VAR, value }), signal: AbortSignal.timeout(10_000) });
  if (!r.ok) throw new Error(`GitHub ${r.status} writing ${VAR}`);
}

function gh(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "gold-flow-ci-switch" };
}

/** one tick: "no-token" | "self" | "github" (moved) | "kept:<state>" */
export async function ciRunnerTick(sql: Sql, now: Date, opts: { fetch?: Fetch; env?: Env } = {}): Promise<string> {
  const env = opts.env ?? process.env;
  const token = env.GITHUB_CI_VARS_TOKEN?.trim();
  if (!token) return "no-token";
  const repo = env.GITHUB_CI_REPO?.trim() || "boshlatznik/GOLD_MES";
  const f = opts.fetch ?? fetch;
  // only the home plant's servers (Gold Letter's own): a customer's server that reported ci-runner could otherwise hold the jobs on a runner
  // that is not there. GITHUB_CI_PLANT_ID overrides it when the home plant is not the one with GOLD SERVER
  const { homePlantId } = await import("@/lib/mes/api/core");
  const plantId = env.GITHUB_CI_PLANT_ID?.trim() || (await homePlantId(sql));
  const rows = await sql<{ computer: string; revoked: boolean; last_hello_at: string | null; state: string | null }>`
    select s.computer, s.revoked_at is not null as revoked, to_json(s.last_hello_at)#>>'{}' as last_hello_at, s.status->'modules'->'ci-runner'->>'state' as state
    from servers s where s.plant_id = ${plantId} and s.kind = 'plant' and s.modules ? 'ci-runner'
  `;
  const servers: RunnerServer[] = rows.map((r) => ({ computer: r.computer, revoked: r.revoked, lastHelloAt: r.last_hello_at, ciState: r.state }));
  const live = liveRunners(servers, now);
  const current = await readVar(repo, token, f);
  const d = decideRoute(current, live);
  const { reportIncident, clearIncident } = await import("@/lib/incidents/incidents.server");
  if (d.set) await writeVar(repo, token, d.set, current !== null, f);
  if (d.alert === "down") {
    const last = servers.map((s) => `${s.computer}: ${s.ciState ?? "—"}`).join(", ") || "אין שרת עם התפקיד";
    await reportIncident(
      {
        area: "server",
        kind: "ci-runner-down",
        severity: "high",
        key: CI_INCIDENT_KEY,
        message: `מריץ הבדיקות ב-GOLD SERVER לא עונה (${last}). הבדיקות חזרו לרוץ ב-GitHub, על חשבון תקציב Actions`,
        fixHint: "בדיקה עצמית בתוכנת השרת ב-GOLD SERVER; היומן ב-C:\\ProgramData\\GoldFlowCI\\logs\\runner.log",
        detail: { servers: servers.map((s) => ({ computer: s.computer, state: s.ciState, lastHelloAt: s.lastHelloAt })) },
      },
      { sql, now },
    );
  }
  if (d.resolve) await clearIncident(sql, null, CI_INCIDENT_KEY, now, `runner live on ${live.join(", ")}`);
  return d.to ?? `kept:${current === null ? "unset" : current}`;
}
