/**
 * GOLD FLOW Server, stage 9 (docs/specs/gold-flow-server.md §5, §10): the print module beside the old print agent. Pure rules, no DB.
 *
 * • The old agent (public/print-agent/netiv-print-agent.ps1) stays the real printer. A server prints a printer's jobs only when that
 *   printer's owner is the server (a per-printer owner, kept in servers.status.printOwner on the site, never sent by the server itself),
 *   and then the old agent skips that printer's jobs of the server's formats, so a job is never taken twice.
 * • The server's formats: raw / ql-raster (TCP 9100) and png-pages (a Windows driver queue the service itself sees). Never the fax
 *   (fax / fax-probe): the Lexmark fax stays with the old agent until the owner's test print (§10), even on an owned printer.
 * • Watch (the module's default) only looks at the queue (peek): ids, format, target and size, never the payload, never a claim.
 */
import type { PrinterFindings } from "@/lib/mes/rules/gold-server";

export const SERVER_PRINT_FORMATS = ["raw", "ql-raster", "png-pages"] as const;
export const RAW_FORMATS = ["raw", "ql-raster"] as const;
/** a peek lists at most this many queued jobs */
export const PEEK_MAX = 30;
/** a job the server took and did not report within this many minutes: unknown, never handed out again (ADR-007 §6) */
export const SERVER_STUCK_MIN = 5;
/** the agent_id a server's claim writes into print_jobs (the column has no foreign key: a server is not a print_agents row) */
export const serverAgentId = (serverId: string) => `server:${serverId}`;

