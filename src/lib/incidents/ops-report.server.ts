/**
 * ops-watch → the incident pipeline (audit 10.12.2026 #1 and #3). ops-watch (scripts/ops-watch.mjs, GitHub Actions) writes GitHub issues
 * only; nobody's phone saw main red, the site down or a backup that failed. Each run now POSTs to /api/control/incident (CRON_SECRET):
 *   { beat: true }                      its own heartbeat (cron_heartbeats "ops-watch"; meals-tick and mail-pull alert when it is silent 2 h)
 *   { alerts: [{ key, title, body?, link?, severity? }] }   a NEW ops-alert issue (or a newly seen workflow-alert issue) → reportIncident
 *   { resolved: [key] }                 an issue ops-watch closed → the incident is resolved ("נפתר")
 * A key the site's own watchers also use ("cron:…", "backup:…", "job:…", "channel:…", "health:…", "workflow:…") is kept as is, so the
 * same problem seen by both sides is ONE incident and ONE WhatsApp (whoever sees it first). Any other key is ops-watch's own (an issue
 * title) and is stored as "ops:<key>". All on the platform (no plant).
 */
import { getSql } from "@/lib/db";
import { beat, clearIncident, reportIncident } from "@/lib/incidents/incidents.server";
import { isSeverity, JOB_INCIDENT_LIMITS, type Area, type Severity } from "./rules";

export type OpsAlert = { key: string; title: string; body: string; link: string; severity: Severity };
export type OpsInput = { beat: boolean; alerts: OpsAlert[]; resolved: string[] };

/** the prefixes of keys the site's own watchers report (incidents.server.ts) */
export const SITE_KEY = /^(cron|backup|job|channel|health|workflow):/;
/** the incident key and area of an ops-watch key */
export function opsKey(key: string, title = ""): { key: string; area: Area } {
  const k = SITE_KEY.test(key) ? key : `ops:${key}`;
  if (k.startsWith("backup:") || /backup|restore/i.test(title)) return { key: k, area: "backup" };
  if (k.startsWith("job:")) return { key: k, area: JOB_INCIDENT_LIMITS[k.slice(4)]?.area ?? "agents" };
  if (k.startsWith("channel:")) return { key: k, area: "channel" };
  return { key: k, area: "cron" };
}

/** a link in the text is scrubbed to "[link]" (rules.ts scrubText): the fix line says where to look; the issue's URL stays in detail */
export const OPS_FIX = "פרטים ב־issue של ops-watch ב־GitHub (הקישור בפרטי התקלה)";

const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

/** the request body, checked; null = not an ops-watch report */
export function parseOpsInput(input: unknown): OpsInput | null {
  if (!input || typeof input !== "object") return null;
  const o = input as Record<string, unknown>;
  const alerts = (Array.isArray(o.alerts) ? o.alerts : []).slice(0, 50).flatMap((a): OpsAlert[] => {
    if (!a || typeof a !== "object") return [];
    const x = a as Record<string, unknown>;
    const key = str(x.key, 160);
    const title = str(x.title, 300);
    if (!key || !title) return [];
    const link = str(x.link, 400);
    return [{ key, title, body: str(x.body, 1000), link: /^https:\/\//.test(link) ? link : "", severity: isSeverity(x.severity) ? x.severity : "high" }];
  });
  const resolved = (Array.isArray(o.resolved) ? o.resolved : []).slice(0, 100).map((k) => str(k, 160)).filter(Boolean);
  const out = { beat: o.beat === true, alerts, resolved };
  return out.beat || alerts.length || resolved.length ? out : null;
}

export async function opsReport(input: unknown, opts: { now?: Date } = {}): Promise<{ ok: boolean; reported: number; resolved: number; error?: string }> {
  const parsed = parseOpsInput(input);
  if (!parsed) return { ok: false, reported: 0, resolved: 0, error: "nothing to report" };
  const now = opts.now ?? new Date();
  const sql = await getSql();
  if (parsed.beat) await beat("ops-watch", "ok", "", { sql, now });
  let reported = 0;
  for (const a of parsed.alerts) {
    const { key, area } = opsKey(a.key, a.title);
    const r = await reportIncident(
      { area, kind: "ops-watch", severity: a.severity, key, message: a.title, detail: { body: a.body, link: a.link }, fixHint: OPS_FIX },
      { sql, now },
    );
    if (r) reported++;
  }
  let resolved = 0;
  for (const k of parsed.resolved) if (await clearIncident(sql, null, opsKey(k).key, now, "ops-watch: green again")) resolved++;
  return { ok: true, reported, resolved };
}
