// trial_demo as its own module (the owner 8.12.2026: "להעביר את זה מודול נפרד"): the platform switch TRIAL_SIGNUP and the shared signup pieces
// (lib/signup) that the real-plant wizard reuses. A pure move for users: with the switch on (the default) nothing changes — the other
// trial-*.test.ts files cover that unchanged.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { setMailSender } from "@/lib/mes/mail/send.server";
import { trialDoorOpen } from "@/lib/mes/trial-hook";
import { trialSignupOpen, TRIAL_SIGNUP_ENV } from "@/modules/trial_demo/rules/switch";
import { trialText } from "@/modules/trial_demo/rules/trial-text";
import { SIGNUP_EMAIL_RE, signupFieldIssue, signupRateIssue } from "@/lib/signup/signup-shared";
import { emailInUse, newVerifyToken, signupGate, verifyHash } from "@/lib/signup/signup-shared.server";
import { getSql } from "@/lib/db";
import { MODULES, PLATFORM_MODULES } from "@/modules/registry";

const id8 = () => crypto.randomUUID().slice(0, 8);
const one = async (text: string, params: unknown[] = []) => Number(((await raw(text, params))[0] as { n: number }).n);
const en = trialText("en");
const he = trialText("he");

async function withSwitch<T>(value: string | undefined, fn: () => Promise<T>): Promise<T> {
  const was = process.env[TRIAL_SIGNUP_ENV];
  if (value === undefined) delete process.env[TRIAL_SIGNUP_ENV];
  else process.env[TRIAL_SIGNUP_ENV] = value;
  try {
    return await fn();
  } finally {
    if (was === undefined) delete process.env[TRIAL_SIGNUP_ENV];
    else process.env[TRIAL_SIGNUP_ENV] = was;
  }
}

const door = (email: string, over: Record<string, unknown> = {}) => ({ name: "Dana Buyer", email, password: "buyer-pass-1", plantName: "Dana Packaging", country: "Cyprus", demoAck: true, lang: "en" as const, ...over });

test("the switch: open unless TRIAL_SIGNUP says off; the registry lists trial_demo as a platform module, not a plant module", () => {
  for (const v of [undefined, null, "", "on", "1", "true", "anything"]) assert.equal(trialSignupOpen(v), true, String(v));
  for (const v of ["off", "OFF", " off ", "0", "false", "closed", "no"]) assert.equal(trialSignupOpen(v), false, v);
  assert.equal(PLATFORM_MODULES.find((m) => m.id === "trial_demo")?.switchEnv, TRIAL_SIGNUP_ENV);
  assert.ok(!MODULES.some((m) => (m.id as string) === "trial_demo"), "not a per-plant module: the owner's modules screen never lists it");
});

