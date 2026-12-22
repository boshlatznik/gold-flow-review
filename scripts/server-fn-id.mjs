// Readable server-function ids (spec 05A, 22.11.2026), for tanstackStart({ serverFns: { generateFunctionId } }).
// The default id is a SHA-256 hash, so Vercel Observability showed "/_serverFn/<hash>" and nobody could tell which function was slow.
// Result: <file>.<function>.<6 hex of the project-relative path>, e.g. hash-query.hashReport.3f9a1c. URL-safe characters only.
// The id changes once for every function. It was shipped after Skew Protection (PR #70): tabs on the old version stay pinned to the old deployment.
import { createHash } from "node:crypto";

const safe = (text) => String(text).replace(/[^A-Za-z0-9_-]/g, "_");

/** @param {{ filename: string, functionName: string }} o */
export function serverFnId({ filename, functionName }) {
  const path = String(filename).replace(/\\/g, "/");
  // the hash is of the path from src/ (or the whole path when there is none): the same on every machine, whatever the checkout directory
  const rel = path.includes("/src/") ? path.slice(path.lastIndexOf("/src/") + 1) : path.replace(/^\.?\//, "");
  const base = safe((path.split("/").pop() ?? "").replace(/\.(server\.)?tsx?$/, ""));
  const fn = safe(String(functionName).replace(/_createServerFn_handler$/, ""));
  const hash = createHash("sha1").update(rel).digest("hex").slice(0, 6);
  return `${base}.${fn}.${hash}`;
}
