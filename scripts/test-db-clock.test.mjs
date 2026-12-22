import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { israelInstantIso } from "./test-db-clock-lib.mjs";
import { sensitiveFiles } from "./test-db-clock.mjs";

test("Israel wall-clock time to an instant, winter and summer", () => {
  assert.equal(israelInstantIso("00:30", new Date("2026-12-01T10:00:00Z")), "2026-11-30T22:30:00.000Z");
  assert.equal(israelInstantIso("23:30", new Date("2026-12-01T10:00:00Z")), "2026-12-01T21:30:00.000Z");
  assert.equal(israelInstantIso("10:00", new Date("2026-07-01T10:00:00Z")), "2026-07-01T07:00:00.000Z");
  // the real instant is past 22:00 UTC: Israel is already on the next day
  assert.equal(israelInstantIso("00:30", new Date("2026-12-01T22:13:00Z")), "2026-12-01T22:30:00.000Z");
  assert.throws(() => israelInstantIso("25:00"));
});

test("the preload starts the JavaScript clock at the given instant and lets it run on; without the variable nothing changes", () => {
  const code = "console.log(new Date().toISOString().slice(0,16), Date.now() - new Date().getTime() < 50, new Date(0).toISOString())";
  const run = (env) => spawnSync(process.execPath, ["--import", "./_test/db/fake-clock.mjs", "-e", code], { env: { ...process.env, GF_FAKE_NOW: "", ...env }, encoding: "utf8" }).stdout.trim();
  assert.equal(run({ GF_FAKE_NOW: "2026-12-01T00:30:00+02:00" }), "2026-11-30T22:30 true 1970-01-01T00:00:00.000Z");
  assert.notEqual(run({}).slice(0, 10), "2026-11-30");
});

test("the guard picks the date-sensitive DB files, including the ones that were red", () => {
  const files = sensitiveFiles();
  for (const f of ["logix-reserve", "purchase-orders", "purchase-hash", "logix-reports", "day-plan"]) assert.ok(files.includes(`_test/db/${f}.test.ts`), f);
});
