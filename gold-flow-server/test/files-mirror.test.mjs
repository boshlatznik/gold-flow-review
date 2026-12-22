// Stage 10: the files mirror and the nightly export against an in-process stand-in of GET /api/server/files (the same query shapes as
// src/lib/mes/gold-server-files.server.ts, so the DB test there and this one hold the two sides to one contract). No real site.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createMirror, EXPORT_TABLES } from "../app/src/files-mirror.mjs";
import { GIB } from "../app/src/storage.mjs";

const sha = (b) => createHash("sha256").update(b).digest("hex");

/** a site with `files` (pathname → bytes + uploadedAt) and `tables` (name → rows); records every request it gets */
async function fakeSite({ files = {}, tables = {}, failFile = "", shortFile = "" } = {}) {
  const requests = [];
  const server = createServer((req, res) => {
    requests.push(`${req.method} ${req.url}`);
    const url = new URL(req.url, "http://x");
    const send = (status, value) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(value));
    };
    if (req.method !== "GET" || url.pathname !== "/api/server/files") return send(405, { ok: false });
    const path = url.searchParams.get("path");
    if (path) {
      const f = files[path];
      if (!f || path === failFile) return send(path === failFile ? 500 : 404, { ok: false });
      res.writeHead(200, { "content-type": "application/octet-stream" });
      return res.end(path === shortFile ? f.bytes.subarray(0, 1) : f.bytes);
    }
    const table = url.searchParams.get("export");
    if (table) {
      const rows = tables[table] ?? [];
      const after = url.searchParams.get("after") ?? "";
      const limit = Number(url.searchParams.get("limit"));
      const items = rows.filter((r) => r.id > after).slice(0, limit);
      return send(200, { ok: true, table, items, cursor: items.length === limit ? items[items.length - 1].id : null, skipped: table === "customers" ? ["token"] : [] });
    }
    const since = url.searchParams.get("since") ?? "";
    const all = Object.entries(files).map(([pathname, f]) => ({ pathname, size: f.bytes.length, uploadedAt: f.at })).sort((a, b) => (a.pathname < b.pathname ? -1 : 1));
    const start = Number(url.searchParams.get("cursor") || 0);
    const limit = Number(url.searchParams.get("limit"));
    const page = all.slice(start, start + limit).filter((i) => !since || i.uploadedAt >= since);
    return send(200, { ok: true, items: page, cursor: start + limit < all.length ? String(start + limit) : null });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { requests, site: (p) => fetch(`${base}${p}`, { method: "GET" }), close: () => server.close() };
}

const file = (s, at = "2026-12-01T10:00:00.000Z") => ({ bytes: Buffer.from(s), at });
const root = () => mkdtempSync(join(tmpdir(), "gf-mirror-"));

test("watch counts and downloads nothing: only list requests, no file and no export request", async (t) => {
  const s = await fakeSite({ files: { "plants/p1/pod/a.png": file("aaaa"), "plants/p1/pod/b.png": file("bb") } });
  t.after(s.close);
  const dir = root();
  const m = createMirror({ site: s.site, dir, capBytes: 100 * GIB });
  assert.deepEqual(await m.plan(), { remoteFiles: 2, remoteBytes: 6, missing: 2, missingBytes: 6 });
  assert.ok(s.requests.length > 0 && s.requests.every((r) => /^GET \/api\/server\/files\?limit=500/.test(r) && !/path=|export=/.test(r)), s.requests.join("\n"));
  assert.ok(!existsSync(join(dir, "files", "plants")), "nothing was written");
});

