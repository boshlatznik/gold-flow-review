/**
 * Parity of the Hashavshevet queries, GOLD FLOW Server stage 14 (docs/specs/gold-flow-server.md §10). No DB, no node:crypto: the
 * screen, the server and the tests use it.
 *
 * The site hands the server's ERP module a copy of every request it sends the old script (public/hashavshevet/hash-query.ps1). Both
 * answer; the site keeps of each answer only a hash and per-part counts (never a row from Hashavshevet), compares them, and records
 * each batch of comparisons as one `server_events` row of kind `parity` (no new table). Only the old script's answer is ever used.
 *
 * The canonical form is the module's own (gold-flow-server/app/src/erp-hashavshevet/parity.mjs); _test/db/server-hash-parity.test.ts
 * holds the two to the same hash for the same answer.
 */

/** the request kinds the old script answers (its Run-Query) */
export const PARITY_KINDS = ["search", "customers", "names", "customer", "docs", "doc", "docfull", "item", "supply", "balance", "ledger", "debts", "agents", "purchased", "purchasing", "lines", "itemfull"] as const;
/** the sync trigger is compared too: the module says when it would have started the import, the site when it told the old script */
export const SYNC_KIND = "sync";

/** the bar before a cutover (§10): every kind seen at least once, and 3 working days without a difference */
export const PARITY_BAR_DAYS = 3;

/** JSON with every object's keys sorted, no white space; numbers as JSON writes them */
export function canonical(v: unknown): string {
  if (v === null || v === undefined) return "null";
  if (typeof v === "number") return Number.isFinite(v) ? JSON.stringify(v) : "null";
  if (typeof v === "boolean" || typeof v === "string") return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    const keys = Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(",")}}`;
  }
  return "null";
}

/** what is compared: the answer itself, but docfull's error texts only by their count (PowerShell words a .NET error its own way) */
export function comparable(kind: string, data: unknown): unknown {
  if (kind === "docfull" && data && typeof data === "object" && Array.isArray((data as { errors?: unknown }).errors))
    return { ...(data as Record<string, unknown>), errors: (data as { errors: unknown[] }).errors.length };
  return data;
}

export type PartDigest = { n: number; h: string };
/** one side's answer as the site keeps it: a hash and per part the rows and a short hash. ok false = that side failed */
export type ParitySide = { ok: boolean; hash: string; parts: Record<string, PartDigest>; ms: number; error?: string };

const HEX64 = /^[0-9a-f]{64}$/;
const HEX12 = /^[0-9a-f]{12}$/;
const PART = /^[A-Za-z][A-Za-z0-9]{0,30}$/;

/** a report from the module, only its allowed fields (no rows can ride along) */
export type ModuleReport = { id: string; kind: string } & ParitySide;
export function cleanReport(v: unknown): ModuleReport | null {
  if (!v || typeof v !== "object") return null;
  const r = v as Record<string, unknown>;
  const id = typeof r.id === "string" && /^[0-9a-f-]{36}$/.test(r.id) ? r.id : null;
  const kind = typeof r.kind === "string" && (PARITY_KINDS as readonly string[]).includes(r.kind) ? r.kind : null;
  if (!id || !kind) return null;
  const ms = Math.max(0, Math.min(600_000, Math.round(Number(r.ms) || 0)));
  if (r.ok !== true) return { id, kind, ok: false, hash: "", parts: {}, ms, error: String(r.error ?? "").slice(0, 160) };
  if (typeof r.hash !== "string" || !HEX64.test(r.hash)) return null;
  const parts: Record<string, PartDigest> = {};
  const raw = r.parts && typeof r.parts === "object" ? (r.parts as Record<string, unknown>) : {};
  for (const [k, p] of Object.entries(raw).slice(0, 12)) {
    const d = p as { n?: unknown; h?: unknown } | null;
    if (!PART.test(k) || !d || typeof d.h !== "string" || !HEX12.test(d.h)) continue;
    parts[k] = { n: Math.max(0, Math.round(Number(d.n) || 0)), h: d.h };
  }
  return { id, kind, ok: true, hash: r.hash, parts, ms };
}

export type ParityOutcome = "match" | "diff";
/** two sides of one request: the same when both failed, or both answered with the same hash */
export function compareSides(oldSide: ParitySide, newSide: ParitySide): ParityOutcome {
  if (!oldSide.ok || !newSide.ok) return oldSide.ok === newSide.ok ? "match" : "diff";
  return oldSide.hash === newSide.hash ? "match" : "diff";
}

/** which parts differ (rows or hash), for the screen: never a row, only part names and counts */
export function partsDiff(oldSide: ParitySide, newSide: ParitySide): { part: string; old: number; new: number }[] {
  const names = [...new Set([...Object.keys(oldSide.parts), ...Object.keys(newSide.parts)])].sort();
  return names.filter((k) => oldSide.parts[k]?.h !== newSide.parts[k]?.h).map((k) => ({ part: k, old: oldSide.parts[k]?.n ?? 0, new: newSide.parts[k]?.n ?? 0 }));
}

/** the sync trigger: each "would start" of the module matches a time the old script was told sync within this window */
export const SYNC_WINDOW_MS = 3 * 60_000;
export function syncMatches(would: readonly string[], toldOld: readonly number[]): { match: number; diff: number } {
  let match = 0;
  let diff = 0;
  for (const w of would) {
    const t = Date.parse(w);
    if (Number.isFinite(t) && toldOld.some((o) => Math.abs(o - t) <= SYNC_WINDOW_MS)) match++;
    else diff++;
  }
  return { match, diff };
}

export type ParityCount = { match: number; diff: number };
export type ParityDiffShown = { at: string; kind: string; old: { ok: boolean; rows: number }; new: { ok: boolean; rows: number }; parts: { part: string; old: number; new: number }[] };
/** the servers screen: per kind how many matched and differed, when the last difference was, and whether the bar is met */
export type HashParitySummary = {
  kinds: Record<string, ParityCount>;
  since: string | null;
  lastDiffAt: string | null;
  unseen: string[];
  barMet: boolean;
  diffs: ParityDiffShown[];
};

/** working days (Sunday–Thursday, Israel) from `from` to `to`, whole days only */
export function workingDaysBetween(from: Date, to: Date): number {
  let n = 0;
  const d = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate() + 1));
  while (d.getTime() + 86_400_000 <= to.getTime()) {
    const day = d.getUTCDay();
    if (day !== 5 && day !== 6) n++;
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return n;
}

export function paritySummary(
  rows: { kind: string; match: number; diff: number; firstAt: string | null; lastDiffAt: string | null }[],
  diffs: ParityDiffShown[],
  now: Date,
): HashParitySummary {
  const kinds: Record<string, ParityCount> = {};
  let since: string | null = null;
  let lastDiffAt: string | null = null;
  for (const r of rows) {
    kinds[r.kind] = { match: r.match, diff: r.diff };
    if (r.firstAt && (!since || r.firstAt < since)) since = r.firstAt;
    if (r.lastDiffAt && (!lastDiffAt || r.lastDiffAt > lastDiffAt)) lastDiffAt = r.lastDiffAt;
  }
  const unseen = PARITY_KINDS.filter((k) => !kinds[k] || kinds[k].match + kinds[k].diff === 0);
  const cleanFrom = lastDiffAt ?? since;
  const barMet = unseen.length === 0 && cleanFrom !== null && workingDaysBetween(new Date(cleanFrom), now) >= PARITY_BAR_DAYS;
  return { kinds, since, lastDiffAt, unseen, barMet, diffs };
}
