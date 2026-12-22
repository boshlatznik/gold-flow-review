// A migration that main already carries may have run on production. The runner (scripts/migrate.mjs) tracks migrations by file
// name, so an edit to such a file never runs there, and code that needs the new part breaks live (CTO 1.12, 0323). Every
// migrations/ file present on the base ref must stay byte-identical, and must not be deleted or renamed. New scope = a new file.
// usage: node scripts/migrations-frozen.mjs [base-ref]   (default origin/main; exit 1 with the list when a frozen file changed)
import { execFileSync } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";

/**
 * A migration that RAISED on production and rolled back was never recorded as applied, so its text may be fixed once.
 * Pinned to the sha256 of the failed text: once the fix is on main the hash no longer matches and the file is frozen again.
 * 0340 (CTO 6.12.2026): "[migrate] failed: 0340: 192380 runs at s-2d82637e are on 2 different partners" — migrate check shows it pending.
 */
export const NEVER_APPLIED = new Map([["migrations/0340_wo_192380_unmerge_to_ship.sql", "4b0d574eb08c39b9ba163ca3e7713e6c62bbc8814e37e0a30c25c96ca31600a0"]]);
const sha = (b) => createHash("sha256").update(Buffer.from(b)).digest("hex");

/** base, head: Map<path, Buffer|undefined>. Returns the problems, one line each. */
export function frozenViolations(base, head) {
  const out = [];
  for (const [path, before] of base) {
    if (!/^migrations\/.+\.sql$/.test(path)) continue;
    const now = head.get(path);
    if (now === undefined) out.push(`${path}: deleted or renamed (it may already have run on production)`);
    else if (!Buffer.from(now).equals(Buffer.from(before)) && NEVER_APPLIED.get(path) !== sha(before)) out.push(`${path}: changed (it may already have run on production: put new scope in a new migration)`);
  }
  return out;
}

function git(args) {
  return execFileSync("git", args, { maxBuffer: 1 << 28 });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const ref = process.argv[2] || "origin/main";
  const names = git(["ls-tree", "-r", "--name-only", ref, "--", "migrations"]).toString().split("\n").filter((p) => p.endsWith(".sql"));
  const base = new Map(names.map((p) => [p, git(["show", `${ref}:${p}`])]));
  const head = new Map(names.map((p) => [p, existsSync(p) ? readFileSync(p) : undefined]));
  const bad = frozenViolations(base, head);
  if (bad.length) {
    console.error(`migrations already on ${ref} were edited:\n  ${bad.join("\n  ")}`);
    process.exit(1);
  }
  console.log(`migrations-frozen: ${names.length} migrations on ${ref} unchanged`);
}
