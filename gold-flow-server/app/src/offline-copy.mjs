// The offline copy, stage 18 (offline 7a; docs/specs/gold-flow-server.md §12, gold-server-host.md §8): a read-only snapshot of what the
// plant is working on, pulled from the site and kept on this computer for the LAN page (offline-page.mjs). Logic only: the module
// (modules/offline.mjs) passes in the site call, the folder and the clock, so everything here is tested without a network.
//
//   <data>\offline\<YYYY-MM-DD>\snapshot.json     the newest snapshot of that day (the site's Israel day), replaced atomically
//
// READ-ONLY toward the site: it only GETs /api/server/offline and never writes anything back. It removes only whole days of its own
// older than the newest 7, inside its own folder. One cap and one free-space guard with the rest of the data root (storage.mjs).
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { dirBytes, room, sha256, writeJsonAtomic } from "./storage.mjs";

export const OFFLINE_KEEP_DAYS = 7;
export const SNAPSHOT_V = 1;
/** a snapshot bigger than this is refused (the site caps it at 2000 jobs and 500 notes: a few MB at most) */
export const SNAPSHOT_MAX_BYTES = 32 * 1024 * 1024;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

const isArr = Array.isArray;
const isObj = (v) => v !== null && typeof v === "object" && !isArr(v);

/** the site's answer, checked for its shape. A reason (string) when it is not a snapshot this version knows */
export function checkSnapshot(s) {
  if (!isObj(s) || s.ok !== true) return "the site's answer is not a snapshot";
  if (s.v !== SNAPSHOT_V) return `snapshot version ${String(s.v).slice(0, 10)} is not known here`;
  if (typeof s.day !== "string" || !DAY.test(s.day)) return "the snapshot has no valid day";
  if (typeof s.at !== "string" || Number.isNaN(Date.parse(s.at))) return "the snapshot has no valid time";
  if (!isArr(s.stages) || !isArr(s.jobs) || !isArr(s.notes) || !isObj(s.queues)) return "the snapshot's lists are not valid";
  if (!s.jobs.every((j) => isObj(j) && typeof j.wo === "string" && isArr(j.steps))) return "a job of the snapshot is not valid";
  if (!s.notes.every((n) => isObj(n) && typeof n.docNo === "string" && isArr(n.lines))) return "a note of the snapshot is not valid";
  return null;
}

/** @param {(path: string) => Promise<Response>} site  GET only */
export function createOfflineCopy({ site, dir, capBytes, rootDir = dir, guardBytes, free = () => null, now = Date.now, keepDays = OFFLINE_KEEP_DAYS }) {
  const offlineDir = join(dir, "offline");
  mkdirSync(offlineDir, { recursive: true });
  let lastHash = "";
  let cache = null;

  const days = () =>
    existsSync(offlineDir)
      ? readdirSync(offlineDir, { withFileTypes: true })
          .filter((e) => e.isDirectory() && DAY.test(e.name) && existsSync(join(offlineDir, e.name, "snapshot.json")))
          .map((e) => e.name)
          .sort()
      : [];

  /** one pull: GET the snapshot, check it, write it as the day's file. { day, at, jobs, notes, bytes, changed } */
  async function pull() {
    const res = await site("/api/server/offline");
    if (!res.ok) throw new Error(`the site answered ${res.status} for the offline snapshot`);
    const text = await res.text();
    if (text.length > SNAPSHOT_MAX_BYTES) throw new Error("the offline snapshot is too big");
    let s;
    try {
      s = JSON.parse(text);
    } catch {
      throw new Error("the offline snapshot is not JSON");
    }
    const bad = checkSnapshot(s);
    if (bad) throw new Error(bad);
    const body = { ...s, pulledAt: new Date(now()).toISOString() };
    const hash = sha256(JSON.stringify({ ...s, at: "" }));
    const ok = room({ used: dirBytes(rootDir), free: free(), need: text.length, capBytes, guardBytes });
    if (!ok.ok) throw new Error(`disk: ${ok.why === "cap" ? "the 100 GB cap is reached" : "less than 10 GB would be left free"}`);
    writeJsonAtomic(join(offlineDir, s.day, "snapshot.json"), body);
    const changed = hash !== lastHash;
    lastHash = hash;
    cache = null;
    return { day: s.day, at: s.at, jobs: s.jobs.length, notes: s.notes.length, bytes: text.length, changed };
  }

  /** the newest snapshot on disk (parsed once per file change), or null */
  function latest() {
    const day = days().pop();
    if (!day) return null;
    const file = join(offlineDir, day, "snapshot.json");
    let st;
    try {
      st = statSync(file);
    } catch {
      return null;
    }
    if (cache && cache.file === file && cache.mtimeMs === st.mtimeMs && cache.size === st.size) return cache.value;
    try {
      const value = JSON.parse(readFileSync(file, "utf8"));
      if (checkSnapshot(value)) return null;
      cache = { file, mtimeMs: st.mtimeMs, size: st.size, value };
      return value;
    } catch {
      return null;
    }
  }

  /** whole days older than the newest `keep` (only folders named like a day, with their own snapshot): returns the days removed */
  function prune(keep = keepDays) {
    const all = days();
    const old = all.slice(0, Math.max(0, all.length - keep));
    for (const d of old) rmSync(join(offlineDir, d), { recursive: true, force: true });
    return old;
  }

  return { pull, latest, prune, days, dir: offlineDir };
}
