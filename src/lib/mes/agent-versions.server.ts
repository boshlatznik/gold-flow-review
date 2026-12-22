/**
 * Plant agent versions: reads what the agents already send, writes nothing.
 *   print agent + connector → print_agents.version (hello), hash-query → its heartbeat in the temp store (version, computer, at),
 *   gold-host → meal_relay_workers.version (hello / the `v` of each poll).
 * Not reported today (see the PR): hash-sync.ps1 sends its version in `hello` but the site does not keep it; run.ps1 sends none.
 */
import type { Sql } from "@/lib/db";
import { plantHasModule } from "@/lib/mes/api/core";
import { GOLD_HOST_VERSION } from "@/lib/mes/rules/gold-host";
import { AGENT_VERSION } from "@/lib/mes/rules/agent-wait";
import { CONNECTOR_VERSION } from "@/lib/mes/rules/remote-printer";
import type { AgentVersionRow } from "@/lib/mes/rules/agent-versions";

export async function agentVersionRows(sql: Sql, plantId: string, at: string): Promise<AgentVersionRow[]> {
  const rows: AgentVersionRow[] = [];
  const agents = await sql<{ name: string; computer: string; version: string; last_seen: string | null; partner: boolean }>`
    select name, computer, version, last_seen::text as last_seen, partner_id <> '' as partner from print_agents where plant_id = ${plantId} order by created_at`;
  for (const a of agents) {
    // a key that never connected is not a computer yet
    if (!a.last_seen && !a.version) continue;
    rows.push({ kind: a.partner ? "connector" : "print", computer: a.computer || a.name, version: a.version, latest: a.partner ? CONNECTOR_VERSION : AGENT_VERSION, seenAt: a.last_seen });
  }
  if (await plantHasModule(plantId, "meals", sql)) {
    const ws = await sql<{ worker_id: string; computer: string; version: string; seen_at: string | null }>`
      select worker_id, computer, version, seen_at::text as seen_at from meal_relay_workers where seen_at > ${at}::timestamptz - interval '7 days' order by worker_id`;
    for (const w of ws) rows.push({ kind: "goldHost", computer: w.computer || w.worker_id, version: w.version, latest: GOLD_HOST_VERSION, seenAt: w.seen_at });
  }
  try {
    const { hashAgentSeen, HASH_QUERY_VERSION } = await import("@/lib/mes/hash-query.server");
    const s = await hashAgentSeen(plantId);
    if (s) rows.push({ kind: "hashQuery", computer: s.computer, version: s.version, latest: HASH_QUERY_VERSION, seenAt: new Date(s.at).toISOString() });
  } catch {
    // the temp store is optional; the other agents still show
  }
  return rows;
}
