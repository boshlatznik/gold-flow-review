// @ts-nocheck — מנוע GOLD-NEST כמו שהוא (JS), נבדק בכלי ההשוואה (_test/nest)
// Parallel nesting on worker threads:
//   phase 1 - the base NFPs are split across the workers (and cached per job by the caller);
//   phase 2 - every worker runs an independent search (different seed) with all NFPs;
//   the best result wins: most sets, then the smallest used area.
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import os from 'node:os';
import { nest, baseVariants, variantOf, computeBaseNfp, baseKey } from './nest.mjs';

if (!isMainThread && workerData && workerData.__nestWorker) {
  const { mode, types, opts, jobs } = workerData;
  if (mode === 'nfp') {
    const hx = (opts.gapX ?? opts.gap ?? 0) / 2, hy = (opts.gapY ?? opts.gap ?? 0) / 2;
    const bases = new Map(types.map((t) => [t.type, baseVariants(t, hx, hy)]));
    parentPort.postMessage(jobs.map(([ta, tb, d, va, vb]) => [baseKey(ta, tb, d, va), computeBaseNfp(bases.get(ta)[va], bases.get(tb)[vb], d)]));
  } else {
    parentPort.postMessage(nest(types, opts));
  }
}

// GOLD FLOW: worker threads only when this file runs as itself (dev, tests, CLI). Bundled for Vercel the
// module URL is the server chunk, not this file — there the same work runs in this thread (one search).
export const CAN_THREAD = import.meta.url.endsWith("/parallel.mjs") && process.env.NEST_THREADS !== "0";

function inline(data) {
  const { mode, types, opts, jobs } = data;
  if (mode === "nfp") {
    const hx = (opts.gapX ?? opts.gap ?? 0) / 2, hy = (opts.gapY ?? opts.gap ?? 0) / 2;
    const bases = new Map(types.map((t) => [t.type, baseVariants(t, hx, hy)]));
    return jobs.map(([ta, tb, d, va, vb]) => [baseKey(ta, tb, d, va), computeBaseNfp(bases.get(ta)[va], bases.get(tb)[vb], d)]);
  }
  return nest(types, opts);
}

function runWorker(data) {
  if (!CAN_THREAD) return Promise.resolve().then(() => inline(data));
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL(import.meta.url), { workerData: { __nestWorker: true, ...data } });
    w.once('message', (r) => { resolve(r); w.terminate(); });
    w.once('error', reject);
  });
}

// phase 1: base NFPs for every type pair and relative rotation that can occur, on worker threads, into nfpCache
// (keys include the gap); returns the base NFPs for this gap and how many were computed
async function ensureNfps(slim, opts, nfpCache, threads) {
  const gapTag = (opts.gapX ?? opts.gap ?? 0) + 'x' + (opts.gapY ?? opts.gap ?? 0);
  const gapKey = (k) => gapTag + '#' + k;
  const needed = [];
  for (const A of slim) for (const B of slim) {
    const seen = new Set();
    for (const ra of A.rotations) for (const rb of B.rotations) {
      const d = (((rb - ra) % 360) + 360) % 360, va = variantOf(ra), vb = variantOf(rb);
      const k = baseKey(A.type, B.type, d, va);
      if (seen.has(k) || nfpCache.has(gapKey(k))) continue;
      seen.add(k); needed.push([A.type, B.type, d, va, vb]);
    }
  }
  if (needed.length) {
    const chunks = Array.from({ length: Math.min(threads, needed.length) }, () => []);
    needed.forEach((j, i) => chunks[i % chunks.length].push(j));
    const parts = await Promise.all(chunks.map((jobs) => runWorker({ mode: 'nfp', types: slim, opts, jobs })));
    for (const part of parts) for (const [k, v] of part) nfpCache.set(gapKey(k), v);
  }
  const baseNfps = [];
  for (const [k, v] of nfpCache) if (k.startsWith(gapTag + '#')) baseNfps.push([k.slice(k.indexOf('#') + 1), v]);
  return { baseNfps, computed: needed.length };
}

/**
 * nfpCache: optional Map shared across runs of the same job (keys include the gap).
 */
