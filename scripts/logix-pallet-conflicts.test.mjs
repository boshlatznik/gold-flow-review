import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const script = fileURLToPath(new URL("./logix-pallet-conflicts.mjs", import.meta.url));
function check(snapshot) {
  return spawnSync(process.execPath, [script], { input: JSON.stringify(snapshot), encoding: "utf8" });
}

test("reports all distinct explicit owners without choosing one", () => {
  const run = check([
    { orderId: "A", parts: [{ part: 1, woIds: ["x", "x"] }, { part: 2, woIds: ["x"] }] },
    { orderId: "B", parts: [{ part: 1, woIds: ["x", "y"] }] },
  ]);
  assert.equal(run.status, 1);
  assert.deepEqual(JSON.parse(run.stdout).duplicateClaims, [
    { woId: "x", claims: [{ orderId: "A", part: 1 }, { orderId: "A", part: 2 }, { orderId: "B", part: 1 }] },
  ]);
});

test("does not infer ownership from an empty primary part or count repeated identical claims", () => {
  const run = check([{ orderId: "A", parts: [{ part: 1, woIds: [] }, { part: 2, woIds: ["x", "x"] }] }]);
  assert.equal(run.status, 0);
  assert.deepEqual(JSON.parse(run.stdout), { duplicateClaims: [] });
});

test("rejects an incomplete snapshot without emitting a clean report", () => {
  for (const input of [null, [{ orderId: "A" }], [{ orderId: "A", parts: [{ part: 2, woIds: [null] }] }]]) {
    const run = check(input);
    assert.equal(run.status, 2);
    assert.equal(run.stdout, "");
  }
});

test("conflict report is stable across snapshot ordering", () => {
  const jobs = [
    { orderId: "B", parts: [{ part: 2, woIds: ["z", "a"] }, { part: 1, woIds: ["z"] }] },
    { orderId: "A", parts: [{ part: 3, woIds: ["a", "z"] }] },
  ];
  const first = check(jobs);
  const reversed = check([...jobs].reverse());
  assert.equal(first.status, 1);
  assert.equal(reversed.status, 1);
  assert.equal(first.stdout, reversed.stdout);
  assert.deepEqual(JSON.parse(first.stdout).duplicateClaims, [
    { woId: "a", claims: [{ orderId: "A", part: 3 }, { orderId: "B", part: 2 }] },
    { woId: "z", claims: [{ orderId: "A", part: 3 }, { orderId: "B", part: 1 }, { orderId: "B", part: 2 }] },
  ]);
});


test("rejects padded identifiers and malformed nested claims rather than reporting no conflicts", () => {
  const invalid = [
    [{ orderId: " A", parts: [{ part: 1, woIds: ["x"] }] }],
    [{ orderId: "A ", parts: [{ part: 1, woIds: ["x"] }] }],
    [{ orderId: "A", parts: [{ part: 1, woIds: [" x"] }] }],
    [{ orderId: "A", parts: [{ part: 1, woIds: ["x "] }] }],
    [{ orderId: "A", parts: [null] }],
    [{ orderId: "A", parts: [{ part: 0, woIds: ["x"] }] }],
    [{ orderId: "A", parts: [{ part: 1, woIds: null }] }],
  ];
  for (const snapshot of invalid) {
    const run = check(snapshot);
    assert.equal(run.status, 2, JSON.stringify(snapshot));
    assert.equal(run.stdout, "", JSON.stringify(snapshot));
  }
});

test("does not flag repeated identical claims across separate snapshot rows", () => {
  const run = check([
    { orderId: "A", parts: [{ part: 1, woIds: ["x"] }] },
    { orderId: "A", parts: [{ part: 1, woIds: ["x"] }] },
    { orderId: "B", parts: [{ part: 1, woIds: ["y"] }] },
  ]);
  assert.equal(run.status, 0);
  assert.deepEqual(JSON.parse(run.stdout), { duplicateClaims: [] });
});

test("rejects non-integer part numbers and non-array WO collections", () => {
  for (const part of ["1", 1.5, -1, null]) {
    const run = check([{ orderId: "A", parts: [{ part, woIds: ["x"] }] }]);
    assert.equal(run.status, 2, JSON.stringify(part));
    assert.equal(run.stdout, "");
  }
  const run = check([{ orderId: "A", parts: [{ part: 1, woIds: "x" }] }]);
  assert.equal(run.status, 2);
  assert.equal(run.stdout, "");
});
