// The cache store (docs/specs/gold-flow-server.md §5): content-addressed by sha256, so the same bytes are kept once, a read can always
// be checked against its own name, and nothing here depends on what the site called the file. Used by `print` (what the site already
// rendered), `files` and `offline`. Layout: <dir>/<first two hex>/<sha256>. LRU inside its own share of the cap: every read touches the
// file's time, and prune() removes the least recently used first. prune() touches only files named like a sha256 inside a two-hex
// folder: anything else in the folder is not ours and stays.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const SHA = /^[0-9a-f]{64}$/;
const SHARD = /^[0-9a-f]{2}$/;
const TMP = /^\.tmp-[0-9a-f]{8,}$/;
export const isSha = (s) => typeof s === "string" && SHA.test(s);

/** @param {{ dir: string, maxBytes: number, now?: () => number }} o */
export function createCache({ dir, maxBytes, now = Date.now }) {
  mkdirSync(dir, { recursive: true });
  const fileOf = (sha) => join(dir, sha.slice(0, 2), sha);

  /** every file of ours: { sha, path, size, at } */
  function scan() {
    const out = [];
    for (const shard of readdirSync(dir, { withFileTypes: true })) {
      if (!shard.isDirectory() || !SHARD.test(shard.name)) continue;
      for (const f of readdirSync(join(dir, shard.name), { withFileTypes: true })) {
        if (!f.isFile() || !SHA.test(f.name) || f.name.slice(0, 2) !== shard.name) continue;
        const path = join(dir, shard.name, f.name);
        try {
          const st = statSync(path);
          out.push({ sha: f.name, path, size: st.size, at: st.mtimeMs });
        } catch {
          // removed meanwhile
        }
      }
    }
    return out;
  }

  const touch = (path) => {
    try {
      const t = new Date(now());
      utimesSync(path, t, t);
    } catch {
      // a read must not fail because the time could not be set
    }
  };

  return {
    dir,
    maxBytes,
    path: (sha) => (isSha(sha) ? fileOf(sha) : null),
    has: (sha) => isSha(sha) && existsSync(fileOf(sha)),
    /** the bytes, checked against their name; a file that no longer matches its name is removed and reads as missing */
    get(sha) {
      if (!isSha(sha)) return null;
      const path = fileOf(sha);
      let bytes;
      try {
        bytes = readFileSync(path);
      } catch {
        return null;
      }
      if (createHash("sha256").update(bytes).digest("hex") !== sha) {
        rmSync(path, { force: true });
        return null;
      }
      touch(path);
      return bytes;
    },
    /** keep the bytes; returns their sha256. More than the whole share can never be kept: refused, not half stored */
    put(bytes) {
      const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
      if (buf.length > maxBytes) throw new Error(`cache: ${buf.length} bytes is more than the whole share (${maxBytes})`);
      const sha = createHash("sha256").update(buf).digest("hex");
      const path = fileOf(sha);
      if (existsSync(path)) {
        touch(path);
        return sha;
      }
      mkdirSync(join(dir, sha.slice(0, 2)), { recursive: true });
      const tmp = join(dir, `.tmp-${sha.slice(0, 16)}`);
      writeFileSync(tmp, buf);
      renameSync(tmp, path);
      touch(path);
      this.prune(sha);
      return sha;
    },
    stats() {
      const all = scan();
      return { items: all.length, bytes: all.reduce((n, f) => n + f.size, 0) };
    },
    /** remove the least recently used until the share fits; `keep` (a sha) is never removed. Also removes our own stale temp files */
    prune(keep = "") {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        if (e.isFile() && TMP.test(e.name)) {
          try {
            if (now() - statSync(join(dir, e.name)).mtimeMs > 3600_000) rmSync(join(dir, e.name), { force: true });
          } catch {
            // gone
          }
        }
      }
      const all = scan().sort((a, b) => a.at - b.at);
      let bytes = all.reduce((n, f) => n + f.size, 0);
      let removed = 0;
      for (const f of all) {
        if (bytes <= maxBytes) break;
        if (f.sha === keep) continue;
        rmSync(f.path, { force: true });
        bytes -= f.size;
        removed++;
      }
      return { removed, bytes };
    },
  };
}
