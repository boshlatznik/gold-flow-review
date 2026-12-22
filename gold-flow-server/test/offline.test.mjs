// Stage 18 (offline 7a): the read-only copy and the LAN page (docs/specs/gold-flow-server.md §9, §12; gold-server-host.md §8). The copy
// against a stand-in of GET /api/server/offline (the shape of src/lib/mes/rules/gold-server-offline.ts, which the DB test there holds);
// the page through its request handler and through the BUNDLED module under the real supervisor, on 127.0.0.1 only.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createLogger } from "../app/src/log.mjs";
import { MODULES, chooseModules } from "../app/src/modules.mjs";
import { checkSnapshot, createOfflineCopy } from "../app/src/offline-copy.mjs";
import { CSS, FAILS_PER_ADDRESS, checkAccess, codeMatches, createOfflinePage, esc, hashCode, isLanAddress } from "../app/src/offline-page.mjs";
import { LANGS, TEXT } from "../app/src/offline-text.mjs";
import { GIB } from "../app/src/storage.mjs";
import { createSupervisor } from "../app/src/supervisor.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

// the same vector as host/tests (OfflineAccess.Hash): the host makes the hash at the setup, this side checks it
const VECTOR = { code: "246810", salt: "AAECAwQFBgcICQoLDA0ODw==", iter: 100_000, hash: "tIFsGwiFLIYn0OKhUxTzYov4DnH6Yj8p5AMr6pTT0xw=" };
const ACCESS = { alg: "pbkdf2-sha256", iter: VECTOR.iter, salt: VECTOR.salt, hash: VECTOR.hash };

const snap = (over = {}) => ({
  ok: true,
  v: 1,
  at: "2026-12-08T08:00:00.000Z",
  day: "2026-12-08",
  plant: "P",
  stages: [
    { id: "print", name: "הדפסה" },
    { id: "die", name: "שטאנץ" },
  ],
  jobs: [
    { wo: "1003500", jobNo: "J1", orderNo: "O1", customer: "<script>alert(1)</script>", itemCode: "GL-1", description: "קופסה", details: "שורה\nשנייה", qty: 500, dueDate: "2026-12-09", jobType: "רגיל", status: "released", steps: [{ seq: 0, center: "print", status: "done" }, { seq: 1, center: "die", status: "active" }], at: "die" },
  ],
  queues: { die: ["1003500"] },
  notes: [{ docNo: "26/0001", customer: "לקוח", address: "רחוב 1", method: "delivery", status: "issued", lines: [{ jobNo: "J1", orderNo: "O1", itemCode: "GL-1", description: "קופסה", qty: 40 }] }],
  truncated: { jobs: false, notes: false },
  ...over,
});

const siteOf = (answers) => {
  const seen = [];
  const fn = async (path) => {
    seen.push(path);
    const a = answers.shift();
    if (a instanceof Error) throw a;
    return new Response(typeof a === "string" ? a : JSON.stringify(a), { status: a?.status ?? 200 });
  };
  return { fn, seen };
};

test("the copy: pulls the snapshot, checks it, writes the day's file atomically, reads it back, keeps 7 days", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gf-off-"));
  const site = siteOf([snap(), snap({ at: "2026-12-08T08:05:00.000Z" })]);
  const c = createOfflineCopy({ site: site.fn, dir, capBytes: 100 * GIB, free: () => 500 * GIB, now: () => Date.parse("2026-12-08T08:00:30Z") });
  const r = await c.pull();
  assert.deepEqual([r.day, r.jobs, r.notes, r.changed], ["2026-12-08", 1, 1, true]);
  assert.deepEqual(site.seen, ["/api/server/offline"]);
  const file = join(dir, "offline", "2026-12-08", "snapshot.json");
  assert.ok(existsSync(file));
  assert.equal(c.latest().jobs[0].wo, "1003500");
  assert.equal(c.latest().pulledAt, "2026-12-08T08:00:30.000Z");
  assert.equal((await c.pull()).changed, false, "only the time moved");
  assert.equal(c.latest().at, "2026-12-08T08:05:00.000Z");
  assert.ok(readdirSync(join(dir, "offline", "2026-12-08")).every((f) => f === "snapshot.json"), "no temp file is left");

  for (let i = 1; i <= 9; i++) {
    const d = `2026-11-${String(i).padStart(2, "0")}`;
    mkdirSync(join(dir, "offline", d), { recursive: true });
    writeFileSync(join(dir, "offline", d, "snapshot.json"), JSON.stringify(snap({ day: d })));
  }
  mkdirSync(join(dir, "offline", "not-a-day"), { recursive: true });
  const removed = c.prune();
  assert.equal(removed.length, 3);
  assert.equal(c.days().length, 7);
  assert.ok(existsSync(join(dir, "offline", "not-a-day")), "only its own day folders are removed");
  assert.equal(c.latest().day, "2026-12-08");
});

