#!/usr/bin/env node
/**
 * The nightly database dump did not shrink (resilience audit 10.12.2026, #13): a dump smaller than 70% of the last good one
 * (`backup_runs.db_bytes` of the last `ok` / `no-files` run — both hold the whole database) fails the run, so a backup that
 * silently lost tables or rows is red and alerts. The artifact is still uploaded before this check: a smaller dump is kept, only flagged.
 * A real drop (old data purged on purpose) is accepted once by running the workflow by hand with `accept_smaller` ticked.
 *
 *   node scripts/backup/size-check.mjs <current bytes> <previous good bytes or empty> [accept]
 */
import { fileURLToPath } from "node:url";

export const MIN_RATIO = 0.7;

/** @returns {{ ok: boolean, message: string }} */
export function sizeVerdict(current, previous, { accept = false, ratio = MIN_RATIO } = {}) {
  const cur = Number(current);
  const prev = Number(previous);
  const mb = (n) => `${(n / 1024 / 1024).toFixed(1)} MB`;
  if (!Number.isFinite(cur) || cur <= 0) return { ok: false, message: "the database dump is empty or missing" };
  if (!previous || !Number.isFinite(prev) || prev <= 0) return { ok: true, message: `dump ${mb(cur)}; no earlier good backup to compare with` };
  const share = cur / prev;
  const line = `dump ${mb(cur)}, last good ${mb(prev)} (${Math.round(share * 100)}%)`;
  if (share >= ratio) return { ok: true, message: line };
  if (accept) return { ok: true, message: `${line}: smaller than ${Math.round(ratio * 100)}%, accepted by hand (accept_smaller)` };
  return { ok: false, message: `${line}: smaller than ${Math.round(ratio * 100)}% of the last good backup` };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [current, previous, accept] = process.argv.slice(2);
  const v = sizeVerdict(current, previous, { accept: accept === "true" });
  if (v.ok) console.log(`[size-check] ${v.message}`);
  else {
    console.log(`::error::[size-check] ${v.message}. The backup was saved and is marked failed. If data was removed on purpose, run "Nightly backup" by hand with accept_smaller ticked.`);
    process.exit(1);
  }
}
