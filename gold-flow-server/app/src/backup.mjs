// The backup module's logic (docs/specs/gold-flow-server.md §5, §10; docs/specs/gold-server-host.md §2a, the owner 30.11: D: up to 100 GB,
// 7 days). It replaces public/backup/gold-flow-backup.ps1 (the nightly copy of the cloud backups from GitHub) without PowerShell.
// Everything here takes its dependencies as arguments (fetch, folder, clock), so the tests run it against a stand-in of GitHub.
//
//   • a day is copied only if it is not here yet; it is downloaded whole, checked (a real zip, every entry's CRC, manifest.json present
//     and for that day), its sha256 written to copies.json, and only then renamed to its final name
//   • the copies are in a folder of their own, named gold-flow-backup-<day>.zip; this code deletes only files that are in its own
//     copies.json AND carry that name: never a cloud backup, never the old %LOCALAPPDATA%\GoldFlowBackup folder, never any other file
//   • the newest `keepDays` (14, as the old script kept; the owner 13.12, plan item 9) verified copies are kept; an older one goes only while at least `keepDays` verified copies are newer
//   • the cap (100 GB) and the free-space guard (10 GB) stop WRITING; the 7 days are never deleted for space
//   • the read-only GitHub token goes only to the API host (https://api.github.com), never to the signed download address it points to
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, open, readdir, rename, rm, stat, statfs, writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { createInflateRaw, inflateRawSync } from "node:zlib";
import { redact } from "./redact.mjs";

export const PREFIX = "gold-flow-backup-";
export const FILE_RE = /^gold-flow-backup-(\d{4}-\d{2}-\d{2})\.zip$/;
export const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
export const REPO_RE = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
export const GITHUB_API = "https://api.github.com";
/** the repository of the nightly backup (the same constant the site uses, src/lib/mes/api/backups.ts BACKUP_REPO) */
export const DEFAULT_REPO = "boshlatznik/GOLD_MES";
export const KEEP_DAYS = 14;
/** the newest verified copy older than this (by its day label) is red: on the site (ops-watch, the wizard's step 5) and in the self-test */
export const STALE_HOURS = 36;
export const CAP_GB = 100;
export const GUARD_GB = 10;
const GB = 1024 ** 3;

/** the GitHub API address: only GitHub, or this computer itself (the tests); a setting from the site can never move the token elsewhere */
export function apiBase(setting) {
  if (setting === undefined || setting === null || setting === "") return GITHUB_API;
  try {
    const u = new URL(String(setting));
    const loopback = u.protocol === "http:" && (u.hostname === "127.0.0.1" || u.hostname === "localhost");
    if (u.origin === GITHUB_API || loopback) return u.origin;
  } catch {
    // falls through
  }
  return null;
}

/** the module's settings, checked: a bad value falls back to the safe default and is named in `problems` */
export function backupSettings(s, env = process.env) {
  const problems = [];
  const mode = s?.mode === "live" ? "live" : "watch";
  const repo = s?.repo === undefined ? DEFAULT_REPO : String(s.repo);
  if (repo && !REPO_RE.test(repo)) problems.push(`repo "${repo}" is not owner/name`);
  const api = apiBase(s?.api);
  if (api === null) problems.push("api is not GitHub: ignored");
  const num = (v, min, max, d, name) => {
    if (v === undefined || v === null) return d;
    const n = Number(v);
    if (Number.isFinite(n) && n >= min && n <= max) return n;
    problems.push(`${name} must be ${min}..${max}: ${d} used`);
    return d;
  };
  const dataDir = typeof s?.dataDir === "string" && s.dataDir ? s.dataDir : join(env.GF_DATA_DIR || join(env.ProgramData || ".", "GOLD FLOW Server"), "data");
  return {
    mode,
    repo: REPO_RE.test(repo) ? repo : "",
    api: api ?? GITHUB_API,
    dir: typeof s?.dir === "string" && s.dir ? s.dir : join(dataDir, "backup"),
    compareDir: typeof s?.compareDir === "string" ? s.compareDir : "",
    keepDays: num(s?.keepDays, 1, 60, KEEP_DAYS, "keepDays"),
    capBytes: num(s?.dataCapGb, 1, 10_000, CAP_GB, "dataCapGb") * GB,
    guardBytes: num(s?.guardGb, 0, 1000, GUARD_GB, "guardGb") * GB,
    problems,
  };
}

// ── the zip: read end to end, without unpacking anything to disk ──
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
export function crc32(buf, crc = 0) {
  let c = ~crc >>> 0;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
}

