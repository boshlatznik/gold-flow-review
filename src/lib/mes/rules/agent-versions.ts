/**
 * Plant agent versions (CTO security backlog, 1.12.2026): which computer runs which version of which agent, against the version the site
 * serves. Rules only (no database, no React): the server (agent-versions.server.ts) reads what the agents already send, this file judges it.
 * Red = behind the site's version, or no version reported while the computer has been silent for more than a day.
 */
export type AgentKind = "print" | "connector" | "hashQuery" | "goldHost";
export const AGENT_KINDS: AgentKind[] = ["print", "connector", "hashQuery", "goldHost"];

/** a computer that reports no version and was not heard from for this long is red (a fresh unknown is only shown as unknown) */
export const UNKNOWN_BAD_MS = 24 * 60 * 60 * 1000;

export type AgentVersionRow = {
  kind: AgentKind;
  /** computer name as the agent reported it; "" when it did not */
  computer: string;
  /** what the agent reported; "" = unknown */
  version: string;
  /** the version the site serves for this agent */
  latest: string;
  /** last time the agent was heard from (ISO); null = never */
  seenAt: string | null;
};
export type VersionState = "current" | "ahead" | "behind" | "unknown" | "unknownLong";
export type VersionLevel = "ok" | "warn" | "bad";

/** dotted numbers (1.6.1, 2026.11.25.3); a part that is not a number compares as text. <0 a older, >0 a newer */
export function compareVersions(a: string, b: string): number {
  const pa = a.trim().split(".");
  const pb = b.trim().split(".");
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? "0";
    const y = pb[i] ?? "0";
    const nx = /^\d+$/.test(x) ? Number(x) : NaN;
    const ny = /^\d+$/.test(y) ? Number(y) : NaN;
    const d = Number.isNaN(nx) || Number.isNaN(ny) ? (x < y ? -1 : x > y ? 1 : 0) : nx - ny;
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}

export function versionState(row: AgentVersionRow, now: Date): VersionState {
  const v = row.version.trim();
  if (!v) {
    const seen = row.seenAt ? Date.parse(row.seenAt) : NaN;
    return Number.isNaN(seen) || now.getTime() - seen > UNKNOWN_BAD_MS ? "unknownLong" : "unknown";
  }
  const c = compareVersions(v, row.latest);
  return c < 0 ? "behind" : c > 0 ? "ahead" : "current";
}

export const stateLevel = (s: VersionState): VersionLevel => (s === "behind" || s === "unknownLong" ? "bad" : s === "unknown" || s === "ahead" ? "warn" : "ok");

export type AgentVersionView = AgentVersionRow & { state: VersionState; level: VersionLevel };

/** red first, then by kind and computer */
export function judgeVersions(rows: AgentVersionRow[], now: Date): AgentVersionView[] {
  const rank = { bad: 0, warn: 1, ok: 2 } as const;
  return rows
    .map((r) => {
      const state = versionState(r, now);
      return { ...r, state, level: stateLevel(state) };
    })
    .sort((a, b) => rank[a.level] - rank[b.level] || AGENT_KINDS.indexOf(a.kind) - AGENT_KINDS.indexOf(b.kind) || a.computer.localeCompare(b.computer));
}

/** counts for the hosts tile: how many are behind, how many are unknown for over a day */
export function versionCounts(views: AgentVersionView[]): { behind: number; unknownLong: number } {
  return { behind: views.filter((v) => v.state === "behind").length, unknownLong: views.filter((v) => v.state === "unknownLong").length };
}
