// Logs (docs/specs/gold-flow-server.md §6): one line per event, UTF-8 without a BOM, one file per day per source, a roll at 20 MB,
// 14 days kept, 500 MB at most, and every line redacted. Small limits here stand in for the real ones.
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createLogger, formatLine, LIMITS, localStamp, prune } from "../app/src/log.mjs";

const fresh = () => mkdtempSync(join(tmpdir(), "gf-log-"));
const at = (s) => () => new Date(s);

test("the real limits are the spec's: 20 MB a file, 14 days, 500 MB in all", () => {
  assert.deepEqual(LIMITS, { fileBytes: 20 * 1024 * 1024, keepDays: 14, totalBytes: 500 * 1024 * 1024 });
});

test("a line is: local time with offset, level, source, code, message; one line even when the message has new lines", () => {
  const d = new Date("2026-12-01T08:00:00.123Z");
  assert.match(localStamp(d), /^2026-12-01T\d{2}:00:00\.123[+-]\d{2}:\d{2}$/);
  const line = formatLine(d, "INFO", "whatsapp", "WA_CONNECTED", "מחובר ל־WhatsApp\nשורה שנייה");
  assert.match(line, /^\S+ INFO {2}whatsapp {2}WA_CONNECTED {2}מחובר ל־WhatsApp ⏎ שורה שנייה\n$/);
  assert.equal(line.split("\n").length, 2);
});

test("the file is UTF-8 without a BOM, named <source>-<day>.log, and a secret never reaches it", () => {
  const dir = fresh();
  const log = createLogger({ dir, source: "core", now: at("2026-12-01T10:00:00+02:00") });
  log.info("PAIRED", "token gfs_A1b2C3d4E5f6G7h8 and שלום");
  const [name] = readdirSync(dir);
  assert.match(name, /^core-2026-12-0[01]\.log$/);
  const bytes = readFileSync(join(dir, name));
  assert.notDeepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  const text = bytes.toString("utf8");
  assert.ok(!text.includes("A1b2C3d4"), text);
  assert.match(text, /gfs_\[redacted\] and שלום/);
});

test("a file rolls over at the size limit, and a restart continues in the last part of the day", () => {
  const dir = fresh();
  const limits = { fileBytes: 300, keepDays: 14, totalBytes: 1_000_000 };
  const now = at("2026-12-01T12:00:00");
  const log = createLogger({ dir, source: "core", now, limits });
  for (let i = 0; i < 10; i++) log.info("LINE", `line ${i} ${"x".repeat(60)}`);
  const files = readdirSync(dir).sort();
  assert.ok(files.length >= 3, files.join(","));
  for (const f of files) assert.ok(statSync(join(dir, f)).size <= 300, `${f} is over the limit`);
  assert.ok(files.includes("core-2026-12-01.log") && files.includes("core-2026-12-01.1.log"));
  const last = files.filter((f) => /\.\d+\.log$/.test(f)).sort((a, b) => Number(a.split(".")[1]) - Number(b.split(".")[1])).at(-1);
  const before = statSync(join(dir, last)).size;
  const again = createLogger({ dir, source: "core", now, limits });
  const line = again.info("AFTER", "restart");
  if (before + Buffer.byteLength(line) <= 300) assert.ok(again.file().endsWith(last), `continues in ${last}, not ${again.file()}`);
  else assert.equal(readdirSync(dir).length, files.length + 1, "rolls to the next part");
  assert.match(readFileSync(again.file(), "utf8"), /AFTER/);
});

test("prune keeps 14 days, then removes the oldest down to the total cap, and never touches a file that is not ours", () => {
  const dir = fresh();
  const w = (name, size) => writeFileSync(join(dir, name), "x".repeat(size));
  w("core-2026-11-01.log", 10); // 30 days old
  w("core-2026-11-17.log", 10); // exactly 14 days: gone
  w("core-2026-11-18.log", 100);
  w("whatsapp-2026-11-20.log", 100);
  w("core-2026-11-30.log", 100);
  w("core-2026-12-01.log", 100);
  w("core-2026-12-01.1.log", 100);
  w("notes.txt", 10_000);
  w("hash-sync-2026-01-01.txt", 10);
  const removed = prune(dir, new Date("2026-12-01T12:00:00"), { fileBytes: 1000, keepDays: 14, totalBytes: 350 });
  assert.deepEqual(removed.sort(), ["core-2026-11-01.log", "core-2026-11-17.log", "core-2026-11-18.log", "whatsapp-2026-11-20.log"].sort());
  assert.deepEqual(readdirSync(dir).sort(), ["core-2026-11-30.log", "core-2026-12-01.1.log", "core-2026-12-01.log", "hash-sync-2026-01-01.txt", "notes.txt"]);
});

test("a source name is a plain word (it becomes a file name)", () => {
  assert.throws(() => createLogger({ dir: fresh(), source: "../x" }), /lower-case/);
});