/** a stream of an entry's data (inflated when needed) read to the end: its CRC-32 and size */
async function entryCrc(file, start, csize, method) {
  const src = createReadStream(file, { start, end: start + csize - 1 });
  const stream = method === 8 ? src.pipe(createInflateRaw()) : src;
  let crc = 0;
  let size = 0;
  await new Promise((resolve, reject) => {
    src.on("error", reject);
    stream.on("error", reject);
    stream.on("data", (chunk) => {
      crc = crc32(chunk, crc);
      size += chunk.length;
    });
    stream.on("end", resolve);
  });
  return { crc, size };
}

/**
 * Is this a whole, readable zip: the end record, the central directory, and every entry inflates to the CRC and size the directory
 * says? And what does manifest.json say? zip64 is not supported (the cloud backup is far below 4 GB); it is refused, never guessed.
 * @returns {Promise<{ ok: true, entries: number, manifest: any } | { ok: false, why: string }>}
 */
export async function inspectZip(file) {
  let fh;
  try {
    fh = await open(file, "r");
    const { size } = await fh.stat();
    if (size < 22) return { ok: false, why: "too small to be a zip" };
    const tailLen = Math.min(size, 22 + 65535);
    const tail = Buffer.alloc(tailLen);
    await fh.read(tail, 0, tailLen, size - tailLen);
    const at = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    if (at < 0) return { ok: false, why: "not a zip: no end record" };
    const count = tail.readUInt16LE(at + 10);
    const cdSize = tail.readUInt32LE(at + 12);
    const cdOff = tail.readUInt32LE(at + 16);
    if (count === 0xffff || cdSize === 0xffffffff || cdOff === 0xffffffff) return { ok: false, why: "zip64 is not supported" };
    if (cdOff + cdSize > size) return { ok: false, why: "the central directory is outside the file" };
    const cd = Buffer.alloc(cdSize);
    await fh.read(cd, 0, cdSize, cdOff);
    let p = 0;
    let manifest = null;
    for (let i = 0; i < count; i++) {
      if (p + 46 > cd.length || cd.readUInt32LE(p) !== 0x02014b50) return { ok: false, why: "a damaged central directory" };
      const method = cd.readUInt16LE(p + 10);
      const crc = cd.readUInt32LE(p + 16);
      const csize = cd.readUInt32LE(p + 20);
      const usize = cd.readUInt32LE(p + 24);
      const nameLen = cd.readUInt16LE(p + 28);
      const extraLen = cd.readUInt16LE(p + 30);
      const commentLen = cd.readUInt16LE(p + 32);
      const local = cd.readUInt32LE(p + 42);
      const name = cd.toString("utf8", p + 46, p + 46 + nameLen);
      p += 46 + nameLen + extraLen + commentLen;
      if (method !== 0 && method !== 8) return { ok: false, why: `${name}: an unknown compression (${method})` };
      const head = Buffer.alloc(30);
      await fh.read(head, 0, 30, local);
      if (head.readUInt32LE(0) !== 0x04034b50) return { ok: false, why: `${name}: no local header` };
      const start = local + 30 + head.readUInt16LE(26) + head.readUInt16LE(28);
      if (start + csize > size) return { ok: false, why: `${name}: its data is cut short` };
      const got = await entryCrc(file, start, csize, method);
      if (got.size !== usize || got.crc !== crc) return { ok: false, why: `${name}: the data does not match its checksum` };
      if (name === "manifest.json" || name.endsWith("/manifest.json")) {
        if (usize > 1_000_000) return { ok: false, why: "manifest.json is too big" };
        const raw = Buffer.alloc(csize);
        await fh.read(raw, 0, csize, start);
        try {
          manifest = JSON.parse((method === 8 ? inflateRawSync(raw) : raw).toString("utf8").replace(/^\uFEFF/, ""));
        } catch {
          return { ok: false, why: "manifest.json is not JSON" };
        }
      }
    }
    return { ok: true, entries: count, manifest };
  } catch (e) {
    return { ok: false, why: `unreadable: ${e instanceof Error ? e.message : e}` };
  } finally {
    await fh?.close().catch(() => {});
  }
}

export async function sha256File(file) {
  const h = createHash("sha256");
  for await (const chunk of createReadStream(file)) h.update(chunk);
  return h.digest("hex");
}

