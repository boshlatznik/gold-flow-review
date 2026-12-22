// Parity of the Hashavshevet queries (docs/specs/gold-flow-server.md §10, stage 14): for the same request, the old script's answer
// and this module's answer are reduced to a hash and counts, and only those go to the site. Rows from Hashavshevet never do.
//
// The same reduction is in the site (src/lib/mes/rules/hash-parity.ts), which hashes the old script's answer as it arrives; a DB test
// (_test/db/server-hash-parity.test.ts) holds the two to the same result on the same answer.
//
//   canonical(v): JSON with every object's keys sorted, no white space; numbers as JSON writes them
//   one exception: the error texts of `docfull` (PowerShell wraps a .NET message in its own words), compared by count only
import { createHash } from "node:crypto";

export function canonical(v) {
  if (v === null || v === undefined) return "null";
  if (typeof v === "number") return Number.isFinite(v) ? JSON.stringify(v) : "null";
  if (typeof v === "boolean" || typeof v === "string") return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (typeof v === "object") {
    const keys = Object.keys(v)
      .filter((k) => v[k] !== undefined)
      .sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(",")}}`;
  }
  return "null";
}

const sha = (text) => createHash("sha256").update(text, "utf8").digest("hex");

/** what is compared of an answer: the answer itself, but docfull's error texts only by their count */
export function comparable(kind, data) {
  if (kind === "docfull" && data && typeof data === "object" && Array.isArray(data.errors)) return { ...data, errors: data.errors.length };
  return data;
}

/**
 * An answer → { hash, parts }: the hash of the whole answer, and per top-level part the number of rows and the first 12 hex of its own
 * hash, so a difference shows where it is without a single row leaving this computer.
 */
export function digest(kind, data) {
  const c = comparable(kind, data);
  const parts = {};
  if (c && typeof c === "object" && !Array.isArray(c))
    for (const k of Object.keys(c).sort()) parts[k] = { n: Array.isArray(c[k]) ? c[k].length : c[k] === null || c[k] === undefined ? 0 : 1, h: sha(canonical(c[k])).slice(0, 12) };
  return { hash: sha(canonical(c)), parts };
}

/**
 * The sync trigger, as the old script decides it: the site answered sync, and the writer's task was not started in the last 60
 * seconds. In watch mode this only says what it would do; the old script still starts the task.
 */
export const SYNC_EVERY_MS = 60_000;
export function syncDecision(sync, lastStartAt, now) {
  if (!sync) return { start: false, waitMs: null };
  const left = lastStartAt === null ? 0 : SYNC_EVERY_MS - (now - lastStartAt);
  return left <= 0 ? { start: true, waitMs: null } : { start: false, waitMs: left };
}
