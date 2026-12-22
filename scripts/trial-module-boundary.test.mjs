// trial_demo is its own module (the owner 8.12.2026). This scan pins the shape of the move: the core reaches the trial only through the
// listed hooks, the old locations are gone, the module never reaches into a route, and the shared signup code (lib/signup, reused by the
// real-plant wizard) does not depend on the trial. The general socket rule is in module-boundary.test.mjs; this is the trial's own list.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const walk = (dir, out = []) => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name).split("\\").join("/");
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx|mts|mjs|js|jsx)$/.test(name) && !p.endsWith("routeTree.gen.ts")) out.push(p);
  }
  return out;
};
const src = walk("src");
const core = src.filter((f) => !f.startsWith("src/modules/trial_demo/"));
const IMPORT = /["'`](?:@\/modules|(?:\.\.?\/)+(?:[\w.-]+\/)*modules)\/trial_demo\/([^"'`\s]+)["'`]/g;

/** the only core files that may import from inside src/modules/trial_demo */
const HOOKS = [
  "src/lib/mes/trial-hook.ts", // lazy loads: reading counter, nightly care, OUT plant, recovery mail; the TRIAL_SIGNUP switch
  "src/lib/mes/trial-recovery-hook.ts", // password recovery of a buyer (separate: recovery.server is loaded by the auth gate)
  "src/lib/mes/trial-mail-hook.ts", // the OUT mailbox for /start and support mail (separate: support mail is reached from api/core; release-1209)
  "src/lib/mes/api.ts", // the API barrel every existing caller (and test) uses: api.startTrial, api.trialState ...
  "src/routes/reset-password.tsx", // the buyer's frame on the password page
  "src/routes/trial.tsx",
  "src/routes/trial.index.tsx",
  "src/routes/trial.order.tsx",
  "src/routes/trial.pack.tsx",
  "src/routes/trial.job.$woId.tsx",
  "src/routes/trial_.privacy.tsx",
  "src/routes/trial_.verify.tsx",
  "src/routes/_app/trial-plants.tsx",
];

test("no core file imports the trial's internals except the listed hooks", () => {
  const importers = core.filter((f) => [...readFileSync(f, "utf8").matchAll(IMPORT)].length > 0).sort();
  assert.deepEqual(importers, [...HOOKS].sort());
});

test("the old locations are gone and nothing imports them", () => {
  for (const f of ["src/lib/mes/api/trial.ts", "src/lib/mes/api/trial-floor.ts", "src/lib/mes/trial-care.server.ts", "src/lib/mes/mail/trial-mail.server.ts", "src/components/trial-ui.tsx", "src/components/trial-docs.tsx", "src/lib/mes/rules/trial.ts", "src/lib/mes/rules/trial-text.ts"]) {
    assert.equal(existsSync(f), false, `${f} moved to src/modules/trial_demo`);
  }
  const old = /@\/(lib\/mes\/(api\/trial(-floor)?|trial-care\.server|mail\/trial-mail\.server|rules\/trial(-text|-lang|-privacy)?)|components\/trial-(ui|docs))["'`]/;
  for (const f of src) assert.ok(!old.test(readFileSync(f, "utf8")), `${f} imports an old trial path`);
});

test("what the core keeps of the trial is small: the user-id helper and the lock check", () => {
  const hook = readFileSync("src/lib/auth/trial-user.ts", "utf8");
  assert.match(hook, /export function isTrialUserId/);
  assert.match(hook, /export function trialLocked/);
  assert.equal(/from "@\/modules\//.test(hook), false, "auth/trial-user.ts has no dependencies");
  for (const f of ["src/lib/auth/middleware.ts", "src/lib/mes/mail/recovery.server.ts", "src/lib/mes/api/core.ts"]) assert.equal(new RegExp(IMPORT.source).test(readFileSync(f, "utf8")), false, f);
});

test("the module reaches no route, and the shared signup code does not depend on the trial", () => {
  for (const f of src.filter((x) => x.startsWith("src/modules/trial_demo/"))) assert.ok(!/from "@\/routes\//.test(readFileSync(f, "utf8")), `${f} imports a route`);
  for (const f of src.filter((x) => x.startsWith("src/lib/signup/"))) assert.ok(!/trial/i.test(readFileSync(f, "utf8").replace(/\/\*\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "")), `${f} mentions the trial in code`);
});
