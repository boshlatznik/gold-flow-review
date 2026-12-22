// The attendance export role (app/src/adkanit.mjs, module adkanit; integration 10.12.2026): the program carries the batches made on
// /hours to Adkanit's folder, in watch → parity → live, and never writes a file Adkanit has not taken yet.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ADKANIT_FILE, createAdkanit, validFile } from "../app/src/adkanit.mjs";

const sha = (s) => createHash("sha256").update(Buffer.from(s, "utf8")).digest("hex");
const file = (n) => Array.from({ length: n }, (_, i) => `01${String(1000 + i).padStart(7, "0")}101220260800${i % 2}`.padEnd(30, " ")).join("\r\n") + "\r\n";

/** a stand-in of GET /api/server/attendance-exports */
function fakeSite(batches) {
  const calls = [];
  const site = async (path) => {
    calls.push(path);
    const u = new URL(`https://site${path}`);
    assert.equal(u.pathname, "/api/server/attendance-exports");
    const id = u.searchParams.get("id");
    if (id) {
      const b = batches.find((x) => x.id === id);
      return new Response(JSON.stringify(b ? { ok: true, id, file: b.file } : { ok: false, error: "not found" }), { status: b ? 200 : 404 });
    }
    const since = u.searchParams.get("since") || "";
    const list = batches.filter((b) => b.at > since).map((b) => ({ id: b.id, from: "2026-12-01", to: "2026-12-09", lines: b.lines, again: false, at: b.at, sha256: b.sha256 ?? sha(b.file) }));
    return new Response(JSON.stringify({ ok: true, batches: list }));
  };
  return { site, calls };
}

const dirs = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "gf-adkanit-"));
  dirs.push(d);
  return d;
};
test.after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

test("an adclock.dat is ASCII with CRLF lines only", () => {
  assert.ok(validFile(file(3)));
  assert.ok(!validFile(file(3).replace(/\r\n/g, "\n")), "LF alone");
  assert.ok(!validFile("01ש\r\n"), "not ASCII");
  assert.ok(!validFile(""), "empty");
});

test("watch: each new batch is kept with its sha256 checked; nothing is written outside the data folder", async () => {
  const data = tmp();
  const drop = tmp();
  const { site, calls } = fakeSite([{ id: "b1", at: "2026-12-10T08:00:00.000Z", lines: 3, file: file(3) }]);
  const a = createAdkanit({ site, dir: data, mode: "watch", dropDir: drop });
  const r = await a.pass();
  assert.equal(r.added, 1);
  assert.equal(readFileSync(join(data, "batches", "b1.dat"), "utf8"), file(3));
  assert.deepEqual(readdirSync(drop), [], "watch never touches Adkanit's folder");
  assert.equal(a.facts().batches, 1);
  // the second pass asks only for what is newer, and fetches no file again
  calls.length = 0;
  assert.equal((await a.pass()).added, 0);
  assert.deepEqual(calls, [`/api/server/attendance-exports?since=${encodeURIComponent("2026-12-10T08:00:00.000Z")}`]);
});

test("a file that does not match the site's sha256 is not kept", async () => {
  const data = tmp();
  const logs = [];
  const { site } = fakeSite([{ id: "bad", at: "2026-12-10T08:00:00.000Z", lines: 1, file: file(1), sha256: "0".repeat(64) }]);
  const a = createAdkanit({ site, dir: data, log: (c) => logs.push(c) });
  assert.equal((await a.pass()).added, 0);
  assert.ok(!existsSync(join(data, "batches", "bad.dat")));
  assert.deepEqual(logs, ["ADKANIT_BAD_FILE"]);
});

test("parity: a batch is matched when the person's own copy has the same bytes; the drop folder is still untouched", async () => {
  const data = tmp();
  const hand = tmp();
  const drop = tmp();
  const { site } = fakeSite([
    { id: "b1", at: "2026-12-10T08:00:00.000Z", lines: 3, file: file(3) },
    { id: "b2", at: "2026-12-10T09:00:00.000Z", lines: 2, file: file(2) },
  ]);
  writeFileSync(join(hand, "adclock (1).dat"), file(3));
  const a = createAdkanit({ site, dir: data, mode: "parity", compareDir: hand, dropDir: drop });
  const r = await a.pass();
  assert.equal(r.matched, 1);
  assert.equal(a.facts().matched, 1);
  assert.deepEqual(readdirSync(drop), []);
});

