// Sign in by scanning the entrance clock (the owner 13.12.2026: "סריקת ברקוד השעון יכניס את העובד לתוך האתר עם ה USER שלו"), against the
// database on a fixed clock: the QR names the clock and its plant, the phone's own passkey (UV) names the user; the QR alone, another
// plant's passkey, a revoked passkey, no UV, a foreign user handle or a reused challenge never sign in; a stale / forged / revoked clock
// or the module off refuse before any challenge; and signing in is never a punch. The auth endpoint and the screen, with a real
// browser and a virtual authenticator: _test/e2e/clock-login-shots.mjs.
// No real names or numbers.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser, getSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { loadMember } from "@/lib/mes/api/core";
import { parseClockLink, punchUrl, stepOf } from "@/modules/attendance/rules/code";
import { assertion, registration, softKey, type SoftKey } from "./webauthn-soft.ts";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const srv = () => import("@/modules/attendance/server/attendance.server");
const code = () => import("@/modules/attendance/server/code.server");
const keys = () => import("@/modules/attendance/server/passkey.server");
const q = () => import("@/modules/attendance/server/qr-login.server");

const T0 = new Date("2026-12-13T09:00:00Z");
const plus = (d: Date, s: number) => new Date(d.getTime() + s * 1000);
const RP = { origin: "https://gold-mes.vercel.app", rpID: "gold-mes.vercel.app" };

async function user(id: string, name: string) {
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [id, name, `${id}@t.test`]);
}

async function plant(name: string, opts: { module?: boolean } = {}) {
  const owner = `ql-${crypto.randomUUID().slice(0, 8)}`;
  await user(owner, "בעלים");
  asUser(owner);
  const plantId = must(await api.bootstrap({ plantName: name })).plantId as string;
  if (opts.module !== false) await raw(`insert into plant_modules (plant_id, module_id, enabled) values ($1, 'attendance', true) on conflict do nothing`, [plantId]);
  const add = async (label: string) => {
    const id = `ql-${crypto.randomUUID().slice(0, 8)}`;
    await user(id, label);
    await raw(`insert into members (user_id, plant_id, display_name, role, roles, punch_source) values ($1, $2, $3, 'operator', '', 'goldflow')`, [id, plantId, label]);
    return id;
  };
  const w1 = await add("עובד א");
  const w2 = await add("עובד ב");
  const sql = await getSql();
  const ownerM = (await loadMember(owner))!;
  const deviceId = await (await srv()).createDevice(sql, ownerM, "כניסה");
  const { secret } = await (await srv()).deviceSecret(sql, plantId, deviceId);
  return { plantId, owner, w1, w2, deviceId, secret, sql };
}
type P = Awaited<ReturnType<typeof plant>>;
const member = async (id: string) => (await loadMember(id))!;

async function linkAt(p: P, at: Date, stepOffset = 0) {
  const t = stepOf(at.getTime()) + stepOffset;
  return { k: p.deviceId, c: (await code()).codeAt(p.secret, t), t };
}

async function enrol(p: P, who: string, key = softKey()) {
  const k = await keys();
  const { token } = await k.createEnrollLink(p.sql, await member(p.owner), who, T0);
  const start = await k.enrollOptions(p.sql, await member(who), token, RP, T0);
  assert.ok(start.ok, JSON.stringify(start));
  const response = registration(key, { challenge: start.ok ? start.options.challenge : "", ...RP });
  assert.deepEqual(await k.enrollFinish(p.sql, await member(who), token, response as never, "Android", RP, T0), { ok: true });
  return key;
}

