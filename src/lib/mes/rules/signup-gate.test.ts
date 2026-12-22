// הרשמה עצמית ונתוני הדגמה (מסמך 22 §7, מתאמים 1 ו־4)
import assert from "node:assert/strict";
import { test } from "node:test";
import { claimGatedFrom, seedAllowed, signupDecision } from "./signup-gate.ts";

const base = { hasDatabaseUrl: true, openSignup: false, claimGated: false, users: 0 };

test("today's rule is unchanged: with a real database only the first user registers; local development and NATIV_OPEN_SIGNUP are open", () => {
  assert.equal(signupDecision({ ...base, users: 0 }), true);
  assert.equal(signupDecision({ ...base, users: 1 }), false);
  assert.equal(signupDecision({ ...base, users: 500 }), false);
  assert.equal(signupDecision({ ...base, hasDatabaseUrl: false, users: 9 }), true);
  assert.equal(signupDecision({ ...base, openSignup: true, users: 9 }), true);
});

test("a claim-gated (warm, unclaimed) installation is closed even on an empty database, and the open switch does not open it", () => {
  assert.equal(signupDecision({ ...base, claimGated: true, users: 0 }), false);
  assert.equal(signupDecision({ ...base, claimGated: true, users: 1 }), false);
  assert.equal(signupDecision({ ...base, claimGated: true, openSignup: true, users: 0 }), false);
  assert.equal(signupDecision({ ...base, claimGated: true, hasDatabaseUrl: false, users: 0 }), false);
});

test("claimGatedFrom reads only an explicit true", () => {
  assert.equal(claimGatedFrom("true"), true);
  assert.equal(claimGatedFrom(" TRUE "), true);
  for (const v of [undefined, "", "false", "1", "yes"]) assert.equal(claimGatedFrom(v), false, String(v));
});

test("demo data only for an internal plant whose user has no wizard journey", () => {
  assert.equal(seedAllowed({ edition: "internal", hasJourney: false }), true);
  assert.equal(seedAllowed({ edition: "pilot", hasJourney: false }), false);
  assert.equal(seedAllowed({ edition: "internal", hasJourney: true }), false);
  assert.equal(seedAllowed({ edition: "", hasJourney: false }), false);
});
