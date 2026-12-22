/**
 * Is anything that prints to this printer connected now? (rules/print-wait.ts) The plant's print agents (main or backup, with the
 * in-memory heartbeat of the fast path), a supplier printer's own agent, or a GOLD FLOW Server that owns the printer (stage 9).
 * Read only. Any doubt counts as connected, so a job is never kept longer by mistake than it was before.
 */
import type { Sql } from "@/lib/db";
import { agentOnlineInterval, agentOnlineMinutes } from "@/lib/mes/rules/agent-wait";
import { withHeartbeat } from "@/lib/mes/print-wake.server";
import { reachAgents } from "@/lib/mes/print-reach.server";
import { reachOf } from "@/lib/mes/rules/print-reach";

export async function printPathOnline(sql: Sql, plantId: string, printerId: string, now = new Date()): Promise<boolean> {
  try {
    const printer = (await sql<{ partner_id: string; agent_id: string | null; target: string }>`select partner_id, agent_id, queue_name as target from printers where id = ${printerId} and plant_id = ${plantId}`)[0];
    if (!printer) return true;
    const window = agentOnlineInterval(now);
    if (printer.partner_id) {
      const agents = await sql<{ id: string; online: boolean }>`select id, coalesce(last_seen > now() - ${window}::interval, false) as online from print_agents where plant_id = ${plantId} and id = ${printer.agent_id ?? ""}`;
      return (await withHeartbeat(agents, now)).some((a) => a.online);
    }
    // a Windows queue lives on one computer: an online agent that does not have it (and has no queue to the same printer address)
    // can't print it (16.12.2026: GOLD-SERVER down, the NUC online, "connected" said yes and the labels expired after 15 minutes)
    const reach = reachOf({ id: printerId, name: "", target: printer.target }, await reachAgents(sql, plantId, now, agentOnlineMinutes(now)));
    if (reach.kind !== "none") return true;
    const servers = await sql<{ on: boolean }>`
      select exists (
        select 1 from servers s
        where s.plant_id = ${plantId} and s.kind = 'plant' and s.revoked_at is null and s.last_hello_at > now() - ${window}::interval
          and jsonb_typeof(s.status->'printOwner') = 'object' and (s.status->'printOwner') ? ${printerId}
      ) as on`;
    return servers[0]?.on === true;
  } catch {
    return true;
  }
}
