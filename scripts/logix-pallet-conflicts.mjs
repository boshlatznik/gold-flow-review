// Offline check for explicit WO pallet claims in a sanitized WaitingJob[] snapshot.
// Usage: node scripts/logix-pallet-conflicts.mjs < snapshot.json
import { readFileSync } from "node:fs";

function requiredId(value, field) {
  if (typeof value !== "string" || !value.trim() || value !== value.trim()) {
    throw new Error(`Invalid ${field}`);
  }
  return value;
}

function conflicts(jobs) {
  if (!Array.isArray(jobs)) throw new Error("Expected an array of waiting jobs");
  const owners = new Map();
  for (const job of jobs) {
    const orderId = requiredId(job.orderId, "orderId");
    if (!Array.isArray(job.parts)) throw new Error("Expected parts array");
    for (const { part, woIds } of job.parts) {
      if (!Number.isSafeInteger(part) || part < 1 || !Array.isArray(woIds)) {
        throw new Error("Invalid part or woIds");
      }
      for (const woId of woIds) {
        requiredId(woId, "woId");
        if (!owners.has(woId)) owners.set(woId, new Map());
        owners.get(woId).set(JSON.stringify([orderId, part]), { orderId, part });
      }
    }
  }
  return Array.from(owners, ([woId, claims]) => ({
    woId,
    claims: [...claims.values()].sort((a, b) => a.orderId.localeCompare(b.orderId) || a.part - b.part),
  }))
    .filter(({ claims }) => claims.length > 1)
    .sort((a, b) => a.woId.localeCompare(b.woId));
}

try {
  const duplicateClaims = conflicts(JSON.parse(readFileSync(0, "utf8")));
  console.log(JSON.stringify({ duplicateClaims }, null, 2));
  if (duplicateClaims.length) process.exitCode = 1;
} catch {
  console.error("Invalid waiting-job snapshot. Expected orderId and parts with part and woIds.");
  process.exitCode = 2;
}
