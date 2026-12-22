// CI round 2 (CTO 1.12): one migrated PGlite per DB test run, loaded by every file — and only while it matches the migrations exactly.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { ensureSnapshot, migrate, migrationsKey, validSnapshot } from "../_test/db/pglite-snapshot.mjs";

function fakeRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gf-snap-"));
  fs.mkdirSync(path.join(root, "migrations"));
  fs.writeFileSync(path.join(root, "migrations", "0001_a.sql"), "create table a (id int primary key, n text);");
  fs.writeFileSync(path.join(root, "migrations", "0002_b.sql"), "insert into a values (1, 'one');");
  return root;
}

test("the key changes with any migration's name or bytes, so a stale snapshot is never loaded", () => {
  const root = fakeRoot();
  const k1 = migrationsKey(root);
  assert.equal(migrationsKey(root), k1, "stable");
  fs.appendFileSync(path.join(root, "migrations", "0002_b.sql"), "\n-- changed");
  const k2 = migrationsKey(root);
  assert.notEqual(k2, k1, "a changed migration");
  fs.writeFileSync(path.join(root, "migrations", "0003_c.sql"), "select 1;");
  assert.notEqual(migrationsKey(root), k2, "a new migration");
});

test("a snapshot is used only when it is on, present and made from these migrations", async () => {
  const root = fakeRoot();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gf-snapdir-"));
  const file = await ensureSnapshot({ root, dir });
  assert.equal(validSnapshot({ GF_PGLITE_SNAPSHOT: file }, root), file);
  assert.equal(validSnapshot({ GF_PGLITE_SNAPSHOT: "off" }, root), null, "off");
  assert.equal(validSnapshot({}, root), null, "not set: a direct run migrates from scratch");
  assert.equal(validSnapshot({ GF_PGLITE_SNAPSHOT: path.join(dir, "missing.tar") }, root), null, "missing");
  fs.writeFileSync(path.join(root, "migrations", "0003_c.sql"), "alter table a add column x int;");
  assert.equal(validSnapshot({ GF_PGLITE_SNAPSHOT: file }, root), null, "migrations changed after it was made");
});

test("loading the snapshot gives the same database as migrating from scratch", async () => {
  const root = fakeRoot();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gf-snapdir-"));
  const file = await ensureSnapshot({ root, dir });
  const { PGlite } = await import("@electric-sql/pglite");
  const fresh = new PGlite();
  await migrate(fresh, root);
  const loaded = new PGlite({ loadDataDir: new Blob([fs.readFileSync(file)]) });
  await loaded.waitReady;
  const q = "select id, n from a order by id";
  assert.deepEqual((await loaded.query(q)).rows, (await fresh.query(q)).rows);
  assert.deepEqual((await loaded.query(q)).rows, [{ id: 1, n: "one" }]);
  await fresh.close();
  await loaded.close();
});
