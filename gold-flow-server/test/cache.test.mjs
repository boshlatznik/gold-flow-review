// Stage 10: the cache store and the storage helpers (docs/specs/gold-flow-server.md §5; gold-server-host.md §2a).
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createCache, isSha } from "../app/src/cache-store.mjs";
import { GIB, dirBytes, room, safeRelPath, storageRoot, writeJsonAtomic } from "../app/src/storage.mjs";

const tmp = () => mkdtempSync(join(tmpdir(), "gf-cache-"));
const sha = (s) => createHash("sha256").update(s).digest("hex");

test("content-addressed: the same bytes are kept once, under their own sha256; a read is checked against its name", () => {
  const c = createCache({ dir: join(tmp(), "cache"), maxBytes: 1000 });
  const a = c.put(Buffer.from("hello"));
  assert.equal(a, sha("hello"));
  assert.equal(c.put(Buffer.from("hello")), a);
  assert.deepEqual(c.stats(), { items: 1, bytes: 5 });
  assert.equal(c.get(a).toString(), "hello");
  assert.equal(c.get(sha("never stored")), null);
  assert.equal(c.get("../../etc/passwd"), null, "only a sha256 is a name");
  assert.equal(c.path("not-a-sha"), null);
  assert.ok(isSha(a) && !isSha(a.toUpperCase()));
  // the file changed on disk: it no longer matches its name, so it reads as missing and is removed
  writeFileSync(c.path(a), "tampered");
  assert.equal(c.get(a), null);
  assert.equal(c.has(a), false);
});

test("LRU inside its share: the least recently used goes first, a read counts as use, and one item over the whole share is refused", () => {
  let t = 1_000_000_000_000;
  const c = createCache({ dir: join(tmp(), "cache"), maxBytes: 30, now: () => (t += 1000) });
  const x = c.put(Buffer.alloc(10, 1));
  const y = c.put(Buffer.alloc(10, 2));
  const z = c.put(Buffer.alloc(10, 3));
  assert.equal(c.stats().items, 3);
  c.get(x); // x is now the most recently used; y is the oldest
  const w = c.put(Buffer.alloc(10, 4));
  assert.ok(!c.has(y), "the least recently used went");
  assert.ok(c.has(x) && c.has(z) && c.has(w));
  assert.equal(c.stats().bytes, 30);
  assert.throws(() => c.put(Buffer.alloc(31)), /more than the whole share/);
  assert.equal(c.stats().bytes, 30, "refused, not half stored");
});

test("prune removes only files that are named like a sha256 in their own two-hex folder; anything else stays", () => {
  const dir = join(tmp(), "cache");
  const c = createCache({ dir, maxBytes: 5 });
  mkdirSync(join(dir, "ab"), { recursive: true });
  writeFileSync(join(dir, "ab", "notes.txt"), "x".repeat(100));
  writeFileSync(join(dir, "readme.txt"), "x".repeat(100));
  mkdirSync(join(dir, "zz"), { recursive: true });
  writeFileSync(join(dir, "zz", sha("q")), "x".repeat(100));
  const wrongShard = join(dir, "ab", sha("q"));
  writeFileSync(wrongShard, "x".repeat(100));
  c.prune();
  for (const p of [join(dir, "ab", "notes.txt"), join(dir, "readme.txt"), join(dir, "zz", sha("q")), wrongShard]) assert.ok(existsSync(p), p);
  // a stale temp file of ours goes, a fresh one stays
  const old = join(dir, ".tmp-0123456789abcdef");
  writeFileSync(old, "half");
  utimesSync(old, new Date(Date.now() - 2 * 3600_000), new Date(Date.now() - 2 * 3600_000));
  c.prune();
  assert.ok(!existsSync(old));
});

test("the data root comes from the module's settings first, else config/core.json; the cap never passes 100 GB", () => {
  const base = tmp();
  mkdirSync(join(base, "config"), { recursive: true });
  // written with a BOM on purpose: every reader strips it
  writeFileSync(join(base, "config", "core.json"), `\uFEFF${JSON.stringify({ roles: ["main", "bogus", 7], modules: ["cache"], dataDir: "D:\\GoldFlowServer", dataCapGb: 60 })}`);
  const env = { GF_DATA_DIR: base };
  assert.deepEqual(storageRoot({}, env), { dir: "D:\\GoldFlowServer", capBytes: 60 * GIB, roles: ["main", "bogus"] });
  assert.equal(storageRoot({ dataDir: "E:\\x", capGb: 500 }, env).capBytes, 100 * GIB);
  assert.equal(storageRoot({ dataDir: "E:\\x" }, env).dir, "E:\\x");
  assert.equal(storageRoot({}, { GF_DATA_DIR: join(base, "nothing") }).dir, null, "no config: no folder to keep data in");
});

test("room: refuses past the cap, and when the drive would be left under the 10 GB guard; unknown free space is not a refusal", () => {
  const cap = 100 * GIB;
  assert.deepEqual(room({ used: 50 * GIB, free: 200 * GIB, need: GIB, capBytes: cap }), { ok: true });
  assert.deepEqual(room({ used: 100 * GIB - 1, free: 200 * GIB, need: 2, capBytes: cap }), { ok: false, why: "cap" });
  assert.deepEqual(room({ used: GIB, free: 10 * GIB + 10, need: 10, capBytes: cap }), { ok: true }, "exactly the guard is still allowed");
  assert.deepEqual(room({ used: GIB, free: 10 * GIB + 5, need: 6, capBytes: cap }), { ok: false, why: "free" });
  assert.deepEqual(room({ used: GIB, free: null, need: 6, capBytes: cap }), { ok: true });
});

test("dirBytes counts what is there; safeRelPath refuses what Windows or a traversal would turn into another file", () => {
  const d = tmp();
  writeJsonAtomic(join(d, "a", "b.json"), { x: 1 });
  assert.equal(dirBytes(d), readFileSync(join(d, "a", "b.json")).length);
  assert.equal(readFileSync(join(d, "a", "b.json"))[0], 0x7b, "no BOM");
  assert.equal(dirBytes(join(d, "nothing")), 0);
  for (const ok of ["plants/p1/pod/1234.png", "plants/p1/mail/m1/ח.pdf", "plants/p1/a b/c.jpg"]) assert.equal(safeRelPath(ok), true, ok);
  for (const bad of ["", "/plants/p1/a", "plants/p1/../p2/a", "plants//a", "plants/p1/a\\b", "plants/p1/C:/x", "plants/p1/a?b", "plants/p1/a%2e", "plants/p1/con", "plants/p1/NUL.txt", "plants/p1/x.", "plants/p1/x ", "plants/p1/a\u0001b", "a".repeat(401)]) assert.equal(safeRelPath(bad), false, JSON.stringify(bad));
});
