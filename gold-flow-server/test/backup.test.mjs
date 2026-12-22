// The backup module (stage 7): the logic of app/src/backup.mjs against a stand-in of GitHub on 127.0.0.1, and the module's bundle run
// by the real supervisor. Nothing here touches the network or a real drive.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdtempSync, readFileSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { deflateRawSync } from "node:zlib";
import { apiBase, backupSettings, buildReport, compareWithOld, crc32, due, inspectZip, liveCopies, localDay, mayWrite, prune, pruneList, siteBackupSource, syncBackups } from "../app/src/backup.mjs";
import { createLogger } from "../app/src/log.mjs";
import { createSupervisor } from "../app/src/supervisor.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const tmp = (p) => mkdtempSync(join(tmpdir(), `gf-${p}-`));
const TOKEN = "ghp_abcdefghijklmnopqrstuvwxyz0123456789AB";

/** a zip as GitHub serves an artifact: manifest.json, db.dump */
function zip(entries, { corrupt = false } = {}) {
  const locals = [];
  const central = [];
  let off = 0;
  for (const [name, data, method = 8] of entries) {
    const raw = Buffer.from(data);
    const body = method === 8 ? deflateRawSync(raw) : raw;
    const nameB = Buffer.from(name);
    const crc = crc32(raw) ^ (corrupt ? 1 : 0);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(crc >>> 0, 14);
    lh.writeUInt32LE(body.length, 18);
    lh.writeUInt32LE(raw.length, 22);
    lh.writeUInt16LE(nameB.length, 26);
    locals.push(lh, nameB, body);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(method, 10);
    ch.writeUInt32LE(crc >>> 0, 16);
    ch.writeUInt32LE(body.length, 20);
    ch.writeUInt32LE(raw.length, 24);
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
const backupZip = (day, extra = {}, opts) => zip([["manifest.json", JSON.stringify({ day, ...extra })], ["db.dump", `dump of ${day} `.repeat(2000)]], opts);

/** a stand-in of GitHub: the list, the download that redirects to a signed address, and a record of who sent which Authorization */
async function github(artifacts) {
  const seen = { api: [], blob: [] };
  const server = createServer((req, res) => {
    const auth = req.headers.authorization ?? "";
    if (req.url.startsWith("/repos/boshlatznik/GOLD_MES/actions/artifacts?")) {
      seen.api.push(auth);
      if (auth !== `Bearer ${TOKEN}`) return void res.writeHead(401).end("no");
      const base = `http://127.0.0.1:${server.address().port}`;
      return void res.writeHead(200, { "content-type": "application/json" }).end(
        JSON.stringify({ artifacts: artifacts.map((a) => ({ name: a.name, expired: a.expired ?? false, size_in_bytes: a.zip.length, archive_download_url: `${base}/repos/boshlatznik/GOLD_MES/actions/artifacts/${a.name}/zip` })) }),
      );
    }
    const m = /^\/repos\/boshlatznik\/GOLD_MES\/actions\/artifacts\/([^/]+)\/zip$/.exec(req.url);
    if (m) {
      seen.api.push(auth);
      return void res.writeHead(302, { location: `http://127.0.0.1:${server.address().port}/blob/${m[1]}` }).end();
    }
    const b = /^\/blob\/([^/]+)$/.exec(req.url);
    if (b) {
      seen.blob.push(auth);
      const a = artifacts.find((x) => x.name === b[1]);
      return void (a ? res.writeHead(200, { "content-type": "application/zip" }).end(a.zip) : res.writeHead(404).end());
    }
    res.writeHead(404).end();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { api: `http://127.0.0.1:${server.address().port}`, seen, close: () => server.close() };
}
const day = (n) => `2026-12-${String(n).padStart(2, "0")}`;
const cfgFor = (dir, api, extra = {}) => backupSettings({ dir, api, ...extra });

test("settings: the API address is GitHub or this computer only (a setting from the site can never carry the token elsewhere), bad values fall back", () => {
  assert.equal(apiBase(undefined), "https://api.github.com");
  assert.equal(apiBase("http://127.0.0.1:8080/x"), "http://127.0.0.1:8080");
  assert.equal(apiBase("https://evil.example"), null);
  assert.equal(apiBase("http://api.github.com"), null);
  const c = backupSettings({ api: "https://evil.example", repo: "not a repo", keepDays: 0, dataCapGb: "x", dataDir: "D:\\GoldFlowServer" });
  assert.equal(c.api, "https://api.github.com");
  assert.equal(c.repo, "");
  assert.equal(c.keepDays, 14, "14 days kept, as the old script (plan item 9)");
  assert.equal(c.capBytes, 100 * 1024 ** 3);
  assert.equal(c.dir, join("D:\\GoldFlowServer", "backup"));
  assert.equal(c.mode, "watch", "watch unless live is asked for");
  assert.ok(c.problems.length >= 3);
  assert.equal(backupSettings({}).repo, "boshlatznik/GOLD_MES");
});

test("a real zip passes: every entry's CRC is checked and manifest.json is read; a cut, a flipped bit, a non-zip and zip64 are refused", async () => {
  const dir = tmp("zip");
  const good = join(dir, "g.zip");
  writeFileSync(good, backupZip(day(1), { commit: "abc" }));
  const ok = await inspectZip(good);
  assert.ok(ok.ok && ok.manifest.day === day(1) && ok.manifest.commit === "abc" && ok.entries === 2, JSON.stringify(ok));
  const stored = join(dir, "s.zip");
  writeFileSync(stored, zip([["manifest.json", JSON.stringify({ day: day(2) }), 0]]));
  assert.equal((await inspectZip(stored)).manifest.day, day(2), "stored entries too");
  const bad = join(dir, "b.zip");
  writeFileSync(bad, backupZip(day(1), {}, { corrupt: true }));
  assert.match((await inspectZip(bad)).why, /checksum/);
  const cut = join(dir, "c.zip");
  writeFileSync(cut, backupZip(day(1)).subarray(0, 300));
  assert.equal((await inspectZip(cut)).ok, false);
  writeFileSync(join(dir, "n.zip"), "<html>not a zip</html>".repeat(5));
  assert.match((await inspectZip(join(dir, "n.zip"))).why, /not a zip/);
  const z64 = backupZip(day(1));
  z64.writeUInt32LE(0xffffffff, z64.length - 6);
  writeFileSync(join(dir, "z.zip"), z64);
  assert.match((await inspectZip(join(dir, "z.zip"))).why, /zip64/);
  assert.equal((await inspectZip(join(dir, "missing.zip"))).ok, false);
});

test("a night's run: every missing cloud backup is downloaded whole, verified, recorded with its sha256; the token goes to the API only, never to the signed address", async (t) => {
  const gh = await github([1, 2, 3].map((n) => ({ name: `gold-flow-backup-${day(n)}`, zip: backupZip(day(n)) })).concat([{ name: "something-else", zip: Buffer.from("x") }, { name: `gold-flow-backup-${day(9)}`, expired: true, zip: Buffer.from("x") }]));
  t.after(gh.close);
  const dir = tmp("run");
  const logs = [];
  const out = await syncBackups({ cfg: cfgFor(dir, gh.api), token: TOKEN, log: (l) => logs.push(l) });
  assert.deepEqual(out.errors, []);
  assert.deepEqual(out.got.sort(), [day(1), day(2), day(3)]);
  assert.deepEqual(out.errors, []);
  assert.deepEqual(Object.keys(await liveCopies(dir)).sort(), [day(1), day(2), day(3)]);
  assert.deepEqual(readdirSync(dir).sort(), ["copies.json", ...[1, 2, 3].map((n) => `gold-flow-backup-${day(n)}.zip`)].sort(), "no .part left, nothing else written");
  assert.ok(gh.seen.api.every((a) => a === `Bearer ${TOKEN}`), "the API got the token");
  assert.ok(gh.seen.blob.length === 3 && gh.seen.blob.every((a) => a === ""), "the signed address never got it");
  assert.equal(readFileSync(join(dir, "copies.json"))[0], 0x7b, "copies.json has no BOM (it starts with {)");
  assert.ok(!logs.join("\n").includes(TOKEN));
  // the second run has nothing to fetch
  gh.seen.blob.length = 0;
  assert.deepEqual((await syncBackups({ cfg: cfgFor(dir, gh.api), token: TOKEN })).got, []);
  assert.equal(gh.seen.blob.length, 0);
});

test("no GitHub token on this computer (16.12): the paired site lists the backups and hands a signed link per day; no token goes to the link; a site not set up is a setup state", async (t) => {
  const gh = await github([1, 2].map((n) => ({ name: `gold-flow-backup-${day(n)}`, zip: backupZip(day(n)) })));
  t.after(gh.close);
  const asked = [];
  // the site's answers, as POST /api/server/backup-cloud gives them (the site holds the token; this computer never sees it)
  const post = async (body) => {
    asked.push(body);
    if (!body.day) return new Response(JSON.stringify({ ok: true, artifacts: [{ day: day(1), size: 10 }, { day: day(2), size: 10 }, { day: "bad", size: 1 }] }), { status: 200 });
    return new Response(JSON.stringify({ ok: true, url: `${gh.api}/blob/gold-flow-backup-${body.day}` }), { status: 200 });
  };
  const dir = tmp("site");
  const out = await syncBackups({ cfg: cfgFor(dir, gh.api), token: null, site: siteBackupSource(post) });
  assert.deepEqual(out.errors, []);
  assert.deepEqual(out.got.sort(), [day(1), day(2)]);
  assert.deepEqual(Object.keys(await liveCopies(dir)).sort(), [day(1), day(2)], "verified and recorded as with a token");
  assert.deepEqual(asked, [{}, { day: day(2) }, { day: day(1) }], "the list once, then a fresh link right before each download, newest first");
  assert.equal(gh.seen.api.length, 0, "GitHub's API is never called from here");
  assert.ok(gh.seen.blob.length === 2 && gh.seen.blob.every((a) => a === ""), "the signed link gets no token");
  // the site has no token in Vercel yet: the error says so and is marked as a setup state (the module shows waiting-token, not red)
  const notSet = siteBackupSource(async () => new Response(JSON.stringify({ ok: false, error: "no-token", why: "the site has no GitHub token for the backups: set GITHUB_RESTORE_TOKEN in Vercel" }), { status: 503 }));
  await assert.rejects(notSet.list(), (e) => e.setup === "no-token" && /GITHUB_RESTORE_TOKEN/.test(e.message));
  const down = siteBackupSource(async () => new Response("bad gateway", { status: 502 }));
  await assert.rejects(down.list(), (e) => !e.setup && /502/.test(e.message), "a site that is down is a real error");
  // a link that is not https (and not this computer) is refused before any download
  const evil = siteBackupSource(async (body) => new Response(JSON.stringify(body.day ? { ok: true, url: "http://example.com/x.zip" } : { ok: true, artifacts: [{ day: day(5), size: 1 }] }), { status: 200 }));
  const bad = await syncBackups({ cfg: cfgFor(tmp("evil"), gh.api), token: null, site: evil });
  assert.match(bad.errors.join(";"), /not https/);
});

test("a copy that fails its check is never kept or recorded: a bad zip, another day's manifest, a corrupt entry; the other days still come", async (t) => {
  const gh = await github([
    { name: `gold-flow-backup-${day(1)}`, zip: backupZip(day(1)) },
    { name: `gold-flow-backup-${day(2)}`, zip: backupZip(day(3)) },
    { name: `gold-flow-backup-${day(3)}`, zip: backupZip(day(3), {}, { corrupt: true }) },
    { name: `gold-flow-backup-${day(4)}`, zip: Buffer.from("<html>please sign in to GitHub</html>".repeat(4)) },
  ]);
  t.after(gh.close);
  const dir = tmp("bad");
  const out = await syncBackups({ cfg: cfgFor(dir, gh.api), token: TOKEN });
  assert.deepEqual(out.got, [day(1)]);
  assert.equal(out.errors.length, 3);
  assert.ok(out.errors.some((e) => /manifest.json says day/.test(e)) && out.errors.some((e) => /checksum/.test(e)) && out.errors.some((e) => /not a zip/.test(e)));
  assert.deepEqual(readdirSync(dir).sort(), ["copies.json", `gold-flow-backup-${day(1)}.zip`]);
});

test("a wrong token or an unreachable GitHub is an error the run reports, not a crash; the token is not in the message", async (t) => {
  const gh = await github([]);
  t.after(gh.close);
  await assert.rejects(syncBackups({ cfg: cfgFor(tmp("tok"), gh.api), token: "ghp_wrongwrongwrongwrongwrongwrong" }), /401/);
  await assert.rejects(syncBackups({ cfg: cfgFor(tmp("down"), "http://127.0.0.1:9"), token: TOKEN }));
});

test("7 days: only verified copies of its own, only beyond the newest 7; foreign files and the old folder are never touched", async () => {
  const dir = tmp("prune");
  const copies = {};
  for (let n = 1; n <= 10; n++) {
    const f = `gold-flow-backup-${day(n)}.zip`;
    writeFileSync(join(dir, f), `zip ${n}`);
    copies[day(n)] = { file: f, sha256: "a".repeat(64), bytes: Buffer.byteLength(`zip ${n}`), verifiedAt: "" };
  }
  // a file that looks like ours but was not made and verified by us, a stray .part, and an unrelated file
  writeFileSync(join(dir, `gold-flow-backup-${day(11)}.zip`), "not ours: not in copies.json");
  writeFileSync(join(dir, "notes.txt"), "mine");
  writeFileSync(join(dir, `gold-flow-backup-${day(12)}.zip.part`), "half");
  utimesSync(join(dir, `gold-flow-backup-${day(12)}.zip.part`), new Date(Date.now() - 3 * 86_400_000), new Date(Date.now() - 3 * 86_400_000));
  assert.deepEqual(pruneList(copies, 7), [day(3), day(2), day(1)]);
  assert.deepEqual(pruneList({ [day(1)]: {}, [day(2)]: {} }, 7), [], "fewer than 7 verified copies: nothing goes");
  assert.deepEqual(await prune(dir, copies, 7), [day(3), day(2), day(1)]);
  assert.deepEqual(readdirSync(dir).sort(), ["copies.json", "notes.txt", `gold-flow-backup-${day(11)}.zip`, ...[4, 5, 6, 7, 8, 9, 10].map((n) => `gold-flow-backup-${day(n)}.zip`)].sort());
  assert.deepEqual(Object.keys(await liveCopies(dir)).sort(), [4, 5, 6, 7, 8, 9, 10].map(day));
});

test("a copy a person removed by hand drops out of the record and is fetched again", async (t) => {
  const gh = await github([{ name: `gold-flow-backup-${day(1)}`, zip: backupZip(day(1)) }]);
  t.after(gh.close);
  const dir = tmp("gone");
  await syncBackups({ cfg: cfgFor(dir, gh.api), token: TOKEN });
  writeFileSync(join(dir, `gold-flow-backup-${day(1)}.zip`), "short");
  assert.deepEqual(await liveCopies(dir), {});
  assert.deepEqual((await syncBackups({ cfg: cfgFor(dir, gh.api), token: TOKEN })).got, [day(1)]);
});

test("the cap and the free-space guard stop writing; the 7 days are never deleted for space", async (t) => {
  const GB = 1024 ** 3;
  assert.equal(mayWrite({ total: 0, bytes: 1, capBytes: 100 * GB, free: 500 * GB, guardBytes: 10 * GB }), null);
  assert.match(mayWrite({ total: 99 * GB, bytes: 2 * GB, capBytes: 100 * GB, free: 500 * GB, guardBytes: 10 * GB }), /cap/);
  assert.match(mayWrite({ total: 0, bytes: 5 * GB, capBytes: 100 * GB, free: 12 * GB, guardBytes: 10 * GB }), /guard/);
  assert.equal(mayWrite({ total: 0, bytes: 5 * GB, capBytes: 100 * GB, free: null, guardBytes: 10 * GB }), null, "free space unknown: the cap still holds");
  const gh = await github([1, 2, 3].map((n) => ({ name: `gold-flow-backup-${day(n)}`, zip: backupZip(day(n)) })));
  t.after(gh.close);
  const dir = tmp("cap");
  const one = backupZip(day(1)).length;
  // room for two copies only
  const cfg = { ...cfgFor(dir, gh.api), capBytes: one * 2 + 10 };
  const out = await syncBackups({ cfg, token: TOKEN });
  assert.equal(out.got.length, 2);
  assert.ok(out.errors[0].startsWith("disk:"), out.errors.join());
  assert.equal(readdirSync(dir).filter((f) => f.endsWith(".zip")).length, 2, "nothing was deleted to make room");
});

test("side by side: the copies are compared with the old script's folder, by size and sha256, only inside the window", async (t) => {
  const gh = await github([1, 2, 3].map((n) => ({ name: `gold-flow-backup-${day(n)}`, zip: backupZip(day(n)) })));
  t.after(gh.close);
  const dir = tmp("cmp-new");
  const cfg = cfgFor(dir, gh.api);
  const { copies } = await syncBackups({ cfg, token: TOKEN });
  const old = tmp("cmp-old");
  writeFileSync(join(old, `gold-flow-backup-${day(1)}.zip`), backupZip(day(1)));
  writeFileSync(join(old, `gold-flow-backup-${day(2)}.zip`), Buffer.concat([backupZip(day(2)), Buffer.from("x")]));
  writeFileSync(join(old, `gold-flow-backup-${day(5)}.zip`), "the old script is ahead by a day");
  const c = await compareWithOld(copies, old, 7);
  assert.deepEqual({ ...c }, { compared: 2, same: 1, different: [day(2)], onlyNew: [day(3)], onlyOld: [day(5)] });
  assert.equal(await compareWithOld(copies, "", 7), null);
  assert.equal(await compareWithOld(copies, join(old, "nope"), 7), null, "a folder this service cannot read is not a mismatch");
  const report = await buildReport({ cfg, copies, errors: ["x"], computer: "GOLD-SERVER", compare: c });
  assert.deepEqual({ kept: report.kept, latestDay: report.latestDay, error: report.error, mode: report.mode }, { kept: 3, latestDay: day(3), error: "x", mode: "watch" });
  assert.equal(report.days.length, 3);
  assert.ok(report.days.every((d) => /^[0-9a-f]{64}$/.test(d.sha256)));
  assert.equal(report.compare.same, 1);
});

test("when it runs: a catch-up at start whatever the hour, then 00:45–03:30 every 10 minutes while today's copy is missing", () => {
  const at = (h, m) => new Date(2026, 11, 7, h, m);
  const base = { today: localDay(at(0, 0)), copies: {}, lastAttempt: 0, caughtUp: true };
  assert.equal(due({ ...base, now: at(15, 0), caughtUp: false }), true);
  assert.equal(due({ ...base, now: at(15, 0) }), false);
  assert.equal(due({ ...base, now: at(0, 44) }), false);
  assert.equal(due({ ...base, now: at(0, 45) }), true);
  assert.equal(due({ ...base, now: at(3, 29) }), true);
  assert.equal(due({ ...base, now: at(3, 30) }), false);
  const t0 = at(1, 0).getTime();
  assert.equal(due({ ...base, now: at(1, 5), lastAttempt: t0 }), false, "10 minutes between tries");
  assert.equal(due({ ...base, now: at(1, 10), lastAttempt: t0 }), true);
  assert.equal(due({ ...base, now: at(1, 10), copies: { [base.today]: {} } }), false, "today's copy is here");
});

test("the module's bundle: no token → waiting-token and nothing else; a token → it copies and reports; its token is never in the log", async (t) => {
  const gh = await github([1, 2].map((n) => ({ name: `gold-flow-backup-${day(n)}`, zip: backupZip(day(n)) })));
  t.after(gh.close);
  const dist = tmp("dist");
  const built = spawnSync(process.execPath, [join(root, "app", "build.mjs"), dist], { encoding: "utf8" });
  assert.equal(built.status, 0, built.stderr);
  assert.ok(existsSync(join(dist, "modules", "backup.mjs")) && existsSync(join(dist, "modules", "monitor.mjs")), "one bundled file per module");
  const data = tmp("mod-data");
  const dir = join(data, "backup");
  const logs = tmp("mod-logs");
  const states = [];
  const sup = createSupervisor({
    modules: [{ name: "backup", file: join(dist, "modules", "backup.mjs"), settings: { dir, api: gh.api, repo: "boshlatznik/GOLD_MES" } }],
    log: createLogger({ dir: logs, source: "core" }),
    onState: (n, s) => states.push(s),
    baseEnv: { ...process.env, GF_DATA_DIR: data },
  });
  t.after(() => sup.stop());
  sup.start();
  const wait = async (ok) => {
    for (let i = 0; i < 200 && !states.some(ok); i++) await new Promise((r) => setTimeout(r, 25));
  };
  await wait((s) => s.state === "waiting-token");
  assert.ok(states.some((s) => s.state === "waiting-token" && s.mode === "watch"));
  assert.ok(!existsSync(dir), "without a token it writes nothing");
  sup.setSecret({ t: "secret", module: "backup", name: "backup", value: { token: "nope" } });
  await wait((s) => s.state === "refused");
  assert.ok(states.some((s) => s.state === "refused"), "a token that is not a token is refused");
  sup.setSecret({ t: "secret", module: "backup", name: "backup", value: { token: TOKEN } });
  await wait((s) => s.state === "ok");
  const ok = states.find((s) => s.state === "ok");
  assert.ok(ok, JSON.stringify(states.slice(-3)));
  assert.equal(ok.kept, 2);
  assert.equal(ok.latestDay, day(2));
  assert.ok(!Number.isNaN(Date.parse(ok.newestAt)), "the newest verified copy's time, for hello (plan item 9)");
  assert.equal(ok.why, "", "no error: an empty reason");
  assert.ok(states.filter((s) => s.state === "copying").every((s) => "latestDay" in s), "while copying, hello still has the newest day");
  assert.ok(existsSync(join(dir, `gold-flow-backup-${day(1)}.zip`)));
  await sup.stop();
  const logged = readdirSync(logs).map((f) => readFileSync(join(logs, f), "utf8")).join("");
  assert.ok(!logged.includes(TOKEN) && !logged.includes("abcdefghijklmnopqrstuvwxyz0123456789AB"));
  assert.match(logged, /BACKUP_COPIED/);
});

test("the newest verified copy (plan item 9): its day label and when it was verified; nothing held = empty, never a guess", async () => {
  const { newestCopy, STALE_HOURS } = await import("../app/src/backup.mjs");
  assert.equal(STALE_HOURS, 36);
  assert.deepEqual(newestCopy({}), { latestDay: "", newestAt: "" });
  assert.deepEqual(newestCopy(undefined), { latestDay: "", newestAt: "" });
  const c = { [day(3)]: { verifiedAt: "2026-12-03T00:50:00.000Z" }, [day(9)]: { verifiedAt: "2026-12-09T01:10:00Z" }, "not-a-day": { verifiedAt: "2027-01-01T00:00:00Z" } };
  assert.deepEqual(newestCopy(c), { latestDay: day(9), newestAt: "2026-12-09T01:10:00.000Z" });
  assert.deepEqual(newestCopy({ [day(4)]: { verifiedAt: "" } }), { latestDay: day(4), newestAt: "" });
});

test("the module settings: core.json's data folder and cap reach the backup module as defaults, its own settings win, no other module gets them", async () => {
  const { chooseModules } = await import("../app/src/modules.mjs");
  const r = chooseModules({ modules: ["backup", "monitor", "heartbeat"], dataDir: "D:\\GoldFlowServer", dataCapGb: 100, settings: { backup: { keepDays: 5 }, heartbeat: { everyMs: 5000 } } });
  assert.deepEqual(r.run.find((m) => m.name === "backup").settings, { dataDir: "D:\\GoldFlowServer", dataCapGb: 100, keepDays: 5 });
  assert.deepEqual(r.run.find((m) => m.name === "monitor").settings, {});
  assert.deepEqual(r.run.find((m) => m.name === "heartbeat").settings, { everyMs: 5000 });
  assert.deepEqual(chooseModules({ modules: ["backup"], dataDir: null, dataCapGb: null }).run[0].settings, {});
});

test("no PowerShell, no icacls, no native addon, no shell in the backup and monitor code", () => {
  for (const f of ["app/src/backup.mjs", "app/src/monitor.mjs", "app/src/modules/backup.mjs", "app/src/modules/monitor.mjs"]) {
    const text = readFileSync(join(root, f), "utf8");
    const code = text.replace(/^\s*\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
    assert.ok(!/powershell|icacls|child_process|\bexec(Sync|File)\(|\bspawn(Sync)?\(|\.node["']/i.test(code), f);
    assert.ok(!text.includes("\uFEFF"), `${f}: no BOM`);
  }
});