/** the whole scan at `at`: options from the link, the phone signs, the server verifies */
async function scanIn(p: P, at: Date, key: SoftKey, opts: { counter: number; uv?: boolean; userHandle?: string; id?: Buffer; link?: { k: string; c: string; t: number } } = { counter: 1 }) {
  const s = await q();
  const link = opts.link ?? (await linkAt(p, at));
  const o = await s.qrLoginOptions(p.sql, link, RP, at);
  if (!o.ok) return { o, answer: null, done: null };
  // a discoverable request: no user named before the phone answers
  assert.equal(o.options.allowCredentials?.length ?? 0, 0);
  assert.equal(o.options.userVerification, "required");
  const answer = assertion(key, { challenge: o.options.challenge, ...RP, counter: opts.counter, uv: opts.uv, userHandle: opts.userHandle, id: opts.id });
  return { o, answer, done: await s.qrLoginVerify(p.sql, { ...link, response: answer as never }, RP, { now: plus(at, 5), ip: "198.51.100.9" }) };
}

test("the clock's QR + the phone's own passkey sign the worker in as their own user, and it is not a punch", async () => {
  const p = await plant("כניסה בשעון א");
  const key = await enrol(p, p.w1);
  const r = await scanIn(p, T0, key, { counter: 1, userHandle: p.w1 });
  assert.deepEqual(r.done, { ok: true, userId: p.w1 });
  // no punch, the sign-in is logged as 'login'
  assert.equal(((await raw(`select count(*)::int as n from attendance_events where plant_id = $1`, [p.plantId])) as any[])[0].n, 0);
  const [a] = (await raw(`select user_id, device_id, result from attendance_attempts where plant_id = $1`, [p.plantId])) as any[];
  assert.deepEqual({ ...a }, { user_id: p.w1, device_id: p.deviceId, result: "login" });
  // the counter moved; the same signed answer again: the challenge is single use
  const s = await q();
  const again = await s.qrLoginVerify(p.sql, { ...(await linkAt(p, T0)), response: r.answer as never }, RP, { now: plus(T0, 6), ip: "" });
  assert.deepEqual(again, { ok: false, error: "passkeyChallenge" });
  // a phone that does not send the user handle (some do not) still signs in by its credential
  assert.deepEqual((await scanIn(p, plus(T0, 60), key, { counter: 2 })).done, { ok: true, userId: p.w1 });
  // the punch afterwards is its own press and still works with the same code step
  const m = await member(p.w1);
  const punch = await (await srv()).punch(p.sql, m, { ...(await linkAt(p, plus(T0, 60))), direction: "in" }, { now: plus(T0, 61), ip: "" });
  // the plant requires the phone by default, so a punch without the phone's answer is refused: the login did not punch for them
  assert.deepEqual(punch, { ok: false, error: "passkeyFailed" });
});

test("the QR alone, a forged or foreign passkey, no UV, a wrong user handle: never a session", async () => {
  const p = await plant("כניסה בשעון ב");
  const other = await plant("מפעל אחר");
  const key = await enrol(p, p.w1);
  const theirs = await enrol(other, other.w1);
  const s = await q();
  // the QR alone (no phone answer)
  const link = await linkAt(p, T0);
  assert.equal((await s.qrLoginOptions(p.sql, link, RP, T0)).ok, true);
  assert.deepEqual(await s.qrLoginVerify(p.sql, { ...link, response: null }, RP, { now: T0, ip: "" }), { ok: false, error: "passkeyFailed" });
  // a key that was never enrolled
  assert.deepEqual((await scanIn(p, plus(T0, 15), softKey(), { counter: 1 })).done, { ok: false, error: "passkeyFailed" });
  // another plant's worker scanning this plant's clock
  assert.deepEqual((await scanIn(p, plus(T0, 30), theirs, { counter: 1 })).done, { ok: false, error: "passkeyFailed" });
  // no user verification (face / fingerprint / screen lock)
  assert.deepEqual((await scanIn(p, plus(T0, 45), key, { counter: 1, uv: false })).done, { ok: false, error: "passkeyFailed" });
  // the user handle names someone else
  assert.deepEqual((await scanIn(p, plus(T0, 60), key, { counter: 2, userHandle: p.w2 })).done, { ok: false, error: "passkeyFailed" });
  // a revoked phone
  const [row] = (await raw(`select id from attendance_passkeys where user_id = $1`, [p.w1])) as any[];
  await (await keys()).revokePhone(p.sql, await member(p.owner), row.id);
  assert.deepEqual((await scanIn(p, plus(T0, 75), key, { counter: 3 })).done, { ok: false, error: "passkeyFailed" });
  // a member who left the plant
  const key2 = await enrol(p, p.w2);
  await raw(`delete from members where user_id = $1`, [p.w2]);
  assert.deepEqual((await scanIn(p, plus(T0, 90), key2, { counter: 1 })).done, { ok: false, error: "noMember" });
  assert.equal(((await raw(`select count(*)::int as n from attendance_attempts where plant_id = $1 and result = 'login'`, [p.plantId])) as any[])[0].n, 0);
});

