// scripts/run-db-tests.mjs (CI-FLAKES, 29.11.2026): a hang fails fast and names the file; an engine crash reruns only that file once;
// a real failing test is never rerun or hidden. Real child processes stand in for `node --test`.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { isEngineCrash, runAll, runOnce } from "./run-db-tests.mjs";

const limits = { stallS: 1, fileS: 3, testMs: 1000 };
// a crashed engine is faked by its fatal text and exit code 134 (a real abort writes a core dump, slow and different per runner); the signal path is covered by isEngineCrash above
const crashLimits = { stallS: 20, fileS: 30, testMs: 1000 };
const dir = mkdtempSync(join(tmpdir(), "rdt-"));
test.after(() => rmSync(dir, { recursive: true, force: true }));

/** a fake "test file": the script is run by node with its own marker file counting the runs */
function fake(name, body) {
  const file = join(dir, `${name}.mjs`);
  const marks = join(dir, `${name}.runs`);
  writeFileSync(file, `import fs from "node:fs"; fs.appendFileSync(${JSON.stringify(marks)}, "x"); const runs = fs.readFileSync(${JSON.stringify(marks)}, "utf8").length;\n${body}`);
  return { file };
}
const run = (file, o) => runOnce(file, { ...o, args: [file], write: () => undefined });
const quiet = () => {
  const lines = [];
  return { lines, log: (s) => lines.push(s) };
};

test("isEngineCrash: a signal or the engine's own fatal text is a crash; a reported failing test, a hang and a clean exit are not", () => {
  assert.equal(isEngineCrash({ code: null, signal: "SIGABRT", output: "" }), true);
  assert.equal(isEngineCrash({ code: 134, signal: null, output: "# Fatal error in , line 0\n# Check failed: jit_page.has_value().\n" }), true);
  assert.equal(isEngineCrash({ code: 1, signal: null, output: "✖ a test (3ms)\n  AssertionError\nℹ fail 1\n" }), false, "a real failure");
  assert.equal(isEngineCrash({ code: 1, signal: null, output: "not ok 1 - a test\n" }), false);
  // a failing test whose message happens to quote the crash text is still a failing test
  assert.equal(isEngineCrash({ code: 1, signal: null, output: "✖ x\n  jit_page.has_value() in the message\nℹ fail 1\n" }), false);
  // 29.11 run on order-book.test.ts: glibc killed the test's process; node reported only the file as failed
  const glibc = "2026-11-29T23:13:57Z corrupted size vs. prev_size\n2026-11-29T23:14:05Z ✖ _test/db/order-book.test.ts (12577.641245ms)\nℹ tests 3\nℹ pass 2\nℹ fail 1\n✖ failing tests:\ntest at _test/db/order-book.test.ts:1:1\n✖ _test/db/order-book.test.ts (12577.641245ms)\n  'test failed'\n";
  assert.equal(isEngineCrash({ code: 1, signal: null, output: glibc }), true, "native crash with only the file reported");
  assert.equal(isEngineCrash({ code: 1, signal: null, output: `${glibc}✖ a real test (3ms)\n` }), false, "a test-level failure beside it is a real failure");
  assert.equal(isEngineCrash({ code: 1, signal: null, output: glibc.replace("corrupted size vs. prev_size\n", "") }), false, "file reported failed with no native sign: not a crash");
  assert.equal(isEngineCrash({ code: null, signal: "SIGKILL", output: "", timedOut: "stall" }), false, "a hang we killed");
  assert.equal(isEngineCrash({ code: 0, signal: null, output: "" }), false);
  assert.equal(isEngineCrash({ code: 1, signal: null, output: "plain error, no marks" }), false);
});

test("a hung file is killed after the stall limit, named, and not run again", async () => {
  const f = fake("hang", `console.log("started"); setInterval(() => {}, 1000);`);
  const t0 = Date.now();
  const q = quiet();
  const failed = await runAll([f.file], { run, limits, log: q.log });
  assert.ok(Date.now() - t0 < 2900, "failed by the stall limit (1 s), long before the file limit");
  assert.equal(failed.length, 1);
  assert.match(failed[0].why, /no output for 1 s \(hung\)/);
  assert.equal(readFileSync(join(dir, "hang.runs"), "utf8"), "x", "a hang is not retried");
  assert.ok(q.lines.some((l) => l.includes(f.file) && l.includes("hung")), "the file is named");
});

test("a file that keeps printing but never ends is stopped by the file limit", async () => {
  const f = fake("busy", `setInterval(() => console.log("tick"), 100);`);
  const failed = await runAll([f.file], { run, limits: { ...limits, stallS: 5, fileS: 1 }, log: () => undefined });
  assert.match(failed[0].why, /ran longer than 1 s/);
});

test("an engine crash reruns that file once; passing the second time is a pass, and only that file ran twice", async () => {
  const crash = fake("crash", `if (runs === 1) { console.error("# Fatal error in , line 0\\n# Check failed: jit_page.has_value()."); process.exit(134); } console.log("ok");`);
  const fine = fake("fine", `console.log("ok");`);
  const q = quiet();
  const failed = await runAll([fine.file, crash.file], { run, limits: crashLimits, log: q.log });
  assert.deepEqual(failed, []);
  assert.equal(readFileSync(join(dir, "crash.runs"), "utf8"), "xx", "the crashed file ran twice");
  assert.equal(readFileSync(join(dir, "fine.runs"), "utf8"), "x", "the others ran once");
  assert.ok(q.lines.some((l) => /engine crashed/.test(l)));
});

test("a crash twice fails the run (one retry only)", async () => {
  const f = fake("crash2", `console.error("# Fatal error: jit_page.has_value()"); process.exit(134);`);
  const failed = await runAll([f.file], { run, limits: crashLimits, log: () => undefined });
  assert.equal(failed.length, 1);
  assert.equal(readFileSync(join(dir, "crash2.runs"), "utf8"), "xx");
});

test("a real failing test is never retried and never hidden, and the files after it still run", async () => {
  const bad = fake("bad", `console.log("✖ the test (2ms)\\n  AssertionError: no\\nℹ fail 1"); process.exit(1);`);
  const next = fake("next", `console.log("ok");`);
  const failed = await runAll([bad.file, next.file], { run, limits, log: () => undefined });
  assert.deepEqual(failed.map((x) => x.file), [bad.file]);
  assert.equal(readFileSync(join(dir, "bad.runs"), "utf8"), "x", "one run only");
  assert.equal(readFileSync(join(dir, "next.runs"), "utf8"), "x");
});

test("a failing test that prints the crash text and exits 1 is still a failure, not retried", async () => {
  const f = fake("quote", `console.log("✖ the test\\n  mentions jit_page.has_value()\\nℹ fail 1"); process.exit(1);`);
  const failed = await runAll([f.file], { run, limits, log: () => undefined });
  assert.equal(failed.length, 1);
  assert.equal(readFileSync(join(dir, "quote.runs"), "utf8"), "x");
});
