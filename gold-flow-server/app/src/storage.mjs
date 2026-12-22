// Shared by the data-keeping modules (`cache`, `files`; docs/specs/gold-flow-server.md §5, gold-server-host.md §2a): where the data
// root is, how big the whole program may grow, and the checks before any write. Everything here is pure Node (no native addon, no
// PowerShell, no icacls).
//   • one cap for the whole data root (default 100 GB) and a free-space guard (default 10 GB), shared by every module that stores data;
//   • a module removes only what it made itself, by its own name pattern; nothing else is ever deleted.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, renameSync, statSync, statfsSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseConfig } from "./config.mjs";

export const GIB = 1024 ** 3;
export const DEFAULT_CAP_GB = 100;
export const GUARD_FREE_GB = 10;

/**
 * The data root, the cap and the roles of this computer: the module's own settings first (tests, an admin), else config/core.json
 * (`dataDir`, `dataCapGb`, `roles`, written by the setup). null dir = nothing to keep data in (the role was not ticked).
 * @returns {{ dir: string | null, capBytes: number, roles: string[] }}
 */
export function storageRoot(settings = {}, env = process.env) {
  let core = {};
  const base = env.GF_DATA_DIR || (env.ProgramData ? join(env.ProgramData, "GOLD FLOW Server") : "");
  if (base) {
    try {
      core = parseConfig(readFileSync(join(base, "config", "core.json"), "utf8"), "core.json");
    } catch {
      core = {};
    }
  }
  const dir = typeof settings.dataDir === "string" && settings.dataDir ? settings.dataDir : typeof core.dataDir === "string" && core.dataDir ? core.dataDir : null;
  const gb = Number(settings.capGb ?? core.dataCapGb);
  return { dir, capBytes: Math.round((Number.isFinite(gb) && gb > 0 ? Math.min(gb, DEFAULT_CAP_GB) : DEFAULT_CAP_GB) * GIB), roles: Array.isArray(core.roles) ? core.roles.filter((r) => typeof r === "string") : [] };
}

/** total bytes of every file under dir (0 when it is not there) */
export function dirBytes(dir) {
  let total = 0;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) total += dirBytes(p);
    else if (e.isFile()) {
      try {
        total += statSync(p).size;
      } catch {
        // gone meanwhile
      }
    }
  }
  return total;
}

/** free bytes on the drive that holds dir; null when the platform can't say */
export function freeBytes(dir) {
  try {
    let at = dir;
    for (let i = 0; i < 12; i++) {
      try {
        statSync(at);
        break;
      } catch {
        at = dirname(at);
      }
    }
    const s = statfsSync(at);
    return Number(s.bavail) * Number(s.bsize);
  } catch {
    return null;
  }
}

/**
 * May `need` more bytes be written under the data root? Not when the root would pass its cap, nor when the drive would be left with
 * less than the guard (the server itself must never fill up). `used` and `free` are injected for tests.
 * @returns {{ ok: true } | { ok: false, why: "cap" | "free" }}
 */
export function room({ used, free, need = 0, capBytes, guardBytes = GUARD_FREE_GB * GIB }) {
  if (used + need > capBytes) return { ok: false, why: "cap" };
  if (free !== null && free - need < guardBytes) return { ok: false, why: "free" };
  return { ok: true };
}

/** write a JSON file atomically (a crash mid-write never leaves half a file), UTF-8 without a BOM */
export function writeJsonAtomic(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value));
  renameSync(tmp, file);
}

export function readJson(file, fallback) {
  try {
    return parseConfig(readFileSync(file, "utf8"), file);
  } catch {
    return fallback;
  }
}

export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/**
 * A relative path of the site's Blob that is safe to make under a folder on Windows and Linux: segments only, no `..`, no drive, no
 * backslash, no characters Windows refuses, no reserved device names, no trailing dot or space. false = skip the file and report it.
 */
export function safeRelPath(p) {
  if (typeof p !== "string" || !p || p.length > 400 || p.startsWith("/")) return false;
  for (const seg of p.split("/")) {
    if (!seg || seg === "." || seg === ".." || seg.length > 200) return false;
    // eslint-disable-next-line no-control-regex
    if (/[\\:*?"<>|%\u0000-\u001f\u007f]/.test(seg)) return false;
    if (/[. ]$/.test(seg)) return false;
    if (/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i.test(seg)) return false;
  }
  return true;
}