test("live: every file once under its own pathname, sha256 recorded; a second pass downloads nothing; the cursor moves only after a clean pass", async (t) => {
  const files = { "plants/p1/pod/a.png": file("aaaa", "2026-12-01T10:00:00.000Z"), "plants/p1/mail/m1/ח.pdf": file("pdf!", "2026-12-02T10:00:00.000Z") };
  const s = await fakeSite({ files });
  t.after(s.close);
  const dir = root();
  const m = createMirror({ site: s.site, dir, capBytes: 100 * GIB, now: () => Date.parse("2026-12-03T00:00:00Z") });
  const r = await m.sync({ full: true });
  assert.equal(r.downloaded, 2);
  assert.equal(r.clean, true);
  assert.equal(readFileSync(join(dir, "files", "plants", "p1", "pod", "a.png"), "utf8"), "aaaa");
  assert.equal(m.index.files["plants/p1/pod/a.png"].sha256, sha(Buffer.from("aaaa")));
  assert.equal(m.index.since, "2026-12-02T10:00:00.000Z");
  const before = s.requests.length;
  const r2 = await m.sync({});
  assert.equal(r2.downloaded, 0);
  assert.ok(s.requests.slice(before).every((q) => /since=/.test(q)), "an incremental pass asks for what is new");
  assert.ok(!s.requests.slice(before).some((q) => /path=/.test(q)), "and fetches no file again");
  // the index survives a restart
  const m2 = createMirror({ site: s.site, dir, capBytes: 100 * GIB });
  assert.equal(Object.keys(m2.index.files).length, 2);
  assert.deepEqual(m2.check(), { files: 2, bytes: 8, bad: [] });
  assert.ok(!readdirSync(join(dir, "files", "plants", "p1", "pod")).some((f) => f.endsWith(".gf-part")), "no temp files left");
  const only = s.requests.filter((q) => /method|POST|PUT|DELETE/.test(q));
  assert.deepEqual(only, [], "it only ever reads");
});

test("a failing or short download is reported, leaves no half file, is not indexed, and keeps the cursor back so the next pass retries", async (t) => {
  const files = { "plants/p1/a": file("good"), "plants/p1/b": file("bad!!"), "plants/p1/c": file("cccc") };
  const s = await fakeSite({ files, failFile: "plants/p1/b" });
  t.after(s.close);
  const dir = root();
  const m = createMirror({ site: s.site, dir, capBytes: 100 * GIB });
  const r = await m.sync({ full: true });
  assert.equal(r.downloaded, 2);
  assert.equal(r.errors.length, 1);
  assert.equal(r.clean, false);
  assert.equal(m.index.since, "", "the cursor did not move");
  assert.ok(!m.index.files["plants/p1/b"] && !existsSync(join(dir, "files", "plants", "p1", "b")) && !existsSync(join(dir, "files", "plants", "p1", "b.gf-part")));
  // short body: the size does not match the list
  const s2 = await fakeSite({ files, shortFile: "plants/p1/a" });
  t.after(s2.close);
  const m2 = createMirror({ site: s2.site, dir: root(), capBytes: 100 * GIB });
  const r2 = await m2.sync({ full: true });
  assert.match(r2.errors.join("\n"), /size 1 is not the listed 4/);
  assert.ok(!m2.index.files["plants/p1/a"]);
});

test("the cap and the free-space guard stop the downloads and say why; unsafe names are skipped, never written", async (t) => {
  const files = { "plants/p1/a": file("aaaaaaaaaa"), "plants/p1/b": file("bbbbbbbbbb"), "plants/p1/con": file("zz"), "plants/p1/x.": file("zz") };
  const s = await fakeSite({ files });
  t.after(s.close);
  const m = createMirror({ site: s.site, dir: root(), capBytes: 15 });
  const r = await m.sync({ full: true });
  assert.equal(r.disk, "cap");
  assert.equal(r.downloaded, 1, "the second ten bytes would pass the 15-byte cap");
  assert.equal(r.clean, false);
  const dir = root();
  const u = await createMirror({ site: s.site, dir, capBytes: 100 * GIB }).sync({ full: true });
  assert.equal(u.downloaded, 2);
  assert.equal(u.errors.filter((e) => /not a safe name here/.test(e)).length, 2, "con and x. are skipped and reported");
  assert.ok(!existsSync(join(dir, "files", "plants", "p1", "con")) && !existsSync(join(dir, "files", "plants", "p1", "x.")));
  const g = createMirror({ site: s.site, dir: root(), capBytes: 100 * GIB, guardBytes: 100, free: () => 105 });
  assert.equal((await g.sync({ full: true })).disk, "free");
});

