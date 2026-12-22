/**
 * Parity of the Hashavshevet queries, GOLD FLOW Server stage 14 (docs/specs/gold-flow-server.md §10; rules in rules/hash-parity.ts).
 *
 * The old script (hash-query.ps1 on MAIN_SERVER) stays the one that answers. Beside it:
 *   • mirrorRequests: when the old script takes its requests (/api/hash-query/next) and a server's ERP module watched in the last 15
 *     minutes, each request is copied, once, into that plant's parity queue. A sync handed to the old script is noted with its time.
 *   • noteOldAnswer: when the old script answers a copied request, its answer is reduced to a hash and counts (rows are not kept).
 *   • serverHashWatch: POST /api/server/hash-query/watch from the module (the server token, a plant server with erp-hashavshevet):
 *     its reports are compared with the old side, the batch is one `server_events` row of kind `parity`, and the queue goes to it.
 *
 * Neon only for the event of a batch that compared something: the queue, the copies and the old hashes live in the same temporary
 * store as the relay (hash-wake.server.ts), so a quiet night does not wake the database.
 */
import { createHash } from "node:crypto";
import { store } from "@/lib/mes/hash-wake.server";
import { hashSyncWanted } from "@/lib/mes/hash-sync-flag";
import type { HashParams } from "@/lib/mes/rules/hash-query";
import {
  canonical,
  cleanReport,
  comparable,
  compareSides,
  partsDiff,
  syncMatches,
  SYNC_KIND,
  type ModuleReport,
  type ParityCount,
  type ParityDiffShown,
  type ParitySide,
  type PartDigest,
} from "@/lib/mes/rules/hash-parity";
import type { Sql } from "@/lib/db";

/** a watching module keeps its plant's copies coming for this long after its last call */
const WATCH_TTL_S = 15 * 60;
/** a copy waits for the module this long (the module skips one older than 10 minutes) */
const QUEUE_TTL_S = 20 * 60;
/** a request's two sides wait for each other this long */
const SIDE_TTL_S = 60 * 60;
const QUEUE_MAX = 60;
const PENDING_MAX = 200;
/** the module's next call: between 30 s and 5 minutes (it calls again at once after a turn with reports) */
export const WATCH_WAIT_S = 60;

const wKey = (plant: string) => `pw:${plant}`;
const qKey = (plant: string) => `pq:${plant}`;
const mKey = (id: string) => `pm:${id}`;
const oKey = (id: string) => `po:${id}`;
const nKey = (id: string) => `pn:${id}`;
const pKey = (plant: string) => `pp:${plant}`;
const sKey = (plant: string) => `ps:${plant}`;

type Copy = { id: string; at: number; params: HashParams; agent: number };
type Mirror = { plant: string; kind: string };

const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

/** an answer → its side: the hash of the whole and per part the rows and a short hash (the module does the same with its own) */
export function digestAnswer(kind: string, data: unknown): { hash: string; parts: Record<string, PartDigest> } {
  const c = comparable(kind, data);
  const parts: Record<string, PartDigest> = {};
  if (c && typeof c === "object" && !Array.isArray(c)) {
    const o = c as Record<string, unknown>;
    for (const k of Object.keys(o).sort()) parts[k] = { n: Array.isArray(o[k]) ? (o[k] as unknown[]).length : o[k] === null || o[k] === undefined ? 0 : 1, h: sha(canonical(o[k])).slice(0, 12) };
  }
  return { hash: sha(canonical(c)), parts };
}

/** the old script took these requests (and maybe sync): copy each, once, for a module that watches */
export async function mirrorRequests(plantId: string, requests: readonly Copy[], sync: boolean, now = Date.now()): Promise<void> {
  const s = store();
  if (!(await s.get<number>(wKey(plantId)))) return;
  const fresh: Copy[] = [];
  for (const r of requests) {
    if (await s.get<Mirror>(mKey(r.id))) continue;
    await s.set(mKey(r.id), { plant: plantId, kind: r.params.kind } satisfies Mirror, SIDE_TTL_S);
    fresh.push({ id: r.id, at: r.at, params: r.params, agent: r.agent });
  }
  if (fresh.length) {
    const q = (await s.get<Copy[]>(qKey(plantId))) ?? [];
    await s.set(qKey(plantId), [...q.filter((x) => now - x.at < QUEUE_TTL_S * 1000), ...fresh].slice(-QUEUE_MAX), QUEUE_TTL_S);
  }
  if (sync) {
    const told = (await s.get<number[]>(sKey(plantId))) ?? [];
    // one note per half minute is enough: the old script is told sync on every call until the import takes the notes
    if (!told.length || now - told[told.length - 1]! > 30_000) await s.set(sKey(plantId), [...told.filter((t) => now - t < SIDE_TTL_S * 1000), now].slice(-60), SIDE_TTL_S);
  }
}

