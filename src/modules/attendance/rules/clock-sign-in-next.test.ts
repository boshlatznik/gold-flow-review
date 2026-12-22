import { test } from "node:test";
import assert from "node:assert/strict";
import { afterClockSignIn, clockLoginHref, parseClockLink } from "./code.ts";

const link = { k: "szvu5ok78w", t: 119783040, c: "61676527" };

test("a clock scan on the login screen continues to the punch with the same code, not to the home screen (the office worker 13.12)", () => {
  const to = afterClockSignIn("/", link);
  assert.equal(to, "/punch?k=szvu5ok78w&t=119783040&c=61676527");
  assert.deepEqual(parseClockLink(to), link);
});

test("a next from elsewhere wins, and a sign-in without a scanned code goes where it was going", () => {
  assert.equal(afterClockSignIn("/punch?k=szvu5ok78w&t=519000020&c=74237817", link), "/punch?k=szvu5ok78w&t=519000020&c=74237817");
  assert.equal(afterClockSignIn("/station/x", link), "/station/x");
  assert.equal(afterClockSignIn("/", null), "/");
});

test("an old login screen sends the worker to the fresh one with the scan in hand, which opens on the clock tab and goes on to the punch", () => {
  const href = clockLoginHref(link);
  const next = new URL(href, "https://gold-mes.vercel.app").searchParams.get("next") ?? "";
  assert.deepEqual(parseClockLink(next), link);
  assert.equal(afterClockSignIn(next, link), next);
});
