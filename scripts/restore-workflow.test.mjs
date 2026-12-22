// השחזור (.github/workflows/restore.yml): ריצת בדיקה (verify_only) מוחקת בסוף את הענף שהיא יצרה ולא רושמת דבר באתר; ריצה רגילה משאירה
// את הענף (המעבר אליו ב־Neon הוא הצעד השני של השחזור) ונרשמת כמו קודם (CTO 25.11).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const wf = readFileSync(".github/workflows/restore.yml", "utf8");
const step = (name) => {
  const at = wf.indexOf(`- name: ${name}`);
  assert.ok(at >= 0, `step "${name}"`);
  const next = wf.indexOf("\n      - ", at + 10);
  return wf.slice(at, next < 0 ? undefined : next);
};

test("verify_only is a boolean input, off by default: a normal restore keeps its branch", () => {
  assert.match(wf, /verify_only:\s*\n\s+description: [^\n]+\n\s+type: boolean\n\s+default: false/);
});

test("a verify-only run deletes the branch it created, at the end, even after a failure — that branch only, by the id Neon gave it", () => {
  const del = step("Delete the branch (verify only)");
  assert.match(del, /if: always\(\) && steps\.pick\.outputs\.verify == 'true' && steps\.branch\.outputs\.id != ''/);
  assert.match(del, /BRANCH_ID: \$\{\{ steps\.branch\.outputs\.id \}\}/);
  assert.match(del, /\^br-\[a-z0-9-\]\+\$/, "a Neon branch id, nothing else");
  assert.match(del, /-X DELETE "https:\/\/console\.neon\.tech\/api\/v2\/projects\/\$NEON_PROJECT_ID\/branches\/\$BRANCH_ID"/);
  assert.match(step("A new Neon branch next to the live database"), /echo "id=\$id" >> "\$GITHUB_OUTPUT"/);
  assert.ok(wf.indexOf("- name: Delete the branch (verify only)") > wf.indexOf("- name: Restore into the new branch"), "after the restore");
});

test("a verify-only run writes nothing to the live database; a normal run is recorded as before", () => {
  assert.match(step("Record in GOLD FLOW"), /if: always\(\) && steps\.pick\.outputs\.verify != 'true' && github\.event_name != 'schedule'/);
});

test("weekly check (audit 10.12 #13): every Sunday the latest kept backup is restored to a throwaway branch, verify only, and must hold orders", () => {
  assert.match(wf, /on:\s*\n\s+schedule:\s*\n(\s+#[^\n]*\n)?\s+- cron: "\d+ \d+ \* \* 0"/);
  const pick = step("Which backup, and secrets");
  assert.match(pick, /VERIFY: \$\{\{ github\.event_name == 'schedule' \|\| inputs\.verify_only \}\}/, "the schedule is always verify only");
  assert.match(pick, /startswith\("gold-flow-backup-"\)/);
  assert.match(pick, /sort_by\(\.created_at\) \| last/);
  assert.match(pick, /echo "verify=\$VERIFY"/);
  assert.match(wf, /name: gold-flow-backup-\$\{\{ steps\.pick\.outputs\.day \}\}\n\s+run-id: \$\{\{ steps\.pick\.outputs\.run \}\}/);
  assert.match(step("Restore into the new branch"), /\[ "\$\{orders:-0\}" -gt 0 \] \|\| \{ echo "::error::/);
});
