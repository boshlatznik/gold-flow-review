import assert from "node:assert/strict";
import { test } from "node:test";
import { punchOnly, type PunchOnlyWho } from "./punch-only.ts";

const clockWorker: PunchOnlyWho = { role: "operator", roles: [], machines: [], grants: [], salesAgent: false, partnerId: "", trial: null, clockPunch: true };

test("a GOLD FLOW clock worker with no site use is punch-only (goes straight to the phone registration)", () => {
  assert.equal(punchOnly(clockWorker), true);
  assert.equal(punchOnly({ role: "operator", machines: [], clockPunch: true }), true);
});

test("anyone who uses the site signs in first", () => {
  assert.equal(punchOnly({ ...clockWorker, machines: [{ id: "m1" }] }), false, "has a machine");
  assert.equal(punchOnly({ ...clockWorker, role: "manager", roles: ["admin"] }), false, "a manager");
  assert.equal(punchOnly({ ...clockWorker, grants: ["purchasing.receive"] }), false, "a module grant");
  assert.equal(punchOnly({ ...clockWorker, salesAgent: true }), false, "a sales agent");
  assert.equal(punchOnly({ ...clockWorker, partnerId: "sup-1" }), false, "a supplier's user");
  assert.equal(punchOnly({ ...clockWorker, trial: { locksAt: "x" } }), false, "a trial buyer");
  assert.equal(punchOnly({ ...clockWorker, clockPunch: false }), false, "punches on Lumen, not GOLD FLOW");
});

test("the training center gives the same people the punch-only guide (rules/learn keeps its own copy of the rule: the core may not import a module)", async () => {
  const { audiencesOf } = await import("@/lib/mes/rules/learn");
  const cases: PunchOnlyWho[] = [
    clockWorker,
    { ...clockWorker, machines: [{ centerId: "die" }] },
    { ...clockWorker, salesAgent: true },
    { ...clockWorker, grants: ["purchasing.receive"] },
    { ...clockWorker, roles: ["admin"] },
    { ...clockWorker, partnerId: "p1" },
    { ...clockWorker, trial: { until: "x" } },
    { ...clockWorker, clockPunch: false },
  ];
  for (const w of cases) assert.equal(audiencesOf(w as never)[0] === "punch", punchOnly(w), JSON.stringify(w));
});