test("the clock's link is checked before any challenge: shape, forged code, outside the window, revoked clock, module off, rate", async () => {
  const p = await plant("כניסה בשעון ג");
  const s = await q();
  const good = await linkAt(p, T0);
  assert.deepEqual(await s.qrLoginOptions(p.sql, { ...good, k: "x" }, RP, T0), { ok: false, error: "badLink" });
  assert.deepEqual(await s.qrLoginOptions(p.sql, { ...good, k: "zzzzzzzzzz" }, RP, T0), { ok: false, error: "unknownKiosk" });
  assert.deepEqual(await s.qrLoginOptions(p.sql, { ...good, c: good.c === "00000000" ? "00000001" : "00000000" }, RP, T0), { ok: false, error: "badCode" });
  // a photo of the QR from earlier is stale after ±2 steps (30 s)
  assert.deepEqual(await s.qrLoginOptions(p.sql, good, RP, plus(T0, 60)), { ok: false, error: "expired" });
  assert.deepEqual(await s.qrLoginOptions(p.sql, await linkAt(p, T0, 5), RP, T0), { ok: false, error: "future" });
  // rate: 30 challenges a minute per clock
  for (let i = 0; i < 30; i++) assert.equal((await s.qrLoginOptions(p.sql, good, RP, plus(T0, 1))).ok, true);
  assert.deepEqual(await s.qrLoginOptions(p.sql, good, RP, plus(T0, 2)), { ok: false, error: "rate" });
  await (await srv()).revokeDevice(p.sql, await member(p.owner), p.deviceId);
  assert.deepEqual(await s.qrLoginOptions(p.sql, good, RP, T0), { ok: false, error: "revoked" });
  const off = await plant("כניסה בשעון כבוי", { module: false });
  assert.deepEqual(await s.qrLoginOptions(off.sql, await linkAt(off, T0), RP, T0), { ok: false, error: "moduleOff" });
});

test("parseClockLink reads only the clock's /punch link", () => {
  const url = punchUrl("https://gold-mes.vercel.app/punch", "abcdefgh12", 123456, "01234567");
  assert.deepEqual(parseClockLink(url), { k: "abcdefgh12", t: 123456, c: "01234567" });
  assert.deepEqual(parseClockLink("/punch?k=abcdefgh12&t=123456&c=01234567"), { k: "abcdefgh12", t: 123456, c: "01234567" });
  assert.equal(parseClockLink("/"), null);
  assert.equal(parseClockLink("https://gold-mes.vercel.app/orders?k=abcdefgh12&t=1&c=01234567"), null);
  assert.equal(parseClockLink("/punch?k=abcdefgh12&t=1&c=123"), null);
  assert.equal(parseClockLink("WO-1003511"), null);
});

test("the header's clock-scan button is for a worker who punches on GOLD FLOW (Profile.clockPunch)", async () => {
  const p = await plant("כניסה בשעון ה");
  assert.equal((await member(p.w1)).clockPunch, true);
  await raw(`update members set punch_source = 'lumen' where user_id = $1`, [p.w2]);
  assert.equal((await member(p.w2)).clockPunch, false);
});
