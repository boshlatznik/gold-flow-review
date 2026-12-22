import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { PHASE_B, scanMailFileAccess } from "./check-mail-files-access.mjs";

function repo(files) {
  const dir = mkdtempSync(join(tmpdir(), "mailfiles-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}

test("a reader that decodes mail_files.data itself is a violation; the adapter, an unrelated base64 and a marked line are not", () => {
  const dir = repo({
    "src/lib/mes/files/mail-file-store.server.ts": 'const x = "mail_files"; Buffer.from(data, "base64");',
    "src/lib/mes/api/a.ts": 'const q = "select data from mail_files";\nconst b = Buffer.from(row.data, "base64");',
    "src/lib/mes/api/b.ts": 'const q = "select name from mail_files";\n// mail-files-guard: allow — an upload\nconst b = Buffer.from(data.data, "base64");',
    "src/lib/mes/api/c.ts": 'const b = Buffer.from(row.data, "base64"); // nothing to do with mail tables',
    "src/lib/mes/api/d.ts": 'const q = "insert into mail_files (id) values (1)";',
  });
  try {
    const { violations, allowed } = scanMailFileAccess(dir);
    assert.deepEqual(violations.map((v) => `${v.file}:${v.line}`).sort(), ["src/lib/mes/api/a.ts:2", "src/lib/mes/api/d.ts:1"]);
    assert.deepEqual(allowed.map((a) => a.file), ["src/lib/mes/api/b.ts"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the phase-B list is empty: the intake file is held to the same rule as every other file", () => {
  assert.deepEqual(PHASE_B, []);
  const dir = repo({ "src/lib/mes/mail/gmail.server.ts": 'const q = "insert into mail_files (id) values (1)";\nBuffer.from(f.data, "base64");' });
  try {
    const { violations, allowed } = scanMailFileAccess(dir);
    assert.equal(violations.length, 2, "an unmarked insert and an unmarked decode in the intake file are violations");
    assert.deepEqual(allowed, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the repository itself is clean with an empty allowlist: only marked lines are allowed (npm test enforces the guard)", () => {
  const { violations, allowed } = scanMailFileAccess(".");
  assert.deepEqual(violations, [], violations.map((v) => `${v.file}:${v.line}`).join(", "));
  for (const a of allowed) assert.ok(a.why === "marked" || PHASE_B.includes(a.file), `${a.file}:${a.line}`);
});
