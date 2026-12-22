/**
 * Who can print a plant printer right now (sticker printer outage, the owner 16.12.2026: "אני רוצה לקבל דוח מלא, מדוע זה קרה, איך אתה מונע").
 *
 * 16.12 07:56 IL GOLD-SERVER restarted. Its print agent (the only computer with the Windows queue win:M402n_glue, and the queue of every
 * other active plant printer) did not come back, while the NUC's agent kept calling in. The incident rule looked at the YOUNGEST agent
 * (health.server.ts printAgent = min age), so the NUC's calls said "printing works" and nobody was told for over two hours. A Windows
 * queue lives on one computer: an agent that does not have the queue can't print it, whatever else is online.
 *
 * Pure. A printer is reachable when:
 *   - a network target (10.20.30.251 / 10.20.30.251:9100): any online plant agent (each one sends raw to the address);
 *   - a Windows target (win:Q): an online agent that reported Q in its last scan, or a GOLD FLOW Server that owns the printer;
 *   - else, by address: an online agent whose own Windows queue points at the same printer address (IP) as Q does on the computer
 *     that has Q (that computer's last scan). The site then hands that agent its own queue name (print-agent.server.ts nextJob).
 */

export type AgentQueue = { target: string; ip: string };
export type ReachAgent = { id: string; computer: string; online: boolean; queues: readonly AgentQueue[] };
export type ReachPrinter = { id: string; name: string; target: string; serverOwned?: boolean };

export type Reach =
  | { kind: "own"; agentId: string }
  | { kind: "alias"; agentId: string; target: string; ip: string }
  | { kind: "server" }
  | { kind: "none"; holders: string[] };

const IPV4 = /^((?:\d{1,3}\.){3}\d{1,3})(?::\d+)?$/;
const lower = (s: string) => String(s ?? "").trim().toLowerCase();

/** the address of a network target, else "" */
export const netHost = (target: string) => IPV4.exec(String(target ?? "").trim())?.[1] ?? "";

/** a scan row of print_agents.discovered → a Windows queue with its address ("" when the port has none, e.g. WSD) */
export function queuesOf(discovered: unknown): AgentQueue[] {
  const out: AgentQueue[] = [];
  for (const d of Array.isArray(discovered) ? discovered : []) {
    const target = typeof (d as { target?: unknown })?.target === "string" ? String((d as { target: string }).target) : "";
    if (!/^win:/i.test(target)) continue;
    if ((d as { faxQueue?: unknown }).faxQueue === true) continue;
    const ip = typeof (d as { ip?: unknown }).ip === "string" ? netHost(String((d as { ip: string }).ip)) : "";
    out.push({ target, ip });
  }
  return out;
}

/** the printer address behind a Windows queue, from any agent's last scan (the computer that has it may be down; its scan stays) */
export function addressOf(target: string, agents: readonly ReachAgent[]): string {
  const want = lower(target);
  for (const a of agents) for (const q of a.queues) if (lower(q.target) === want && q.ip) return q.ip;
  return "";
}

export function reachOf(p: ReachPrinter, agents: readonly ReachAgent[]): Reach {
  const online = agents.filter((a) => a.online);
  if (netHost(p.target)) return online[0] ? { kind: "own", agentId: online[0].id } : { kind: "none", holders: [] };
  if (!/^win:/i.test(p.target)) return online[0] ? { kind: "own", agentId: online[0].id } : { kind: "none", holders: [] };
  const want = lower(p.target);
  const own = online.find((a) => a.queues.some((q) => lower(q.target) === want));
  if (own) return { kind: "own", agentId: own.id };
  if (p.serverOwned) return { kind: "server" };
  const ip = addressOf(p.target, agents);
  if (ip) {
    for (const a of online) {
      const q = a.queues.find((x) => x.ip === ip && lower(x.target) !== want);
      if (q) return { kind: "alias", agentId: a.id, target: q.target, ip };
    }
  }
  const holders = agents.filter((a) => a.queues.some((q) => lower(q.target) === want)).map((a) => a.computer || a.id);
  return { kind: "none", holders };
}

/** the queue this agent prints a Windows target through when it does not have the queue itself and the owner is down; null = none */
export function aliasFor(target: string, agentId: string, agents: readonly ReachAgent[]): string | null {
  const r = reachOf({ id: "", name: "", target }, agents);
  return r.kind === "alias" && r.agentId === agentId ? r.target : null;
}

export type DownGroup = { holder: string; printers: { id: string; name: string }[] };

/** the printers no one can print now, grouped by the computer that has their queue (one alert per computer, not one per printer) */
export function unreachable(printers: readonly ReachPrinter[], agents: readonly ReachAgent[]): DownGroup[] {
  const groups = new Map<string, DownGroup>();
  for (const p of printers) {
    const r = reachOf(p, agents);
    if (r.kind !== "none") continue;
    const holder = r.holders[0] ?? "";
    const g = groups.get(holder) ?? { holder, printers: [] };
    g.printers.push({ id: p.id, name: p.name });
    groups.set(holder, g);
  }
  return [...groups.values()].sort((a, b) => a.holder.localeCompare(b.holder));
}