/** the old script answered a request: when it was copied for parity, keep its side (hash and counts only) */
export async function noteOldAnswer(id: string, plantId: string, answer: { ok: true; data: unknown; ms?: number } | { ok: false; error: string }): Promise<void> {
  const s = store();
  const m = await s.get<Mirror>(mKey(id));
  if (!m || m.plant !== plantId) return;
  const side: ParitySide = answer.ok ? { ok: true, ...digestAnswer(m.kind, answer.data), ms: Math.round(Number(answer.ms) || 0) } : { ok: false, hash: "", parts: {}, ms: 0, error: answer.error.slice(0, 160) };
  await s.set(oKey(id), side, SIDE_TTL_S);
}

type Result = { kind: string; outcome: "match" | "diff"; shown?: ParityDiffShown };

function result(kind: string, oldSide: ParitySide, newSide: ParitySide, at: string): Result {
  const outcome = compareSides(oldSide, newSide);
  if (outcome === "match") return { kind, outcome };
  const rows = (s: ParitySide) => Object.values(s.parts).reduce((n, p) => n + p.n, 0);
  return { kind, outcome, shown: { at, kind, old: { ok: oldSide.ok, rows: rows(oldSide) }, new: { ok: newSide.ok, rows: rows(newSide) }, parts: partsDiff(oldSide, newSide).slice(0, 8) } };
}

/**
 * The module's call: its reports compared, the batch recorded, the copies waiting for it handed over. `serverId` / `plantId` come
 * from its token (gold-server.server.ts), never from the body.
 */
