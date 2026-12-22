// One GitHub issue per failing workflow (audit 10.12 #13): backup.yml and restore.yml open it on failure and close it on the next green run.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { alertPlan, LABELS } from "./workflow-alert.mjs";

const T = "workflow failed: Nightly backup";

test("open: a new issue with ops-alert + workflow-alert; an open one with the same title gets a comment, not a second issue", () => {
  assert.deepEqual(alertPlan("open", T, "b", []), { create: { title: T, body: "b", labels: ["ops-alert", "workflow-alert"] } });
  assert.deepEqual(LABELS, ["ops-alert", "workflow-alert"]);
  assert.deepEqual(alertPlan("open", T, "b", [{ number: 7, title: T }, { number: 8, title: "other" }]), { comment: { number: 7, body: "b" } });
  assert.deepEqual(alertPlan("open", T, "b", [{ number: 9, title: T, pull_request: {} }]).create?.title, T, "a PR is not the issue");
});

test("close: the open issue with that title is commented on and closed; none open = nothing", () => {
  assert.deepEqual(alertPlan("close", T, "green", [{ number: 7, title: T }]), { comment: { number: 7, body: "green" }, close: 7 });
  assert.deepEqual(alertPlan("close", T, "green", [{ number: 8, title: "other" }]), {});
  assert.throws(() => alertPlan("delete", T, "", []), /open or close/);
  assert.throws(() => alertPlan("open", " ", "", []), /title/);
});

for (const [file, title] of [
  [".github/workflows/backup.yml", "workflow failed: Nightly backup"],
  [".github/workflows/restore.yml", "workflow failed: Restore backup"],
]) {
  test(`${file}: on failure the alert opens, on success it closes; the token may write issues; the code is checked out first`, () => {
    const wf = readFileSync(file, "utf8");
    assert.match(wf, /\n  issues: write\n/);
    const alert = wf.slice(wf.indexOf("- name: Alert on failure"), wf.indexOf("- name: Clear the alert"));
    const clear = wf.slice(wf.indexOf("- name: Clear the alert"));
    assert.match(alert, /if: failure\(\)/);
    assert.ok(alert.includes(`node scripts/workflow-alert.mjs open "${title}"`));
    assert.match(clear, /if: success\(\)/);
    assert.ok(clear.includes(`node scripts/workflow-alert.mjs close "${title}"`));
    const steps = wf.slice(wf.indexOf("    steps:"));
    assert.ok(steps.indexOf("actions/checkout") < steps.indexOf("Secrets are set") || steps.indexOf("Secrets are set") < 0, "checkout before the secrets check");
    assert.ok(steps.indexOf("actions/checkout") < steps.indexOf("- name: Which backup") || steps.indexOf("- name: Which backup") < 0, "checkout before the inputs check");
  });
}
