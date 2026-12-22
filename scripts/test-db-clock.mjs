// CI guard against clock time bombs in the DB tests (1.12.2026: three files went red between 00:00 and 02:00 Israel time, one after 23:00).
// Runs the date-sensitive DB test files (those that read today's Israel date or hour) under TZ=UTC with the JavaScript clock
// (Date.now / new Date) moved to a fixed Israel time of today, once per time. Default: 00:30 (the UTC date lags a day behind
// Israel's) and 23:30 (less than an hour of the day left). Nothing is skipped or loosened; a file that fails at one of the times fails the run.
//   node scripts/test-db-clock.mjs [HH:MM ...]
import { readdirSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { israelInstantIso } from "./test-db-clock-lib.mjs";

export const SENSITIVE = /israelYmd|minuteInIsrael|addDaysYmd|israelInstant|pinPlanClock/;

export function sensitiveFiles(dir = "_test/db") {
  return readdirSync(dir, { recursive: true })
    .map(String)
    .filter((f) => f.endsWith(".test.ts"))
    .map((f) => `${dir}/${f}`)
    .filter((f) => SENSITIVE.test(readFileSync(f, "utf8")))
    .sort();
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const times = process.argv.slice(2).length ? process.argv.slice(2) : ["00:30", "23:30"];
  const files = sensitiveFiles();
  let failed = false;
  for (const t of times) {
    const now = israelInstantIso(t);
    console.log(`\n[test-db-clock] ${files.length} files, TZ=UTC, JavaScript clock ${t} Israel time (${now})`);
    const r = spawnSync(process.execPath, ["scripts/run-db-tests.mjs", ...files], {
      stdio: "inherit",
      env: { ...process.env, TZ: "UTC", GF_FAKE_NOW: now, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import ./_test/db/fake-clock.mjs`.trim() },
    });
    if (r.status !== 0) {
      failed = true;
      console.error(`::error::[test-db-clock] failed at ${t} Israel time`);
    }
  }
  process.exit(failed ? 1 : 0);
}
