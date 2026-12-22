// The plant server's own copy of the database (the owner 17.12.2026: "למה אין גיבוי לילי?"; card "כן, השרתים מגבים כשאין גיבוי"): when GitHub
// did not make the night's backup (an Actions budget, an outage), the backup module makes it here with pg_dump, so a night is never
// without a backup. This file: pg_dump itself (fetched once, every byte pinned), the dump, and the zip in the same shape as the cloud
// backup (manifest.json + db.dump), so restore.yml and inspectZip read it the same way.
//
//   • pg_dump 18.7 for Windows x64 comes from conda-forge (https://conda.anaconda.org/conda-forge/win-64/): 8 packages, each pinned by its
//     sha256, and each of the 14 files taken from them pinned by its own sha256. Nothing else in them is written; nothing is run that
//     is not on the list. The closure was read from the PE import tables (pg_dump → libpq, zlib, lz4, zstd, OpenSSL; libpq → GSSAPI
//     (krb5) and OpenSSL; all → the VC++ 2015-2022 runtime; the C runtime (api-ms-win-crt) is part of Windows Server 2016 and later).
//   • the password comes from the site for this one dump (a role that can only read, valid for a few hours) and goes to pg_dump in its
//     environment (PGPASSWORD), never on the command line or in a log.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { mkdir, open, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { inflateRawSync, zstdDecompressSync } from "node:zlib";
import { crc32, freeBytes, inspectZip, mayWrite, PREFIX, saveCopies, sha256File, totalBytes } from "./backup.mjs";
import { redact } from "./redact.mjs";

export const PG_VERSION = "18.7";
export const CONDA = "https://conda.anaconda.org/conda-forge/win-64/";

/** the packages: file name and sha256, as conda-forge's repodata lists them */
export const PG_PACKAGES = [
  { file: "postgresql-18.7-hda354d9_4.conda", sha256: "6b75282205c730ef7117762e89126327e0e62d9f6f3f8aae2c1d4c580157755a" },
  { file: "libpq-18.7-hdd260dd_4.conda", sha256: "5d97224c391d690cb40a12f776e949d25cc10e4a371a35b22f56f8394b0a9410" },
  { file: "openssl-3.5.10-hcddeb53_0.conda", sha256: "9573f874b2873e225e42fff83afa3c37dadab6d4cdf7b511385dbcaef3248d61" },
  { file: "krb5-1.22.3-h1676fb6_1.conda", sha256: "0344f9b048e744bbf672c3d2c22eb75b72db576b637f30a1b7817e449168127d" },
  { file: "libzlib-1.3.2-h6590445_4.conda", sha256: "49fabae8c6e54e79121eebd0e627f564c6680ae7b7c8bf8c49a604f3002a8a42" },
  { file: "lz4-c-1.11.1-h6a83c73_0.conda", sha256: "2a24b345cf469865d5d84d6daf4cc7b02cf135af1f88041c3933ac58ca523139" },
  { file: "zstd-1.6.0-h49982e4_0.conda", sha256: "695ba7625e42c1daf7d8bc1182ffa323c3792c56bda054bf29a2a4536b40b039" },
  { file: "vc14_runtime-14.44.35211-hb23f87c_46.conda", sha256: "b30991eb5d5142bb97f062f9d56b737f4b0d024b0623c5ae117ca985943ba0ef" },
];

/** the files taken out of them (Library/bin/<name>) and their own sha256 */
export const PG_FILES = {
  "pg_dump.exe": "24b63f12b80128aa2828a302a8238827e937c0b9ec5b461c0164aab033a6bf9b",
  "libpq.dll": "6e72a579918f1bade34632902afe8c654a665fa364818df4ff4f57cc57b2f3d1",
  "zlib.dll": "60c49bbb5ef31b5c46e159b1fffa4ce806d1ca0bbc51c065d22cb3987c6ca108",
  "lz4.dll": "fa9b72d31492ee37c803a04100c7940895f3a39c5540492c003827349731b2cc",
  "zstd.dll": "b70bce7fb9456a7be8c0f4ca89b66927eae2a637001e5fea380092ffc48b9e1c",
  "libcrypto-3-x64.dll": "da12f180d7f897dbdeaa58b9891cc371e3def3c68d1975b8b9188abe30f8344d",
  "libssl-3-x64.dll": "f729b49516bcafe27743a2f6cd8be0aaf072e71884901840d0445610d953d439",
  "gssapi64.dll": "83daef8d543f737bc03e2667088a31e4b29e7da2ac022ac63652c1156b3d604e",
  "krb5_64.dll": "2b0db2e3e06f095cfbf47f89d928716bce20f9e122eaee79caaf3ce71862dac8",
  "comerr64.dll": "9ce2def3e531445455761c114a03e3f35e8b5e07634619b70a6f8fba021ef2c8",
  "k5sprt64.dll": "62879d91fd3818eb6b20249849cf5491fd34496d509482ecaa5d7745ab10ada0",
  "vcruntime140.dll": "d5e4d9a3e835fa679450145d6a7d94e36573a509317111904d9b3712c30d9066",
  "vcruntime140_1.dll": "1f2d41c4aa5db0bc33ebf7b66d72943a817d7ce6cbe880502a9403823633093f",
  "msvcp140.dll": "0f885b509a685d2bbfa652fed26b5fb31d88fbdab0a978c641d1c7b8aa460aa9",
};

