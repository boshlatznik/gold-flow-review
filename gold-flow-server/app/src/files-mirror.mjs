// The files mirror and the nightly export (docs/specs/gold-flow-server.md §5, gold-server-host.md §7 option B). Logic only: the module
// (modules/files.mjs) passes in the site call, the folders and the clock, so everything here is tested without a network.
//
//   <data>\files\plants\<plant>\…      the site's Blob files, one copy each, under their own pathname
//   <data>\files\.index.json           { v, files: { <pathname>: { size, sha256, at } }, since }
//   <data>\exports\<YYYY-MM-DD>\<table>.ndjson + manifest.json     kept 7 days
//
// It is READ-ONLY toward the site: it only GETs /api/server/files (list, one file, one table page) and never writes anything back, so it
// can never corrupt the cloud copy. It deletes nothing from the mirror (a file gone from Blob stays here: this is the restore source),
// and from `exports` only whole days of its own older than 7.
import { createHash } from "node:crypto";
import { createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { dirBytes, readJson, room, safeRelPath, sha256, writeJsonAtomic } from "./storage.mjs";

export const LIST_LIMIT = 500;
export const EXPORT_KEEP_DAYS = 7;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** the tables the site exports, in this order (the site's list is the closed one: rules/gold-server-files.ts EXPORT_TABLES) */
export const EXPORT_TABLES = ["orders", "items", "customers", "partners", "pallets", "deliveries", "movements", "machines"];

const q = (params) => new URLSearchParams(Object.entries(params).filter(([, v]) => v !== "" && v !== undefined)).toString();

/** @param {(path: string) => Promise<Response>} site  GET only */
export function createMirror({ site, dir, capBytes, rootDir = dir, guardBytes, free = () => null, now = Date.now, log = () => {} }) {
  const filesDir = join(dir, "files");
  const exportsDir = join(dir, "exports");
  const indexFile = join(filesDir, ".index.json");
  const loaded = readJson(indexFile, { v: 1, files: {}, since: "" });
  const index = { v: 1, files: loaded.files && typeof loaded.files === "object" ? loaded.files : {}, since: typeof loaded.since === "string" ? loaded.since : "" };
  mkdirSync(filesDir, { recursive: true });

  const save = () => writeJsonAtomic(indexFile, index);
  const getJson = async (url) => {
    const res = await site(url);
    if (!res.ok) throw new Error(`the site answered ${res.status} for ${url.split("?")[0]}`);
    return res.json();
  };

  /** the whole list (or what is new since `since`): [{ pathname, size, uploadedAt }]. Reads only. */
  async function list(since = "") {
    const out = [];
    let cursor = "";
    do {
      const page = await getJson(`/api/server/files?${q({ cursor, limit: LIST_LIMIT, since })}`);
      if (!page.ok || !Array.isArray(page.items)) throw new Error("the site's list is not valid");
      for (const it of page.items) {
        if (it && typeof it.pathname === "string" && Number.isFinite(it.size) && it.size >= 0) out.push({ pathname: it.pathname, size: it.size, uploadedAt: String(it.uploadedAt ?? "") });
      }
      cursor = typeof page.cursor === "string" ? page.cursor : "";
    } while (cursor);
    return out;
  }

  /** watch: count what the site has and what this mirror lacks. Downloads nothing: the sizes are known before the module is turned on */
  async function plan() {
    const all = await list("");
    let missing = 0;
    let missingBytes = 0;
    let bytes = 0;
    for (const f of all) {
      bytes += f.size;
      const have = index.files[f.pathname];
      if (!have || have.size !== f.size) {
        missing++;
        missingBytes += f.size;
      }
    }
    return { remoteFiles: all.length, remoteBytes: bytes, missing, missingBytes };
  }

  /** one file: streamed to a temp file while its sha256 and size are computed, checked against the list, then moved into place */
  async function fetchOne(f) {
    const target = join(filesDir, ...f.pathname.split("/"));
    mkdirSync(dirname(target), { recursive: true });
    const tmp = `${target}.gf-part`;
    const res = await site(`/api/server/files?${q({ path: f.pathname })}`);
    if (!res.ok || !res.body) throw new Error(`the site answered ${res.status} for a file`);
    const hash = createHash("sha256");
    let size = 0;
    const meter = new Transform({
      transform(chunk, _enc, cb) {
        hash.update(chunk);
        size += chunk.length;
        cb(null, chunk);
      },
    });
    try {
      await pipeline(Readable.fromWeb(res.body), meter, createWriteStream(tmp));
      if (size !== f.size) throw new Error(`size ${size} is not the listed ${f.size}`);
      renameSync(tmp, target);
    } catch (e) {
      rmSync(tmp, { force: true });
      throw e;
    }
    return { size, sha256: hash.digest("hex") };
  }

  /**
   * live: bring the mirror up to date. `full` walks the whole list; otherwise only what is new since the last clean pass (less the
   * ten minutes of safety). Stops at the cap or the free-space guard (error "disk"), at maxFiles, or when `stop()` says so.
   */
  async function sync({ full = false, maxFiles = 2000, stop = () => false } = {}) {
    const since = full || !index.since ? "" : new Date(Date.parse(index.since) - 10 * 60_000).toISOString();
    const all = await list(since);
    const todo = all.filter((f) => !index.files[f.pathname] || index.files[f.pathname].size !== f.size);
    let used = dirBytes(rootDir);
    let got = 0;
    let bytes = 0;
    const errors = [];
    let disk = "";
    let stopped = false;
    let unsaved = 0;
    for (const f of todo) {
      if (stop()) {
        stopped = true;
        break;
      }
      if (got >= maxFiles) {
        stopped = true;
        break;
      }
      if (!safeRelPath(f.pathname)) {
        errors.push(`skipped ${f.pathname.slice(0, 60)}: not a safe name here`);
        continue;
      }
      const ok = room({ used, free: free(), need: f.size, capBytes, guardBytes });
      if (!ok.ok) {
        disk = ok.why;
        break;
      }
      try {
        const r = await fetchOne(f);
        index.files[f.pathname] = { size: r.size, sha256: r.sha256, at: new Date(now()).toISOString() };
        got++;
        bytes += r.size;
        used += r.size;
        if (++unsaved >= 500) {
          save();
          unsaved = 0;
        }
      } catch (e) {
        errors.push(`${f.pathname.slice(0, 60)}: ${e instanceof Error ? e.message : e}`);
        log("FILE_FAILED", `${f.pathname}: ${e instanceof Error ? e.message : e}`);
      }
    }
    // the cursor moves only after a pass that listed everything it asked for and took everything: otherwise the next pass looks again
    const clean = !disk && !stopped && errors.length === 0;
    if (clean) {
      const newest = all.reduce((m, f) => (f.uploadedAt > m ? f.uploadedAt : m), index.since);
      if (newest) index.since = newest;
    }
    save();
    return { listed: all.length, downloaded: got, bytes, errors, disk, clean, remaining: Math.max(0, todo.length - got - errors.length) };
  }

  /** parity of the mirror with its own record: every indexed file is there with the size it was stored with. Cheap (stat only) */
  function check() {
    let files = 0;
    let bytes = 0;
    const bad = [];
    for (const [p, v] of Object.entries(index.files)) {
      const target = join(filesDir, ...p.split("/"));
      try {
        const st = statSync(target);
        if (st.size !== v.size) bad.push(p);
        else {
          files++;
          bytes += st.size;
        }
      } catch {
        bad.push(p);
      }
    }
    return { files, bytes, bad };
  }

  /** the slow check, a sample at a time: read the file again and compare its sha256 with the one recorded when it was stored */
  function verifySample(n = 50, pick = Math.random) {
    const keys = Object.keys(index.files);
    const bad = [];
    let checked = 0;
    for (let i = 0; i < Math.min(n, keys.length); i++) {
      const p = keys[Math.floor(pick() * keys.length)];
      checked++;
      try {
        const bytes = readFileSync(join(filesDir, ...p.split("/")));
        if (sha256(bytes) !== index.files[p].sha256) bad.push(p);
      } catch {
        bad.push(p);
      }
    }
    return { checked, bad };
  }

  // ── the nightly export ──
  /** the newest complete export day, or "" */
  function lastExportDay() {
    const days = readdirSync(exportsDir, { withFileTypes: true }).filter((e) => e.isDirectory() && DAY.test(e.name) && existsSync(join(exportsDir, e.name, "manifest.json")));
    return days.map((e) => e.name).sort().pop() ?? "";
  }

  /** @param {string} day YYYY-MM-DD (local) */
  async function runExport(day, { pageLimit = 1000, stop = () => false } = {}) {
    mkdirSync(exportsDir, { recursive: true });
    if (!DAY.test(day)) throw new Error("export: bad day");
    const done = join(exportsDir, day);
    if (existsSync(join(done, "manifest.json"))) return { day, skipped: true };
    const tmp = join(exportsDir, `${day}.part`);
    rmSync(tmp, { recursive: true, force: true });
    mkdirSync(tmp, { recursive: true });
    const tables = {};
    const skipped = new Set();
    for (const table of EXPORT_TABLES) {
      let after = "";
      let rows = 0;
      const hash = createHash("sha256");
      const file = join(tmp, `${table}.ndjson`);
      writeFileSync(file, "");
      const out = createWriteStream(file);
      try {
        do {
          if (stop()) throw new Error("export: stopped");
          const used = dirBytes(rootDir);
          const ok = room({ used, free: free(), need: 8 * 1024 * 1024, capBytes, guardBytes });
          if (!ok.ok) throw new Error(`export: no room (${ok.why})`);
          const page = await getJson(`/api/server/files?${q({ export: table, after, limit: pageLimit })}`);
          if (!page.ok || !Array.isArray(page.items)) throw new Error(`export: the site's ${table} page is not valid`);
          for (const k of page.skipped ?? []) skipped.add(`${table}.${String(k).slice(0, 60)}`);
          const text = page.items.map((r) => JSON.stringify(r)).join("\n");
          if (text) {
            const chunk = `${text}\n`;
            hash.update(chunk);
            if (!out.write(chunk)) await new Promise((r) => out.once("drain", r));
            rows += page.items.length;
          }
          after = typeof page.cursor === "string" ? page.cursor : "";
        } while (after);
      } finally {
        await new Promise((r) => out.end(r));
      }
      tables[table] = { rows, sha256: hash.digest("hex") };
    }
    writeFileSync(join(tmp, "manifest.json"), JSON.stringify({ v: 1, day, at: new Date(now()).toISOString(), tables, skippedColumns: [...skipped].sort() }, null, 2));
    renameSync(tmp, done);
    return { day, tables, skipped: false };
  }

  /** whole export days older than the newest 7 (only folders named like a day, with their own manifest): returns the days removed */
  function pruneExports(keep = EXPORT_KEEP_DAYS) {
    if (!existsSync(exportsDir)) return [];
    const days = readdirSync(exportsDir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && DAY.test(e.name) && existsSync(join(exportsDir, e.name, "manifest.json")))
      .map((e) => e.name)
      .sort();
    const old = days.slice(0, Math.max(0, days.length - keep));
    for (const d of old) rmSync(join(exportsDir, d), { recursive: true, force: true });
    // a half-written day of ours (day.part) that was not finished
    for (const e of readdirSync(exportsDir, { withFileTypes: true })) if (e.isDirectory() && /^\d{4}-\d{2}-\d{2}\.part$/.test(e.name)) rmSync(join(exportsDir, e.name), { recursive: true, force: true });
    return old;
  }

  return {
    index,
    list,
    plan,
    sync,
    check,
    verifySample,
    runExport,
    pruneExports,
    lastExportDay: () => (existsSync(exportsDir) ? lastExportDay() : ""),
    dirs: { files: filesDir, exports: exportsDir },
  };
}