// ── copies.json: what this module made and verified (the only files it may ever delete) ──
export async function loadCopies(dir) {
  try {
    const j = JSON.parse((await readFile(join(dir, "copies.json"), "utf8")).replace(/^\uFEFF/, ""));
    const copies = {};
    for (const [day, c] of Object.entries(j?.copies ?? {})) {
      if (DAY_RE.test(day) && c && c.file === `${PREFIX}${day}.zip` && /^[0-9a-f]{64}$/.test(String(c.sha256))) copies[day] = { file: c.file, sha256: c.sha256, bytes: Number(c.bytes) || 0, verifiedAt: String(c.verifiedAt ?? "") };
    }
    return copies;
  } catch {
    return {};
  }
}

export async function saveCopies(dir, copies) {
  await mkdir(dir, { recursive: true });
  const tmp = join(dir, "copies.json.part");
  // UTF-8 without a BOM (lesson §11)
  await writeFile(tmp, `${JSON.stringify({ version: 1, copies }, null, 2)}\n`, "utf8");
  await rename(tmp, join(dir, "copies.json"));
}

/** the copies in the folder that still exist as files (a copy someone removed by hand drops out and is fetched again) */
export async function liveCopies(dir) {
  const copies = await loadCopies(dir);
  for (const [day, c] of Object.entries(copies)) {
    const st = await stat(join(dir, c.file)).catch(() => null);
    if (!st?.isFile() || st.size !== c.bytes) delete copies[day];
  }
  return copies;
}

/** days to delete: only verified copies of this module, only beyond the newest `keepDays`, and only while `keepDays` verified ones are newer */
export function pruneList(copies, keepDays) {
  const days = Object.keys(copies).sort().reverse();
  return days.length > keepDays ? days.slice(keepDays) : [];
}

export async function prune(dir, copies, keepDays, log = () => {}) {
  const gone = [];
  for (const day of pruneList(copies, keepDays)) {
    const c = copies[day];
    if (c.file !== `${PREFIX}${day}.zip` || !FILE_RE.test(c.file)) continue; // never a file that does not carry our own name
    await rm(join(dir, c.file), { force: true });
    delete copies[day];
    gone.push(day);
    log(`BACKUP_PRUNED ${day}`);
  }
  if (gone.length) await saveCopies(dir, copies);
  // a half-downloaded file of ours left by a crash: only .part files with our name, only after a day
  for (const f of await readdir(dir).catch(() => [])) {
    if (!/^gold-flow-backup-\d{4}-\d{2}-\d{2}\.zip\.part$/.test(f)) continue;
    const st = await stat(join(dir, f)).catch(() => null);
    if (st && Date.now() - st.mtimeMs > 86_400_000) await rm(join(dir, f), { force: true });
  }
  return gone;
}

export const totalBytes = (copies) => Object.values(copies).reduce((n, c) => n + c.bytes, 0);

/** may another `bytes` be written: under the cap, and free space stays above the guard. null = yes, else the reason */
export function mayWrite({ total, bytes, capBytes, free, guardBytes }) {
  if (total + bytes > capBytes) return "disk: over the cap";
  if (free !== null && free - bytes < guardBytes) return "disk: free space would drop below the guard";
  return null;
}

export async function freeBytes(dir) {
  try {
    const s = await statfs(dir);
    return Number(s.bavail) * Number(s.bsize);
  } catch {
    return null;
  }
}

// ── GitHub: the cloud backups are Actions artifacts named gold-flow-backup-<day> ──
async function github(fetchFn, url, token, signal) {
  const res = await fetchFn(url, { headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "gold-flow-server-backup" }, redirect: "manual", signal });
  return res;
}

/** the artifacts to copy: [{ day, id, size, url }], newest first. Throws with a redacted reason */
export async function listCloudBackups({ fetchFn = fetch, api, repo, token }) {
  const res = await github(fetchFn, `${api}/repos/${repo}/actions/artifacts?per_page=100`, token, AbortSignal.timeout(60_000));
  if (!res.ok) throw new Error(`GitHub answered ${res.status} for the list of backups`);
  const j = await res.json();
  const out = [];
  for (const a of Array.isArray(j?.artifacts) ? j.artifacts : []) {
    const m = /^gold-flow-backup-(\d{4}-\d{2}-\d{2})$/.exec(String(a?.name ?? ""));
    if (!m || a.expired) continue;
    out.push({ day: m[1], size: Number(a.size_in_bytes) || 0, url: String(a.archive_download_url ?? "") });
  }
  return out.sort((x, y) => (x.day < y.day ? 1 : -1));
}

/** a signed download address may only be https (http only on this computer, for the tests) */
function signedTarget(location, base) {
  const target = new URL(location, base);
  const loopback = target.protocol === "http:" && (target.hostname === "127.0.0.1" || target.hostname === "localhost");
  if (target.protocol !== "https:" && !loopback) throw new Error("the download address is not https");
  return target;
}