const sha = (buf) => createHash("sha256").update(buf).digest("hex");

/** the members of a .conda (a zip whose pkg-*.tar.zst holds the files): name → bytes, only the wanted ones */
export function condaMembers(buf, wanted) {
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) throw new Error("not a .conda package (no zip end)");
  const n = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = new Map();
  for (let i = 0; i < n; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error("not a .conda package (bad zip directory)");
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nl = buf.readUInt16LE(p + 28);
    const el = buf.readUInt16LE(p + 30);
    const cl = buf.readUInt16LE(p + 32);
    const lho = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nl).toString();
    p += 46 + nl + el + cl;
    if (!/^pkg-.*\.tar\.zst$/.test(name)) continue;
    const start = lho + 30 + buf.readUInt16LE(lho + 26) + buf.readUInt16LE(lho + 28);
    let data = buf.subarray(start, start + csize);
    if (method === 8) data = inflateRawSync(data);
    else if (method !== 0) throw new Error(`zip method ${method} in the package`);
    const tar = zstdDecompressSync(data);
    for (let o = 0; o + 512 <= tar.length; ) {
      const h = tar.subarray(o, o + 512);
      if (h.every((x) => x === 0)) break;
      const field = (a, b) => h.subarray(a, b).toString().replace(/\0[\s\S]*$/, "");
      const prefix = field(345, 500);
      const path = (prefix ? `${prefix}/` : "") + field(0, 100);
      const size = parseInt(field(124, 136).trim() || "0", 8);
      const type = String.fromCharCode(h[156]);
      const base = path.split("/").pop();
      if ((type === "0" || type === "\0") && /^(Library\/bin\/)?[^/]+$/.test(path) && wanted.has(base) && !out.has(base)) out.set(base, Buffer.from(tar.subarray(o + 512, o + 512 + size)));
      o += 512 + Math.ceil(size / 512) * 512;
    }
  }
  return out;
}

/**
 * pg_dump.exe ready in `<dir>\pgsql-18.7`: fetched once from conda-forge, every package and every file checked against its pin.
 * A folder already complete (every file there, pinned ones matching) is used as it is. Throws with the reason.
 */
