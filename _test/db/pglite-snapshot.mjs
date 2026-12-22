// The migrated PGlite database, made once per DB test run and loaded by every test file (CTO 1.12, CI round 2).
// A fresh PGlite plus the ~300 migrations took ~3.0 s in every test file; loading this snapshot takes ~0.9 s.
// The snapshot is valid only for the exact migrations (names and contents) and PGlite version it was made from: anything else
// and fake-db.mjs migrates from scratch, as before. scripts/run-db-tests.mjs makes it; GF_PGLITE_SNAPSHOT=off turns it off.
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const migrationFiles = (root = process.cwd()) =>
  fs
    .readdirSync(path.join(root, "migrations"))
    .filter((name) => name.endsWith(".sql"))
    .sort((a, b) => a.localeCompare(b));

function pgliteVersion(root) {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, "node_modules/@electric-sql/pglite/package.json"), "utf8")).version ?? "";
  } catch {
    return "";
  }
}

/** what the snapshot depends on: every migration's name and bytes, in order, and the PGlite version */
export function migrationsKey(root = process.cwd()) {
  const h = createHash("sha256");
  h.update(`pglite ${pgliteVersion(root)}\n`);
  for (const name of migrationFiles(root)) {
    h.update(`${name}\n`);
    h.update(fs.readFileSync(path.join(root, "migrations", name)));
    h.update("\n");
  }
  return h.digest("hex").slice(0, 16);
}

export const snapshotPath = (key, dir = os.tmpdir()) => path.join(dir, `gf-pglite-${key}.tar`);

/** the snapshot file to load, or null: missing, turned off, or made from other migrations */
export function validSnapshot(env = process.env, root = process.cwd()) {
  const file = env.GF_PGLITE_SNAPSHOT;
  if (!file || file === "off") return null;
  try {
    const key = fs.readFileSync(`${file}.key`, "utf8").trim();
    if (key !== migrationsKey(root) || !fs.existsSync(file)) return null;
    return file;
  } catch {
    return null;
  }
}

/** apply every migration, in the order the site applies them */
export async function migrate(db, root = process.cwd()) {
  for (const name of migrationFiles(root)) await db.exec(fs.readFileSync(path.join(root, "migrations", name), "utf8"));
}

/** make the snapshot (a fresh PGlite, all migrations, dumped) unless a valid one is there; returns its path */
export async function ensureSnapshot({ root = process.cwd(), dir = os.tmpdir() } = {}) {
  const key = migrationsKey(root);
  const file = snapshotPath(key, dir);
  if (validSnapshot({ GF_PGLITE_SNAPSHOT: file }, root)) return file;
  const { PGlite } = await import("@electric-sql/pglite");
  const db = new PGlite();
  await db.waitReady;
  await migrate(db, root);
  const dump = await db.dumpDataDir("none");
  await db.close();
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, Buffer.from(await dump.arrayBuffer()));
  fs.renameSync(tmp, file);
  fs.writeFileSync(`${file}.key`, key);
  return file;
}