/** download one artifact whole to `dest` (the token goes to the API only; the signed address it redirects to gets no token) */
export async function downloadArtifact({ fetchFn = fetch, api, url, token, dest }) {
  if (!url.startsWith(`${api}/`)) throw new Error("the download address is not on the API host");
  const first = await github(fetchFn, url, token, AbortSignal.timeout(60_000));
  const location = first.headers.get("location");
  let res = first;
  if (first.status >= 300 && first.status < 400) {
    if (!location) throw new Error("GitHub did not return a download address");
    res = await fetchFn(signedTarget(location, url), { redirect: "error", signal: AbortSignal.timeout(30 * 60_000) });
  }
  await writeBody(res, dest);
}

/** download from a signed address the site handed over (16.12: no GitHub token on this computer); no token goes with it */
export async function downloadSigned({ fetchFn = fetch, url, dest }) {
  const res = await fetchFn(signedTarget(url, undefined), { redirect: "error", signal: AbortSignal.timeout(30 * 60_000) });
  await writeBody(res, dest);
}

async function writeBody(res, dest) {
  if (!res.ok || !res.body) throw new Error(`the download answered ${res.status}`);
  const fh = await open(dest, "w");
  try {
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      await fh.write(value);
    }
  } finally {
    await fh.close();
  }
}

/**
 * The backups through the paired site (POST /api/server/backup-cloud with this computer's token): `list()` = [{ day, size }] newest first,
 * `link(day)` = a signed address GitHub made a moment ago (it lives about a minute, so it is asked right before each download).
 * `post(body)` is the module's siteFetch. A refusal throws with the site's own reason (it says what to set and where).
 */
export function siteBackupSource(post) {
  const ask = async (body) => {
    const res = await post(body);
    const j = await res.json().catch(() => null);
    if (!res.ok || !j?.ok) {
      const e = new Error(String(j?.why ?? j?.error ?? `the site answered ${res.status}`).slice(0, 300));
      // the site is not set up for it yet (no token in Vercel, not the home plant): a setup state, not a failure of this computer
      if (j?.error === "no-token" || j?.error === "not-home-plant") e.setup = j.error;
      throw e;
    }
    return j;
  };
  return {
    list: async () => {
      const j = await ask({});
      const out = [];
      for (const a of Array.isArray(j.artifacts) ? j.artifacts : []) {
        if (DAY_RE.test(String(a?.day ?? ""))) out.push({ day: a.day, size: Number(a.size) || 0, url: "" });
      }
      return out.sort((x, y) => (x.day < y.day ? 1 : -1));
    },
    link: async (day) => {
      const j = await ask({ day });
      if (typeof j.url !== "string" || !j.url) throw new Error("the site did not return a download address");
      return j.url;
    },
  };
}

/**
 * One run: bring in every cloud backup that is not here, verify, record, prune. Never throws for one bad day: it names it.
 * @returns {Promise<{ got: string[], errors: string[], copies: object, pruned: string[] }>}
 */
export async function syncBackups({ cfg, token, site = null, fetchFn = fetch, log = () => {} }) {
  const { dir } = cfg;
  await mkdir(dir, { recursive: true });
  const copies = await liveCopies(dir);
  const errors = [];
  const got = [];
  // 16.12 (the owner: "תוכנת השרת היא גיבוי אמיתי"): with no GitHub token typed on this computer, the paired site lists the backups and hands a
  // short-lived signed address for each (siteBackupSource); a token typed in the setup still goes to GitHub directly, as before
  const cloud = token ? await listCloudBackups({ fetchFn, api: cfg.api, repo: cfg.repo, token }) : await site.list();
  for (const a of cloud) {
    if (copies[a.day]) continue;
    // anything older than the window is not worth copying: it would be pruned at once
    if (Object.keys(copies).length >= cfg.keepDays && a.day < Object.keys(copies).sort()[Object.keys(copies).length - cfg.keepDays]) continue;
    const refuse = mayWrite({ total: totalBytes(copies), bytes: a.size, capBytes: cfg.capBytes, free: await freeBytes(dir), guardBytes: cfg.guardBytes });
    if (refuse) {
      errors.push(refuse);
      log(`BACKUP_DISK ${a.day}: ${refuse}`);
      break; // the 7 days are never deleted for space: it stops writing and says so
    }
    const final = join(dir, `${PREFIX}${a.day}.zip`);
    const part = `${final}.part`;
    try {
      if (token) await downloadArtifact({ fetchFn, api: cfg.api, url: a.url, token, dest: part });
      else await downloadSigned({ fetchFn, url: await site.link(a.day), dest: part });
      const seen = await inspectZip(part);
      if (!seen.ok) throw new Error(seen.why);
      const day = seen.manifest?.day;
      if (day !== a.day) throw new Error(`manifest.json says day ${JSON.stringify(day ?? null)}, the backup is ${a.day}`);
      const sha256 = await sha256File(part);
      const bytes = (await stat(part)).size;
      await rename(part, final);
      copies[a.day] = { file: `${PREFIX}${a.day}.zip`, sha256, bytes, verifiedAt: new Date().toISOString() };
      await saveCopies(dir, copies);
      got.push(a.day);
      log(`BACKUP_COPIED ${a.day} ${Math.round(bytes / 1048576)} MB sha256 ${sha256.slice(0, 12)}`);
    } catch (e) {
      await rm(part, { force: true }).catch(() => {});
      const why = redact(e instanceof Error ? e.message : String(e));
      errors.push(`${a.day}: ${why}`);
      log(`BACKUP_FAILED ${a.day}: ${why}`);
    }
  }
  // the first prune comes only after a full verified copy exists (the same rule: at least keepDays verified ones must be newer)
  const pruned = await prune(dir, copies, cfg.keepDays, log);
  return { got, errors, copies, pruned };
}