export async function ensurePgDump({ dir, fetchFn = fetch, base = CONDA, packages = PG_PACKAGES, files = PG_FILES }) {
  const target = join(dir, `pgsql-${PG_VERSION}`);
  const exe = join(target, "pg_dump.exe");
  const ready = async () => {
    for (const [name, pin] of Object.entries(files)) {
      const f = join(target, name);
      if (!existsSync(f)) return false;
      if (pin && sha(await readFile(f)) !== pin) return false;
    }
    return true;
  };
  if (await ready()) return exe;
  const part = `${target}.part`;
  await rm(part, { recursive: true, force: true });
  await mkdir(part, { recursive: true });
  const wanted = new Set(Object.keys(files));
  const got = new Map();
  for (const pkg of packages) {
    const res = await fetchFn(base + pkg.file, { redirect: "follow", signal: AbortSignal.timeout(5 * 60_000) });
    if (!res.ok) throw new Error(`conda-forge answered ${res.status} for ${pkg.file}`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (sha(buf) !== pkg.sha256) throw new Error(`${pkg.file} does not match its pinned sha256`);
    for (const [name, bytes] of condaMembers(buf, wanted)) if (!got.has(name)) got.set(name, bytes);
  }
  for (const [name, pin] of Object.entries(files)) {
    const bytes = got.get(name);
    if (!bytes) throw new Error(`${name} is not in the pinned packages`);
    if (pin && sha(bytes) !== pin) throw new Error(`${name} does not match its pinned sha256`);
    await writeFile(join(part, name), bytes);
  }
  await rm(target, { recursive: true, force: true });
  await rename(part, target);
  return exe;
}

/**
 * Run pg_dump (custom format, as backup.yml) into `out`. `conn` = { host, port, database, user, password } from the site; the password
 * goes in the environment only. Resolves { bytes } or throws with pg_dump's own last lines (the password is never in them).
 */
export function runPgDump({ exe, conn, out, spawnFn = spawn, timeoutMs = 60 * 60_000 }) {
  return new Promise((resolve, reject) => {
    // a role that may not bypass row security reads under the tables' policies (0360 gives every role but gold_app all rows): pg_dump
    // would refuse those tables with its default row_security=off, so it is told to read them with the policies on
    const args = ["--format=custom", "--no-owner", "--no-acl", ...(conn.bypassRls ? [] : ["--enable-row-security"]), "--file", out];
    const env = { ...process.env, PGHOST: conn.host, PGPORT: String(conn.port ?? 5432), PGDATABASE: conn.database, PGUSER: conn.user, PGPASSWORD: conn.password, PGSSLMODE: "require", PGCONNECT_TIMEOUT: "30", PGAPPNAME: "gold-flow-server-backup" };
    let err = "";
    let child;
    try {
      child = spawnFn(exe, args, { env, windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
    } catch (e) {
      reject(e);
      return;
    }
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.stderr?.on("data", (d) => (err = (err + d.toString()).slice(-2000)));
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", async (code) => {
      clearTimeout(timer);
      if (code !== 0) return reject(new Error(`pg_dump ended with ${code}: ${err.split(conn.password).join("***").trim().split("\n").slice(-3).join(" ")}`));
      try {
        resolve({ bytes: (await stat(out)).size });
      } catch (e) {
        reject(e);
      }
    });
  });
}

/**
 * The backup zip, the cloud backup's shape: manifest.json (deflate-free, stored) and db.dump (stored: the custom format is compressed
 * already). Streams db.dump twice (CRC, then copy) so a large dump is never held in memory. Zip64 is not written: over 4 GB it refuses.
 */
export async function writeBackupZip({ dump, manifest, dest }) {
  const st = await stat(dump);
  if (st.size >= 0xffffffff) throw new Error("the dump is over 4 GB: the zip would need zip64");
  let crc = 0;
  for await (const chunk of createReadStream(dump)) crc = crc32(chunk, crc);
  const man = Buffer.from(JSON.stringify(manifest, null, 2));
  const entries = [
    { name: "manifest.json", size: man.length, crc: crc32(man), data: man },
    { name: "db.dump", size: st.size, crc, data: null },
  ];
  const fh = await open(dest, "w");
  const central = [];
  let off = 0;
  try {
    for (const e of entries) {
      const nameB = Buffer.from(e.name);
      const lh = Buffer.alloc(30);
      lh.writeUInt32LE(0x04034b50, 0);
      lh.writeUInt16LE(20, 4);
      lh.writeUInt16LE(0x0800, 6);
      lh.writeUInt16LE(0, 8);
      lh.writeUInt32LE(e.crc >>> 0, 14);
      lh.writeUInt32LE(e.size, 18);
      lh.writeUInt32LE(e.size, 22);
      lh.writeUInt16LE(nameB.length, 26);
      await fh.write(lh);
      await fh.write(nameB);
      if (e.data) await fh.write(e.data);
      else for await (const chunk of createReadStream(dump)) await fh.write(chunk);
      const ch = Buffer.alloc(46);
      ch.writeUInt32LE(0x02014b50, 0);
      ch.writeUInt16LE(20, 4);
      ch.writeUInt16LE(20, 6);
      ch.writeUInt16LE(0x0800, 8);
      ch.writeUInt16LE(0, 10);
      ch.writeUInt32LE(e.crc >>> 0, 16);
      ch.writeUInt32LE(e.size, 20);
      ch.writeUInt32LE(e.size, 24);
      ch.writeUInt16LE(nameB.length, 28);
      ch.writeUInt32LE(off, 42);
      central.push(ch, nameB);
      off += 30 + nameB.length + e.size;
    }
    const cd = Buffer.concat(central);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(entries.length, 8);
    end.writeUInt16LE(entries.length, 10);
    end.writeUInt32LE(cd.length, 12);
    end.writeUInt32LE(off, 16);
    await fh.write(cd);
    await fh.write(end);
  } finally {
    await fh.close();
  }
}

// ── when and how the server makes the night's copy itself ──
/** the dump window: 04:00-08:00 local, today's copy missing, at most every 20 minutes (the cloud's last try is 06:45, see backup.yml) */
export function dumpDue({ now, today, copies, lastDumpAttempt }) {
  const minutes = now.getHours() * 60 + now.getMinutes();
  if (minutes < 4 * 60 || minutes >= 8 * 60) return false;
  if (copies[today]) return false;
  return !lastDumpAttempt || now.getTime() - lastDumpAttempt >= 20 * 60_000;
}

/** the site's answer to POST /api/server/backup-db, as JSON; a refusal that is the site's setup (403/503 with a why) is marked `.setup` */
export function siteDumpAsk(post) {
  return async (body) => {
    const res = await post(body);
    let j = null;
    try {
      j = await res.json();
    } catch {
      j = null;
    }
    if (!res.ok || !j?.ok) {
      const e = new Error(`the site refused the server backup (${res.status}${j?.error ? ` ${j.error}` : ""})${j?.why ? `: ${j.why}` : ""}`);
      if (res.status === 403 || res.status === 503) e.setup = true;
      throw e;
    }
    return j;
  };
}

/**
 * The night's backup made here (no cloud backup of `day` by 04:00). The site decides who makes it: one server a night (a 90-minute lease),
 * none when the cloud has it after all. It hands a read-only database role valid for a few hours; the dump becomes the same zip as the
 * cloud's (manifest.json + db.dump) in the backup folder, verified and recorded like a copied one, and the site is told (backup_runs
 * status 'server'), so the night counts as backed up.
 * @returns {Promise<{ made?: string, skipped?: "cloud" | "done" | "busy", bytes?: number }>}
 */
export async function makeServerBackup({ cfg, day, ask, ensure = ensurePgDump, dump = runPgDump, computer, copies, log = () => {}, now = () => new Date() }) {
  const r = await ask({ day });
  if (r.cloud) return { skipped: "cloud" };
  if (r.done) return { skipped: "done" };
  if (r.busy) return { skipped: "busy" };
  const conn = r.conn;
  if (!conn || typeof conn.host !== "string" || typeof conn.password !== "string" || !conn.user || !conn.database) throw new Error("the site did not hand a database connection");
  const final = join(cfg.dir, `${PREFIX}${day}.zip`);
  const dumpFile = `${final}.dump.part`;
  const part = `${final}.part`;
  try {
    // the same guard as a copy: the newest copy's size is the estimate (a dump is about the size of the cloud's db.dump)
    const est = Math.max(0, ...Object.values(copies ?? {}).map((c) => c.bytes || 0));
    const refuse = mayWrite({ total: totalBytes(copies ?? {}), bytes: est, capBytes: cfg.capBytes, free: await freeBytes(cfg.dir), guardBytes: cfg.guardBytes });
    if (refuse) throw new Error(refuse);
    const exe = await ensure({ dir: join(cfg.dir, "tools") });
    log(`BACKUP_DUMP_START ${day}`);
    const { bytes: dbBytes } = await dump({ exe, conn, out: dumpFile });
    await writeBackupZip({ dump: dumpFile, manifest: { day, made: now().toISOString(), dbBytes, source: "server", computer, pgDump: PG_VERSION }, dest: part });
    await rm(dumpFile, { force: true });
    const seen = await inspectZip(part);
    if (!seen.ok) throw new Error(seen.why);
    const sha256 = await sha256File(part);
    const zipBytes = (await stat(part)).size;
    await rename(part, final);
    const all = { ...(copies ?? {}), [day]: { file: `${PREFIX}${day}.zip`, sha256, bytes: zipBytes, verifiedAt: now().toISOString() } };
    await saveCopies(cfg.dir, all);
    log(`BACKUP_DUMP_MADE ${day} ${Math.round(zipBytes / 1048576)} MB sha256 ${sha256.slice(0, 12)}`);
    await ask({ day, done: { dbBytes, zipBytes, sha256, computer } }).catch((e) => log(`BACKUP_DUMP_REPORT_FAILED ${e instanceof Error ? e.message : e}`));
    return { made: day, bytes: zipBytes };
  } catch (e) {
    await rm(dumpFile, { force: true }).catch(() => {});
    await rm(part, { force: true }).catch(() => {});
    const why = redact(e instanceof Error ? e.message : String(e)).split(conn.password).join("***").slice(0, 300);
    // the lease goes back at once: the other server may try tonight
    await ask({ day, failed: why }).catch(() => {});
    throw new Error(why);
  }
}
