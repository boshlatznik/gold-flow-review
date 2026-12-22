import { test } from "node:test";
import assert from "node:assert/strict";
import { IDLE_EXIT_MS, IDLE_WARN_MS, idleStage } from "./idle.ts";

test("the hours page asks before it leaves: quiet, then the question with a countdown, then out", () => {
  const t0 = 1_000_000;
  assert.deepEqual(idleStage(t0, t0 + IDLE_WARN_MS - 1), { stage: "active" });
  assert.deepEqual(idleStage(t0, t0 + IDLE_WARN_MS), { stage: "warn", secondsLeft: 60 });
  assert.deepEqual(idleStage(t0, t0 + IDLE_EXIT_MS - 500), { stage: "warn", secondsLeft: 1 });
  assert.deepEqual(idleStage(t0, t0 + IDLE_EXIT_MS), { stage: "exit" });
});

test("the question comes before the 5 minutes the owner sees, and gives a full minute to answer", () => {
  assert.ok(IDLE_WARN_MS < IDLE_EXIT_MS);
  assert.ok(IDLE_EXIT_MS <= 5 * 60_000);
  assert.ok(IDLE_EXIT_MS - IDLE_WARN_MS >= 60_000);
});

test("a clock that went back does not count as quiet time", () => {
  assert.deepEqual(idleStage(2_000_000, 1_000_000), { stage: "active" });
});