test("the copy refuses what is not a snapshot, a bad day, an error answer and a full disk; the last good copy stays", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gf-off-bad-"));
  const good = createOfflineCopy({ site: siteOf([snap()]).fn, dir, capBytes: 100 * GIB });
  await good.pull();
  for (const [answer, re] of [
    [{ ok: false }, /not a snapshot/],
    [snap({ v: 2 }), /version 2/],
    [snap({ day: "../../etc" }), /valid day/],
    [snap({ jobs: [{ wo: 7 }] }), /job/],
    ["<html>", /not JSON/],
    [{ status: 403, ok: false }, /403/],
  ]) {
    const c = createOfflineCopy({ site: siteOf([answer]).fn, dir, capBytes: 100 * GIB });
    await assert.rejects(c.pull(), re);
  }
  const full = createOfflineCopy({ site: siteOf([snap({ at: "2026-12-08T09:00:00.000Z" })]).fn, dir, capBytes: 100 * GIB, free: () => 5 * GIB });
  await assert.rejects(full.pull(), /disk: less than 10 GB/);
  assert.equal(good.latest().at, "2026-12-08T08:00:00.000Z", "the copy from before is still there");
  assert.ok(!existsSync(join(dir, "offline", "..", "etc")));
  assert.equal(checkSnapshot(snap()), null);
});

test("the LAN check: only loopback and private ranges", () => {
  for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.1", "192.168.1.20", "169.254.3.4", "::1", "::ffff:192.168.1.5", "fd12::1", "fe80::1"]) assert.ok(isLanAddress(ip), ip);
  for (const ip of ["8.8.8.8", "172.32.0.1", "172.15.0.1", "192.169.0.1", "::ffff:8.8.8.8", "2001:db8::1", "", "localhost", null]) assert.ok(!isLanAddress(ip), String(ip));
});

test("the code: PBKDF2-SHA256 with the host's vector; a bad sealed value or a wrong code never matches", () => {
  assert.equal(hashCode(VECTOR.code, VECTOR.salt, VECTOR.iter), VECTOR.hash);
  const a = checkAccess(ACCESS);
  assert.ok(codeMatches("246810", a));
  for (const c of ["246811", "24681", "", "246810 ", "abcdef", "2468101234567"]) assert.ok(!codeMatches(c, a), c);
  for (const bad of [null, {}, { ...ACCESS, alg: "md5" }, { ...ACCESS, iter: 1000 }, { ...ACCESS, salt: "AA==" }, { ...ACCESS, hash: "AA==" }]) assert.equal(checkAccess(bad), null);
  assert.ok(!codeMatches("246810", null));
});