test("switch off: a new trial is refused cleanly (nothing written), existing trial plants still open, verify, save and read; switch on again: the door opens", async () => {
  asUser("");
  const mail: string[] = [];
  setMailSender(async (_from, m) => void mail.push(m.subject));
  try {
    // a plant opened while the door was open
    const email = `before-${id8()}@outside.test`;
    const first = await api.startTrial(door(email));
    assert.ok(first.ok, first.ok ? "" : first.error);
    const userId = ((await raw(`select user_id from trial_plants where plant_id = $1`, [first.ok ? first.data.plantId : ""]))[0] as { user_id: string }).user_id;

    await withSwitch("off", async () => {
      assert.equal(trialDoorOpen(), false);
      const plants = await one(`select count(*)::int as n from plants`);
      const users = await one(`select count(*)::int as n from "user"`);
      const trials = await one(`select count(*)::int as n from trial_plants`);
      asUser("");
      assert.deepEqual(await api.startTrial(door(`after-${id8()}@outside.test`)), { ok: false, error: en.signupClosed });
      assert.deepEqual(await api.startTrial(door(`after-${id8()}@outside.test`, { lang: "he" })), { ok: false, error: he.signupClosed });
      assert.notEqual(en.signupClosed, he.signupClosed);
      assert.equal(await one(`select count(*)::int as n from plants`), plants, "no plant");
      assert.equal(await one(`select count(*)::int as n from "user"`), users, "no user");
      assert.equal(await one(`select count(*)::int as n from trial_plants`), trials, "no trial row");

      // the plant that already exists is untouched by the switch
      asUser(userId);
      const state = await api.trialState();
      assert.ok(state.ok, state.ok ? "" : state.error);
      assert.equal(state.ok && state.data.emailVerified, false);
      const quote = await api.saveTrialQuote({ input: (await import("@/modules/trial_demo/rules/trial")).openingQuote(state.ok ? state.data.machines[0]! : ({} as never), null, { customer: en.exampleCustomer, description: en.examplePack }), fileId: "", machineId: "m1" });
      assert.ok(quote.ok, quote.ok ? "" : quote.error);
      // its verify link works while the switch is off, and opens the readings' door for that plant
      const plantId = first.ok ? first.data.plantId : "";
      const token = newVerifyToken();
      await raw(`update trial_plants set verify_hash = $1, verify_sent_at = now() where plant_id = $2`, [token.hash, plantId]);
      asUser("");
      assert.deepEqual(await api.verifyTrialEmail({ token: "wrong", lang: "en" }), { ok: false, error: en.verifyBad });
      const verified = await api.verifyTrialEmail({ token: token.token, lang: "en" });
      assert.ok(verified.ok, verified.ok ? "" : verified.error);
      assert.equal(await one(`select count(*)::int as n from trial_plants where plant_id = $1 and email_verified_at is not null`, [plantId]), 1);
    });

    await withSwitch(undefined, async () => {
      assert.equal(trialDoorOpen(), true);
      asUser("");
      const again = await api.startTrial(door(`again-${id8()}@outside.test`));
      assert.ok(again.ok, again.ok ? "" : again.error);
    });
  } finally {
    setMailSender(null);
  }
});

test("shared signup pieces (what the real-plant wizard imports): fields, limits, taken email, the verify link, the gate", async () => {
  assert.equal(signupFieldIssue({ name: "A", email: "a@b.co", password: "12345678" }), "needName");
  assert.equal(signupFieldIssue({ name: "Ann", email: "nope", password: "12345678" }), "needEmail");
  assert.equal(signupFieldIssue({ name: "Ann", email: "a@b.co", password: "1234567" }), "shortPassword");
  assert.equal(signupFieldIssue({ name: "Ann", email: "a@b.co", password: "12345678" }), null);
  assert.ok(SIGNUP_EMAIL_RE.test("user74@example.com") && !SIGNUP_EMAIL_RE.test("x@y"));
  assert.equal(signupRateIssue({ here: 3, total: 10 }, { perIpDay: 3, perDay: 100 }), "tooManyHere");
  assert.equal(signupRateIssue({ here: 0, total: 100 }, { perIpDay: 3, perDay: 100 }), "busy");
  assert.equal(signupRateIssue({ here: 2, total: 99 }, { perIpDay: 3, perDay: 100 }), null);

  const a = newVerifyToken();
  const b = newVerifyToken();
  assert.notEqual(a.token, b.token);
  assert.ok(a.token.length >= 40);
  assert.equal(a.hash, verifyHash(a.token));
  assert.ok(!a.hash.includes(a.token));

  const sql = await getSql();
  const email = `taken-${id8()}@outside.test`;
  assert.equal(await emailInUse(sql, email), false);
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'x', $2, true)`, [`u-${id8()}`, email]);
  assert.equal(await emailInUse(sql, email.toUpperCase()), true, "case-insensitive");

  assert.equal(await signupGate({ trap: "http://spam.example" }), "trap");
  assert.equal(await signupGate({ trap: "" }), null);
});