// ── side by side with the old script (§10): the copies are compared with what gold-flow-backup.ps1 holds ──
/**
 * Compare the verified copies with the old script's folder (settings.compareDir, a folder this service can read): same size first,
 * then the sha256. Days outside the keep window are not compared (the old script keeps 14).
 * @returns {Promise<null | { compared: number, same: number, different: string[], onlyNew: string[], onlyOld: string[] }>}
 */
export async function compareWithOld(copies, oldDir, keepDays) {
  if (!oldDir) return null;
  let names;
  try {
    names = await readdir(oldDir);
  } catch {
    return null;
  }
  const window = Object.keys(copies).sort().reverse().slice(0, keepDays);
  const old = new Map();
  for (const n of names) {
    const m = FILE_RE.exec(n);
    if (m) old.set(m[1], join(oldDir, n));
  }
  let same = 0;
  const different = [];
  const onlyNew = [];
  for (const day of window) {
    const o = old.get(day);
    if (!o) {
      onlyNew.push(day);
      continue;
    }
    const st = await stat(o).catch(() => null);
    if (st && st.size === copies[day].bytes && (await sha256File(o).catch(() => "")) === copies[day].sha256) same++;
    else different.push(day);
  }
  const newest = window[window.length - 1] ?? "";
  const onlyOld = [...old.keys()].filter((d) => d >= newest && !copies[d]).sort();
  return { compared: same + different.length, same, different, onlyNew, onlyOld };
}

/** the report for the site (POST /api/gold-host/backup): what the old script reports, plus what a side-by-side needs */
export async function buildReport({ cfg, copies, errors, computer, compare }) {
  const days = Object.keys(copies).sort();
  return {
    computer,
    dir: cfg.dir,
    kept: days.length,
    latestDay: days[days.length - 1] ?? "",
    totalBytes: totalBytes(copies),
    freeBytes: (await freeBytes(cfg.dir)) ?? 0,
    error: errors.join("; ").slice(0, 300),
    mode: cfg.mode,
    days: days.slice(-14).map((d) => ({ day: d, sha256: copies[d].sha256, bytes: copies[d].bytes })),
    ...(compare ? { compare } : {}),
  };
}

/**
 * The newest verified copy, for the state the host reports in hello (7A, plan item 9): its day label and when it was verified. The age
 * is the site's to count (from the day label, as for the old copy), so both copies are measured the same way.
 */
export function newestCopy(copies) {
  const days = Object.keys(copies ?? {}).filter((d) => DAY_RE.test(d)).sort();
  const day = days[days.length - 1];
  if (!day) return { latestDay: "", newestAt: "" };
  const at = copies[day]?.verifiedAt;
  return { latestDay: day, newestAt: typeof at === "string" && !Number.isNaN(Date.parse(at)) ? new Date(at).toISOString() : "" };
}

// ── when to run: at start (catch-up) and each night from 00:45 until 03:30, every 10 minutes while today's is not here ──
export const localDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
export function due({ now, today, copies, lastAttempt, caughtUp }) {
  if (!caughtUp) return true; // catch-up at start, whatever the hour
  const minutes = now.getHours() * 60 + now.getMinutes();
  if (minutes < 45 || minutes >= 3 * 60 + 30) return false;
  if (copies[today]) return false;
  return !lastAttempt || now.getTime() - lastAttempt >= 10 * 60_000;
}