test("every text of the page is there in he, en, th and hi", () => {
  const keys = Object.keys(TEXT.he);
  assert.deepEqual(LANGS, ["he", "en", "th", "hi"]);
  for (const l of LANGS) {
    assert.deepEqual(Object.keys(TEXT[l]).sort(), [...keys].sort(), l);
    for (const k of keys) assert.ok(TEXT[l][k].trim(), `${l}.${k}`);
  }
  assert.equal(esc(`<a href="x">'&`), "&lt;a href=&quot;x&quot;&gt;&#39;&amp;");
  assert.ok(!/url\(|@import/.test(CSS), "the stylesheet loads nothing");
});

/** a request through the handler, like node:http would give it */
async function hit(handle, { method = "GET", url = "/", ip = "192.168.1.20", cookie = "", body = "" } = {}) {
  const req = Readable.from(body ? [body] : []);
  Object.assign(req, { method, url, headers: { cookie }, socket: { remoteAddress: ip } });
  const out = { status: 0, headers: {}, body: "" };
  const res = {
    headersSent: false,
    writeHead(status, headers) {
      out.status = status;
      out.headers = headers;
      this.headersSent = true;
    },
    end(b = "") {
      out.body = String(b);
    },
  };
  await handle(req, res);
  return out;
}
const sessionOf = (r) => {
  const c = [r.headers["set-cookie"]].flat().find((x) => String(x).startsWith("gf_off="));
  return c ? c.split(";")[0] : "";
};

test("the page: a LAN peer only, sign-in first, read only, every value escaped, the copy's time on every page", async () => {
  let now = Date.parse("2026-12-08T08:03:00Z");
  const s = snap();
  const handle = createOfflinePage({ snapshot: () => s, access: () => ACCESS, now: () => now });
  assert.equal((await hit(handle, { ip: "8.8.8.8" })).status, 403, "not from outside the LAN");
  assert.equal((await hit(handle, { ip: "8.8.8.8", method: "POST", url: "/login", body: "code=246810" })).status, 403);

  const first = await hit(handle);
  assert.equal(first.status, 303);
  assert.equal(first.headers.location, "/login", "nothing without signing in");
  const login = await hit(handle, { url: "/login" });
  assert.equal(login.status, 200);
  assert.match(login.headers["content-security-policy"], /default-src 'none'/);
  assert.equal(login.headers["x-frame-options"], "DENY");
  assert.ok(!/<script/i.test(login.body));

  assert.equal((await hit(handle, { method: "POST", url: "/login", body: "code=111111" })).status, 401);
  const ok = await hit(handle, { method: "POST", url: "/login", body: "code=246810&lang=en" });
  assert.equal(ok.status, 303);
  const cookie = sessionOf(ok);
  assert.match(cookie, /^gf_off=[A-Za-z0-9_-]{43}$/);
  assert.ok([ok.headers["set-cookie"]].flat().some((c) => /HttpOnly/.test(c) && /SameSite=Strict/.test(c)));

  const home = await hit(handle, { cookie: `${cookie}; gf_lang=en` });
  assert.equal(home.status, 200);
  assert.match(home.body, /Copy from 08\.12\.2026 \d\d:00 \(3 minutes ago\)/);
  assert.match(home.body, /dir="ltr"/);
  assert.match(home.body, /Needs the internet/, "7c: what stays online only is said");
  assert.match(home.body, /<span class="n">1<\/span>/, "the die station's queue");

  const card = await hit(handle, { url: "/job?wo=1003500", cookie });
  assert.ok(card.body.includes("&lt;script&gt;alert(1)&lt;/script&gt;") && !card.body.includes("<script>alert"), "escaped");
  assert.match(card.body, /dir="rtl"/);
  assert.match(card.body, /עותק מ־08\.12\.2026/);
  assert.match(card.body, /שטאנץ — פעיל/);
  assert.match((await hit(handle, { url: "/job?wo=nope", cookie })).body, /לא נמצאה/);
  assert.match((await hit(handle, { url: "/station?id=die", cookie })).body, /1003500/);
  const notes = await hit(handle, { url: "/notes?lang=th", cookie });
  assert.match(notes.body, /ใบส่งของวันนี้/);
  assert.match(notes.body, /26\/0001/);
  assert.match((await hit(handle, { url: "/?lang=hi", cookie })).body, /ऑफ़लाइन/);

  for (const method of ["POST", "PUT", "DELETE", "PATCH"]) assert.equal((await hit(handle, { method, url: "/job?wo=1003500", cookie })).status, 405, method);

  now += 20 * 60_000;
  assert.match((await hit(handle, { cookie })).body, /class="banner stale"/, "an old copy is marked");
  now += 13 * 3600_000;
  assert.equal((await hit(handle, { cookie })).status, 303, "the session ends after 12 hours");

  const out = await hit(handle, { method: "POST", url: "/logout", cookie });
  assert.equal(out.status, 303);
});

test("the page: 5 wrong codes lock that address for 15 minutes, the right code included; other addresses still sign in", async () => {
  let now = 0;
  const handle = createOfflinePage({ snapshot: () => null, access: () => ACCESS, now: () => now });
  for (let i = 0; i < FAILS_PER_ADDRESS; i++) assert.equal((await hit(handle, { method: "POST", url: "/login", body: "code=000000", ip: "10.20.30.9" })).status, 401);
  assert.equal((await hit(handle, { method: "POST", url: "/login", body: "code=246810", ip: "10.20.30.9" })).status, 429);
  const other = await hit(handle, { method: "POST", url: "/login", body: "code=246810", ip: "10.20.30.8" });
  assert.equal(other.status, 303);
  assert.match((await hit(handle, { cookie: sessionOf(other), ip: "10.20.30.8" })).body, /אין עדיין עותק/, "no copy yet is said, not an error");
  now += 16 * 60_000;
  assert.equal((await hit(handle, { method: "POST", url: "/login", body: "code=246810", ip: "10.20.30.9" })).status, 303, "unlocked after 15 minutes");
  const noCode = createOfflinePage({ snapshot: () => null, access: () => null });
  assert.equal((await hit(noCode, { method: "POST", url: "/login", body: "code=246810" })).status, 401, "no sealed code: nobody signs in");
});

// ── the bundled module under the real supervisor ──
const dist = mkdtempSync(join(tmpdir(), "gf-s18-dist-"));
const built = spawnSync(process.execPath, [join(root, "app", "build.mjs"), dist], { encoding: "utf8" });
if (built.status !== 0) throw new Error(built.stderr);
const TOKEN = "gfs_" + "Q9w8E7r6".repeat(8) + ".sig";

async function site() {
  const seen = [];
  const server = createServer((req, res) => {
    seen.push({ url: req.url, method: req.method, auth: req.headers.authorization });
    res.setHeader("content-type", "application/json");
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return res.writeHead(401).end("{}");
    res.end(JSON.stringify(snap()));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { seen, url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}

async function run(t, settings, { secret, waitFor, during }) {
  const data = mkdtempSync(join(tmpdir(), "gf-s18-data-"));
  const logs = mkdtempSync(join(tmpdir(), "gf-s18-logs-"));
  const st = await site();
  t.after(st.close);
  const states = {};
  const sup = createSupervisor({
    modules: [{ name: "offline", file: join(dist, "modules", "offline.mjs"), settings: { dataDir: join(data, "keep"), ...settings } }],
    log: createLogger({ dir: logs, source: "core" }),
    onState: (n, s) => (states[n] = s),
    baseEnv: { ...process.env, GF_DATA_DIR: data },
  });
  t.after(() => sup.stop());
  sup.start();
  sup.setToken({ t: "token", token: TOKEN, site: st.url });
  if (secret) sup.setSecret({ t: "secret", module: "offline", name: "offline", value: secret });
  for (let i = 0; i < 400 && !waitFor(states); i++) await new Promise((r) => setTimeout(r, 25));
  const seenState = JSON.parse(JSON.stringify(states));
  const extra = during ? await during() : null;
  await sup.stop();
  const logged = readdirSync(logs).map((f) => readFileSync(join(logs, f), "utf8")).join("");
  return { states: seenState, logged, seen: st.seen, data, extra };
}

test("the module: the copy comes at start with GET only; without the tick no port is opened", async (t) => {
  const port = 20000 + Math.floor(Math.random() * 20000);
  const r = await run(t, { port }, { secret: ACCESS, waitFor: (s) => s.offline?.jobs === 1 });
  assert.equal(r.states.offline.state, "running", JSON.stringify(r.states.offline));
  assert.equal(r.states.offline.lan, "off");
  assert.equal(r.states.offline.port, null);
  assert.equal(r.states.offline.day, "2026-12-08");
  assert.ok(r.seen.length >= 1 && r.seen.every((q) => q.method === "GET" && q.url === "/api/server/offline"));
  assert.ok(existsSync(join(r.data, "keep", "offline", "2026-12-08", "snapshot.json")));
  await assert.rejects(fetch(`http://127.0.0.1:${port}/login`), "nothing listens");
  assert.ok(!r.logged.includes(TOKEN) && !r.logged.includes(VECTOR.hash) && !JSON.stringify(r.states).includes(VECTOR.hash));
});

test("the module: with the tick but no sealed code it waits and never listens; with the code it serves the page on its port", async (t) => {
  const port = 20000 + Math.floor(Math.random() * 20000);
  const waiting = await run(t, { lan: true, port }, { waitFor: (s) => s.offline?.jobs === 1 });
  assert.equal(waiting.states.offline.lan, "waiting-code");
  await assert.rejects(fetch(`http://127.0.0.1:${port}/login`));

  const port2 = port + 1;
  const on = await run(t, { lan: true, port: port2 }, {
    secret: ACCESS,
    waitFor: (s) => s.offline?.lan === "listening" && s.offline?.jobs === 1,
    during: async () => {
      const login = await fetch(`http://127.0.0.1:${port2}/login`);
      const signIn = await fetch(`http://127.0.0.1:${port2}/login`, { method: "POST", body: "code=246810", headers: { "content-type": "application/x-www-form-urlencoded" }, redirect: "manual" });
      const cookie = String(signIn.headers.get("set-cookie")).split(";")[0];
      const home = await fetch(`http://127.0.0.1:${port2}/`, { headers: { cookie } });
      return { login: login.status, signIn: signIn.status, home: await home.text() };
    },
  });
  assert.equal(on.states.offline.lan, "listening", JSON.stringify(on.states.offline));
  assert.equal(on.states.offline.port, port2);
  assert.deepEqual([on.extra.login, on.extra.signIn], [200, 303]);
  assert.match(on.extra.home, /שטאנץ/);
  assert.ok(!on.logged.includes("246810") && !on.logged.includes(VECTOR.hash));
});

test("offline is compiled in, a plant module, nothing native, and the bundle runs no program", () => {
  assert.ok(MODULES.includes("offline"));
  assert.deepEqual(chooseModules({ modules: ["offline"], settings: { offline: { lan: true } } }).run, [{ name: "offline", settings: { lan: true } }]);
  const text = readFileSync(join(dist, "modules", "offline.mjs"), "utf8");
  assert.ok(!/powershell|icacls|\.ps1|child_process|netsh/i.test(text));
});
