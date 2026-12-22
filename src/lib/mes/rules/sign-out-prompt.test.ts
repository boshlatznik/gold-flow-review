// "להתנתק?" for an owner after 10 quiet minutes (the owner 14.12.2026). Run: node --experimental-strip-types --test src/lib/mes/rules/sign-out-prompt.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { ANSWER_MS, OWNER_IDLE_MS, answerStage, asksOwner, clockText, latestActivity, ownerAskedHere, ownerIdleStage, PRIVATE_DEVICE_KEY } from "./sign-out-prompt.ts";

test("owner: quiet under 10 minutes = nothing; 10 minutes = the question with 5 minutes left; 15 = sign out", () => {
  const t0 = 1_000_000;
  assert.equal(OWNER_IDLE_MS, 10 * 60_000);
  assert.equal(ANSWER_MS, 5 * 60_000);
  assert.deepEqual(ownerIdleStage(t0, t0), { stage: "none" });
  assert.deepEqual(ownerIdleStage(t0, t0 + OWNER_IDLE_MS - 1), { stage: "none" });
  assert.deepEqual(ownerIdleStage(t0, t0 + OWNER_IDLE_MS), { stage: "ask", secondsLeft: 300 });
  assert.deepEqual(ownerIdleStage(t0, t0 + OWNER_IDLE_MS + ANSWER_MS - 500), { stage: "ask", secondsLeft: 1 });
  assert.deepEqual(ownerIdleStage(t0, t0 + OWNER_IDLE_MS + ANSWER_MS), { stage: "signOut" });
  // a clock that went back (another tab wrote a later time): never a negative wait
  assert.deepEqual(ownerIdleStage(t0 + 5_000, t0), { stage: "none" });
});

test("a question already showing: 5 minutes to answer, then sign out", () => {
  assert.deepEqual(answerStage(0, 0), { stage: "ask", secondsLeft: 300 });
  assert.deepEqual(answerStage(0, 299_001), { stage: "ask", secondsLeft: 1 });
  assert.deepEqual(answerStage(0, 300_000), { stage: "signOut" });
});

test("tabs share the last activity: the later one wins; a missing or broken value is ignored", () => {
  assert.equal(latestActivity("2000", 1000), 2000);
  assert.equal(latestActivity("500", 1000), 1000);
  for (const bad of [null, undefined, "", "abc", "-5", "0"]) assert.equal(latestActivity(bad, 1000), 1000, String(bad));
});

test("only an owner of a regular plant is asked: not another manager, not a worker, not a trial buyer or a supplier's user", () => {
  assert.equal(asksOwner({ role: "manager", roles: ["owner"] }), true);
  assert.equal(asksOwner({ role: "manager", roles: ["admin", "owner"], trial: null, partnerId: "" }), true);
  assert.equal(asksOwner({ role: "manager", roles: ["admin", "production"] }), false);
  assert.equal(asksOwner({ role: "operator", roles: ["owner"] }), false);
  assert.equal(asksOwner({ role: "manager", roles: ["owner"], trial: { locked: false } }), false);
  assert.equal(asksOwner({ role: "manager", roles: ["owner"], partnerId: "p1" }), false);
  assert.equal(asksOwner(null), false);
});

test("the owner's private devices are never asked (the owner 16.12): a phone, or a device marked private; any other computer is", () => {
  assert.equal(ownerAskedHere({ phone: false, privateMark: null }), true);
  assert.equal(ownerAskedHere({ phone: true, privateMark: null }), false);
  assert.equal(ownerAskedHere({ phone: false, privateMark: "1" }), false);
  assert.equal(ownerAskedHere({ phone: false, privateMark: "0" }), true);
  assert.equal(PRIVATE_DEVICE_KEY, "gf-owner-private-device");
});

test("the countdown reads m:ss", () => {
  assert.equal(clockText(300), "5:00");
  assert.equal(clockText(287), "4:47");
  assert.equal(clockText(9.2), "0:10");
  assert.equal(clockText(-3), "0:00");
});
