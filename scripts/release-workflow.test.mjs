// release.yml (CTO 23.11.2026): main has a ruleset with no bypass, so the workflow may only open or update a PR next → main.
// It must not push to main, must not merge, has no active schedule, and still skips quietly without RELEASE_TOKEN.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const text = readFileSync(".github/workflows/release.yml", "utf8");
const code = text.split("\n").filter((l) => !l.trim().startsWith("#")).join("\n");

test("release.yml opens or updates a PR from next to main, titled 'Release <date>'", () => {
  assert.match(code, /gh pr create[^\n]*--base main --head next --title "\$title"/);
  assert.match(code, /gh pr edit "\$existing"/);
  assert.match(code, /title="Release \$\(date \+%F\)"/);
  assert.match(code, /GH_TOKEN: \$\{\{ secrets\.RELEASE_TOKEN \}\}/);
});

test("release.yml never pushes to main and never merges", () => {
  assert.doesNotMatch(code, /git push/);
  assert.doesNotMatch(code, /gh pr merge/);
  assert.doesNotMatch(code, /--auto/);
  assert.doesNotMatch(code, /refs\/heads\/main/);
});

test("manual only, and a missing token or next branch is a quiet skip", () => {
  assert.doesNotMatch(code, /^\s*schedule:/m);
  assert.match(code, /workflow_dispatch:/);
  assert.match(code, /if \[ -z "\$RELEASE_TOKEN" \]/);
  assert.match(code, /ready=false/);
  assert.match(code, /persist-credentials: false/);
  assert.match(code, /refs\/remotes\/origin\/next/);
});

test("the token is only in the final step's env, not in the test steps", () => {
  const parts = code.split(/\n {6}- /);
  const withToken = parts.filter((p) => p.includes("secrets.RELEASE_TOKEN"));
  assert.equal(withToken.length, 2, "the setup check and the PR step");
  assert.ok(withToken.some((p) => p.startsWith("name: Open or update the release PR")));
});
