import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// minimatch בא דרך חבילות אחרות. גרסה 3 מייצאת פונקציה, והחדשות שם מיוצא
const { default: legacyMatch, minimatch = legacyMatch } = await import("minimatch");

const { git } = JSON.parse(readFileSync(new URL("../vercel.json", import.meta.url), "utf8"));

// הכלל של Vercel: ענף בלי תבנית מתאימה נבנה, ומספיקה תבנית אחת עם true כדי שייבנה (docs: git-configuration)
function deploys(branch) {
  const rules = Object.entries(git?.deploymentEnabled ?? {}).filter(([pattern]) => minimatch(branch, pattern));
  return rules.length === 0 || rules.some(([, enabled]) => enabled === true);
}

test("main builds on Vercel (owner 2.11)", () => {
  assert.equal(deploys("main"), true);
});

for (const branch of ["gold-app", "gold-nest-sync", "claude/some-thing", "a-made-up-name"]) {
  test(`branch ${branch} doesn't build on Vercel (owner 2.11)`, () => {
    assert.equal(deploys(branch), false);
  });
}
