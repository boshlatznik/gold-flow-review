/**
 * A plant agent that rolled back its own update (audit 10.12.2026 #7, docs/audit/2026-12-10-resilience.md). The print agent (1.7.0+),
 * hash-query (1.16.0+) and the hash-sync runner check a new version before it replaces anything and go back to the previous one when the
 * new one does not come up. They tell the site here:
 *   - one alerts_log row per event (source agent, kind agent-update-rollback, ref = who, action = the version it left), so a person sees it;
 *   - that version is not offered to that agent again for ROLLBACK_HOLD_HOURS. An agent from before this change has no rollback of its own:
 *     after going back to it, it would download the same version at its next hello.
 * Without alerts_log (migration 0305) nothing is logged or held. reportIncident (PR 507) can read these rows once it lands.
 */
import { getSql } from "@/lib/db";

export const ROLLBACK_HOLD_HOURS = 6;
export const ROLLBACK_KIND = "agent-update-rollback";

const clip = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

async function hasAlertsLog(): Promise<boolean> {
  const sql = await getSql();
  return Boolean((await sql<{ t: string | null }>`select to_regclass('alerts_log')::text as t`)[0]?.t);
}

/** the version to offer: `latest`, unless this agent rolled back from it in the last ROLLBACK_HOLD_HOURS (then its own version) */
export async function heldLatest(ref: string, running: string, latest: string): Promise<string> {
  if (!running || running === latest) return latest;
  if (!(await hasAlertsLog())) return latest;
  const sql = await getSql();
  const held = await sql`
    select 1 from alerts_log
    where source = 'agent' and kind = ${ROLLBACK_KIND} and ref = ${ref} and action = ${latest}
      and received_at > now() - make_interval(hours => ${ROLLBACK_HOLD_HOURS})
    limit 1
  `;
  return held.length ? running : latest;
}

/** records an agent's rollback event. `what` names the agent for a person ("סוכן ההדפסה"). Anything but agent-update-rollback: { ok: false } */
export async function logAgentRollback(plantId: string, ref: string, what: string, input: Record<string, unknown>): Promise<{ ok: boolean; logged?: boolean }> {
  if (clip(input.kind, 40) !== ROLLBACK_KIND) return { ok: false };
  const from = clip(input.from, 30);
  const to = clip(input.to, 30);
  const why = clip(input.why, 200);
  const computer = clip(input.computer, 80);
  const title = `${computer || ref}: ${what} חזר מגרסה ${from || "?"} לגרסה ${to || "?"} — ${why || "הגרסה החדשה לא עלתה"}`.slice(0, 300);
  console.error(`[agent] ${ROLLBACK_KIND} plant=${plantId} ref=${ref} ${from} -> ${to}: ${why}`);
  if (!(await hasAlertsLog())) return { ok: true, logged: false };
  const sql = await getSql();
  await sql`
    insert into alerts_log (id, source, kind, action, ref, title, level, project, received_at)
    values (${crypto.randomUUID()}, 'agent', ${ROLLBACK_KIND}, ${from}, ${ref}, ${title}, 'error', ${plantId}, now())
  `;
  return { ok: true, logged: true };
}
