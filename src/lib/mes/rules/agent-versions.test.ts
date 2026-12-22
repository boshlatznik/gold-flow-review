import assert from "node:assert/strict";
import { test } from "node:test";
import { compareVersions, judgeVersions, versionCounts, versionState, type AgentVersionRow } from "./agent-versions.ts";

const now = new Date("2026-12-02T08:00:00Z");
const ago = (h: number) => new Date(now.getTime() - h * 3600_000).toISOString();
const row = (o: Partial<AgentVersionRow>): AgentVersionRow => ({ kind: "print", computer: "PC", version: "1.6.1", latest: "1.6.1", seenAt: ago(0.1), ...o });

test("compareVersions: numbers, not text", () => {
  assert.equal(compareVersions("1.6.1", "1.6.1"), 0);
  assert.equal(compareVersions("1.9.0", "1.15.0"), -1);
  assert.equal(compareVersions("2026.11.25.3", "2026.11.25.10"), -1);
  assert.equal(compareVersions("1.2", "1.2.0"), 0);
  assert.equal(compareVersions("1.7", "1.6.9"), 1);
});

test("state: behind is red, ahead / fresh unknown are amber, unknown over a day (or never seen) is red", () => {
  assert.equal(versionState(row({}), now), "current");
  assert.equal(versionState(row({ version: "1.5.0" }), now), "behind");
  assert.equal(versionState(row({ version: "1.7.0" }), now), "ahead");
  assert.equal(versionState(row({ version: "", seenAt: ago(2) }), now), "unknown");
  assert.equal(versionState(row({ version: "", seenAt: ago(25) }), now), "unknownLong");
  assert.equal(versionState(row({ version: "", seenAt: null }), now), "unknownLong");
  const v = judgeVersions([row({ computer: "A" }), row({ computer: "B", version: "1.0.0" }), row({ computer: "C", version: "", seenAt: ago(2) })], now);
  assert.deepEqual(v.map((x) => [x.computer, x.level]), [["B", "bad"], ["C", "warn"], ["A", "ok"]], "red first");
});

test("counts feed the hosts tile", () => {
  const v = judgeVersions([row({ version: "1.0.0" }), row({ version: "" , seenAt: null }), row({})], now);
  assert.deepEqual(versionCounts(v), { behind: 1, unknownLong: 1 });
});