export async function serverHashWatch(sql: Sql, o: { serverId: string; plantId: string; version: string }, input: Record<string, unknown>, now = new Date()): Promise<Record<string, unknown>> {
  const s = store();
  const t = now.getTime();
  const at = now.toISOString();
  await s.set(wKey(o.plantId), t, WATCH_TTL_S);
  const results: Result[] = [];
  let pending = ((await s.get<string[]>(pKey(o.plantId))) ?? []).slice(-PENDING_MAX);
  const reports = (Array.isArray(input.reports) ? input.reports : []).slice(0, 50).map(cleanReport).filter((r): r is ModuleReport => r !== null);
  let ignored = 0;
  for (const r of reports) {
    const m = await s.get<Mirror>(mKey(r.id));
    // a request this plant never copied (or another plant's): not compared, not stored
    if (!m || m.plant !== o.plantId || m.kind !== r.kind) {
      ignored++;
      continue;
    }
    const oldSide = await s.get<ParitySide>(oKey(r.id));
    if (oldSide) results.push(result(r.kind, oldSide, r, at));
    else {
      await s.set(nKey(r.id), { kind: r.kind, side: { ok: r.ok, hash: r.hash, parts: r.parts, ms: r.ms, ...(r.error ? { error: r.error } : {}) } }, SIDE_TTL_S);
      if (!pending.includes(r.id)) pending.push(r.id);
    }
  }
  // the ones whose old answer came after the module's: compared now; a side that never came is dropped, not counted as a difference
  const still: string[] = [];
  let unanswered = 0;
  for (const id of pending) {
    const n = await s.get<{ kind: string; side: ParitySide }>(nKey(id));
    if (!n) {
      unanswered++;
      continue;
    }
    const oldSide = await s.get<ParitySide>(oKey(id));
    if (oldSide) {
      results.push(result(n.kind, oldSide, n.side, at));
      await s.set(nKey(id), null, 1);
    } else still.push(id);
  }
  pending = still.slice(-PENDING_MAX);
  await s.set(pKey(o.plantId), pending, SIDE_TTL_S);
  // the sync trigger: each time the module would have started the import, against the times the old script was told to
  const would = (Array.isArray(input.syncWould) ? input.syncWould : []).filter((x): x is string => typeof x === "string").slice(0, 20);
  const sync = would.length ? syncMatches(would, (await s.get<number[]>(sKey(o.plantId))) ?? []) : { match: 0, diff: 0 };

  const kinds: Record<string, ParityCount> = {};
  for (const r of results) {
    const k = (kinds[r.kind] ??= { match: 0, diff: 0 });
    k[r.outcome]++;
  }
  if (sync.match || sync.diff) kinds[SYNC_KIND] = sync;
  if (Object.keys(kinds).length) {
    const diffs = results.filter((r) => r.shown).map((r) => r.shown!);
    await sql`
      insert into server_events (id, server_id, plant_id, at, kind, detail)
      values (${crypto.randomUUID()}, ${o.serverId}, ${o.plantId}, ${at}::timestamptz, 'parity',
              ${JSON.stringify({ part: "hash-query", mode: "watch", version: o.version, results: kinds, diffs: diffs.slice(0, 5), pending: pending.length, unanswered, ignored }).slice(0, 4000)}::jsonb)
    `;
  }
  // the copies waiting for the module: handed over once
  const queue = (await s.get<Copy[]>(qKey(o.plantId))) ?? [];
  if (queue.length) await s.set(qKey(o.plantId), [], QUEUE_TTL_S);
  // the import reads waiting for this server (erp-read): Neon is read only when one was queued (a flag in the temporary store)
  const { ensureAccountsStudy, takeErpReads } = await import("@/lib/mes/erp-read.server");
  // the customer accounts study (the owner 13.12): asked once by itself, handed over with the reads
  await ensureAccountsStudy(sql, { serverId: o.serverId, plantId: o.plantId }, now).catch((e) => console.error("[erp-study] could not ask:", e));
  const reads = await takeErpReads(sql, { serverId: o.serverId, plantId: o.plantId }, now);
  // customers waiting for their Hashavshevet account (hash-account.server.ts): Neon is read only when one was queued
  const { accountsWaiting } = await import("@/lib/mes/hash-account.server");
  const accounts = await accountsWaiting(sql, o.plantId).catch(() => 0);
  return { ok: true, requests: queue.filter((x) => t - x.at < QUEUE_TTL_S * 1000), reads, accounts, sync: await hashSyncWanted(o.plantId), wait: WATCH_WAIT_S, compared: results.length, pending: pending.length };
}

/** the servers screen: per server with the ERP module, the last 30 days of query parity (only counts and part names) */
export async function hashParityViews(sql: Sql, plantId: string, now = new Date()) {
  const since = new Date(now.getTime() - 30 * 86_400_000).toISOString();
  const rows = await sql<{ server_id: string; kind: string; match: number; diff: number; first_at: string | null; last_diff_at: string | null }>`
    select e.server_id, k.key as kind, sum(coalesce((k.value->>'match')::int, 0))::int as match, sum(coalesce((k.value->>'diff')::int, 0))::int as diff,
           to_json(min(e.at))#>>'{}' as first_at,
           to_json(max(e.at) filter (where coalesce((k.value->>'diff')::int, 0) > 0))#>>'{}' as last_diff_at
    from server_events e cross join lateral jsonb_each(coalesce(e.detail->'results', '{}'::jsonb)) k
    where e.plant_id = ${plantId} and e.kind = 'parity' and e.detail->>'part' = 'hash-query' and e.at > ${since}::timestamptz
    group by e.server_id, k.key
  `;
  const diffs = await sql<{ server_id: string; diffs: ParityDiffShown[] }>`
    select server_id, detail->'diffs' as diffs from server_events
    where plant_id = ${plantId} and kind = 'parity' and detail->>'part' = 'hash-query' and at > ${since}::timestamptz and jsonb_array_length(coalesce(detail->'diffs', '[]'::jsonb)) > 0
    order by at desc limit 20
  `;
  return { rows, diffs };
}
