// The night's backup made on the plant server (the owner 17.12.2026, "למה אין גיבוי לילי?"; card "כן, השרתים מגבים כשאין גיבוי"): pg_dump fetched
// from pinned conda-forge packages, run with the password in its environment only, the zip in the cloud backup's shape, and the flow the
// site decides (cloud / done / busy / make). A stand-in package, a stand-in pg_dump and a stand-in site: nothing here reaches the network.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { zstdCompressSync } from "node:zlib";
import { inspectZip, loadCopies } from "../app/src/backup.mjs";
import { condaMembers, dumpDue, ensurePgDump, makeServerBackup, PG_FILES, PG_PACKAGES, runPgDump, siteDumpAsk, writeBackupZip } from "../app/src/pgdump.mjs";

const tmp = (p) => mkdtempSync(join(tmpdir(), `gf-${p}-`));
const sha = (b) => createHash("sha256").update(b).digest("hex");

/** a tar of { path: bytes } */
function tar(files) {
  const parts = [];
  for (const [path, data] of Object.entries(files)) {
    const h = Buffer.alloc(512);
    h.write(path, 0, 100);
    h.write("0000644\0", 100);
    h.write(`${data.length.toString(8).padStart(11, "0")}\0`, 124);
    h.write("0", 156);
    h.write("        ", 148);
    let sum = 0;
    for (const x of h) sum += x;
    h.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
    parts.push(h, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  parts.push(Buffer.alloc(1024));
  return Buffer.concat(parts);
}

/** a .conda: a stored zip holding metadata.json and pkg-x.tar.zst */
function conda(files) {
  const entries = [
    ["metadata.json", Buffer.from("{}")],
    ["pkg-x-1.0-0.tar.zst", zstdCompressSync(tar(files))],
  ];
  const locals = [];
  const central = [];
  let off = 0;
  for (const [name, body] of entries) {
    const nameB = Buffer.from(name);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt32LE(body.length, 18);
    lh.writeUInt32LE(body.length, 22);
    lh.writeUInt16LE(nameB.length, 26);
    locals.push(lh, nameB, body);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt32LE(body.length, 20);
    ch.writeUInt32LE(body.length, 24);
    ch.writeUInt16LE(nameB.length, 28);
    ch.writeUInt32LE(off, 42);
    central.push(ch, nameB);
    off += 30 + nameB.length + body.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cd, end]);
}

test("the real pins: 8 packages and 14 files, every one with a sha256 (pg_dump 18.7 and its whole DLL closure)", () => {
  assert.equal(PG_PACKAGES.length, 8);
  for (const p of PG_PACKAGES) assert.match(p.sha256, /^[0-9a-f]{64}$/, p.file);
  assert.equal(Object.keys(PG_FILES).length, 14);
  for (const [name, pin] of Object.entries(PG_FILES)) assert.match(String(pin), /^[0-9a-f]{64}$/, `${name} is pinned`);
});

test("condaMembers: only the wanted files from Library/bin or the root, nothing from deeper folders", () => {
  const pkg = conda({ "Library/bin/pg_dump.exe": Buffer.from("EXE"), "Library/bin/sub/evil.dll": Buffer.from("X"), "vcruntime140.dll": Buffer.from("VC"), "Library/bin/other.dll": Buffer.from("O") });
  const got = condaMembers(pkg, new Set(["pg_dump.exe", "vcruntime140.dll", "evil.dll"]));
  assert.deepEqual([...got.keys()].sort(), ["pg_dump.exe", "vcruntime140.dll"]);
  assert.equal(got.get("pg_dump.exe").toString(), "EXE");
});

test("ensurePgDump: fetched once, every package and file checked against its pin; a changed package or file is refused", async () => {
  const a = conda({ "Library/bin/pg_dump.exe": Buffer.from("EXE"), "Library/bin/libpq.dll": Buffer.from("LIBPQ") });
  const b = conda({ "vcruntime140.dll": Buffer.from("VC") });
  const packages = [{ file: "a.conda", sha256: sha(a) }, { file: "b.conda", sha256: sha(b) }];
  const files = { "pg_dump.exe": sha(Buffer.from("EXE")), "libpq.dll": sha(Buffer.from("LIBPQ")), "vcruntime140.dll": sha(Buffer.from("VC")) };
  const served = { "a.conda": a, "b.conda": b };
  const calls = [];
  const fetchFn = async (url) => {
    calls.push(url);
    const body = served[url.split("/").pop()];
    return body ? new Response(body) : new Response("no", { status: 404 });
  };
  const dir = tmp("pgd");
  const exe = await ensurePgDump({ dir, fetchFn, base: "https://conda.example/", packages, files });
  assert.ok(exe.endsWith(join("pgsql-18.7", "pg_dump.exe")));
  assert.equal(readFileSync(exe, "utf8"), "EXE");
  assert.deepEqual(calls, ["https://conda.example/a.conda", "https://conda.example/b.conda"]);
  await ensurePgDump({ dir, fetchFn: () => assert.fail("a complete folder is used as it is"), base: "x", packages, files });

  // a file changed on the disk: fetched again
  writeFileSync(exe, "TAMPERED");
  await ensurePgDump({ dir, fetchFn, base: "https://conda.example/", packages, files });
  assert.equal(readFileSync(exe, "utf8"), "EXE");

  await assert.rejects(ensurePgDump({ dir: tmp("pgd"), fetchFn, base: "https://conda.example/", packages: [{ file: "a.conda", sha256: "0".repeat(64) }], files }), /a.conda does not match its pinned sha256/);
  await assert.rejects(ensurePgDump({ dir: tmp("pgd"), fetchFn, base: "https://conda.example/", packages, files: { ...files, "pg_dump.exe": "1".repeat(64) } }), /pg_dump.exe does not match its pinned sha256/);
  await assert.rejects(ensurePgDump({ dir: tmp("pgd"), fetchFn, base: "https://conda.example/", packages, files: { ...files, "zlib.dll": "2".repeat(64) } }), /zlib.dll is not in the pinned packages/);
});

/** a stand-in pg_dump: writes `out`, says what it saw */
function fakeSpawn({ code = 0, stderr = "" } = {}) {
  const seen = [];
  const spawnFn = (exe, args, opts) => {
    seen.push({ exe, args, env: opts.env });
    const child = new EventEmitter();
    child.stderr = new PassThrough();
    child.kill = () => {};
    setImmediate(() => {
      if (code === 0) writeFileSync(args[args.indexOf("--file") + 1], Buffer.alloc(5000, 7));
      if (stderr) child.stderr.write(stderr);
      child.stderr.end();
      setImmediate(() => child.emit("close", code));
    });
    return child;
  };
  return { spawnFn, seen };
}

const CONN = { host: "ep-x.eu-central-1.aws.neon.tech", port: 5432, database: "neondb", user: "gf_server_dump", password: "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6", bypassRls: false };

test("runPgDump: custom format, the password only in the environment, row security on when the role may not bypass it", async () => {
  const dir = tmp("dump");
  const f = fakeSpawn();
  const out = join(dir, "db.dump");
  const r = await runPgDump({ exe: "pg_dump.exe", conn: CONN, out, spawnFn: f.spawnFn });
  assert.equal(r.bytes, 5000);
  const { args, env } = f.seen[0];
  assert.ok(args.includes("--format=custom") && args.includes("--no-owner") && args.includes("--enable-row-security"));
  assert.ok(!args.join(" ").includes(CONN.password), "never on the command line");
  assert.equal(env.PGPASSWORD, CONN.password);
  assert.equal(env.PGSSLMODE, "require");
  assert.equal(env.PGHOST, CONN.host);
  const g = fakeSpawn();
  await runPgDump({ exe: "pg_dump.exe", conn: { ...CONN, bypassRls: true }, out, spawnFn: g.spawnFn });
  assert.ok(!g.seen[0].args.includes("--enable-row-security"), "a role that bypasses row security dumps every row as the owner would");

  const bad = fakeSpawn({ code: 1, stderr: `pg_dump: error: connection failed: password ${CONN.password} rejected\n` });
  await assert.rejects(runPgDump({ exe: "pg_dump.exe", conn: CONN, out, spawnFn: bad.spawnFn }), (e) => /pg_dump ended with 1/.test(e.message) && !e.message.includes(CONN.password));
});

test("writeBackupZip: the cloud backup's shape (manifest.json + db.dump), read back whole by inspectZip", async () => {
  const dir = tmp("zip");
  const dump = join(dir, "db.dump");
  writeFileSync(dump, Buffer.concat([Buffer.from("PGDMP"), Buffer.alloc(200_000, 3)]));
  const dest = join(dir, "b.zip");
  await writeBackupZip({ dump, manifest: { day: "2026-12-17", source: "server" }, dest });
  const seen = await inspectZip(dest);
  assert.equal(seen.ok, true, seen.why);
  assert.equal(seen.entries, 2);
  assert.equal(seen.manifest.day, "2026-12-17");
});

test("dumpDue: only from 04:00 to 08:00, only while today's copy is missing, every 20 minutes", () => {
  const at = (h, m = 0) => new Date(2026, 11, 17, h, m);
  assert.equal(dumpDue({ now: at(3, 59), today: "2026-12-17", copies: {}, lastDumpAttempt: 0 }), false);
  assert.equal(dumpDue({ now: at(4, 0), today: "2026-12-17", copies: {}, lastDumpAttempt: 0 }), true);
  assert.equal(dumpDue({ now: at(4, 10), today: "2026-12-17", copies: {}, lastDumpAttempt: at(4, 0).getTime() }), false);
  assert.equal(dumpDue({ now: at(4, 20), today: "2026-12-17", copies: {}, lastDumpAttempt: at(4, 0).getTime() }), true);
  assert.equal(dumpDue({ now: at(5), today: "2026-12-17", copies: { "2026-12-17": {} }, lastDumpAttempt: 0 }), false);
  assert.equal(dumpDue({ now: at(8), today: "2026-12-17", copies: {}, lastDumpAttempt: 0 }), false);
});

function fakeSite(first) {
  const asked = [];
  const ask = async (body) => {
    asked.push(body);
    if (body.done || body.failed) return { ok: true };
    return { ok: true, ...first };
  };
  return { ask, asked };
}

const cfgFor = (dir) => ({ dir, keepDays: 14, capBytes: 100 * 1024 ** 3, guardBytes: 0 });

test("makeServerBackup: the cloud has it, a server made it, another holds tonight: nothing is made", async () => {
  for (const [answer, skipped] of [[{ cloud: true }, "cloud"], [{ done: true }, "done"], [{ busy: true }, "busy"]]) {
    const site = fakeSite(answer);
    const out = await makeServerBackup({ cfg: cfgFor(tmp("mk")), day: "2026-12-17", ask: site.ask, ensure: () => assert.fail("no pg_dump"), dump: () => assert.fail("no dump"), computer: "GOLD-SERVER", copies: {} });
    assert.deepEqual(out, { skipped });
    assert.equal(site.asked.length, 1);
  }
});

test("makeServerBackup: tonight's copy made, verified, recorded like a copied one, and the site told (status 'server')", async () => {
  const dir = tmp("mk");
  const site = fakeSite({ conn: CONN });
  const f = fakeSpawn();
  const out = await makeServerBackup({ cfg: cfgFor(dir), day: "2026-12-17", ask: site.ask, ensure: async () => "pg_dump.exe", dump: (o) => runPgDump({ ...o, spawnFn: f.spawnFn }), computer: "GOLD-SERVER", copies: {} });
  assert.equal(out.made, "2026-12-17");
  const file = join(dir, "gold-flow-backup-2026-12-17.zip");
  const seen = await inspectZip(file);
  assert.equal(seen.ok, true);
  assert.equal(seen.manifest.source, "server");
  assert.equal(seen.manifest.dbBytes, 5000);
  const copies = await loadCopies(dir);
  assert.equal(copies["2026-12-17"].sha256, sha(readFileSync(file)));
  assert.ok(!existsSync(`${file}.dump.part`) && !existsSync(`${file}.part`), "no leftovers");
  const done = site.asked.at(-1);
  assert.deepEqual(Object.keys(done.done).sort(), ["computer", "dbBytes", "sha256", "zipBytes"]);
  assert.equal(done.done.sha256, copies["2026-12-17"].sha256);
  assert.ok(!JSON.stringify(site.asked).includes(CONN.password), "the password never goes back to the site");
});

test("makeServerBackup: a failed dump gives the lease back with the reason (no password in it) and leaves no file", async () => {
  const dir = tmp("mk");
  const site = fakeSite({ conn: CONN });
  const f = fakeSpawn({ code: 1, stderr: `FATAL: password authentication failed (${CONN.password})` });
  await assert.rejects(
    makeServerBackup({ cfg: cfgFor(dir), day: "2026-12-17", ask: site.ask, ensure: async () => "pg_dump.exe", dump: (o) => runPgDump({ ...o, spawnFn: f.spawnFn }), computer: "GOLD-SERVER", copies: {} }),
    (e) => !e.message.includes(CONN.password),
  );
  const failed = site.asked.at(-1);
  assert.match(failed.failed, /password authentication failed/);
  assert.ok(!failed.failed.includes(CONN.password));
  assert.ok(!existsSync(join(dir, "gold-flow-backup-2026-12-17.zip")));
});

test("siteDumpAsk: a refusal the site's setup must fix (403, 503) is marked setup, with the why", async () => {
  const ask = siteDumpAsk(async () => Response.json({ ok: false, error: "not-home-plant", why: "only a server of the site's own plant" }, { status: 403 }));
  await assert.rejects(ask({ day: "2026-12-17" }), (e) => e.setup === true && /403 not-home-plant\): only a server/.test(e.message));
  const err = siteDumpAsk(async () => Response.json({ ok: false, error: "role" }, { status: 500 }));
  await assert.rejects(err({ day: "2026-12-17" }), (e) => !e.setup);
  const ok = siteDumpAsk(async () => Response.json({ ok: true, busy: true }));
  assert.deepEqual(await ok({ day: "2026-12-17" }), { ok: true, busy: true });
});
