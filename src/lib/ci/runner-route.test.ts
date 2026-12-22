import assert from "node:assert/strict";
import { test } from "node:test";
import { decideRoute, liveRunners, readRunsOn, RUNS_ON_GITHUB, RUNS_ON_SELF, type RunnerServer } from "./runner-route.ts";

const now = new Date("2026-12-14T10:00:00Z");
const ago = (min: number) => new Date(now.getTime() - min * 60_000).toISOString();
const srv = (o: Partial<RunnerServer>): RunnerServer => ({ computer: "GOLD", revoked: false, lastHelloAt: ago(5), ciState: "running", ...o });

test("a live runner: hello in the last 35 minutes, ci-runner running, not revoked", () => {
  assert.deepEqual(liveRunners([srv({})], now), ["GOLD"]);
  assert.deepEqual(liveRunners([srv({ lastHelloAt: ago(36) })], now), [], "silent");
  assert.deepEqual(liveRunners([srv({ ciState: "stopped" })], now), [], "stopped");
  assert.deepEqual(liveRunners([srv({ ciState: "failed" })], now), [], "one runner down counts as not live");
  assert.deepEqual(liveRunners([srv({ revoked: true })], now), [], "revoked");
  assert.deepEqual(liveRunners([srv({ ciState: null })], now), [], "no role");
  assert.deepEqual(liveRunners([srv({ lastHelloAt: null })], now), [], "never");
});

test("the variable as GitHub returns it", () => {
  assert.equal(readRunsOn(null), "unset");
  assert.equal(readRunsOn('["self-hosted", "gold-ci"]'), "self");
  assert.equal(readRunsOn(RUNS_ON_GITHUB), "github");
  assert.equal(readRunsOn("ubuntu-latest"), "github");
  assert.equal(readRunsOn('"ubuntu-24.04"'), "other");
});

test("runner up: the jobs move to it and the incident closes; already there: nothing to write", () => {
  assert.deepEqual(decideRoute(null, ["GOLD"]), { set: RUNS_ON_SELF, to: "self", alert: null, resolve: true });
  assert.deepEqual(decideRoute(RUNS_ON_GITHUB, ["GOLD"]), { set: RUNS_ON_SELF, to: "self", alert: null, resolve: true });
  assert.deepEqual(decideRoute(RUNS_ON_SELF, ["GOLD"]), { set: null, to: null, alert: null, resolve: true });
});

test("runner down while the jobs point at it: back to GitHub and an alert; already on GitHub: nothing", () => {
  assert.deepEqual(decideRoute(RUNS_ON_SELF, []), { set: RUNS_ON_GITHUB, to: "github", alert: "down", resolve: false });
  assert.deepEqual(decideRoute(RUNS_ON_GITHUB, []), { set: null, to: null, alert: null, resolve: false });
  assert.deepEqual(decideRoute(null, []), { set: null, to: null, alert: null, resolve: false });
});

test("a value written by hand is left alone (a manual lock), up or down", () => {
  for (const live of [[], ["GOLD"]]) assert.deepEqual(decideRoute('"ubuntu-24.04"', live), { set: null, to: null, alert: null, resolve: false });
});
