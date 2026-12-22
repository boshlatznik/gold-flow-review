// The queries part in watch mode (docs/specs/gold-flow-server.md §10, stage 14): the site hands this module a copy of every request it
// sent the old script (public/hashavshevet/hash-query.ps1); the module answers each one itself, read only, and sends back only a hash
// and counts (parity.mjs). The site compares them with the old script's answer. Only the old script's answer is ever used: nothing
// here reaches a user, and nothing here starts the writer's task: the sync trigger is only decided and counted ("would start").
//
// One site call per turn: POST /api/server/hash-query/watch { version, reports, syncWould } → { requests, sync, wait }. A turn with
// reports calls again at once (so they arrive while the old answer is fresh); else it waits what the site says (30 s to 5 minutes).
import { digest, syncDecision } from "./parity.mjs";
import { ERP_READ_PATH, readLogLine, runRead } from "./erp-read.mjs";
import { STUDY_KIND, STUDY_PATH, runAccountsStudy, studyLogLine } from "./accounts-study.mjs";
import { KINDS, runQuery } from "./queries.mjs";
import { accountsLogLine, openAccounts } from "./accounts-open.mjs";

export const WATCH_PATH = "/api/server/hash-query/watch";
/** at most this many requests answered per turn: the old script answers them all, this one must not double the load in a burst */
export const MAX_PER_TURN = 20;
/** a request older than this is not answered any more: the data may have moved since the old script read it */
export const MAX_AGE_MS = 10 * 60_000;
const ERROR_TEXT = 160;

/**
 * @param {{
 *   call: (path: string, body: object) => Promise<{ requests?: any[], sync?: boolean, wait?: number }>,
 *   q: (sql: string, params?: Record<string, string | number>) => Promise<Record<string, unknown>[]>,
 *   write?: (card: object) => Promise<{ outcome: string, key?: string, id?: number, by?: string, why?: string }>,
 *   version: string,
 *   now?: () => number,
 *   onState?: (state: object) => void,
 *   log?: (code: string, text: string) => void,
 * }} deps
 */
export function createQueriesWatch({ call, q, write, version, now = Date.now, onState = () => {}, log = () => {} }) {
  const seen = [];
  const cache = {};
  let reports = [];
  let syncWould = [];
  let lastStartAt = null;
  const counts = { turns: 0, answered: 0, failed: 0, skipped: 0, syncSeen: 0, syncWould: 0, lastTurn: "", lastError: "", kinds: {} };

  const answer = async (req) => {
    const kind = String(req?.params?.kind ?? "");
    const started = now();
    try {
      if (!KINDS.includes(kind)) throw new Error(`unknown kind ${kind}`);
      const data = await runQuery(kind, req.params, Number(req.agent) || 0, { q, now: () => new Date(now()), cache });
      const d = digest(kind, data);
      counts.answered++;
      counts.kinds[kind] = (counts.kinds[kind] ?? 0) + 1;
      return { id: String(req.id), kind, ok: true, hash: d.hash, parts: d.parts, ms: now() - started };
    } catch (e) {
      counts.failed++;
      const error = (e instanceof Error ? e.message : String(e)).slice(0, ERROR_TEXT);
      counts.lastError = `${kind}: ${error}`;
      return { id: String(req.id), kind, ok: false, error, ms: now() - started };
    }
  };

  /** one turn: report, take the new requests, answer them. Returns how long to wait before the next one (ms) */
  async function turn() {
    const sent = { reports, syncWould };
    let res;
    try {
      res = await call(WATCH_PATH, { version, ...sent });
    } catch (e) {
      counts.lastError = `site: ${(e instanceof Error ? e.message : String(e)).slice(0, ERROR_TEXT)}`;
      onState({ state: "running", mode: "watch", ...counts });
      return 60_000;
    }
    // the site has them: they are not sent twice
    reports = [];
    syncWould = [];
    counts.turns++;
    counts.lastTurn = new Date(now()).toISOString();
    const t = now();
    const fresh = (Array.isArray(res?.requests) ? res.requests : []).filter((r) => r && typeof r.id === "string" && !seen.includes(r.id));
    for (const r of fresh) {
      seen.push(r.id);
      while (seen.length > 300) seen.shift();
    }
    const due = fresh.filter((r) => !(typeof r.at === "number" && t - r.at > MAX_AGE_MS));
    counts.skipped += fresh.length - due.length + Math.max(0, due.length - MAX_PER_TURN);
    // one at a time: the old script runs them one after the other too, and Hashavshevet's SQL server is the plant's
    for (const r of due.slice(0, MAX_PER_TURN)) reports.push(await answer(r));
    // the import reads (the site's command erp-read): each one page, its rows to the site, the log only the count
    let didRead = false;
    for (const r of (Array.isArray(res?.reads) ? res.reads : []).slice(0, 5)) {
      if (!r || typeof r.id !== "string" || seen.includes(`read:${r.id}`)) continue;
      seen.push(`read:${r.id}`);
      // the customer accounts study (the owner 13.12): the same command, its own kind; the whole text to its own path, the log only the count
      if (r.kind === STUDY_KIND) {
        const study = await runAccountsStudy(r, q, () => new Date(now()));
        log("ERP_STUDY", studyLogLine(study));
        try {
          await call(STUDY_PATH, study);
        } catch (e) {
          counts.lastError = `study: ${(e instanceof Error ? e.message : String(e)).slice(0, ERROR_TEXT)}`;
        }
        counts.studies = (counts.studies ?? 0) + 1;
        continue;
      }
      const page = await runRead(r, q);
      log("ERP_READ", readLogLine(page));
      try {
        await call(ERP_READ_PATH, page);
      } catch (e) {
        counts.lastError = `rows: ${(e instanceof Error ? e.message : String(e)).slice(0, ERROR_TEXT)}`;
      }
      counts.reads = (counts.reads ?? 0) + 1;
      didRead = true;
    }
    // customers waiting for a Hashavshevet account (accounts-open.mjs): one round, when the site says some wait and the host can write
    let didAccounts = false;
    if (Number(res?.accounts) > 0 && typeof write === "function") {
      try {
        const a = await openAccounts({ call, q, write });
        log("ERP_ACCOUNTS", accountsLogLine(a));
        counts.accounts = (counts.accounts ?? 0) + a.results.filter((x) => x.outcome === "opened").length;
        didAccounts = a.results.length > 0;
      } catch (e) {
        counts.lastError = `accounts: ${(e instanceof Error ? e.message : String(e)).slice(0, ERROR_TEXT)}`;
      }
    }
    if (res?.sync === true) {
      counts.syncSeen++;
      const d = syncDecision(true, lastStartAt, now());
      if (d.start) {
        lastStartAt = now();
        counts.syncWould++;
        syncWould.push(new Date(lastStartAt).toISOString());
        log("SYNC_WOULD_START", "the site asked for the import; in watch mode the old script starts it, not this module");
      }
    }
    if (reports.length) log("QUERIES_ANSWERED", `${reports.length} answered (${reports.filter((r) => !r.ok).length} failed), hashes only to the site`);
    onState({ state: "running", mode: "watch", ...counts });
    // after a read the site has the next page ready: ask again soon (not at once, so a long import does not crowd the plant's SQL)
    if (reports.length || syncWould.length) return 0;
    if (didRead || didAccounts) return 5_000;
    const wait = Number(res?.wait);
    return Math.min(300_000, Math.max(30_000, Number.isFinite(wait) ? wait * 1000 : 60_000));
  }

  return { turn, counts };
}