test("live: only batches made after live began, oldest first, one at a time, never over a file Adkanit has not taken", async () => {
  const data = tmp();
  const drop = tmp();
  const batches = [{ id: "old", at: "2026-12-10T07:00:00.000Z", lines: 4, file: file(4) }];
  const { site } = fakeSite(batches);
  // watch first: the old batch is known (and was copied by hand)
  await createAdkanit({ site, dir: data, mode: "watch" }).pass();
  const live = createAdkanit({ site, dir: data, mode: "live", dropDir: drop, now: () => new Date("2026-12-10T08:00:00.000Z") });
  assert.equal((await live.pass()).delivered, null, "a batch from before live is never delivered");
  batches.push({ id: "n1", at: "2026-12-10T08:30:00.000Z", lines: 2, file: file(2) }, { id: "n2", at: "2026-12-10T08:40:00.000Z", lines: 1, file: file(1) });
  assert.equal((await live.pass()).delivered, "n1");
  assert.equal(readFileSync(join(drop, ADKANIT_FILE), "utf8"), file(2), "the same bytes as the site's batch");
  // Adkanit has not taken it: the next one waits
  const w = await live.pass();
  assert.equal(w.delivered, null);
  assert.equal(w.waiting, true);
  assert.equal(readFileSync(join(drop, ADKANIT_FILE), "utf8"), file(2), "never overwritten");
  // Adkanit took it (the file is gone): the next batch goes
  rmSync(join(drop, ADKANIT_FILE));
  assert.equal((await live.pass()).delivered, "n2");
  rmSync(join(drop, ADKANIT_FILE));
  assert.equal((await live.pass()).delivered, null, "nothing is delivered twice");
  assert.equal(live.facts().delivered, 2);
  assert.ok(!readdirSync(drop).some((f) => f.endsWith(".gf-tmp")), "no temporary file left");
});

test("live keeps the moment it began across restarts, so going live again later does not deliver the hand-copied batches", async () => {
  const data = tmp();
  const drop = tmp();
  const batches = [{ id: "x", at: "2026-12-10T08:30:00.000Z", lines: 2, file: file(2) }];
  const { site } = fakeSite(batches);
  await createAdkanit({ site, dir: data, mode: "live", dropDir: drop, now: () => new Date("2026-12-10T09:00:00.000Z") }).pass();
  const again = createAdkanit({ site, dir: data, mode: "live", dropDir: drop, now: () => new Date("2026-12-11T09:00:00.000Z") });
  assert.equal(again.facts().liveSince, "2026-12-10T09:00:00.000Z");
  assert.equal((await again.pass()).delivered, null);
});

test("live with no drop folder says so and delivers nothing", async () => {
  const data = tmp();
  const { site } = fakeSite([{ id: "n", at: "2099-01-01T00:00:00.000Z", lines: 1, file: file(1) }]);
  const r = await createAdkanit({ site, dir: data, mode: "live", dropDir: join(data, "missing") }).pass();
  assert.equal(r.delivered, null);
  assert.match(r.why, /drop folder/);
  mkdirSync(join(data, "x"));
});

test("the module never builds a file, never calls the site but the export list, and runs no program", () => {
  const src = readFileSync(new URL("../app/src/adkanit.mjs", import.meta.url), "utf8") + readFileSync(new URL("../app/src/modules/adkanit.mjs", import.meta.url), "utf8");
  assert.ok(!/child_process|node:net|node:tls/.test(src));
  assert.ok(!/buildAdclock|padStart|method: "POST"/.test(src), "no file built here and nothing posted");
  assert.deepEqual([...src.matchAll(/\/api\/[a-z/-]+/g)].map((m) => m[0]).filter((p, i, a) => a.indexOf(p) === i), ["/api/server/attendance-exports"]);
});

test("probe (stage 23): the drop folder must take a file, a rename and a delete; nothing is left behind and adclock.dat is never touched", () => {
  const data = tmp();
  const drop = join(data, "drop");
  const hand = join(data, "hand");
  mkdirSync(drop);
  mkdirSync(hand);
  writeFileSync(join(drop, ADKANIT_FILE), "waiting\r\n");
  const { site } = fakeSite([]);
  const ok = createAdkanit({ site, dir: join(data, "d"), dropDir: drop, compareDir: hand }).probe();
  assert.deepEqual(ok, { drop: "ok", compare: "ok", why: "" });
  assert.deepEqual(readdirSync(drop), [ADKANIT_FILE]);
  assert.equal(readFileSync(join(drop, ADKANIT_FILE), "utf8"), "waiting\r\n");
  const none = createAdkanit({ site, dir: join(data, "d") }).probe();
  assert.deepEqual(none, { drop: "none", compare: "none", why: "" });
  const missing = createAdkanit({ site, dir: join(data, "d"), dropDir: join(data, "nope"), compareDir: join(data, "nope2") }).probe();
  assert.equal(missing.drop, "missing");
  assert.equal(missing.compare, "missing");
});

test("probe: a drop folder the service cannot write to is no-write, with the reason", { skip: process.platform === "win32" || process.getuid?.() === 0 }, async () => {
  const { chmodSync } = await import("node:fs");
  const data = tmp();
  const drop = join(data, "ro");
  mkdirSync(drop);
  chmodSync(drop, 0o500);
  try {
    const r = createAdkanit({ site: fakeSite([]).site, dir: join(data, "d"), dropDir: drop }).probe();
    assert.equal(r.drop, "no-write");
    assert.match(r.why, /EACCES/);
    assert.deepEqual(readdirSync(drop), []);
  } finally {
    chmodSync(drop, 0o700);
  }
});
