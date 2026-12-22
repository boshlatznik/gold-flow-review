#!/usr/bin/env node
// server-release.yml, before anything is built: the commit on main must come from a merged PR that carried the label agent-approved
// and quoted the owner's yes (the same rule as scripts/agent-gate.mjs, checked a second time after the merge, spec §7 step 3). A push to main
// that did not come through such a PR publishes nothing.
//   gh api repos/<repo>/commits/<sha>/pulls > prs.json && node release/approved.mjs prs.json <sha>
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { APPROVAL_LABEL, hasTomsQuote } from "../../scripts/agent-gate.mjs";

/** null when one merged PR of this commit carries the label and the owner's quote, else why not */
export function approvalProblem(prs, sha) {
  const merged = (Array.isArray(prs) ? prs : []).filter((p) => p && p.merged_at && (!sha || p.merge_commit_sha === sha));
  if (!merged.length) return `no merged pull request has ${sha} as its merge commit: a release comes only from a merged, approved PR`;
  const ok = merged.find((p) => (p.labels ?? []).some((l) => String(l?.name ?? l).toLowerCase() === APPROVAL_LABEL) && hasTomsQuote(p.body));
  if (!ok) return `PR #${merged[0].number} has no "${APPROVAL_LABEL}" label with the owner's quoted yes in its body`;
  return null;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [file, sha] = process.argv.slice(2);
  const problem = approvalProblem(JSON.parse(readFileSync(file, "utf8")), sha);
  if (problem) {
    console.error(`release refused: ${problem}`);
    process.exit(1);
  }
  console.log("approved: the merged PR carried agent-approved and the owner's quoted yes");
}