export async function nestParallel(types, opts, nfpCache = new Map(), threads = CAN_THREAD ? Math.max(1, Math.min(6, os.cpus().length)) : 1) {
  const t0 = Date.now();
  const slim = types.map(({ type, outline, area, ratio, rotations }) => ({ type, outline, area, ratio, rotations }));
  const { baseNfps, computed } = await ensureNfps(slim, opts, nfpCache, threads);
  const needed = { length: computed };
  if (process.env.NEST_DEBUG) console.log('nfp phase', computed, 'pairs', Date.now() - t0, 'ms');

  // phase 2: independent searches in the remaining time
  const remaining = Math.max(3000, (opts.timeLimitMs ?? 30000) - (Date.now() - t0));
  const runs = [];
  for (let i = 0; i < threads; i++) {
    // the grid search is deterministic, so one worker runs it
    // worker 0 splits its time: 55% free-form search, 45% grid / hybrid
    const o = i === 0 ? { timeLimitMs: remaining * 0.55, gridMs: remaining * 0.45, grid: true } : { timeLimitMs: remaining, grid: false };
    runs.push(runWorker({ mode: 'nest', types: slim, opts: { ...opts, ...o, seed: i, baseNfps } }));
  }
  const results = await Promise.all(runs);
  const used = (r) => (r.used ? r.used.w * r.used.h : Infinity);
  // most sets; on a tie prefer a regular (grid) layout, then the most compact
  const reg = (r) => (r.regular ? 1 : 0);
  if (opts.style === 'grid') results.sort((a, b) => reg(b) - reg(a) || b.sets - a.sets || used(a) - used(b));
  else results.sort((a, b) => b.sets - a.sets || reg(b) - reg(a) || used(a) - used(b));
  const best = results[0];
  best.tried = results.reduce((s, r) => s + (r.tried || 0), 0);
  best.threads = threads;
  best.nfpMs = needed.length ? undefined : 0;
  best.elapsedMs = Date.now() - t0;
  return best;
}

/**
 * Count only (GOLD FLOW pricing, 24.10.2026: lay out every stock sheet of a box, about a second each, to choose the
 * sheet by the real count rather than a bounding-box estimate): how many sets fit, with their placements (for the
 * layout's metrics), no polish, no PDF / CF2. The base NFPs come from nfpCache (computed once per box and gap, on worker
 * threads, the first time). Then (1) here, the grid / pair patterns: a regular layout of G sets; (2) on worker
 * threads, each with its own seed, the free-form search aimed at G + 1 and up only, within budgetMs. The most sets win
 * (a regular layout on a tie). Never more sets than a full nestParallel finds.
 */
export async function nestCount(types, opts, nfpCache = new Map(), { budgetMs = 1200, threads = 1 } = {}) {
  const t0 = Date.now();
  const slim = types.map(({ type, outline, area, ratio, rotations }) => ({ type, outline, area, ratio, rotations }));
  const { baseNfps } = await ensureNfps(slim, opts, nfpCache, threads);
  const budget = Math.max(150, budgetMs);
  const base = { ...opts, polishMs: 0, baseNfps };
  // (1) the regular layouts (and the deterministic free-form probe), a fifth of the budget
  const grid = nest(slim, { ...base, timeLimitMs: budget * 0.1, gridMs: budget * 0.1, grid: true, seed: 0 });
  // (2) one more than that, and up
  const left = Math.max(100, budget - (Date.now() - t0));
  const runs = [];
  for (let i = 1; i <= Math.max(1, threads); i++) {
    const o = { timeLimitMs: left, grid: false, seed: i, startN: (grid.sets || 0) + 1 };
    runs.push(threads <= 1 ? Promise.resolve(nest(slim, { ...base, ...o })) : runWorker({ mode: 'nest', types: slim, opts: { ...base, ...o } }));
  }
  const results = [grid, ...(await Promise.all(runs))];
  if (process.env.NEST_DEBUG) console.log("count", results.map((x) => `${x.sets}/${x.tried}/${x.elapsedMs}`).join(" "), "left", left);
  const used = (r) => (r.used ? r.used.w * r.used.h : Infinity);
  results.sort((x, y) => y.sets - x.sets || (y.regular ? 1 : 0) - (x.regular ? 1 : 0) || used(x) - used(y));
  const r = results[0];
  r.elapsedMs = Date.now() - t0;
  r.count = true;
  return r;
}