test("a checksum sample catches a file changed on disk; a file gone from the site is never removed from the mirror", async (t) => {
  const files = { "plants/p1/a": file("aaaa") };
  const s = await fakeSite({ files });
  t.after(s.close);
  const dir = root();
  const m = createMirror({ site: s.site, dir, capBytes: 100 * GIB });
  await m.sync({ full: true });
  assert.deepEqual(m.verifySample(5, () => 0), { checked: 1, bad: [] });
  writeFileSync(join(dir, "files", "plants", "p1", "a"), "bbbb");
  assert.deepEqual(m.verifySample(5, () => 0).bad, ["plants/p1/a"]);
  delete files["plants/p1/a"];
  await m.sync({ full: true });
  assert.ok(existsSync(join(dir, "files", "plants", "p1", "a")), "the mirror is the restore source: a file removed from Blob stays here");
});

test("the nightly export: every closed-list table to ndjson with a manifest, once a day, kept 7 days, never touching anything else", async (t) => {
  const tables = {};
  for (const name of EXPORT_TABLES) tables[name] = Array.from({ length: name === "orders" ? 5 : 1 }, (_, i) => ({ id: `${name}-${i + 1}`, plant_id: "p1", v: i }));
  const s = await fakeSite({ tables });
  t.after(s.close);
  const dir = root();
  const m = createMirror({ site: s.site, dir, capBytes: 100 * GIB });
  const e = await m.runExport("2026-12-07", { pageLimit: 2 });
  assert.equal(e.skipped, false);
  const manifest = JSON.parse(readFileSync(join(dir, "exports", "2026-12-07", "manifest.json"), "utf8"));
  assert.equal(manifest.tables.orders.rows, 5);
  assert.deepEqual(Object.keys(manifest.tables), [...EXPORT_TABLES]);
  assert.deepEqual(manifest.skippedColumns, ["customers.token"]);
  const text = readFileSync(join(dir, "exports", "2026-12-07", "orders.ndjson"), "utf8");
  assert.equal(text.trim().split("\n").length, 5);
  assert.equal(sha(Buffer.from(text)), manifest.tables.orders.sha256);
  assert.equal(m.lastExportDay(), "2026-12-07");
  assert.equal((await m.runExport("2026-12-07")).skipped, true, "one export a day");

  // 8 more days: only the newest 7 stay, and only day folders with their own manifest are ours
  mkdirSync(join(dir, "exports", "keep-me"), { recursive: true });
  writeFileSync(join(dir, "exports", "keep-me", "x.txt"), "not ours");
  mkdirSync(join(dir, "exports", "2026-01-01"), { recursive: true }); // a day folder without a manifest is not ours either
  for (let d = 8; d <= 15; d++) await m.runExport(`2026-12-${String(d).padStart(2, "0")}`);
  const removed = m.pruneExports();
  const left = readdirSync(join(dir, "exports")).filter((n) => /^\d{4}-\d{2}-\d{2}$/.test(n) && existsSync(join(dir, "exports", n, "manifest.json")));
  assert.equal(left.length, 7);
  assert.equal(left[left.length - 1], "2026-12-15");
  assert.equal(removed.length, 2);
  assert.ok(existsSync(join(dir, "exports", "keep-me", "x.txt")) && existsSync(join(dir, "exports", "2026-01-01")));
});

test("an export that fails half way leaves no day behind (the manifest is the last thing written) and is removed at the next prune", async (t) => {
  const s = await fakeSite({ tables: { orders: [{ id: "o1" }] } });
  t.after(s.close);
  const dir = root();
  let n = 0;
  const m = createMirror({ site: (p) => (++n > 3 ? Promise.resolve(new Response("x", { status: 500 })) : s.site(p)), dir, capBytes: 100 * GIB });
  await assert.rejects(m.runExport("2026-12-09"), /the site answered 500/);
  assert.equal(m.lastExportDay(), "");
  assert.ok(existsSync(join(dir, "exports", "2026-12-09.part")));
  m.pruneExports();
  assert.ok(!existsSync(join(dir, "exports", "2026-12-09.part")));
});
