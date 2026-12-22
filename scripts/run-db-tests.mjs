// Runs the PGlite DB test files one process each, in order (what `--test-concurrency=1` did), with three protections that the plain
// `node --test` call did not have (CI-FLAKES, 29.11.2026):
//   1. a hang fails fast and says which file: a file with no output for STALL_S, or running longer than FILE_S, is killed and reported
//      (a run on 29.11 sat 30 minutes in the job's timeout with no name of the file); each test also gets `--test-timeout`, so an awaited
//      promise that never settles fails that one test with its name instead of hanging the file;
//   2. an engine crash (V8 `jit_page.has_value()`, a signal, "Fatal error in") is not a test result: that one file is run once more.
//      A file that ran and reported a failing test is NEVER run again, and neither is a hang or a second crash;
//   3. nothing is skipped or filtered: every file given runs, the exit code is 1 when any file failed.
//   4. one migrated PGlite database is made first and every file loads it (_test/db/pglite-snapshot.mjs; GF_PGLITE_SNAPSHOT=off: none).
//   node scripts/run-db-tests.mjs <test files...>      (env GF_DB_STALL_S, GF_DB_FILE_S, GF_DB_TEST_MS override the limits)
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";

export const LIMITS = {
  stallS: Number(process.env.GF_DB_STALL_S) || 240,
  fileS: Number(process.env.GF_DB_FILE_S) || 600,
  testMs: Number(process.env.GF_DB_TEST_MS) || 180_000,
};

// the engine's or the C library's own abort text (V8 fatal error, glibc heap checks): the process died, no test decided anything
const CRASH_TEXT = /jit_page\.has_value\(\)|# Fatal error in|FATAL ERROR:|Fatal process out of memory|Segmentation fault|\bIllegal instruction\b|corrupted size vs\. prev_size|corrupted double-linked list|double free or corruption|free\(\): invalid|malloc\(\): (?:corrupted|invalid)|munmap_chunk\(\)/;
const CRASH_SIGNALS = new Set(["SIGSEGV", "SIGABRT", "SIGILL", "SIGBUS", "SIGTRAP", "SIGFPE"]);

/**
 * A test that ran and failed. When the child process dies, `node --test` reports only the FILE as failed ("✖ _test/db/x.test.ts",
 * 'test failed'): that line is not a test's verdict. Any other "✖ name" / "not ok" line is.
 */
function reportedTestFailure(output) {
  for (const raw of output.split("\n")) {
    const line = raw.replace(/^\d{4}-\S+Z /, "").trim();
    const m = /^✖ (.+)$/.exec(line) ?? /^not ok \d+ - (.+)$/.exec(line);
    if (!m || /^failing tests:?$/.test(m[1])) continue;
    if (/\.test\.\w+(?: \(\d[\d.]*ms\))?$/.test(m[1])) continue; // the file itself
    return true;
  }
  return false;
}

/**
 * Was this exit an engine / native crash rather than a result? Only a crash (signal, or the engine's own fatal text) with no failing test
 * reported by the runner. A normal exit with a failing test is a real failure, whatever else is in the output.
 * @param {{ code: number | null, signal: string | null, output: string, timedOut?: boolean }} r
 */
export function isEngineCrash({ code, signal, output, timedOut }) {
  if (timedOut || code === 0) return false;
  if (reportedTestFailure(output)) return false;
  return (signal != null && CRASH_SIGNALS.has(signal)) || CRASH_TEXT.test(output);
}

/**
 * One attempt at one file. `command` / `args` are injectable for the tests of this script.
 * @returns {Promise<{ code: number | null, signal: string | null, output: string, timedOut: false | "stall" | "file" }>}
 */
export function runOnce(file, { command = process.execPath, args, limits = LIMITS, write = (s) => process.stdout.write(s) } = {}) {
  const argv = args ?? ["--import", "./_test/db/register.mjs", "--test", "--test-force-exit", `--test-timeout=${limits.testMs}`, "--test-reporter=spec", file];
  return new Promise((resolve) => {
    const child = spawn(command, argv, { stdio: ["ignore", "pipe", "pipe"], env: process.env });
    let output = "";
    let timedOut = /** @type {false | "stall" | "file"} */ (false);
    let stall;
    const kill = (why) => {
      if (timedOut) return;
      timedOut = why;
      child.kill("SIGKILL");
    };
    const rearm = () => {
      clearTimeout(stall);
      stall = setTimeout(() => kill("stall"), limits.stallS * 1000);
    };
    const wall = setTimeout(() => kill("file"), limits.fileS * 1000);
    const take = (chunk) => {
      const s = chunk.toString("utf8");
      output += s;
      write(s);
      rearm();
    };
    child.stdout.on("data", take);
    child.stderr.on("data", take);
    rearm();
    child.on("close", (code, signal) => {
      clearTimeout(stall);
      clearTimeout(wall);
      resolve({ code, signal, output, timedOut });
    });
    child.on("error", (e) => {
      clearTimeout(stall);
      clearTimeout(wall);
      resolve({ code: 1, signal: null, output: `${output}\nspawn failed: ${e.message}`, timedOut });
    });
  });
}

/**
 * Runs the files in order. Returns the failures: [{ file, why }]. A crashed file is retried once (see isEngineCrash).
 * @param {string[]} files
 * @param {{ run?: typeof runOnce, log?: (s: string) => void, limits?: typeof LIMITS }} [o]
 */
export async function runAll(files, { run = runOnce, log = (s) => console.log(s), limits = LIMITS } = {}) {
  const failed = [];
  for (const file of files) {
    let r = await run(file, { limits });
    if (isEngineCrash(r)) {
      log(`::warning::${file}: the Node engine crashed (${r.signal ?? "fatal error"}), not a test result — running this file once more`);
      r = await run(file, { limits });
      if (r.code === 0) log(`${file}: passed on the second run after an engine crash`);
    }
    if (r.code === 0 && !r.timedOut) continue;
    const why = r.timedOut === "stall" ? `no output for ${limits.stallS} s (hung)` : r.timedOut === "file" ? `ran longer than ${limits.fileS} s (hung)` : r.signal ? `killed by ${r.signal}` : `exit code ${r.code}`;
    log(`::error::${file}: ${why}`);
    failed.push({ file, why });
  }
  log(failed.length ? `\n${failed.length} of ${files.length} test files failed:\n${failed.map((f) => `  ${f.file} — ${f.why}`).join("\n")}` : `\nall ${files.length} test files passed`);
  return failed;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const files = process.argv.slice(2).filter((a) => !a.startsWith("-"));
  if (!files.length) {
    console.error("usage: node scripts/run-db-tests.mjs <test files...>");
    process.exit(2);
  }
  // one migrated database for every file (_test/db/pglite-snapshot.mjs): ~2 s less per file. A failure here only costs the time
  if (process.env.GF_PGLITE_SNAPSHOT !== "off") {
    try {
      const { ensureSnapshot } = await import("../_test/db/pglite-snapshot.mjs");
      const t0 = Date.now();
      process.env.GF_PGLITE_SNAPSHOT = await ensureSnapshot();
      console.log(`[db-tests] migrated PGlite snapshot ready in ${Date.now() - t0} ms: ${process.env.GF_PGLITE_SNAPSHOT}`);
    } catch (e) {
      delete process.env.GF_PGLITE_SNAPSHOT;
      console.log(`::warning::no PGlite snapshot (${e instanceof Error ? e.message : String(e)}): every file migrates from scratch`);
    }
  }
  const failed = await runAll(files);
  process.exit(failed.length ? 1 : 0);
}