const IPV4 = /^(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const ID = /^[A-Za-z0-9-]{1,80}$/;

/** a raw target the server may print to: an address of the plant's own network, with an optional port */
export function rawTargetOk(target: string): boolean {
  const m = /^([0-9.]{7,15})(?::(\d{2,5}))?$/.exec(target.trim());
  if (!m || !IPV4.test(m[1]!)) return false;
  const [a, b] = m[1]!.split(".").map(Number) as [number, number];
  const local = a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
  const port = m[2] ? Number(m[2]) : 9100;
  return local && port >= 1 && port <= 65535;
}

/** "win:<queue>" → the queue name, else null */
export const driverQueueOf = (target: string): string | null => {
  const m = /^win:(.{1,200})$/s.exec(target);
  return m ? m[1]!.trim() || null : null;
};

/**
 * Who sees a driver queue on this server, from the server's own discovery (servers.status.discovery.printers.local):
 * "service" (a machine queue the service sees), "user" (installed in one user's profile only, like the fax queue) or "none".
 */
export function seenOf(target: string, findings: PrinterFindings): "service" | "user" | "none" {
  const q = driverQueueOf(target)?.toLowerCase();
  if (!q) return "none";
  const hits = findings.local.filter((f) => f.name.toLowerCase() === q);
  if (hits.some((f) => !f.seenOnlyBy)) return "service";
  return hits.length ? "user" : "none";
}

/** may a printer's owner be this server? A plant printer, printed raw to a local address or through a queue the service sees */
export function mayOwn(printer: { queue_name: string; partner_id: string }, findings: PrinterFindings): { ok: true } | { ok: false; why: "supplier" | "target" | "user-only" | "not-seen" } {
  if (printer.partner_id) return { ok: false, why: "supplier" };
  const t = printer.queue_name;
  if (rawTargetOk(t)) return { ok: true };
  if (!driverQueueOf(t)) return { ok: false, why: "target" };
  const seen = seenOf(t, findings);
  return seen === "service" ? { ok: true } : { ok: false, why: seen === "user" ? "user-only" : "not-seen" };
}

/** the printers a server owns: servers.status.printOwner = { "<printerId>": { at, by } } (written only by the site) */
export function printOwners(status: unknown): string[] {
  const s = status && typeof status === "object" ? (status as Record<string, unknown>).printOwner : null;
  if (!s || typeof s !== "object" || Array.isArray(s)) return [];
  return Object.keys(s).filter((k) => ID.test(k)).slice(0, 200);
}

// ── Backup printing (the owner 16.12.2026 08:26: "מה לגבי הדפסה ב-main server??? למה לא עובר להדפיס משם?") ──
// GOLD SERVER was restarted at 07:56 and its old print agent (it runs only while someone is signed in to Windows) did not come back
// until 08:13. MAIN SERVER has the print role but only watched, and none of the plant's printers was installed in its Windows, so the
// glue printer stopped. Now:
//   • every print-role server is told which plant printers to have (wantedQueues): the SAME queue name the site prints to, on a TCP/IP
//     port to the printer's address. The host's SYSTEM task installs what is missing (Printing/PrinterInstaller.cs), after every update.
//   • a server takes a printer's jobs as backup (backupPrinterIds) while that printer's own print computer is silent, without any cutover.

/** a printer the site would have installed on a print-role server: its queue name, the printer's address, and the driver seen elsewhere */
export type WantedQueue = { queue: string; ip: string; driver: string };
export const MAX_WANTED = 60;

type FindingLike = { name: string; ip: string; driver: string; seenOnlyBy?: string };
type AgentSeen = { target?: string; ip?: string; fax?: boolean };

/**
 * The queues every print-role server should have: each active plant printer printed through a Windows queue (win:<name>) whose
 * printer address is known, from a server's own discovery (a machine queue with a TCP/IP port) or from an old agent's scan. Never the
 * fax (the old agent's fax:true, or a fax driver), never a queue only one user has, never an address outside the plant's network.
 */
export function wantedQueues(printers: { queue_name: string; partner_id: string }[], findings: FindingLike[], agentSeen: AgentSeen[]): WantedQueue[] {
  const out: WantedQueue[] = [];
  const done = new Set<string>();
  for (const p of printers) {
    if (p.partner_id) continue;
    const queue = driverQueueOf(p.queue_name);
    if (!queue || done.has(queue.toLowerCase())) continue;
    const q = queue.toLowerCase();
    if (agentSeen.some((a) => a.fax === true && (a.target ?? "").toLowerCase() === p.queue_name.toLowerCase())) continue;
    const f = findings.find((x) => x.name.toLowerCase() === q && !x.seenOnlyBy && IPV4.test(x.ip) && localIp(x.ip));
    const a = f ? null : agentSeen.find((x) => (x.target ?? "").toLowerCase() === p.queue_name.toLowerCase() && typeof x.ip === "string" && IPV4.test(x.ip) && localIp(x.ip));
    const ip = f?.ip ?? a?.ip ?? "";
    const driver = (f?.driver ?? "").slice(0, 120);
    if (!ip || /fax/i.test(driver) || /fax/i.test(queue)) continue;
    done.add(q);
    out.push({ queue, ip, driver });
    if (out.length >= MAX_WANTED) break;
  }
  return out;
}

function localIp(ip: string): boolean {
  const [a, b] = ip.split(".").map(Number) as [number, number];
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

/**
 * The printers this server may print as backup right now: a plant printer it can print to (raw to a local address, or a machine
 * queue its service sees) whose own print computer is silent (primaryOnline false), that no other server owns. The fax is never
 * printed by a server (SERVER_PRINT_FORMATS has no fax).
 */
export function backupPrinterIds(
  printers: { id: string; queue_name: string; partner_id: string; primaryOnline: boolean; ownedByOther: boolean }[],
  findings: PrinterFindings,
): string[] {
  return printers
    .filter((p) => !p.partner_id && !p.primaryOnline && !p.ownedByOther)
    .filter((p) => rawTargetOk(p.queue_name) || (driverQueueOf(p.queue_name) !== null && seenOf(p.queue_name, findings) === "service"))
    .map((p) => p.id)
    .slice(0, 200);
}
