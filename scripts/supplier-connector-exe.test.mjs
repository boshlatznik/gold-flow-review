// Suppliers' PCs run GoldFlowConnector.exe itself (no self-update): a new connector version reaches them only through a new exe in
// public/supplier-connector. supplier-connector.yml builds it with the script's version, and on main pushes it to a branch when the
// committed exe is another version (team lead 13.12, after PR 541: the 1.2.0 exe was left behind).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const wf = readFileSync(new URL("../.github/workflows/supplier-connector.yml", import.meta.url), "utf8");
const script = readFileSync(new URL("../public/supplier-connector/gold-flow-connector.ps1", import.meta.url), "utf8");

test("the exe carries the script's version, and main pushes a new exe to connector-exe-<version> only when the committed one differs", () => {
  assert.match(script, /^\$Version = "\d+\.\d+\.\d+"/m);
  assert.match(wf, /version = \(\[regex\]::Match\(\(Get-Content public\/supplier-connector\/gold-flow-connector\.ps1 -Raw\), '\(\?m\)\^\\\$Version = "\(\[\^"\]\+\)"'\)\.Groups\[1\]\.Value \+ "\.0"\)/);
  const step = wf.slice(wf.indexOf("- name: On main, push a new exe"));
  assert.ok(step.length > 100, "the push step");
  assert.match(step, /if: github\.ref == 'refs\/heads\/main'/);
  assert.match(step, /if \(\$built -eq \$committed\) \{[^}]*exit 0 \}/);
  assert.match(step, /\$branch = "connector-exe-\$version"/);
  assert.match(step, /git ls-remote --exit-code --heads origin \$branch/);
  assert.match(step, /git push origin \$branch/);
  assert.doesNotMatch(step, /git push[^\n]*\bmain\b/, "never pushes to main");
  // write access only for this job; the workflow default stays read
  assert.match(wf, /^permissions:\n  contents: read$/m);
  assert.match(wf, /  package:\n    runs-on: windows-latest\n    timeout-minutes: 20\n    permissions:\n      contents: write\n/);
});

test("the committed exe is the script's version (its FileVersion, read from the exe's version resource)", () => {
  const exe = readFileSync(new URL("../public/supplier-connector/GoldFlowConnector.exe", import.meta.url));
  assert.equal(exe.subarray(0, 2).toString("latin1"), "MZ");
  const text = exe.toString("utf16le");
  const at = text.indexOf("FileVersion\u0000");
  assert.ok(at > 0, "the exe has a FileVersion");
  const fileVersion = text.slice(at + "FileVersion\u0000".length).replace(/^\u0000+/, "").split("\u0000")[0];
  const version = /^\$Version = "([^"]+)"/m.exec(script)[1];
  assert.equal(fileVersion, `${version}.0`, "suppliers download the version the site expects (CONNECTOR_VERSION)");
});

test("the connector build runs on a PR and on main, never on every branch push, and not again for the exe it commits (code review 13.12)", () => {
  const wf = readFileSync(".github/workflows/supplier-connector.yml", "utf8");
  const on = wf.slice(wf.indexOf("\non:"), wf.indexOf("\npermissions:"));
  assert.match(on, /\n {2}pull_request:\n/);
  assert.match(on, /\n {2}push:\n {4}branches: \[main\]\n/);
  assert.equal((on.match(/- "!public\/supplier-connector\/GoldFlowConnector\.exe"/g) ?? []).length, 2, "both triggers skip the exe alone");
});
