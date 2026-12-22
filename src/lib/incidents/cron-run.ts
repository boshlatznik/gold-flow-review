/**
 * The run of one cron (/api/control/nightly, mail-pull, meals-tick) and ops-watch's report (/api/control/incident). Only dynamic imports
 * of server modules, so the route file can import it.
 */
export type CronPath = "nightly" | "mail-pull" | "meals-tick";
export type Beat = (typeof import("@/lib/incidents/incidents.server"))["beat"];

/** an incident for a cron step that failed (src/lib/incidents). Never throws */
export async function cronIncident(cron: CronPath, step: string, e: unknown, severity: "low" | "normal" | "high" | "critical" = "high"): Promise<void> {
  const { reportIncident } = await import("@/lib/incidents/incidents.server");
  await reportIncident({ area: "cron", kind: "cron-step", severity, key: `cron:${cron}:${step}`, message: `${cron} → ${step}: ${e instanceof Error ? e.message : String(e)}`, detail: { cron, step, error: e } });
}

/**
 * One run of a cron (audit 10.12.2026 #2 and #4): every step runs under `step`, so a step that throws never stops the steps after it,
 * is never swallowed into a 200, goes to Sentry (reportServerError) and is an incident (cron:<cron>:<step>). The run answers 500 with
 * ok:false and the failed steps when any failed, and its heartbeat records the error.
 */
export class CronRun {
  readonly errors: { step: string; error: string }[] = [];
  readonly cron: CronPath;
  constructor(cron: CronPath) {
    this.cron = cron;
  }
  async step<T>(name: string, fn: () => Promise<T>, fallback: T, severity: "low" | "normal" | "high" | "critical" = "high"): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      const text = e instanceof Error ? e.message : String(e);
      console.error(`[${this.cron}] ${name} failed: ${text.slice(0, 300)}`);
      this.errors.push({ step: name, error: text.slice(0, 300) });
      await cronIncident(this.cron, name, e, severity);
      try {
        // Sentry too; the incident above is this error's own, so the general server-error incident is skipped (report.server.ts)
        if (e && typeof e === "object") (e as { incident?: boolean }).incident = true;
        const { reportServerError } = await import("@/lib/error-report/report.server");
        await reportServerError(e);
      } catch {
        // reporting never stops the run
      }
      return fallback;
    }
  }
  async end(beat: Beat, body: Record<string, unknown>, opts: { beat?: boolean } = {}): Promise<Response> {
    const ok = this.errors.length === 0;
    if (opts.beat !== false) await beat(this.cron, ok ? "ok" : "error", ok ? "" : this.errors.map((x) => `${x.step}: ${x.error}`).join(" | "));
    return new Response(JSON.stringify({ ok, ...body, ...(ok ? {} : { errors: this.errors }) }), { status: ok ? 200 : 500, headers: { "content-type": "application/json" } });
  }
}

/** POST /api/control/incident (CRON_SECRET): { beat?: true, alerts?: [{ key, title, body?, link?, severity? }], resolved?: [key] } */
export async function handleIncidentPost(request: Request): Promise<Response> {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) return new Response("unauthorized", { status: 401 });
  const input = (await request.json().catch(() => null)) as unknown;
  const { opsReport } = await import("@/lib/incidents/ops-report.server");
  const r = await opsReport(input);
  return new Response(JSON.stringify(r), { status: r.ok ? 200 : 400, headers: { "content-type": "application/json" } });
}

