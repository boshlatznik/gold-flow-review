// הגיבוי הלילי של הקבצים: כל תיקייה בכל מפעל, ומניפסט שבודק שלא נשמט כלום (plants/*/pod/ ו־plants/*/mail/ בפרט).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { backupAll } from "./blob-backup-core.mjs";

const files = {
  "plants/p1/mail/m1/a.pdf": "mail a",
  "plants/p1/mail/m2/b.png": "mail b",
  "plants/p1/pod/d1/u1": "pod 1",
  "plants/p2/pod/d9/u2": "pod 2",
  "plants/p1/materials/x.png": "material",
  "plants/p1/die-layouts/l.svg": "<svg/>",
  "plants/p1/driver/x/y.jpg": "driver",
  "other/root.txt": "root",
};
function io(pageSize) {
  const names = Object.keys(files);
  const written = new Map();
  return {
    written,
    list: async (cursor) => {
      const from = Number(cursor ?? 0);
      const blobs = names.slice(from, from + pageSize).map((pathname) => ({ pathname }));
      return { blobs, hasMore: from + pageSize < names.length, cursor: String(from + pageSize) };
    },
    read: async (pathname) => Buffer.from(files[pathname]),
    write: (pathname, body) => written.set(pathname, body.toString()),
  };
}

test("every file of every folder and plant is written, across pages, and the manifest says so", async () => {
  const t = io(3);
  const r = await backupAll(t);
  assert.equal(r.count, Object.keys(files).length);
  assert.deepEqual([...t.written.keys()].sort(), Object.keys(files).sort());
  assert.deepEqual(r.manifest.map((m) => m.pathname).sort(), Object.keys(files).sort());
  assert.deepEqual(r.prefixes, { mail: 2, pod: 2, materials: 1, "die-layouts": 1, driver: 1, other: 1 });
  assert.ok(r.prefixes.pod >= 1 && r.prefixes.mail >= 1, "pod and mail are in the backup");
  assert.equal(r.manifest.find((m) => m.pathname === "plants/p1/pod/d1/u1").size, 5);
  assert.match(r.manifest[0].sha256, /^[0-9a-f]{64}$/);
});

test("a read that fails stops the backup (no silent gap); a listing that repeats a name is refused", async () => {
  const t = io(5);
  t.read = async (pathname) => { if (pathname.includes("/pod/")) throw new Error("could not read"); return Buffer.from("x"); };
  await assert.rejects(backupAll(t), /could not read/);
  const dup = io(8);
  const base = dup.list;
  dup.list = async (c) => { const p = await base(c); return { ...p, blobs: [...p.blobs, p.blobs[0]] }; };
  await assert.rejects(backupAll(dup), /backup mismatch/);
});

test("the script lists everything: no prefix filter in the listing, the core is copied by the workflow, and the manifest is written", () => {
  const script = readFileSync("scripts/backup/blob-backup.mjs", "utf8");
  assert.doesNotMatch(script, /prefix\s*:/, "list() is called without a prefix: every folder is included");
  assert.match(script, /MANIFEST\.json/);
  assert.match(readFileSync(".github/workflows/backup.yml", "utf8"), /blob-backup\.mjs scripts\/backup\/blob-backup-core\.mjs/);
});
