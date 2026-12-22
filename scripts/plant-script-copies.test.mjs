// the owner 13.12.2026, "מה מיותר בקוד": a script that runs on a plant computer lives once, in public/ (what the site serves and the
// computer downloads). A second copy under scripts/ goes stale without anyone noticing: scripts/legacy/sync-agent.ps1 had 246 lines
// while the agent the site serves (public/legacy/sync-agent.ps1) has 507. One-off read-only checks that are done leave public/ too.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";

const PAIRS = [["public/legacy", "scripts/legacy"]];

test("no plant script has a second copy under scripts/", () => {
  for (const [served, local] of PAIRS) {
    const names = new Set(readdirSync(served));
    const copies = readdirSync(local).filter((n) => names.has(n));
    assert.deepEqual(copies, [], `${local} repeats ${served}: ${copies.join(", ")}`);
  }
});

test("the old system's one-off checks from before the switch (1.11.2026) are gone from the site", () => {
  for (const f of ["check-gaps.ps1", "check-open.ps1", "check-open2.ps1", "check-screens.ps1"]) {
    assert.equal(existsSync(`public/legacy/${f}`), false, f);
  }
});

test("the former IT person's import watcher (retired 23.11, the former IT person left) and the 22.11 one-off evidence script are gone from the site (the owner 13.12: \"כל מה שמיותר תזנח מיידית\")", () => {
  for (const f of ["gil-import.vbs", "install-gil-import.cmd", "hash-evidence.ps1"]) {
    assert.equal(existsSync(`public/hashavshevet/${f}`), false, f);
  }
});
